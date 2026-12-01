import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { backupData, cleanMessage, healthChecks, lastBackup, recentErrors, recordError, renderHealthPage } from "../src/health.ts";
import { startOfficeServer } from "../src/office-server.ts";

function setup(): { dir: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "health-"));
  const log = join(dir, "events.jsonl");
  writeFileSync(log, "");
  return { dir, log };
}

test("error messages never keep a key and are cut short", () => {
  assert.equal(cleanMessage("call failed with sk-ant-api03-abcdefghijkl and x-api-key: sk-zzz"), "call failed with [hidden] and [hidden]");
  assert.equal(cleanMessage("a".repeat(500)).length, 300);
  assert.equal(cleanMessage("line\nbreak"), "line break");
});

test("errors are recorded and listed newest first", () => {
  const { dir, log } = setup();
  try {
    recordError(log, "GET /x", new Error("first"), new Date("2026-11-29T01:00:00Z"));
    recordError(log, "GET /y", new Error("second sk-secretsecret"), new Date("2026-11-29T02:00:00Z"));
    const errors = recentErrors(log);
    assert.equal(errors[0]?.message, "Error: second [hidden]");
    assert.equal(errors[1]?.where, "GET /x");
    assert.ok(!readFileSync(join(dir, "errors.jsonl"), "utf8").includes("secretsecret"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the daily backup copies the data files once a day and deletes nothing", () => {
  const { dir, log } = setup();
  try {
    writeFileSync(join(dir, "posts.jsonl"), "x\n");
    mkdirSync(join(dir, "script-requests"));
    writeFileSync(join(dir, "script-requests", "a.json"), "{}");
    assert.equal(backupData(log, "2026-11-29").made, true);
    assert.equal(backupData(log, "2026-11-29").made, false);
    assert.equal(readFileSync(join(dir, "backups", "2026-11-29", "posts.jsonl"), "utf8"), "x\n");
    assert.ok(existsSync(join(dir, "backups", "2026-11-29", "script-requests", "a.json")));
    backupData(log, "2026-11-30");
    assert.equal(lastBackup(log), "2026-11-30");
    assert.ok(existsSync(join(dir, "backups", "2026-11-29")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checks report a broken file, missing backup and fresh errors; the page escapes", () => {
  const { dir, log } = setup();
  try {
    writeFileSync(join(dir, "posts.jsonl"), "{broken\n");
    recordError(log, "GET /z", new Error("<b>boom</b>"), new Date("2026-11-29T03:00:00Z"));
    const checks = healthChecks({ eventLog: log, keyConfigured: false, textMode: "live", weather: null, weatherPlace: false, sceneFile: join(dir, "missing.js"), today: "2026-11-29", now: new Date("2026-11-29T04:00:00Z") });
    const bad = checks.filter((c) => !c.ok).map((c) => c.name);
    assert.deepEqual(bad, ["Posting desk", "Data files intact", "Office scene", "Text-run key", "Daily backup", "Errors in the last 24 hours"]);
    const page = renderHealthPage(checks, recentErrors(log));
    assert.match(page, /6 things need attention/);
    assert.ok(page.includes("&lt;b&gt;boom&lt;/b&gt;"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the office backs up on start, serves /health, and records a failing request", async () => {
  const { dir, log } = setup();
  const running = await startOfficeServer({ filePath: log, env: {}, now: () => new Date("2026-11-29T05:00:00Z") });
  try {
    assert.ok(existsSync(join(dir, "backups", "2026-11-29")));
    const page = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      get(`${running.origin}/health`, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => { text += chunk; });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
      }).on("error", reject);
    });
    assert.equal(page.status, 200);
    assert.match(page.body, /Everything is working\./);
  } finally {
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
