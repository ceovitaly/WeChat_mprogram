'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
const path = require('node:path')
const crypto = require('node:crypto')

const dir = path.resolve(__dirname, '../cloudfunctions/loginStaffV5')
const { hashPassword } = require(path.join(dir, 'passwords.js'))
const openid = 'fixture-openid'
const identityId = crypto.createHash('sha256').update(openid).digest('hex')

function load(staff, identity = null) {
  const rows = new Map([['staff', new Map([[staff._id, staff]])],
    ['staff_identity', new Map(identity ? [[identityId, identity]] : [])]])
  const removals = Symbol('remove')
  const db = {
    command: { remove: () => removals, neq: value => ({ neq: value }) },
    serverDate: () => new Date(),
    RegExp: ({ regexp, options }) => new RegExp(regexp, options),
    runTransaction: async callback => callback(db),
    collection: collection => ({
      where: query => ({ limit: () => ({ get: async () => ({ data: [...rows.get(collection).values()].filter(row =>
        Object.entries(query).every(([key, value]) => value && value.neq !== undefined
          ? row[key] !== value.neq : value instanceof RegExp ? value.test(row[key]) : row[key] === value)) }) }) }),
      doc: id => ({
        get: async () => ({ data: rows.get(collection).get(id) || null }),
        update: async ({ data }) => {
          const current = rows.get(collection).get(id)
          for (const [key, value] of Object.entries(data)) {
            if (value === removals) delete current[key]
            else current[key] = value
          }
        }
      }),
      add: async ({ data }) => {
        if (rows.get(collection).has(data._id)) throw new Error('Duplicate identity')
        rows.get(collection).set(data._id, data)
      }
    })
  }
  const sdk = { init() {}, DYNAMIC_CURRENT_ENV: 'fixture', database: () => db,
    getWXContext: () => ({ OPENID: openid }) }
  delete require.cache[require.resolve(path.join(dir, 'index.js'))]
  const original = Module._load
  Module._load = function (request, parent, main) {
    return request === 'wx-server-sdk' ? sdk : original.call(this, request, parent, main)
  }
  try { return { main: require(path.join(dir, 'index.js')).main, rows } }
  finally { Module._load = original }
}

test('one-time invitation limits failed attempts, then requires a newly issued code', async () => {
  const code = 'fixture-secret-code'
  const member = { _id: 'staff-1', role: 'counter', name: 'Counter', phone: '1234567890',
    temporaryPasswordHash: await hashPassword(code), temporaryPasswordExpiresAt: Date.now() + 60000 }
  const { main } = load(member)
  for (let i = 0; i < 5; i++) {
    assert.equal((await main({ action: 'claimInvitation', phone: member.phone, password: 'wrong' })).success, false)
    assert.equal(member.invitationFailures, i + 1)
  }
  assert.equal((await main({ action: 'claimInvitation', phone: member.phone, password: code })).success, false)
  assert.equal(member.identityBound, undefined)
})

test('claim binds OpenID once and consumes invitation in the same transaction', async () => {
  const code = 'fixture-secret-code'
  const member = { _id: 'staff-1', role: 'counter', name: 'Counter', phone: '1234567890',
    temporaryPasswordHash: await hashPassword(code), temporaryPasswordExpiresAt: Date.now() + 60000 }
  const { main, rows } = load(member)
  const claim = await main({ action: 'claimInvitation', phone: member.phone, password: code })
  assert.equal(claim.success, true)
  assert.equal(member.identityBound, true)
  assert.equal(member.lastOpenid, openid)
  assert.equal(member.temporaryPasswordHash, undefined)
  assert.equal(rows.get('staff_identity').get(identityId).staffId, member._id)
  assert.equal((await main({ action: 'claimInvitation', phone: member.phone, password: code })).success, false)
  assert.equal((await main({ action: 'auto' })).success, true)
  member.accessBlocked = true
  assert.equal((await main({ action: 'auto' })).code, 'STAFF_BLOCKED')
})

test('claim rejects an OpenID identity already owned by another member', async () => {
  const code = 'fixture-secret-code'
  const member = { _id: 'staff-1', role: 'counter', name: 'Counter', phone: '1234567890',
    temporaryPasswordHash: await hashPassword(code), temporaryPasswordExpiresAt: Date.now() + 60000 }
  const { main, rows } = load(member, { staffId: 'other-staff' })
  assert.equal((await main({ action: 'claimInvitation', phone: member.phone, password: code })).success, false)
  assert.equal(member.temporaryPasswordHash !== undefined, true)
  assert.equal(rows.get('staff_identity').get(identityId).staffId, 'other-staff')
})
