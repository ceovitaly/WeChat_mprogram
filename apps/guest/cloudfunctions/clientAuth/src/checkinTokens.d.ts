// Types for the hand-written ../checkinTokens.js (byte-identical in the Admin
// and Guest clientAuth bundles; see README.md). Declaration only — the runtime
// module stays the shared CommonJS file and produces no output from here.
export type TokenEnv = Record<string, string | undefined> | undefined;
export type ParseResult =
  | { error: 'bad' | 'expired'; eventId?: undefined }
  | { eventId: string; error?: undefined };
export function getSecret(env?: TokenEnv): string;
export function createToken(eventId: unknown, exp: unknown, env?: TokenEnv): string;
export function parseToken(
  token: unknown,
  options?: { nowSec?: number | null; graceSec?: number },
  env?: TokenEnv
): ParseResult;
