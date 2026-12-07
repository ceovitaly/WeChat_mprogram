'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')

test('manageStaff never returns password fields in roster queries', () => {
  const source = read('cloudfunctions/manageStaffV5/index.js')
  const roster = source.split('// GET ALL STAFF')[1].split('// ADD NEW STAFF')[0]
  assert.match(roster, /\.field\(\{[\s\S]*?_id:\s*true[\s\S]*?lastLogin:\s*true[\s\S]*?\}\)/)
  assert.doesNotMatch(roster, /password:\s*true/)
  assert.doesNotMatch(roster, /lastOpenid:\s*true/)
  const projections = [...roster.matchAll(/\.field\(\{([^}]+)\}\)/g)].map(match => match[1])
  assert.equal(projections.length, 2)
  assert.match(projections[0], /accessBlocked:\s*true/)
  assert.doesNotMatch(projections[1], /accessBlocked/)
})

test('staff UI does not render, cache, or copy stored passwords', () => {
  const js = read('miniprogram/packageAdmin/pages/admin/staff/staff.js')
  const wxml = read('miniprogram/packageAdmin/pages/admin/staff/staff.wxml')

  assert.doesNotMatch(js, /item\.password/)
  assert.doesNotMatch(js, /copyCredentials/)
  assert.doesNotMatch(wxml, /item\.password/)
  assert.match(js, /res\.password/)
  assert.match(js, /setClipboardData/)
  assert.match(wxml, /leave it unchanged to keep it/i)
})
