import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { approvedPlanWarning, markVoiced, newJobs, planVoiceWarning, voiceHolds, voiceRoom } from "../src/aia-studio.ts";
import { decidePlan } from "../src/ai-atlas-planner.ts";

// D-096: the studio checks its limits before it tells the owner the voice is being made, and an approved plan
// that cannot start now says why at once (plan card, Approve answer, studio message).

const NOW = new Date("2026-12-12T05:00:00Z"); // 14:00 Japan time; December plan: 2,000 characters a day, 6,500 for AI Atlas

function setup(chars: number, limits?: object): { dir: string; data: string } {
  const dir = mkdtempSync(join(tmpdir(), "d096-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "events.jsonl"), "");
  const plans = join(dir, "content", "ai-atlas", "plans");
  mkdirSync(plans, { recursive: true });
  const line = "က".repeat(100);
  const plan = { topic: "Phone AI tips", why: "w", hook: "h", lengthSeconds: 80, script: Array.from({ length: chars / 100 }, () => ({ line, screen: "s" })), style: "s", facebookCaption: "c", tiktokCaption: "t" };
  writeFileSync(join(plans, "2026-12-12-tips.json"), JSON.stringify(plan));
  writeFileSync(join(data, "ai-atlas-plans.jsonl"), JSON.stringify({ type: "plan", key: "cccc3333", file: "content/ai-atlas/plans/2026-12-12-tips.md", topic: "Phone AI tips", micros: 1, time: "2026-12-12T04:50:00Z" }) + "\n");
  if (limits) writeFileSync(join(data, "provider-limits.json"), JSON.stringify(limits));
  return { dir, data };
}
const OPEN = { elevenlabs: { maxPerVideo: 2500, monthly: 20000, keepAtLeast: 1000 } };

test("voiceRoom: the same day / month rule the voice job uses", () => {
  const { dir, data } = setup(1000, OPEN);
  try {
    assert.equal(voiceRoom(data, 1000, NOW, 2000, 6500), "ok");
    markVoiced(data, "x", 10, 1500, NOW);
    assert.equal(voiceRoom(data, 1000, NOW, 2000, 6500), "wait");
    assert.equal(voiceRoom(data, 1000, NOW, 9000, 2000), "month");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("nothing in the way: no warning on the card or after Approve", () => {
  const { dir, data } = setup(1000, OPEN);
  try {
    assert.deepEqual(voiceHolds(data, 1000, NOW), []);
    assert.equal(planVoiceWarning(data, "content/ai-atlas/plans/2026-12-12-tips.md", NOW), undefined);
    assert.equal(approvedPlanWarning(data, "cccc3333", NOW), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("today's limit is used: the warning says tomorrow, before Approve and after it", () => {
  const { dir, data } = setup(1000, OPEN);
  try {
    markVoiced(data, "earlier", 10, 1500, NOW);
    const w = planVoiceWarning(data, "content/ai-atlas/plans/2026-12-12-tips.md", NOW);
    assert.ok(w?.startsWith("⚠️"), w);
    assert.match(w!, /မနက်ဖြန်/);
    const answer = decidePlan(data, "cccc3333", "ok", NOW);
    assert.ok(answer.startsWith("✅"));
    assert.match(approvedPlanWarning(data, "cccc3333", NOW) ?? "", /မနက်ဖြန်/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ElevenLabs paused (no limits file): said plainly, and the approved job is held before any message about voicing", () => {
  const { dir, data } = setup(1000);
  try {
    const holds = voiceHolds(data, 1000, NOW);
    assert.deepEqual(holds.map((h) => h.kind), ["paused"]);
    decidePlan(data, "cccc3333", "ok", NOW);
    assert.equal(newJobs(data, NOW).length, 1);
    assert.match(approvedPlanWarning(data, "cccc3333", NOW) ?? "", /ရပ်ထား/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a script over the per-video limit and the month's share are both named", () => {
  const { dir, data } = setup(3000, OPEN);
  try {
    const kinds = voiceHolds(data, 3000, NOW).map((h) => h.kind);
    assert.ok(kinds.includes("video"), kinds.join());
    assert.ok(kinds.includes("wait"), kinds.join());
    markVoiced(data, "a", 1, 6000, new Date("2026-12-03T05:00:00Z"));
    assert.ok(voiceHolds(data, 1000, NOW).some((h) => h.kind === "month"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
