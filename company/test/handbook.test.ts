import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { bufferLine } from "../src/content-plan.ts";
import { aiAtlasHandbook, analysisHandbook, chiefHandbook, HANDBOOK_FILE, section } from "../src/handbook.ts";

const SAMPLE = [
  "# Handbook",
  "## 0. Summary",
  "Owner summary line.",
  "## 2. Battle Atlas — channel definition",
  "BA intro.",
  "### 2.1 Formats",
  "Long videos.",
  "### 2.4 Long-video pipeline",
  "Pipeline steps.",
  "## 3. AI Atlas Myanmar — channel definition",
  "AIA definition.",
  "## 4. Publishing",
  "Evening posts.",
  "### 4.1 Facebook",
  "Composer steps.",
  "## 5. Analytics",
  "Numbers.",
  "**Lessons → rules:**",
  "1. Post every day.",
  "## 6. Budget",
  "### 6.1 Higgsfield credit protocol",
  "Estimate first.",
  "## 8. Incidents",
  "8.10 buffer.",
  "## 9. Owner rules",
  "**Content**",
  "7. TikTok > 60 s.",
  "**Money & files**",
  "20. No spend without approval.",
  "## 10. Roadmap",
  "Later.",
].join("\n");

function withFile(fn: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "hb-"));
  try {
    const file = join(dir, "h.md");
    writeFileSync(file, SAMPLE, "utf8");
    fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("D-090: sections are cut at the next heading of the same level, subsections included", () => {
  withFile((file) => {
    assert.equal(section("0", file), "Owner summary line.");
    assert.match(section("2", file), /BA intro[\s\S]*Long videos[\s\S]*Pipeline steps/);
    assert.equal(section("6.1", file), "Estimate first.");
    assert.equal(section("7", file), "");
    assert.equal(section("0", join(file, "..", "missing.md")), "");
  });
});

test("D-090: each agent gets its part of the handbook", () => {
  withFile((file) => {
    const chief = chiefHandbook(file);
    for (const part of ["Owner summary line.", "TikTok > 60 s", "No spend without approval", "8.10 buffer", "Estimate first"]) assert.ok(chief.includes(part), part);
    assert.ok(!chief.includes("Pipeline steps"));
    const aia = aiAtlasHandbook(file);
    assert.ok(aia.includes("AIA definition.") && aia.includes("Post every day") && aia.includes("TikTok > 60 s"));
    assert.ok(!aia.includes("No spend without approval"), "only the content rules go to the planner");
    const ba = analysisHandbook("battle-atlas", file);
    assert.ok(ba.includes("BA intro.") && ba.includes("Long videos.") && !ba.includes("Pipeline steps") && ba.includes("Evening posts.") && !ba.includes("Composer steps"));
    assert.ok(analysisHandbook("ai-atlas", file).includes("AIA definition."));
  });
});

// the handbook is private: the public portfolio has no copy, so this one is skipped there
test("D-090: the real handbook is in the repo and every agent gets a non-empty, bounded part", { skip: !existsSync(HANDBOOK_FILE) }, () => {
  const chief = chiefHandbook(HANDBOOK_FILE);
  assert.ok(chief.length > 1000 && chief.length <= 12002, String(chief.length));
  assert.match(chief, /Public/);
  assert.ok(aiAtlasHandbook(HANDBOOK_FILE).length > 500);
  assert.ok(analysisHandbook("battle-atlas", HANDBOOK_FILE).length > 500);
});

test("D-090: the morning brief warns when fewer than 3 days of posts are ready (handbook 8.10)", () => {
  const now = new Date("2026-12-10T00:00:00Z"); // 09:00 JST
  assert.match(bufferLine(now, []), /^⚠️/);
  assert.match(bufferLine(now, ["2026-12-11T21:30", "2026-12-09T21:30"]), /^⚠️ အသင့် post 1 ခုပဲ \(2026-12-11 အထိ\)/);
  assert.match(bufferLine(now, ["2026-12-11T21:30", "2026-12-13T21:30"]), /^• အသင့် post 2 ခု \(2026-12-13 အထိ\)/);
});
