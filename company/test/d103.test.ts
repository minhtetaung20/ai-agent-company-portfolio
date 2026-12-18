import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { cycleStart, decideWeek, results24hDue, videoTopics, voiceAllowed, voiceBudget, weekDue, weeklyReport, markWeekly } from "../src/aia-autopilot.ts";
import { readAutopilot } from "../src/aia-autopilot-settings.ts";
import { answerAsk, askMessage, openCorrection, understand, videoChange, agreedNote } from "../src/aia-understand.ts";
import { planFor, upcomingSlots } from "../src/content-plan.ts";
import { handleUpdates, type Bot } from "../src/phone-review.ts";
import { canUpload, readPublishSettings } from "../src/publish.ts";
import { statsPast } from "../src/ai-atlas-planner.ts";
import { voiceHolds } from "../src/aia-studio.ts";
import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import type { ReviewView } from "../src/review.ts";

const NOW = new Date("2026-12-15T01:00:00Z"); // 10:00 Japan time, Tuesday

function setup(): { dir: string; data: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "d103-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: "5550001" }));
  return { dir, data, log };
}
const on = (data: string, extra: Record<string, unknown> = {}) => writeFileSync(join(data, "aia-autopilot.json"), JSON.stringify({ enabled: true, ...extra }));
const spend = (data: string, rows: { job: string; n: number; time: string }[]) =>
  writeFileSync(join(data, "provider-spend.jsonl"), rows.map((r) => JSON.stringify({ type: "spend", provider: "elevenlabs", job: r.job, estimated: r.n, actual: r.n, time: r.time })).join("\n") + "\n");
function claude(text: string): { transport: never; bodies: string[] } {
  const bodies: string[] = [];
  const transport = async (req: { body: string }) => {
    bodies.push(req.body);
    return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 800, output_tokens: 200 } }) };
  };
  return { transport: transport as never, bodies };
}

test("D-103: the cycle starts a month before the reset (short months too)", () => {
  assert.equal(cycleStart("2026-12-29"), "2026-11-29");
  assert.equal(cycleStart("2026-03-31"), "2026-02-28");
  assert.equal(cycleStart("2027-01-05"), "2026-12-05");
});

test("D-103: Battle Atlas keeps its long videos still to make plus a little; AI Atlas gets the rest; the week follows", () => {
  const { dir, data } = setup();
  try {
    on(data, { maxPerWeek: 4 });
    spend(data, [{ job: "AI Atlas a", n: 1000, time: "2026-12-10T09:00:00Z" }, { job: "AI Atlas b", n: 1000, time: "2026-12-12T09:00:00Z" }]);
    // December's Battle Atlas video is done (content plan 1/1): only the small extra is kept
    const b = voiceBudget(data, { tier: "creator", used: 50_000, limit: 120_000, left: 70_000, resetsOn: "2026-12-29" }, NOW);
    assert.equal(b.daysLeft, 14);
    assert.equal(b.companyUsed, 2000);
    assert.equal(b.battleUsed, 48_000);
    assert.equal(b.battleReserve, 1500);
    assert.equal(b.aiAtlasCan, 68_500);
    assert.equal(b.expected, 1000);
    assert.equal(b.perVideo, 1250); // with room for a remake
    assert.equal(b.videos, Math.floor(68_500 / 1250));
    assert.equal(voiceAllowed(b, 1100).ok, true);
    assert.equal(voiceAllowed(b, 70_000).ok, false);
    const d = decideWeek(data, b, NOW);
    assert.equal(d.perWeek, 4, "capped by the owner's most a week");
    assert.deepEqual(d.days, ["Mon", "Wed", "Fri", "Sat"]);
    const plan = planFor(data, "2026-12");
    assert.equal(plan.aiAtlas.perWeek, 4, "the content plan follows the decision");
    assert.deepEqual(plan.aiAtlas.days, ["Mon", "Wed", "Fri", "Sat"]);
    assert.equal(plan.elevenlabs.aiAtlasCharacters, 2000 + 68_500);
    assert.ok(upcomingSlots(data, NOW, 7).some((s) => s.startsWith("2026-12-16T21:30")), "Wednesday is a posting day now");
    const text = weeklyReport(data, b, d, NOW);
    assert.match(text, /Battle Atlas အတွက် 1,500 ချန်ထား \(ဒီလ Battle Atlas 1\/1 ပြီး/);
    assert.match(text, /ဒီအပတ် 4 ပုဒ်: Mon, Wed, Fri, Sat/);
    assert.match(text, /Auto-post ပိတ်ထားတယ်/);
    // a cycle that reaches into January keeps January's two long videos
    const jan = voiceBudget(data, { tier: "creator", used: 0, limit: 126_749, left: 126_749, resetsOn: "2027-01-05" }, new Date("2026-12-28T03:00:00Z"));
    assert.equal(jan.battleReserve, 2 * 30_000 + 1500);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-103: the owner's real case on 12-15: 3,298 left, December's Battle Atlas done: one AI Atlas video still fits", () => {
  const { dir, data } = setup();
  try {
    on(data);
    spend(data, [{ job: "AI Atlas 261210", n: 1650, time: "2026-12-10T09:23:26Z" }]);
    const b = voiceBudget(data, { tier: "creator", used: 123_451, limit: 126_749, left: 3298, resetsOn: "2026-12-29" }, NOW);
    assert.equal(b.aiAtlasCan, 1798);
    assert.equal(b.videos, 1);
    assert.equal(voiceAllowed(b, 1650).ok, true);
    assert.equal(decideWeek(data, b, NOW).perWeek, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-103: planned Battle Atlas long videos are kept even before they are made; too little left means no AI Atlas this week", () => {
  const { dir, data } = setup();
  try {
    on(data);
    writeFileSync(join(data, "content-plan.json"), JSON.stringify({ months: { "2026-12": { battleAtlas: { longVideos: 2, done: 1 } } } }));
    const b = voiceBudget(data, { tier: "creator", used: 89_000, limit: 120_000, left: 31_000, resetsOn: "2026-12-29" }, NOW);
    assert.equal(b.battleReserve, 31_000);
    assert.equal(b.aiAtlasCan, 0);
    const d = decideWeek(data, b, NOW);
    assert.equal(d.perWeek, 0);
    assert.deepEqual(planFor(data, "2026-12").aiAtlas.days, []);
    assert.match(weeklyReport(data, b, d, NOW), /ဒီအပတ် AI Atlas video မထုတ်ပါ/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-103: the API money also limits the week; off means the old plan and the old limits", () => {
  const { dir, data } = setup();
  try {
    assert.equal(readAutopilot(data).enabled, false);
    assert.equal(planFor(data, "2026-12").aiAtlas.perWeek, 2, "off: the content plan as before");
    assert.ok(voiceHolds(data, 1000, NOW).some((h) => h.kind === "paused"), "off: no limits file means paused, as before");
    on(data, { apiMonthlyUsd: 1 });
    assert.ok(!voiceHolds(data, 1000, NOW).some((h) => h.kind === "paused"), "on: the live balance decides");
    writeFileSync(join(data, "ai-atlas-plans.jsonl"), JSON.stringify({ type: "plan", key: "k", file: "x", topic: "t", micros: 900_000, time: "2026-12-10T00:00:00Z" }) + "\n");
    const b = voiceBudget(data, { tier: "creator", used: 0, limit: 120_000, left: 120_000, resetsOn: "2026-12-29" }, NOW);
    const d = decideWeek(data, b, NOW);
    assert.equal(d.reason, "API");
    assert.equal(d.perWeek, 0, "0.10 USD left of 1 USD covers no video");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-103: the weekly report is due when switched on, then once a week from Monday 09:10", () => {
  const { dir, data } = setup();
  try {
    assert.equal(weekDue(data, NOW), false);
    on(data);
    assert.equal(weekDue(data, NOW), true, "no decision yet");
    decideWeek(data, voiceBudget(data, { tier: "c", used: 0, limit: 120_000, left: 120_000, resetsOn: "2026-12-29" }, NOW), NOW);
    markWeekly(data, NOW);
    assert.equal(weekDue(data, NOW), false);
    assert.equal(weekDue(data, new Date("2026-12-21T00:05:00Z")), false, "Monday 09:05");
    assert.equal(weekDue(data, new Date("2026-12-21T00:15:00Z")), true, "Monday 09:15");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-103: auto-post is for AI Atlas only; Battle Atlas stays as its switches say", () => {
  const { dir, data } = setup();
  try {
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify({ facebook: { enabled: false, pageId: "1366246839915900", aiAtlasPageId: "1535992149588589" }, tiktok: { enabled: false } }));
    const creds = { facebook: { pageToken: "EAAa" }, facebookAiAtlas: { pageToken: "EAAb" }, tiktok: { clientKey: "k", clientSecret: "s", accounts: { "battle-atlas": "r1", "ai-atlas": "r2" } } };
    const view = (channel: "ai-atlas" | "battle-atlas", platform: "facebook" | "tiktok") => ({ id: "x", requestId: "r", platform, publishAt: "2026-12-16T21:30", video: "v.mp4", caption: "c", checks: [], createdAt: NOW.toISOString(), channel, status: "approved", dueAt: "", late: false }) as unknown as ReviewView;
    on(data);
    assert.equal(canUpload(readPublishSettings(data), creds, view("ai-atlas", "facebook")), false, "test stage: autoPost off");
    on(data, { autoPost: true });
    const s = readPublishSettings(data);
    assert.equal(canUpload(s, creds, view("ai-atlas", "facebook")), true);
    assert.equal(canUpload(s, creds, view("ai-atlas", "tiktok")), true);
    assert.equal(canUpload(s, creds, view("battle-atlas", "facebook")), false);
    assert.equal(canUpload(s, creds, view("battle-atlas", "tiktok")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-103: say it back before changing: ✏️ and the owner's next words are understood again; only ✅ releases the remake", async () => {
  const { dir, data } = setup();
  try {
    const c = claude(JSON.stringify({ points: ["Hook ကို ဈေးဆိုင်ရှင် ဥပမာနဲ့ စမယ်", "ကျန်တာ မပြောင်းဘူး"], question: "" }));
    const ask = await understand(data, { kind: "video", target: "aia-261215-x", topic: "AI for shops", words: "hook က ပျင်းစရာကောင်းတယ်", context: "{}" }, { apiKey: "sk-ant-test", transport: c.transport, now: NOW });
    assert.deepEqual(ask.understood, ["Hook ကို ဈေးဆိုင်ရှင် ဥပမာနဲ့ စမယ်", "ကျန်တာ မပြောင်းဘူး"]);
    const msg = askMessage(ask);
    assert.match(msg.text, /ကျွန်တော် ဒီလို နားလည်တယ်/);
    assert.match(JSON.stringify(msg.reply_markup), new RegExp(`uc:${ask.id}:ok`));
    assert.equal(videoChange(data, "aia-261215-x").state, "waiting");
    assert.equal(openCorrection(data, NOW)?.id, ask.id, "typing instead of a button is a correction");
    assert.ok(answerAsk(data, ask.id, false, NOW));
    assert.equal(answerAsk(data, ask.id, true, NOW), undefined, "answered once");
    assert.equal(openCorrection(data, NOW)?.id, ask.id);
    const again = await understand(data, { kind: "video", target: "aia-261215-x", topic: "AI for shops", words: `${ask.words}\nThe owner then said: ဆရာဝန် ဥပမာ`, context: "{}" }, { apiKey: "sk-ant-test", transport: c.transport, now: NOW });
    assert.equal(answerAsk(data, ask.id, true, NOW), undefined, "an older ask cannot be agreed any more");
    assert.ok(answerAsk(data, again.id, true, NOW));
    const change = videoChange(data, "aia-261215-x");
    assert.equal(change.state, "agreed");
    assert.match(change.state === "agreed" ? agreedNote(change.ask) : "", /Agreed with the owner/);
    assert.equal(openCorrection(data, NOW), undefined);
    assert.match(c.bodies[1]!, /ဆရာဝန်/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-103: on the phone a rejected plan's words are said back first; ✅ sends the agreed change to the planner", async () => {
  const { dir, data, log } = setup();
  try {
    writeFileSync(join(data, "ai-atlas-plans.jsonl"), JSON.stringify({ type: "plan", key: "abcd1234", file: "content/ai-atlas/plans/p.md", topic: "AI for shops", micros: 1, time: NOW.toISOString(), messageId: 9 }) + "\n");
    const notes: (string | undefined)[] = [];
    const understood: { kind: string; target: string; words: string }[] = [];
    const aiAtlasPlan = async (_b: Bot, note?: string) => { notes.push(note); return { ok: true, reason: "sent" }; };
    const c = claude(JSON.stringify({ points: ["၇၀ စက္ကန့်လောက် တိုမယ်"], question: "" }));
    const understandFn = async (_b: Bot, input: { kind: "plan" | "video"; target: string; words: string }) => {
      understood.push(input);
      await understand(data, { ...input, topic: "AI for shops", context: "{}" }, { apiKey: "k", transport: c.transport, now: NOW });
    };
    const sent: string[] = [];
    const tg: Bot = async (method, payload) => { if (method === "sendMessage") sent.push(String((payload as { text?: unknown }).text)); return { ok: true, status: 200, result: { message_id: 50 } }; };
    const askChief = async () => ({ text: "chief", ops: [] }) as never;
    await handleUpdates(log, tg, [{ update_id: 1, callback_query: { id: "q", from: { id: 5550001 }, data: "ap:abcd1234:no", message: { message_id: 9, chat: { id: 5550001 } } } }], NOW);
    assert.match(sent.at(-1)!, /မပြင်ခင် ကျွန်တော် ဘယ်လို နားလည်လဲ/);
    const msg = (id: number, text: string) => ({ update_id: id, message: { from: { id: 5550001 }, chat: { id: 5550001, type: "private" }, text } });
    // the Chief is on, and the owner just types (no Reply): still the plan's change, said back first
    await handleUpdates(log, tg, [msg(2, "ပိုတိုအောင် လုပ်ပါ")], NOW, { aiAtlasPlan, askChief, understand: understandFn });
    assert.deepEqual(understood.map((u) => [u.kind, u.target, u.words]), [["plan", "abcd1234", "ပိုတိုအောင် လုပ်ပါ"]]);
    assert.equal(notes.length, 0, "nothing planned before ✅");
    const ask = readFileSync(join(data, "aia-understand.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { id: string })[0]!;
    await handleUpdates(log, tg, [{ update_id: 3, callback_query: { id: "q", from: { id: 5550001 }, data: `uc:${ask.id}:ok`, message: { message_id: 51, chat: { id: 5550001 } } } }], NOW, { aiAtlasPlan, askChief, understand: understandFn });
    assert.equal(notes.length, 1);
    assert.match(String(notes[0]), /Agreed with the owner/);
    assert.match(String(notes[0]), /၇၀ စက္ကန့်/);
    assert.match(String(notes[0]), /Owner's changes: ပိုတိုအောင်/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-103: the planner reads the company's own Facebook and TikTok numbers", () => {
  const { dir, data } = setup();
  try {
    writeFileSync(join(data, "channel-stats.json"), JSON.stringify({ version: 1, updatedAt: NOW.toISOString(), source: "company", start: "2024-01-01", days: [], followers: {}, lifetime: {}, metrics: {}, read: {}, problems: [], videos: [
      { channel: "fb-aia", id: "1", title: "AI agent", created: "2026-12-12T12:30:00Z", views: 13_736, follows: 40 },
      { channel: "tt-aia", id: "2", title: "AI on the phone", created: "2026-12-09T14:37:32Z", views: 40_447 },
      { channel: "fb-ba", id: "3", title: "Goguryeo", created: "2026-12-11T14:15:07Z", views: 50_000 },
    ] }));
    const past = statsPast(data);
    assert.deepEqual(past.map((p) => [p.platform, p.views]), [["Facebook", 13_736], ["TikTok", 40_447]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-103: 24 hours after an AI Atlas post the owner gets how it did", () => {
  const { dir, data } = setup();
  try {
    on(data);
    writeFileSync(join(data, "channel-stats.json"), JSON.stringify({ version: 1, updatedAt: NOW.toISOString(), source: "company", start: "2024-01-01", days: [], followers: {}, lifetime: {}, metrics: {}, read: {}, problems: [], videos: [
      { channel: "fb-aia", id: "1", title: "new", created: "2026-12-13T12:31:00Z", views: 9000, follows: 12 },
      { channel: "fb-aia", id: "2", title: "old", created: "2026-12-01T12:31:00Z", views: 3000 },
      { channel: "fb-aia", id: "3", title: "older", created: "2026-11-25T12:31:00Z", views: 1000 },
    ] }));
    const pkg = { id: "aia-x-facebook", requestId: "aia-x", platform: "facebook", publishAt: "2026-12-13T21:30", video: "x.mp4", caption: "AI for shops\n#AI", checks: [], createdAt: "2026-12-12T00:00:00Z", channel: "ai-atlas" };
    writeFileSync(join(data, "reviews.jsonl"), [JSON.stringify({ type: "package", ...pkg }), JSON.stringify({ type: "decision", id: pkg.id, decision: "approved", reason: "", areas: [], time: "2026-12-13T00:00:00Z" })].join("\n") + "\n");
    const due = results24hDue(data, NOW);
    assert.equal(due.length, 1);
    assert.match(due[0]!.text, /Facebook 9,000 views \(\+12 follow\)/);
    assert.match(due[0]!.text, /ထက် များ ✅/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-103: the weekly report puts the same video on Facebook and TikTok together", () => {
  const topics = videoTopics([
    { channel: "tt-aia", id: "1", title: "AI ကို ဖုန်းထဲမှာ ဘယ်လိုသုံးရမလဲ မသိသေးရင်", created: "2026-12-09T14:37:00Z", views: 50_634 },
    { channel: "fb-aia", id: "2", title: "AI ကို ဖုန်းထဲမှာ ဘယ်လိုသုံးရမလဲ မသိသေးရင်", created: "2026-12-09T13:57:00Z", views: 0 },
    { channel: "fb-aia", id: "3", title: "ဓာတ်ပုံ တစ်ပုံ ရိုက်ရုံနဲ့", created: "2026-12-12T14:08:00Z", views: 19_416, follows: 40 },
    { channel: "tt-aia", id: "4", title: "ဓာတ်ပုံ တစ်ပုံ ရိုက်ရုံနဲ့", created: "2026-12-12T14:35:00Z", views: 9871 },
  ]);
  assert.equal(topics.length, 2);
  assert.deepEqual(topics.map((t) => [t.fb, t.tt, t.views]), [[0, 50_634, 50_634], [19_416, 9871, 29_287]]);
});

test("D-103: the planner reads viewers' comments when Facebook allows it, and goes on without them when not", async () => {
  const { recentComments } = await import("../src/ai-atlas-planner.ts");
  const http = (async (url: string) => {
    if (url.includes("/111/comments")) return { ok: true, status: 200, json: async () => ({ data: [{ message: "ChatGPT နဲ့ CV ရေးနည်း လုပ်ပေးပါ" }, { message: "ok" }] }) };
    return { ok: false, status: 403, json: async () => ({ error: { code: 10 } }) };
  }) as never;
  assert.deepEqual(await recentComments(["111", "222"], "EAAb", http), ["ChatGPT နဲ့ CV ရေးနည်း လုပ်ပေးပါ"]);
});

test("D-103: a decision made the older way is made again at once", () => {
  const { dir, data } = setup();
  try {
    on(data);
    writeFileSync(join(data, "aia-autopilot-state.json"), JSON.stringify({ decision: { perWeek: 0, days: [], time: "21:30", aiAtlasCharacters: 1650, dailyCharacters: 4126, at: "2026-12-15T06:09:20.953Z", week: "2026-12-14" }, weekly: "2026-12-14" }));
    assert.equal(weekDue(data, NOW), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
