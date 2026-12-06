// Types for the hand-written ../guestGeofence.js (byte-identical in the Admin
// and Guest clientAuth bundles; see README.md). Declaration only.
import type { Database } from 'wx-server-sdk';
import type { HandlerResult } from './types/server';

export function state(db: Database, openid: string | undefined, eventId: unknown): Promise<HandlerResult>;
export function report(
  db: Database,
  openid: string | undefined,
  eventId: unknown,
  location: unknown
): Promise<HandlerResult>;
