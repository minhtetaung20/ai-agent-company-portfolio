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

// a plan the checker passes: 12 lines of 80 characters = 960 characters, about 83 s with Yan
const GOOD = { ...PLAN, script: Array.from({ length: 12 }, (_, i) => ({ line: `${i + 1}`.padEnd(80, "က"), screen: `s${i + 1}` })) };
function claude(answer: (body: string, n: number) => unknown): { transport: never; bodies: string[] } {
  const bodies: string[] = [];
  const transport = async (req: { body: string }) => {
    bodies.push(req.body);
    const text = JSON.stringify(answer(req.body, bodies.length));
    return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 2000, output_tokens: 500 } }) };
  };
  return { transport: transport as never, bodies };
}
const isCheck = (body: string) => body.includes("You check a Burmese narration script");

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
    const c = claude((body) => (isCheck(body) ? { problems: [] } : GOOD));
    const r = await makeAiAtlasPlan(log, { apiKey: "sk-test", pageId: "444555666", pageToken: "EAApagetoken", http, bot, transport: c.transport, note: "AI tools for students", now: NOW });
    const prompt = c.bodies[0]!;
    assert.equal(c.bodies.length, 2, "one plan, one check");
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

test("D-093: a script that is too long or repeats itself is rewritten before the owner sees it; a remake skips the plan card", async () => {
  const { dir, data, log } = setup();
  try {
    const http: HttpFetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data: [] }), text: async () => "" });
    const sent: Record<string, unknown>[] = [];
    const bot: Bot = async (_m, payload) => { sent.push(payload as Record<string, unknown>); return { ok: true, status: 200, result: { message_id: 9 } }; };
    const LONG = { ...PLAN, script: Array.from({ length: 16 }, (_, i) => ({ line: `${i + 1}`.padEnd(100, "ခ"), screen: "x" })) };
    // try 1: 1,600 characters; try 2: right length but lines 1 and 4 repeat; try 3: fine
    const c = claude((body, n) => (isCheck(body) ? { problems: n === 4 ? ["Line 1 lists the tasks that lines 4-10 explain again."] : [] } : n === 1 ? LONG : GOOD));
    const r = await makeAiAtlasPlan(log, { apiKey: "sk-test", pageId: "", pageToken: "", http, bot, transport: c.transport, now: NOW, auto: true });
    assert.equal(r.reason, "remake started");
    assert.equal(c.bodies.length, 6, "plan, check, plan, check, plan, check");
    assert.match(c.bodies[2]!, /must be 863-1035 characters/);
    assert.match(c.bodies[4]!, /lines 4-10 explain again/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.reply_markup, undefined, "no plan card to approve");
    assert.match(String(sent[0]!.text), /script ပြင်ပြီး စစ်ပြီးပါပြီ .*Video ထုတ်ပါမယ်/);
    assert.ok(planRows(data).some((x) => x.type === "decision" && x.decision === "approved"), "the studio makes it at once");
    // the owner's past rejections go to the planner and the checker
    writeFileSync(join(data, "reviews.jsonl"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-093: a remake never comes back as a script; a normal plan that still fails shows the problems first", async () => {
  const { dir, data, log } = setup();
  try {
    const http: HttpFetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data: [] }), text: async () => "" });
    const sent: Record<string, unknown>[] = [];
    const bot: Bot = async (_m, payload) => { sent.push(payload as Record<string, unknown>); return { ok: true, status: 200, result: { message_id: 9 } }; };
    // remake, the checker never satisfied but the length is right: the video is made, no card
    const picky = claude((body) => (isCheck(body) ? { problems: ["Lines 14 and 15 both ask the viewer to pick one."] } : GOOD));
    const r = await makeAiAtlasPlan(log, { apiKey: "sk-test", pageId: "", pageToken: "", http, bot, transport: picky.transport, now: NOW, auto: true });
    assert.equal(r.reason, "remake started");
    assert.equal(sent.at(-1)!.reply_markup, undefined);
    assert.ok(!String(sent.at(-1)!.text).includes("Script"), "no script on the phone");
    // remake that cannot be brought to length: stopped, told in one line, no script, nothing voiced
    const LONG = { ...PLAN, script: Array.from({ length: 16 }, (_, i) => ({ line: `${i + 1}`.padEnd(100, "ခ"), screen: "x" })) };
    const long = claude((body) => (isCheck(body) ? { problems: [] } : LONG));
    const stop = await makeAiAtlasPlan(log, { apiKey: "sk-test", pageId: "", pageToken: "", http, bot, transport: long.transport, now: NOW, auto: true });
    assert.equal(stop.ok, false);
    assert.match(String(sent.at(-1)!.text), /^🛑 .*video မထုတ်သေးပါ/);
    assert.equal(sent.at(-1)!.reply_markup, undefined);
    // an ordinary plan (not a remake) that still fails: a card with the problems at the top
    const card = await makeAiAtlasPlan(log, { apiKey: "sk-test", pageId: "", pageToken: "", http, bot, transport: picky.transport, now: NOW });
    assert.equal(card.reason, "sent");
    assert.match(String(sent.at(-1)!.text), /^⚠️[\s\S]*Lines 14 and 15/);
    assert.ok(sent.at(-1)!.reply_markup !== undefined);
    assert.equal(planRows(data).filter((x) => x.type === "decision" && x.decision === "approved").length, 1, "only the remake was started");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plan parsing and the request file", () => {
  const { dir, data } = setup();
  try {
    assert.equal(parsePlan("no json"), undefined);
    assert.equal(parsePlan(JSON.stringify({ ...PLAN, script: [] })), undefined);
    // D-091: the length comes from the script itself (Yan speaks about 11.5 characters a second), not the model's guess
    assert.equal(parsePlan(`Here: ${JSON.stringify({ ...PLAN, lengthSeconds: 500, script: [{ line: "က".repeat(280), screen: "a" }, { line: "ခ".repeat(295), screen: "b" }, ...PLAN.script.slice(0, 4)] })}`)!.lengthSeconds, Math.round((575 + 4 * "စာကြောင်း 1".length) / 11.5));
    assert.equal(takePlanRequest(data), undefined);
    writeFileSync(join(data, "ai-atlas-plan-request.json"), JSON.stringify({ note: "tonight 22:00" }));
    assert.deepEqual(takePlanRequest(data), { note: "tonight 22:00" });
    assert.equal(takePlanRequest(data), undefined, "taken once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plain words reach the planner; after Reject the owner's next message revises the plan", async () => {
  const { dir, data, log } = setup();
  try {
    const { asksForAiAtlasPlan } = await import("../src/ai-atlas-planner.ts");
    assert.equal(asksForAiAtlasPlan("AI Atlas အတွက် ဒီည တင်ဖို့ နောက် video လုပ်ပေး"), true);
    assert.equal(asksForAiAtlasPlan("aiatlas"), true);
    assert.equal(asksForAiAtlasPlan("ဒီနေ့ ဘာလုပ်ရမလဲ"), false);
    mkdirSync(join(dir, "content", "ai-atlas", "plans"), { recursive: true });
    writeFileSync(join(dir, "content", "ai-atlas", "plans", "p.json"), JSON.stringify(PLAN));
    writeFileSync(join(data, "ai-atlas-plans.jsonl"), JSON.stringify({ type: "plan", key: "abcd1234", file: "content/ai-atlas/plans/p.md", topic: PLAN.topic, micros: 1, time: NOW.toISOString(), messageId: 9 }) + "\n");
    const notes: (string | undefined)[] = [];
    const aiAtlasPlan = async (_b: Bot, note?: string) => { notes.push(note); return { ok: true, reason: "sent" }; };
    const tg: Bot = async () => ({ ok: true, status: 200, result: { message_id: 50 } });
    const msg = (id: number, text: string, reply?: number) => ({ update_id: id, message: { from: { id: 5550001 }, chat: { id: 5550001, type: "private" }, text, ...(reply ? { reply_to_message: { message_id: reply } } : {}) } });
    await handleUpdates(log, tg, [msg(1, "AI Atlas မှာ နောက် video တင်ချင်တယ်၊ ကျောင်းသားတွေအတွက်")], NOW, { aiAtlasPlan });
    assert.match(String(notes[0]), /ကျောင်းသား/);
    await handleUpdates(log, tg, [{ update_id: 2, callback_query: { id: "q", from: { id: 5550001 }, data: "ap:abcd1234:no", message: { message_id: 9, chat: { id: 5550001 } } } }], NOW);
    await handleUpdates(log, tg, [msg(3, "ပိုတိုအောင် ၇၀ စက္ကန့် လုပ်ပါ")], NOW, { aiAtlasPlan });
    assert.match(String(notes[1]), /Owner's changes: ပိုတိုအောင်/);
    assert.match(String(notes[1]), /What an AI agent can do/, "the previous plan goes with it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
