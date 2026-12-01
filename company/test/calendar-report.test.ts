import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { draftAssets, loadAssets, recordDraftAssets, renderAssetsPage } from "../src/assets.ts";
import { calendarRows, renderCalendarPage } from "../src/calendar.ts";
import { addLesson } from "../src/lessons.ts";
import { burmeseNameChecks, loadNames, namesPrompt, sayNames } from "../src/names.ts";
import { renderReportPage, saveWeeklyReport, weeklyReport } from "../src/report.ts";
import { createPackage, decide } from "../src/review.ts";
import { speakable } from "../src/voice.ts";

const NOW = new Date("2026-12-06T03:00:00Z");

function setup(): { dir: string; data: string; events: string; content: string } {
  const dir = mkdtempSync(join(tmpdir(), "cal-"));
  const data = join(dir, "company", "data");
  const content = join(dir, "content", "battle-atlas");
  mkdirSync(join(data, "script-requests"), { recursive: true });
  for (const d of ["studio", "maps", "drafts", "voice/ba-a"]) mkdirSync(join(content, d), { recursive: true });
  const events = join(data, "events.jsonl");
  writeFileSync(events, "");
  writeFileSync(join(data, "script-requests", "ba-a.json"), JSON.stringify({ topic: "Salsu <612>" }));
  writeFileSync(join(data, "script-requests", "ba-b.json"), JSON.stringify({ topic: "Myeongnyang" }));
  writeFileSync(join(data, "scripts.jsonl"), `${JSON.stringify({ recordType: "script_done", requestId: "ba-a", time: "2026-12-05T00:00:00Z", mode: "live", outputFile: "x", costMicros: "80000" })}\n`);
  writeFileSync(join(content, "studio", "ba-a.json"), "{}");
  writeFileSync(join(content, "maps", "ba-a.json"), "{}");
  writeFileSync(join(content, "voice", "ba-a", "timeline.json"), "{}");
  writeFileSync(join(content, "drafts", "ba-a.mp4"), "x");
  writeFileSync(join(data, "topics.json"), JSON.stringify([{ topic: "Battle of Hansan Island" }]));
  return { dir, data, events, content };
}

test("names: the voice says names the dictionary way; the translator gets the spellings", () => {
  const dict = { names: [{ en: "Eulji Mundeok", say: "Ool-jee Moon-dock", my: null }, { en: "Pyongyang", say: "Pyong-yang", my: "ပြုံယမ်း" }], terms: [{ en: "river", my: "မြစ်" }] };
  assert.equal(sayNames("General Eulji Mundeok held Pyongyang.", dict), "General Ool-jee Moon-dock held Pyong-yang.");
  assert.match(namesPrompt(dict), /river = မြစ်/);
  assert.match(namesPrompt(dict), /Keep these names in Latin letters: Eulji Mundeok/);
  assert.deepEqual(burmeseNameChecks(["Pyongyang မြို့တော်"], dict), ["Burmese line 1: write Pyongyang as ပြုံယမ်း."]);
  assert.ok(loadNames().names.length > 5);
  assert.match(speakable("Eulji Mundeok"), /Ool-jee/);
});

test("assets: the registry lists licenses and a draft records what it used", () => {
  const dir = mkdtempSync(join(tmpdir(), "assets-"));
  try {
    const reg = loadAssets();
    assert.ok(reg.some((a) => a.id === "font-cinzel" && /Open Font License/.test(a.license)));
    const problems = recordDraftAssets(dir, "ba-a", [...draftAssets({ voiceProvider: "windows" }), "music-unknown"], reg, NOW);
    assert.match(problems.join(" "), /Test drafts only/);
    assert.match(problems.join(" "), /music-unknown is not in the license registry/);
    assert.ok(existsSync(join(dir, "ba-a.assets.json")));
    assert.ok(!renderAssetsPage([{ id: "x", kind: "font", name: "<b>", file: "", source: "", license: "", added: "", usableInVideo: true }]).includes("<b>"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("calendar: each video shows the step it reached, including the owner's decision", () => {
  const { dir, data } = setup();
  try {
    let rows = calendarRows(data, NOW);
    assert.deepEqual(rows.map((r) => [r.id, r.step]), [["ba-a", "draft"], ["ba-b", "idea"]]);
    const pkg = createPackage(data, { requestId: "ba-a", platform: "tiktok", publishAt: "2026-12-08T09:00", caption: "" }, NOW);
    assert.equal(calendarRows(data, NOW)[0]?.step, "review");
    decide(data, pkg.id, "approved", "", [], NOW);
    rows = calendarRows(data, NOW);
    assert.equal(rows[0]?.step, "approved");
    assert.equal(rows[0]?.postAt, "2026-12-08T09:00");
    assert.ok(!renderCalendarPage(rows).includes("Salsu <612>"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("weekly report: Burmese summary with decisions, saved to the reports folder", () => {
  const { dir, data, events, content } = setup();
  try {
    const pkg = createPackage(data, { requestId: "ba-a", platform: "tiktok", publishAt: "2026-12-08T09:00", caption: "" }, NOW);
    decide(data, pkg.id, "rejected", "Map labels too small", ["visuals"], NOW);
    addLesson(data, { source: "check", area: "length", text: "Keep it short", from: "x" }, NOW);
    const r = weeklyReport(events, NOW);
    assert.equal(r.from, "2026-11-30");
    assert.equal(r.to, "2026-12-06");
    assert.match(r.text, /reject 1/);
    assert.match(r.text, /Map labels too small/);
    assert.match(r.text, /Battle of Hansan Island/);
    assert.match(r.text, /လစဉ် budget သတ်မှတ်မလား/);
    const file = saveWeeklyReport(events, NOW);
    assert.equal(file, join(content, "reports", "week-2026-12-06.md"));
    assert.match(readFileSync(file, "utf8"), /အပတ်စဉ် report/);
    assert.ok(!renderReportPage({ ...r, lines: ["<script>"] }).includes("<script>"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
