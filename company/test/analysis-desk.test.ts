import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import { adviceCard, analysisDue, countFacts, latestAdviceLine, parseAdvice, runAnalysis, videoFacts } from "../src/analysis-desk.ts";
import { talkToChief, type ChiefTurn } from "../src/chief.ts";
import { handleUpdates, type Bot } from "../src/phone-review.ts";
import type { HttpFetch } from "../src/publish.ts";

// D-084: the Analysis Desk counts a Page's own numbers, asks Claude once for advice, saves it, tells the phone.

const OWNER = "5550001";
const NOW = new Date("2026-12-07T13:00:00Z"); // Monday 22:00 Japan time

const ADVICE = {
  summary: "ညနေပိုင်း တင်တာ ပိုကောင်းတယ်။",
  findings: [{ point: "ညတင်တာ views ပိုများ", evidence: "evening median 900 vs morning 120 (2 videos each)" }],
  timing: { best: "Tue 21:30 JST (19:00 Myanmar)", why: "evening wins" },
  length: { seconds: "70-85", why: "watched more" },
  next: [{ topic: "AI agents at work", why: "agent reel did best", when: "Tue 21:30", lengthSeconds: 75, style: "dark", hook: "AI က…", platforms: "facebook, tiktok" }],
  avoid: ["scam topics"],
  confidence: "low",
  gaps: ["TikTok numbers"],
};

function setup(): { dir: string; data: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "analysis-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: OWNER }));
  writeFileSync(join(data, "chief-settings.json"), JSON.stringify({ dailyCapUsd: "1.00" }));
  return { dir, data, log };
}

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const http: HttpFetch = (async (url: string) => {
  if (url.includes("/video_reels?")) return json({ data: [{ id: "v1", description: "AI agent explained", created_time: "2026-12-01T12:30:00+0000", length: 72 }, { id: "v2", description: "Morning tip", created_time: "2026-12-02T00:30:00+0000", length: 50 }] });
  if (url.includes("/videos?")) return json({ data: [] });
  if (url.includes("v1/video_insights")) return json({ data: [{ name: "blue_reels_play_count", values: [{ value: 4400 }] }, { name: "post_video_avg_time_watched", values: [{ value: 36000 }] }] });
  if (url.includes("v2/video_insights")) return json({ data: [{ name: "blue_reels_play_count", values: [{ value: 85 }] }] });
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
}) as unknown as HttpFetch;

function claude(reply: unknown, seen: string[] = []): (r: { body: string }) => Promise<{ status: number; body: string }> {
  return async (request) => {
    seen.push(request.body);
    return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(reply) }], usage: { input_tokens: 2000, output_tokens: 900 } }) };
  };
}

function fakeBot(): { texts: string[]; bot: Bot } {
  const texts: string[] = [];
  let id = 100;
  return { texts, bot: async (method, payload) => { if (method === "sendMessage") texts.push(String((payload as { text?: unknown }).text)); id += 1; return { ok: true, status: 200, result: { message_id: id } }; } };
}

test("the counting is plain code: Japan time, weekday, watched share, groups by time and length", () => {
  const facts = videoFacts([{ id: "a", when: "2026-12-01", at: "2026-12-01T12:30:00+0000", text: "x", seconds: 72, views: 4400, avgSeconds: 36 }]);
  assert.deepEqual([facts[0]!.when, facts[0]!.hour, facts[0]!.weekday, facts[0]!.watched], ["2026-12-01 21:30", 21, "Tue", 0.5]);
  const counted = countFacts(facts);
  assert.match(counted, /late 21-24: 1 video\(s\), median views 4400/);
  assert.match(counted, /61-90 s: 1 video/);
  assert.match(counted, /50% watched/);
});

test("advice is read strictly; a reply without next videos is refused", () => {
  assert.equal(parseAdvice("no json"), undefined);
  assert.equal(parseAdvice(JSON.stringify({ summary: "x", next: [] })), undefined);
  const a = parseAdvice(`text ${JSON.stringify(ADVICE)} end`)!;
  assert.equal(a.confidence, "low");
  assert.match(adviceCard("ai-atlas", a), /AI agents at work — Tue 21:30, 75s/);
});

test("an analysis reads the Page, asks Claude once, saves the advice, tells the phone and counts the cost", async () => {
  const { dir, data, log } = setup();
  try {
    const tg = fakeBot();
    const seen: string[] = [];
    const r = await runAnalysis(log, "ai-atlas", { apiKey: "k", pageId: "123", pageToken: "t".repeat(30), http, bot: tg.bot, transport: claude(ADVICE, seen), now: NOW });
    assert.equal(r.ok, true);
    assert.match(seen[0]!, /AI agent explained/);
    assert.match(seen[0]!, /views 4400/);
    assert.ok(existsSync(r.file!) && existsSync(r.file!.replace(/\.md$/, ".json")));
    assert.match(readFileSync(r.file!, "utf8"), /## နောက် video ၃ ခု/);
    assert.match(tg.texts[0]!, /📊 AI Atlas Myanmar — Analysis/);
    assert.match(readFileSync(join(data, "chief.jsonl"), "utf8"), /"replyTo":"analysis:ai-atlas"/);
    assert.match(latestAdviceLine(data, "ai-atlas"), /AI agents at work/);
    assert.equal(analysisDue(data, "ai-atlas", NOW), false, "done this week");
    assert.equal(analysisDue(data, "battle-atlas", NOW), true, "Monday after 12:00, never run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Chief's daily limit stops an analysis before any call", async () => {
  const { dir, data, log } = setup();
  try {
    writeFileSync(join(data, "chief-settings.json"), JSON.stringify({ dailyCapUsd: "0.01" }));
    let calls = 0;
    const r = await runAnalysis(log, "ai-atlas", { apiKey: "k", pageId: "", pageToken: "", http, transport: async () => { calls += 1; return { status: 500, body: "" }; }, now: NOW });
    assert.equal(r.ok, false);
    assert.equal(calls, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("asking the Chief in plain words for advice runs the Analysis Desk", async () => {
  const { dir, log } = setup();
  try {
    const tg = fakeBot();
    const asked: string[] = [];
    const askChief = (message: string, at: Date): Promise<ChiefTurn> => talkToChief({ eventLog: log, message, context: "", today: "2026-12-07", now: () => at, live: true, apiKey: "k", transport: claude({ reply: "ကြည့်ပေးပါမယ်။", do: [{ op: "analysis", channel: "ai-atlas", note: "what next" }] }), holdActions: true });
    const analysis = async (_bot: Bot, channel: "ai-atlas" | "battle-atlas", note?: string) => { asked.push(`${channel}:${note}`); return { ok: true, reason: "sent" }; };
    await handleUpdates(log, tg.bot, [{ update_id: 1, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, text: "AI Atlas မှာ နောက် ဘာတင်ရင် ကောင်းမလဲ" } }], NOW, { askChief, analysis });
    assert.deepEqual(asked, ["ai-atlas:what next"]);
    assert.ok(tg.texts.some((t) => /analysis လုပ်နေပါတယ်/.test(t)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-095: the owner can hand analysis to Claude Duet: no Monday run", async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { analysisDue, analysisEnabled } = await import("../src/analysis-desk.ts");
  const dir = mkdtempSync(join(tmpdir(), "d095-"));
  try {
    const monday = new Date("2026-12-14T04:00:00Z"); // 13:00 JST Monday
    assert.equal(analysisDue(dir, "ai-atlas", monday), true, "on when no setting");
    writeFileSync(join(dir, "analysis-settings.json"), '{"enabled": false}');
    assert.equal(analysisEnabled(dir), false);
    assert.equal(analysisDue(dir, "ai-atlas", monday), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
