import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import { chiefSpentToday, readChief, runAction, talkToChief } from "../src/chief.ts";
import { renderChiefPage } from "../src/chief-page.ts";
import { moneySummary, readMoney } from "../src/money.ts";
import { appendDesk } from "../src/posting-desk.ts";
import { startOfficeServer } from "../src/office-server.ts";

const T = "2026-11-29T05:00:00Z";
const reply = (text: string) => JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1000, output_tokens: 300 } });

function setup(cap = "0.30"): { dir: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "chief-"));
  const log = join(dir, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(dir, "chief-settings.json"), JSON.stringify({ dailyCapUsd: cap }));
  appendDesk({ recordType: "desk_channel", channelKey: "battle-atlas", time: T, name: "Battle Atlas", active: true, postsPerDay: 1, rules: [{ platform: "tiktok", language: "en", subtitles: "en" }] }, join(dir, "posts.jsonl"));
  appendDesk({ recordType: "planned_post", postId: "ba-tt-clip-a", time: T, channelKey: "battle-atlas", platform: "tiktok", date: "2026-11-29", title: "Clip A", language: "en", subtitles: "en" }, join(dir, "posts.jsonl"));
  return { dir, log };
}

test("the Chief hands work to managers, and their staff carry it out", async () => {
  const { dir, log } = setup();
  try {
    const answers = [
      reply(JSON.stringify({ reply: "ဟုတ်ကဲ့၊ မှတ်ပေးပါမယ်။", delegations: [{ floor: "posting", task: "Mark ba-tt-clip-a as posted" }, { floor: "finance", task: "Record ¥1200 income from TikTok today" }] })),
      reply(JSON.stringify({ note: "Marked.", actions: [{ type: "mark_post", postId: "ba-tt-clip-a", state: "posted" }, { type: "delete_everything" }] })),
      reply(JSON.stringify({ note: "Recorded.", actions: [{ type: "record_income", date: "2026-11-29", source: "TikTok", channel: "Battle Atlas", amount: 1200, currency: "JPY", note: "" }] })),
    ];
    let calls = 0;
    const result = await talkToChief({ eventLog: log, message: "Clip A တင်ပြီးပြီ၊ TikTok က ¥1200 ဝင်တယ်", context: "ctx", today: "2026-11-29", now: () => new Date(T), live: true, apiKey: "k", transport: async (call) => {
      assert.equal(call.headers["x-api-key"], "k");
      return { status: 200, body: answers[calls++]! };
    } });
    assert.equal(result.ok, true);
    assert.equal(calls, 3);
    const records = readChief(log);
    const actions = records.filter((r) => r.type === "action");
    assert.deepEqual(actions.map((a) => a.type === "action" && a.ok), [true, false, true]);
    assert.match(readFileSync(join(dir, "posts.jsonl"), "utf8"), /"state":"posted"/);
    assert.equal(readMoney(log)[0]?.amount, 1200);
    assert.equal(moneySummary(log, "2026-11-29").incomeToday, 1200);
    // 3 calls × (1000 × 2 + 300 × 10) micros.
    assert.equal(chiefSpentToday(log, "2026-11-29"), 15000);
    const page = renderChiefPage(log, "2026-11-29", "tok", true);
    assert.match(page, /Posting Desk manager/);
    assert.match(page, /not something the Posting Desk can do/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the daily cap stops the Chief before a call, and mock mode makes no call", async () => {
  const { dir, log } = setup("0.00");
  try {
    let calls = 0;
    await talkToChief({ eventLog: log, message: "hello", context: "", today: "2026-11-29", now: () => new Date(T), live: true, apiKey: "k", transport: async () => { calls += 1; return { status: 200, body: reply("{}") }; } });
    assert.equal(calls, 0);
    assert.ok(readChief(log).some((r) => r.type === "stopped"));
    await talkToChief({ eventLog: log, message: "hi", context: "", today: "2026-11-29", now: () => new Date(T), live: false });
    assert.equal(calls, 0);
    assert.match(renderChiefPage(log, "2026-11-29", "t", false), /Mock mode/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("staff refuse bad input and the page escapes what the owner wrote", async () => {
  const { dir, log } = setup();
  try {
    const bad = await runAction(log, "finance", { type: "record_income", source: "TikTok", amount: -5, currency: "JPY" }, "2026-11-29", new Date(T));
    assert.equal(bad.ok, false);
    const topic = await runAction(log, "scripts", { type: "queue_topic", topic: "Battle of Hastings, 1066", facts: "", targetSeconds: 70 }, "2026-11-29", new Date(T));
    assert.equal(topic.ok, true);
    assert.match(readFileSync(join(dir, "topics.json"), "utf8"), /Hastings/);
    await talkToChief({ eventLog: log, message: "<script>x</script>", context: "", today: "2026-11-29", now: () => new Date(T), live: false });
    assert.ok(!renderChiefPage(log, "2026-11-29", "t", false).includes("<script>x"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function send(origin: string, path: string, method: string, body: string, headers: Record<string, string>): Promise<{ status: number; location?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${origin}${path}`, { method, headers }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (c: string) => { text += c; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, location: response.headers.location, body: text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("the office takes a Chief message only with a fresh token from its own page", async () => {
  const { dir, log } = setup();
  const running = await startOfficeServer({ filePath: log, env: {} });
  try {
    const page = await send(running.origin, "/chief", "GET", "", {});
    const token = /name="csrfToken" value="([^"]+)"/.exec(page.body)?.[1] ?? "";
    const headers = { origin: running.origin, "content-type": "application/x-www-form-urlencoded" };
    const forged = await send(running.origin, "/chief", "POST", `csrfToken=${token}&message=hi`, { ...headers, origin: "http://evil.example" });
    assert.equal(forged.status, 403);
    const ok = await send(running.origin, "/chief", "POST", `csrfToken=${token}&message=hi`, headers);
    assert.equal(ok.status, 303);
    assert.equal(readChief(log).filter((r) => r.type === "owner").length, 1);
    const replay = await send(running.origin, "/chief", "POST", `csrfToken=${token}&message=again`, headers);
    assert.equal(replay.status, 303);
    assert.equal(readChief(log).filter((r) => r.type === "owner").length, 1);
    assert.equal((await send(running.origin, "/money", "GET", "", {})).status, 200);
  } finally {
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
