import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { buildTimeline, chunkStoryboard, elevenLabsProvider, makeVoice, numberWords, readTimeline, speakable, splitLine, voiceChecks, wavSeconds, type VoiceProvider } from "../src/voice.ts";

function wav(seconds: number, fill = 1): Buffer {
  const rate = 24000;
  const data = Buffer.alloc(Math.round(seconds * rate) * 2, fill);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "latin1");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8, "latin1");
  h.write("fmt ", 12, "latin1");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "latin1");
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

test("narration is cut into short chunks at sentences and commas, never inside a number", () => {
  assert.deepEqual(splitLine("Frustrated, Sui sent a detached column of 305,000 men straight toward Pyongyang, the Goguryeo capital."), [
    "Frustrated, Sui sent a detached column of 305,000 men straight toward Pyongyang,",
    "the Goguryeo capital.",
  ]);
  assert.deepEqual(splitLine("305,000 men marched out. About 2,700 came back."), ["305,000 men marched out.", "About 2,700 came back."]);
  const chunks = chunkStoryboard([{ number: 1, narration: "One. Two." }, { number: 2, narration: "" }, { number: 3, narration: "Three." }]);
  assert.deepEqual(chunks.map((c) => [c.index, c.shot]), [[1, 1], [2, 1], [3, 3]]);
});

test("numbers and years are spelled out for the voice", () => {
  assert.equal(numberWords(1_130_000), "one million one hundred thirty thousand");
  assert.equal(speakable("In 612, about 305,000 men; 1597 and 605."), "In six twelve, about three hundred five thousand men; fifteen ninety-seven and six oh five.");
  assert.equal(speakable("~2,700"), "about two thousand seven hundred");
});

test("WAV length is read from the header; bad files are refused", () => {
  assert.equal(wavSeconds(wav(1.5)), 1.5);
  assert.throws(() => wavSeconds(Buffer.from("not audio at all, really not at all......")), /not a WAV/);
});

test("checks flag a chunk far too short or long for its text, and duplicate audio", () => {
  const base = { file: "f", start: 0 };
  const ok = [1, 2, 3, 4].map((i) => ({ ...base, index: i, shot: i, text: "A sentence of normal length here.", duration: 2, md5: `m${i}` }));
  assert.deepEqual(voiceChecks(ok), ["Voice OK."]);
  const bad = [...ok, { ...base, index: 5, shot: 5, text: "A sentence of normal length here.", duration: 0.5, md5: "m1" }];
  const checks = voiceChecks(bad).join(" ");
  assert.match(checks, /Chunk 5 is too short/);
  assert.match(checks, /Chunk 5 is the same audio as chunk 1/);
});

test("the timeline gives each shot the time its voice needs and warns when the video is 60 s or less", () => {
  const chunks = [
    { index: 1, shot: 1, text: "a", file: "c1", duration: 2, md5: "1" },
    { index: 2, shot: 1, text: "b", file: "c2", duration: 1, md5: "2" },
    { index: 3, shot: 3, text: "c", file: "c3", duration: 3, md5: "3" },
  ];
  const t = buildTimeline("ba-x", "test", chunks, [1, 2, 3], new Date("2026-12-01T00:00:00Z"));
  assert.deepEqual(t.chunks.map((c) => c.start), [0, 2.25, 5.85]);
  assert.deepEqual(t.shots[0], { number: 1, start: 0, end: 3.85 });
  assert.deepEqual(t.shots[1], { number: 2, start: 3.85, end: 5.85 });
  assert.equal(t.totalSeconds, 9.45);
  assert.match(t.checks.join(" "), /TikTok needs more than 60 s/);
});

test("makeVoice writes chunk files and the timeline; ElevenLabs stays locked", () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-"));
  try {
    const paths = { studio: join(dir, "studio"), voice: join(dir, "voice") };
    mkdirSync(paths.studio, { recursive: true });
    writeFileSync(join(paths.studio, "ba-x.json"), JSON.stringify({ shots: [{ number: 1, narration: "In 612, the army marched. It was huge." }, { number: 2, narration: "Then it fell back." }] }));
    let spoken: string[] = [];
    const fake: VoiceProvider = {
      name: "fake",
      credits: () => 0,
      make(items) {
        spoken = items.map((i) => i.text);
        items.forEach((it, k) => writeFileSync(it.file, wav(0.08 * it.text.length, k + 1)));
      },
    };
    const t = makeVoice(paths, "ba-x", fake, new Date("2026-12-01T00:00:00Z"));
    assert.deepEqual(spoken, ["In six twelve, the army marched.", "It was huge.", "Then it fell back."]);
    assert.equal(t.chunks.length, 3);
    assert.ok(existsSync(join(paths.voice, "ba-x", "chunk-001.wav")));
    assert.ok(!existsSync(join(paths.voice, "ba-x", "chunk-001.wav.part.wav")));
    assert.equal(readTimeline(paths, "ba-x")?.chunks[0]?.file, "chunk-001.wav");
    assert.equal(readTimeline(paths, "../x"), undefined);
    assert.throws(() => makeVoice(paths, "ba-x", elevenLabsProvider), /not connected yet/);
    assert.throws(() => makeVoice(paths, "ba-none", fake), /No storyboard/);
    void readFileSync;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
