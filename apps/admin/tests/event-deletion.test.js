'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

test('V5 event deletion preserves linked registrations and checks paid orders', () => {
  const cloud = read('cloudfunctions/manageApplicationsV5/events.js')
  const calendar = read('miniprogram/pages/admin/calendar/calendar.js')
  const clientAuth = fs.readFileSync(path.join(root, '../guest/cloudfunctions/clientAuth/checkin.js'), 'utf8')
  const payments = read('cloudfunctions/payments/index.js')

  assert.match(cloud, /data:\s*\{[\s\S]*?deleting:\s*true[\s\S]*?isClosed:\s*true/)
  assert.match(cloud, /ensureNoOrders\(\)/)
  assert.match(cloud, /ensureNoPaidTickets\(\)/)
  assert.match(cloud, /EVENT_DELETE_HAS_REGISTRATIONS/)
  assert.match(cloud, /linked\.total !== 0/)
  assert.match(cloud, /deletionOperationId: operationId/)
  assert.doesNotMatch(cloud, /MAX_DELETE_BATCHES/)
  // TypeScript CJS emit wraps imported calls as `(0, module_1.fn)(...)`; the
  // condition, order and function are unchanged from the original source.
  assert.match(clientAuth, /ev\.deleting\s*\|\|\s*(?:\(0,\s*[\w.]+\.)?eventHasFinished/)
  assert.match(payments, /eventDoc\.deleting === true/)
  assert.doesNotMatch(payments, /eventDoc\.deleting === true\s*\|\|\s*eventDoc\.isClosed === true/)
  assert.match(calendar, /events:\s*this\.data\.events\.filter\(event => event\._id !== id\)/)
})
