// D-081: Myanmar YouTube channel, YouTube Shorts, AI Atlas Myanmar (Facebook Page + TikTok), TikTok inbox
// drafts and reminders, working offline, and the "is it working?" status.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { clearBusy, collectActivity, setBusy, statusText, writeActivity } from "../src/activity.ts";
import { aiAtlasIntake, readyIntake } from "../src/ai-atlas.ts";
import { isNetworkError, netState, probeOnline, resetNet, setOnline } from "../src/net.ts";
import { queueNotice, sendPending } from "../src/notify.ts";
import { buildPackage } from "../src/packages.ts";
import { handleUpdates, type Bot } from "../src/phone-review.ts";
import { credentialsFromEnv, publishRows, publishStep, targetOf, type HttpFetch } from "../src/publish.ts";
import { slotsFor } from "../src/release-plan.ts";
import { createPackage, decide, partLabel, reviewViews, scriptCaption, undoDecision } from "../src/review.ts";
import { releaseGate } from "../src/rules.ts";
import { loadRules } from "../src/rules.ts";
import { resetTikTokCache } from "../src/tiktok.ts";

const OWNER = "5550001";
const NOW = new Date("2026-12-05T06:00:00Z"); // 15:00 Japan time

afterEach(() => {
  resetNet();
  resetTikTokCache();
});

function setup(): { dir: string; data: string; log: string; content: string; ai: string } {
  const dir = mkdtempSync(join(tmpdir(), "d081-"));
  const data = join(dir, "company", "data");
  const content = join(dir, "content", "battle-atlas");
  const ai = join(dir, "content", "ai-atlas");
  mkdirSync(data, { recursive: true });
  mkdirSync(join(content, "drafts"), { recursive: true });
  mkdirSync(join(content, "scripts"), { recursive: true });
  mkdirSync(join(ai, "ready"), { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(content, "drafts", "ba-x.mp4"), Buffer.alloc(2000, 1));
  writeFileSync(join(content, "drafts", "ba-x.my.mp4"), Buffer.alloc(1500, 2));
  writeFileSync(join(content, "drafts", "ba-x-c1.mp4"), Buffer.alloc(1200, 3));
  writeFileSync(join(content, "scripts", "ba-x.md"), ["# The Fall", "", "## Burmese narration", "Title: ဂိုဂူရီယို ကျဆုံးခြင်း", "Caption: ဂိုဂူရီယို ဘယ်လို ကျဆုံးခဲ့လဲ", "", "## Hashtags", "#history"].join("\n"));
  return { dir, data, log, content, ai };
}

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
function fakeHttp(opts: { offline?: boolean; rotate?: boolean } = {}): { calls: Call[]; http: HttpFetch } {
  const calls: Call[] = [];
  const res = (status: number, json: unknown, headers: Record<string, string> = {}) => ({ ok: status < 300, status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, json: async () => json, text: async () => JSON.stringify(json) });
  return {
    calls,
    http: async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers ?? {}, body: init.body });
      if (opts.offline) throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });
      if (url.startsWith("https://oauth2.googleapis.com/token")) return res(200, { access_token: `ya29.${String(init.body).includes("refresh-my") ? "my" : "en"}` });
      if (url.includes("uploadType=resumable")) return res(200, {}, { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc" });
      if (url.includes("upload_id=abc")) return res(200, { id: `yt${calls.length}` });
      if (url.includes("/thumbnails/set") || url.includes("/captions")) return res(200, {});
      if (/\/\d+\/videos$/.test(url)) return res(200, { id: `fb${calls.length}` });
      if (url === "https://open.tiktokapis.com/v2/oauth/token/") return res(200, { access_token: "act.tt", expires_in: 86400, refresh_token: opts.rotate ? "rft.new-token-123" : "rft.same-token-1" });
      if (url === "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/") return res(200, { data: { publish_id: "v_inbox_1", upload_url: "https://open-upload.tiktokapis.com/upload/?upload_id=9" }, error: { code: "ok" } });
      if (url.startsWith("https://open-upload.tiktokapis.com/upload/")) return res(201, {});
      if (url === "https://open.tiktokapis.com/v2/post/publish/status/fetch/") return res(200, { data: { status: "SEND_TO_USER_INBOX" } });
      return res(404, {});
    },
  };
}

function pkg(content: string, id: string, files: Record<string, string | Buffer>, root = "battle-atlas"): void {
  const dir = join(content, "..", root, "packages", id);
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
}

const ENV = {
  CAPY_YT_CLIENT: JSON.stringify({ clientId: "cid", clientSecret: "csec" }),
  CAPY_YT_REFRESH: "1//refresh-en-token",
  CAPY_YT_REFRESH_MY: "1//refresh-my-token",
  CAPY_FB_PAGE_TOKEN: "EAAbattleatlaspagetoken12345",
  CAPY_FB_PAGE_TOKEN_AIATLAS: "EAAaiatlaspagetoken1234567",
  CAPY_TT_CLIENT: JSON.stringify({ clientKey: "awkey", clientSecret: "ttsecret" }),
  CAPY_TT_REFRESH_BA: "rft.battle-atlas-1",
  CAPY_TT_REFRESH_AIA: "rft.ai-atlas-1",
};
// D-091: approvals after 2026-12-10 09:30Z go up at their posting time (here 2026-12-11 21:00 JST = 12:00Z)
const T0 = new Date("2026-12-11T06:00:00Z");
const POST = new Date("2026-12-11T12:05:00Z");
const ALL_ON = { youtube: { enabled: true, audited: true }, youtubeMy: { enabled: true, audited: true }, facebook: { enabled: true, pageId: "111222333", aiAtlasPageId: "444555666" }, tiktok: { enabled: true } };

test("platform targets and credentials: Shorts go to the English channel, youtube_my to the Myanmar one", () => {
  assert.deepEqual(["youtube", "youtube_shorts", "youtube_my", "facebook", "tiktok", "instagram"].map(targetOf), ["youtube", "youtube", "youtube_my", "facebook", "tiktok", undefined]);
  const c = credentialsFromEnv(ENV);
  assert.equal(c.youtubeMy?.refreshToken, "1//refresh-my-token");
  assert.equal(c.youtubeMy?.clientId, "cid");
  assert.deepEqual(Object.keys(c.tiktok?.accounts ?? {}).sort(), ["ai-atlas", "battle-atlas"]);
  assert.equal(credentialsFromEnv({ CAPY_YT_REFRESH_MY: "1//x-long-enough" }).youtubeMy, undefined, "the Myanmar sign-in needs the Google app too");
});

test("the Burmese long video also goes to the Myanmar YouTube channel once it is connected (rules = YouTube's)", () => {
  const nextDaily = () => "2026-12-06T09:00";
  const off = slotsFor({ format: "long", lang: "my", youtubeAt: "2026-12-06T23:00", now: NOW, nextDaily });
  assert.deepEqual(off.map((s) => s.platform), ["facebook"]);
  const on = slotsFor({ format: "long", lang: "my", youtubeAt: "2026-12-06T23:00", myYoutube: true, now: NOW, nextDaily });
  assert.deepEqual(on, [{ platform: "facebook", publishAt: "2026-12-09T21:30" }, { platform: "youtube_my", publishAt: "2026-12-09T20:00" }]);
  assert.equal(releaseGate(loadRules(), "youtube_my", 620, "x").ok, true);
  assert.equal(releaseGate(loadRules(), "youtube_my", 300, "x").ok, false, "same length rules as YouTube");
});

test("youtube_my, Shorts and the AI Atlas Facebook Page are uploaded with the right sign-in, language and Page", async () => {
  const { dir, data, log, content, ai } = setup();
  try {
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify(ALL_ON));
    writeFileSync(join(ai, "ready", "prompt-tips.mp4"), Buffer.alloc(900, 4));
    const my = createPackage(data, { requestId: "ba-x", platform: "youtube_my", publishAt: "2026-12-11T21:00", caption: "ဂိုဂူရီယို" }, T0);
    assert.equal(my.video, "ba-x.my.mp4", "the Burmese video");
    const shorts = createPackage(data, { requestId: "ba-x-c1", platform: "youtube_shorts", publishAt: "2026-12-11T21:00", caption: "clip" }, T0);
    const aiFb = createPackage(data, { requestId: "aia-prompt-tips", platform: "facebook", publishAt: "2026-12-11T21:00", caption: "AI tips", channel: "ai-atlas", video: "prompt-tips.mp4" }, T0);
    for (const v of [my, shorts, aiFb]) decide(data, v.id, "approved", "", [], T0);
    // the office builds packages on approval; here directly
    for (const v of reviewViews(data, T0).filter((x) => x.status === "approved")) buildPackage(data, v);
    assert.equal(readFileSync(join(content, "packages", my.id, "title.txt"), "utf8").trim(), "ဂိုဂူရီယို ကျဆုံးခြင်း", "Burmese title");
    assert.ok(readFileSync(join(ai, "packages", aiFb.id, "FINAL.mp4")).length === 900, "AI Atlas package under content/ai-atlas");
    const h = fakeHttp();
    const done = await publishStep(log, credentialsFromEnv(ENV), h.http, POST);
    assert.equal(done.length, 3);
    const starts = h.calls.filter((c) => c.url.includes("uploadType=resumable"));
    const metas = starts.map((c) => JSON.parse(String(c.body)) as { snippet: { defaultLanguage: string } });
    assert.deepEqual(metas.map((m) => m.snippet.defaultLanguage).sort(), ["en", "my"]);
    assert.ok(starts.some((c) => c.headers.authorization === "Bearer ya29.my"), "the Myanmar channel's own sign-in");
    const fb = h.calls.find((c) => c.url.endsWith("/videos") && c.url.includes("graph-video"))!;
    assert.match(fb.url, /\/444555666\/videos$/, "the AI Atlas Myanmar Page");
    assert.equal((fb.body as FormData).get("access_token"), ENV.CAPY_FB_PAGE_TOKEN_AIATLAS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("offline: uploads wait without using up a try, then go when the internet is back", async () => {
  const { dir, data, log, content } = setup();
  try {
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify(ALL_ON));
    const v = createPackage(data, { requestId: "ba-x", platform: "youtube", publishAt: "2026-12-11T21:00", caption: "x" }, T0);
    decide(data, v.id, "approved", "", [], T0);
    pkg(content, v.id, { "FINAL.mp4": Buffer.alloc(10), "title.txt": "T" });
    for (let i = 0; i < 5; i += 1) {
      resetNet();
      assert.deepEqual(await publishStep(log, credentialsFromEnv(ENV), fakeHttp({ offline: true }).http, POST), []);
      assert.equal(netState().online, false, "the office now knows it is offline");
    }
    assert.equal(publishRows(data).filter((r) => r.type === "failed").length, 0, "no try used");
    const quiet = fakeHttp();
    assert.deepEqual(await publishStep(log, credentialsFromEnv(ENV), quiet.http, POST), [], "while offline nothing is tried");
    assert.equal(quiet.calls.length, 0);
    assert.equal(setOnline(true, new Date(POST.getTime() + 30 * 60_000)), 30, "back after 30 minutes");
    assert.deepEqual(await publishStep(log, credentialsFromEnv(ENV), fakeHttp().http, POST), [`${v.id}: uploaded to YouTube`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("TikTok without a sign-in: the caption reaches the phone 90 minutes before the posting time, once", async () => {
  const { dir, data, log, content } = setup();
  try {
    const v = createPackage(data, { requestId: "ba-x-c1", platform: "tiktok", publishAt: "2026-12-06T09:00", caption: "Clip one #history" }, NOW);
    decide(data, v.id, "approved", "", [], NOW);
    pkg(content, v.id, { "FINAL.mp4": Buffer.alloc(10), "caption.txt": "Clip one #history\n" });
    const h = fakeHttp();
    assert.deepEqual(await publishStep(log, {}, h.http, new Date("2026-12-05T22:00:00Z")), [], "07:00: too early");
    assert.deepEqual(await publishStep(log, {}, h.http, new Date("2026-12-05T22:31:00Z")), [`${v.id}: TikTok reminder`]);
    assert.deepEqual(await publishStep(log, {}, h.http, new Date("2026-12-05T22:40:00Z")), [], "once");
    assert.equal(h.calls.length, 0);
    assert.match(readFileSync(join(data, "notify.jsonl"), "utf8"), /TikTok တင်ချိန်: 2026-12-06 09:00 \(Battle Atlas\)[\s\S]*Clip one #history/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("TikTok signed in: an inbox draft for the right account, the new refresh token is kept, status checked, undo told", async () => {
  const { dir, data, log, content, ai } = setup();
  try {
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify(ALL_ON));
    writeFileSync(join(ai, "ready", "agents.mp4"), Buffer.alloc(700, 5));
    const v = createPackage(data, { requestId: "aia-agents", platform: "tiktok", publishAt: "2026-12-06T20:00", caption: "AI agents", channel: "ai-atlas", video: "agents.mp4" }, NOW);
    decide(data, v.id, "approved", "", [], NOW);
    buildPackage(data, reviewViews(data, NOW).find((x) => x.id === v.id)!);
    const creds = credentialsFromEnv(ENV);
    const saved: string[] = [];
    creds.tiktok!.save = (channel, token) => saved.push(`${channel}=${token}`);
    const at = new Date("2026-12-06T09:45:00Z"); // 18:45, 75 minutes before
    const h = fakeHttp({ rotate: true });
    assert.deepEqual(await publishStep(log, creds, h.http, at), [`${v.id}: sent to TikTok inbox`]);
    const tokenCall = h.calls.find((c) => c.url.endsWith("/oauth/token/"))!;
    assert.match(String(tokenCall.body), /refresh_token=rft.ai-atlas-1/, "the AI Atlas Myanmar account");
    assert.deepEqual(saved, ["ai-atlas=rft.new-token-123"]);
    const init = h.calls.find((c) => c.url.endsWith("/inbox/video/init/"))!;
    assert.deepEqual(JSON.parse(String(init.body)), { source_info: { source: "FILE_UPLOAD", video_size: 700, chunk_size: 700, total_chunk_count: 1 } });
    const put = h.calls.find((c) => c.method === "PUT")!;
    assert.equal(put.headers["content-range"], "bytes 0-699/700");
    assert.match(readFileSync(join(data, "notify.jsonl"), "utf8"), /TikTok \(AI Atlas Myanmar\) inbox[\s\S]*AI agents/);
    await publishStep(log, creds, h.http, new Date(at.getTime() + 5 * 60_000));
    assert.ok(publishRows(data).some((r) => r.type === "note" && (r as { text: string }).text === "inbox ok"));
    undoDecision(data, v.id, new Date(at.getTime() + 6 * 60_000));
    await publishStep(log, creds, h.http, new Date(at.getTime() + 7 * 60_000));
    assert.match(readFileSync(join(data, "notify.jsonl"), "utf8"), /မတင်ဘဲ ဖျက်လိုက်ပါ/);
    const all = readFileSync(join(data, "publish.jsonl"), "utf8") + readFileSync(join(data, "notify.jsonl"), "utf8");
    assert.doesNotMatch(all, /rft\.|act\.tt|ttsecret/, "no token in a log");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AI Atlas intake: a finished video and its caption become Facebook and TikTok reviews; it waits for the caption", () => {
  const { dir, data, ai } = setup();
  try {
    const old = new Date(NOW.getTime() - 10 * 60_000);
    writeFileSync(join(ai, "ready", "Claude Tips 01.mp4"), Buffer.alloc(500, 6));
    utimesSync(join(ai, "ready", "Claude Tips 01.mp4"), old, old);
    assert.deepEqual(aiAtlasIntake(data, NOW), [], "no caption yet");
    assert.match(readFileSync(join(data, "notify.jsonl"), "utf8"), /caption ဖိုင်/);
    writeFileSync(join(ai, "ready", "Claude Tips 01.txt"), "Post: 2026-12-08 20:30\nClaude ကို ဘယ်လို သုံးမလဲ\n#AI");
    const ids = aiAtlasIntake(data, NOW);
    assert.equal(ids.length, 2);
    const views = reviewViews(data, NOW).filter((v) => v.requestId === "aia-claude-tips-01");
    assert.deepEqual(views.map((v) => [v.platform, v.publishAt, v.channel]).sort(), [["facebook", "2026-12-08T20:30", "ai-atlas"], ["tiktok", "2026-12-08T20:30", "ai-atlas"]]);
    assert.equal(views[0]!.caption, "Claude ကို ဘယ်လို သုံးမလဲ\n#AI");
    assert.deepEqual(aiAtlasIntake(data, NOW), [], "only once");
    // without a Post line: the next free evening, one AI Atlas video a day per platform
    writeFileSync(join(ai, "ready", "next.mp4"), Buffer.alloc(500, 7));
    utimesSync(join(ai, "ready", "next.mp4"), old, old);
    writeFileSync(join(ai, "ready", "next.txt"), "Next one");
    writeFileSync(join(ai, "ready", "fresh.mp4"), Buffer.alloc(500, 8)); // still being copied
    writeFileSync(join(ai, "ready", "fresh.txt"), "x");
    aiAtlasIntake(data, NOW);
    const next = reviewViews(data, NOW).filter((v) => v.requestId === "aia-next");
    assert.deepEqual(next.map((v) => v.publishAt), ["2026-12-06T20:00", "2026-12-06T20:00"]);
    assert.equal(reviewViews(data, NOW).some((v) => v.requestId === "aia-fresh"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("net: network errors are told apart from refusals; probe says online on any answer", async () => {
  assert.equal(isNetworkError(new TypeError("fetch failed")), true);
  assert.equal(isNetworkError(Object.assign(new Error("x"), { cause: { code: "EAI_AGAIN" } })), true);
  assert.equal(isNetworkError(new DOMException("t", "TimeoutError")), true);
  assert.equal(isNetworkError(new Error("YouTube upload failed (403).")), false);
  assert.equal(await probeOnline(async () => ({ status: 404 })), true);
  assert.equal(await probeOnline(async () => { throw new TypeError("fetch failed"); }), false);
  assert.equal(setOnline(false, NOW), undefined);
  assert.equal(setOnline(false, new Date(NOW.getTime() + 60_000)), undefined);
  assert.equal(netState().since, NOW.toISOString(), "offline since the first check");
});

test("notices wait offline without using up their tries", async () => {
  const { dir, data, log } = setup();
  try {
    writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: OWNER }));
    queueNotice(data, "test", "t1", "hello", NOW);
    const token = "123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ123456789";
    for (let i = 0; i < 5; i += 1) {
      resetNet();
      const r = await sendPending(log, token, async () => { throw new TypeError("fetch failed"); }, NOW);
      assert.equal(r.sent, 0);
    }
    assert.doesNotMatch(readFileSync(join(data, "notify.jsonl"), "utf8"), /"failed"/);
    resetNet();
    const ok = await sendPending(log, token, async () => ({ ok: true, status: 200, json: async () => ({}) }) as never, NOW);
    assert.equal(ok.sent, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("activity: working (draft, night run, upload), ready, offline; the heartbeat file; the phone answers status", async () => {
  const { dir, data, log } = setup();
  try {
    assert.equal(collectActivity(data, NOW).state, "idle");
    writeFileSync(join(data, "render-status.json"), JSON.stringify({ id: "ba-fall-of-goguryeo-20261205", state: "working", message: "Drawing frames: 45%", time: NOW.toISOString() }));
    let a = collectActivity(data, NOW);
    assert.equal(a.state, "working");
    assert.equal(a.short, "Working: Drawing fall-of-goguryeo-20261205 45%");
    assert.ok(a.short.length <= 60);
    assert.equal(collectActivity(data, new Date(NOW.getTime() + 5 * 60_000)).state, "idle", "an old status is not work");
    mkdirSync(join(data, "busy"), { recursive: true });
    writeFileSync(join(data, "busy", "daily.txt"), "Writing scripts");
    setBusy("upload:x", "📤 upload", "Uploading to YouTube");
    a = collectActivity(data, new Date(NOW.getTime() + 5 * 60_000));
    assert.deepEqual(a.doing, ["⚙️ Night run: Writing scripts", "📤 upload"]);
    clearBusy("upload:x");
    rmSync(join(data, "busy", "daily.txt"));
    setOnline(false, NOW);
    a = writeActivity(data, new Date(NOW.getTime() + 5 * 60_000));
    assert.equal(a.state, "offline");
    assert.equal(JSON.parse(readFileSync(join(data, "activity.json"), "utf8")).state, "offline");
    assert.match(statusText(data, ["extra line"], new Date(NOW.getTime() + 5 * 60_000)), /🟠 Internet မရှိပါ[\s\S]*extra line/);
    resetNet();
    writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: OWNER }));
    const calls: { method: string; payload: Record<string, unknown> }[] = [];
    const bot: Bot = async (method, payload) => { calls.push({ method, payload: payload as Record<string, unknown> }); return { ok: true, status: 200, result: { message_id: 1 } }; };
    await handleUpdates(log, bot, [{ update_id: 1, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, text: "status" } }, { update_id: 2, message: { from: { id: Number(OWNER) }, chat: { id: Number(OWNER), type: "private" }, text: "အခြေအနေ" } }], NOW, { status: () => "STATUS!" });
    assert.deepEqual(calls.map((c) => c.payload.text), ["STATUS!", "STATUS!"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scripts: tray light, TikTok and Myanmar sign-ins, offline night run, network trigger (ASCII, CRLF, no secrets)", () => {
  const root = join(import.meta.dirname, "..", "..");
  const read = (p: string) => readFileSync(join(root, p), "utf8");
  for (const p of ["scripts/status-tray.ps1", "scripts/setup-tiktok.ps1", "scripts/store-secret.ps1", "setup/setup-tiktok.cmd", "setup/setup-youtube-myanmar.cmd"]) {
    const s = read(p);
    assert.ok(/^[\x00-\x7f]*$/.test(s), `${p} is ASCII`);
    assert.ok(!/[^\r]\n/.test(s), `${p} has CRLF line ends`);
  }
  const tray = read("scripts/status-tray.ps1");
  assert.match(tray, /Mutex\(\$true, "Local\\AIAgentsCompanyStatusTray"/, "only one light");
  assert.match(tray, /\$age -lt 90/, "no heartbeat for 90 s = stopped");
  assert.match(read("scripts/start-app.ps1"), /status-tray\.ps1/);
  assert.match(read("scripts/start-app.ps1"), /tiktok-refresh-ai-atlas", "CAPY_TT_REFRESH_AIA"/);
  const tt = read("scripts/setup-tiktok.ps1");
  assert.match(tt, /ToString\("x2"\)/, "TikTok desktop PKCE is hex SHA-256");
  assert.match(tt, /127\.0\.0\.1:49251\/callback\//);
  assert.match(read("scripts/store-secret.ps1"), /\$allowed = @\("tiktok-refresh-battle-atlas", "tiktok-refresh-ai-atlas"\)/);
  assert.match(read("scripts/setup-youtube.ps1"), /Set-CapySecret "youtube-refresh-my"/);
  assert.match(read("scripts/setup-facebook.ps1"), /facebook-page-token-aiatlas/);
  const daily = read("scripts/daily.ps1");
  assert.match(daily, /if \(-not \$quick\) \{[\s\S]*make-draft\.ps1[\s\S]*exit 0/, "offline: draw drafts, write scripts later");
  assert.match(daily, /Set-Busy "Writing scripts"/);
  assert.match(read("scripts/install-daily-task.ps1"), /EventID=10000/);
});

test("Battle Atlas ready folder: a finished video goes to review for the platforms and time in its .txt, with its own title", () => {
  const { dir, data, content } = setup();
  try {
    const ready = join(content, "ready");
    mkdirSync(ready, { recursive: true });
    const old = new Date(NOW.getTime() - 10 * 60_000);
    for (const [name, header] of [["Facebook_Ansi4_MY", "Post: 2026-12-05 21:30\nPlatform: facebook"], ["TikTok_Ansi3_EN", "Platform: tiktok"], ["Ansi long", "Platform: youtube\nPost: 2026-12-06 23:00\nTitle: The Siege of Ansi"], ["nowhere", ""]] as const) {
      writeFileSync(join(ready, `${name}.mp4`), Buffer.alloc(300, 1));
      utimesSync(join(ready, `${name}.mp4`), old, old);
      // D-104: the Facebook file is the Burmese one, with a Burmese caption
      writeFileSync(join(ready, `${name}.txt`), `${header}\n${name.includes("MY") ? "အန်ဆီ ခံတပ် အပိုင်း ၄" : `${name} caption`} #history`);
    }
    writeFileSync(join(ready, "Ansi long.jpg"), Buffer.from([0xff, 0xd8, 0xff]));
    const ids = readyIntake(data, "battle-atlas", NOW);
    assert.equal(ids.length, 3);
    const views = reviewViews(data, NOW);
    const at = (rid: string) => views.filter((v) => v.requestId === rid).map((v) => `${v.platform}@${v.publishAt}`).sort();
    assert.deepEqual(at("ext-facebook-ansi4-my"), ["facebook@2026-12-05T21:30"], "tonight");
    assert.deepEqual(at("ext-tiktok-ansi3-en"), ["tiktok@2026-12-06T09:00"], "no Post line: the daily TikTok time");
    assert.deepEqual(at("ext-ansi-long"), ["youtube@2026-12-06T23:00"]);
    assert.match(readFileSync(join(data, "notify.jsonl"), "utf8"), /Platform: facebook/, "no platform: the owner is asked");
    const yt = views.find((v) => v.requestId === "ext-ansi-long" && v.platform === "youtube")!;
    assert.equal(yt.caption, "Ansi long caption #history");
    decide(data, yt.id, "approved", "", [], NOW);
    const pkgDir = join(content, "packages", yt.id);
    assert.equal(readFileSync(join(pkgDir, "title.txt"), "utf8").trim(), "The Siege of Ansi");
    assert.equal(readFileSync(join(pkgDir, "description.txt"), "utf8").trim(), "Ansi long caption #history");
    assert.ok(readFileSync(join(pkgDir, "thumbnail.jpg")).length === 3);
    assert.equal(readFileSync(join(pkgDir, "FINAL.mp4")).length, 300);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clips are captioned as a numbered series (Part N/M, အပိုင်း N/M in Burmese)", () => {
  const { dir, data, content } = setup();
  try {
    mkdirSync(join(content, "studio"), { recursive: true });
    writeFileSync(join(content, "studio", "ba-x.json"), JSON.stringify({ clips: [{}, {}, {}, {}] }));
    assert.equal(partLabel(data, "ba-x-c2", "tiktok"), "Part 2/4");
    assert.equal(partLabel(data, "ba-x-c2", "facebook"), "အပိုင်း 2/4");
    assert.equal(partLabel(data, "ba-x", "tiktok"), "");
    assert.equal(scriptCaption(data, "ba-x-c3", "tiktok"), "Part 3/4", "no script caption: the label alone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
