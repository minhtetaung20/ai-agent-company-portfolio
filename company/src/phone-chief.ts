// Talking to the Chief from the phone (D-079). A Telegram message that is not a money line, a command or a
// reject reason goes to the Chief (chief.ts), the same conversation as the laptop's Chief page. The Chief
// answers in the owner's language. Anything that would change records (queue a topic, plan or mark a post,
// save numbers, record money) is not done straight away: each comes back as a card with ✅ / ❌, and runs only
// on ✅. Reports and summaries are answered at once.
//
// Cost: each message is one to four Claude calls inside the Chief's own daily limit (chief-settings.json,
// approved at 0.30 USD a day, raised to 1.00 USD on 2026-12-07 for D-083) and the monthly budget. Without the live key the bot says the Chief is not
// connected yet. Log: data/phone-chief.jsonl (append-only).

import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

import { runAction, type ChiefOp, type ChiefTurn, type Floor, type HeldAction } from "./chief.ts";
import { readJsonLines } from "./jsonl.ts";
import { msToJst } from "./review.ts";

export type Bot = (method: string, payload: Record<string, unknown> | FormData, signal?: AbortSignal) => Promise<{ ok: boolean; status: number; result: unknown }>;
export type AskChief = (text: string, now: Date) => Promise<ChiefTurn>;
// Carries out one operation the Chief asked for (D-083) and returns a short line for the owner ("" = say nothing).
export type RunOp = (op: ChiefOp) => Promise<string>;

type Card = { type: "chiefcard"; key: string; floor: Floor; action: Record<string, unknown>; messageId: number; time: string };
type Done = { type: "chiefdone"; key: string; result: "ok" | "no"; outcome: string; time: string };
type Row = Card | Done;

const CARD_DAYS = 3;

function logFile(dataDir: string): string {
  return join(dataDir, "phone-chief.jsonl");
}
function rows(dataDir: string): Row[] {
  return readJsonLines<Row>(logFile(dataDir));
}
function write(dataDir: string, row: Row): void {
  appendFileSync(logFile(dataDir), `${JSON.stringify(row)}\n`, "utf8");
}

const s = (v: unknown, n = 80): string => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").slice(0, n);

export function actionLabel(h: HeldAction): string {
  const a = h.action;
  switch (a.type) {
    case "queue_topic":
      return `📚 Topic ထည့်မယ်: ${s(a.topic, 120)} (${a.format === "long" ? "long video, " : ""}${s(a.targetSeconds, 6)} s)`;
    case "plan_post":
      return `🗓 Post စီစဉ်မယ်: ${s(a.channel, 20)} ${s(a.platform, 20)} ${s(a.date, 10)} — ${s(a.title)}`;
    case "mark_post":
      return `✔️ ${s(a.postId, 40)} ကို "${s(a.state, 10)}" လို့ မှတ်မယ်`;
    case "record_metrics":
      return `📊 ${s(a.postId, 40)} ဂဏန်းတွေ မှတ်မယ်: views ${s(a.views, 10)}, likes ${s(a.likes, 10)}`;
    case "record_income":
    case "record_expense":
      return `💴 ${a.type === "record_income" ? "ဝင်ငွေ" : "ကုန်ကျငွေ"} မှတ်မယ်: ${s(a.source, 40)} ${a.currency === "USD" ? "$" : "¥"}${s(a.amount, 12)} (${s(a.date, 10)})`;
    default:
      return `${s(a.type, 30)}`;
  }
}

export async function handleChiefText(eventLog: string, bot: Bot, chatId: string, text: string, ask: AskChief, now: Date, runOp?: RunOp): Promise<void> {
  const dataDir = dirname(eventLog);
  await bot("sendChatAction", { chat_id: chatId, action: "typing" });
  const turn = await ask(text.slice(0, 2000), now);
  if (!turn.ok && turn.reason === "off") {
    await bot("sendMessage", { chat_id: chatId, text: "🧑‍💼 Chief ကို Claude API ချိတ်ပြီးမှ (Dec 5 ကစ) ဒီကနေ စကားပြောလို့ ရပါမယ်။ အခုတော့ ငွေစာရင်း ရေးနည်းအတွက် help လို့ ပို့ပါ။" });
    return;
  }
  if (!turn.ok && turn.reply === undefined) {
    await bot("sendMessage", { chat_id: chatId, text: "🧑‍💼 Chief ဆီ မရောက်ပါ။ ခဏနေ ပြန်ပို့ကြည့်ပါ။ (Office app → Health မှာ ကြည့်လို့ရပါတယ်)" });
    return;
  }
  const parts = [`🧑‍💼 ${(turn.reply ?? "").replace(/^\s*(?:🧑‍💼\s*)+/u, "")}`.trim()];
  if (turn.results.length > 0) parts.push("", ...turn.results.slice(0, 5).map((r) => `• ${r.slice(0, 300)}`));
  if (turn.held.length > 0) parts.push("", `အောက်က ${turn.held.length} ခုကို ✅ နှိပ်မှ လုပ်ပါမယ်။`);
  await bot("sendMessage", { chat_id: chatId, text: parts.join("\n").slice(0, 4000) });
  for (const h of turn.held.slice(0, 5)) {
    const key = randomBytes(4).toString("hex");
    const reply = await bot("sendMessage", { chat_id: chatId, text: actionLabel(h), reply_markup: { inline_keyboard: [[{ text: "✅ လုပ်ပါ", callback_data: `c:${key}:ok` }, { text: "❌ မလုပ်နဲ့", callback_data: `c:${key}:no` }]] } });
    const messageId = Number((reply.result as { message_id?: unknown } | null)?.message_id);
    if (reply.ok && Number.isInteger(messageId)) write(dataDir, { type: "chiefcard", key, floor: h.floor, action: h.action, messageId, time: now.toISOString() });
  }
  // the Chief's own operations (D-083) run after its answer is on the screen (a plan takes a minute or two)
  const done: string[] = [];
  for (const op of runOp !== undefined ? turn.ops ?? [] : []) {
    try {
      const line = await runOp!(op);
      if (line !== "") done.push(line.slice(0, 600));
    } catch (error) {
      done.push(`⚠️ ${error instanceof Error ? error.message.slice(0, 150) : "မလုပ်နိုင်ပါ"}`);
    }
  }
  if (done.length > 0) await bot("sendMessage", { chat_id: chatId, text: done.join("\n").slice(0, 4000) });
}

// What the owner chose on one card. Returns the answer text and the label left on the card.
export async function applyChiefChoice(eventLog: string, key: string, choice: "ok" | "no", now: Date): Promise<{ text: string; label: string }> {
  const dataDir = dirname(eventLog);
  const all = rows(dataDir);
  const card = all.filter((r): r is Card => r.type === "chiefcard").find((r) => r.key === key);
  if (card === undefined || now.getTime() - Date.parse(card.time) > CARD_DAYS * 86400000) return { text: "ဒီခလုတ် မသုံးနိုင်တော့ပါ။", label: "" };
  if (all.some((r) => r.type === "chiefdone" && r.key === key)) return { text: "လုပ်ပြီးသားပါ။", label: "" };
  if (choice === "no") {
    write(dataDir, { type: "chiefdone", key, result: "no", outcome: "", time: now.toISOString() });
    return { text: "မလုပ်ပါ။", label: "❌ မလုပ်ခဲ့ပါ" };
  }
  const done = await runAction(eventLog, card.floor, card.action, msToJst(now.getTime()).slice(0, 10), now);
  write(dataDir, { type: "chiefdone", key, result: "ok", outcome: done.result.slice(0, 200), time: now.toISOString() });
  return done.ok ? { text: "✅ လုပ်ပြီးပါပြီ", label: `✅ ${done.result}`.slice(0, 60) } : { text: `မလုပ်နိုင်ပါ: ${done.result}`.slice(0, 190), label: "⚠️ မလုပ်နိုင်ခဲ့ပါ" };
}
