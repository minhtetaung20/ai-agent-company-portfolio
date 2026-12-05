import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { addLesson, learnFromChecks, lessonsPrompt, readLessons, setLessonActive } from "../src/lessons.ts";
import { createPackage, decide, nextSlot, reviewDeadlines, reviewSummary, reviewViews } from "../src/review.ts";
import { loadRules, releaseGate } from "../src/rules.ts";
import { scriptPrompt, type ScriptRequest } from "../src/script-desk.ts";
import { startOfficeServer } from "../src/office-server.ts";

const NOW = new Date("2026-12-04T03:00:00Z"); // 12:00 in Japan
const REQUEST: ScriptRequest = { requestId: "ba-test-009", channelKey: "battle-atlas", topic: "Salsu", facts: "Use Samguk Sagi.", targetSeconds: 70, maxUsd: "0.10", approvedBy: "owner", test: true };

function setup(): { dir: string; data: string; events: string } {
  const dir = mkdtempSync(join(tmpdir(), "review-"));
  const data = join(dir, "company", "data");
  mkdirSync(join(data, "script-requests"), { recursive: true });
  const events = join(data, "events.jsonl");
  writeFileSync(events, "");
  writeFileSync(join(data, "script-requests", "ba-test-009.json"), JSON.stringify(REQUEST));
  const drafts = join(dir, "content", "battle-atlas", "drafts");
  mkdirSync(drafts, { recursive: true });
  writeFileSync(join(drafts, "ba-test-009.mp4"), Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(200, 7)]));
  writeFileSync(join(drafts, "ba-test-009.my.mp4"), Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(200, 7)]));
  const studio = join(dir, "content", "battle-atlas", "studio");
  mkdirSync(studio, { recursive: true });
  writeFileSync(join(studio, "ba-test-009.json"), JSON.stringify({ requestId: "ba-test-009", topic: "Salsu", mode: "mock", provider: "mock", createdAt: "", targetSeconds: 70, totalSeconds: 72, shots: [], counts: { map: 0, image: 0, clip: 0 }, checks: ["Storyboard OK."], creditsUsed: 0 }));
  return { dir, data, events };
}

test("lessons: added once, counted again, turned off, and given only to the agents they concern", () => {
  const { dir, data } = setup();
  try {
    const a = addLesson(data, { source: "owner", area: "subtitles", text: "Subtitles  cover the general's face", from: "x" }, NOW);
    const b = addLesson(data, { source: "owner", area: "subtitles", text: "subtitles cover the general's face", from: "y" }, NOW);
    assert.equal(a.id, b.id);
    assert.equal(readLessons(data)[0]?.seen, 2);
    assert.match(lessonsPrompt(data, "translator"), /cover the general's face/);
    assert.equal(lessonsPrompt(data, "historian"), "");
    learnFromChecks(data, ["Too long: 230 words, about 96 s against a 70 s target.", "Length OK"], "ba-1", NOW);
    assert.match(lessonsPrompt(data, "scriptwriter"), /inside the word limit/);
    assert.ok(setLessonActive(data, a.id, false, NOW));
    assert.equal(lessonsPrompt(data, "translator"), "");
    assert.throws(() => addLesson(data, { source: "owner", area: "weather", text: "abc", from: "x" }), /unknown area/);
    const prompt = scriptPrompt(REQUEST, "scriptwriter", new Map(), lessonsPrompt(data, "scriptwriter"));
    assert.match(prompt, /Lessons from earlier work/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rules: the quality gate blocks short TikToks and YouTube links in TikTok captions", () => {
  const rules = loadRules();
  assert.equal(rules.operationalHandover, false);
  assert.equal(releaseGate(rules, "tiktok", 72, "Salsu, 612.").ok, true);
  assert.match(releaseGate(rules, "tiktok", 60, "").problems.join(), /more than 60 s/);
  assert.match(releaseGate(rules, "tiktok", 72, "Full story on YouTube.com").problems.join(), /youtube\.com/);
  assert.match(releaseGate(rules, "facebook", 90, "Subscribe!").problems.join(), /subscribe/);
  assert.match(releaseGate(rules, "facebook", 90, "about the election").notes.join(), /owner must decide/);
  // v1.1 (owner, 2026-12-03): YouTube long 8:00 to 15:00, a warning above 12:00
  assert.equal(rules.version, "1.1");
  assert.equal(releaseGate(rules, "youtube", 600, "").ok, true);
  assert.deepEqual([releaseGate(rules, "youtube", 790, "").ok, /longer than the 12:00 target/.test(releaseGate(rules, "youtube", 790, "").notes.join())], [true, true]);
  assert.match(releaseGate(rules, "youtube", 470, "").problems.join(), /no mid-roll ads/);
  assert.match(releaseGate(rules, "youtube", 905, "").problems.join(), /At most 900 s/);
});

test("review: a day ahead, approve, and reject with a reason that becomes a lesson and a fix request", () => {
  const { dir, data } = setup();
  try {
    assert.throws(() => createPackage(data, { requestId: "ba-none", platform: "tiktok", publishAt: "2026-12-06T21:30", caption: "" }, NOW), /draft video first/);
    assert.throws(() => createPackage(data, { requestId: "ba-test-009", platform: "myspace", publishAt: "2026-12-06T21:30", caption: "" }, NOW), /platform/);
    assert.throws(() => createPackage(data, { requestId: "ba-test-009", platform: "tiktok", publishAt: "2026-12-01T21:30", caption: "" }, NOW), /future/);
    const early = createPackage(data, { requestId: "ba-test-009", platform: "tiktok", publishAt: "2026-12-06T21:30", caption: "Salsu" }, NOW);
    assert.equal(early.dueAt, "2026-12-05T22:00");
    assert.equal(early.late, false);
    assert.throws(() => createPackage(data, { requestId: "ba-test-009", platform: "tiktok", publishAt: "2026-12-07T21:30", caption: "" }, NOW), /already waiting/);
    const late = createPackage(data, { requestId: "ba-test-009", platform: "facebook", publishAt: "2026-12-04T21:30", caption: "" }, NOW);
    assert.equal(late.late, true);
    // a 06:00 post is still reviewed the evening before, not at dawn
    assert.equal(reviewDeadlines("2026-12-07T06:00").dueBy, "2026-12-06T22:00");
    assert.equal(nextSlot(new Date("2026-12-04T08:00:00Z"), 9), "2026-12-05T09:00");
    assert.equal(nextSlot(new Date("2026-12-04T10:00:00Z"), 9), "2026-12-06T09:00");
    assert.equal(reviewSummary(data, NOW).waiting, 2);
    assert.throws(() => decide(data, early.id, "rejected", "", [], NOW), /write why/);
    const rejected = decide(data, early.id, "rejected", "The map labels are too small to read on a phone", ["visuals", "script", "bogus"], NOW);
    assert.equal(rejected.view.status, "rejected");
    assert.equal(rejected.revision, "ba-test-009-r1");
    const revision = JSON.parse(readFileSync(join(data, "script-requests", "ba-test-009-r1.json"), "utf8"));
    assert.match(revision.facts, /Use Samguk Sagi\.\nOwner feedback on the last version \(fix this\): The map labels are too small/);
    assert.match(lessonsPrompt(data, "shot_planner"), /too small to read on a phone/);
    assert.throws(() => decide(data, early.id, "approved", "", [], NOW), /already decided/);
    assert.equal(decide(data, late.id, "approved", "", [], NOW).view.status, "approved");
    // a rejection only about pictures or voice makes no paid script revision
    const third = createPackage(data, { requestId: "ba-test-009", platform: "youtube_shorts", publishAt: "2026-12-07T21:30", caption: "" }, NOW);
    assert.equal(decide(data, third.id, "rejected", "Very AI", ["visuals", "voice"], NOW).revision, undefined);
    assert.ok(!existsSync(join(data, "script-requests", "ba-test-009-r2.json")));
    assert.deepEqual(reviewViews(data, NOW).map((v) => v.status), ["approved", "rejected", "rejected"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function call(url: string, method: string, body?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; location?: string; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers: { ...headers, ...(body ? { "content-length": String(Buffer.byteLength(body)) } : {}) } }, (res) => {
      let text = "";
      res.setEncoding("latin1");
      res.on("data", (c: string) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers, ...(typeof res.headers.location === "string" ? { location: res.headers.location } : {}) }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

test("the Review and Lessons pages: send, watch (with seeking), reject with reason, turn a lesson off", async () => {
  const { dir, data, events } = setup();
  try {
    const running = await startOfficeServer({ filePath: events });
    try {
      const form = { origin: running.origin, "content-type": "application/x-www-form-urlencoded" };
      const token = async (path: string) => /name="csrfToken" value="([^"]+)"/.exec((await call(`${running.origin}${path}`, "GET")).body)?.[1] ?? "";
      const future = new Date(Date.now() + 3 * 86400 * 1000 + 9 * 3600 * 1000).toISOString().slice(0, 16);
      const blocked = await call(`${running.origin}/review/new`, "POST", `csrfToken=${await token("/review")}&requestId=ba-test-009&platform=youtube&publishAt=${future}&caption=x`, form);
      assert.equal(blocked.status, 400);
      assert.match(blocked.body, /Blocked by the quality check/);
      const sent = await call(`${running.origin}/review/new`, "POST", `csrfToken=${await token("/review")}&requestId=ba-test-009&platform=tiktok&publishAt=${future}&caption=Salsu`, form);
      assert.equal(sent.location, "/review?done=sent");
      const page = await call(`${running.origin}/review`, "GET");
      const id = /\/review\/([a-z0-9-]+)\/video/.exec(page.body)?.[1];
      assert.equal(id, "ba-test-009-tiktok-1");
      const whole = await call(`${running.origin}/review/${id}/video`, "GET");
      assert.equal(whole.status, 200);
      assert.equal(whole.headers["content-type"], "video/mp4");
      const part = await call(`${running.origin}/review/${id}/video`, "GET", undefined, { range: "bytes=4-11" });
      assert.equal(part.status, 206);
      assert.equal(part.body, "ftypisom");
      assert.equal((await call(`${running.origin}/review/${id}`, "POST", `csrfToken=${await token("/review")}&decision=approve`, { ...form, origin: "http://evil.example" })).status, 403);
      const rejected = await call(`${running.origin}/review/${id}`, "POST", `csrfToken=${await token("/review")}&decision=reject&reason=${encodeURIComponent("စာတန်းက မျက်နှာကို ဖုံးနေတယ်")}&areas=subtitles`, form);
      assert.equal(rejected.location, "/review?done=rejected");
      assert.ok(existsSync(join(data, "script-requests", "ba-test-009-r1.json")));
      const lessons = await call(`${running.origin}/lessons`, "GET");
      const lessonId = /action="\/lessons\/([a-f0-9]{12})"/.exec(lessons.body)?.[1];
      assert.ok(lessonId);
      await call(`${running.origin}/lessons/${lessonId}`, "POST", `csrfToken=${await token("/lessons")}&active=0`, form);
      assert.equal(readLessons(data)[0]?.active, false);
    } finally {
      await running.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("withdraw: waiting reviews of a video and its clips are taken back; decided ones stay", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createPackage, decide, reviewViews, withdrawWaiting } = await import("../src/review.ts");
  const dir = mkdtempSync(join(tmpdir(), "withdraw-"));
  try {
    const data = join(dir, "company", "data");
    const drafts = join(dir, "content", "battle-atlas", "drafts");
    mkdirSync(data, { recursive: true });
    mkdirSync(drafts, { recursive: true });
    for (const f of ["ba-l.mp4", "ba-l-c1.mp4", "ba-o.mp4"]) writeFileSync(join(drafts, f), "x");
    const now = new Date("2026-12-05T06:00:00Z");
    const a = createPackage(data, { requestId: "ba-l", platform: "youtube", publishAt: "2026-12-06T23:00", caption: "a" }, now);
    createPackage(data, { requestId: "ba-l-c1", platform: "tiktok", publishAt: "2026-12-07T09:00", caption: "b" }, now);
    const o = createPackage(data, { requestId: "ba-o", platform: "tiktok", publishAt: "2026-12-08T09:00", caption: "c" }, now);
    decide(data, o.id, "approved", "", [], now);
    assert.deepEqual(withdrawWaiting(data, "ba-l", "faulty storyboard", now).sort(), [a.id, "ba-l-c1-tiktok-1"].sort());
    assert.deepEqual(reviewViews(data, now).map((v) => v.id), [o.id]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
