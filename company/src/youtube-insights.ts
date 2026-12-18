// YouTube ideas (D-104), free (YouTube quota only, no Claude):
//   clip ideas  3+ days after a long Battle Atlas video (8 min or more) is out on a YouTube channel, the company reads
//               its audience-retention curve and sends the three 80-second stretches viewers held on to best
//               (against similar videos) — the best parts to cut for Facebook / TikTok shorts and extras
//   trends      every Monday: the most-watched new videos of the week on YouTube for history wars (English, Myanmar)
//               and AI (Myanmar); saved for the AI Atlas planner and sent to the phone
// State: data/youtube-insights.json; ideas: data/clip-ideas.jsonl; trends: data/trends.json.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readStats } from "./channel-stats.ts";
import { column, googleAccessToken, report } from "./insights.ts";
import type { HttpFetch, PublishCredentials } from "./publish.ts";
import { msToJst } from "./review.ts";

type State = { clipsDone?: string[]; trendsWeek?: string; clipsDay?: string };
const CLIP_SECONDS = 80;
const DAY_MS = 86_400_000;

function stateFile(dataDir: string): string {
  return join(dataDir, "youtube-insights.json");
}
function readState(dataDir: string): State {
  try {
    return JSON.parse(readFileSync(stateFile(dataDir), "utf8")) as State;
  } catch {
    return {};
  }
}
function writeState(dataDir: string, state: State): void {
  writeFileSync(stateFile(dataDir), `${JSON.stringify(state, null, 1)}\n`, "utf8");
}

// "PT12M5S" → 725
export function isoSeconds(iso: string): number {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (m === null) return 0;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
}
const mmss = (s: number): string => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

// The three best non-overlapping windows of the curve (points: [elapsed ratio 0..1, relative retention]), skipping
// the first 5% (every video's intro looks strong) and the last 3% (end screen).
export function bestWindows(points: [number, number][], durationSeconds: number, count = 3): { from: number; to: number; score: number }[] {
  if (durationSeconds < CLIP_SECONDS * 2 || points.length < 10) return [];
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  const width = CLIP_SECONDS / durationSeconds;
  const candidates: { from: number; to: number; score: number }[] = [];
  for (const [start] of sorted) {
    if (start < 0.05 || start + width > 0.97) continue;
    const inside = sorted.filter(([x]) => x >= start && x <= start + width);
    if (inside.length === 0) continue;
    candidates.push({ from: start, to: start + width, score: inside.reduce((s, [, y]) => s + y, 0) / inside.length });
  }
  const out: { from: number; to: number; score: number }[] = [];
  for (const c of candidates.sort((a, b) => b.score - a.score)) {
    if (out.some((o) => c.from < o.to && o.from < c.to)) continue;
    out.push(c);
    if (out.length >= count) break;
  }
  return out.sort((a, b) => a.from - b.from).map((w) => ({ from: Math.round(w.from * durationSeconds), to: Math.round(w.to * durationSeconds), score: Math.round(w.score * 100) / 100 }));
}

async function getJson(http: HttpFetch, url: string, token: string): Promise<Record<string, unknown>> {
  const r = await http(url, { method: "GET", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`YouTube answered ${r.status}`);
  return (await r.json()) as Record<string, unknown>;
}

// Once a day: new long videos (3+ days out) get their clip ideas. Returns the phone messages.
export async function clipIdeas(dataDir: string, creds: PublishCredentials, http: HttpFetch, now: Date): Promise<string[]> {
  const state = readState(dataDir);
  const today = msToJst(now.getTime()).slice(0, 10);
  if (state.clipsDay === today || msToJst(now.getTime()).slice(11, 16) < "10:00") return [];
  writeState(dataDir, { ...state, clipsDay: today });
  const stats = readStats(dataDir);
  if (stats === undefined) return [];
  const done = new Set(state.clipsDone ?? []);
  const messages: string[] = [];
  for (const [channel, google, name] of [["yt-en", creds.youtube, "YouTube EN"], ["yt-mm", creds.youtubeMy, "YouTube MM"]] as const) {
    if (google === undefined) continue;
    const ids = stats.videos.filter((v) => v.channel === channel && !done.has(v.id)).map((v) => v.id).slice(0, 30);
    if (ids.length === 0) continue;
    try {
      const token = await googleAccessToken(google, http);
      const details = await getJson(http, `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,snippet&id=${ids.join(",")}`, token);
      for (const item of (details.items as { id?: string; contentDetails?: { duration?: string }; snippet?: { title?: string; publishedAt?: string } }[] | undefined) ?? []) {
        const id = String(item.id ?? "");
        const seconds = isoSeconds(String(item.contentDetails?.duration ?? ""));
        const published = Date.parse(String(item.snippet?.publishedAt ?? ""));
        if (id === "" || seconds < 8 * 60) {
          if (id !== "") done.add(id); // a short: nothing to cut
          continue;
        }
        if (!(now.getTime() - published >= 3 * DAY_MS)) continue; // wait for 3 days of viewers
        const rep = await report(http, token, { startDate: msToJst(published).slice(0, 10), endDate: today, metrics: "audienceWatchRatio,relativeRetentionPerformance", dimensions: "elapsedVideoTimeRatio", filters: `video==${id}` });
        const x = column(rep, "elapsedVideoTimeRatio");
        const rel = column(rep, "relativeRetentionPerformance");
        const points = (rep.rows ?? []).map((r) => [Number(r[x]), Number(r[rel])] as [number, number]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
        const windows = bestWindows(points, seconds);
        done.add(id);
        if (windows.length === 0) continue;
        const title = String(item.snippet?.title ?? id).slice(0, 70);
        appendFileSync(join(dataDir, "clip-ideas.jsonl"), `${JSON.stringify({ channel, id, title, seconds, windows, time: now.toISOString() })}\n`, "utf8");
        messages.push(`✂️ Clip အကြံ — ${name}: "${title}"\nကြည့်သူတွေ အကောင်းဆုံး ဆက်ကြည့်ခဲ့တဲ့ အပိုင်းတွေ (Facebook/TikTok short လုပ်ဖို့):\n${windows.map((w, i) => `${i + 1}. ${mmss(w.from)} – ${mmss(w.to)}`).join("\n")}\nClaude နဲ့ ဖြတ်ချင်ရင် ဒီစာကို ပြပါ။`);
      }
    } catch (error) {
      if (error instanceof Error && /\b(401|403)\b/.test(error.message)) messages.push(`⚠️ ${name}: retention ဖတ်ခွင့် မရပါ (${error.message})။`);
    }
  }
  writeState(dataDir, { ...readState(dataDir), clipsDay: today, clipsDone: [...done].slice(-500) });
  return messages;
}

export const TREND_SEARCHES: { group: string; q: string; region: string; lang: string }[] = [
  { group: "Battle Atlas (EN)", q: "history battle documentary", region: "US", lang: "en" },
  { group: "Battle Atlas (EN)", q: "ancient war strategy", region: "US", lang: "en" },
  { group: "Battle Atlas (MM)", q: "သမိုင်း စစ်ပွဲ", region: "MM", lang: "my" },
  { group: "AI Atlas", q: "AI", region: "MM", lang: "my" },
  { group: "AI Atlas", q: "ChatGPT", region: "MM", lang: "my" },
];
export type TrendItem = { group: string; title: string; channel: string; views: number; id: string };

const weekOf = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) - ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);

// Mondays from 09:30 (or the first day the laptop is on after that). Returns the phone message.
export async function weeklyTrends(dataDir: string, creds: PublishCredentials, http: HttpFetch, now: Date): Promise<string | undefined> {
  const google = creds.youtube ?? creds.youtubeMy;
  if (google === undefined) return undefined;
  const jst = msToJst(now.getTime());
  const week = weekOf(jst.slice(0, 10));
  const state = readState(dataDir);
  if (state.trendsWeek === week || jst.slice(11, 16) < "09:30") return undefined;
  writeState(dataDir, { ...state, trendsWeek: week });
  const token = await googleAccessToken(google, http);
  const after = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const items: TrendItem[] = [];
  for (const s of TREND_SEARCHES) {
    try {
      const found = await getJson(http, `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&order=viewCount&maxResults=8&publishedAfter=${encodeURIComponent(after)}&q=${encodeURIComponent(s.q)}&regionCode=${s.region}&relevanceLanguage=${s.lang}`, token);
      const list = ((found.items as { id?: { videoId?: string }; snippet?: { title?: string; channelTitle?: string } }[] | undefined) ?? []).filter((i) => i.id?.videoId);
      if (list.length === 0) continue;
      const views = await getJson(http, `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${list.map((i) => i.id!.videoId).join(",")}`, token);
      const count = new Map(((views.items as { id?: string; statistics?: { viewCount?: string } }[] | undefined) ?? []).map((v) => [String(v.id), Number(v.statistics?.viewCount ?? 0)]));
      for (const i of list) items.push({ group: s.group, title: String(i.snippet?.title ?? "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").slice(0, 90), channel: String(i.snippet?.channelTitle ?? "").slice(0, 40), views: count.get(i.id!.videoId!) ?? 0, id: i.id!.videoId! });
    } catch {
      // the next search
    }
  }
  const audience = audienceLines(dataDir);
  if (items.length === 0) return audience.length ? audience.join("\n") : undefined;
  writeFileSync(join(dataDir, "trends.json"), `${JSON.stringify({ week, items }, null, 1)}\n`, "utf8");
  const groups = [...new Set(items.map((i) => i.group))];
  const lines = ["📈 ဒီအပတ် YouTube မှာ လူကြည့်အများဆုံး ခေါင်းစဉ်တွေ (နောက် video အကြံအတွက်)"];
  for (const g of groups) {
    const top = items.filter((i) => i.group === g).sort((a, b) => b.views - a.views).filter((i, n, all) => all.findIndex((x) => x.id === i.id) === n).slice(0, 3);
    lines.push(`\n${g}:`, ...top.map((i) => `• ${i.title} — ${i.views.toLocaleString("en-US")} views (${i.channel})`));
  }
  if (audience.length) lines.push("", ...audience);
  return lines.join("\n");
}

const SOURCE_NAMES: Record<string, string> = { YT_SEARCH: "YouTube search", SUGGESTED: "Suggested", BROWSE: "Home/Browse", SHORTS: "Shorts feed", EXT_URL: "အပြင် link", NO_LINK_OTHER: "တိုက်ရိုက်", PLAYLIST: "Playlist", NOTIFICATION: "Notification", CHANNEL: "Channel page", SUBSCRIBER: "Subscriptions", END_SCREEN: "End screen", RELATED_VIDEO: "Related" };

// D-105: who watched the YouTube channels in the last 28 days (from the company's daily read)
export function audienceLines(dataDir: string): string[] {
  const stats = readStats(dataDir);
  const out: string[] = [];
  for (const [ch, name] of [["yt-en", "YouTube EN"], ["yt-mm", "YouTube MM"]] as const) {
    const a = stats?.audience?.[ch];
    if (a === undefined) continue;
    const total = a.countries.reduce((n, c) => n + c.views, 0) || 1;
    const countries = a.countries.slice(0, 3).map((c) => `${c.country} ${Math.round((c.views / total) * 100)}%`).join(", ");
    const sources = a.traffic.slice(0, 3).map((t) => SOURCE_NAMES[t.source] ?? t.source).join(", ");
    const top = [...a.ages].sort((x, y) => y.percent - x.percent)[0];
    out.push(`👥 ${name} (၂၈ ရက်): နိုင်ငံ ${countries || "—"} · ရောက်လာပုံ ${sources || "—"}${top ? ` · အများဆုံး ${top.age} ${top.gender === "male" ? "ကျား" : top.gender === "female" ? "မ" : ""} ${top.percent}%` : ""}`);
  }
  return out;
}

// For the AI Atlas planner: this week's AI trend titles.
export function aiTrendLines(dataDir: string): string[] {
  try {
    const t = JSON.parse(readFileSync(join(dataDir, "trends.json"), "utf8")) as { items?: TrendItem[] };
    return (t.items ?? []).filter((i) => i.group === "AI Atlas").sort((a, b) => b.views - a.views).slice(0, 8).map((i) => `${i.title} (${i.views} views)`);
  } catch {
    return [];
  }
}
