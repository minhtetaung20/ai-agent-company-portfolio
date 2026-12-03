import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { recordError } from "../src/health.ts";
import { collectNotices, missedRuns, MAX_PER_HOUR, MAX_TRIES, notifyState, queueNotice, quietNow, sendPending, type NotifyFetch } from "../src/notify.ts";

// Built at run time so the file itself never looks like it holds a token.
const TOKEN = ["123456789", "AA" + "x".repeat(33)].join(":");

function setup(): { dir: string; data: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "notify-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  return { dir, data, log };
}

function turnOn(data: string): void {
  writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: "5550001" }));
}

function addPackage(data: string, id: string, publishAt: string, createdAt: string): void {
  const row = { type: "package", id, requestId: "ba-test-001", platform: "tiktok", publishAt, video: "ba-test-001.mp4", caption: "c", checks: [], createdAt };
  writeFileSync(join(data, "reviews.jsonl"), `${JSON.stringify(row)}\n`, { flag: "a" });
}

type Call = { url: string; body: { chat_id: string; text: string } };
function fakeTelegram(status = 200): { calls: Call[]; fetch: NotifyFetch } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(String(init.body)) as Call["body"] });
      return { ok: status === 200, status };
    },
  };
}

// 2026-12-03 12:00 Japan time
const NOON = new Date("2026-12-03T03:00:00Z");

test("a notice with the same key is queued only once", () => {
  const { dir, data } = setup();
  try {
    assert.equal(queueNotice(data, "test", "k1", "hello"), true);
    assert.equal(queueNotice(data, "test", "k1", "hello again"), false);
    assert.equal(readFileSync(join(data, "notify.jsonl"), "utf8").trim().split("\n").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reviews: ready when sent, a reminder at 20:00 on the review evening, overdue after 22:00", () => {
  const { dir, data, log } = setup();
  try {
    addPackage(data, "ba-test-001-tiktok-1", "2026-12-04T09:00", "2026-12-03T02:00:00Z");
    assert.equal(collectNotices(log, NOON), 1);
    assert.equal(collectNotices(log, NOON), 0, "nothing new the second time");
    assert.equal(collectNotices(log, new Date("2026-12-03T11:05:00Z")), 1, "20:05 Japan time: reminder");
    assert.equal(collectNotices(log, new Date("2026-12-03T13:30:00Z")), 1, "22:30 Japan time: overdue");
    const kinds = readFileSync(join(data, "notify.jsonl"), "utf8").trim().split("\n").map((l) => (JSON.parse(l) as { kind: string }).kind);
    assert.deepEqual(kinds, ["review_ready", "review_reminder", "review_overdue"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("errors in the last hour become one notice that carries no error text", () => {
  const { dir, data, log } = setup();
  try {
    recordError(log, "GET /x", new Error("C:\\Users\\secret-path failed"), new Date(NOON.getTime() - 60_000));
    assert.equal(collectNotices(log, NOON), 1);
    const text = readFileSync(join(data, "notify.jsonl"), "utf8");
    assert.match(text, /error 1/);
    assert.doesNotMatch(text, /secret-path|Users/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("nothing is sent until set up, and nothing without a valid token", async () => {
  const { dir, data, log } = setup();
  try {
    queueNotice(data, "test", "k", "hi");
    const tg = fakeTelegram();
    assert.equal((await sendPending(log, TOKEN, tg.fetch, NOON)).reason, "not set up");
    turnOn(data);
    assert.equal((await sendPending(log, undefined, tg.fetch, NOON)).reason, "no token");
    assert.equal((await sendPending(log, "not-a-token", tg.fetch, NOON)).reason, "no token");
    assert.equal(tg.calls.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sends to the owner's chat only, once, and never writes the token down", async () => {
  const { dir, data, log } = setup();
  try {
    turnOn(data);
    queueNotice(data, "test", "k", "hello");
    const tg = fakeTelegram();
    const first = await sendPending(log, TOKEN, tg.fetch, NOON);
    assert.equal(first.sent, 1);
    assert.equal(tg.calls[0]!.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    assert.equal(tg.calls[0]!.body.chat_id, "5550001");
    assert.equal((await sendPending(log, TOKEN, tg.fetch, NOON)).sent, 0, "already sent");
    for (const name of ["notify.jsonl", "notify-settings.json"]) assert.ok(!readFileSync(join(data, name), "utf8").includes(TOKEN.split(":")[1]!));
    assert.deepEqual(notifyState(data, TOKEN), { setUp: true, tokenPresent: true, waiting: 0, lastSent: NOON.toISOString() });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("quiet hours hold notices until 07:00, at most 10 an hour", async () => {
  const { dir, data, log } = setup();
  try {
    turnOn(data);
    for (let i = 0; i < 15; i += 1) queueNotice(data, "test", `k${i}`, `n${i}`);
    const night = new Date("2026-12-03T15:00:00Z"); // 00:00 Japan time
    assert.equal(quietNow(night), true);
    const tg = fakeTelegram();
    assert.equal((await sendPending(log, TOKEN, tg.fetch, night)).held, 15);
    assert.equal(tg.calls.length, 0);
    const morning = await sendPending(log, TOKEN, tg.fetch, new Date("2026-12-03T22:30:00Z")); // 07:30
    assert.equal(morning.sent, MAX_PER_HOUR);
    assert.equal(morning.held, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failing notice is dropped after 3 tries; a refused bot is logged without the token", async () => {
  const { dir, data, log } = setup();
  try {
    turnOn(data);
    queueNotice(data, "test", "k", "x");
    const down = fakeTelegram(500);
    for (let i = 0; i < MAX_TRIES + 2; i += 1) await sendPending(log, TOKEN, down.fetch, NOON);
    assert.equal(down.calls.length, MAX_TRIES);
    queueNotice(data, "test", "k2", "y");
    await sendPending(log, TOKEN, fakeTelegram(401).fetch, NOON);
    const errors = readFileSync(join(data, "errors.jsonl"), "utf8");
    assert.match(errors, /status 401/);
    assert.ok(!errors.includes(TOKEN.split(":")[1]!));
    const thrown: NotifyFetch = async () => {
      throw new Error(`fetch failed https://api.telegram.org/bot${TOKEN}/sendMessage`);
    };
    queueNotice(data, "test", "k3", "z");
    await sendPending(log, TOKEN, thrown, NOON);
    assert.ok(!readFileSync(join(data, "errors.jsonl"), "utf8").includes(TOKEN.split(":")[1]!));
    assert.ok(!readFileSync(join(data, "notify.jsonl"), "utf8").includes(TOKEN.split(":")[1]!));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("messages are plain text and short", () => {
  const { dir, data } = setup();
  try {
    queueNotice(data, "test", "long", `a\u0000b${"z".repeat(5000)}`);
    const row = JSON.parse(readFileSync(join(data, "notify.jsonl"), "utf8").trim()) as { text: string };
    assert.equal(row.text.length, 1000);
    assert.ok(!row.text.includes("\u0000"));
    assert.equal(existsSync(join(data, "errors.jsonl")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a night run that never finished is told to the phone once, with the reason; nothing before daily work is on", () => {
  const { dir, data, log } = setup();
  try {
    const runs = join(data, "daily-runs");
    mkdirSync(runs, { recursive: true });
    assert.deepEqual(missedRuns(data, "2026-12-09"), [], "daily work not turned on");
    writeFileSync(join(data, "daily-settings.json"), JSON.stringify({ scriptsPerDay: 0, longPerWeek: 1 }));
    writeFileSync(join(runs, "2026-12-05.done"), "finished");
    writeFileSync(join(runs, "2026-12-07.done"), "finished with problems");
    writeFileSync(join(runs, "2026-12-08.log"), "started");
    assert.deepEqual(missedRuns(data, "2026-12-09"), [{ day: "2026-12-08", started: true }, { day: "2026-12-06", started: false }]);
    assert.deepEqual(missedRuns(data, "2026-12-05"), [], "nothing before the first night run day");
    const noon = new Date("2026-12-09T03:00:00Z");
    collectNotices(log, noon);
    collectNotices(log, noon);
    const missed = readFileSync(join(data, "notify.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { kind: string; text: string }).filter((r) => r.kind === "daily_missed");
    assert.equal(missed.length, 1, "once");
    assert.match(missed[0]!.text, /2026-12-08[\s\S]*မပြီးခဲ့[\s\S]*2 ရက်/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
