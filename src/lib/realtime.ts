import { getToken } from "./tokens";
import type { Lang } from "./types";

/**
 * One browser ↔ OpenAI Realtime connection over WebRTC.
 *
 * - "translation": gpt-realtime-translate. Audio in, translated audio + transcripts out.
 * - "transcription": streaming speech-to-text (dictation).
 *
 * The mic track is a clone of a shared stream, so several sessions can share one mic.
 * `setLive(false)` mutes the clone: the session keeps receiving silence, which is what
 * the translation API expects between phrases.
 */
export type SessionKind = { kind: "translation"; target: Lang } | { kind: "transcription" };

export interface RealtimeHandlers {
  /** Source speech transcript, incremental. */
  onInputDelta?: (delta: string) => void;
  /** Source speech transcript for a finished segment (transcription sessions). */
  onInputDone?: (text: string) => void;
  /** Translated transcript, incremental (translation sessions). */
  onOutputDelta?: (delta: string) => void;
  onError?: (message: string) => void;
  onClosed?: () => void;
}

const ENDPOINT = {
  translation: "https://api.openai.com/v1/realtime/translations/calls",
  transcription: "https://api.openai.com/v1/realtime/calls",
};

export class RealtimeSession {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private track: MediaStreamTrack | null = null;
  private audio: HTMLAudioElement | null = null;
  private closed = false;
  private dcOpen: Promise<void> | null = null;

  constructor(
    private readonly session: SessionKind,
    private readonly handlers: RealtimeHandlers,
  ) {}

  async connect(mic: MediaStream, opts: { live?: boolean } = {}): Promise<void> {
    const secret = await getToken(this.session);
    if (this.closed) return;

    const pc = new RTCPeerConnection();
    this.pc = pc;

    if (this.session.kind === "translation") {
      const audio = new Audio();
      audio.autoplay = true;
      this.audio = audio;
      pc.ontrack = (e) => {
        audio.srcObject = e.streams[0];
        audio.play().catch(() => {});
      };
    }

    const source = mic.getAudioTracks()[0];
    if (!source) throw new Error("No microphone");
    const track = source.clone();
    track.enabled = opts.live ?? true;
    this.track = track;
    pc.addTrack(track, new MediaStream([track]));

    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;
    this.dcOpen = new Promise((resolve) => dc.addEventListener("open", () => resolve(), { once: true }));
    dc.onmessage = (m) => this.handle(m.data);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") this.handlers.onError?.("Connection lost");
      if (pc.connectionState === "closed" || pc.connectionState === "failed") this.handlers.onClosed?.();
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    let res: Response;
    try {
      res = await fetch(ENDPOINT[this.session.kind], {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/sdp" },
        body: offer.sdp,
      });
    } catch {
      throw new Error("Can't reach OpenAI. In China on local Wi-Fi? Turn on your VPN or use mobile data.");
    }
    if (!res.ok) throw new Error(`Realtime connection refused (${res.status})`);
    if (this.closed) return;
    await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
    await this.dcOpen;
  }

  private handle(raw: string) {
    let e: { type: string; delta?: string; transcript?: string; error?: { message?: string } };
    try {
      e = JSON.parse(raw);
    } catch {
      return;
    }
    switch (e.type) {
      // translation sessions
      case "session.input_transcript.delta":
        if (e.delta) this.handlers.onInputDelta?.(e.delta);
        break;
      case "session.output_transcript.delta":
        if (e.delta) this.handlers.onOutputDelta?.(e.delta);
        break;
      // transcription sessions
      case "conversation.item.input_audio_transcription.delta":
        if (e.delta) this.handlers.onInputDelta?.(e.delta);
        break;
      case "conversation.item.input_audio_transcription.completed":
        this.handlers.onInputDone?.(e.transcript ?? "");
        break;
      case "error":
        this.handlers.onError?.(e.error?.message ?? "Realtime error");
        break;
    }
  }

  private send(event: object) {
    if (this.dc?.readyState === "open") this.dc.send(JSON.stringify(event));
  }

  /** Mute/unmute this session's mic (push-to-talk). */
  setLive(live: boolean) {
    if (this.track) this.track.enabled = live;
  }

  /** Change the output language of a translation session without reconnecting. */
  setTarget(target: Lang) {
    this.send({ type: "session.update", session: { audio: { output: { language: target } } } });
  }

  /** Transcription sessions: ask for the final transcript of what was said so far. */
  commit() {
    this.send({ type: "input_audio_buffer.commit" });
  }

  get playbackElement() {
    return this.audio;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.session.kind === "translation") this.send({ type: "session.close" });
    this.track?.stop();
    // Give a translation session a moment to flush its last words before hanging up.
    const pc = this.pc;
    const audio = this.audio;
    setTimeout(
      () => {
        pc?.close();
        if (audio) audio.srcObject = null;
      },
      this.session.kind === "translation" ? 1500 : 0,
    );
  }
}

let micPromise: Promise<MediaStream> | null = null;

/** One shared microphone stream (live mode). Asks for permission on first use. */
export function getMic(): Promise<MediaStream> {
  if (!micPromise) micPromise = openMic().catch((e) => ((micPromise = null), Promise.reject(e)));
  return micPromise;
}

/** Stop the shared mic so the browser's recording indicator goes away. */
export function releaseMic() {
  const p = micPromise;
  micPromise = null;
  p?.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {});
}

export function openMic(): Promise<MediaStream> {
  return navigator.mediaDevices
    .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    .catch((e) => {
      throw new Error(e?.name === "NotAllowedError" ? "Microphone access is blocked. Allow it in your browser settings." : "No microphone available.");
    });
}
