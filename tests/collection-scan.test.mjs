import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { scanCollection } = require('../apps/admin/cloudfunctions/manageApplicationsV5/collectionScan.js');

function fakeDb(source) {
  const calls = [];
  const command = { gt: value => ({ after: value }) };
  return {
    calls,
    command,
    collection(name) {
      assert.equal(name, 'registrations');
      let cursor;
      return {
        where(filter) { cursor = filter._id.after; return this; },
        field(fields) { assert.equal(fields._id, true); return this; },
        orderBy(field, direction) { assert.equal(field, '_id'); assert.equal(direction, 'asc'); return this; },
        limit(count) { assert.equal(count, 1000); return this; },
        async get() {
          calls.push(cursor);
          return { data: source.filter(row => cursor === undefined || row._id > cursor).slice(0, 1000) };
        }
      };
    }
  };
}

test('cursor scan consumes multiple full batches without skip', async () => {
  const rows = Array.from({ length: 2050 }, (_, i) => ({ _id: String(i).padStart(6, '0') }));
  const db = fakeDb(rows);
  const seen = [];
  assert.equal(await scanCollection(db, 'registrations', {}, row => seen.push(row._id)), 2050);
  assert.deepEqual(seen, rows.map(row => row._id));
  assert.deepEqual(db.calls, [undefined, '000999', '001999']);
});

test('cursor scan refuses malformed or repeated ids', async () => {
  const db = fakeDb([{ _id: 'a' }, { _id: 'a' }]);
  await assert.rejects(scanCollection(db, 'registrations', {}, () => {}), /Invalid registrations scan cursor/);
});
