import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  projectDecision,
  requestApproval,
  CoordinatorError,
  type ApprovalRequestInput,
  type DecisionProjectionInput,
} from "../src/approvals.ts";
import { assertApproved } from "../src/gates.ts";
import { replay } from "../src/replay.ts";
import { chief_orchestrator, content_studio, content_studio_manager, headquarters } from "../src/roles.ts";
import { append, readAll } from "../src/store.ts";
import { EVENT_STATUS, type LogRecord } from "../src/types.ts";
import { ValidationError } from "../src/validate.ts";

const REQUEST = "22222222-2222-4222-8222-222222222222";
const REQUEST_UPPER = "22222222-2222-4222-8222-222222222222".toUpperCase();
const OTHER_REQUEST = "22222222-2222-4222-8222-222222222223";
const WAIT_EVENT = "11111111-1111-4111-8111-111111111111";
const PROJECT_EVENT = "11111111-1111-4111-8111-111111111112";
const PROJECT_EVENT_2 = "11111111-1111-4111-8111-111111111113";
const RESPONSE = "33333333-3333-4333-8333-333333333333";
const RESPONSE_2 = "33333333-3333-4333-8333-333333333334";
const TASK_ID = "task-approval-1";
const ACTION = "publish pilot-001 to the private review folder";
const REQUEST_TIME = "2026-11-11T13:00:00.000Z";
const WAIT_TIME = "2026-11-11T13:00:01.000Z";
const RESPONSE_TIME = "2026-11-11T13:00:02.000Z";
const PROJECT_TIME = "2026-11-11T13:00:03.000Z";

function withTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "company-approvals-"));
  assert.equal(resolve(dir).startsWith(resolve("data")), false);
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function requestInput(overrides: Partial<ApprovalRequestInput> = {}): ApprovalRequestInput {
  return {
    requestId: REQUEST,
    time: REQUEST_TIME,
    taskId: TASK_ID,
    gate: "publish",
    exactAction: ACTION,
    requestedBy: chief_orchestrator,
    what: "Publish the pilot.",
    why: "The owner asked to review it.",
    affected: "Pilot 001",
    undoPlan: "Unpublish the video.",
    cost: null,
    waiting: {
      eventId: WAIT_EVENT,
      time: WAIT_TIME,
      floor: headquarters,
      agent: chief_orchestrator,
      description: "Waiting for the owner.",
    },
    ...overrides,
  };
}

function projectionInput(overrides: Partial<DecisionProjectionInput> = {}): DecisionProjectionInput {
  return {
    requestId: REQUEST,
    gate: "publish",
    exactAction: ACTION,
    eventId: PROJECT_EVENT,
    time: PROJECT_TIME,
    taskId: TASK_ID,
    floor: content_studio,
    agent: content_studio_manager,
    description: "Owner decision recorded.",
    ...overrides,
  };
}

function ownerResponse(
  decision: "approved" | "rejected",
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    recordType: "approval_response",
    responseId: RESPONSE,
    time: RESPONSE_TIME,
    requestId: REQUEST,
    decision,
    decidedBy: "owner",
    ...overrides,
  };
}

function snapshot(file: string): Buffer | undefined {
  return existsSync(file) ? readFileSync(file) : undefined;
}

function assertUnchanged(file: string, before: Buffer | undefined): void {
  if (before === undefined) {
    assert.equal(existsSync(file), false);
    return;
  }
  assert.deepEqual(readFileSync(file), before);
}

function projections(records: readonly LogRecord[]): LogRecord[] {
  return records.filter(
    (record) =>
      record.recordType === "task_event" &&
      (record.eventType === "approved" || record.eventType === "rejected"),
  );
}

test("a pending request stays pending and links the waiting event", () => {
  withTemp((dir) => {
    const file = join(dir, "pending.jsonl");
    requestApproval(file, requestInput());
    const records = readAll(file);
    assert.equal(records.length, 2);
    const request = records[0];
    const waiting = records[1];
    assert.ok(request?.recordType === "approval_request");
    assert.ok(waiting?.recordType === "task_event");
    if (request?.recordType !== "approval_request" || waiting?.recordType !== "task_event") {
      return;
    }
    assert.equal(request.requestId, REQUEST);
    assert.equal(request.time, REQUEST_TIME);
    assert.equal(request.taskId, TASK_ID);
    assert.equal(request.gate, "publish");
    assert.equal(request.exactAction, ACTION);
    assert.equal(request.requestedBy, chief_orchestrator);
    assert.equal(request.status, "pending");
    assert.equal(request.cost, null);
    assert.equal(waiting.eventId, WAIT_EVENT);
    assert.equal(waiting.time, WAIT_TIME);
    assert.equal(waiting.eventType, "waiting_for_approval");
    assert.equal(waiting.status, EVENT_STATUS.waiting_for_approval);
    assert.equal(waiting.approvalRequestId, REQUEST);
    assert.equal(waiting.gate, request.gate);
    assert.equal(waiting.approvalRequired, true);
    assert.equal(projections(records).length, 0);
    assert.equal(records.some((record) => record.recordType === "approval_response"), false);
    assert.throws(
      () => assertApproved(records, { requestId: REQUEST, gate: "publish", exactAction: ACTION }),
      (error: unknown) => error instanceof Error,
    );
    const before = readFileSync(file);
    assert.throws(
      () => projectDecision(file, projectionInput()),
      (error: unknown) => error instanceof CoordinatorError,
    );
    assert.deepEqual(readFileSync(file), before);
    assert.deepEqual(replay(file), records);
  });
});

test("rejects a requester other than the chief orchestrator without writing", () => {
  withTemp((dir) => {
    const file = join(dir, "requester.jsonl");
    const before = snapshot(file);
    assert.throws(
      () => requestApproval(file, requestInput({ requestedBy: content_studio_manager })),
      (error: unknown) => error instanceof ValidationError,
    );
    assertUnchanged(file, before);
  });
});

test("keeps caller identifiers and timestamps, including hex letter case", () => {
  withTemp((dir) => {
    const file = join(dir, "case.jsonl");
    requestApproval(file, requestInput({ requestId: REQUEST_UPPER }));
    append(ownerResponse("approved", { requestId: REQUEST_UPPER }), file);
    projectDecision(file, projectionInput({ requestId: REQUEST.toLowerCase() }));
    const records = replay(file);
    const request = records[0];
    const waiting = records[1];
    const response = records[2];
    const projected = records[3];
    assert.ok(request?.recordType === "approval_request");
    assert.ok(waiting?.recordType === "task_event");
    assert.ok(response?.recordType === "approval_response");
    assert.ok(projected?.recordType === "task_event");
    if (
      request?.recordType !== "approval_request" ||
      waiting?.recordType !== "task_event" ||
      response?.recordType !== "approval_response" ||
      projected?.recordType !== "task_event"
    ) {
      return;
    }
    assert.equal(request.requestId, REQUEST_UPPER);
    assert.equal(waiting.approvalRequestId, REQUEST_UPPER);
    assert.equal(response.requestId, REQUEST_UPPER);
    assert.equal(projected.approvalRequestId, REQUEST.toLowerCase());
    assert.equal(request.time, REQUEST_TIME);
    assert.equal(waiting.time, WAIT_TIME);
    assert.equal(response.time, RESPONSE_TIME);
    assert.equal(projected.time, PROJECT_TIME);
    assert.equal(projected.eventId, PROJECT_EVENT);
  });
});

test("an approved response produces one approved projection and does not grant by itself", () => {
  withTemp((dir) => {
    const file = join(dir, "approved.jsonl");
    requestApproval(file, requestInput());
    append(ownerResponse("approved"), file);
    projectDecision(file, projectionInput());
    const records = replay(file);
    assert.equal(records.length, 4);
    const projected = records[3];
    assert.ok(projected?.recordType === "task_event");
    if (projected?.recordType !== "task_event") {
      return;
    }
    assert.equal(projected.eventType, "approved");
    assert.equal(projected.status, "done");
    assert.equal(projected.status, EVENT_STATUS.approved);
    assert.equal(projected.approvalRequestId, REQUEST);
    assert.equal(projected.gate, "publish");
    assert.equal(projections(records).length, 1);
    const grant = assertApproved(records, { requestId: REQUEST, gate: "publish", exactAction: ACTION });
    assert.equal(grant.recordType, "approval_response");
    assert.equal(grant.responseId, RESPONSE);
    const withoutResponse = records.filter((record) => record.recordType !== "approval_response");
    assert.throws(
      () => assertApproved(withoutResponse, { requestId: REQUEST, gate: "publish", exactAction: ACTION }),
      (error: unknown) => error instanceof Error,
    );
    assert.deepEqual(readFileSync(file), Buffer.from(records.map((record) => `${JSON.stringify(record)}\n`).join(""), "utf8"));
  });
});

test("a rejected response produces one rejected projection and is not approval", () => {
  withTemp((dir) => {
    const file = join(dir, "rejected.jsonl");
    requestApproval(file, requestInput());
    append(ownerResponse("rejected"), file);
    projectDecision(file, projectionInput({ description: "The owner rejected it." }));
    const records = replay(file);
    const projected = records[3];
    assert.ok(projected?.recordType === "task_event");
    if (projected?.recordType !== "task_event") {
      return;
    }
    assert.equal(projected.eventType, "rejected");
    assert.equal(projected.status, "failed");
    assert.equal(projected.status, EVENT_STATUS.rejected);
    assert.equal(projections(records).length, 1);
    assert.throws(
      () => assertApproved(records, { requestId: REQUEST, gate: "publish", exactAction: ACTION }),
      (error: unknown) => error instanceof Error,
    );
  });
});

test("a mismatched gate, request, or exact action writes nothing", () => {
  withTemp((dir) => {
    const file = join(dir, "mismatch.jsonl");
    requestApproval(file, requestInput());
    append(ownerResponse("approved"), file);
    const before = readFileSync(file);
    const attempts: Array<Partial<DecisionProjectionInput>> = [
      { gate: "spend" },
      { requestId: OTHER_REQUEST },
      { exactAction: `${ACTION} ` },
      { exactAction: ACTION.toUpperCase() },
    ];
    for (const overrides of attempts) {
      assert.throws(
        () => projectDecision(file, projectionInput(overrides)),
        (error: unknown) => error instanceof CoordinatorError,
      );
      assert.deepEqual(readFileSync(file), before);
    }
    assert.equal(projections(readAll(file)).length, 0);
  });
});

test("a duplicate response and a duplicate projection leave prior bytes unchanged", () => {
  withTemp((dir) => {
    const file = join(dir, "duplicate.jsonl");
    requestApproval(file, requestInput());
    append(ownerResponse("approved"), file);
    const afterResponse = readFileSync(file);
    assert.throws(() => append(ownerResponse("approved", { responseId: RESPONSE_2 }), file));
    assert.deepEqual(readFileSync(file), afterResponse);
    projectDecision(file, projectionInput());
    const afterProjection = readFileSync(file);
    assert.equal(projections(readAll(file)).length, 1);
    assert.throws(
      () => projectDecision(file, projectionInput({ eventId: PROJECT_EVENT_2, time: "2026-11-11T13:00:04.000Z" })),
      (error: unknown) => error instanceof CoordinatorError,
    );
    assert.deepEqual(readFileSync(file), afterProjection);
    assert.equal(replay(file).length, 4);
  });
});

test("invalid input and invalid ordering leave the log byte-for-byte unchanged", () => {
  withTemp((dir) => {
    const absent = join(dir, "absent.jsonl");
    assert.throws(
      () => projectDecision(absent, projectionInput()),
      (error: unknown) => error instanceof CoordinatorError,
    );
    assert.equal(existsSync(absent), false);

    const earlyWaiting = join(dir, "early-waiting.jsonl");
    assert.throws(
      () =>
        requestApproval(
          earlyWaiting,
          requestInput({ waiting: { ...requestInput().waiting, time: "2026-11-11T12:59:59.000Z" } }),
        ),
      (error: unknown) => error instanceof CoordinatorError,
    );
    assert.equal(existsSync(earlyWaiting), false);

    const file = join(dir, "invalid.jsonl");
    requestApproval(file, requestInput());
    const seeded = readFileSync(file);
    const badRequests: Array<Partial<ApprovalRequestInput>> = [
      { requestId: "" },
      { taskId: "" },
      { exactAction: "" },
      { gate: "not-a-gate" },
      { cost: { amount: "nope", currency: "JPY" } },
      {
        waiting: {
          eventId: WAIT_EVENT,
          time: WAIT_TIME,
          floor: "",
          agent: chief_orchestrator,
          description: "Waiting for the owner.",
        },
      },
      {
        waiting: {
          eventId: "11111111-1111-4111-8111-111111111119",
          time: WAIT_TIME,
          floor: headquarters,
          agent: chief_orchestrator,
          description: "",
        },
      },
      {
        waiting: {
          eventId: "11111111-1111-4111-8111-11111111111a",
          time: WAIT_TIME,
          floor: headquarters,
          agent: chief_orchestrator,
          description: "z".repeat(281),
        },
      },
    ];
    for (const overrides of badRequests) {
      assert.throws(() => requestApproval(file, requestInput({ requestId: OTHER_REQUEST, ...overrides })));
      assert.deepEqual(readFileSync(file), seeded);
    }

    append(ownerResponse("approved"), file);
    const withResponse = readFileSync(file);
    assert.throws(
      () => projectDecision(file, projectionInput({ time: REQUEST_TIME })),
      (error: unknown) => error instanceof CoordinatorError,
    );
    assert.throws(() =>
      append(ownerResponse("approved", { time: "2026-11-11T12:59:59.000Z", responseId: RESPONSE_2 }), file),
    );
    assert.deepEqual(readFileSync(file), withResponse);
    assert.equal(projections(readAll(file)).length, 0);
  });
});

test("the coordinator does not construct an approval response or call the network", () => {
  const sources = ["../src/approvals.ts", "../src/tasks.ts", "../src/roles.ts"].map((path) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"),
  );
  for (const source of sources) {
    assert.equal(/recordType:\s*"approval_response"/.test(source), false);
    assert.equal(source.includes("decidedBy"), false);
    assert.equal(source.includes("gates.ts"), false);
    assert.equal(source.includes("assertApproved"), false);
    assert.equal(source.includes("randomUUID"), false);
    assert.equal(source.includes("Date.now"), false);
    assert.equal(/node:net|node:https?|node:http/.test(source), false);
    assert.equal(/\bfetch\s*\(/.test(source), false);
    assert.equal(/\b(writeFile|appendFile|mkdir|createWriteStream)\s*\(/.test(source), false);
  }
});
