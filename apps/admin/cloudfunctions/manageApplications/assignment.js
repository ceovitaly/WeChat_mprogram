// Assignment rules packaged with the CloudBase function; IDs come from
// authenticated staff documents and are never taken from a Counter payload.
function assigned(staff, event) {
  return !!(staff && staff.role === 'counter' && staff.identityBound === true && staff.lastOpenid &&
    event && event.counterStaffId && event.counterStaffId === staff._id);
}

async function validateAssignee(tx, staffId) {
  if (typeof staffId !== 'string' || !staffId) throw new Error('Counter assignment required');
  const staff = (await tx.collection('staff').doc(staffId).get()).data;
  if (!staff || staff.role !== 'counter') throw new Error('Counter staff unavailable');
  return staff;
}

function bounds(event) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(event.date || '') ||
      !/^\d{2}:\d{2}$/.test(event.startTime || '') || !/^\d{2}:\d{2}$/.test(event.endTime || ''))
    throw new Error('Invalid event schedule');
  const [sh, sm] = event.startTime.split(':').map(Number);
  const [eh, em] = event.endTime.split(':').map(Number);
  if (sh > 23 || eh > 23 || sm > 59 || em > 59) throw new Error('Invalid event schedule');
  const midnight = Date.parse(event.date + 'T00:00:00+08:00');
  if (!Number.isFinite(midnight)) throw new Error('Invalid event schedule');
  const start = midnight + (sh * 60 + sm) * 60000;
  let end = midnight + (eh * 60 + em) * 60000;
  if (end <= start) end += 86400000;
  return { start, end };
}

async function validateSchedule(tx, db, event, excludeId) {
  const slot = bounds(event);
  const midnight = Date.parse(event.date + 'T00:00:00+08:00');
  const previous = new Date(midnight - 86400000 + 8 * 3600000).toISOString().slice(0, 10);
  const next = new Date(midnight + 86400000 + 8 * 3600000).toISOString().slice(0, 10);
  const found = await tx.collection('events').where({ counterStaffId: event.counterStaffId,
    date: db.command.gte(previous).lte(next) }).limit(100).get();
  if (!found || !Array.isArray(found.data) || found.data.length === 100)
    throw new Error('Cannot verify counter schedule');
  for (const other of found.data) {
    if (other._id === excludeId || other.deleting || other.isClosed || other.status === 'cancelled') continue;
    const theirs = bounds(other);
    if (slot.start < theirs.end && theirs.start < slot.end) throw new Error('Counter shift overlaps another event');
  }
  // Concurrent changes to different events for the same employee conflict on
  // this staff document, forcing a fresh schedule read before either commits.
  await tx.collection('staff').doc(event.counterStaffId).update({
    data: { assignmentGuardAt: db.serverDate() }
  });
}

module.exports = { assigned, bounds, validateAssignee, validateSchedule };
