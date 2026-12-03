import type { Session } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { KeySetup } from "./components/Onboarding";
import { SignIn } from "./components/SignIn";
import { Settings } from "./components/Settings";
import { stopSpeech, unlockAudio } from "./lib/audio";
import { useConversation } from "./lib/conversation";
import { prefs } from "./lib/prefs";
import { releaseMic } from "./lib/realtime";
import { prefetchTokens } from "./lib/tokens";
import { configured, supabase } from "./lib/supabase";
import type { Message, Mode, Pair } from "./lib/types";
import { Live } from "./live/Live";
import { Written } from "./written/Written";

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [last4, setLast4] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (!configured) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id;
  useEffect(() => {
    if (!userId) return setLast4(undefined);
    supabase
      .from("api_keys")
      .select("last4")
      .eq("user_id", userId)
      .maybeSingle()
      .then(({ data }) => setLast4(data?.last4 ?? null));
  }, [userId]);

  // Development-only UI preview (no sign-in, no backend): http://localhost:5173/?preview
  if (import.meta.env.DEV && location.search.includes("preview")) {
    return <Main last4="demo" email="preview@local" onKeyChanged={() => {}} preview />;
  }
  if (!configured) {
    return (
      <main className="onboard">
        <h1>Not configured</h1>
        <p className="muted">
          Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> in <code>.env</code>.
        </p>
      </main>
    );
  }
  if (session === undefined || (session && last4 === undefined)) return <div className="boot" />;
  if (!session) return <SignIn />;
  if (!last4) return <KeySetup onSaved={setLast4} />;
  return <Main last4={last4} email={session.user.email} onKeyChanged={setLast4} />;
}

function Main({
  last4,
  email,
  onKeyChanged,
  preview,
}: {
  last4: string;
  email?: string;
  onKeyChanged: (k: string | null) => void;
  preview?: boolean;
}) {
  const [mode, setModeState] = useState<Mode>(preview && location.search.includes("live") ? "live" : preview ? "written" : prefs.mode);
  const [pair, setPairState] = useState<Pair>(prefs.pair);
  const [settings, setSettings] = useState(false);
  // Fetch realtime tokens ahead of time (also wakes the server function), and again whenever
  // the app comes back to the foreground, so no flow waits on a token round trip.
  useEffect(() => {
    if (preview) return;
    const warm = () =>
      document.visibilityState === "visible" &&
      prefetchTokens([{ kind: "transcription" }, { kind: "translation", target: pair }, { kind: "translation", target: "zh" }]);
    warm();
    // Release the shared mic in the background so the recording indicator goes away.
    const onVis = () => (document.visibilityState === "hidden" ? releaseMic() : warm());
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [pair, preview]);

  const convo = useConversation(import.meta.env.DEV && preview ? PREVIEW_MESSAGES : undefined);

  const setMode = (m: Mode) => {
    unlockAudio();
    stopSpeech();
    setModeState(m);
    prefs.setMode(m);
  };
  const togglePair = () => {
    const p: Pair = pair === "es" ? "en" : "es";
    setPairState(p);
    prefs.setPair(p);
  };
  const clear = () => {
    stopSpeech();
    convo.clear();
  };

  return (
    <div className={`app mode-${mode}`}>
      <header className="bar">
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={mode === "live"} className={mode === "live" ? "on" : ""} onClick={() => setMode("live")}>
            Live
          </button>
          <button
            role="tab"
            aria-selected={mode === "written"}
            className={mode === "written" ? "on" : ""}
            onClick={() => setMode("written")}
          >
            Written
          </button>
        </div>
        <div className="bar-right">
          <button className="pair" onClick={togglePair} aria-label="Switch between Spanish and English">
            中文 ⇄{" "}
            <span className="tog">
              {pair === "es" ? "ES" : "EN"} <small>/ {pair === "es" ? "EN" : "ES"}</small>
            </span>
          </button>
          <button className="icon-btn" onClick={clear} disabled={convo.messages.length === 0} aria-label="Clear conversation">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13" />
            </svg>
          </button>
          <button className="icon-btn" onClick={() => setSettings(true)} aria-label="Settings">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="5" cy="12" r="1.7" />
              <circle cx="12" cy="12" r="1.7" />
              <circle cx="19" cy="12" r="1.7" />
            </svg>
          </button>
        </div>
      </header>

      {mode === "live" ? <Live key="live" convo={convo} pair={pair} /> : <Written key="written" convo={convo} pair={pair} />}

      {settings && <Settings last4={last4} email={email} onKeyChanged={onKeyChanged} onClose={() => setSettings(false)} />}
    </div>
  );
}

const PREVIEW_MESSAGES: Message[] = import.meta.env.DEV
  ? [
      { id: "p1", mode: "written", source_lang: "es", target_lang: "zh", source_text: "Hola, ¿tienen mesa para dos?", translation: "你好，有两个人的桌子吗？", pinyin: "Nǐ hǎo, yǒu liǎng gè rén de zhuōzi ma?", created_at: "" },
      { id: "p2", mode: "written", source_lang: "zh", target_lang: "es", source_text: "有的，请跟我来。", translation: "Sí, síganme por favor.", pinyin: null, created_at: "" },
      { id: "p3", mode: "written", source_lang: "es", target_lang: "zh", source_text: "¿Aceptan tarjeta?", translation: "你们收银行卡吗？", pinyin: "Nǐmen shōu yínháng kǎ ma?", created_at: "" },
      { id: "p4", mode: "written", source_lang: "zh", target_lang: "es", source_text: "可以，我们收银行卡和支付宝。", translation: "Sí, aceptamos tarjeta y Alipay.", pinyin: null, created_at: "" },
    ]
  : [];
