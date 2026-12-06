// Extracted Counter guest loading; state remains on the Page instance.
function createGuestLoader({ callFunction, CLOUD_FUNCTIONS, isUnauthorized, handleAuthFailure, FULL_EVERY_MS }) {
  return async function fetchGuests(eventId, opts = {}) {
    const requestId = this._guestFetchRequestId = (this._guestFetchRequestId || 0) + 1
    const silent = !!opts.silent
    if (!silent) this.setData({ isLoading: true })

    // DELTA path — same design as event-guests: only rows changed since the
    // last sync (server clock) merge into _lastRawGuests and the view
    // rebuilds locally. One check-in = one row over the wire. A full silent
    // fetch stays the fallback (any delta problem) and the safety net (at
    // least every FULL_EVERY_MS).
    if (opts.delta && this._lastSyncMs && Date.now() - (this._lastFullAt || 0) < FULL_EVERY_MS) {
      try {
        const res = await callFunction(CLOUD_FUNCTIONS.MANAGE_APPLICATIONS, {
          action: 'getRegistrations',
          eventId,
          since: this._lastSyncMs
        })
        if (res && res.success && res.delta) {
          if (requestId !== this._guestFetchRequestId) return
          if (silent && this.data.currentEvent && this.data.currentEvent._id !== eventId) return
          const removalVersion = Number(res.event && res.event.freeRegistrationRemovalVersion) || 0
          if (removalVersion !== (this._freeRegistrationRemovalVersion || 0)) {
            // A delta cannot describe a physically removed registration.
            return await this._fetchGuests(eventId, { silent: true })
          }
          this._lastSyncMs = res.serverNow || Date.now()
          if (this._lastRawGuests) {
            const byId = {}
            this._lastRawGuests.forEach(r => { byId[r._id] = r })
            ;(res.changed || []).forEach(r => { byId[r._id] = r })
            this._lastRawGuests = Object.keys(byId).map(k => byId[k])
            this._checkPaidScans(res.changed || [], true)
            this._buildState(this._lastRawGuests)
            return
          }
        }
      } catch (e) { /* fall through to the full fetch below */ }
    }

    try {
      // getRegistrations is paginated server-side (the unpaginated reply
      // outgrew the ~1MB callFunction cap on big events). The door screen
      // still wants EVERYONE, so pages are looped until exhausted — each
      // reply stays small; only the local array holds the full list.
      const PAGE = 1000
      let all = []
      let res = null
      let failed = false
      while (true) {
        res = await callFunction(CLOUD_FUNCTIONS.MANAGE_APPLICATIONS, {
          action: 'getRegistrations',
          eventId,
          offset: all.length,
          limit: PAGE
        })
        if (!res || !res.success) { failed = true; break }
        all = all.concat(res.data || [])
        if (!res.hasMore) break
      }
      if (requestId !== this._guestFetchRequestId) return
      if (failed) {
        if (!silent) this.setData({ isLoading: false })
        if (isUnauthorized(res)) { handleAuthFailure(); return }
        if (!silent) wx.showToast({ title: 'Load failed', icon: 'none' })
        return
      }
      // A slow silent refetch can land after the user already left this event — drop it.
      if (silent && this.data.currentEvent && this.data.currentEvent._id !== eventId) return
      this._lastRawGuests = all
      this._freeRegistrationRemovalVersion = Number(res.event && res.event.freeRegistrationRemovalVersion) || 0
      this._lastSyncMs = res.serverNow || Date.now()
      this._lastFullAt = Date.now()
      // Record-only pass: full loads update the per-guest scan marks so a
      // later delta compares against the right baseline, but never pop.
      this._checkPaidScans(all, false)
      this._buildState(this._lastRawGuests)
    } catch (e) {
      if (!silent) {
        this.setData({ isLoading: false })
        wx.showToast({ title: 'Load failed', icon: 'none' })
      }
    }
  }
}

module.exports = { createGuestLoader }
