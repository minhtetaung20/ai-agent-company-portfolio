import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { startOfficeServer } from "../src/office-server.ts";
import { appendDesk, type DeskRecord } from "../src/posting-desk.ts";
import { scriptPaths } from "../src/script-page.ts";
import { renderTodayPage, todaySummary } from "../src/today.ts";

const T = "2026-11-28T04:00:00Z";
const CHANNEL = { recordType: "desk_channel", channelKey: "battle-atlas", time: T, name: "Battle Atlas", active: true, postsPerDay: 1, rules: [{ platform: "tiktok", language: "en", subtitles: "en" }] };
const post = (postId: string, date: string, title = `Video ${postId}`) => ({ recordType: "planned_post", postId, time: T, channelKey: "battle-atlas", platform: "tiktok", date, title, language: "en", subtitles: "en" });

function fetchPage(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    get(url, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
    }).on("error", reject);
  });
}

test("the day summary sorts today, late and coming posts, and the page escapes titles", () => {
  const dir = mkdtempSync(join(tmpdir(), "today-"));
  try {
    const desk = [CHANNEL, post("a", "2026-11-27"), post("b", "2026-11-28", "<b>Clip</b> & A"), post("c", "2026-11-29")] as DeskRecord[];
    const summary = todaySummary(desk, scriptPaths(join(dir, "data", "events.jsonl")), "2026-11-28");
    assert.deepEqual(summary.posts.map((p) => p.title), ["<b>Clip</b> & A"]);
    assert.deepEqual(summary.overdue.map((p) => p.date), ["2026-11-27"]);
    assert.deepEqual(summary.upcoming.map((p) => p.date), ["2026-11-29"]);
    assert.deepEqual(summary.channels, [{ name: "Battle Atlas", active: true }]);
    const page = renderTodayPage(summary);
    assert.ok(page.includes("&lt;b&gt;Clip&lt;/b&gt; &amp; A"));
    assert.match(page, /Not recorded yet/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the office serves /today and puts the day in the state document", async () => {
  const dir = mkdtempSync(join(tmpdir(), "today-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const events = join(data, "events.jsonl");
  writeFileSync(events, "");
  appendDesk(CHANNEL, join(data, "posts.jsonl"));
  appendDesk(post("x", "2026-11-28", "Clip A"), join(data, "posts.jsonl"));
  const running = await startOfficeServer({ filePath: events, now: () => new Date("2026-11-28T05:00:00Z") });
  try {
    const page = await fetchPage(`${running.origin}/today`);
    assert.equal(page.status, 200);
    assert.match(page.body, /Clip A/);
    const state = JSON.parse((await fetchPage(`${running.origin}/office-state.json`)).body) as { desk: { today: string; posts: { title: string }[] } };
    assert.equal(state.desk.today, "2026-11-28");
    assert.equal(state.desk.posts[0]?.title, "Clip A");
    assert.equal(JSON.stringify(state).includes(dir), false);
  } finally {
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
