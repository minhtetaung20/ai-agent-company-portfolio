import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { isTestJob, markVoiced, testJob, testVoiceItems, jobState, jobs, newJobs, remakeNote, remakesDue, renderData, retryJob, saveStudioVideo, studioPage, studioRows, remakeTarget, videoCheck, voiceJob, type BinaryHttp } from "../src/aia-studio.ts";
import { readyIntake } from "../src/ai-atlas.ts";
import { decide, reviewViews } from "../src/review.ts";

// D-085: an approved AI Atlas plan becomes a video made by the company itself.

const NOW = new Date("2026-12-07T14:00:00Z"); // 23:00 Japan time, after the studio started

function setup(): { dir: string; data: string } {
  const dir = mkdtempSync(join(tmpdir(), "studio-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "events.jsonl"), "");
  const plans = join(dir, "content", "ai-atlas", "plans");
  mkdirSync(plans, { recursive: true });
  const plan = { topic: "Ask AI to plan your week", why: "w", hook: "h", lengthSeconds: 75, script: [{ line: "AI က အချိန်ဇယား ဆွဲပေးနိုင်တယ်။", screen: "အချိန်ဇယား" }, { line: "ဒီလို မေးကြည့်ပါ။", screen: "ဒီလို မေး" }], style: "s", facebookCaption: "Caption ✨ #AIAtlasMyanmar", tiktokCaption: "t" };
  writeFileSync(join(plans, "2026-12-07-ask-ai.json"), JSON.stringify(plan));
  writeFileSync(join(plans, "2026-12-07-ask-ai.md"), "# plan");
  const rows = [
    { type: "plan", key: "aaaa1111", file: "content/ai-atlas/plans/2026-12-07-old.md", topic: "Old one", micros: 1, time: "2026-12-07T08:00:00Z" },
    { type: "decision", key: "aaaa1111", decision: "approved", time: "2026-12-07T09:13:00Z" },
    { type: "plan", key: "bbbb2222", file: "content/ai-atlas/plans/2026-12-07-ask-ai.md", topic: "Ask AI to plan your week", micros: 1, time: "2026-12-07T13:50:00Z" },
    { type: "decision", key: "bbbb2222", decision: "approved", time: "2026-12-07T13:55:00Z" },
  ];
  writeFileSync(join(data, "ai-atlas-plans.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  writeFileSync(join(data, "voice-settings.json"), JSON.stringify({ voiceId: "YanVoice1234", voiceName: "Yan", modelId: "eleven_v3", dailyCharacters: 6000 }));
  return { dir, data };
}

const settings = { voiceId: "YanVoice1234", voiceName: "Yan", modelId: "eleven_v3", dailyCharacters: 6000 };
function fakeEleven(calls: { url: string; body: string; key: string }[], status = 200): BinaryHttp {
  return async (url, init) => {
    calls.push({ url, body: String(init.body), key: init.headers?.["xi-api-key"] ?? "" });
    return { ok: status === 200, status, arrayBuffer: async () => new Uint8Array(4000).fill(7).buffer, text: async () => "quota exceeded" };
  };
}

test("only plans approved after the studio started become jobs, once", () => {
  const { dir, data } = setup();
  try {
    const made = newJobs(data, NOW);
    assert.equal(made.length, 1);
    assert.match(made[0]!, /^261207-ask-ai-to-plan-your-we-bbbb$/);
    assert.ok(`aia-${made[0]}`.length <= 44, "the intake keeps the id whole");
    assert.deepEqual(newJobs(data, NOW), []);
    assert.equal(jobState(studioRows(data), made[0]!, NOW), "voice");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the voice is made line by line with the owner's voice and model; the key only goes in the header", async () => {
  const { dir, data } = setup();
  try {
    const [id] = newJobs(data, NOW);
    const calls: { url: string; body: string; key: string }[] = [];
    const r = await voiceJob(data, id!, { apiKey: "k".repeat(30), settings, http: fakeEleven(calls), now: NOW });
    assert.equal(r.ok, true);
    assert.equal(calls.length, 2);
    assert.match(calls[0]!.url, /^https:\/\/api\.elevenlabs\.io\/v1\/text-to-speech\/YanVoice1234\?output_format=mp3_44100_128$/);
    assert.ok(!calls[0]!.url.includes("kkkk"));
    assert.equal(calls[0]!.key, "k".repeat(30));
    assert.deepEqual(JSON.parse(calls[0]!.body), { text: "AI က အချိန်ဇယား ဆွဲပေးနိုင်တယ်။", model_id: "eleven_v3", next_text: "ဒီလို မေးကြည့်ပါ။" });
    assert.equal(jobState(studioRows(data), id!, NOW), "render");
    const page = studioPage(renderData(data, id!, "tok")!);
    assert.match(page, /aia-render\.js/);
    assert.match(page, /"voice":\["line-01\.mp3","line-02\.mp3"\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the daily character limit waits for tomorrow; a refused key stops the job until a retry", async () => {
  const { dir, data } = setup();
  try {
    const [id] = newJobs(data, NOW);
    const calls: { url: string; body: string; key: string }[] = [];
    assert.deepEqual(await voiceJob(data, id!, { apiKey: "k".repeat(30), settings: { ...settings, dailyCharacters: 20 }, http: fakeEleven(calls), now: NOW }), { ok: false, reason: "wait" });
    assert.equal(calls.length, 0);
    const r = await voiceJob(data, id!, { apiKey: "k".repeat(30), settings, http: fakeEleven(calls, 401), now: NOW });
    assert.equal(r.ok, false);
    assert.equal(jobState(studioRows(data), id!, NOW), "failed");
    assert.equal(retryJob(data, undefined, NOW), id);
    assert.equal(jobState(studioRows(data), id!, NOW), "voice");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// a small but real-looking MP4 (header with size and length) for the company's own check (D-093)
function fakeMp4(seconds: number, w = 1080, h = 1920): Buffer {
  const box = (type: string, ...parts: Buffer[]): Buffer => {
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(Math.round(seconds * 1000), 16);
  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE(w * 65536, 76);
  tkhd.writeUInt32BE(h * 65536, 80);
  return Buffer.concat([box("ftyp", Buffer.from("isom\0\0\0\0isomavc1", "latin1")), box("moov", box("mvhd", mvhd), box("trak", box("tkhd", tkhd))), box("mdat", Buffer.alloc(20_000))]);
}

test("the finished video lands in the ready folder with its caption and becomes Facebook + TikTok review cards", async () => {
  const { dir, data } = setup();
  try {
    const [id] = newJobs(data, NOW);
    await voiceJob(data, id!, { apiKey: "k".repeat(30), settings, http: fakeEleven([]), now: NOW });
    assert.throws(() => saveStudioVideo(data, id!, Buffer.from("not a video"), 70, NOW));
    const file = saveStudioVideo(data, id!, fakeMp4(82.4), 82.4, NOW);
    assert.ok(existsSync(file));
    assert.match(readFileSync(file.replace(/\.mp4$/, ".txt"), "utf8"), /^Platform: facebook, tiktok\nPost: 2026-12-10 21:30\nChecks: Company checked: 82 s, 1080x1920, 0 MB \| script checked for length and repeated lines before the voice was made\n\nCaption ✨ #AIAtlasMyanmar/, "the content plan's next free day (Thu 21:30)");
    assert.equal(jobState(studioRows(data), id!, NOW), "done");
    // the studio's own file (with its Checks line) goes to the cards at once, no 2-minute rest (D-093)
    const later = new Date(Math.max(NOW.getTime(), Date.now()) + 10_000);
    const cards = readyIntake(data, "ai-atlas", later);
    assert.equal(cards.length, 2);
    const views = reviewViews(data, later);
    assert.deepEqual(views[0]!.checks, ["Company checked: 82 s, 1080x1920, 0 MB", "script checked for length and repeated lines before the voice was made"], "the company's checks on the card");
    assert.deepEqual(views.map((v) => v.requestId), [`aia-${id}`, `aia-${id}`]);
    // the owner rejects with words: one revised plan is asked for, with the words and the old plan
    decide(data, views[0]!.id, "rejected", "Line 2 is too slow", ["voice"], later);
    decide(data, views[1]!.id, "rejected", "Line 2 is too slow", ["voice"], later);
    const due = remakesDue(data, later);
    assert.equal(due.length, 1);
    const note = remakeNote(data, due[0]!);
    assert.match(note, /Line 2 is too slow/);
    assert.match(note, /Ask AI to plan your week/);
    assert.equal(jobs(data).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a free test run uses the newest plan, keeps no credits and never reaches the ready folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-test-"));
  try {
    const data = join(dir, "company", "data");
    mkdirSync(data, { recursive: true });
    const plans = join(dir, "content", "ai-atlas", "plans");
    mkdirSync(plans, { recursive: true });
    writeFileSync(join(plans, "p.json"), JSON.stringify({ topic: "T", why: "", hook: "", lengthSeconds: 70, script: [{ line: "က".repeat(120), screen: "x" }], style: "", facebookCaption: "c", tiktokCaption: "c" }));
    writeFileSync(join(data, "ai-atlas-plans.jsonl"), `${JSON.stringify({ type: "plan", key: "cccc3333", file: "content/ai-atlas/plans/p.md", topic: "T", micros: 1, time: NOW.toISOString() })}\n`);
    const id = testJob(data, NOW)!;
    assert.match(id, /^test-/);
    assert.equal(isTestJob(data, id), true);
    const items = testVoiceItems(data, id);
    assert.equal(items.length, 1);
    assert.equal(items[0]!.text, "Test line 1 of 1.");
    assert.match(items[0]!.file, /line-01\.wav$/);
    writeFileSync(items[0]!.file, "RIFF");
    markVoiced(data, id, 1, 0, NOW);
    assert.equal(jobState(studioRows(data), id, NOW), "render");
    const file = saveStudioVideo(data, id, fakeMp4(49), 49, NOW);
    assert.match(file, /work[\\/]test-[^\\/]+[\\/]TEST\.mp4$/);
    assert.equal(existsSync(join(dir, "content", "ai-atlas", "ready")), false);
    assert.equal(newJobs(data, NOW).length, 0, "an unapproved plan is not a real job");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-093: a video that fails the company's own check is held, the owner is told, no review card", async () => {
  const { dir, data } = setup();
  try {
    const [id] = newJobs(data, NOW);
    await voiceJob(data, id!, { apiKey: "k".repeat(30), settings, http: fakeEleven([]), now: NOW });
    const held = saveStudioVideo(data, id!, fakeMp4(148.6), 148.6, NOW);
    assert.match(held, /HELD\.mp4$/);
    assert.equal(existsSync(join(dir, "content", "ai-atlas", "ready", `${id}.mp4`)), false);
    assert.equal(jobState(studioRows(data), id!, NOW), "done", "not made again by itself");
    assert.match(readFileSync(join(data, "notify.jsonl"), "utf8"), /company စစ်တော့ မအောင်[\s\S]*149 စက္ကန့် ရှည်နေတယ်/);
    // "make it again" in words: the held video is the one meant, with the check's reasons as feedback
    const target = remakeTarget(data, undefined, NOW)!;
    assert.equal(target.requestId, `aia-${id}`);
    assert.match(target.feedback, /149 စက္ကန့် ရှည်နေတယ်/);
    assert.equal(remakeTarget(data, `aia-${id}-facebook-1`, NOW)?.requestId, `aia-${id}`, "a review id names it too");
    assert.deepEqual(videoCheck(fakeMp4(84, 1920, 1080)).problems, ["အရွယ် 1920×1080 (1080×1920 ဖြစ်ရမယ်)"]);
    assert.deepEqual(videoCheck(fakeMp4(60)).problems, ["60 စက္ကန့်ပဲ ရှိတယ် (အနည်းဆုံး ၇၅)"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
