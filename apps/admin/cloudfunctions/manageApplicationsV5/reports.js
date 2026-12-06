"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildEventReports = buildEventReports;
exports.getEventReport = getEventReport;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Post-event reports 1 and 2 (list report, promoter rollup) frozen when an event closes.
const registrationReadModel_1 = require("./registrationReadModel");
const time_1 = require("./time");
const errors_1 = require("./errors");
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
    try {
        await db.createCollection('reports');
    }
    catch (e) { /* already exists */ }
}
// Same normalization as the admin app's utils/phoneMatch.js: digits only,
// collapsed to the last 11 so +86 prefixes match plain local numbers.
function normalizePhoneKey(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits.length > 11 ? digits.slice(-11) : digits;
}
const regTimeMs = (r) => {
    const t = (0, time_1.dateFieldToMs)(r && r.checkedInAt);
    return t || NaN;
};
// Arrival-order comparator (server twin of the clients' compareArrival):
// checkedInAt is primary, the bare "HH:MM" arrivedAt string is the legacy
// fallback when either side lacks the timestamp.
function cmpArrivalServer(a, b) {
    const ta = regTimeMs(a);
    const tb = regTimeMs(b);
    if (!isNaN(ta) && !isNaN(tb))
        return ta - tb;
    const sa = (a && a.arrivedAt) || '';
    const sb = (b && b.arrivedAt) || '';
    return sa < sb ? -1 : (sa > sb ? 1 : 0);
}
async function buildEventReports(db, eventDoc) {
    const eventId = eventDoc && eventDoc._id;
    if (!eventId)
        return { ok: false };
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
                .field(registrationReadModel_1.REG_FIELDS)
                .get();
            if (!res || !Array.isArray(res.data))
                throw new Error('Incomplete report registrations');
            const page = res.data;
            regs.push(...page);
            if (page.length < 1000)
                break;
            if (offset + 1000 >= 50000)
                throw new Error('Report registration limit reached');
        }
        const healed = await (0, registrationReadModel_1.healGuestPhones)(db, regs);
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
            if (p > 0 && num <= p)
                group = 'P';
            else if (ap > 0 && num <= p + ap)
                group = 'AP';
            else if (lap > 0 && num <= p + ap + lap)
                group = 'LAP';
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
        const presentPromoters = new Set(promoters.filter(pr => (pr.attendedEventIds || []).indexOf(eventId) !== -1).map(pr => normName(pr.name)));
        const countByPromoter = (guests) => {
            const map = {};
            guests.forEach(g => {
                const key = g.promoterName || '—';
                if (!(key in map))
                    map[key] = 0;
                if (normName(g.guestName) === normName(key))
                    return; // self-attendance, not an invited guest
                map[key]++;
            });
            return Object.entries(map).sort((a, b) => b[1] - a[1]);
        };
        const flatArrived = arrived.map(a => Object.assign({}, a.g, { group: a.group }));
        const byGroup = (tag) => flatArrived.filter(g => tag === '' ? (g.group !== 'P' && g.group !== 'AP' && g.group !== 'LAP') : g.group === tag);
        const partyGuests = byGroup('P');
        const apGuests = byGroup('AP');
        const lapGuests = byGroup('LAP');
        const extraGuests = byGroup('');
        const dutyNames = new Set(dutyStaff.map(s => normName(s.name)));
        const staffPhones = new Set(staffList.filter(s => s.role !== 'admin').map(s => normalizePhoneKey(s.phone)).filter(Boolean));
        const promoterPhones = new Set(promoters.map(pr => normalizePhoneKey(pr.phone)).filter(Boolean));
        const internalPresent = new Set(dutyNames);
        flatArrived.forEach(g => {
            if (staffPhones.has(normalizePhoneKey(g.phone)) || promoterPhones.has(normalizePhoneKey(g.phone))) {
                internalPresent.add(normName(g.guestName));
            }
        });
        const totalByPromoter = {};
        flatArrived.forEach(g => {
            const key = normName(g.promoterName);
            if (key && key !== '—')
                totalByPromoter[key] = (totalByPromoter[key] || 0) + 1;
        });
        const starred = new Set();
        const presenceRoster = [];
        const seenRoster = new Set();
        const pushRoster = (name) => {
            const key = normName(name);
            if (!key || seenRoster.has(key))
                return;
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
        if (shortDate)
            rows.push([shortDate]);
        rows.push([]);
        const addSection = (title, guests, includeDuty) => {
            rows.push([title]);
            if (includeDuty) {
                // Present-but-invited-nobody internals: acknowledged once here.
                presenceRoster.forEach(name => {
                    const key = normName(name);
                    if ((totalByPromoter[key] || 0) > 0)
                        return;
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
        if (dutyStaff.length > 0 || partyGuests.length > 0)
            addSection('Party', partyGuests, true);
        if (apGuests.length > 0) {
            rows.push([]);
            addSection('After Party', apGuests, false);
        }
        if (lapGuests.length > 0) {
            rows.push([]);
            addSection('Late After Party', lapGuests, false);
        }
        if (extraGuests.length > 0) {
            rows.push([]);
            addSection('Extra', extraGuests, false);
        }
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
            if (!changed || !changed.stats || changed.stats.updated !== 1)
                throw new Error('REPORT_WRITE_CONFLICT');
        }
        else {
            await db.collection('reports').add({ data: Object.assign({ _id: reportId }, reportFields) });
        }
        return { ok: true, total: regs.length };
    }
    catch (e) {
        console.error('buildEventReports failed:', e && e.message);
        return { ok: false };
    }
}
// GET EVENT REPORT — serves a closed event's frozen reports. Events closed
// before report generation existed get their report BUILT on demand
// (registrations still exist until the archival phase) and cached in
// `reports` — the first download backfills history by itself.
async function getEventReport(ctx) {
    const { db, event } = ctx;
    const { eventId } = event;
    try {
        if (!eventId)
            return { success: false, message: 'No eventId' };
        const existing = await db.collection('reports').doc('r_' + eventId).get().catch(() => null);
        if (existing && existing.data) {
            return { success: true, report: existing.data };
        }
        const evRes = await db.collection('events').doc(eventId).get().catch(() => null);
        if (!evRes || !evRes.data)
            return { success: false, message: 'Event not found' };
        if (evRes.data.archived) {
            // Legacy archival deleted registrations; rebuild only when the rows provably still exist.
            const live = await db.collection('registrations').where({ eventId }).count().catch(() => null);
            if (!live || typeof live.total !== 'number' || live.total === 0) {
                return { success: false, message: 'Archived report missing; cannot rebuild from deleted registrations' };
            }
        }
        const built = await buildEventReports(db, Object.assign({ _id: eventId }, evRes.data));
        if (!built || !built.ok)
            return { success: false, message: 'Report could not be built' };
        const fresh = await db.collection('reports').doc('r_' + eventId).get().catch(() => null);
        return { success: true, report: (fresh && fresh.data) || null };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
