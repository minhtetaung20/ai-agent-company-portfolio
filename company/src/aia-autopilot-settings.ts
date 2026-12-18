// AI Atlas autopilot settings (D-103), kept apart from aia-autopilot.ts so the content plan and the publisher can
// read them without importing the whole autopilot (no import cycles).
//
// data/aia-autopilot.json:
//   enabled      the company runs AI Atlas Myanmar by itself: it decides how many videos a week from the real
//                ElevenLabs balance (Battle Atlas keeps its share) and the API money, sends the title report the
//                day before each posting day, makes the video after Approve, and reports weekly
//   autoPost     an approved AI Atlas video goes up on the AI Atlas Facebook Page by itself at its time, and into
//                the AI Atlas TikTok inbox as a draft (TikTok allows public posting by apps only after its audit)
//   apiMonthlyUsd  Claude API money AI Atlas may use a month (planning, checks, understanding the owner)
//   maxPerWeek   the most AI Atlas videos in a week, whatever the credits allow
//   time         posting time (Japan)
// The current decision lives in data/aia-autopilot-state.json (written by the company, read by the content plan).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type AutopilotSettings = { enabled: boolean; autoPost: boolean; apiMonthlyUsd: number; maxPerWeek: number; time: string };
export const AUTOPILOT_DEFAULTS: AutopilotSettings = { enabled: false, autoPost: false, apiMonthlyUsd: 10, maxPerWeek: 7, time: "21:30" };

// v: how the decision was worked out; a decision from an older way is made again at once (2 = Battle Atlas from its
// plan, owner 2026-12-15)
export const DECISION_VERSION = 2;
export type AutopilotDecision = { perWeek: number; days: string[]; time: string; aiAtlasCharacters: number; dailyCharacters: number; at: string; week: string; v?: number };
export type AutopilotState = { decision?: AutopilotDecision; weekly?: string; reports24h?: string[] };

export function autopilotFile(dataDir: string): string {
  return join(dataDir, "aia-autopilot.json");
}
export function autopilotStateFile(dataDir: string): string {
  return join(dataDir, "aia-autopilot-state.json");
}

export function readAutopilot(dataDir: string): AutopilotSettings {
  try {
    if (!existsSync(autopilotFile(dataDir))) return { ...AUTOPILOT_DEFAULTS };
    const raw = JSON.parse(readFileSync(autopilotFile(dataDir), "utf8").replace(/^﻿/, "")) as Partial<Record<keyof AutopilotSettings, unknown>>;
    const n = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : d);
    const enabled = raw.enabled === true;
    return {
      enabled,
      autoPost: enabled && raw.autoPost === true,
      apiMonthlyUsd: n(raw.apiMonthlyUsd, 0, 200, AUTOPILOT_DEFAULTS.apiMonthlyUsd),
      maxPerWeek: Math.round(n(raw.maxPerWeek, 0, 14, AUTOPILOT_DEFAULTS.maxPerWeek)),
      time: typeof raw.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time) ? raw.time : AUTOPILOT_DEFAULTS.time,
    };
  } catch {
    return { ...AUTOPILOT_DEFAULTS };
  }
}

export function readAutopilotState(dataDir: string): AutopilotState {
  try {
    return JSON.parse(readFileSync(autopilotStateFile(dataDir), "utf8")) as AutopilotState;
  } catch {
    return {};
  }
}
