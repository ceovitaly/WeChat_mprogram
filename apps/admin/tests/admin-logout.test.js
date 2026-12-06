const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const mini = path.join(__dirname, '../miniprogram')

test('explicit Admin logout suppresses auto-login until a real sign-in', () => {
  const storage = new Map()
  const wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    reLaunch: () => {}
  }
  const authSource = fs.readFileSync(path.join(mini, 'utils/auth.js'), 'utf8')
  const authModule = { exports: {} }
  vm.runInNewContext(authSource, { wx, module: authModule, require: id => id === './constants'
    ? { STORAGE_KEYS: { STAFF_USER: 'staffUser' }, ROLES: { ADMIN: 'admin', COUNTER: 'counter' } }
    : { invalidateAll() {} } })
  const auth = authModule.exports
  auth.saveUser({ _id: 'admin-1', role: 'admin' })
  auth.markExplicitLogout()
  auth.clearUser()
  assert.equal(auth.getStoredUser(), null)
  assert.equal(auth.wasExplicitlyLoggedOut(), true)
  let page
  let autoCalls = 0
  const app = { globalData: { isLogged: false } }
  const registerSource = fs.readFileSync(path.join(mini, 'pages/register/register.js'), 'utf8')
  vm.runInNewContext(registerSource, {
    wx, getApp: () => app, Page: config => { page = config },
    require: id => id.endsWith('utils/auth') ? auth
      : id.endsWith('utils/request') ? { callFunction: () => { autoCalls++; return Promise.resolve({ success: true }) } }
        : { CLOUD_FUNCTIONS: { LOGIN_STAFF: 'loginStaffV5' } }
  })
  page.onLoad()
  assert.equal(autoCalls, 0)
  page.finishLogin({ _id: 'admin-1', role: 'admin' })
  assert.equal(auth.wasExplicitlyLoggedOut(), false)
  assert.equal(auth.getStoredUser()._id, 'admin-1')
})

test('a late automatic login response cannot undo explicit logout', async () => {
  const storage = new Map()
  const wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key)
  }
  const authModule = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(mini, 'utils/auth.js'), 'utf8'), {
    wx, module: authModule, require: id => id === './constants'
      ? { STORAGE_KEYS: { STAFF_USER: 'staffUser' }, ROLES: { ADMIN: 'admin', COUNTER: 'counter' } }
      : { invalidateAll() {} }
  })
  const auth = authModule.exports
  let resolveAuto
  let page
  const app = { globalData: { isLogged: false } }
  vm.runInNewContext(fs.readFileSync(path.join(mini, 'pages/register/register.js'), 'utf8'), {
    wx, getApp: () => app, Page: config => { page = config },
    require: id => id.endsWith('utils/auth') ? auth
      : id.endsWith('utils/request') ? { callFunction: () => new Promise(resolve => { resolveAuto = resolve }) }
        : { CLOUD_FUNCTIONS: { LOGIN_STAFF: 'loginStaffV5' } }
  })
  const pending = page.tryAutoLogin()
  auth.markExplicitLogout()
  resolveAuto({ success: true, data: { _id: 'admin-1', role: 'admin' } })
  await pending
  assert.equal(app.globalData.isLogged, false)
  assert.equal(auth.getStoredUser(), null)
})
