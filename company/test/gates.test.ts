import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ApprovalError, assertApproved } from "../src/gates.ts";
import { append, readAll, StoreError } from "../src/store.ts";
import { APPROVAL_GATES, type ApprovalGate, type LogRecord } from "../src/types.ts";
import { validateRecord } from "../src/validate.ts";

const REQUEST_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REQUEST_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RESPONSE_A = "33333333-3333-4333-8333-333333333333";
const RESPONSE_B = "33333333-3333-4333-8333-333333333334";
const EVENT_A = "11111111-1111-4111-8111-111111111111";
const EVENT_B = "11111111-1111-4111-8111-111111111112";
const TIME = "2026-11-08T13:00:00.000Z";
const ACTION = "publish pilot-001 to the private review folder";

function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordType: "approval_request",
    requestId: REQUEST_A,
    time: TIME,
    taskId: "task-1",
    gate: "publish",
    requestedBy: "chief_orchestrator",
    what: "Publish the pilot.",
    why: "The owner asked to review it.",
    cost: null,
    affected: "Pilot 001",
    undoPlan: "Unpublish the video.",
    exactAction: ACTION,
    status: "pending",
    ...overrides,
  };
}

function response(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordType: "approval_response",
    responseId: RESPONSE_A,
    time: TIME,
    requestId: REQUEST_A,
    decision: "approved",
    decidedBy: "owner",
    ...overrides,
  };
}

function event(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordType: "task_event",
    eventId: EVENT_A,
    time: TIME,
    taskId: "task-1",
    floor: "content_studio",
    agent: "chief_orchestrator",
    eventType: "approved",
    status: "done",
    description: "Approval recorded.",
    approvalRequired: true,
    gate: "publish",
    approvalRequestId: REQUEST_A,
    ...overrides,
  };
}

// Builds a record through the existing validator, so each test record is a valid log record.
function rec(value: Record<string, unknown>): LogRecord {
  return validateRecord(value);
}

function fails(records: readonly LogRecord[], check: Parameters<typeof assertApproved>[1], includes: string): void {
  assert.throws(
    () => assertApproved(records, check),
    (error: unknown) => error instanceof ApprovalError && error.message.includes(includes),
  );
}

function approvedLog(): LogRecord[] {
  return [rec(request()), rec(response())];
}

const GRANT = { requestId: REQUEST_A, gate: "publish" as ApprovalGate, exactAction: ACTION };

test("returns the approved response when request, gate, and exactAction all match", () => {
  const records = approvedLog();
  const granted = assertApproved(records, GRANT);
  assert.equal(granted.recordType, "approval_response");
  assert.equal(granted.decision, "approved");
  assert.equal(granted.decidedBy, "owner");
  assert.equal(granted.responseId, RESPONSE_A);
  assert.deepEqual(granted, records[1]);
});

test("does not treat a rejected response as approval", () => {
  const records = [rec(request()), rec(response({ decision: "rejected", note: "Not this cut." }))];
  fails(records, GRANT, "rejected, not approved");
});

test("does not treat a request with no response as approval, for every gate", () => {
  for (const gate of APPROVAL_GATES) {
    const cost = gate === "spend" ? { amount: "4000", currency: "JPY" } : null;
    const pending = [rec(request({ gate, cost }))];
    fails(pending, { requestId: REQUEST_A, gate, exactAction: ACTION }, "no approval_response yet");
    const rejected = [rec(request({ gate, cost })), rec(response({ decision: "rejected" }))];
    fails(rejected, { requestId: REQUEST_A, gate, exactAction: ACTION }, "rejected, not approved");
  }
});

test("fails for an unknown request", () => {
  fails([], GRANT, "names no approval_request");
  fails(approvedLog(), { ...GRANT, requestId: REQUEST_B }, "names no approval_request");
  fails([rec(event())], GRANT, "names no approval_request");
});

test("fails when a response comes before its request, and the store never lets that log load", () => {
  const reordered = [rec(response()), rec(request())];
  fails(reordered, GRANT, "before its approval_request");

  const dir = mkdtempSync(join(tmpdir(), "company-gates-"));
  try {
    const file = join(dir, "events.jsonl");
    writeFileSync(file, `${JSON.stringify(response())}\n${JSON.stringify(request())}\n`);
    assert.throws(
      () => readAll(file),
      (error: unknown) => error instanceof StoreError && error.line === 1,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("approval for one gate never satisfies another gate", () => {
  for (const approvedGate of APPROVAL_GATES) {
    const cost = approvedGate === "spend" ? { amount: "10", currency: "JPY" } : null;
    const records = [rec(request({ gate: approvedGate, cost })), rec(response())];
    assert.equal(
      assertApproved(records, { requestId: REQUEST_A, gate: approvedGate, exactAction: ACTION }).decision,
      "approved",
    );
    for (const otherGate of APPROVAL_GATES) {
      if (otherGate !== approvedGate) {
        fails(records, { requestId: REQUEST_A, gate: otherGate, exactAction: ACTION }, "was requested for gate");
      }
    }
  }
});

test("fails for a different exactAction", () => {
  fails(approvedLog(), { ...GRANT, exactAction: "publish pilot-001 to the public channel" }, "different exactAction");
  fails(approvedLog(), { ...GRANT, exactAction: "publish pilot-001" }, "different exactAction");
});

test("compares gate and exactAction case-sensitively", () => {
  fails(approvedLog(), { ...GRANT, gate: "Publish" as ApprovalGate }, "not an approval gate");
  fails(approvedLog(), { ...GRANT, gate: "PUBLISH" as ApprovalGate }, "not an approval gate");
  fails(approvedLog(), { ...GRANT, exactAction: ACTION.toUpperCase() }, "different exactAction");
  fails(approvedLog(), { ...GRANT, exactAction: "Publish pilot-001 to the private review folder" }, "different exactAction");
});

test("does not trim or rewrite gate or exactAction", () => {
  fails(approvedLog(), { ...GRANT, exactAction: ` ${ACTION}` }, "different exactAction");
  fails(approvedLog(), { ...GRANT, exactAction: `${ACTION} ` }, "different exactAction");
  fails(approvedLog(), { ...GRANT, exactAction: `${ACTION}\n` }, "different exactAction");
  fails(approvedLog(), { ...GRANT, gate: " publish" as ApprovalGate }, "not an approval gate");
  fails(approvedLog(), { ...GRANT, gate: "publish " as ApprovalGate }, "not an approval gate");

  const padded = `  ${ACTION}  `;
  const records = [rec(request({ exactAction: padded })), rec(response())];
  assert.equal(assertApproved(records, { ...GRANT, exactAction: padded }).decision, "approved");
  fails(records, { ...GRANT, exactAction: ACTION }, "different exactAction");
});

test("matches UUID references without regard to letter case and keeps the original text", () => {
  const upperRequest = REQUEST_A.toUpperCase();
  const mixedReference = "AaAaAaAa-aAaA-4aAa-8aAa-aAaAaAaAaAaA";
  const records = [rec(request({ requestId: upperRequest })), rec(response({ requestId: mixedReference }))];
  const granted = assertApproved(records, { ...GRANT, requestId: REQUEST_A });
  assert.equal(granted.requestId, mixedReference);
  assert.equal(
    assertApproved(records, { ...GRANT, requestId: mixedReference }).requestId,
    mixedReference,
  );
  assert.equal(records[0]?.recordType === "approval_request" ? records[0].requestId : "", upperRequest);
});

test("never lets a task event grant permission", () => {
  fails([rec(request()), rec(event())], GRANT, "no approval_response yet");
  fails([rec(request()), rec(event()), rec(response({ decision: "rejected" }))], GRANT, "rejected, not approved");
  fails(
    [rec(request()), rec(response({ requestId: REQUEST_A, decision: "rejected" })), rec(event())],
    GRANT,
    "rejected, not approved",
  );
  fails(
    [rec(request({ requestId: REQUEST_B })), rec(event({ approvalRequestId: REQUEST_B }))],
    { ...GRANT, requestId: REQUEST_B },
    "no approval_response yet",
  );
  fails(
    [
      rec(request()),
      rec(event({ eventType: "waiting_for_approval", status: "waiting" })),
      rec(event({ eventId: EVENT_B, eventType: "approved", status: "done" })),
    ],
    GRANT,
    "no approval_response yet",
  );
});

test("approval for one request cannot authorize another request or action", () => {
  const other = "publish pilot-002 to the private review folder";
  const records = [
    rec(request()),
    rec(request({ requestId: REQUEST_B, exactAction: other })),
    rec(response()),
  ];
  assert.equal(assertApproved(records, GRANT).decision, "approved");
  fails(records, { requestId: REQUEST_B, gate: "publish", exactAction: other }, "no approval_response yet");
  fails(records, { requestId: REQUEST_A, gate: "publish", exactAction: other }, "different exactAction");
  fails(records, { requestId: REQUEST_B, gate: "publish", exactAction: ACTION }, "different exactAction");
});

test("fails closed on forged, duplicated, or malformed records", () => {
  const forgedOwner = rec(request());
  const forged = { ...response(), decidedBy: "chief_orchestrator" } as unknown as LogRecord;
  fails([forgedOwner, forged], GRANT, "record 2 is not a valid log record");
  const noDecision = { ...response() } as Record<string, unknown>;
  delete noDecision.decision;
  fails([forgedOwner, noDecision as unknown as LogRecord], GRANT, "record 2 is not a valid log record");
  fails([forgedOwner, "approved" as unknown as LogRecord], GRANT, "record 2 is not a valid log record");
  fails(
    [rec(request()), rec(response()), rec(response({ responseId: RESPONSE_B, decision: "rejected" }))],
    GRANT,
    "more than one approval_response",
  );
  fails(
    [rec(request()), rec(request({ exactAction: "something else" })), rec(response())],
    GRANT,
    "more than one approval_request",
  );
});

test("rejects invalid arguments", () => {
  fails(approvedLog(), { ...GRANT, gate: "share" as ApprovalGate }, "not an approval gate");
  fails(approvedLog(), { ...GRANT, requestId: "" }, "requestId must be");
  fails(approvedLog(), { ...GRANT, exactAction: "" }, "exactAction must be");
  fails(approvedLog(), undefined as unknown as Parameters<typeof assertApproved>[1], "check must name");
  assert.throws(
    () => assertApproved(null as unknown as LogRecord[], GRANT),
    (error: unknown) => error instanceof ApprovalError,
  );
});

test("applies the spend gate as written: a decimal cost is not compared or changed", () => {
  const spend = request({
    gate: "spend",
    cost: { amount: "4000", currency: "JPY" },
    exactAction: "buy the voice take",
  });
  const records = [rec(spend), rec(response())];
  const check = { requestId: REQUEST_A, gate: "spend" as ApprovalGate, exactAction: "buy the voice take" };
  assert.equal(assertApproved(records, check).decision, "approved");
  assert.deepEqual(
    records[0]?.recordType === "approval_request" ? records[0].cost : undefined,
    { amount: "4000", currency: "JPY" },
  );

  const zero = [rec({ ...spend, cost: { amount: "0", currency: "JPY" } }), rec(response())];
  assert.equal(assertApproved(zero, check).decision, "approved");
  const fractional = [rec({ ...spend, cost: { amount: "0.50", currency: "usd" } }), rec(response())];
  assert.equal(assertApproved(fractional, check).decision, "approved");

  fails(records, { ...check, gate: "publish" }, "was requested for gate");
  const publishApproval = [rec(request()), rec(response())];
  fails(publishApproval, { ...GRANT, gate: "spend" }, "was requested for gate");
  assert.throws(
    () => validateRecord({ ...spend, cost: null }),
    (error: unknown) => error instanceof Error && error.message.includes("spend requires"),
  );
});

test("leaves the log records and the stored file unchanged", () => {
  const records = [
    rec(request({ requestId: REQUEST_A.toUpperCase(), exactAction: `  ${ACTION}  ` })),
    rec(event({ eventType: "waiting_for_approval", status: "waiting", approvalRequestId: REQUEST_A })),
    rec(response()),
  ];
  const before = structuredClone(records);
  const frozen = records.map((record) => Object.freeze({ ...record }) as LogRecord);
  const granted = assertApproved(frozen, { ...GRANT, exactAction: `  ${ACTION}  ` });
  assert.deepEqual(records, before);
  assert.deepEqual(frozen, before);
  assert.equal(granted.requestId, REQUEST_A);

  const dir = mkdtempSync(join(tmpdir(), "company-gates-"));
  try {
    const file = join(dir, "events.jsonl");
    append(request(), file);
    append(event({ eventType: "waiting_for_approval", status: "waiting" }), file);
    append(response(), file);
    const bytes = readFileSync(file);
    assert.equal(assertApproved(readAll(file), GRANT).decision, "approved");
    assert.deepEqual(readFileSync(file), bytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const T1 = "2026-11-08T12:00:00.000Z";
const T2 = "2026-11-08T14:00:00.000Z";

test("rejects a response dated before its request even when it follows the request in the array", () => {
  const inverted = [rec(request({ time: T2 })), rec(response({ time: T1 }))];
  fails(inverted, GRANT, "earlier than request time");
  const oneMillisecondEarly = [
    rec(request({ time: T2 })),
    rec(response({ time: "2026-11-08T13:59:59.999Z" })),
  ];
  fails(oneMillisecondEarly, GRANT, "earlier than request time");

  // The store refuses the same sequence, so the store and the approval gate agree.
  const dir = mkdtempSync(join(tmpdir(), "company-gates-"));
  try {
    const file = join(dir, "events.jsonl");
    append(request({ time: T2 }), file);
    assert.throws(
      () => append(response({ time: T1 }), file),
      (error: unknown) => error instanceof StoreError && error.message.includes("earlier than request time"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("accepts a response dated equal to or later than its request", () => {
  const equal = [rec(request({ time: T2 })), rec(response({ time: T2 }))];
  assert.equal(assertApproved(equal, GRANT).time, T2);
  const later = [rec(request({ time: T1 })), rec(response({ time: T2 }))];
  assert.equal(assertApproved(later, GRANT).time, T2);
  const oneMillisecondLater = [
    rec(request({ time: T2 })),
    rec(response({ time: "2026-11-08T14:00:00.001Z" })),
  ];
  assert.equal(assertApproved(oneMillisecondLater, GRANT).decision, "approved");
});

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

test("leaves the input unchanged after success and failure, and returns a copy", () => {
  const good = [rec(request({ time: T1 })), rec(response({ time: T2, note: "Looks right." }))];
  const goodBefore = structuredClone(good);
  const granted = assertApproved(deepFreeze(good), GRANT);
  assert.deepEqual(good, goodBefore);

  assert.notEqual(granted, good[1]);
  assert.deepEqual(granted, good[1]);
  const mutable = granted as { decision: string; note?: string };
  mutable.decision = "rejected";
  mutable.note = "changed by the caller";
  assert.deepEqual(good, goodBefore);
  assert.equal(assertApproved(good, GRANT).decision, "approved");

  const bad = [rec(request({ time: T2 })), rec(response({ time: T1 }))];
  const badBefore = structuredClone(bad);
  fails(deepFreeze(bad), GRANT, "earlier than request time");
  assert.deepEqual(bad, badBefore);
});
