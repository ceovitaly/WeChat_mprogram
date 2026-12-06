const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const counterSession = require('./counterSession');
const activityHistory = require('./activityHistory');
const activityArchive = require('./activityArchive');
const geofence = require('./geofence');
const { scanCollection } = require('./collectionScan');
const { eventRange, eventHasEnded } = require('./core/eventTime');
const { phoneKey } = require('./core/phoneKey');
const assignment = require('./assignment');
const { exposed, safeError } = require('./errors');
const { createToken: createCheckinToken } = require('./checkinTokens');

// ─── Door check-in tokens ───────────────────────────────────────────────────
// Stateless anti-fraud tokens for the counter-screen QR (guest scans → scan is
// recorded on their registration → counter still taps the check-in). The token
// is `eventId.exp.sig` where sig = HMAC(eventId.exp, SECRET) truncated. No
// storage: rotation every 20s costs zero DB writes, expiry kills replays, and
// the signature stops anyone minting tokens for an event they're not working.
// CHECKIN_SECRET is injected into both cloud functions as an environment
// variable. It must be the same value in manageApplications and clientAuth.
// One code per counter tap (manual refresh); 20s display window, per spec —
// expiry kills replays/screenshots.
const CHECKIN_TTL_SEC = 20;

// ─── Registration financial guard ──────────────────────────────────────────
// Shared by every bulk registration removal below (event deletion, orphan
// cleanup, dedupe). Mirrors the guest app's freeRegistrationPolicy: a row that
// carries any order/transaction/payment reference is evidence of a purchase and
// is never removed automatically — a missing `paid` flag alone is not proof of
// a free ticket. Pure function over the projected fields; no I/O.
const REG_FINANCIAL_FIELDS = ['paid', 'refunded', 'paidAmountFen', 'amountFen', 'orderId',
  'transactionId', 'outTradeNo', 'paymentStatus', 'paymentId', 'purchaseId',
  'ticketKind', 'ticketType', 'status'];
const FINANCIAL_STATES = ['paid', 'settled', 'refunded', 'partially_refunded'];
function isFinancialRegistration(row) {
  if (!row) return false;
  const state = String(row.paymentStatus || '').toLowerCase();
  const status = String(row.status || '').toLowerCase();
  return row.paid === true || row.refunded === true ||
    Number(row.paidAmountFen) > 0 || Number(row.amountFen) > 0 ||
    !!row.orderId || !!row.transactionId || !!row.outTradeNo || !!row.paymentId || !!row.purchaseId ||
    FINANCIAL_STATES.includes(state) || FINANCIAL_STATES.includes(status) ||
    String(row.ticketKind || '').toLowerCase() === 'paid' ||
    String(row.ticketType || '').toLowerCase() === 'paid';
}
const regFinancialProjection = () => {
  const projection = {};
  REG_FINANCIAL_FIELDS.forEach(key => { projection[key] = true; });
  return projection;
};

// Maintenance scans use the bounded _id cursor in collectionScan.js.


async function getCallerStaff(db) {
  const wxContext = cloud.getWXContext();
  const openid = wxContext.OPENID;
  if (!openid) return null;
  // Any duplicate OpenID mapping is ambiguous: fail closed until the admin
  // resolves it. Counter identity also requires a consumed invitation.
  const res = await db.collection('staff').where({ lastOpenid: openid }).limit(5).get();
  const rows = res.data || [];
  if (rows.length !== 1) return null;
  return rows[0].role === 'admin' || (rows[0].role === 'counter' && rows[0].identityBound === true)
    ? rows[0] : null;
}

// ─── Registration read model ────────────────────────────────────────────────
// Whitelist of registration fields served to list UIs (event-guests, counter
// work, promoter views). An explicit whitelist — not an "everything except the
// avatar" exclusion — caps row size permanently: fields added to registrations
// later can never silently push a 1000-row page back over the ~1MB
// callFunction reply cap.
const REG_FIELDS = {
  _id: true,
  _openid: true,
  guestName: true,
  guestPhone: true,
  promoCode: true,
  promoterId: true,
  promoterName: true,
  ticketType: true,
  ticketId: true,
  status: true,
  paid: true,
  paidAmountFen: true,
  eventTitle: true,
  eventDate: true,
  arrivedAt: true,
  checkedInAt: true,
  scannedAt: true
};

// Phone self-heal (invisible badge key — see utils/phoneMatch on the client).
// Rows written by the guest app before the guestPhone snapshot existed carry
// no phone; look up THOSE rows only in the guest profiles, and write the phone
// back onto the registration so this join shrinks to zero as legacy rows are
// healed — no manual migration run. Best-effort and isolated: on failure the
// list ships without phones (STAFF/PROMOTER badges degrade) instead of failing.
async function healGuestPhones(db, regs) {
  const legacy = regs.filter(r => !r.guestPhone && r._openid);
  if (legacy.length === 0) return {};
  const byOpenid = {};
  try {
    const openids = [...new Set(legacy.map(r => r._openid))];
    const BATCH = 500;
    const batches = [];
    for (let i = 0; i < openids.length; i += BATCH) batches.push(openids.slice(i, i + BATCH));
    const results = await Promise.all(batches.map(batch =>
      db.collection('guests')
        .where({ _openid: db.command.in(batch) })
        .field({ _openid: true, phone: true })
        .limit(1000)
        .get()
    ));
    results.forEach(res => (res.data || []).forEach(g => { if (g.phone) byOpenid[g._openid] = g.phone; }));
    await Promise.all(legacy.map(r => byOpenid[r._openid]
      ? db.collection('registrations').doc(r._id).update({ data: { guestPhone: byOpenid[r._openid] } }).catch(() => {})
      : null));
  } catch (e) { /* keep whatever was healed */ }
  return byOpenid;
}

// Guest counts for the Events tab / past events, from the STORED counter on
// the event doc. Exact writers (payments inc on new registrations, the count
// sync inside getRegistrations) stamp guestCountSyncedAt; a stored count that
// is missing or older than COUNT_STALE_MS is recounted once and written back.
// Free registrations are still written client-side by the published guest app
// (no server hook yet), so the stale window bounds how far the stored counter
// can lag until that write moves server-side — while keeping the tab at one
// cheap read per event in the common case instead of a count() fan-out.
const COUNT_STALE_MS = 5 * 60 * 1000;
const dateFieldToMs = (v) => {
  if (!v) return 0;
  const raw = (typeof v === 'object' && v.$date !== undefined) ? v.$date : v;
  const t = new Date(raw).getTime();
  return isNaN(t) ? 0 : t;
};

async function attachGuestCounts(db, events, includeArrivedCounts = false) {
  return Promise.all(events.map(async ev => {
    if (includeArrivedCounts) {
      let arrivedCount = null;
      try {
        // Count every valid arrival, including manual NO SCAN marks and paid
        // guests. Database count() has no client page-size truncation.
        const count = await db.collection('registrations').where(db.command.and([
          { eventId: ev._id },
          { arrivedAt: db.command.exists(true) },
          { arrivedAt: db.command.nin([null, '', false, 0]) }
        ])).count();
        arrivedCount = Number(count.total) || 0;
      } catch (_) { /* unknown is not zero; the client displays a dash */ }
      ev = Object.assign({}, ev, { arrivedCount });
    }
    const hasStored = typeof ev.guestCount === 'number';
    const fresh = hasStored && (Date.now() - dateFieldToMs(ev.guestCountSyncedAt)) < COUNT_STALE_MS;
    if (fresh) return Object.assign({}, ev, { guestCount: ev.guestCount });
    try {
      const cnt = await db.collection('registrations').where({ eventId: ev._id }).count();
      const n = cnt.total || 0;
      await db.collection('events').doc(ev._id).update({
        data: { guestCount: n, guestCountSyncedAt: db.serverDate() }
      }).catch(() => {});
      return Object.assign({}, ev, { guestCount: n });
    } catch (e) {
      return Object.assign({}, ev, { guestCount: hasStored ? ev.guestCount : 0 });
    }
  }));
}

// ─── Closed-event image purge ──────────────────────────────────────────────
// Policy: an event's photos are only needed while it is live (feed cards,
// event page). The moment it flips to closed/past they are dead weight in
// cloud storage, so every close path also deletes the files AND blanks the
// doc fields — clients then stop resolving (and caching) URLs that no longer
// exist. Never throws: closing must not fail because of cleanup; anything
// left behind is caught by the idempotent cleanupClosedEventImages action.
const IMAGE_DOC_FIELDS = ['coverImage', 'promoImage', 'images', 'promoImages', 'promoMaterials'];

function collectEventFileIds(eventDoc) {
  const ids = [];
  IMAGE_DOC_FIELDS.forEach(f => {
    const v = eventDoc && eventDoc[f];
    if (typeof v === 'string' && v.indexOf('cloud://') === 0) ids.push(v);
    else if (Array.isArray(v)) v.forEach(u => {
      if (typeof u === 'string' && u.indexOf('cloud://') === 0) ids.push(u);
    });
  });
  return ids;
}

async function purgeEventImages(db, eventDoc) {
  if (!eventDoc || !eventDoc._id) return 0;
  try {
    const fileIds = collectEventFileIds(eventDoc);
    const clear = {};
    IMAGE_DOC_FIELDS.forEach(f => {
      const v = eventDoc[f];
      const has = typeof v === 'string' ? !!v : (Array.isArray(v) && v.length > 0);
      if (has) clear[f] = Array.isArray(v) ? [] : '';
    });
    if (fileIds.length > 0) {
      await cloud.deleteFile({ fileList: fileIds });
    }
    if (Object.keys(clear).length > 0) {
      await db.collection('events').doc(eventDoc._id).update({ data: clear });
    }
    return fileIds.length;
  } catch (e) {
    return 0;
  }
}

// ─── Post-event reports ────────────────────────────────────────────────────
// Two report kinds are frozen the moment an event closes (admin button or
// lazy auto-close), replicating what the admin UI builds today:
//   listReport    — the guest list as the page shows it: header (title, club,
//                   arrived / waiting / total) + rows Name / Promoter /
//                   Arrival, in the page's section order;
//   promoterReport— an exact server-side copy of the Export button's rollup
//                   (per-person invited counts by section, presence stars,
//                   roster of present internals) — do not reshape it.
// Stored as ONE doc per event in `reports` (deterministic id, replaced on
// rebuild — closing again just refreshes it). Failures never block closing.
async function ensureReportsCollection(db) {
  try { await db.createCollection('reports'); } catch (e) { /* already exists */ }
}

// Same normalization as the admin app's utils/phoneMatch.js: digits only,
// collapsed to the last 11 so +86 prefixes match plain local numbers.
function normalizePhoneKey(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length > 11 ? digits.slice(-11) : digits;
}

const regTimeMs = (r) => {
  const t = dateFieldToMs(r && r.checkedInAt);
  return t || NaN;
};

// Arrival-order comparator (server twin of the clients' compareArrival):
// checkedInAt is primary, the bare "HH:MM" arrivedAt string is the legacy
// fallback when either side lacks the timestamp.
function cmpArrivalServer(a, b) {
  const ta = regTimeMs(a);
  const tb = regTimeMs(b);
  if (!isNaN(ta) && !isNaN(tb)) return ta - tb;
  const sa = (a && a.arrivedAt) || '';
  const sb = (b && b.arrivedAt) || '';
  return sa < sb ? -1 : (sa > sb ? 1 : 0);
}

async function buildEventReports(db, eventDoc) {
  const eventId = eventDoc && eventDoc._id;
  if (!eventId) return { ok: false };
  try {
    await ensureReportsCollection(db);

    // Every registration of the event, whitelisted, phones healed (legacy
    // rows) — the same read model the admin list page renders from.
    const regs = [];
    for (let offset = 0; offset < 50000; offset += 1000) {
      const res = await db.collection('registrations')
        .where({ eventId })
        .orderBy('promoterName', 'asc')
        .orderBy('_id', 'asc')
        .skip(offset)
        .limit(1000)
        .field(REG_FIELDS)
        .get();
      if (!res || !Array.isArray(res.data)) throw new Error('Incomplete report registrations');
      const page = res.data;
      regs.push(...page);
      if (page.length < 1000) break;
      if (offset + 1000 >= 50000) throw new Error('Report registration limit reached');
    }
    const healed = await healGuestPhones(db, regs);
    regs.forEach(r => { r.phone = r.guestPhone || healed[r._openid] || ''; });

    // Rosters for the presence/badge logic (inputs mirroring exportCSV).
    const [staffRes, promotersRes] = await Promise.all([
      db.collection('staff')
        .field({ _id: true, name: true, role: true, phone: true, workedEventIds: true })
        .limit(1000)
        .get(),
      db.collection('promoters')
        .field({ _id: true, name: true, phone: true, attendedEventIds: true })
        .limit(1000)
        .get()
    ]);
    const staffList = staffRes.data || [];
    const promoters = promotersRes.data || [];
    const dutyStaff = staffList.filter(s => (s.workedEventIds || []).indexOf(eventId) !== -1);

    // Arrival order + capacity groups — the same math the admin page runs.
    const p = Number(eventDoc.partyCapacity) || 0;
    const ap = Number(eventDoc.afterPartyCapacity) || 0;
    const lap = Number(eventDoc.lateAfterPartyCapacity) || 0;
    const arrived = regs.filter(r => r.arrivedAt).sort(cmpArrivalServer).map((g, i) => {
      const num = i + 1;
      let group = '';
      if (p > 0 && num <= p) group = 'P';
      else if (ap > 0 && num <= p + ap) group = 'AP';
      else if (lap > 0 && num <= p + ap + lap) group = 'LAP';
      return { g, num, group };
    });
    const pending = regs.filter(r => !r.arrivedAt);

    // ── Report 1: the list as the page shows it ──
    // Paid guests carry a [PAID] suffix on their name — visible in the
    // downloaded file with no client-side changes needed.
    const sectionLabels = { P: 'Party', AP: 'After Party', LAP: 'Late After Party', '': 'Extra' };
    const nameOf = (r) => (r.guestName || '') + (r.paid ? ' [PAID]' : '');
    const listRows = [];
    ['P', 'AP', 'LAP', ''].forEach(tag => {
      arrived.filter(a => a.group === tag).forEach(a => {
        listRows.push({
          section: sectionLabels[tag],
          position: a.num,
          name: nameOf(a.g),
          promoter: a.g.promoterName || '',
          arrival: a.g.arrivedAt || ''
        });
      });
    });
    pending.forEach(r => {
      listRows.push({ section: 'Waiting', position: 0, name: nameOf(r), promoter: r.promoterName || '', arrival: '' });
    });
    const listReport = {
      header: {
        title: eventDoc.title || '',
        venue: eventDoc.venueName || '',
        arrived: arrived.length,
        waiting: pending.length,
        total: regs.length
      },
      rows: listRows
    };

    // ── Report 2: exact replica of the admin Export button's rollup ──
    const normName = (n) => (n || '').toLowerCase().trim();
    const presentPromoters = new Set(
      promoters.filter(pr => (pr.attendedEventIds || []).indexOf(eventId) !== -1).map(pr => normName(pr.name))
    );
    const countByPromoter = (guests) => {
      const map = {};
      guests.forEach(g => {
        const key = g.promoterName || '—';
        if (!(key in map)) map[key] = 0;
        if (normName(g.guestName) === normName(key)) return // self-attendance, not an invited guest
        map[key]++;
      });
      return Object.entries(map).sort((a, b) => b[1] - a[1]);
    };
    const flatArrived = arrived.map(a => Object.assign({}, a.g, { group: a.group }));
    const byGroup = (tag) => flatArrived.filter(g =>
      tag === '' ? (g.group !== 'P' && g.group !== 'AP' && g.group !== 'LAP') : g.group === tag);
    const partyGuests = byGroup('P');
    const apGuests = byGroup('AP');
    const lapGuests = byGroup('LAP');
    const extraGuests = byGroup('');
    const dutyNames = new Set(dutyStaff.map(s => normName(s.name)));
    const staffPhones = new Set(
      staffList.filter(s => s.role !== 'admin').map(s => normalizePhoneKey(s.phone)).filter(Boolean)
    );
    const promoterPhones = new Set(
      promoters.map(pr => normalizePhoneKey(pr.phone)).filter(Boolean)
    );
    const internalPresent = new Set(dutyNames);
    flatArrived.forEach(g => {
      if (staffPhones.has(normalizePhoneKey(g.phone)) || promoterPhones.has(normalizePhoneKey(g.phone))) {
        internalPresent.add(normName(g.guestName));
      }
    });
    const totalByPromoter = {};
    flatArrived.forEach(g => {
      const key = normName(g.promoterName);
      if (key && key !== '—') totalByPromoter[key] = (totalByPromoter[key] || 0) + 1;
    });
    const starred = new Set();
    const presenceRoster = [];
    const seenRoster = new Set();
    const pushRoster = (name) => {
      const key = normName(name);
      if (!key || seenRoster.has(key)) return
      seenRoster.add(key);
      presenceRoster.push(name);
    };
    dutyStaff.forEach(s => pushRoster(s.name));
    flatArrived.forEach(g => {
      if (staffPhones.has(normalizePhoneKey(g.phone)) || promoterPhones.has(normalizePhoneKey(g.phone))) {
        pushRoster(g.guestName);
      }
    });
    const shortDate = eventDoc.date ? String(eventDoc.date).split('-').slice(1).reverse().join('/') : '';
    const rows = [];
    rows.push([eventDoc.title || '']);
    rows.push([eventDoc.venueName || '']);
    if (shortDate) rows.push([shortDate]);
    rows.push([]);
    const addSection = (title, guests, includeDuty) => {
      rows.push([title]);
      if (includeDuty) {
        // Present-but-invited-nobody internals: acknowledged once here.
        presenceRoster.forEach(name => {
          const key = normName(name);
          if ((totalByPromoter[key] || 0) > 0) return;
          rows.push([name + ' *']);
          starred.add(key);
        });
      }
      countByPromoter(guests).forEach(([name, count]) => {
        const key = normName(name);
        const isPresent = internalPresent.has(key) || presentPromoters.has(key);
        let marker = '';
        if (isPresent && !starred.has(key)) {
          marker = ' *';
          starred.add(key);
        }
        rows.push(count > 0 ? [name + marker, count] : [name + marker]);
      });
    };
    if (dutyStaff.length > 0 || partyGuests.length > 0) addSection('Party', partyGuests, true);
    if (apGuests.length > 0) { rows.push([]); addSection('After Party', apGuests, false); }
    if (lapGuests.length > 0) { rows.push([]); addSection('Late After Party', lapGuests, false); }
    if (extraGuests.length > 0) { rows.push([]); addSection('Extra', extraGuests, false); }

    const reportFields = {
        eventId,
        eventTitle: eventDoc.title || '',
        venueName: eventDoc.venueName || '',
        eventDate: eventDoc.date || '',
        closedAt: db.serverDate(),
        listReport,
        promoterReport: { rows },
        paidTicketsReport: regs.filter(r => r.paid).map(r => ({
          guestName: r.guestName || '',
          promoterName: r.promoterName || ''
        }))
      };
    // Field-level update cannot erase an archive appended after this report
    // was read. Insert for a missing document is atomic; a competing creator
    // makes this attempt fail closed and the next retry updates its fields.
    const reportId = 'r_' + eventId;
    const existingReport = await db.collection('reports').where({ _id: reportId }).limit(1).get();
    if (existingReport.data.length) {
      const changed = await db.collection('reports').where({ _id: reportId }).update({ data: reportFields });
      if (!changed || !changed.stats || changed.stats.updated !== 1) throw new Error('REPORT_WRITE_CONFLICT');
    } else {
      await db.collection('reports').add({ data: Object.assign({ _id: reportId }, reportFields) });
    }
    return { ok: true, total: regs.length };
  } catch (e) {
    console.error('buildEventReports failed:', e && e.message);
    return { ok: false };
  }
}

// Report 3 archive for one closed event (activityArchive.archiveEvent): snapshot
// the live history rows → build the XLSX → upload → download and verify →
// record it → only then delete exactly those verified rows. Never throws; the
// result says whether the archive exists and what was purged.
async function refreshActivityReport(eventId) {
  try {
    const result = await activityArchive.archiveEvent(cloud, db, eventId);
    console.log('[activity-archive]', JSON.stringify({ eventId, purged: result.purged, remaining: result.remaining,
      added: result.added, parts: result.record.parts.length, purgeEnabled: result.purgeEnabled }));
    return Object.assign({ ok: true }, result);
  } catch (e) {
    console.warn('[activity-archive] deferred', eventId, e && e.message);
    return { ok: false, code: 'ARCHIVE_FAILED' };
  }
}

// Timer sweep (server-only invocation, see exports.main). Registrations are
// retained — published Wallet/Counter clients still read them directly — so the
// sweep archives, verifies and then removes only each closed event's operational
// history rows. Bounded per run; an event that keeps failing is backed off for a
// day so it cannot starve the rest of the queue.
async function archiveClosedEvents(db) {
  const started = Date.now();
  const _ = db.command;
  const res = await db.collection('events').where(_.and([
    { isClosed: true }, { activityArchived: _.neq(true) }, { deleting: _.neq(true) },
    _.or([{ activityArchiveError: _.exists(false) }, { 'activityArchiveError.at': _.lt(started - 86400000) }])
  ])).orderBy('closedAt', 'asc').limit(20).field({ _id: true }).get();
  const ids = (res && Array.isArray(res.data) ? res.data : []).map(e => e._id);
  let archived = 0, deferred = 0, purged = 0;
  for (const eventId of ids) {
    if (Date.now() - started > 35000) { deferred++; continue; }
    const r = await refreshActivityReport(eventId);
    if (r.ok) { archived++; purged += r.purged; continue; }
    deferred++;
    if (r.code !== 'ARCHIVE_BUSY') {
      await db.collection('events').doc(eventId).update({ data: { activityArchiveError: { code: r.code, at: Date.now() } } }).catch(() => {});
    }
  }
  return { success: true, candidates: ids.length, archived, deferred, purged, registrationsRetained: true };
}

// Paged archive read for the History UI (admin only). The archived rows are the
// verified Report 3 parts; rows still live (written after the last archive run,
// or left behind by a failed purge) are merged on top. A closed event without an
// archive gets one now; anything that cannot be verified is refused — the live
// timeline is never passed off as the complete archive.
async function serveActivityReport(eventId, request) {
  if (!activityArchive.validEventId(eventId)) return { success: false, message: 'Forbidden' };
  let archive = await activityArchive.archivedEventRows(cloud, db, eventId);
  const liveCount = await db.collection(activityArchive.HISTORY).where({ eventId }).count();
  if (!liveCount || typeof liveCount.total !== 'number') return { success: false, message: 'Activity archive unavailable', code: 'ARCHIVE_READ_FAILED' };
  const archivedEvent = archive.record && archive.ready
    ? (await db.collection('events').doc(eventId).get()).data : null;
  if (archive.record && archive.ready &&
      (request.refresh === true || archivedEvent && archivedEvent.activityArchived === false ||
       activityArchive.PURGE_ENABLED && liveCount.total > 0)) {
    await refreshActivityReport(eventId);
    archive = await activityArchive.archivedEventRows(cloud, db, eventId);
  }
  if (!archive.record) {
    const evRes = await db.collection('events').where({ _id: eventId }).limit(1).get();
    const ev = evRes && Array.isArray(evRes.data) ? evRes.data[0] : null;
    if (!ev || !ev.isClosed || ev.deleting) return { success: false, message: 'Event is not closed' };
    const r = await refreshActivityReport(eventId);
    if (!r.ok) return { success: false, message: 'Activity archive unavailable', code: r.code };
    archive = await activityArchive.archivedEventRows(cloud, db, eventId);
  }
  if (!archive.ready) return { success: false, message: 'Activity archive unavailable', code: archive.error || 'ARCHIVE_INCOMPLETE' };
  const byId = new Map(archive.rows.slice().sort(activityArchive.newestFirst).map(r => [r._id, r]));
  const live = await activityArchive.collect(db, eventId);
  live.forEach(r => byId.set(r._id, r));
  const merged = [...byId.values()].sort(activityArchive.newestFirst);
  const offset = Math.max(0, Math.min(100000, Number(request.offset) || 0));
  const limit = Math.max(1, Math.min(50, Number(request.limit) || 20));
  return { success: true, report: activityArchive.publicRecord(archive.record), data: merged.slice(offset, offset + limit),
    nextOffset: offset + Math.min(limit, Math.max(0, merged.length - offset)), hasMore: offset + limit < merged.length,
    total: merged.length, archivedRows: archive.rows.length, liveRows: live.length };
}

// Report 3 as the stored workbook, in base64 chunks through this authenticated
// action: the file never becomes client-downloadable and no fileID is exposed.
// Every chunk is served from a copy that was re-downloaded and re-verified.
const ACTIVITY_REPORT_CHUNK = 384 * 1024;
async function serveActivityReportFile(eventId, request) {
  if (!activityArchive.validEventId(eventId)) return { success: false, message: 'Forbidden' };
  if (!request.offset) {
    const refreshed = await serveActivityReport(eventId, { refresh: false });
    if (!refreshed.success) return refreshed;
  }
  const archive = await activityArchive.archivedEventRows(cloud, db, eventId);
  if (!archive.ready || !archive.record) return { success: false, message: 'Report 3 unavailable', code: archive.error || 'ARCHIVE_MISSING' };
  const bytes = await activityArchive.verifiedReport3(cloud, archive.record);
  if (bytes.length > 16 * 1024 * 1024) return { success: false, message: 'Report 3 too large to transfer' };
  const offset = Math.max(0, Math.min(bytes.length, Number(request.offset) || 0));
  const end = Math.min(bytes.length, offset + ACTIVITY_REPORT_CHUNK);
  return { success: true, data: bytes.slice(offset, end).toString('base64'), offset, nextOffset: end,
    total: bytes.length, done: end >= bytes.length, fileName: activityArchive.reportFileName(archive.record),
    sha256: archive.record.report3.sha256 };
}

// Compatible event-deletion hotfix: no auth, environment or payment changes.
async function deleteEventSafely(db, targetId, context, caller) {
  const startedAt = Date.now();
  const budgetMs = 40000;
  const batchSize = 100;
  const maxBatches = 50;
  // Keep financial preflight even though linked registrations now block deletion.
  const financialFields = REG_FINANCIAL_FIELDS.slice();
  const projection = { _id: true, eventId: true };
  financialFields.forEach(key => { projection[key] = true; });
  const operationId = require('crypto').randomBytes(12).toString('hex');
  let ownsGate = false;

  function fail(code, message) {
    const error = new Error(message);
    error.code = code;
    throw error;
  }

  function budget() {
    if (Date.now() - startedAt >= budgetMs) {
      fail('EVENT_DELETE_RETRY', 'Deletion reached its safe time budget. Please retry.');
    }
  }

  const financial = row => isFinancialRegistration(row);

  async function ensureNoOrders() {
    budget();
    const result = await db.collection('orders').where({ eventId: targetId }).count();
    if (!result || typeof result.total !== 'number') {
      fail('EVENT_DELETE_UNVERIFIED', 'Could not verify linked payment orders. Nothing will be deleted.');
    }
    if (result.total > 0) {
      fail('EVENT_HAS_PAYMENT_ORDERS',
        'This event has payment orders. Resolve purchases/refunds before permanent deletion. Orders and payments were not changed.');
    }
  }

  async function ensureNoPaidTickets() {
    let offset = 0;
    let pages = 0;
    while (true) {
      budget();
      const result = await db.collection('registrations').where({ eventId: targetId })
        .orderBy('_id', 'asc').skip(offset).field(projection).limit(batchSize).get();
      const rows = result.data;
      if (!Array.isArray(rows)) fail('EVENT_DELETE_UNVERIFIED', 'Could not verify event tickets.');
      if (!rows.length) return;
      if (pages >= maxBatches) fail('EVENT_DELETE_LIMIT', 'Too many tickets for a safe single deletion. No tickets have been removed.');
      if (rows.some(financial)) {
        fail('EVENT_HAS_PAID_TICKETS',
          'This event has paid or financial ticket records, including TEST tickets marked paid. Resolve them before permanent deletion. Purchased tickets were not deleted.');
      }
      offset += rows.length;
      pages++;
    }
  }


  try {
    if (typeof targetId !== 'string' || !targetId) fail('INVALID_EVENT_ID', 'No valid event ID provided.');
    // Financial preflight happens BEFORE closing or deleting anything. Fail
    // closed on unavailable collections/queries; never guess a zero count.
    await ensureNoOrders();
    await ensureNoPaidTickets();
    const verifiedArchive = await activityArchive.archivedEventRows(cloud, db, targetId);
    if (!verifiedArchive || !verifiedArchive.ready)
      fail('EVENT_DELETE_ARCHIVE_REQUIRED', 'Close the event and verify Report 3 before permanent deletion.');
    await activityArchive.verifiedReport3(cloud, verifiedArchive.record);
    const existing = await db.collection('events').where({ _id: targetId }).limit(1).get();
    if (!Array.isArray(existing.data)) fail('EVENT_DELETE_UNVERIFIED', 'Could not read the event.');
    const eventDoc = existing.data[0];
    if (eventDoc) {
      // Existing createOrder rejects isClosed, but an earlier request can
      // still finish for up to its runtime. Paid inventory requires a stable
      // closed window before removing the event; do not change payments.
      const toMillis = value => {
        if (value && typeof value === 'object' && '$date' in value) value = value.$date;
        const parsed = value instanceof Date ? value.getTime()
          : typeof value === 'number' ? value : Date.parse(value);
        return Number.isFinite(parsed) ? parsed : 0;
      };
      const closedSince = Math.max(toMillis(eventDoc.closedAt), toMillis(eventDoc.updatedAt),
        Number(eventDoc.deletionClosedAtMs) || 0);
      const hasPaidInventory = eventDoc.isPaid === true || eventDoc.hasPaidPackages === true ||
        [].concat(eventDoc.tickets || [], eventDoc.paidPackages || []).some(ticket => ticket && Number(ticket.price) > 0);
      const stableClosure = eventDoc.isClosed === true && closedSince > 0 && Date.now() - closedSince >= 65000;
      const selector = { _id: targetId };
      if (eventDoc.deleting === true) {
        if (Number(eventDoc.deletionStartedAtMs) > Date.now() - 65000) {
          fail('EVENT_DELETE_IN_PROGRESS', 'Another deletion is in progress. Please retry in a minute.');
        }
        selector.deleting = true;
        selector.deletionStartedAtMs = Object.prototype.hasOwnProperty.call(eventDoc, 'deletionStartedAtMs')
          ? eventDoc.deletionStartedAtMs : db.command.exists(false);
      } else {
        selector.deleting = db.command.neq(true);
      }
      const gated = await db.collection('events').where(selector).update({ data: {
        deleting: true, isClosed: true, deletionOperationId: operationId,
        // Without closedAt, the existing archival sweep treats a fresh
        // closure as already due. Preserve a real closure timestamp.
        closedAt: eventDoc.isClosed === true && eventDoc.closedAt ? eventDoc.closedAt : db.serverDate(),
        deletionClosedAtMs: eventDoc.isClosed === true && closedSince > 0 ? closedSince : Date.now(),
        deletionStartedAtMs: Date.now(), updatedAt: db.serverDate()
      } });
      if (!gated.stats || gated.stats.updated !== 1) {
        fail('EVENT_DELETE_RETRY', 'The event changed before deletion. Please retry.');
      }
      ownsGate = true;
      if (hasPaidInventory && !stableClosure) {
        fail('EVENT_DELETE_WAIT', 'Ticket sales are now closed. Retry deletion after 65 seconds so in-flight payment requests can finish. No tickets were removed.');
      }
    }
    await ensureNoOrders();
    await ensureNoPaidTickets();
    // Published Wallet clients still read registrations. Never remove them as
    // a side effect of deleting an event until their archival migration ships.
    const tickets = await db.collection('registrations').where({ eventId: targetId }).count();
    if (!tickets || typeof tickets.total !== 'number')
      fail('EVENT_DELETE_UNVERIFIED', 'Could not verify linked registrations.');
    if (tickets.total) fail('EVENT_DELETE_HAS_REGISTRATIONS', 'Preserve registrations until their archive and client migration are verified.');
    await ensureNoOrders();
    await ensureNoPaidTickets();
    budget();
    const deletionAuditId = activityHistory.id();
    await db.runTransaction(async tx => {
      const snapshot = (await tx.collection('events').doc(targetId).get()).data;
      if (!snapshot) return;
      if (ownsGate && snapshot.deletionOperationId !== operationId) fail('EVENT_DELETE_RETRY', 'Deletion gate changed.');
      const linked = await tx.collection('registrations').where({ eventId: targetId }).count();
      if (!linked || linked.total !== 0) fail('EVENT_DELETE_HAS_REGISTRATIONS', 'Linked registrations must be preserved.');
      await tx.collection('events').doc(targetId).remove();
      await activityHistory.append(tx, db, 'EVENT_DELETED', caller, null, snapshot,
        { _id: targetId, name: snapshot.title }, {}, deletionAuditId);
    });

    const [events, registrations] = await Promise.all([
      db.collection('events').where({ _id: targetId }).count(),
      db.collection('registrations').where({ eventId: targetId }).count()
    ]);
    if (!events || events.total !== 0 || !registrations || registrations.total !== 0) {
      fail('EVENT_DELETE_UNVERIFIED', 'Event deletion is not complete. Please retry; success was not confirmed.');
    }
    return { success: true, removedEvent: true,
      removedRegistrations: 0,
      remainingEvents: 0, remainingRegistrations: 0 };
  } catch (error) {
    // Leave ordinary closure in place, but release OUR deleting marker so a
    // paid order can still recover its ticket through the existing healer.
    if (ownsGate) {
      await db.collection('events').where({ _id: targetId, deletionOperationId: operationId })
        .update({ data: { deleting: false, deletionOperationId: '', deletionStartedAtMs: 0 } })
        .catch(() => {});
    }
    const code = error.code || 'EVENT_DELETE_FAILED';
    const message = code + ': ' + String(error.message || 'Event deletion failed.');
    const requestId = context && (context.request_id || context.requestId);
    console.error('[event-delete]', { eventId: targetId, code, message, requestId });
    return { success: false, code, error: message, message, ...(requestId ? { requestId } : {}) };
  }
}

exports.main = async (event, context) => {
  // Scheduled trigger (timer): keep-warm + the 7-day archival sweep in one
  // cheap call. Timer invocations carry no caller identity, so this runs
  // BEFORE the staff gate below.
  // A REAL timer invocation carries no caller identity; a client call does
  // (OPENID/FROM_OPENID) — so a spoofed {Type:'Timer'} payload from the app
  // side falls through to the auth gate instead of running the archival.
  const wxCtx = cloud.getWXContext();
  if ((event.Type === 'Timer' || event.triggerName) && !wxCtx.OPENID && !wxCtx.FROM_OPENID) {
    return archiveClosedEvents(db);
  }

  const { action, id, eventId, status } = event;

  const caller = await getCallerStaff(db);
  if (!caller) {
    return { success: false, message: 'Unauthorized' };
  }
  const COUNTER_ALLOWED_ACTIONS = ['getAssignedEvent', 'getRegistrations', 'getPromoters', 'getEventPromoters', 'getPromoterGuests', 'markAttendance', 'uncheckGuest', 'issueCheckinToken', 'beginCounterSession', 'restoreCounterSession', 'heartbeatCounterSession', 'endCounterSession'];
  if (caller.role !== 'admin' && !COUNTER_ALLOWED_ACTIONS.includes(action)) {
    return { success: false, message: 'Forbidden' };
  }
  if (action === 'getAssignedEvent') {
    if (caller.role !== 'counter') return { success: false, message: 'Forbidden' };
    try {
      const found = await db.collection('events').where({ counterStaffId: caller._id, status: 'active' }).limit(20).get();
      if (!found || !Array.isArray(found.data) || found.data.length >= 20)
        return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Cannot verify assigned events' };
      const active = found.data.filter(ev => !eventHasEnded(ev));
      const now = Date.now();
      const current = active.filter(ev => { const slot = eventRange(ev); return slot && slot.start <= now && now < slot.end; });
      if (current.length > 1) return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Overlapping assigned events' };
      const ev = current[0] || active.sort((a, b) => eventRange(a).start - eventRange(b).start)[0];
      if (!ev) return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Ask your administrator to assign an active event' };
      const venue = (await db.collection('venues').doc(ev.venueId).get()).data;
      if (!venue) return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Assigned venue unavailable' };
      return { success: true, event: { _id: ev._id, title: ev.title, date: ev.date,
        startTime: ev.startTime, endTime: ev.endTime, venueId: ev.venueId, venueName: ev.venueName },
        venue: { _id: venue._id, name: venue.name,
          geolocationVerification: geofence.isEnabled(venue) } };
    } catch (_) { return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Assigned event unavailable' }; }
  }
  if (action === 'historyVenues' || action === 'historyEvents' || action === 'historyTimeline' || action === 'historySessions' ||
      action === 'getEventActivityReport' || action === 'getEventActivityReportFile' || action === 'verifyActivityArchive') {
    if (caller.role !== 'admin') return { success: false, message: 'Forbidden' };
    try {
      // Read-only integrity check of a stored archive: parts, workbook, totals.
      if (action === 'verifyActivityArchive') {
        try { return Object.assign({ success: true }, await activityArchive.verifyEventArchive(cloud, db, eventId)); }
        catch (e) { return { success: false, code: 'ARCHIVE_UNVERIFIED', message: 'Archive verification failed' }; }
      }
      if (action === 'historyVenues') return await activityHistory.venuePage(db, event);
      if (action === 'historyEvents') return await activityHistory.eventPage(db, event);
      if (action === 'getEventActivityReport') return await serveActivityReport(eventId, event);
      if (action === 'getEventActivityReportFile') return await serveActivityReportFile(eventId, event);
      // Archived sessions (Report 3 parts) for the venue's most recently archived
      // events are merged with live ones; the bound is reported as archivedOmitted.
      if (action === 'historySessions') {
        const archive = await activityArchive.archivedVenueRows(cloud, db, event.venueId === '__global__' ? '' : event.venueId, '');
        return await activityHistory.sessions(db, event, archive, activityArchive.summarizeSession);
      }
      // Event timeline: verified archive parts merged with the live rows.
      const archive = event.eventId ? await activityArchive.archivedEventRows(cloud, db, event.eventId) : null;
      let timelineRequest = event;
      if (event.eventId && !event.venueId) {
        const ev = await db.collection('events').doc(event.eventId).get();
        timelineRequest = { ...event, venueId: ev && ev.data && ev.data.venueId || archive && archive.record && archive.record.venueId || '' };
      }
      return await activityHistory.timeline(db, timelineRequest, archive);
    } catch (e) {
      console.warn('[history]', action, e && e.message);
      return { success: false, message: 'History unavailable' };
    }
  }
  if (action === 'beginCounterSession') return counterSession.begin(db, caller, event.password, event.eventId, event.location);
  if (action === 'prepareCounterVenue') {
    return { success: false, code: 'EVENT_UNASSIGNED', message: 'Use your assigned event' };
  }
  if (action === 'heartbeatCounterSession') {
    const valid = await counterSession.validate(db, caller, event.counterSession, event.eventId, true);
    return valid.success ? { success: true } : valid;
  }
  if (action === 'restoreCounterSession') {
    if (caller.role !== 'counter') return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
    const valid = await counterSession.validate(db, caller, event.counterSession);
    if (!valid.success) return valid;
    const ev = valid.event;
    return { success: true, venue: { _id: valid.venue._id, name: valid.venue.name },
      event: { _id: ev._id, title: ev.title, date: ev.date, startTime: ev.startTime,
        endTime: ev.endTime, venueId: ev.venueId, venueName: ev.venueName,
        partyCapacity: ev.partyCapacity, afterPartyCapacity: ev.afterPartyCapacity,
        lateAfterPartyCapacity: ev.lateAfterPartyCapacity } };
  }
  if (action === 'endCounterSession') return counterSession.release(db, caller, event.counterSession);
  if (action === 'getCounterSession' || action === 'forceCounterLogout') {
    if (caller.role !== 'admin' || !id) return { success: false, message: 'Forbidden' };
    const doc = await db.collection('venues').doc(id).get().catch(() => null);
    const venue = doc && doc.data;
    if (!venue) return { success: false, message: 'Venue not found' };
    const current = venue.counterSession;
    const sessionEvent = current && current.eventId &&
      await db.collection('events').doc(current.eventId).get().catch(() => null);
    if (action === 'getCounterSession') return { success: true, session: current &&
      current.version === (venue.passwordVersion || 0) && sessionEvent && !eventHasEnded(sessionEvent.data)
      ? { staffName: current.staffName, startedAt: current.startedAt, lastActiveAt: current.lastActiveAt,
          eventTitle: current.eventTitle, eventId: current.eventId } : null };
    if (current) {
      const auditId = require('crypto').randomBytes(16).toString('hex');
      try {
        return await db.runTransaction(async tx => {
          const live = (await tx.collection('venues').doc(id).get()).data;
          if (!live || !live.counterSession || live.counterSession.idHash !== current.idHash) throw new Error('Session changed; refresh');
          await tx.collection('venues').doc(id).update({ data: { counterSession: db.command.remove() } });
          await tx.collection('counter_session_history').doc(auditId).set({ data:
            counterSession.auditData(db, 'COUNTER_FORCE_LOGOUT', live, null, { adminId: caller._id, adminName: caller.name,
              eventId: current.eventId, eventTitle: current.eventTitle, sessionId: current.idHash,
              reason: 'admin', result: 'success' }) });
          return { success: true };
        });
      } catch (_) { return { success: false, message: 'Session changed or history unavailable; refresh' }; }
    }
    return { success: true };
  }
  if (caller.role === 'counter' && action !== 'beginCounterSession') {
    {
      const scopeEventId = event.eventId || null;
      const valid = await counterSession.validate(db, caller, event.counterSession, scopeEventId);
      if (!valid.success) return valid;
      if (action === 'getRegistrations' && event.eventId !== valid.session.eventId) return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
      if (action === 'getEvents' && event.venueName !== valid.venue.name) return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
      if (['uncheckGuest'].includes(action)) {
        const reg = await db.collection('registrations').doc(event.registrationId).get().catch(() => null);
        if (!reg || !reg.data || reg.data.eventId !== valid.session.eventId) return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
      }
    }
  }

  // GET TEMP FILE URLS (resolves cloud:// IDs server-side for any user)
  if (action === 'getTempFileURLs') {
    try {
      const { fileList } = event;
      if (!fileList || fileList.length === 0) return { success: true, urlMap: {} };
      const res = await cloud.getTempFileURL({ fileList });
      const urlMap = {};
      res.fileList.forEach(f => { if (f.tempFileURL) urlMap[f.fileID] = f.tempFileURL; });
      return { success: true, urlMap };
    } catch (e) {
      return safeError(e);
    }
  }

  // GET ALL GUESTS (from guests collection) — LEGACY BRIDGE.
  // Ships the roster in ONE reply, which stopped fitting the ~1MB callFunction
  // cap once the guest base passed a few thousand ("Load failed" on All
  // Guests / Promoters). The paged replacement is getGuestsPage below; this
  // action stays only for the published app until its upload and now returns
  // at most the newest 2000 rows (comfortably under the cap), with hasMore
  // flagging truncation.
  if (action === 'getAllGuests') {
    try {
      const BATCH = 1000;
      const MAX_ROWS = 2000;
      const data = [];
      const seen = new Set();
      let exhausted = false;
      for (let batch = 0; batch < 50 && data.length < MAX_ROWS; batch++) {
        const res = await db.collection('guests')
          .orderBy('createdAt', 'desc')
          .skip(batch * BATCH)
          .limit(BATCH)
          .field({
            _id: true,
            nickName: true,
            phone: true,
            promoCode: true,
            promoterId: true,
            promoterName: true,
            createdAt: true
          })
          .get();
        const page = res.data || [];
        page.forEach(g => {
          if (!seen.has(g._id)) {
            seen.add(g._id);
            data.push(g);
          }
        });
        if (page.length < BATCH) { exhausted = true; break; }
      }

      return {
        success: true,
        data,
        total: data.length,
        hasMore: !exhausted
      }
    } catch (e) {
      return safeError(e);
    }
  }

  // GET GUESTS PAGE — the paged All-Guests read. Search (name OR phone,
  // case-insensitive contains) and the promoter filter (by promoterId) run
  // SERVER-side so they cover the whole roster, not just the loaded page;
  // each reply carries one small page plus the filtered total. Fields stay
  // whitelisted so a page's size is bounded no matter how the roster grows.
  if (action === 'getGuestsPage') {
    try {
      const _ = db.command;
      const OFFSET = Math.max(Number(event.offset) || 0, 0);
      const LIMIT = Math.min(Math.max(Number(event.limit) || 200, 1), 1000);
      const search = String(event.search || '').trim();
      // Escape regex metacharacters — user input must never become a pattern.
      const esc = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const conds = [];
      // Phone search: digits only, last 11 (CN mobile), so "+86 138…" and
      // "138…" hit the same rows without regex cost.
      const digits = search.replace(/\D/g, '').slice(-11);
      if (event.promoterId !== undefined && event.promoterId !== null) {
        conds.push({ promoterId: event.promoterId });
      }
      if (digits && digits === search.replace(/\D/g, '')) {
        conds.push(_.or([{ phone: db.RegExp({ regexp: digits, options: '' }) },
          { guestPhone: db.RegExp({ regexp: digits, options: '' }) }]));
      } else if (esc) {
        const re = db.RegExp({ regexp: esc, options: 'i' });
        conds.push(_.or([{ nickName: re }, { phone: re }, { guestName: re }]));
      }
      const where = conds.length === 0 ? {} : (conds.length === 1 ? conds[0] : _.and(conds));
      const [pageRes, countRes] = await Promise.all([
        db.collection('guests')
          .where(where)
          .orderBy('createdAt', 'desc')
          .skip(OFFSET)
          .limit(LIMIT)
          .field({
            _id: true,
            nickName: true,
            phone: true,
            promoCode: true,
            promoterId: true,
            promoterName: true,
            createdAt: true
          })
          .get(),
        db.collection('guests').where(where).count()
      ]);
      const data = pageRes.data || [];
      const total = (countRes && countRes.total) || 0;
      return { success: true, data, total, hasMore: OFFSET + data.length < total };
    } catch (e) {
      return safeError(e);
    }
  }

  // GET PROMOTER GUEST COUNTS — per-promoter guest totals without shipping
  // the roster: a promoterId/promoCode-only scan (tiny rows) walked in
  // 1000-doc batches, counted server-side. counts keys on promoterId;
  // codeCounts keys on the UPPER-cased promoCode for legacy rows written
  // before promoterId was stored — the same matching the promoter page did
  // client-side over the full roster.
  if (action === 'getPromoterGuestCounts') {
    try {
      const counts = {};
      const codeCounts = {};
      const BATCH = 1000;
      for (let offset = 0; offset < 100000; offset += BATCH) {
        const res = await db.collection('guests')
          .field({ promoterId: true, promoCode: true })
          .skip(offset)
          .limit(BATCH)
          .get();
        const docs = res.data || [];
        docs.forEach(g => {
          if (g.promoterId) counts[g.promoterId] = (counts[g.promoterId] || 0) + 1;
          const code = (g.promoCode || '').toUpperCase();
          if (code) codeCounts[code] = (codeCounts[code] || 0) + 1;
        });
        if (docs.length < BATCH) break;
      }
      return { success: true, counts, codeCounts };
    } catch (e) {
      return safeError(e);
    }
  }

  // GET EVENTS — the ONLY way the client may list events. A query issued from the
  // miniprogram client is hard-capped at 20 docs no matter what .limit() says; only a
  // cloud function gets the 1000 ceiling. Ordered ascending, that cap returned the
  // OLDEST 20 events and today's event never arrived (calendar page, counter workspace).
  // Params are all optional and combine: dateFrom/dateTo (inclusive range), dateGte
  // (lower bound only), venueName (exact).
  if (action === 'getEvents') {
    try {
      const { dateFrom, dateTo, dateGte, venueName } = event;
      const _ = db.command;
      const where = {};
      if (venueName) where.venueName = venueName;
      if (dateFrom && dateTo) where.date = _.gte(dateFrom).and(_.lte(dateTo));
      else if (dateFrom) where.date = _.gte(dateFrom);
      else if (dateTo) where.date = _.lte(dateTo);
      else if (dateGte) where.date = _.gte(dateGte);
      const res = await db.collection('events')
        .where(where)
        .orderBy('date', 'asc')
        .limit(1000)
        .get();
      return { success: true, data: res.data || [] };
    } catch (e) {
      return safeError(e);
    }
  }

  // GET REGISTRATIONS (paginated)
  if (action === 'getRegistrations') {
    try {
      const _ = db.command;
      // Pagination: the joined payload (registration + phone) grew past the
      // ~1MB callFunction reply cap on big events, failing the WHOLE call and
      // blanking the admin page. Heavy docs are now served page by page
      // (orderBy promoterName is stable, so skip/limit pages append cleanly),
      // and guestAvatar — the single longest field, unused by every list UI —
      // is projected out: ~1000 docs fit comfortably under the cap with it
      // gone. Two tiny extras keep the page's global numbers honest: the
      // total count and the arrival timestamps of every arrived guest.
      const PAGE_LIMIT = Math.min(Math.max(Number(event.limit) || 1000, 1), 1000);
      const OFFSET = Math.max(Number(event.offset) || 0, 0);

      // DELTA MODE — liveSync-driven refreshes. Only rows touched since the
      // caller's last sync travel back (server clock — every response of
      // this action carries serverNow), plus the tiny globals the pages
      // rebuild their views from. One check-in = one row over the wire
      // instead of the whole guest list. The change channel is the write
      // timestamps (createdAt/scannedAt/checkedInAt/updatedAt); anything
      // outside it (legacy un-checkes) is caught by the clients' periodic
      // FULL refresh, which stays the safety net.
      const SINCE = Number(event.since) || 0;
      if (SINCE > 0) {
        const sinceDate = new Date(SINCE);
        const [changedRes, eventRes, dutyStaffRes, countRes, arrivedTimesRes, promNamesRes] = await Promise.all([
          db.collection('registrations')
            .where(_.and([
              { eventId: event.eventId },
              _.or([
                { createdAt: _.gt(sinceDate) },
                { scannedAt: _.gt(sinceDate) },
                { checkedInAt: _.gt(sinceDate) },
                { updatedAt: _.gt(sinceDate) }
              ])
            ]))
            .limit(500)
            .field(REG_FIELDS)
            .get(),
          db.collection('events').doc(event.eventId).get().catch(() => ({ data: {} })),
          db.collection('staff')
            .where({ workedEventIds: event.eventId })
            .field({ _id: true, name: true })
            .get()
            .catch(() => ({ data: [] })),
          db.collection('registrations').where({ eventId: event.eventId }).count(),
          db.collection('registrations')
            .where({ eventId: event.eventId, arrivedAt: _.exists(true) })
            .field({ arrivedAt: true, checkedInAt: true })
            .limit(1000)
            .get(),
          db.collection('registrations')
            .where({ eventId: event.eventId })
            .field({ promoterName: true })
            .limit(1000)
            .get()
        ]);
        const changed = changedRes.data || [];
        // The 500-row cap is not a complete delta. Force clients to reload
        // rather than advancing their cursor past unseen registrations.
        if (changed.length === 500) return { success: false, code: 'DELTA_OVERFLOW' };
        const healedPhones = await healGuestPhones(db, changed);
        const data = changed.map(r => Object.assign({}, r, { phone: r.guestPhone || healedPhones[r._openid] || '' }));
        return {
          success: true,
          delta: true,
          changed: data,
          event: eventRes.data,
          dutyStaff: dutyStaffRes.data || [],
          total: (countRes && countRes.total) || 0,
          promoterNames: [...new Set(
            (promNamesRes.data || []).map(r => r.promoterName).filter(Boolean)
          )].sort(),
          arrivedTimes: (arrivedTimesRes.data || [])
            .filter(r => r.arrivedAt)
            .map(r => ({ arrivedAt: r.arrivedAt || '', checkedInAt: r.checkedInAt || null })),
          serverNow: Date.now(),
          hasMore: false
        };
      }

      const [regsRes, eventRes, dutyStaffRes, countRes] = await Promise.all([
        db.collection('registrations')
          .where({ eventId: event.eventId })
          .orderBy('promoterName', 'asc')
          .orderBy('_id', 'asc')
          .skip(OFFSET)
          .limit(PAGE_LIMIT)
          .field(REG_FIELDS)
          .get(),
        // A missing/stale event doc must not take the whole response down —
        // the list itself is still perfectly renderable.
        db.collection('events').doc(event.eventId).get().catch(() => ({ data: {} })),
        // Staff who worked this event (workedEventIds is the sole source of truth) —
        // returned server-side so the client never reads the staff collection directly.
        db.collection('staff')
          .where({ workedEventIds: event.eventId })
          .field({ _id: true, name: true })
          .get()
          .catch(() => ({ data: [] })),
        db.collection('registrations').where({ eventId: event.eventId }).count()
      ]);
      const regs = regsRes.data || [];
      const total = (countRes && countRes.total) || 0;

      // Keep the event's stored guest counter exact for free — this count()
      // happens anyway; syncing it here costs zero extra queries (the read
      // side is attachGuestCounts in getEventsWithGuestCounts).
      if (eventRes.data && eventRes.data.guestCount !== total) {
        await db.collection('events').doc(event.eventId).update({
          data: { guestCount: total, guestCountSyncedAt: db.serverDate() }
        }).catch(() => {});
      }

      // Single-page fast path: when this ONE response already carries every
      // registration of the event (offset 0 and the page covers the total),
      // the two extra event-wide scans below are pure duplicates — derive the
      // arrival timestamps and the distinct promoter names from the docs
      // already in hand. That halves the heavy queries on exactly the events
      // the admin opens most (≤1000 guests), which matters while the function
      // still runs under a tight timeout. The scans stay for genuinely
      // paginated events, where the client assembles pages across calls.
      let arrivedTimes;
      let promoterNames;
      if (OFFSET === 0 && regs.length >= total) {
        arrivedTimes = regs
          .filter(r => r.arrivedAt)
          .map(r => ({ arrivedAt: r.arrivedAt || '', checkedInAt: r.checkedInAt || null }));
        promoterNames = [...new Set(regs.map(r => r.promoterName).filter(Boolean))].sort();
      } else {
        const [arrivedTimesRes, promNamesRes] = await Promise.all([
          db.collection('registrations')
            .where({ eventId: event.eventId, arrivedAt: _.exists(true) })
            .field({ arrivedAt: true, checkedInAt: true })
            .limit(1000)
            .get(),
          // Distinct promoter names for the filter chips — a names-only scan,
          // so the chip bar is COMPLETE from the first response regardless of
          // how many heavy registration docs are loaded/paginated.
          db.collection('registrations')
            .where({ eventId: event.eventId })
            .field({ promoterName: true })
            .limit(1000)
            .get()
        ]);
        // Truthiness filter: uncheckGuest leaves arrivedAt:null behind, which
        // _.exists(true) still matches — those rows must not count as arrivals.
        arrivedTimes = (arrivedTimesRes.data || [])
          .filter(r => r.arrivedAt)
          .map(r => ({ arrivedAt: r.arrivedAt || '', checkedInAt: r.checkedInAt || null }));
        promoterNames = [...new Set(
          (promNamesRes.data || []).map(r => r.promoterName).filter(Boolean)
        )].sort();
      }

      // Attach the phone (invisible STAFF/PROMOTER badge key, XLS presence
      // stars). Served from the registration's own guestPhone snapshot; rows
      // that predate the snapshot are healed from the guest profile once and
      // written back (see healGuestPhones) — no per-call join with the
      // ever-growing guests collection.
      const healedPhones = await healGuestPhones(db, regs);
      const data = regs.map(r => Object.assign({}, r, { phone: r.guestPhone || healedPhones[r._openid] || '' }));

      return {
        success: true,
        data,
        event: eventRes.data,
        dutyStaff: dutyStaffRes.data || [],
        total,
        promoterNames,
        arrivedTimes,
        hasMore: OFFSET + regs.length < total,
        // Server clock for the clients' delta cursor (see the since branch
        // above) — client clocks must never gate server-written timestamps.
        serverNow: Date.now()
      };
    } catch (e) {
      return safeError(e);
    }
  }

  // GET EVENT PROMOTERS — the chip roster as its OWN lightweight request, so
  // the chips render before any heavy guest page is fetched (names-only scan,
  // exactly one small query). getRegistrations keeps returning promoterNames
  // for backward compatibility with the published app.
  if (action === 'getEventPromoters') {
    try {
      if (!eventId) return { success: false, message: 'No eventId' };
      const res = await db.collection('registrations')
        .where({ eventId })
        .field({ promoterName: true })
        .limit(1000)
        .get();
      const promoterNames = [...new Set(
        (res.data || []).map(r => r.promoterName).filter(Boolean)
      )].sort();
      return { success: true, promoterNames };
    } catch (e) {
      return safeError(e);
    }
  }

  // GET PROMOTER GUESTS — every registration of ONE promoter on ONE event.
  // This is the completeness guarantee behind the promoter chips: the answer
  // is a server query scoped by (eventId, promoterName), never "whatever page
  // of the list happens to be loaded" — it stays complete when the list UIs
  // move to paged browsing.
  if (action === 'getPromoterGuests') {
    try {
      const { promoterName } = event;
      if (!eventId || !promoterName) return { success: false, message: 'No eventId or promoterName' };
      const res = await db.collection('registrations')
        .where({ eventId, promoterName })
        .orderBy('createdAt', 'asc')
        .limit(1000)
        .field(REG_FIELDS)
        .get();
      const regs = res.data || [];
      const healedPhones = await healGuestPhones(db, regs);
      const data = regs.map(r => Object.assign({}, r, { phone: r.guestPhone || healedPhones[r._openid] || '' }));
      return { success: true, data, total: data.length };
    } catch (e) {
      return safeError(e);
    }
  }

  // GET PROMOTERS
  if (action === 'getPromoters') {
    try {
      // Explicit limit: an unbounded .get() silently caps the result set, which
      // truncated the "Change Promoter" sheet to the first handful of promoters.
      // The limit is what makes this return the full roster.
      const res = await db.collection('promoters').orderBy('createdAt', 'desc').limit(1000).get();
      return { success: true, data: res.data };
    } catch (e) {
      return safeError(e);
    }
  }

  // UPDATE PROMOTER STATUS
  if (action === 'updatePromoterStatus') {
    try {
      await db.collection('promoters').doc(id).update({
        data: { status, updatedAt: db.serverDate() }
      });
      return { success: true };
    } catch (e) {
      return safeError(e);
    }
  }

  // UPDATE PROMOTER (name and/or code and/or phone)
  if (action === 'updatePromoter') {
    try {
      const { name, promoCode, phone } = event;
      if (!name && !promoCode && phone === undefined) return { success: false, message: 'Nothing to update' };
      if (promoCode) {
        const existing = await db.collection('promoters').where({ promoCode }).get();
        const taken = existing.data.filter(p => p._id !== id);
        if (taken.length > 0) return { success: false, message: 'Promo code already taken' };
      }
      // Read the current doc first so we know whether the name ACTUALLY changed —
      // no rename (or no name in the payload) means no cascade and no wasted writes.
      let oldName = '';
      try {
        const current = await db.collection('promoters').doc(id).get();
        oldName = (current.data && current.data.name) || '';
      } catch (e) {
        oldName = '';
      }
      const renamed = !!name && name !== oldName;

      const data = { updatedAt: db.serverDate() };
      if (name) data.name = name;
      if (promoCode) data.promoCode = promoCode;
      if (phone !== undefined) data.phone = phone;
      await db.collection('promoters').doc(id).update({ data });

      // CASCADE THE RENAME — promoterName is denormalized into guests and
      // registrations, and every grouping/count in the admin + counter UI compares
      // that STRING (work.js, guests.js, event-guests.js). Left alone, a rename
      // splits the promoter's guest group in two and breaks the event report's
      // invited-guest counts.
      //
      // ALL history is rewritten here, closed/past events included: a rename means
      // the same person changed their name, so every record should carry one
      // consistent name. This deliberately differs from updateGuestPromoter below,
      // which only rewrites UPCOMING events — that action REASSIGNS a guest to a
      // DIFFERENT promoter, so rewriting history there would falsify past
      // attribution. Same-person rename vs. different-person reassignment.
      //
      // Isolated: a failure here must never fail the promoters-doc rename above.
      let updatedGuests = 0;
      let updatedRegistrations = 0;
      if (renamed) {
        const _ = db.command;
        // .where().update() writes at most 1000 docs per call and registrations can
        // be far larger. Selecting on "promoterName is not yet the new name" means
        // every pass shrinks its own match set, so looping until stats.updated is 0
        // converges without a cursor. Capped at 50 passes (50k docs) so a bad
        // selector can never spin forever.
        const cascade = async (collectionName, selector) => {
          let total = 0;
          for (let pass = 0; pass < 50; pass++) {
            const res = await db.collection(collectionName).where(selector).update({
              data: { promoterName: name }
            });
            const n = (res.stats && res.stats.updated) || 0;
            total += n;
            if (n === 0) break;
          }
          return total;
        };

        // Match by promoterId, never by the old name: the id still matches records
        // that are already inconsistent, and it cannot catch a different promoter
        // who happens to share the name.
        try {
          updatedGuests += await cascade('guests', { promoterId: id, promoterName: _.neq(name) });
          updatedRegistrations += await cascade('registrations', { promoterId: id, promoterName: _.neq(name) });
        } catch (e) {
          console.error('updatePromoter: promoterId cascade failed', e);
        }

        // Legacy rows only: docs written before promoterId was stored alongside
        // promoterName have no id to match on, so exact old-name match is the only
        // handle left. Scoped to docs with a missing/empty promoterId so a namesake
        // promoter's records can never be caught. promoterId is deliberately NOT
        // backfilled here — a name match is not proof of ownership.
        if (oldName) {
          const legacy = _.or([
            { promoterName: oldName, promoterId: _.exists(false) },
            { promoterName: oldName, promoterId: '' }
          ]);
          try {
            updatedGuests += await cascade('guests', legacy);
            updatedRegistrations += await cascade('registrations', legacy);
          } catch (e) {
            console.error('updatePromoter: legacy name cascade failed', e);
          }
        }
      }

      return { success: true, updatedGuests, updatedRegistrations };
    } catch (e) {
      return safeError(e);
    }
  }

  // DELETE PROMOTER — guests referencing this promoter must be reassigned first
  // (or explicitly unassigned), never silently orphaned. Two-phase: called without
  // reassignToPromoterId, this refuses and reports affectedCount so the client can
  // prompt for a replacement; called again with reassignToPromoterId (a promoter
  // _id, or '' to mean "no replacement"), it reassigns then deletes.
  if (action === 'deletePromoter') {
    try {
      if (!id) return { success: false, message: 'No ID provided' };
      const { reassignToPromoterId } = event;

      const affected = await db.collection('guests').where({ promoterId: id }).field({ _id: true }).limit(1000).get();
      const affectedCount = (affected.data || []).length;

      if (affectedCount > 0 && reassignToPromoterId === undefined) {
        // Caller hasn't decided yet — refuse and report how many guests are affected
        // so the client can prompt for a replacement (or explicit unassignment).
        return { success: false, requiresReassignment: true, affectedCount };
      }

      if (affectedCount > 0) {
        // promoCode moves with promoterId/promoterName — the All Guests filter groups
        // by promoCode, so a stale code would keep the guest under the deleted promoter.
        let newName = '';
        let newCode = '';
        if (reassignToPromoterId) {
          const target = await db.collection('promoters').doc(reassignToPromoterId).get();
          newName = (target.data && target.data.name) || '';
          newCode = (target.data && target.data.promoCode) || '';
        }
        await Promise.all(
          affected.data.map(g => db.collection('guests').doc(g._id).update({
            data: { promoterId: reassignToPromoterId || '', promoterName: newName, promoCode: newCode }
          }))
        );
      }

      await db.collection('promoters').doc(id).remove();
      return { success: true, reassignedCount: affectedCount };
    } catch (e) {
      return safeError(e);
    }
  }

  // ISSUE CHECK-IN TOKEN — called by the counter's QR overlay. The token binds
  // ONE event (the one the counter is working, identified by the event doc
  // existing — no venue cross-check needed, the workspace is already inside
  // the venue session) and expires in CHECKIN_TTL_SEC. Guests scan it, the
  // guest app validates via clientAuth — see the shared-secret note above.
  if (action === 'issueCheckinToken') {
    try {
      if (!eventId) return { success: false, message: 'No eventId' };
      // Confirm the event exists (and echo its title for the overlay header).
      const evRes = await db.collection('events').doc(eventId).get().catch(() => null);
      if (!evRes || !evRes.data) return { success: false, message: 'Event not found' };
      const exp = Math.floor(Date.now() / 1000) + CHECKIN_TTL_SEC;
      return {
        success: true,
        token: createCheckinToken(eventId, exp),
        expiresAt: exp,
        ttl: CHECKIN_TTL_SEC,
        eventTitle: evRes.data.title || ''
      };
    } catch (e) {
      return safeError(e);
    }
  }

  // MARK ATTENDANCE — unified staff/promoter "physically present at this event" toggle,
  // used by the counter's guest-list view. Read-then-write (not db.command.push/pull)
  // deliberately, to avoid edge cases with a field that may not exist yet on older docs.
  if (action === 'markAttendance') {
    try {
      const { targetType, targetId, eventId, present } = event;
      if (!targetType || !targetId || !eventId) return { success: false, message: 'Missing params' };
      const collectionName = targetType === 'staff' ? 'staff' : 'promoters';
      const fieldName = targetType === 'staff' ? 'workedEventIds' : 'attendedEventIds';
      if (caller.role === 'counter' && event.counterSession) {
        return counterSession.mutate(db, caller, event.counterSession, eventId, async tx => {
          const row = (await tx.collection(collectionName).doc(targetId).get()).data;
          if (!row) throw new Error('Target not found');
          const currentIds = row[fieldName] || [];
          const nextIds = present ? (currentIds.includes(eventId) ? currentIds : [...currentIds, eventId])
            : currentIds.filter(value => value !== eventId);
          await tx.collection(collectionName).doc(targetId).update({ data: { [fieldName]: nextIds } });
          return { success: true };
        });
      }
      const doc = await db.collection(collectionName).doc(targetId).get();
      const current = (doc.data && doc.data[fieldName]) || [];
      let next;
      if (present) {
        next = current.includes(eventId) ? current : [...current, eventId];
      } else {
        next = current.filter(id => id !== eventId);
      }
      await db.collection(collectionName).doc(targetId).update({ data: { [fieldName]: next } });
      return { success: true };
    } catch (e) {
      return safeError(e);
    }
  }

  // SAVE EVENT (create or update)
  if (action === 'saveEvent') {
    try {
      const { id, eventData } = event;
      if (!eventData) return { success: false, message: 'No event data' };
      const historyId = activityHistory.id();
      if (id) {
        await db.runTransaction(async tx => {
          const before = (await tx.collection('events').doc(id).get()).data;
          if (!before) throw exposed('Event not found');
          await assignment.validateAssignee(tx, eventData.counterStaffId);
          await assignment.validateSchedule(tx, db, eventData, id);
          const after = { ...before, ...eventData, _id: id };
          const diff = activityHistory.changes(before, after);
          await tx.collection('events').doc(id).update({ data: { ...eventData, updatedAt: db.serverDate() } });
          if (Object.keys(diff).length) await activityHistory.append(tx, db, 'EVENT_UPDATED', caller, null, after,
            { _id: id, name: after.title }, { details: diff }, historyId);
        });
        return { success: true, id };
      } else {
        return await db.runTransaction(async tx => {
          await assignment.validateAssignee(tx, eventData.counterStaffId);
          await assignment.validateSchedule(tx, db, eventData);
          const res = await tx.collection('events').add({ data: {
            ...eventData, status: 'active', createdAt: db.serverDate(), updatedAt: db.serverDate()
          } });
          const created = { ...eventData, _id: res._id };
          await activityHistory.append(tx, db, 'EVENT_CREATED', caller, null, created,
            { _id: res._id, name: created.title }, {}, historyId);
          return { success: true, id: res._id };
        });
      }
    } catch (e) {
      return safeError(e);
    }
  }

  // DELETE EVENT
  if (action === 'deleteEvent') {
    return deleteEventSafely(db, eventId || id, context, caller);
  }

  // UNCHECK GUEST
  if (action === 'uncheckGuest') {
    try {
      const { registrationId } = event;
      if (!registrationId) return { success: false, message: 'No registrationId' };
      if (caller.role === 'counter' && event.counterSession) {
        const target = await db.collection('registrations').doc(registrationId).get().catch(() => null);
        if (!target || !target.data) return { success: false, message: 'Registration not found' };
        return counterSession.mutate(db, caller, event.counterSession, target.data.eventId, async (tx, session, venue) => {
            const reg = (await tx.collection('registrations').doc(registrationId).get()).data;
            if (!reg || reg.eventId !== session.eventId) throw new Error('COUNTER_SESSION_INVALID');
            await tx.collection('registrations').doc(registrationId).update({
              data: { arrivedAt: null, checkedInAt: null, scannedAt: null, updatedAt: db.serverDate() }
            });
            if (reg.arrivedAt || reg.scannedAt) await activityHistory.append(tx, db, 'GUEST_UNCHECKED', caller, null,
              { _id: reg.eventId, title: reg.eventTitle, venueId: venue && venue._id, venueName: venue && venue.name },
              { _id: registrationId, name: reg.guestName }, { sessionId: session.idHash },
              activityHistory.id());
            return { success: true };
          });
      }
      const historyId = activityHistory.id();
      let correctedEventId = '';
      await db.runTransaction(async tx => {
        const reg = (await tx.collection('registrations').doc(registrationId).get()).data;
        if (!reg) throw new Error('Registration not found');
        correctedEventId = reg.eventId;
        const ev = (await tx.collection('events').doc(reg.eventId).get()).data;
        if (!ev || ev.archived || (ev.isClosed && (!ev.closedAt ||
          Date.now() - new Date(ev.closedAt.$date || ev.closedAt).getTime() > 7 * 86400000))) {
          throw new Error('Event amendment window closed');
        }
        if (!reg.arrivedAt && !reg.checkedInAt && !reg.scannedAt) return;
        await tx.collection('registrations').doc(registrationId).update({
          data: { arrivedAt: null, checkedInAt: null, scannedAt: null, updatedAt: db.serverDate() }
        });
        await activityHistory.append(tx, db, 'GUEST_UNCHECKED', caller, null,
          Object.assign({ _id: reg.eventId }, ev), { _id: registrationId, name: reg.guestName },
          { registrationId, guestId: reg._openid || '', reason: caller.role + '_correction',
            before: { arrivedAt: reg.arrivedAt || null, scanned: !!reg.scannedAt },
            after: { arrivedAt: null, scanned: false } }, historyId);
      });
      // A closed event's Report 3 is rebuilt so the correction is archived and the
      // live row removed again; on failure the row simply stays live until the next run.
      const ev = await db.collection('events').doc(correctedEventId).get().catch(() => null);
      if (ev && ev.data && (ev.data.isClosed || ev.data.activityArchived)) await refreshActivityReport(correctedEventId);
      return { success: true };
    } catch (e) {
      return safeError(e);
    }
  }

  // CREATE PROMOTER
  if (action === 'createPromoter') {
    try {
      const { name, promoCode, phone } = event;
      if (!name || !promoCode) {
        return { success: false, message: 'Name and promo code required' };
      }
      const existing = await db.collection('promoters').where({ promoCode }).get();
      if (existing.data.length > 0) {
        return { success: false, message: 'Promo code already taken' };
      }
      const res = await db.collection('promoters').add({
        data: {
          name,
          promoCode,
          phone: (phone || '').trim(),
          avatarUrl: '',
          status: 'approved',
          totalGuests: 0,
          createdAt: db.serverDate(),
          updatedAt: db.serverDate()
        }
      });
      return { success: true, promoterId: res._id };
    } catch (e) {
      return safeError(e);
    }
  }

  // VERIFY VENUE PASSWORD — counter door-login (caller is already a logged-in staff
  // member, enforced by the getCallerStaff gate above). Returns only id + name;
  // never echoes the password back to the client.
  if (action === 'verifyVenuePassword') {
    return counterSession.result('EVENT_UNASSIGNED', 'Use your assigned event');
    try {
      const { password } = event;
      const code = (password || '').trim();
      if (!code) return { success: false, message: 'Invalid password' };
      const res = await db.collection('venues').where({ password: code }).limit(1).get();
      if (!res.data || res.data.length === 0) {
        return { success: false, message: 'Invalid password' };
      }
      const venue = res.data[0];
      return { success: true, venue: { _id: venue._id, name: venue.name } };
    } catch (e) {
      return safeError(e);
    }
  }

  // GET VENUES — admin venue management (venue-list / venue-edit / event-edit).
  // Admin-only (not in COUNTER_ALLOWED_ACTIONS). Includes the password field because
  // the admin UI displays and edits it. Replaces direct client reads of the collection
  // so it can be locked down to no-client-access.
  if (action === 'getVenues') {
    try {
      if (id) {
        const res = await db.collection('venues').doc(id).get();
        return { success: true, data: res.data ? [res.data] : [] };
      }
      // Same unbounded-.get() cap as getPromoters — the venue list must not truncate.
      const res = await db.collection('venues').limit(1000).get();
      return { success: true, data: res.data || [] };
    } catch (e) {
      return safeError(e);
    }
  }

  // VENUE GALLERY — admin edits photos of a venue from its card. `add` /
  // `remove` carry cloud:// fileIDs; removed files are also deleted from
  // storage so the gallery never leaves orphaned junk behind. This is the
  // data source of the guest app's Gallery tiles (getVenueGalleries in
  // clientAuth).
  if (action === 'updateVenueGallery') {
    try {
      const { id, add, remove } = event;
      if (!id) return { success: false, message: 'No venue id' };
      const addList = Array.isArray(add) ? add.filter(Boolean) : [];
      const removeList = Array.isArray(remove) ? remove.filter(Boolean) : [];
      const docRes = await db.collection('venues').doc(id).get();
      const current = Array.isArray(docRes.data && docRes.data.galleryImages) ? docRes.data.galleryImages : [];
      let next = current.filter(f => removeList.indexOf(f) === -1);
      addList.forEach(f => { if (next.indexOf(f) === -1) next.push(f); });
      await db.collection('venues').doc(id).update({
        data: { galleryImages: next, updatedAt: db.serverDate() }
      });
      if (removeList.length > 0) {
        await cloud.deleteFile({ fileList: removeList }).catch(() => {});
      }
      return { success: true, galleryImages: next };
    } catch (e) {
      return safeError(e);
    }
  }

  // SAVE VENUE (create or update)
  if (action === 'saveVenue') {
    try {
      const { name, password, address, latitude, longitude } = event;
      if (!name || !password) return { success: false, message: 'Name and password required' };
      const lat = Number(latitude || 0);
      const lng = Number(longitude || 0);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180)
        return { success: false, message: 'Invalid venue coordinates' };
      const fence = event.geofence === undefined ? null : geofence.sanitizeConfig(event.geofence, { latitude: lat, longitude: lng });
      if (fence && !fence.ok) return { success: false, message: fence.message };
      const venueData = {
        name: name.trim(),
        password: password.trim(),
        address: address || '',
        latitude: lat,
        longitude: lng,
        ...(fence ? { geofence: fence.config } : {}),
        updatedAt: db.serverDate()
      };
      if (id) {
        const existingRes = await db.collection('venues').doc(id).get();
        const existing = existingRes.data;
        if (!existing) return { success: false, message: 'Venue not found' };
        if (existing.password !== venueData.password) {
          const auditId = require('crypto').randomBytes(16).toString('hex');
          await db.runTransaction(async tx => {
            const live = (await tx.collection('venues').doc(id).get()).data;
            if (!live || live.password !== existing.password || live.passwordVersion !== existing.passwordVersion) throw new Error('Venue changed; refresh');
            await tx.collection('venues').doc(id).update({ data: {
              ...venueData, passwordVersion: (live.passwordVersion || 0) + 1,
              revokedCounterSessionHash: live.counterSession && live.counterSession.idHash || '',
              counterSession: db.command.remove()
            } });
            await tx.collection('counter_session_history').doc(auditId).set({ data:
              counterSession.auditData(db, 'VENUE_PASSWORD_CHANGED', live, null, { adminId: caller._id, adminName: caller.name,
                eventId: live.counterSession && live.counterSession.eventId,
                eventTitle: live.counterSession && live.counterSession.eventTitle,
                sessionId: live.counterSession && live.counterSession.idHash,
                reason: 'password_changed', result: 'success' }) });
          });
        } else {
          await db.collection('venues').doc(id).update({ data: venueData });
        }
        return { success: true, id };
      } else {
        const res = await db.collection('venues').add({ data: { ...venueData, createdAt: db.serverDate() } });
        return { success: true, id: res._id };
      }
    } catch (e) {
      return safeError(e);
    }
  }

  // DELETE VENUE
  if (action === 'deleteVenue') {
    try {
      if (!id) return { success: false, message: 'No ID provided' };
      const auditId = activityHistory.id();
      await db.runTransaction(async tx => {
        const venue = (await tx.collection('venues').doc(id).get()).data;
        if (!venue) return;
        await tx.collection('venues').doc(id).remove();
        await activityHistory.append(tx, db, 'VENUE_DELETED', caller, venue, null,
          { _id: id, name: venue.name }, {}, auditId);
      });
      return { success: true };
    } catch (e) {
      return safeError(e);
    }
  }

  // ─── One-shot hygiene actions (admin-only) ─────────────────────────────────
  //
  // CLEANUP ORPHAN REGISTRATIONS — removes registrations whose eventId points
  // to a deleted event. Those rows are dead tickets in guests' My List: the
  // event page can't load, and they pollute counts. dryRun=true only reports.
  //
  // Safety rules (all three were missing before):
  //  • The live-event set is read COMPLETELY. Closed/archived event stubs are
  //    kept forever, so a single 1000-row page soon excludes real events — and
  //    every registration of an event past that page was classified "orphan".
  //  • Payment records are never bulk-deleted (isFinancialRegistration); they
  //    are reported for manual reconciliation.
  //  • Each candidate is re-verified against `events` right before removal
  //    (batched `_id in [...]` query — an unreadable answer aborts the whole
  //    run instead of guessing that the event is gone).
  if (action === 'cleanupOrphanRegistrations') {
    // No financial-order verification or atomic history for this legacy
    // bulk action. Never execute its destructive branch on production rows.
    if (!event.dryRun) return { success: false, code: 'REVIEW_REQUIRED', message: 'Orphan cleanup is dry-run only until orders and audit can be verified' };
    try {
      const liveIds = new Set();
      const scannedEvents = await scanCollection(db, 'events', { _id: true }, e => liveIds.add(e._id));
      const orphans = [];
      const scannedRegistrations = await scanCollection(db, 'registrations',
        Object.assign({ _id: true, eventId: true, eventTitle: true, guestName: true }, regFinancialProjection()),
        r => { if (!liveIds.has(r.eventId)) orphans.push(r); });
      // Rows without an eventId can never resolve to any event, so they are
      // orphans by construction; the financial guard still applies.
      const removable = orphans.filter(r => !isFinancialRegistration(r));
      const protectedCount = orphans.length - removable.length;
      if (event.dryRun) {
        return { success: true, dryRun: true, orphanCount: orphans.length, protectedCount,
          scannedEvents, scannedRegistrations,
          sample: removable.slice(0, 10).map(r => ({ eventTitle: r.eventTitle || '—', guestName: r.guestName || '' })) };
      }
      // Fail-closed re-verification: chunk the candidate event ids, ask the
      // events collection which ones exist NOW. A query failure throws and
      // nothing is deleted.
      const _ = db.command;
      const stillLive = new Set();
      const candidateEventIds = [...new Set(removable.map(r => r.eventId).filter(Boolean))];
      for (let i = 0; i < candidateEventIds.length; i += 100) {
        const chunk = candidateEventIds.slice(i, i + 100);
        const res = await db.collection('events').where({ _id: _.in(chunk) }).field({ _id: true }).get();
        if (!Array.isArray(res.data)) throw new Error('Could not verify orphan event ids. Nothing was deleted.');
        res.data.forEach(e => stillLive.add(e._id));
      }
      let removed = 0;
      let failed = 0;
      let skippedLive = 0;
      for (const r of removable) {
        if (stillLive.has(r.eventId)) { skippedLive++; continue; }
        try {
          const out = await db.collection('registrations').doc(r._id).remove();
          if (out && out.stats && out.stats.removed === 1) removed++;
          else failed++;
        } catch (e) { failed++; }
      }
      return { success: failed === 0, removed, failed, skippedLive, protectedCount, orphanCount: orphans.length,
        ...(failed ? { message: failed + ' orphan registration(s) could not be removed; re-run to retry.' } : {}) };
    } catch (e) {
      return safeError(e);
    }
  }

  // DEDUPE REGISTRATIONS — one registration per (event, guest). Rows written
  // before the deterministic-_id fix could double up on a double-tap/retry.
  // dryRun reports.
  //
  // Which row survives, and which groups are left alone:
  //  • Rows WITHOUT an _openid are skipped entirely. Keying them on "?"
  //    collapsed every anonymous row of an event (walk-ins, promoter-entered
  //    guests) into ONE group and deleted all but the first.
  //  • The canonical row is `eventId + '_' + openid` — the id payments and the
  //    guest app both read/write (free→paid upgrade, QR scan, re-registration).
  //    When it exists it survives, so the next write lands on it instead of
  //    re-creating the duplicate. Otherwise the "best" row survives: not
  //    cancelled, then arrivedAt/checkedInAt, then scannedAt, then earliest
  //    createdAt (the previous rule).
  //  • Groups touching money are reported, never auto-resolved: a paid row on
  //    a legacy id, or two paid rows, needs a human (refund/merge decision).
  //    The one safe case — canonical paid row plus non-financial legacy
  //    duplicates — is cleaned, since that is exactly the free→paid upgrade
  //    the deterministic id was introduced for.
  //  • A group is skipped when the survivor lacks an arrival mark that a
  //    duplicate carries: dedupe must never delete the only check-in record.
  if (action === 'dedupeRegistrations') {
    if (!event.dryRun) return { success: false, code: 'REVIEW_REQUIRED', message: 'Dedupe is dry-run only until orders and audit can be verified' };
    try {
      const byKey = {};
      let skippedWithoutIdentity = 0;
      const scanned = await scanCollection(db, 'registrations',
        Object.assign({ _id: true, _openid: true, eventId: true, eventTitle: true, guestName: true,
          arrivedAt: true, scannedAt: true, checkedInAt: true, createdAt: true }, regFinancialProjection()),
        r => {
          if (!r._openid || !r.eventId) { skippedWithoutIdentity++; return; }
          const key = r.eventId + '|' + r._openid;
          (byKey[key] = byKey[key] || []).push(r);
        });
      const isCancelled = r => String(r.status || '').toLowerCase() === 'cancelled';
      const hasArrival = r => !!(r.arrivedAt || r.checkedInAt || r.scannedAt);
      const rank = (r) => (isCancelled(r) ? 0 : 4) + (r.arrivedAt || r.checkedInAt ? 3 : 0) + (r.scannedAt ? 2 : 0);
      const createdMs = (r) => {
        const v = r.createdAt;
        const raw = (typeof v === 'object' && v !== null && v.$date !== undefined) ? v.$date : v;
        const t = new Date(raw).getTime();
        return isNaN(t) ? Infinity : t;
      };
      const remove = [];
      const affectedEventIds = new Set();
      let collapsedGroups = 0;
      let protectedGroups = 0;
      let needsMerge = 0;
      Object.values(byKey).forEach(list => {
        if (list.length < 2) return;
        const canonicalId = list[0].eventId + '_' + list[0]._openid;
        const canonical = list.find(r => r._id === canonicalId);
        let keep;
        if (canonical) {
          if (list.some(r => r._id !== canonicalId && isFinancialRegistration(r))) { protectedGroups++; return; }
          keep = canonical;
        } else {
          if (list.some(isFinancialRegistration)) { protectedGroups++; return; }
          keep = list.slice().sort((a, b) => rank(b) - rank(a) || createdMs(a) - createdMs(b))[0];
        }
        const others = list.filter(r => r._id !== keep._id);
        // A cancelled survivor next to a live duplicate is a conflict, not a dup.
        if (isCancelled(keep) && others.some(r => !isCancelled(r))) { needsMerge++; return; }
        if (!hasArrival(keep) && others.some(hasArrival)) { needsMerge++; return; }
        others.forEach(r => { remove.push(r); affectedEventIds.add(r.eventId); });
        collapsedGroups++;
      });
      if (event.dryRun) {
        return { success: true, dryRun: true, duplicateDocs: remove.length, duplicateGroups: collapsedGroups,
          protectedGroups, needsMerge, skippedWithoutIdentity, scanned,
          sample: remove.slice(0, 10).map(r => ({ eventTitle: r.eventTitle || '—', guestName: r.guestName || '' })) };
      }
      let removed = 0;
      let failed = 0;
      for (const r of remove) {
        try {
          const out = await db.collection('registrations').doc(r._id).remove();
          if (out && out.stats && out.stats.removed === 1) removed++;
          else failed++;
        } catch (e) { failed++; }
      }
      // Removed duplicates mean stored guest counters are now overstated —
      // recount every affected event once so the Events tab heals immediately.
      // Runs even when some removals failed: the count must reflect what is
      // actually gone, not what the run intended.
      for (const evId of affectedEventIds) {
        try {
          const cnt = await db.collection('registrations').where({ eventId: evId }).count();
          await db.collection('events').doc(evId).update({
            data: { guestCount: cnt.total || 0, guestCountSyncedAt: db.serverDate() }
          }).catch(() => {});
        } catch (e) { /* lazy recount covers this elsewhere */ }
      }
      return { success: failed === 0, removed, failed, protectedGroups, needsMerge, skippedWithoutIdentity,
        ...(failed ? { message: failed + ' duplicate(s) could not be removed; re-run to retry.' } : {}) };
    } catch (e) {
      return safeError(e);
    }
  }

  // BACKFILL GUEST NAMES — registrations store a guestName snapshot taken at
  // signup; rows written while the name was lost to the nickname-input race
  // (or by since-deleted nameless profiles) show blank in every list. Patch
  // them from the CURRENT guest profile of the same openid. dryRun reports.
  if (action === 'backfillGuestNames') {
    try {
      const nameByOpenid = {};
      const GBATCH = 1000;
      for (let offset = 0; offset < 50000; offset += GBATCH) {
        const guestsRes = await db.collection('guests')
          .field({ _openid: true, nickName: true })
          .skip(offset)
          .limit(GBATCH)
          .get();
        const gDocs = guestsRes.data || [];
        gDocs.forEach(g => {
          if (g.nickName && String(g.nickName).trim() && g._openid) {
            nameByOpenid[g._openid] = String(g.nickName).trim();
          }
        });
        if (gDocs.length < GBATCH) break;
      }
      const fixes = [];
      const BATCH = 1000;
      for (let offset = 0; offset < 50000; offset += BATCH) {
        const res = await db.collection('registrations')
          .field({ _id: true, _openid: true, guestName: true })
          .skip(offset)
          .limit(BATCH)
          .get();
        const docs = res.data || [];
        docs.forEach(r => {
          const name = nameByOpenid[r._openid];
          if (name && (!r.guestName || !String(r.guestName).trim())) fixes.push({ _id: r._id, name });
        });
        if (docs.length < BATCH) break;
      }
      if (event.dryRun) {
        return { success: true, dryRun: true, fixableCount: fixes.length };
      }
      for (const f of fixes) {
        await db.collection('registrations').doc(f._id).update({ data: { guestName: f.name } });
      }
      return { success: true, patched: fixes.length };
    } catch (e) {
      return safeError(e);
    }
  }

  // BACKFILL PHONE KEYS — guests.phoneKey is the indexed, international-safe
  // identity clientAuth's phoneLookup matches on; rows written before it
  // existed carry no key. Cursor scan (no skip/offset), dry-run unless
  // apply === true, and each write re-checks that the key is still absent.
  // The owner creates the guests(phoneKey) index separately; nothing is
  // deleted and no other field is touched.
  if (action === 'backfillPhoneKeys') {
    try {
      const fixes = [];
      await scanCollection(db, 'guests', { phone: true, phoneKey: true }, row => {
        if (row.phoneKey !== undefined) return;
        const key = phoneKey(row.phone);
        if (key) fixes.push({ _id: row._id, key });
      });
      if (event.apply !== true) return { success: true, dryRun: true, fixableCount: fixes.length };
      let patched = 0;
      for (const f of fixes) {
        const changed = await db.collection('guests')
          .where({ _id: f._id, phoneKey: db.command.exists(false) })
          .update({ data: { phoneKey: f.key } });
        patched += (changed.stats && changed.stats.updated) || 0;
      }
      return { success: true, patched, candidates: fixes.length };
    } catch (e) {
      return safeError(e);
    }
  }

  // DELETE GUEST (admin-only) — removes a guest profile doc by _id. Per-event
  // registrations are keyed by _openid, not by the guest doc, so history stays
  // intact; only the roster entry disappears.
  if (action === 'deleteGuest') {
    try {
      if (!id) return { success: false, message: 'No ID provided' };
      await db.collection('guests').doc(id).remove();
      return { success: true };
    } catch (e) {
      return safeError(e);
    }
  }

  // CLOSE EVENT — mark event as closed
  if (action === 'closeEvent') {
    try {
      const { eventId, closedBy } = event;
      if (!eventId) return { success: false, message: 'No eventId' };
      // Closing freezes the two reports, then kills the photos (see
      // buildEventReports / purgeEventImages). Any failure inside is
      // swallowed — the close itself must always succeed.
      let purgedImages = 0;
      let reportBuilt = false;
      let closureSnapshot = null;
      try {
        const evRes = await db.collection('events').doc(eventId).get();
        if (evRes && evRes.data) {
          const evDoc = Object.assign({ _id: eventId }, evRes.data);
          closureSnapshot = evDoc;
          const rep = await buildEventReports(db, evDoc);
          reportBuilt = !!(rep && rep.ok);
        }
      } catch (e) { /* closing still proceeds */ }
      const historyId = activityHistory.id();
      await db.runTransaction(async tx => {
        const before = (await tx.collection('events').doc(eventId).get()).data;
        if (!before) throw new Error('Event not found');
        if (before.isClosed) return;
        await tx.collection('events').doc(eventId).update({ data: {
          status: 'closed', isClosed: true, hasReports: reportBuilt,
          closedAt: db.serverDate(), closedBy: caller.name || 'Administrator'
        } });
        await activityHistory.append(tx, db, 'EVENT_COMPLETED', caller, null, before,
          { _id: eventId, name: before.title }, { details: { status: { from: before.status || 'active', to: 'closed' } } }, historyId);
      });
      const activityReport = await refreshActivityReport(eventId);
      if (closureSnapshot) purgedImages = await purgeEventImages(db, closureSnapshot).catch(() => 0);
      return { success: true, purgedImages, reportBuilt, activityReportBuilt: activityReport.ok };
    } catch (e) {
      return safeError(e);
    }
  }

  // CLEANUP CLOSED EVENT IMAGES — one-shot retro purge for events that were
  // closed before the purge-on-close policy existed. Idempotent: events with
  // already-blank image fields contribute nothing, so it is safe to re-run.
  // Trigger from the DevTools cloud console (云端测试) with {"action":"cleanupClosedEventImages"}.
  if (action === 'cleanupClosedEventImages') {
    try {
      const _ = db.command;
      const res = await db.collection('events').where({ isClosed: _.eq(true) }).limit(100).get();
      let purgedFiles = 0;
      let eventsCleaned = 0;
      for (const ev of (res.data || [])) {
        const n = await purgeEventImages(db, ev);
        if (n > 0) { purgedFiles += n; eventsCleaned++; }
      }
      return { success: true, purgedFiles, eventsCleaned };
    } catch (e) {
      return safeError(e);
    }
  }

  // GET EVENT REPORT — serves a closed event's frozen reports. Events closed
  // before report generation existed get their report BUILT on demand
  // (registrations still exist until the archival phase) and cached in
  // `reports` — the first download backfills history by itself.
  if (action === 'getEventReport') {
    try {
      if (!eventId) return { success: false, message: 'No eventId' };
      const existing = await db.collection('reports').doc('r_' + eventId).get().catch(() => null);
      if (existing && existing.data) {
        return { success: true, report: existing.data };
      }
      const evRes = await db.collection('events').doc(eventId).get().catch(() => null);
      if (!evRes || !evRes.data) return { success: false, message: 'Event not found' };
      if (evRes.data.archived) {
        // Legacy archival deleted registrations; rebuild only when the rows provably still exist.
        const live = await db.collection('registrations').where({ eventId }).count().catch(() => null);
        if (!live || typeof live.total !== 'number' || live.total === 0) {
          return { success: false, message: 'Archived report missing; cannot rebuild from deleted registrations' };
        }
      }
      const built = await buildEventReports(db, Object.assign({ _id: eventId }, evRes.data));
      if (!built || !built.ok) return { success: false, message: 'Report could not be built' };
      const fresh = await db.collection('reports').doc('r_' + eventId).get().catch(() => null);
      return { success: true, report: (fresh && fresh.data) || null };
    } catch (e) {
      return safeError(e);
    }
  }

  // UPDATE GUEST PROMOTER — reassigns the guest's promoter, and also rewrites the
  // promoter snapshot stored on that guest's registrations for UPCOMING events only.
  // Registrations carry their own promoterId/promoterName copied at signup time (the
  // counter workspace reads them from there, not from guests), so without this the
  // reassignment would never show up on the guest list. Past events are deliberately
  // left untouched so historical attribution / commission stats stay intact.
  if (action === 'updateGuestPromoter') {
    try {
      const { guestId, promoterId, promoterName } = event;
      if (!guestId) return { success: false, message: 'No guestId' };

      let guestOpenid = '';
      try {
        const guestDoc = await db.collection('guests').doc(guestId).get();
        guestOpenid = (guestDoc.data && guestDoc.data._openid) || '';
      } catch (e) {
        guestOpenid = '';
      }

      // promoCode is the stable key the All Guests filter groups by, so it MUST move
      // with promoterId/promoterName or the guest stays grouped under the old promoter.
      // Looked up server-side from the promoters collection (never taken from the
      // client) so the three fields can't disagree. Unassignment clears all three.
      let promoCode = '';
      if (promoterId) {
        const target = await db.collection('promoters').doc(promoterId).get();
        promoCode = (target.data && target.data.promoCode) || '';
      }

      await db.collection('guests').doc(guestId).update({
        data: { promoterId: promoterId || '', promoterName: promoterName || '', promoCode }
      });

      // Isolated: a failure here must never fail the guest-level reassignment above.
      let updatedRegistrations = 0;
      if (guestOpenid) {
        try {
          const _ = db.command;
          const todayStr = new Date().toISOString().split('T')[0];
          const regRes = await db.collection('registrations').where({
            _openid: guestOpenid,
            eventDate: _.gte(todayStr)
          }).update({
            // registrations carry their own promoCode snapshot (written by the guest
            // app's register.js / event-detail.js signup paths), so it cascades too.
            data: { promoterId: promoterId || '', promoterName: promoterName || '', promoCode }
          });
          updatedRegistrations = (regRes.stats && regRes.stats.updated) || 0;
        } catch (e) {
          console.error('updateGuestPromoter: registrations update failed', e);
          updatedRegistrations = 0;
        }
      }

      return { success: true, updatedRegistrations };
    } catch (e) {
      return safeError(e);
    }
  }

  if (action === 'getTeamCounts') {
    try {
      const [venues, staff, promoters, pending, guests] = await Promise.all([
        db.collection('venues').count(),
        db.collection('staff').where({ role: 'counter' }).count(),
        db.collection('promoters').count(),
        db.collection('promoters').where({ status: 'pending' }).count(),
        // registrations are one row per guest PER EVENT; guests are distinct people
        db.collection('guests').count()
      ]);
      return {
        success: true,
        venueCount: venues.total,
        staffCount: staff.total,
        promoterCount: promoters.total,
        pendingCount: pending.total,
        totalGuests: guests.total
      };
    } catch (e) {
      return safeError(e);
    }
  }

  if (action === 'getEventsWithGuestCounts') {
    try {
      const { dateFilter, mode } = event;
      if (!dateFilter) return { success: false, message: 'No dateFilter' };

      let eventsQuery;
      if (mode === 'past') {
        const _ = db.command;
        eventsQuery = db.collection('events')
          .where(_.or([{ date: _.lte(dateFilter) }, { isClosed: _.eq(true) }]))
          .orderBy('date', 'desc')
          .limit(50);
      } else if (mode === 'upcoming') {
        // STATUS-based, not time-window based: an event is current while
        // its isClosed flag is unset/false — no date arithmetic decides
        // visibility. Time only FLIPS the status (the admin's close button
        // elsewhere, or the lazy auto-close right below), matching the
        // admin model: "active until closed by button or by time".
        const _ = db.command;
        const openRes = await db.collection('events')
          .where({ isClosed: _.neq(true) })
          .orderBy('date', 'asc')
          .limit(100)
          .get();
        const openEvents = openRes.data || [];

        // Lazy auto-close: anything past its end time (endTime < 12:00 →
        // next day, the same night-event rule as everywhere else) gets the
        // flag stamped now, so ended events leave the active list the very
        // next time it is read — no one has to open them first.
        const nowMs = Date.now();
        const endedIds = [];
        for (const ev of openEvents) {
          if (!ev.date || !ev.endTime) continue;
          if (eventHasEnded(ev, nowMs)) endedIds.push(ev._id);
        }
        if (endedIds.length > 0) {
          // Auto-closed events get the same treatment as button-closed ones:
          // reports frozen first, photos purged, then the status flip.
          await Promise.all(openEvents
            .filter(ev => endedIds.indexOf(ev._id) !== -1)
            .map(async ev => {
              const rep = await buildEventReports(db, ev);
              const auditId = activityHistory.id();
              await db.runTransaction(async tx => {
                const live = (await tx.collection('events').doc(ev._id).get()).data;
                if (!live || live.isClosed || !eventHasEnded(live)) return;
                await tx.collection('events').doc(ev._id).update({ data: {
                  isClosed: true, closedBy: 'Auto', hasReports: !!(rep && rep.ok),
                  closedAt: db.serverDate(), updatedAt: db.serverDate()
                } });
                await activityHistory.append(tx, db, 'EVENT_AUTO_COMPLETED', null, null, live,
                  { _id: ev._id, name: live.title }, {}, auditId);
              });
              await refreshActivityReport(ev._id);
              await purgeEventImages(db, ev).catch(() => {});
            }));
        }

        const events = openEvents.filter(ev => endedIds.indexOf(ev._id) === -1);
        return { success: true, data: await attachGuestCounts(db, events, event.includeArrivedCounts === true) };
      } else if (mode === 'active') {
        // Query yesterday + today to catch night events spanning midnight
        const prev = new Date(dateFilter);
        prev.setDate(prev.getDate() - 1);
        const prevStr = prev.getFullYear() + '-' +
          String(prev.getMonth() + 1).padStart(2, '0') + '-' +
          String(prev.getDate()).padStart(2, '0');
        const _ = db.command;
        eventsQuery = db.collection('events')
          .where({ date: _.gte(prevStr).and(_.lte(dateFilter)) })
          .orderBy('date', 'desc')
          .limit(20);
      } else {
        eventsQuery = db.collection('events').where({ date: dateFilter });
      }

      const evRes = await eventsQuery.get();
      const events = evRes.data || [];
      return { success: true, data: await attachGuestCounts(db, events, event.includeArrivedCounts === true) };
    } catch (e) {
      return safeError(e);
    }
  }

  return { success: false, message: 'Unknown action' };
};