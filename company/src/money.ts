import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { readScriptLog } from "./script-desk.ts";

// The company's money: income from channels and accounts, and running costs. Entries are added by the owner
// (through the Chief's finance assistant or by Claude). Claude API spend of the script desk and the Chief is
// counted automatically. Amounts are kept in the currency they were paid in; totals are shown in yen using
// the owner's approximate rate (data/money-settings.json, default 155 yen per dollar).

export type MoneyEntry = {
  recordType: "income" | "expense";
  id: string;
  date: string;
  source: string;
  channel: string;
  amount: number;
  currency: "JPY" | "USD";
  note: string;
};

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function validateMoney(value: unknown): MoneyEntry {
  if (typeof value !== "object" || value === null) throw new MoneyError("entry must be an object");
  const v = value as Record<string, unknown>;
  if (v.recordType !== "income" && v.recordType !== "expense") throw new MoneyError("recordType must be income or expense");
  if (typeof v.id !== "string" || !/^[a-z0-9-]{1,60}$/.test(v.id)) throw new MoneyError("id must be a short id");
  if (typeof v.date !== "string" || !DATE.test(v.date) || Number.isNaN(Date.parse(`${v.date}T00:00:00Z`))) throw new MoneyError("date must be like 2026-11-29");
  for (const key of ["source", "channel", "note"] as const) {
    if (typeof v[key] !== "string" || (v[key] as string).length > 120) throw new MoneyError(`${key} must be text up to 120 characters`);
  }
  if ((v.source as string).trim().length === 0) throw new MoneyError("source is needed");
  if (typeof v.amount !== "number" || !Number.isFinite(v.amount) || v.amount <= 0 || v.amount > 100_000_000) throw new MoneyError("amount must be a positive number");
  if (v.currency !== "JPY" && v.currency !== "USD") throw new MoneyError("currency must be JPY or USD");
  return { recordType: v.recordType, id: v.id, date: v.date, source: (v.source as string).trim(), channel: (v.channel as string).trim(), amount: v.amount, currency: v.currency, note: (v.note as string).trim() };
}

export function moneyFile(eventLog: string): string {
  return join(dirname(eventLog), "money.jsonl");
}

export function readMoney(eventLog: string): MoneyEntry[] {
  const file = moneyFile(eventLog);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => validateMoney(JSON.parse(line)));
}

export function addMoney(eventLog: string, entry: unknown): MoneyEntry {
  const valid = validateMoney(entry);
  if (readMoney(eventLog).some((item) => item.id === valid.id)) throw new MoneyError(`entry ${valid.id} already exists`);
  mkdirSync(dirname(moneyFile(eventLog)), { recursive: true });
  appendFileSync(moneyFile(eventLog), `${JSON.stringify(valid)}\n`, "utf8");
  return valid;
}

export function yenPerDollar(eventLog: string): number {
  const file = join(dirname(eventLog), "money-settings.json");
  if (!existsSync(file)) return 155;
  try {
    const rate = Number((JSON.parse(readFileSync(file, "utf8")) as { usdToJpy?: unknown }).usdToJpy);
    return rate > 50 && rate < 500 ? rate : 155;
  } catch {
    return 155;
  }
}

// Claude API spend recorded by the software itself, in USD micros, per Japan day.
export function apiSpendByDay(eventLog: string): Map<string, number> {
  const data = dirname(eventLog);
  const days = new Map<string, number>();
  const add = (time: string, micros: number): void => {
    const day = new Date(Date.parse(time) + 9 * 3600 * 1000).toISOString().slice(0, 10);
    days.set(day, (days.get(day) ?? 0) + micros);
  };
  for (const record of readScriptLog(join(data, "scripts.jsonl"))) {
    if ((record.recordType === "script_role" || record.recordType === "script_charge") && record.mode === "live") add(record.time, Number(record.costMicros));
  }
  for (const extra of ["inbox.jsonl"]) {
    const file = join(data, extra);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const record = JSON.parse(line) as { type?: string; time?: string; micros?: number };
        if (record.type === "cost" && typeof record.time === "string" && typeof record.micros === "number") add(record.time, record.micros);
      } catch {
        // skip
      }
    }
  }
  const maps = join(data, "maps.jsonl");
  if (existsSync(maps)) {
    for (const line of readFileSync(maps, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const record = JSON.parse(line) as { type?: string; time?: string; micros?: number };
        if (record.type === "cost" && typeof record.time === "string" && typeof record.micros === "number") add(record.time, record.micros);
      } catch {
        // skip
      }
    }
  }
  const chief = join(data, "chief.jsonl");
  if (existsSync(chief)) {
    for (const line of readFileSync(chief, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const record = JSON.parse(line) as { type?: string; time?: string; micros?: number };
        if (record.type === "cost" && typeof record.time === "string" && typeof record.micros === "number") add(record.time, record.micros);
      } catch {
        // skip
      }
    }
  }
  return days;
}

export type MoneySummary = {
  today: string;
  rate: number;
  incomeToday: number;
  incomeMonth: number;
  costMonth: number;
  apiCostMonth: number;
  profitMonth: number;
  bySource: { source: string; income: number; cost: number }[];
  recent: MoneyEntry[];
};

export function moneySummary(eventLog: string, today: string): MoneySummary {
  const rate = yenPerDollar(eventLog);
  const yen = (entry: MoneyEntry): number => (entry.currency === "JPY" ? entry.amount : entry.amount * rate);
  const month = today.slice(0, 7);
  const entries = readMoney(eventLog);
  let incomeToday = 0;
  let incomeMonth = 0;
  let costMonth = 0;
  const sources = new Map<string, { income: number; cost: number }>();
  for (const entry of entries) {
    if (!entry.date.startsWith(month)) continue;
    const s = sources.get(entry.source) ?? { income: 0, cost: 0 };
    if (entry.recordType === "income") {
      incomeMonth += yen(entry);
      if (entry.date === today) incomeToday += yen(entry);
      s.income += yen(entry);
    } else {
      costMonth += yen(entry);
      s.cost += yen(entry);
    }
    sources.set(entry.source, s);
  }
  let apiMicros = 0;
  for (const [day, micros] of apiSpendByDay(eventLog)) if (day.startsWith(month)) apiMicros += micros;
  const apiCostMonth = (apiMicros / 1_000_000) * rate;
  if (apiCostMonth > 0) {
    const s = sources.get("Claude API (software)") ?? { income: 0, cost: 0 };
    s.cost += apiCostMonth;
    sources.set("Claude API (software)", s);
  }
  const round = (n: number): number => Math.round(n);
  const total = costMonth + apiCostMonth;
  return {
    today,
    rate,
    incomeToday: round(incomeToday),
    incomeMonth: round(incomeMonth),
    costMonth: round(total),
    apiCostMonth: round(apiCostMonth),
    profitMonth: round(incomeMonth - total),
    bySource: [...sources.entries()].map(([source, v]) => ({ source, income: round(v.income), cost: round(v.cost) })).sort((a, b) => b.income + b.cost - (a.income + a.cost)),
    recent: entries.slice(-8).reverse(),
  };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const yenText = (n: number): string => `¥${n.toLocaleString("en-US")}`;

export function renderMoneyPage(summary: MoneySummary): string {
  const rows = summary.bySource.map((s) => `<tr><td>${escapeHtml(s.source)}</td><td>${s.income ? yenText(s.income) : "-"}</td><td>${s.cost ? yenText(s.cost) : "-"}</td></tr>`).join("");
  const recent = summary.recent.map((e) => `<li><span class="${e.recordType === "income" ? "ok" : "bad"}">${e.recordType === "income" ? "+" : "−"}${e.currency === "JPY" ? "¥" : "$"}${e.amount.toLocaleString("en-US")}</span> ${escapeHtml(e.source)}${e.channel ? ` · ${escapeHtml(e.channel)}` : ""} <span class="muted">${escapeHtml(e.date)}${e.note ? ` · ${escapeHtml(e.note)}` : ""}</span></li>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Money</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--bad:#ff8a8a;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px 16px}
main{max-width:860px;margin:0 auto;display:grid;gap:16px}h1{margin:0;font-size:24px}h2{margin:0 0 10px;font-size:16px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}.tiles div{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px}.tiles b{display:block;font-size:24px}
.muted{color:var(--muted)}.ok{color:var(--ok)}.bad{color:var(--bad)}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:6px;border-top:1px solid var(--line)}th{color:var(--muted);font-weight:500;border:0}
ul{list-style:none;margin:0;padding:0;display:grid;gap:6px}
</style></head><body><main>
<nav><a href="/">Office</a><a href="/today">Today</a><a href="/chief">Chief</a><a href="/money">Money</a><a href="/budget">Budget</a><a href="/health">Health</a></nav>
<header><h1>Money</h1><p class="muted">${escapeHtml(summary.today)} · totals in yen at about ¥${summary.rate} per dollar · tell the Chief to record income or costs</p></header>
<div class="tiles"><div><span class="muted">Income today</span><b class="ok">${yenText(summary.incomeToday)}</b></div><div><span class="muted">Income this month</span><b class="ok">${yenText(summary.incomeMonth)}</b></div><div><span class="muted">Costs this month</span><b class="bad">${yenText(summary.costMonth)}</b></div><div><span class="muted">Profit this month</span><b class="${summary.profitMonth >= 0 ? "ok" : "bad"}">${summary.profitMonth < 0 ? "−" : ""}${yenText(Math.abs(summary.profitMonth))}</b></div></div>
<section><h2>This month by source</h2>${rows === "" ? '<p class="muted">Nothing recorded this month.</p>' : `<table><thead><tr><th>Source</th><th>Income</th><th>Cost</th></tr></thead><tbody>${rows}</tbody></table>`}</section>
<section><h2>Latest entries</h2>${recent === "" ? '<p class="muted">No entries yet.</p>' : `<ul>${recent}</ul>`}</section>
</main></body></html>`;
}
