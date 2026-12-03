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

const cache = new Map<string, string>();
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
  const cacheKey = `${lang}:${text}`;
  setPlaying(key);
  let url = cache.get(cacheKey);
  if (!url) {
    try {
      url = URL.createObjectURL(await api.speech(text, lang));
    } catch (e) {
      setPlaying(null);
      throw e;
    }
    cache.set(cacheKey, url);
  }
  if (playing !== key) return; // cancelled while loading
  player.src = url;
  await player.play().catch(() => setPlaying(null));
  setPlaying(key);
}
