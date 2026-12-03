import { useCallback, useEffect, useRef, useState } from "react";
import { usePushToTalk } from "../lib/usePushToTalk";
import { errorText } from "../lib/api";
import { speak, unlockAudio } from "../lib/audio";
import { type Conversation, uid } from "../lib/conversation";
import { getMic, RealtimeSession } from "../lib/realtime";
import { LANG_LABEL, type Lang, type Pair } from "../lib/types";

/**
 * Face-to-face mode. The phone lies flat: the Chinese speaker gets the top half
 * (upside down), the phone owner (ES/EN) the bottom half.
 *
 * Two translation sessions share the mic, one per direction. Pressing a half's button (hold, or tap on / tap off)
 * unmutes only that speaker's session; the other keeps receiving silence.
 */

type Side = "zh" | "other";

interface Exchange {
  id: string;
  speaker: Side;
  source: string;
  translation: string;
  committed: boolean;
}

const COPY: Record<Lang, { hold: string; talk: string; release: string; tapSend: string; connecting: string; replay: string; retry: string }> = {
  zh: { hold: "点击或按住说话", talk: "说话", release: "松开发送", tapSend: "点击发送", connecting: "连接中…", replay: "点击文字重播", retry: "重试" },
  es: { hold: "Toca o mantén pulsado para hablar", talk: "Hablar", release: "Suelta para enviar", tapSend: "Toca para enviar", connecting: "Conectando…", replay: "Toca el texto para repetir", retry: "Reintentar" },
  en: { hold: "Tap or hold to talk", talk: "Talk", release: "Release to send", tapSend: "Tap to send", connecting: "Connecting…", replay: "Tap text to replay", retry: "Retry" },
};

/** After the speaker releases, wait this long without new text before the exchange is final. */
const SETTLE_MS = 2500;

export function Live({ convo, pair }: { convo: Conversation; pair: Pair }) {
  const [status, setStatus] = useState<"connecting" | "ready" | "error">("connecting");
  const [error, setError] = useState<string | null>(null);
  const [talking, setTalking] = useState<Side | null>(null);
  const [, bump] = useState(0);
  const rerender = () => bump((n) => n + 1);

  const sessions = useRef<Record<Side, RealtimeSession | null>>({ zh: null, other: null });
  const current = useRef<Record<Side, Exchange | null>>({ zh: null, other: null });
  const latest = useRef<Exchange | null>(null);
  const settle = useRef<Record<Side, number | null>>({ zh: null, other: null });
  const pairRef = useRef(pair);
  pairRef.current = pair;
  const generation = useRef(0);

  const langOf = (side: Side): Lang => (side === "zh" ? "zh" : pairRef.current);

  const commit = useCallback(
    (side: Side) => {
      const ex = current.current[side];
      if (!ex || ex.committed) return;
      ex.committed = true;
      if (!ex.source.trim() && !ex.translation.trim()) return;
      const source = langOf(side);
      convo.add({
        id: ex.id,
        mode: "live",
        source_lang: source,
        target_lang: side === "zh" ? pairRef.current : "zh",
        source_text: ex.source.trim(),
        translation: ex.translation.trim(),
        pinyin: null,
        created_at: new Date().toISOString(),
      });
    },
    [convo],
  );

  const scheduleSettle = useCallback(
    (side: Side) => {
      const t = settle.current[side];
      if (t) clearTimeout(t);
      settle.current[side] = window.setTimeout(() => commit(side), SETTLE_MS);
    },
    [commit],
  );

  const onDelta = useCallback(
    (side: Side, field: "source" | "translation", delta: string) => {
      const ex = current.current[side];
      if (!ex || ex.committed) return;
      ex[field] += delta;
      if (field === "source") ex.source = ex.source.trimStart();
      rerender();
      if (talkingRef.current !== side) scheduleSettle(side);
    },
    [scheduleSettle],
  );

  const talkingRef = useRef<Side | null>(null);
  // Plays translated audio through a hold-and-release buffer. Created on the first tap (iOS).
  const audioCtx = useRef<AudioContext | null>(null);
  useEffect(() => () => void audioCtx.current?.close().catch(() => {}), []);

  /** Translations wait while anyone is talking, then play from the start. */
  const holdPlayback = (hold: boolean) => {
    for (const s of Object.values(sessions.current)) s?.setHold(hold);
  };

  // ── connect both directions ────────────────────────────────────────────────
  const connect = useCallback(async () => {
    const gen = ++generation.current;
    setStatus("connecting");
    setError(null);
    for (const s of Object.values(sessions.current)) s?.close();
    try {
      const make = (side: Side, target: Lang) =>
        new RealtimeSession(
          { kind: "translation", target },
          {
            onInputDelta: (d) => onDelta(side, "source", d),
            onOutputDelta: (d) => onDelta(side, "translation", d),
            onError: (m) => {
              if (gen === generation.current) setError(m);
            },
          },
        );
      const zh = make("zh", pairRef.current);
      const other = make("other", "zh");
      sessions.current = { zh, other };
      // Connect without the mic: no permission prompt until someone actually presses Talk.
      await Promise.all([zh.connect(), other.connect()]);
      if (gen !== generation.current) {
        zh.close();
        other.close();
        return;
      }
      setStatus("ready");
    } catch (e) {
      if (gen !== generation.current) return;
      setStatus("error");
      setError(e instanceof Error ? e.message : errorText(e));
    }
  }, [onDelta]);

  const disconnect = useCallback(() => {
    generation.current++;
    for (const side of ["zh", "other"] as Side[]) {
      commit(side);
      sessions.current[side]?.close();
      sessions.current[side] = null;
    }
  }, [commit]);

  useEffect(() => {
    void connect();
    const onVis = () => {
      if (document.visibilityState === "hidden") disconnect();
      else void connect();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      disconnect();
    };
  }, [connect, disconnect]);

  // ES ⇄ EN switch: retarget the Chinese speaker's session in place.
  useEffect(() => {
    sessions.current.zh?.setTarget(pair);
  }, [pair]);

  // ── push to talk ───────────────────────────────────────────────────────────
  const press = (side: Side) => {
    unlockAudio();
    if (status !== "ready" || talkingRef.current) return;
    const t = settle.current[side];
    if (t) clearTimeout(t);
    commit(side);
    const ex: Exchange = { id: uid(), speaker: side, source: "", translation: "", committed: false };
    current.current[side] = ex;
    latest.current = ex;
    talkingRef.current = side;
    setTalking(side);
    if (!audioCtx.current) audioCtx.current = new AudioContext();
    void audioCtx.current.resume();
    for (const s of Object.values(sessions.current)) void s?.useGate(audioCtx.current);
    holdPlayback(true);
    const session = sessions.current[side];
    if (session?.hasMic) {
      session.setLive(true);
      return;
    }
    // First press: ask for the mic (once per app launch), plug it into both directions.
    void getMic()
      .then(async (mic) => {
        await Promise.all(Object.values(sessions.current).map((s) => s?.attachMic(mic, false)));
        if (talkingRef.current === side) sessions.current[side]?.setLive(true);
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : "Microphone unavailable");
        release(side);
      });
  };

  const release = (side: Side) => {
    if (talkingRef.current !== side) return;
    sessions.current[side]?.setLive(false);
    talkingRef.current = null;
    setTalking(null);
    holdPlayback(false);
    scheduleSettle(side);
  };

  // Same button behaviour as written mode: hold to talk, or tap to start and tap again to send.
  const resumeAudio = () => void audioCtx.current?.resume();
  const talkButtons = {
    zh: usePushToTalk({ active: talking === "zh", start: () => press("zh"), stop: () => release("zh"), onGestureEnd: resumeAudio }),
    other: usePushToTalk({ active: talking === "other", start: () => press("other"), stop: () => release("other"), onGestureEnd: resumeAudio }),
  };

  const replay = async (ex: Exchange) => {
    unlockAudio();
    const target: Lang = ex.speaker === "zh" ? pairRef.current : "zh";
    if (ex.translation.trim()) await speak(ex.translation.trim(), target, ex.id).catch(() => {});
  };

  const half = (side: Side) => {
    const lang = langOf(side);
    const copy = COPY[lang];
    const ex = latest.current;
    const mine = ex?.speaker === side;
    const isTalking = talking === side;
    const blocked = status !== "ready" || (talking !== null && !isTalking);

    return (
      <section className={`half${side === "zh" ? " flip" : ""}`} lang={lang === "zh" ? "zh-CN" : lang}>
        <div className="half-body" onClick={() => ex && !mine && replay(ex)}>
          <div className="lang">
            {LANG_LABEL[lang]}
            {isTalking && (
              <span className="speaking">
                <span className="dot" />
              </span>
            )}
          </div>
          {!ex ? (
            <div className="placeholder">{status === "connecting" ? copy.connecting : copy.hold}</div>
          ) : mine ? (
            <>
              <div className={isTalking ? "big" : "said"}>{ex.source || (isTalking ? "…" : "")}</div>
              {!isTalking && ex.translation && <div className="hint">{copy.replay} ↻</div>}
            </>
          ) : (
            <>
              <div className="big">{ex.translation || "…"}</div>
              {ex.source && <div className="said">{ex.source}</div>}
            </>
          )}
        </div>
        {status === "error" && side === "other" ? (
          <div className="live-error">
            <p>{error}</p>
            <button className="talk" onClick={() => void connect()}>
              {copy.retry}
            </button>
          </div>
        ) : (
          <button
            className={`talk${isTalking ? " hot" : ""}${blocked ? " dim" : ""}`}
            disabled={blocked && !isTalking}
            {...talkButtons[side].handlers}
          >
            {status === "connecting" ? (
              copy.connecting
            ) : isTalking ? (
              <>
                <span className="wave" aria-hidden>
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                {talkButtons[side].pressing ? copy.release : copy.tapSend}
              </>
            ) : (
              <>● {copy.talk}</>
            )}
          </button>
        )}
      </section>
    );
  };

  return (
    <div className="live">
      {half("zh")}
      {half("other")}
      {error && status === "ready" && <div className="toast">{error}</div>}
    </div>
  );
}
