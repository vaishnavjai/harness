import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createPcmFramer } from "../src/react-app/domains/bbff-voice/pcm";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workletPath = path.join(appRoot, "public", "pcm-worklet.js");

/** Runs public/pcm-worklet.js the way an AudioWorkletGlobalScope does and returns its processor. */
function loadWorklet(inputRate: number, targetRate?: number) {
  const source = readFileSync(workletPath, "utf8");
  const posted: ArrayBuffer[] = [];
  const registered: Record<string, new (options?: unknown) => { process(inputs: Float32Array[][]): boolean }> = {};
  class AudioWorkletProcessor {
    port = { postMessage: (buffer: ArrayBuffer) => void posted.push(buffer) };
  }
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", source)(
    AudioWorkletProcessor,
    (name: string, cls: never) => {
      registered[name] = cls;
    },
    inputRate,
  );
  const Processor = registered["pcm-worklet"]!;
  const processor = new Processor({ processorOptions: targetRate ? { targetRate } : {} });
  return { processor, posted };
}

function ramp(length: number): Float32Array {
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i++) samples[i] = i / length - 0.5;
  return samples;
}

function concat(buffers: ArrayBuffer[]): Uint8Array {
  const out = new Uint8Array(buffers.reduce((n, b) => n + b.byteLength, 0));
  let offset = 0;
  for (const b of buffers) {
    out.set(new Uint8Array(b), offset);
    offset += b.byteLength;
  }
  return out;
}

describe("pcm worklet file", () => {
  test("pcm-worklet.js is shipped in apps/app/public and registers the processor the code asks for", () => {
    expect(existsSync(workletPath)).toBe(true);
    const source = readFileSync(workletPath, "utf8");
    expect(source).toContain("registerProcessor('pcm-worklet'");
    expect(source.includes("\r")).toBe(false);
    expect(loadWorklet(48000).processor).toBeDefined();
  });
});

describe("pcm framer (the ScriptProcessor fallback)", () => {
  test("48 kHz input becomes 20 ms frames of 320 little-endian 16-bit samples at 16 kHz", () => {
    const frames = createPcmFramer(48000, 16000).push(ramp(960));
    expect(frames).toHaveLength(1);
    expect(frames[0]!.byteLength).toBe(640);
    const out = new Int16Array(frames[0]!);
    // Every third input sample is kept (ratio 3: the third one of each group).
    for (let k = 0; k < 320; k++) {
      const s = (3 * k + 2) / 960 - 0.5;
      const expected = Math.trunc(s < 0 ? s * 0x8000 : s * 0x7fff);
      expect(out[k]).toBe(expected);
    }
  });

  test("values outside -1..1 are clamped to the 16-bit range", () => {
    const input = new Float32Array(960).fill(0);
    input[2] = 2.5;
    input[5] = -3;
    input[8] = 1;
    input[11] = -1;
    const out = new Int16Array(createPcmFramer(48000, 16000).push(input)[0]!);
    expect([out[0], out[1], out[2], out[3]]).toEqual([32767, -32768, 32767, -32768]);
  });

  test("a partial frame waits for more input; block size does not change the result", () => {
    const input = ramp(4800);
    const whole = concat(createPcmFramer(48000, 16000).push(input));
    const framer = createPcmFramer(48000, 16000);
    const pieces: ArrayBuffer[] = [];
    for (let i = 0; i < input.length; i += 128) pieces.push(...framer.push(input.subarray(i, i + 128)));
    expect(concat(pieces)).toEqual(whole);
    expect(whole.byteLength).toBe(5 * 640);
    expect(createPcmFramer(48000, 16000).push(ramp(100))).toHaveLength(0);
  });

  test("the worklet and the fallback produce the same bytes for the same input, at several input rates", () => {
    for (const rate of [48000, 44100, 16000, 24000]) {
      const input = new Float32Array(rate / 2);
      for (let i = 0; i < input.length; i++) input[i] = Math.sin(i / 7) * 1.2; // goes past 1 on purpose
      const { processor, posted } = loadWorklet(rate);
      for (let i = 0; i < input.length; i += 128) processor.process([[input.subarray(i, i + 128)]]);
      const fallback = createPcmFramer(rate, 16000);
      const frames: ArrayBuffer[] = [];
      for (let i = 0; i < input.length; i += 2048) frames.push(...fallback.push(input.subarray(i, i + 2048)));
      expect(posted.length).toBeGreaterThan(10);
      expect(concat(frames)).toEqual(concat(posted));
    }
  });

  test("the worklet keeps running when the input is empty", () => {
    const { processor } = loadWorklet(48000);
    expect(processor.process([])).toBe(true);
    expect(processor.process([[]])).toBe(true);
  });
});
