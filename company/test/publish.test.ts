import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { credentialsFromEnv, publishRows, publishStep, readPublishSettings, type HttpFetch } from "../src/publish.ts";
import { createPackage, decide, undoDecision } from "../src/review.ts";

const NOW = new Date("2026-12-05T06:00:00Z"); // 15:00 Japan time

function setup(): { dir: string; data: string; log: string; content: string } {
  const dir = mkdtempSync(join(tmpdir(), "publish-"));
  const data = join(dir, "company", "data");
  const content = join(dir, "content", "battle-atlas");
  mkdirSync(data, { recursive: true });
  mkdirSync(join(content, "drafts"), { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(content, "drafts", "ba-x.mp4"), Buffer.alloc(2000, 1));
  writeFileSync(join(content, "drafts", "ba-x.my.mp4"), Buffer.alloc(1500, 2));
  return { dir, data, log, content };
}

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
function fakeHttp(fail: (url: string) => boolean = () => false): { calls: Call[]; http: HttpFetch } {
  const calls: Call[] = [];
  const res = (status: number, json: unknown, headers: Record<string, string> = {}) => ({ ok: status < 300, status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, json: async () => json, text: async () => JSON.stringify(json) });
  return {
    calls,
    http: async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers ?? {}, body: init.body });
      if (fail(url)) return res(500, { error: { message: "boom access_token=EAAsecret123" } });
      if (url.startsWith("https://oauth2.googleapis.com/token")) return res(200, { access_token: "ya29.test" });
      if (url.includes("uploadType=resumable")) return res(200, {}, { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc" });
      if (url.includes("upload_id=abc")) return res(200, { id: "yt123" });
      if (url.includes("/thumbnails/set")) return res(403, { error: "forbidden" });
      if (url.includes("/captions")) return res(200, { id: "cap1" });
      if (url.includes("/videos?id=") && init.method === "DELETE") return res(204, {});
      if (url.endsWith("/111222333/videos")) return res(200, { id: "fb789" });
      if (init.method === "DELETE") return res(200, { success: true });
      return res(404, {});
    },
  };
}

const CREDS = credentialsFromEnv({ CAPY_YT_CLIENT: JSON.stringify({ clientId: "cid", clientSecret: "csec" }), CAPY_YT_REFRESH: "1//refresh-token-x", CAPY_FB_PAGE_TOKEN: "EAApagetoken1234567890" });

test("settings and credentials: off unless set; a BOM from PowerShell is fine", () => {
  const { dir, data } = setup();
  try {
    assert.deepEqual(readPublishSettings(data), { youtube: { enabled: false }, youtubeMy: { enabled: false }, facebook: { enabled: false, pageId: "", aiAtlasPageId: "" }, tiktok: { enabled: false } });
    writeFileSync(join(data, "publish-settings.json"), `﻿${JSON.stringify({ youtube: { enabled: true }, facebook: { enabled: true, pageId: "bad" } })}`);
    assert.deepEqual(readPublishSettings(data), { youtube: { enabled: true }, youtubeMy: { enabled: false }, facebook: { enabled: false, pageId: "", aiAtlasPageId: "" }, tiktok: { enabled: false } }, "a bad page id keeps Facebook off");
    assert.deepEqual(Object.keys(CREDS).sort(), ["facebook", "youtube"]);
    assert.deepEqual(credentialsFromEnv({}), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("approved YouTube and Facebook videos are uploaded scheduled once; undo deletes them; nothing for waiting or TikTok", async () => {
  const { dir, data, log, content } = setup();
  try {
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify({ youtube: { enabled: true }, facebook: { enabled: true, pageId: "111222333" } }));
    const yt = createPackage(data, { requestId: "ba-x", platform: "youtube", publishAt: "2026-12-06T23:00", caption: "The fall" }, NOW);
    const fb = createPackage(data, { requestId: "ba-x", platform: "facebook", publishAt: "2026-12-09T21:30", caption: "ဂိုဂူရီယို\nအကြောင်း" }, NOW);
    createPackage(data, { requestId: "ba-x", platform: "tiktok", publishAt: "2026-12-07T09:00", caption: "clip" }, NOW);
    const h = fakeHttp();
    assert.deepEqual(await publishStep(log, CREDS, h.http, NOW), [], "nothing before approval");
    for (const v of [yt, fb]) decide(data, v.id, "approved", "", [], NOW);
    decide(data, `ba-x-tiktok-3`, "approved", "", [], NOW);
    // packages are built on approval in the office; here by hand
    for (const v of [yt, fb]) {
      const pkg = join(content, "packages", v.id);
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, "FINAL.mp4"), Buffer.alloc(3000, 3));
      writeFileSync(join(pkg, "caption.txt"), v.platform === "facebook" ? "ဂိုဂူရီယို\nအကြောင်း\n" : "The fall\n");
    }
    writeFileSync(join(content, "packages", yt.id, "title.txt"), "The Fall of Goguryeo\n");
    writeFileSync(join(content, "packages", yt.id, "description.txt"), "How it fell.\n0:00 Intro\n#history #korea\n");
    writeFileSync(join(content, "packages", yt.id, "thumbnail.jpg"), Buffer.from([0xff, 0xd8, 0xff]));
    writeFileSync(join(content, "packages", yt.id, "captions.srt"), "1\n00:00:00,000 --> 00:00:02,000\nHello\n");
    const done = await publishStep(log, CREDS, h.http, NOW);
    assert.deepEqual(done, [`${yt.id}: uploaded to YouTube`, `${fb.id}: uploaded to Facebook`]);
    const start = h.calls.find((c) => c.url.includes("uploadType=resumable"))!;
    const meta = JSON.parse(String(start.body)) as { snippet: { title: string; tags: string[] }; status: { privacyStatus: string; publishAt: string; containsSyntheticMedia: boolean } };
    assert.deepEqual([meta.snippet.title, meta.status.privacyStatus, meta.status.publishAt, meta.status.containsSyntheticMedia], ["The Fall of Goguryeo", "private", "2026-12-06T14:00:00.000Z", true]);
    assert.deepEqual(meta.snippet.tags, ["history", "korea"]);
    assert.equal(start.headers.authorization, "Bearer ya29.test");
    const fbCall = h.calls.find((c) => c.url.endsWith("/111222333/videos"))!;
    const form = fbCall.body as FormData;
    assert.deepEqual([form.get("published"), form.get("scheduled_publish_time"), form.get("title")], ["false", String(Date.parse("2026-12-09T12:30:00Z") / 1000), "ဂိုဂူရီယို"]);
    assert.equal(form.get("share_to_story"), null, "never to Story");
    assert.ok(publishRows(data).some((r) => r.type === "note" && /thumbnail not set/.test((r as { text: string }).text)), "a thumbnail refusal is only a note");
    assert.match(readFileSync(join(data, "notify.jsonl"), "utf8"), /📤 .*YouTube မှာ 2026-12-06 23:00/);
    assert.deepEqual(await publishStep(log, CREDS, h.http, NOW), [], "once");
    // undo on the phone: the scheduled uploads are deleted
    undoDecision(data, yt.id, NOW);
    undoDecision(data, fb.id, NOW);
    assert.deepEqual(await publishStep(log, CREDS, h.http, NOW), [`${yt.id}: deleted from YouTube`, `${fb.id}: deleted from Facebook`]);
    assert.ok(h.calls.some((c) => c.method === "DELETE" && c.url === "https://www.googleapis.com/youtube/v3/videos?id=yt123"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("too close to the posting time: not uploaded, the owner is told; failures stop after 3 tries without leaking tokens", async () => {
  const { dir, data, log, content } = setup();
  try {
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify({ youtube: { enabled: false }, facebook: { enabled: true, pageId: "111222333" } }));
    const soon = createPackage(data, { requestId: "ba-x", platform: "facebook", publishAt: "2026-12-05T15:10", caption: "x" }, NOW);
    decide(data, soon.id, "approved", "", [], NOW);
    mkdirSync(join(content, "packages", soon.id), { recursive: true });
    writeFileSync(join(content, "packages", soon.id, "FINAL.mp4"), Buffer.alloc(10));
    const h = fakeHttp(() => true);
    assert.deepEqual(await publishStep(log, CREDS, h.http, NOW), []);
    assert.equal(h.calls.length, 0);
    assert.match(readFileSync(join(data, "notify.jsonl"), "utf8"), /နီးလွန်း/);

    const later = createPackage(data, { requestId: "ba-x", platform: "facebook", publishAt: "2026-12-09T21:30", caption: "y" }, NOW);
    decide(data, later.id, "approved", "", [], NOW);
    mkdirSync(join(content, "packages", later.id), { recursive: true });
    writeFileSync(join(content, "packages", later.id, "FINAL.mp4"), Buffer.alloc(10));
    for (let i = 0; i < 5; i += 1) await publishStep(log, CREDS, h.http, NOW);
    assert.equal(h.calls.length, 3, "three tries, then the owner uploads by hand");
    const all = readFileSync(join(data, "publish.jsonl"), "utf8") + readFileSync(join(data, "notify.jsonl"), "utf8");
    assert.doesNotMatch(all, /EAAsecret123|EAApagetoken/);
    assert.match(all, /3 ခါ မအောင်မြင်ပါ/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
