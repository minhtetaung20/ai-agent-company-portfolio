import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { checkCredits, drift, elevenLabsAccount, recordSpend, spentThisMonth } from "../src/provider-credits.ts";

const NOW = new Date("2026-12-06T03:00:00Z");

test("credit guard: nothing without limits; per-video, monthly and keep-at-least limits; the phone hears once a day", () => {
  const dir = mkdtempSync(join(tmpdir(), "credits-"));
  try {
    assert.match(checkCredits(dir, "higgsfield", "ba-x", 10, 100, NOW).reason, /No higgsfield limits/);
    writeFileSync(join(dir, "provider-limits.json"), JSON.stringify({ higgsfield: { maxPerVideo: 30, monthly: 60, keepAtLeast: 5 }, elevenlabs: { maxPerVideo: 20000, monthly: 100000, keepAtLeast: 2000 } }));
    assert.equal(checkCredits(dir, "higgsfield", "ba-x", 20, 100, NOW).ok, true);
    assert.match(checkCredits(dir, "higgsfield", "ba-x", 31, 100, NOW).reason, /per video/);
    assert.match(checkCredits(dir, "higgsfield", "ba-x", 20, undefined, NOW).reason, /could not be read/);
    assert.match(checkCredits(dir, "higgsfield", "ba-x", 20, 22, NOW).reason, /less than 5 would remain/);
    recordSpend(dir, "higgsfield", "ba-a", 25, 28, NOW);
    recordSpend(dir, "higgsfield", "ba-b", 20, undefined, NOW);
    recordSpend(dir, "higgsfield", "ba-old", 50, 50, new Date("2026-11-20T03:00:00Z"));
    assert.equal(spentThisMonth(dir, "higgsfield", NOW), 48, "actual when known, last month not counted");
    assert.match(checkCredits(dir, "higgsfield", "ba-c", 20, 100, NOW).reason, /monthly limit of 60/);
    assert.equal(checkCredits(dir, "elevenlabs", "ba-c", 15000, 30000, NOW).ok, true);
    assert.deepEqual(drift(dir).map((d) => d.job), [], "28 is within 25% of 25");
    recordSpend(dir, "elevenlabs", "ba-d", 10000, 14000, NOW);
    assert.deepEqual(drift(dir).map((d) => d.job), ["ba-d"]);
    const notices = readFileSync(join(dir, "notify.jsonl"), "utf8").trim().split("\n").filter((l) => l.includes("credits:higgsfield"));
    assert.equal(notices.length, 1, "one phone notice a day per provider");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ElevenLabs balance and plan are read from its API with the key in a header only", async () => {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const account = await elevenLabsAccount("xi-test", async (url, init) => {
    seen.push({ url, headers: init.headers });
    return { ok: true, status: 200, json: async () => ({ tier: "creator", character_count: 12000, character_limit: 100000, next_character_count_reset_unix: 1798502400 }) };
  });
  assert.deepEqual(account, { tier: "creator", used: 12000, limit: 100000, left: 88000, resetsOn: "2026-12-29" });
  assert.deepEqual(seen, [{ url: "https://api.elevenlabs.io/v1/user/subscription", headers: { "xi-api-key": "xi-test" } }]);
  assert.equal(await elevenLabsAccount("k", async () => ({ ok: false, status: 401, json: async () => ({}) })), undefined);
  assert.equal(await elevenLabsAccount("", async () => { throw new Error("not called"); }), undefined);
});
