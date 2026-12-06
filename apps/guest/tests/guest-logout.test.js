const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const mini = path.join(__dirname, '../miniprogram')
const read = rel => fs.readFileSync(path.join(mini, rel), 'utf8')

const PROFILE = { _id: 'guest-1', _openid: 'openid-1', nickName: 'Alex' }

// Fake wx Storage in one of two shapes:
//   real      — a working key/value store (DevTools / device)
//   blackhole — every write is dropped and every read answers '' — the
//               fail-closed LOCAL MOCK PREVIEW guard's Storage stub
function fakeStorage(mode) {
  const store = new Map()
  if (mode === 'blackhole') {
    return { getStorageSync: () => '', setStorageSync: () => {}, removeStorageSync: () => {}, store }
  }
  return {
    getStorageSync: key => (store.has(key) ? store.get(key) : ''),
    setStorageSync: (key, value) => { store.set(key, value) },
    removeStorageSync: key => { store.delete(key) },
    store
  }
}

// Fresh app session + auth module. `lookup` is the answer handed to the
// guests-collection read (the preview mock answers it with a guest record for
// every query, exactly like a returning user's live document).
function loadAuth({ storageMode = 'real', lookup = () => Promise.resolve({ data: [PROFILE] }) } = {}) {
  const reads = { guests: 0 }
  const app = {
    globalData: { openid: 'openid-1', userInfo: null },
    getOpenid: cb => cb('openid-1'),
    getCloud: cb => cb({
      database: () => ({
        collection: () => ({
          where: () => ({ limit: () => ({ get: () => { reads.guests++; return lookup() } }) })
        })
      })
    })
  }
  const wx = Object.assign({ reLaunch: () => {}, showModal: () => {} }, fakeStorage(storageMode))
  const mod = { exports: {} }
  vm.runInNewContext(read('utils/auth.js'), { wx, getApp: () => app, console, module: mod })
  return { auth: mod.exports, app, wx, reads }
}

const authOf = auth => new Promise(resolve => auth.getAuth(resolve))

test('explicit Guest logout stays signed out when Storage writes are dropped (LOCAL MOCK PREVIEW)', async () => {
  const { auth, app, reads } = loadAuth({ storageMode: 'blackhole' })
  auth.completeSignIn(PROFILE)
  assert.equal(await authOf(auth), PROFILE)

  auth.logout()

  // The guest record still exists, so any re-resolution would sign back in.
  assert.equal(await authOf(auth), null)
  assert.equal(reads.guests, 0)
  assert.equal(app.globalData.userInfo, null)
  assert.equal(app.globalData.authState, null)
})

test('explicit logout clears the cached profile, persists the intent flag and never re-resolves', async () => {
  const { auth, app, wx, reads } = loadAuth()
  auth.completeSignIn(PROFILE)
  wx.setStorageSync('pendingEventId', 'event-9')
  assert.equal(await authOf(auth), PROFILE)

  auth.logout()

  assert.equal(wx.getStorageSync('loggedOut'), '1')
  assert.equal(wx.getStorageSync('userInfo'), '')
  assert.equal(wx.getStorageSync('pendingEventId'), '')
  assert.equal(app.globalData.userInfo, null)
  assert.equal(app.globalData.openid, 'openid-1')
  assert.equal(await authOf(auth), null)
  assert.equal(await authOf(auth), null)
  assert.equal(reads.guests, 0)
})

test('a guest-record lookup already in flight at logout cannot sign the user back in', async () => {
  let answer
  const { auth, app } = loadAuth({ lookup: () => new Promise(resolve => { answer = resolve }) })
  const waiting = authOf(auth)
  auth.logout()
  answer({ data: [PROFILE] })
  assert.equal(await waiting, null)
  await new Promise(resolve => setImmediate(resolve))

  assert.equal(app.globalData.userInfo, null)
  assert.equal(app.globalData.authState, null)
  assert.equal(await authOf(auth), null)
})

test('a logout persisted by an earlier session keeps the next launch anonymous', async () => {
  const { auth, wx, reads } = loadAuth()
  wx.setStorageSync('loggedOut', '1')
  assert.equal(await authOf(auth), null)
  assert.equal(reads.guests, 0)
})

test('only a successful sign-in clears the logout; reading auth state never does', async () => {
  const { auth, wx } = loadAuth()
  auth.logout()
  assert.equal(await authOf(auth), null)
  assert.equal(await authOf(auth), null)
  assert.equal(wx.getStorageSync('loggedOut'), '1')

  auth.completeSignIn(PROFILE)
  assert.equal(wx.getStorageSync('loggedOut'), '')
  assert.equal(wx.getStorageSync('userInfo')._id, 'guest-1')
  assert.equal(await authOf(auth), PROFILE)
})

test('Profile logout lands on the anonymous feed and leaves no signed-in state behind', async () => {
  const { auth, app, wx } = loadAuth()
  auth.completeSignIn(PROFILE)
  const calls = { reLaunch: [], profileDot: [], walletDot: [] }
  wx.showModal = opts => opts.success({ confirm: true })
  wx.reLaunch = opts => calls.reLaunch.push(opts.url)
  const tabDots = {
    updateProfileDot: profile => calls.profileDot.push(profile),
    updateWalletDot: on => calls.walletDot.push(on)
  }
  let page
  vm.runInNewContext(read('pages/me/me.js'), {
    wx, getApp: () => app, Page: config => { page = config }, console,
    require: id => id.endsWith('utils/auth.js') ? auth
      : id.endsWith('utils/tab-dots.js') ? tabDots
        : (() => { throw new Error('unexpected require ' + id) })()
  })
  page.data = Object.assign({}, page.data, { userInfo: PROFILE, isAnonymous: false })
  page.setData = patch => Object.assign(page.data, patch)
  app.globalData.guestTopTab = 'profile'

  page.logout()

  assert.deepEqual(calls.reLaunch, ['/pages/feed/feed'])
  assert.deepEqual(calls.profileDot, [null])
  assert.deepEqual(calls.walletDot, [false])
  assert.equal(page.data.userInfo, null)
  assert.equal(page.data.isAnonymous, true)
  assert.equal(await authOf(auth), null)
})
