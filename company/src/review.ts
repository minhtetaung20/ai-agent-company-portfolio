// Owner review. Every finished video goes to the owner at least one day before it is due to be posted.
// The owner watches it and presses Approve, or Reject with a reason. A rejection becomes a lesson for the
// agents (lessons.ts) and a revision request for the script desk with the owner's words, so the next
// version is fixed. Nothing here posts anything: posting stays with the owner until the handover
// (playbook section 13). Append-only log: data/reviews.jsonl.

import { readJsonLines } from "./jsonl.ts";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { addLesson, LESSON_AREAS, setLessonActive, type LessonArea } from "./lessons.ts";
import { readScriptLog } from "./script-desk.ts";
import { buildPackage, captionFor, scriptSections } from "./packages.ts";
import { channelDir, channelOf, CHANNELS, isExternal, packageDirFor, sourceDirFor, type Channel } from "./channels.ts";

export { channelDir, channelOf, CHANNELS, isExternal, packageDirFor, sourceDirFor, type Channel };

export const PLATFORMS = { tiktok: "TikTok", youtube_shorts: "YouTube Shorts", youtube: "YouTube", youtube_my: "YouTube (Myanmar)", facebook: "Facebook" } as const;


export type Platform = keyof typeof PLATFORMS;

export type ReviewPackage = {
  id: string;
  requestId: string;
  platform: Platform;
  publishAt: string; // Japan time, YYYY-MM-DDTHH:MM
  video: string; // file name in content/battle-atlas/drafts (content/ai-atlas/ready for AI Atlas Myanmar)
  caption: string;
  checks: string[];
  createdAt: string;
  channel?: Channel; // missing = battle-atlas
  source?: "ready"; // a finished video from content/<channel>/ready (made outside the company, D-081)
  title?: string; // YouTube title for such a video
};

const SCRIPT_AREAS: LessonArea[] = ["script", "facts", "subtitles", "caption", "length", "other"];

// lessons: the lessons this decision created (new ones only); revision: the script request it wrote. Both are
// taken back by an undo (D-073).
export type ReviewDecision = { id: string; decision: "approved" | "rejected"; reason: string; areas: LessonArea[]; time: string; lessons?: string[]; revision?: string };

type ReviewUndo = { id: string; time: string; undid: "approved" | "rejected" };

type ReviewWithdraw = { id: string; time: string; reason: string };
type ReviewRecord = ({ type: "package" } & ReviewPackage) | ({ type: "decision" } & ReviewDecision) | ({ type: "undo" } & ReviewUndo) | ({ type: "withdraw" } & ReviewWithdraw);

export type ReviewView = ReviewPackage & {
  status: "waiting" | "approved" | "rejected";
  dueAt: string; // Japan time, one day before publishAt
  late: boolean; // sent to the owner after the review deadline
  decision?: ReviewDecision;
};

export class ReviewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReviewError";
  }
}

const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const JST = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export function reviewsFile(dataDir: string): string {
  return join(dataDir, "reviews.jsonl");
}

export function draftsDir(dataDir: string): string {
  return join(dataDir, "..", "..", "content", "battle-atlas", "drafts");
}



function readRecords(dataDir: string): ReviewRecord[] {
  const file = reviewsFile(dataDir);
  if (!existsSync(file)) return [];
  return readJsonLines<ReviewRecord>(file);
}

function append(dataDir: string, record: ReviewRecord): void {
  mkdirSync(dataDir, { recursive: true });
  appendFileSync(reviewsFile(dataDir), `${JSON.stringify(record)}\n`, "utf8");
}

// The owner reviews in the evening of the day before posting (Japan time), whatever the posting hour:
// the video is ready by 18:00 and the decision is due by 22:00. A 06:00 or 09:00 post would otherwise have
// its review deadline in the early morning.
export const REVIEW_READY_BY = "18:00";
export const REVIEW_DUE_BY = "22:00";

export function dayBefore(publishAt: string): string {
  return msToJst(jstToMs(`${publishAt.slice(0, 10)}T12:00`) - 24 * 3600 * 1000).slice(0, 10);
}
export function reviewDeadlines(publishAt: string): { readyBy: string; dueBy: string } {
  const day = dayBefore(publishAt);
  return { readyBy: `${day}T${REVIEW_READY_BY}`, dueBy: `${day}T${REVIEW_DUE_BY}` };
}

// Japan time string <-> UTC milliseconds
export function jstToMs(value: string): number {
  return Date.parse(`${value}:00+09:00`);
}
export function msToJst(ms: number): string {
  return new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 16);
}

export function reviewViews(dataDir: string, now = new Date()): ReviewView[] {
  const views = new Map<string, ReviewView>();
  for (const r of readRecords(dataDir)) {
    if (r.type === "package") {
      const { type: _t, ...pkg } = r;
      const { readyBy, dueBy } = reviewDeadlines(pkg.publishAt);
      // made after the usual deadline (a same-day ready-folder video): due 20 minutes before posting instead
      const lateMade = Date.parse(pkg.createdAt) > jstToMs(dueBy);
      const dueAt = lateMade ? msToJst(jstToMs(pkg.publishAt) - 20 * 60_000) : dueBy;
      views.set(pkg.id, { ...pkg, status: "waiting", dueAt, late: Date.parse(pkg.createdAt) > jstToMs(readyBy) });
    } else if (r.type === "decision") {
      const view = views.get(r.id);
      if (view) {
        const { type: _t, ...decision } = r;
        view.status = decision.decision;
        view.decision = decision;
      }
    } else if (r.type === "undo") {
      const view = views.get(r.id);
      if (view) {
        view.status = "waiting";
        delete view.decision;
      }
    } else if (r.type === "withdraw") {
      views.delete(r.id); // taken back before review (for example a draft made from a faulty storyboard)
    }
  }
  void now;
  return [...views.values()].sort((a, b) => a.publishAt.localeCompare(b.publishAt));
}

// Takes back every waiting review of a video (D-080): it disappears from the review list and the phone cards
// stop working. Decided reviews are not touched. Returns the ids taken back.
export function withdrawWaiting(dataDir: string, requestId: string, reason: string, now = new Date()): string[] {
  const ids = reviewViews(dataDir, now).filter((v) => (v.requestId === requestId || v.requestId.startsWith(`${requestId}-c`)) && v.status === "waiting").map((v) => v.id);
  for (const id of ids) append(dataDir, { type: "withdraw", id, time: now.toISOString(), reason: reason.slice(0, 200) });
  return ids;
}

// Sends a finished video to the owner for review.
export function createPackage(dataDir: string, input: { requestId: string; platform: string; publishAt: string; caption: string; checks?: string[]; channel?: Channel; video?: string; source?: "ready"; title?: string }, now = new Date()): ReviewView {
  if (!ID.test(input.requestId)) throw new ReviewError("Bad video id.");
  if (!Object.hasOwn(PLATFORMS, input.platform)) throw new ReviewError("Pick a platform.");
  if (!JST.test(input.publishAt) || Number.isNaN(jstToMs(input.publishAt))) throw new ReviewError("The posting time must be a date and time.");
  if (jstToMs(input.publishAt) <= now.getTime()) throw new ReviewError("The posting time must be in the future.");
  const caption = input.caption.replace(/\r/g, "").trim();
  if (caption.length > 2200) throw new ReviewError("The caption is too long (at most 2,200 characters).");
  const channel: Channel = input.channel === "ai-atlas" ? "ai-atlas" : "battle-atlas";
  // the Facebook and Myanmar YouTube versions are the Burmese one (playbook section 1, D-081)
  const burmese = input.platform === "facebook" || input.platform === "youtube_my";
  const external = channel === "ai-atlas" || input.source === "ready";
  const video = external ? (input.video ?? "") : burmese ? `${input.requestId}.my.mp4` : `${input.requestId}.mp4`;
  if (external && !/^[\w .()-]{1,120}\.mp4$/.test(video)) throw new ReviewError("Bad video file name.");
  const file = join(sourceDirFor(dataDir, { channel, ...(external ? { source: "ready" } : {}) }), video);
  if (!existsSync(file)) throw new ReviewError(burmese ? "Make the Burmese draft video first." : "Make the draft video first.");
  const views = reviewViews(dataDir, now);
  if (views.some((v) => v.requestId === input.requestId && v.platform === input.platform && v.status === "waiting")) throw new ReviewError("This video is already waiting for review on that platform.");
  const n = views.filter((v) => v.requestId === input.requestId).length + 1;
  const pkg: ReviewPackage = {
    id: `${input.requestId}-${input.platform.replace(/_/g, "-")}-${n}`.slice(0, 60),
    requestId: input.requestId,
    platform: input.platform as Platform,
    publishAt: input.publishAt,
    video,
    caption,
    checks: (input.checks ?? []).slice(0, 20).map((c) => c.slice(0, 200)),
    createdAt: now.toISOString(),
    ...(channel === "ai-atlas" ? { channel } : {}),
    ...(input.source === "ready" ? { source: "ready" as const } : {}),
    ...(input.title ? { title: input.title.replace(/[\r\n<>]/g, " ").trim().slice(0, 100) } : {}),
  };
  append(dataDir, { type: "package", ...pkg });
  return reviewViews(dataDir, now).find((v) => v.id === pkg.id)!;
}

// Records the owner's decision. A rejection needs a reason; it becomes a lesson per chosen area and a
// revision request (when the original script request is found) carrying the owner's words.
export function decide(dataDir: string, id: string, decision: "approved" | "rejected", reason: string, areas: string[], now = new Date()): { view: ReviewView; revision?: string } {
  const view = reviewViews(dataDir, now).find((v) => v.id === id);
  if (view === undefined) throw new ReviewError("That review was not found.");
  if (view.status !== "waiting") throw new ReviewError("That video was already decided.");
  const text = reason.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 600);
  const picked = areas.filter((a): a is LessonArea => (LESSON_AREAS as readonly string[]).includes(a));
  if (decision === "rejected") {
    if (text.length < 3) throw new ReviewError("Please write why, so the company can fix it.");
    if (picked.length === 0) picked.push("other");
  }
  let revision: string | undefined;
  const lessons: string[] = [];
  if (decision === "approved") buildPackage(dataDir, { ...view, status: "approved" });
  if (decision === "rejected") {
    for (const area of picked) {
      const lesson = addLesson(dataDir, { source: "owner", area, text, from: id }, now);
      if (lesson.seen === 1) lessons.push(lesson.id);
    }
    // A new script is only written when the script itself is at fault. Pictures and voice are fixed by
    // the lessons and the next render, not by paying for a new script.
    if (picked.some((a) => SCRIPT_AREAS.includes(a))) revision = writeRevision(dataDir, view.requestId, text);
  }
  append(dataDir, { type: "decision", id, decision, reason: text, areas: decision === "rejected" ? picked : [], time: now.toISOString(), ...(lessons.length ? { lessons } : {}), ...(revision ? { revision } : {}) });
  return { view: reviewViews(dataDir, now).find((v) => v.id === id)!, ...(revision ? { revision } : {}) };
}

// Undo (D-073): puts a decided video back to waiting so it can be decided again, until its posting time.
// An undone Reject turns off the lessons it created and sets aside its script revision if that has not been
// written yet (renamed to .undone; a revision already written stays, its cost is already spent).
export function undoDecision(dataDir: string, id: string, now = new Date()): { view: ReviewView; lessonsOff: number; revisionSetAside: boolean } {
  const view = reviewViews(dataDir, now).find((v) => v.id === id);
  if (view === undefined) throw new ReviewError("That review was not found.");
  if (view.status === "waiting" || view.decision === undefined) throw new ReviewError("That video is already waiting for review.");
  if (jstToMs(view.publishAt) <= now.getTime()) throw new ReviewError("Its posting time has passed, so it can no longer be undone.");
  const d = view.decision;
  let lessonsOff = 0;
  for (const lesson of d.lessons ?? []) if (setLessonActive(dataDir, lesson, false, now)) lessonsOff += 1;
  let revisionSetAside = false;
  if (d.revision !== undefined && /^[a-z0-9][a-z0-9-]{0,59}$/.test(d.revision)) {
    const file = join(dataDir, "script-requests", `${d.revision}.json`);
    const written = readScriptLog(join(dataDir, "scripts.jsonl")).some((r) => r.requestId === d.revision);
    if (existsSync(file) && !written) {
      renameSync(file, `${file}.undone`);
      revisionSetAside = true;
    }
  }
  append(dataDir, { type: "undo", id, time: now.toISOString(), undid: d.decision });
  return { view: reviewViews(dataDir, now).find((v) => v.id === id)!, lessonsOff, revisionSetAside };
}

// The script request again, under a new id, with the owner's feedback added to the notes.
function writeRevision(dataDir: string, requestId: string, reason: string): string | undefined {
  const base = requestId.replace(/-r\d+$/, "");
  const source = join(dataDir, "script-requests", `${requestId}.json`);
  if (!existsSync(source)) return undefined;
  let request: Record<string, unknown>;
  try {
    request = JSON.parse(readFileSync(source, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  let n = 1;
  while (existsSync(join(dataDir, "script-requests", `${base}-r${n}.json`))) n += 1;
  const id = `${base}-r${n}`.slice(0, 60);
  const notes = `${String(request.facts ?? "")}\nOwner feedback on the last version (fix this): ${reason}`.trim().slice(-3000);
  writeFileSync(join(dataDir, "script-requests", `${id}.json`), `${JSON.stringify({ ...request, requestId: id, facts: notes }, null, 2)}\n`, "utf8");
  return id;
}

export function videoFile(dataDir: string, id: string): string | undefined {
  const view = reviewViews(dataDir).find((v) => v.id === id);
  if (view === undefined) return undefined;
  const file = join(sourceDirFor(dataDir, view), view.video);
  return existsSync(file) && statSync(file).isFile() ? file : undefined;
}

// What the Today page and the Chief should say about reviews.
export function reviewSummary(dataDir: string, now = new Date()): { waiting: number; dueSoon: ReviewView[]; overdue: ReviewView[] } {
  const waiting = reviewViews(dataDir, now).filter((v) => v.status === "waiting");
  const nowMs = now.getTime();
  return {
    waiting: waiting.length,
    dueSoon: waiting.filter((v) => jstToMs(v.dueAt) >= nowMs),
    overdue: waiting.filter((v) => jstToMs(v.dueAt) < nowMs),
  };
}


// ---- automatic review packages (the daily run) ----

// Caption and hashtags from the written script package, per platform (Burmese on Facebook).
// A clip is posted as a numbered series (D-081, from the owner's Dec 4 report: "Part 1/4", "Part 2/4" grew the
// Facebook page tenfold): its caption starts with "Part N/M" ("အပိုင်း N/M" in Burmese).
export function partLabel(dataDir: string, requestId: string, platform: string): string {
  const m = /^(.+)-c(\d+)$/.exec(requestId);
  if (m === null) return "";
  let total = 0;
  try {
    const parent = JSON.parse(readFileSync(join(channelDir(dataDir), "studio", `${m[1]}.json`), "utf8")) as { clips?: unknown[] };
    total = Array.isArray(parent.clips) ? parent.clips.length : 0;
  } catch {
    total = 0;
  }
  const n = Number(m[2]);
  const of = total >= n ? `/${total}` : "";
  return platform === "facebook" || platform === "youtube_my" ? `အပိုင်း ${n}${of}` : `Part ${n}${of}`;
}

export function scriptCaption(dataDir: string, requestId: string, platform = "tiktok"): string {
  const caption = captionFor(platform, scriptSections(dataDir, requestId));
  const part = partLabel(dataDir, requestId, platform);
  if (part === "" || caption.startsWith(part)) return caption;
  return caption === "" ? part : `${part} · ${caption}`;
}

// Posting slot: the first day whose review evening (the day before, ready by 18:00) is still ahead, at the
// channel's hour (playbook 2.2: Battle Atlas TikTok 08:00-13:00, Facebook Myanmar 21:30-23:30 Japan time).
export function nextSlot(now: Date, hour = 9, minute = 0): string {
  const day = new Date(now.getTime() + 9 * 3600 * 1000);
  for (let i = 1; i < 10; i += 1) {
    const d = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + i));
    const candidate = `${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    if (jstToMs(reviewDeadlines(candidate).readyBy) >= now.getTime()) return candidate;
  }
  return msToJst(now.getTime() + 2 * 86400 * 1000);
}
