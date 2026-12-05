const formatDate = (dateObj) => {
  if (!dateObj) return ''
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj)
  const day = String(d.getDate()).padStart(2, '0')
  const month = d.toLocaleString('en', { month: 'short' })
  const year = d.getFullYear()
  return `${day} ${month} ${year}`
}

const formatTime = (dateObj) => {
  if (!dateObj) return ''
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj)
  const h = String(d.getHours()).padStart(2, '0')
  const m = String(d.getMinutes()).padStart(2, '0')
  return `${h}:${m}`
}

const formatDateTime = (dateObj) => {
  if (!dateObj) return ''
  return `${formatDate(dateObj)} · ${formatTime(dateObj)}`
}

const formatPrice = (amount) => {
  if (amount === undefined || amount === null) return '¥0'
  return `¥${Math.round(amount).toLocaleString()}`
}

const formatPhone = (phone) => {
  if (!phone) return ''
  return phone.replace(/(\d{3})(\d{4})(\d{4})/, '$1 $2 $3')
}

const getInitials = (name) => {
  if (!name) return '?'
  const parts = name.trim().split(' ')
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

const formatGuestCount = (arrived, total) => {
  return `${arrived} / ${total}`
}

// The admin's business day runs 06:00 → 06:00 the next morning: an event that
// starts at 23:00 and an admin checking on it at 02:00 are the same working
// night. Before 6 AM we are still "yesterday" as far as the schedule is
// concerned. Returns a local YYYY-MM-DD string — never toISOString, which
// shifts by timezone.
const BUSINESS_DAY_START_HOUR = 6

const businessToday = (now) => {
  const d = now ? new Date(now) : new Date()
  if (d.getHours() < BUSINESS_DAY_START_HOUR) d.setDate(d.getDate() - 1)
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0')
}

// An event is over when the admin closed it, or when its end time has passed.
// Mirrors the packaged Shared Core event clock: Shanghai wall-clock, an
// endTime before noon belongs to the following morning. Fails open: a
// malformed date/time counts as NOT ended, so a bad record stays visible rather
// than silently vanishing. Never throws.
const hasEnded = (event, now) => {
  const e = event || {}
  if (e.isClosed || e.deleting || e.status === 'cancelled') return true
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date || '') || !/^\d{2}:\d{2}$/.test(e.endTime || '')) return false
  const [h, min] = String(e.endTime).split(':').map(Number)
  if (h > 23 || min > 59) return false
  const endMs = Date.parse(e.date + 'T00:00:00+08:00') + (h * 60 + min) * 60000 + (h < 12 ? 86400000 : 0)
  return (now || Date.now()) >= endMs
}

module.exports = {
  formatDate,
  formatTime,
  formatDateTime,
  formatPrice,
  formatPhone,
  getInitials,
  formatGuestCount,
  BUSINESS_DAY_START_HOUR,
  businessToday,
  hasEnded
}