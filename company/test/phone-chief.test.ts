import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import { talkToChief, type ChiefTurn } from "../src/chief.ts";
import { handleUpdates, type Bot } from "../src/phone-review.ts";
import { readMoney } from "../src/money.ts";

const OWNER = "5550001";
const NOON = new Date("2026-12-05T03:00:00Z");

function setup(): { dir: string; data: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "phone-chief-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: OWNER }));
  writeFileSync(join(data, "chief-settings.json"), JSON.stringify({ dailyCapUsd: "0.30" }));
  return { dir, data, log };
}

function fakeBot(): { calls: { method: string; payload: Record<string, unknown> }[]; bot: Bot } {
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  let id = 100;
  return { calls, bot: async (method, payload) => { calls.push({ method, payload: payload as Record<string, unknown> }); id += 1; return { ok: true, status: 200, result: { message_id: id } }; } };
}
const say = (id: number, text: string, from = OWNER) => ({ update_id: id, message: { from: { id: Number(from) }, chat: { id: Number(from), type: "private" }, text } });
const press = (id: number, data: string, from = OWNER) => ({ update_id: id, callback_query: { id: `q${id}`, from: { id: Number(from) }, data, message: { chat: { id: Number(from) }, message_id: 7 } } });

// The real Chief with a stand-in for Claude: the Chief hands the task to the scripts floor, whose manager
// queues a long topic, and to the finance floor, which gives a summary.
function transport(): (r: { body: string }) => Promise<{ status: number; body: string }> {
  return async (request) => {
    const body = JSON.parse(request.body) as { system: string };
    const text = body.system.includes("You are Chief")
      ? JSON.stringify({ reply: "ဟုတ်ကဲ့၊ Siege of Ansi ကို topic စာရင်းထဲ ထည့်ပါမယ်။", delegations: [{ floor: "scripts", task: "queue the long topic Siege of Ansi, 600 s" }, { floor: "finance", task: "summary" }] })
      : body.system.includes("queue_topic")
        ? JSON.stringify({ note: "ok", actions: [{ type: "queue_topic", topic: "Siege of Ansi", facts: "", format: "long", targetSeconds: 600 }] })
        : JSON.stringify({ note: "ok", actions: [{ type: "summary" }, { type: "record_expense", date: "2026-12-05", source: "Higgsfield", channel: "", amount: 500, currency: "JPY", note: "" }] });
    return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 400, output_tokens: 80 } }) };
  };
}

test("a free message goes to the Chief; changes come back as ✅ cards and run only when pressed", async () => {
  const { dir, data, log } = setup();
  try {
    const askChief = (message: string, at: Date): Promise<ChiefTurn> => talkToChief({ eventLog: log, message, context: "test", today: "2026-12-05", now: () => at, live: true, apiKey: "k", transport: transport(), holdActions: true });
    const tg = fakeBot();
    await handleUpdates(log, tg.bot, [say(1, "နောက်အပတ် Siege of Ansi ရိုက်ချင်တယ်"), say(2, "hi", "999")], NOON, { askChief });
    const texts = tg.calls.filter((c) => c.method === "sendMessage").map((c) => String(c.payload.text));
    assert.match(texts[0]!, /🧑‍💼 ဟုတ်ကဲ့/);
    assert.match(texts[0]!, /this month/, "the summary ran at once");
    assert.match(texts[0]!, /2 ခုကို ✅ နှိပ်မှ/);
    assert.match(texts[1]!, /📚 Topic ထည့်မယ်: Siege of Ansi \(long video, 600 s\)/);
    assert.match(texts[2]!, /💴 ကုန်ကျငွေ မှတ်မယ်: Higgsfield ¥500/);
    assert.equal(texts.length, 3, "a stranger gets nothing");
    assert.throws(() => readFileSync(join(data, "topics.json")), "nothing queued before ✅");
    const keys = readFileSync(join(data, "phone-chief.jsonl"), "utf8").trim().split("\n").map((l) => (JSON.parse(l) as { key: string }).key);
    await handleUpdates(log, tg.bot, [press(3, `c:${keys[0]}:ok`, "999"), press(4, `c:${keys[0]}:ok`), press(5, `c:${keys[1]}:no`), press(6, `c:${keys[0]}:ok`)], NOON, { askChief });
    const topics = JSON.parse(readFileSync(join(data, "topics.json"), "utf8")) as { topic: string; format?: string; targetSeconds: number }[];
    assert.deepEqual(topics.map((t) => [t.topic, t.format, t.targetSeconds]), [["Siege of Ansi", "long", 600]], "once, long format");
    assert.equal(readMoney(log).length, 0, "❌ means not recorded");
    assert.ok(readFileSync(join(data, "chief.jsonl"), "utf8").includes('"type":"cost"'), "the calls are counted against the Chief's daily limit");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without the Claude key the bot says the Chief is not connected yet; commands are not sent to the Chief", async () => {
  const { dir, log } = setup();
  try {
    const tg = fakeBot();
    let asked = 0;
    const askChief = async (): Promise<ChiefTurn> => { asked += 1; return { ok: false, reason: "off", results: [], held: [] }; };
    await handleUpdates(log, tg.bot, [say(1, "ဒီအပတ် ဘယ်လိုလဲ"), say(2, "/start"), say(3, "စာရင်း")], NOON, { askChief });
    assert.equal(asked, 1);
    const texts = tg.calls.filter((c) => c.method === "sendMessage").map((c) => String(c.payload.text));
    assert.match(texts[0]!, /Dec 5/);
    assert.match(texts[1]!, /ဖုန်းကနေ ငွေစာရင်း/, "/start shows the help");
    assert.match(texts[2]!, /စာရင်း/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
