import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { readDesk } from "./posting-desk.ts";
import { readScriptLog, validateScriptRequest } from "./script-desk.ts";
import { readAll } from "./store.ts";
import { readQueue, dailyPaths } from "./daily.ts";
import { readMoney } from "./money.ts";
import { scanJsonLines } from "./jsonl.ts";

// Health: one page that says whether every part of the office is working, the errors it has hit, and the
// daily backup of its data files. Read only, apart from writing its own error log and backups.

export type Check = { name: string; ok: boolean; detail: string };

export type ErrorRecord = { time: string; where: string; message: string };

const SECRET = /(sk-[A-Za-z0-9_-]{6,}|x-api-key[^,;]*|Bearer\s+\S+|bot\d{6,12}:[A-Za-z0-9_-]{20,}|\b\d{6,12}:AA[A-Za-z0-9_-]{20,})/gi;

// Error messages are cut short and anything that looks like a key is removed before they are written.
export function cleanMessage(message: string): string {
  return message.replace(SECRET, "[hidden]").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 300);
}

export function recordError(eventLog: string, where: string, error: unknown, now: Date = new Date()): void {
  try {
    const file = join(dirname(eventLog), "errors.jsonl");
    const message = cleanMessage(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    appendFileSync(file, `${JSON.stringify({ time: now.toISOString(), where: cleanMessage(where), message })}\n`, "utf8");
  } catch {
    // The error log must never break the office.
  }
}

export function recentErrors(eventLog: string, limit = 20): ErrorRecord[] {
  const file = join(dirname(eventLog), "errors.jsonl");
  if (!existsSync(file)) return [];
  const out: ErrorRecord[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed = JSON.parse(line) as ErrorRecord;
      if (typeof parsed.time === "string" && typeof parsed.message === "string") out.push({ time: parsed.time, where: String(parsed.where ?? ""), message: parsed.message });
    } catch {
      // skip a broken line
    }
  }
  return out.slice(-limit).reverse();
}

// ---- backups ----

const BACKUP_FILES = ["events.jsonl", "posts.jsonl", "scripts.jsonl", "studio.jsonl", "topics.json", "daily-settings.json", "weather-settings.json", "money.jsonl", "chief.jsonl", "chief-settings.json", "money-settings.json", "reviews.jsonl", "lessons.jsonl", "analytics.jsonl", "inbox.jsonl", "maps.jsonl", "errors.jsonl", "budget-settings.json", "map-planner-settings.json", "inbox-settings.json", "render-status.json"];

// Copies the data files into data/backups/<day>/ once per day. Old backups are kept; nothing is deleted.
export function backupData(eventLog: string, day: string): { made: boolean; folder: string } {
  const data = dirname(eventLog);
  const folder = join(data, "backups", day);
  if (existsSync(folder)) return { made: false, folder };
  mkdirSync(join(folder, "script-requests"), { recursive: true });
  for (const name of BACKUP_FILES) {
    const source = join(data, name);
    if (existsSync(source)) copyFileSync(source, join(folder, name));
  }
  const requests = join(data, "script-requests");
  if (existsSync(requests)) {
    for (const name of readdirSync(requests).filter((file) => file.endsWith(".json"))) copyFileSync(join(requests, name), join(folder, "script-requests", name));
  }
  return { made: true, folder };
}

export function lastBackup(eventLog: string): string | null {
  const root = join(dirname(eventLog), "backups");
  if (!existsSync(root)) return null;
  const days = readdirSync(root).filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort();
  return days.at(-1) ?? null;
}

// ---- checks ----

// Lists each append-only log that has a line which no longer reads as a record (for example cut short by a
// power cut), with how many.
export function intactProblems(data: string): string[] {
  if (!existsSync(data)) return [];
  const out: string[] = [];
  for (const name of readdirSync(data).filter((file) => file.endsWith(".jsonl")).sort()) {
    const { broken } = scanJsonLines(join(data, name));
    if (broken > 0) out.push(`${name} ${broken}`);
  }
  return out;
}

function check(name: string, run: () => string): Check {
  try {
    return { name, ok: true, detail: run() };
  } catch (error) {
    return { name, ok: false, detail: cleanMessage(error instanceof Error ? error.message : String(error)) };
  }
}

export type HealthInput = {
  eventLog: string;
  keyConfigured: boolean;
  textMode: string;
  weather: { fetchedAt: string } | null;
  weatherPlace: boolean;
  sceneFile: string;
  notify?: { setUp: boolean; tokenPresent: boolean; waiting: number; lastSent: string | null };
  today: string;
  now: Date;
};

export function healthChecks(input: HealthInput): Check[] {
  const data = dirname(input.eventLog);
  const checks: Check[] = [
    check("Office log", () => `${readAll(input.eventLog).length} records`),
    check("Posting desk", () => `${readDesk(join(data, "posts.jsonl")).length} records`),
    check("Script log", () => `${readScriptLog(join(data, "scripts.jsonl")).length} records`),
    check("Money log", () => `${readMoney(input.eventLog).length} entries`),
    check("Data files intact", () => {
      const broken = intactProblems(data);
      if (broken.length > 0) throw new Error(`broken lines: ${broken.join(", ")} (a backup is in data/backups)`);
      return "every log line reads";
    }),
    check("Script requests", () => {
      const dir = join(data, "script-requests");
      if (!existsSync(dir)) return "none";
      const files = readdirSync(dir).filter((name) => name.endsWith(".json"));
      for (const name of files) validateScriptRequest(JSON.parse(readFileSync(join(dir, name), "utf8")));
      return `${files.length} valid`;
    }),
    check("Topic queue and daily settings", () => {
      const { topics, settings } = readQueue(dailyPaths(input.eventLog));
      return `${topics.length} topics · ${settings === null ? "no settings" : `${settings.scriptsPerDay} script(s) a day, cap ${settings.dailyCapUsd} USD`}`;
    }),
    check("Office scene", () => {
      if (!existsSync(input.sceneFile)) throw new Error("the scene file is missing");
      return `${Math.round(statSync(input.sceneFile).size / 1024)} KB`;
    }),
    {
      name: "Text-run key",
      ok: input.keyConfigured || input.textMode !== "live",
      detail: input.keyConfigured ? "stored key in use" : input.textMode === "live" ? "live mode but no key" : "mock mode (no key needed)",
    },
    {
      name: "Weather",
      ok: true,
      detail: !input.weatherPlace ? "no place (season is used)" : input.weather === null ? "waiting for the first reading" : `last reading ${input.weather.fetchedAt.slice(11, 16)} UTC`,
    },
  ];
  if (input.notify !== undefined) {
    const n = input.notify;
    checks.push(!n.setUp
      ? { name: "Phone notices", ok: true, detail: "not set up (optional: setup/setup-notify.cmd)" }
      : !n.tokenPresent
        ? { name: "Phone notices", ok: false, detail: "set up, but the bot token was not found: run setup/setup-notify.cmd again" }
        : { name: "Phone notices", ok: true, detail: `on; ${n.waiting} waiting; last sent ${n.lastSent ?? "never"}` });
  }
  const last = lastBackup(input.eventLog);
  checks.push({ name: "Daily backup", ok: last === input.today, detail: last === null ? "no backup yet" : `last ${last}` });
  const errors = recentErrors(input.eventLog, 50);
  const dayAgo = input.now.getTime() - 24 * 3600 * 1000;
  const fresh = errors.filter((item) => Date.parse(item.time) > dayAgo).length;
  checks.push({ name: "Errors in the last 24 hours", ok: fresh === 0, detail: fresh === 0 ? "none" : `${fresh}` });
  return checks;
}

// ---- page ----

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function renderHealthPage(checks: Check[], errors: ErrorRecord[]): string {
  const bad = checks.filter((item) => !item.ok).length;
  const rows = checks.map((item) => `<li><span class="${item.ok ? "ok" : "bad"}">${item.ok ? "✓" : "!"}</span><b>${escape(item.name)}</b><span class="muted">${escape(item.detail)}</span></li>`).join("");
  const errs = errors.length === 0 ? '<p class="muted">No errors recorded.</p>' : `<ul class="errs">${errors.map((item) => `<li><span class="muted">${escape(item.time.replace("T", " ").slice(0, 16))} UTC · ${escape(item.where)}</span><span>${escape(item.message)}</span></li>`).join("")}</ul>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Health</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--bad:#ff6b6b;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px 16px}
main{max-width:820px;margin:0 auto;display:grid;gap:16px}h1{margin:0;font-size:24px}h2{margin:0 0 10px;font-size:16px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px}
ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}li{display:grid;grid-template-columns:22px minmax(0,1fr);gap:2px 8px}li .muted{grid-column:2}
.errs li{grid-template-columns:minmax(0,1fr)}.errs li .muted{grid-column:1}
.ok{color:var(--ok);font-weight:700}.bad{color:var(--bad);font-weight:700}.muted{color:var(--muted)}
</style></head><body><main>
<nav><a href="/">Office</a><a href="/today">Today</a><a href="/scripts">Scripts</a><a href="/studio">Studio</a><a href="/health">Health</a></nav>
<header><h1>Health</h1><p class="${bad === 0 ? "ok" : "bad"}">${bad === 0 ? "Everything is working." : `${bad} thing${bad === 1 ? " needs" : "s need"} attention.`}</p></header>
<section><h2>Checks</h2><ul>${rows}</ul></section>
<section><h2>Recent errors</h2>${errs}</section>
</main></body></html>`;
}
