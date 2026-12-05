const { callFunction } = require('../../../../utils/request')
const { CLOUD_FUNCTIONS } = require('../../../../utils/constants')

function decode(value) { try { return decodeURIComponent(value || '') } catch (_) { return value || '' } }
const FILTERS = ['All', 'Admin', 'Counter', 'Promoter', 'Guest', 'System', 'Security']
const ACTIONS = { EVENT_CREATED: 'created event', EVENT_UPDATED: 'updated event', EVENT_COMPLETED: 'completed event',
  EVENT_DELETED: 'deleted event', STAFF_ADDED: 'added employee', STAFF_REMOVED: 'removed employee',
  STAFF_ROLE_CHANGED: 'changed employee rights', VENUE_PASSWORD_CHANGED: 'changed venue password',
  GUEST_REGISTERED: 'joined the guest list', GUEST_SWITCHED: 'changed registration',
  GUEST_REGISTRATION_CANCELLED: 'cancelled registration', QR_CHECKIN: 'checked in via QR',
  QR_SCAN: 'scanned QR after check-in', EVENT_AUTO_COMPLETED: 'automatically completed event',
  MANUAL_CHECKIN: 'checked in guest', MANUAL_CHECKIN_NO_SCAN: 'checked in guest — NO SCAN',
  GUEST_UNCHECKED: 'removed arrival', COUNTER_LOGIN_SUCCESS: 'logged into venue',
  COUNTER_LOGIN_DENIED: 'was denied venue access', COUNTER_INVALID_PASSWORD: 'entered an invalid venue password',
  COUNTER_LOGOUT: 'logged out', COUNTER_SESSION_EXPIRED: 'session expired',
  COUNTER_FORCE_LOGOUT: 'ended Counter Session', COUNTER_ACCESS_REVOKED: 'revoked Counter access' }
// Live updates: the newest row's `at` (ms, inclusive) is the cursor. Each tick asks
// historyTimeline for rows with at >= since only, so an idle page fetches nothing and
// a busy one fetches just the new records — never the whole history again.
const LIVE_POLL_MS = 15000
const LIVE_PAGE = 30
const LIVE_MAX_PAGES = 10
const PAGE_SIZE = 30
// Full report paging (export only): the server clamps limit to 50; 200 pages = its
// 10k-row archive ceiling. Never used on a tick.
const REPORT_PAGE = 50
const REPORT_MAX_PAGES = 200
// Local workbook columns. Internal ids, openids and session hashes stay out on purpose.
const SHEET_COLUMNS = ['Time (Shanghai)', 'Type', 'Action', 'Actor', 'Role', 'Result', 'Event', 'Venue', 'Target', 'Details', 'Reason']
function millis(value) {
  const raw = value && value.$date !== undefined ? value.$date : value
  const d = new Date(raw)
  return isNaN(d.getTime()) ? 0 : d.getTime()
}
function shanghai(value) {
  const ms = millis(value)
  return ms ? new Date(ms + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 19) : '—'
}
// Same ordering the server applies (at desc, _id asc) so merged batches stay uniform.
const newestFirst = (a, b) => millis(b.at) - millis(a.at) || String(a._id).localeCompare(String(b._id))
function decorate(row) {
  const type = row.type || ''
  const color = /DENIED|INVALID|REMOVED|CANCELLED|DELETED|REVOKED/.test(type) ? 'red'
    : /UPDATED|CHANGED|UNCHECKED/.test(type) ? 'orange'
      : /CREATED|LOGIN_SUCCESS|STAFF_ADDED/.test(type) ? 'blue'
        : /REGISTERED|CHECKIN|QR_|GUEST_SWITCHED/.test(type) ? 'green' : 'gray'
  const details = row.details || {}
  const diff = Object.keys(details).filter(k => details[k] && Object.prototype.hasOwnProperty.call(details[k], 'from'))
    .map(k => k + ': ' + String(details[k].from == null ? '—' : details[k].from) + ' → ' + String(details[k].to == null ? '—' : details[k].to))
  return { ...row, timeLabel: shanghai(row.at), actorLabel: row.actorName || row.staffName || row.adminName || 'System',
    roleLabel: row.actorRole || row.role || 'system', actionLabel: ACTIONS[type] || type.replace(/_/g, ' ').toLowerCase(),
    objectLabel: row.targetName || row.eventTitle || row.venueName || '—', color,
    detailsLabel: diff.join(' · ') || (details.previousEventTitle ? 'From ' + details.previousEventTitle : '') }
}
function sheetRows(rows) {
  return [SHEET_COLUMNS].concat((rows || []).map(r => {
    const d = decorate(r)
    return [d.timeLabel, d.type || '', d.actionLabel, d.actorLabel, d.roleLabel, d.result || 'success',
      d.eventTitle || '', d.venueName || '', d.objectLabel, d.detailsLabel, d.reason || '']
  }))
}
// "N records · top types" from the full row set. Counts only — no rows reach `data`.
function summaryLabel(rows) {
  const byType = {}
  rows.forEach(r => { byType[r.type || 'OTHER'] = (byType[r.type || 'OTHER'] || 0) + 1 })
  return [rows.length + ' records'].concat(Object.keys(byType).map(t => [t, byType[t]]).sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([t, n]) => n + ' ' + (ACTIONS[t] || t.replace(/_/g, ' ').toLowerCase()))).join(' · ')
}

Page({
  data: { venueId: '', eventId: '', title: 'Activity Timeline', filters: FILTERS, filter: 'All',
    rows: [], offset: 0, hasMore: true, loading: false, search: '', from: '', to: '',
    eventState: '', frozen: false, liveLabel: '', canExport: false, exporting: false, summaryLabel: '' },
  onLoad(options) {
    if ((getApp().globalData.userInfo || {}).role !== 'admin') { wx.reLaunch({ url: '/pages/register/register' }); return }
    const eventId = options.eventId || ''
    // closed → report available, still live; archived/deleted → frozen snapshot, no polling.
    const eventState = ['archived', 'deleted', 'closed'].includes(options.state) ? options.state : ''
    const frozen = eventState === 'archived' || eventState === 'deleted'
    this._seq = 0; this._cursorAt = null; this._initialized = false; this._polling = false; this._liveTimer = null
    this._ready = true
    this.setData({ venueId: options.venueId || '', eventId,
      title: decode(options.eventTitle || options.venueName || 'Activity Timeline'),
      eventState, frozen, canExport: eventState === 'archived' || eventState === 'closed',
      liveLabel: frozen ? eventState + ' · live updates off' : '' })
    this.load(true)
  },
  onShow() {
    if (!this._ready) return
    if (!this.data.frozen) this._startLive()
    // Returning from background: catch up immediately, then keep ticking.
    if (this._initialized) this.poll()
    else if (this._seq > 0 && !this.data.loading) this.load(true)
  },
  onHide() { this._stopLive(); this._seq++ },
  onUnload() { this._stopLive(); this._seq++; clearTimeout(this._searchTimer) },
  _startLive() { if (!this._liveTimer) this._liveTimer = setInterval(() => this.poll(), LIVE_POLL_MS) },
  _stopLive() { if (this._liveTimer) { clearInterval(this._liveTimer); this._liveTimer = null } },
  _range() {
    return { from: this.data.from ? Date.parse(this.data.from + 'T00:00:00+08:00') : null,
      to: this.data.to ? Date.parse(this.data.to + 'T00:00:00+08:00') + 86400000 - 1 : null }
  },
  _params(since, from, to, offset, limit) {
    return { action: 'historyTimeline', venueId: this.data.venueId, eventId: this.data.eventId,
      role: this.data.filter, search: this.data.search, since, from, to, offset, limit }
  },
  changeFilter(e) { this.setData({ filter: e.currentTarget.dataset.filter }); this.load(true) },
  searchInput(e) { this.setData({ search: e.detail.value }); clearTimeout(this._searchTimer); this._searchTimer = setTimeout(() => this.load(true), 350) },
  fromChange(e) { this.setData({ from: e.detail.value }); this.load(true) },
  toChange(e) { this.setData({ to: e.detail.value }); this.load(true) },
  // A reset supersedes any request in flight (seq bump); its late answer is dropped.
  async load(reset) {
    if (!reset && (this.data.loading || !this.data.hasMore)) return
    const seq = reset ? ++this._seq : this._seq
    this.setData({ loading: true })
    try {
      const { from, to } = this._range()
      const res = await callFunction(CLOUD_FUNCTIONS.MANAGE_APPLICATIONS, this._params(null, from, to, reset ? 0 : this.data.offset, PAGE_SIZE))
      if (seq !== this._seq) return
      if (!res || !res.success) throw new Error('History unavailable')
      const rows = (res.data || []).map(decorate)
      const known = new Set((reset ? [] : this.data.rows).map(r => r._id))
      const fresh = rows.filter(r => !known.has(r._id))
      if (reset) this._cursorAt = rows.length ? millis(rows[0].at) : (res.serverNow || Date.now()) - 5000
      this._initialized = true
      this.setData({ rows: reset ? rows : this.data.rows.concat(fresh), offset: res.nextOffset, hasMore: res.hasMore })
    } catch (_) { if (seq === this._seq) wx.showToast({ title: 'History unavailable', icon: 'none' }) }
    finally { if (seq === this._seq) this.setData({ loading: false }) }
  },
  loadMore() { this.load(false) },
  // Live tick. Silent: no toasts — a failed tick only marks the indicator and the
  // next tick retries. Stops entirely while the page is hidden (onHide).
  async poll() {
    if (!this._ready || this._polling || this.data.loading || this.data.frozen) return
    this._polling = true
    const seq = this._seq
    try {
      const { from, to } = this._range()
      const cursor = this._cursorAt
      const seen = new Set(this.data.rows.map(r => r._id))
      const fresh = []
      let offset = 0, hasMore = !!cursor, pages = 0, now = Date.now()
      while (hasMore && pages < LIVE_MAX_PAGES) {
        const res = await callFunction(CLOUD_FUNCTIONS.MANAGE_APPLICATIONS, this._params(cursor, from, to, offset, LIVE_PAGE))
        if (seq !== this._seq) return
        if (!res || !res.success) throw new Error('History unavailable')
        ;(res.data || []).forEach(r => { if (!seen.has(r._id)) { seen.add(r._id); fresh.push(decorate(r)) } })
        hasMore = !!res.hasMore; offset = res.nextOffset; pages++
        if (res.serverNow) now = res.serverNow
      }
      if (seq !== this._seq) return
      if (fresh.length) {
        // With `since` the server answers oldest-first; re-order like the list, then
        // advance the cursor to the newest row. Inclusive `since` + _id de-dup keeps
        // the same-millisecond boundary safe; serverNow is taken after the query
        // server-side, so it is only used for the clock label, never as the cursor.
        fresh.sort(newestFirst)
        this._cursorAt = millis(fresh[0].at) || cursor
        // Prepended rows shift the server-side offset the "Load more" cursor points at.
        this.setData({ rows: fresh.concat(this.data.rows), offset: this.data.offset + fresh.length })
      }
      this.setData({ liveLabel: 'Live · ' + shanghai(now).slice(11) })
    } catch (_) { if (seq === this._seq) this.setData({ liveLabel: 'Live · reconnecting' }) }
    finally { this._polling = false }
  },
  // Pages a timeline query to exhaustion (bounded). Order-agnostic: callers sort.
  async _collect(fetch) {
    const out = []
    let offset = 0, hasMore = true, pages = 0
    while (hasMore && pages < REPORT_MAX_PAGES) {
      const res = await fetch(offset)
      if (!res || !res.success) throw new Error((res && res.message) || 'Report unavailable')
      out.push(...(res.data || [])); hasMore = !!res.hasMore; offset = res.nextOffset; pages++
    }
    if (hasMore) throw new Error('Report exceeds export limit')
    return out
  },
  // Download the server-generated, verified Report 3 in authorized chunks.
  async exportReport() {
    if (this.data.exporting || !this.data.canExport) return
    this.setData({ exporting: true })
    wx.showLoading({ title: 'Building report', mask: true })
    try {
      const chunks = []
      let offset = 0, total = null, digest = ''
      do {
        const res = await callFunction(CLOUD_FUNCTIONS.MANAGE_APPLICATIONS,
          { action: 'getEventActivityReportFile', eventId: this.data.eventId, offset })
        if (!res || !res.success || typeof res.data !== 'string' ||
          !Number.isFinite(res.total) || res.total > 16 * 1024 * 1024 ||
          res.offset !== offset || res.nextOffset <= offset ||
          (total !== null && (total !== res.total || digest !== res.sha256))) throw new Error('Report transfer failed')
        total = res.total; digest = res.sha256
        const chunk = new Uint8Array(wx.base64ToArrayBuffer(res.data))
        if (chunk.length !== res.nextOffset - offset) throw new Error('Incomplete report chunk')
        chunks.push(chunk); offset = res.nextOffset
        if (res.done) break
      } while (offset < total)
      if (offset !== total) throw new Error('Incomplete report file')
      const bytes = new Uint8Array(total)
      let copied = 0
      chunks.forEach(chunk => { bytes.set(chunk, copied); copied += chunk.length })
      const filePath = wx.env.USER_DATA_PATH + '/event-activity-report-3.xlsx'
      await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({
        filePath, data: bytes.buffer, success: resolve, fail: reject }))
      wx.hideLoading()
      await new Promise((resolve, reject) => wx.openDocument({ filePath, fileType: 'xlsx', showMenu: true,
        success: resolve, fail: reject }))
    } catch (e) {
      const message = e && typeof e.message === 'string' && e.message.length <= 30 ? e.message : 'Report unavailable'
      wx.hideLoading(); wx.showToast({ title: message, icon: 'none' })
    } finally { this.setData({ exporting: false }) }
  }
})
