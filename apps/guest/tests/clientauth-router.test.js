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
  const page = {
    where: () => page, field: () => page, limit: () => page, skip: () => page, orderBy: () => page,
    get: async () => ({ data: [] }), count: async () => ({ total: 0 }),
    update: async () => ({ stats: { updated: 0 } })
  }
  const doc = {
    get: async () => ({ data: null }), set: async () => ({}),
    update: async () => ({ stats: { updated: 0 } }), remove: async () => ({})
  }
  const collections = []
  const collection = name => {
    collections.push(name)
    if (failReads) throw new Error('fixture database unavailable')
    return Object.assign(Object.create(page), { doc: () => doc })
  }
  const db = { command, serverDate: () => new Date(), collection, runTransaction: async fn => fn({ collection }) }
  const sdk = {
    init() {}, DYNAMIC_CURRENT_ENV: 'fixture-environment',
    database: () => db, getWXContext: () => wxContext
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
  assert.deepEqual(await main({ action: 'notAnAction' }), UNKNOWN)
  assert.deepEqual(collections, [])
})

test('clientAuth router dispatches every original action to a domain handler', async () => {
  const { main, collections } = loadClientAuth()
  for (const action of ACTIONS) {
    const result = await settle(main({ action, eventId: 'fixture-event', token: 'not-a-token', images: [] }))
    assert.notDeepEqual(result, UNKNOWN, action + ' must resolve to a handler')
    assert.ok(collections.length > 0, action + ' must reach its data access')
  }
})

test('clientAuth router keeps the original getMe reply for an unknown guest', async () => {
  const { main } = loadClientAuth()
  assert.deepEqual(await main({ action: 'getMe' }), { success: false, message: 'User not found' })
  assert.deepEqual(await loadClientAuth({ wxContext: { OPENID: 'same-appid-caller' } }).main({ action: 'getMe' }),
    { success: false, message: 'User not found' })
})

test('clientAuth router returns the error envelope, except for the un-awaited geofence pair', async () => {
  const { main } = loadClientAuth({ failReads: true })
  assert.deepEqual(await main({ action: 'getMe' }), { success: false, message: 'fixture database unavailable' })
  for (const action of GEOFENCE_ACTIONS) {
    const outcome = await settle(main({ action, eventId: 'fixture-event', token: 'not-a-token' }))
    assert.ok(outcome && outcome.rejected instanceof Error, action + ' rejections must bypass the error boundary (original behaviour)')
  }
})
