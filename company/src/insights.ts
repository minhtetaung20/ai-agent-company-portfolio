// YouTube Insights (D-080). Once a week (Sunday from 12:00 Japan time, or when it has not run for 7 days)
// the office reads the channel's numbers from the YouTube Analytics API with the same sign-in as auto-upload
// (read only): views, watch time, average percentage watched, subscribers for the last 28 days, the top videos,
// and for the best video where viewers leave (the biggest drop in its audience retention curve). It keeps a
// snapshot in data/insights.jsonl, sends the owner a short phone summary (no AI, free) and gives the Chief the
// latest numbers. Only Google's own addresses are reached (publish.ts platformHttp).

import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { readJsonLines } from "./jsonl.ts";
import { queueNotice } from "./notify.ts";
import { msToJst } from "./review.ts";
import type { HttpFetch, PublishCredentials } from "./publish.ts";

export type VideoStat = { id: string; title: string; views: number; minutes: number; avgPercent: number; avgSeconds: number };
export type Snapshot = {
  type: "snapshot";
  time: string;
  start: string;
  end: string;
  totals: { views: number; minutes: number; avgPercent: number; subscribers: number };
  videos: VideoStat[];
  drop?: { videoId: string; title: string; atPercent: number; fromPercent: number; toPercent: number };
};

function logFile(dataDir: string): string {
  return join(dataDir, "insights.jsonl");
}
export function snapshots(dataDir: string): Snapshot[] {
  return readJsonLines<Snapshot>(logFile(dataDir)).filter((r) => r.type === "snapshot");
}

export async function googleAccessToken(c: NonNullable<PublishCredentials["youtube"]>, http: HttpFetch): Promise<string> {
  const body = new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: "refresh_token" }).toString();
  const r = await http("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(20_000) });
  const v = (await r.json()) as { access_token?: unknown };
  if (!r.ok || typeof v.access_token !== "string") throw new Error(`YouTube sign-in failed (${r.status}).`);
  return v.access_token;
}

export type Report = { columnHeaders?: { name: string }[]; rows?: unknown[][] };

export async function report(http: HttpFetch, auth: string, params: Record<string, string>): Promise<Report> {
  const q = new URLSearchParams({ ids: "channel==MINE", ...params }).toString();
  const r = await http(`https://youtubeanalytics.googleapis.com/v2/reports?${q}`, { method: "GET", headers: { authorization: `Bearer ${auth}` }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`YouTube Analytics answered ${r.status}.`);
  return (await r.json()) as Report;
}

export function column(rep: Report, name: string): number {
  return (rep.columnHeaders ?? []).findIndex((h) => h.name === name);
}
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

// The biggest fall in the retention curve (audienceWatchRatio by elapsedVideoTimeRatio), ignoring the first 3%.
export function biggestDrop(points: [number, number][]): { atPercent: number; fromPercent: number; toPercent: number } | undefined {
  let best: { atPercent: number; fromPercent: number; toPercent: number; fall: number } | undefined;
  for (let i = 1; i < points.length; i += 1) {
    const [x, y] = points[i]!;
    const prev = points[i - 1]![1];
    if (x < 0.03) continue;
    const fall = prev - y;
    if (best === undefined || fall > best.fall) best = { atPercent: Math.round(x * 100), fromPercent: Math.round(prev * 100), toPercent: Math.round(y * 100), fall };
  }
  if (best === undefined || best.fall <= 0) return undefined;
  return { atPercent: best.atPercent, fromPercent: best.fromPercent, toPercent: best.toPercent };
}

export async function fetchInsights(c: NonNullable<PublishCredentials["youtube"]>, http: HttpFetch, now: Date): Promise<Snapshot> {
  const auth = await googleAccessToken(c, http);
  const end = msToJst(now.getTime() - 86400000).slice(0, 10); // yesterday: today's numbers are not in yet
  const start = msToJst(now.getTime() - 28 * 86400000).slice(0, 10);
  const totalsRep = await report(http, auth, { startDate: start, endDate: end, metrics: "views,estimatedMinutesWatched,averageViewPercentage,subscribersGained" });
  const t = totalsRep.rows?.[0] ?? [];
  const totals = { views: num(t[column(totalsRep, "views")]), minutes: Math.round(num(t[column(totalsRep, "estimatedMinutesWatched")])), avgPercent: Math.round(num(t[column(totalsRep, "averageViewPercentage")])), subscribers: num(t[column(totalsRep, "subscribersGained")]) };
  const vidRep = await report(http, auth, { startDate: start, endDate: end, dimensions: "video", metrics: "views,estimatedMinutesWatched,averageViewPercentage,averageViewDuration", sort: "-views", maxResults: "10" });
  const videos: VideoStat[] = (vidRep.rows ?? []).map((row) => ({ id: String(row[column(vidRep, "video")] ?? ""), title: "", views: num(row[column(vidRep, "views")]), minutes: Math.round(num(row[column(vidRep, "estimatedMinutesWatched")])), avgPercent: Math.round(num(row[column(vidRep, "averageViewPercentage")])), avgSeconds: Math.round(num(row[column(vidRep, "averageViewDuration")])) })).filter((v) => /^[\w-]{6,20}$/.test(v.id));
  if (videos.length > 0) {
    const r = await http(`https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${videos.map((v) => v.id).join(",")}`, { method: "GET", headers: { authorization: `Bearer ${auth}` }, signal: AbortSignal.timeout(30_000) });
    if (r.ok) {
      const items = ((await r.json()) as { items?: { id?: string; snippet?: { title?: string } }[] }).items ?? [];
      for (const v of videos) v.title = (items.find((i) => i.id === v.id)?.snippet?.title ?? v.id).slice(0, 100);
    }
  }
  const snap: Snapshot = { type: "snapshot", time: now.toISOString(), start, end, totals, videos };
  const top = videos[0];
  if (top !== undefined) {
    try {
      const ret = await report(http, auth, { startDate: start, endDate: end, dimensions: "elapsedVideoTimeRatio", metrics: "audienceWatchRatio", filters: `video==${top.id}` });
      const xi = column(ret, "elapsedVideoTimeRatio");
      const yi = column(ret, "audienceWatchRatio");
      const drop = biggestDrop((ret.rows ?? []).map((row) => [num(row[xi]), num(row[yi])] as [number, number]));
      if (drop !== undefined) snap.drop = { videoId: top.id, title: top.title, ...drop };
    } catch {
      // retention is a bonus
    }
  }
  return snap;
}

export function insightsText(s: Snapshot): string {
  const lines = [
    `📊 YouTube (${s.start} – ${s.end}, ၂၈ ရက်)`,
    `Views ${s.totals.views.toLocaleString("en-US")} · Watch time ${(s.totals.minutes / 60).toFixed(1)} နာရီ · ပျမ်းမျှ ${s.totals.avgPercent}% ကြည့် · Subscribers +${s.totals.subscribers}`,
  ];
  if (s.videos.length > 0) lines.push("", "အကောင်းဆုံး video များ:", ...s.videos.slice(0, 3).map((v, i) => `${i + 1}. ${v.title} — ${v.views.toLocaleString("en-US")} views, ${v.avgPercent}% ကြည့်`));
  if (s.drop !== undefined) lines.push("", `📉 "${s.drop.title}" မှာ video ရဲ့ ${s.drop.atPercent}% နေရာလောက်မှာ ကြည့်သူ အများဆုံး ထွက်သွားတယ် (${s.drop.fromPercent}% → ${s.drop.toPercent}%)။ အဲ့ဒီနေရာကို ပြန်ကြည့်ပါ။`);
  return lines.join("\n");
}

// Due on Sunday from 12:00 Japan time, or whenever 7 days have passed since the last snapshot.
export function insightsDue(dataDir: string, now: Date): boolean {
  const last = snapshots(dataDir).at(-1);
  const jst = new Date(now.getTime() + 9 * 3600_000);
  const sundayNoon = jst.getUTCDay() === 0 && jst.getUTCHours() >= 12;
  if (last === undefined) return sundayNoon;
  const age = now.getTime() - Date.parse(last.time);
  return (sundayNoon && age > 2 * 86400000) || age > 7 * 86400000;
}

export async function insightsStep(eventLog: string, creds: PublishCredentials, http: HttpFetch, now: Date): Promise<Snapshot | undefined> {
  const dataDir = dirname(eventLog);
  if (creds.youtube === undefined || !insightsDue(dataDir, now)) return undefined;
  const snap = await fetchInsights(creds.youtube, http, now);
  appendFileSync(logFile(dataDir), `${JSON.stringify(snap)}\n`, "utf8");
  queueNotice(dataDir, "insights", `insights:${snap.end}`, insightsText(snap), now);
  return snap;
}

// One line for the Chief's picture of the company.
export function insightsLine(dataDir: string): string {
  const s = snapshots(dataDir).at(-1);
  if (s === undefined) return "YouTube numbers: not read yet (needs the YouTube sign-in).";
  return `YouTube last 28 days to ${s.end}: ${s.totals.views} views, ${(s.totals.minutes / 60).toFixed(1)} watch hours, ${s.totals.avgPercent}% average watched, +${s.totals.subscribers} subscribers; top: ${s.videos.slice(0, 3).map((v) => `${v.title} (${v.views} views, ${v.avgPercent}%)`).join("; ") || "none"}${s.drop ? `; biggest drop at ${s.drop.atPercent}% of "${s.drop.title}"` : ""}.`;
}
