// AudioWorklet processor: takes float32 mono input, downsamples to a target
// sample rate (default 16 kHz for Deepgram), converts to signed 16-bit PCM,
// and posts ArrayBuffers back to the main thread.
//
// Loaded via audioContext.audioWorklet.addModule('/pcm-worklet.js') — must be
// a static JS file (Next.js does not bundle AudioWorklet modules).

class PCMWorklet extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.targetRate = opts.targetRate || 16000;
    this.inputRate = sampleRate; // global injected by AudioWorkletGlobalScope
    this.ratio = this.inputRate / this.targetRate;
    this.acc = 0;
    this.frameBuffer = [];
    this.framesPerPost = Math.max(1, Math.floor(this.targetRate * 0.02)); // ~20ms
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel) return true;

    // Linear-step downsample. Good enough for STT at 16 kHz from 48 kHz.
    for (let i = 0; i < channel.length; i++) {
      this.acc += 1;
      if (this.acc >= this.ratio) {
        this.acc -= this.ratio;
        let s = channel[i];
        if (s > 1) s = 1;
        else if (s < -1) s = -1;
        this.frameBuffer.push(s < 0 ? s * 0x8000 : s * 0x7fff);
      }
    }

    while (this.frameBuffer.length >= this.framesPerPost) {
      const chunk = this.frameBuffer.splice(0, this.framesPerPost);
      const buf = new ArrayBuffer(chunk.length * 2);
      const view = new DataView(buf);
      for (let i = 0; i < chunk.length; i++) {
        view.setInt16(i * 2, chunk[i] | 0, true);
      }
      this.port.postMessage(buf, [buf]);
    }
    return true;
  }
}

registerProcessor('pcm-worklet', PCMWorklet);
