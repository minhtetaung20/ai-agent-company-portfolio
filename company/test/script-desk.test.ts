import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import {
  SCRIPT_ROLES,
  ScriptDeskError,
  readScriptLog,
  runPending,
  runScriptRequest,
  scriptPrompt,
  validateScriptRequest,
  type ScriptRequest,
} from "../src/script-desk.ts";

const REQUEST: ScriptRequest = {
  requestId: "ba-test-001",
  channelKey: "battle-atlas",
  topic: "Battle of Salsu, 612",
  facts: "Goguryeo general Eulji Mundeok against the Sui army.",
  targetSeconds: 70,
  maxUsd: "0.10",
  approvedBy: "owner",
  test: true,
};

function temp(): string {
  return mkdtempSync(join(tmpdir(), "script-desk-"));
}

function reply(text: string, input = 500, output = 200, stop = "end_turn"): string {
  return JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: stop, content: [{ type: "text", text }], usage: { input_tokens: input, output_tokens: output } });
}

test("requests are checked: channel, length over 60 seconds, ceiling, owner approval", () => {
  assert.deepEqual(validateScriptRequest({ ...REQUEST }), REQUEST);
  assert.throws(() => validateScriptRequest({ ...REQUEST, channelKey: "capy-chapters" }), /no script style/);
  assert.throws(() => validateScriptRequest({ ...REQUEST, targetSeconds: 60 }), /longer than 60 seconds/);
  assert.throws(() => validateScriptRequest({ ...REQUEST, maxUsd: "0.51" }), /at most 0.50/);
  assert.throws(() => validateScriptRequest({ ...REQUEST, maxUsd: "0.00" }), /above 0/);
  assert.throws(() => validateScriptRequest({ ...REQUEST, approvedBy: "claude" }), /owner/);
  assert.throws(() => validateScriptRequest({ ...REQUEST, extra: 1 }), /not a known field/);
});

test("prompts carry the channel rules and earlier sections", () => {
  const first = scriptPrompt(REQUEST, "historian", new Map());
  assert.match(first, /satellite-style globe/);
  assert.match(first, /longer than 60 seconds/);
  const writer = scriptPrompt(REQUEST, "scriptwriter", new Map([["historian", "FACTS-HERE"]]));
  assert.match(writer, /FACTS-HERE/);
  assert.match(writer, /154 to 182 words/);
  assert.match(scriptPrompt(REQUEST, "translator", new Map([["scriptwriter", "NARRATION"]])), /Burmese/);
});

test("a mock run is free, writes a test package, and does not count as the live run", async () => {
  const dir = temp();
  try {
    const log = join(dir, "scripts.jsonl");
    const result = await runScriptRequest({ request: REQUEST, logFile: log, outputDir: join(dir, "out"), live: false });
    assert.equal(result.status, "done");
    assert.equal(result.spent, "0.00");
    const page = readFileSync(result.outputFile!, "utf8");
    assert.match(page, /TEST RUN — not final, do not post/);
    for (const title of ["Fact sheet", "English narration", "Shot plan", "Burmese narration"]) assert.match(page, new RegExp(`## ${title}`));
    assert.ok(result.outputFile!.endsWith(".mock.md"));
    assert.equal((await runScriptRequest({ request: REQUEST, logFile: log, outputDir: join(dir, "out"), live: false })).status, "already-done");
    await assert.rejects(runScriptRequest({ request: REQUEST, logFile: log, outputDir: join(dir, "out"), live: true }), ScriptDeskError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a live run sends the key only in the header, spends inside the ceiling, and writes the package", async () => {
  const dir = temp();
  try {
    const seen: string[] = [];
    const result = await runScriptRequest({
      request: REQUEST,
      logFile: join(dir, "scripts.jsonl"),
      outputDir: join(dir, "out"),
      live: true,
      apiKey: "sk-secret",
      transport: async (call) => {
        assert.equal(call.headers["x-api-key"], "sk-secret");
        assert.ok(!call.body.includes("sk-secret"));
        seen.push(call.body);
        return { status: 200, body: reply(`text ${seen.length}`) };
      },
    });
    assert.equal(result.status, "done");
    assert.equal(seen.length, SCRIPT_ROLES.length - 1, "a short video skips the clip editor");
    // 4 calls × (500 × 2 + 200 × 10) micros = 12,000 micros → 0.02 USD rounded up to the cent.
    assert.equal(result.spent, "0.02");
    assert.ok(result.outputFile!.endsWith("ba-test-001.md"));
    assert.ok(!readFileSync(join(dir, "scripts.jsonl"), "utf8").includes("sk-secret"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a cut-off reply is charged, the run stops without retrying, and the next run resumes", async () => {
  const dir = temp();
  try {
    const log = join(dir, "scripts.jsonl");
    let calls = 0;
    const first = await runScriptRequest({
      request: REQUEST, logFile: log, outputDir: join(dir, "out"), live: true, apiKey: "k",
      transport: async () => {
        calls += 1;
        return { status: 200, body: calls === 2 ? reply("cut", 600, 900, "max_tokens") : reply("ok") };
      },
    });
    assert.equal(first.status, "stopped");
    assert.match(first.reason ?? "", /cut off/);
    assert.equal(calls, 2);
    const records = readScriptLog(log);
    assert.ok(records.some((record) => record.recordType === "script_charge" && record.role === "scriptwriter"));
    let resumed = 0;
    const second = await runScriptRequest({
      request: REQUEST, logFile: log, outputDir: join(dir, "out"), live: true, apiKey: "k",
      transport: async () => { resumed += 1; return { status: 200, body: reply("ok") }; },
    });
    assert.equal(second.status, "done");
    assert.equal(resumed, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the run stops before a call that could pass the ceiling", async () => {
  const dir = temp();
  try {
    let calls = 0;
    const result = await runScriptRequest({
      request: { ...REQUEST, maxUsd: "0.02" }, logFile: join(dir, "scripts.jsonl"), outputDir: join(dir, "out"), live: true, apiKey: "k",
      transport: async () => { calls += 1; return { status: 200, body: reply("ok") }; },
    });
    assert.equal(result.status, "stopped");
    assert.match(result.reason ?? "", /ceiling/);
    assert.ok(calls < SCRIPT_ROLES.length - 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run-pending skips bad request files and refuses live without a key", async () => {
  const dir = temp();
  try {
    const requests = join(dir, "requests");
    mkdirSync(requests);
    writeFileSync(join(requests, "a.json"), JSON.stringify(REQUEST));
    writeFileSync(join(requests, "b.json"), JSON.stringify({ ...REQUEST, requestId: "bad", targetSeconds: 30 }));
    const dirs = { requests, log: join(dir, "scripts.jsonl"), output: join(dir, "out") };
    const mock = await runPending({}, dirs);
    assert.match(mock[0]!, /ba-test-001: done, spent 0.00 USD/);
    assert.match(mock[1]!, /b.json: not run/);
    const live = await runPending({ TEXT_RUN_MODE: "live" }, dirs);
    assert.match(live[0]!, /key is missing/);
    assert.ok(!existsSync(join(dir, "out", "ba-test-001.md")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Windows starter uses the stored key, never prints it, and removes it", () => {
  const script = readFileSync(new URL("../../scripts/write-script.ps1", import.meta.url), "utf8");
  assert.match(script, /Get-CapyStoredKey/);
  assert.match(script, /Remove-Item Env:CAPY_TEXT_RUN_KEY/);
  assert.ok(!/Write-Host[^\n]*CAPY_TEXT_RUN_KEY/.test(script));
  assert.ok(!/Write-Host[^\n]*\$plain/.test(script));
  assert.ok(!script.includes("ANTHROPIC_API_KEY ="));
  const starter = readFileSync(new URL("../../tools/write-script.cmd", import.meta.url), "utf8");
  assert.match(starter, /scripts\\write-script\.ps1/);
});
