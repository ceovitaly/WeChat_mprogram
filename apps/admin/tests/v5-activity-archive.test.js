'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const previousPurge = process.env.ACTIVITY_HISTORY_PURGE
process.env.ACTIVITY_HISTORY_PURGE = 'on'
const archive = require('../cloudfunctions/manageApplicationsV5/activityArchive.js')
if (previousPurge === undefined) delete process.env.ACTIVITY_HISTORY_PURGE
else process.env.ACTIVITY_HISTORY_PURGE = previousPurge

function historyDB(count) {
  const rows = Array.from({ length: count }, (_, n) => ({
    _id: String(n).padStart(6, '0'), eventId: 'event-1', type: 'COUNTER_LOGIN_SUCCESS'
  }))
  return {
    command: { gt: value => ({ after: value }) },
    collection: () => ({
      where: query => ({
        orderBy: () => ({ limit: size => ({
          get: async () => ({ data: rows.filter(row => !query._id || row._id > query._id.after).slice(0, size) })
        }) })
      })
    })
  }
}

test('activity archive does not enable cleanup even when environment requests it', () => {
  assert.equal(archive.PURGE_ENABLED, false)
})

test('activity archive accepts exactly the bounded history limit', async () => {
  assert.equal((await archive.collect(historyDB(archive.MAX_ROWS), 'event-1')).length, archive.MAX_ROWS)
})

test('activity archive refuses a partial snapshot beyond the history limit', async () => {
  await assert.rejects(archive.collect(historyDB(archive.MAX_ROWS + 1), 'event-1'),
    { message: 'ARCHIVE_LIMIT_EXCEEDED' })
})
