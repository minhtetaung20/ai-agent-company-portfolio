// Video analytics. About 24 hours after a video is posted, its numbers come in (typed in, pasted from a
// YouTube Studio / TikTok Studio export, or later from the platforms' APIs). The analysis is detailed:
//  - the hook: how many viewers are still there at 3 s;
//  - where viewers leave, shot by shot: the storyboard and the voice timeline say what was on screen at each
//    second, so every drop in the retention curve is tied to a shot (type, words on screen);
//  - completion, average watch time, likes/comments/shares/saves per view, followers per 1,000 views;
//  - the share of views from Creator Rewards countries (TikTok);
//  - the same measures against the channel's own average so far.
// Findings become lessons for the agents and a plan for the next videos (hook, length, shot mix, time).
// The analysis itself is free (rules); a Claude summary can be added inside the budget later.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { addLesson } from "./lessons.ts";
import { reviewViews, jstToMs } from "./review.ts";

export const PROGRAM_COUNTRIES = ["US", "UK", "GB", "DE", "KR", "FR", "MX", "BR", "JP"];

export type Metrics = {
  type: "metrics";
  reviewId: string; // the approved review package (platform + video)
  requestId: string;
  platform: string;
  capturedAt: string;
  hoursSincePost: number;
  views: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  followersGained?: number;
  avgWatchSeconds?: number;
  completionRate?: number; // 0-100 (% who watched to the end)
  retention?: [number, number][]; // [second, % still watching]
  countries?: Record<string, number>; // % of views by country code
  source: "manual" | "csv" | "screenshot" | "api";
};

export type Finding = { tone: "good" | "bad" | "note"; text: string };
export type Analysis = {
  type: "analysis";
  reviewId: string;
  requestId: string;
  platform: string;
  time: string;
  findings: Finding[];
  plan: string[];
  shotDrops: { shot: number; type: string; onScreen: string; from: number; to: number; lostPct: number; perSecond: number }[];
};

export class AnalyticsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnalyticsError";
  }
}

export function analyticsFile(dataDir: string): string {
  return join(dataDir, "analytics.jsonl");
}

function read(dataDir: string): (Metrics | Analysis)[] {
  const file = analyticsFile(dataDir);
  if (!existsSync(file)) return [];
  const out: (Metrics | Analysis)[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      out.push(JSON.parse(line) as Metrics | Analysis);
    } catch {
      // skip a broken line
    }
  }
  return out;
}

function append(dataDir: string, record: Metrics | Analysis): void {
  mkdirSync(dataDir, { recursive: true });
  appendFileSync(analyticsFile(dataDir), `${JSON.stringify(record)}\n`, "utf8");
}

export function metricsFor(dataDir: string, reviewId: string): Metrics | undefined {
  return read(dataDir).filter((r): r is Metrics => r.type === "metrics" && r.reviewId === reviewId).pop();
}
export function analysisFor(dataDir: string, reviewId: string): Analysis | undefined {
  return read(dataDir).filter((r): r is Analysis => r.type === "analysis" && r.reviewId === reviewId).pop();
}
export function allAnalyses(dataDir: string): Analysis[] {
  return read(dataDir).filter((r): r is Analysis => r.type === "analysis");
}

// "0:100, 3:72, 10 55, 0:30 40" -> [[0,100],[3,72],[10,55],[30,40]]
export function parseRetention(text: string): [number, number][] {
  const points: [number, number][] = [];
  for (const part of text.split(/[,;\n]+/)) {
    const m = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*(?:s)?\s*[:= \t]\s*(\d+(?:\.\d+)?)\s*%?\s*$/.exec(part);
    if (m === null) continue;
    const seconds = m[1] !== undefined ? Number(m[1]) * 60 + Number(m[2]) : Number(m[2]);
    points.push([seconds, Math.min(100, Number(m[3]))]);
  }
  return points.sort((a, b) => a[0] - b[0]);
}

// YouTube Studio "Audience retention" export: rows with a time (seconds or m:ss, or a 0-1 ratio of the video
// length) and an "absolute audience retention" value (0-1 or 0-100).
export function parseRetentionCsv(csv: string, videoSeconds: number): [number, number][] {
  const rows = csv.split(/\r?\n/).map((l) => l.split(",").map((c) => c.trim().replace(/^"|"$/g, ""))).filter((r) => r.length >= 2);
  const points: [number, number][] = [];
  for (const r of rows) {
    const a = r[0]!;
    const b = Number(r[r.length - 1]);
    if (!Number.isFinite(b)) continue;
    let t: number;
    if (/^\d+:\d{2}$/.test(a)) t = Number(a.split(":")[0]) * 60 + Number(a.split(":")[1]);
    else if (Number(a) <= 1 && a.includes(".")) t = Number(a) * videoSeconds;
    else t = Number(a);
    if (!Number.isFinite(t)) continue;
    points.push([Math.round(t * 10) / 10, b <= 1.5 ? b * 100 : b]);
  }
  return points.sort((x, y) => x[0] - y[0]);
}

export function retentionAt(points: [number, number][], t: number): number | undefined {
  if (points.length === 0) return undefined;
  if (t <= points[0]![0]) return points[0]![1];
  for (let i = 0; i + 1 < points.length; i += 1) {
    const [t0, v0] = points[i]!;
    const [t1, v1] = points[i + 1]!;
    if (t >= t0 && t <= t1) return v0 + ((v1 - v0) * (t - t0)) / Math.max(1e-9, t1 - t0);
  }
  return points[points.length - 1]![1];
}

export function recordMetrics(dataDir: string, input: Omit<Metrics, "type" | "capturedAt" | "hoursSincePost" | "requestId" | "platform">, now = new Date()): Metrics {
  const view = reviewViews(dataDir, now).find((v) => v.id === input.reviewId);
  if (view === undefined || view.status !== "approved") throw new AnalyticsError("Only an approved (posted) video can get numbers.");
  if (!Number.isFinite(input.views) || input.views < 0) throw new AnalyticsError("Views must be a number.");
  for (const key of ["likes", "comments", "shares", "saves", "followersGained", "avgWatchSeconds", "completionRate"] as const) {
    const v = input[key];
    if (v !== undefined && (!Number.isFinite(v) || v < 0)) throw new AnalyticsError(`${key} must be a number.`);
  }
  const hours = Math.round(((now.getTime() - jstToMs(view.publishAt)) / 3600000) * 10) / 10;
  const record: Metrics = { ...input, type: "metrics", requestId: view.requestId, platform: view.platform, capturedAt: now.toISOString(), hoursSincePost: hours };
  append(dataDir, record);
  return record;
}

type Shot = { number: number; start: number; end: number; type: string; onScreen: string; media: string };

function shotsOf(dataDir: string, requestId: string): Shot[] {
  const content = join(dataDir, "..", "..", "content", "battle-atlas");
  const boardFile = join(content, "studio", `${requestId}.json`);
  if (!existsSync(boardFile)) return [];
  const board = JSON.parse(readFileSync(boardFile, "utf8")) as { shots: Shot[] };
  const timelineFile = join(content, "voice", requestId, "timeline.json");
  if (!existsSync(timelineFile)) return board.shots;
  const times = new Map((JSON.parse(readFileSync(timelineFile, "utf8")) as { shots: { number: number; start: number; end: number }[] }).shots.map((s) => [s.number, s]));
  return board.shots.map((s) => ({ ...s, start: times.get(s.number)?.start ?? s.start, end: times.get(s.number)?.end ?? s.end }));
}

const pct = (n: number) => `${Math.round(n * 10) / 10}%`;

export function analyze(dataDir: string, reviewId: string, now = new Date()): Analysis {
  const m = metricsFor(dataDir, reviewId);
  if (m === undefined) throw new AnalyticsError("No numbers for that video yet.");
  const findings: Finding[] = [];
  const plan: string[] = [];
  const shots = shotsOf(dataDir, m.requestId);
  const length = shots.reduce((x, s) => Math.max(x, s.end), 0);
  const ret = m.retention ?? [];
  const shotDrops: Analysis["shotDrops"] = [];

  // the hook
  const at3 = retentionAt(ret, 3);
  if (at3 !== undefined) {
    if (at3 >= 70) findings.push({ tone: "good", text: `Hook: ${pct(at3)} still watching at 3 s (strong).` });
    else if (at3 >= 55) findings.push({ tone: "note", text: `Hook: ${pct(at3)} still watching at 3 s (average).` });
    else {
      findings.push({ tone: "bad", text: `Hook: only ${pct(at3)} still watching at 3 s.` });
      plan.push("Make the first line a sharper contrast or number, and change the picture within the first second.");
    }
  }
  // shot by shot
  if (ret.length >= 2 && shots.length > 0) {
    for (const s of shots) {
      const a = retentionAt(ret, s.start);
      const b = retentionAt(ret, Math.min(s.end, ret[ret.length - 1]![0]));
      if (a === undefined || b === undefined || s.end <= s.start || s.start > ret[ret.length - 1]![0]) continue;
      const lost = Math.max(0, a - b);
      shotDrops.push({ shot: s.number, type: s.type, onScreen: s.onScreen, from: s.start, to: s.end, lostPct: Math.round(lost * 10) / 10, perSecond: Math.round((lost / (s.end - s.start)) * 100) / 100 });
    }
    // the first shot is judged by the hook above; the others against each other
    const body = shotDrops.filter((d) => d.shot !== shots[0]?.number);
    const avg = body.reduce((x, d) => x + d.perSecond, 0) / Math.max(1, body.length);
    const worst = [...body].sort((x, y) => y.perSecond - x.perSecond).slice(0, 2);
    for (const w of worst) {
      if (w.perSecond > avg * 1.5 && w.lostPct >= 3) {
        findings.push({ tone: "bad", text: `Shot ${w.shot} (${w.type}, ${Math.round(w.from)}-${Math.round(w.to)} s, "${w.onScreen.slice(0, 50)}") lost ${pct(w.lostPct)} of viewers, ${(w.perSecond / Math.max(0.01, avg)).toFixed(1)}x the usual rate.` });
        plan.push(`Shorten or replace ${w.type} shots like shot ${w.shot}; keep each under ${Math.max(3, Math.round((w.to - w.from) * 0.6))} s.`);
      }
    }
    const best = [...shotDrops].sort((x, y) => x.perSecond - y.perSecond)[0];
    if (best && shotDrops.length > 3) findings.push({ tone: "good", text: `Shot ${best.shot} (${best.type}) kept viewers best (${pct(best.lostPct)} lost).` });
  }
  // completion and watch time
  if (m.completionRate !== undefined) findings.push({ tone: m.completionRate >= 30 ? "good" : m.completionRate >= 15 ? "note" : "bad", text: `Watched to the end: ${pct(m.completionRate)}.` });
  if (m.avgWatchSeconds !== undefined && length > 0) {
    const share = (m.avgWatchSeconds / length) * 100;
    findings.push({ tone: share >= 50 ? "good" : share >= 30 ? "note" : "bad", text: `Average watch ${m.avgWatchSeconds.toFixed(1)} s of ${Math.round(length)} s (${pct(share)}).` });
    if (share < 30 && length > 75) plan.push(`Try a shorter cut (about ${Math.max(61, Math.round(length * 0.75))} s); TikTok still needs more than 60 s.`);
  }
  // engagement
  if (m.views > 0) {
    const per = (n?: number) => (n === undefined ? undefined : (n / m.views) * 100);
    const parts = [["likes", per(m.likes)], ["comments", per(m.comments)], ["shares", per(m.shares)], ["saves", per(m.saves)]].filter((p) => p[1] !== undefined) as [string, number][];
    if (parts.length > 0) findings.push({ tone: "note", text: `Per 100 views: ${parts.map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ")}.` });
    if (m.followersGained !== undefined) findings.push({ tone: "note", text: `Followers per 1,000 views: ${((m.followersGained / m.views) * 1000).toFixed(1)}.` });
  }
  // Creator Rewards countries
  if (m.platform === "tiktok" && m.countries) {
    const program = Object.entries(m.countries).filter(([c]) => PROGRAM_COUNTRIES.includes(c.toUpperCase())).reduce((x, [, v]) => x + v, 0);
    findings.push({ tone: program >= 50 ? "good" : "note", text: `Views from Creator Rewards countries: ${pct(program)}.` });
    if (program < 40) plan.push("Post at the US/UK evening slot (08:00-13:00 Japan time) and keep English captions to reach program countries.");
  }
  // against the channel average
  const others = read(dataDir).filter((r): r is Metrics => r.type === "metrics" && r.platform === m.platform && r.reviewId !== reviewId);
  if (others.length >= 2) {
    const avgViews = others.reduce((x, o) => x + o.views, 0) / others.length;
    const ratio = m.views / Math.max(1, avgViews);
    findings.push({ tone: ratio >= 1.2 ? "good" : ratio <= 0.8 ? "bad" : "note", text: `Views ${m.views.toLocaleString("en-US")}: ${ratio.toFixed(2)}x the channel average (${Math.round(avgViews).toLocaleString("en-US")}).` });
  } else findings.push({ tone: "note", text: `Views ${m.views.toLocaleString("en-US")} after ${m.hoursSincePost} h (not enough videos yet for an average).` });
  if (plan.length === 0) plan.push("Keep this format: no clear weak point in this video.");

  const analysis: Analysis = { type: "analysis", reviewId, requestId: m.requestId, platform: m.platform, time: now.toISOString(), findings, plan, shotDrops };
  append(dataDir, analysis);
  // what the agents should learn from it
  for (const f of findings.filter((x) => x.tone === "bad")) {
    const area = f.text.startsWith("Hook") ? "script" : f.text.startsWith("Shot") ? "visuals" : f.text.startsWith("Average watch") || f.text.startsWith("Watched") ? "length" : "other";
    addLesson(dataDir, { source: "check", area, text: `From viewers (${m.platform}, ${m.requestId}): ${f.text}`, from: reviewId }, now);
  }
  return analysis;
}

// Approved videos whose posting time is more than 24 h ago: numbers still missing, or analysis still to do.
export function analyticsDue(dataDir: string, now = new Date()): { needNumbers: { id: string; requestId: string; platform: string; publishAt: string }[]; needAnalysis: string[] } {
  const posted = reviewViews(dataDir, now).filter((v) => v.status === "approved" && now.getTime() - jstToMs(v.publishAt) >= 24 * 3600 * 1000);
  const needNumbers = posted.filter((v) => metricsFor(dataDir, v.id) === undefined).map((v) => ({ id: v.id, requestId: v.requestId, platform: v.platform, publishAt: v.publishAt }));
  const needAnalysis = posted.filter((v) => {
    const m = metricsFor(dataDir, v.id);
    const a = analysisFor(dataDir, v.id);
    return m !== undefined && (a === undefined || a.time < m.capturedAt);
  }).map((v) => v.id);
  return { needNumbers, needAnalysis };
}

// Runs every analysis that is due (the daily run). Returns one line per video.
export function analyzeDue(eventLog: string, now = new Date()): string[] {
  const dataDir = dirname(eventLog);
  const due = analyticsDue(dataDir, now);
  const lines = due.needAnalysis.map((id) => {
    const a = analyze(dataDir, id, now);
    return `analysis ${id}: ${a.findings.filter((f) => f.tone === "bad").length} weak points, ${a.plan.length} plan items`;
  });
  for (const n of due.needNumbers) lines.push(`analysis ${n.id}: waiting for the numbers (posted ${n.publishAt.replace("T", " ")})`);
  return lines.length ? lines : ["analysis: nothing due"];
}

const COMPANY = fileURLToPath(new URL("..", import.meta.url));

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "due") {
    process.stderr.write("usage: analytics.ts due\n");
    process.exitCode = 1;
  } else {
    process.stdout.write(`${analyzeDue(join(COMPANY, "data", "events.jsonl")).join("\n")}\n`);
  }
}
