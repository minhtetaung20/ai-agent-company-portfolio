import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import { readMoney } from "../src/money.ts";
import { parseMoneyText, readProposal } from "../src/phone-money.ts";
import { handleUpdates, makeFileGet, type Bot } from "../src/phone-review.ts";
import { subscriptions } from "../src/subscriptions.ts";

const OWNER = "5550001";
const NOON = new Date("2026-12-03T03:00:00Z"); // 12:00 Japan time
const TODAY = "2026-12-03";

function setup(): { dir: string; data: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "phone-money-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: OWNER }));
  writeFileSync(join(data, "money-settings.json"), JSON.stringify({ usdToJpy: 150 }));
  return { dir, data, log };
}

type Call = { method: string; payload: Record<string, unknown> };
function fakeBot(): { calls: Call[]; bot: Bot } {
  const calls: Call[] = [];
  let id = 100;
  return {
    calls,
    bot: async (method, payload) => {
      calls.push({ method, payload: payload as Record<string, unknown> });
      id += 1;
      return { ok: true, status: 200, result: method === "getFile" ? { file_path: "photos/file_1.jpg" } : { message_id: id } };
    },
  };
}

const text = (id: number, t: string, from = OWNER) => ({ update_id: id, message: { from: { id: Number(from) }, chat: { id: Number(from), type: "private" }, text: t } });
const press = (id: number, data: string, from = OWNER) => ({ update_id: id, callback_query: { id: `q${id}`, from: { id: Number(from) }, data, message: { chat: { id: Number(from) }, message_id: 101 } } });
const photo = (id: number) => ({ update_id: id, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, photo: [{ file_id: "small", width: 90 }, { file_id: "big", width: 1280, file_size: 200000 }], caption: "credits" } });

function lastKey(data: string): string {
  const rows = readFileSync(join(data, "phone-money.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { type: string; key?: string });
  return rows.filter((r) => r.type === "moneycard").at(-1)!.key!;
}

test("money lines: Burmese and English words, yen and dollars, dates, Burmese digits, and clear errors", () => {
  assert.deepEqual(parseMoneyText("ဝယ် Higgsfield 4,884 ယန်း 500 credits", TODAY), { kind: "expense", date: TODAY, source: "Higgsfield", plan: "", amount: 4884, currency: "JPY", note: "500 credits" });
  assert.deepEqual(parseMoneyText("ဝယ် Claude $5.50 11/21 API credit", TODAY), { kind: "expense", date: "2026-11-21", source: "Claude", plan: "", amount: 5.5, currency: "USD", note: "API credit" });
  assert.deepEqual(parseMoneyText("plan ElevenLabs Creator 22 $ 2026-11-29", TODAY), { kind: "plan", date: "2026-11-29", source: "ElevenLabs", plan: "Creator", amount: 22, currency: "USD", note: "" });
  assert.equal((parseMoneyText("ဝင်ငွေ YouTube ၁၂၀၀၀ ယန်း", TODAY) as { amount: number }).amount, 12000);
  assert.equal(parseMoneyText("ဝင်ငွေ YouTube 12000", TODAY) && (parseMoneyText("ဝင်ငွေ YouTube 12000", TODAY) as { currency: string }).currency, "JPY", "yen by default");
  assert.equal((parseMoneyText("buy Higgsfield 3132 12/25", TODAY) as { date: string }).date, "2025-12-25", "a later day this year means last year");
  assert.equal(parseMoneyText("hello there", TODAY), null, "ordinary messages are not money");
  assert.match((parseMoneyText("ဝယ် Higgsfield", TODAY) as { error: string }).error, /ပမာဏ/);
  assert.match((parseMoneyText("ဝယ် 500 ယန်း", TODAY) as { error: string }).error, /ဘယ်က/);
  assert.match((parseMoneyText("ဝယ် X 5 2026-02-30", TODAY) as { error: string }).error, /ရက်/);
});

test("a typed line becomes a card; nothing is saved until the owner presses, and only once", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot();
    await handleUpdates(log, tg.bot, [text(1, "ဝယ် Higgsfield 4884 ယန်း 500 credits"), text(2, "ဝယ် Fake 999 ယန်း", "999")], NOON);
    const cards = tg.calls.filter((c) => c.method === "sendMessage");
    assert.equal(cards.length, 1, "a stranger is ignored");
    assert.match(String(cards[0]!.payload.text), /¥4,884/);
    assert.equal(readMoney(log).length, 0, "not saved before the press");
    const key = lastKey(data);
    await handleUpdates(log, tg.bot, [press(3, `m:${key}:one`, "999"), press(4, `m:${key}:inc`)], NOON);
    assert.equal(readMoney(log).length, 0, "a stranger's press and a wrong button do nothing");
    await handleUpdates(log, tg.bot, [press(5, `m:${key}:one`), press(6, `m:${key}:one`)], NOON);
    const money = readMoney(log);
    assert.equal(money.length, 1);
    assert.deepEqual([money[0]!.recordType, money[0]!.source, money[0]!.amount, money[0]!.currency, money[0]!.note], ["expense", "Higgsfield", 4884, "JPY", "500 credits"]);
    assert.ok(tg.calls.some((c) => c.method === "editMessageReplyMarkup"));
    // the same purchase again is flagged
    await handleUpdates(log, tg.bot, [text(7, "ဝယ် Higgsfield 4884 ယန်း")], NOON);
    assert.match(String(tg.calls.filter((c) => c.method === "sendMessage").at(-1)!.payload.text), /ရှိပြီးသား/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the plan button starts a monthly plan, or changes the provider's running plan; help and the month's numbers", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot();
    await handleUpdates(log, tg.bot, [text(1, "plan Higgsfield Starter 3132 ယန်း 11/08")], NOON);
    await handleUpdates(log, tg.bot, [press(2, `m:${lastKey(data)}:plan`)], NOON);
    await handleUpdates(log, tg.bot, [text(3, "plan Higgsfield Plus 6000 ယန်း 12/03")], NOON);
    await handleUpdates(log, tg.bot, [press(4, `m:${lastKey(data)}:plan`)], NOON);
    const subs = subscriptions(log);
    assert.equal(subs.length, 1, "the running plan is changed, not doubled");
    assert.deepEqual(subs[0]!.history.map((h) => `${h.date} ${h.plan} ${h.amount}`), ["2026-11-08 Starter 3132", "2026-12-03 Plus 6000"]);
    await handleUpdates(log, tg.bot, [text(5, "help"), text(6, "စာရင်း"), text(7, "ဝယ် Higgsfield")], NOON);
    const replies = tg.calls.filter((c) => c.method === "sendMessage").slice(-3).map((c) => String(c.payload.text));
    assert.match(replies[0]!, /ဖုန်းကနေ ငွေစာရင်း/);
    assert.match(replies[1]!, /2026-12 စာရင်း/);
    assert.match(replies[2]!, /ပမာဏ မတွေ့ပါ/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

test("receipt pictures: off until allowed; when allowed, Claude reads it once, the cost is kept, and a card asks", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot();
    const bodies: string[] = [];
    const transport = async (request: { body: string }) => {
      bodies.push(request.body);
      const reply = '{"kind":"expense","date":"2026-11-17","source":"Higgsfield","plan":"","amount":4884,"currency":"JPY","note":"500 credits"}';
      return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text: reply }], usage: { input_tokens: 1500, output_tokens: 60 } }) };
    };
    const money = { getFile: async () => JPEG, apiKey: "k", transport };
    await handleUpdates(log, tg.bot, [photo(1)], NOON, money);
    assert.match(String(tg.calls.at(-1)!.payload.text), /မဖွင့်ရသေးပါ/);
    assert.equal(bodies.length, 0, "no paid call while it is off");

    writeFileSync(join(data, "receipt-settings.json"), JSON.stringify({ enabled: true, dailyCapUsd: "0.10" }));
    await handleUpdates(log, tg.bot, [photo(2)], NOON, { getFile: async () => JPEG });
    assert.equal(bodies.length, 0, "no paid call without the live key");
    await handleUpdates(log, tg.bot, [photo(3)], NOON, money);
    assert.equal(bodies.length, 1);
    const sent = JSON.parse(bodies[0]!) as { messages: { content: { type: string; source?: { media_type: string } }[] }[] };
    assert.equal(sent.messages[0]!.content[0]!.type, "image");
    assert.equal(sent.messages[0]!.content[0]!.source!.media_type, "image/jpeg");
    assert.equal(tg.calls.find((c) => c.method === "getFile")!.payload.file_id, "big", "the largest size is read");
    assert.match(String(tg.calls.at(-1)!.payload.text), /ပြေစာကို ဖတ်ပြီးပါပြီ[\s\S]*2026-11-17[\s\S]*¥4,884/);
    assert.match(readFileSync(join(data, "phone-money.jsonl"), "utf8"), /"type":"cost","micros":3600/);
    await handleUpdates(log, tg.bot, [press(4, `m:${lastKey(data)}:one`)], NOON);
    assert.equal(readMoney(log)[0]!.date, "2026-11-17");

    // the daily limit stops further reading
    writeFileSync(join(data, "receipt-settings.json"), JSON.stringify({ enabled: true, dailyCapUsd: "0.01" }));
    await handleUpdates(log, tg.bot, [photo(5)], NOON, money);
    assert.equal(bodies.length, 1);
    assert.match(String(tg.calls.at(-1)!.payload.text), /limit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("what Claude read is checked: no receipt, bad money or a future date are not taken as they are", () => {
  assert.equal(readProposal('{"kind":"unknown"}', TODAY), null);
  assert.equal(readProposal('{"kind":"expense","source":"X","amount":-3,"currency":"JPY"}', TODAY), null);
  assert.equal(readProposal("not json", TODAY), null);
  const p = readProposal('ok {"kind":"plan","date":"2027-01-01","source":"<b>Eleven</b>","plan":"","amount":24.199,"currency":"USD","note":""}', TODAY)!;
  assert.deepEqual([p.date, p.source, p.plan, p.amount], [TODAY, "b Eleven /b", "Plan", 24.2]);
});

test("downloading a sent picture: GET to Telegram's file address only, safe paths, at most 5 MB", async () => {
  const seen: { url: string; method: string }[] = [];
  const get = makeFileGet("123:abc", async (url, init) => {
    seen.push({ url, method: init.method });
    return { ok: true, status: 200, bytes: async () => (url.includes("huge") ? new ArrayBuffer(6 * 1024 * 1024) : JPEG.buffer.slice(0)) };
  });
  assert.deepEqual(await get("photos/file_1.jpg"), JPEG);
  assert.deepEqual(seen[0], { url: "https://api.telegram.org/file/bot123:abc/photos/file_1.jpg", method: "GET" });
  assert.equal(await get("../secret"), null);
  assert.equal(await get("photos/huge.jpg"), null);
  assert.equal(seen.length, 2, "a bad path is never requested");
});
