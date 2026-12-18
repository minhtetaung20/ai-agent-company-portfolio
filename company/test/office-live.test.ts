import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { clearBusy, setBusy } from "../src/activity.ts";
import { logTalk } from "../src/conversation.ts";
import { officeLive, studioVideoFile } from "../src/office-live.ts";

// D-088: the 3D office and its control room show only what the company's own logs say.

const NOW = new Date("2026-12-09T09:00:00Z");

function setup(): { dir: string; data: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "live-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  const plans = join(dir, "content", "ai-atlas", "plans");
  mkdirSync(plans, { recursive: true });
  writeFileSync(join(plans, "p.json"), JSON.stringify({ topic: "Topic A", why: "", hook: "h", lengthSeconds: 75, script: [{ line: "l1", screen: "s1" }], style: "", facebookCaption: "", tiktokCaption: "" }));
  writeFileSync(join(data, "ai-atlas-plans.jsonl"), [{ type: "plan", key: "aaaa1111", file: "content/ai-atlas/plans/p.md", topic: "Topic A", micros: 1, time: "2026-12-09T08:00:00Z" }].map((r) => JSON.stringify(r)).join("\n") + "\n");
  return { dir, data, log };
}

test("an empty company gives every agent an honest idle line and empty lists", () => {
  const dir = mkdtempSync(join(tmpdir(), "live-empty-"));
  try {
    const data = join(dir, "company", "data");
    mkdirSync(data, { recursive: true });
    const live = officeLive(join(data, "events.jsonl"), data, NOW) as { agents: Record<string, { state: string; text: string }>; pipeline: unknown[]; plans: unknown[]; uploads: { youtube: boolean; facebook: boolean } };
    assert.equal(live.agents.Chief!.state, "idle");
    assert.equal(live.agents.Director!.text, "Waiting for an approved plan");
    assert.deepEqual([live.pipeline.length, live.plans.length], [0, 0]);
    assert.deepEqual(live.uploads, { youtube: false, facebook: false });
    assert.equal(Object.keys(live.agents).length, 16);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agents follow real work: a waiting plan, a talk, a studio job and its video", () => {
  const { dir, data, log } = setup();
  try {
    logTalk(data, "owner", "hello", new Date(NOW.getTime() - 20_000));
    let live = officeLive(log, data, NOW) as { agents: Record<string, { state: string; text: string }>; plans: { topic: string; decision: string; lines: unknown[] }[]; events: { lane: string }[] };
    assert.equal(live.agents.Chief!.state, "thinking", "the owner wrote 20 seconds ago");
    assert.equal(live.agents.Strategist!.state, "waiting");
    assert.match(live.agents.Strategist!.text, /Topic A/);
    assert.deepEqual([live.plans[0]!.decision, live.plans[0]!.lines.length], ["waiting", 1]);
    assert.ok(live.events.some((e) => e.lane === "chief") && live.events.some((e) => e.lane === "plan"));

    writeFileSync(join(data, "aia-studio.jsonl"), [{ type: "job", id: "test-1", planKey: "aaaa1111", topic: "Topic A", planFile: "content/ai-atlas/plans/p.md", time: "2026-12-09T08:50:00Z", test: true }].map((r) => JSON.stringify(r)).join("\n") + "\n");
    live = officeLive(log, data, NOW) as typeof live;
    assert.equal(live.agents.Voice!.state, "working");
    assert.equal(live.agents.Voice!.text, "Recording the test voice");
    assert.equal(live.agents.Editor!.state, "idle");

    setBusy("analysis-ai-atlas", "x");
    assert.equal((officeLive(log, data, NOW) as typeof live).agents.Analyst!.state, "working");
    clearBusy("analysis-ai-atlas");

    assert.equal(studioVideoFile(data, "test-1"), undefined);
    const work = join(dir, "content", "ai-atlas", "work", "test-1");
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "TEST.mp4"), "x");
    assert.match(studioVideoFile(data, "test-1")!, /TEST\.mp4$/);
    assert.equal(studioVideoFile(data, "../../x"), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the office scripts stay local and read only", () => {
  for (const name of ["office-interior.js", "office-console.js"]) {
    const text = readFileSync(fileURLToPath(new URL(`../public/${name}`, import.meta.url)), "utf8");
    assert.equal(/https?:\/\//.test(text), false, name);
    assert.equal(/method:\s*"POST"|\.submit\(|XMLHttpRequest/.test(text), false, name);
  }
});
