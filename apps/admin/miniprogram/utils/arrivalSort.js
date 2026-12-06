const checkedInMs = (g) => {
  const v = g && g.checkedInAt
  if (!v) return NaN
  const raw = (typeof v === 'object' && v.$date !== undefined) ? v.$date : v
  return new Date(raw).getTime()
}

// Arrival-order comparator. checkedInAt (a server timestamp) is the primary key: unlike
// the bare "HH:MM" arrivedAt string it survives midnight (00:10 must sort after 23:50).
// Legacy rows checked in before checkedInAt existed lack the field, so unless BOTH sides
// have a valid timestamp we fall back to the old arrivedAt string comparison — within an
// all-legacy list HH:MM order is the best information available, and mixed lists only
// occur for the one night this fix ships mid-event.
const compareArrival = (a, b) => {
  const ta = checkedInMs(a)
  const tb = checkedInMs(b)
  if (!isNaN(ta) && !isNaN(tb)) return ta - tb
  const sa = (a && a.arrivedAt) || ''
  const sb = (b && b.arrivedAt) || ''
  return sa < sb ? -1 : (sa > sb ? 1 : 0)
}


module.exports = { compareArrival }
