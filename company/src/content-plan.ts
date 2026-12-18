// Content plan (D-086): what the company makes each month, agreed with the owner on 2026-12-08.
//
//   Battle Atlas: long, high-quality videos (10-15 min), Higgsfield only for key scenes, maps by the company.
//                 2026-12: one is done, the next near the end of the month. From 2027-01: two a month.
//   AI Atlas Myanmar: ElevenLabs only (the "Yan" voice), made by the AI Atlas studio. 2026-12: 3 a week
//                 (Mon/Thu/Sat 21:30 Japan time, from the analysis), from 2027-01: 4 a week (up to 9 possible).
//   ElevenLabs (120,000 characters a month): Battle Atlas keeps about 30,000 a long video (English + Burmese);
//                 AI Atlas may use 15,000 in 2026-12 (about 45,700 were left on 2026-12-08) and 60,000 a month
//                 from 2027-01; at most 2,000 a day (2026-12) / 3,000 a day (from 2027-01).
//   Higgsfield (3,000 credits a month): Battle Atlas only; AI Atlas uses none.
//
// The owner can change it in words (the Chief's content_plan operation) or in data/content-plan.json
// ({"months": {"2026-12": {...}, "default": {...}}}; only the fields given are changed).
// The plan drives: the AI Atlas plan card the day before each posting day (12:00 Japan time), the posting
// time of studio videos, the ElevenLabs share, the 09:00 morning brief, the Battle Atlas reminders, and
// what the Chief and the Analysis Desk know.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readAutopilot, readAutopilotState } from "./aia-autopilot-settings.ts";
import { readJsonLines } from "./jsonl.ts";
import { jstToMs, msToJst, reviewViews } from "./review.ts";

export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export type Day = (typeof DAYS)[number];

export type MonthPlan = {
  battleAtlas: { longVideos: number; done: number; lengthMinutes: string; due: string[]; note: string };
  aiAtlas: { perWeek: number; days: Day[]; time: string; maxPerWeek: number };
  elevenlabs: { monthly: number; aiAtlasCharacters: number; reserveForBattleAtlas: number; dailyCharacters: number };
  higgsfield: { monthly: number; aiAtlas: number; note: string };
};
type Overrides = { months?: Record<string, DeepPartial<MonthPlan>> };
type DeepPartial<T> = { [K in keyof T]?: T[K] extends unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };

const DEFAULT: MonthPlan = {
  battleAtlas: { longVideos: 2, done: 0, lengthMinutes: "10-15", due: [], note: "High quality. Higgsfield only for key scenes (hook, battle highlights); maps, routes and timelines by the company's map renderer (free). Credits are estimated and approved by the owner before use." },
  aiAtlas: { perWeek: 4, days: ["Mon", "Wed", "Fri", "Sat"], time: "21:30", maxPerWeek: 9 },
  elevenlabs: { monthly: 120_000, aiAtlasCharacters: 60_000, reserveForBattleAtlas: 60_000, dailyCharacters: 3000 },
  higgsfield: { monthly: 3000, aiAtlas: 0, note: "Battle Atlas only." },
};
const BUILT_IN: Record<string, DeepPartial<MonthPlan>> = {
  // 2026-12-09 (owner agreed): ElevenLabs had 6,852 left (renews 12-29), Higgsfield 3 (renews about the 10th; the handbook says ~01-10),
  // so the second Battle Atlas video moves to January and AI Atlas makes about 2 a week with what is left.
  "2026-12": {
    battleAtlas: { longVideos: 1, done: 1, due: [], note: "One long video is done; the next moved to 2027-01-10 (Higgsfield Ultra credits renew on the 6th of each month, card charge 2026-12-06)." },
    aiAtlas: { perWeek: 2, days: ["Thu", "Sat"], time: "21:30" },
    elevenlabs: { aiAtlasCharacters: 6500, reserveForBattleAtlas: 0, dailyCharacters: 2000 },
  },
  "2027-01": {
    battleAtlas: { longVideos: 2, done: 0, due: ["2027-01-10", "2027-01-31"], note: "High quality, about 1,500 Higgsfield credits a video (about 18 Seedance clips) for key scenes; maps by the company. Credits are estimated and approved by the owner before use." },
  },
};

function file(dataDir: string): string {
  return join(dataDir, "content-plan.json");
}
function logFile(dataDir: string): string {
  return join(dataDir, "content-plan.jsonl");
}

function readOverrides(dataDir: string): Overrides {
  try {
    return existsSync(file(dataDir)) ? (JSON.parse(readFileSync(file(dataDir), "utf8").replace(/^﻿/, "")) as Overrides) : {};
  } catch {
    return {};
  }
}

function merge<T>(base: T, over: DeepPartial<T> | undefined): T {
  if (over === undefined || over === null) return base;
  const out = { ...base } as Record<string, unknown>;
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    if (v === undefined) continue;
    const b = (base as Record<string, unknown>)[k];
    out[k] = b !== null && typeof b === "object" && !Array.isArray(b) && typeof v === "object" && !Array.isArray(v) ? merge(b, v as DeepPartial<typeof b>) : v;
  }
  return out as T;
}

export function monthOf(now: Date): string {
  return msToJst(now.getTime()).slice(0, 7);
}

export function planFor(dataDir: string, month: string): MonthPlan {
  const over = readOverrides(dataDir).months ?? {};
  // D-103: with the AI Atlas autopilot on, the company's own weekly decision (from the real ElevenLabs balance and
  // the API money) sets AI Atlas's videos a week, days, time and share; the owner's own changes still win.
  const auto = autopilotLayer(dataDir);
  const plan = merge(merge(merge(merge(DEFAULT, over.default), BUILT_IN[month]), auto), over[month]);
  plan.aiAtlas.days = plan.aiAtlas.days.filter((d) => (DAYS as readonly string[]).includes(d));
  return plan;
}

function autopilotLayer(dataDir: string): DeepPartial<MonthPlan> | undefined {
  if (!readAutopilot(dataDir).enabled) return undefined;
  const d = readAutopilotState(dataDir).decision;
  if (d === undefined) return undefined;
  const days = d.days.filter((x): x is Day => (DAYS as readonly string[]).includes(x));
  return { aiAtlas: { perWeek: d.perWeek, days, time: d.time }, elevenlabs: { aiAtlasCharacters: d.aiAtlasCharacters, dailyCharacters: d.dailyCharacters } };
}

// The owner's change in words (through the Chief). Returns a Burmese line for the phone.
export type PlanChange = { month?: string; aiAtlasPerWeek?: number; aiAtlasDays?: string[]; aiAtlasTime?: string; battleAtlasDue?: string; battleAtlasDone?: number; battleAtlasLongVideos?: number; elevenDaily?: number; elevenAiAtlas?: number };
export function changePlan(dataDir: string, change: PlanChange, now = new Date()): string {
  const month = change.month === "default" ? "default" : /^\d{4}-\d{2}$/.test(String(change.month ?? "")) ? String(change.month) : monthOf(now);
  const over = readOverrides(dataDir);
  const months = { ...(over.months ?? {}) };
  const m: DeepPartial<MonthPlan> = JSON.parse(JSON.stringify(months[month] ?? {}));
  const said: string[] = [];
  const ai = (m.aiAtlas ??= {});
  if (Number.isInteger(change.aiAtlasPerWeek) && change.aiAtlasPerWeek! >= 0 && change.aiAtlasPerWeek! <= 9) {
    ai.perWeek = change.aiAtlasPerWeek;
    said.push(`AI Atlas တစ်ပတ် ${change.aiAtlasPerWeek} ပုဒ်`);
  }
  if (Array.isArray(change.aiAtlasDays)) {
    const days = change.aiAtlasDays.map((d) => String(d).slice(0, 3)).map((d) => d.charAt(0).toUpperCase() + d.slice(1).toLowerCase()).filter((d): d is Day => (DAYS as readonly string[]).includes(d));
    if (days.length > 0) {
      ai.days = [...new Set(days)];
      said.push(`တင်မယ့်နေ့ ${ai.days.join(", ")}`);
    }
  }
  if (typeof change.aiAtlasTime === "string" && /^([01]?\d|2[0-3]):[0-5]\d$/.test(change.aiAtlasTime)) {
    ai.time = change.aiAtlasTime.padStart(5, "0");
    said.push(`အချိန် ${ai.time}`);
  }
  const ba = (m.battleAtlas ??= {});
  if (typeof change.battleAtlasDue === "string" && /^\d{4}-\d{2}-\d{2}$/.test(change.battleAtlasDue)) {
    ba.due = [change.battleAtlasDue];
    said.push(`Battle Atlas နောက်တစ်ပုဒ် ${change.battleAtlasDue}`);
  }
  if (Number.isInteger(change.battleAtlasDone) && change.battleAtlasDone! >= 0 && change.battleAtlasDone! <= 10) {
    ba.done = change.battleAtlasDone;
    said.push(`Battle Atlas ပြီးပြီ ${change.battleAtlasDone} ပုဒ်`);
  }
  if (Number.isInteger(change.battleAtlasLongVideos) && change.battleAtlasLongVideos! >= 0 && change.battleAtlasLongVideos! <= 10) {
    ba.longVideos = change.battleAtlasLongVideos;
    said.push(`Battle Atlas တစ်လ ${change.battleAtlasLongVideos} ပုဒ်`);
  }
  const el = (m.elevenlabs ??= {});
  if (Number.isInteger(change.elevenDaily) && change.elevenDaily! >= 500 && change.elevenDaily! <= 20_000) {
    el.dailyCharacters = change.elevenDaily;
    said.push(`ElevenLabs တစ်နေ့ ${change.elevenDaily} စာလုံး`);
  }
  if (Number.isInteger(change.elevenAiAtlas) && change.elevenAiAtlas! >= 0 && change.elevenAiAtlas! <= 120_000) {
    el.aiAtlasCharacters = change.elevenAiAtlas;
    said.push(`AI Atlas အတွက် ElevenLabs ${change.elevenAiAtlas} စာလုံး`);
  }
  if (said.length === 0) return "Plan မှာ ဘာပြောင်းရမလဲ နည်းနည်း ထပ်ပြောပေးပါ။";
  months[month] = m;
  writeFileSync(file(dataDir), `${JSON.stringify({ ...over, months }, null, 2)}\n`, "utf8");
  appendFileSync(logFile(dataDir), `${JSON.stringify({ type: "change", month, change, time: now.toISOString() })}\n`, "utf8");
  return `🗓 ${month === "default" ? "နောက်လတွေ" : month} plan ပြောင်းပြီး: ${said.join("၊ ")}။`;
}

// ---- AI Atlas posting slots ----

const dayOf = (date: string): Day => DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]!;
const addDays = (date: string, n: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

// Posting slots (Japan time "YYYY-MM-DDTHH:MM") from now on, by each month's plan.
export function upcomingSlots(dataDir: string, now: Date, days = 14): string[] {
  const out: string[] = [];
  const today = msToJst(now.getTime()).slice(0, 10);
  for (let i = 0; i < days; i += 1) {
    const date = addDays(today, i);
    const plan = planFor(dataDir, date.slice(0, 7));
    if (!plan.aiAtlas.days.includes(dayOf(date))) continue;
    const slot = `${date}T${plan.aiAtlas.time}`;
    if (jstToMs(slot) > now.getTime()) out.push(slot);
  }
  return out;
}

function takenDates(dataDir: string, now: Date): Set<string> {
  const taken = new Set<string>();
  try {
    for (const v of reviewViews(dataDir, now)) if ((v.channel ?? "") === "ai-atlas" && v.status !== "rejected") taken.add(v.publishAt.slice(0, 10));
  } catch {
    // no reviews yet
  }
  return taken;
}

// The first planned slot at least `leadHours` away with no AI Atlas video on that day yet.
export function nextFreeSlot(dataDir: string, now: Date, leadHours = 4): string | undefined {
  const taken = takenDates(dataDir, now);
  return upcomingSlots(dataDir, now, 21).find((s) => jstToMs(s) > now.getTime() + leadHours * 3600_000 && !taken.has(s.slice(0, 10)));
}

// Monday-to-Sunday week of a Japan date.
function weekOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return addDays(date, -((d.getUTCDay() + 6) % 7));
}

export function aiAtlasThisWeek(dataDir: string, now: Date): number {
  const week = weekOf(msToJst(now.getTime()).slice(0, 10));
  const ids = new Set<string>();
  try {
    for (const v of reviewViews(dataDir, now)) if ((v.channel ?? "") === "ai-atlas" && v.status !== "rejected" && weekOf(v.publishAt.slice(0, 10)) === week) ids.add(v.requestId);
  } catch {
    // none
  }
  return ids.size;
}

type LogRow = { type: "asked"; slot: string; time: string } | { type: "brief"; date: string; time: string } | { type: "reminder"; key: string; time: string } | { type: "change"; month: string; time: string };
export function planLog(dataDir: string): LogRow[] {
  return readJsonLines<LogRow>(logFile(dataDir));
}
export function markPlanLog(dataDir: string, row: LogRow): void {
  appendFileSync(logFile(dataDir), `${JSON.stringify(row)}\n`, "utf8");
}

// The day before a planned slot, from 12:00 Japan time: the slot whose plan card should be asked for now.
export function planCardDue(dataDir: string, now: Date): string | undefined {
  const jst = msToJst(now.getTime());
  if (Number(jst.slice(11, 13)) < 12) return undefined;
  const tomorrow = addDays(jst.slice(0, 10), 1);
  const slot = upcomingSlots(dataDir, now, 3).find((s) => s.slice(0, 10) === tomorrow);
  if (slot === undefined) return undefined;
  if (takenDates(dataDir, now).has(tomorrow)) return undefined;
  if (planLog(dataDir).some((r) => r.type === "asked" && r.slot === slot)) return undefined;
  const plan = planFor(dataDir, tomorrow.slice(0, 7));
  if (aiAtlasThisWeek(dataDir, new Date(jstToMs(`${tomorrow}T12:00`))) >= plan.aiAtlas.perWeek) return undefined;
  return slot;
}

// ---- words for the Chief, the morning brief and reminders ----

export function planText(dataDir: string, now: Date, used: { aiAtlasCharacters: number }): string {
  const month = monthOf(now);
  const p = planFor(dataDir, month);
  const next = planFor(dataDir, monthOf(new Date(Date.parse(`${month}-15T00:00:00Z`) + 31 * 86400_000)));
  const slots = upcomingSlots(dataDir, now, 8).slice(0, 4).map((s) => s.replace("T", " ")).join(", ");
  return [
    `Content plan ${month}: Battle Atlas ${p.battleAtlas.done}/${p.battleAtlas.longVideos} long videos (${p.battleAtlas.lengthMinutes} min) done${p.battleAtlas.due.length ? `, next due ${p.battleAtlas.due.join(", ")}` : ""}; ${p.battleAtlas.note}`,
    `AI Atlas: ${p.aiAtlas.perWeek} a week on ${p.aiAtlas.days.join("/")} at ${p.aiAtlas.time} JST; this week ${aiAtlasThisWeek(dataDir, now)}/${p.aiAtlas.perWeek}; next slots: ${slots || "none"}.`,
    `ElevenLabs: AI Atlas used ${used.aiAtlasCharacters}/${p.elevenlabs.aiAtlasCharacters} characters this month (the rest is kept for Battle Atlas: ${p.elevenlabs.reserveForBattleAtlas}); at most ${p.elevenlabs.dailyCharacters} a day. Higgsfield: Battle Atlas only; about 3,000 credits renew around the 10th of each month, a hard cap (no top-ups), 5% safety buffer never spent without the owner.`,
    `From next month (${monthOf(new Date(Date.parse(`${month}-15T00:00:00Z`) + 31 * 86400_000))}): Battle Atlas ${next.battleAtlas.longVideos} long videos; AI Atlas ${next.aiAtlas.perWeek} a week (${next.aiAtlas.days.join("/")} ${next.aiAtlas.time}), up to ${next.aiAtlas.maxPerWeek}; ElevenLabs AI Atlas share ${next.elevenlabs.aiAtlasCharacters}.`,
  ].join("\n");
}

// The owner's handbook (8.10): no posts for three days cost 92% of views, so keep >= 3 days of posts ready.
// `queued` = posting times (JST "YYYY-MM-DDTHH:MM") of approved or waiting posts not yet due.
export function bufferLine(now: Date, queued: string[]): string {
  const today = msToJst(now.getTime()).slice(0, 10);
  const future = queued.filter((t) => jstToMs(t) > now.getTime()).sort();
  const need = addDays(today, 3);
  if (future.length === 0) return "⚠️ အသင့်ဖြစ်ပြီး တင်ဖို့စောင့်နေတဲ့ post မရှိပါ — ၃ ရက်စာ ကြိုလုပ်ထားဖို့ လိုပါတယ် (views ကျတတ်လို့)။";
  const last = future[future.length - 1]!.slice(0, 10);
  return last >= need
    ? `• အသင့် post ${future.length} ခု (${last} အထိ) — ၃ ရက်စာ buffer ရှိပါတယ်။`
    : `⚠️ အသင့် post ${future.length} ခုပဲ (${last} အထိ) — ${need} အထိ ၃ ရက်စာ buffer မပြည့်ပါ။`;
}

export function morningBrief(dataDir: string, now: Date, used: { aiAtlasCharacters: number }, waiting: number, queued?: string[]): string {
  const today = msToJst(now.getTime()).slice(0, 10);
  const p = planFor(dataDir, today.slice(0, 7));
  const todaySlot = upcomingSlots(dataDir, new Date(jstToMs(`${today}T00:00`)), 1).find((s) => s.startsWith(today));
  const lines = [`☀️ ဒီနေ့ (${today}, ${dayOf(today)})`];
  lines.push(todaySlot ? `• AI Atlas တင်မယ့်နေ့: ${todaySlot.slice(11)} (ဂျပန်) / မြန်မာ ${myanmarTime(todaySlot.slice(11))}` : "• ဒီနေ့ AI Atlas တင်စရာ မရှိပါ။");
  const tomorrow = addDays(today, 1);
  if (upcomingSlots(dataDir, now, 3).some((s) => s.startsWith(tomorrow))) lines.push("• မနက်ဖြန် တင်ဖို့ plan card ကို ၁၂ နာရီမှာ ပို့ပါမယ်။");
  if (waiting > 0) lines.push(`• Review စောင့်နေတာ ${waiting} ခု`);
  if (queued !== undefined) lines.push(bufferLine(now, queued));
  lines.push(`• AI Atlas ဒီအပတ် ${aiAtlasThisWeek(dataDir, now)}/${p.aiAtlas.perWeek} ပုဒ်`);
  lines.push(`• ElevenLabs (AI Atlas) ဒီလ ${used.aiAtlasCharacters.toLocaleString("en-US")}/${p.elevenlabs.aiAtlasCharacters.toLocaleString("en-US")} စာလုံး`);
  const due = p.battleAtlas.due.find((d) => d >= today);
  if (due) lines.push(`• Battle Atlas နောက်တစ်ပုဒ်: ${due} (${Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400_000)} ရက်)`);
  lines.push("ဘာမဆို ရိုးရိုး မေးလို့ရပါတယ်။");
  return lines.join("\n");
}

export function myanmarTime(hm: string): string {
  const [h, m] = hm.split(":").map(Number);
  const total = (h! * 60 + m! - 150 + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

// 09:00 Japan time once a day.
export function briefDue(dataDir: string, now: Date): string | undefined {
  const jst = msToJst(now.getTime());
  if (Number(jst.slice(11, 13)) < 9) return undefined;
  const date = jst.slice(0, 10);
  return planLog(dataDir).some((r) => r.type === "brief" && r.date === date) ? undefined : date;
}

// Battle Atlas reminders 10 and 3 days before a due date (once each).
export function battleReminderDue(dataDir: string, now: Date): { key: string; text: string } | undefined {
  const today = msToJst(now.getTime()).slice(0, 10);
  const p = planFor(dataDir, today.slice(0, 7));
  for (const due of p.battleAtlas.due) {
    const left = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400_000);
    for (const mark of [10, 3]) {
      const key = `battle:${due}:${mark}`;
      if (left <= mark && left >= 0 && !planLog(dataDir).some((r) => r.type === "reminder" && r.key === key)) {
        return { key, text: `⚔️ Battle Atlas long video (${p.battleAtlas.lengthMinutes} မိနစ်) ကို ${due} မှာ တင်ဖို့ ${left} ရက် ကျန်ပါတယ်။ ဘာအကြောင်း လုပ်မလဲ Chief ကို ပြောပါ (Battle Atlas analysis လည်း တောင်းလို့ရတယ်)။ Higgsfield credit ကို မသုံးခင် ခန့်မှန်းပြီး မင်းကို အရင်မေးပါမယ်။` };
      }
    }
  }
  return undefined;
}
