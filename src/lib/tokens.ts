import { api } from "./api";
import type { Lang } from "./types";

/**
 * Short-lived Realtime tokens, fetched ahead of time so starting dictation or live mode
 * doesn't wait on a server round trip. OpenAI tokens last 10 minutes and can open several
 * connections, so one cached token per session type is enough.
 */
export type TokenKind = { kind: "translation"; target: Lang } | { kind: "transcription" };

const TTL_MS = 8 * 60_000; // refresh well before OpenAI's 10-minute expiry
const cache = new Map<string, { value: Promise<string>; until: number }>();
const id = (k: TokenKind) => (k.kind === "translation" ? `t:${k.target}` : "s");

export function getToken(kind: TokenKind): Promise<string> {
  const key = id(kind);
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = api.realtimeToken(kind).then((r) => r.value);
  cache.set(key, { value, until: Date.now() + TTL_MS });
  value.catch(() => cache.delete(key)); // don't cache failures
  return value;
}

/** Warm the cache in the background. Errors are ignored here; the real call reports them. */
export function prefetchTokens(kinds: TokenKind[]) {
  for (const k of kinds) getToken(k).catch(() => {});
}
