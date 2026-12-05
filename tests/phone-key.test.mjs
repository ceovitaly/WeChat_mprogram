import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { phoneKey, legacyPhoneVariants } = require('../dist/core/phoneKey.js');
const { findPhoneMatches, phoneTakenByOther } =
  require('../apps/guest/cloudfunctions/clientAuth/phoneLookup.js');

test('phoneKey never truncates international numbers to a shared suffix', () => {
  assert.equal(phoneKey('13812345678'), '+8613812345678');
  assert.equal(phoneKey('+86 138 1234 5678'), '+8613812345678');
  assert.equal(phoneKey('+44 20 7946 0958'), '+442079460958');
  assert.equal(phoneKey('20 7946 0958'), '2079460958');
  assert.equal(phoneKey(''), '');
  assert.equal(phoneKey('abc'), '');
  // Same trailing digits, different countries → different identities.
  assert.notEqual(phoneKey('+447911123456'), phoneKey('+337911123456'));
});

test('legacy variants cover pre-phoneKey storage formats', () => {
  const v = legacyPhoneVariants('+86 138 1234 5678');
  assert.ok(v.includes('13812345678'));
  assert.ok(v.includes('+8613812345678'));
  assert.ok(legacyPhoneVariants('13812345678').includes('+8613812345678'));
  assert.deepEqual(legacyPhoneVariants(''), []);
});

function mockDb(rows) {
  const calls = [];
  return {
    calls,
    command: { or: a => ({ $or: a }), in: a => ({ $in: a }), exists: v => ({ $exists: v }) },
    collection(name) {
      const q = {
        _where: null, _limit: null,
        field() { return q; },
        where(w) { q._where = w; return q; },
        limit(n) { q._limit = n; return q; },
        skip() { throw new Error('offset scan must not be used'); },
        async get() { calls.push({ name, where: q._where, limit: q._limit }); return { data: rows }; }
      };
      return q;
    }
  };
}

test('findPhoneMatches is an indexed equality query, not a scan', async () => {
  const rows = [{ _openid: 'a', phone: '13812345678' }];
  const db = mockDb(rows);
  const out = await findPhoneMatches(db, '+86 138 1234 5678');
  assert.deepEqual(out, rows);
  assert.equal(db.calls.length, 1);
  const { where, limit } = db.calls[0];
  assert.equal(limit, 20);
  const keyClause = where.$or.find(c => c.phoneKey);
  const legacyClause = where.$or.find(c => c.phone && c.phone.$in);
  assert.equal(keyClause.phoneKey, '+8613812345678');
  assert.ok(legacyClause.phone.$in.includes('13812345678'));
  assert.equal((await findPhoneMatches(db, '   ')).length, 0);
});

test('caller’s own record never counts as taken', async () => {
  const rows = [{ _openid: 'owner', phone: '13812345678' }];
  assert.equal(await phoneTakenByOther(mockDb(rows), '13812345678', 'owner'), false);
  assert.equal(await phoneTakenByOther(mockDb(rows), '13812345678', 'stranger'), true);
  assert.equal(await phoneTakenByOther(mockDb([]), '13812345678', 'stranger'), false);
});
