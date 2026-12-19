// D-097: the company reads its own channel numbers (owner, 2026-12-13). Windsor.ai's free trial ends about
// 2027-01-11, so instead of paying a middleman the office asks Facebook, YouTube and TikTok itself, with the
// same sign-ins it uses for uploads plus their read-only permissions, once a day (from 05:30 Japan time, when
// online; every hour since D-099). Nothing here costs credits or money.
//
//   Facebook (both Pages): daily Views (Meta's "Views", page_media_view; page_impressions if Meta refuses the
//     new name), daily follows / unfollows, the follower total, and each reel's plays, follows and watch time.
//     Needs read_insights on the Page token (setup/setup-facebook.cmd, once more).
//   YouTube (English and Myanmar channels): daily views, subscribers gained / lost, the subscriber total and the
//     top videos (YouTube Analytics, read only; the sign-in already has yt-analytics.readonly).
//   TikTok (both accounts): followers and each video's lifetime views (Display API: user.info.stats,
//     video.list). TikTok gives no daily views for an account, so the office keeps one snapshot a day and the
//     difference between two days is that day's views.
//
// Everything goes to data/channel-stats.json (one file, rewritten) and, when the owner has given the GitHub
// token (setup/setup-github-stats.cmd), the same file goes to the private repo's "stats" branch, where the Channels HQ
// dashboard's daily task reads it. Only the numbers file is sent; no secret is ever in it.

import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { column, googleAccessToken, report } from "./insights.ts";
import { readJsonLines } from "./jsonl.ts";
import { isNetworkError } from "./net.ts";
import { queueNotice } from "./notify.ts";
import { msToJst } from "./review.ts";
import { tiktokToken, TIKTOK_API, type TikTokCreds } from "./tiktok.ts";
import type { HttpFetch, PublishCredentials } from "./publish.ts";

export const STATS_CHANNELS = ["fb-ba", "fb-aia", "yt-mm", "yt-en", "tt-ba", "tt-aia"] as const;
export type StatsChannel = (typeof STATS_CHANNELS)[number];
export const CHANNEL_NAMES: Record<StatsChannel, string> = {
  "fb-ba": "FB · Battle Atlas Myanmar",
  "fb-aia": "FB · AI Atlas Myanmar",
  "yt-mm": "YouTube · Battle Atlas Myanmar",
  "yt-en": "YouTube · Battle Atlas",
  "tt-ba": "TikTok · Battle Atlas",
  "tt-aia": "TikTok · AI Atlas Myanmar",
};

export type DayRow = { date: string; channel: StatsChannel; views: number; follows?: number; unfollows?: number; followers?: number };
// likes / comments / shares (D-105): what each platform gives (Facebook reels: likes and comments; YouTube and TikTok: all three)
export type VideoRow = { channel: StatsChannel; id: string; title: string; created: string; views: number; follows?: number; avgSeconds?: number; url?: string; likes?: number; comments?: number; shares?: number };
export type Problem = { channel: StatsChannel; text: string; setup?: boolean };
export type Audience = { date: string; traffic: { source: string; views: number }[]; countries: { country: string; views: number }[]; ages: { age: string; gender: string; percent: number }[] };
export type StatsFile = {
  version: 1;
  updatedAt: string;
  source: "company";
  start: string;
  days: DayRow[];
  videos: VideoRow[];
  followers: Partial<Record<StatsChannel, number>>;
  lifetime?: Partial<Record<StatsChannel, number>>; // D-098: views since the channel began, where the platform gives it (YouTube)
  audience?: Partial<Record<StatsChannel, Audience>>; // D-105: YouTube's last 28 days: where viewers come from, countries, ages
  metrics: Record<string, string>;
  read: Partial<Record<StatsChannel, string>>; // when each channel was last read successfully
  problems: Problem[];
};
export type StatsSettings = { enabled: boolean; start: string; github: { repo: string; branch: string; path: string } };
type Run = { type: "run"; time: string; date: string; ok: StatsChannel[]; problems: Problem[]; pushed: "pushed" | "same" | "no-token" | "failed" | "off"; pushError?: string };
type TikTokSnap = { type: "tiktok"; date: string; channel: StatsChannel; followers: number; total: number; videos: number };

const FB = "https://graph.facebook.com/v23.0";
const DAY = 86_400_000;
// D-098: from the beginning (Facebook keeps Page insights for 2 years, so its start is clamped to that)
const DEFAULTS: StatsSettings = { enabled: true, start: "2024-01-01", github: { repo: "minhtetaung20/ai-agent-company", branch: "stats", path: "stats/channel-stats.json" } };

export function statsFile(dataDir: string): string {
  return join(dataDir, "channel-stats.json");
}
function runsFile(dataDir: string): string {
  return join(dataDir, "channel-stats-runs.jsonl");
}
function tiktokFile(dataDir: string): string {
  return join(dataDir, "channel-stats-tiktok.jsonl");
}

export function readStatsSettings(dataDir: string): StatsSettings {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, "stats-settings.json"), "utf8")) as Partial<StatsSettings> & { github?: Partial<StatsSettings["github"]> };
    const gh = { ...DEFAULTS.github, ...(raw.github ?? {}) };
    return {
      enabled: raw.enabled !== false,
      start: typeof raw.start === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.start) ? raw.start : DEFAULTS.start,
      github: /^[\w.-]+\/[\w.-]+$/.test(gh.repo) && /^[\w./-]+$/.test(gh.branch) && /^[\w./-]+\.json$/.test(gh.path) && !gh.path.includes("..") ? gh : DEFAULTS.github,
    };
  } catch {
    return DEFAULTS;
  }
}

export function readStats(dataDir: string): StatsFile | undefined {
  try {
    const v = JSON.parse(readFileSync(statsFile(dataDir), "utf8")) as StatsFile;
    return v.version === 1 && Array.isArray(v.days) ? v : undefined;
  } catch {
    return undefined;
  }
}
export function statsRuns(dataDir: string): Run[] {
  return readJsonLines<Run>(runsFile(dataDir)).filter((r) => r.type === "run");
}

const jstDate = (ms: number): string => msToJst(ms).slice(0, 10);
const addDays = (date: string, n: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
function clean(text: string): string {
  return text.replace(/(access_token|refresh_token|client_secret|token)["'=:\s]+[^\s"'&,}]+/gi, "$1=…").replace(/ya29\.[\w-]+|EAA[\w]+|github_pat_[\w]+|gh[pousr]_[\w]+/g, "…").slice(0, 240);
}

class ReadError extends Error {
  readonly setup: boolean;
  readonly wrongAccount: boolean;
  constructor(message: string, setup = false, wrongAccount = false) {
    super(message);
    this.setup = setup;
    this.wrongAccount = wrongAccount;
  }
}

// ---- Facebook ----

async function graph(http: HttpFetch, path: string, token: string): Promise<Record<string, unknown>> {
  const r = await http(`${FB}/${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`, { method: "GET", signal: AbortSignal.timeout(30_000) });
  const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) {
    const e = (body.error ?? {}) as { code?: unknown; message?: unknown };
    const code = num(e.code);
    // 10 / 200 / 190: the token lacks a permission (read_insights) or has expired
    throw new ReadError(`Facebook ${r.status} (${code}): ${clean(String(e.message ?? ""))}`, code === 10 || code === 200 || code === 190);
  }
  return body;
}

// One day metric, in windows of 89 days (Facebook's limit is 90). Facebook's day ends at midnight Pacific
// time; end_time is that moment, so the day is the date 24 hours before it.
async function pageMetric(http: HttpFetch, pageId: string, token: string, metric: string, from: string, to: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let since = from; since <= to; since = addDays(since, 89)) {
    const until = addDays(since, 89) > addDays(to, 1) ? addDays(to, 1) : addDays(since, 89);
    const body = await graph(http, `${pageId}/insights?metric=${metric}&period=day&since=${since}&until=${until}`, token);
    const series = ((body.data ?? []) as { name?: string; values?: { value?: unknown; end_time?: string }[] }[]).find((d) => d.name === metric);
    for (const v of series?.values ?? []) {
      const end = Date.parse(String(v.end_time ?? ""));
      if (Number.isFinite(end)) out.set(new Date(end - DAY).toISOString().slice(0, 10), num(v.value));
    }
  }
  return out;
}

// D-102: `videoFrom` is the start date: every video since then is listed with its lifetime numbers, even when only
// the last days' daily numbers are read again.
async function facebookPage(http: HttpFetch, channel: StatsChannel, pageId: string, token: string, fromWanted: string, to: string, metrics: Record<string, string>, videoFrom: string): Promise<{ days: DayRow[]; videos: VideoRow[]; followers?: number }> {
  // Facebook keeps Page insights for 2 years; asking for older days is refused
  const from = fromWanted < addDays(to, -725) ? addDays(to, -725) : fromWanted;
  let views: Map<string, number> | undefined;
  let lastError = "";
  // the metric that worked last time first
  const names = metrics["facebook views"] === "page_impressions" ? ["page_impressions", "page_media_view"] : ["page_media_view", "page_impressions"];
  for (const metric of names) {
    try {
      views = await pageMetric(http, pageId, token, metric, from, to);
      metrics["facebook views"] = metric;
      break;
    } catch (error) {
      if (isNetworkError(error) || (error instanceof ReadError && error.setup)) throw error;
      lastError = error instanceof Error ? error.message : String(error);
      // Facebook's rate limits (4, 17, 32, 613) and its own short outages: the next hour tries again
      if (/\((4|17|32|613|1|2)\)/.test(lastError)) break;
      // otherwise a metric name Meta no longer knows: try the next
    }
  }
  if (views === undefined) throw new ReadError(`Facebook gave no Views (${lastError || "no answer"}).`);
  const follows = await pageMetric(http, pageId, token, "page_daily_follows_unique", from, to).catch((e) => (isNetworkError(e) ? Promise.reject(e) : new Map<string, number>()));
  const unfollows = await pageMetric(http, pageId, token, "page_daily_unfollows_unique", from, to).catch((e) => (isNetworkError(e) ? Promise.reject(e) : new Map<string, number>()));
  const page = await graph(http, `${pageId}?fields=followers_count,fan_count`, token).catch((e): Record<string, unknown> => { if (isNetworkError(e)) throw e; return {}; });
  const followers = num(page.followers_count) || num(page.fan_count) || undefined;
  const days: DayRow[] = [...views.entries()].filter(([d]) => d >= from && d <= to).map(([date, v]) => ({ date, channel, views: v, ...(follows.has(date) ? { follows: follows.get(date)! } : {}), ...(unfollows.has(date) ? { unfollows: unfollows.get(date)! } : {}) }));
  // reels posted since the start date: lifetime plays (replays counted, as the app counts), follows, watch time
  const videos: VideoRow[] = [];
  let after = "";
  for (let pageNo = 0; pageNo < 4; pageNo += 1) {
    const page = (fields: string) => graph(http, `${pageId}/video_reels?fields=${fields}&limit=50${after ? `&after=${encodeURIComponent(after)}` : ""}`, token);
    // with likes and comments; without them if Facebook refuses those fields
    const body = await page("id,description,created_time,permalink_url,likes.summary(true).limit(0),comments.summary(true).limit(0)")
      .catch((e): Promise<Record<string, unknown>> => { if (isNetworkError(e)) throw e; return page("id,description,created_time,permalink_url"); })
      .catch((e): Record<string, unknown> => { if (isNetworkError(e)) throw e; return {}; });
    const list = (body.data ?? []) as { id?: string; description?: string; created_time?: string; permalink_url?: string; likes?: { summary?: { total_count?: unknown } }; comments?: { summary?: { total_count?: unknown } } }[];
    for (const r of list) {
      if (typeof r.id !== "string" || !/^\d+$/.test(r.id) || String(r.created_time ?? "").slice(0, 10) < videoFrom) continue;
      videos.push({ channel, id: r.id, title: String(r.description ?? "").replace(/\s+/g, " ").slice(0, 140), created: String(r.created_time ?? ""), views: 0, ...(r.permalink_url ? { url: r.permalink_url.startsWith("http") ? r.permalink_url : `https://www.facebook.com${r.permalink_url}` } : {}), ...(r.likes?.summary?.total_count !== undefined ? { likes: num(r.likes.summary.total_count) } : {}), ...(r.comments?.summary?.total_count !== undefined ? { comments: num(r.comments.summary.total_count) } : {}) });
    }
    after = String(((body.paging ?? {}) as { cursors?: { after?: string } }).cursors?.after ?? "");
    if (list.length < 50 || after === "" || list.some((r) => String(r.created_time ?? "").slice(0, 10) < videoFrom)) break;
  }
  for (const v of videos.slice(0, 80)) {
    const get = async (metricsList: string): Promise<Map<string, number>> => {
      const body = await graph(http, `${v.id}/video_insights?metric=${metricsList}`, token);
      return new Map(((body.data ?? []) as { name?: string; values?: { value?: unknown }[] }[]).map((d) => [String(d.name), num(d.values?.[0]?.value)]));
    };
    let m: Map<string, number>;
    try {
      m = await get("fb_reels_total_plays,post_video_followers,post_video_avg_time_watched");
    } catch (error) {
      if (isNetworkError(error)) throw error;
      m = new Map();
      for (const one of ["fb_reels_total_plays", "blue_reels_play_count", "post_video_followers", "post_video_avg_time_watched"]) {
        try {
          for (const [k, val] of await get(one)) m.set(k, val);
        } catch (e) {
          if (isNetworkError(e)) throw e;
        }
      }
    }
    v.views = m.get("fb_reels_total_plays") ?? m.get("blue_reels_play_count") ?? 0;
    if (m.has("post_video_followers")) v.follows = m.get("post_video_followers")!;
    if (m.has("post_video_avg_time_watched")) v.avgSeconds = Math.round(m.get("post_video_avg_time_watched")! / 1000);
  }
  return { days, videos, ...(followers !== undefined ? { followers } : {}) };
}

// ---- YouTube ----

async function youtubeChannel(http: HttpFetch, channel: StatsChannel, c: NonNullable<PublishCredentials["youtube"]>, from: string, to: string, videoFrom: string, audienceDue = false): Promise<{ days: DayRow[]; videos: VideoRow[]; followers?: number; lifetime?: number; audience?: Audience }> {
  let auth: string;
  try {
    auth = await googleAccessToken(c, http);
  } catch (error) {
    if (isNetworkError(error)) throw error;
    throw new ReadError("YouTube sign-in failed.", true);
  }
  const get = async (url: string): Promise<Record<string, unknown>> => {
    const r = await http(url, { method: "GET", headers: { authorization: `Bearer ${auth}` }, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new ReadError(`YouTube ${r.status}.`, r.status === 401 || r.status === 403);
    return (await r.json()) as Record<string, unknown>;
  };
  const ch = await get("https://www.googleapis.com/youtube/v3/channels?part=statistics&mine=true");
  const stats = (((ch.items ?? []) as { statistics?: { subscriberCount?: unknown; viewCount?: unknown } }[])[0] ?? {}).statistics;
  const followers = stats?.subscriberCount !== undefined ? num(stats.subscriberCount) : undefined;
  const lifetime = stats?.viewCount !== undefined ? num(stats.viewCount) : undefined;
  let daily;
  try {
    daily = await report(http, auth, { startDate: from, endDate: to, dimensions: "day", metrics: "views,subscribersGained,subscribersLost", sort: "day" });
  } catch (error) {
    if (isNetworkError(error)) throw error;
    throw new ReadError(`YouTube Analytics: ${clean(error instanceof Error ? error.message : "error")}`, /40[13]/.test(String(error)));
  }
  const [di, vi, gi, li] = ["day", "views", "subscribersGained", "subscribersLost"].map((n) => column(daily, n)) as [number, number, number, number];
  const days: DayRow[] = (daily.rows ?? []).map((row) => ({ date: String(row[di]), channel, views: num(row[vi]), follows: num(row[gi]), unfollows: num(row[li]) })).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date));
  const videos: VideoRow[] = [];
  try {
    const ask = (metrics: string) => report(http, auth, { startDate: videoFrom, endDate: to, dimensions: "video", metrics, sort: "-views", maxResults: "50" });
    // with likes, comments and shares; without them if YouTube refuses the longer report
    const vrep = await ask("views,subscribersGained,averageViewDuration,likes,comments,shares").catch((e: unknown) => {
      if (isNetworkError(e)) throw e;
      return ask("views,subscribersGained,averageViewDuration");
    });
    const [idI, vI, sI, aI, lI, cI, shI] = ["video", "views", "subscribersGained", "averageViewDuration", "likes", "comments", "shares"].map((n) => column(vrep, n)) as [number, number, number, number, number, number, number];
    for (const row of vrep.rows ?? []) {
      const id = String(row[idI] ?? "");
      if (/^[\w-]{6,20}$/.test(id)) videos.push({ channel, id, title: id, created: "", views: num(row[vI]), follows: num(row[sI]), avgSeconds: Math.round(num(row[aI])), url: `https://youtu.be/${id}`, ...(lI >= 0 ? { likes: num(row[lI]), comments: num(row[cI]), shares: num(row[shI]) } : {}) });
    }
    for (let i = 0; i < videos.length; i += 50) {
      const part = videos.slice(i, i + 50);
      const body = await get(`https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${part.map((v) => v.id).join(",")}`);
      for (const item of (body.items ?? []) as { id?: string; snippet?: { title?: string; publishedAt?: string } }[]) {
        const v = part.find((x) => x.id === item.id);
        if (v) {
          v.title = String(item.snippet?.title ?? v.id).slice(0, 140);
          v.created = String(item.snippet?.publishedAt ?? "");
        }
      }
    }
  } catch (error) {
    if (isNetworkError(error)) throw error;
    // the video list is a bonus; the daily numbers stand
  }
  // D-105: once a day, the last 28 days' audience (like Windsor's YouTube tables); a bonus like the video list
  let audience: Audience | undefined;
  if (audienceDue) {
    try {
      audience = await youtubeAudience(http, auth, to);
    } catch (error) {
      if (isNetworkError(error)) throw error;
    }
  }
  return { days, videos, ...(followers !== undefined ? { followers } : {}), ...(lifetime !== undefined ? { lifetime } : {}), ...(audience !== undefined ? { audience } : {}) };
}

async function youtubeAudience(http: HttpFetch, auth: string, to: string): Promise<Audience> {
  const startDate = new Date(Date.parse(`${to}T00:00:00Z`) - 27 * 86_400_000).toISOString().slice(0, 10);
  const rows = async (dimensions: string, metrics: string, extra: Record<string, string> = {}): Promise<unknown[][]> => (await report(http, auth, { startDate, endDate: to, dimensions, metrics, ...extra })).rows ?? [];
  const traffic = (await rows("insightTrafficSourceType", "views", { sort: "-views" })).map((r) => ({ source: String(r[0]), views: num(r[1]) })).slice(0, 8);
  const countries = (await rows("country", "views", { sort: "-views", maxResults: "8" })).map((r) => ({ country: String(r[0]), views: num(r[1]) }));
  const ages = (await rows("ageGroup,gender", "viewerPercentage")).map((r) => ({ age: String(r[0]).replace(/^age/, ""), gender: String(r[1]), percent: Math.round(num(r[2]) * 10) / 10 })).filter((a) => a.percent > 0);
  return { date: to, traffic, countries, ages };
}

// ---- TikTok ----

// D-101: the TikTok handle each sign-in must belong to. The share links of the account's videos carry the handle;
// a sign-in made while the browser was logged in to the other account reads (and would post to) the wrong one.
export const TIKTOK_HANDLES = { "battle-atlas": "battleatlas.official", "ai-atlas": "aiatlas.mm" } as const;

export function tiktokHandle(videos: { url?: string }[]): string | undefined {
  for (const v of videos) {
    const m = /^https:\/\/(?:www\.)?tiktok\.com\/@([\w.]+)\//.exec(v.url ?? "");
    if (m) return m[1].toLowerCase();
  }
  return undefined;
}

async function tiktokAccount(http: HttpFetch, channel: StatsChannel, c: TikTokCreds, who: "battle-atlas" | "ai-atlas"): Promise<{ videos: VideoRow[]; followers: number }> {
  let auth: string;
  try {
    auth = await tiktokToken(c, who, http);
  } catch (error) {
    if (isNetworkError(error)) throw error;
    throw new ReadError("TikTok sign-in failed.", true);
  }
  const call = async (url: string, body?: object): Promise<Record<string, unknown>> => {
    const r = await http(url, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${auth}`, ...(body ? { "content-type": "application/json; charset=UTF-8" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000) });
    const v = (await r.json().catch(() => ({}))) as { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
    const code = v.error?.code ?? (r.ok ? "ok" : String(r.status));
    if (code !== "ok") throw new ReadError(`TikTok: ${clean(`${code} ${v.error?.message ?? ""}`)}`, /scope|access_token|permission/i.test(code));
    return v.data ?? {};
  };
  const user = await call(`${TIKTOK_API}/user/info/?fields=follower_count,video_count`);
  const followers = num(((user.user ?? {}) as { follower_count?: unknown }).follower_count);
  const videos: VideoRow[] = [];
  let cursor: number | undefined;
  for (let pageNo = 0; pageNo < 10; pageNo += 1) {
    const data = await call(`${TIKTOK_API}/video/list/?fields=id,title,video_description,create_time,view_count,like_count,comment_count,share_count,share_url`, { max_count: 20, ...(cursor !== undefined ? { cursor } : {}) });
    for (const v of (data.videos ?? []) as { id?: string; title?: string; video_description?: string; create_time?: number; view_count?: number; like_count?: number; comment_count?: number; share_count?: number; share_url?: string }[]) {
      if (typeof v.id !== "string") continue;
      videos.push({ channel, id: v.id, title: String(v.title || v.video_description || "").replace(/\s+/g, " ").slice(0, 140), created: v.create_time ? new Date(v.create_time * 1000).toISOString() : "", views: num(v.view_count), ...(typeof v.share_url === "string" && v.share_url.startsWith("https://") ? { url: v.share_url } : {}), ...(v.like_count !== undefined ? { likes: num(v.like_count), comments: num(v.comment_count), shares: num(v.share_count) } : {}) });
    }
    if (data.has_more !== true) break;
    cursor = num(data.cursor);
  }
  const handle = tiktokHandle(videos);
  if (handle !== undefined && handle !== TIKTOK_HANDLES[who]) {
    throw new ReadError(`TikTok: ဒီ sign-in က @${handle} ဖြစ်နေတယ်၊ @${TIKTOK_HANDLES[who]} မဟုတ်ဘူး (setup/setup-tiktok.cmd ပြန် run၊ @${TIKTOK_HANDLES[who]} နဲ့ log in)`, true, true);
  }
  return { videos, followers };
}

// TikTok daily views from the daily snapshots: the views added between one day's snapshot and the next day's.
export function tiktokDays(dataDir: string): DayRow[] {
  const snaps = readJsonLines<TikTokSnap>(tiktokFile(dataDir)).filter((r) => r.type === "tiktok");
  const last = new Map<string, TikTokSnap>();
  for (const s of snaps) last.set(`${s.channel}:${s.date}`, s); // the newest snapshot of a day wins
  const out: DayRow[] = [];
  for (const s of last.values()) {
    const prev = last.get(`${s.channel}:${addDays(s.date, -1)}`);
    if (prev !== undefined) out.push({ date: prev.date, channel: s.channel, views: Math.max(0, s.total - prev.total), followers: s.followers, follows: Math.max(0, s.followers - prev.followers) });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// ---- the run ----

// D-099 (owner, 2026-12-13): every hour, day and night. Facebook's and YouTube's day numbers still settle a day or
// two late, but the follower totals, each video's views and YouTube's lifetime views are live. At most once in 55
// minutes; a moved start date reads everything again at once.
export function statsDue(dataDir: string, now: Date): boolean {
  if (!readStatsSettings(dataDir).enabled) return false;
  const last = statsRuns(dataDir).at(-1);
  if (last === undefined) return true;
  const file = readStats(dataDir);
  if (file !== undefined && file.start !== readStatsSettings(dataDir).start) return true;
  return now.getTime() - Date.parse(last.time) >= 55 * 60_000;
}

function readPageIds(dataDir: string): { ba: string; aia: string } {
  try {
    const s = JSON.parse(readFileSync(join(dataDir, "publish-settings.json"), "utf8").replace(/^﻿/, "")) as { facebook?: { pageId?: string; aiAtlasPageId?: string } };
    const ok = (v: unknown) => (typeof v === "string" && /^\d{5,30}$/.test(v) ? v : "");
    return { ba: ok(s.facebook?.pageId), aia: ok(s.facebook?.aiAtlasPageId) };
  } catch {
    return { ba: "", aia: "" };
  }
}

export async function readChannelStats(dataDir: string, creds: PublishCredentials, http: HttpFetch, now: Date): Promise<{ file: StatsFile; ok: StatsChannel[]; problems: Problem[] }> {
  const settings = readStatsSettings(dataDir);
  const old = readStats(dataDir);
  const to = jstDate(now.getTime() - DAY); // yesterday: today is not finished
  const metrics: Record<string, string> = { ...(old?.metrics ?? {}) };
  const ok: StatsChannel[] = [];
  const problems: Problem[] = [];
  const fresh: { channel: StatsChannel; days: DayRow[]; videos: VideoRow[]; followers?: number; lifetime?: number; audience?: Audience }[] = [];
  const audienceDue = (ch: StatsChannel) => old?.audience?.[ch]?.date !== to;
  const wrong = new Set<StatsChannel>(); // signed in to another account: what it had is dropped, not kept
  // a channel read before only needs its last 7 days again (numbers settle for a few days); a new one starts at the start date
  // (a moved start date reads everything again)
  const sameStart = old?.start === settings.start;
  const fromFor = (ch: StatsChannel) => (sameStart && old?.read[ch] ? (addDays(to, -7) > settings.start ? addDays(to, -7) : settings.start) : settings.start);
  const attempt = async (channel: StatsChannel, missing: string | undefined, run: () => Promise<{ days: DayRow[]; videos: VideoRow[]; followers?: number; lifetime?: number }>) => {
    if (missing !== undefined) {
      problems.push({ channel, text: missing, setup: true });
      return;
    }
    try {
      fresh.push({ channel, ...(await run()) });
      ok.push(channel);
    } catch (error) {
      if (isNetworkError(error)) throw error;
      problems.push({ channel, text: clean(error instanceof Error ? error.message : "error"), ...(error instanceof ReadError && error.setup ? { setup: true } : {}) });
      if (error instanceof ReadError && error.wrongAccount) wrong.add(channel);
    }
  };
  const pages = readPageIds(dataDir);
  await attempt("fb-ba", !pages.ba || !creds.facebook ? "Facebook sign-in မရှိသေး (setup/setup-facebook.cmd)" : undefined, () => facebookPage(http, "fb-ba", pages.ba, creds.facebook!.pageToken, fromFor("fb-ba"), to, metrics, settings.start));
  await attempt("fb-aia", !pages.aia || !creds.facebookAiAtlas ? "Facebook sign-in မရှိသေး (setup/setup-facebook.cmd)" : undefined, () => facebookPage(http, "fb-aia", pages.aia, creds.facebookAiAtlas!.pageToken, fromFor("fb-aia"), to, metrics, settings.start));
  await attempt("yt-mm", creds.youtubeMy ? undefined : "YouTube Myanmar sign-in မရှိသေး (setup/setup-youtube-myanmar.cmd)", () => youtubeChannel(http, "yt-mm", creds.youtubeMy!, fromFor("yt-mm"), to, settings.start, audienceDue("yt-mm")));
  await attempt("yt-en", creds.youtube ? undefined : "YouTube sign-in မရှိသေး (setup/setup-youtube.cmd)", () => youtubeChannel(http, "yt-en", creds.youtube!, fromFor("yt-en"), to, settings.start, audienceDue("yt-en")));
  for (const [channel, who] of [["tt-ba", "battle-atlas"], ["tt-aia", "ai-atlas"]] as const) {
    await attempt(channel, creds.tiktok?.accounts[who] ? undefined : "TikTok sign-in မရှိသေး (setup/setup-tiktok.cmd)", async () => {
      const t = await tiktokAccount(http, channel, creds.tiktok!, who);
      appendFileSync(tiktokFile(dataDir), `${JSON.stringify({ type: "tiktok", date: jstDate(now.getTime()), channel, followers: t.followers, total: t.videos.reduce((n, v) => n + v.views, 0), videos: t.videos.length } satisfies TikTokSnap)}\n`, "utf8");
      return { days: [], videos: t.videos, followers: t.followers };
    });
  }
  // merge: fresh days replace old ones of the same channel and date; a channel not read keeps what it had
  const days = new Map<string, DayRow>();
  for (const d of sameStart ? (old?.days ?? []) : []) if (!d.channel.startsWith("tt-")) days.set(`${d.channel}:${d.date}`, d);
  for (const f of fresh) for (const d of f.days) days.set(`${d.channel}:${d.date}`, d);
  for (const d of tiktokDays(dataDir)) if (!wrong.has(d.channel)) days.set(`${d.channel}:${d.date}`, d);
  const readNow = new Set(fresh.map((f) => f.channel));
  const videos = [...(old?.videos ?? []).filter((v) => !readNow.has(v.channel) && !wrong.has(v.channel)), ...fresh.flatMap((f) => f.videos)];
  const followers: Partial<Record<StatsChannel, number>> = { ...(old?.followers ?? {}) };
  for (const ch of wrong) delete followers[ch];
  for (const f of fresh) if (f.followers !== undefined) followers[f.channel] = f.followers;
  const lifetime: Partial<Record<StatsChannel, number>> = { ...(old?.lifetime ?? {}) };
  for (const f of fresh) if (f.lifetime !== undefined) lifetime[f.channel] = f.lifetime;
  const audience: Partial<Record<StatsChannel, Audience>> = { ...(old?.audience ?? {}) };
  for (const f of fresh) if (f.audience !== undefined) audience[f.channel] = f.audience;
  // days before a channel's first view or follow are left out (the start date reaches back before the channels began)
  const first = new Map<StatsChannel, string>();
  for (const d of [...days.values()].sort((a, b) => a.date.localeCompare(b.date))) if ((d.views > 0 || (d.follows ?? 0) > 0) && !first.has(d.channel)) first.set(d.channel, d.date);
  const read: Partial<Record<StatsChannel, string>> = { ...(old?.read ?? {}) };
  for (const ch of ok) read[ch] = now.toISOString();
  for (const ch of wrong) delete read[ch];
  const file: StatsFile = {
    version: 1,
    updatedAt: now.toISOString(),
    source: "company",
    start: settings.start,
    days: [...days.values()].filter((d) => first.has(d.channel) && d.date >= first.get(d.channel)!).sort((a, b) => a.date.localeCompare(b.date) || a.channel.localeCompare(b.channel)),
    videos: videos.sort((a, b) => b.views - a.views),
    followers,
    lifetime,
    ...(Object.keys(audience).length > 0 ? { audience } : {}),
    metrics,
    read,
    problems,
  };
  return { file, ok, problems };
}

function writeStats(dataDir: string, file: StatsFile): string {
  const text = `${JSON.stringify(file, null, 1)}\n`;
  mkdirSync(dataDir, { recursive: true });
  const tmp = `${statsFile(dataDir)}.tmp`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, statsFile(dataDir));
  return text;
}

// The numbers file to the private repo's stats branch (GitHub contents API, one file, only when it changed).
export async function pushStats(http: HttpFetch, token: string, gh: StatsSettings["github"], text: string, date: string): Promise<"pushed" | "same"> {
  const url = `https://api.github.com/repos/${gh.repo}/contents/${gh.path}`;
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "capy-company" };
  const got = await http(`${url}?ref=${encodeURIComponent(gh.branch)}`, { method: "GET", headers, signal: AbortSignal.timeout(30_000) });
  let sha: string | undefined;
  if (got.ok) {
    const v = (await got.json()) as { sha?: string; content?: string };
    sha = v.sha;
    if (typeof v.content === "string" && Buffer.from(v.content.replace(/\s/g, ""), "base64").toString("utf8") === text) return "same";
  } else if (got.status !== 404) {
    throw new Error(`GitHub ${got.status}${got.status === 401 ? " (token expired or wrong)" : got.status === 403 ? " (token has no write access to this repository)" : ""}`);
  }
  const put = await http(url, { method: "PUT", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ message: `stats ${date}`, content: Buffer.from(text, "utf8").toString("base64"), branch: gh.branch, ...(sha ? { sha } : {}) }), signal: AbortSignal.timeout(30_000) });
  if (!put.ok) throw new Error(`GitHub ${put.status} on save`);
  return "pushed";
}

export async function statsStep(eventLog: string, creds: PublishCredentials, http: HttpFetch, now: Date): Promise<Run | undefined> {
  const dataDir = dirname(eventLog);
  // the GitHub token was given after today's numbers were read: send the file that is already there, without
  // reading the platforms again
  const lastToday = statsRuns(dataDir).filter((r) => r.date === jstDate(now.getTime())).at(-1);
  if (creds.githubStats !== undefined && lastToday?.pushed === "no-token" && lastToday.ok.length > 0 && readStats(dataDir) !== undefined) {
    const run: Run = { ...lastToday, time: now.toISOString(), pushed: "no-token" };
    try {
      run.pushed = await pushStats(http, creds.githubStats.token, readStatsSettings(dataDir).github, readFileSync(statsFile(dataDir), "utf8"), run.date);
    } catch (error) {
      if (isNetworkError(error)) throw error;
      run.pushed = "failed";
      run.pushError = clean(error instanceof Error ? error.message : "error");
    }
    appendFileSync(runsFile(dataDir), `${JSON.stringify(run)}\n`, "utf8");
    return run;
  }
  if (!statsDue(dataDir, now)) return undefined;
  const { file, ok, problems } = await readChannelStats(dataDir, creds, http, now);
  const text = writeStats(dataDir, file);
  const settings = readStatsSettings(dataDir);
  const run: Run = { type: "run", time: now.toISOString(), date: jstDate(now.getTime()), ok, problems, pushed: "no-token" };
  if (creds.githubStats !== undefined && ok.length > 0) {
    try {
      run.pushed = await pushStats(http, creds.githubStats.token, settings.github, text, run.date);
    } catch (error) {
      if (isNetworkError(error)) throw error;
      run.pushed = "failed";
      run.pushError = clean(error instanceof Error ? error.message : "error");
    }
  }
  appendFileSync(runsFile(dataDir), `${JSON.stringify(run)}\n`, "utf8");
  if (ok.length > 0 && statsRuns(dataDir).filter((r) => r.ok.length > 0).length === 1) {
    queueNotice(dataDir, "insights", "stats-first", `📊 Company က channel ဂဏန်းတွေကို ကိုယ်တိုင် စဖတ်ပါပြီ (${ok.map((c) => CHANNEL_NAMES[c]).join("၊ ")})။${problems.length ? `\nမဖတ်ရသေးတာ: ${problems.map((p) => `${CHANNEL_NAMES[p.channel]} — ${p.text}`).join("; ")}` : ""}`, now);
  }
  if (run.pushed === "failed") queueNotice(dataDir, "insights", `stats-push:${run.date}`, `⚠️ ဂဏန်းဖိုင်ကို GitHub ဆီ မပို့နိုင်ပါ (${run.pushError ?? ""})။ Channels HQ က ယမန်နေ့ ဂဏန်းနဲ့ပဲ ပြနေမယ်။`, now);
  return run;
}

// For the phone status: what the company could read last time.
export function statsLine(dataDir: string): string {
  const run = statsRuns(dataDir).at(-1);
  if (run === undefined) return "📊 Channel ဂဏန်း: မဖတ်ရသေး (မနက် ၅:၃၀ နောက်ပိုင်း online ဖြစ်ရင် ဖတ်မယ်)";
  const mark = (c: StatsChannel) => (run.ok.includes(c) ? "✅" : "—");
  const push = { pushed: "GitHub ✅", same: "GitHub ✅", "no-token": "GitHub — (setup/setup-github-stats.cmd)", failed: "GitHub ⚠️", off: "" }[run.pushed];
  return `📊 ဂဏန်း (${msToJst(Date.parse(run.time)).slice(5, 16).replace("T", " ")}): FB BA ${mark("fb-ba")} · FB AIA ${mark("fb-aia")} · YT MM ${mark("yt-mm")} · YT EN ${mark("yt-en")} · TT BA ${mark("tt-ba")} · TT AIA ${mark("tt-aia")} · ${push}`;
}
