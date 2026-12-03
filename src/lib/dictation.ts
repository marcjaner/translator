import { getMic } from "./realtime";
import { getToken } from "./tokens";

/**
 * Streaming dictation that starts capturing the moment the user taps.
 *
 * Audio is recorded locally (AudioWorklet → 24 kHz PCM16) from the first instant and held in
 * memory while the WebSocket to OpenAI opens in parallel. Once the session is up, the held
 * audio is sent first, then the live stream. Nothing said during connection setup is lost.
 *
 * Must be constructed inside a user gesture (iOS only starts an AudioContext from a tap).
 */
export interface DictationHandlers {
  onDelta: (delta: string) => void;
  onDone: (transcript: string) => void;
  onError: (message: string) => void;
  onConnected: () => void;
}

const WS_URL = "wss://api.openai.com/v1/realtime";
const OFFLINE = "Can't reach OpenAI. In China on local Wi-Fi? Turn on your VPN or use mobile data.";

function base64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export class DictationStream {
  private readonly ctx: AudioContext;
  private ws: WebSocket | null = null;
  private held: ArrayBuffer[] = [];
  private ready = false;
  private closed = false;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private readyWaiters: Array<() => void> = [];

  constructor(private readonly h: DictationHandlers) {
    this.ctx = new AudioContext({ sampleRate: 24000 });
    void this.ctx.resume();
  }

  async start(): Promise<void> {
    // Token and socket in parallel with the mic, so neither waits for the other.
    getToken({ kind: "transcription" })
      .then((t) => this.openSocket(t))
      .catch(() => this.fail(OFFLINE));

    // Shared app-wide mic: after the first prompt in a session, this resolves instantly.
    const [stream] = await Promise.all([getMic(), this.ctx.audioWorklet.addModule("/pcm-worklet.js")]);
    if (this.closed) return;
    const source = this.ctx.createMediaStreamSource(stream);
    this.source = source;
    const node = new AudioWorkletNode(this.ctx, "pcm-capture");
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => this.push(e.data);
    source.connect(node);
    // Some browsers only run a worklet that reaches the destination; route it through silence.
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    node.connect(mute).connect(this.ctx.destination);
    this.node = node;
  }

  resume() {
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  private openSocket(token: string) {
    if (this.closed) return;
    const ws = new WebSocket(WS_URL, ["realtime", `openai-insecure-api-key.${token}`]);
    this.ws = ws;
    ws.onmessage = (m) => {
      let e: { type: string; delta?: string; transcript?: string; error?: { message?: string } };
      try {
        e = JSON.parse(m.data);
      } catch {
        return;
      }
      switch (e.type) {
        case "session.created":
          this.ready = true;
          for (const b of this.held) this.send(b);
          this.held = [];
          this.h.onConnected();
          this.readyWaiters.splice(0).forEach((f) => f());
          break;
        case "conversation.item.input_audio_transcription.delta":
          if (e.delta) this.h.onDelta(e.delta);
          break;
        case "conversation.item.input_audio_transcription.completed":
          this.h.onDone(e.transcript ?? "");
          break;
        case "error":
          this.h.onError(e.error?.message ?? "Dictation error");
          break;
      }
    };
    ws.onerror = () => this.fail(OFFLINE);
    ws.onclose = () => {
      if (!this.closed && !this.ready) this.fail(OFFLINE);
    };
  }

  private fail(message: string) {
    if (this.closed) return;
    this.h.onError(message);
  }

  private push(buf: ArrayBuffer) {
    if (this.ready) this.send(buf);
    else this.held.push(buf);
  }

  private send(buf: ArrayBuffer) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio: base64(buf) }));
    }
  }

  /** Stop capturing and ask for the final transcript. Waits for the connection if it's still opening. */
  async finish(timeoutMs = 4000): Promise<void> {
    // Keep capturing a beat longer so the last syllable isn't clipped.
    await new Promise((r) => setTimeout(r, 150));
    this.stopCapture();
    if (!this.ready) {
      await Promise.race([
        new Promise<void>((r) => this.readyWaiters.push(r)),
        new Promise<void>((r) => setTimeout(r, timeoutMs)),
      ]);
    }
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
    }
  }

  private stopCapture() {
    // Only disconnect: the mic stream is shared and stays open for the rest of the session.
    this.source?.disconnect();
    this.source = null;
    this.node?.port.close();
    this.node?.disconnect();
    this.node = null;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.stopCapture();
    this.ws?.close();
    void this.ctx.close().catch(() => {});
  }
}
