import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { biggestDrop, insightsDue, insightsLine, insightsStep } from "../src/insights.ts";
import type { HttpFetch } from "../src/publish.ts";

const res = (json: unknown) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => json, text: async () => JSON.stringify(json) });

test("YouTube Insights: weekly on Sunday afternoon; numbers, top videos and where viewers leave go to the phone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "insights-"));
  try {
    const log = join(dir, "events.jsonl");
    const sunday = new Date("2026-12-13T04:00:00Z"); // Sunday 13:00 Japan time
    assert.equal(insightsDue(dir, new Date("2026-12-12T04:00:00Z")), false, "not on Saturday");
    assert.equal(insightsDue(dir, sunday), true);
    const urls: string[] = [];
    const http: HttpFetch = async (url) => {
      urls.push(url);
      if (url.startsWith("https://oauth2")) return res({ access_token: "ya29.t" });
      if (url.includes("dimensions=video")) return res({ columnHeaders: [{ name: "video" }, { name: "views" }, { name: "estimatedMinutesWatched" }, { name: "averageViewPercentage" }, { name: "averageViewDuration" }], rows: [["vid000001", 1200, 3000, 41.4, 250], ["vid000002", 300, 500, 30, 100]] });
      if (url.includes("elapsedVideoTimeRatio")) return res({ columnHeaders: [{ name: "elapsedVideoTimeRatio" }, { name: "audienceWatchRatio" }], rows: [[0.01, 1.0], [0.1, 0.8], [0.2, 0.75], [0.3, 0.5], [0.4, 0.48]] });
      if (url.includes("youtube/v3/videos")) return res({ items: [{ id: "vid000001", snippet: { title: "The Fall of Goguryeo" } }, { id: "vid000002", snippet: { title: "Salsu 612" } }] });
      return res({ columnHeaders: [{ name: "views" }, { name: "estimatedMinutesWatched" }, { name: "averageViewPercentage" }, { name: "subscribersGained" }], rows: [[1500, 3600, 39.6, 12]] });
    };
    const creds = { youtube: { clientId: "c", clientSecret: "s", refreshToken: "1//r-token-xx" } };
    const snap = (await insightsStep(log, creds, http, sunday))!;
    assert.deepEqual(snap.totals, { views: 1500, minutes: 3600, avgPercent: 40, subscribers: 12 });
    assert.deepEqual([snap.videos[0]!.title, snap.drop], ["The Fall of Goguryeo", { videoId: "vid000001", title: "The Fall of Goguryeo", atPercent: 30, fromPercent: 75, toPercent: 50 }]);
    assert.ok(urls.every((u) => u.startsWith("https://oauth2.googleapis.com/") || u.startsWith("https://youtubeanalytics.googleapis.com/") || u.startsWith("https://www.googleapis.com/")));
    assert.match(readFileSync(join(dir, "notify.jsonl"), "utf8"), /Views 1,500[\s\S]*30% နေရာ/);
    assert.match(insightsLine(dir), /1500 views, 60.0 watch hours/);
    assert.equal(await insightsStep(log, creds, http, sunday), undefined, "once a week");
    assert.equal(await insightsStep(log, {}, http, new Date("2026-12-20T04:00:00Z")), undefined, "nothing without the sign-in");
    assert.equal(biggestDrop([[0, 1], [0.02, 0.5], [0.5, 0.5]]), undefined, "the first seconds are ignored");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
