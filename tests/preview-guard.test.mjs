import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
for (const app of ['admin', 'guest']) {
  test(`${app}: local preview blocks every unmocked remote API before App()`, async () => {
    let originalCalls = 0
    const wx = {
      cloud: { callFunction() { originalCalls++ }, database() { originalCalls++ } },
      request() { originalCalls++ }, requestPayment() { originalCalls++ }
    }
    const source = readFileSync(new URL(`../apps/${app}/miniprogram/app.js`, import.meta.url), 'utf8')
    assert.match(source, /^\/\/ LOCAL MOCK PREVIEW ONLY:[^\n]*\nrequire\('\.\/preview\.local'\)\(wx\)/)
    require(`../apps/${app}/miniprogram/preview.local.js`)(wx)
    assert.deepEqual((await wx.cloud.database().collection('registrations').where({}).get()).data, [])
    assert.equal((await wx.cloud.database().collection('guests').where({ _openid: 'preview-guest' }).get()).data[0]._id, 'preview-guest')
    assert.equal((await wx.cloud.database().collection('events').doc('preview-event-1').get()).data.title, 'Preview Night — Glass Demo')
    assert.ok(wx.cloud.database().command.gte('2026-01-01').and(wx.cloud.database().command.lte('2026-12-31')))
    assert.equal(wx.getStorageSync('staffUser').role, 'admin')
    await assert.rejects(wx.cloud.database().collection('registrations').add({ data: {} }), /blocked/)
    await assert.rejects(new wx.cloud.Cloud({}).database().collection('guests').doc('x').update({ data: {} }), /blocked/)
    await assert.rejects(wx.cloud.callFunction({ name: 'payments', data: {} }), /blocked/)
    assert.equal((await wx.cloud.callFunction({ name: 'manageApplicationsV5', data: { action: 'getEvents' } })).result.data[0]._id, 'preview-event-1')
    await assert.rejects(wx.cloud.callFunction({ name: 'manageApplicationsV5', data: { action: 'deleteEvent' } }), /blocked/)
    await assert.rejects(new wx.cloud.Cloud({}).callFunction({ name: 'missing' }), /blocked/)
    await assert.rejects(wx.cloud.getTempFileURL({ fileList: [] }), /blocked/)
    await assert.rejects(wx.cloud.uploadFile({}), /blocked/)
    await assert.rejects(wx.cloud.callContainer({}), /blocked/)
    await assert.rejects(new wx.cloud.Cloud({}).callContainer({}), /blocked/)
    await assert.rejects(wx.cloud.openapi.anything({}), /blocked/)
    await assert.rejects(wx.request({ url: 'https://example.com' }), /blocked/)
    await assert.rejects(wx.requestPayment({}), /blocked/)
    await assert.rejects(wx.downloadFile({}), /blocked/)
    await assert.rejects(wx.connectSocket({}), /blocked/)
    await assert.rejects(wx.sendSocketMessage({}), /blocked/)
    assert.equal(originalCalls, 0)
    if (app === 'guest') {
      assert.equal((await new wx.cloud.Cloud({}).callFunction({ name: 'login' })).result.openid, 'preview-guest')
      const feed = (await wx.cloud.callFunction({ name: 'clientAuthV5', data: { action: 'getEvents' } })).result
      assert.equal(feed.success, true)
      assert.equal(feed.data.length, 2)
      assert.ok(feed.data.every((e) => e.status === 'active' && e._id.startsWith('preview-')))
      await assert.rejects(wx.cloud.callFunction({ name: 'clientAuthV5', data: { action: 'register' } }), /blocked/)
    }
  })
}

test('read-only wx.cloud getter (real DevTools runtime): patched in place, production unreachable', async () => {
  let originalCalls = 0
  class RealCloud { callFunction() { originalCalls++ } database() { originalCalls++ } }
  const realCloud = { callFunction() { originalCalls++ }, database() { originalCalls++ }, Cloud: RealCloud }
  const wx = {}
  Object.defineProperty(wx, 'cloud', { get() { return realCloud }, configurable: false })
  for (const name of ['request', 'requestPayment']) Object.defineProperty(wx, name, { value() { originalCalls++ }, writable: false, configurable: true })
  require('../apps/guest/miniprogram/preview.local.js')(wx)
  assert.deepEqual((await wx.cloud.database().collection('registrations').get()).data, [])
  await assert.rejects(wx.cloud.database().collection('registrations').remove(), /blocked/)
  await assert.rejects(new wx.cloud.Cloud({}).database().collection('guests').set({ data: {} }), /blocked/)
  await assert.rejects(wx.cloud.callFunction({ name: 'payments' }), /blocked/)
  await assert.rejects(new wx.cloud.Cloud({}).callFunction({ name: 'payments' }), /blocked/)
  await assert.rejects(wx.cloud.uploadFile({}), /blocked/)
  await assert.rejects(wx.request({ url: 'https://example.com' }), /blocked/)
  await assert.rejects(wx.requestPayment({}), /blocked/)
  assert.equal(originalCalls, 0)
  assert.equal((await wx.cloud.callFunction({ name: 'login' })).result.openid, 'preview-guest')
})
