export type DiagnosticCode = 'AUTH_REQUIRED' | 'FORBIDDEN' | 'EVENT_UNASSIGNED' | 'REGISTRATION_UNAVAILABLE' | 'HISTORY_UNAVAILABLE' | 'INTERNAL_ERROR';
export interface Diagnostic {
    readonly success: false;
    readonly code: DiagnosticCode;
    readonly message: string;
    readonly requestId?: string;
}
export declare function diagnostic(code: DiagnosticCode, requestId?: string): Diagnostic;
