// Shared types of the guest clientAuth modules (declaration only).
import type { WXContext } from 'wx-server-sdk';

/** Any database document; the schema is dynamic and read field by field. */
export type DbDocument = Record<string, any>;

/** Per-call data `main` resolves and hands to an action handler. The SDK
 *  handle and the default database are package singletons (./runtime). */
export interface RequestContext {
  openid: string | undefined;
  wxContext: WXContext;
  event: DbDocument;
  action: unknown;
}

/** Legacy mixed `{success, data?}` / `{success, code?, message?}` payloads. */
export type HandlerResult = Record<string, any>;
export type Handler = (ctx: RequestContext) => Promise<HandlerResult> | HandlerResult;

/** Free-entry availability computed by tickets.freeEntryState. */
export interface FreeEntryState {
  available: boolean;
  reason?: string;
}

/** Outcome of the WeChat phone-number API call. */
export interface PhoneResult {
  phone?: string;
  error?: string;
}

/** Error thrown by confirmArrival when the geofence refuses the fix. */
export type GeofenceError = Error & { geofenceCode?: string };
