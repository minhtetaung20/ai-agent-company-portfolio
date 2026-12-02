// Voice: turns a storyboard's narration into short spoken chunks, checks each chunk, and builds the timeline
// the draft cut uses (shot times and subtitle times come from the real audio, not from guesses).
// Playbook 3.1: speech is made per short chunk (a sentence, or up to ~70 characters split at commas), never
// a whole script at once; every chunk is checked for a wrong length and for duplicates.
//
// Providers:
//  - "windows": the voice built into Windows (free, local). For tests and drafts only.
//  - "elevenlabs": the real channel voice. Locked: it costs credits, so it runs only after the owner approves
//    it with a key and a credit ceiling (not connected yet).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { sayNames } from "./names.ts";

export type Chunk = { index: number; shot: number; text: string };
export type TimedChunk = Chunk & { file: string; start: number; duration: number; md5: string };
export type VoiceTimeline = {
  requestId: string;
  provider: string;
  createdAt: string;
  gap: number;
  chunks: TimedChunk[];
  shots: { number: number; start: number; end: number }[];
  totalSeconds: number;
  checks: string[];
  creditsUsed: number;
};

export class VoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceError";
  }
}

const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
export const MAX_CHUNK = 70;
export const GAP = 0.25; // pause between chunks
export const SHOT_TAIL = 0.35; // extra pause at the end of each shot

// Splits one narration line into chunks: whole sentences, and long sentences at commas.
export function splitLine(text: string, max = MAX_CHUNK): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean === "") return [];
  const sentences = clean.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [clean];
  const out: string[] = [];
  for (const sentence of sentences) {
    if (sentence.length <= max) {
      out.push(sentence);
      continue;
    }
    // split at commas, keeping pieces together while they fit; never cut inside a number like 1,130,000
    const parts = sentence.split(/,(?!\d{3}\b)\s*/);
    let current = "";
    for (let i = 0; i < parts.length; i += 1) {
      const piece = parts[i]! + (i < parts.length - 1 ? "," : "");
      const joined = current === "" ? piece : `${current} ${piece}`;
      if (current !== "" && joined.length > max) {
        out.push(current);
        current = piece;
      } else current = joined;
    }
    if (current !== "") out.push(current);
  }
  // a very short piece ("Frustrated,") is joined to the next one so it is not spoken on its own
  const merged: string[] = [];
  for (let i = 0; i < out.length; i += 1) {
    const piece = out[i]!;
    if (piece.length < 20 && /,$/.test(piece) && i + 1 < out.length) {
      out[i + 1] = `${piece} ${out[i + 1]}`;
      continue;
    }
    merged.push(piece);
  }
  return merged;
}

export function chunkStoryboard(shots: { number: number; narration: string }[]): Chunk[] {
  const chunks: Chunk[] = [];
  for (const shot of shots) for (const text of splitLine(shot.narration)) chunks.push({ index: chunks.length + 1, shot: shot.number, text });
  return chunks;
}

// The text sent to the voice: numbers are spelled out so "305,000" is read the same way every time.
const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function under1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const rest = r < 20 ? ONES[r]! : `${TENS[Math.floor(r / 10)]}${r % 10 ? `-${ONES[r % 10]}` : ""}`;
  return h > 0 ? `${ONES[h]} hundred${r ? ` ${rest}` : ""}` : rest;
}
export function numberWords(n: number): string {
  if (n === 0) return "zero";
  const parts: string[] = [];
  const scales: [number, string][] = [[1_000_000_000, "billion"], [1_000_000, "million"], [1000, "thousand"], [1, ""]];
  let left = n;
  for (const [size, name] of scales) {
    const q = Math.floor(left / size);
    if (q > 0) {
      parts.push(`${under1000(q)}${name ? ` ${name}` : ""}`);
      left %= size;
    }
  }
  return parts.join(" ");
}
// Years are read the usual way: 612 "six twelve", 1597 "fifteen ninety-seven", 605 "six oh five".
function yearWords(y: number): string {
  const rest = y % 100;
  if (rest === 0 || (y >= 2000 && y < 2010)) return numberWords(y);
  return `${under1000(Math.floor(y / 100))} ${rest < 10 ? `oh ${ONES[rest]}` : under1000(rest)}`;
}
export function speakable(text: string): string {
  return sayNames(text)
    .replace(/\b(\d{1,3}(?:,\d{3})+)\b/g, (m) => numberWords(Number(m.replace(/,/g, ""))))
    .replace(/\b(\d{3,4})\b/g, (m) => yearWords(Number(m)))
    .replace(/\b(\d{1,2})\b/g, (m) => numberWords(Number(m)))
    .replace(/~/g, "about ");
}

// Seconds of audio in a PCM WAV file, read from its header.
export function wavSeconds(bytes: Buffer): number {
  if (bytes.length < 44 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WAVE") throw new VoiceError("not a WAV file");
  let pos = 12;
  let byteRate = 0;
  while (pos + 8 <= bytes.length) {
    const id = bytes.toString("latin1", pos, pos + 4);
    const size = bytes.readUInt32LE(pos + 4);
    if (id === "fmt ") byteRate = bytes.readUInt32LE(pos + 16);
    if (id === "data") {
      if (byteRate === 0) throw new VoiceError("WAV has no format");
      return Math.min(size, bytes.length - pos - 8) / byteRate;
    }
    pos += 8 + size + (size % 2);
  }
  throw new VoiceError("WAV has no audio data");
}

export type VoiceProvider = { name: string; credits: (chunks: Chunk[]) => number; make: (chunks: { text: string; file: string }[]) => void };

// The free Windows voice, run through PowerShell (scripts/tts-windows.ps1). Windows only.
export function windowsProvider(scriptPath = fileURLToPath(new URL("../../scripts/tts-windows.ps1", import.meta.url))): VoiceProvider {
  return {
    name: "windows",
    credits: () => 0,
    make(items) {
      if (process.platform !== "win32") throw new VoiceError("The Windows voice only runs on Windows.");
      const list = join(dirname(items[0]!.file), "chunks-in.json");
      writeFileSync(list, JSON.stringify(items), "utf8");
      const run = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-List", list], { encoding: "utf8", timeout: 10 * 60 * 1000 });
      if (run.status !== 0) throw new VoiceError(`The Windows voice failed: ${(run.stderr || run.stdout || "").slice(0, 300)}`);
    },
  };
}

// The real channel voice: locked until the owner connects it and approves a credit ceiling.
export const elevenLabsProvider: VoiceProvider = {
  name: "elevenlabs",
  credits: (chunks) => chunks.reduce((n, c) => n + speakable(c.text).length, 0),
  make() {
    throw new VoiceError("ElevenLabs is not connected yet. It needs the owner's key and approval of the credit cost first.");
  },
};

// Playbook 3.1 step 3: flag chunks whose length is far from normal for their text, and duplicates.
export function voiceChecks(chunks: TimedChunk[]): string[] {
  const checks: string[] = [];
  const rates = chunks.map((c) => c.duration / Math.max(1, speakable(c.text).length)).sort((a, b) => a - b);
  const median = rates[Math.floor(rates.length / 2)] ?? 0;
  for (const c of chunks) {
    const ratio = c.duration / Math.max(1, speakable(c.text).length) / (median || 1);
    if (ratio < 0.6) checks.push(`Chunk ${c.index} is too short for its text (${c.duration.toFixed(2)} s): words may be missing.`);
    if (ratio > 1.35) checks.push(`Chunk ${c.index} is too long for its text (${c.duration.toFixed(2)} s): it may repeat or have silence.`);
  }
  const seen = new Map<string, number>();
  for (const c of chunks) {
    const earlier = seen.get(c.md5);
    if (earlier !== undefined) checks.push(`Chunk ${c.index} is the same audio as chunk ${earlier}: a stale or repeated file.`);
    else seen.set(c.md5, c.index);
  }
  return checks.length === 0 ? ["Voice OK."] : checks;
}

// Places the chunks one after another and gives each shot the time its own voice needs.
export function buildTimeline(requestId: string, provider: string, chunks: (Chunk & { file: string; duration: number; md5: string })[], shotNumbers: number[], now: Date, credits = 0): VoiceTimeline {
  const timed: TimedChunk[] = [];
  const shots: { number: number; start: number; end: number }[] = [];
  let t = 0;
  for (const number of shotNumbers) {
    const start = t;
    const own = chunks.filter((c) => c.shot === number);
    for (const c of own) {
      timed.push({ ...c, start: Math.round(t * 1000) / 1000 });
      t += c.duration + GAP;
    }
    t += own.length === 0 ? 2 : SHOT_TAIL; // a shot without narration still gets two seconds
    shots.push({ number, start: Math.round(start * 1000) / 1000, end: Math.round(t * 1000) / 1000 });
  }
  const total = Math.round(t * 1000) / 1000;
  const checks = voiceChecks(timed);
  if (total <= 60) checks.push(`The voice runs ${total.toFixed(1)} s: TikTok needs more than 60 s.`);
  if (total > 900) checks.push(`The voice runs ${(total / 60).toFixed(1)} minutes: longer than a 12-minute video.`);
  return { requestId, provider, createdAt: now.toISOString(), gap: GAP, chunks: timed, shots, totalSeconds: total, checks, creditsUsed: credits };
}

export type VoicePaths = { studio: string; voice: string };
export function voicePaths(eventLog: string): VoicePaths {
  const content = join(dirname(eventLog), "..", "..", "content", "battle-atlas");
  return { studio: join(content, "studio"), voice: join(content, "voice") };
}

export function readTimeline(paths: VoicePaths, id: string): VoiceTimeline | undefined {
  if (!ID.test(id)) return undefined;
  const file = join(paths.voice, id, "timeline.json");
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as VoiceTimeline;
  } catch {
    return undefined;
  }
}

// Makes the voice for one storyboard and writes content/battle-atlas/voice/<id>/ (chunk WAVs + timeline.json).
export function makeVoice(paths: VoicePaths, id: string, provider: VoiceProvider, now = new Date()): VoiceTimeline {
  if (!ID.test(id)) throw new VoiceError("Bad id.");
  const boardFile = join(paths.studio, `${id}.json`);
  if (!existsSync(boardFile)) throw new VoiceError("No storyboard for that video.");
  const board = JSON.parse(readFileSync(boardFile, "utf8")) as { shots: { number: number; narration: string }[] };
  const chunks = chunkStoryboard(board.shots);
  if (chunks.length === 0) throw new VoiceError("The storyboard has no narration.");
  const dir = join(paths.voice, id);
  mkdirSync(dir, { recursive: true });
  const items = chunks.map((c) => ({ text: speakable(c.text), file: join(dir, `chunk-${String(c.index).padStart(3, "0")}.wav`) }));
  // new files only: write to .part names, so a stale file from an earlier run is never mistaken for new audio
  const parts = items.map((it) => ({ text: it.text, file: `${it.file}.part.wav` }));
  provider.make(parts);
  const done = chunks.map((c, i) => {
    const part = parts[i]!.file;
    if (!existsSync(part)) throw new VoiceError(`Chunk ${c.index} was not made.`);
    const bytes = readFileSync(part);
    const duration = wavSeconds(bytes);
    renameSync(part, items[i]!.file);
    return { ...c, file: items[i]!.file.slice(dir.length + 1), duration: Math.round(duration * 1000) / 1000, md5: createHash("md5").update(bytes).digest("hex") };
  });
  const timeline = buildTimeline(id, provider.name, done, board.shots.map((s) => s.number), now, provider.credits(chunks));
  writeFileSync(join(dir, "timeline.json"), `${JSON.stringify(timeline, null, 2)}\n`, "utf8");
  return timeline;
}

// A clip cut from a long video (D-074): only its hook line is spoken new; the long video's own chunks for
// the clip's lines are copied, so the clip sounds exactly like the long video and costs almost nothing.
export function makeClipVoice(paths: VoicePaths, id: string, provider: VoiceProvider, now = new Date()): VoiceTimeline {
  if (!ID.test(id)) throw new VoiceError("Bad id.");
  const boardFile = join(paths.studio, `${id}.json`);
  if (!existsSync(boardFile)) throw new VoiceError("No storyboard for that clip.");
  const board = JSON.parse(readFileSync(boardFile, "utf8")) as { parent?: string; shots: { number: number; narration: string; sourceShot?: number }[] };
  if (board.parent === undefined || !ID.test(board.parent)) throw new VoiceError("That storyboard is not a clip.");
  const parent = readTimeline(paths, board.parent);
  if (parent === undefined) throw new VoiceError("The long video has no voice yet.");
  if (parent.provider !== provider.name) throw new VoiceError(`The long video's voice is ${parent.provider}; the clip must use the same voice.`);
  const dir = join(paths.voice, id);
  mkdirSync(dir, { recursive: true });
  const hook = board.shots[0];
  const hookChunks = hook === undefined ? [] : splitLine(hook.narration).map((text, i) => ({ index: i + 1, shot: hook.number, text }));
  const items = hookChunks.map((c) => ({ text: speakable(c.text), file: join(dir, `chunk-${String(c.index).padStart(3, "0")}.wav`) }));
  const parts = items.map((it) => ({ text: it.text, file: `${it.file}.part.wav` }));
  if (parts.length > 0) provider.make(parts);
  const done: (Chunk & { file: string; duration: number; md5: string })[] = hookChunks.map((c, i) => {
    const part = parts[i]!.file;
    if (!existsSync(part)) throw new VoiceError(`Hook chunk ${c.index} was not made.`);
    const bytes = readFileSync(part);
    renameSync(part, items[i]!.file);
    return { ...c, file: items[i]!.file.slice(dir.length + 1), duration: Math.round(wavSeconds(bytes) * 1000) / 1000, md5: createHash("md5").update(bytes).digest("hex") };
  });
  for (const shot of board.shots.slice(1)) {
    for (const pc of parent.chunks.filter((k) => k.shot === shot.sourceShot)) {
      const index = done.length + 1;
      const name = `chunk-${String(index).padStart(3, "0")}.wav`;
      const bytes = readFileSync(join(paths.voice, board.parent, pc.file));
      writeFileSync(join(dir, name), bytes);
      done.push({ index, shot: shot.number, text: pc.text, file: name, duration: pc.duration, md5: pc.md5 });
    }
  }
  const timeline = buildTimeline(id, provider.name, done, board.shots.map((s) => s.number), now, provider.credits(hookChunks));
  writeFileSync(join(dir, "timeline.json"), `${JSON.stringify(timeline, null, 2)}\n`, "utf8");
  return timeline;
}

// The daily run makes voices for long videos and shorts first, then for their clips.
export function voiceOrder(paths: VoicePaths): { id: string; clip: boolean }[] {
  if (!existsSync(paths.studio)) return [];
  const out: { id: string; clip: boolean }[] = [];
  for (const name of readdirSync(paths.studio).filter((n) => n.endsWith(".json"))) {
    const id = name.slice(0, -5);
    if (!ID.test(id) || readTimeline(paths, id) !== undefined) continue;
    let clip = false;
    try {
      clip = typeof (JSON.parse(readFileSync(join(paths.studio, name), "utf8")) as { parent?: unknown }).parent === "string";
    } catch {
      continue;
    }
    out.push({ id, clip });
  }
  return out.sort((a, b) => Number(a.clip) - Number(b.clip) || a.id.localeCompare(b.id));
}

const COMPANY = fileURLToPath(new URL("..", import.meta.url));

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, id, providerName = "windows"] = process.argv.slice(2);
  if (cmd === "make-missing") {
    // every storyboard without a voice yet (the daily run)
    const paths = voicePaths(join(COMPANY, "data", "events.jsonl"));
    const name = id ?? "windows";
    const ids = voiceOrder(paths);
    if (ids.length === 0) process.stdout.write("voice: nothing new\n");
    for (const { id: one, clip } of ids) {
      try {
        const provider = name === "windows" ? windowsProvider() : elevenLabsProvider;
        const t = clip ? makeClipVoice(paths, one, provider) : makeVoice(paths, one, provider);
        process.stdout.write(`voice ${one}: ${t.chunks.length} chunks, ${t.totalSeconds.toFixed(1)} s, ${t.provider}. ${t.checks.join(" ")}\n`);
      } catch (error) {
        process.stdout.write(`voice ${one}: not made, ${error instanceof Error ? error.message : "failed"}\n`);
      }
    }
  } else if (cmd !== "make" || id === undefined) {
    process.stderr.write("usage: voice.ts make <storyboard-id> [windows] | make-missing [windows]\n");
    process.exitCode = 1;
  } else {
    try {
      const provider = providerName === "windows" ? windowsProvider() : providerName === "elevenlabs" ? elevenLabsProvider : undefined;
      if (provider === undefined) throw new VoiceError("Unknown voice.");
      const t = makeVoice(voicePaths(join(COMPANY, "data", "events.jsonl")), id, provider);
      process.stdout.write(`${id}: ${t.chunks.length} chunks, ${t.totalSeconds.toFixed(1)} s, ${t.provider}, ${t.creditsUsed} credits\n${t.checks.join("\n")}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : "failed"}\n`);
      process.exitCode = 1;
    }
  }
}
