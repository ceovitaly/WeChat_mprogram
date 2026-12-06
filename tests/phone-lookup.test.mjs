import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { phoneTakenByOther, LOOKUP_LIMIT } = require('../apps/guest/cloudfunctions/clientAuth/phoneLookup.js');
const { phoneKey, legacyPhoneVariants } = require('../dist/core/phoneKey.js');

function mock(rows) {
  let requested;
  const query = {
    field() { return this; },
    where(value) { requested = value; return this; },
    limit(n) { assert.equal(n, LOOKUP_LIMIT); return this; },
    async get() { return { data: rows }; }
  };
  return { db: { command: { or: clauses => ({ or: clauses }), in: values => ({ in: values }) },
    collection(name) { assert.equal(name, 'guests'); return query; } },
  get requested() { return requested; } };
}
test('international identity retains country prefix and exact legacy CN fallback', () => {
  assert.notEqual(phoneKey('+1 202 555 0111'), phoneKey('+44 202 555 0111'));
  assert.equal(phoneKey('138 0013 8000'), '+8613800138000');
  assert.ok(legacyPhoneVariants('+86 138 0013 8000').includes('13800138000'));
  assert.ok(!legacyPhoneVariants('+86 202 555 0111').includes('2025550111'));
});
test('phone lookup uses equality conditions, rejects mixed-owner and capped results', async () => {
  const own = { _openid: 'own' }, other = { _openid: 'other' };
  const q = mock([own, other]);
  assert.equal(await phoneTakenByOther(q.db, '+8613800138000', 'own'), true);
  assert.equal(q.requested.or[0].phoneKey, '+8613800138000');
  assert.equal(await phoneTakenByOther(mock([own]).db, '13800138000', 'own'), false);
  assert.equal(await phoneTakenByOther(mock(Array(LOOKUP_LIMIT).fill(own)).db, '13800138000', 'own'), true);
});
