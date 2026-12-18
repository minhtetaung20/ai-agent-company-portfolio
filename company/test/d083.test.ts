import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import { talkToChief, type ChiefTurn } from "../src/chief.ts";
import { logTalk, recentTalk, talkText } from "../src/conversation.ts";
import { handleUpdates, makeBot, sendCards, type Bot } from "../src/phone-review.ts";
import { reviewViews } from "../src/review.ts";

// D-083: the owner talks to the bot like a chat; the Chief reads the same chat (the bot's own cards included)
// and approves or rejects videos from plain words.

const OWNER = "5550001";
const NOON = new Date("2026-12-03T03:00:00Z");

function setup(): { dir: string; data: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "d083-"));
  const data = join(dir, "company", "data");
  const drafts = join(dir, "content", "battle-atlas", "drafts");
  mkdirSync(data, { recursive: true });
  mkdirSync(drafts, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: OWNER }));
  writeFileSync(join(data, "chief-settings.json"), JSON.stringify({ dailyCapUsd: "1.00" }));
  const row = { type: "package", id: "ba-x-tiktok-1", requestId: "ba-x", platform: "tiktok", publishAt: "2026-12-05T09:00", video: "ba-x.mp4", caption: "Caption text #history", checks: [], createdAt: "2026-12-03T02:00:00Z" };
  writeFileSync(join(data, "reviews.jsonl"), `${JSON.stringify(row)}\n`);
  writeFileSync(join(drafts, "ba-x.mp4"), Buffer.from("....ftypisom-full"));
  return { dir, data, log };
}

function fakeBot(data: string): { calls: { method: string; payload: unknown }[]; bot: Bot } {
  const calls: { method: string; payload: unknown }[] = [];
  let id = 100;
  return {
    calls,
    bot: async (method, payload) => {
      calls.push({ method, payload });
      id += 1;
      if (method === "sendMessage") logTalk(data, "bot", String((payload as { text?: unknown }).text ?? ""), NOON);
      return { ok: true, status: 200, result: { message_id: id } };
    },
  };
}
const say = (id: number, text: string) => ({ update_id: id, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, text } });

function claude(reply: unknown, seen: string[]): (r: { body: string }) => Promise<{ status: number; body: string }> {
  return async (request) => {
    seen.push(request.body);
    return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(reply) }], usage: { input_tokens: 900, output_tokens: 120 } }) };
  };
}

test("the conversation log keeps both sides and gives the newest rows as plain lines", () => {
  const dir = mkdtempSync(join(tmpdir(), "d083-talk-"));
  try {
    logTalk(dir, "bot", "📋 Review: ba-x (TikTok)", NOON);
    logTalk(dir, "owner", "ဒီ video ကောင်းတယ်", new Date(NOON.getTime() + 60_000));
    logTalk(dir, "owner", "   ", NOON);
    const rows = recentTalk(dir, 10);
    assert.equal(rows.length, 2);
    assert.equal(talkText(rows), "[12-03 12:00] Bot: 📋 Review: ba-x (TikTok)\n[12-03 12:01] Owner: ဒီ video ကောင်းတယ်");
    assert.equal(recentTalk(dir, 1)[0]!.who, "owner");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the bot tells what it sent (text and captions), so cards are in the conversation", async () => {
  const sent: string[] = [];
  const bot = makeBot(["123456789", "AA" + "y".repeat(33)].join(":"), async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 1 } }) }), (t) => sent.push(t));
  await bot("sendMessage", { chat_id: OWNER, text: "hello" });
  const form = new FormData();
  form.append("caption", "📋 Review card");
  await bot("sendVideo", form);
  await bot("answerCallbackQuery", { text: "not a message" });
  assert.deepEqual(sent, ["hello", "[video] 📋 Review card"]);
});

test("plain words approve the video on screen: the Chief reads the chat and the card turns Approved", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot(data);
    await sendCards(log, tg.bot, NOON);
    logTalk(data, "bot", "[video] 📋 Review: ba-x (TikTok)", NOON);
    const seen: string[] = [];
    const askChief = (message: string, at: Date): Promise<ChiefTurn> =>
      talkToChief({ eventLog: log, message, context: "Waiting review cards: ba-x-tiktok-1", today: "2026-12-03", now: () => at, live: true, apiKey: "k", transport: claude({ reply: "ဟုတ်ကဲ့၊ approve လုပ်လိုက်ပါမယ်။", do: [{ op: "approve_review", id: "ba-x-tiktok-1" }] }, seen), holdActions: true, history: talkText(recentTalk(data, 30)) });
    await handleUpdates(log, tg.bot, [say(1, "ကောင်းတယ် တင်လိုက်")], NOON, { askChief });
    assert.equal(reviewViews(data, NOON)[0]!.status, "approved");
    assert.match(seen[0]!, /Review: ba-x \(TikTok\)/, "the Chief saw the bot's card in the chat");
    assert.match(seen[0]!, /ကောင်းတယ် တင်လိုက်/, "and the owner's words");
    const texts = tg.calls.filter((c) => c.method === "sendMessage").map((c) => String((c.payload as { text?: unknown }).text));
    assert.ok(texts.some((t) => t.startsWith("🧑‍💼 ဟုတ်ကဲ့")));
    assert.ok(texts.some((t) => /✅ ba-x \(TikTok\): Approve/.test(t)));
    assert.ok(tg.calls.some((c) => c.method === "editMessageReplyMarkup"), "the card's buttons change");
    assert.match(readFileSync(join(data, "conversation.jsonl"), "utf8"), /"who":"owner","text":"ကောင်းတယ် တင်လိုက်"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("change requests in plain words become a Reject with the owner's feedback; questions change nothing", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot(data);
    await sendCards(log, tg.bot, NOON);
    let turn = 0;
    const replies = [
      { reply: "AI အသံပါ (ElevenLabs)။", do: [] },
      { reply: "ပြင်ခိုင်းလိုက်ပါမယ်။", do: [{ op: "reject_review", id: "ba-x", feedback: "A line is said twice; remove the repeat.", area: "script" }] },
      { reply: "?", do: [{ op: "approve_review", id: "nope" }] },
    ];
    const askChief = (message: string, at: Date): Promise<ChiefTurn> => {
      const r = replies[turn++]!;
      return talkToChief({ eventLog: log, message, context: "", today: "2026-12-03", now: () => at, live: true, apiKey: "k", transport: claude(r, []), holdActions: true });
    };
    await handleUpdates(log, tg.bot, [say(1, "အသံက AI အသံလား")], NOON, { askChief });
    assert.equal(reviewViews(data, NOON)[0]!.status, "waiting", "a question does nothing");
    await handleUpdates(log, tg.bot, [say(2, "စာတစ်ကြောင်း နှစ်ခါပြောနေတယ် ပြင်ပေး")], NOON, { askChief });
    const view = reviewViews(data, NOON)[0]!;
    assert.equal(view.status, "rejected");
    assert.match(view.decision!.reason, /said twice/);
    await handleUpdates(log, tg.bot, [say(3, "ok")], NOON, { askChief });
    const texts = tg.calls.filter((c) => c.method === "sendMessage").map((c) => String((c.payload as { text?: unknown }).text));
    assert.ok(texts.some((t) => /"nope" ဆိုတဲ့ video ကို မတွေ့ပါ/.test(t)), "an unknown id is reported, nothing is approved");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reply with plain quotes inside still gives its words and its operations (2026-12-10)", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot(data);
    const broken = '{"reply":"ဟုတ်ကဲ့၊ test ကို ထပ်လုပ်ပါမယ်။\\n\\nအသံက ("Test line 1 of 18") ပဲ ပြောပါတယ်။","do":[{"op":"review_list"}],"delegations":[]}';
    const askChief = (message: string, at: Date): Promise<ChiefTurn> =>
      talkToChief({ eventLog: log, message, context: "", today: "2026-12-03", now: () => at, live: true, apiKey: "k", holdActions: true,
        transport: async () => ({ status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text: broken }], usage: { input_tokens: 10, output_tokens: 10 } }) }) });
    await handleUpdates(log, tg.bot, [say(1, "test ထပ်လုပ်")], NOON, { askChief });
    const texts = tg.calls.filter((c) => c.method === "sendMessage").map((c) => String((c.payload as { text?: unknown }).text));
    const answer = texts.find((t) => t.startsWith("🧑‍💼"))!;
    assert.ok(!answer.includes('{"reply"'), "no raw JSON on the phone");
    assert.match(answer, /\("Test line 1 of 18"\) ပဲ/);
    assert.match(answer, /ထပ်လုပ်ပါမယ်။\n\nအသံက/);
    assert.ok(texts.some((t) => /Review/.test(t)) || tg.calls.length > 2, "the operation still ran");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-093: a reply that names an operation but leaves 'do' empty still runs it, and the operations are logged", async () => {
  const { dir, log } = setup();
  try {
    const turn = await talkToChief({ eventLog: log, message: "ပြန်ထုတ်ပေး", context: "", today: "2026-12-03", now: () => NOON, live: true, apiKey: "k", holdActions: true,
      transport: claude({ reply: "Studio ရဲ့ studio_remake နဲ့ ပြန်ထုတ်ပေးပါမယ်။", do: [], delegations: [] }, []) as never });
    assert.deepEqual(turn.ops?.map((o) => o.op), ["studio_remake"]);
    assert.match(readFileSync(join(dir, "company", "data", "chief.jsonl"), "utf8"), /"ops":\["studio_remake"\]/);
    const plain = await talkToChief({ eventLog: log, message: "ဟုတ်လား", context: "", today: "2026-12-03", now: () => NOON, live: true, apiKey: "k", holdActions: true,
      transport: claude({ do: [], reply: "ဟုတ်ကဲ့။" }, []) as never });
    assert.deepEqual(plain.ops, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
