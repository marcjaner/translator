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
  private sender: RTCRtpSender | null = null;
  private remote: MediaStream | null = null;
  private gate: AudioWorkletNode | null = null;
  private gateCtx: AudioContext | null = null;
  private gateWired = false;
  private holding = false;

  constructor(
    private readonly session: SessionKind,
    private readonly handlers: RealtimeHandlers,
  ) {}

  /**
   * Connects. `mic` is optional: without it the session connects with an empty audio slot
   * (no microphone prompt), and `attachMic()` plugs the mic in later, on first use.
   */
  async connect(mic?: MediaStream, opts: { live?: boolean } = {}): Promise<void> {
    const secret = await getToken(this.session);
    if (this.closed) return;

    const pc = new RTCPeerConnection();
    this.pc = pc;

    if (this.session.kind === "translation") {
      const audio = new Audio();
      audio.autoplay = true;
      this.audio = audio;
      pc.ontrack = (e) => {
        this.remote = e.streams[0];
        audio.srcObject = e.streams[0];
        audio.play().catch(() => {});
        this.wireGate();
      };
    }

    this.sender = pc.addTransceiver("audio", { direction: "sendrecv" }).sender;
    if (mic) await this.attachMic(mic, opts.live ?? true);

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

  /**
   * Route the translated audio through a hold-and-release buffer (see gate-worklet.js), so
   * it can wait until the speaker has finished. Call from a tap: iOS starts audio only then.
   */
  async useGate(ctx: AudioContext) {
    if (this.gate || this.closed) return;
    await loadGateWorklet(ctx);
    this.gateCtx = ctx;
    this.gate = new AudioWorkletNode(ctx, "gate", { outputChannelCount: [1] });
    this.gate.connect(ctx.destination);
    this.gate.port.postMessage({ hold: this.holding });
    this.wireGate();
  }

  private wireGate() {
    if (this.gateWired || !this.gate || !this.gateCtx || !this.remote || !this.audio) return;
    this.gateWired = true;
    this.gateCtx.createMediaStreamSource(this.remote).connect(this.gate);
    // The element must keep "playing" the remote stream for Web Audio to receive it (Chrome),
    // but muted: what's heard now comes out of the gate.
    this.audio.muted = true;
  }

  /** Hold translated audio (someone is talking) or release it to play. */
  setHold(hold: boolean) {
    this.holding = hold;
    this.gate?.port.postMessage({ hold });
  }

  /** Plug a (shared) mic stream into this session without renegotiating. */
  async attachMic(mic: MediaStream, live = false) {
    if (this.track || !this.sender) return;
    const source = mic.getAudioTracks()[0];
    if (!source) throw new Error("No microphone");
    const track = source.clone();
    track.enabled = live;
    this.track = track;
    await this.sender.replaceTrack(track);
  }

  get hasMic() {
    return this.track !== null;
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
        this.gate?.disconnect();
      },
      this.session.kind === "translation" ? 1500 : 0,
    );
  }
}

const gateModules = new WeakMap<AudioContext, Promise<void>>();
function loadGateWorklet(ctx: AudioContext) {
  let p = gateModules.get(ctx);
  if (!p) {
    p = ctx.audioWorklet.addModule("/gate-worklet.js");
    gateModules.set(ctx, p);
  }
  return p;
}

let micPromise: Promise<MediaStream> | null = null;

/**
 * One shared microphone stream for the whole app session (dictation and live mode).
 * iOS Home Screen apps can't remember mic permission between launches, so we ask at most
 * once per launch, on first use, and keep the stream until the app goes to the background.
 */
export function getMic(): Promise<MediaStream> {
  if (micPromise) {
    // A stream whose tracks ended (e.g. the OS took the mic) can't be reused.
    const p = micPromise;
    return p.then((s) => (s.getAudioTracks().some((t) => t.readyState === "live") ? s : ((micPromise = null), getMic())));
  }
  micPromise = openMic().catch((e) => ((micPromise = null), Promise.reject(e)));
  return micPromise;
}

/** Stop the shared mic so the recording indicator goes away (call when the app is hidden). */
export function releaseMic() {
  const p = micPromise;
  micPromise = null;
  p?.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {});
}

function openMic(): Promise<MediaStream> {
  return navigator.mediaDevices
    .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    .catch((e) => {
      throw new Error(e?.name === "NotAllowedError" ? "Microphone access is blocked. Allow it in your browser settings." : "No microphone available.");
    });
}
