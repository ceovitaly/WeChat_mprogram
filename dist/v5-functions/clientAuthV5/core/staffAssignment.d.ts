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
export type AssignmentDecision = {
    readonly allowed: true;
} | {
    readonly allowed: false;
    readonly code: 'STAFF_INACTIVE' | 'EVENT_UNASSIGNED' | 'ASSIGNMENT_INVALID';
};
/** An admin's global scope never implicitly becomes a Counter assignment. */
export declare function canWorkEvent(staff: StaffIdentity, eventId: string, assignments: ReadonlyArray<EventAssignment>): AssignmentDecision;
