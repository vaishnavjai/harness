import { describe, expect, test } from "bun:test";

import {
  BBFF_VOICES,
  DEFAULT_BBFF_VOICE,
  isBbffVoiceKey,
  voiceOverrideFor,
} from "../src/app/lib/bbff-voices";

describe("bbff voice catalog", () => {
  test("lists six voices with unique keys and unique ElevenLabs ids", () => {
    expect(BBFF_VOICES).toHaveLength(6);
    expect(new Set(BBFF_VOICES.map((voice) => voice.key)).size).toBe(6);
    expect(new Set(BBFF_VOICES.map((voice) => voice.voiceId)).size).toBe(6);
  });

  test("the default is Eric, the agent's own voice", () => {
    expect(DEFAULT_BBFF_VOICE).toBe("eric");
    expect(BBFF_VOICES.find((voice) => voice.key === DEFAULT_BBFF_VOICE)).toEqual({
      key: "eric",
      name: "Eric",
      voiceId: "cjVigY5qzO86Huf0OWal",
    });
  });

  test("the default voice sends no override; any other voice overrides the tts voice id", () => {
    expect(voiceOverrideFor("eric")).toBeNull();
    expect(voiceOverrideFor("sarah")).toEqual({ tts: { voice_id: "EXAVITQu4vr4xnSDxMaL" } });
  });

  test("the guard accepts catalog keys only", () => {
    for (const voice of BBFF_VOICES) expect(isBbffVoiceKey(voice.key)).toBe(true);
    expect(isBbffVoiceKey("bogus")).toBe(false);
    expect(isBbffVoiceKey(null)).toBe(false);
    expect(isBbffVoiceKey(42)).toBe(false);
  });
});
