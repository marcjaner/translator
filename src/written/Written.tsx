import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, errorText } from "../lib/api";
import { onPlaybackChange, prefetchSpeech, speak, unlockAudio } from "../lib/audio";
import { prefetchTokens } from "../lib/tokens";
import { type Conversation, uid } from "../lib/conversation";
import { useDictation } from "../lib/useDictation";
import { usePushToTalk } from "../lib/usePushToTalk";
import { toPinyin } from "../lib/pinyin";
import { hasCJK, LANG_SHORT, type Lang, type Message, type Pair } from "../lib/types";
import { DrawPad } from "./DrawPad";
import { Fullscreen } from "./Fullscreen";

interface Props {
  convo: Conversation;
  pair: Pair;
}

/** Provisional translation of what is being dictated right now. */
interface Draft {
  source: string;
  translation: string | null;
}

const PROVISIONAL_DEBOUNCE_MS = 350;

export function Written({ convo, pair }: Props) {
  const [text, setText] = useState("");
  const [pad, setPad] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [full, setFull] = useState<Message | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const dict = useDictation();
  const field = useRef<HTMLTextAreaElement>(null);
  const thread = useRef<HTMLDivElement>(null);

  const { messages } = convo;
  const active = messages.find((m) => m.id === selected) ?? messages[messages.length - 1];

  // ── sending ────────────────────────────────────────────────────────────────
  /** Direction is decided on the device: Chinese characters → pair language, anything else → Chinese. */
  const route = useCallback((text: string): { source: Lang; target: Lang } => {
    const zh = hasCJK(text);
    return { source: zh ? "zh" : pair, target: zh ? pair : "zh" };
  }, [pair]);

  const translateInto = useCallback(
    async (id: string, source: string, target: Lang) => {
      try {
        const translation = await api.translate(source, target, convo.context(), (soFar) =>
          convo.update(id, { translation: soFar }),
        );
        prefetchSpeech(translation, target);
        const pinyin = target === "zh" ? await toPinyin(translation).catch(() => null) : null;
        convo.update(id, { translation, pinyin, status: undefined });
      } catch (e) {
        convo.update(id, { status: "error", error: errorText(e) });
      }
    },
    [convo],
  );

  const send = useCallback(
    async (raw: string, ready?: string) => {
      const source = raw.trim();
      if (!source) return;
      const { source: from, target } = route(source);
      const id = uid();
      convo.add({
        id,
        mode: "written",
        source_lang: from,
        target_lang: target,
        source_text: source,
        translation: ready ?? "",
        pinyin: null,
        created_at: new Date().toISOString(),
        status: "pending",
      });
      setSelected(null);
      if (ready) {
        prefetchSpeech(ready, target);
        const pinyin = target === "zh" ? await toPinyin(ready).catch(() => null) : null;
        convo.update(id, { pinyin, status: undefined });
        return;
      }
      await translateInto(id, source, target);
    },
    [convo, route, translateInto],
  );

  const retry = (m: Message) => {
    convo.update(m.id, { status: "pending", error: undefined, translation: "" });
    void translateInto(m.id, m.source_text, m.target_lang);
  };

  const submit = () => {
    const t = text;
    setText("");
    void send(t);
  };

  // ── dictation with provisional translation ────────────────────────────────
  // While the user speaks, the transcript so far is re-translated (debounced, streamed).
  // A newer request aborts the older one. On stop, a finished provisional that matches the
  // final transcript is reused, so sending is instant.
  const provisional = useRef<{ source: string; result: string | null; abort: AbortController | null }>({
    source: "",
    result: null,
    abort: null,
  });

  useEffect(() => {
    if (dict.state === "idle") return;
    const source = dict.text.trim();
    if (!source) return;
    setDraft((d) => ({ source, translation: d?.translation ?? null }));
    const t = setTimeout(async () => {
      provisional.current.abort?.abort();
      const abort = new AbortController();
      provisional.current = { source, result: null, abort };
      try {
        const r = await api.translate(
          source,
          route(source).target,
          convo.context(),
          (soFar) => !abort.signal.aborted && setDraft((d) => (d ? { ...d, translation: soFar } : d)),
          abort.signal,
        );
        if (!abort.signal.aborted) provisional.current.result = r;
      } catch {
        /* provisional only: the final translation reports errors */
      }
    }, PROVISIONAL_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [dict.text, dict.state, convo, route]);

  const startDictation = () => {
    if (dict.state !== "idle") return;
    unlockAudio();
    setPad(false);
    provisional.current.abort?.abort();
    provisional.current = { source: "", result: null, abort: null };
    setDraft(null);
    dict.start(); // synchronous: must run inside the press for iOS audio capture
  };

  const finishDictation = async () => {
    if (dict.state !== "listening") return;
    const final = await dict.stop();
    const p = provisional.current;
    setDraft(null);
    if (!final) return;
    const reuse = p.result && p.source === final ? p.result : undefined;
    if (!reuse) p.abort?.abort();
    await send(final, reuse);
  };

  // Same button behaviour as live mode: hold to talk, or tap to start and tap again to send.
  const talk = usePushToTalk({
    active: dict.state === "listening",
    start: startDictation,
    stop: () => void finishDictation(),
    onGestureEnd: () => {
      unlockAudio();
      dict.nudge();
    },
  });

  // Dictation token ready before the first tap.
  useEffect(() => prefetchTokens([{ kind: "transcription" }]), []);

  // ── handwriting ────────────────────────────────────────────────────────────
  const onChar = useCallback((ch: string, replaceLast: boolean) => {
    setText((t) => (replaceLast ? [...t].slice(0, -1).join("") : t) + ch);
  }, []);
  const onBackspace = useCallback(() => setText((t) => [...t].slice(0, -1).join("")), []);

  // ── layout effects ─────────────────────────────────────────────────────────
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text, dict.text]);

  useEffect(() => {
    const el = thread.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, draft?.source, draft?.translation, pad]);

  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => {
    const off = onPlaybackChange(setPlaying);
    return () => void off();
  }, []);

  const play = async (m: Message) => {
    unlockAudio();
    try {
      await speak(m.translation, m.target_lang, m.id);
    } catch (e) {
      flash(errorText(e));
    }
  };

  const copy = async (m: Message) => {
    try {
      await navigator.clipboard.writeText(m.translation);
      flash("Copied");
    } catch {
      flash("Couldn't copy");
    }
  };

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((n) => (n === msg ? null : n)), 2200);
  };

  // ── render ─────────────────────────────────────────────────────────────────
  const listening = dict.state !== "idle";
  const shown = listening ? dict.text : text;
  const empty = !shown.trim();
  const dir: Lang | null = shown.trim() ? (hasCJK(shown) ? "zh" : pair) : null;

  return (
    <>
      <div className="thread" ref={thread}>
        {messages.length === 0 && !draft && (
          <div className="thread-empty">
            <p>Type, dictate or draw.</p>
            <p className="muted">中文 ⇄ {LANG_SHORT[pair]} · detected automatically</p>
          </div>
        )}
        {messages.map((m) => (
          <Bubble
            key={m.id}
            m={m}
            active={m.id === active?.id}
            playing={playing === m.id}
            onSelect={() => setSelected(m.id)}
            onPlay={() => play(m)}
            onCopy={() => copy(m)}
            onFull={() => setFull(m)}
            onRetry={() => retry(m)}
          />
        ))}
        {draft && (
          <div className={`msg draft ${hasCJK(draft.source) ? "" : "r"}`}>
            <div className="or">{draft.source}</div>
            <div className="tr">{draft.translation ?? "…"}</div>
          </div>
        )}
      </div>

      {notice && <div className="toast">{notice}</div>}
      {dict.error && (
        <div className="inline-error" onClick={dict.clearError}>
          {dict.error}
        </div>
      )}

      <div className={`composer${pad ? " tight" : ""}`}>
        <div className={`field${listening ? " listening" : ""}`}>
          <div className="ft">
            {dir && (
              <span className="det">
                {LANG_SHORT[dir]} → {LANG_SHORT[dir === "zh" ? pair : "zh"]}
              </span>
            )}
            <textarea
              ref={field}
              rows={1}
              value={shown}
              placeholder={listening ? (talk.pressing ? "Listening… release to send" : "Listening… tap ■ to send") : "Message"}
              readOnly={listening}
              inputMode={pad ? "none" : "text"}
              enterKeyHint="send"
              onChange={(e) => setText(e.target.value)}
              onFocus={() => pad && field.current?.blur()}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
          </div>
          {/* Fixed slots, so the mic button stays the same element while it is held. */}
          {empty && !listening && (
            <button className={`ib${pad ? " on" : ""}`} onClick={() => setPad((p) => !p)} aria-label="Draw characters">
              <PenIcon />
            </button>
          )}
          {(empty || listening) && (
            <button
              className={`ib talk-ib${listening ? " solid" : ""}`}
              aria-label={listening ? (talk.pressing ? "Release to send" : "Tap to send") : "Dictate (tap or hold)"}
              disabled={dict.state === "finishing"}
              {...talk.handlers}
            >
              {dict.state === "finishing" ? <Spinner /> : listening ? <span className="stop-sq" /> : <MicIcon />}
            </button>
          )}
          {!empty && !listening && (
            <button className="ib solid" onClick={submit} aria-label="Send">
              <SendIcon />
            </button>
          )}
        </div>
      </div>

      {pad && !listening && (
        <DrawPad onChar={onChar} onBackspace={onBackspace} onClose={() => setPad(false)} context={text} />
      )}

      {full && <Fullscreen m={full} onClose={() => setFull(null)} onPlay={() => play(full)} />}
    </>
  );
}

function Bubble(props: {
  m: Message;
  active: boolean;
  playing: boolean;
  onSelect: () => void;
  onPlay: () => void;
  onCopy: () => void;
  onFull: () => void;
  onRetry: () => void;
}) {
  const { m, active } = props;
  const right = m.source_lang !== "zh";
  return (
    <div className={`msg${right ? " r" : ""}${m.status === "pending" ? " pending" : ""}`} onClick={props.onSelect}>
      <div className="or">{m.source_text}</div>
      {m.status === "error" ? (
        <div className="err">
          {m.error}{" "}
          <button className="link" onClick={props.onRetry}>
            Retry
          </button>
        </div>
      ) : (
        <>
          <div className="tr">{m.translation || (m.status === "pending" ? "…" : "")}</div>
          {m.pinyin && <div className="py">{m.pinyin}</div>}
        </>
      )}
      {active && !m.status && (
        <div className="acts" onClick={(e) => e.stopPropagation()}>
          <button className="ic solid" onClick={props.onPlay} aria-label={props.playing ? "Stop" : "Play"}>
            {props.playing ? <span className="stop-sq sm" /> : <PlayIcon />}
          </button>
          <button className="ic" onClick={props.onCopy} aria-label="Copy">
            <CopyIcon />
          </button>
          <button className="ic" onClick={props.onFull} aria-label="Show large">
            <ExpandIcon />
          </button>
        </div>
      )}
    </div>
  );
}

// ── icons ────────────────────────────────────────────────────────────────────
const svg = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

const MicIcon = () => (
  <svg {...svg}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);
const PenIcon = () => (
  <svg {...svg}>
    <path d="M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20z" />
    <path d="M14 7l3 3" />
  </svg>
);
const SendIcon = () => (
  <svg {...svg} strokeWidth={2.2}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </svg>
);
const PlayIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
    <path d="M7 4.5v15l13-7.5z" />
  </svg>
);
const CopyIcon = () => (
  <svg {...svg} width={15} height={15}>
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
  </svg>
);
const ExpandIcon = () => (
  <svg {...svg} width={15} height={15}>
    <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
  </svg>
);
export const Spinner = () => <span className="spinner" />;
