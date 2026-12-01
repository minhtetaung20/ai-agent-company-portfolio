import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { append, readAll, StoreError } from "../src/store.ts";
import { ValidationError } from "../src/validate.ts";

const EVENT_A = "11111111-1111-4111-8111-111111111111";
const EVENT_B = "11111111-1111-4111-8111-111111111112";
const REQUEST_A = "22222222-2222-4222-8222-222222222222";
const REQUEST_B = "22222222-2222-4222-8222-222222222223";
const RESPONSE_A = "33333333-3333-4333-8333-333333333333";
const RESPONSE_B = "33333333-3333-4333-8333-333333333334";
const SHARED = "44444444-4444-4444-8444-444444444444";
const TIME = "2026-11-08T13:00:00.000Z";

function taskEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordType: "task_event",
    eventId: EVENT_A,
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
    exactAction: "publish pilot-001 to the private review folder",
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

function withTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "company-store-"));
  assert.equal(resolve(dir).startsWith(resolve("data")), false);
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function assertSameBytes(file: string, before: Buffer): void {
  assert.deepEqual(readFileSync(file), before);
}

test("appends the first record to an absent or empty log", () => {
  withTemp((dir) => {
    const absent = join(dir, "nested", "events.jsonl");
    assert.deepEqual(readAll(absent), []);
    append(taskEvent(), absent);
    assert.equal(existsSync(absent), true);
    const stored = readAll(absent);
    assert.equal(stored.length, 1);
    assert.equal(stored[0]?.recordType, "task_event");
    assert.equal(readFileSync(absent, "utf8"), `${JSON.stringify(stored[0])}\n`);

    const empty = join(dir, "empty.jsonl");
    writeFileSync(empty, "");
    assert.deepEqual(readAll(empty), []);
    append(taskEvent({ eventId: EVENT_B }), empty);
    assert.equal(readAll(empty).length, 1);
  });
});

test("stores every record type and reads them back in order", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(taskEvent(), file);
    append(request(), file);
    append(response({ note: "Reviewed." }), file);
    const records = readAll(file);
    assert.deepEqual(
      records.map((record) => record.recordType),
      ["task_event", "approval_request", "approval_response"],
    );
    assert.equal(records[0]?.recordType === "task_event" ? records[0].eventId : "", EVENT_A);
    assert.equal(records[1]?.recordType === "approval_request" ? records[1].requestId : "", REQUEST_A);
    assert.equal(records[2]?.recordType === "approval_response" ? records[2].note : "", "Reviewed.");
  });
});

test("writes exactly one newline for each record", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(taskEvent(), file);
    append(request(), file);
    append(response(), file);
    const text = readFileSync(file, "utf8");
    assert.equal(text.endsWith("\n"), true);
    assert.equal(text.includes("\r"), false);
    assert.equal(text.includes("\n\n"), false);
    assert.equal(text.split("\n").length - 1, 3);
  });
});

test("keeps earlier bytes unchanged after another append", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(taskEvent(), file);
    const first = readFileSync(file);
    append(request(), file);
    const second = readFileSync(file);
    assert.deepEqual(second.subarray(0, first.length), first);
    append(response(), file);
    const third = readFileSync(file);
    assert.deepEqual(third.subarray(0, second.length), second);
    assert.ok(third.length > second.length);
  });
});

test("leaves the log untouched when the new record fails schema validation", () => {
  withTemp((dir) => {
    const missing = join(dir, "uncreated", "events.jsonl");
    assert.throws(
      () => append({ recordType: "task_event" }, missing),
      (error: unknown) => error instanceof ValidationError,
    );
    assert.equal(existsSync(join(dir, "uncreated")), false);

    const file = join(dir, "events.jsonl");
    append(taskEvent(), file);
    const before = readFileSync(file);
    assert.throws(
      () => append({ recordType: "approval_request", requestId: REQUEST_B }, file),
      (error: unknown) => error instanceof ValidationError,
    );
    assertSameBytes(file, before);
  });
});

test("rejects a duplicate eventId and preserves the file", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(taskEvent(), file);
    const before = readFileSync(file);
    assert.throws(
      () => append(taskEvent({ description: "Again." }), file),
      (error: unknown) =>
        error instanceof StoreError && error.line === 2 && error.message.includes("duplicate eventId"),
    );
    assertSameBytes(file, before);
  });
});

test("rejects a duplicate requestId and preserves the file", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(request(), file);
    const before = readFileSync(file);
    assert.throws(
      () => append(request({ exactAction: "publish a different cut" }), file),
      (error: unknown) =>
        error instanceof StoreError && error.line === 2 && error.message.includes("duplicate requestId"),
    );
    assertSameBytes(file, before);
  });
});

test("rejects a duplicate responseId and preserves the file", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(request(), file);
    append(response(), file);
    const before = readFileSync(file);
    assert.throws(
      () => append(response({ decision: "rejected", responseId: RESPONSE_A }), file),
      (error: unknown) =>
        error instanceof StoreError && error.line === 3 && error.message.includes("duplicate responseId"),
    );
    assertSameBytes(file, before);
    append(request({ requestId: REQUEST_B }), file);
    append(response({ responseId: RESPONSE_B, requestId: REQUEST_B }), file);
    assert.equal(readAll(file).length, 4);
  });
});

test("rejects malformed JSON already in the log and preserves the file", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(taskEvent(), file);
    appendFileSync(file, "{not-json}\n");
    const before = readFileSync(file);
    assert.throws(
      () => readAll(file),
      (error: unknown) => error instanceof StoreError && error.line === 2 && error.message.includes("malformed JSON"),
    );
    assert.throws(
      () => append(request(), file),
      (error: unknown) => error instanceof StoreError && error.line === 2,
    );
    assertSameBytes(file, before);
  });
});

test("rejects an existing schema-invalid record and preserves the file", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(taskEvent(), file);
    appendFileSync(file, '{"recordType":"task_event"}\n');
    const before = readFileSync(file);
    assert.throws(
      () => readAll(file),
      (error: unknown) => error instanceof StoreError && error.line === 2 && error.message.includes("missing field"),
    );
    assert.throws(() => append(request(), file), (error: unknown) => error instanceof StoreError && error.line === 2);
    assertSameBytes(file, before);
  });
});

test("preserves every original byte when an append is rejected", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(taskEvent(), file);
    append(request(), file);
    const before = readFileSync(file);
    assert.throws(() => append(taskEvent({ description: "Duplicate." }), file));
    assert.throws(() => append({ recordType: "task_event", eventId: EVENT_B }, file));
    assertSameBytes(file, before);
    assert.equal(readAll(file).length, 2);
  });
});

test("does not treat reference ids as record ids", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(request(), file);
    append(
      taskEvent({
        eventId: EVENT_B,
        eventType: "waiting_for_approval",
        status: "waiting",
        approvalRequired: true,
        gate: "publish",
        approvalRequestId: REQUEST_A,
      }),
      file,
    );
    append(response({ requestId: REQUEST_A, responseId: RESPONSE_B }), file);
    const records = readAll(file);
    assert.equal(records.length, 3);
    assert.equal(
      records[1]?.recordType === "task_event" ? records[1].approvalRequestId : "",
      REQUEST_A,
    );
  });
});

test("rejects the same id used as an eventId and a requestId", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(taskEvent({ eventId: SHARED }), file);
    const before = readFileSync(file);
    assert.throws(
      () => append(request({ requestId: SHARED }), file),
      (error: unknown) =>
        error instanceof StoreError && error.line === 2 && error.message.includes("duplicate requestId"),
    );
    assertSameBytes(file, before);
  });
});

const UPPER_ID = "ABCDEF01-ABCD-4BCD-8BCD-ABCDEF012345";
const LOWER_ID = UPPER_ID.toLowerCase();
const MIXED_ID = "AbCdEf01-aBcD-4bCd-8BcD-AbCdEf012345";

function line(record: Record<string, unknown>): string {
  return `${JSON.stringify(record)}\n`;
}

test("treats ids that differ only by letter case as the same event, request, or response id", () => {
  withTemp((dir) => {
    const events = join(dir, "events.jsonl");
    append(taskEvent({ eventId: LOWER_ID }), events);
    const eventBytes = readFileSync(events);
    assert.throws(
      () => append(taskEvent({ eventId: UPPER_ID }), events),
      (error: unknown) =>
        error instanceof StoreError && error.line === 2 && error.message.includes("duplicate eventId"),
    );
    assertSameBytes(events, eventBytes);

    const requests = join(dir, "requests.jsonl");
    append(request({ requestId: UPPER_ID }), requests);
    const requestBytes = readFileSync(requests);
    assert.throws(
      () => append(request({ requestId: MIXED_ID }), requests),
      (error: unknown) =>
        error instanceof StoreError && error.line === 2 && error.message.includes("duplicate requestId"),
    );
    assertSameBytes(requests, requestBytes);

    const responses = join(dir, "responses.jsonl");
    append(request(), responses);
    append(response({ responseId: MIXED_ID }), responses);
    const responseBytes = readFileSync(responses);
    assert.throws(
      () => append(response({ responseId: LOWER_ID }), responses),
      (error: unknown) =>
        error instanceof StoreError && error.line === 3 && error.message.includes("duplicate responseId"),
    );
    assertSameBytes(responses, responseBytes);
  });
});

test("treats case-variant ids as duplicates across record kinds", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(taskEvent({ eventId: LOWER_ID }), file);
    const afterEvent = readFileSync(file);
    assert.throws(
      () => append(request({ requestId: UPPER_ID }), file),
      (error: unknown) =>
        error instanceof StoreError && error.line === 2 && error.message.includes("duplicate requestId"),
    );
    assert.throws(
      () => append(response({ responseId: MIXED_ID }), file),
      (error: unknown) =>
        error instanceof StoreError && error.line === 2 && error.message.includes("duplicate responseId"),
    );
    assertSameBytes(file, afterEvent);

    const other = join(dir, "requests.jsonl");
    append(request({ requestId: UPPER_ID }), other);
    const afterRequest = readFileSync(other);
    assert.throws(
      () => append(response({ responseId: LOWER_ID }), other),
      (error: unknown) => error instanceof StoreError && error.message.includes("duplicate responseId"),
    );
    assert.throws(
      () => append(taskEvent({ eventId: MIXED_ID }), other),
      (error: unknown) => error instanceof StoreError && error.message.includes("duplicate eventId"),
    );
    assertSameBytes(other, afterRequest);
  });
});

test("keeps the original id text and does not count references as ids", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(request({ requestId: UPPER_ID }), file);
    append(
      taskEvent({
        eventId: EVENT_B,
        eventType: "waiting_for_approval",
        status: "waiting",
        approvalRequired: true,
        gate: "publish",
        approvalRequestId: LOWER_ID,
      }),
      file,
    );
    append(response({ responseId: RESPONSE_B, requestId: MIXED_ID }), file);
    const text = readFileSync(file, "utf8");
    assert.ok(text.includes(`"requestId":"${UPPER_ID}"`));
    assert.ok(text.includes(`"approvalRequestId":"${LOWER_ID}"`));
    assert.ok(text.includes(`"requestId":"${MIXED_ID}"`));
    const records = readAll(file);
    assert.equal(records.length, 3);
    assert.equal(records[0]?.recordType === "approval_request" ? records[0].requestId : "", UPPER_ID);
  });
});

test("rejects a case-variant duplicate already in the log and names its line", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    writeFileSync(
      file,
      line(taskEvent({ eventId: LOWER_ID })) + line(taskEvent({ eventId: UPPER_ID, description: "Again." })),
    );
    const before = readFileSync(file);
    assert.throws(
      () => readAll(file),
      (error: unknown) =>
        error instanceof StoreError && error.line === 2 && error.message.includes("duplicate eventId"),
    );
    assert.throws(
      () => append(request(), file),
      (error: unknown) => error instanceof StoreError && error.line === 2,
    );
    assertSameBytes(file, before);
  });
});

test("reports the earliest bad line even when a later line has CR LF or no final newline", () => {
  const good = line(taskEvent());
  const second = line(request());
  const cases: Array<{ name: string; content: string; line: number; includes: string }> = [
    {
      name: "malformed then CR LF",
      content: `${good}{bad}\n${JSON.stringify(second)}\r\n`,
      line: 2,
      includes: "malformed JSON",
    },
    {
      name: "malformed then incomplete",
      content: `${good}{bad}\n${JSON.stringify(second)}`,
      line: 2,
      includes: "malformed JSON",
    },
    {
      name: "blank then CR LF",
      content: `${good}\n${JSON.stringify(second)}\r\n`,
      line: 2,
      includes: "blank line",
    },
    {
      name: "blank then incomplete",
      content: `${good}   \n${JSON.stringify(second)}`,
      line: 2,
      includes: "blank line",
    },
    {
      name: "schema-invalid then CR LF",
      content: `${good}{"recordType":"task_event"}\n${JSON.stringify(second)}\r\n`,
      line: 2,
      includes: "missing field",
    },
    {
      name: "schema-invalid then incomplete",
      content: `${good}{"recordType":"task_event"}\n${JSON.stringify(second)}`,
      line: 2,
      includes: "missing field",
    },
    {
      name: "duplicate then CR LF",
      content: `${good}${line(taskEvent({ description: "Again." }))}${JSON.stringify(second)}\r\n`,
      line: 2,
      includes: "duplicate eventId",
    },
    {
      name: "duplicate then incomplete",
      content: `${good}${line(taskEvent({ description: "Again." }))}${JSON.stringify(second)}`,
      line: 2,
      includes: "duplicate eventId",
    },
    {
      name: "CR LF then incomplete",
      content: `${good}${JSON.stringify(second)}\r\n${JSON.stringify(response())}`,
      line: 2,
      includes: "line ending",
    },
  ];
  withTemp((dir) => {
    for (const [index, item] of cases.entries()) {
      const file = join(dir, `case-${index}.jsonl`);
      writeFileSync(file, item.content);
      const before = readFileSync(file);
      const matches = (error: unknown): boolean =>
        error instanceof StoreError && error.line === item.line && error.message.includes(item.includes);
      assert.throws(() => readAll(file), matches, `readAll: ${item.name}`);
      assert.throws(
        () => append(response({ responseId: RESPONSE_B }), file),
        matches,
        `append: ${item.name}`,
      );
      assertSameBytes(file, before);
    }
  });
});

let nextEvent = 0;

function uniqueId(): string {
  nextEvent += 1;
  return `55555555-5555-4555-8555-${String(nextEvent).padStart(12, "0")}`;
}

const LINKED_STATUS = { waiting_for_approval: "waiting", approved: "done", rejected: "failed" } as const;

function linked(
  eventType: keyof typeof LINKED_STATUS,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return taskEvent({
    eventId: uniqueId(),
    eventType,
    status: LINKED_STATUS[eventType],
    approvalRequired: true,
    gate: "publish",
    approvalRequestId: REQUEST_A,
    ...overrides,
  });
}

// Appending must fail, and an existing file must keep every byte. A relationship or log problem is a
// StoreError on the given 1-based line. A schema problem is a ValidationError, which has no line.
function rejectAppend(file: string, record: unknown, lineNumber: number, includes: string): void {
  const existed = existsSync(file);
  const before = existed ? readFileSync(file) : undefined;
  assert.throws(
    () => append(record, file),
    (error: unknown) =>
      (error instanceof StoreError && error.line === lineNumber && error.message.includes(includes)) ||
      (error instanceof ValidationError && error.message.includes(includes)),
  );
  if (before === undefined) {
    assert.equal(existsSync(file), false);
  } else {
    assertSameBytes(file, before);
  }
}

test("accepts an approved or a rejected response after its request", () => {
  withTemp((dir) => {
    const approved = join(dir, "approved.jsonl");
    append(request(), approved);
    const requestBytes = readFileSync(approved);
    append(response({ decision: "approved" }), approved);
    assert.deepEqual(readFileSync(approved).subarray(0, requestBytes.length), requestBytes);
    const approvedRecords = readAll(approved);
    assert.deepEqual(
      approvedRecords.map((record) => record.recordType),
      ["approval_request", "approval_response"],
    );
    assert.equal(
      approvedRecords[1]?.recordType === "approval_response" ? approvedRecords[1].decision : "",
      "approved",
    );

    const rejected = join(dir, "rejected.jsonl");
    append(request(), rejected);
    append(response({ decision: "rejected", note: "Not this cut." }), rejected);
    const rejectedRecords = readAll(rejected);
    assert.equal(
      rejectedRecords[1]?.recordType === "approval_response" ? rejectedRecords[1].decision : "",
      "rejected",
    );

    const later = join(dir, "later.jsonl");
    append(request(), later);
    append(response({ time: "2026-11-08T13:00:00.001Z" }), later);
    assert.equal(readAll(later).length, 2);
  });
});

test("rejects a response for an unknown request", () => {
  withTemp((dir) => {
    const empty = join(dir, "nested", "events.jsonl");
    rejectAppend(empty, response(), 1, "no earlier approval_request");
    assert.equal(existsSync(join(dir, "nested")), false);

    const file = join(dir, "events.jsonl");
    append(request(), file);
    rejectAppend(file, response({ requestId: REQUEST_B }), 2, "no earlier approval_request");
    rejectAppend(file, response({ requestId: SHARED }), 2, "no earlier approval_request");
  });
});

test("rejects a response that appears before its request and names the line", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    writeFileSync(file, line(response()) + line(request()));
    const before = readFileSync(file);
    const matches = (error: unknown): boolean =>
      error instanceof StoreError && error.line === 1 && error.message.includes("no earlier approval_request");
    assert.throws(() => readAll(file), matches);
    assert.throws(() => append(taskEvent(), file), matches);
    assertSameBytes(file, before);

    const later = join(dir, "later.jsonl");
    writeFileSync(later, line(taskEvent()) + line(response()) + line(request()));
    assert.throws(
      () => readAll(later),
      (error: unknown) => error instanceof StoreError && error.line === 2,
    );
  });
});

test("allows only one response for each request", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(request(), file);
    append(response({ decision: "approved" }), file);
    rejectAppend(file, response({ responseId: RESPONSE_B, decision: "rejected" }), 3, "already has a response");
    rejectAppend(file, response({ responseId: RESPONSE_B, decision: "approved" }), 3, "already has a response");
    append(request({ requestId: REQUEST_B }), file);
    append(response({ responseId: RESPONSE_B, requestId: REQUEST_B }), file);
    assert.equal(readAll(file).length, 4);

    const cased = join(dir, "cased.jsonl");
    append(request({ requestId: UPPER_ID }), cased);
    append(response({ requestId: MIXED_ID }), cased);
    rejectAppend(cased, response({ responseId: RESPONSE_B, requestId: LOWER_ID }), 3, "already has a response");
  });
});

test("rejects a response dated before its request", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(request(), file);
    rejectAppend(file, response({ time: "2026-11-08T12:59:59.999Z" }), 2, "earlier than request time");
  });
});

test("keeps the approved requester and decision authority", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    rejectAppend(file, request({ requestedBy: "content_manager" }), 1, "requestedBy");
    rejectAppend(file, request({ requestedBy: "owner" }), 1, "requestedBy");
    append(request(), file);
    rejectAppend(file, response({ decidedBy: "chief_orchestrator" }), 2, "decidedBy");
    rejectAppend(file, response({ decision: "pending" }), 2, "decision");
    rejectAppend(file, response({ gate: "publish" }), 2, "gate");
    rejectAppend(file, response({ exactAction: "publish pilot-001" }), 2, "exactAction");
  });
});

test("keeps the request's gate and exactAction exactly as submitted", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(request({ gate: "delete", exactAction: "  delete the render folder  " }), file);
    append(response(), file);
    const stored = readAll(file)[0];
    assert.equal(stored?.recordType === "approval_request" ? stored.gate : "", "delete");
    assert.equal(
      stored?.recordType === "approval_request" ? stored.exactAction : "",
      "  delete the render folder  ",
    );
  });
});

test("stores a spend request with a decimal-string cost and no rounding", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(request({ gate: "spend", cost: { amount: "4000", currency: "JPY" } }), file);
    append(
      request({
        requestId: REQUEST_B,
        gate: "spend",
        cost: { amount: "0.50", currency: "usd" },
      }),
      file,
    );
    append(request({ requestId: SHARED, gate: "publish", cost: null }), file);
    const text = readFileSync(file, "utf8");
    assert.ok(text.includes('"cost":{"amount":"4000","currency":"JPY"}'));
    assert.ok(text.includes('"cost":{"amount":"0.50","currency":"usd"}'));
    assert.equal(readAll(file).length, 3);
  });
});

test("rejects spend requests whose cost breaks the plan", () => {
  withTemp((dir) => {
    const missing = join(dir, "nested", "events.jsonl");
    rejectAppend(missing, request({ gate: "spend", cost: null }), 1, "spend requires");
    rejectAppend(missing, request({ gate: "spend", cost: { amount: 4000, currency: "JPY" } }), 1, "cost.amount");
    rejectAppend(missing, request({ gate: "spend", cost: { amount: "1e3", currency: "JPY" } }), 1, "cost.amount");
    rejectAppend(missing, request({ gate: "spend", cost: { amount: "10", currency: " " } }), 1, "cost.currency");
    rejectAppend(
      missing,
      request({ gate: "spend", cost: { amount: "10", currency: "JPY", fee: "1" } }),
      1,
      "cost.fee",
    );
    assert.equal(existsSync(join(dir, "nested")), false);

    const file = join(dir, "events.jsonl");
    append(taskEvent(), file);
    rejectAppend(file, request({ gate: "spend", cost: null }), 2, "spend requires");
  });
});

test("accepts task events that match their request, response, and gate", () => {
  withTemp((dir) => {
    const approved = join(dir, "approved.jsonl");
    append(request(), approved);
    append(linked("waiting_for_approval"), approved);
    append(response({ decision: "approved" }), approved);
    append(linked("approved"), approved);
    assert.equal(readAll(approved).length, 4);

    const rejected = join(dir, "rejected.jsonl");
    append(request({ gate: "delete" }), rejected);
    append(linked("waiting_for_approval", { gate: "delete" }), rejected);
    append(response({ decision: "rejected" }), rejected);
    append(linked("rejected", { gate: "delete" }), rejected);
    assert.equal(readAll(rejected).length, 4);
  });
});

test("rejects linked task events with an unknown request or a different gate", () => {
  withTemp((dir) => {
    for (const eventType of ["waiting_for_approval", "approved", "rejected"] as const) {
      const file = join(dir, `${eventType}.jsonl`);
      rejectAppend(file, linked(eventType), 1, "no earlier approval_request");
      append(request(), file);
      rejectAppend(file, linked(eventType, { approvalRequestId: REQUEST_B }), 2, "no earlier approval_request");
      for (const gate of ["spend", "delete", "external_contact", "production_change"]) {
        rejectAppend(file, linked(eventType, { gate }), 2, "does not match request gate");
      }
      const unlinked = linked(eventType);
      delete unlinked.approvalRequestId;
      rejectAppend(file, unlinked, 2, "approvalRequestId");
    }
  });
});

test("rejects approved and rejected task events that disagree with the response", () => {
  withTemp((dir) => {
    const none = join(dir, "none.jsonl");
    append(request(), none);
    rejectAppend(none, linked("approved"), 2, "no earlier approval_response");
    rejectAppend(none, linked("rejected"), 2, "no earlier approval_response");
    // A task event is not a response: the request is still open for the owner to answer.
    append(response({ decision: "approved" }), none);
    assert.equal(readAll(none).length, 2);

    const approved = join(dir, "approved.jsonl");
    append(request(), approved);
    append(response({ decision: "approved" }), approved);
    rejectAppend(approved, linked("rejected"), 3, "does not match response decision");

    const rejected = join(dir, "rejected.jsonl");
    append(request(), rejected);
    append(response({ decision: "rejected" }), rejected);
    rejectAppend(rejected, linked("approved"), 3, "does not match response decision");
  });
});

test("rejects waiting_for_approval after the request already has a response", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    append(request(), file);
    append(response(), file);
    rejectAppend(file, linked("waiting_for_approval"), 3, "comes after its response");
  });
});

test("reports the line of a broken relationship in a stored log", () => {
  withTemp((dir) => {
    const cases: Array<{ name: string; content: string; line: number; includes: string }> = [
      {
        name: "second response",
        content: line(taskEvent()) + line(request()) + line(response()) + line(response({ responseId: RESPONSE_B })),
        line: 4,
        includes: "already has a response",
      },
      {
        name: "approved without response",
        content: line(request()) + line(taskEvent()) + line(linked("approved")),
        line: 3,
        includes: "no earlier approval_response",
      },
      {
        name: "gate mismatch",
        content: line(request()) + line(linked("waiting_for_approval", { gate: "delete" })),
        line: 2,
        includes: "does not match request gate",
      },
      {
        name: "earlier relationship error before CR LF",
        content: `${line(response())}${JSON.stringify(request())}\r\n`,
        line: 1,
        includes: "no earlier approval_request",
      },
      {
        name: "earlier relationship error before incomplete tail",
        content: `${line(request())}${line(response({ time: "2026-11-08T12:00:00.000Z" }))}${JSON.stringify(taskEvent())}`,
        line: 2,
        includes: "earlier than request time",
      },
    ];
    for (const [index, item] of cases.entries()) {
      const file = join(dir, `case-${index}.jsonl`);
      writeFileSync(file, item.content);
      const before = readFileSync(file);
      const matches = (error: unknown): boolean =>
        error instanceof StoreError && error.line === item.line && error.message.includes(item.includes);
      assert.throws(() => readAll(file), matches, `readAll: ${item.name}`);
      assert.throws(() => append(taskEvent({ eventId: uniqueId() }), file), matches, `append: ${item.name}`);
      assertSameBytes(file, before);
    }
  });
});

test("rejects blank lines, incomplete lines, and CR LF", () => {
  withTemp((dir) => {
    const blank = join(dir, "blank.jsonl");
    append(taskEvent(), blank);
    appendFileSync(blank, "\n");
    const blankBytes = readFileSync(blank);
    assert.throws(
      () => readAll(blank),
      (error: unknown) => error instanceof StoreError && error.line === 2 && error.message.includes("blank line"),
    );
    assert.throws(() => append(request(), blank));
    assertSameBytes(blank, blankBytes);

    const incomplete = join(dir, "incomplete.jsonl");
    writeFileSync(incomplete, JSON.stringify(taskEvent()));
    const incompleteBytes = readFileSync(incomplete);
    assert.throws(
      () => readAll(incomplete),
      (error: unknown) => error instanceof StoreError && error.line === 1 && error.message.includes("incomplete line"),
    );
    assert.throws(() => append(request(), incomplete));
    assertSameBytes(incomplete, incompleteBytes);

    const crlf = join(dir, "crlf.jsonl");
    writeFileSync(crlf, `${JSON.stringify(request())}\r\n`);
    const crlfBytes = readFileSync(crlf);
    assert.throws(
      () => readAll(crlf),
      (error: unknown) => error instanceof StoreError && error.line === 1 && error.message.includes("line ending"),
    );
    assert.throws(() => append(response(), crlf));
    assertSameBytes(crlf, crlfBytes);
  });
});
