import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { cleanDuplicateCards, handleUpdates, makeBot, savedOffset, sendCards, type Bot } from "../src/phone-review.ts";
import { decide, reviewViews, undoDecision } from "../src/review.ts";
import { readLessons } from "../src/lessons.ts";
import { renderReviewPage } from "../src/review-page.ts";

const OWNER = "5550001";
const NOON = new Date("2026-12-03T03:00:00Z"); // 12:00 Japan time
const TOKEN = ["123456789", "AA" + "y".repeat(33)].join(":");

function setup(): { dir: string; data: string; log: string; drafts: string } {
  const dir = mkdtempSync(join(tmpdir(), "phone-review-"));
  const data = join(dir, "company", "data");
  const drafts = join(dir, "content", "battle-atlas", "drafts");
  mkdirSync(data, { recursive: true });
  mkdirSync(drafts, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: OWNER }));
  const row = { type: "package", id: "ba-x-tiktok-1", requestId: "ba-x", platform: "tiktok", publishAt: "2026-12-05T09:00", video: "ba-x.mp4", caption: "Caption text #history", checks: [], createdAt: "2026-12-03T02:00:00Z" };
  writeFileSync(join(data, "reviews.jsonl"), `${JSON.stringify(row)}\n`);
  writeFileSync(join(drafts, "ba-x.mp4"), Buffer.from("....ftypisom-full"));
  return { dir, data, log, drafts };
}

type Call = { method: string; payload: Record<string, unknown> | FormData };
function fakeBot(): { calls: Call[]; bot: Bot } {
  const calls: Call[] = [];
  let id = 100;
  return {
    calls,
    bot: async (method, payload) => {
      calls.push({ method, payload });
      id += 1;
      return { ok: true, status: 200, result: { message_id: id } };
    },
  };
}

function keyOf(data: string): string {
  const card = readFileSync(join(data, "phone-review.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { type: string; key: string }).find((r) => r.type === "card");
  return card!.key;
}

const press = (n: number, data: string, from = OWNER) => ({ update_id: n, callback_query: { id: `q${n}`, from: { id: Number(from) }, data, message: { chat: { id: Number(from) }, message_id: 101 } } });

test("a waiting review goes to the phone as a small video with Approve and Reject", async () => {
  const { dir, data, log, drafts } = setup();
  try {
    writeFileSync(join(drafts, "ba-x.preview.mp4"), Buffer.from("....ftypisom-small"));
    const tg = fakeBot();
    assert.equal(await sendCards(log, tg.bot, NOON), 1);
    assert.equal(tg.calls[0]!.method, "sendVideo");
    const form = tg.calls[0]!.payload as FormData;
    assert.equal(form.get("chat_id"), OWNER);
    assert.match(String(form.get("caption")), /ba-x \(TikTok\)/);
    const markup = JSON.parse(String(form.get("reply_markup"))) as { inline_keyboard: { callback_data: string }[][] };
    assert.deepEqual(markup.inline_keyboard[0]!.map((b) => b.callback_data[0]), ["a", "r"]);
    assert.doesNotMatch(JSON.stringify(markup), /ba-x/, "buttons carry a random key, not the id");
    assert.equal(await sendCards(log, tg.bot, NOON), 0, "only once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without a phone copy the card waits 10 minutes, then goes as text", async () => {
  const { dir, log } = setup();
  try {
    const tg = fakeBot();
    assert.equal(await sendCards(log, tg.bot, new Date("2026-12-03T02:05:00Z")), 0);
    assert.equal(await sendCards(log, tg.bot, NOON), 1);
    assert.equal(tg.calls[0]!.method, "sendMessage");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Approve from the owner decides, builds the package and sends the caption to the phone", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot();
    await sendCards(log, tg.bot, NOON);
    const key = keyOf(data);
    assert.equal(await handleUpdates(log, tg.bot, [press(7, `a:${key}`)], NOON), 1);
    assert.equal(reviewViews(data, NOON)[0]!.status, "approved");
    assert.ok(existsSync(join(dir, "content", "battle-atlas", "packages", "ba-x-tiktok-1", "caption.txt")));
    const texts = tg.calls.filter((c) => c.method === "sendMessage").map((c) => String((c.payload as Record<string, unknown>).text));
    assert.ok(texts.some((t) => t.includes("Caption text #history")));
    assert.equal(savedOffset(data), 8);
    assert.equal(await handleUpdates(log, tg.bot, [press(8, `a:${key}`)], NOON), 0, "a second press does nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("presses and messages from anyone else are ignored", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot();
    await sendCards(log, tg.bot, NOON);
    const key = keyOf(data);
    const before = tg.calls.length;
    const stranger = { update_id: 3, callback_query: { id: "q", from: { id: 999 }, data: `a:${key}`, message: { chat: { id: Number(OWNER) }, message_id: 101 } } };
    const groupChat = { update_id: 4, callback_query: { id: "q", from: { id: Number(OWNER) }, data: `a:${key}`, message: { chat: { id: -100 }, message_id: 101 } } };
    assert.equal(await handleUpdates(log, tg.bot, [stranger, groupChat, press(5, "a:unknown1"), press(6, "a:../../x")], NOON), 0);
    assert.equal(reviewViews(data, NOON)[0]!.status, "waiting");
    assert.equal(tg.calls.slice(before).filter((c) => c.method !== "answerCallbackQuery").length, 0, "no messages to strangers");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Reject asks the part, then the reason as a reply, and becomes a lesson", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot();
    await sendCards(log, tg.bot, NOON);
    const key = keyOf(data);
    await handleUpdates(log, tg.bot, [press(1, `r:${key}`)], NOON);
    await handleUpdates(log, tg.bot, [press(2, `ra:${key}:voice`)], NOON);
    const prompt = readFileSync(join(data, "phone-review.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { type: string; promptId?: number }).filter((r) => r.type === "pending").at(-1)!;
    const unrelated = { update_id: 3, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, text: "status" } };
    assert.equal(await handleUpdates(log, tg.bot, [unrelated], NOON), 0, "a status question is not a reason");
    const reply = { update_id: 4, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, text: "The voice sounds robotic", reply_to_message: { message_id: prompt.promptId } } };
    assert.equal(await handleUpdates(log, tg.bot, [reply], NOON), 1);
    const view = reviewViews(data, NOON)[0]!;
    assert.equal(view.status, "rejected");
    assert.deepEqual(view.decision?.areas, ["voice"]);
    assert.match(readFileSync(join(data, "lessons.jsonl"), "utf8"), /robotic/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("after Reject a plain typed message (no Reply, no button) is the reason", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot();
    await sendCards(log, tg.bot, NOON);
    const key = keyOf(data);
    await handleUpdates(log, tg.bot, [press(1, `r:${key}`)], NOON);
    const typed = { update_id: 2, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, text: "A line is said twice" } };
    assert.equal(await handleUpdates(log, tg.bot, [typed], NOON), 1);
    const view = reviewViews(data, NOON)[0]!;
    assert.equal(view.status, "rejected");
    assert.match(readFileSync(join(data, "lessons.jsonl"), "utf8"), /said twice/);
    const later = { update_id: 3, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, text: "hello again" } };
    assert.equal(await handleUpdates(log, tg.bot, [later], NOON), 0, "only the first message after Reject is the reason");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the bot call keeps the token in the address only and survives network errors", async () => {
  const seen: string[] = [];
  const bot = makeBot(TOKEN, async (url, init) => {
    seen.push(url);
    if (String(init.body).includes("boom")) throw new Error(`failed ${url}`);
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 5 } }) };
  });
  assert.deepEqual(await bot("sendMessage", { text: "hi" }), { ok: true, status: 200, result: { message_id: 5 } });
  assert.deepEqual(await bot("sendMessage", { text: "boom" }), { ok: false, status: 0, result: null });
  await assert.rejects(bot("send/../x", {}));
  assert.equal(seen[0], `https://api.telegram.org/bot${TOKEN}/sendMessage`);
});

test("Undo on the phone puts an approved video back to waiting, with the buttons back", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot();
    await sendCards(log, tg.bot, NOON);
    const key = keyOf(data);
    await handleUpdates(log, tg.bot, [press(1, `a:${key}`)], NOON);
    const decided = tg.calls.filter((c) => c.method === "editMessageReplyMarkup").at(-1)!;
    assert.match(JSON.stringify(decided.payload), new RegExp(`u:${key}`));
    await handleUpdates(log, tg.bot, [press(2, `u:${key}`)], NOON);
    assert.equal(reviewViews(data, NOON)[0]!.status, "waiting");
    const restored = tg.calls.filter((c) => c.method === "editMessageReplyMarkup").at(-1)!;
    assert.match(JSON.stringify(restored.payload), new RegExp(`a:${key}`));
    // decided again, this time Reject
    await handleUpdates(log, tg.bot, [press(3, `r:${key}`), press(4, `ra:${key}:visuals`)], NOON);
    const prompt = readFileSync(join(data, "phone-review.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { type: string; promptId?: number }).filter((r) => r.type === "pending").at(-1)!;
    const reply = { update_id: 5, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, text: "Maps are too dark", reply_to_message: { message_id: prompt.promptId } } };
    assert.equal(await handleUpdates(log, tg.bot, [reply], NOON), 1);
    assert.equal(reviewViews(data, NOON)[0]!.status, "rejected");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("undoing a Reject turns off its new lessons and sets aside an unwritten script revision", () => {
  const { dir, data } = setup();
  try {
    mkdirSync(join(data, "script-requests"), { recursive: true });
    writeFileSync(join(data, "script-requests", "ba-x.json"), JSON.stringify({ requestId: "ba-x", facts: "f" }));
    const result = decide(data, "ba-x-tiktok-1", "rejected", "The hook is too slow", ["script"], NOON);
    assert.equal(result.revision, "ba-x-r1");
    assert.equal(readLessons(data).filter((l) => l.active).length, 1);
    const undone = undoDecision(data, "ba-x-tiktok-1", NOON);
    assert.equal(undone.view.status, "waiting");
    assert.equal(undone.lessonsOff, 1);
    assert.equal(undone.revisionSetAside, true);
    assert.equal(readLessons(data).filter((l) => l.active).length, 0);
    assert.ok(existsSync(join(data, "script-requests", "ba-x-r1.json.undone")));
    assert.ok(!existsSync(join(data, "script-requests", "ba-x-r1.json")));
    assert.throws(() => undoDecision(data, "ba-x-tiktok-1", NOON), /already waiting/);
    // after the posting time it can no longer be undone
    decide(data, "ba-x-tiktok-1", "approved", "", [], NOON);
    assert.throws(() => undoDecision(data, "ba-x-tiktok-1", new Date("2026-12-05T01:00:00Z")), /posting time has passed/);
    // the laptop page shows Undo only before the posting time
    assert.match(renderReviewPage(data, "tok", "", NOON), /value="undo"/);
    assert.doesNotMatch(renderReviewPage(data, "tok", "", new Date("2026-12-05T01:00:00Z")), /value="undo"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a slow upload is not sent again by the next round (the 80-copies bug on the hotspot)", async () => {
  const { dir, log, drafts } = setup();
  try {
    writeFileSync(join(drafts, "ba-x.preview.mp4"), Buffer.from("....ftypisom-small"));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const calls: string[] = [];
    const slow: Bot = async (method) => {
      calls.push(method);
      await gate; // the upload takes longer than the one-minute timer
      return { ok: true, status: 200, result: { message_id: 7 } };
    };
    const first = sendCards(log, slow, NOON);
    const second = await sendCards(log, slow, NOON);
    assert.equal(second, 0, "the card already on its way is not sent twice");
    release();
    assert.equal(await first, 1);
    assert.equal(await sendCards(log, slow, NOON), 0);
    assert.deepEqual(calls, ["sendVideo"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("copies of a card are deleted (the newest stays) and 'reviews' lists the waiting videos with a jump button", async () => {
  const { dir, data, log } = setup();
  try {
    const card = (key: string, messageId: number, time: string) => JSON.stringify({ type: "card", key, reviewId: "ba-x-tiktok-1", messageId, withVideo: true, time });
    writeFileSync(join(data, "phone-review.jsonl"), [card("aaaaaaaa", 11, "2026-12-03T02:01:00Z"), card("cccccccc", 13, "2026-12-03T02:03:00Z"), card("bbbbbbbb", 12, "2026-12-03T02:02:00Z")].join("\n") + "\n");
    const tg = fakeBot();
    assert.equal(await cleanDuplicateCards(log, tg.bot), 2);
    assert.deepEqual(tg.calls.map((c) => [(c.payload as Record<string, unknown>).message_id]), [[11], [12]], "the newest (13) stays");
    assert.equal(await cleanDuplicateCards(log, tg.bot), 0, "once");
    await handleUpdates(log, tg.bot, [{ update_id: 5, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, text: "reviews" } }], NOON);
    const list = tg.calls.at(-1)!.payload as { text: string; reply_markup: { inline_keyboard: { text: string; callback_data: string }[][] } };
    assert.match(list.text, /1\. x — TikTok — 12-05 09:00/);
    assert.deepEqual(list.reply_markup.inline_keyboard, [[{ text: "1", callback_data: "j:cccccccc" }]]);
    await handleUpdates(log, tg.bot, [press(6, "j:cccccccc")], NOON);
    const jump = tg.calls.at(-1)!.payload as { reply_parameters: { message_id: number } };
    assert.equal(jump.reply_parameters.message_id, 13);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
