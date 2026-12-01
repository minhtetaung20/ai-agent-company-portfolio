import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import { setMonthlyBudget } from "../src/budget.ts";
import { coverageProblems, mapPlannerPaths, mapPrompt, planMaps, ruleSpec, type Board } from "../src/map-planner.ts";
import { apiSpendByDay } from "../src/money.ts";

const BOARD: Board = {
  requestId: "ba-test-009",
  topic: "Battle of Myeongnyang, 1597: thirteen ships",
  shots: [
    { number: 1, start: 0, end: 3, media: "map", type: "globe", onScreen: "\"13 vs 133\"", prompt: "globe to Korea", narration: "Thirteen ships." },
    { number: 2, start: 3, end: 10, media: "image", type: "portrait card", onScreen: "Yi Sun-sin", prompt: "portrait", narration: "Admiral Yi." },
    { number: 3, start: 10, end: 17, media: "map", type: "map arrows", onScreen: "Myeongnyang Strait", prompt: "red arrow into strait", narration: "The Japanese fleet entered the strait." },
  ],
};

const GOOD = {
  requestId: "ba-test-009",
  header: { date: "1597", title: "THE BATTLE OF MYEONGNYANG", sub: "JOSEON VS JAPAN" },
  regions: { joseon: { color: "blue", polygons: [[[124.5, 33], [124.5, 38.5], [129.6, 38.5], [129.6, 35], [127, 34]]] } },
  shots: [
    { number: 1, seconds: 3, view: "globe", tint: ["joseon"], camera: [[0, 40, 15, 430], [3, 127, 35, 4000]] },
    { number: 3, seconds: 7, view: "map", tint: ["joseon"], camera: [[0, 127, 35.5, 2400, 78], [7, 126.3, 34.6, 1400, 62]], arrows: [{ path: [[129.5, 34.5], [127.5, 34.3], [126.35, 34.57]], color: "red", label: "133 SHIPS" }] },
  ],
};

const reply = (text: string) => JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 2000, output_tokens: 1200 } });

function setup(): { dir: string; events: string; paths: ReturnType<typeof mapPlannerPaths> } {
  const dir = mkdtempSync(join(tmpdir(), "mapplan-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const events = join(data, "events.jsonl");
  writeFileSync(events, "");
  const paths = mapPlannerPaths(events);
  mkdirSync(paths.studio, { recursive: true });
  writeFileSync(join(paths.studio, "ba-test-009.json"), JSON.stringify(BOARD));
  writeFileSync(join(data, "map-planner-settings.json"), JSON.stringify({ live: true }));
  return { dir, events, paths };
}

test("the prompt lists only map shots and the coverage of the map textures", () => {
  const p = mapPrompt(BOARD, "");
  assert.match(p, /Shot 1 \| 3 s \| globe/);
  assert.match(p, /Shot 3 \| 7 s/);
  assert.ok(!p.includes("Shot 2 |"));
  assert.match(p, /longitude 98 to 152/);
  assert.deepEqual(coverageProblems({ ...GOOD, shots: [{ ...GOOD.shots[1]!, camera: [[0, 2, 48, 1500, 70]] }] } as never), ["shot 3: the map camera leaves East Asia"]);
});

test("free mode writes a simple spec by rules; an existing spec is never overwritten", async () => {
  const { dir, events, paths } = setup();
  try {
    const r = await planMaps({ paths, id: "ba-test-009", eventLog: events, today: "2026-12-05", live: false });
    assert.equal(r.status, "rules");
    const spec = JSON.parse(readFileSync(join(paths.specs, "ba-test-009.json"), "utf8"));
    assert.deepEqual(spec.shots.map((s: { number: number; view: string }) => [s.number, s.view]), [[1, "globe"], [3, "map"]]);
    assert.equal(spec.shots[0].labels[0].text, "13 VS 133");
    assert.equal((await planMaps({ paths, id: "ba-test-009", eventLog: events, today: "2026-12-05", live: true, apiKey: "k", transport: async () => { throw new Error("no call expected"); } })).status, "kept");
    assert.equal(ruleSpec(BOARD).header !== undefined, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("live: Claude's spec is checked, saved and its cost counted; a bad answer falls back to rules", async () => {
  const { dir, events, paths } = setup();
  try {
    const made = await planMaps({ paths, id: "ba-test-009", eventLog: events, today: "2026-12-05", live: true, apiKey: "k", now: () => new Date("2026-12-05T01:00:00Z"), transport: async () => ({ status: 200, body: reply(`Here:\n${JSON.stringify(GOOD)}`) }) });
    assert.equal(made.status, "made");
    assert.equal(made.costMicros, 2000 * 2 + 1200 * 10);
    assert.equal(apiSpendByDay(events).get("2026-12-05"), 16000);
    rmSync(join(paths.specs, "ba-test-009.json"));
    const bad = await planMaps({ paths, id: "ba-test-009", eventLog: events, today: "2026-12-05", live: true, apiKey: "k", transport: async () => ({ status: 200, body: reply(JSON.stringify({ ...GOOD, shots: [{ ...GOOD.shots[1], camera: [[0, 2, 48, 1500, 70]] }] })) }) });
    assert.equal(bad.status, "rules");
    assert.match(bad.note, /leaves East Asia/);
    assert.ok(existsSync(join(paths.specs, "ba-test-009.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the monthly budget gate stops the paid call", async () => {
  const { dir, events, paths } = setup();
  try {
    setMonthlyBudget(events, 0);
    let called = false;
    const r = await planMaps({ paths, id: "ba-test-009", eventLog: events, today: "2026-12-05", live: true, apiKey: "k", transport: async () => { called = true; return { status: 200, body: reply("{}") }; } });
    assert.equal(called, false);
    assert.equal(r.status, "rules");
    assert.match(r.note, /monthly budget is 0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("paid planning stays off until the owner turns it on", async () => {
  const { dir, events, paths } = setup();
  try {
    writeFileSync(join(paths.dataDir, "map-planner-settings.json"), JSON.stringify({ live: false }));
    let called = false;
    const r = await planMaps({ paths, id: "ba-test-009", eventLog: events, today: "2026-12-05", live: true, apiKey: "k", transport: async () => { called = true; return { status: 200, body: reply("{}") }; } });
    assert.equal(called, false);
    assert.match(r.note, /not turned on by the owner/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
