// Source contracts for Beta 5; runtime responses remain unchanged until migration.
export type Result<T> =
  | ({ success: true; code?: undefined } & T)
  | { success: false; code: string; message?: string };

// The current Alpha server can return success:true for a policy refusal.
// A versioned API should normalize this; clients must fail closed meanwhile.
export type LegacyRegistrationReply = {
  success: boolean;
  code?: string;
  message?: string;
  previousRegistrations?: ReadonlyArray<RegistrationConsequence>;
  replacementConfirmation?: string;
  replacedEventIds?: ReadonlyArray<string>;
  retainedEventIds?: ReadonlyArray<string>;
};

export interface RegistrationConsequence {
  registrationId: string;
  eventId: string;
  eventTitle: string;
  outcome: 'cancelled' | 'kept';
  reason?: string;
}

export type RegistrationDecision =
  | { kind: 'issued'; replacedEventIds: ReadonlyArray<string> }
  | { kind: 'already'; replacedEventIds: ReadonlyArray<string> }
  | { kind: 'confirm'; consequences: ReadonlyArray<RegistrationConsequence>; confirmation: string }
  | { kind: 'refused'; code: string; message?: string };

/** Never interpret an unrecognized server code as a successful ticket. */
export function classifyRegistration(reply: LegacyRegistrationReply): RegistrationDecision {
  const replacedEventIds = reply.replacedEventIds ?? [];
  if (reply.code === 'REGISTRATION_CONFIRMATION_REQUIRED') {
    if (reply.success && reply.replacementConfirmation && reply.previousRegistrations?.length) {
      return { kind: 'confirm', consequences: reply.previousRegistrations, confirmation: reply.replacementConfirmation };
    }
    return { kind: 'refused', code: 'REGISTRATION_NOTICE_INCOMPLETE' };
  }
  if (!reply.success) return { kind: 'refused', code: reply.code || 'REGISTRATION_UNAVAILABLE', message: reply.message };
  if (reply.code === 'ALREADY_REGISTERED') return { kind: 'already', replacedEventIds };
  if (reply.code) return { kind: 'refused', code: reply.code, message: reply.message };
  return { kind: 'issued', replacedEventIds };
}
