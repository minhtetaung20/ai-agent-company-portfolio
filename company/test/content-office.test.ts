import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  CAPY_CHANNEL,
  ContentOfficeError,
  registerChannel,
  requestAnotherPaidAttempt,
  retryChoices,
  settleProductionDecision,
  submitVideo,
  type ProductionClock,
} from "../src/content-office.ts";
import { recordOwnerDecision } from "../src/decisions.ts";
import { replay } from "../src/replay.ts";
import {
  chief_orchestrator,
  content_studio_manager,
  continuity_qa_reviewer,
  cost_controller,
  headquarters,
  script_writer,
  story_strategist,
  storyboard_director,
  video_editor,
  visual_prompt_designer,
  voice_audio_producer,
} from "../src/roles.ts";
import { readAll } from "../src/store.ts";
import type { ApprovalRequest, ArtifactRecord, LogRecord, TaskEvent } from "../src/types.ts";

const IMAGE = "Generate one mock still for this video. No provider is called.";
const VOICE = "Generate one mock voice track for this video. No provider is called.";
const PUBLISH = "Hold this video for the owner to publish manually.";

function withFile(run: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "company-content-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  try {
    run(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function clock(prefix: string, time: string): ProductionClock & { time: string } {
  let n = 0;
  return {
    time,
    id(): string {
      n += 1;
      return `${prefix}-${n.toString(16).padStart(12, "0")}`;
    },
  };
}

function capy(file: string, budget: string = CAPY_CHANNEL.budgetAmount): void {
  registerChannel(file, {
    ...CAPY_CHANNEL,
    budgetAmount: budget,
    time: "2026-11-15T00:00:00.000Z",
  });
}

function artifacts(records: readonly LogRecord[], taskId: string): ArtifactRecord[] {
  return records.filter((record): record is ArtifactRecord => record.recordType === "artifact" && record.taskId === taskId);
}

function requests(records: readonly LogRecord[], taskId: string): ApprovalRequest[] {
  return records.filter((record): record is ApprovalRequest => record.recordType === "approval_request" && record.taskId === taskId);
}

function decide(file: string, request: ApprovalRequest, decision: "approved" | "rejected", n: number, time = `2026-11-15T00:01:${n.toString().padStart(2, "0")}.000Z`): void {
  recordOwnerDecision(file, {
    responseId: `33333333-3333-4333-8333-${n.toString(16).padStart(12, "0")}`,
    time,
    requestId: request.requestId,
    decision,
  });
  settleProductionDecision(file, {
    requestId: request.requestId,
    time,
    id: clock(`44444444-4444-4444-8${n.toString(16).padStart(3, "0")}`, time).id,
  });
}

test("a channel and a Capy video draft every content stage before any spend", () => {
  withFile((file) => {
    capy(file);
    registerChannel(file, {
      channelId: "other",
      time: "2026-11-15T00:00:01.000Z",
      name: "Other",
      audience: "A second audience",
      style: "Plain notes",
      language: "English",
      platform: "YouTube",
      budgetAmount: "10",
      budgetCurrency: "JPY",
      publishingRules: "The owner publishes manually.",
    });
    const before = readAll(file).length;
    assert.throws(() => registerChannel(file, { ...CAPY_CHANNEL, time: "2026-11-15T00:00:02.000Z" }), ContentOfficeError);
    assert.equal(readAll(file).length, before);
    submitVideo(file, {
      taskId: "episode-1",
      channelId: "capy",
      description: "Episode 1: the childhood world and a subtle warning.",
      clock: clock("11111111-1111-4111-8111", "2026-11-15T00:00:03.000Z"),
    });
    const records = readAll(file);
    const events = records.filter((record): record is TaskEvent => record.recordType === "task_event" && record.taskId === "episode-1");
    assert.equal(events[0]?.floor, headquarters);
    assert.equal(events[0]?.agent, chief_orchestrator);
    assert.equal(events[0]?.eventType, "task_received");
    assert.equal(events[1]?.floor, "content_studio");
    assert.equal(events[1]?.agent, content_studio_manager);
    assert.equal(events[1]?.eventType, "assigned");
    const drafts = artifacts(records, "episode-1");
    assert.deepEqual(drafts.map((item) => item.agent), [
      story_strategist,
      script_writer,
      storyboard_director,
      visual_prompt_designer,
      visual_prompt_designer,
      voice_audio_producer,
      video_editor,
      continuity_qa_reviewer,
      cost_controller,
    ]);
    assert.equal(drafts.every((item) => item.channelId === "capy"), true);
    const stages = drafts.map((item) => item.stage);
    assert.deepEqual(stages, [
      "story_hook",
      "script",
      "storyboard",
      "character_reference",
      "generation_prompts",
      "audio_plan",
      "edit_timeline",
      "continuity_review",
      "cost_estimate",
    ]);
    assert.equal(artifacts(records, "episode-1").some((item) => item.paid), false);
    const pending = requests(records, "episode-1");
    assert.equal(pending.length, 1);
    const image = pending[0];
    assert.ok(image);
    assert.equal(image.gate, "spend");
    assert.equal(image.exactAction, IMAGE);
    assert.match(image.what, /provider mock-image/);
    assert.match(image.what, /model mock-image-1/);
    assert.match(image.what, /expected one still/);
    assert.match(image.why, /alternatives:/);
    assert.deepEqual(image.cost, { amount: "1.00", currency: "JPY" });
    assert.equal(records.some((record) => record.recordType === "approval_response"), false);
    assert.equal(replay(file).length, records.length);
    const bytes = records.length;
    assert.throws(() => submitVideo(file, {
      taskId: "episode-1",
      channelId: "capy",
      description: "Again",
      clock: clock("11111111-1111-4111-8111", "2026-11-15T00:00:04.000Z"),
    }), ContentOfficeError);
    assert.equal(readAll(file).length, bytes);
  });
});

test("approval records a mock cost and rejection does not spend again", () => {
  withFile((file) => {
    capy(file);
    submitVideo(file, {
      taskId: "episode-1",
      channelId: "capy",
      description: "Episode 1",
      clock: clock("11111111-1111-4111-8111", "2026-11-15T00:00:03.000Z"),
    });
    const image = requests(readAll(file), "episode-1")[0];
    assert.ok(image);
    decide(file, image, "approved", 1);
    let records = readAll(file);
    assert.equal(artifacts(records, "episode-1").some((item) => item.stage === "mock_image" && item.paid && item.amount === "1.00"), true);
    assert.match(artifacts(records, "episode-1").find((item) => item.stage === "mock_image")?.body ?? "", /No provider was called/);
    const voice = requests(records, "episode-1").find((item) => item.exactAction === VOICE);
    assert.ok(voice);
    assert.equal(requests(records, "episode-1").filter((item) => item.exactAction === IMAGE).length, 1);
    decide(file, voice, "rejected", 2);
    records = readAll(file);
    assert.equal(artifacts(records, "episode-1").some((item) => item.stage === "mock_voice"), false);
    assert.equal(artifacts(records, "episode-1").some((item) => item.stage === "revision"), true);
    assert.equal(requests(records, "episode-1").filter((item) => item.exactAction === VOICE).length, 1);
    const publish = requests(records, "episode-1").find((item) => item.exactAction === PUBLISH);
    assert.ok(publish);
    decide(file, publish, "approved", 3);
    records = readAll(file);
    assert.equal(artifacts(records, "episode-1").some((item) => item.stage === "manual_publish" && item.paid === false), true);
    assert.match(artifacts(records, "episode-1").find((item) => item.stage === "manual_publish")?.body ?? "", /No platform was contacted/);
    assert.equal(retryChoices(records).some((choice) => choice.kind === "voice" && choice.taskId === "episode-1"), true);
    const count = records.length;
    requestAnotherPaidAttempt(file, {
      taskId: "episode-1",
      kind: "voice",
      time: "2026-11-15T00:02:00.000Z",
      id: clock("55555555-5555-4555-8555", "2026-11-15T00:02:00.000Z").id,
    });
    records = readAll(file);
    assert.equal(requests(records, "episode-1").filter((item) => item.exactAction === VOICE).length, 2);
    assert.equal(artifacts(records, "episode-1").filter((item) => item.paid).length, 1);
    assert.ok(records.length > count);
    assert.equal(replay(file).length, records.length);
  });
});

test("a budget below one mock blocks paid proposals and still asks before publishing", () => {
  withFile((file) => {
    capy(file, "0.50");
    submitVideo(file, {
      taskId: "small",
      channelId: "capy",
      description: "A small episode",
      clock: clock("11111111-1111-4111-8111", "2026-11-15T00:00:03.000Z"),
    });
    const pending = requests(readAll(file), "small");
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.exactAction, PUBLISH);
    assert.equal(pending[0]?.gate, "publish");
    assert.equal(artifacts(readAll(file), "small").some((item) => item.paid), false);
  });
});

test("a rejection still lets a later approval record one dry-run mock", () => {
  withFile((file) => {
    capy(file);
    submitVideo(file, {
      taskId: "episode-1",
      channelId: "capy",
      description: "Episode 1",
      clock: clock("11111111-1111-4111-8111", "2026-11-15T00:00:03.000Z"),
    });
    const image = requests(readAll(file), "episode-1")[0];
    assert.ok(image);
    decide(file, image, "rejected", 1);
    let records = readAll(file);
    assert.equal(artifacts(records, "episode-1").some((item) => item.paid), false);
    assert.equal(artifacts(records, "episode-1").some((item) => item.stage === "revision"), true);
    assert.equal(requests(records, "episode-1").filter((item) => item.exactAction === IMAGE).length, 1);
    const voice = requests(records, "episode-1").find((item) => item.exactAction === VOICE);
    assert.ok(voice);
    decide(file, voice, "approved", 2);
    records = readAll(file);
    const paid = artifacts(records, "episode-1").filter((item) => item.paid);
    assert.equal(paid.length, 1);
    assert.equal(paid[0]?.stage, "mock_voice");
    assert.equal(paid[0]?.amount, "1.00");
    assert.equal(paid[0]?.currency, "JPY");
    assert.match(paid[0]?.body ?? "", /No provider was called/);
    const publish = requests(records, "episode-1").find((item) => item.exactAction === PUBLISH);
    assert.ok(publish);
    decide(file, publish, "approved", 3);
    records = readAll(file);
    assert.equal(artifacts(records, "episode-1").some((item) => item.stage === "manual_publish" && item.paid === false), true);
    assert.equal(retryChoices(records).some((choice) => choice.taskId === "episode-1" && choice.kind === "image"), true);
    requestAnotherPaidAttempt(file, {
      taskId: "episode-1",
      kind: "image",
      time: "2026-11-15T00:02:00.000Z",
      id: clock("55555555-5555-4555-8555", "2026-11-15T00:02:00.000Z").id,
    });
    const retry = requests(readAll(file), "episode-1").filter((item) => item.exactAction === IMAGE)[1];
    assert.ok(retry);
    decide(file, retry, "approved", 4, "2026-11-15T00:02:01.000Z");
    records = readAll(file);
    const images = artifacts(records, "episode-1").filter((item) => item.stage === "mock_image" && item.paid);
    assert.equal(images.length, 1);
    assert.equal(artifacts(records, "episode-1").filter((item) => item.paid).length, 2);
    assert.equal(replay(file).length, records.length);
  });
});

test("a channel budget binds every video on that channel and no other channel", () => {
  withFile((file) => {
    capy(file, "1.00");
    registerChannel(file, {
      channelId: "other",
      time: "2026-11-15T00:00:01.000Z",
      name: "Other",
      audience: "A second audience",
      style: "Plain notes",
      language: "Japanese",
      platform: "YouTube",
      budgetAmount: "1.00",
      budgetCurrency: "USD",
      publishingRules: "The owner publishes this channel manually.",
    });
    submitVideo(file, {
      taskId: "episode-1",
      channelId: "capy",
      description: "First episode",
      clock: clock("11111111-1111-4111-8111", "2026-11-15T00:00:03.000Z"),
    });
    submitVideo(file, {
      taskId: "episode-2",
      channelId: "capy",
      description: "Second episode",
      clock: clock("22222222-2222-4222-8222", "2026-11-15T00:00:04.000Z"),
    });
    const first = requests(readAll(file), "episode-1");
    const second = requests(readAll(file), "episode-2");
    assert.equal(first.length, 1);
    assert.equal(first[0]?.exactAction, IMAGE);
    assert.deepEqual(first[0]?.cost, { amount: "1.00", currency: "JPY" });
    assert.equal(second.length, 1);
    assert.equal(second[0]?.exactAction, PUBLISH);
    assert.equal(second[0]?.cost, null);
    assert.equal(artifacts(readAll(file), "episode-2").every((item) => item.channelId === "capy" && item.paid === false), true);
    submitVideo(file, {
      taskId: "other-1",
      channelId: "other",
      description: "Other channel episode",
      clock: clock("66666666-6666-4666-8666", "2026-11-15T00:00:05.000Z"),
    });
    const other = requests(readAll(file), "other-1");
    assert.equal(other.length, 1);
    assert.deepEqual(other[0]?.cost, { amount: "1.00", currency: "USD" });
    assert.equal(artifacts(readAll(file), "other-1").every((item) => item.channelId === "other"), true);
    const length = readAll(file).length;
    assert.throws(() => submitVideo(file, {
      taskId: "episode-1",
      channelId: "other",
      description: "Collide",
      clock: clock("77777777-7777-4777-8777", "2026-11-15T00:00:06.000Z"),
    }), ContentOfficeError);
    assert.equal(readAll(file).length, length);
    const image = first[0];
    assert.ok(image);
    decide(file, image, "approved", 1);
    const records = readAll(file);
    assert.equal(artifacts(records, "episode-1").filter((item) => item.paid).length, 1);
    assert.equal(artifacts(records, "episode-2").some((item) => item.paid), false);
    assert.equal(requests(records, "episode-2").every((item) => item.gate !== "spend"), true);
    assert.equal(replay(file).length, records.length);
  });
});
