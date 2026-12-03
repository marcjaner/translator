import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from "./supabase";
import type { Lang, Turn } from "./types";

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 0,
  ) {
    super(message);
  }
}

async function call(route: string, payload: { json?: unknown; form?: FormData } = {}, signal?: AbortSignal): Promise<Response> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError("unauthenticated", "Signed out");

  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY ?? "" };
  let body: BodyInit;
  if (payload.form) body = payload.form;
  else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(payload.json ?? {});
  }

  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/api/${route}`, { method: "POST", headers, body, signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError("offline", "Network unreachable");
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new ApiError(err.error ?? `http_${res.status}`, err.message ?? "Request failed", res.status);
  }
  return res;
}

export const api = {
  /**
   * Streams a translation into `target`. `onDelta` receives the text so far, as it arrives.
   * Resolves with the full translation. Pass a signal to cancel (e.g. a stale provisional).
   */
  translate: async (
    text: string,
    target: Lang,
    context: Turn[],
    onDelta?: (soFar: string) => void,
    signal?: AbortSignal,
  ): Promise<string> => {
    const res = await call("translate", { json: { text, target, context } }, signal);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let out = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out += dec.decode(value, { stream: true });
      const err = out.indexOf("\u0000");
      if (err >= 0) throw new ApiError("openai_error", out.slice(err + 1) || "Translation failed");
      onDelta?.(out);
    }
    out = out.trim();
    if (!out) throw new ApiError("openai_empty", "No translation came back. Try again.");
    return out;
  },

  speech: (text: string, lang: Lang): Promise<Blob> => call("speech", { json: { text, lang } }).then((r) => r.blob()),

  handwriting: (image: string, context: string): Promise<{ candidates: string[] }> =>
    call("handwriting", { json: { image, context } }).then((r) => r.json()),

  /** Short-lived token for a browser WebRTC session: live translation, or streaming dictation. */
  realtimeToken: (session: { kind: "translation"; target: Lang } | { kind: "transcription" }): Promise<{ value: string }> =>
    call("realtime-token", { json: session }).then((r) => r.json()),

  checkKey: () => call("check-key"),
};

/** Human copy for an error. Keep it short: it shows inline, under the thing that failed. */
export function errorText(e: unknown): string {
  const code = e instanceof ApiError ? e.code : "";
  switch (code) {
    case "offline":
      return "Can't reach the service. In China on local Wi-Fi? Turn on your VPN or use mobile data.";
    case "no_key":
      return "No OpenAI key saved. Add one in settings.";
    case "openai_bad_key":
      return "OpenAI rejected your key. Replace it in settings.";
    case "openai_quota":
      return "OpenAI says you're out of credit or over the rate limit.";
    case "unauthenticated":
      return "You're signed out. Sign in again.";
    default:
      return e instanceof Error && e.message ? e.message : "Something went wrong.";
  }
}
