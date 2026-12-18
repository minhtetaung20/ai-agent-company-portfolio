// AI Atlas autopilot (D-103, owner 2026-12-15): the company runs AI Atlas Myanmar (Facebook Page + TikTok) by
// itself, with the owner only approving.
//
//   every week (and when switched on)  read the real ElevenLabs balance → keep Battle Atlas's share (Battle Atlas
//        is made by the owner with Claude in chat and is the main channel: two 10-15 minute videos a month, owner
//        2026-12-15: its long videos still to make before the reset, from the content plan, plus a little for small
//        extra parts) → what AI Atlas may use → videos a week and
//        the days (also capped by the API money for AI Atlas) → the content plan follows it → weekly report
//   the day before each posting day    the title report (plan card) — only when the credits still cover a video
//   Approve → voice (the live balance is checked again) → video → review → Approve → Facebook at its time +
//        TikTok inbox draft (autoPost)
//   24-30 h after a post                how it did, from the company's own numbers
// Nothing here calls Claude; the numbers come from ElevenLabs' own API (read only) and the company's files.

import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DECISION_VERSION, readAutopilot, readAutopilotState, autopilotStateFile, type AutopilotDecision, type AutopilotSettings, type AutopilotState } from "./aia-autopilot-settings.ts";
import { readStats, type VideoRow } from "./channel-stats.ts";
import { monthOf, planFor } from "./content-plan.ts";
import { readJsonLines } from "./jsonl.ts";
import { spendRows, type ElevenLabsAccount } from "./provider-credits.ts";
import { jstToMs, msToJst, reviewViews } from "./review.ts";

const DAY_MS = 86_400_000;
export const BATTLE_LONG_VIDEO_CHARACTERS = 30_000; // English + Burmese narration of one long Battle Atlas video
export const BATTLE_EXTRA_CHARACTERS = 1_500; // small extra Battle Atlas parts between its long videos; never AI Atlas's
export const DEFAULT_VIDEO_CHARACTERS = 1_400; // a 75-90 s script (about 1,000) plus room for one remake
export const API_USD_PER_VIDEO = 0.15; // plan + checks + understanding the owner, measured 0.05-0.12
// Which days for how many videos a week (Saturday and Thursday did best so far; spread the rest).
export const DAYS_FOR: Record<number, string[]> = {
  0: [],
  1: ["Sat"],
  2: ["Thu", "Sat"],
  3: ["Mon", "Thu", "Sat"],
  4: ["Mon", "Wed", "Fri", "Sat"],
  5: ["Mon", "Tue", "Thu", "Fri", "Sat"],
  6: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  7: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
};

const addDays = (date: string, n: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
export function weekOf(date: string): string {
  return addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
}
const jstDate = (ms: number): string => msToJst(ms).slice(0, 10);

function writeState(dataDir: string, state: AutopilotState): void {
  writeFileSync(autopilotStateFile(dataDir), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}
function log(dataDir: string, row: Record<string, unknown>): void {
  appendFileSync(join(dataDir, "aia-autopilot.jsonl"), `${JSON.stringify(row)}\n`, "utf8");
}

// ---- ElevenLabs: what AI Atlas may use ----

export type VoiceBudget = {
  left: number;
  limit: number;
  resetsOn: string;
  daysLeft: number;
  companyUsed: number; // AI Atlas (the company) this cycle
  battleUsed: number; // everything else this cycle: Battle Atlas made in chat
  battleReserve: number;
  aiAtlasCan: number;
  expected: number; // what one AI Atlas video really takes
  perVideo: number; // the same with room for a remake, to count videos ahead
  videos: number;
};

// The cycle started one month before the reset date.
export function cycleStart(resetsOn: string): string {
  const [y, m, d] = resetsOn.split("-").map(Number) as [number, number, number];
  const prev = new Date(Date.UTC(y, m - 2, 1));
  const last = new Date(Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth() + 1, 0)).getUTCDate();
  return `${prev.toISOString().slice(0, 7)}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

// Characters one AI Atlas video really takes (the last five); a default before any.
export function expectedCharacters(dataDir: string): number {
  const used = spendRows(dataDir).filter((r) => r.provider === "elevenlabs" && r.job.startsWith("AI Atlas")).slice(-5).map((r) => r.actual ?? r.estimated);
  if (used.length === 0) return Math.round(DEFAULT_VIDEO_CHARACTERS / 1.25);
  return Math.max(700, Math.round(used.reduce((a, b) => a + b, 0) / used.length));
}
// With room for one remake: used to count how many videos fit.
export function perVideoCharacters(dataDir: string): number {
  return Math.max(900, Math.round(expectedCharacters(dataDir) * 1.25));
}

// Battle Atlas long videos still to make in the months the rest of this cycle touches (from the content plan).
export function battleVideosLeft(dataDir: string, today: string, resetsOn: string): number {
  const months = new Set<string>();
  for (let d = today; d < resetsOn; d = addDays(d, 1)) months.add(d.slice(0, 7));
  let left = 0;
  for (const m of months) {
    const p = planFor(dataDir, m);
    left += Math.max(0, p.battleAtlas.longVideos - p.battleAtlas.done);
  }
  return left;
}

export function companyVoiceSince(dataDir: string, since: string): number {
  return spendRows(dataDir).filter((r) => r.provider === "elevenlabs" && jstDate(Date.parse(r.time)) >= since).reduce((s, r) => s + (r.actual ?? r.estimated), 0);
}

export function voiceBudget(dataDir: string, account: ElevenLabsAccount, now: Date): VoiceBudget {
  const today = jstDate(now.getTime());
  const resetsOn = account.resetsOn ?? `${addDays(`${monthOf(now)}-01`, 32).slice(0, 7)}-01`;
  const start = cycleStart(resetsOn);
  const daysLeft = Math.max(1, Math.ceil((Date.parse(`${resetsOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS));
  const companyUsed = companyVoiceSince(dataDir, start);
  const battleUsed = Math.max(0, account.used - companyUsed);
  // Battle Atlas first: its long videos still to make before the reset, and a little for small extra parts
  const battleReserve = Math.min(account.left, battleVideosLeft(dataDir, today, resetsOn) * BATTLE_LONG_VIDEO_CHARACTERS + BATTLE_EXTRA_CHARACTERS);
  const aiAtlasCan = Math.max(0, account.left - battleReserve);
  const expected = expectedCharacters(dataDir);
  const perVideo = perVideoCharacters(dataDir);
  // the last video of a cycle may use the remake room: a video counts when its real size fits
  const videos = aiAtlasCan < expected ? 0 : Math.max(1, Math.floor(aiAtlasCan / perVideo));
  return { left: account.left, limit: account.limit, resetsOn, daysLeft, companyUsed, battleUsed, battleReserve, aiAtlasCan, expected, perVideo, videos };
}

// The live check before a voice is made (with the balance read right then).
export function voiceAllowed(budget: VoiceBudget, characters: number): { ok: boolean; reason: string } {
  if (characters > budget.aiAtlasCan) {
    return { ok: false, reason: `ElevenLabs ${budget.left.toLocaleString("en-US")} ကျန်တယ်၊ Battle Atlas အတွက် ${budget.battleReserve.toLocaleString("en-US")} ချန်ရလို့ AI Atlas သုံးလို့ရတာ ${budget.aiAtlasCan.toLocaleString("en-US")} ပဲ ရှိတယ် (ဒီ video ${characters.toLocaleString("en-US")} လိုတယ်)။ ${budget.resetsOn} မှာ ပြန်ပြည့်မယ်။` };
  }
  return { ok: true, reason: `${characters} of ${budget.aiAtlasCan} AI Atlas characters` };
}

// ---- Claude API money for AI Atlas ----

export function apiSpentThisMonth(dataDir: string, now: Date): number {
  const month = monthOf(now);
  let micros = 0;
  for (const file of ["ai-atlas-plans.jsonl", "aia-understand.jsonl"]) {
    for (const r of readJsonLines<{ micros?: unknown; time?: unknown }>(join(dataDir, file))) {
      if (typeof r.micros === "number" && typeof r.time === "string" && monthOf(new Date(r.time)) === month) micros += r.micros;
    }
  }
  return micros / 1_000_000;
}

// The planner's daily limit with the autopilot on: room for a plan and a remake, inside the month's money.
export function plannerDailyCapUsd(settings: AutopilotSettings): number {
  return Math.max(0.3, Math.min(1, Math.round((settings.apiMonthlyUsd / 15) * 100) / 100));
}

// ---- the weekly decision ----

export function decideWeek(dataDir: string, budget: VoiceBudget, now: Date): AutopilotDecision & { reason: string; apiLeft: number } {
  const settings = readAutopilot(dataDir);
  const today = jstDate(now.getTime());
  // what is left is spread to the reset; at least one a week while a video still fits
  const byVoice = budget.videos > 0 ? Math.max(1, Math.floor((budget.videos * 7) / Math.max(7, budget.daysLeft))) : 0;
  const monthEnd = addDays(`${addDays(`${today.slice(0, 7)}-01`, 32).slice(0, 7)}-01`, -1);
  const monthDaysLeft = Math.max(1, Math.round((Date.parse(`${monthEnd}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS) + 1);
  const apiLeft = Math.max(0, settings.apiMonthlyUsd - apiSpentThisMonth(dataDir, now));
  const apiVideos = Math.floor(apiLeft / API_USD_PER_VIDEO);
  const byApi = apiVideos > 0 ? Math.max(1, Math.floor((apiVideos * 7) / Math.max(7, monthDaysLeft))) : 0;
  const perWeek = Math.max(0, Math.min(settings.maxPerWeek, 7, byVoice, byApi));
  const reason = perWeek === byVoice ? "ElevenLabs" : perWeek === byApi ? "API" : "max";
  const decision: AutopilotDecision = {
    perWeek,
    days: DAYS_FOR[perWeek] ?? [],
    time: settings.time,
    // the content plan's share for this calendar month: what is used already plus what AI Atlas may still use
    aiAtlasCharacters: charactersThisMonthFromSpend(dataDir, now) + budget.aiAtlasCan,
    dailyCharacters: Math.max(3000, budget.perVideo * 2),
    at: now.toISOString(),
    week: weekOf(today),
    v: DECISION_VERSION,
  };
  const state = readAutopilotState(dataDir);
  writeState(dataDir, { ...state, decision });
  log(dataDir, { type: "decision", ...decision, reason, budget, apiLeft, time: now.toISOString() });
  return { ...decision, reason, apiLeft };
}

function charactersThisMonthFromSpend(dataDir: string, now: Date): number {
  const month = monthOf(now);
  return spendRows(dataDir).filter((r) => r.provider === "elevenlabs" && r.job.startsWith("AI Atlas") && monthOf(new Date(r.time)) === month).reduce((s, r) => s + (r.actual ?? r.estimated), 0);
}

// Due when switched on without a decision yet, or once a week (Monday from 09:10 Japan time, or the first day the
// laptop is on after that).
export function weekDue(dataDir: string, now: Date): boolean {
  if (!readAutopilot(dataDir).enabled) return false;
  const state = readAutopilotState(dataDir);
  if (state.decision === undefined || state.decision.v !== DECISION_VERSION) return true;
  const jst = msToJst(now.getTime());
  if (jst.slice(11, 16) < "09:10") return false;
  return state.weekly !== weekOf(jst.slice(0, 10));
}

export function markWeekly(dataDir: string, now: Date): void {
  const state = readAutopilotState(dataDir);
  writeState(dataDir, { ...state, weekly: weekOf(jstDate(now.getTime())) });
}

const fmt = (n: number): string => Math.round(n).toLocaleString("en-US");
const short = (t: string): string => (t.length > 46 ? `${t.slice(0, 45)}…` : t);

export function weeklyReport(dataDir: string, budget: VoiceBudget, d: AutopilotDecision & { reason: string; apiLeft: number }, now: Date): string {
  const today = jstDate(now.getTime());
  const settings = readAutopilot(dataDir);
  const stats = readStats(dataDir);
  const lines = [`🧭 AI Atlas အပတ်စဉ် (${today})`];
  const plan = planFor(dataDir, today.slice(0, 7));
  if (stats !== undefined) {
    const from = addDays(today, -7);
    const follows = (ch: string) => stats.days.filter((x) => x.channel === ch && x.date >= from).reduce((s, x) => s + Math.max(0, (x.follows ?? 0) - (x.unfollows ?? 0)), 0);
    lines.push(`👥 Follower: Facebook ${fmt(stats.followers["fb-aia"] ?? 0)} (၇ ရက် +${fmt(follows("fb-aia"))}) · TikTok ${fmt(stats.followers["tt-aia"] ?? 0)} (+${fmt(follows("tt-aia"))})`);
    // one topic = the same video on Facebook and TikTok (posted within a day of each other, same opening words)
    const topics = videoTopics(stats.videos.filter((v) => (v.channel === "fb-aia" || v.channel === "tt-aia") && v.created !== "" && jstDate(Date.parse(v.created)) >= addDays(today, -14)));
    const perDay = (t: Topic) => t.views / Math.max(1, (now.getTime() - t.at) / DAY_MS);
    const ranked = topics.filter((t) => t.views > 0).sort((a, b) => perDay(b) - perDay(a));
    const both = (t: Topic) => `FB ${t.fb === undefined ? "—" : fmt(t.fb)} · TikTok ${t.tt === undefined ? "—" : fmt(t.tt)} views${t.follows ? `, +${t.follows} follow` : ""}`;
    if (ranked.length > 0) lines.push(`🔝 အကောင်းဆုံး: ${short(ranked[0]!.title)} — ${both(ranked[0]!)}`);
    if (ranked.length > 2) lines.push(`🔻 အားနည်းဆုံး: ${short(ranked.at(-1)!.title)} — ${both(ranked.at(-1)!)}`);
  }
  lines.push(`🎙 ElevenLabs: ${fmt(budget.left)}/${fmt(budget.limit)} ကျန် (${budget.resetsOn} ပြန်ပြည့်)။ Battle Atlas အတွက် ${fmt(budget.battleReserve)} ချန်ထား (ဒီလ Battle Atlas ${plan.battleAtlas.done}/${plan.battleAtlas.longVideos} ပြီး + အပိုအစိတ်အပိုင်း)၊ AI Atlas သုံးလို့ရ ${fmt(budget.aiAtlasCan)} (~${budget.videos} video, တစ်ခု ~${fmt(budget.expected)})`);
  lines.push(`💵 Claude API (AI Atlas): ဒီလ $${(settings.apiMonthlyUsd - d.apiLeft).toFixed(2)} / $${settings.apiMonthlyUsd.toFixed(2)}`);
  lines.push(d.perWeek > 0 ? `🗓 ဒီအပတ် ${d.perWeek} ပုဒ်: ${d.days.join(", ")} ${d.time} (ဂျပန်)${d.reason === "ElevenLabs" ? " — ElevenLabs credit အရ" : d.reason === "API" ? " — API ပိုက်ဆံအရ" : ""}` : `⏸ ဒီအပတ် AI Atlas video မထုတ်ပါ — ${d.reason === "API" ? "API ပိုက်ဆံ" : "ElevenLabs credit"} မလောက်လို့ (Battle Atlas share ကို မထိပါ)`);
  lines.push(settings.autoPost ? "📤 Approve ပြီးတာ Facebook မှာ အချိန်ရောက်ရင် အလိုလို တင်မယ်၊ TikTok ကို inbox draft ပို့မယ်။" : "📤 Auto-post ပိတ်ထားတယ် (test အဆင့်)။");
  return lines.join("\n");
}

type Topic = { title: string; at: number; fb?: number; tt?: number; views: number; follows: number };
const opening = (t: string): string => t.replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 14).toLowerCase();
export function videoTopics(videos: VideoRow[]): Topic[] {
  const out: Topic[] = [];
  for (const v of [...videos].sort((a, b) => a.created.localeCompare(b.created))) {
    const at = Date.parse(v.created);
    const same = out.find((t) => Math.abs(t.at - at) < 36 * 3600_000 && opening(t.title) === opening(v.title) && (v.channel === "fb-aia" ? t.fb === undefined : t.tt === undefined));
    const t = same ?? (out[out.push({ title: v.title, at, views: 0, follows: 0 }) - 1] as Topic);
    if (v.channel === "fb-aia") t.fb = v.views;
    else t.tt = v.views;
    t.views += v.views;
    t.follows += v.follows ?? 0;
  }
  return out;
}

// ---- 24 hours after a post ----

export function results24hDue(dataDir: string, now: Date): { key: string; text: string }[] {
  if (!readAutopilot(dataDir).enabled) return [];
  const sent = new Set(readAutopilotState(dataDir).reports24h ?? []);
  const stats = readStats(dataDir);
  if (stats === undefined) return [];
  const out: { key: string; text: string }[] = [];
  const posts = new Map<string, { at: number; title: string }>();
  for (const v of reviewViews(dataDir, now)) {
    if ((v.channel ?? "") !== "ai-atlas" || v.status !== "approved") continue;
    const at = jstToMs(v.publishAt);
    if (now.getTime() - at < 24 * 3600_000 || now.getTime() - at > 48 * 3600_000) continue;
    posts.set(v.requestId, { at, title: (v.title ?? v.caption).split("\n")[0] ?? v.requestId });
  }
  for (const [requestId, p] of posts) {
    if (sent.has(requestId)) continue;
    const near = (ch: string, hours: number) => stats.videos.filter((v) => v.channel === ch && v.created !== "" && Math.abs(Date.parse(v.created) - p.at) < hours * 3600_000).sort((a, b) => b.views - a.views)[0];
    const fb = near("fb-aia", 3);
    const tt = near("tt-aia", 12);
    if (fb === undefined && tt === undefined) continue;
    const typical = (ch: string, not?: string) => {
      const vs = stats.videos.filter((v) => v.channel === ch && v.id !== not).map((v) => v.views).sort((a, b) => a - b);
      return vs.length ? vs[Math.floor(vs.length / 2)]! : undefined;
    };
    const part = (name: string, v: VideoRow | undefined, mid: number | undefined) => (v === undefined ? `${name}: မတွေ့သေး` : `${name} ${fmt(v.views)} views${v.follows ? ` (+${v.follows} follow)` : ""}${mid !== undefined && mid > 0 ? ` — ပုံမှန် ${fmt(mid)} ${v.views >= mid ? "ထက် များ ✅" : "ထက် နည်း"}` : ""}`);
    out.push({ key: requestId, text: `📈 ၂၄ နာရီ: ${short(p.title)}\n• ${part("Facebook", fb, typical("fb-aia", fb?.id))}\n• ${part("TikTok", tt, typical("tt-aia", tt?.id))}` });
  }
  return out;
}

export function markResult24h(dataDir: string, key: string): void {
  const state = readAutopilotState(dataDir);
  writeState(dataDir, { ...state, reports24h: [...(state.reports24h ?? []), key].slice(-60) });
}

// One line for the Chief and the status.
export function autopilotLine(dataDir: string): string {
  const s = readAutopilot(dataDir);
  if (!s.enabled) return "AI Atlas autopilot: off.";
  const d = readAutopilotState(dataDir).decision;
  return `AI Atlas autopilot: on (auto-post ${s.autoPost ? "on" : "off"}); this week ${d ? `${d.perWeek} videos on ${d.days.join("/")} ${d.time}` : "not decided yet"}; API money ${s.apiMonthlyUsd} USD a month.`;
}

