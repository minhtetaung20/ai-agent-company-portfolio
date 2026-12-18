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
    assert.deepEqual(readPublishSettings(data), { youtube: { enabled: true, audited: false }, youtubeMy: { enabled: false, audited: false }, facebook: { enabled: false, pageId: "", aiAtlasPageId: "" }, tiktok: { enabled: false } }, "a bad page id keeps Facebook off");
    assert.deepEqual(Object.keys(CREDS).sort(), ["facebook", "youtube"]);
    assert.deepEqual(credentialsFromEnv({}), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// D-091: approved after the change (2026-12-10 09:30Z); posting time 2026-12-11 21:30 JST = 12:30Z
const APPROVE = new Date("2026-12-11T06:00:00Z");
const AT = new Date("2026-12-11T12:30:00Z");
const after = (minutes: number) => new Date(AT.getTime() + minutes * 60_000);

function packageFor(content: string, v: { id: string; platform: string }): void {
  const pkg = join(content, "packages", v.id);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "FINAL.mp4"), Buffer.alloc(3000, 3));
  writeFileSync(join(pkg, "caption.txt"), v.platform === "facebook" ? "ဂိုဂူရီယို\nအကြောင်း\n" : "The fall\n");
}

test("D-091: approved videos go up public at the posting time, not before; YouTube only after the API audit", async () => {
  const { dir, data, log, content } = setup();
  try {
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify({ youtube: { enabled: true, audited: true }, facebook: { enabled: true, pageId: "111222333" } }));
    const yt = createPackage(data, { requestId: "ba-x", platform: "youtube", publishAt: "2026-12-11T21:30", caption: "The fall" }, APPROVE);
    const fb = createPackage(data, { requestId: "ba-x", platform: "facebook", publishAt: "2026-12-11T21:30", caption: "ဂိုဂူရီယို\nအကြောင်း" }, APPROVE);
    createPackage(data, { requestId: "ba-x", platform: "tiktok", publishAt: "2026-12-12T09:00", caption: "clip" }, APPROVE);
    const h = fakeHttp();
    assert.deepEqual(await publishStep(log, CREDS, h.http, after(1)), [], "nothing before approval");
    for (const v of [yt, fb]) {
      decide(data, v.id, "approved", "", [], APPROVE);
      packageFor(content, v);
    }
    decide(data, "ba-x-tiktok-3", "approved", "", [], APPROVE);
    writeFileSync(join(content, "packages", yt.id, "title.txt"), "The Fall of Goguryeo\n");
    writeFileSync(join(content, "packages", yt.id, "description.txt"), "How it fell.\n0:00 Intro\n#history #korea\n");
    writeFileSync(join(content, "packages", yt.id, "thumbnail.jpg"), Buffer.from([0xff, 0xd8, 0xff]));
    writeFileSync(join(content, "packages", yt.id, "captions.srt"), "1\n00:00:00,000 --> 00:00:02,000\nHello\n");
    assert.deepEqual(await publishStep(log, CREDS, h.http, after(-30)), [], "approved early: waits for the time");
    assert.equal(h.calls.length, 0);
    const done = await publishStep(log, CREDS, h.http, after(1));
    assert.deepEqual(done, [`${yt.id}: uploaded to YouTube`, `${fb.id}: uploaded to Facebook`]);
    const start = h.calls.find((c) => c.url.includes("uploadType=resumable"))!;
    const meta = JSON.parse(String(start.body)) as { snippet: { title: string; tags: string[] }; status: { privacyStatus: string; publishAt?: string; containsSyntheticMedia: boolean } };
    assert.deepEqual([meta.snippet.title, meta.status.privacyStatus, meta.status.publishAt, meta.status.containsSyntheticMedia], ["The Fall of Goguryeo", "public", undefined, true]);
    assert.deepEqual(meta.snippet.tags, ["history", "korea"]);
    assert.equal(start.headers.authorization, "Bearer ya29.test");
    const form = h.calls.find((c) => c.url.endsWith("/111222333/videos"))!.body as FormData;
    assert.deepEqual([form.get("published"), form.get("scheduled_publish_time"), form.get("title")], ["true", null, "ဂိုဂူရီယို"]);
    assert.equal(form.get("share_to_story"), null, "never to Story");
    assert.ok(publishRows(data).some((r) => r.type === "note" && /thumbnail not set/.test((r as { text: string }).text)), "a thumbnail refusal is only a note");
    const notes = readFileSync(join(data, "notify.jsonl"), "utf8");
    assert.match(notes, /✅ .*YouTube မှာ Public တင်ပြီးပါပြီ/);
    assert.match(notes, /✅ .*Facebook မှာ Public တင်ပြီးပါပြီ.*\\nCaption ပါမပါ/);
    assert.deepEqual(await publishStep(log, CREDS, h.http, after(2)), [], "once");
    // undo before the time takes the approval back, so nothing goes up
    const early = createPackage(data, { requestId: "ba-x", platform: "facebook", publishAt: "2026-12-12T21:30", caption: "x" }, APPROVE);
    decide(data, early.id, "approved", "", [], APPROVE);
    packageFor(content, early);
    undoDecision(data, early.id, APPROVE);
    const calls = h.calls.length;
    assert.deepEqual(await publishStep(log, CREDS, h.http, new Date("2026-12-12T12:31:00Z")), []);
    assert.equal(h.calls.length, calls);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-091: before the YouTube audit (or with uploads off) the owner gets the words at the posting time; old approvals and >6 h late are never posted", async () => {
  const { dir, data, log, content } = setup();
  try {
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify({ youtube: { enabled: true }, facebook: { enabled: false, pageId: "111222333" } }));
    const yt = createPackage(data, { requestId: "ba-x", platform: "youtube", publishAt: "2026-12-11T21:30", caption: "The fall" }, APPROVE);
    const fb = createPackage(data, { requestId: "ba-x", platform: "facebook", publishAt: "2026-12-11T21:30", caption: "ဂိုဂူရီယို" }, APPROVE);
    for (const v of [yt, fb]) {
      decide(data, v.id, "approved", "", [], APPROVE);
      packageFor(content, v);
    }
    writeFileSync(join(content, "packages", yt.id, "title.txt"), "The Fall of Goguryeo\n");
    writeFileSync(join(content, "packages", yt.id, "description.txt"), "How it fell.\n");
    const h = fakeHttp();
    assert.deepEqual(await publishStep(log, CREDS, h.http, after(-5)), []);
    assert.deepEqual(await publishStep(log, CREDS, h.http, after(0)), [`${yt.id}: YouTube reminder`, `${fb.id}: Facebook reminder`]);
    assert.deepEqual(await publishStep(log, CREDS, h.http, after(10)), [], "once");
    assert.equal(h.calls.length, 0, "no API upload before the audit");
    const notes = readFileSync(join(data, "notify.jsonl"), "utf8");
    assert.match(notes, /⏰ YouTube တင်ချိန် ရောက်ပါပြီ .*Title \(copy\):\\nThe Fall of Goguryeo.*Description \(copy\):\\nHow it fell\./);
    assert.match(notes, /⏰ Facebook တင်ချိန် ရောက်ပါပြီ .*Story ကို မမျှပါနဲ့.*Caption \(copy\):\\nဂိုဂူရီယို/);

    // an approval from before D-091 is never posted, even when everything is on
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify({ youtube: { enabled: true, audited: true }, facebook: { enabled: true, pageId: "111222333" } }));
    writeFileSync(join(content, "drafts", "ba-old.my.mp4"), Buffer.alloc(10));
    writeFileSync(join(content, "drafts", "ba-late.my.mp4"), Buffer.alloc(10));
    const old = createPackage(data, { requestId: "ba-old", platform: "facebook", publishAt: "2026-12-11T21:30", caption: "old" }, NOW);
    decide(data, old.id, "approved", "", [], NOW);
    packageFor(content, old);
    // more than 6 hours late: told, not posted
    const late = createPackage(data, { requestId: "ba-late", platform: "facebook", publishAt: "2026-12-11T15:30", caption: "late" }, APPROVE);
    decide(data, late.id, "approved", "", [], APPROVE);
    packageFor(content, late);
    assert.deepEqual(await publishStep(log, CREDS, h.http, after(20)), []);
    assert.equal(h.calls.length, 0);
    assert.match(readFileSync(join(data, "notify.jsonl"), "utf8"), /ba-late.*၆ နာရီထက် ပိုသွားလို့ အလိုလို မတင်တော့ပါ/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failures stop after 3 tries without leaking tokens", async () => {
  const { dir, data, log, content } = setup();
  try {
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify({ youtube: { enabled: false }, facebook: { enabled: true, pageId: "111222333" } }));
    const h = fakeHttp(() => true);
    const v = createPackage(data, { requestId: "ba-x", platform: "facebook", publishAt: "2026-12-11T21:30", caption: "y" }, APPROVE);
    decide(data, v.id, "approved", "", [], APPROVE);
    mkdirSync(join(content, "packages", v.id), { recursive: true });
    writeFileSync(join(content, "packages", v.id, "FINAL.mp4"), Buffer.alloc(10));
    for (let i = 0; i < 5; i += 1) await publishStep(log, CREDS, h.http, after(i));
    assert.equal(h.calls.length, 3, "three tries, then the owner uploads by hand");
    const all = readFileSync(join(data, "publish.jsonl"), "utf8") + readFileSync(join(data, "notify.jsonl"), "utf8");
    assert.doesNotMatch(all, /EAAsecret123|EAApagetoken/);
    assert.match(all, /3 ခါ မအောင်မြင်ပါ/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
