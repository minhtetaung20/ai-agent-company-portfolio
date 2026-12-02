import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { readScriptLog } from "./script-desk.ts";
import { allCharges, nextRenewal, subscriptions } from "./subscriptions.ts";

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

// costMonth: costs that change with the work (API spend, one-off purchases); the monthly budget counts these.
// planCostMonth: the plans charged this month (D-075). profitMonth counts both.
export type MonthRow = { month: string; income: number; plans: number; other: number; net: number };
export type PlanRow = { id: string; provider: string; plan: string; amount: number; currency: "JPY" | "USD"; cycle: string; started: string; stopped?: string; next?: string; paidYen: number };
export type MoneySummary = {
  today: string;
  rate: number;
  incomeToday: number;
  incomeMonth: number;
  costMonth: number;
  planCostMonth: number;
  apiCostMonth: number;
  profitMonth: number;
  bySource: { source: string; income: number; cost: number }[];
  recent: MoneyEntry[];
  months: MonthRow[];
  plans: PlanRow[];
  allTime: { income: number; cost: number; net: number };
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
  // plans: every charge the software knows of from the plan history
  const charges = allCharges(eventLog, today);
  const chargeYen = (c: { amount: number; currency: "JPY" | "USD" }): number => (c.currency === "JPY" ? c.amount : c.amount * rate);
  let planCostMonth = 0;
  for (const c of charges) {
    if (!c.date.startsWith(month)) continue;
    planCostMonth += chargeYen(c);
    const sp = sources.get(c.provider) ?? { income: 0, cost: 0 };
    sp.cost += chargeYen(c);
    sources.set(c.provider, sp);
  }
  // month by month since the first record
  const apiByMonth = new Map<string, number>();
  for (const [day, micros] of apiSpendByDay(eventLog)) apiByMonth.set(day.slice(0, 7), (apiByMonth.get(day.slice(0, 7)) ?? 0) + (micros / 1_000_000) * rate);
  const monthsSeen = new Set<string>([month, ...entries.map((e) => e.date.slice(0, 7)), ...charges.map((c) => c.date.slice(0, 7)), ...apiByMonth.keys()]);
  const months: MonthRow[] = [...monthsSeen].filter((m) => m <= month).sort().reverse().map((m) => {
    const income = entries.filter((e) => e.recordType === "income" && e.date.startsWith(m)).reduce((n, e) => n + yen(e), 0);
    const plans = charges.filter((c) => c.date.startsWith(m)).reduce((n, c) => n + chargeYen(c), 0);
    const other = entries.filter((e) => e.recordType === "expense" && e.date.startsWith(m)).reduce((n, e) => n + yen(e), 0) + (apiByMonth.get(m) ?? 0);
    return { month: m, income: round(income), plans: round(plans), other: round(other), net: round(income - plans - other) };
  });
  const allIncome = months.reduce((n, r) => n + r.income, 0);
  const allCost = months.reduce((n, r) => n + r.plans + r.other, 0);
  const plans: PlanRow[] = subscriptions(eventLog).map((p) => {
    const next = nextRenewal(p, today);
    return { id: p.id, provider: p.provider, plan: p.plan, amount: p.amount, currency: p.currency, cycle: p.cycle, started: p.started, ...(p.stopped ? { stopped: p.stopped } : {}), ...(next ? { next } : {}), paidYen: round(charges.filter((c) => c.id === p.id).reduce((n, c) => n + chargeYen(c), 0)) };
  });
  return {
    today,
    rate,
    incomeToday: round(incomeToday),
    incomeMonth: round(incomeMonth),
    costMonth: round(total),
    planCostMonth: round(planCostMonth),
    apiCostMonth: round(apiCostMonth),
    profitMonth: round(incomeMonth - total - planCostMonth),
    bySource: [...sources.entries()].map(([source, v]) => ({ source, income: round(v.income), cost: round(v.cost) })).sort((a, b) => b.income + b.cost - (a.income + a.cost)),
    recent: entries.slice(-8).reverse(),
    months,
    plans,
    allTime: { income: allIncome, cost: allCost, net: allIncome - allCost },
  };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const yenText = (n: number): string => `¥${n.toLocaleString("en-US")}`;

export function renderMoneyPage(summary: MoneySummary, csrfToken = "", message = ""): string {
  const rows = summary.bySource.map((s) => `<tr><td>${escapeHtml(s.source)}</td><td>${s.income ? yenText(s.income) : "-"}</td><td>${s.cost ? yenText(s.cost) : "-"}</td></tr>`).join("");
  const recent = summary.recent.map((e) => `<li><span class="${e.recordType === "income" ? "ok" : "bad"}">${e.recordType === "income" ? "+" : "−"}${e.currency === "JPY" ? "¥" : "$"}${e.amount.toLocaleString("en-US")}</span> ${escapeHtml(e.source)}${e.channel ? ` · ${escapeHtml(e.channel)}` : ""} <span class="muted">${escapeHtml(e.date)}${e.note ? ` · ${escapeHtml(e.note)}` : ""}</span></li>`).join("");
  const signed = (n: number): string => `${n < 0 ? "−" : ""}${yenText(Math.abs(n))}`;
  const months = summary.months.map((m) => `<tr><td>${escapeHtml(m.month)}</td><td class="ok">${m.income ? yenText(m.income) : "-"}</td><td>${m.plans ? yenText(m.plans) : "-"}</td><td>${m.other ? yenText(m.other) : "-"}</td><td class="${m.net >= 0 ? "ok" : "bad"}">${signed(m.net)}</td></tr>`).join("");
  const price = (p: PlanRow): string => `${p.currency === "JPY" ? "¥" : "$"}${p.amount.toLocaleString("en-US")}/${p.cycle === "yearly" ? "year" : "month"}`;
  const plans = summary.plans.map((p) => `<tr><td>${escapeHtml(p.provider)}<br><span class="muted">${escapeHtml(p.plan)}</span></td><td>${escapeHtml(price(p))}</td><td>${escapeHtml(p.started)}</td><td>${p.stopped ? `<span class="muted">stopped ${escapeHtml(p.stopped)}</span>` : escapeHtml(p.next ?? "-")}</td><td>${yenText(p.paidYen)}</td></tr>`).join("");
  const active = summary.plans.filter((p) => p.stopped === undefined);
  const options = active.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.provider)} · ${escapeHtml(p.plan)}</option>`).join("");
  const hidden = `<input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}">`;
  const forms = csrfToken === "" ? "" : `<section><h2>Record</h2>
<details><summary>Income (platform earnings)</summary><form method="post" action="/money">${hidden}<input type="hidden" name="action" value="income"><label>Date <input name="date" type="date" value="${escapeHtml(summary.today)}" required></label><label>Platform <select name="source"><option>YouTube</option><option>TikTok</option><option>Facebook</option><option>Other</option></select></label><label>Channel <input name="channel" value="Battle Atlas" maxlength="60"></label><label>Amount <input name="amount" inputmode="decimal" required></label><label>Currency <select name="currency"><option>JPY</option><option>USD</option></select></label><label>Note <input name="note" maxlength="100"></label><button>Save income</button></form></details>
<details><summary>One-off cost (credit top-up and so on)</summary><form method="post" action="/money">${hidden}<input type="hidden" name="action" value="expense"><label>Date <input name="date" type="date" value="${escapeHtml(summary.today)}" required></label><label>Paid to <input name="source" required maxlength="60" placeholder="Higgsfield"></label><label>Amount <input name="amount" inputmode="decimal" required></label><label>Currency <select name="currency"><option>JPY</option><option>USD</option></select></label><label>Note <input name="note" maxlength="100" placeholder="1,000 credits"></label><button>Save cost</button></form></details>
<details><summary>New plan</summary><form method="post" action="/money">${hidden}<input type="hidden" name="action" value="start"><label>Service <input name="provider" required maxlength="40" placeholder="ElevenLabs"></label><label>Plan <input name="plan" required maxlength="40" placeholder="Creator"></label><label>Price <input name="amount" inputmode="decimal" required></label><label>Currency <select name="currency"><option>JPY</option><option>USD</option></select></label><label>Every <select name="cycle"><option value="monthly">month</option><option value="yearly">year</option></select></label><label>First charge <input name="date" type="date" required></label><button>Save plan</button></form></details>
${options === "" ? "" : `<details><summary>Plan changed (upgrade, downgrade, new price)</summary><form method="post" action="/money">${hidden}<input type="hidden" name="action" value="change"><label>Plan <select name="id">${options}</select></label><label>New plan name <input name="plan" required maxlength="40"></label><label>New price <input name="amount" inputmode="decimal" required></label><label>Currency <select name="currency"><option>JPY</option><option>USD</option></select></label><label>From <input name="date" type="date" value="${escapeHtml(summary.today)}" required></label><button>Save change</button></form></details>
<details><summary>Plan cancelled</summary><form method="post" action="/money">${hidden}<input type="hidden" name="action" value="stop"><label>Plan <select name="id">${options}</select></label><label>Last day <input name="date" type="date" value="${escapeHtml(summary.today)}" required></label><button>Save</button></form></details>`}
</section>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Money</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--bad:#ff8a8a;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px 16px}
main{max-width:900px;margin:0 auto;display:grid;gap:16px}h1{margin:0;font-size:24px}h2{margin:0 0 10px;font-size:16px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px;overflow-x:auto}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}.tiles div{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px}.tiles b{display:block;font-size:24px}
.muted{color:var(--muted)}.ok{color:var(--ok)}.bad{color:var(--bad)}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:6px;border-top:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:500;border:0}
ul{list-style:none;margin:0;padding:0;display:grid;gap:6px}details{border-top:1px solid var(--line);padding:8px 0}summary{cursor:pointer;font-weight:600}
form{display:flex;flex-wrap:wrap;gap:10px;align-items:end;margin-top:10px}label{display:grid;gap:4px;font-size:13px;color:var(--muted)}input,select{font:15px system-ui;padding:7px 9px;border-radius:8px;border:1px solid var(--line);background:#0b1222;color:var(--fg);min-width:0}button{font:600 15px system-ui;padding:9px 14px;border-radius:9px;border:0;background:#3f7fd8;color:#fff;cursor:pointer}.note{color:var(--ok)}
</style></head><body><main>
<nav><a href="/">Office</a><a href="/today">Today</a><a href="/chief">Chief</a><a href="/money">Money</a><a href="/budget">Budget</a><a href="/health">Health</a></nav>
<header><h1>Money</h1><p class="muted">${escapeHtml(summary.today)} · costs of running the channels against what they earn · totals in yen at about ¥${summary.rate} per dollar</p>${message ? `<p class="note">${escapeHtml(message)}</p>` : ""}</header>
<div class="tiles"><div><span class="muted">Income this month</span><b class="ok">${yenText(summary.incomeMonth)}</b></div><div><span class="muted">Plans this month</span><b class="bad">${yenText(summary.planCostMonth)}</b></div><div><span class="muted">Other costs this month</span><b class="bad">${yenText(summary.costMonth)}</b><span class="muted">API ${yenText(summary.apiCostMonth)}</span></div><div><span class="muted">Profit this month</span><b class="${summary.profitMonth >= 0 ? "ok" : "bad"}">${signed(summary.profitMonth)}</b></div><div><span class="muted">Since the start</span><b class="${summary.allTime.net >= 0 ? "ok" : "bad"}">${signed(summary.allTime.net)}</b><span class="muted">in ${yenText(summary.allTime.income)} · out ${yenText(summary.allTime.cost)}</span></div></div>
<section><h2>Month by month</h2><table><thead><tr><th>Month</th><th>Income</th><th>Plans</th><th>Other costs</th><th>Net</th></tr></thead><tbody>${months}</tbody></table></section>
<section><h2>Plans</h2>${plans === "" ? '<p class="muted">No plans recorded yet.</p>' : `<table><thead><tr><th>Service</th><th>Price</th><th>Since</th><th>Next charge</th><th>Paid so far</th></tr></thead><tbody>${plans}</tbody></table>`}<p class="muted">Each charge is counted on its own from the plan's start day. A day before each charge your phone asks whether the plan is still the same.</p></section>
<section><h2>This month by source</h2>${rows === "" ? '<p class="muted">Nothing recorded this month.</p>' : `<table><thead><tr><th>Source</th><th>Income</th><th>Cost</th></tr></thead><tbody>${rows}</tbody></table>`}</section>
${forms}
<section><h2>Latest entries</h2>${recent === "" ? '<p class="muted">No entries yet.</p>' : `<ul>${recent}</ul>`}</section>
</main></body></html>`;
}
