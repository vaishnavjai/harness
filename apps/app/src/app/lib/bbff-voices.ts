export const BBFF_VOICES = [
  { key: "eric", name: "Eric", voiceId: "cjVigY5qzO86Huf0OWal" },
  { key: "sarah", name: "Sarah", voiceId: "EXAVITQu4vr4xnSDxMaL" },
  { key: "george", name: "George", voiceId: "JBFqnCBsd6RMkjVDRZzb" },
  { key: "alice", name: "Alice", voiceId: "Xb7hH8MSUJpSbSDYk0k2" },
  { key: "brian", name: "Brian", voiceId: "nPczCjzI2devNBz1zQrb" },
  { key: "jessica", name: "Jessica", voiceId: "cgSgspJ2msm6clMCkdW9" },
] as const;

export type BbffVoiceKey = (typeof BBFF_VOICES)[number]["key"];

export const DEFAULT_BBFF_VOICE: BbffVoiceKey = "eric";

export type BbffVoiceOverride = { tts: { voice_id: string } };

export function isBbffVoiceKey(value: unknown): value is BbffVoiceKey {
  return BBFF_VOICES.some((voice) => voice.key === value);
}

/** The agent already speaks with the default voice, so the default sends no override. */
export function voiceOverrideFor(key: BbffVoiceKey): BbffVoiceOverride | null {
  if (key === DEFAULT_BBFF_VOICE) return null;
  const voice = BBFF_VOICES.find((candidate) => candidate.key === key)!;
  return { tts: { voice_id: voice.voiceId } };
}
