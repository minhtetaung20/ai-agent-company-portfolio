import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { startOfficeServer } from "../src/office-server.ts";
import {
  DeskError,
  appendDesk,
  overduePosts,
  ownerToday,
  performance,
  postsForDay,
  postViews,
  rankedPerformance,
  readDesk,
  renderPostingDesk,
  type DeskRecord,
} from "../src/posting-desk.ts";
import { runDeskCli } from "../src/posts-cli.ts";

const T = "2026-11-28T04:00:00Z";

const CHANNEL = {
  recordType: "desk_channel",
  channelKey: "battle-atlas",
  time: T,
  name: "Battle Atlas",
  active: true,
  postsPerDay: 1,
  rules: [
    { platform: "tiktok", language: "en", subtitles: "en" },
    { platform: "facebook", language: "my", subtitles: "my" },
  ],
};

function post(postId: string, platform: string, day: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const burmese = platform === "facebook";
  return {
    recordType: "planned_post",
    postId,
    time: T,
    channelKey: "battle-atlas",
    platform,
    date: day,
    title: `Video ${postId}`,
    language: burmese ? "my" : "en",
    subtitles: burmese ? "my" : "en",
    ...extra,
  };
}

function tempDesk(): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "desk-"));
  return { dir, file: join(dir, "posts.jsonl") };
}

test("a planned post needs a known channel and a post id is planned once", () => {
  const { dir, file } = tempDesk();
  try {
    assert.throws(() => appendDesk(post("a", "tiktok", "2026-11-28"), file), /unknown channel battle-atlas/);
    appendDesk(CHANNEL, file);
    appendDesk(post("a", "tiktok", "2026-11-28"), file);
    assert.throws(() => appendDesk(post("a", "facebook", "2026-11-28"), file), /already planned/);
    assert.throws(() => appendDesk({ recordType: "post_status", postId: "zz", time: T, state: "posted" }, file), /unknown post zz/);
    assert.equal(readDesk(file).length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("records are checked field by field", () => {
  const { dir, file } = tempDesk();
  try {
    appendDesk(CHANNEL, file);
    assert.throws(() => appendDesk(post("b", "instagram", "2026-11-28"), file), DeskError);
    assert.throws(() => appendDesk(post("b", "tiktok", "2026-02-30"), file), /not a real date/);
    assert.throws(() => appendDesk(post("b", "tiktok", "2026-11-28", { extra: 1 }), file), /not a known field/);
    assert.throws(() => appendDesk(post("b", "tiktok", "2026-11-28", { title: " padded" }), file), /trimmed/);
    assert.throws(() => appendDesk({ ...CHANNEL, rules: [CHANNEL.rules[0], CHANNEL.rules[0]] }, file), /repeat a platform/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("platform rules catch a Facebook post without Burmese voice and a TikTok video that is too short", () => {
  const records: DeskRecord[] = [
    { ...(CHANNEL as DeskRecord & { recordType: "desk_channel" }), rules: [
      { platform: "tiktok", language: "en", subtitles: "en", minSecondsExclusive: 60 },
      { platform: "facebook", language: "my", subtitles: "my" },
    ] },
    post("fb", "facebook", "2026-11-28", { language: "en", subtitles: "my" }) as DeskRecord,
    post("tt", "tiktok", "2026-11-28", { durationSeconds: 45 }) as DeskRecord,
    post("ok", "tiktok", "2026-11-28", { durationSeconds: 62.5 }) as DeskRecord,
  ];
  const byId = new Map(postViews(records).map((view) => [view.post.postId, view.problems]));
  assert.deepEqual(byId.get("fb"), ["needs Burmese voice, planned English"]);
  assert.deepEqual(byId.get("tt"), ["must be longer than 60 seconds, is 45"]);
  assert.deepEqual(byId.get("ok"), []);
});

test("the latest status counts, and past posts not marked posted show as not recorded", () => {
  const records = [
    CHANNEL,
    post("d1", "tiktok", "2026-11-27"),
    post("d2", "tiktok", "2026-11-28"),
    post("d3", "facebook", "2026-11-27"),
    { recordType: "post_status", postId: "d3", time: T, state: "ready" },
    { recordType: "post_status", postId: "d3", time: T, state: "posted", note: "evening" },
  ] as DeskRecord[];
  const views = new Map(postViews(records).map((view) => [view.post.postId, view]));
  assert.equal(views.get("d3")?.state, "posted");
  assert.equal(views.get("d3")?.note, "evening");
  assert.deepEqual(overduePosts(records, "2026-11-28").map((view) => view.post.postId), ["d1"]);
  assert.deepEqual(postsForDay(records, "2026-11-28").map((view) => view.post.postId), ["d2"]);
  const paused = [{ ...CHANNEL, active: false }, ...records.slice(1)] as DeskRecord[];
  assert.deepEqual(postsForDay([...records, paused[0]!], "2026-11-28"), []);
});

test("performance reads hold and hook from the numbers", () => {
  const records = [
    CHANNEL,
    post("hook", "tiktok", "2026-11-27", { durationSeconds: 62.54 }),
    post("good", "tiktok", "2026-11-26", { durationSeconds: 61 }),
    { recordType: "post_metrics", postId: "hook", time: T, views: 85, likes: 1, comments: 0, shares: 1, saves: 0, averageWatchSeconds: 4.6, fullWatchPercent: 3.09, newFollowers: 0 },
    { recordType: "post_metrics", postId: "good", time: T, views: 400, likes: 30, comments: 2, shares: 5, saves: 3, averageWatchSeconds: 35, fullWatchPercent: 30, newFollowers: 4 },
  ] as DeskRecord[];
  const ranked = rankedPerformance(records);
  assert.deepEqual(ranked.map((item) => item.view.post.postId), ["good", "hook"]);
  const hook = ranked[1]!;
  assert.ok(Math.abs((hook.watchedShare ?? 0) - 4.6 / 62.54) < 1e-9);
  assert.match(hook.verdict, /Hook problem/);
  const middle = performance({ ...hook.view, metrics: { ...hook.view.metrics!, averageWatchSeconds: 9 } });
  assert.match(middle?.verdict ?? "", /Weak hold/);
  const quick = performance({ ...hook.view, post: { ...hook.view.post, durationSeconds: 10 }, metrics: { ...hook.view.metrics!, averageWatchSeconds: 1.5 } });
  assert.match(quick?.verdict ?? "", /Hook problem/);
  assert.match(ranked[0]!.verdict, /Strong hold/);
});

test("the page escapes titles and shows today, overdue and numbers", () => {
  const records = [
    CHANNEL,
    post("x", "tiktok", "2026-11-28", { title: `Siege <b>"Ansi"</b> & more` }),
    post("old", "tiktok", "2026-11-20"),
  ] as DeskRecord[];
  const page = renderPostingDesk(records, "2026-11-28");
  assert.ok(page.includes("Siege &lt;b&gt;&quot;Ansi&quot;&lt;/b&gt; &amp; more"));
  assert.ok(!page.includes("<b>\"Ansi\""));
  assert.match(page, /Not recorded yet/);
  assert.match(page, /No numbers yet/);
  assert.ok(!/<script/i.test(page));
});

test("owner's today follows Japan time", () => {
  assert.equal(ownerToday(new Date("2026-11-28T14:59:00Z")), "2026-11-28");
  assert.equal(ownerToday(new Date("2026-11-28T15:01:00Z")), "2026-11-29");
});

test("the CLI adds a batch only when every record is valid", () => {
  const { dir, file } = tempDesk();
  try {
    const good = join(dir, "good.json");
    writeFileSync(good, JSON.stringify([CHANNEL, post("p1", "tiktok", "2026-11-28")]));
    assert.equal(runDeskCli(["--desk", file, "add", good]).exitCode, 0);
    const bad = join(dir, "bad.json");
    writeFileSync(bad, JSON.stringify([post("p2", "tiktok", "2026-11-29"), post("p2", "tiktok", "2026-11-30")]));
    const result = runDeskCli(["--desk", file, "add", bad]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /already planned/);
    assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 2);
    const today = runDeskCli(["--desk", file, "today", "2026-11-28"]);
    assert.match(today.stdout, /\[planned\] Battle Atlas · tiktok · Video p1/);
    assert.equal(runDeskCli(["--desk", file, "report"]).stdout, "no numbers yet\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the office serves the posting desk read only at /posts", async () => {
  const { dir, file } = tempDesk();
  const events = join(dir, "events.jsonl");
  writeFileSync(events, "");
  appendDesk(CHANNEL, file);
  appendDesk(post("srv", "tiktok", "2026-11-28", { title: "Clip A" }), file);
  const running = await startOfficeServer({ filePath: events, now: () => new Date("2026-11-28T05:00:00Z") });
  try {
    const body = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      get(`${running.origin}/posts`, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => { text += chunk; });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
      }).on("error", reject);
    });
    assert.equal(body.status, 200);
    assert.match(body.body, /Posting Desk/);
    assert.match(body.body, /Clip A/);
  } finally {
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
