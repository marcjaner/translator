import type { Mode, Pair } from "./types";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode or storage blocked: preference just isn't remembered */
  }
}

export const prefs = {
  pair: (): Pair => (read("pair") === "en" ? "en" : "es"),
  setPair: (p: Pair) => write("pair", p),
  mode: (): Mode => (read("mode") === "live" ? "live" : "written"),
  setMode: (m: Mode) => write("mode", m),
};
