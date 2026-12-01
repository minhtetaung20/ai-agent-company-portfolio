// Reads the generated narration word timings and derives the scene timeline for
// the ChatbotVsAgentStory composition. Each scene lasts at least its storyboard
// length and at least long enough for its narration segment; leftover time is
// given to the ending so the final line can be read.
//
// Usage: node scripts/build-story-timing.mjs
// Input:  public/audio/narration-words.json
// Output: src/story/generated/narration.ts, narration/script.md

import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FPS = 30;
const TARGET_SECONDS = 80;
const LEAD_IN_SECONDS = 0.45; // narration starts a beat after each scene begins
const TAIL_SECONDS = 0.5; // minimum silence before the next scene

// PowerShell writes a UTF-8 BOM; strip it before parsing.
const data = JSON.parse(
  readFileSync(join(root, "public", "audio", "narration-words.json"), "utf8").replace(/^\uFEFF/, ""),
);

// Trim the synthesizer's trailing silence so scenes do not wait on dead air.
const KEEP_TAIL_MS = 180;
const trimTrailingSilence = (relativePath) => {
  const filePath = join(root, "public", relativePath);
  const wav = readFileSync(filePath);
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error(`${relativePath} is not a RIFF/WAVE file`);
  }
  // Walk the chunk list: System.Speech writes an 18-byte "fmt " chunk, so the
  // data chunk is not at the canonical offset 44.
  let pos = 12;
  let fmt = null;
  let dataStart = -1;
  let dataLength = 0;
  while (pos + 8 <= wav.length) {
    const id = wav.toString("ascii", pos, pos + 4);
    const size = wav.readUInt32LE(pos + 4);
    if (id === "fmt ") {
      fmt = {
        format: wav.readUInt16LE(pos + 8),
        channels: wav.readUInt16LE(pos + 10),
        sampleRate: wav.readUInt32LE(pos + 12),
        bitsPerSample: wav.readUInt16LE(pos + 22),
      };
    } else if (id === "data") {
      dataStart = pos + 8;
      dataLength = Math.min(size, wav.length - dataStart);
      break;
    }
    pos += 8 + size + (size % 2);
  }
  if (!fmt || dataStart < 0) {
    throw new Error(`${relativePath}: could not locate fmt/data chunks`);
  }
  if (fmt.format !== 1 || fmt.bitsPerSample !== 16) {
    throw new Error(`${relativePath}: expected 16-bit PCM`);
  }
  const {channels, sampleRate, bitsPerSample} = fmt;
  const bytesPerFrame = (bitsPerSample / 8) * channels;
  const frameCount = Math.floor(dataLength / bytesPerFrame);
  let lastLoud = 0;
  for (let i = 0; i < frameCount; i++) {
    const sample = wav.readInt16LE(dataStart + i * bytesPerFrame);
    if (Math.abs(sample) > 400) {
      lastLoud = i;
    }
  }
  const keepFrames = Math.min(frameCount, lastLoud + Math.round((KEEP_TAIL_MS / 1000) * sampleRate));
  const dataBytes = keepFrames * bytesPerFrame;
  // Re-emit a canonical 44-byte-header PCM WAV so every decoder is happy.
  const out = Buffer.alloc(44 + dataBytes);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * bytesPerFrame, 28);
  out.writeUInt16LE(bytesPerFrame, 32);
  out.writeUInt16LE(bitsPerSample, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(dataBytes, 40);
  wav.copy(out, 44, dataStart, dataStart + dataBytes);
  writeFileSync(filePath, out);
  return (keepFrames / sampleRate) * 1000;
};

// System.Speech reports SpeakProgress AudioPosition on a 16 kHz time base while
// the WAV it writes is 22.05 kHz. Measured speech onsets confirm this ratio.
const AUDIO_POSITION_SCALE = 16000 / 22050;

for (const segment of data.segments) {
  segment.durationMs = trimTrailingSilence(segment.file);
  for (const word of segment.words) {
    word.startMs *= AUDIO_POSITION_SCALE;
  }
}

const scenes = [];
let cursor = 0;
for (const segment of data.segments) {
  const narrationSeconds = segment.durationMs / 1000;
  const needed = LEAD_IN_SECONDS + narrationSeconds + TAIL_SECONDS;
  const durationSeconds = Math.max(segment.nominalSeconds, needed);
  const durationInFrames = Math.round(durationSeconds * FPS);
  scenes.push({
    id: segment.id,
    scene: segment.scene,
    from: cursor,
    durationInFrames,
    narrationFrom: cursor + Math.round(LEAD_IN_SECONDS * FPS),
    narrationDurationInFrames: Math.ceil(narrationSeconds * FPS),
    file: segment.file,
    text: segment.text,
    words: segment.words.map((w) => ({
      text: w.text,
      startFrame: Math.round((w.startMs / 1000) * FPS),
    })),
  });
  cursor += durationInFrames;
}

const targetFrames = TARGET_SECONDS * FPS;
if (cursor < targetFrames) {
  const extra = targetFrames - cursor;
  scenes[scenes.length - 1].durationInFrames += extra;
  cursor = targetFrames;
}

const totalFrames = cursor;

const ts = `// Generated by scripts/build-story-timing.mjs — do not edit by hand.
// Source: public/audio/narration-words.json (voice: ${data.voice}, rate ${data.rate}).

export type NarrationWord = {
  readonly text: string;
  /** Frame offset relative to the start of the narration clip. */
  readonly startFrame: number;
};

export type StoryScene = {
  readonly id: string;
  readonly scene: string;
  /** First frame of the scene within the composition. */
  readonly from: number;
  readonly durationInFrames: number;
  /** First frame of the narration clip within the composition. */
  readonly narrationFrom: number;
  readonly narrationDurationInFrames: number;
  /** Path for staticFile(). */
  readonly file: string;
  readonly text: string;
  readonly words: readonly NarrationWord[];
};

export const STORY_FPS = ${FPS};
export const STORY_DURATION_IN_FRAMES = ${totalFrames};

export const STORY_SCENES: readonly StoryScene[] = ${JSON.stringify(scenes, null, 2)};
`;

mkdirSync(join(root, "src", "story", "generated"), {recursive: true});
writeFileSync(join(root, "src", "story", "generated", "narration.ts"), ts);

const totalWords = data.segments.reduce((sum, s) => sum + s.words.length, 0);
const md = `# ChatbotVsAgentStory — narration script

Voice: ${data.voice} (Windows System.Speech, local, offline). Rate ${data.rate}.
Word count: ${totalWords}. Total video: ${(totalFrames / FPS).toFixed(2)} s.

${scenes
  .map(
    (s) =>
      `## ${s.scene} (${(s.from / FPS).toFixed(1)}s – ${((s.from + s.durationInFrames) / FPS).toFixed(1)}s)\n\nNarration starts at ${(s.narrationFrom / FPS).toFixed(2)}s, runs ${(s.narrationDurationInFrames / FPS).toFixed(2)}s.\n\n> ${s.text}\n`,
  )
  .join("\n")}
`;
mkdirSync(join(root, "narration"), {recursive: true});
writeFileSync(join(root, "narration", "script.md"), md);

console.log(`Scenes: ${scenes.length}, total ${totalFrames} frames (${(totalFrames / FPS).toFixed(2)}s)`);
for (const s of scenes) {
  console.log(
    `${s.id.padEnd(13)} from ${String(s.from).padStart(5)}  dur ${String(s.durationInFrames).padStart(4)}  narration ${(s.narrationDurationInFrames / FPS).toFixed(2)}s`,
  );
}
