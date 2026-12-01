import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  AdapterError,
  dryRunAdapter,
  runDryRun,
  type DryRunResult,
} from "../src/adapter.ts";
import { ApprovalError, assertApproved } from "../src/gates.ts";
import { failStep, retryStep, startStep, assignSpecialist } from "../src/manager.ts";
import { acceptGoal, completeGoal, projectDecision, requestGate } from "../src/orchestrator.ts";
import { replay } from "../src/replay.ts";
import { chief_orchestrator, content_studio, headquarters } from "../src/roles.ts";
import { append, readAll, StoreError } from "../src/store.ts";
import { appendHandoff } from "../src/tasks.ts";
import { type ApprovalGate, type LogRecord, type TaskEvent } from "../src/types.ts";
import { ValidationError } from "../src/validate.ts";

const TASK = "goal-adapter-1";
const SPECIALIST = "pilot_research";
const OTHER = "pilot_edit";
const EXACT = "publish the private review copy";
const SPACED = "  publish the private review copy  ";
const SPEND = "spend the review budget";
const REQUEST = "22222222-2222-4222-8222-000000000001";
const SPEND_REQUEST = "22222222-2222-4222-8222-000000000002";
const RESPONSE = "33333333-3333-4333-8333-000000000001";
const SPEND_RESPONSE = "33333333-3333-4333-8333-000000000002";

function uid(n: number): string {
  return `11111111-1111-4111-8111-${n.toString(16).padStart(12, "0")}`;
}

function at(second: number): string {
  return `2026-11-14T00:00:${second.toString().padStart(2, "0")}.000Z`;
}

function withTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "company-adapter-"));
  assert.equal(resolve(dir).startsWith(resolve("data")), false);
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function bytes(file: string): Buffer {
  return existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
}

function events(records: readonly LogRecord[]): TaskEvent[] {
  return records.filter((record): record is TaskEvent => record.recordType === "task_event");
}

function ofType(records: readonly LogRecord[], eventType: TaskEvent["eventType"]): TaskEvent[] {
  return events(records).filter((event) => event.eventType === eventType);
}

function prepare(file: string, base = 1): void {
  acceptGoal(file, {
    taskId: TASK,
    received: { eventId: uid(base), time: at(0), description: "Owner goal received." },
    assigned: { eventId: uid(base + 1), time: at(1), description: "Assign the goal to Content Studio." },
  });
  assignSpecialist(file, {
    eventId: uid(base + 2),
    time: at(2),
    taskId: TASK,
    specialist: SPECIALIST,
    description: "Research the name.",
  });
  startStep(file, {
    eventId: uid(base + 3),
    time: at(3),
    taskId: TASK,
    specialist: SPECIALIST,
    description: "Start the research.",
  });
}

function ask(
  file: string,
  requestId: string,
  waitingId: number,
  second: number,
  gate: ApprovalGate,
  exactAction: string,
  cost: { amount: string; currency: string } | null = null,
): void {
  requestGate(file, {
    requestId,
    time: at(second),
    taskId: TASK,
    gate,
    exactAction,
    what: "Perform the exact action.",
    why: "The owner must approve it.",
    affected: "The named record.",
    undoPlan: "Leave the log as the only record.",
    cost,
    waiting: {
      eventId: uid(waitingId),
      time: at(second + 1),
      description: "Waiting for the owner.",
    },
  });
}

function owner(
  file: string,
  requestId: string,
  responseId: string,
  second: number,
  decision: "approved" | "rejected",
): void {
  append(
    {
      recordType: "approval_response",
      responseId,
      requestId,
      time: at(second),
      decidedBy: "owner",
      decision,
      note: decision === "approved" ? "Owner approved." : "Owner rejected.",
    },
    file,
  );
}

function input(eventId: number, second: number, overrides: Partial<Parameters<typeof runDryRun>[2]> = {}) {
  return {
    eventId: uid(eventId),
    time: at(second),
    taskId: TASK,
    requestId: REQUEST,
    specialist: SPECIALIST,
    description: "The dry run finished.",
    ...overrides,
  };
}

test("an approved response lets one dry run return a result and complete", () => {
  withTemp((dir) => {
    const file = join(dir, "accepted.jsonl");
    prepare(file);
    ask(file, REQUEST, 5, 4, "publish", EXACT);
    owner(file, REQUEST, RESPONSE, 6, "approved");
    const result = runDryRun(file, dryRunAdapter("publish", EXACT), input(8, 6));
    assert.deepEqual(result, {
      gate: "publish",
      exactAction: EXACT,
      requestId: REQUEST,
      taskId: TASK,
      eventId: uid(8),
      description: "The dry run finished.",
    } satisfies DryRunResult);
    assert.deepEqual(replay(file), readAll(file));
    let records = readAll(file);
    assert.equal(ofType(records, "result_returned").length, 1);
    assert.equal(ofType(records, "approved").length, 0);
    assert.equal(ofType(records, "handoff").length, 0);
    assert.equal(ofType(records, "failed").length, 0);
    assert.equal(records.filter((record) => record.recordType === "approval_response").length, 1);
    completeGoal(file, {
      eventId: uid(9),
      time: at(7),
      taskId: TASK,
      description: "The goal is complete.",
    });
    records = readAll(file);
    const completed = ofType(records, "completed");
    assert.equal(completed.length, 1);
    assert.equal(completed[0]?.floor, headquarters);
    assert.equal(completed[0]?.agent, chief_orchestrator);
    assert.equal(completed[0]?.status, "done");
    assert.deepEqual(replay(file), readAll(file));
  });
});

test("a pending request with no response throws and writes nothing", () => {
  withTemp((dir) => {
    const file = join(dir, "silent.jsonl");
    prepare(file);
    ask(file, REQUEST, 5, 4, "publish", EXACT);
    const pending = bytes(file);
    assert.throws(() => runDryRun(file, dryRunAdapter("publish", EXACT), input(8, 6)), ApprovalError);
    assert.deepEqual(bytes(file), pending);
    assert.equal(ofType(readAll(file), "result_returned").length, 0);
  });
});

test("a rejected response throws and the manager can still fail and retry", () => {
  withTemp((dir) => {
    const file = join(dir, "rejected.jsonl");
    prepare(file);
    ask(file, REQUEST, 5, 4, "publish", EXACT);
    owner(file, REQUEST, RESPONSE, 6, "rejected");
    const rejected = bytes(file);
    assert.throws(() => runDryRun(file, dryRunAdapter("publish", EXACT), input(8, 7)), ApprovalError);
    assert.deepEqual(bytes(file), rejected);
    failStep(file, {
      eventId: uid(10),
      time: at(7),
      taskId: TASK,
      floor: content_studio,
      agent: SPECIALIST,
      description: "The rejected step failed.",
    });
    retryStep(file, {
      eventId: uid(11),
      time: at(8),
      taskId: TASK,
      floor: content_studio,
      agent: SPECIALIST,
      description: "Retry after the rejection.",
    });
    const records = readAll(file);
    assert.equal(ofType(records, "result_returned").length, 0);
    assert.equal(ofType(records, "failed").length, 1);
    assert.equal(ofType(records, "started").length, 2);
    assert.equal(ofType(records, "handoff").length, 0);
  });
});

test("an approved projection is not permission and a response does not need one", () => {
  withTemp((dir) => {
    const projected = join(dir, "projected.jsonl");
    prepare(projected);
    ask(projected, REQUEST, 5, 4, "publish", EXACT);
    owner(projected, REQUEST, RESPONSE, 6, "approved");
    projectDecision(projected, {
      requestId: REQUEST,
      gate: "publish",
      exactAction: EXACT,
      eventId: uid(20),
      time: at(7),
      taskId: TASK,
      floor: content_studio,
      agent: SPECIALIST,
      description: "Projected approval.",
    });
    const records = readAll(projected);
    const withoutResponse = records.filter((record) => record.recordType !== "approval_response");
    assert.equal(
      withoutResponse.some(
        (record) => record.recordType === "task_event" && record.eventType === "approved",
      ),
      true,
    );
    assert.throws(
      () => assertApproved(withoutResponse, { requestId: REQUEST, gate: "publish", exactAction: EXACT }),
      ApprovalError,
    );

    const open = join(dir, "response-only.jsonl");
    prepare(open);
    ask(open, REQUEST, 5, 4, "publish", EXACT);
    owner(open, REQUEST, RESPONSE, 6, "approved");
    const result = runDryRun(open, dryRunAdapter("publish", EXACT), input(8, 6));
    assert.equal(result?.gate, "publish");
    const saved = readAll(open);
    assert.equal(ofType(saved, "approved").length, 0);
    assert.equal(ofType(saved, "result_returned").length, 1);
    const again = bytes(open);
    assert.equal(runDryRun(open, dryRunAdapter("publish", EXACT), input(21, 8)), undefined);
    assert.deepEqual(bytes(open), again);
  });
});

test("a publish approval does not authorize spend or a different action", () => {
  withTemp((dir) => {
    const publish = join(dir, "publish.jsonl");
    prepare(publish);
    ask(publish, REQUEST, 5, 4, "publish", EXACT);
    owner(publish, REQUEST, RESPONSE, 6, "approved");
    const published = bytes(publish);
    assert.throws(
      () => runDryRun(publish, dryRunAdapter("spend", SPEND), input(8, 7)),
      ApprovalError,
    );
    assert.throws(
      () => runDryRun(publish, dryRunAdapter("publish", "Publish the private review copy"), input(8, 7)),
      ApprovalError,
    );
    assert.deepEqual(bytes(publish), published);

    const spend = join(dir, "spend.jsonl");
    prepare(spend, 30);
    ask(spend, SPEND_REQUEST, 35, 4, "spend", SPEND, { amount: "0", currency: "JPY" });
    owner(spend, SPEND_REQUEST, SPEND_RESPONSE, 6, "approved");
    const spent = bytes(spend);
    assert.throws(
      () =>
        runDryRun(
          spend,
          dryRunAdapter("publish", EXACT),
          input(36, 7, { requestId: SPEND_REQUEST }),
        ),
      ApprovalError,
    );
    assert.throws(
      () =>
        runDryRun(
          spend,
          dryRunAdapter("spend", "spend another budget"),
          input(36, 7, { requestId: SPEND_REQUEST }),
        ),
      ApprovalError,
    );
    assert.deepEqual(bytes(spend), spent);
    const result = runDryRun(
      spend,
      dryRunAdapter("spend", SPEND),
      input(36, 7, { requestId: SPEND_REQUEST, description: "Spend was only simulated." }),
    );
    assert.deepEqual(result, {
      gate: "spend",
      exactAction: SPEND,
      requestId: SPEND_REQUEST,
      taskId: TASK,
      eventId: uid(36),
      description: "Spend was only simulated.",
    });
    assert.equal(ofType(readAll(spend), "result_returned").length, 1);
  });
});

test("exact action and description round-trip and a changed action is rejected", () => {
  withTemp((dir) => {
    const file = join(dir, "exact.jsonl");
    prepare(file);
    ask(file, REQUEST, 5, 4, "publish", SPACED);
    owner(file, REQUEST, RESPONSE, 6, "approved");
    const description = "  The copy is ready.  ";
    const callerRequest = REQUEST.toUpperCase();
    const saved = bytes(file);
    assert.throws(
      () => runDryRun(file, dryRunAdapter("publish", SPACED.trim()), input(12, 7, { requestId: callerRequest })),
      ApprovalError,
    );
    assert.throws(
      () =>
        runDryRun(
          file,
          dryRunAdapter("publish", "  PUBLISH THE PRIVATE REVIEW COPY  "),
          input(13, 7, { requestId: callerRequest }),
        ),
      ApprovalError,
    );
    assert.deepEqual(bytes(file), saved);
    const result = runDryRun(
      file,
      dryRunAdapter("publish", SPACED),
      input(8, 6, { description, requestId: callerRequest }),
    );
    assert.equal(result?.exactAction, SPACED);
    assert.equal(result?.description, description);
    assert.equal(result?.requestId, callerRequest);
    const returned = ofType(readAll(file), "result_returned")[0];
    assert.equal(returned?.description, description);
  });
});

test("one request produces one effect even with a new event id", () => {
  withTemp((dir) => {
    const file = join(dir, "once.jsonl");
    prepare(file);
    ask(file, REQUEST, 5, 4, "publish", EXACT);
    owner(file, REQUEST, RESPONSE, 6, "approved");
    assert.ok(runDryRun(file, dryRunAdapter("publish", EXACT), input(8, 6)));
    const once = bytes(file);
    assert.equal(runDryRun(file, dryRunAdapter("publish", EXACT), input(12, 8)), undefined);
    assert.deepEqual(bytes(file), once);
    startStep(file, {
      eventId: uid(13),
      time: at(8),
      taskId: TASK,
      specialist: SPECIALIST,
      description: "Start again under the same approval.",
    });
    const restarted = bytes(file);
    assert.equal(runDryRun(file, dryRunAdapter("publish", EXACT), input(14, 9)), undefined);
    assert.deepEqual(bytes(file), restarted);
    assert.equal(ofType(readAll(file), "result_returned").length, 1);
  });
});

test("invalid ids, times, specialists, and descriptions throw before any write", () => {
  withTemp((dir) => {
    const file = join(dir, "invalid.jsonl");
    prepare(file);
    ask(file, REQUEST, 5, 4, "publish", EXACT);
    owner(file, REQUEST, RESPONSE, 6, "approved");
    const saved = bytes(file);
    const adapter = dryRunAdapter("publish", EXACT);
    assert.throws(() => runDryRun(file, adapter, input(8, 7, { eventId: "" })), ValidationError);
    assert.throws(() => runDryRun(file, adapter, input(8, 7, { taskId: "" })), ValidationError);
    assert.throws(() => runDryRun(file, adapter, input(8, 7, { eventId: "not-a-uuid" })), ValidationError);
    assert.throws(() => runDryRun(file, adapter, input(8, 7, { time: "2026-11-14T00:00:07Z" })), ValidationError);
    assert.throws(() => runDryRun(file, adapter, input(8, 7, { specialist: "   " })), ValidationError);
    assert.throws(() => runDryRun(file, adapter, input(8, 7, { description: "" })), ValidationError);
    assert.throws(() => runDryRun(file, adapter, input(8, 7, { description: "z".repeat(281) })), ValidationError);
    assert.deepEqual(bytes(file), saved);
    assert.equal(ofType(readAll(file), "result_returned").length, 0);
  });
});

test("a duplicate event id, including a case variant, leaves the log unchanged", () => {
  withTemp((dir) => {
    const file = join(dir, "duplicate.jsonl");
    prepare(file);
    ask(file, REQUEST, 5, 4, "publish", EXACT);
    owner(file, REQUEST, RESPONSE, 6, "approved");
    const saved = bytes(file);
    const startId = uid(4);
    assert.throws(() => runDryRun(file, dryRunAdapter("publish", EXACT), input(8, 7, { eventId: startId })), StoreError);
    assert.throws(
      () => runDryRun(file, dryRunAdapter("publish", EXACT), input(8, 7, { eventId: startId.toUpperCase() })),
      StoreError,
    );
    assert.deepEqual(bytes(file), saved);
    assert.equal(ofType(readAll(file), "result_returned").length, 0);
  });
});

test("a result earlier than the task or the response throws before a write", () => {
  withTemp((dir) => {
    const file = join(dir, "early.jsonl");
    prepare(file);
    ask(file, REQUEST, 5, 4, "publish", EXACT);
    owner(file, REQUEST, RESPONSE, 8, "approved");
    const saved = bytes(file);
    assert.throws(() => runDryRun(file, dryRunAdapter("publish", EXACT), input(8, 4)), AdapterError);
    assert.throws(() => runDryRun(file, dryRunAdapter("publish", EXACT), input(8, 6)), AdapterError);
    assert.deepEqual(bytes(file), saved);
    assert.equal(ofType(readAll(file), "result_returned").length, 0);
  });
});

test("a missing start, a completed task, and a handoff return no effect", () => {
  withTemp((dir) => {
    const unstarted = join(dir, "unstarted.jsonl");
    acceptGoal(unstarted, {
      taskId: TASK,
      received: { eventId: uid(1), time: at(0), description: "Owner goal received." },
      assigned: { eventId: uid(2), time: at(1), description: "Assign the goal to Content Studio." },
    });
    assignSpecialist(unstarted, {
      eventId: uid(3),
      time: at(2),
      taskId: TASK,
      specialist: SPECIALIST,
      description: "Research the name.",
    });
    const assigned = bytes(unstarted);
    assert.equal(runDryRun(unstarted, dryRunAdapter("publish", EXACT), input(8, 4)), undefined);
    assert.deepEqual(bytes(unstarted), assigned);

    const done = join(dir, "done.jsonl");
    prepare(done);
    ask(done, REQUEST, 5, 4, "publish", EXACT);
    owner(done, REQUEST, RESPONSE, 6, "approved");
    runDryRun(done, dryRunAdapter("publish", EXACT), input(8, 6));
    completeGoal(done, {
      eventId: uid(9),
      time: at(7),
      taskId: TASK,
      description: "The goal is complete.",
    });
    assignSpecialist(done, {
      eventId: uid(15),
      time: at(8),
      taskId: TASK,
      specialist: OTHER,
      description: "Edit after completion.",
    });
    startStep(done, {
      eventId: uid(16),
      time: at(9),
      taskId: TASK,
      specialist: OTHER,
      description: "Start the edit.",
    });
    const completed = bytes(done);
    assert.equal(
      runDryRun(done, dryRunAdapter("publish", EXACT), input(17, 10, { specialist: OTHER, requestId: SPEND_REQUEST })),
      undefined,
    );
    assert.deepEqual(bytes(done), completed);

    const handed = join(dir, "handed.jsonl");
    prepare(handed);
    appendHandoff(handed, {
      eventId: uid(18),
      time: at(4),
      taskId: TASK,
      floor: content_studio,
      agent: chief_orchestrator,
      description: "The specialist handed the task back.",
    });
    const escalated = bytes(handed);
    assert.equal(runDryRun(handed, dryRunAdapter("publish", EXACT), input(19, 5)), undefined);
    assert.deepEqual(bytes(handed), escalated);
    assert.equal(ofType(readAll(handed), "result_returned").length, 0);
  });
});

test("the result event stays an ungated content-studio record", () => {
  withTemp((dir) => {
    const file = join(dir, "shape.jsonl");
    prepare(file);
    ask(file, REQUEST, 5, 4, "publish", EXACT);
    owner(file, REQUEST, RESPONSE, 6, "approved");
    const description = "  Specialist result kept.  ";
    runDryRun(file, dryRunAdapter("publish", EXACT), input(8, 6, { description }));
    const result = ofType(readAll(file), "result_returned")[0];
    assert.ok(result);
    assert.equal(result.eventType, "result_returned");
    assert.equal(result.status, "open");
    assert.equal(result.floor, content_studio);
    assert.equal(result.agent, SPECIALIST);
    assert.equal(result.eventId, uid(8));
    assert.equal(result.time, at(6));
    assert.equal(result.taskId, TASK);
    assert.equal(result.description, description);
    assert.equal(result.approvalRequired, false);
    assert.equal(result.gate, undefined);
    assert.equal(result.approvalRequestId, undefined);
    assert.equal(Object.hasOwn(result, "gate"), false);
    assert.equal(Object.hasOwn(result, "approvalRequestId"), false);
  });
});

test("the adapter source stays inside the dry-run boundary", () => {
  const source = readFileSync(fileURLToPath(new URL("../src/adapter.ts", import.meta.url)), "utf8");
  assert.match(source, /const records = readAll\(filePath\)/);
  assert.match(
    source,
    /assertApproved\(\s*records,\s*\{[^}]*requestId:\s*input\.requestId[^}]*gate:\s*adapter\.gate[^}]*exactAction:\s*adapter\.exactAction/s,
  );
  assert.match(source, /appendResultReturned\(/);
  assert.doesNotMatch(source, /\bappend\(/);
  const storeImport = source.match(/import \{([^}]+)\} from "\.\/store\.ts"/)?.[1] ?? "";
  assert.equal(storeImport.includes("append"), false);
  assert.match(storeImport, /readAll/);
  assert.doesNotMatch(
    source,
    /node:net|node:http|node:https|node:fs|from "\.\/orchestrator\.ts"|from "\.\/manager\.ts"|from "\.\/approvals\.ts"|requestApproval|projectDecision|failStep|recordFailure|requestRetry|completeGoal|recordType:\s*"approval_response"|fetch\s*\(|content\/|\.env|higgsfield|katana|claude|appendFile|writeFile|mkdir/i,
  );
});

test("replay reads the dry-run log and the existing fixtures", () => {
  withTemp((dir) => {
    const file = join(dir, "replay.jsonl");
    prepare(file);
    ask(file, REQUEST, 5, 4, "publish", EXACT);
    owner(file, REQUEST, RESPONSE, 6, "approved");
    runDryRun(file, dryRunAdapter("publish", EXACT), input(8, 6));
    assert.deepEqual(replay(file), readAll(file));
    assert.equal(replay(file).length, readAll(file).length);
  });
  const valid = fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url));
  const corrupt = fileURLToPath(new URL("./fixtures/corrupt.jsonl", import.meta.url));
  assert.equal(replay(valid).length, 5);
  assert.throws(
    () => replay(corrupt),
    (error: unknown) => {
      assert.ok(error instanceof StoreError);
      assert.match(error.message, /line 2: malformed JSON/);
      return true;
    },
  );
});
