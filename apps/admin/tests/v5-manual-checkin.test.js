const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const Module = require('node:module');
const test = require('node:test');

function fixture(blockedAtWrite = false) {
  const staff = { _id: 'staff', role: 'counter', lastOpenid: 'test-openid', identityBound: true };
  const token = { venueId: 'venue', sessionId: 'test-session' };
  const rows = {
    staff,
    registrations: { eventId: 'event' },
    venues: { _id: 'venue', counterSession: { staffId: staff._id, openid: staff.lastOpenid,
      eventId: 'event', version: 0, idHash: createHash('sha256').update(token.sessionId).digest('hex') } },
    events: { venueId: 'venue', counterStaffId: staff._id, date: '2099-01-01', endTime: '23:00' }
  };
  const writes = [];
  const collection = (name, transaction = false) => ({
    where: () => ({ limit: () => ({ get: async () => ({ data: [staff] }) }) }),
    doc: () => ({
      get: async () => ({ data: transaction && name === 'staff' && blockedAtWrite
        ? { ...staff, accessBlocked: true } : rows[name] }),
      update: async ({ data }) => writes.push({ name, data }),
      set: async ({ data }) => writes.push({ name, data })
    })
  });
  const db = { collection, serverDate: () => 'server-date',
    runTransaction: fn => fn({ collection: name => collection(name, true) }) };
  const path = require.resolve('../cloudfunctions/checkInGuestV5/index');
  const load = Module._load;
  delete require.cache[path];
  Module._load = function (id, ...args) {
    if (id === 'wx-server-sdk') return { init() {}, database: () => db,
      getWXContext: () => ({ OPENID: staff.lastOpenid }) };
    return load.call(this, id, ...args);
  };
  try { return { main: require(path).main, token, writes }; }
  finally { Module._load = load; delete require.cache[path]; }
}

test('manual Counter check-in accepts a valid session and writes arrival and history', async () => {
  const { main, token, writes } = fixture();
  assert.equal((await main({ registrationId: 'reg', arrivedAt: 'arrival', counterSession: token })).success, true);
  assert.equal(writes.find(w => w.name === 'registrations').data.arrivedAt, 'arrival');
  assert.equal(writes.find(w => w.name === 'counter_session_history').data.type, 'MANUAL_CHECKIN_NO_SCAN');
});

test('manual Counter check-in rejects a missing session or staff blocked before the transaction', async () => {
  const before = fixture();
  const during = fixture(true);
  for (const [scenario, counterSession] of [[before, undefined], [during, during.token]]) {
    const result = await scenario.main({ registrationId: 'reg', counterSession });
    assert.equal(result.success, false);
    assert.equal(result.code, 'COUNTER_SESSION_INVALID');
    assert.deepEqual(scenario.writes, []);
  }
});
