import { api } from "./api";
import type { Lang } from "./types";

// iOS only lets a page play audio from an element that was first played during a
// user gesture. We keep ONE element, unlock it on the first tap, and reuse it.
const SILENT = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
const player = typeof Audio !== "undefined" ? new Audio() : null;
let unlocked = false;

export function unlockAudio() {
  if (unlocked || !player) return;
  unlocked = true;
  player.src = SILENT;
  player.play().catch(() => {
    unlocked = false;
  });
}

// Generated audio per text, as object URLs. Holds the in-flight promise so a play request
// made while a prefetch is running reuses it instead of starting a second one.
const cache = new Map<string, Promise<string>>();

function audioUrl(text: string, lang: Lang): Promise<string> {
  const key = `${lang}:${text}`;
  let url = cache.get(key);
  if (!url) {
    url = api.speech(text, lang).then((b) => URL.createObjectURL(b));
    cache.set(key, url);
    url.catch(() => cache.delete(key));
  }
  return url;
}

/** Generate speech in the background so ▶ plays instantly later. */
export function prefetchSpeech(text: string, lang: Lang) {
  if (text.trim()) audioUrl(text.trim(), lang).catch(() => {});
}
let playing: string | null = null;
const listeners = new Set<(key: string | null) => void>();

export function onPlaybackChange(fn: (key: string | null) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setPlaying(key: string | null) {
  playing = key;
  for (const fn of listeners) fn(key);
}

if (player) {
  player.addEventListener("ended", () => setPlaying(null));
  player.addEventListener("pause", () => setPlaying(null));
}

export function stopSpeech() {
  player?.pause();
}

/** Speak `text` in `lang`. Toggling the same key stops it. Audio is cached per text. */
export async function speak(text: string, lang: Lang, key = text): Promise<void> {
  if (!player) return;
  if (playing === key) {
    player.pause();
    return;
  }
  setPlaying(key);
  let url: string;
  try {
    url = await audioUrl(text.trim(), lang);
  } catch (e) {
    setPlaying(null);
    throw e;
  }
  if (playing !== key) return; // cancelled while loading
  player.src = url;
  await player.play().catch(() => setPlaying(null));
  setPlaying(key);
}
