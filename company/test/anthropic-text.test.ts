import assert from "node:assert/strict";
import { test } from "node:test";

test("long answers get a longer call time: the long shot plan (9,000 tokens) is not cut at 30 seconds", async () => {
  const { callTimeoutMs } = await import("../src/anthropic-text.ts");
  assert.equal(callTimeoutMs(400), 46_000);
  assert.equal(callTimeoutMs(9000), 30_000 + 360_000);
  assert.equal(callTimeoutMs(14000), 590_000);
  assert.equal(callTimeoutMs(20000), 600_000, "at most 10 minutes");
});
