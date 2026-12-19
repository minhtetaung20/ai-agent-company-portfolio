import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { DailyError, dailyPaths, planDay, validateSettings, validateTopic } from "../src/daily.ts";
import { scriptPrompt } from "../src/script-desk.ts";

const topic = (id: string) => ({ topicId: id, channelKey: "battle-atlas", topic: `Topic ${id}`, facts: "", targetSeconds: 70, approvedBy: "owner" });

function setup(settings: unknown, topics: unknown[]): { dir: string; paths: ReturnType<typeof dailyPaths> } {
  const dir = mkdtempSync(join(tmpdir(), "daily-"));
  const data = join(dir, "data");
  mkdirSync(data);
  const paths = dailyPaths(join(data, "events.jsonl"));
  writeFileSync(paths.settings, JSON.stringify(settings));
  writeFileSync(paths.topics, JSON.stringify(topics));
  return { dir, paths };
}

test("settings and topics are checked", () => {
  assert.throws(() => validateSettings({ scriptsPerDay: 9, maxUsdPerScript: "0.10", dailyCapUsd: "0.30", test: true }), DailyError);
  assert.throws(() => validateSettings({ scriptsPerDay: 1, maxUsdPerScript: "0.90", dailyCapUsd: "0.30", test: true }), /at most 0.50/);
  assert.throws(() => validateTopic({ ...topic("a"), approvedBy: "claude" }), /owner/);
  assert.throws(() => validateTopic({ ...topic("a"), targetSeconds: 45 }), /longer than 60/);
});

test("a day plans the next topics once, inside the scripts-per-day count and the daily cap", () => {
  const { dir, paths } = setup({ scriptsPerDay: 3, maxUsdPerScript: "0.10", dailyCapUsd: "0.20", test: true }, [topic("a"), topic("b"), topic("c")]);
  try {
    const first = planDay(paths, "2026-12-01");
    assert.deepEqual(first, ["planned ba-a-20261201 (ceiling 0.10 USD)", "planned ba-b-20261201 (ceiling 0.10 USD)", "stopped: the daily cap 0.20 USD is used"]);
    assert.deepEqual(planDay(paths, "2026-12-01"), ["stopped: the daily cap 0.20 USD is used"]);
    assert.deepEqual(planDay(paths, "2026-12-02"), ["planned ba-c-20261202 (ceiling 0.10 USD)"]);
    assert.deepEqual(planDay(paths, "2026-12-03"), ["no new topics in the queue"]);
    assert.equal(readdirSync(paths.requests).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without settings nothing is planned", () => {
  const dir = mkdtempSync(join(tmpdir(), "daily-"));
  try {
    assert.deepEqual(planDay(dailyPaths(join(dir, "events.jsonl")), "2026-12-01"), ["no daily settings: nothing planned"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the shot planner is told to hook within 3 seconds and to end on the target", () => {
  const prompt = scriptPrompt({ requestId: "x", channelKey: "battle-atlas", topic: "T", facts: "", targetSeconds: 70, maxUsd: "0.10", approvedBy: "owner", test: true }, "shot_planner", new Map());
  assert.match(prompt, /Shot 1 runs from 0 to at most 3 seconds/);
  assert.match(prompt, /last shot ends at 70 seconds/);
});

test("the daily starter plans, writes and storyboards, and handles the key like write-script", async () => {
  const { readFileSync } = await import("node:fs");
  const script = readFileSync(new URL("../../scripts/daily.ps1", import.meta.url), "utf8");
  assert.ok(script.indexOf("daily.ts") < script.indexOf("script-desk.ts") && script.indexOf("script-desk.ts") < script.indexOf("video-studio.ts"));
  assert.match(script, /Get-CapyStoredKey/);
  assert.match(script, /Remove-Item Env:CAPY_TEXT_RUN_KEY/);
  assert.ok(!/Write-Host[^\n]*\$plain/.test(script));
  assert.match(readFileSync(new URL("../../tools/daily.cmd", import.meta.url), "utf8"), /scripts\\daily\.ps1/);
});
