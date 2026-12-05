// Pure policy only. The server must authenticate identity and load current
// assignments from trusted storage before applying this decision.
export type StaffRole = 'admin' | 'counter' | 'promoter';

export interface StaffIdentity {
  readonly staffId: string;
  readonly role: StaffRole;
  readonly active: boolean;
}

export interface EventAssignment {
  readonly staffId: string;
  readonly eventId: string;
  readonly status: 'active' | 'revoked';
}

export type AssignmentDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly code: 'STAFF_INACTIVE' | 'EVENT_UNASSIGNED' | 'ASSIGNMENT_INVALID' };

/** An admin's global scope never implicitly becomes a Counter assignment. */
export function canWorkEvent(
  staff: StaffIdentity,
  eventId: string,
  assignments: ReadonlyArray<EventAssignment>
): AssignmentDecision {
  if (!staff.active) return { allowed: false, code: 'STAFF_INACTIVE' };
  if (!staff.staffId || !eventId) return { allowed: false, code: 'ASSIGNMENT_INVALID' };
  if (staff.role !== 'counter' && staff.role !== 'promoter')
    return { allowed: false, code: 'EVENT_UNASSIGNED' };
  return assignments.some(a => a.staffId === staff.staffId && a.eventId === eventId && a.status === 'active')
    ? { allowed: true }
    : { allowed: false, code: 'EVENT_UNASSIGNED' };
}
