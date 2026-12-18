import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { battleReminderDue, briefDue, changePlan, markPlanLog, morningBrief, myanmarTime, nextFreeSlot, planCardDue, planFor, planText, upcomingSlots } from "../src/content-plan.ts";

// D-086: the owner's monthly plan drives the AI Atlas days, the ElevenLabs share, the brief and reminders.

function data(): { dir: string; data: string } {
  const dir = mkdtempSync(join(tmpdir(), "plan-"));
  const d = join(dir, "company", "data");
  mkdirSync(d, { recursive: true });
  return { dir, data: d };
}
const TUE = new Date("2026-12-08T06:00:00Z"); // Tue 15:00 Japan time

test("December and the months after follow what the owner agreed", () => {
  const { dir, data: d } = data();
  try {
    const dec = planFor(d, "2026-12");
    assert.deepEqual([dec.aiAtlas.perWeek, dec.aiAtlas.days, dec.aiAtlas.time], [2, ["Thu", "Sat"], "21:30"]);
    assert.deepEqual([dec.battleAtlas.done, dec.battleAtlas.longVideos, dec.battleAtlas.due], [1, 1, []]);
    assert.deepEqual([dec.elevenlabs.aiAtlasCharacters, dec.elevenlabs.dailyCharacters, dec.higgsfield.aiAtlas], [6500, 2000, 0]);
    const jan = planFor(d, "2027-01");
    assert.deepEqual([jan.aiAtlas.perWeek, jan.battleAtlas.longVideos, jan.elevenlabs.aiAtlasCharacters, jan.aiAtlas.maxPerWeek, jan.battleAtlas.due], [4, 2, 60000, 9, ["2027-01-10", "2027-01-31"]]);
    assert.deepEqual(upcomingSlots(d, TUE, 7), ["2026-12-10T21:30", "2026-12-12T21:30"]);
    assert.equal(nextFreeSlot(d, TUE), "2026-12-10T21:30");
    assert.match(planText(d, TUE, { aiAtlasCharacters: 1300 }), /AI Atlas used 1300\/6500/);
    assert.equal(myanmarTime("21:30"), "19:00");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the owner changes the plan in words; only the given fields change", () => {
  const { dir, data: d } = data();
  try {
    assert.match(changePlan(d, { aiAtlasPerWeek: 5, aiAtlasDays: ["mon", "Tuesday", "wed", "fri", "sat", "xx"] }, TUE), /တစ်ပတ် 5 ပုဒ်/);
    const dec = planFor(d, "2026-12");
    assert.deepEqual([dec.aiAtlas.perWeek, dec.aiAtlas.days, dec.aiAtlas.time], [5, ["Mon", "Tue", "Wed", "Fri", "Sat"], "21:30"]);
    assert.equal(planFor(d, "2027-01").aiAtlas.perWeek, 4, "next month unchanged");
    changePlan(d, { month: "default", aiAtlasTime: "20:00" }, TUE);
    assert.equal(planFor(d, "2027-01").aiAtlas.time, "20:00");
    assert.equal(planFor(d, "2026-12").aiAtlas.time, "21:30", "December's own time stays");
    assert.match(changePlan(d, {}, TUE), /ထပ်ပြော/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plan card the day before at 12:00, once; brief at 09:00 once; Battle Atlas reminders", () => {
  const { dir, data: d } = data();
  try {
    const wedNoon = new Date("2026-12-09T03:30:00Z"); // Wed 12:30, Thursday is a posting day
    assert.equal(planCardDue(d, new Date("2026-12-09T02:00:00Z")), undefined, "before 12:00");
    assert.equal(planCardDue(d, wedNoon), "2026-12-10T21:30");
    markPlanLog(d, { type: "asked", slot: "2026-12-10T21:30", time: wedNoon.toISOString() });
    assert.equal(planCardDue(d, wedNoon), undefined);
    assert.equal(planCardDue(d, TUE), undefined, "Wednesday is not a posting day");
    assert.equal(briefDue(d, new Date("2026-12-08T23:30:00Z")), undefined, "08:30");
    assert.equal(briefDue(d, new Date("2026-12-09T00:10:00Z")), "2026-12-09");
    const brief = morningBrief(d, new Date("2026-12-10T00:10:00Z"), { aiAtlasCharacters: 0 }, 2);
    assert.match(brief, /AI Atlas တင်မယ့်နေ့: 21:30/);
    assert.match(brief, /Review စောင့်နေတာ 2/);
    assert.equal(battleReminderDue(d, TUE), undefined, "no Battle Atlas due in December any more");
    const r = battleReminderDue(d, new Date("2027-01-01T03:00:00Z"))!;
    assert.equal(r.key, "battle:2027-01-10:10");
    markPlanLog(d, { type: "reminder", key: r.key, time: "x" });
    assert.equal(battleReminderDue(d, new Date("2027-01-02T03:00:00Z")), undefined);
    assert.equal(battleReminderDue(d, new Date("2027-01-07T03:00:00Z"))!.key, "battle:2027-01-10:3");
    assert.match(morningBrief(d, new Date("2027-01-05T00:10:00Z"), { aiAtlasCharacters: 0 }, 0), /Battle Atlas နောက်တစ်ပုဒ်: 2027-01-10 \(5 ရက်\)/);
    writeFileSync(join(d, "content-plan.json"), "{broken");
    assert.equal(planFor(d, "2026-12").aiAtlas.perWeek, 2, "a broken file falls back to the agreed plan");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
