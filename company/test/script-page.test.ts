import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { startOfficeServer } from "../src/office-server.ts";
import { narrationWordCount, packageChecks, renderPackage, type ScriptRequest } from "../src/script-desk.ts";
import { renderScriptList, renderScriptPackage, scriptPaths } from "../src/script-page.ts";

const REQUEST: ScriptRequest = { requestId: "ba-test-001", channelKey: "battle-atlas", topic: "Salsu <612>", facts: "", targetSeconds: 70, maxUsd: "0.10", approvedBy: "owner", test: true };

function narration(lines: number, wordsPerLine: number): string {
  const body = Array.from({ length: lines }, (_, index) => `${index + 1}. ${Array.from({ length: wordsPerLine }, () => "word").join(" ")}`);
  return ["Title: T", "Hook: H", "Narration:", ...body, "Caption: not counted here", "Hashtags: #a"].join("\n");
}

test("narration words are counted from the numbered lines only", () => {
  assert.equal(narrationWordCount(narration(12, 14)), 168);
  assert.equal(narrationWordCount("no narration"), 0);
});

test("checks flag a narration that runs too long and a Burmese line mismatch", () => {
  const long = new Map([["scriptwriter", narration(14, 18)], ["translator", "1. a\n2. b"]] as const);
  const checks = packageChecks(REQUEST, long);
  assert.match(checks[0]!, /Too long: 252 words, about 105 s/);
  assert.match(checks[1]!, /Burmese has 2 lines, English has 14/);
  const good = new Map([["scriptwriter", narration(12, 14)], ["translator", narration(12, 3).split("\n").filter((l) => /^\d/.test(l)).join("\n")]] as const);
  assert.deepEqual(packageChecks(REQUEST, good), ["Length OK: 168 words, about 70 s."]);
});

function setup(): { dir: string; events: string } {
  const dir = mkdtempSync(join(tmpdir(), "script-page-"));
  const data = join(dir, "company", "data");
  mkdirSync(join(data, "script-requests"), { recursive: true });
  const events = join(data, "events.jsonl");
  writeFileSync(events, "");
  writeFileSync(join(data, "script-requests", "ba-test-001.json"), JSON.stringify(REQUEST));
  writeFileSync(join(data, "script-requests", "broken.json"), "{");
  const out = join(dir, "content", "battle-atlas", "scripts");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "ba-test-001.md"), renderPackage(REQUEST, new Map([["scriptwriter", narration(12, 14)]]), "live", "0.08"));
  writeFileSync(join(data, "scripts.jsonl"), `${JSON.stringify({ recordType: "script_role", requestId: "ba-test-001", role: "historian", time: "2026-11-28T05:00:00Z", mode: "live", text: "x", inputTokens: 1, outputTokens: 1, costMicros: "80000" })}\n${JSON.stringify({ recordType: "script_done", requestId: "ba-test-001", time: "2026-11-28T05:01:00Z", mode: "live", outputFile: "x", costMicros: "80000" })}\n`);
  return { dir, events };
}

test("the list shows state, spend and broken files; a package page escapes its text", () => {
  const { dir, events } = setup();
  try {
    const paths = scriptPaths(events);
    const list = renderScriptList(paths);
    assert.match(list, /Written/);
    assert.match(list, /0\.08 USD/);
    assert.match(list, /Salsu &lt;612&gt;/);
    assert.match(list, /could not be read/);
    const one = renderScriptPackage(paths, "ba-test-001")!;
    assert.match(one, /Length OK/);
    assert.ok(!one.includes("<612>"));
    assert.equal(renderScriptPackage(paths, "../secret"), undefined);
    assert.equal(renderScriptPackage(paths, "missing"), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function fetchPage(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    get(url, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
    }).on("error", reject);
  });
}

test("the office serves /scripts and one package, and 404s a bad id", async () => {
  const { dir, events } = setup();
  const running = await startOfficeServer({ filePath: events });
  try {
    assert.equal((await fetchPage(`${running.origin}/scripts`)).status, 200);
    const one = await fetchPage(`${running.origin}/scripts/ba-test-001`);
    assert.equal(one.status, 200);
    assert.match(one.body, /English narration/);
    assert.equal((await fetchPage(`${running.origin}/scripts/%E0%A4%A`)).status, 404);
    assert.equal((await fetchPage(`${running.origin}/scripts/..%2Fevents`)).status, 404);
  } finally {
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
