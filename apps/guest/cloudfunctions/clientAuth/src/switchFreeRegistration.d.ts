// Types for the hand-written ../switchFreeRegistration.js (byte-identical in
// the Admin and Guest clientAuth bundles; see README.md). Declaration only.
import type { Database } from 'wx-server-sdk';
import type { DbDocument, FreeEntryState } from './types/server';

export type SwitchResult = {
  success: boolean;
  code?: string;
  message?: string;
  replacedEventIds?: string[];
  retainedEventIds?: string[];
  replacements?: DbDocument[];
  previousRegistrations?: DbDocument[];
  replacementConfirmation?: string;
};

export interface SwitchOptions {
  openid?: string;
  eventId: string;
  guest: DbDocument | null | undefined;
  registrationData?: DbDocument;
  validateTarget: (eventDoc: DbDocument) => Promise<FreeEntryState>;
  requireReplacementConfirmation?: boolean;
  notifyRegistrationConsequences?: boolean;
  replacementConfirmation?: unknown;
}

export function switchFreeRegistration(db: Database, options: SwitchOptions): Promise<SwitchResult>;
