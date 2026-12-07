'use strict'

// Stage 2 module boundary: use an in-memory SDK stand-in; no cloud requests.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Module = require('node:module')

const packageDir = path.resolve(__dirname, '../cloudfunctions/manageApplicationsV5')
const allowed = [
  'getAssignedEvent', 'getRegistrations', 'getPromoters', 'getEventPromoters',
  'getPromoterGuests', 'markAttendance', 'uncheckGuest', 'issueCheckinToken',
  'beginCounterSession', 'restoreCounterSession', 'heartbeatCounterSession', 'endCounterSession'
]

function loadRouter({ role = 'admin', openid = 'fixture-staff' } = {}) {
  const calls = []
  const page = {
    where: () => page, limit: () => page, orderBy: () => page,
    get: async () => ({ data: role ? [{ _id: 'staff-1', role, identityBound: true }] : [] }),
    count: async () => ({ total: 0 })
  }
  const db = { collection: name => { calls.push(name); return page }, command: {} }
  const sdk = {
    init() {}, DYNAMIC_CURRENT_ENV: 'fixture-environment',
    database: () => db, getWXContext: () => ({ OPENID: openid })
  }
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(packageDir + path.sep)) delete require.cache[key]
  }
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    return request === 'wx-server-sdk' ? sdk : originalLoad.call(this, request, parent, isMain)
  }
  try { return { main: require(path.join(packageDir, 'index.js')).main, calls } } finally { Module._load = originalLoad }
}

test('manageApplicationsV5 module tree loads and routes unknown action without a DB mutation', async () => {
  const { main, calls } = loadRouter()
  const result = await main({ action: 'unknownAction' }, { requestId: 'fixture-request' })
  assert.deepEqual(result, { success: false, message: 'Unknown action', code: 'OPERATION_FAILED',
    module: 'manageApplicationsV5', operation: 'unknownAction', requestId: 'fixture-request',
    diagnosticMessage: 'Unknown action' })
  assert.deepEqual(calls, ['staff'])
})

test('manageApplicationsV5 preserves caller and Counter allow-list gates', async () => {
  const noCaller = loadRouter({ role: null })
  const denied = await noCaller.main({ action: 'getTeamCounts' }, {})
  assert.equal(denied.success, false)
  assert.equal(denied.message, 'Unauthorized')
  assert.equal(denied.module, 'manageApplicationsV5')
  assert.equal(denied.operation, 'getTeamCounts')
  assert.match(denied.requestId, /^[a-f0-9]{24}$/)
  const counter = loadRouter({ role: 'counter' })
  const forbidden = await counter.main({ action: 'getTeamCounts' }, {})
  assert.equal(forbidden.success, false)
  assert.equal(forbidden.message, 'Forbidden')
  assert.equal(allowed.length, 12)
})

test('manageApplicationsV5 dispatches team counts after the admin gate', async () => {
  const { main, calls } = loadRouter()
  const result = await main({ action: 'getTeamCounts' }, {})
  assert.deepEqual(result, {
    success: true, venueCount: 0, staffCount: 0, promoterCount: 0, pendingCount: 0, totalGuests: 0
  })
  assert.deepEqual(calls, ['staff', 'venues', 'staff', 'promoters', 'promoters', 'guests'])
})
