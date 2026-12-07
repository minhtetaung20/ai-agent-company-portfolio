// Review on the phone (D-072). Each video waiting for review is sent to the owner's Telegram chat as a small
// video (720x1280, made in the same pass as the draft) with two buttons: Approve and Reject. Reject asks which
// part was wrong (the same areas as the Review page) and then the reason, typed as a reply. The decision goes
// through review.ts exactly like the Review page: Approve builds the posting package, whose caption, title and
// steps are then sent to the phone so the owner can post from there; Reject becomes a lesson (and a script
// revision only when the script is at fault).
//
// Safety:
// - Only button presses and replies from the owner's own private chat (the chat id saved by setup-notify.cmd,
//   checked against both the sender and the chat) are acted on. Everything else is ignored without an answer.
// - Buttons carry a random 8-character card key, never a file name or id; an unknown key does nothing.
// - Each Telegram update is handled once (its offset is saved). A decided video can be decided again only
//   after ↩️ Undo (until its posting time, D-073).
// - Nothing is posted. Video files larger than Telegram's 50 MB bot limit are not sent (text card only).
// Log: data/phone-review.jsonl (append-only).

import { decidePlan } from "./ai-atlas-planner.ts";
import { clearBusy, setBusy, statusText } from "./activity.ts";
import { channelOf, isExternal, packageDirFor, sourceDirFor } from "./channels.ts";
import { netState } from "./net.ts";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

import { recordError } from "./health.ts";
import { readJsonLines } from "./jsonl.ts";
import { LESSON_AREAS } from "./lessons.ts";
import { quietNow, readNotifySettings, validToken, type NotifyFetch } from "./notify.ts";
import { decide, msToJst, ReviewError, reviewViews, undoDecision, type ReviewView } from "./review.ts";
import { confirmRenewal, nextRenewal, stopSubscription, subscriptions } from "./subscriptions.ts";
import { applyMoneyChoice, handleMoneyText, handleReceiptPhoto, type FileGet, type PhotoMessage } from "./phone-money.ts";
import type { AnthropicTransport } from "./anthropic-text.ts";
import { applyChiefChoice, handleChiefText, type AskChief } from "./phone-chief.ts";
import { qcFor, qcLine, qcPending, readQcSettings, runQc } from "./qc.ts";

type Card = { type: "card"; key: string; reviewId: string; messageId: number; withVideo: boolean; time: string };
type Pending = { type: "pending"; key: string; area: string; promptId: number; time: string };
type Done = { type: "done"; key: string; decision: "approved" | "rejected" | "undone"; time: string };
type Offset = { type: "offset"; next: number; time: string };
type PlanCard = { type: "plancard"; key: string; sub: string; renewal: string; messageId: number; time: string };
type Removed = { type: "removed"; messageId: number; ok: boolean; time: string };
type Row = Card | Pending | Done | Offset | PlanCard | Removed;

export const TELEGRAM_VIDEO_LIMIT = 49 * 1024 * 1024;

const AREA_LABEL: Record<string, string> = {
  script: "Script / ဇာတ်ကြောင်း",
  facts: "Facts / အချက်အလက်",
  visuals: "Visuals / ပုံ",
  subtitles: "Subtitles / စာတန်း",
  caption: "Caption",
  length: "Length / အရှည်",
  voice: "Voice / အသံ",
  other: "Other / အခြား",
};

const PLATFORM_NAME: Record<string, string> = { tiktok: "TikTok", youtube: "YouTube", youtube_shorts: "YouTube Shorts", youtube_my: "YouTube (မြန်မာ)", facebook: "Facebook", instagram: "Instagram" };
function where(view: ReviewView): string {
  const name = PLATFORM_NAME[view.platform] ?? view.platform;
  return view.channel === "ai-atlas" ? `AI Atlas Myanmar · ${name}` : name;
}

function logFile(dataDir: string): string {
  return join(dataDir, "phone-review.jsonl");
}

function rows(dataDir: string): Row[] {
  return readJsonLines<Row>(logFile(dataDir));
}

function write(dataDir: string, row: Row): void {
  appendFileSync(logFile(dataDir), `${JSON.stringify(row)}\n`, "utf8");
}

export type Bot = (method: string, payload: Record<string, unknown> | FormData, signal?: AbortSignal) => Promise<{ ok: boolean; status: number; result: unknown }>;

// One Telegram Bot API call. The token only ever goes into the request address.
export function makeBot(token: string, fetchImpl: NotifyFetch): Bot {
  return async (method, payload, signal) => {
    if (!/^[A-Za-z]{3,40}$/.test(method)) throw new Error("bad method");
    const form = payload instanceof FormData;
    let response;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        ...(form ? {} : { headers: { "content-type": "application/json" } }),
        body: form ? payload : JSON.stringify(payload),
        ...(signal ? { signal } : {}),
      });
    } catch {
      return { ok: false, status: 0, result: null }; // the error message may hold the address: not kept
    }
    let result: unknown = null;
    try {
      const body = (await response.json?.()) as { result?: unknown } | undefined;
      result = body?.result ?? null;
    } catch {
      result = null;
    }
    return { ok: response.ok, status: response.status, result };
  };
}

// Downloads one file the owner sent (a receipt picture), at most 5 MB. The token only goes into the address.
export function makeFileGet(token: string, fetchImpl: NotifyFetch): FileGet {
  return async (filePath) => {
    if (!/^[A-Za-z0-9_./-]{1,200}$/.test(filePath) || filePath.includes("..")) return null;
    try {
      const response = await fetchImpl(`https://api.telegram.org/file/bot${token}/${filePath}`, { method: "GET", signal: AbortSignal.timeout(30_000) });
      if (!response.ok || response.bytes === undefined) return null;
      const buffer = await response.bytes();
      return buffer.byteLength <= 5 * 1024 * 1024 ? new Uint8Array(buffer) : null;
    } catch {
      return null;
    }
  };
}

function draftsDir(dataDir: string): string {
  return join(dataDir, "..", "..", "content", "battle-atlas", "drafts");
}

// The phone copy of a review's video, if it was made and fits Telegram's limit.
export function previewFor(dataDir: string, view: ReviewView): string | undefined {
  // AI Atlas videos are finished, phone-sized files: the video itself is the phone copy
  const file = isExternal(view) ? join(sourceDirFor(dataDir, view), view.video) : join(draftsDir(dataDir), view.video.replace(/\.mp4$/, ".preview.mp4"));
  if (!existsSync(file)) return undefined;
  const size = statSync(file).size;
  return size > 0 && size <= TELEGRAM_VIDEO_LIMIT ? file : undefined;
}

function cardText(view: ReviewView, dataDir?: string): string {
  const qc = dataDir !== undefined ? qcLine(dataDir, view.id) : "";
  const lines = [
    `📋 Review: ${view.requestId} (${where(view)})`,
    `တင်မယ့်အချိန်: ${view.publishAt.replace("T", " ")}`,
    `စစ်ရမယ့်နောက်ဆုံးအချိန်: ${view.dueAt.replace("T", " ")}`,
    "",
    ...(qc ? [qc, ""] : []),
    view.caption.slice(0, 600),
  ];
  return lines.join("\n").slice(0, 1000);
}

function buttons(key: string): Record<string, unknown> {
  return { inline_keyboard: [[{ text: "✅ Approve", callback_data: `a:${key}` }, { text: "❌ Reject", callback_data: `r:${key}` }]] };
}

// After a decision: what was decided, and Undo until the posting time (D-073).
function decidedButtons(key: string, decision: "approved" | "rejected"): Record<string, unknown> {
  return { inline_keyboard: [[{ text: decision === "approved" ? "✅ Approved" : "❌ Rejected", callback_data: "x" }, { text: "↩️ Undo", callback_data: `u:${key}` }]] };
}

// Sends a card for every waiting review that has none yet. A review whose phone copy is not there yet waits up
// to 10 minutes for it (the draft saves it first), then gets a text card.
// Reviews whose card is being uploaded right now. On the phone hotspot a 30 MB video card can take more than
// the one-minute timer, and the card is recorded only once Telegram has it: without this the next minute sent
// the same video again (the first long video went out about 80 times, 2026-12-05).
const sendingCards = new Set<string>();

export async function sendCards(eventLog: string, bot: Bot, now = new Date(), hasKey = false): Promise<number> {
  const dataDir = dirname(eventLog);
  const settings = readNotifySettings(dataDir);
  if (settings === null || quietNow(now)) return 0;
  const carded = new Set(rows(dataDir).filter((r): r is Card => r.type === "card").map((r) => r.reviewId));
  let sent = 0;
  for (const view of reviewViews(dataDir, now).filter((v) => v.status === "waiting" && !carded.has(v.id) && !sendingCards.has(v.id))) {
    if (rows(dataDir).some((r) => r.type === "card" && r.reviewId === view.id)) continue; // carded meanwhile
    const key = randomBytes(6).toString("base64url").slice(0, 8);
    const file = previewFor(dataDir, view);
    if (file === undefined && now.getTime() - Date.parse(view.createdAt) < 10 * 60_000) continue;
    if (qcPending(dataDir, view, hasKey, now)) continue; // the quality check is still running (D-080)
    let reply;
    sendingCards.add(view.id);
    try {
    if (file !== undefined) {
      const form = new FormData();
      form.set("chat_id", settings.chatId);
      form.set("caption", cardText(view, dataDir));
      form.set("supports_streaming", "true");
      form.set("reply_markup", JSON.stringify(buttons(key)));
      form.set("video", new Blob([readFileSync(file)], { type: "video/mp4" }), `${view.id}.mp4`);
      reply = await bot("sendVideo", form, AbortSignal.timeout(5 * 60_000));
    } else {
      reply = await bot("sendMessage", { chat_id: settings.chatId, text: `${cardText(view, dataDir)}\n\n(Video ကို laptop ရဲ့ Review page မှာ ကြည့်ပါ)`, reply_markup: buttons(key) });
    }
    const messageId = Number((reply.result as { message_id?: unknown } | null)?.message_id);
    if (!reply.ok || !Number.isInteger(messageId)) {
      recordError(eventLog, "phone review", new Error(`Telegram did not take the review card (status ${reply.status})`), now);
      break;
    }
    write(dataDir, { type: "card", key, reviewId: view.id, messageId, withVideo: file !== undefined, time: now.toISOString() });
    sent += 1;
    } finally {
      sendingCards.delete(view.id);
    }
  }
  return sent;
}

// Copies of the same review card (sent again while a slow upload was still running) are deleted from the chat,
// so one card per video stays (D-081 fix). Telegram lets a bot delete its own messages for 48 hours.
export async function cleanDuplicateCards(eventLog: string, bot: Bot, max = 30): Promise<number> {
  const dataDir = dirname(eventLog);
  const settings = readNotifySettings(dataDir);
  if (settings === null) return 0;
  const all = rows(dataDir);
  const removed = new Set(all.filter((r): r is Removed => r.type === "removed").map((r) => r.messageId));
  const cards = all.filter((r): r is Card => r.type === "card");
  const latest = new Map<string, Card>();
  for (const c of cards) {
    const was = latest.get(c.reviewId);
    if (was === undefined || c.time >= was.time) latest.set(c.reviewId, c);
  }
  let done = 0;
  for (const c of cards) {
    if (done >= max) break;
    if (latest.get(c.reviewId) === c || removed.has(c.messageId)) continue;
    const reply = await bot("deleteMessage", { chat_id: settings.chatId, message_id: c.messageId });
    write(dataDir, { type: "removed", messageId: c.messageId, ok: reply.ok, time: new Date().toISOString() });
    removed.add(c.messageId);
    done += 1;
  }
  return done;
}

function shortName(view: ReviewView): string {
  return view.requestId.replace(/^ba-/, "").replace(/-\d{8}(?=-c\d+$|$)/, "").replace(/-/g, " ");
}

// The list of waiting reviews: one line each, and a numbered button that points at that video's card.
export async function sendReviewList(eventLog: string, bot: Bot, now = new Date()): Promise<number> {
  const dataDir = dirname(eventLog);
  const settings = readNotifySettings(dataDir);
  if (settings === null) return 0;
  const cards = rows(dataDir).filter((r): r is Card => r.type === "card");
  const waiting = reviewViews(dataDir, now).filter((v) => v.status === "waiting");
  if (waiting.length === 0) {
    await bot("sendMessage", { chat_id: settings.chatId, text: "📋 Review စောင့်နေတဲ့ video မရှိပါ။" });
    return 0;
  }
  const lines = waiting.map((v, i) => {
    const qc = qcFor(dataDir, v.id);
    const mark = qc === undefined || qc.verdict === "skipped" ? "" : qc.verdict === "ok" ? " · QC ✅" : " · QC ⚠️";
    return `${i + 1}. ${shortName(v)} — ${where(v)} — ${v.publishAt.slice(5).replace("T", " ")}${mark}`;
  });
  const buttons = waiting.map((v, i) => {
    const card = cards.filter((c) => c.reviewId === v.id).sort((a, b) => a.time.localeCompare(b.time)).at(-1);
    return { text: String(i + 1), callback_data: card ? `j:${card.key}` : "x" };
  });
  const keyboard = [];
  for (let i = 0; i < buttons.length; i += 5) keyboard.push(buttons.slice(i, i + 5));
  await bot("sendMessage", { chat_id: settings.chatId, text: `📋 Review စောင့်နေတဲ့ video ${waiting.length} ခု (တင်မယ့်အချိန်အစဉ်လိုက်)\n\n${lines.join("\n")}\n\nနံပါတ်ကို နှိပ်ရင် အဲဒီ video ရဲ့ card ကို ပြပေးမယ် (ပေါ်လာတဲ့ message ထဲက ကိုးကားချက်ကို နှိပ်ပါ)။`.slice(0, 4000), reply_markup: { inline_keyboard: keyboard } });
  return waiting.length;
}

// A day before a plan renews (D-075), the phone asks whether it is still the same, so the money page stays
// exact without the owner having to remember to tell the office.
export async function sendRenewalCards(eventLog: string, bot: Bot, now = new Date()): Promise<number> {
  const dataDir = dirname(eventLog);
  const settings = readNotifySettings(dataDir);
  if (settings === null || quietNow(now)) return 0;
  const today = msToJst(now.getTime()).slice(0, 10);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const asked = new Set(rows(dataDir).filter((r): r is PlanCard => r.type === "plancard").map((r) => `${r.sub}|${r.renewal}`));
  let sent = 0;
  for (const sub of subscriptions(eventLog)) {
    const next = nextRenewal(sub, today);
    if (next !== tomorrow || asked.has(`${sub.id}|${next}`)) continue;
    const key = randomBytes(6).toString("base64url").slice(0, 8);
    const price = `${sub.currency === "JPY" ? "¥" : "$"}${sub.amount.toLocaleString("en-US")}`;
    const reply = await bot("sendMessage", {
      chat_id: settings.chatId,
      text: `🔔 ${sub.provider} ${sub.plan} (${price}) — မနက်ဖြန် (${next}) သက်တမ်းတိုးပါမယ်။ Plan အတူတူပဲလား?`,
      reply_markup: { inline_keyboard: [[{ text: "✅ အတူတူပဲ", callback_data: `p:${key}:same` }, { text: "✏️ ပြောင်းပြီ", callback_data: `p:${key}:chg` }, { text: "❌ ရပ်လိုက်ပြီ", callback_data: `p:${key}:stop` }]] },
    });
    const messageId = Number((reply.result as { message_id?: unknown } | null)?.message_id);
    if (!reply.ok || !Number.isInteger(messageId)) break;
    write(dataDir, { type: "plancard", key, sub: sub.id, renewal: next, messageId, time: now.toISOString() });
    sent += 1;
  }
  return sent;
}

type Update = {
  update_id?: unknown;
  callback_query?: { id?: unknown; from?: { id?: unknown }; data?: unknown; message?: { chat?: { id?: unknown }; message_id?: unknown } };
  message?: { from?: { id?: unknown }; chat?: { id?: unknown; type?: unknown }; text?: unknown; reply_to_message?: { message_id?: unknown } } & PhotoMessage;
};

// Money from the phone (D-076): reading receipt pictures needs the file download and, for the paid reading,
// the live text key. Both are optional; without them only typed money lines work.
export type MoneyTools = { getFile?: FileGet; apiKey?: string; transport?: AnthropicTransport; askChief?: AskChief; status?: () => string; aiAtlasPlan?: (bot: Bot, note?: string) => Promise<{ ok: boolean; reason: string }> };

// "aiatlas" (optionally followed by a wish): the AI Atlas Myanmar planner proposes the next video (D-082).
export const AIATLAS_WORDS = /^\s*\/?(?:aiatlas|ai\s*atlas(?:\s*plan)?)\b\s*(.*)$/is;

// "status" (or /status, "အခြေအနေ") on the phone: what the company is doing now (D-081).
// "review" / "reviews" / "/reviews" / "စစ်ရန်": the list of videos waiting for review, one button each (D-081).
export const REVIEW_WORDS = /^\s*\/?(reviews?|စစ်ရန်|စစ်ရမယ့်\s*video)\s*$/i;
export const STATUS_WORDS = /^\s*\/?(status|အခြေအနေ|ဘာလုပ်နေလဲ)\s*[?？]?\s*$/i;

function packageText(view: ReviewView, dataDir: string): string {
  const dir = packageDirFor(dataDir, view);
  const read = (name: string): string => {
    try {
      return readFileSync(join(dir, name), "utf8").trim();
    } catch {
      return "";
    }
  };
  const parts = [
    `📦 Post package: ${view.requestId} (${where(view)}) — ${view.publishAt.replace("T", " ")}`,
    "",
    "Caption (copy):",
    read("caption.txt") || view.caption,
  ];
  const title = read("title.txt");
  if (title) parts.push("", "Title:", title);
  const steps = read("post-steps-my.txt");
  if (steps) parts.push("", "တင်နည်း:", steps);
  return parts.join("\n").slice(0, 4000);
}

// The full-quality file to post from the phone, sent as a document so Telegram keeps it as it is (D-075).
// Bots can send at most 50 MB; a larger file (a 16:9 long video) is posted from the laptop.
export async function sendPostFile(dataDir: string, bot: Bot, chatId: string, view: ReviewView): Promise<"sent" | "too-large" | "missing"> {
  const file = join(packageDirFor(dataDir, view), "FINAL.mp4");
  if (!existsSync(file)) return "missing";
  if (statSync(file).size > TELEGRAM_VIDEO_LIMIT) {
    await bot("sendMessage", { chat_id: chatId, text: `💻 ဒီ video (${Math.round(statSync(file).size / 1e6)} MB) က Telegram ကနေ ပို့လို့ရတာထက် ကြီးလို့ laptop ကနေ တင်ပါ:\ncontent/${channelOf(view)}/packages/${view.id}/FINAL.mp4` });
    return "too-large";
  }
  const form = new FormData();
  form.set("chat_id", chatId);
  form.set("caption", `📤 ${view.requestId} (${where(view)}) — post တင်ရန် ဖိုင် (1080p)`);
  form.set("document", new Blob([readFileSync(file)], { type: "video/mp4" }), `${view.requestId}-${view.platform}.mp4`);
  const reply = await bot("sendDocument", form, AbortSignal.timeout(10 * 60_000));
  return reply.ok ? "sent" : "missing";
}

// Handles one batch of updates. Returns the number of decisions made.
export async function handleUpdates(eventLog: string, bot: Bot, updates: Update[], now = new Date(), money: MoneyTools = {}): Promise<number> {
  const dataDir = dirname(eventLog);
  const settings = readNotifySettings(dataDir);
  if (settings === null) return 0;
  const owner = settings.chatId;
  let decisions = 0;
  let next = 0;
  for (const update of updates) {
    if (typeof update.update_id === "number") next = Math.max(next, update.update_id + 1);
    const all = rows(dataDir);
    const cards = new Map(all.filter((r): r is Card => r.type === "card").map((r) => [r.key, r]));

    const q = update.callback_query;
    if (q !== undefined) {
      if (String(q.from?.id) !== owner || String(q.message?.chat?.id) !== owner) continue; // not the owner: ignore
      const answer = (text: string) => bot("answerCallbackQuery", { callback_query_id: String(q.id ?? ""), text: text.slice(0, 190) });
      const jump = /^j:([A-Za-z0-9_-]{8})$/.exec(String(q.data ?? ""));
      if (jump !== null) {
        const card = cards.get(jump[1]!);
        const view = card ? reviewViews(dataDir, now).find((v) => v.id === card.reviewId) : undefined;
        await answer(view ? shortName(view) : "မတွေ့ပါ");
        if (card !== undefined && view !== undefined) await bot("sendMessage", { chat_id: owner, text: `👆 ${shortName(view)} (${where(view)}) — ဒီ card ပါ။ အပေါ်က ကိုးကားချက်ကို နှိပ်ရင် video ဆီ ရောက်မယ်။`, reply_parameters: { message_id: card.messageId, allow_sending_without_reply: true } });
        continue;
      }
      const aiPlanMatch = /^ap:([0-9a-f]{8}):(ok|no)$/.exec(String(q.data ?? ""));
      if (aiPlanMatch !== null) {
        const text = decidePlan(dataDir, aiPlanMatch[1]!, aiPlanMatch[2] as "ok" | "no", now);
        await answer(aiPlanMatch[2] === "ok" ? "Approved" : "Rejected");
        await bot("sendMessage", { chat_id: owner, text });
        continue;
      }
      const chiefMatch = /^c:([0-9a-f]{8}):(ok|no)$/.exec(String(q.data ?? ""));
      if (chiefMatch !== null) {
        try {
          const result = await applyChiefChoice(eventLog, chiefMatch[1]!, chiefMatch[2] as "ok" | "no", now);
          await answer(result.text);
          const messageId = Number(q.message?.message_id);
          if (result.label !== "" && Number.isInteger(messageId)) await bot("editMessageReplyMarkup", { chat_id: owner, message_id: messageId, reply_markup: { inline_keyboard: [[{ text: result.label, callback_data: "x" }]] } });
        } catch (error) {
          await answer(error instanceof Error ? `မလုပ်နိုင်ပါ: ${error.message}`.slice(0, 190) : "မလုပ်နိုင်ပါ");
        }
        continue;
      }
      const moneyMatch = /^m:([0-9a-f]{8}):(one|plan|inc|no)$/.exec(String(q.data ?? ""));
      if (moneyMatch !== null) {
        try {
          const result = applyMoneyChoice(eventLog, moneyMatch[1]!, moneyMatch[2] as "one" | "plan" | "inc" | "no", now);
          await answer(result.text);
          const messageId = Number(q.message?.message_id);
          if (result.label !== "" && Number.isInteger(messageId)) await bot("editMessageReplyMarkup", { chat_id: owner, message_id: messageId, reply_markup: { inline_keyboard: [[{ text: result.label.slice(0, 60), callback_data: "x" }]] } });
        } catch (error) {
          await answer(error instanceof Error ? `မမှတ်နိုင်ပါ: ${error.message}`.slice(0, 190) : "မမှတ်နိုင်ပါ");
        }
        continue;
      }
      const planMatch = /^p:([A-Za-z0-9_-]{8}):(same|chg|stop)$/.exec(String(q.data ?? ""));
      if (planMatch !== null) {
        const card = all.filter((r): r is PlanCard => r.type === "plancard").find((r) => r.key === planMatch[1]);
        if (card === undefined) {
          await answer("ဒီခလုတ် မသုံးနိုင်တော့ပါ။");
          continue;
        }
        const done = (label: string) => bot("editMessageReplyMarkup", { chat_id: owner, message_id: card.messageId, reply_markup: { inline_keyboard: [[{ text: label, callback_data: "x" }]] } });
        try {
          if (planMatch[2] === "same") {
            confirmRenewal(eventLog, card.sub, card.renewal, now);
            await answer("✅ မှတ်ပြီးပါပြီ");
            await done("✅ အတူတူပဲ");
          } else if (planMatch[2] === "stop") {
            stopSubscription(eventLog, { id: card.sub, date: card.renewal });
            await answer("❌ ရပ်တယ်လို့ မှတ်ပြီးပါပြီ");
            await done("❌ ရပ်လိုက်ပြီ");
          } else {
            await answer("Laptop ရဲ့ Money page မှာ ပြင်ပေးပါ");
            await done("✏️ ပြောင်းပြီ");
            await bot("sendMessage", { chat_id: owner, text: "✏️ Plan အသစ်ကို ဒီမှာ ရိုက်ပို့ပါ (ဥပမာ: plan Higgsfield Plus 6000 ယန်း)၊ ဒါမှမဟုတ် ပြေစာ screenshot ပို့ပါ။ Laptop ရဲ့ Money page မှာလည်း ပြင်လို့ရပါတယ်။" });
          }
        } catch (error) {
          await answer(error instanceof Error ? error.message.slice(0, 190) : "မမှတ်နိုင်ပါ");
        }
        continue;
      }
      const match = /^(a|r|ra|u):([A-Za-z0-9_-]{8})(?::([a-z]{1,12}))?$/.exec(String(q.data ?? ""));
      const card = match ? cards.get(match[2]!) : undefined;
      if (match === null || card === undefined) {
        await answer("ဒီခလုတ် မသုံးနိုင်တော့ပါ။");
        continue;
      }
      const view = reviewViews(dataDir, now).find((v) => v.id === card.reviewId);
      if (view === undefined) {
        await answer("ဒီ video ကို မတွေ့တော့ပါ။");
        continue;
      }
      if (match[1] === "u") {
        if (view.status === "waiting") {
          await answer("စစ်ရန် စောင့်နေပြီးသားပါ။");
          await bot("editMessageReplyMarkup", { chat_id: owner, message_id: card.messageId, reply_markup: buttons(card.key) });
          continue;
        }
        try {
          const undone = undoDecision(dataDir, view.id, now);
          write(dataDir, { type: "done", key: card.key, decision: "undone", time: now.toISOString() });
          await answer("↩️ ပြန်ဖျက်ပြီးပါပြီ");
          await bot("editMessageReplyMarkup", { chat_id: owner, message_id: card.messageId, reply_markup: buttons(card.key) });
          await bot("sendMessage", { chat_id: owner, text: `↩️ ${view.requestId}: ဆုံးဖြတ်ချက်ကို ပြန်ဖျက်ပြီးပါပြီ။ Video အပေါ်က ခလုတ်နဲ့ ပြန်စစ်ပေးပါ။${undone.lessonsOff > 0 ? `\nအဲဒီ Reject ကနေ ထွက်လာတဲ့ lesson ${undone.lessonsOff} ခုကို ပိတ်လိုက်ပါပြီ။` : ""}` });
        } catch (error) {
          await answer(error instanceof ReviewError ? error.message.slice(0, 190) : "မလုပ်နိုင်ပါ");
        }
        continue;
      }
      if (view.status !== "waiting") {
        await answer("ဒီ video ကို ဆုံးဖြတ်ပြီးသားပါ။ ပြင်ချင်ရင် ↩️ Undo ကို နှိပ်ပါ။");
        continue;
      }
      if (match[1] === "a") {
        try {
          decide(dataDir, view.id, "approved", "", [], now);
        } catch (error) {
          await answer(error instanceof ReviewError ? error.message : "မမှတ်နိုင်ပါ");
          continue;
        }
        write(dataDir, { type: "done", key: card.key, decision: "approved", time: now.toISOString() });
        decisions += 1;
        await answer("✅ Approve လုပ်ပြီးပါပြီ");
        await bot("editMessageReplyMarkup", { chat_id: owner, message_id: card.messageId, reply_markup: decidedButtons(card.key, "approved") });
        await bot("sendMessage", { chat_id: owner, text: packageText(view, dataDir) });
        await sendPostFile(dataDir, bot, owner, view);
      } else if (match[1] === "r") {
        await answer("ဘယ်အပိုင်း မှားလဲ ရွေးပါ");
        const keys = LESSON_AREAS.map((area) => ({ text: AREA_LABEL[area] ?? area, callback_data: `ra:${card.key}:${area}` }));
        const rowsOfTwo = [];
        for (let i = 0; i < keys.length; i += 2) rowsOfTwo.push(keys.slice(i, i + 2));
        await bot("sendMessage", { chat_id: owner, text: `❌ ${view.requestId}: ဘယ်အပိုင်း ပြင်ရမလဲ?`, reply_markup: { inline_keyboard: rowsOfTwo } });
      } else {
        const area = match[3] ?? "";
        if (!(LESSON_AREAS as readonly string[]).includes(area)) {
          await answer("ဒီခလုတ် မသုံးနိုင်တော့ပါ။");
          continue;
        }
        await answer(AREA_LABEL[area] ?? area);
        const prompt = await bot("sendMessage", { chat_id: owner, text: `✍️ ${view.requestId} — ${AREA_LABEL[area]}: ဘာကြောင့် Reject လဲ ဒီ message ကို Reply လုပ်ပြီး ရေးပေးပါ။`, reply_markup: { force_reply: true } });
        const promptId = Number((prompt.result as { message_id?: unknown } | null)?.message_id);
        if (Number.isInteger(promptId)) write(dataDir, { type: "pending", key: card.key, area, promptId, time: now.toISOString() });
      }
      continue;
    }

    const m = update.message;
    if (m !== undefined) {
      if (String(m.from?.id) !== owner || String(m.chat?.id) !== owner || m.chat?.type !== "private") continue;
      const replyTo = Number(m.reply_to_message?.message_id);
      const pending = all.filter((r): r is Pending => r.type === "pending" && r.promptId === replyTo).at(-1);
      if (pending === undefined) {
        // Not a reject reason: a money line, a receipt picture, or an ordinary message (ignored).
        try {
          const aiatlas = typeof m.text === "string" ? AIATLAS_WORDS.exec(m.text) : null;
          if (aiatlas !== null && money.aiAtlasPlan !== undefined) {
            await bot("sendMessage", { chat_id: owner, text: "🧭 AI Atlas page ရဲ့ အရင် video တွေကို ကြည့်ပြီး နောက် video ကို စီစဉ်နေပါတယ် (၁–၃ မိနစ်)..." });
            const r = await money.aiAtlasPlan(bot, aiatlas[1]?.trim() || undefined).catch((error: unknown) => ({ ok: false, reason: error instanceof Error ? error.message.slice(0, 120) : "error" }));
            if (!r.ok) await bot("sendMessage", { chat_id: owner, text: `⚠️ AI Atlas plan မလုပ်နိုင်ပါ: ${r.reason}` });
          } else if (typeof m.text === "string" && REVIEW_WORDS.test(m.text)) {
            await sendReviewList(eventLog, bot, now);
          } else if (typeof m.text === "string" && STATUS_WORDS.test(m.text)) {
            await bot("sendMessage", { chat_id: owner, text: money.status?.() ?? statusText(dataDir, [], now) });
          } else if (typeof m.text === "string") {
            const handled = await handleMoneyText(eventLog, bot, owner, m.text, now);
            // anything else goes to the Chief (D-079); commands like /start are not
            if (!handled && money.askChief !== undefined && m.text.trim() !== "" && !m.text.trim().startsWith("/")) await handleChiefText(eventLog, bot, owner, m.text, money.askChief, now);
          }
          else if (m.photo !== undefined || m.document !== undefined) {
            await handleReceiptPhoto(eventLog, bot, money.getFile ?? (async () => null), owner, m, { now, ...(money.apiKey !== undefined ? { apiKey: money.apiKey } : {}), ...(money.transport !== undefined ? { transport: money.transport } : {}) });
          }
        } catch (error) {
          recordError(eventLog, "phone money", error, now);
          await bot("sendMessage", { chat_id: owner, text: "မမှတ်နိုင်ပါ။ Laptop ရဲ့ Money page ကို သုံးပါ။" });
        }
        continue;
      }
      if (typeof m.text !== "string") continue;
      const card = cards.get(pending.key);
      const view = card ? reviewViews(dataDir, now).find((v) => v.id === card.reviewId) : undefined;
      if (card === undefined || view === undefined || view.status !== "waiting") {
        await bot("sendMessage", { chat_id: owner, text: "ဒီ video ကို ဆုံးဖြတ်ပြီးသားပါ။" });
        continue;
      }
      try {
        const result = decide(dataDir, view.id, "rejected", m.text, [pending.area], now);
        write(dataDir, { type: "done", key: card.key, decision: "rejected", time: now.toISOString() });
        decisions += 1;
        await bot("editMessageReplyMarkup", { chat_id: owner, message_id: card.messageId, reply_markup: decidedButtons(card.key, "rejected") });
        await bot("sendMessage", { chat_id: owner, text: `❌ Reject မှတ်ပြီးပါပြီ။ ဒီအမှားကို lesson အဖြစ် မှတ်ထားပြီး နောက် video တွေမှာ မဖြစ်အောင် ပြင်ပါမယ်။${result.revision ? `\nScript ပြန်ရေးဖို့ ${result.revision} ကို ထည့်ထားပါတယ်။` : ""}` });
      } catch (error) {
        await bot("sendMessage", { chat_id: owner, text: error instanceof ReviewError ? error.message : "မမှတ်နိုင်ပါ။ Laptop ရဲ့ Review page ကို သုံးပါ။" });
      }
    }
  }
  if (next > 0) write(dataDir, { type: "offset", next, time: now.toISOString() });
  return decisions;
}

export function savedOffset(dataDir: string): number {
  const last = rows(dataDir).filter((r): r is Offset => r.type === "offset").at(-1);
  return last?.next ?? 0;
}

// Runs inside the office: long-polls Telegram for button presses (about one call every 25 seconds) and sends
// cards for new reviews every minute. Stops with the office.
export function phoneReviewLoop(eventLog: string, token: string | undefined, fetchImpl: NotifyFetch | undefined, now: () => Date, extra: { apiKey?: string; askChief?: AskChief; status?: () => string; aiAtlasPlan?: MoneyTools["aiAtlasPlan"] } = {}): { stop: () => void } {
  const dataDir = dirname(eventLog);
  if (readNotifySettings(dataDir) === null || !validToken(token) || fetchImpl === undefined) return { stop: () => undefined };
  const bot = makeBot(token, fetchImpl);
  const money: MoneyTools = { getFile: makeFileGet(token, fetchImpl), ...(extra.apiKey !== undefined ? { apiKey: extra.apiKey } : {}), ...(extra.askChief !== undefined ? { askChief: extra.askChief } : {}), ...(extra.status !== undefined ? { status: extra.status } : {}), ...(extra.aiAtlasPlan !== undefined ? { aiAtlasPlan: extra.aiAtlasPlan } : {}) };
  let running = true;
  const controller = new AbortController();
  let checking = false;
  let carding = false;
  let listSent = false;
  let cleaned = 0;
  const cardTimer = setInterval(() => {
    if (!netState().online) return; // everything here needs the internet; it waits (D-081)
    // the quality check (D-080): one waiting video at a time, before its card
    if (!checking && extra.apiKey !== undefined && readQcSettings(dataDir).enabled) {
      const view = reviewViews(dataDir, now()).find((v) => v.status === "waiting" && !isExternal(v) && qcFor(dataDir, v.id) === undefined && now().getTime() - Date.parse(v.createdAt) < 24 * 3600_000);
      if (view !== undefined) {
        checking = true;
        setBusy("qc", `🔎 Quality check လုပ်နေတယ်: ${view.id}`, "Quality check");
        void runQc(eventLog, view, { apiKey: extra.apiKey, now: now() }).catch((error: unknown) => recordError(eventLog, "quality check", error, now())).finally(() => { checking = false; clearBusy("qc"); });
      }
    }
    // one round at a time: a slow upload must not start a second round that sends the same cards again
    if (carding) return;
    carding = true;
    void (async () => {
      try {
        // copies of a card from the slow-upload bug are deleted; after a clean-up the owner gets the list
        const removedNow = await cleanDuplicateCards(eventLog, bot);
        cleaned += removedNow;
        if (removedNow === 0 && cleaned > 0 && !listSent) {
          listSent = true;
          await bot("sendMessage", { chat_id: readNotifySettings(dataDir)?.chatId ?? "", text: "🧹 ထပ်နေတဲ့ review card တွေကို ဖျက်ပြီး video တစ်ခုကို card တစ်ခုပဲ ထားလိုက်ပါပြီ။" });
          await sendReviewList(eventLog, bot, now());
        }
        await sendCards(eventLog, bot, now(), extra.apiKey !== undefined);
      } catch (error) {
        recordError(eventLog, "phone review", error, now());
      }
      try {
        await sendRenewalCards(eventLog, bot, now());
      } catch (error) {
        recordError(eventLog, "plan renewal", error, now());
      }
    })().finally(() => { carding = false; });
  }, 60_000);
  cardTimer.unref();
  const poll = async (): Promise<void> => {
    while (running) {
      const reply = await bot("getUpdates", { offset: savedOffset(dataDir), timeout: 25, allowed_updates: ["callback_query", "message"] }, AbortSignal.any([controller.signal, AbortSignal.timeout(40_000)]));
      if (!running) return;
      if (reply.ok && Array.isArray(reply.result)) {
        try {
          await handleUpdates(eventLog, bot, reply.result as Update[], now(), money);
        } catch (error) {
          recordError(eventLog, "phone review", error, now());
        }
      } else {
        await new Promise((resolve) => setTimeout(resolve, 30_000).unref());
      }
    }
  };
  void poll();
  return {
    stop: () => {
      running = false;
      controller.abort();
      clearInterval(cardTimer);
    },
  };
}
