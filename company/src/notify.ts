// Phone notices (D-070). The office sends short Burmese messages to the owner's own Telegram chat when
// something needs them: a video waiting for review, a review reminder at 20:00 and when it is overdue, numbers
// due 24 hours after posting, errors, the monthly budget at 80% and 100%, and the daily run finishing or failing.
//
// Safety:
// - One way only. The bot never reads or acts on messages sent to it; it only sends to the one chat id the
//   owner set up (data/notify-settings.json).
// - The bot token lives in Windows Credential Manager ("capy-company/notify-bot-token"); the starters put it in
//   CAPY_NOTIFY_TOKEN for that window only. It is never written to a file, a log, a page or an error message.
// - Messages carry no keys, no file paths and no error text: only what happened and which page to open.
// - Each notice is sent once (by its key), at most 10 an hour, never between 23:00 and 07:00 Japan time
//   (held until morning), and dropped after 3 failed tries. Off until the owner sets it up.
// Append-only log: data/notify.jsonl.

import { logTalk } from "./conversation.ts";
import { isNetworkError, netState, setOnline } from "./net.ts";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

import { analyticsDue } from "./analytics.ts";
import { budgetStatus } from "./budget.ts";
import { recentErrors, recordError } from "./health.ts";
import { readJsonLines } from "./jsonl.ts";
import { jstToMs, msToJst, reviewViews } from "./review.ts";

export const NOTICE_KINDS = ["review_ready", "review_reminder", "review_overdue", "analytics_due", "errors", "budget", "daily_done", "daily_failed", "daily_missed", "review_blocked", "posted", "qc", "insights", "policy", "net", "tiktok", "test"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

type Queued = { type: "queued"; id: string; kind: NoticeKind; key: string; text: string; time: string };
type Sent = { type: "sent"; id: string; time: string };
type Failed = { type: "failed"; id: string; status: number; time: string };
type NotifyRecord = Queued | Sent | Failed;

export type NotifySettings = { enabled: boolean; chatId: string };

export type NotifyResponse = { ok: boolean; status: number; json?: () => Promise<unknown>; bytes?: () => Promise<ArrayBuffer> };
// POST for Bot API methods; GET only to download a file the owner sent (D-076).
export type NotifyFetch = (url: string, init: { method: "POST" | "GET"; headers?: Record<string, string>; body?: string | FormData; signal?: AbortSignal }) => Promise<NotifyResponse>;

export const MAX_PER_HOUR = 10;
export const MAX_TRIES = 3;
const QUIET_FROM = 23; // Japan time hours
const QUIET_TO = 7;
const MAX_TEXT = 3800; // Telegram takes 4096; captions to copy must arrive whole (D-091)
const TOKEN = /^\d{6,12}:[A-Za-z0-9_-]{30,60}$/;
const CHAT = /^-?\d{1,20}$/;

export function notifyFile(dataDir: string): string {
  return join(dataDir, "notify.jsonl");
}

export function readNotifySettings(dataDir: string): NotifySettings | null {
  const file = join(dataDir, "notify-settings.json");
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const chatId = String(raw.chatId ?? "");
    if (raw.enabled !== true || !CHAT.test(chatId)) return null;
    return { enabled: true, chatId };
  } catch {
    return null;
  }
}

export function validToken(token: string | undefined): token is string {
  return typeof token === "string" && TOKEN.test(token);
}

function records(dataDir: string): NotifyRecord[] {
  return readJsonLines<NotifyRecord>(notifyFile(dataDir));
}

// Plain text only: control characters removed, kept short.
function cleanText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").slice(0, MAX_TEXT);
}

// Adds a notice unless one with the same key was ever added. Returns true when added.
export function queueNotice(dataDir: string, kind: NoticeKind, key: string, text: string, now = new Date()): boolean {
  const all = records(dataDir);
  if (all.some((r) => r.type === "queued" && r.key === key)) return false;
  const row: Queued = { type: "queued", id: randomUUID(), kind, key: key.slice(0, 120), text: cleanText(text), time: now.toISOString() };
  appendFileSync(notifyFile(dataDir), `${JSON.stringify(row)}\n`, "utf8");
  return true;
}

const PLATFORM_NAME: Record<string, string> = { tiktok: "TikTok", youtube: "YouTube", youtube_shorts: "YouTube Shorts", youtube_my: "YouTube (မြန်မာ)", facebook: "Facebook", instagram: "Instagram" };

function when(jst: string): string {
  return jst.replace("T", " ");
}

// Looks at the office and queues every notice that is due. Returns how many were added.
// options.cards: the phone review (D-072) sends each new review as a video card itself, so no text notice.
// The night run starts on this day (D-071). A day counts as missed when it is over and has no
// daily-runs/<day>.done (written at the end of every run, also one with problems). Only while the owner has
// turned daily work on (daily-settings.json with shorts or long videos), and only the last 7 days (D-077).
export const NIGHT_RUN_FROM = "2026-12-05";

export function missedRuns(dataDir: string, today: string): { day: string; started: boolean }[] {
  try {
    const settings = JSON.parse(readFileSync(join(dataDir, "daily-settings.json"), "utf8")) as { scriptsPerDay?: unknown; longPerWeek?: unknown };
    if (!(Number(settings.scriptsPerDay) > 0 || Number(settings.longPerWeek) > 0)) return [];
  } catch {
    return [];
  }
  const out: { day: string; started: boolean }[] = [];
  const base = Date.parse(`${today}T00:00:00Z`);
  for (let back = 1; back <= 7; back += 1) {
    const day = new Date(base - back * 86400000).toISOString().slice(0, 10);
    if (day < NIGHT_RUN_FROM) break;
    const runs = join(dataDir, "daily-runs");
    if (existsSync(join(runs, `${day}.done`))) continue;
    out.push({ day, started: existsSync(join(runs, `${day}.log`)) });
  }
  return out;
}

export function collectNotices(eventLog: string, now = new Date(), options: { cards?: boolean } = {}): number {
  const dataDir = dirname(eventLog);
  let added = 0;
  const add = (kind: NoticeKind, key: string, text: string): void => {
    if (queueNotice(dataDir, kind, key, text, now)) added += 1;
  };
  const nowMs = now.getTime();
  const nowJst = msToJst(nowMs);

  for (const v of reviewViews(dataDir, now).filter((x) => x.status === "waiting")) {
    const where = `${v.requestId} (${PLATFORM_NAME[v.platform] ?? v.platform})`;
    const due = jstToMs(v.dueAt);
    if (due < nowMs) {
      add("review_overdue", `overdue:${v.id}`, `⚠️ Review နောက်ကျနေပြီ\n${where}\nတင်ရမယ့်အချိန်: ${when(v.publishAt)}\nOffice app → Review မှာ Approve ဒါမှမဟုတ် Reject နှိပ်ပေးပါ။`);
      continue;
    }
    if (options.cards !== true) add("review_ready", `review:${v.id}`, `📋 Video တစ်ခု Review ရောက်ပြီ\n${where}\nတင်ရမယ့်အချိန်: ${when(v.publishAt)}\nစစ်ရမယ့်နောက်ဆုံးအချိန်: ${when(v.dueAt)}\nOffice app → Review`);
    const remindAt = `${v.dueAt.slice(0, 10)}T20:00`;
    if (nowJst >= remindAt) {
      add("review_reminder", `remind:${v.id}`, `⏰ သတိပေးချက်: ${where} ကို ဒီည ${v.dueAt.slice(11)} မတိုင်ခင် Review လုပ်ပေးပါ။`);
    }
  }

  for (const n of analyticsDue(dataDir, now).needNumbers) {
    add("analytics_due", `analytics:${n.id}`, `📊 ${n.requestId} (${PLATFORM_NAME[n.platform] ?? n.platform}) တင်ပြီး ၂၄ နာရီ ပြည့်ပြီ။\nOffice app → Analytics မှာ ဂဏန်းတွေ ထည့်ပေးပါ။`);
  }

  const hourAgo = nowMs - 3600 * 1000;
  const fresh = recentErrors(eventLog, 200).filter((e) => Date.parse(e.time) >= hourAgo);
  if (fresh.length > 0) {
    add("errors", `errors:${nowJst.slice(0, 13)}`, `🔴 Office မှာ error ${fresh.length} ခု တက်နေတယ် (နောက်ဆုံး ၁ နာရီ)။\nOffice app → Health မှာ ကြည့်ပါ။`);
  }

  const missed = missedRuns(dataDir, nowJst.slice(0, 10));
  if (missed.length > 0) {
    const last = missed[0]!;
    const why = last.started ? "စခဲ့ပေမဲ့ မပြီးခဲ့ပါ" : "laptop ပိတ်ထားလို့ ဒါမှမဟုတ် internet မရလို့ မစခဲ့ပါ";
    const more = missed.length > 1 ? `\nနောက်ဆုံး ၇ ရက်မှာ ${missed.length} ရက် လွတ်ခဲ့ပါတယ်: ${missed.map((m) => m.day.slice(5)).join(", ")}` : "";
    add("daily_missed", `missed:${last.day}`, `⚠️ ${last.day} ရဲ့ night run ${why}။ အဲ့ဒီနေ့အတွက် video မထွက်ခဲ့ပါ။${more}\nဒီနေ့ 08:00–24:00 အတွင်း laptop ဖွင့်ပြီး internet ချိတ်ထားရင် ဒီနေ့အတွက် run ပါမယ်။`);
  }

  try {
    const budget = budgetStatus(eventLog, nowJst.slice(0, 10));
    if (budget.set && budget.budgetYen > 0) {
      const used = budget.spentYen / budget.budgetYen;
      const month = nowJst.slice(0, 7);
      if (used >= 1) add("budget", `budget100:${month}`, `🛑 ဒီလ budget ¥${budget.budgetYen.toLocaleString("en-US")} ကုန်သွားပြီ။ ငွေကုန်တဲ့ အလုပ်တွေ ရပ်ထားပါတယ်။\nOffice app → Budget`);
      else if (used >= 0.8) add("budget", `budget80:${month}`, `💴 ဒီလ budget ရဲ့ ${Math.floor(used * 100)}% သုံးပြီးပြီ (¥${Math.round(budget.spentYen).toLocaleString("en-US")} / ¥${budget.budgetYen.toLocaleString("en-US")})။\nOffice app → Budget`);
    }
  } catch {
    // a broken budget or money file shows on the Health page; no notice needed here
  }
  return added;
}

export function quietNow(now: Date): boolean {
  const hour = Number(msToJst(now.getTime()).slice(11, 13));
  return hour >= QUIET_FROM || hour < QUIET_TO;
}

export type SendResult = { sent: number; failed: number; held: number; reason?: string };

// Sends what is waiting. Never throws; never puts the token anywhere but the request address.
export async function sendPending(eventLog: string, token: string | undefined, fetchImpl: NotifyFetch | undefined, now = new Date(), options: { ignoreQuiet?: boolean } = {}): Promise<SendResult> {
  const dataDir = dirname(eventLog);
  const settings = readNotifySettings(dataDir);
  if (settings === null) return { sent: 0, failed: 0, held: 0, reason: "not set up" };
  if (!validToken(token) || fetchImpl === undefined) return { sent: 0, failed: 0, held: 0, reason: "no token" };
  const all = records(dataDir);
  const sentIds = new Set(all.filter((r) => r.type === "sent").map((r) => r.id));
  const tries = new Map<string, number>();
  for (const r of all) if (r.type === "failed") tries.set(r.id, (tries.get(r.id) ?? 0) + 1);
  const waiting = all.filter((r): r is Queued => r.type === "queued" && !sentIds.has(r.id) && (tries.get(r.id) ?? 0) < MAX_TRIES);
  if (waiting.length === 0) return { sent: 0, failed: 0, held: 0 };
  if (options.ignoreQuiet !== true && quietNow(now)) return { sent: 0, failed: 0, held: waiting.length, reason: "quiet hours" };
  if (!netState().online) return { sent: 0, failed: 0, held: waiting.length, reason: "offline" }; // kept until the internet is back (D-081)

  const hourAgo = now.getTime() - 3600 * 1000;
  let budget = MAX_PER_HOUR - all.filter((r) => r.type === "sent" && Date.parse(r.time) >= hourAgo).length;
  let sent = 0;
  let failed = 0;
  for (const notice of waiting) {
    if (budget <= 0) break;
    let status = 0;
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: settings.chatId, text: notice.text, disable_web_page_preview: true }),
      });
      status = response.status;
      if (response.ok) {
        appendFileSync(notifyFile(dataDir), `${JSON.stringify({ type: "sent", id: notice.id, time: now.toISOString() } satisfies Sent)}\n`, "utf8");
        logTalk(dataDir, "bot", notice.text, now); // the Chief sees the notices too (D-083)
        sent += 1;
        budget -= 1;
        continue;
      }
    } catch (error) {
      // no internet: keep every notice for later without using up its tries (D-081)
      if (isNetworkError(error)) {
        setOnline(false, now);
        break;
      }
      status = 0; // network error; the message (which may hold the address) is not kept
    }
    appendFileSync(notifyFile(dataDir), `${JSON.stringify({ type: "failed", id: notice.id, status, time: now.toISOString() } satisfies Failed)}\n`, "utf8");
    failed += 1;
    if (status === 401 || status === 403 || status === 404) {
      recordError(eventLog, "phone notices", new Error(`Telegram refused the bot (status ${status}); run setup/setup-notify.cmd again`), now);
      break;
    }
  }
  return { sent, failed, held: waiting.length - sent - failed };
}

export function notifyState(dataDir: string, token: string | undefined): { setUp: boolean; tokenPresent: boolean; waiting: number; lastSent: string | null } {
  const all = records(dataDir);
  const sentIds = new Set(all.filter((r) => r.type === "sent").map((r) => r.id));
  const sent = all.filter((r): r is Sent => r.type === "sent");
  return {
    setUp: readNotifySettings(dataDir) !== null,
    tokenPresent: validToken(token),
    waiting: all.filter((r) => r.type === "queued" && !sentIds.has(r.id)).length,
    lastSent: sent.at(-1)?.time ?? null,
  };
}

// Runs inside the office: collects and sends every 5 minutes (and once shortly after start).
export function notifyWatcher(eventLog: string, token: string | undefined, fetchImpl: NotifyFetch | undefined, now: () => Date): { stop: () => void; tick: () => Promise<void> } {
  let busy = false;
  const tick = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      // the office also runs the phone review (D-072), which sends each new review as a video card
      collectNotices(eventLog, now(), { cards: true });
      await sendPending(eventLog, token, fetchImpl, now());
    } catch (error) {
      recordError(eventLog, "phone notices", error, now());
    } finally {
      busy = false;
    }
  };
  if (readNotifySettings(dirname(eventLog)) === null || !validToken(token) || fetchImpl === undefined) {
    return { stop: () => undefined, tick };
  }
  const first = setTimeout(() => void tick(), 30_000);
  const timer = setInterval(() => void tick(), 5 * 60_000);
  first.unref();
  timer.unref();
  return { stop: () => { clearTimeout(first); clearInterval(timer); }, tick };
}

// ---- CLI: run | event daily-done | event daily-failed | test ----
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const args = process.argv.slice(2);
  const fileAt = args.indexOf("--file");
  const eventLog = fileAt >= 0 ? args[fileAt + 1] : undefined;
  if (eventLog === undefined) {
    process.stderr.write("missing --file\n");
    process.exit(2);
  }
  const dataDir = dirname(eventLog);
  const token = process.env.CAPY_NOTIFY_TOKEN;
  const post = globalThis["fetch"] as typeof fetch;
  const platform: NotifyFetch = async (url, init) => {
    const response = await post(url, { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) });
    return { ok: response.ok, status: response.status, json: () => response.json() };
  };
  const now = new Date();
  const [command, what] = args;
  if (command === "event" && (what === "daily-done" || what === "daily-failed")) {
    const day = msToJst(now.getTime()).slice(0, 10);
    if (what === "daily-done") queueNotice(dataDir, "daily_done", `daily-done:${day}`, `✅ ဒီနေ့ daily run ပြီးပါပြီ (${day})။ Video ပြီးတာနဲ့ Review ကို ရောက်လာပါမယ်။`, now);
    else queueNotice(dataDir, "daily_failed", `daily-failed:${day}`, `❌ ဒီနေ့ daily run မှာ ပြဿနာ တက်သွားတယ် (${day})။ Office app → Health မှာ ကြည့်ပါ။`, now);
  } else if (command === "test") {
    queueNotice(dataDir, "test", `test:${now.toISOString()}`, "✅ AI Agents Company — ဖုန်းသတိပေးချက် ချိတ်ပြီးပါပြီ။ Review၊ error၊ budget စတာတွေကို ဒီကနေ ပို့ပေးပါမယ်။", now);
  } else if (command === "run") {
    collectNotices(eventLog, now);
  } else {
    process.stderr.write("usage: notify.ts run|test|event daily-done|event daily-failed [--file events.jsonl]\n");
    process.exit(2);
  }
  // the test message is sent even in quiet hours, so setup can be checked at night
  void sendPending(eventLog, token, platform, now, { ignoreQuiet: command === "test" }).then((result) => {
    process.stdout.write(`notices: sent ${result.sent}, failed ${result.failed}, held ${result.held}${result.reason ? ` (${result.reason})` : ""}\n`);
    process.exitCode = command === "test" && result.sent === 0 ? 1 : 0;
  });
}
