// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Team overview counters.
import type { ActionContext } from './types';
import { safeError } from './errors';
export async function getTeamCounts(ctx: ActionContext): Promise<any> {
  const { db, event } = ctx;
  const { status } = event;
  try {
    const [venues, staff, promoters, pending, guests] = await Promise.all([
      db.collection('venues').count(),
      db.collection('staff').where({ role: 'counter' }).count(),
      db.collection('promoters').count(),
      db.collection('promoters').where({ status: 'pending' }).count(),
      // registrations are one row per guest PER EVENT; guests are distinct people
      db.collection('guests').count()
    ]);
    return {
      success: true,
      venueCount: venues.total,
      staffCount: staff.total,
      promoterCount: promoters.total,
      pendingCount: pending.total,
      totalGuests: guests.total
    };
  } catch (e) {
    return safeError(e);
  }
}
