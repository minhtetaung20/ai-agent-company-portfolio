import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

// The posting desk keeps the owner's running channels on track: which video goes up on which platform on
// which day, whether it follows the channel's platform rules, and how each post performed. It has its own
// append-only log (data/posts.jsonl) beside the event log, so it never changes the text-run chain rules.
// Nothing here posts, uploads, or calls a provider: the owner posts by hand and the desk records it.

export const PLATFORMS = ["tiktok", "youtube_shorts", "youtube", "facebook"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const LANGUAGES = ["en", "my"] as const;
export type Language = (typeof LANGUAGES)[number];

export const SUBTITLES = ["en", "my", "none"] as const;
export type Subtitles = (typeof SUBTITLES)[number];

export const POST_STATES = ["planned", "ready", "posted", "skipped"] as const;
export type PostState = (typeof POST_STATES)[number];

export type PlatformRule = {
  platform: Platform;
  language: Language;
  subtitles: Subtitles;
  // When set, a video for this platform must be longer than this many seconds.
  minSecondsExclusive?: number;
};

export type DeskChannel = {
  recordType: "desk_channel";
  channelKey: string;
  time: string;
  name: string;
  active: boolean;
  postsPerDay: number;
  rules: PlatformRule[];
};

export type PlannedPost = {
  recordType: "planned_post";
  postId: string;
  time: string;
  channelKey: string;
  platform: Platform;
  date: string;
  title: string;
  language: Language;
  subtitles: Subtitles;
  durationSeconds?: number;
};

export type PostStatus = {
  recordType: "post_status";
  postId: string;
  time: string;
  state: PostState;
  note?: string;
};

export type PostMetrics = {
  recordType: "post_metrics";
  postId: string;
  time: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  averageWatchSeconds: number;
  fullWatchPercent: number;
  newFollowers: number;
};

export type DeskRecord = DeskChannel | PlannedPost | PostStatus | PostMetrics;

export class DeskError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeskError";
  }
}

const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const POST_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

function fail(field: string, message: string): never {
  throw new DeskError(`${field}: ${message}`);
}

function onlyKeys(record: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
  for (const key of required) {
    if (!(key in record)) fail(key, "is missing");
  }
  for (const key of Object.keys(record)) {
    if (!required.includes(key) && !optional.includes(key)) fail(key, "is not a known field");
  }
}

function text(value: unknown, field: string, limit: number): string {
  if (typeof value !== "string") fail(field, "must be text");
  const written = value.trim();
  if (written.length === 0 || written.length > limit || written !== value || CONTROL.test(written)) {
    fail(field, `must be trimmed one-line text of 1 to ${limit} characters`);
  }
  return written;
}

function pick<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    fail(field, `must be one of ${allowed.join(", ")}`);
  }
  return value as T;
}

function count(value: unknown, field: string, max = 1_000_000_000): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
    fail(field, `must be a whole number from 0 to ${max}`);
  }
  return value;
}

function decimal(value: unknown, field: string, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
    fail(field, `must be a number from 0 to ${max}`);
  }
  return value;
}

function date(value: unknown, field: string): string {
  if (typeof value !== "string" || !DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    fail(field, "must be a date like 2026-11-28");
  }
  if (new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) fail(field, "is not a real date");
  return value;
}

function time(value: unknown): string {
  if (typeof value !== "string" || !TIME.test(value) || Number.isNaN(Date.parse(value))) {
    fail("time", "must be a UTC timestamp like 2026-11-28T04:00:00Z");
  }
  return value;
}

function asObject(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(field, "must be an object");
  return value as Record<string, unknown>;
}

function validateRule(value: unknown, index: number): PlatformRule {
  const record = asObject(value, `rules[${index}]`);
  onlyKeys(record, ["platform", "language", "subtitles"], ["minSecondsExclusive"]);
  const rule: PlatformRule = {
    platform: pick(record.platform, "platform", PLATFORMS),
    language: pick(record.language, "language", LANGUAGES),
    subtitles: pick(record.subtitles, "subtitles", SUBTITLES),
  };
  if (record.minSecondsExclusive !== undefined) {
    rule.minSecondsExclusive = count(record.minSecondsExclusive, "minSecondsExclusive", 36_000);
  }
  return rule;
}

export function validateDeskRecord(value: unknown): DeskRecord {
  const record = asObject(value, "record");
  if (record.recordType === "desk_channel") {
    onlyKeys(record, ["recordType", "channelKey", "time", "name", "active", "postsPerDay", "rules"]);
    if (typeof record.channelKey !== "string" || !KEY.test(record.channelKey)) fail("channelKey", "must be a short lowercase key like battle-atlas");
    if (typeof record.active !== "boolean") fail("active", "must be true or false");
    if (!Array.isArray(record.rules) || record.rules.length === 0 || record.rules.length > PLATFORMS.length) {
      fail("rules", "must list 1 to 4 platform rules");
    }
    const rules = record.rules.map((rule, index) => validateRule(rule, index));
    if (new Set(rules.map((rule) => rule.platform)).size !== rules.length) fail("rules", "must not repeat a platform");
    return {
      recordType: "desk_channel",
      channelKey: record.channelKey,
      time: time(record.time),
      name: text(record.name, "name", 60),
      active: record.active,
      postsPerDay: count(record.postsPerDay, "postsPerDay", 10),
      rules,
    };
  }
  if (record.recordType === "planned_post") {
    onlyKeys(record, ["recordType", "postId", "time", "channelKey", "platform", "date", "title", "language", "subtitles"], ["durationSeconds"]);
    if (typeof record.postId !== "string" || !POST_ID.test(record.postId)) fail("postId", "must be a short lowercase id");
    if (typeof record.channelKey !== "string" || !KEY.test(record.channelKey)) fail("channelKey", "must be a channel key");
    const post: PlannedPost = {
      recordType: "planned_post",
      postId: record.postId,
      time: time(record.time),
      channelKey: record.channelKey,
      platform: pick(record.platform, "platform", PLATFORMS),
      date: date(record.date, "date"),
      title: text(record.title, "title", 120),
      language: pick(record.language, "language", LANGUAGES),
      subtitles: pick(record.subtitles, "subtitles", SUBTITLES),
    };
    if (record.durationSeconds !== undefined) post.durationSeconds = decimal(record.durationSeconds, "durationSeconds", 36_000);
    return post;
  }
  if (record.recordType === "post_status") {
    onlyKeys(record, ["recordType", "postId", "time", "state"], ["note"]);
    if (typeof record.postId !== "string" || !POST_ID.test(record.postId)) fail("postId", "must be a post id");
    const status: PostStatus = {
      recordType: "post_status",
      postId: record.postId,
      time: time(record.time),
      state: pick(record.state, "state", POST_STATES),
    };
    if (record.note !== undefined) status.note = text(record.note, "note", 200);
    return status;
  }
  if (record.recordType === "post_metrics") {
    onlyKeys(record, ["recordType", "postId", "time", "views", "likes", "comments", "shares", "saves", "averageWatchSeconds", "fullWatchPercent", "newFollowers"]);
    if (typeof record.postId !== "string" || !POST_ID.test(record.postId)) fail("postId", "must be a post id");
    return {
      recordType: "post_metrics",
      postId: record.postId,
      time: time(record.time),
      views: count(record.views, "views"),
      likes: count(record.likes, "likes"),
      comments: count(record.comments, "comments"),
      shares: count(record.shares, "shares"),
      saves: count(record.saves, "saves"),
      averageWatchSeconds: decimal(record.averageWatchSeconds, "averageWatchSeconds", 36_000),
      fullWatchPercent: decimal(record.fullWatchPercent, "fullWatchPercent", 100),
      newFollowers: count(record.newFollowers, "newFollowers"),
    };
  }
  fail("recordType", "is missing or unknown");
}

// Chain rules: a post needs a known channel, a post id is planned once, and status or metrics need a
// planned post. A channel may be recorded again to change its settings; the latest one counts.
function chainProblem(record: DeskRecord, records: readonly DeskRecord[]): string | undefined {
  if (record.recordType === "planned_post") {
    if (!records.some((r) => r.recordType === "desk_channel" && r.channelKey === record.channelKey)) {
      return `unknown channel ${record.channelKey}`;
    }
    if (records.some((r) => r.recordType === "planned_post" && r.postId === record.postId)) {
      return `post ${record.postId} is already planned`;
    }
  }
  if (record.recordType === "post_status" || record.recordType === "post_metrics") {
    if (!records.some((r) => r.recordType === "planned_post" && r.postId === record.postId)) {
      return `unknown post ${record.postId}`;
    }
  }
  return undefined;
}

export function readDesk(filePath: string): DeskRecord[] {
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return checkDesk(lines.map((line, index) => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      throw new DeskError(`line ${index + 1}: not JSON`);
    }
  }));
}

// Validates records in order with the chain rules, without touching any file.
export function checkDesk(values: readonly unknown[]): DeskRecord[] {
  const records: DeskRecord[] = [];
  values.forEach((value, index) => {
    try {
      const record = validateDeskRecord(value);
      const problem = chainProblem(record, records);
      if (problem !== undefined) throw new DeskError(problem);
      records.push(record);
    } catch (error) {
      const message = error instanceof Error ? error.message : "bad record";
      throw new DeskError(`line ${index + 1}: ${message}`);
    }
  });
  return records;
}

export function appendDesk(record: unknown, filePath: string): DeskRecord {
  const valid = validateDeskRecord(record);
  const records = readDesk(filePath);
  const problem = chainProblem(valid, records);
  if (problem !== undefined) throw new DeskError(problem);
  mkdirSync(dirname(filePath), { recursive: true });
  appendFileSync(filePath, `${JSON.stringify(valid)}\n`, "utf8");
  return valid;
}

// ---- Reading the desk ----

export type PostView = {
  post: PlannedPost;
  channel: DeskChannel;
  state: PostState;
  note?: string;
  metrics?: PostMetrics;
  problems: string[];
};

export function latestChannels(records: readonly DeskRecord[]): Map<string, DeskChannel> {
  const channels = new Map<string, DeskChannel>();
  for (const record of records) {
    if (record.recordType === "desk_channel") channels.set(record.channelKey, record);
  }
  return channels;
}

const LANGUAGE_NAME: Record<Language, string> = { en: "English", my: "Burmese" };
const SUBTITLE_NAME: Record<Subtitles, string> = { en: "English subtitles", my: "Burmese subtitles", none: "no subtitles" };

// What is wrong with a planned post under its channel's rule for that platform.
export function postProblems(post: PlannedPost, channel: DeskChannel): string[] {
  const rule = channel.rules.find((candidate) => candidate.platform === post.platform);
  if (rule === undefined) return [`${channel.name} has no rule for ${post.platform}`];
  const problems: string[] = [];
  if (post.language !== rule.language) problems.push(`needs ${LANGUAGE_NAME[rule.language]} voice, planned ${LANGUAGE_NAME[post.language]}`);
  if (post.subtitles !== rule.subtitles) problems.push(`needs ${SUBTITLE_NAME[rule.subtitles]}, planned ${SUBTITLE_NAME[post.subtitles]}`);
  if (rule.minSecondsExclusive !== undefined && post.durationSeconds !== undefined && post.durationSeconds <= rule.minSecondsExclusive) {
    problems.push(`must be longer than ${rule.minSecondsExclusive} seconds, is ${post.durationSeconds}`);
  }
  return problems;
}

export function postViews(records: readonly DeskRecord[]): PostView[] {
  const channels = latestChannels(records);
  const views = new Map<string, PostView>();
  for (const record of records) {
    if (record.recordType === "planned_post") {
      const channel = channels.get(record.channelKey);
      if (channel === undefined) continue;
      views.set(record.postId, { post: record, channel, state: "planned", problems: [] });
    } else if (record.recordType === "post_status") {
      const view = views.get(record.postId);
      if (view !== undefined) {
        view.state = record.state;
        if (record.note !== undefined) view.note = record.note;
        else delete view.note;
      }
    } else if (record.recordType === "post_metrics") {
      const view = views.get(record.postId);
      if (view !== undefined) view.metrics = record;
    }
  }
  for (const view of views.values()) view.problems = postProblems(view.post, view.channel);
  return [...views.values()].sort((a, b) => a.post.date.localeCompare(b.post.date) || a.post.platform.localeCompare(b.post.platform) || a.post.postId.localeCompare(b.post.postId));
}

// Posts for one day on active channels.
export function postsForDay(records: readonly DeskRecord[], day: string): PostView[] {
  return postViews(records).filter((view) => view.post.date === day && view.channel.active);
}

// Planned or ready posts whose day has passed: the owner probably forgot to record them.
export function overduePosts(records: readonly DeskRecord[], today: string): PostView[] {
  return postViews(records).filter((view) => view.channel.active && view.post.date < today && (view.state === "planned" || view.state === "ready"));
}

export type Performance = {
  view: PostView;
  // Share of the video the average viewer watched, 0 to 1, when the duration is known.
  watchedShare?: number;
  engagementRate: number;
  verdict: string;
};

// Plain-language reading of one post's numbers. Retention matters most for short video reach.
export function performance(view: PostView): Performance | undefined {
  const metrics = view.metrics;
  if (metrics === undefined) return undefined;
  const duration = view.post.durationSeconds;
  const watchedShare = duration !== undefined && duration > 0 ? Math.min(1, metrics.averageWatchSeconds / duration) : undefined;
  const engagement = metrics.likes + metrics.comments + metrics.shares + metrics.saves;
  const engagementRate = metrics.views > 0 ? engagement / metrics.views : 0;
  let verdict: string;
  if (metrics.averageWatchSeconds < 3 || (watchedShare !== undefined && watchedShare < 0.1)) verdict = "Hook problem: viewers leave in the first seconds. Open with motion and the payoff.";
  else if (watchedShare !== undefined && watchedShare < 0.2) verdict = "Weak hold: the first seconds work but the middle loses people. Cut slow parts.";
  else if (watchedShare !== undefined && watchedShare >= 0.5) verdict = "Strong hold: make more like this one.";
  else verdict = "Average hold: test a stronger first line.";
  return { view, ...(watchedShare !== undefined ? { watchedShare } : {}), engagementRate, verdict };
}

export function rankedPerformance(records: readonly DeskRecord[], channelKey?: string): Performance[] {
  return postViews(records)
    .filter((view) => channelKey === undefined || view.post.channelKey === channelKey)
    .map(performance)
    .filter((item): item is Performance => item !== undefined)
    .sort((a, b) => (b.watchedShare ?? 0) - (a.watchedShare ?? 0) || b.view.metrics!.views - a.view.metrics!.views);
}

// ---- Page ----

const PLATFORM_NAME: Record<Platform, string> = { tiktok: "TikTok", youtube_shorts: "YouTube Shorts", youtube: "YouTube", facebook: "Facebook" };
const STATE_NAME: Record<PostState, string> = { planned: "Planned", ready: "Ready", posted: "Posted", skipped: "Skipped" };

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function percent(value: number): string {
  return `${(value * 100).toFixed(value < 0.1 ? 1 : 0)}%`;
}

function postRow(view: PostView): string {
  const problems = view.problems.length === 0 ? "" : `<div class="bad">${view.problems.map(escape).join("<br>")}</div>`;
  const note = view.note === undefined ? "" : `<div class="muted">${escape(view.note)}</div>`;
  return `<tr><td>${escape(view.post.date)}</td><td>${escape(view.channel.name)}</td><td>${PLATFORM_NAME[view.post.platform]}</td><td>${escape(view.post.title)}${problems}${note}</td><td><span class="state ${view.state}">${STATE_NAME[view.state]}</span></td></tr>`;
}

export function renderPostingDesk(records: readonly DeskRecord[], today: string): string {
  const todays = postsForDay(records, today);
  const overdue = overduePosts(records, today);
  const upcoming = postViews(records).filter((view) => view.channel.active && view.post.date > today).slice(0, 14);
  const ranked = rankedPerformance(records);
  const channels = [...latestChannels(records).values()];
  const table = (rows: PostView[], empty: string): string => rows.length === 0
    ? `<p class="muted">${empty}</p>`
    : `<div class="scroll"><table><thead><tr><th>Day</th><th>Channel</th><th>Platform</th><th>Video</th><th>State</th></tr></thead><tbody>${rows.map(postRow).join("")}</tbody></table></div>`;
  const perfRows = ranked.map((item) => {
    const m = item.view.metrics!;
    return `<tr><td>${escape(item.view.channel.name)}</td><td>${PLATFORM_NAME[item.view.post.platform]}</td><td>${escape(item.view.post.title)}</td><td>${m.views}</td><td>${m.averageWatchSeconds.toFixed(1)}s</td><td>${item.watchedShare === undefined ? "-" : percent(item.watchedShare)}</td><td>${percent(item.engagementRate)}</td><td>${escape(item.verdict)}</td></tr>`;
  }).join("");
  const channelList = channels.map((channel) => `<li><strong>${escape(channel.name)}</strong> ${channel.active ? "running" : "paused"} · ${channel.postsPerDay} per day · ${channel.rules.map((rule) => `${PLATFORM_NAME[rule.platform]}: ${LANGUAGE_NAME[rule.language]}, ${SUBTITLE_NAME[rule.subtitles]}`).join(" · ")}</li>`).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Posting Desk</title>
<style>
:root{--bg:#0d1117;--panel:#161b22;--line:#30363d;--fg:#e6edf3;--muted:#8b949e;--ok:#3fb950;--warn:#d29922;--bad:#f85149;--accent:#58a6ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px 16px}
main{max-width:1100px;margin:0 auto;display:grid;gap:20px}
h1{margin:0;font-size:22px}h2{margin:0 0 10px;font-size:16px}
section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:16px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;min-width:640px}th,td{text-align:left;padding:8px;border-top:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:500;border-top:0}
.muted{color:var(--muted)}.bad{color:var(--bad);font-size:13px}
.state{padding:2px 8px;border-radius:99px;font-size:12px;border:1px solid var(--line)}.state.posted{color:var(--ok)}.state.ready{color:var(--accent)}.state.planned{color:var(--warn)}.state.skipped{color:var(--muted)}
a{color:var(--accent)}ul{margin:0;padding-left:18px}
</style></head><body><main>
<header><h1>Posting Desk</h1><p class="muted">Today ${escape(today)} · read only · the owner posts by hand; Claude records plans, states and numbers. <a href="/">Back to office</a> · <a href="/scripts">Scripts</a></p></header>
<section><h2>Today</h2>${table(todays, "Nothing planned today.")}</section>
${overdue.length === 0 ? "" : `<section><h2>Not recorded yet</h2><p class="muted">These days have passed. Tell Claude if they went up.</p>${table(overdue, "")}</section>`}
<section><h2>Coming up</h2>${table(upcoming, "Nothing planned yet.")}</section>
<section><h2>How posts did</h2>${ranked.length === 0 ? `<p class="muted">No numbers yet. Send a screenshot of a post's analytics.</p>` : `<div class="scroll"><table><thead><tr><th>Channel</th><th>Platform</th><th>Video</th><th>Views</th><th>Avg watch</th><th>Watched</th><th>Engaged</th><th>Reading</th></tr></thead><tbody>${perfRows}</tbody></table></div>`}</section>
<section><h2>Channels</h2><ul>${channelList || "<li class=\"muted\">No channels yet.</li>"}</ul></section>
</main></body></html>`;
}

// Today's date in the owner's time zone (Japan), as YYYY-MM-DD.
export function ownerToday(now: Date, timeZone = "Asia/Tokyo"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
