import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import { qcFor, qcLine, qcPending, runQc } from "../src/qc.ts";
import { createPackage } from "../src/review.ts";

const NOW = new Date("2026-12-05T06:00:00Z");

test("quality check: off by default; when on, reads script, thumbnail and caption once and puts one line on the card", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qc-"));
  try {
    const data = join(dir, "company", "data");
    const content = join(dir, "content", "battle-atlas");
    mkdirSync(data, { recursive: true });
    mkdirSync(join(content, "drafts"), { recursive: true });
    mkdirSync(join(content, "scripts"), { recursive: true });
    const log = join(data, "events.jsonl");
    writeFileSync(log, "");
    writeFileSync(join(content, "drafts", "ba-x.mp4"), Buffer.alloc(10));
    writeFileSync(join(content, "drafts", "ba-x.thumb.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    writeFileSync(join(content, "scripts", "ba-x.md"), "# ba-x\n\n## English narration\n\nTitle: The Fall\n1. In 668 the city fell.\n\n## Shot plan\n\nShot 1 | 0-5 | globe | x | y\n");
    const view = createPackage(data, { requestId: "ba-x", platform: "youtube", publishAt: "2026-12-06T23:00", caption: "It fell in one day!" }, NOW);
    assert.equal(qcPending(data, view, true, NOW), false, "off without settings");
    writeFileSync(join(data, "qc-settings.json"), JSON.stringify({ enabled: true, dailyCapUsd: "0.30" }));
    assert.equal(qcPending(data, view, false, NOW), false, "off without the key");
    assert.equal(qcPending(data, view, true, NOW), true);
    const bodies: string[] = [];
    const transport = async (r: { body: string }) => {
      bodies.push(r.body);
      return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text: '{"verdict":"check","notes":["Caption: \\"one day\\" က မှန်ကန်မှု မရှိ — siege က လများစွာ ကြာခဲ့"]}' }], usage: { input_tokens: 2500, output_tokens: 80 } }) };
    };
    const r = await runQc(log, view, { apiKey: "k", transport, now: NOW });
    assert.equal(r.verdict, "check");
    const sent = JSON.parse(bodies[0]!) as { messages: { content: { type: string; text?: string }[] }[] };
    assert.equal(sent.messages[0]!.content[0]!.type, "image", "the thumbnail is looked at");
    assert.match(sent.messages[0]!.content[1]!.text!, /In 668 the city fell[\s\S]*Shot plan/);
    assert.match(qcLine(data, view.id), /QC ⚠️[\s\S]*one day/);
    assert.equal(qcPending(data, view, true, NOW), false, "done once");
    assert.equal(qcFor(data, view.id)!.micros, 2500 * 2 + 80 * 10);
    writeFileSync(join(data, "qc-settings.json"), JSON.stringify({ enabled: true, dailyCapUsd: "0.01" }));
    const v2 = createPackage(data, { requestId: "ba-x", platform: "tiktok", publishAt: "2026-12-07T09:00", caption: "x" }, NOW);
    assert.equal((await runQc(log, v2, { apiKey: "k", transport, now: NOW })).verdict, "skipped", "daily limit");
    assert.equal(bodies.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
