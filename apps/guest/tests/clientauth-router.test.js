'use strict'

// Stage 2 boundary check for the split guest clientAuth entry point: the thin
// router in cloudfunctions/clientAuth/index.js must keep the action list, the
// unknown-action reply and the error boundary of the former single file.
// wx-server-sdk is replaced by an in-memory stand-in; nothing touches a cloud.

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Module = require('node:module')

const packageDir = path.join(__dirname, '../cloudfunctions/clientAuth')

// Every action the former single-file entry point routed (baseline 4c2a6bb).
const ACTIONS = [
  'getMe', 'getPhone', 'checkPhone', 'getTicketAvailability', 'submitRegistration',
  'submitRegistrationWithConfirmation', 'completeRegistration', 'verifyPromoCode',
  'getGuestGeofenceState', 'reportGuestGeofence', 'inspectCheckinToken', 'confirmArrival',
  'getEvents', 'getEventDetail', 'getVenue', 'getVenueGalleries', 'resolveImages'
]
const GEOFENCE_ACTIONS = ['getGuestGeofenceState', 'reportGuestGeofence']
const UNKNOWN = { success: false, message: 'Unknown action' }

// Minimal stand-in for wx-server-sdk. Reads answer with an empty page unless
// `failReads` is set, in which case every collection access throws inside the
// handler — exactly where the original entry point's try/catch sits.
function loadClientAuth({ wxContext = { FROM_OPENID: 'fixture-guest' }, failReads = false } = {}) {
  const operator = {}
  const command = new Proxy(operator, { get: () => () => operator })
  const read = data => async () => {
    if (failReads) throw new Error('fixture database unavailable')
    return { data }
  }
  const page = {
    where: () => page, field: () => page, limit: () => page, skip: () => page, orderBy: () => page,
    get: read([]), count: async () => ({ total: 0 }),
    update: async () => ({ stats: { updated: 0 } })
  }
  const doc = {
    get: read(null), set: async () => ({}),
    update: async () => ({ stats: { updated: 0 } }), remove: async () => ({})
  }
  const collections = []
  const collection = name => {
    collections.push(name)
    return Object.assign(Object.create(page), { doc: () => doc })
  }
  const db = { command, serverDate: () => new Date(), collection, runTransaction: async fn => fn({ collection }) }
  const sdk = {
    init() {}, DYNAMIC_CURRENT_ENV: 'fixture-environment',
    database: () => db, getWXContext: () => wxContext,
    openapi: { phonenumber: { getPhoneNumber: async () => { throw new Error('fixture upstream error') } } }
  }
  const originalLoad = Module._load
  // Each load must bind its own SDK stand-in, so drop the cached package modules.
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(packageDir + path.sep)) delete require.cache[key]
  }
  Module._load = function (request, parent, isMain) {
    return request === 'wx-server-sdk' ? sdk : originalLoad.call(this, request, parent, isMain)
  }
  try {
    // Loading the entry point loads every domain module, so each runtime
    // require path is proven resolvable (node --check cannot show that).
    return { main: require(path.join(packageDir, 'index.js')).main, collections }
  } finally {
    Module._load = originalLoad
  }
}

const settle = promise => promise.then(value => value, error => ({ rejected: error }))

test('clientAuth router rejects an unknown action before touching the database', async () => {
  const { main, collections } = loadClientAuth()
  for (const action of ['notAnAction', 'constructor', '__proto__']) {
    const result = await main({ action })
    assert.equal(result.message, UNKNOWN.message)
    assert.equal(result.code, 'UNKNOWN_ACTION')
    assert.equal(result.operation, 'unknown')
    assert.match(result.requestId, /^[a-f0-9]{24}$/)
  }
  assert.deepEqual(collections, [])
})

test('clientAuth router dispatches every original action to a domain handler', async () => {
  const { main, collections } = loadClientAuth()
  for (const action of ACTIONS) {
    const result = await settle(main({ action, eventId: 'fixture-event', token: 'not-a-token', images: [] }))
    assert.ok(!result.rejected, action + ' must not reject')
    assert.notEqual(result.code, 'UNKNOWN_ACTION', action + ' must resolve to a handler')
    assert.ok(collections.length > 0, action + ' must reach its data access')
  }
})

test('clientAuth router keeps the original getMe reply for an unknown guest', async () => {
  const { main } = loadClientAuth()
  for (const entry of [main, loadClientAuth({ wxContext: { OPENID: 'same-appid-caller' } }).main]) {
    const result = await entry({ action: 'getMe' })
    assert.equal(result.success, false)
    assert.equal(result.message, 'User not found')
    assert.equal(result.module, 'clientAuthV5')
  }
})

test('clientAuth router sanitizes asynchronous failures including both geofence actions', async () => {
  const { main } = loadClientAuth({ failReads: true })
  for (const action of [...GEOFENCE_ACTIONS, 'getMe', 'getEvents']) {
    assert.deepEqual(await main({ action, eventId: 'fixture-event' }, { request_id: 'fixture-id' }), {
      success: false, code: 'INTERNAL_ERROR', message: 'Operation unavailable',
      module: 'clientAuthV5', operation: action, requestId: 'fixture-id', diagnosticMessage: 'Operation unavailable'
    })
  }
})

test('clientAuth does not return upstream phone API error details', async () => {
  const { main } = loadClientAuth()
  const result = await main({ action: 'getPhone', phoneCode: 'fixture' })
  assert.equal(result.message, 'Failed to decrypt phone number')
  assert.equal(result.operation, 'getPhone')
  assert.equal(result.success, false)
  assert.doesNotMatch(JSON.stringify(result), /detail|fixture upstream error/)
})
