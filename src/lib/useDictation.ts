import { useCallback, useEffect, useRef, useState } from "react";
import { DictationStream } from "./dictation";

export type DictationState = "idle" | "listening" | "finishing";

/**
 * Streaming dictation. Listening starts on tap (audio is captured while the connection
 * opens); `text` updates word by word; `stop()` resolves with the final transcript.
 */
export function useDictation() {
  const [state, setState] = useState<DictationState>("idle");
  const [connected, setConnected] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const stream = useRef<DictationStream | null>(null);
  const partial = useRef("");
  const done = useRef<((t: string) => void) | null>(null);

  const reset = () => {
    stream.current?.close();
    stream.current = null;
    done.current = null;
    setState("idle");
    setConnected(false);
    setText("");
  };

  /** Call directly from the tap handler (no await before it): iOS needs the gesture. */
  const start = useCallback(() => {
    if (stream.current) return;
    setError(null);
    setText("");
    partial.current = "";
    const s = new DictationStream({
      onDelta: (d) => {
        partial.current += d;
        setText(partial.current.trimStart());
      },
      onDone: (t) => done.current?.(t.trim()),
      onConnected: () => setConnected(true),
      onError: (m) => {
        // While stopping, an error (e.g. nothing was said) just means "no transcript".
        if (done.current) done.current("");
        else {
          setError(m);
          reset();
        }
      },
    });
    stream.current = s;
    setState("listening");
    s.start().catch((e) => {
      setError(e instanceof Error ? e.message : "Couldn't start dictation");
      reset();
    });
  }, []);

  /** Stops listening and resolves with the final transcript (empty if nothing was said). */
  const stop = useCallback(async (): Promise<string> => {
    const s = stream.current;
    if (!s) return "";
    setState("finishing");
    const final = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve(partial.current.trim()), 5000);
      done.current = (t) => {
        clearTimeout(timer);
        resolve(t || partial.current.trim());
      };
      void s.finish();
    });
    reset();
    return final;
  }, []);

  const cancel = useCallback(() => reset(), []);

  useEffect(() => () => stream.current?.close(), []);

  /** Resume audio capture from a user gesture (iOS may start it suspended). */
  const nudge = useCallback(() => stream.current?.resume(), []);

  return { state, connected, text, error, start, stop, cancel, nudge, clearError: () => setError(null) };
}
