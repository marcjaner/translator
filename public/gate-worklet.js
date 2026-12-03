// Holds translated audio while someone is talking, then plays it from the start.
//   port.postMessage({ hold: true })  → keep collecting, output silence
//   port.postMessage({ hold: false }) → play everything collected (leading silence skipped),
//                                       then keep passing audio through in real time.
const SILENCE = 0.004; // RMS below this counts as silence
const MAX_FRAMES = 48000 * 90; // cap the queue at ~90 s

class Gate extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = []; // Float32Array blocks (mono)
    this.queued = 0;
    this.hold = false;
    this.trimLeading = false;
    this.port.onmessage = (e) => {
      if (e.data.hold === this.hold) return;
      this.hold = e.data.hold;
      if (!this.hold) this.trimLeading = true;
    };
  }
  process(inputs, outputs) {
    const input = inputs[0];
    const out = outputs[0];
    if (input && input[0]) {
      // Mix down to mono and queue a copy of this block.
      const block = new Float32Array(input[0].length);
      for (let c = 0; c < input.length; c++) for (let i = 0; i < block.length; i++) block[i] += input[c][i] / input.length;
      if (this.queued < MAX_FRAMES) {
        this.queue.push(block);
        this.queued += block.length;
      }
    }
    if (this.hold) return true; // outputs stay silent
    while (this.queue.length) {
      const block = this.queue.shift();
      this.queued -= block.length;
      if (this.trimLeading) {
        let sum = 0;
        for (let i = 0; i < block.length; i++) sum += block[i] * block[i];
        if (Math.sqrt(sum / block.length) < SILENCE) continue; // skip silence before the translation starts
        this.trimLeading = false;
      }
      for (const ch of out) ch.set(block.subarray(0, ch.length));
      break;
    }
    return true;
  }
}
registerProcessor("gate", Gate);
