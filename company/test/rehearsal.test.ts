import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { rehearse } from "../src/rehearsal.ts";

test("rehearsal: the whole night-run path, plan to phone packages, works end to end with no provider", async () => {
  const { steps, root } = await rehearse();
  try {
    assert.deepEqual(steps.filter((s) => !s.ok).map((s) => `${s.name}: ${s.detail}`), []);
    assert.deepEqual(steps.map((s) => s.name), ["plan", "script", "storyboards", "map specs", "voice", "drafts to review", "phone review and packages"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a video held back by a rule is told to the phone, not only written to the error log", async () => {
  const { steps, root } = await rehearse({ voiceWordsPerSecond: 1.1 }); // a very slow voice: the long video runs over 15 minutes
  try {
    assert.equal(steps.find((s) => s.name === "drafts to review")!.ok, false);
    const notices = readFileSync(join(root, "company", "data", "notify.jsonl"), "utf8");
    assert.match(notices, /"kind":"review_blocked"[^\n]*\(youtube\)[^\n]*Review မပို့ရသေးပါ[^\n]*Too long/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
