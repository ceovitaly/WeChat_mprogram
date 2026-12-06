// Activity archive + XLSX writer on mock data: cursor pagination, revision
// guard, idempotent re-runs, hash verification, workbook round trip.
// PURGE stays off — the test asserts live rows are never removed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const xlsx = require('../apps/admin/cloudfunctions/manageApplicationsV5/activityXlsx.js');
const archive = require('../apps/admin/cloudfunctions/manageApplicationsV5/activityArchive.js');

// ─── In-memory CloudBase stand-in ────────────────────────────────────────────
// Supports exactly the query shapes activityArchive uses; unknown shapes throw
// so a future query change cannot silently pass.
const command = {
  gt: v => ({ $gt: v }), exists: v => ({ $exists: v }), in: v => ({ $in: v }),
  remove: () => ({ $remove: true }), serverDate: () => new Date()
};
function makeDb(collections) {
  const stores = new Map(Object.entries(collections).map(([k, v]) => [k, v.map(d => ({ ...d }))]));
  const get = (doc, path) => path.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), doc);
  const match = (doc, where) => Object.entries(where).every(([k, v]) => {
    const cur = get(doc, k);
    if (v && typeof v === 'object') {
      if ('$gt' in v) return typeof cur === 'string' && cur > v.$gt;
      if ('$exists' in v) return v.$exists ? cur !== undefined : cur === undefined;
      if ('$in' in v) return v.$in.includes(cur);
      throw new Error('unsupported command in mock');
    }
    return cur === v;
  });
  function query(name) {
    let where = null, order = null, take = Infinity;
    const q = {
      async add({ data }) {
        const arr = stores.get(name) || [];
        if (arr.some(d => d._id === data._id)) throw new Error('DUPLICATE_ID');
        arr.push({ ...data });
        stores.set(name, arr);
        return { _id: data._id };
      },
      where(w) { where = w; return q; },
      orderBy(f, dir) { order = [f, dir]; return q; },
      limit(n) { take = n; return q; },
      field() { return q; },
      skip() { throw new Error('skip must not be used by the archiver'); },
      _select() {
        let rows = (stores.get(name) || []).filter(d => !where || match(d, where));
        if (order) rows = rows.slice().sort((a, b) => String(a[order[0]]).localeCompare(String(b[order[0]])));
        return rows.slice(0, take);
      },
      async get() { return { data: this._select() }; },
      async count() { return { total: this._select().length }; },
      async update({ data }) {
        const rows = this._select();
        rows.forEach(r => Object.keys(data).forEach(k => {
          if (data[k] && data[k].$remove) delete r[k]; else r[k] = data[k];
        }));
        return { stats: { updated: rows.length } };
      },
      async remove() {
        const rows = this._select();
        stores.set(name, (stores.get(name) || []).filter(d => !rows.includes(d)));
        return { stats: { removed: rows.length } };
      },
      doc: id => ({
        async get() { return { data: (stores.get(name) || []).find(d => d._id === id) || null }; },
        async set({ data }) {
          const arr = stores.get(name) || [];
          const doc = Object.assign({ _id: id }, data);
          const i = arr.findIndex(d => d._id === id);
          if (i >= 0) arr[i] = doc; else arr.push(doc);
          stores.set(name, arr);
          return {};
        },
        async update({ data }) {
          const doc = (stores.get(name) || []).find(d => d._id === id);
          if (doc) Object.assign(doc, data);
          return { stats: { updated: doc ? 1 : 0 } };
        }
      })
    };
    return q;
  }
  return {
    command,
    serverDate: () => new Date(),
    _push: (name, doc) => stores.get(name).push(doc),
    collection: query,
    runTransaction: async fn => fn({
      collection: name => ({
        doc: id => ({
          async get() { return { data: (stores.get(name) || []).find(d => d._id === id) || null }; },
          async update({ data }) {
            const doc = (stores.get(name) || []).find(d => d._id === id);
            if (doc) Object.assign(doc, data);
            return { stats: { updated: doc ? 1 : 0 } };
          }
        })
      })
    })
  };
}
function makeCloud(onUpload) {
  const files = new Map();
  return {
    files,
    async uploadFile({ cloudPath, fileContent }) {
      if (onUpload) await onUpload(cloudPath);
      files.set(cloudPath, fileContent);
      return { fileID: cloudPath };
    },
    async downloadFile({ fileID }) {
      if (!files.has(fileID)) throw new Error('download missing ' + fileID);
      return { fileContent: files.get(fileID) };
    }
  };
}
const row = (i, eventId) => ({ _id: 'op' + String(i).padStart(5, '0'), eventId,
  type: i % 3 ? 'QR_CHECKIN' : 'MANUAL_CHECKIN', at: new Date(Date.UTC(2026, 11, 5, 16, i % 60)),
  actorName: 'Anna', sessionId: 's1', result: 'success' });

// ─── XLSX writer ─────────────────────────────────────────────────────────────
test('xlsx workbook survives a verifying round trip with unicode, dates and escapes', () => {
  const built = xlsx.buildWorkbook([
    { name: 'Activity', widths: [6, 20], rows: [['#', 'Time'], [1, { date: Date.UTC(2026, 11, 5, 16) }],
      [2, 'A&B <C> "D" · 中文 · 100%']] },
    { name: 'Sümmary', rows: [['Total'], [{ n: 42 }], ['x'.repeat(2500)]] }
  ]);
  const counts = xlsx.readSheetRowCounts(built.bytes);
  assert.deepEqual(counts, [{ name: 'Activity', rows: 3 }, { name: 'Sümmary', rows: 3 }]);
  const parts = xlsx.unzip(built.bytes);
  const sheet1 = parts['xl/worksheets/sheet1.xml'].toString('utf8');
  assert.ok(sheet1.includes('A&amp;B &lt;C&gt; &quot;D&quot; · 中文 · 100%'));
  assert.ok(/<c r="B2" s="2"><v>4[0-9.]+<\/v><\/c>/.test(sheet1), 'datetime cell styled');
  const sheet2 = parts['xl/worksheets/sheet2.xml'].toString('utf8');
  assert.ok(sheet2.includes('<v>42</v>'));
  assert.ok(sheet2.includes('…'), 'overlong text truncated with ellipsis');
  // Excel serial: 2026-12-06 00:00 Shanghai wall clock = 2026-12-05T16:00Z.
  const serial = xlsx.excelSerial(Date.UTC(2026, 11, 5, 16));
  assert.equal(Math.floor(serial), 25569 + Math.floor(Date.UTC(2026, 11, 5, 16) / 86400000) + 1);
});

test('xlsx structural reader rejects a corrupted archive', () => {
  const built = xlsx.buildWorkbook([{ name: 'S', rows: [['a'], ['b']] }]);
  const bytes = Buffer.from(built.bytes);
  // First local entry: 30-byte header + '[Content_Types].xml' (19 bytes name)
  // → its compressed payload starts at offset 49; corrupting it must fail CRC.
  bytes[49] ^= 0xff;
  assert.throws(() => xlsx.readSheetRowCounts(bytes), /XLSX_/);
});

// ─── Archiver ────────────────────────────────────────────────────────────────
test('archive run uses a cursor snapshot, writes revisioned record, is idempotent, purge stays off', async () => {
  const eventId = 'e20261205';
  const history = Array.from({ length: 450 }, (_, i) => row(i, eventId)); // 3 cursor pages of 200/200/50
  const db = makeDb({
    events: [{ _id: eventId, isClosed: true, title: 'Le Baron Friday', date: '2026-12-05', venueName: 'Le Baron' }],
    counter_session_history: history,
    reports: []
  });
  const cloud = makeCloud();
  assert.equal(archive.PURGE_ENABLED, false);

  const first = await archive.archiveEvent(cloud, db, eventId);
  assert.equal(first.ok, true);
  assert.equal(first.live, 450);
  assert.equal(first.added, true);
  assert.equal(first.record.parts.length, 1);
  assert.equal(first.record.revision, 1);
  assert.equal(first.record.totals.history, 450);
  assert.equal(first.purged, 0);
  assert.equal(db.collection('counter_session_history')._select().length, 450, 'purge off keeps live rows');

  const stored = db.collection('reports')._select()[0].activityHistoryReport;
  assert.equal(stored.revision, 1);
  assert.ok(cloud.files.has(stored.parts[0].fileID));
  assert.ok(cloud.files.has(stored.report3.fileID));

  // Re-run: same live rows → same content hash → no new part, revision bumps.
  const second = await archive.archiveEvent(cloud, db, eventId);
  assert.equal(second.added, false);
  assert.equal(second.record.parts.length, 1);
  assert.equal(second.record.revision, 2);

  // A late correction (new live row) becomes an amendment part on the next run.
  db._push('counter_session_history', row(999, eventId));
  const third = await archive.archiveEvent(cloud, db, eventId);
  assert.equal(third.added, true);
  assert.equal(third.record.parts.length, 2);
  assert.equal(third.record.totals.history, 451);

  // Read-only integrity check passes; a tampered part is refused.
  const verified = await archive.verifyEventArchive(cloud, db, eventId);
  assert.equal(verified.ok, true);
  assert.equal(verified.rows, 451);
  const partFile = third.record.parts[0].fileID;
  cloud.files.set(partFile, Buffer.from('[]'));
  await assert.rejects(() => archive.verifyEventArchive(cloud, db, eventId), /ARCHIVE_/);
});

test('a concurrent first report insert fails closed without replacing the other writer', async () => {
  const eventId = 'race-first';
  const db = makeDb({ events: [{ _id: eventId, isClosed: true, title: 'Race', date: '2026-12-05' }],
    counter_session_history: [row(1, eventId)], reports: [] });
  let inserted = false;
  const cloud = makeCloud(async () => {
    if (inserted) return;
    inserted = true;
    await db.collection('reports').add({ data: { _id: 'r_' + eventId, eventId, listReport: { rows: ['concurrent'] } } });
  });
  await assert.rejects(archive.archiveEvent(cloud, db, eventId), /ARCHIVE_RECORD_CONFLICT/);
  assert.deepEqual(db.collection('reports')._select()[0].listReport.rows, ['concurrent']);
  assert.equal(db.collection('counter_session_history')._select().length, 1);
});

test('late source write is not marked fully archived under retention-only mode', async () => {
  const eventId = 'race-late';
  const db = makeDb({ events: [{ _id: eventId, isClosed: true, title: 'Race', date: '2026-12-05' }],
    counter_session_history: [row(1, eventId)], reports: [] });
  let inserted = false;
  const cloud = makeCloud(async () => {
    if (inserted) return;
    inserted = true;
    db._push('counter_session_history', row(2, eventId));
  });
  const result = await archive.archiveEvent(cloud, db, eventId);
  assert.equal(result.remaining, 2);
  assert.equal(db.collection('events')._select()[0].activityArchived, false);
  assert.equal(db.collection('counter_session_history')._select().length, 2);
});
