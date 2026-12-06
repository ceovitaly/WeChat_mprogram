'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const adminRoot = path.join(__dirname, '..')
const betaRoot = path.join(adminRoot, '..')
const guestRoot = path.join(adminRoot, '..', 'guest')

const read = file => fs.readFileSync(file, 'utf8')
const adminClientAuth = path.join(adminRoot, 'cloudfunctions/clientAuth/index.js')
// Stage 2: the guest clientAuth runtime is split into domain modules; the
// invariants below are checked across every runtime module of the bundle.
const guestClientAuthDir = path.join(guestRoot, 'cloudfunctions/clientAuth')
const guestClientAuthModules = fs.readdirSync(guestClientAuthDir).filter(name => name.endsWith('.js')).sort()
  .map(name => path.join(guestClientAuthDir, name))
const guestClientAuthEvents = path.join(guestClientAuthDir, 'events.js')

test('clientAuth uses environment-backed WeChat credentials without logging phone payloads', () => {
  for (const files of [[adminClientAuth], guestClientAuthModules]) {
    const sources = files.map(read)
    for (const source of sources) {
      assert.doesNotMatch(source, /const\s+SECRET\s*=\s*['"][^'"]+['"]/)
      assert.doesNotMatch(source, /phone API result/)
    }
    assert.ok(sources.some(source => /cloud\.openapi/.test(source)), 'phone decryption must go through cloud.openapi')
  }
  for (const root of [adminRoot, guestRoot]) {
    const config = read(path.join(root, 'cloudfunctions/clientAuth/wechatConfig.js'))
    assert.match(config, /GUEST_WECHAT_APPID/)
    assert.match(config, /GUEST_WECHAT_APP_SECRET/)
  }
})

test('both clientAuth bundles preserve the same shared check-in token implementation', () => {
  assert.equal(
    read(path.join(adminRoot, 'cloudfunctions/clientAuth/checkinTokens.js')),
    read(path.join(guestRoot, 'cloudfunctions/clientAuth/checkinTokens.js'))
  )
})

test('counter lifecycle only calls the implemented QR cleanup method', () => {
  const source = read(path.join(adminRoot, 'miniprogram/pages/counter/work/work.js'))
  assert.doesNotMatch(source, /_stopQrRotation\s*\(/)
  assert.match(source, /onHide\(\)[\s\S]*?_stopQrCountdown\s*\(/)
  assert.match(source, /onUnload\(\)[\s\S]*?_stopQrCountdown\s*\(/)
})

test('EVENT_OVER is not presented as a successful or duplicate registration', () => {
  const detail = read(path.join(guestRoot, 'miniprogram/pages/event-detail/event-detail.js'))
  const register = read(path.join(guestRoot, 'miniprogram/pages/register/register.js'))
  assert.doesNotMatch(detail, /ALREADY_REGISTERED['"]\s*\|\|\s*r\.code\s*===\s*['"]EVENT_OVER/)
  assert.match(detail, /r\.code\s*===\s*['"]EVENT_OVER['"][\s\S]*?Event has ended/)
  assert.match(register, /r\.code\s*===\s*['"]EVENT_OVER['"][\s\S]*?Event has ended/)
})

test('V5 counter invitations use generated passwords and expiring hashed claims', () => {
  const source = read(path.join(adminRoot, 'cloudfunctions/manageStaffV5/index.js'))
  assert.match(source, /generatePassword\s*=\s*\(length\s*=\s*12\)/)
  assert.match(source, /temporaryPasswordHash:\s*invitationHash/)
  assert.match(source, /temporaryPasswordExpiresAt:\s*Date\.now\(\)\s*\+\s*24/)
})

test('guest feed loads events through clientAuth and renders before image enrichment', () => {
  const source = read(path.join(guestRoot, 'miniprogram/pages/feed/feed.js'))
  assert.match(source, /callFunction\(\{[\s\S]*?name:\s*['"]clientAuthV5['"][\s\S]*?action:\s*['"]getEvents['"]/)
  assert.match(source, /clientAuth getEvents failed, using DB fallback/)
  assert.match(source, /Array\.isArray\(cachedEvents\)\s*&&\s*cachedEvents\.length\s*>\s*0/)
  const immediateRender = source.indexOf('self.renderEvents(events, true)')
  const enrichment = source.indexOf('self.enrichEventImages(events)', immediateRender)
  assert.ok(immediateRender >= 0, 'feed must render the base event list')
  assert.ok(enrichment > immediateRender, 'image enrichment must happen after the base list renders')
})

test('guest feed defaults to full-width event cards', () => {
  const template = read(path.join(guestRoot, 'miniprogram/pages/feed/feed.wxml'))
  const styles = read(path.join(guestRoot, 'miniprogram/pages/feed/feed.wxss'))

  assert.match(template, /wx:if="\{\{!showPaidEvents && filteredEvents\.length > 0\}\}"/)
  assert.match(template, /wx:for="\{\{filteredEvents\}\}"[\s\S]*?class="event-card/)
  assert.match(template, /class="[^"]*wallet-btn[^"]*"[\s\S]*?catchtap="goToTickets"[\s\S]*?VIEW IN WALLET/)
  assert.match(styles, /\.event-list-container\s*\{[^}]*flex-direction:\s*column/)
  assert.match(styles, /\.event-card\s*\{[^}]*width:\s*100%/)
})

test('Events navigation shows all paid events in a two-column grid', () => {
  const template = read(path.join(guestRoot, 'miniprogram/pages/feed/feed.wxml'))
  const controller = read(path.join(guestRoot, 'miniprogram/pages/feed/feed.js'))
  const styles = read(path.join(guestRoot, 'miniprogram/pages/feed/feed.wxss'))

  assert.match(template, /<app-tabs[\s\S]*?active-tab="\{\{showPaidEvents \? 'events' : 'feed'\}\}"/)
  assert.match(controller, /showPaidEvents:\s*false/)
  assert.match(controller, /onAppTabChange:\s*function\(e\)[\s\S]*?setFeedTab/)
  assert.match(controller, /splitVisibleEvents\(filtered\)/)
  assert.match(controller, /paidEvents\s*=\s*visible\.events/)
  assert.match(template, /wx:if="\{\{showPaidEvents && paidEvents\.length > 0\}\}"/)
  assert.match(template, /wx:for="\{\{paidEvents\}\}"[\s\S]*?class="event-tile/)
  assert.match(template, /class="event-tile-join"[\s\S]*?catchtap="goToTicketDirect"/)
  assert.match(template, /class="event-tile-wallet"[\s\S]*?catchtap="goToTickets"[\s\S]*?View in Wallet/)
  assert.match(template, /showPaidEvents && paidEvents\.length === 0[\s\S]*?wx:if="\{\{selectedDate \|\| searchKeyword\}\}"[\s\S]*?bindtap="clearAllFilters"/)
  assert.match(styles, /\.event-grid-container\s*\{[^}]*flex-direction:\s*row[^}]*flex-wrap:\s*wrap/)
  assert.match(styles, /\.event-grid-container \.event-tile\s*\{[^}]*flex:\s*0 0 calc\(\(100% - 20rpx\) \/ 2\)/)
})

test('event detail shows photos only from its event venue', () => {
  const controller = read(path.join(guestRoot, 'miniprogram/pages/event-detail/event-detail.js'))
  const template = read(path.join(guestRoot, 'miniprogram/pages/event-detail/event-detail.wxml'))
  const styles = read(path.join(guestRoot, 'miniprogram/pages/event-detail/event-detail.wxss'))

  assert.match(controller, /venuePhotos:\s*\[\]/)
  assert.match(controller, /action:\s*['"]getVenueGalleries['"]/)
  assert.match(controller, /v\._id\s*===\s*event\.venueId/)
  assert.match(controller, /v\.name\s*===\s*event\.venueName/)
  assert.match(controller, /action:\s*['"]resolveImages['"]/)
  assert.match(template, /wx:if="\{\{venuePhotos\.length > 0\}\}"[\s\S]*?wx:for="\{\{venuePhotos\}\}"/)
  assert.match(template, /bindtap="previewVenuePhoto"[\s\S]*?data-url="\{\{item\}\}"/)
  assert.equal((template.match(/open-type="share"/g) || []).length, 3)
  assert.match(template, /isRegistered && !canUpgrade[\s\S]*?bindtap="goToTickets"[\s\S]*?View in Wallet/)
  assert.match(controller, /goToTickets:\s*function\(\)[\s\S]*?['"]\/pages\/mytickets\/mytickets['"]/)
  assert.match(styles, /\.venue-photo-list\s*\{[^}]*display:\s*flex/)
})

test('event editor persists an external link and event detail can copy it', () => {
  const editor = read(path.join(adminRoot, 'miniprogram/packageAdmin/pages/admin/event-edit/event-edit.js'))
  const editorTemplate = read(path.join(adminRoot, 'miniprogram/packageAdmin/pages/admin/event-edit/event-edit.wxml'))
  const detail = read(path.join(guestRoot, 'miniprogram/pages/event-detail/event-detail.js'))
  const detailTemplate = read(path.join(guestRoot, 'miniprogram/pages/event-detail/event-detail.wxml'))

  assert.match(editorTemplate, /value="\{\{externalLink\}\}"[\s\S]*?bindinput="onExternalLinkInput"/)
  assert.match(editor, /externalLink:\s*e\.externalLink\s*\|\|\s*['"]/)
  assert.match(editor, /eventData\s*=\s*\{[\s\S]*?externalLink/)
  assert.match(detail, /copyExternalLink:\s*function\(\)[\s\S]*?wx\.setClipboardData/)
  assert.equal((detailTemplate.match(/bindtap="copyExternalLink"/g) || []).length, 3)
  assert.equal((detailTemplate.match(/class="icon icon--link btn-copy-icon"/g) || []).length, 3)
})

test('admin can keep a paid event exclusively in Events while Feed excludes it', () => {
  const editor = read(path.join(adminRoot, 'miniprogram/packageAdmin/pages/admin/event-edit/event-edit.js'))
  const editorTemplate = read(path.join(adminRoot, 'miniprogram/packageAdmin/pages/admin/event-edit/event-edit.wxml'))
  const feed = read(path.join(guestRoot, 'miniprogram/pages/feed/feed.js'))
  const guestCloud = read(guestClientAuthEvents)

  assert.match(editorTemplate, /Show only in Events[\s\S]*?checked="\{\{eventsOnly\}\}"[\s\S]*?bindchange="toggleEventsOnly"/)
  assert.match(editor, /eventsOnly:\s*e\.eventsOnly\s*===\s*true/)
  assert.match(editor, /toggleEventsOnly\(e\)/)
  assert.match(editor, /eventData\s*=\s*\{[\s\S]*?eventsOnly/)
  assert.match(feed, /splitVisibleEvents\(filtered\)/)
  assert.match(feed, /var marked = visible\.main/)
  assert.match(feed, /var paidEvents = visible\.events/)
  assert.match(guestCloud, /SAFE_FIELDS[\s\S]*?eventsOnly/)
})
