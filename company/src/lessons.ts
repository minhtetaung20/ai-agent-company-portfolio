// The company's memory of mistakes. Every owner rejection (with its reason) and every quality check that
// fails becomes a lesson. Lessons are added to the prompts of the agents they concern, so the same mistake
// is not repeated; the owner can turn a lesson off on the Lessons page. Append-only log: data/lessons.jsonl.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

export const LESSON_AREAS = ["script", "facts", "visuals", "subtitles", "caption", "length", "voice", "other"] as const;
export type LessonArea = (typeof LESSON_AREAS)[number];

export type Lesson = {
  id: string;
  time: string;
  source: "owner" | "check";
  area: LessonArea;
  text: string;
  from: string;
  seen: number;
  active: boolean;
};

type LessonRecord =
  | { type: "lesson"; id: string; time: string; source: "owner" | "check"; area: LessonArea; text: string; from: string }
  | { type: "seen"; id: string; time: string; from: string }
  | { type: "off"; id: string; time: string }
  | { type: "on"; id: string; time: string };

export class LessonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LessonError";
  }
}

export function lessonsFile(dataDir: string): string {
  return join(dataDir, "lessons.jsonl");
}

function clean(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

function keyOf(area: string, text: string): string {
  return createHash("sha256").update(`${area}|${clean(text).toLowerCase()}`).digest("hex").slice(0, 12);
}

function readRecords(dataDir: string): LessonRecord[] {
  const file = lessonsFile(dataDir);
  if (!existsSync(file)) return [];
  const out: LessonRecord[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      out.push(JSON.parse(line) as LessonRecord);
    } catch {
      // a broken line is skipped; the rest still counts
    }
  }
  return out;
}

function append(dataDir: string, record: LessonRecord): void {
  mkdirSync(dataDir, { recursive: true });
  appendFileSync(lessonsFile(dataDir), `${JSON.stringify(record)}\n`, "utf8");
}

export function readLessons(dataDir: string): Lesson[] {
  const map = new Map<string, Lesson>();
  for (const r of readRecords(dataDir)) {
    if (r.type === "lesson" && !map.has(r.id)) map.set(r.id, { id: r.id, time: r.time, source: r.source, area: r.area, text: r.text, from: r.from, seen: 1, active: true });
    const lesson = map.get(r.id);
    if (lesson === undefined) continue;
    if (r.type === "seen") lesson.seen += 1;
    if (r.type === "off") lesson.active = false;
    if (r.type === "on") lesson.active = true;
  }
  return [...map.values()];
}

// Adds a lesson, or counts it again if the same lesson already exists (and turns it back on).
export function addLesson(dataDir: string, input: { source: "owner" | "check"; area: string; text: string; from: string }, now = new Date()): Lesson {
  if (!(LESSON_AREAS as readonly string[]).includes(input.area)) throw new LessonError("unknown area");
  const text = clean(input.text).slice(0, 400);
  if (text.length < 3) throw new LessonError("a lesson needs a reason of at least a few words");
  const from = clean(input.from).slice(0, 80);
  const id = keyOf(input.area, text);
  const existing = readLessons(dataDir).find((l) => l.id === id);
  if (existing) {
    append(dataDir, { type: "seen", id, time: now.toISOString(), from });
    if (!existing.active) append(dataDir, { type: "on", id, time: now.toISOString() });
    return { ...existing, seen: existing.seen + 1, active: true };
  }
  append(dataDir, { type: "lesson", id, time: now.toISOString(), source: input.source, area: input.area as LessonArea, text, from });
  return { id, time: now.toISOString(), source: input.source, area: input.area as LessonArea, text, from, seen: 1, active: true };
}

export function setLessonActive(dataDir: string, id: string, active: boolean, now = new Date()): boolean {
  if (!readLessons(dataDir).some((l) => l.id === id)) return false;
  append(dataDir, { type: active ? "on" : "off", id, time: now.toISOString() });
  return true;
}

// Which areas each agent must read.
const ROLE_AREAS: Record<string, LessonArea[]> = {
  historian: ["facts", "other"],
  scriptwriter: ["script", "facts", "length", "caption", "other"],
  shot_planner: ["visuals", "length", "other"],
  translator: ["subtitles", "other"],
};

// The block added to an agent's prompt: owner lessons first, then the ones seen most often. At most 12.
export function lessonsPrompt(dataDir: string, role: string): string {
  const areas = ROLE_AREAS[role] ?? ["other"];
  const lessons = readLessons(dataDir)
    .filter((l) => l.active && areas.includes(l.area))
    .sort((a, b) => (a.source === b.source ? b.seen - a.seen || b.time.localeCompare(a.time) : a.source === "owner" ? -1 : 1))
    .slice(0, 12);
  if (lessons.length === 0) return "";
  return ["Lessons from earlier work. Follow every one; they come from the owner's corrections and failed checks:", ...lessons.map((l) => `- ${l.text.slice(0, 220)}`)].join("\n");
}

// Turns failed quality checks into lessons so the agents avoid them next time.
const CHECK_LESSONS: { match: RegExp; area: LessonArea; text: string }[] = [
  { match: /^Too long:/, area: "length", text: "Keep the narration inside the word limit for the target length; cut detail instead of going over." },
  { match: /^Too short:/, area: "length", text: "Short videos must run more than 60 seconds: write enough narration lines to pass 60 s." },
  { match: /needs more than 60 s/, area: "length", text: "The shot plan must end after 60 seconds (TikTok videos must be over one minute)." },
  { match: /hook needs a change within 3 s/, area: "visuals", text: "Shot 1 must end within 3 seconds so the picture changes early (hook)." },
  { match: /^Gap or overlap/, area: "visuals", text: "Each shot must start exactly where the previous one ended; no gaps or overlaps." },
  { match: /shots for \d+ narration lines/, area: "visuals", text: "Plan exactly one shot per narration line." },
  { match: /^Burmese has \d+ lines/, area: "subtitles", text: "The Burmese translation must have the same number of numbered lines as the English narration." },
];

export function learnFromChecks(dataDir: string, checks: readonly string[], from: string, now = new Date()): Lesson[] {
  const learned: Lesson[] = [];
  for (const check of checks) {
    const rule = CHECK_LESSONS.find((r) => r.match.test(check));
    if (rule) learned.push(addLesson(dataDir, { source: "check", area: rule.area, text: rule.text, from }, now));
  }
  return learned;
}
