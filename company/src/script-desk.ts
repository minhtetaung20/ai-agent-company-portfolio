import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { readJsonLines } from "./jsonl.ts";
import { learnFromChecks, lessonsPrompt } from "./lessons.ts";
import { namesPrompt } from "./names.ts";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  ANTHROPIC_MODEL,
  TEXT_RUN_KEY,
  TextBudgetError,
  TextRejectedError,
  TextTruncatedError,
  platformTransport,
  requestClaudeMessage,
  type AnthropicTransport,
} from "./anthropic-text.ts";
import { moneyFromMicros, parseMicros, promptTokens, reservedMicros } from "./text-run.ts";

// The script desk writes a short-video script package for a running channel: a fact sheet, the English
// narration, a shot plan, and the Burmese narration for Facebook. Each owner request runs once, inside the
// owner's money ceiling. It only writes text files; it never generates media, posts, or uploads.

export const SCRIPT_ROLES = ["historian", "scriptwriter", "shot_planner", "clip_editor", "translator"] as const;
export type ScriptRole = (typeof SCRIPT_ROLES)[number];

// Formats (playbook 2.1 and 3.1, D-074): "short" is one 61-180 s vertical video; "long" is the weekly
// 8-12 minute YouTube video (16:9, chapters) that the clips for TikTok and Shorts are cut from.
export type ScriptFormat = "short" | "long";
export const LONG_SECONDS = { min: 480, max: 720 } as const;

// The roles a request runs, in order. The clip editor only works on long videos.
export function rolesFor(request: { format?: ScriptFormat }): ScriptRole[] {
  return SCRIPT_ROLES.filter((role) => role !== "clip_editor" || request.format === "long");
}

// Caps are well above the word limits: the first live test cut the 320-word fact sheet off at 900 tokens.
// The ceiling check is per call, so higher caps only reserve more room; the bill is what the reply used.
export const SCRIPT_ROLE_TOKENS: Record<ScriptRole, number> = {
  historian: 1600,
  scriptwriter: 1600,
  shot_planner: 2600,
  clip_editor: 1500,
  translator: 4000,
};

// A long video has about seven times the words of a short one, and the Burmese translation uses far more
// tokens per word than English.
export const LONG_ROLE_TOKENS: Record<ScriptRole, number> = {
  historian: 3200,
  scriptwriter: 4500,
  shot_planner: 9000,
  clip_editor: 1500,
  translator: 14000,
};

export function roleTokens(request: { format?: ScriptFormat }, role: ScriptRole): number {
  return (request.format === "long" ? LONG_ROLE_TOKENS : SCRIPT_ROLE_TOKENS)[role];
}

// The highest ceiling one request may carry. A larger spend needs a code change the owner sees.
// A long script reserves about 0.35 USD and usually uses about 0.20 USD (Sonnet prices, D-074).
export const SCRIPT_MAX_USD = "0.50";
export const LONG_SCRIPT_MAX_USD = "1.00";

const ROLE_TITLES: Record<ScriptRole, string> = {
  historian: "Fact sheet",
  scriptwriter: "English narration",
  shot_planner: "Shot plan",
  clip_editor: "Clip plan",
  translator: "Burmese narration",
};

export const CHANNEL_STYLES: Record<string, { name: string; style: string }> = {
  "battle-atlas": {
    name: "Battle Atlas",
    style: [
      "Battle Atlas is a history channel about battles, politics and war strategy, told with maps.",
      "Every video opens on a realistic satellite-style globe that shows where it happened with modern country names, the two sides in different colours, then zooms down to the region.",
      "Maps are simple paper and ink style (ink-wash for East Asian history). Arrows show army movements, where armies met, and how many troops each side had.",
      "Generals appear as portrait cards; a name card never covers a face.",
      "In parallax scenes only the camera moves; buildings, fortresses and mountains never slide on their own. Characters may move.",
      "Cinematic clips match the culture of the time and place (for example Korean-style Goguryeo fortresses, not European castles). Map edges never show.",
      "TikTok and YouTube Shorts are in English with an English narrator and English subtitles; Facebook uses Burmese voice and Burmese subtitles.",
      "Short videos must be longer than 60 seconds. The first two seconds must hook: a number, a contrast or a question, with motion on screen.",
    ].join(" "),
  },
};

export type ScriptRequest = {
  requestId: string;
  channelKey: string;
  topic: string;
  facts: string;
  targetSeconds: number;
  maxUsd: string;
  approvedBy: "owner";
  test: boolean;
  format?: ScriptFormat; // missing means short
};

export type ScriptLogRecord =
  | { recordType: "script_role"; requestId: string; role: ScriptRole; time: string; mode: "mock" | "live"; text: string; inputTokens: number; outputTokens: number; costMicros: string }
  | { recordType: "script_charge"; requestId: string; role: ScriptRole; time: string; mode: "mock" | "live"; inputTokens: number; outputTokens: number; costMicros: string; reason: string }
  | { recordType: "script_stopped"; requestId: string; role: ScriptRole; time: string; reason: string }
  | { recordType: "script_done"; requestId: string; time: string; mode: "mock" | "live"; outputFile: string; costMicros: string };

export class ScriptDeskError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScriptDeskError";
  }
}

const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const MONEY = /^\d{1,2}\.\d{2}$/;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

export function validateScriptRequest(value: unknown): ScriptRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ScriptDeskError("request must be an object");
  const record = value as Record<string, unknown>;
  const keys = ["requestId", "channelKey", "topic", "facts", "targetSeconds", "maxUsd", "approvedBy", "test"];
  for (const key of Object.keys(record)) if (!keys.includes(key) && key !== "format") throw new ScriptDeskError(`${key}: is not a known field`);
  for (const key of keys) if (!(key in record)) throw new ScriptDeskError(`${key}: is missing`);
  if (record.format !== undefined && record.format !== "short" && record.format !== "long") throw new ScriptDeskError("format: must be short or long");
  const long = record.format === "long";
  if (typeof record.requestId !== "string" || !ID.test(record.requestId)) throw new ScriptDeskError("requestId: must be a short lowercase id");
  if (typeof record.channelKey !== "string" || CHANNEL_STYLES[record.channelKey] === undefined) throw new ScriptDeskError("channelKey: no script style for this channel");
  if (typeof record.topic !== "string" || record.topic.trim().length === 0 || record.topic.length > 300 || CONTROL.test(record.topic)) throw new ScriptDeskError("topic: must be 1 to 300 characters");
  if (typeof record.facts !== "string" || record.facts.length > 3000 || CONTROL.test(record.facts)) throw new ScriptDeskError("facts: must be at most 3000 characters");
  if (long) {
    if (typeof record.targetSeconds !== "number" || !Number.isInteger(record.targetSeconds) || record.targetSeconds < LONG_SECONDS.min || record.targetSeconds > LONG_SECONDS.max) {
      throw new ScriptDeskError(`targetSeconds: a long video runs ${LONG_SECONDS.min} to ${LONG_SECONDS.max} seconds (8 to 12 minutes)`);
    }
  } else if (typeof record.targetSeconds !== "number" || !Number.isInteger(record.targetSeconds) || record.targetSeconds < 61 || record.targetSeconds > 180) {
    throw new ScriptDeskError("targetSeconds: must be a whole number from 61 to 180 (short videos are longer than 60 seconds)");
  }
  const cap = long ? LONG_SCRIPT_MAX_USD : SCRIPT_MAX_USD;
  if (typeof record.maxUsd !== "string" || !MONEY.test(record.maxUsd) || parseMicros(record.maxUsd) <= 0n || parseMicros(record.maxUsd) > parseMicros(cap)) {
    throw new ScriptDeskError(`maxUsd: must be like 0.10, above 0 and at most ${cap}`);
  }
  if (record.approvedBy !== "owner") throw new ScriptDeskError("approvedBy: must be owner");
  if (typeof record.test !== "boolean") throw new ScriptDeskError("test: must be true or false");
  return {
    requestId: record.requestId,
    channelKey: record.channelKey,
    topic: record.topic.trim(),
    facts: record.facts.trim(),
    targetSeconds: record.targetSeconds,
    maxUsd: record.maxUsd,
    approvedBy: "owner",
    test: record.test,
    ...(long ? { format: "long" as const } : {}),
  };
}

// ---- Prompts ----

const SYSTEM = "You write short history videos for a faceless map-animation channel. Follow the format exactly. Plain text only: no markdown tables, no bold, no emoji. Never invent numbers, names or events; when sources disagree, say so plainly.";

function narrationWords(seconds: number): { min: number; max: number } {
  // About 2.4 spoken English words per second for calm documentary narration.
  return { min: Math.round(seconds * 2.2), max: Math.round(seconds * 2.6) };
}

export function scriptPrompt(request: ScriptRequest, role: ScriptRole, earlier: ReadonlyMap<ScriptRole, string>, lessons = ""): string {
  const channel = CHANNEL_STYLES[request.channelKey]!;
  const words = narrationWords(request.targetSeconds);
  const section = (name: ScriptRole): string => earlier.get(name) ?? "(missing)";
  const head = [
    `Channel: ${channel.name}`,
    `Channel style: ${channel.style}`,
    `Topic: ${request.topic}`,
    `Owner notes: ${request.facts.length === 0 ? "(none)" : request.facts}`,
    `Target length: ${request.targetSeconds} seconds.`,
    ...(lessons === "" ? [] : [lessons]),
  ];
  if (request.format === "long") return longPrompt(request, role, earlier, head);
  if (role === "historian") {
    return [...head,
      "Task: write the fact sheet the script will rely on. At most 320 words.",
      "Headings, in this order, each on its own line ending with a colon: Who:, When and where:, Forces:, What happened:, Why it matters:, Uncertain points:, Sources:.",
      "Under Sources: name 2 to 4 real primary or scholarly sources on one line, separated by semicolons (for example a chronicle and a modern history). Never invent a source.",
      "Under What happened: give 5 to 7 numbered beats, one sentence each.",
      "Under Forces: give troop numbers only when commonly cited, and mark each as traditional or disputed.",
    ].join("\n");
  }
  if (role === "scriptwriter") {
    return [...head,
      `Fact sheet:\n${section("historian")}`,
      `Task: write the English narration. The narration lines together are ${words.min} to ${words.max} words so it runs about ${request.targetSeconds} seconds. This limit is strict: count the words before you answer, and cut detail rather than go over ${words.max}.`,
      "Use only facts from the fact sheet.",
      "Headings, in this order: Title:, Hook:, Narration:, Caption:, Hashtags:.",
      "Hook: one line of at most 12 words with a number, a contrast or a question; it is also line 1 of the narration.",
      `Narration: numbered lines, one short sentence each, ${Math.max(8, Math.round(request.targetSeconds / 6))} to ${Math.round(request.targetSeconds / 5)} lines. The last line pays off the hook. Mention a doubt about a fact once, not on every line.`,
      "Caption: one sentence. Hashtags: 5 hashtags on one line.",
    ].join("\n");
  }
  if (role === "shot_planner") {
    return [...head,
      `English narration:\n${section("scriptwriter")}`,
      `Task: plan one shot per narration line, in order, so the edit can be made from it. There are ${narrationLineCount(section("scriptwriter"))} narration lines: write exactly that many shots.`,
      "Write each shot on one line: Shot N | start-end seconds | type | on screen | image or video prompt.",
      "Type is one of: globe, map zoom, map arrows, portrait card, cinematic clip, paper-cutout animation.",
      "Shot 1 runs from 0 to at most 3 seconds: the globe opening with motion in the first second and the hook number on screen. Shots 2 and 3 are also short (3 to 4 seconds each) so the first 10 seconds change picture at least three times.",
      `Times are whole seconds, each shot starts where the previous one ended, and the last shot ends at ${request.targetSeconds} seconds.`,
      "Follow every channel style rule.",
      "Prompts are in English, at most 35 words, and name the era, the place and the culture so costumes and buildings are right.",
    ].join("\n");
  }
  return [...head,
    `English narration:\n${section("scriptwriter")}`,
    "Task: translate the narration into natural spoken Burmese for a Burmese voice-over on Facebook.",
    "Headings, in this order: Title:, Narration:, Caption:.",
    "Keep the same numbered lines as the English narration, one Burmese line for each. Keep numbers and years as digits. Write names the way Burmese history books usually write them; when unsure, keep the English name.",
    namesPrompt() || `Use these Burmese words: ${BURMESE_TERMS}.`,
  ].join("\n");
}

// The weekly long video (playbook 3.1): chapters, a stronger research sheet, and a clip plan for the week's
// TikTok and Shorts clips (playbook 2.1: one long video gives 5 to 7 clips, posted in story order).
export const LONG_SYSTEM_NOTE = "This is an 8 to 12 minute YouTube documentary in 16:9, told in chapters. It must have a real narrative arc (setup, rising conflict, turning point, outcome, meaning), clear stakes for each side, and the strategy explained, so it is never generic or template-like.";

function longPrompt(request: ScriptRequest, role: ScriptRole, earlier: ReadonlyMap<ScriptRole, string>, head: string[]): string {
  const words = narrationWords(request.targetSeconds);
  const section = (name: ScriptRole): string => earlier.get(name) ?? "(missing)";
  const top = [...head, LONG_SYSTEM_NOTE];
  if (role === "historian") {
    return [...top,
      "Task: write the research sheet the long script will rely on. At most 700 words.",
      "Headings, in this order, each on its own line ending with a colon: Who:, When and where:, Background:, Forces:, Commanders:, What happened:, Turning point:, Aftermath:, Why it matters:, Uncertain points:, Sources:.",
      "Under What happened: give 10 to 16 numbered beats, one sentence each, in time order.",
      "Under Commanders: one line per leader with their role and one fact about how they fought.",
      "Under Forces: give troop numbers only when commonly cited, and mark each as traditional or disputed.",
      "Under Sources: name 3 to 6 real primary or scholarly sources on one line, separated by semicolons. Never invent a source.",
    ].join("\n");
  }
  if (role === "scriptwriter") {
    return [...top,
      `Research sheet:\n${section("historian")}`,
      `Task: write the English narration. The narration lines together are ${words.min} to ${words.max} words so it runs about ${Math.round(request.targetSeconds / 60)} minutes. Count before you answer.`,
      "Use only facts from the research sheet.",
      "Headings, in this order: Title:, Thumbnail:, Hook:, Chapters:, Narration:, Description:, Caption:, Hashtags:.",
      "Thumbnail: 2 to 5 words for the thumbnail picture, a striking number or contrast that matches the title (for example 'ONE FORTRESS VS AN EMPIRE').",
      "Title: at most 70 characters, specific (a place, a number or a name), no clickbait that the video does not pay off.",
      "Hook: the first 2 narration lines; a number, a contrast or a question, then the stakes.",
      "Chapters: 5 to 7 lines like 'Chapter 2: The Trap at Salsu | starts at line 18', in order; chapter 1 starts at line 1.",
      `Narration: numbered lines, one short sentence each (at most 22 words), ${Math.round(request.targetSeconds / 5.5)} to ${Math.round(request.targetSeconds / 4.5)} lines, numbered continuously across chapters. End with what it means and one question for the viewer.`,
      "Description: 2 to 4 sentences for YouTube that say what the viewer will learn (the chapter times and the sources are added by the software).",
      "Caption: one sentence. Hashtags: 5 hashtags on one line.",
    ].join("\n");
  }
  if (role === "shot_planner") {
    return [...top,
      `English narration:\n${section("scriptwriter")}`,
      `Task: plan one shot per narration line, in order, for a 16:9 video. There are ${narrationLineCount(section("scriptwriter"))} narration lines, so write exactly that many shots, Shot 1 to Shot ${narrationLineCount(section("scriptwriter"))}, one for each line; do not merge lines.`,
      "Write each shot on one line: Shot N | start-end seconds | type | on screen | image or video prompt.",
      "Type is one of: globe, map zoom, map arrows, portrait card, cinematic clip, paper-cutout animation, chapter card.",
      "Shot 1 is the globe opening. Each chapter starts with a chapter card shot. Do not use the same shot type more than three times in a row; mix maps, portraits and cinematic shots so the picture keeps changing.",
      `Times are whole seconds, each shot starts where the previous one ended, and the last shot ends at ${request.targetSeconds} seconds.`,
      "Follow every channel style rule. Prompts are in English, at most 35 words, and name the era, the place and the culture.",
    ].join("\n");
  }
  if (role === "clip_editor") {
    return [...top,
      `English narration:\n${section("scriptwriter")}`,
      "Task: choose 5 to 7 clips for TikTok and YouTube Shorts, cut from this narration, in story order.",
      "Each clip is a run of consecutive narration lines that tells one complete small story on its own (setup, tension, payoff) and runs 65 to 90 seconds (about 155 to 215 words). Clips do not overlap.",
      "Write each clip on one line: Clip N | lines A-B | hook | title | caption.",
      "Hook: at most 12 words, spoken before line A so a new viewer understands the clip without the rest. Lead with the biggest concrete number of that part when there is one (an army size, a distance, a death toll as traditionally cited), else a sharp contrast or question: most Facebook viewers leave at second 5 (owner's report, Dec 4).",
      "The clips are posted as a numbered series in story order (Part 1/N, Part 2/N...): each clip ends on an open question that the next part answers.",
      "Title: at most 60 characters. Caption: one sentence, no links, no mention of YouTube or 'full video'.",
    ].join("\n");
  }
  return [...top,
    `English narration:\n${section("scriptwriter")}`,
    "Task: translate the title, the chapter names and the narration into natural spoken Burmese for a Burmese voice-over on Facebook.",
    "Headings, in this order: Title:, Chapters:, Narration:, Caption:.",
    "Keep the same numbered narration lines, one Burmese line for each. Keep numbers and years as digits. Write names the way Burmese history books usually write them; when unsure, keep the English name.",
    namesPrompt() || `Use these Burmese words: ${BURMESE_TERMS}.`,
  ].join("\n");
}

// Fixed Burmese terms, added after the first live test wrote a wrong word for "dynasty".
export const BURMESE_TERMS = "dynasty = မင်းဆက်; kingdom = နိုင်ငံ; emperor = ဧကရာဇ်; general = ဗိုလ်ချုပ်; army = တပ်မတော်; fortress = ခံတပ်; siege = ဝိုင်းရံတိုက်ခိုက်မှု; river = မြစ်; capital = မြို့တော်";

// Counts the words of the numbered narration lines in the scriptwriter's section.
// "Clip N | lines A-B | hook | title | caption"
export type ClipPlan = { number: number; fromLine: number; toLine: number; hook: string; title: string; caption: string };
const CLIP_LINE = /^\s*Clip\s+(\d+)\s*\|\s*lines?\s+(\d+)\s*[-–]\s*(\d+)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*(.+?)\s*$/i;
export function parseClipPlan(text: string): ClipPlan[] {
  const clips: ClipPlan[] = [];
  for (const line of text.split("\n")) {
    const m = CLIP_LINE.exec(line);
    if (m === null) continue;
    const fromLine = Number(m[2]);
    const toLine = Number(m[3]);
    if (toLine < fromLine) continue;
    // Claude sometimes labels the fields ("hook: ...", "title: ...", "caption: ...")
    const bare = (v: string) => v.replace(/^\s*(hook|title|caption)\s*:\s*/i, "").trim();
    clips.push({ number: Number(m[1]), fromLine, toLine, hook: bare(m[4]!).slice(0, 120), title: bare(m[5]!).slice(0, 80), caption: bare(m[6]!).slice(0, 300) });
  }
  return clips;
}

export function narrationLineCount(section: string): number {
  const lines = section.split("\n");
  const start = lines.findIndex((line) => /^Narration:/i.test(line.trim()));
  if (start === -1) return 0;
  let n = 0;
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (/^(Description|Caption|Hashtags):/i.test(trimmed)) break;
    if (/^\d+[.)]\s+\S/.test(trimmed)) n += 1;
  }
  return n;
}

export function narrationWordCount(section: string): number {
  const lines = section.split("\n");
  const start = lines.findIndex((line) => /^Narration:/i.test(line.trim()));
  if (start === -1) return 0;
  let words = 0;
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (/^(Caption|Hashtags):/i.test(trimmed)) break;
    const match = /^\d+[.)]\s+(.*)$/.exec(trimmed);
    if (match !== null) words += match[1]!.split(/\s+/).filter((word) => word.length > 0).length;
  }
  return words;
}

// A plain check of the package against the request, shown at the top of the file and on the page.
export function packageChecks(request: ScriptRequest, sections: ReadonlyMap<ScriptRole, string>): string[] {
  const checks: string[] = [];
  const words = narrationWordCount(sections.get("scriptwriter") ?? "");
  const range = narrationWords(request.targetSeconds);
  const seconds = Math.round(words / 2.4);
  if (words === 0) checks.push("Narration lines not found.");
  else if (words > Math.round(range.max * 1.1)) checks.push(`Too long: ${words} words, about ${seconds} s against a ${request.targetSeconds} s target.`);
  else if (request.format === "long" && words < Math.round(range.min * 0.9)) checks.push(`Too short: ${words} words, about ${seconds} s against a ${request.targetSeconds} s target.`);
  else if (request.format !== "long" && seconds <= 60) checks.push(`Too short: ${words} words, about ${seconds} s; TikTok needs more than 60 s.`);
  else checks.push(`Length OK: ${words} words, about ${seconds} s.`);
  if (request.format === "long") {
    const clips = parseClipPlan(sections.get("clip_editor") ?? "");
    if (clips.length < 5 || clips.length > 7) checks.push(`The clip plan has ${clips.length} clips; a long video gives 5 to 7.`);
    if (!/^Chapters:/im.test(sections.get("scriptwriter") ?? "")) checks.push("No chapter list.");
  }
  const englishLines = (sections.get("scriptwriter") ?? "").split("\n").filter((line) => /^\s*\d+[.)]\s/.test(line)).length;
  const burmeseLines = (sections.get("translator") ?? "").split("\n").filter((line) => /^\s*\d+[.)]\s/.test(line)).length;
  if (burmeseLines !== englishLines) checks.push(`Burmese has ${burmeseLines} lines, English has ${englishLines}.`);
  return checks;
}

// ---- Run ----

export type RunInput = {
  request: ScriptRequest;
  logFile: string;
  outputDir: string;
  live: boolean;
  apiKey?: string;
  transport?: AnthropicTransport;
  now?: () => Date;
};

export type RunResult = { status: "done" | "stopped" | "already-done"; outputFile?: string; spent: string; reason?: string };

export function readScriptLog(logFile: string): ScriptLogRecord[] {
  if (!existsSync(logFile)) return [];
  return readJsonLines<ScriptLogRecord>(logFile);
}

function write(logFile: string, record: ScriptLogRecord): void {
  mkdirSync(dirname(logFile), { recursive: true });
  appendFileSync(logFile, `${JSON.stringify(record)}\n`, "utf8");
}

// Charges kept for a request so far, kept or not. A request's ceiling covers every attempt.
export function requestSpend(records: readonly ScriptLogRecord[], requestId: string): bigint {
  let total = 0n;
  for (const record of records) {
    if (record.requestId !== requestId) continue;
    if (record.recordType === "script_role" || record.recordType === "script_charge") total += BigInt(record.costMicros);
  }
  return total;
}

function mockReply(request: ScriptRequest, role: ScriptRole, prompt: string): string {
  const lines = role === "shot_planner"
    ? ["Shot 1 | 0-3 | globe | MOCK globe | MOCK prompt", "Shot 2 | 3-8 | map arrows | MOCK arrows | MOCK prompt"]
    : role === "clip_editor"
      ? ["Clip 1 | lines 1-2 | MOCK hook | MOCK title | MOCK caption"]
      : [`MOCK ${ROLE_TITLES[role]} for ${request.topic}`];
  return JSON.stringify({
    model: ANTHROPIC_MODEL,
    stop_reason: "end_turn",
    content: [{ type: "text", text: lines.join("\n") }],
    usage: { input_tokens: promptTokens(SYSTEM + prompt), output_tokens: 40 },
  });
}

export async function runScriptRequest(input: RunInput): Promise<RunResult> {
  const { request } = input;
  const now = input.now ?? ((): Date => new Date());
  const mode: "mock" | "live" = input.live ? "live" : "mock";
  if (input.live && (input.apiKey === undefined || input.apiKey.trim().length === 0)) {
    throw new ScriptDeskError("live run needs the text-run key");
  }
  const records = readScriptLog(input.logFile);
  if (records.some((record) => record.recordType === "script_done" && record.requestId === request.requestId && record.mode === mode)) {
    return { status: "already-done", spent: moneyFromMicros(requestSpend(records, request.requestId)) };
  }
  // Earlier kept roles of this request in the same mode are reused, so a stopped run resumes.
  const done = new Map<ScriptRole, string>();
  for (const record of records) {
    if (record.recordType === "script_role" && record.requestId === request.requestId && record.mode === mode) done.set(record.role, record.text);
  }
  const ceiling = parseMicros(request.maxUsd);
  let spent = requestSpend(records, request.requestId);
  const transport: AnthropicTransport = input.live
    ? (input.transport ?? platformTransport())
    : async (call) => {
      const body = JSON.parse(call.body) as { messages: { content: string }[] };
      const role = SCRIPT_ROLES.find((candidate) => body.messages[0]?.content.includes(roleMarker(candidate))) ?? "historian";
      return { status: 200, body: mockReply(request, role, body.messages[0]?.content ?? "") };
    };
  for (const role of rolesFor(request)) {
    if (done.has(role)) continue;
    const prompt = `${scriptPrompt(request, role, done, lessonsPrompt(dirname(input.logFile), role))}\n${roleMarker(role)}`;
    const maxTokens = roleTokens(request, role);
    const reserve = reservedMicros(promptTokens(SYSTEM + prompt), maxTokens);
    if (spent + reserve > ceiling) {
      const reason = `the next role could cost up to ${moneyFromMicros(reserve)} USD and only ${moneyFromMicros(ceiling > spent ? ceiling - spent : 0n)} USD is left of the ${request.maxUsd} USD ceiling`;
      write(input.logFile, { recordType: "script_stopped", requestId: request.requestId, role, time: now().toISOString(), reason });
      return { status: "stopped", spent: moneyFromMicros(spent), reason };
    }
    try {
      const result = await requestClaudeMessage({ apiKey: input.live ? input.apiKey! : "mock", maxTokens, system: SYSTEM, user: prompt, transport });
      const cost = input.live ? reservedMicros(result.inputTokens, result.outputTokens) : 0n;
      spent += cost;
      write(input.logFile, { recordType: "script_role", requestId: request.requestId, role, time: now().toISOString(), mode, text: result.text, inputTokens: result.inputTokens, outputTokens: result.outputTokens, costMicros: cost.toString() });
      done.set(role, result.text);
    } catch (error) {
      const billed = error instanceof TextBudgetError || error instanceof TextTruncatedError || error instanceof TextRejectedError ? error.billed : undefined;
      const reason = error instanceof TextTruncatedError ? "the reply was cut off at its length cap" : error instanceof Error ? error.message : "the call failed";
      if (billed !== undefined) {
        const cost = input.live ? reservedMicros(billed.inputTokens, billed.outputTokens) : 0n;
        spent += cost;
        write(input.logFile, { recordType: "script_charge", requestId: request.requestId, role, time: now().toISOString(), mode, inputTokens: billed.inputTokens, outputTokens: billed.outputTokens, costMicros: cost.toString(), reason });
      }
      write(input.logFile, { recordType: "script_stopped", requestId: request.requestId, role, time: now().toISOString(), reason });
      // No automatic retry: the owner decides.
      return { status: "stopped", spent: moneyFromMicros(spent), reason };
    }
  }
  const outputFile = join(input.outputDir, mode === "live" ? `${request.requestId}.md` : `${request.requestId}.mock.md`);
  mkdirSync(input.outputDir, { recursive: true });
  writeFileSync(outputFile, renderPackage(request, done, mode, moneyFromMicros(spent)), "utf8");
  // failed checks become lessons for the next scripts
  if (mode === "live") learnFromChecks(dirname(input.logFile), packageChecks(request, done), request.requestId, now());
  write(input.logFile, { recordType: "script_done", requestId: request.requestId, time: now().toISOString(), mode, outputFile, costMicros: spent.toString() });
  return { status: "done", outputFile, spent: moneyFromMicros(spent) };
}

function roleMarker(role: ScriptRole): string {
  return `Section: ${ROLE_TITLES[role]}.`;
}

export function renderPackage(request: ScriptRequest, sections: ReadonlyMap<ScriptRole, string>, mode: "mock" | "live", spent: string): string {
  const channel = CHANNEL_STYLES[request.channelKey]!;
  const banner = request.test ? "TEST RUN — not final, do not post." : "Script package for owner review.";
  const parts = [
    `# ${channel.name}: ${request.topic}`,
    "",
    `${banner} Mode: ${mode}. ${request.format === "long" ? "Long video (16:9). " : ""}Target ${request.targetSeconds} s. Text cost ${spent} USD of ${request.maxUsd} USD.`,
    "",
    `Checks: ${packageChecks(request, sections).join(" ")}`,
  ];
  for (const role of rolesFor(request)) {
    parts.push("", `## ${ROLE_TITLES[role]}`, "", sections.get(role) ?? "(missing)");
  }
  return `${parts.join("\n")}\n`;
}

// ---- CLI ----

const COMPANY = fileURLToPath(new URL("..", import.meta.url));
export const SCRIPT_LOG = join(COMPANY, "data", "scripts.jsonl");
export const REQUEST_DIR = join(COMPANY, "data", "script-requests");
export const OUTPUT_DIR = join(COMPANY, "..", "content", "battle-atlas", "scripts");

// run-pending: runs every request file in data/script-requests that has no script_done record.
// Live only when TEXT_RUN_MODE=live and the key is set; otherwise a free mock run.
export async function runPending(env: Readonly<Record<string, string | undefined>>, dirs = { requests: REQUEST_DIR, log: SCRIPT_LOG, output: OUTPUT_DIR }): Promise<string[]> {
  const live = env.TEXT_RUN_MODE === "live";
  const key = env[TEXT_RUN_KEY];
  const lines: string[] = [];
  if (!existsSync(dirs.requests)) return ["no script requests"];
  const files = readdirSync(dirs.requests).filter((name) => name.endsWith(".json")).sort();
  if (files.length === 0) return ["no script requests"];
  for (const name of files) {
    let request: ScriptRequest;
    try {
      request = validateScriptRequest(JSON.parse(readFileSync(join(dirs.requests, name), "utf8")));
    } catch (error) {
      lines.push(`${name}: not run — ${error instanceof Error ? error.message : "unreadable"}`);
      continue;
    }
    if (live && (key === undefined || key.trim().length === 0)) {
      lines.push(`${request.requestId}: not run — the text-run key is missing`);
      continue;
    }
    const result = await runScriptRequest({ request, logFile: dirs.log, outputDir: dirs.output, live, ...(key !== undefined ? { apiKey: key } : {}) });
    lines.push(`${request.requestId}: ${result.status}, spent ${result.spent} USD${result.reason === undefined ? "" : ` — ${result.reason}`}${result.outputFile === undefined ? "" : ` → ${result.outputFile}`}`);
  }
  return lines;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "run-pending") {
    process.stderr.write("usage: script-desk.ts run-pending\n");
    process.exitCode = 1;
  } else {
    runPending(process.env).then((lines) => {
      process.stdout.write(`${lines.join("\n")}\n`);
    }, (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : "failed"}\n`);
      process.exitCode = 1;
    });
  }
}
