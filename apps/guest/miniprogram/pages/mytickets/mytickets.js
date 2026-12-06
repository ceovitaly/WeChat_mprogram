const app = getApp();
const auth = require('../../utils/auth.js');
const { callFunction } = require('../../utils/cloud.js');
const pay = require('../../utils/pay.js');
const tabDots = require('../../utils/tab-dots.js');
const checkinLocation = require('../../utils/checkinLocation.js');

function isConfirmedFreeTicket(ticket) {
  const type = String(ticket.ticketType || '').trim().toLowerCase();
  // Missing paid is not proof of free entry: require the issued free snapshot
  // and reject any purchase/payment markers, including an unpaid upgrade.
  return ticket.status === 'confirmed' && ['free', 'free entry'].includes(type) &&
    (ticket.paid == null || ticket.paid === false) &&
    (!ticket.ticketId || ticket.ticketId === 'free') &&
    !ticket.orderId && !ticket.paymentId && !ticket.transactionId && !ticket.outTradeNo &&
    !ticket.paymentStatus && !ticket.paidAt && !ticket.paidAtMs &&
    ticket.paidAmountFen == null && ticket.amountFen == null;
}

function ticketEndTime(ticket, event) {
  const date = (event && event.date) || ticket.eventDate;
  const explicitEnd = (event && event.endDate) || ticket.eventEndDate;
  const parts = String(explicitEnd || date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!parts) return null;
  const end = String((event && event.endTime) || ticket.eventEndTime || '').match(/^(\d{1,2}):(\d{2})$/);
  const start = String((event && event.startTime) || ticket.eventStartTime || '').match(/^(\d{1,2}):(\d{2})$/);
  const day = new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
  if (!end || Number(end[1]) > 23 || Number(end[2]) > 59) {
    // Legacy snapshots without an end time remain valid until local midnight.
    day.setDate(day.getDate() + 1);
    return day.getTime();
  }
  day.setHours(Number(end[1]), Number(end[2]), 0, 0);
  // A 22:00–04:00 event ends the following morning, not at its start date's midnight.
  if (!explicitEnd && start && Number(end[1]) * 60 + Number(end[2]) <= Number(start[1]) * 60 + Number(start[2])) {
    day.setDate(day.getDate() + 1);
  }
  return day.getTime();
}

Page({
  data: {
    activeTickets: [],
    pastTickets: [],
    visibleTickets: [],
    activeTab: 'active',
    isLoading: false,
    isAnonymous: false,
    detailTicket: null,
    // WeChat's privacy-authorization sheet (see showPrivacyModal below).
    showPrivacyModal: false
  },

  onShow() {
    this._walletVisible = true;
    app.globalData.guestTopTab = 'wallet';
    app.getCloud((cloud) => {
      if (!this._walletVisible) return;
      this.cloud = cloud;
      this.fetchTickets();
    });
  },

  onHide() {
    this._walletVisible = false;
    this._ticketRequestId = (this._ticketRequestId || 0) + 1;
    clearTimeout(this._expiryTimer);
    // Foreground-only by contract: the post-check-in location watch never
    // outlives this screen. The guest is told so in the consent dialog.
    checkinLocation.stopTracking();
  },

  onUnload() {
    this.onHide();
    this._clearFix();
  },

  fetchTickets: function() {
    const requestId = this._ticketRequestId = (this._ticketRequestId || 0) + 1;
    this.setData({ isLoading: true, detailTicket: null });
    auth.getAuth(async (profile) => {
      if (requestId !== this._ticketRequestId) return;
      if (!profile) {
        this._walletTickets = [];
        this._walletOwner = null;
        clearTimeout(this._expiryTimer);
        this.setData({
          isAnonymous: true,
          activeTickets: [],
          pastTickets: [],
          visibleTickets: [],
          isLoading: false
        });
        tabDots.updateWalletDot(false);
        return;
      }
      if (this._walletOwner !== profile._openid) {
        this._walletOwner = profile._openid;
        this._walletTickets = [];
        this.setData({ activeTickets: [], pastTickets: [], visibleTickets: [] });
      }
      if (!this.cloud) {
        this.setData({ isLoading: false });
        return;
      }
      try {
        await this._loadIssuedTickets(profile, requestId);
        if (requestId !== this._ticketRequestId) return;
        // Recover server-confirmed purchases silently, never render orders as tickets.
        const refreshed = await this._reconcilePaidOrders(requestId);
        if (refreshed && requestId === this._ticketRequestId) {
          await this._loadIssuedTickets(profile, requestId);
        }
      } catch (err) {
        if (requestId === this._ticketRequestId) this.setData({ isLoading: false });
        console.error('[mytickets] fetch failed:', err);
      }
    });
  },

  _loadIssuedTickets: async function(profile, requestId) {
    const db = this.cloud.database();
    const rows = [];
    const PAGE = 20; // Client-side database reads are capped at 20 documents.
    while (true) {
      const res = await db.collection('registrations')
        .where({ _openid: profile._openid })
        .orderBy('createdAt', 'desc')
        .orderBy('_id', 'desc')
        .skip(rows.length)
        .limit(PAGE)
        .get();
      if (requestId !== this._ticketRequestId) return;
      const page = res.data || [];
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    const nonIssuedStates = ['pending', 'pending_payment', 'awaiting_payment', 'unpaid', 'refunded', 'cancelled', 'canceled'];
    const isNonIssued = status => nonIssuedStates.includes(String(status || '').trim().toLowerCase().replace(/[\s-]+/g, '_'));
    const issued = rows.filter(ticket => ticket.eventId &&
      (ticket.paid === true || isConfirmedFreeTicket(ticket)) &&
      ticket.refunded !== true && !isNonIssued(ticket.status) && !isNonIssued(ticket.paymentStatus));
    const byEvent = await this._loadTicketEvents(issued);
    if (requestId !== this._ticketRequestId) return;
    this._walletTickets = issued.map(ticket => {
      const isFree = isConfirmedFreeTicket(ticket);
      const event = byEvent[ticket.eventId];
      const pools = event ? [].concat(event.tickets || [], event.paidPackages || []) : [];
      const definition = pools.find(item => item && item.id === ticket.ticketId);
      const snapshot = ticket.paidAmountFen != null ? ticket.paidAmountFen : ticket.amountFen;
      const amount = snapshot != null && snapshot !== '' ? Number(snapshot) : NaN;
      const description = ticket.ticketDesc || ticket.ticketDescription || (definition && definition.description) || '';
      return Object.assign({}, ticket, {
        eventTitle: (event && event.title) || ticket.eventTitle || 'Event',
        eventDate: (event && event.date) || ticket.eventDate || '',
        venueName: (event && event.venueName) || ticket.venueName || '',
        ticketKindLabel: isFree ? 'FREE' : 'PAID',
        ticketName: isFree ? 'Free Entry' : (ticket.ticketType && ticket.ticketType !== 'free' ? ticket.ticketType : '') ||
          ticket.ticketName || (definition && definition.name) || 'Ticket',
        ticketDesc: String(description).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
        priceText: isFree ? 'Free' : Number.isFinite(amount) && amount >= 0 ? '¥ ' + (amount / 100).toFixed(2) : 'Paid',
        _eventEndAt: ticketEndTime(ticket, event),
        _eventMissing: Object.prototype.hasOwnProperty.call(byEvent, ticket.eventId) && !event
      });
    });
    this.setData({ isAnonymous: false, isLoading: false });
    this._applyTicketLists();
  },

  _loadTicketEvents: async function(tickets) {
    const db = this.cloud.database();
    const ids = [];
    tickets.forEach(ticket => { if (ids.indexOf(ticket.eventId) === -1) ids.push(ticket.eventId); });
    const byEvent = {};
    for (let offset = 0; offset < ids.length; offset += 20) {
      const batch = ids.slice(offset, offset + 20);
      try {
        const res = await db.collection('events')
          .where({ _id: db.command.in(batch) })
          .field({ title: true, venueName: true, date: true, startTime: true, endTime: true,
            endDate: true, tickets: true, paidPackages: true })
          .limit(batch.length)
          .get();
        batch.forEach(id => { byEvent[id] = null; });
        (res.data || []).forEach(event => { byEvent[event._id] = event; });
      } catch (err) {
        // A temporary lookup failure must not masquerade as a deleted event.
        console.error('[mytickets] event lookup failed:', err);
      }
    }
    return byEvent;
  },

  _applyTicketLists: function() {
    const now = Date.now();
    const active = [];
    const past = [];
    (this._walletTickets || []).forEach(ticket => {
      const row = Object.assign({}, ticket, {
        isPast: ticket._eventMissing || (ticket._eventEndAt != null && now >= ticket._eventEndAt)
      });
      (row.isPast ? past : active).push(row);
    });
    const opened = this.data.detailTicket;
    const detail = opened ? active.concat(past).find(ticket => ticket._id === opened._id) || null : null;
    this.setData({
      activeTickets: active,
      pastTickets: past,
      visibleTickets: this.data.activeTab === 'past' ? past : active,
      detailTicket: detail
    });
    tabDots.updateWalletDot(active.length > 0);
    clearTimeout(this._expiryTimer);
    if (!this._walletVisible) return;
    const endings = active.map(ticket => ticket._eventEndAt).filter(time => time != null && time > now);
    if (endings.length) {
      this._expiryTimer = setTimeout(() => this._applyTicketLists(),
        Math.min(60000, Math.max(1, Math.min.apply(null, endings) - now + 10)));
    }
  },

  _reconcilePaidOrders: async function(requestId) {
    try {
      const res = await callFunction('payments', { action: 'getMyOrders' });
      if (!res || !res.success || requestId !== this._ticketRequestId) return false;
      const unsettled = (res.data || []).filter(order => order._id && order.status === 'pending');
      // These are internal transaction states, never a Wallet section or a Pay CTA.
      // Confirmation only queries the provider; it cannot initiate another charge.
      for (let offset = 0; offset < unsettled.length; offset += 4) {
        if (requestId !== this._ticketRequestId) return false;
        await Promise.all(unsettled.slice(offset, offset + 4)
          .map(order => pay.confirmOrder(order._id, 0).catch(() => null)));
      }
      // getMyOrders can repair an already-paid registration without any pending
      // orders. Re-read issued tickets after that repair as well.
      return true;
    } catch (err) {
      console.error('[mytickets] payment reconciliation failed:', err);
      return false;
    }
  },

  goSignIn: function() {
    wx.navigateTo({ url: '/pages/register/register' });
  },

  goToFeed: function() {
    app.globalData.guestTopTab = 'feed';
    wx.switchTab({ url: '/pages/feed/feed' });
  },

  switchTab: function(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab !== 'active' && tab !== 'past') return;
    this.setData({ activeTab: tab, detailTicket: null });
    this._applyTicketLists();
  },

  goToEvent: function(e) {
    var id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/event-detail/event-detail?id=' + id });
  },

  // ─── Ticket detail popup ────────────────────────────────────────────────
  // Either tab uses the same ticket card and detail window: date, venue, event
  // title, then the ticket block and a scan button. Tapping the backdrop
  // (mask) or Close dismisses it; tapping inside must not leak to the mask.
  openTicketDetail: function(e) {
    const i = e.currentTarget.dataset.index;
    const t = this.data.visibleTickets[i];
    if (!t) return;
    this.setData({ detailTicket: t });
  },

  closeTicketDetail: function() {
    this.setData({ detailTicket: null });
  },

  // Scan straight from the popup: close the window first so the system
  // scanner face isn't stacked on top of the overlay, then run the same
  // proven wx.scanCode flow as the page-level button.
  scanFromDetail: function() {
    const ticket = this.data.detailTicket;
    if (!ticket) return;
    if (ticket.isPast || (ticket._eventEndAt != null && Date.now() >= ticket._eventEndAt)) {
      this._applyTicketLists();
      wx.showToast({ title: 'This event has ended', icon: 'none' });
      return;
    }
    this.setData({ detailTicket: null });
    this.openScanner();
  },

  stopPropagation: function() {},

  // removeFromList was removed by design: tickets are never deleted from
  // the guest side anymore (no-refund policy; a free registration is
  // upgraded in place when a paid ticket is bought instead).

  // ─── Door check-in scan ─────────────────────────────────────────────────
  //
  // Scan → the server stamps the arrival mark (arrivedAt/checkedInAt) plus
  // scannedAt on the caller's own registration → a success toast, nothing in
  // between. The counter's tap stays available as the manual fallback.
  //
  // Venue geofence (server-owned; see manageApplications/geofence.js and the
  // clientAuth confirmArrival integration). The first call carries no location
  // unless a fix the guest shared moments ago is still fresh — venues with the
  // fence OFF check in exactly as before, with no location prompt at all.
  // Only when the server answers GEOFENCE_UNAVAILABLE does the page ask for
  // explicit consent, take one GCJ-02 fix and retry once. GEOFENCE_OUTSIDE is
  // a refusal with its own message; an unknown/imprecise/declined location is
  // a different message, never shown as "outside".
  openScanner() {
    wx.scanCode({
      onlyFromCamera: true,
      success: (res) => this._confirmScan(res.result),
      fail: () => {} // user closed the camera — nothing to explain
    })
  },

  // Door tokens are `eventId.exp.sig` (manageApplications issueCheckinToken).
  // Only the first segment is read here — no signature check client-side; the
  // server validates it. Used solely to address the post-check-in geofence
  // reports when the server's reply doesn't name the event.
  _eventIdFromToken(token) {
    const head = String(token || '').split('.')[0]
    return head && /^\d+$/.test(head) ? head : ''
  },

  // A fix the guest consented to for a previous attempt in the last minute
  // (the QR rotates every 20 s, so a rescan right after a refusal is common).
  // Memory only — never storage — and dropped on unload/success.
  _freshFix() {
    const f = this._fix
    if (!f) return null
    if (Date.now() - f.at > checkinLocation.FIX_REUSE_MS) { this._fix = null; return null }
    return f
  },

  _clearFix() { this._fix = null },

  _callConfirmArrival(token, location) {
    const data = { action: 'confirmArrival', token }
    if (location) data.location = location
    return this.cloud.callFunction({ name: 'clientAuthV5', data })
      .then(res => (res && res.result) || {})
  },

  async _confirmScan(token) {
    wx.showLoading({ title: 'Checking...', mask: true })
    try {
      const cached = this._freshFix()
      const result = await this._confirmWithGeofence(token, cached ? cached.location : null, true)
      wx.hideLoading()
      if (!result) return // a geofence refusal was already explained to the guest
      if (result.invalid) {
        const messages = {
          expired: 'The code has rotated. Please scan the new one.',
          not_registered: 'You are not on the guest list of this event.'
        }
        wx.showModal({
          title: 'Cannot check in',
          content: messages[result.reason] || 'This is not a valid check-in code.',
          showCancel: false
        })
        return
      }
      // Repeat scan (or the counter already marked this guest) — the server
      // refuses nothing, it just reports the repeat.
      if (result.already) {
        wx.vibrateShort({ type: 'light' })
        wx.showToast({ title: "You're already checked in", icon: 'none', duration: 2500 })
        return
      }
      wx.vibrateShort({ type: 'medium' })
      wx.showToast({ title: "You're checked in", icon: 'success', duration: 2500 })
      this._clearFix()
      this._afterCheckIn(result, token)
    } catch (err) {
      wx.hideLoading()
      console.error('[scan] confirm failed:', err)
      wx.showToast({ title: 'Connection error', icon: 'none' })
    }
  },

  // Calls confirmArrival and translates the geofence answers. Resolves the
  // accepted result, or null after showing the refusal dialog. `allowPrompt`
  // is true for the first attempt of a scan and false for the retry, so one
  // scan never asks for location twice.
  async _confirmWithGeofence(token, location, allowPrompt) {
    const result = await this._callConfirmArrival(token, location)
    if (result.success) return result
    const code = result.code
    if (code !== 'GEOFENCE_OUTSIDE' && code !== 'GEOFENCE_UNAVAILABLE') {
      throw new Error(result.message || 'Failed') // non-geofence failure → the caller's generic error path
    }
    if (code === 'GEOFENCE_OUTSIDE') { this._showOutside(result); return null }
    // GEOFENCE_UNAVAILABLE — no usable fix reached the server (missing, stale,
    // imprecise, or a venue misconfiguration). Only a missing/insufficient fix
    // is worth a retry with a fresh one.
    if (!allowPrompt) { this._showUnknownLocation(result); return null }
    wx.hideLoading()
    const acquired = await checkinLocation.acquireFix({
      onLocating: () => wx.showLoading({ title: 'Locating...', mask: true })
    })
    wx.hideLoading()
    if (acquired.status === 'granted') {
      this._fix = { location: acquired.location, at: Date.now() }
      wx.showLoading({ title: 'Checking...', mask: true })
      return this._confirmWithGeofence(token, acquired.location, false)
    }
    this._showLocationUnavailable(acquired)
    return null
  },

  _showOutside(result) {
    const distance = result && typeof result.distance === 'number' ? Math.round(result.distance) : null
    const where = 'You are outside the venue area. Please move closer to the venue and try again.'
    wx.showModal({
      title: 'Outside the check-in area',
      content: where + (distance != null ? ' Approximate distance: ' + distance + ' m.' : ''),
      showCancel: false
    })
  },

  _showUnknownLocation(result) {
    const fallback = 'Your phone did not return a precise enough location. Step outside for a clearer signal and scan again, or see the door staff.'
    wx.showModal({
      title: 'We could not confirm your location',
      content: (result && result.message) || fallback,
      showCancel: false
    })
  },

  // Distinct from "outside": the guest never got as far as a usable fix.
  _showLocationUnavailable(acquired) {
    if (acquired.status === 'denied') {
      wx.showModal({
        title: 'Location access is off',
        content: 'This venue checks that you are at the door, so check-in needs your location. Allow location access for The List, then scan again — or see the door staff.',
        confirmText: 'Open Settings',
        cancelText: 'Not now',
        success: async ({ confirm }) => { if (confirm) await checkinLocation.openLocationSettings() }
      })
      return
    }
    if (acquired.status === 'declined') {
      wx.showModal({
        title: 'Location needed to check in',
        content: 'This venue checks that you are at the door, so check-in needs your location. Scan again and choose "Share location", or see the door staff.',
        showCancel: false
      })
      return
    }
    this._showUnknownLocation(null)
  },

  // ─── Post-check-in geofence watch (opt-in, foreground only) ────────────
  //
  // Runs only for venues with the fence ON. Asks `getGuestGeofenceState` for the
  // fence, then shows an explicit "Allow 15 min" dialog — never starts without
  // that tap. While THIS SCREEN stays open, confirmed inside↔outside transitions
  // (60 s throttle) are reported to `reportGuestGeofence`. Stopped on hide,
  // unload, a location error, or after 15 minutes. No background monitoring.
  async _afterCheckIn(result, token) {
    const eventId = (result && result.eventId) || this._eventIdFromToken(token)
    if (!eventId || !this.cloud) return
    if (checkinLocation.isTracking() && this._trackingEventId === eventId) return
    let state = null
    try {
      const res = await this.cloud.callFunction({ name: 'clientAuthV5', data: { action: 'getGuestGeofenceState', eventId } })
      state = (res && res.result) || null
    } catch (err) {
      console.error('[geofence] state failed:', err)
      return
    }
    if (!this._walletVisible) return // the guest already left this screen
    const fence = state && state.success ? state.geofence : null
    if (!fence || fence.enabled === false || !(fence.radiusMeters > 0)) return // fence OFF → nothing to watch
    const confirmed = await checkinLocation.confirm(
      'Keep your check-in accurate?',
      'While this screen stays open, The List can check whether you remain at the venue. Confirmed absence for 15 minutes may end free entry. Tracking stops when you leave this screen; it cannot monitor in the background.',
      'Allow while open',
      'No thanks'
    )
    if (!confirmed || !this._walletVisible) return
    const started = await checkinLocation.startTracking({
      eventId,
      fence,
      initialState: state.state,
      onReport: report => this._reportGeofence(report)
    })
    if (started.started) this._trackingEventId = eventId
  },

  // Fire-and-forget: the server classifies and records the transition; the
  // client never decides what a transition means for the door.
  _reportGeofence(report) {
    if (!this.cloud) return
    this.cloud.callFunction({
      name: 'clientAuthV5',
      data: { action: 'reportGuestGeofence', eventId: report.eventId, location: report.location }
    }).then(response => {
      const result = response && response.result
      if (result && result.stopped) { checkinLocation.stopTracking(); this._trackingEventId = null }
      if (result && result.revoked) wx.showModal({ title: 'Free entry ended',
        content: 'Your previous visit is saved, but free re-entry is no longer available.', showCancel: false })
    }).catch(() => {})
  },

  // ─── Privacy-authorization gate (app.js onNeedPrivacyAuthorization) ──────
  // Location APIs are privacy-sensitive: when WeChat needs (re-)agreement to
  // the privacy guideline it calls the top page's showPrivacyModal. Without
  // this, app.js would auto-disagree and wx.getLocation would fail.
  showPrivacyModal() {
    this.setData({ showPrivacyModal: true });
  },

  onAgreePrivacyAuthorization() {
    if (app.globalData.privacyResolve) {
      app.globalData.privacyResolve({ event: 'agree' });
      app.globalData.privacyResolve = null;
    }
    this.setData({ showPrivacyModal: false });
  },

  onDisagreePrivacyAuthorization() {
    if (app.globalData.privacyResolve) {
      app.globalData.privacyResolve({ event: 'disagree' });
      app.globalData.privacyResolve = null;
    }
    this.setData({ showPrivacyModal: false });
  },

  onPullDownRefresh: function() {
    this.fetchTickets();
    wx.stopPullDownRefresh();
  }
});