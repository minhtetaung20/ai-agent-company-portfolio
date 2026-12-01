import assert from "node:assert/strict";
import { test } from "node:test";

import type { ApprovalRequest, ApprovalResponse, TaskEvent } from "../src/types.ts";
import { ValidationError, validateRecord } from "../src/validate.ts";

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const RESPONSE_ID = "33333333-3333-4333-8333-333333333333";
const TIME = "2026-11-08T13:00:00.000Z";

function taskEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordType: "task_event",
    eventId: EVENT_ID,
    time: TIME,
    taskId: "task-1",
    floor: "content_studio",
    agent: "chief_orchestrator",
    eventType: "task_received",
    status: "open",
    description: "Task received.",
    approvalRequired: false,
    ...overrides,
  };
}

function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordType: "approval_request",
    requestId: REQUEST_ID,
    time: TIME,
    taskId: "task-1",
    gate: "publish",
    requestedBy: "chief_orchestrator",
    what: "Publish the pilot.",
    why: "The owner asked to review it.",
    cost: null,
    affected: "Pilot 001",
    undoPlan: "Unpublish the video.",
    exactAction: "publish pilot-001 to the private review folder",
    status: "pending",
    ...overrides,
  };
}

function response(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordType: "approval_response",
    responseId: RESPONSE_ID,
    time: TIME,
    requestId: REQUEST_ID,
    decision: "approved",
    decidedBy: "owner",
    ...overrides,
  };
}

function without(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const copy = { ...record };
  delete copy[key];
  return copy;
}

function asTask(value: unknown): TaskEvent {
  const record = validateRecord(value);
  assert.equal(record.recordType, "task_event");
  return record;
}

function asRequest(value: unknown): ApprovalRequest {
  const record = validateRecord(value);
  assert.equal(record.recordType, "approval_request");
  return record;
}

function asResponse(value: unknown): ApprovalResponse {
  const record = validateRecord(value);
  assert.equal(record.recordType, "approval_response");
  return record;
}

function reject(value: unknown, field: string): void {
  assert.throws(
    () => validateRecord(value),
    (error: unknown) => error instanceof ValidationError && error.field === field,
  );
}

test("accepts an open task event with no gate", () => {
  const record = asTask(taskEvent());
  assert.equal(record.recordType, "task_event");
  assert.equal(record.eventType, "task_received");
  assert.equal(record.status, "open");
  assert.equal("gate" in record, false);
  assert.equal("approvalRequestId" in record, false);
});

test("accepts a gated open task event", () => {
  const record = asTask(taskEvent({ approvalRequired: true, gate: "delete" }));
  assert.equal(record.approvalRequired, true);
  assert.equal(record.gate, "delete");
});

test("accepts linked approval events with a gate and request id", () => {
  const waiting = asTask(
    taskEvent({
      eventType: "waiting_for_approval",
      status: "waiting",
      approvalRequired: true,
      gate: "spend",
      approvalRequestId: REQUEST_ID,
    }),
  );
  const approved = asTask(
    taskEvent({
      eventType: "approved",
      status: "done",
      approvalRequired: true,
      gate: "publish",
      approvalRequestId: REQUEST_ID,
    }),
  );
  const rejected = asTask(
    taskEvent({
      eventType: "rejected",
      status: "failed",
      approvalRequired: true,
      gate: "external_contact",
      approvalRequestId: REQUEST_ID,
    }),
  );
  assert.equal(waiting.approvalRequestId, REQUEST_ID);
  assert.equal(approved.gate, "publish");
  assert.equal(rejected.status, "failed");
});

test("accepts a publish request with null cost and a spend request with a decimal cost", () => {
  const publish = asRequest(request());
  const spend = asRequest(
    request({
      gate: "spend",
      cost: { amount: "4000", currency: "JPY" },
      exactAction: "buy the voice take",
    }),
  );
  assert.equal(publish.cost, null);
  assert.deepEqual(spend.cost, { amount: "4000", currency: "JPY" });
});

test("accepts an owner response with and without a note", () => {
  const bare = asResponse(response());
  const noted = asResponse(response({ decision: "rejected", note: "Not this cut." }));
  assert.equal("note" in bare, false);
  assert.equal(noted.note, "Not this cut.");
});

test("rejects a missing required field", () => {
  reject(without(taskEvent(), "taskId"), "taskId");
  reject(without(request(), "exactAction"), "exactAction");
  reject(without(response(), "requestId"), "requestId");
});

test("rejects unknown fields", () => {
  reject(taskEvent({ extra: true }), "extra");
  reject(request({ gateReason: "later" }), "gateReason");
  reject(response({ gate: "publish" }), "gate");
  reject(response({ exactAction: "publish pilot-001" }), "exactAction");
});

test("rejects unknown and malformed enums", () => {
  reject(taskEvent({ eventType: "paused" }), "eventType");
  reject(taskEvent({ status: "hold" }), "status");
  reject(request({ gate: "share" }), "gate");
  reject(request({ requestedBy: "manager" }), "requestedBy");
  reject(request({ status: "approved" }), "status");
  reject(response({ decision: "maybe" }), "decision");
  reject(response({ decidedBy: "chief_orchestrator" }), "decidedBy");
});

test("rejects illegal eventType and status pairs", () => {
  reject(taskEvent({ eventType: "completed", status: "open" }), "status");
  reject(taskEvent({ eventType: "failed", status: "done" }), "status");
  reject(
    taskEvent({
      eventType: "waiting_for_approval",
      status: "open",
      approvalRequired: true,
      gate: "publish",
      approvalRequestId: REQUEST_ID,
    }),
    "status",
  );
});

test("requires approvalRequestId and a gate only where the event type needs them", () => {
  reject(
    taskEvent({
      eventType: "waiting_for_approval",
      status: "waiting",
      approvalRequired: true,
      gate: "spend",
    }),
    "approvalRequestId",
  );
  reject(
    taskEvent({
      eventType: "approved",
      status: "done",
      approvalRequired: false,
      approvalRequestId: REQUEST_ID,
    }),
    "approvalRequired",
  );
  reject(
    taskEvent({
      eventType: "rejected",
      status: "failed",
      approvalRequired: true,
      approvalRequestId: REQUEST_ID,
    }),
    "gate",
  );
  reject(taskEvent({ approvalRequestId: REQUEST_ID }), "approvalRequestId");
  reject(taskEvent({ approvalRequired: true }), "gate");
  reject(taskEvent({ gate: "publish" }), "gate");
});

test("rejects malformed identifiers, timestamps, and descriptions", () => {
  reject(taskEvent({ eventId: "not-a-uuid" }), "eventId");
  reject(request({ requestId: "22222222-2222-4222-8222-22222222222" }), "requestId");
  reject(response({ responseId: "" }), "responseId");
  reject(taskEvent({ approvalRequired: true, gate: "publish", approvalRequestId: "req-1" }), "approvalRequestId");
  reject(taskEvent({ time: "2026-11-08T13:00:00+00:00" }), "time");
  reject(taskEvent({ time: "2026-02-31T00:00:00.000Z" }), "time");
  reject(taskEvent({ description: "" }), "description");
  reject(taskEvent({ description: "x".repeat(281) }), "description");
  reject(request({ exactAction: "" }), "exactAction");
  reject(null, "record");
  reject(["task_event"], "record");
});

test("rejects a null, numeric, or malformed spend cost and accepts a decimal string", () => {
  reject(request({ gate: "spend", cost: null }), "cost");
  reject(request({ gate: "spend", cost: { amount: 4000, currency: "JPY" } }), "cost.amount");
  reject(request({ gate: "publish", cost: { amount: "1e2", currency: "JPY" } }), "cost.amount");
  reject(request({ gate: "publish", cost: { amount: "-1", currency: "JPY" } }), "cost.amount");
  reject(request({ gate: "publish", cost: { amount: "01", currency: "JPY" } }), "cost.amount");
  reject(request({ gate: "publish", cost: { amount: "10", currency: "" } }), "cost.currency");
  reject(request({ gate: "publish", cost: { amount: "10", currency: "JPY", note: "x" } }), "cost.note");
  const accepted = asRequest(
    request({ gate: "spend", cost: { amount: "0.50", currency: "JPY" } }),
  );
  assert.deepEqual(accepted.cost, { amount: "0.50", currency: "JPY" });
});

const LEGAL_PAIRS = [
  ["task_received", "open"],
  ["assigned", "open"],
  ["started", "open"],
  ["handoff", "open"],
  ["result_returned", "open"],
  ["waiting_for_approval", "waiting"],
  ["approved", "done"],
  ["rejected", "failed"],
  ["completed", "done"],
  ["failed", "failed"],
] as const;

const LINKED_TYPES = new Set(["waiting_for_approval", "approved", "rejected"]);

test("accepts all 10 legal eventType and status pairs", () => {
  for (const [eventType, status] of LEGAL_PAIRS) {
    const linked = LINKED_TYPES.has(eventType);
    const record = asTask(
      taskEvent({
        eventType,
        status,
        ...(linked
          ? { approvalRequired: true, gate: "publish", approvalRequestId: REQUEST_ID }
          : {}),
      }),
    );
    assert.equal(record.eventType, eventType);
    assert.equal(record.status, status);
  }
});

test("rejects representative illegal eventType and status pairs", () => {
  const illegal = [
    ["task_received", "done"],
    ["assigned", "waiting"],
    ["started", "failed"],
    ["handoff", "done"],
    ["result_returned", "waiting"],
    ["approved", "open"],
    ["approved", "failed"],
    ["rejected", "done"],
    ["completed", "failed"],
    ["failed", "open"],
    ["waiting_for_approval", "done"],
  ] as const;
  for (const [eventType, status] of illegal) {
    const linked = LINKED_TYPES.has(eventType);
    reject(
      taskEvent({
        eventType,
        status,
        ...(linked
          ? { approvalRequired: true, gate: "publish", approvalRequestId: REQUEST_ID }
          : {}),
      }),
      "status",
    );
  }
});

test("accepts all five approval gates", () => {
  const gates = ["publish", "spend", "delete", "external_contact", "production_change"] as const;
  for (const gate of gates) {
    const cost = gate === "spend" ? { amount: "0", currency: "JPY" } : null;
    const record = asRequest(request({ gate, cost }));
    assert.equal(record.gate, gate);
  }
});

test("accepts description lengths 1 and 280 and rejects 0 and 281", () => {
  assert.equal(asTask(taskEvent({ description: "x" })).description, "x");
  assert.equal(asTask(taskEvent({ description: "x".repeat(280) })).description.length, 280);
  reject(taskEvent({ description: "" }), "description");
  reject(taskEvent({ description: "x".repeat(281) }), "description");
});

test("rejects whitespace-only text and keeps surrounding spaces when text remains", () => {
  reject(taskEvent({ description: "   " }), "description");
  reject(taskEvent({ description: "\n\t" }), "description");
  reject(taskEvent({ taskId: " " }), "taskId");
  reject(taskEvent({ floor: "\t" }), "floor");
  reject(taskEvent({ agent: "\n" }), "agent");
  reject(request({ exactAction: " " }), "exactAction");
  reject(request({ what: "  " }), "what");
  reject(request({ why: "\t" }), "why");
  reject(request({ affected: "\n" }), "affected");
  reject(request({ undoPlan: "   " }), "undoPlan");
  reject(request({ taskId: " " }), "taskId");
  reject(request({ cost: { amount: "10", currency: " " } }), "cost.currency");
  reject(request({ cost: { amount: "10", currency: "\t" } }), "cost.currency");
  reject(response({ note: " " }), "note");
  reject(response({ note: "\n" }), "note");
  const kept = asRequest(request({ exactAction: "  publish pilot-001  " }));
  assert.equal(kept.exactAction, "  publish pilot-001  ");
  const noted = asResponse(response({ note: "  Not this cut.  " }));
  assert.equal(noted.note, "  Not this cut.  ");
});

test("accepts uppercase UUIDs and rejects nil and invalid variants", () => {
  const upper = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
  assert.equal(asTask(taskEvent({ eventId: upper })).eventId, upper);
  assert.equal(asRequest(request({ requestId: upper })).requestId, upper);
  assert.equal(asResponse(response({ responseId: upper })).responseId, upper);
  reject(taskEvent({ eventId: "00000000-0000-0000-0000-000000000000" }), "eventId");
  reject(request({ requestId: "aaaaaaaa-aaaa-4aaa-caaa-aaaaaaaaaaaa" }), "requestId");
  reject(
    taskEvent({
      approvalRequired: true,
      gate: "publish",
      approvalRequestId: "00000000-0000-0000-0000-000000000000",
    }),
    "approvalRequestId",
  );
});

test("accepts a canonical UTC timestamp and rejects non-canonical forms", () => {
  assert.equal(asTask(taskEvent({ time: "2026-11-08T13:00:00.000Z" })).time, TIME);
  reject(taskEvent({ time: "2026-11-08T13:00:00+09:00" }), "time");
  reject(taskEvent({ time: "2026-02-31T00:00:00.000Z" }), "time");
  reject(taskEvent({ time: "2026-11-08T13:00:00Z" }), "time");
  reject(taskEvent({ time: "2026-11-08T13:00:00.000z" }), "time");
});

test("accepts zero spend amounts", () => {
  assert.deepEqual(
    asRequest(request({ gate: "spend", cost: { amount: "0", currency: "JPY" } })).cost,
    { amount: "0", currency: "JPY" },
  );
  assert.deepEqual(
    asRequest(request({ gate: "spend", cost: { amount: "0.0", currency: "JPY" } })).cost,
    { amount: "0.0", currency: "JPY" },
  );
});

test("rejects malformed and unknown nested cost fields", () => {
  reject(request({ cost: { amount: "10", currency: "JPY", note: "x" } }), "cost.note");
  reject(request({ cost: { amount: "10" } }), "cost.currency");
  reject(request({ cost: { currency: "JPY" } }), "cost.amount");
  reject(request({ cost: { amount: "1e2", currency: "JPY" } }), "cost.amount");
  reject(request({ cost: ["10", "JPY"] }), "cost");
  reject(request({ cost: "10 JPY" }), "cost");
});
