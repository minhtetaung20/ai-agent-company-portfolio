import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { startOfficeServer } from "../src/office-server.ts";
import type { ScriptRequest } from "../src/script-desk.ts";
import { StudioError, buildStoryboard, higgsfieldProvider, mediaFor, mockAll, parseShotPlan, renderStoryboardPage, studioPaths } from "../src/video-studio.ts";

const REQUEST: ScriptRequest = { requestId: "ba-test-001", channelKey: "battle-atlas", topic: "Salsu <612>", facts: "", targetSeconds: 70, maxUsd: "0.10", approvedBy: "owner", test: true };
const PLAN = [
  "Shot plan",
  "",
  "Shot 1 | 0-3 | globe | 305,000 | Realistic globe zooming to East Asia",
  "Shot 2 | 3-30 | cinematic clip | Fortress | Goguryeo stone fortress at dusk, soldiers on walls",
  "Shot 3 | 30-50 | portrait card | Eulji Mundeok | Ink portrait of a Goguryeo general in armour",
  "Shot 4 | 50-72 | map arrows | Retreat | Ink-wash map with red arrows reversing north",
].join("\n");
const WRITER = ["Title: T", "Narration:", "1. One.", "2. Two.", "3. Three.", "4. <Four>.", "Caption: c"].join("\n");

test("shot plans are read line by line and each shot gets its narration and medium", () => {
  const shots = parseShotPlan(PLAN);
  assert.equal(shots.length, 4);
  assert.deepEqual(shots.map((s) => s.media), ["map", "clip", "image", "map"]);
  assert.equal(mediaFor("paper-cutout animation"), "image");
  const board = buildStoryboard(REQUEST, new Map([["shot_planner", PLAN], ["scriptwriter", WRITER]]), new Date("2026-11-28T06:00:00Z"));
  assert.equal(board.shots[3]?.narration, "<Four>.");
  assert.equal(board.totalSeconds, 72);
  assert.deepEqual(board.counts, { map: 2, image: 1, clip: 1 });
  assert.deepEqual(board.checks, ["Storyboard OK."]);
  assert.equal(board.creditsUsed, 0);
});

test("checks catch a slow hook, a short video, gaps and a line mismatch", () => {
  const plan = ["Shot 1 | 0-8 | globe | a | Realistic globe zooming in", "Shot 2 | 9-40 | map zoom | b | Ink map zoom on the region"].join("\n");
  const board = buildStoryboard(REQUEST, new Map([["shot_planner", plan], ["scriptwriter", WRITER]]), new Date());
  const all = board.checks.join(" ");
  assert.match(all, /2 shots for 4 narration lines/);
  assert.match(all, /needs more than 60 s/);
  assert.match(all, /hook needs a change within 3 s/);
  assert.match(all, /Gap or overlap between shot 1 and shot 2/);
});

test("the Higgsfield provider refuses before any call, and mock-all will not run another provider", async () => {
  const shot = parseShotPlan(PLAN)[0]!;
  await assert.rejects(higgsfieldProvider.makeShot({ ...shot, narration: "" }), StudioError);
  await assert.rejects(mockAll(studioPaths("/nowhere/data/events.jsonl"), new Date(), higgsfieldProvider), /Only the mock studio/);
});

function setup(): { dir: string; events: string } {
  const dir = mkdtempSync(join(tmpdir(), "studio-"));
  const data = join(dir, "company", "data");
  mkdirSync(join(data, "script-requests"), { recursive: true });
  const events = join(data, "events.jsonl");
  writeFileSync(events, "");
  writeFileSync(join(data, "script-requests", "ba-test-001.json"), JSON.stringify(REQUEST));
  writeFileSync(join(data, "script-requests", "ba-test-002.json"), JSON.stringify({ ...REQUEST, requestId: "ba-test-002" }));
  const role = (r: string, text: string) => JSON.stringify({ recordType: "script_role", requestId: "ba-test-001", role: r, time: "2026-11-28T05:00:00Z", mode: "live", text, inputTokens: 1, outputTokens: 1, costMicros: "10" });
  writeFileSync(join(data, "scripts.jsonl"), [role("scriptwriter", WRITER), role("shot_planner", PLAN), JSON.stringify({ recordType: "script_done", requestId: "ba-test-001", time: "2026-11-28T05:01:00Z", mode: "live", outputFile: "x", costMicros: "20" })].join("\n") + "\n");
  return { dir, events };
}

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

test("mock-all writes storyboards only for written scripts, and the office serves them", async () => {
  const { dir, events } = setup();
  try {
    const lines = await mockAll(studioPaths(events), new Date("2026-11-28T06:00:00Z"));
    assert.match(lines[0]!, /ba-test-001: storyboard, 4 shots \(2 map, 1 image, 1 clip\), 72 s, 0 credits/);
    assert.match(lines[1]!, /ba-test-002: skipped, no written script yet/);
    assert.match(readFileSync(join(dir, "company", "data", "studio.jsonl"), "utf8"), /"creditsUsed":0/);
    const running = await startOfficeServer({ filePath: events });
    try {
      const list = await fetchPage(`${running.origin}/studio`);
      assert.equal(list.status, 200);
      assert.match(list.body, /Salsu &lt;612&gt;/);
      const one = await fetchPage(`${running.origin}/studio/ba-test-001`);
      assert.equal(one.status, 200);
      assert.ok(one.body.includes("&lt;Four&gt;."));
      assert.ok(!one.body.includes("<Four>"));
      assert.equal((await fetchPage(`${running.origin}/studio/..%2Fscripts`)).status, 404);
      const state = JSON.parse((await fetchPage(`${running.origin}/office-state.json`)).body) as { desk: { storyboards: { shots: number }[] } };
      assert.equal(state.desk.storyboards[0]?.shots, 4);
    } finally {
      await running.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a storyboard page escapes every field", () => {
  const board = buildStoryboard({ ...REQUEST, topic: `<script>x</script>` }, new Map([["shot_planner", PLAN.replace("Fortress", "<img src=x>")], ["scriptwriter", WRITER]]), new Date());
  const page = renderStoryboardPage(board);
  assert.ok(!page.includes("<script>x"));
  assert.ok(!page.includes("<img src=x>"));
});
