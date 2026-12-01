// The weekly report to the owner, in Burmese (playbook 6.4): what was made, what the owner decided, what the
// company learned, what it cost, what comes next and the decisions the owner needs to make.
// Shown at /report; on Sundays (Japan) the daily run also saves it to content/battle-atlas/reports/.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { budgetStatus } from "./budget.ts";
import { calendarRows } from "./calendar.ts";
import { readLessons } from "./lessons.ts";
import { claudeAllowed } from "./map-planner.ts";
import { apiSpendByDay, yenPerDollar } from "./money.ts";
import { loadNames } from "./names.ts";
import { reviewViews } from "./review.ts";

export type WeeklyReport = { from: string; to: string; lines: string[]; decisions: string[]; text: string };

function dayOf(ms: number): string {
  return new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

export function weeklyReport(eventLog: string, now = new Date()): WeeklyReport {
  const dataDir = dirname(eventLog);
  const to = dayOf(now.getTime());
  const from = dayOf(now.getTime() - 6 * 86400 * 1000);
  const inWeek = (iso: string) => {
    const d = dayOf(Date.parse(iso));
    return d >= from && d <= to;
  };
  const rows = calendarRows(dataDir, now);
  const reviews = reviewViews(dataDir, now);
  const sentThisWeek = reviews.filter((r) => inWeek(r.createdAt));
  const decided = reviews.filter((r) => r.decision && inWeek(r.decision.time));
  const approved = decided.filter((r) => r.status === "approved");
  const rejected = decided.filter((r) => r.status === "rejected");
  const waiting = reviews.filter((r) => r.status === "waiting");
  const lessons = readLessons(dataDir).filter((l) => inWeek(l.time));
  const rate = yenPerDollar(eventLog);
  let weekMicros = 0;
  for (const [day, micros] of apiSpendByDay(eventLog)) if (day >= from && day <= to) weekMicros += micros;
  const weekYen = Math.round((weekMicros / 1e6) * rate);
  const budget = budgetStatus(eventLog, to);
  let queue: string[] = [];
  const topics = join(dataDir, "topics.json");
  if (existsSync(topics)) {
    try {
      queue = (JSON.parse(readFileSync(topics, "utf8")) as { topic?: string }[]).map((t) => String(t.topic ?? "")).filter(Boolean);
    } catch {
      queue = [];
    }
  }
  const proposedNames = loadNames().names.filter((n) => n.status === "proposed").length;

  const lines: string[] = [];
  lines.push(`# အပတ်စဉ် report (${from} မှ ${to})`);
  lines.push("");
  lines.push("## ဒီအပတ် လုပ်ခဲ့တာ");
  lines.push(`- Video စုစုပေါင်း: ${rows.length} ခု (draft ပြီးပြီ ${rows.filter((r) => r.done.draft).length} ခု)`);
  lines.push(`- စစ်ဖို့ ပို့ခဲ့တာ: ${sentThisWeek.length} ခု · approve ${approved.length} · reject ${rejected.length} · စောင့်နေဆဲ ${waiting.length}`);
  for (const r of rejected) lines.push(`  - ${r.requestId} (${r.platform}) reject: "${r.decision?.reason ?? ""}"`);
  lines.push("");
  lines.push("## Company သင်ယူခဲ့တာ (lessons)");
  if (lessons.length === 0) lines.push("- ဒီအပတ် lesson အသစ် မရှိပါ");
  for (const l of lessons) lines.push(`- [${l.area}] ${l.text} (${l.source === "owner" ? "သင့် review ကနေ" : "စစ်ဆေးချက်ကနေ"})`);
  lines.push("");
  lines.push("## ကုန်ကျစရိတ်");
  lines.push(`- ဒီအပတ် Claude API: ¥${weekYen.toLocaleString("en-US")}`);
  lines.push(`- ဒီလ သုံးပြီး: ¥${budget.spentYen.toLocaleString("en-US")}${budget.set ? ` / budget ¥${budget.budgetYen.toLocaleString("en-US")} (ကျန် ¥${budget.leftYen.toLocaleString("en-US")})` : " (လစဉ် budget မသတ်မှတ်ရသေးပါ)"}`);
  lines.push("- Higgsfield / ElevenLabs credit: မသုံးရသေးပါ (မချိတ်ရသေးပါ)");
  lines.push("");
  lines.push("## နောက်အပတ် အစီအစဉ်");
  if (queue.length === 0) lines.push("- တန်းစီထားတဲ့ topic မရှိပါ");
  for (const q of queue.slice(0, 7)) lines.push(`- ${q}`);
  const decisions: string[] = [];
  if (waiting.length > 0) decisions.push(`Review စောင့်နေတဲ့ video ${waiting.length} ခု ကို စစ်ပေးပါ (Review page)`);
  if (!budget.set) decisions.push("လစဉ် budget သတ်မှတ်မလား? (Budget page)");
  if (!claudeAllowed(dataDir)) decisions.push("Claude နဲ့ မြေပုံ spec ထုတ်တာကို ဖွင့်မလား? (video တစ်ပုဒ် ~$0.03)");
  decisions.push("ElevenLabs အသံ ချိတ်မလား? (API key နဲ့ ခွင့်ပြုချက် လိုပါတယ်)");
  if (proposedNames > 0) decisions.push(`နာမည် အဘိဓာန်မှာ စစ်ဖို့ ${proposedNames} ခု ရှိပါတယ် (company/rules/names.json)`);
  lines.push("");
  lines.push("## သင် ဆုံးဖြတ်ပေးဖို့ လိုတာ");
  decisions.forEach((d, i) => lines.push(`${i + 1}. ${d}`));
  return { from, to, lines, decisions, text: `${lines.join("\n")}\n` };
}

export function saveWeeklyReport(eventLog: string, now = new Date()): string {
  const r = weeklyReport(eventLog, now);
  const dir = join(dirname(eventLog), "..", "..", "content", "battle-atlas", "reports");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `week-${r.to}.md`);
  writeFileSync(file, r.text, "utf8");
  return file;
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function renderReportPage(r: WeeklyReport): string {
  const html = r.lines.map((l) => {
    if (l.startsWith("# ")) return `<h1>${escape(l.slice(2))}</h1>`;
    if (l.startsWith("## ")) return `<h2>${escape(l.slice(3))}</h2>`;
    if (l === "") return "";
    return `<p>${escape(l)}</p>`;
  }).join("");
  return `<!doctype html><html lang="my"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Report</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.8 "Myanmar Text",system-ui,"Segoe UI",sans-serif;padding:24px 16px}main{max-width:820px;margin:0 auto}
a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap;margin-bottom:12px}section{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px}h1{font-size:22px;margin:0 0 8px}h2{font-size:17px;margin:18px 0 4px}p{margin:2px 0}
</style></head><body><main><nav><a href="/">Office</a><a href="/today">Today</a><a href="/calendar">Calendar</a><a href="/review">Review</a><a href="/report">Report</a></nav><section>${html}</section></main></body></html>`;
}

const COMPANY = fileURLToPath(new URL("..", import.meta.url));

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const eventLog = join(COMPANY, "data", "events.jsonl");
  const cmd = process.argv[2];
  const sundayJst = new Date(Date.now() + 9 * 3600 * 1000).getUTCDay() === 0;
  if (cmd === "weekly" || (cmd === "weekly-if-sunday" && sundayJst)) process.stdout.write(`weekly report saved: ${saveWeeklyReport(eventLog)}\n`);
  else if (cmd === "weekly-if-sunday") process.stdout.write("weekly report: not Sunday\n");
  else {
    process.stderr.write("usage: report.ts weekly | weekly-if-sunday\n");
    process.exitCode = 1;
  }
}
