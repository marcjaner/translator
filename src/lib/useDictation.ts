import { useCallback, useEffect, useRef, useState } from "react";
import { getMic, RealtimeSession } from "./realtime";

export type DictationState = "idle" | "connecting" | "listening" | "finishing";

/**
 * Streaming dictation over a Realtime transcription session.
 * `text` updates word by word while the user speaks; `stop()` resolves with the final transcript.
 */
export function useDictation() {
  const [state, setState] = useState<DictationState>("idle");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const session = useRef<RealtimeSession | null>(null);
  const partial = useRef("");
  const done = useRef<((t: string) => void) | null>(null);
  const stopping = useRef(false);

  const start = useCallback(async () => {
    if (session.current) return;
    setError(null);
    setText("");
    partial.current = "";
    setState("connecting");
    const s = new RealtimeSession(
      { kind: "transcription" },
      {
        onInputDelta: (d) => {
          partial.current += d;
          setText(partial.current.trimStart());
        },
        onInputDone: (t) => done.current?.(t.trim()),
        // After stop, an empty buffer commit errors harmlessly; don't surface that.
        onError: (m) => {
          if (stopping.current) done.current?.("");
          else setError(m);
        },
      },
    );
    session.current = s;
    try {
      const mic = await getMic();
      await s.connect(mic);
      if (session.current === s) setState("listening");
    } catch (e) {
      s.close();
      session.current = null;
      setState("idle");
      setError(e instanceof Error ? e.message : "Couldn't start dictation");
    }
  }, []);

  /** Stops listening and resolves with the final transcript (empty if nothing was said). */
  const stop = useCallback(async (): Promise<string> => {
    const s = session.current;
    if (!s) return "";
    setState("finishing");
    stopping.current = true;
    const final = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve(partial.current.trim()), 2500);
      done.current = (t) => {
        clearTimeout(timer);
        resolve(t || partial.current.trim());
      };
      s.setLive(false);
      s.commit();
    });
    done.current = null;
    stopping.current = false;
    s.close();
    session.current = null;
    setState("idle");
    setText("");
    return final;
  }, []);

  const cancel = useCallback(() => {
    session.current?.close();
    session.current = null;
    done.current = null;
    setState("idle");
    setText("");
  }, []);

  useEffect(() => () => session.current?.close(), []);

  return { state, text, error, start, stop, cancel, clearError: () => setError(null) };
}
