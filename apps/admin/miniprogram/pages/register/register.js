const app = getApp()
const { callFunction } = require('../../utils/request')
const { saveUser, getStartPageByRole, clearExplicitLogout, wasExplicitlyLoggedOut } = require('../../utils/auth')
const { CLOUD_FUNCTIONS } = require('../../utils/constants')

Page({
  data: { mode: 'counter', phone: '', username: '', password: '', loading: false },

  onLoad() {
    if (app.globalData.isLogged) {
      wx.reLaunch({ url: getStartPageByRole(app.globalData.role) })
      return
    }
    if (!wasExplicitlyLoggedOut()) this.tryAutoLogin()
  },

  async tryAutoLogin() {
    try {
      const result = await callFunction(CLOUD_FUNCTIONS.LOGIN_STAFF, { action: 'auto' })
      if (result && result.success && !app.globalData.isLogged && !wasExplicitlyLoggedOut()) this.finishLogin(result.data)
    } catch (_) { /* Keep the invitation form available during an outage. */ }
  },

  setCounterMode() { this.setData({ mode: 'counter', password: '' }) },
  setAdminMode() { this.setData({ mode: 'admin', password: '' }) },
  onInputPhone(e) { this.setData({ phone: e.detail.value }) },
  onInputUser(e) { this.setData({ username: e.detail.value.toUpperCase() }) },
  onInputPass(e) { this.setData({ password: e.detail.value }) },

  finishLogin(userData) {
    clearExplicitLogout()
    saveUser(userData)
    app.globalData.userInfo = userData
    app.globalData.role = userData.role
    app.globalData.isLogged = true
    wx.reLaunch({ url: getStartPageByRole(userData.role) })
  },

  async handleLogin() {
    const { username, phone, password, mode, loading } = this.data
    if (loading) return
    if (!(mode === 'counter' ? phone.trim() : username.trim()) || !password.trim()) {
      wx.showToast({ title: 'Enter credentials', icon: 'none' })
      return
    }
    this.setData({ loading: true })
    try {
      const result = await callFunction(CLOUD_FUNCTIONS.LOGIN_STAFF, {
        action: mode === 'counter' ? 'claimInvitation' : 'password',
        username: username.trim(), phone: phone.trim(), password: password.trim()
      })
      if (result && result.success) {
        this.setData({ password: '' })
        wx.vibrateShort({ type: 'medium' })
        this.finishLogin(result.data)
      } else {
        wx.showToast({ title: (result && result.message) || 'Auth failed', icon: 'none' })
      }
    } catch (_) {
      wx.showToast({ title: 'Connection error', icon: 'none' })
    } finally {
      this.setData({ loading: false })
    }
  }
})
