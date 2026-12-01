import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { FailurePolicyError, recordFailure, requestRetry, RETRY_LIMIT, type FailurePolicyInput } from "../src/failures.ts";
import { replay } from "../src/replay.ts";
import { chief_orchestrator, content_studio } from "../src/roles.ts";
import { readAll, StoreError } from "../src/store.ts";
import { appendStarted, type TaskJournalInput } from "../src/tasks.ts";
import { EVENT_STATUS, type LogRecord, type TaskEvent } from "../src/types.ts";
import { ValidationError } from "../src/validate.ts";

const TASK_ID = "task-failure-1";
const SPECIALIST = "pilot_research";
const START_TIME = "2026-11-11T13:59:00.000Z";
const FAIL_TIME = "2026-11-11T14:00:00.000Z";
const RETRY_TIME = "2026-11-11T14:00:01.000Z";
const FAIL_AGAIN_TIME = "2026-11-11T14:00:02.000Z";
const HANDOFF_TIME = "2026-11-11T14:00:03.000Z";
const EARLY_TIME = "2026-11-11T13:59:59.000Z";

const ORIGINAL = "11111111-1111-4111-8111-111111111111";
const FAILURE = "11111111-1111-4111-8111-111111111112";
const RETRY = "11111111-1111-4111-8111-111111111113";
const FAILURE_AGAIN = "11111111-1111-4111-8111-111111111114";
const HANDOFF = "11111111-1111-4111-8111-111111111115";
const EXTRA = "11111111-1111-4111-8111-111111111116";

function withTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "company-failures-"));
  assert.equal(resolve(dir).startsWith(resolve("data")), false);
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function input(eventId: string, time: string, overrides: Partial<FailurePolicyInput> = {}): FailurePolicyInput {
  return {
    eventId,
    time,
    taskId: TASK_ID,
    floor: content_studio,
    agent: SPECIALIST,
    description: "The specialist attempt failed.",
    ...overrides,
  };
}

function journal(eventId: string, time: string, description: string): TaskJournalInput {
  return input(eventId, time, { description });
}

function events(records: readonly LogRecord[]): TaskEvent[] {
  return records.filter((record): record is TaskEvent => record.recordType === "task_event");
}

function ofType(records: readonly LogRecord[], eventType: TaskEvent["eventType"]): TaskEvent[] {
  return events(records).filter((event) => event.eventType === eventType);
}

test("recording a failure appends one failed event and does not retry", () => {
  assert.equal(RETRY_LIMIT, 1);
  withTemp((dir) => {
    const file = join(dir, "fail.jsonl");
    appendStarted(file, journal(ORIGINAL, START_TIME, "Specialist started the step."));
    recordFailure(file, input(FAILURE, FAIL_TIME, { description: "  The attempt failed.  " }));
    const records = readAll(file);
    assert.equal(records.length, 2);
    assert.equal(ofType(records, "failed").length, 1);
    assert.equal(ofType(records, "started").length, 1);
    assert.equal(ofType(records, "handoff").length, 0);
    const failed = records[1];
    assert.ok(failed?.recordType === "task_event");
    if (failed?.recordType !== "task_event") {
      return;
    }
    assert.equal(failed.eventType, "failed");
    assert.equal(failed.status, "failed");
    assert.equal(failed.status, EVENT_STATUS.failed);
    assert.equal(failed.eventId, FAILURE);
    assert.equal(failed.time, FAIL_TIME);
    assert.equal(failed.taskId, TASK_ID);
    assert.equal(failed.floor, content_studio);
    assert.equal(failed.agent, SPECIALIST);
    assert.equal(failed.description, "  The attempt failed.  ");
    assert.equal(failed.approvalRequired, false);
    assert.equal(failed.gate, undefined);
    assert.equal(failed.approvalRequestId, undefined);
  });
});

test("an explicit retry after a failure starts the same task once", () => {
  withTemp((dir) => {
    const file = join(dir, "retry.jsonl");
    appendStarted(file, journal(ORIGINAL, START_TIME, "Original attempt."));
    recordFailure(file, input(FAILURE, FAIL_TIME));
    const beforeRetry = readFileSync(file);
    requestRetry(file, input(RETRY, RETRY_TIME, { description: "Retry the step." }));
    const records = readAll(file);
    assert.equal(ofType(records, "started").length, 2);
    assert.equal(ofType(records, "handoff").length, 0);
    const retry = records[2];
    assert.ok(retry?.recordType === "task_event");
    if (retry?.recordType !== "task_event") {
      return;
    }
    assert.equal(retry.eventType, "started");
    assert.equal(retry.status, "open");
    assert.equal(retry.status, EVENT_STATUS.started);
    assert.equal(retry.taskId, TASK_ID);
    assert.equal(retry.eventId, RETRY);
    assert.equal(retry.time, RETRY_TIME);
    assert.equal(retry.floor, content_studio);
    assert.equal(retry.agent, SPECIALIST);
    assert.equal(retry.description, "Retry the step.");
    assert.equal(retry.approvalRequired, false);
    assert.deepEqual(readFileSync(file).subarray(0, beforeRetry.length), beforeRetry);
    assert.equal(records[0]?.recordType === "task_event" && records[0].eventType, "started");
  });
});

test("after the retry fails, the next request hands off once and then writes nothing", () => {
  withTemp((dir) => {
    const file = join(dir, "handoff.jsonl");
    appendStarted(file, journal(ORIGINAL, START_TIME, "Original attempt."));
    recordFailure(file, input(FAILURE, FAIL_TIME));
    requestRetry(file, input(RETRY, RETRY_TIME, { description: "Retry the step." }));
    const openRetry = readFileSync(file);
    requestRetry(file, input(EXTRA, HANDOFF_TIME, { description: "Should stay closed." }));
    assert.deepEqual(readFileSync(file), openRetry);

    recordFailure(file, input(FAILURE_AGAIN, FAIL_AGAIN_TIME, { description: "The retry failed." }));
    const beforeHandoff = readFileSync(file);
    const startedBefore = ofType(readAll(file), "started").length;
    requestRetry(file, input(HANDOFF, HANDOFF_TIME, { description: "Escalate to the chief.", floor: content_studio }));
    const records = readAll(file);
    assert.equal(ofType(records, "started").length, startedBefore);
    assert.equal(ofType(records, "handoff").length, 1);
    const handoff = records[records.length - 1];
    assert.ok(handoff?.recordType === "task_event");
    if (handoff?.recordType !== "task_event") {
      return;
    }
    assert.equal(handoff.eventType, "handoff");
    assert.equal(handoff.status, "open");
    assert.equal(handoff.status, EVENT_STATUS.handoff);
    assert.equal(handoff.agent, chief_orchestrator);
    assert.equal(handoff.floor, content_studio);
    assert.equal(handoff.taskId, TASK_ID);
    assert.equal(handoff.eventId, HANDOFF);
    assert.equal(handoff.time, HANDOFF_TIME);
    assert.equal(handoff.description, "Escalate to the chief.");
    assert.equal(handoff.approvalRequired, false);
    assert.equal(handoff.gate, undefined);
    assert.deepEqual(readFileSync(file).subarray(0, beforeHandoff.length), beforeHandoff);

    const afterHandoff = readFileSync(file);
    requestRetry(file, input(EXTRA, "2026-11-11T14:00:04.000Z", { description: "Another escalation." }));
    assert.deepEqual(readFileSync(file), afterHandoff);
    assert.equal(ofType(readAll(file), "handoff").length, 1);
    assert.deepEqual(replay(file), readAll(file));
  });
});

test("a retry before any failure or during an open attempt writes nothing", () => {
  withTemp((dir) => {
    const absent = join(dir, "absent.jsonl");
    requestRetry(absent, input(RETRY, RETRY_TIME));
    assert.equal(existsSync(absent), false);

    const file = join(dir, "open.jsonl");
    appendStarted(file, journal(ORIGINAL, START_TIME, "Original attempt."));
    const startedOnly = readFileSync(file);
    requestRetry(file, input(RETRY, RETRY_TIME));
    assert.deepEqual(readFileSync(file), startedOnly);
  });
});

test("an earlier retry or handoff time throws before any write", () => {
  withTemp((dir) => {
    const file = join(dir, "early.jsonl");
    recordFailure(file, input(FAILURE, FAIL_TIME));
    const afterFailure = readFileSync(file);
    assert.throws(
      () => requestRetry(file, input(RETRY, EARLY_TIME)),
      (error: unknown) => error instanceof FailurePolicyError,
    );
    assert.deepEqual(readFileSync(file), afterFailure);

    requestRetry(file, input(RETRY, RETRY_TIME));
    recordFailure(file, input(FAILURE_AGAIN, FAIL_AGAIN_TIME));
    const beforeHandoff = readFileSync(file);
    assert.throws(
      () => requestRetry(file, input(HANDOFF, RETRY_TIME)),
      (error: unknown) => error instanceof FailurePolicyError,
    );
    assert.deepEqual(readFileSync(file), beforeHandoff);
    assert.equal(ofType(readAll(file), "handoff").length, 0);
  });
});

test("invalid fields and a duplicate event id leave the log unchanged", () => {
  withTemp((dir) => {
    const file = join(dir, "invalid.jsonl");
    recordFailure(file, input(FAILURE, FAIL_TIME, { description: "Seed." }));
    const seeded = readFileSync(file);
    const cases: Array<Partial<FailurePolicyInput>> = [
      { eventId: "" },
      { eventId: "not-a-uuid" },
      { taskId: "" },
      { floor: "" },
      { agent: "" },
      { time: "2026-11-11T14:00:00Z" },
      { description: "" },
      { description: "z".repeat(281) },
    ];
    for (const overrides of cases) {
      assert.throws(
        () => recordFailure(file, input(EXTRA, HANDOFF_TIME, overrides)),
        (error: unknown) => error instanceof ValidationError,
      );
      assert.throws(
        () => requestRetry(file, input(EXTRA, HANDOFF_TIME, overrides)),
        (error: unknown) => error instanceof ValidationError,
      );
      assert.deepEqual(readFileSync(file), seeded);
    }
    assert.throws(
      () => recordFailure(file, input(FAILURE, HANDOFF_TIME, { description: "Same id." })),
      (error: unknown) => error instanceof StoreError,
    );
    assert.throws(
      () => requestRetry(file, input(FAILURE, HANDOFF_TIME, { description: "Same id." })),
      (error: unknown) => error instanceof StoreError,
    );
    assert.deepEqual(readFileSync(file), seeded);
  });
});

test("the failure policy does not grant approval or call the network", () => {
  const source = readFileSync(fileURLToPath(new URL("../src/failures.ts", import.meta.url)), "utf8");
  assert.equal(source.includes("gates.ts"), false);
  assert.equal(source.includes("assertApproved"), false);
  assert.equal(/recordType:\s*"approval_response"/.test(source), false);
  assert.equal(/recordType:\s*"approval_request"/.test(source), false);
  assert.equal(source.includes("randomUUID"), false);
  assert.equal(source.includes("Date.now"), false);
  assert.equal(/node:net|node:https?|node:http/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/\b(writeFile|appendFile|mkdir|createWriteStream)\s*\(/.test(source), false);
});
