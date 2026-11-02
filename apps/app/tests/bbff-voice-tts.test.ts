import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { createAccessTokenProvider } from "../src/app/lib/bbff-session";
import { BbffVoiceError, createBbffVoiceApi } from "../src/app/lib/bbff-voice-api";
import { BbffTts, createSentenceChunker, speakable } from "../src/react-app/domains/bbff-voice/tts";
import { CONFIG, FakeAudioContext, installVoiceFakes, json, wav } from "./bbff-voice-fakes";

let restoreFakes: () => void;
beforeEach(() => {
  restoreFakes = installVoiceFakes();
});
afterEach(() => restoreFakes());

function chunksOf(deltas: string[], flush = true): string[] {
  const chunker = createSentenceChunker();
  const out: string[] = [];
  for (const delta of deltas) out.push(...chunker.push(delta));
  if (flush) out.push(...chunker.flush());
  return out;
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

describe("sentence chunker", () => {
  test("cuts at a sentence end only once the following space is seen; flush sends the tail", () => {
    const chunker = createSentenceChunker();
    expect(chunker.push("Hello wor")).toEqual([]);
    expect(chunker.push("ld. How are")).toEqual(["Hello world."]);
    expect(chunker.push(" you?")).toEqual([]); // "you?" might still continue
    expect(chunker.push(" Fine!")).toEqual(["How are you?"]);
    expect(chunker.flush()).toEqual(["Fine!"]);
    expect(chunker.flush()).toEqual([]);
  });

  test("several sentences in one delta come out as several chunks, in order", () => {
    expect(chunksOf(["One. Two! Three? Four"])).toEqual(["One.", "Two!", "Three?", "Four"]);
  });

  test("abbreviations, initials, list numbers and decimals are not sentence ends", () => {
    expect(chunksOf(["Dr. Smith met Mr. Jones in the U.S. last week, e.g. on Monday. Then they left."])).toEqual([
      "Dr. Smith met Mr. Jones in the U.S. last week, e.g. on Monday.",
      "Then they left.",
    ]);
    expect(chunksOf(["Ask J. R. Hartley about it. He knows. Pi is 3.14 or so. Done."])).toEqual([
      "Ask J. R. Hartley about it.",
      "He knows.",
      "Pi is 3.14 or so.",
      "Done.",
    ]);
    expect(chunksOf(["1. First item\n2. Second item"])).toEqual(["1. First item", "2. Second item"]);
    // A number at the end of a sentence still ends it.
    expect(chunksOf(["It happened in 2024. Then it ended."])).toEqual(["It happened in 2024.", "Then it ended."]);
  });

  test("closing quotes and brackets stay with their sentence", () => {
    expect(chunksOf(['He said "go now." Then he left (quickly.) Bye.'])).toEqual(['He said "go now."', "Then he left (quickly.)", "Bye."]);
  });

  test("a line break ends a chunk even without punctuation", () => {
    expect(chunksOf(["# Heading\n\n- first point\n- second point\nDone."])).toEqual(["Heading", "first point", "second point", "Done."]);
  });

  test("a 700-character sentence arriving at once is split into pieces of at most 600 characters, nothing lost", () => {
    const sentence = `${"word ".repeat(139)}end.`;
    expect(sentence.length).toBeGreaterThan(690);
    const chunks = chunksOf([sentence]);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeGreaterThan(0);
      expect(chunk.length).toBeLessThanOrEqual(600);
    }
    expect(normalize(chunks.join(" "))).toBe(normalize(sentence));
  });

  test("the same sentence streamed a few characters at a time starts speaking early and stays under 600", () => {
    const sentence = `${"word ".repeat(139)}end.`;
    const deltas = sentence.match(/.{1,7}/g)!;
    const chunker = createSentenceChunker();
    const early: string[] = [];
    for (const delta of deltas) early.push(...chunker.push(delta));
    expect(early.length).toBeGreaterThan(3); // soft limit: it did not wait for the full stop
    const all = [...early, ...chunker.flush()];
    for (const chunk of all) {
      expect(chunk.length).toBeGreaterThan(0);
      expect(chunk.length).toBeLessThanOrEqual(600);
    }
    expect(normalize(all.join(" "))).toBe(normalize(sentence));
  });

  test("a 700-character run with no spaces is cut at 600, even before the reply ends", () => {
    const blob = "a".repeat(700);
    const chunker = createSentenceChunker();
    const early = chunker.push(blob);
    expect(early).toEqual(["a".repeat(600)]);
    expect(chunker.flush()).toEqual(["a".repeat(100)]);
  });

  test("never an empty chunk: punctuation-only, markdown-only and blank input produce nothing", () => {
    expect(chunksOf(["...", " ", "\n\n", "**", " - ", "---\n", "> \n", "`` ` ``"])).toEqual([]);
    const messy = chunksOf(["Hi.  \n\n  ", "...\n", "  There.   ", "\n\n"]);
    expect(messy).toEqual(["Hi.", "There."]);
    for (const chunk of messy) expect(chunk.trim()).not.toBe("");
  });

  test("markdown is stripped from the spoken text", () => {
    expect(speakable("**Bold** and `code` and [a link](https://example.test/x) here")).toBe("Bold and code and a link here");
    expect(speakable("## Title")).toBe("Title");
    expect(speakable("- bullet item")).toBe("bullet item");
    expect(speakable("> quoted")).toBe("quoted");
    expect(chunksOf(["Use **bold** text. See [docs](https://example.test) now."])).toEqual(["Use bold text.", "See docs now."]);
  });

  test("clear() drops the unfinished tail", () => {
    const chunker = createSentenceChunker();
    chunker.push("half a sent");
    chunker.clear();
    expect(chunker.flush()).toEqual([]);
  });
});

// ---- playback ----

type Pending = { text: string; signal: AbortSignal | undefined; respond(response: Response): void; fail(error: Error): void };

function setup() {
  const requests: Pending[] = [];
  const bodies: string[] = [];
  const headers: Array<Record<string, string>> = [];
  let inFlight = 0;
  let peak = 0;
  const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const text = JSON.parse(String(init?.body)).text as string;
    bodies.push(String(init?.body));
    headers.push({ ...(init?.headers as Record<string, string>) });
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    inFlight++;
    peak = Math.max(peak, inFlight);
    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          inFlight--;
        }
      };
      requests.push({
        text,
        signal: init?.signal ?? undefined,
        respond: (response) => {
          done();
          resolve(response);
        },
        fail: (error) => {
          done();
          reject(error);
        },
      });
      init?.signal?.addEventListener("abort", () => {
        done();
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  }) as typeof fetch;
  const tokenProvider = createAccessTokenProvider({
    readSession: async () => ({ accessToken: "user-token", refreshToken: "refresh", expiresAt: 4_000_000_000 }),
    storeSession: async () => {},
    clearSession: async () => {},
    config: CONFIG,
  });
  const api = createBbffVoiceApi({ fetchImpl, tokenProvider, config: CONFIG });
  const playing: boolean[] = [];
  const errors: unknown[] = [];
  const tts = new BbffTts(api, { onPlaying: (p) => playing.push(p), onError: (e) => errors.push(e) });
  return { tts, requests, bodies, headers, playing, errors, peak: () => peak };
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const sources = () => FakeAudioContext.instances[0]!.bufferSources;

describe("tts playback", () => {
  test("ensureContext creates the context and an analyser (fft 256) wired to the speakers, and resumes a suspended one", async () => {
    const { tts } = setup();
    const ctx = await tts.ensureContext();
    const fake = ctx as unknown as FakeAudioContext;
    expect(fake.analysers).toHaveLength(1);
    expect(fake.analysers[0]!.fftSize).toBe(256);
    expect(fake.analysers[0]!.connectedTo).toBe(fake.destination);
    expect(tts.analyser).toBe(fake.analysers[0] as unknown as AnalyserNode);

    fake.state = "suspended";
    expect(await tts.ensureContext()).toBe(ctx);
    expect(fake.state).toBe("running");
    expect(fake.resumeCalls).toBe(1);
    expect(FakeAudioContext.instances).toHaveLength(1);
  });

  test("each chunk is one request with the user's token and at most 600 characters", async () => {
    const { tts, requests, bodies, headers } = setup();
    await tts.ensureContext();
    tts.beginReply();
    tts.pushText(`${"word ".repeat(139)}end. Short one. `);
    tts.flush();
    await tick();
    expect(requests.length).toBeGreaterThanOrEqual(2);
    for (const body of bodies) expect(JSON.parse(body).text.length).toBeLessThanOrEqual(600);
    expect(headers[0]!.Authorization).toBe("Bearer user-token");
  });

  test("audio plays back to back in chunk order even when the answers arrive in the wrong order", async () => {
    const { tts, requests } = setup();
    await tts.ensureContext();
    tts.beginReply();
    tts.pushText("First one. Second one. ");
    tts.flush();
    await tick();
    expect(requests.map((r) => r.text)).toEqual(["First one.", "Second one."]);

    requests[1]!.respond(wav(22)); // the second answer comes first
    await tick();
    expect(sources()).toHaveLength(0); // it must wait for the first
    requests[0]!.respond(wav(11));
    await tick();

    expect(sources().map((s) => s.buffer.id)).toEqual([11, 22]);
    expect(sources()[0]!.startedAt).toBe(0);
    expect(sources()[1]!.startedAt).toBe(2); // the first lasts 2 s: no gap, no overlap
    expect(sources().every((s) => s.connectedTo === tts.analyser)).toBe(true);
  });

  test("a chunk that arrives after playback started is scheduled after what is already queued", async () => {
    const { tts, requests } = setup();
    const ctx = (await tts.ensureContext()) as unknown as FakeAudioContext;
    tts.beginReply();
    tts.pushText("Alpha one. ");
    await tick();
    requests[0]!.respond(wav(1));
    await tick();
    ctx.currentTime = 0.5;
    tts.pushText("Beta two. ");
    tts.flush();
    await tick();
    requests[1]!.respond(wav(2));
    await tick();
    expect(sources().map((s) => s.startedAt)).toEqual([0, 2]);
    ctx.currentTime = 9; // long after both ended: the next one starts "now", not in the past
    tts.pushText("Gamma three.");
    tts.flush();
    await tick();
    requests[2]!.respond(wav(3));
    await tick();
    expect(sources()[2]!.startedAt).toBe(9);
  });

  test("at most 2 requests are in flight; the next starts when one finishes", async () => {
    const { tts, requests, peak } = setup();
    await tts.ensureContext();
    tts.beginReply();
    tts.pushText("One. Two. Three. Four. Five. ");
    tts.flush();
    await tick();
    expect(requests.map((r) => r.text)).toEqual(["One.", "Two."]);
    requests[0]!.respond(wav(1));
    await tick();
    expect(requests.map((r) => r.text)).toEqual(["One.", "Two.", "Three."]);
    requests[1]!.respond(wav(2));
    requests[2]!.respond(wav(3));
    await tick();
    expect(requests).toHaveLength(5);
    requests[3]!.respond(wav(4));
    requests[4]!.respond(wav(5));
    await tick();
    expect(peak()).toBe(2);
    expect(sources().map((s) => s.buffer.id)).toEqual([1, 2, 3, 4, 5]);
  });

  test("isPlaying is true from the first queued chunk until the last sound ends", async () => {
    const { tts, requests, playing } = setup();
    await tts.ensureContext();
    expect(tts.isPlaying).toBe(false);
    tts.beginReply();
    tts.pushText("Hello there. ");
    expect(tts.isPlaying).toBe(true);
    await tick();
    requests[0]!.respond(wav(1));
    await tick();
    expect(tts.isPlaying).toBe(true); // audio is scheduled and playing
    sources()[0]!.end();
    expect(tts.isPlaying).toBe(false);
    expect(playing).toEqual([true, false]);
  });

  test("interrupt stops the sound, aborts open requests, drops the queue and ignores late answers", async () => {
    const { tts, requests, playing } = setup();
    await tts.ensureContext();
    tts.beginReply();
    tts.pushText("One. Two. Three. Four. ");
    await tick();
    requests[0]!.respond(wav(1));
    await tick();
    expect(sources()).toHaveLength(1);
    expect(requests).toHaveLength(3); // One answered, Two and Three in flight

    tts.interrupt();
    expect(sources()[0]!.stopped).toBe(true);
    expect(sources()[0]!.disconnected).toBe(true);
    expect(requests[1]!.signal!.aborted).toBe(true);
    expect(requests[2]!.signal!.aborted).toBe(true);
    expect(tts.isPlaying).toBe(false);
    expect(playing.at(-1)).toBe(false);

    await tick();
    expect(requests).toHaveLength(3); // "Four" and the rest of the queue were never requested
    tts.pushText("Five. "); // the interrupted reply is ignored
    tts.flush();
    await tick();
    expect(requests).toHaveLength(3);
    expect(sources()).toHaveLength(1);
  });

  test("an answer that arrives after interrupt is not played", async () => {
    const { tts, requests } = setup();
    await tts.ensureContext();
    tts.beginReply();
    tts.pushText("Slow one. ");
    await tick();
    tts.interrupt();
    requests[0]!.respond(wav(9)); // too late (and its request was aborted)
    await tick();
    expect(sources()).toHaveLength(0);
    expect(tts.isPlaying).toBe(false);
  });

  test("beginReply lets the next reply be spoken after an interrupt", async () => {
    const { tts, requests } = setup();
    await tts.ensureContext();
    tts.beginReply();
    tts.pushText("Old reply. ");
    await tick();
    tts.interrupt();
    tts.beginReply();
    tts.pushText("New reply. ");
    await tick();
    expect(requests.map((r) => r.text)).toEqual(["Old reply.", "New reply."]);
    expect(requests[0]!.signal!.aborted).toBe(true);
    requests[1]!.respond(wav(5));
    await tick();
    expect(sources().map((s) => s.buffer.id)).toEqual([5]);
  });

  test("nothing is spoken for a persona with voice turned off, and turning it off stops what is playing", async () => {
    const { tts, requests } = setup();
    await tts.ensureContext();
    tts.setEnabled(false);
    tts.beginReply();
    tts.pushText("Quiet please. ");
    tts.flush();
    await tick();
    expect(requests).toHaveLength(0);

    tts.setEnabled(true);
    tts.beginReply();
    tts.pushText("Now speak. ");
    await tick();
    expect(requests).toHaveLength(1);
    requests[0]!.respond(wav(1));
    await tick();
    tts.setEnabled(false);
    expect(sources()[0]!.stopped).toBe(true);
  });

  test("text pushed before the audio context exists is not spoken", async () => {
    const { tts, requests } = setup();
    tts.beginReply();
    tts.pushText("No context yet. ");
    tts.flush();
    await tick();
    expect(requests).toHaveLength(0);
  });

  test("dispose interrupts and closes the context; ensureContext can build a new one", async () => {
    const { tts } = setup();
    await tts.ensureContext();
    tts.dispose();
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
    expect(tts.analyser).toBeNull();
    await tts.ensureContext();
    expect(FakeAudioContext.instances).toHaveLength(2);
  });
});

describe("tts failures", () => {
  test("a 429 stops the rest of that reply and reports it once; earlier chunks still play; the next reply tries again", async () => {
    const { tts, requests, errors } = setup();
    await tts.ensureContext();
    tts.beginReply();
    tts.pushText("One. Two. Three. Four. ");
    await tick();
    requests[0]!.respond(wav(1));
    await tick();
    expect(requests.map((r) => r.text)).toEqual(["One.", "Two.", "Three."]);
    requests[1]!.respond(json({ error: "rate_limited", message: "Too Many Requests" }, 429, { "Retry-After": "30" }));
    await tick();

    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(BbffVoiceError);
    expect((errors[0] as BbffVoiceError).reason).toBe("rate_limited");
    expect((errors[0] as BbffVoiceError).retryAfterSeconds).toBe(30);
    expect(sources().map((s) => s.buffer.id)).toEqual([1]); // "One" still plays
    // "Three" was already in flight when "Two" failed: it was aborted, and "Four" never requested.
    expect(requests.map((r) => r.text)).toEqual(["One.", "Two.", "Three."]);
    expect(requests[2]!.signal!.aborted).toBe(true);

    tts.pushText("Five. ");
    tts.flush();
    await tick();
    expect(requests).toHaveLength(3); // no retry loop, the rest of the reply is dropped

    sources()[0]!.end();
    expect(tts.isPlaying).toBe(false);

    tts.beginReply(); // a rate limit is per minute: the next reply may try again
    tts.pushText("Next reply. ");
    await tick();
    expect(requests).toHaveLength(4);
    expect(requests[3]!.text).toBe("Next reply.");
  });

  test("daily_limit_reached blocks speaking for the session until reset", async () => {
    const { tts, requests, errors } = setup();
    await tts.ensureContext();
    tts.beginReply();
    tts.pushText("One. ");
    await tick();
    requests[0]!.respond(json({ error: "daily_limit_reached", message: "Daily limit reached" }, 429, { "Retry-After": "3600" }));
    await tick();
    expect((errors[0] as BbffVoiceError).reason).toBe("daily_limit");
    expect(tts.isBlocked).toBe(true);

    tts.beginReply();
    tts.pushText("Another reply. ");
    tts.flush();
    await tick();
    expect(requests).toHaveLength(1); // not even tried
    expect(errors).toHaveLength(1);

    tts.reset();
    tts.beginReply();
    tts.pushText("After reset. ");
    await tick();
    expect(requests).toHaveLength(2);
  });

  test("voice_not_configured (503) stops speaking and blocks the session", async () => {
    const { tts, requests, errors } = setup();
    await tts.ensureContext();
    tts.beginReply();
    tts.pushText("Hello. ");
    await tick();
    requests[0]!.respond(json({ error: "voice_not_configured", message: "Voice not configured" }, 503));
    await tick();
    expect((errors[0] as BbffVoiceError).reason).toBe("not_configured");
    expect(tts.isBlocked).toBe(true);
    expect(tts.isPlaying).toBe(false);
  });

  test("an upstream error or a sound that cannot be decoded ends the reply with a generic error, not the text", async () => {
    const first = setup();
    await first.tts.ensureContext();
    first.tts.beginReply();
    first.tts.pushText("Secret words 4471. ");
    await tick();
    first.requests[0]!.respond(json({ error: "upstream_error", message: "Upstream error" }, 502));
    await tick();
    expect((first.errors[0] as BbffVoiceError).reason).toBe("unavailable");
    expect(first.tts.isBlocked).toBe(false);

    FakeAudioContext.decodeFails = true;
    const second = setup();
    await second.tts.ensureContext();
    second.tts.beginReply();
    second.tts.pushText("Secret words 4471. ");
    await tick();
    second.requests[0]!.respond(wav(1));
    await tick();
    expect(second.errors).toHaveLength(1);
    expect((second.errors[0] as BbffVoiceError).reason).toBe("unavailable");
    expect(JSON.stringify(second.errors[0])).not.toContain("4471");
    expect((second.errors[0] as Error).message).not.toContain("4471");
  });

  test("a network failure ends the reply with a network error", async () => {
    const { tts, requests, errors } = setup();
    await tts.ensureContext();
    tts.beginReply();
    tts.pushText("Hello. ");
    await tick();
    requests[0]!.fail(new TypeError("network down"));
    await tick();
    expect(errors).toHaveLength(1);
    expect((errors[0] as BbffVoiceError).kind).toBe("network");
    expect(tts.isPlaying).toBe(false);
  });
});
