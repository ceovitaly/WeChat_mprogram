// Diagnostic categories are intentionally finite: raw exception messages and
// cloud request payloads can contain personal data or credentials.
export type DiagnosticCode =
  | 'AUTH_REQUIRED'
  | 'FORBIDDEN'
  | 'EVENT_UNASSIGNED'
  | 'REGISTRATION_UNAVAILABLE'
  | 'HISTORY_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface Diagnostic {
  readonly success: false;
  readonly code: DiagnosticCode;
  readonly message: string;
  readonly requestId?: string;
}

const MESSAGES: Record<DiagnosticCode, string> = {
  AUTH_REQUIRED: 'Authentication required',
  FORBIDDEN: 'Permission denied',
  EVENT_UNASSIGNED: 'Event not assigned',
  REGISTRATION_UNAVAILABLE: 'Registration unavailable',
  HISTORY_UNAVAILABLE: 'History unavailable',
  INTERNAL_ERROR: 'Operation unavailable'
};

export function diagnostic(code: DiagnosticCode, requestId?: string): Diagnostic {
  const id = typeof requestId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(requestId)
    ? requestId : undefined;
  return id ? { success: false, code, message: MESSAGES[code], requestId: id }
    : { success: false, code, message: MESSAGES[code] };
}
