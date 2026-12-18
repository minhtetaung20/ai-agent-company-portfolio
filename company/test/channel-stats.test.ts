import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { pushStats, readChannelStats, readStats, statsDue, statsLine, statsStep, tiktokDays } from "../src/channel-stats.ts";
import { credentialsFromEnv, type HttpFetch, type PublishCredentials } from "../src/publish.ts";
import { resetTikTokCache } from "../src/tiktok.ts";

// D-097: the company reads its own channel numbers once a day and sends the numbers file to GitHub.

const NOW = new Date("2026-12-13T21:00:00Z"); // 06:00 Japan time on 12-14
type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

function setup(): { dir: string; data: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "stats-"));
  const data = join(dir, "data");
  mkdirSync(data, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(data, "publish-settings.json"), JSON.stringify({ facebook: { enabled: false, pageId: "1366246839915900", aiAtlasPageId: "1535992149588589" } }));
  return { dir, data, log };
}
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });

type Options = { mediaView?: "ok" | "unknown" | "no-permission"; github?: { content?: string; status?: number }; handle?: string };
function fake(calls: Call[], o: Options = {}): HttpFetch {
  return async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers ?? {}, ...(typeof init.body === "string" ? { body: init.body } : {}) });
    const u = new URL(url);
    if (u.host === "graph.facebook.com") {
      const metric = u.searchParams.get("metric") ?? "";
      if (u.pathname.endsWith("/insights")) {
        if (metric === "page_media_view" && o.mediaView === "unknown") return res(400, { error: { code: 100, message: "(#100) The value must be a valid insights metric" } });
        if (o.mediaView === "no-permission") return res(403, { error: { code: 10, message: "(#10) This endpoint requires the 'read_insights' permission" } });
        const base = metric === "page_daily_follows_unique" ? 7 : metric === "page_daily_unfollows_unique" ? 1 : 1000;
        return res(200, { data: [{ name: metric, period: "day", values: [{ value: base, end_time: "2026-12-12T08:00:00+0000" }, { value: base * 2, end_time: "2026-12-13T08:00:00+0000" }] }] });
      }
      if (u.pathname.endsWith("/video_reels")) return res(200, { data: [{ id: "111", description: "Ansi part 1", created_time: "2026-12-02T13:24:16+0000", permalink_url: "/reel/111" }, { id: "222", description: "old", created_time: "2026-10-01T00:00:00+0000" }] });
      if (u.pathname.endsWith("/video_insights")) return res(200, { data: [{ name: "fb_reels_total_plays", values: [{ value: 44293 }] }, { name: "post_video_followers", values: [{ value: 384 }] }, { name: "post_video_avg_time_watched", values: [{ value: 25400 }] }] });
      if (u.searchParams.get("fields")?.includes("followers_count")) return res(200, { followers_count: 1090 });
    }
    if (u.host === "oauth2.googleapis.com") return res(200, { access_token: "ya29.fake" });
    if (u.host === "www.googleapis.com" && u.pathname.endsWith("/channels")) return res(200, { items: [{ statistics: { subscriberCount: "109", viewCount: "5120" } }] });
    if (u.host === "www.googleapis.com" && u.pathname.endsWith("/videos")) return res(200, { items: [{ id: "abcdefghijk", snippet: { title: "Ansi long", publishedAt: "2026-12-04T10:00:00Z" } }] });
    if (u.host === "youtubeanalytics.googleapis.com") {
      if (u.searchParams.get("dimensions") === "day") return res(200, { columnHeaders: [{ name: "day" }, { name: "views" }, { name: "subscribersGained" }, { name: "subscribersLost" }], rows: [["2026-12-11", 120, 3, 0], ["2026-12-12", 80, 1, 1]] });
      return res(200, { columnHeaders: [{ name: "video" }, { name: "views" }, { name: "subscribersGained" }, { name: "averageViewDuration" }], rows: [["abcdefghijk", 1654, 20, 230]] });
    }
    if (u.host === "open.tiktokapis.com") {
      if (u.pathname.endsWith("/oauth/token/")) return res(200, { access_token: "act.fake", expires_in: 86400, refresh_token: "rft.same" });
      if (u.pathname.endsWith("/user/info/")) return res(200, { data: { user: { follower_count: 242 } }, error: { code: "ok" } });
      if (u.pathname.endsWith("/video/list/")) return res(200, { data: { videos: [{ id: "7001", title: "Ansi 1", create_time: 1764700000, view_count: 15000, share_url: `https://www.tiktok.com/@${o.handle ?? "battleatlas.official"}/video/7001` }], has_more: false }, error: { code: "ok" } });
    }
    if (u.host === "api.github.com") {
      if (init.method === "GET") return o.github?.content !== undefined ? res(200, { sha: "abc123", content: Buffer.from(o.github.content).toString("base64") }) : res(o.github?.status ?? 404, { message: "Not Found" });
      return res(201, { content: { sha: "new" } });
    }
    return res(404, {});
  };
}
const CREDS: PublishCredentials = { facebook: { pageToken: "EAApage1" }, facebookAiAtlas: { pageToken: "EAApage2" }, youtube: { clientId: "c", clientSecret: "s", refreshToken: "r-en" }, youtubeMy: { clientId: "c", clientSecret: "s", refreshToken: "r-my" } };

test("Facebook Views, follows, reels; YouTube daily and subscribers; Facebook's day is the day before end_time", async () => {
  const { dir, data } = setup();
  try {
    writeFileSync(join(data, "stats-settings.json"), JSON.stringify({ start: "2026-11-01" }));
    const calls: Call[] = [];
    const { file, ok, problems } = await readChannelStats(data, CREDS, fake(calls), NOW);
    assert.deepEqual(ok, ["fb-ba", "fb-aia", "yt-mm", "yt-en"]);
    assert.deepEqual(problems.map((p) => [p.channel, p.setup]), [["tt-ba", true], ["tt-aia", true]]);
    const ba = file.days.filter((d) => d.channel === "fb-ba");
    assert.deepEqual(ba.map((d) => [d.date, d.views, d.follows, d.unfollows]), [["2026-12-11", 1000, 7, 1], ["2026-12-12", 2000, 14, 2]]);
    assert.equal(file.metrics["facebook views"], "page_media_view");
    assert.equal(file.followers["fb-ba"], 1090);
    const reel = file.videos.find((v) => v.id === "111");
    assert.deepEqual([reel?.views, reel?.follows, reel?.avgSeconds, reel?.url], [44293, 384, 25, "https://www.facebook.com/reel/111"]);
    assert.ok(!file.videos.some((v) => v.id === "222"), "reels before the start date are left out");
    assert.deepEqual(file.days.filter((d) => d.channel === "yt-mm").map((d) => [d.date, d.views, d.follows, d.unfollows]), [["2026-12-11", 120, 3, 0], ["2026-12-12", 80, 1, 1]]);
    assert.equal(file.followers["yt-en"], 109);
    assert.equal(file.videos.find((v) => v.id === "abcdefghijk")?.title, "Ansi long");
    // the first read starts at the start date; Facebook windows stay within 90 days
    const first = calls.find((c) => c.url.includes("metric=page_media_view"))!;
    assert.match(first.url, /since=2026-11-01&until=2026-12-14/);
    assert.ok(calls.every((c) => !c.url.includes("api.github.com")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Meta refuses the new Views name: page_impressions is used and named; a missing read_insights is a setup problem", async () => {
  const { dir, data } = setup();
  try {
    const a = await readChannelStats(data, CREDS, fake([], { mediaView: "unknown" }), NOW);
    assert.equal(a.file.metrics["facebook views"], "page_impressions");
    assert.ok(a.ok.includes("fb-ba"));
    const b = await readChannelStats(data, CREDS, fake([], { mediaView: "no-permission" }), NOW);
    assert.ok(!b.ok.includes("fb-ba"));
    assert.equal(b.problems.find((p) => p.channel === "fb-ba")?.setup, true);
    assert.match(b.problems.find((p) => p.channel === "fb-ba")?.text ?? "", /read_insights/);
    assert.ok(b.ok.includes("yt-mm"), "one platform failing does not stop the others");
    assert.ok(!JSON.stringify(b.problems).includes("EAApage"), "no token in the problems");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("TikTok: followers and video views; daily views are the difference between two days' snapshots", async () => {
  const { dir, data } = setup();
  try {
    resetTikTokCache();
    appendFileSync(join(data, "channel-stats-tiktok.jsonl"), `${JSON.stringify({ type: "tiktok", date: "2026-12-13", channel: "tt-ba", followers: 230, total: 12000, videos: 1 })}\n`);
    const creds: PublishCredentials = { tiktok: { clientKey: "k", clientSecret: "s", accounts: { "battle-atlas": "rft.same" } } };
    const { file, ok } = await readChannelStats(data, creds, fake([]), NOW);
    assert.ok(ok.includes("tt-ba"));
    assert.equal(file.followers["tt-ba"], 242);
    assert.deepEqual(tiktokDays(data).map((d) => [d.date, d.channel, d.views, d.follows]), [["2026-12-13", "tt-ba", 3000, 12]]);
    assert.ok(file.days.some((d) => d.channel === "tt-ba" && d.views === 3000));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-101: a TikTok sign-in of the other account is refused, writes no snapshot and drops what that channel had", async () => {
  const { dir, data } = setup();
  try {
    resetTikTokCache();
    writeFileSync(join(data, "channel-stats.json"), JSON.stringify({ version: 1, updatedAt: "x", source: "company", start: "2024-01-01", days: [], videos: [{ channel: "tt-ba", id: "9", title: "wrong", created: "", views: 5 }], followers: { "tt-ba": 2551 }, lifetime: {}, metrics: {}, read: { "tt-ba": "2026-12-14T08:38:06.272Z" }, problems: [] }));
    const creds: PublishCredentials = { tiktok: { clientKey: "k", clientSecret: "s", accounts: { "battle-atlas": "rft.same" } } };
    const { file, ok, problems } = await readChannelStats(data, creds, fake([], { handle: "aiatlas.mm" }), NOW);
    assert.ok(!ok.includes("tt-ba"));
    const p = problems.find((x) => x.channel === "tt-ba");
    assert.equal(p?.setup, true);
    assert.match(p?.text ?? "", /@aiatlas\.mm/);
    assert.match(p?.text ?? "", /@battleatlas\.official/);
    assert.equal(file.followers["tt-ba"], undefined);
    assert.ok(!file.videos.some((v) => v.channel === "tt-ba"));
    assert.equal(file.read["tt-ba"], undefined);
    assert.ok(!existsSync(join(data, "channel-stats-tiktok.jsonl")), "no snapshot of the wrong account");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-102: the next hourly read still lists every video since the start date, with lifetime numbers", async () => {
  const { dir, data } = setup();
  try {
    writeFileSync(join(data, "stats-settings.json"), JSON.stringify({ start: "2026-11-01" }));
    await readChannelStats(data, CREDS, fake([]), NOW).then((r) => writeFileSync(join(data, "channel-stats.json"), JSON.stringify(r.file)));
    const calls: Call[] = [];
    const { file } = await readChannelStats(data, CREDS, fake(calls), NOW);
    assert.ok(file.videos.some((v) => v.id === "111" && v.views === 44293), "a reel older than the last 7 days stays");
    const yt = calls.map((c) => new URL(c.url)).filter((u) => u.host === "youtubeanalytics.googleapis.com");
    assert.equal(yt.find((u) => u.searchParams.get("dimensions") === "video")?.searchParams.get("startDate"), "2026-11-01");
    assert.equal(yt.find((u) => u.searchParams.get("dimensions") === "day")?.searchParams.get("startDate"), "2026-12-06");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-099: due every hour, day and night; off in settings", () => {
  const { dir, data } = setup();
  try {
    assert.equal(statsDue(data, new Date("2026-12-13T17:00:00Z")), true, "02:00 Japan time too");
    appendFileSync(join(data, "channel-stats-runs.jsonl"), `${JSON.stringify({ type: "run", time: NOW.toISOString(), date: "2026-12-14", ok: ["fb-ba"], problems: [], pushed: "pushed" })}\n`);
    assert.equal(statsDue(data, new Date(NOW.getTime() + 30 * 60_000)), false);
    assert.equal(statsDue(data, new Date(NOW.getTime() + 56 * 60_000)), true);
    writeFileSync(join(data, "stats-settings.json"), JSON.stringify({ enabled: false }));
    assert.equal(statsDue(data, new Date(NOW.getTime() + 3 * 3600_000)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GitHub: a new file is created on the stats branch, an unchanged file is not sent again, the token is only in the header", async () => {
  const gh = { repo: "minhtetaung20/ai-agent-company", branch: "stats", path: "stats/channel-stats.json" };
  const calls: Call[] = [];
  assert.equal(await pushStats(fake(calls), "github_pat_SECRET", gh, "{}\n", "2026-12-14"), "pushed");
  const put = calls.find((c) => c.method === "PUT")!;
  assert.equal(put.url, "https://api.github.com/repos/minhtetaung20/ai-agent-company/contents/stats/channel-stats.json");
  const body = JSON.parse(put.body!) as { branch: string; content: string; sha?: string };
  assert.equal(body.branch, "stats");
  assert.equal(body.sha, undefined);
  assert.equal(Buffer.from(body.content, "base64").toString("utf8"), "{}\n");
  assert.ok(calls.every((c) => !c.url.includes("SECRET") && c.headers.authorization === "Bearer github_pat_SECRET"));
  const again: Call[] = [];
  assert.equal(await pushStats(fake(again, { github: { content: "{}\n" } }), "github_pat_SECRET", gh, "{}\n", "2026-12-14"), "same");
  assert.ok(!again.some((c) => c.method === "PUT"));
  const changed: Call[] = [];
  await pushStats(fake(changed, { github: { content: "old" } }), "github_pat_SECRET", gh, "{}\n", "2026-12-14");
  assert.equal((JSON.parse(changed.find((c) => c.method === "PUT")!.body!) as { sha: string }).sha, "abc123");
  await assert.rejects(pushStats(fake([], { github: { status: 401 } }), "github_pat_SECRET", gh, "{}\n", "2026-12-14"), /expired or wrong/);
});

test("the daily step writes the numbers file, pushes it with a token, tells the owner once, and shows on the phone status", async () => {
  const { dir, data, log } = setup();
  try {
    const calls: Call[] = [];
    const creds: PublishCredentials = { ...CREDS, githubStats: { token: "github_pat_SECRET" } };
    const run = await statsStep(log, creds, fake(calls), NOW);
    assert.equal(run?.pushed, "pushed");
    assert.equal(readStats(data)?.followers["fb-ba"], 1090);
    assert.ok(!readFileSync(join(data, "channel-stats.json"), "utf8").includes("SECRET"));
    assert.equal(await statsStep(log, creds, fake([]), new Date(NOW.getTime() + 20 * 60_000)), undefined, "not again within the hour");
    const notices = readFileSync(join(data, "notify.jsonl"), "utf8");
    assert.match(notices, /stats-first/);
    assert.match(statsLine(data), /FB BA ✅ .* TT BA — .* GitHub ✅/);
    // without a token the file is still written
    const other = setup();
    try {
      const r = await statsStep(other.log, CREDS, fake([]), NOW);
      assert.equal(r?.pushed, "no-token");
      assert.match(statsLine(other.data), /setup-github-stats/);
    } finally {
      rmSync(other.dir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the GitHub token comes from the environment only when it looks like a GitHub token", () => {
  assert.equal(credentialsFromEnv({ CAPY_GH_STATS_TOKEN: "github_pat_11ABCDEFG0123456789abcdefghij" }).githubStats?.token, "github_pat_11ABCDEFG0123456789abcdefghij");
  assert.equal(credentialsFromEnv({ CAPY_GH_STATS_TOKEN: "hello" }).githubStats, undefined);
});

test("a token given after today's read sends today's file at once, without reading the platforms again", async () => {
  const { dir, data, log } = setup();
  try {
    await statsStep(log, CREDS, fake([]), NOW);
    const calls: Call[] = [];
    const later = new Date(NOW.getTime() + 3600_000);
    const run = await statsStep(log, { ...CREDS, githubStats: { token: "github_pat_SECRET" } }, fake(calls), later);
    assert.equal(run?.pushed, "pushed");
    assert.ok(calls.every((c) => c.url.startsWith("https://api.github.com/")), "only GitHub is called");
    assert.equal(await statsStep(log, { ...CREDS, githubStats: { token: "github_pat_SECRET" } }, fake([]), new Date(later.getTime() + 600_000)), undefined, "and only once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-098: from the beginning: Facebook back 2 years (its limit), YouTube from the start date, lifetime views, no empty days before a channel began", async () => {
  const { dir, data } = setup();
  try {
    const calls: Call[] = [];
    const { file } = await readChannelStats(data, CREDS, fake(calls), NOW);
    assert.equal(file.start, "2024-01-01");
    assert.match(calls.find((c) => c.url.includes("metric=page_media_view"))!.url, /since=2024-12-18&/);
    assert.match(calls.find((c) => c.url.includes("dimensions=day"))!.url, /startDate=2024-01-01/);
    assert.equal(file.lifetime?.["yt-en"], 5120);
    assert.ok(file.videos.some((v) => v.id === "222"), "older reels are kept now");
    // a moved start date reads everything again and is due at once, even after today's run
    appendFileSync(join(data, "channel-stats-runs.jsonl"), `${JSON.stringify({ type: "run", time: NOW.toISOString(), date: "2026-12-14", ok: ["fb-ba"], problems: [], pushed: "pushed" })}\n`);
    writeFileSync(join(data, "channel-stats.json"), JSON.stringify({ ...file, start: "2026-11-01", days: [{ date: "2026-11-01", channel: "fb-ba", views: 0 }, { date: "2026-11-02", channel: "fb-ba", views: 5 }] }));
    assert.equal(statsDue(data, new Date(NOW.getTime() + 600_000)), true);
    const again: Call[] = [];
    const second = await readChannelStats(data, CREDS, fake(again), NOW);
    assert.match(again.find((c) => c.url.includes("metric=page_media_view"))!.url, /since=2024-12-18&/, "not only the last 7 days");
    assert.ok(!second.file.days.some((d) => d.date === "2026-11-01"), "old days of the other start are dropped");
    assert.ok(second.file.days.every((d) => d.views > 0 || (d.follows ?? 0) > 0 || d.date >= "2026-12-11"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
