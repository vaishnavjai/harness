// The ScriptProcessor fallback of public/pcm-worklet.js: the same linear-step
// downsample, the same clamp and 16-bit conversion, the same 20 ms frames. A test
// runs both on the same input and compares the bytes, so keep them in step.

export function createPcmFramer(inputRate: number, targetRate: number) {
  const ratio = inputRate / targetRate;
  const framesPerPost = Math.max(1, Math.floor(targetRate * 0.02));
  let acc = 0;
  const frameBuffer: number[] = [];

  return {
    /** Feeds one block of mono float samples; returns every complete frame as little-endian 16-bit PCM. */
    push(channel: Float32Array): ArrayBuffer[] {
      for (let i = 0; i < channel.length; i++) {
        acc += 1;
        if (acc >= ratio) {
          acc -= ratio;
          let s = channel[i]!;
          if (s > 1) s = 1;
          else if (s < -1) s = -1;
          frameBuffer.push(s < 0 ? s * 0x8000 : s * 0x7fff);
        }
      }
      const frames: ArrayBuffer[] = [];
      while (frameBuffer.length >= framesPerPost) {
        const chunk = frameBuffer.splice(0, framesPerPost);
        const buf = new ArrayBuffer(chunk.length * 2);
        const view = new DataView(buf);
        for (let i = 0; i < chunk.length; i++) view.setInt16(i * 2, chunk[i]! | 0, true);
        frames.push(buf);
      }
      return frames;
    },
  };
}
