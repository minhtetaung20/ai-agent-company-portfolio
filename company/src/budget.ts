// The monthly budget. The owner sets one amount in yen for the month; the software estimates what one video
// costs from what it has really spent, shows how many videos the rest of the budget covers, and refuses to
// plan more work once the month's spending plus the next job's ceiling would pass the budget.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { moneySummary, yenPerDollar } from "./money.ts";
import { readScriptLog } from "./script-desk.ts";

export type BudgetSettings = {
  monthlyBudgetYen: number;
  // Per-shot prices once Higgsfield is connected (yen); null = not connected / not known yet.
  yenPerImageShot: number | null;
  yenPerClipShot: number | null;
  // Voice per video (yen); null = no voice yet.
  yenPerVoice: number | null;
};

export class BudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetError";
  }
}

export const DEFAULT_BUDGET: BudgetSettings = { monthlyBudgetYen: 0, yenPerImageShot: null, yenPerClipShot: null, yenPerVoice: null };
const MAX_BUDGET = 1_000_000;

function priceOrNull(value: unknown, key: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100_000) throw new BudgetError(`${key} must be a yen amount or null`);
  return value;
}

export function validateBudget(value: unknown): BudgetSettings {
  if (typeof value !== "object" || value === null) throw new BudgetError("budget settings must be an object");
  const v = value as Record<string, unknown>;
  if (typeof v.monthlyBudgetYen !== "number" || !Number.isInteger(v.monthlyBudgetYen) || v.monthlyBudgetYen < 0 || v.monthlyBudgetYen > MAX_BUDGET) {
    throw new BudgetError(`monthlyBudgetYen must be a whole number from 0 to ${MAX_BUDGET}`);
  }
  return {
    monthlyBudgetYen: v.monthlyBudgetYen,
    yenPerImageShot: priceOrNull(v.yenPerImageShot, "yenPerImageShot"),
    yenPerClipShot: priceOrNull(v.yenPerClipShot, "yenPerClipShot"),
    yenPerVoice: priceOrNull(v.yenPerVoice, "yenPerVoice"),
  };
}

export function budgetFile(eventLog: string): string {
  return join(dirname(eventLog), "budget-settings.json");
}

// No file means no budget has been set: nothing paid is planned until the owner sets one.
export function readBudget(eventLog: string): BudgetSettings | null {
  const file = budgetFile(eventLog);
  if (!existsSync(file)) return null;
  return validateBudget(JSON.parse(readFileSync(file, "utf8")));
}

export function setMonthlyBudget(eventLog: string, yen: number): BudgetSettings {
  const current = readBudget(eventLog) ?? DEFAULT_BUDGET;
  const next = validateBudget({ ...current, monthlyBudgetYen: yen });
  const file = budgetFile(eventLog);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(`${file}.part`, file);
  return next;
}

export type CostLine = { item: string; yen: number | null; note: string };

export type BudgetStatus = {
  today: string;
  set: boolean;
  budgetYen: number;
  spentYen: number;
  leftYen: number;
  perVideo: CostLine[];
  perVideoYen: number;
  perVideoComplete: boolean;
  videosLeft: number;
  daysLeft: number;
  suggestedPerDay: number;
};

function daysLeftInMonth(today: string): number {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return last - d + 1;
}

// What one video costs, from the software's own records.
export function perVideoCost(eventLog: string, settings: BudgetSettings): { lines: CostLine[]; total: number; complete: boolean } {
  const data = dirname(eventLog);
  const rate = yenPerDollar(eventLog);
  const done = readScriptLog(join(data, "scripts.jsonl")).filter((r) => r.recordType === "script_done" && r.mode === "live");
  const avgMicros = done.length === 0 ? 100_000 : done.reduce((s, r) => s + Number(r.recordType === "script_done" ? r.costMicros : 0), 0) / done.length;
  const scriptYen = Math.round((avgMicros / 1_000_000) * rate * 10) / 10;
  let images = 0;
  let clips = 0;
  let boards = 0;
  const studio = join(data, "..", "..", "content", "battle-atlas", "studio");
  if (existsSync(studio)) {
    for (const name of readdirSync(studio).filter((n) => n.endsWith(".json"))) {
      try {
        const board = JSON.parse(readFileSync(join(studio, name), "utf8")) as { counts?: { image?: number; clip?: number } };
        images += board.counts?.image ?? 0;
        clips += board.counts?.clip ?? 0;
        boards += 1;
      } catch {
        // an unreadable storyboard does not count
      }
    }
  }
  const avgImages = boards === 0 ? 4 : Math.round(images / boards);
  const avgClips = boards === 0 ? 2 : Math.round(clips / boards);
  const lines: CostLine[] = [
    { item: "Script (Claude)", yen: scriptYen, note: done.length === 0 ? "estimate: 0.10 USD ceiling" : `average of ${done.length} real script${done.length === 1 ? "" : "s"}` },
    { item: "Map shots", yen: 0, note: "drawn on the laptop, free" },
    { item: "Draft and editing", yen: 0, note: "put together on the laptop, free" },
    { item: `Image shots (~${avgImages})`, yen: settings.yenPerImageShot === null ? null : avgImages * settings.yenPerImageShot, note: settings.yenPerImageShot === null ? "Higgsfield not connected: price not known yet" : `${settings.yenPerImageShot} yen each` },
    { item: `Clip shots (~${avgClips})`, yen: settings.yenPerClipShot === null ? null : avgClips * settings.yenPerClipShot, note: settings.yenPerClipShot === null ? "Higgsfield not connected: price not known yet" : `${settings.yenPerClipShot} yen each` },
    { item: "Voice", yen: settings.yenPerVoice, note: settings.yenPerVoice === null ? "no voice yet" : "per video" },
  ];
  const total = Math.round(lines.reduce((s, l) => s + (l.yen ?? 0), 0) * 10) / 10;
  return { lines, total, complete: lines.every((l) => l.yen !== null) };
}

export function budgetStatus(eventLog: string, today: string): BudgetStatus {
  const settings = readBudget(eventLog);
  const effective = settings ?? DEFAULT_BUDGET;
  const spent = moneySummary(eventLog, today).costMonth;
  const left = Math.max(0, effective.monthlyBudgetYen - spent);
  const cost = perVideoCost(eventLog, effective);
  const videosLeft = cost.total > 0 ? Math.floor(left / cost.total) : 0;
  const daysLeft = daysLeftInMonth(today);
  return {
    today,
    set: settings !== null && settings.monthlyBudgetYen > 0,
    budgetYen: effective.monthlyBudgetYen,
    spentYen: spent,
    leftYen: left,
    perVideo: cost.lines,
    perVideoYen: cost.total,
    perVideoComplete: cost.complete,
    videosLeft,
    daysLeft,
    suggestedPerDay: Math.min(5, Math.floor(videosLeft / Math.max(1, daysLeft))),
  };
}

// The gate every paid job goes through. With no budget file yet, only the daily limits apply (as before).
// Once the owner sets a budget, this month's spending plus the job's ceiling (in yen) must stay inside it;
// a budget of 0 stops all paid work.
export function budgetAllows(eventLog: string, today: string, ceilingYen: number): { ok: boolean; reason: string } {
  const settings = readBudget(eventLog);
  if (settings === null) return { ok: true, reason: "no monthly budget set yet (daily limits apply)" };
  if (settings.monthlyBudgetYen === 0) return { ok: false, reason: "the monthly budget is 0" };
  const spent = moneySummary(eventLog, today).costMonth;
  if (spent + ceilingYen > settings.monthlyBudgetYen) {
    return { ok: false, reason: `the monthly budget ¥${settings.monthlyBudgetYen.toLocaleString("en-US")} would be passed (spent ¥${spent.toLocaleString("en-US")})` };
  }
  return { ok: true, reason: "inside the monthly budget" };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const yen = (n: number): string => `¥${(Math.round(n * 10) / 10).toLocaleString("en-US")}`;

export function renderBudgetPage(status: BudgetStatus, csrfToken: string, message = ""): string {
  const rows = status.perVideo.map((l) => `<tr><td>${escapeHtml(l.item)}</td><td>${l.yen === null ? "?" : yen(l.yen)}</td><td class="muted">${escapeHtml(l.note)}</td></tr>`).join("");
  const pct = status.budgetYen > 0 ? Math.min(100, Math.round((status.spentYen / status.budgetYen) * 100)) : 0;
  const cover = !status.set
    ? "No monthly budget yet: only the daily limits apply. Set one below and the software keeps the whole month inside it."
    : `The rest of this month's budget covers about ${status.videosLeft} more video${status.videosLeft === 1 ? "" : "s"} (${status.daysLeft} day${status.daysLeft === 1 ? "" : "s"} left), so up to ${status.suggestedPerDay} a day.${status.perVideoComplete ? "" : " Costs marked ? are not counted yet; the number will drop when Higgsfield and a voice are connected."}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Budget</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--bad:#ff8a8a;--warn:#f2b84b;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI","Myanmar Text",sans-serif;padding:24px 16px}
main{max-width:860px;margin:0 auto;display:grid;gap:16px}h1{margin:0;font-size:24px}h2{margin:0 0 10px;font-size:16px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}.tiles div{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px}.tiles b{display:block;font-size:24px}
.muted{color:var(--muted)}.ok{color:var(--ok)}.bad{color:var(--bad)}.warn{color:var(--warn)}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:6px;border-top:1px solid var(--line)}th{color:var(--muted);font-weight:500;border:0}
.bar{height:10px;border-radius:99px;background:#26304a;overflow:hidden}.bar i{display:block;height:100%;background:${pct >= 90 ? "var(--bad)" : pct >= 70 ? "var(--warn)" : "var(--ok)"}}
form{display:flex;gap:10px;flex-wrap:wrap;align-items:center}input{font:16px system-ui;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:#0f1628;color:var(--fg);width:160px}button{font:600 15px system-ui;padding:9px 14px;border-radius:8px;border:0;background:#3f7fd8;color:#fff;cursor:pointer}
</style></head><body><main>
<nav><a href="/">Office</a><a href="/today">Today</a><a href="/chief">Chief</a><a href="/money">Money</a><a href="/budget">Budget</a><a href="/health">Health</a></nav>
<header><h1>Monthly budget</h1><p class="muted">${escapeHtml(status.today)} · all paid work stops before it would pass this amount</p></header>
${message ? `<section class="ok">${escapeHtml(message)}</section>` : ""}
<div class="tiles"><div><span class="muted">Budget this month</span><b>${status.set ? yen(status.budgetYen) : "not set"}</b></div><div><span class="muted">Spent this month</span><b class="bad">${yen(status.spentYen)}</b></div><div><span class="muted">Left</span><b class="ok">${yen(status.leftYen)}</b></div><div><span class="muted">One video costs about</span><b>${yen(status.perVideoYen)}${status.perVideoComplete ? "" : " +?"}</b></div></div>
${status.set ? `<div class="bar" role="img" aria-label="${pct}% of the budget used"><i style="width:${pct}%"></i></div>` : ""}
<section><h2>What this means</h2><p>${escapeHtml(cover)}</p></section>
<section><h2>Cost of one video</h2><table><thead><tr><th>Part</th><th>Cost</th><th>How it is known</th></tr></thead><tbody>${rows}</tbody></table></section>
<section><h2>Set the budget</h2><form method="post" action="/budget"><input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}"><label>Yen per month <input name="monthlyBudgetYen" inputmode="numeric" pattern="[0-9]{1,7}" value="${status.budgetYen || ""}" required></label><button type="submit">Save</button></form><p class="muted">0 stops all paid work. Up to ¥1,000,000.</p></section>
</main></body></html>`;
}
