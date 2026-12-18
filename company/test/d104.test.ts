import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { firstComment, readyIntake, scheduleProblem } from "../src/ai-atlas.ts";
import { commentRows, commentRun, commentSummary, parseReplies, pruneCommentLog } from "../src/comment-replies.ts";
import { dayBeforeList, holdByKey, holdKey } from "../src/post-schedule.ts";
import { canUpload, held, postFirstComment, readPublishSettings } from "../src/publish.ts";
import { reviewViews } from "../src/review.ts";
import { bestWindows, isoSeconds } from "../src/youtube-insights.ts";
import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";

const NOW = new Date("2026-12-16T13:00:00Z"); // 22:00 Japan time

function setup(): { dir: string; data: string; ready: string } {
  const dir = mkdtempSync(join(tmpdir(), "d104-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "events.jsonl"), "");
  writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: "5550001" }));
  const ready = join(dir, "content", "battle-atlas", "ready");
  mkdirSync(ready, { recursive: true });
  return { dir, data, ready };
}
function put(ready: string, name: string, txt: string): void {
  writeFileSync(join(ready, `${name}.mp4`), Buffer.alloc(300, 1));
  const old = new Date(NOW.getTime() - 10 * 60_000);
  utimesSync(join(ready, `${name}.mp4`), old, old);
  writeFileSync(join(ready, `${name}.txt`), txt);
}

test("D-104: the owner's language split — Burmese on Facebook and YouTube MM, English on TikTok and YouTube EN, no links on Facebook", () => {
  assert.equal(scheduleProblem("battle-atlas", "facebook", "ဂိုဂူလျော ပြိုလဲခြင်း အပိုင်း ၄ #history"), undefined);
  assert.match(scheduleProblem("battle-atlas", "facebook", "The Fall of Goguryeo part 4 #history") ?? "", /မြန်မာ/);
  assert.match(scheduleProblem("battle-atlas", "tiktok", "ဂိုဂူလျော ပြိုလဲခြင်း အပိုင်း ၄") ?? "", /English/);
  assert.equal(scheduleProblem("battle-atlas", "youtube", "The Fall of Goguryeo (668) | Full documentary"), undefined);
  assert.match(scheduleProblem("battle-atlas", "facebook", "ဗီဒီယို အပြည့်ကို https://youtu.be/x မှာ ကြည့်ပါ") ?? "", /link/);
  assert.equal(scheduleProblem("ai-atlas", "facebook", "AI tips"), undefined, "AI Atlas is not checked this way");
});

test("D-104: a post decided in chat ('Approved: chat') skips the review card and waits for its time; its first comment is kept", () => {
  const { dir, data, ready } = setup();
  try {
    put(ready, "goguryeo-part4-MY", "Post: 2026-12-17 21:30\nPlatform: facebook\nApproved: chat\nComment: ဘယ်စစ်သူကြီးကို အကြိုက်ဆုံးလဲ? 👇\nဂိုဂူလျော ပြိုလဲခြင်း — အပိုင်း ၄/၇ ⚔️");
    put(ready, "goguryeo-part4-EN", "Post: 2026-12-17 21:00\nPlatform: tiktok\nApproved: yes\nThe Fall of Goguryeo — PART 4/7 #history");
    put(ready, "no-time", "Platform: tiktok\nApproved: chat\nNo time here");
    put(ready, "wrong-language", "Post: 2026-12-18 21:30\nPlatform: facebook\nApproved: chat\nEnglish caption on Facebook");
    const ids = readyIntake(data, "battle-atlas", NOW);
    assert.equal(ids.length, 2);
    const views = reviewViews(data, NOW);
    assert.deepEqual(views.map((v) => [v.platform, v.publishAt, v.status]).sort(), [["facebook", "2026-12-17T21:30", "approved"], ["tiktok", "2026-12-17T21:00", "approved"]]);
    assert.equal(firstComment(data, "ext-goguryeo-part4-my"), "ဘယ်စစ်သူကြီးကို အကြိုက်ဆုံးလဲ? 👇");
    assert.equal(views.find((v) => v.platform === "facebook")!.caption, "ဂိုဂူလျော ပြိုလဲခြင်း — အပိုင်း ၄/၇ ⚔️", "the header lines are not in the caption");
    const notices = readFileSync(join(data, "notify.jsonl"), "utf8");
    assert.match(notices, /ready-time:ext-no-time/);
    assert.match(notices, /wrong-language\.mp4: မယူပါ — facebook က မြန်မာ version/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-104: Battle Atlas posts decided in chat go out by themselves when switched on; its other videos keep their switches", () => {
  const { dir, data, ready } = setup();
  try {
    put(ready, "part5-MY", "Post: 2026-12-17 21:30\nPlatform: facebook\nApproved: chat\nဂိုဂူလျော အပိုင်း ၅");
    readyIntake(data, "battle-atlas", NOW);
    const view = reviewViews(data, NOW)[0]!;
    const creds = { facebook: { pageToken: "EAAa" }, tiktok: { clientKey: "k", clientSecret: "s", accounts: { "battle-atlas": "r1" } } };
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify({ facebook: { enabled: false, pageId: "1366246839915900", aiAtlasPageId: "" }, tiktok: { enabled: false } }));
    assert.equal(canUpload(readPublishSettings(data), creds, view), false);
    writeFileSync(join(data, "publish-settings.json"), JSON.stringify({ facebook: { enabled: false, pageId: "1366246839915900", aiAtlasPageId: "" }, tiktok: { enabled: false }, battleAtlas: { auto: true } }));
    assert.equal(canUpload(readPublishSettings(data), creds, view), true);
    assert.equal(canUpload(readPublishSettings(data), creds, { ...view, source: undefined } as never), false, "a company-made Battle Atlas video is not covered");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-104: the day-before list comes once from 20:00 with ⏸ for each post; ⏸ holds it", () => {
  const { dir, data, ready } = setup();
  try {
    put(ready, "part6-MY", "Post: 2026-12-17 21:30\nPlatform: facebook\nApproved: chat\nဂိုဂူလျော အပိုင်း ၆");
    readyIntake(data, "battle-atlas", NOW);
    assert.equal(dayBeforeList(data, new Date("2026-12-16T10:00:00Z")), undefined, "19:00: not yet");
    const list = dayBeforeList(data, NOW);
    assert.ok(list);
    assert.match(list.text, /21:30 Facebook \(Battle Atlas\) — ဂိုဂူလျော အပိုင်း ၆/);
    const view = reviewViews(data, NOW)[0]!;
    assert.match(JSON.stringify(list.reply_markup), new RegExp(`hold:${holdKey(view.id)}`));
    assert.equal(dayBeforeList(data, NOW), undefined, "once a day");
    assert.equal(holdByKey(data, holdKey(view.id), NOW)?.id, view.id);
    assert.equal(held(data, view.id), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-104: comment replies — hostile, negative, spam and sensitive get no reply; links are taken out", () => {
  const out = parseReplies(JSON.stringify([
    { i: 0, kind: "praise", reply: "ကျေးဇူးပါ ❤️" },
    { i: 1, kind: "hostile", reply: "should not be sent" },
    { i: 2, kind: "criticism", reply: "Thanks, we'll improve the audio. See https://x.y" },
    { i: 3, kind: "made-up", reply: "x" },
    { i: 9, kind: "praise", reply: "out of range" },
  ]), 4);
  assert.deepEqual(out.map((o) => [o.i, o.kind, o.reply]), [[0, "praise", "ကျေးဇူးပါ ❤️"], [1, "hostile", ""], [2, "criticism", "Thanks, we'll improve the audio. See"]]);
});

test("D-104: the daily comment run answers new YouTube comments once, skips answered ones, and tells why Facebook could not", async () => {
  const { dir, data } = setup();
  try {
    writeFileSync(join(data, "comment-settings.json"), JSON.stringify({ enabled: true }));
    writeFileSync(join(data, "channel-stats.json"), JSON.stringify({ version: 1, updatedAt: "", source: "company", start: "2024-01-01", days: [], followers: {}, lifetime: {}, metrics: {}, read: {}, problems: [], videos: [{ channel: "fb-ba", id: "v1", title: "x", created: "2026-12-15T12:00:00Z", views: 1 }] }));
    const posted: string[] = [];
    const http = (async (url: string, init?: { method?: string; body?: unknown }) => {
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
      if (url.startsWith("https://oauth2.googleapis.com/token")) return ok({ access_token: "ya29" });
      if (url.includes("/channels?part=id&mine=true")) return ok({ items: [{ id: "UCme" }] });
      if (url.includes("/commentThreads?")) return ok({ items: [
        { snippet: { topLevelComment: { id: "c1", snippet: { textOriginal: "Great video! Which battle is next?", authorDisplayName: "A", authorChannelId: { value: "UCa" }, publishedAt: "2026-12-15T00:00:00Z", videoId: "yt1" } } } },
        { snippet: { topLevelComment: { id: "c2", snippet: { textOriginal: "answered already", authorChannelId: { value: "UCb" }, publishedAt: "2026-12-15T00:00:00Z" } } }, replies: { comments: [{ snippet: { authorChannelId: { value: "UCme" } } }] } },
        { snippet: { topLevelComment: { id: "c3", snippet: { textOriginal: "you are stupid", authorChannelId: { value: "UCc" }, publishedAt: "2026-12-15T00:00:00Z" } } } },
        { snippet: { topLevelComment: { id: "c4", snippet: { textOriginal: "old", authorChannelId: { value: "UCd" }, publishedAt: "2026-11-01T00:00:00Z" } } } },
      ] });
      if (url.includes("/youtube/v3/comments?part=snippet") && init?.method === "POST") { posted.push(String(init.body)); return ok({ id: "r1" }); }
      if (url.includes("graph.facebook.com")) return { ok: false, status: 403, json: async () => ({ error: { code: 10 } }), text: async () => "" };
      throw new Error(`unexpected ${url}`);
    }) as never;
    const bodies: string[] = [];
    const transport = (async (req: { body: string }) => {
      bodies.push(req.body);
      return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify([{ i: 0, kind: "question", reply: "Thank you! The next one is the Battle of Cannae." }, { i: 1, kind: "hostile", reply: "" }]) }], usage: { input_tokens: 900, output_tokens: 120 } }) };
    }) as never;
    const creds = { youtube: { clientId: "id", clientSecret: "s", refreshToken: "r" }, facebook: { pageToken: "EAAa" } };
    const settings = { youtube: { enabled: false }, youtubeMy: { enabled: false }, facebook: { enabled: false, pageId: "1366246839915900", aiAtlasPageId: "" }, tiktok: { enabled: false } };
    const run = await commentRun(data, { creds, settings, apiKey: "sk-ant-x", http, transport, now: NOW });
    assert.deepEqual(run.replied, { "yt-en": 1 });
    assert.deepEqual(run.skipped, { hostile: 1 });
    assert.equal(posted.length, 1);
    assert.match(posted[0]!, /"parentId":"c1"/);
    assert.ok(!bodies[0]!.includes("answered already") && !bodies[0]!.includes("\"old\""), "answered and old comments are not sent to Claude");
    assert.match(run.problems.join(" "), /FB Battle Atlas: Facebook did not allow reading the comments/);
    assert.match(commentSummary(run) ?? "", /YouTube EN 1/);
    // the next day: the same comments are not answered again
    const again = await commentRun(data, { creds, settings, apiKey: "sk-ant-x", http, transport, now: new Date(NOW.getTime() + 86_400_000) });
    assert.deepEqual(again.replied, {});
    assert.equal(posted.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-104: the first comment goes under the post on Facebook and YouTube", async () => {
  const calls: { url: string; body: string }[] = [];
  const http = (async (url: string, init: { body?: unknown }) => {
    calls.push({ url, body: String(init.body) });
    return { ok: true, status: 200, json: async () => ({ id: "1" }) };
  }) as never;
  await postFirstComment("facebook", "123", "ဘယ်စစ်သူကြီးကို အကြိုက်ဆုံးလဲ?", "EAAa", http);
  await postFirstComment("youtube", "yt1", "Which general is your favourite?", "ya29", http);
  assert.match(calls[0]!.url, /graph\.facebook\.com\/v23\.0\/123\/comments$/);
  assert.match(decodeURIComponent(calls[0]!.body.replace(/\+/g, " ")), /ဘယ်စစ်သူကြီးကို/);
  assert.match(calls[1]!.url, /commentThreads\?part=snippet$/);
  assert.match(calls[1]!.body, /"videoId":"yt1"/);
});

test("D-104: clip ideas — the three best 80-second stretches, past the intro", () => {
  assert.equal(isoSeconds("PT12M5S"), 725);
  assert.equal(isoSeconds("PT1H2M"), 3720);
  const points: [number, number][] = Array.from({ length: 100 }, (_, i) => [i / 100, i < 5 ? 2 : i >= 40 && i <= 48 ? 1.6 : i >= 70 && i <= 78 ? 1.4 : 0.8]);
  const w = bestWindows(points, 800);
  assert.equal(w.length, 3);
  assert.ok(w.some((x) => x.from >= 320 && x.from <= 330), JSON.stringify(w));
  assert.ok(w.some((x) => x.from >= 550 && x.from <= 570), JSON.stringify(w));
  assert.ok(w.every((x) => x.from >= 40), "never the intro");
  assert.ok(!existsSync("/nonexistent"));
});

test("D-105: TikTok comments are read and answered through Windsor.ai; answered ones and the account's own are skipped", async () => {
  const { dir, data } = setup();
  try {
    writeFileSync(join(data, "comment-settings.json"), JSON.stringify({ enabled: true }));
    const posted: Record<string, unknown>[] = [];
    const rows = [
      { account_id: "_000Us", account_name: "Battle Atlas", comment_id: "c1", comment_parent_id: null, comment_username: "fan1", comment_video_id: "v1", comment_text: "Which movie is this from?" },
      { account_id: "_000Us", account_name: "Battle Atlas", comment_id: "c2", comment_parent_id: null, comment_username: "fan2", comment_video_id: "v1", comment_text: "answered before" },
      { account_id: "_000Us", account_name: "Battle Atlas", comment_id: "c3", comment_parent_id: "c2", comment_username: "battleatlas.official", comment_video_id: "v1", comment_text: "Thanks!" },
      { account_id: "_000Rn", account_name: "AI Atlas Myanmar", comment_id: "c4", comment_parent_id: null, comment_username: "aiatlas.mm", comment_video_id: "v9", comment_text: "our own" },
      { account_id: "_000Rn", account_name: "AI Atlas Myanmar", comment_id: "c5", comment_parent_id: null, comment_username: "fan3", comment_video_id: "v9", comment_text: "ChatGPT ဘယ်လို ဒေါင်းရမလဲ?" },
    ];
    const http = (async (url: string, init?: { method?: string; body?: unknown }) => {
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
      if (url.startsWith("https://connectors.windsor.ai/tiktok_organic?")) return ok({ data: rows });
      if (url.startsWith("https://connectors.windsor.ai/tiktok_organic/actions?") && init?.method === "POST") { posted.push(JSON.parse(String(init.body)) as Record<string, unknown>); return ok({ ok: true }); }
      throw new Error(`unexpected ${url}`);
    }) as never;
    const transport = (async (req: { body: string }) => {
      const user = String((JSON.parse(req.body) as { messages: { content: string }[] }).messages[0]!.content);
      const ids = [...user.matchAll(/#(\d+) \[(TikTok [^\]]+)\]/g)].map((m) => ({ i: Number(m[1]), kind: "question", reply: m[2]!.includes("AI") ? "Play Store မှာ ChatGPT ကို ရှာပြီး ဒေါင်းပါဗျ 😊" : "It is The Great Battle (2018)! 🙏" }));
      return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(ids) }], usage: { input_tokens: 500, output_tokens: 80 } }) };
    }) as never;
    const settings = { youtube: { enabled: false }, youtubeMy: { enabled: false }, facebook: { enabled: false, pageId: "", aiAtlasPageId: "" }, tiktok: { enabled: false } };
    const run = await commentRun(data, { creds: { windsor: { apiKey: "wk_0123456789abcdef" } }, settings, apiKey: "sk-ant-x", http, transport, now: NOW });
    assert.deepEqual(run.replied, { "tt-ba": 1, "tt-aia": 1 });
    assert.deepEqual(posted.map((p) => [p.account, p.action, (p.params as { comment_id: string; video_id: string }).comment_id, (p.params as { video_id: string }).video_id]).sort(), [["_000Rn", "reply_to_comment", "c5", "v9"], ["_000Us", "reply_to_comment", "c1", "v1"]]);
    assert.match(commentSummary(run) ?? "", /TikTok Battle Atlas 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D-105: when Windsor stops answering, the owner hears it once a week, not every day", async () => {
  const { dir, data } = setup();
  try {
    writeFileSync(join(data, "comment-settings.json"), JSON.stringify({ enabled: true }));
    const http = (async () => ({ ok: false, status: 402, json: async () => ({}), text: async () => "" })) as never;
    const settings = { youtube: { enabled: false }, youtubeMy: { enabled: false }, facebook: { enabled: false, pageId: "", aiAtlasPageId: "" }, tiktok: { enabled: false } };
    const run = (d: Date) => commentRun(data, { creds: { windsor: { apiKey: "wk_0123456789abcdef" } }, settings, apiKey: "k", http, transport: (async () => ({ status: 500, body: "" })) as never, now: d });
    assert.match((await run(NOW)).problems.join(" "), /TikTok \(Windsor\)/);
    assert.equal((await run(new Date(NOW.getTime() + 86_400_000))).problems.length, 0);
    assert.match((await run(new Date(NOW.getTime() + 8 * 86_400_000))).problems.join(" "), /TikTok \(Windsor\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("comment records older than 30 days are removed; run rows stay", () => {
  const dir = mkdtempSync(join(tmpdir(), "prune-"));
  try {
    const now = new Date("2026-12-18T12:00:00Z");
    const old = new Date(now.getTime() - 31 * 86_400_000).toISOString();
    const fresh = new Date(now.getTime() - 2 * 86_400_000).toISOString();
    const rows = [
      { type: "seen", key: "yt-en:a", place: "yt-en", kind: "thanks", replied: true, reply: "Thank you!", time: old },
      { type: "seen", key: "yt-en:b", place: "yt-en", kind: "question", replied: true, reply: "Yes.", time: fresh },
      { type: "run", date: "2026-11-17", micros: 0, time: old },
    ];
    writeFileSync(join(dir, "comment-replies.jsonl"), rows.map((r) => `${JSON.stringify(r)}\n`).join(""), "utf8");
    assert.equal(pruneCommentLog(dir, now), 1);
    const left = commentRows(dir);
    assert.deepEqual(left.map((r) => (r.type === "seen" ? r.key : r.type)), ["yt-en:b", "run"]);
    assert.equal(pruneCommentLog(dir, now), 0);
    assert.equal(pruneCommentLog(join(dir, "none"), now), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
