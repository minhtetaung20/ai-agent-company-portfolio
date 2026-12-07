import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { decidePlan, makeAiAtlasPlan, parsePlan, planRows, takePlanRequest } from "../src/ai-atlas-planner.ts";
import { handleUpdates, type Bot } from "../src/phone-review.ts";
import type { HttpFetch } from "../src/publish.ts";
import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";

const NOW = new Date("2026-12-07T09:00:00Z");
const PLAN = { topic: "What an AI agent can do for a small shop", why: "AI Agent reel က အကောင်းဆုံး", hook: "ဆိုင်ပိုင်ရှင်တစ်ယောက် ၃ နာရီ ချွေတာနိုင်တယ်", lengthSeconds: 75, script: Array.from({ length: 12 }, (_, i) => ({ line: `စာကြောင်း ${i + 1}`, screen: `screen ${i + 1}` })), style: "Dark tech editorial.", facebookCaption: "AI agent #AI", tiktokCaption: "AI #AI" };

function setup(): { dir: string; data: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "aiplan-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: "5550001" }));
  return { dir, data, log };
}

test("the planner reads the Page's videos, asks Claude once, saves the plan and sends it with Approve/Reject", async () => {
  const { dir, data, log } = setup();
  try {
    const urls: string[] = [];
    const http: HttpFetch = async (url) => {
      urls.push(url);
      const res = (json: unknown) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => json, text: async () => "" });
      if (url.includes("/video_reels?")) return res({ data: [{ id: "111", description: "AI Agent ဆိုတာ", created_time: "2026-11-30T12:00:00+0000", length: 70 }] });
      if (url.includes("/videos?")) return res({ data: [] });
      if (url.includes("/111/video_insights")) return res({ data: [{ name: "blue_reels_play_count", values: [{ value: 4375 }] }, { name: "post_video_followers", values: [{ value: 22 }] }] });
      return res({});
    };
    const sent: Record<string, unknown>[] = [];
    const bot: Bot = async (_m, payload) => { sent.push(payload as Record<string, unknown>); return { ok: true, status: 200, result: { message_id: 9 } }; };
    let prompt = "";
    const transport = async (req: { body: string }) => {
      prompt = req.body;
      return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(PLAN) }], usage: { input_tokens: 2000, output_tokens: 1500 } }) };
    };
    const r = await makeAiAtlasPlan(log, { apiKey: "sk-test", pageId: "444555666", pageToken: "EAApagetoken", http, bot, transport: transport as never, note: "AI tools for students", now: NOW });
    assert.equal(r.ok, true, r.reason);
    assert.match(prompt, /4375/);
    assert.match(prompt, /AI tools for students/);
    assert.ok(existsSync(r.file!));
    assert.match(readFileSync(r.file!, "utf8"), /## Script \(Burmese\) and screen/);
    assert.match(String(sent[0]!.text), /AI Atlas — နောက် video/);
    const key = (planRows(data)[0] as { key: string }).key;
    assert.deepEqual((sent[0]!.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]!.map((b) => b.callback_data), [`ap:${key}:ok`, `ap:${key}:no`]);
    assert.ok(!readFileSync(join(data, "ai-atlas-plans.jsonl"), "utf8").includes("EAApagetoken"));
    // Approve on the phone
    const calls: Record<string, unknown>[] = [];
    const tg: Bot = async (_m, payload) => { calls.push(payload as Record<string, unknown>); return { ok: true, status: 200, result: true }; };
    await handleUpdates(log, tg, [{ update_id: 1, callback_query: { id: "q", from: { id: 5550001 }, data: `ap:${key}:ok`, message: { message_id: 9, chat: { id: 5550001 } } } }], NOW);
    assert.ok(planRows(data).some((x) => x.type === "decision" && x.decision === "approved"));
    assert.match(decidePlan(data, key, "no", NOW), /ဆုံးဖြတ်ပြီးသား/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plan parsing and the request file", () => {
  const { dir, data } = setup();
  try {
    assert.equal(parsePlan("no json"), undefined);
    assert.equal(parsePlan(JSON.stringify({ ...PLAN, script: [] })), undefined);
    assert.equal(parsePlan(`Here: ${JSON.stringify({ ...PLAN, lengthSeconds: 500 })}`)!.lengthSeconds, 180);
    assert.equal(takePlanRequest(data), undefined);
    writeFileSync(join(data, "ai-atlas-plan-request.json"), JSON.stringify({ note: "tonight 22:00" }));
    assert.deepEqual(takePlanRequest(data), { note: "tonight 22:00" });
    assert.equal(takePlanRequest(data), undefined, "taken once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
