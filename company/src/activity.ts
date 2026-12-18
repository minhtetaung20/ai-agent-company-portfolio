// What the company is doing right now (D-081), so the owner can see at a glance whether it is working,
// waiting, offline or stopped:
//   - the office writes data/activity.json every 15 seconds (a heartbeat);
//   - the tray icon next to the Windows clock (scripts/status-tray.ps1) reads it: green = working,
//     blue = ready and waiting, orange = no internet (work that needs it waits), red = stopped (no heartbeat);
//   - the office pages show the same as a small badge, and the phone bot answers "status".
// Sources: the draft window's progress (render-status.json), the night run's current step (data/busy/*.txt,
// written by daily.ps1), and work the office itself is doing (uploads, quality checks: setBusy below).

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { netState } from "./net.ts";
import { msToJst, reviewViews } from "./review.ts";

export type Activity = {
  time: string;
  state: "working" | "idle" | "offline";
  short: string; // English, at most 60 characters (the tray tooltip)
  doing: string[]; // Burmese lines, what is happening now
  online: boolean;
  offlineSince?: string;
  waitingReviews: number;
  nextRun: string;
  startedAt: string;
};

const busy = new Map<string, { text: string; short: string; since: string }>();
const startedAt = new Date().toISOString();

// Work the office does itself (an upload, a quality check). short is English for the tray.
export function setBusy(key: string, text: string, short = text, now = new Date()): void {
  busy.set(key, { text, short, since: now.toISOString() });
}
export function clearBusy(key: string): void {
  busy.delete(key);
}
// What the office itself is doing right now, by key (the 3D office shows it per agent).
export function busyNow(): { key: string; text: string; since: string }[] {
  return [...busy.entries()].map(([key, v]) => ({ key, text: v.text, since: v.since }));
}

function file(dataDir: string): string {
  return join(dataDir, "activity.json");
}

function nightRunNext(dataDir: string, now: Date): string {
  const jst = msToJst(now.getTime());
  const day = jst.slice(0, 10);
  const hour = Number(jst.slice(11, 13));
  if (existsSync(join(dataDir, "daily-runs", `${day}.done`))) return "မနက်ဖြန် 08:00 နောက်ပိုင်း";
  if (hour < 8) return "ဒီနေ့ 08:00";
  return "မိနစ် ၃၀ အတွင်း (internet ရှိရင်)";
}

export function collectActivity(dataDir: string, now = new Date()): Activity {
  const doing: string[] = [];
  const shorts: string[] = [];
  // the draft window
  try {
    const s = JSON.parse(readFileSync(join(dataDir, "render-status.json"), "utf8")) as { id?: string; state?: string; message?: string; time?: string };
    if ((s.state === "working" || s.state === "started") && now.getTime() - Date.parse(String(s.time)) < 3 * 60_000) {
      const pct = /(\d{1,3})%/.exec(String(s.message ?? ""))?.[1];
      doing.push(`🎬 Draft video ဆွဲနေတယ်: ${s.id ?? ""} — ${String(s.message ?? "").slice(0, 80)}`);
      shorts.push(`Drawing ${String(s.id ?? "draft").replace(/^ba-/, "").slice(0, 26)}${pct ? ` ${pct}%` : ""}`);
    }
  } catch {
    // no draft yet
  }
  // the night run's step (daily.ps1 writes data/busy/<name>.txt and removes it when done)
  const busyDir = join(dataDir, "busy");
  if (existsSync(busyDir)) {
    for (const name of readdirSync(busyDir).filter((n) => n.endsWith(".txt"))) {
      try {
        const st = statSync(join(busyDir, name));
        if (now.getTime() - st.mtimeMs > 90 * 60_000) continue; // left over from a run that was cut off
        const label = readFileSync(join(busyDir, name), "utf8").replace(/^﻿/, "").trim().slice(0, 60);
        if (label === "") continue;
        doing.push(`⚙️ Night run: ${label}`);
        shorts.push(label);
      } catch {
        // gone meanwhile
      }
    }
  }
  for (const b of busy.values()) {
    doing.push(b.text);
    shorts.push(b.short);
  }
  const net = netState();
  const waitingReviews = reviewViews(dataDir, now).filter((v) => v.status === "waiting").length;
  const state: Activity["state"] = doing.length > 0 ? "working" : net.online ? "idle" : "offline";
  const short = state === "working" ? `Working: ${shorts.join(", ")}` : state === "offline" ? "No internet: waiting (offline work goes on)" : waitingReviews > 0 ? `Ready. ${waitingReviews} video(s) wait for your review` : "Ready, waiting for the next job";
  return {
    time: now.toISOString(),
    state,
    short: `${!net.online && state === "working" ? "(offline) " : ""}${short}`.slice(0, 60),
    doing,
    online: net.online,
    ...(net.online ? {} : { offlineSince: net.since }),
    waitingReviews,
    nextRun: nightRunNext(dataDir, now),
    startedAt,
  };
}

export function writeActivity(dataDir: string, now = new Date()): Activity {
  const a = collectActivity(dataDir, now);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(`${file(dataDir)}.part`, `${JSON.stringify(a)}\n`, "utf8");
  try {
    renameSync(`${file(dataDir)}.part`, file(dataDir));
  } catch (error) {
    // OneDrive or an antivirus can hold the file for a moment: the next beat (15 s) writes it again
    if ((error as { code?: string }).code !== "EPERM" && (error as { code?: string }).code !== "EBUSY") throw error;
  }
  return a;
}

export function readActivity(dataDir: string): Activity | undefined {
  try {
    return JSON.parse(readFileSync(file(dataDir), "utf8")) as Activity;
  } catch {
    return undefined;
  }
}

// The phone answer to "status" (Burmese).
export function statusText(dataDir: string, extra: string[] = [], now = new Date()): string {
  const a = collectActivity(dataDir, now);
  const head = a.state === "working" ? "🟢 အလုပ်လုပ်နေပါတယ်" : a.state === "offline" ? "🟠 Internet မရှိပါ — internet လိုတဲ့အလုပ်တွေ စောင့်နေပါတယ် (ပြန်ရတာနဲ့ အလိုလို ဆက်လုပ်မယ်)" : "🔵 အဆင်သင့် — နောက်အလုပ်ကို စောင့်နေပါတယ်";
  const lines = [head, ...a.doing];
  if (!a.online && a.offlineSince) lines.push(`Internet ပြတ်တာ: ${msToJst(Date.parse(a.offlineSince)).replace("T", " ")} ကစပြီး`);
  lines.push("", `📋 Review စောင့်နေတဲ့ video: ${a.waitingReviews}`, `🌙 နောက် night run: ${a.nextRun}`, ...extra);
  lines.push(`🏢 Office စဖွင့်ချိန်: ${msToJst(Date.parse(a.startedAt)).replace("T", " ")}`);
  return lines.join("\n").slice(0, 3500);
}
