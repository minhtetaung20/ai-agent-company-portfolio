import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CoordinatorError } from "../src/approvals.ts";
import { FailurePolicyError, RETRY_LIMIT } from "../src/failures.ts";
import { ApprovalError, assertApproved } from "../src/gates.ts";
import { ManagerError, assignSpecialist, failStep, retryStep, returnResult, startStep } from "../src/manager.ts";
import {
  OrchestratorError,
  acceptGoal,
  completeGoal,
  projectDecision,
  requestGate,
  type AcceptGoalInput,
  type GateRequestInput,
} from "../src/orchestrator.ts";
import { replay } from "../src/replay.ts";
import { chief_orchestrator, content_studio, content_studio_manager, headquarters } from "../src/roles.ts";
import { append, readAll, StoreError } from "../src/store.ts";
import { type LogRecord, type TaskEvent } from "../src/types.ts";
import { ValidationError } from "../src/validate.ts";

const TASK_ID = "goal-orchestrator-1";
const SPECIALIST = "pilot_research";
const OTHER = "pilot_edit";
const REQUEST_ID = "22222222-2222-4222-8222-000000000001";
const RESPONSE_ID = "33333333-3333-4333-8333-000000000001";
const EXACT_ACTION = "  publish the private review copy  ";

function uid(n: number): string {
  return `11111111-1111-4111-8111-${n.toString(16).padStart(12, "0")}`;
}

function at(second: number): string {
  return `2026-11-13T00:00:${second.toString().padStart(2, "0")}.000Z`;
}

function withTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "company-orchestrator-"));
  assert.equal(resolve(dir).startsWith(resolve("data")), false);
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function goal(eventId: number, assignedId: number, second = 0): AcceptGoalInput {
  return {
    taskId: TASK_ID,
    received: {
      eventId: uid(eventId),
      time: at(second),
      description: "  Owner goal received.  ",
    },
    assigned: {
      eventId: uid(assignedId),
      time: at(second + 1),
      description: "Assign the goal to Content Studio.",
    },
  };
}

function specialist(
  eventId: number,
  second: number,
  role = SPECIALIST,
  description = "  Specialist step.  ",
) {
  return {
    eventId: uid(eventId),
    time: at(second),
    taskId: TASK_ID,
    specialist: role,
    description,
  };
}

function policy(eventId: number, second: number, description: string) {
  return {
    eventId: uid(eventId),
    time: at(second),
    taskId: TASK_ID,
    floor: content_studio,
    agent: SPECIALIST,
    description,
  };
}

function gate(second: number, overrides: Partial<GateRequestInput> = {}): GateRequestInput {
  return {
    requestId: REQUEST_ID,
    time: at(second),
    taskId: TASK_ID,
    gate: "publish",
    exactAction: EXACT_ACTION,
    what: "Publish the private review copy.",
    why: "The owner must approve publication.",
    affected: "The private review folder.",
    undoPlan: "Remove the private review copy.",
    cost: null,
    waiting: {
      eventId: uid(40),
      time: at(second + 1),
      description: "Waiting for the owner.",
    },
    ...overrides,
  };
}

function events(records: readonly LogRecord[]): TaskEvent[] {
  return records.filter((record): record is TaskEvent => record.recordType === "task_event");
}

function ofType(records: readonly LogRecord[], eventType: TaskEvent["eventType"]): TaskEvent[] {
  return events(records).filter((event) => event.eventType === eventType);
}

function bytes(file: string): Buffer {
  return existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
}

function same(before: Buffer, file: string): void {
  assert.deepEqual(bytes(file), before);
}

function ungated(event: TaskEvent, eventType: TaskEvent["eventType"], agent: string, floor: string): void {
  assert.equal(event.eventType, eventType);
  assert.equal(event.status, eventType === "completed" ? "done" : "open");
  assert.equal(event.agent, agent);
  assert.equal(event.floor, floor);
  assert.equal(event.taskId, TASK_ID);
  assert.equal(event.approvalRequired, false);
  assert.equal(event.gate, undefined);
  assert.equal(event.approvalRequestId, undefined);
}

function response(decision: "approved" | "rejected", second: number) {
  return {
    recordType: "approval_response" as const,
    responseId: RESPONSE_ID,
    requestId: REQUEST_ID,
    time: at(second),
    decidedBy: "owner" as const,
    decision,
    note: decision === "approved" ? "Owner approved." : "Owner rejected.",
  };
}

test("a goal moves from headquarters to a specialist result and completion", () => {
  withTemp((dir) => {
    const file = join(dir, "success.jsonl");
    acceptGoal(file, goal(1, 2));
    assignSpecialist(file, specialist(3, 2, SPECIALIST, "  Research the name.  "));
    startStep(file, specialist(4, 3, SPECIALIST, "Start the research."));
    returnResult(file, specialist(5, 4, SPECIALIST, "  The name is ready.  "));
    completeGoal(file, {
      eventId: uid(6),
      time: at(5),
      taskId: TASK_ID,
      description: "The goal is complete.",
    });
    const records = readAll(file);
    assert.deepEqual(replay(file), records);
    assert.deepEqual(
      events(records).map((event) => event.eventType),
      ["task_received", "assigned", "assigned", "started", "result_returned", "completed"],
    );
    assert.equal(ofType(records, "handoff").length, 0);
    assert.equal(ofType(records, "failed").length, 0);
    const received = events(records)[0];
    const manager = events(records)[1];
    const specialistEvent = events(records)[2];
    const started = events(records)[3];
    const result = events(records)[4];
    const completed = events(records)[5];
    assert.ok(received && manager && specialistEvent && started && result && completed);
    ungated(received, "task_received", chief_orchestrator, headquarters);
    assert.equal(received.description, "  Owner goal received.  ");
    assert.equal(received.time, at(0));
    ungated(manager, "assigned", content_studio_manager, content_studio);
    ungated(specialistEvent, "assigned", SPECIALIST, content_studio);
    assert.equal(specialistEvent.description, "  Research the name.  ");
    ungated(started, "started", SPECIALIST, content_studio);
    ungated(result, "result_returned", SPECIALIST, content_studio);
    assert.equal(result.description, "  The name is ready.  ");
    ungated(completed, "completed", chief_orchestrator, headquarters);
    assert.equal(completed.status, "done");
  });
});

test("a failed specialist gets one retry and then one handoff", () => {
  assert.equal(RETRY_LIMIT, 1);
  withTemp((dir) => {
    const file = join(dir, "failure.jsonl");
    acceptGoal(file, goal(1, 2));
    assignSpecialist(file, specialist(3, 2));
    startStep(file, specialist(4, 3));
    failStep(file, policy(5, 4, "  The first attempt failed.  "));
    let records = readAll(file);
    assert.equal(ofType(records, "failed").length, 1);
    assert.equal(ofType(records, "started").length, 1);
    assert.equal(ofType(records, "handoff").length, 0);
    const failed = ofType(records, "failed")[0];
    assert.ok(failed);
    assert.equal(failed.description, "  The first attempt failed.  ");
    assert.equal(failed.agent, SPECIALIST);
    assert.equal(failed.floor, content_studio);
    assert.equal(failed.status, "failed");
    assert.equal(failed.approvalRequired, false);

    retryStep(file, policy(6, 5, "Retry the specialist step."));
    records = readAll(file);
    assert.equal(ofType(records, "started").length, 2);
    assert.equal(ofType(records, "handoff").length, 0);
    const retry = ofType(records, "started")[1];
    assert.ok(retry);
    assert.equal(retry.agent, SPECIALIST);
    assert.equal(retry.description, "Retry the specialist step.");

    const open = bytes(file);
    retryStep(file, policy(7, 6, "Do not start a second retry."));
    same(open, file);

    failStep(file, policy(8, 7, "The retry failed."));
    retryStep(file, policy(9, 8, "  Escalate to the orchestrator.  "));
    records = readAll(file);
    assert.equal(ofType(records, "started").length, 2);
    assert.equal(ofType(records, "failed").length, 2);
    assert.equal(ofType(records, "handoff").length, 1);
    assert.equal(ofType(records, "completed").length, 0);
    const handoff = ofType(records, "handoff")[0];
    assert.ok(handoff);
    assert.equal(handoff.agent, chief_orchestrator);
    assert.equal(handoff.floor, content_studio);
    assert.equal(handoff.status, "open");
    assert.equal(handoff.description, "  Escalate to the orchestrator.  ");
    assert.equal(handoff.approvalRequired, false);
    assert.deepEqual(replay(file), readAll(file));

    const escalated = bytes(file);
    retryStep(file, policy(10, 9, "No second handoff."));
    same(escalated, file);
    assert.throws(
      () => retryStep(file, policy(11, 1, "Too early to escalate again.")),
      FailurePolicyError,
    );
    same(escalated, file);
  });
});

test("the orchestrator requests one gate and projects an existing owner decision", () => {
  withTemp((dir) => {
    const file = join(dir, "gate.jsonl");
    acceptGoal(file, goal(1, 2));
    assignSpecialist(file, specialist(3, 2));
    startStep(file, specialist(4, 3));
    const beforeGate = bytes(file);
    assert.throws(() => requestGate(file, gate(2)), OrchestratorError);
    same(beforeGate, file);
    requestGate(file, gate(4));
    let records = readAll(file);
    assert.equal(records.filter((record) => record.recordType === "approval_request").length, 1);
    assert.equal(records.filter((record) => record.recordType === "approval_response").length, 0);
    assert.equal(ofType(records, "waiting_for_approval").length, 1);
    assert.equal(ofType(records, "approved").length, 0);
    assert.equal(ofType(records, "result_returned").length, 0);
    assert.equal(ofType(records, "completed").length, 0);
    const request = records.find((record) => record.recordType === "approval_request");
    const waiting = ofType(records, "waiting_for_approval")[0];
    assert.ok(request?.recordType === "approval_request");
    assert.ok(waiting);
    assert.equal(request.requestId, REQUEST_ID);
    assert.equal(request.gate, "publish");
    assert.equal(request.exactAction, EXACT_ACTION);
    assert.equal(request.requestedBy, chief_orchestrator);
    assert.equal(request.status, "pending");
    assert.equal(request.what, "Publish the private review copy.");
    assert.equal(request.cost, null);
    assert.equal(waiting.gate, "publish");
    assert.equal(waiting.approvalRequestId, REQUEST_ID);
    assert.equal(waiting.status, "waiting");
    assert.equal(waiting.floor, headquarters);
    assert.equal(waiting.agent, chief_orchestrator);
    assert.equal(waiting.approvalRequired, true);
    assert.throws(() => assertApproved(records, { requestId: REQUEST_ID, gate: "publish", exactAction: EXACT_ACTION }), ApprovalError);

    const pending = bytes(file);
    returnResult(file, specialist(5, 6));
    completeGoal(file, { eventId: uid(6), time: at(7), taskId: TASK_ID, description: "Not yet." });
    same(pending, file);
    assert.throws(
      () =>
        projectDecision(file, {
          requestId: REQUEST_ID,
          gate: "publish",
          exactAction: EXACT_ACTION,
          eventId: uid(7),
          time: at(7),
          taskId: TASK_ID,
          floor: content_studio,
          agent: SPECIALIST,
          description: "No response yet.",
        }),
      CoordinatorError,
    );
    same(pending, file);

    append(response("approved", 6), file);
    const withResponse = bytes(file);
    assert.throws(
      () =>
        projectDecision(file, {
          requestId: REQUEST_ID,
          gate: "publish",
          exactAction: "different action",
          eventId: uid(7),
          time: at(7),
          taskId: TASK_ID,
          floor: content_studio,
          agent: SPECIALIST,
          description: "Wrong action.",
        }),
      CoordinatorError,
    );
    same(withResponse, file);
    projectDecision(file, {
      requestId: REQUEST_ID,
      gate: "publish",
      exactAction: EXACT_ACTION,
      eventId: uid(7),
      time: at(7),
      taskId: TASK_ID,
      floor: content_studio,
      agent: SPECIALIST,
      description: "  Owner approved the copy.  ",
    });
    records = readAll(file);
    assert.equal(records.filter((record) => record.recordType === "approval_response").length, 1);
    const projected = ofType(records, "approved");
    assert.equal(projected.length, 1);
    assert.equal(projected[0]?.description, "  Owner approved the copy.  ");
    assert.equal(projected[0]?.floor, content_studio);
    assert.equal(projected[0]?.agent, SPECIALIST);
    assert.equal(projected[0]?.approvalRequestId, REQUEST_ID);
    assert.equal(projected[0]?.status, "done");
    const granted = assertApproved(records, {
      requestId: REQUEST_ID,
      gate: "publish",
      exactAction: EXACT_ACTION,
    });
    assert.equal(granted.responseId, RESPONSE_ID);
    assert.throws(
      () =>
        assertApproved(
          records.filter((record) => record.recordType !== "approval_response"),
          { requestId: REQUEST_ID, gate: "publish", exactAction: EXACT_ACTION },
        ),
      ApprovalError,
    );
    const projectedBytes = bytes(file);
    assert.throws(
      () =>
        projectDecision(file, {
          requestId: REQUEST_ID,
          gate: "publish",
          exactAction: EXACT_ACTION,
          eventId: uid(8),
          time: at(8),
          taskId: TASK_ID,
          floor: content_studio,
          agent: SPECIALIST,
          description: "Second projection.",
        }),
      CoordinatorError,
    );
    same(projectedBytes, file);

    returnResult(file, specialist(9, 8, SPECIALIST, "Published after approval."));
    completeGoal(file, {
      eventId: uid(10),
      time: at(9),
      taskId: TASK_ID,
      description: "Goal complete after approval.",
    });
    records = readAll(file);
    assert.equal(ofType(records, "result_returned").length, 1);
    assert.equal(ofType(records, "completed").length, 1);
    assert.equal(ofType(records, "handoff").length, 0);
  });
});

test("a rejected projection blocks the result until failure or retry is called", () => {
  withTemp((dir) => {
    const file = join(dir, "rejected.jsonl");
    acceptGoal(file, goal(1, 2));
    assignSpecialist(file, specialist(3, 2));
    startStep(file, specialist(4, 3));
    requestGate(file, gate(4));
    append(response("rejected", 6), file);
    projectDecision(file, {
      requestId: REQUEST_ID,
      gate: "publish",
      exactAction: EXACT_ACTION,
      eventId: uid(7),
      time: at(7),
      taskId: TASK_ID,
      floor: headquarters,
      agent: chief_orchestrator,
      description: "Owner rejected the copy.",
    });
    const blocked = bytes(file);
    returnResult(file, specialist(8, 8));
    completeGoal(file, { eventId: uid(9), time: at(9), taskId: TASK_ID, description: "Do not complete." });
    startStep(file, specialist(10, 8));
    same(blocked, file);

    failStep(file, policy(11, 8, "The rejected step failed."));
    const failed = bytes(file);
    returnResult(file, specialist(12, 9));
    completeGoal(file, { eventId: uid(13), time: at(10), taskId: TASK_ID, description: "Still no result." });
    same(failed, file);

    retryStep(file, policy(14, 9, "Retry after the rejection."));
    returnResult(file, specialist(15, 10, SPECIALIST, "Result after the retry."));
    completeGoal(file, {
      eventId: uid(16),
      time: at(11),
      taskId: TASK_ID,
      description: "Complete after the retry.",
    });
    const records = readAll(file);
    assert.equal(ofType(records, "rejected").length, 1);
    assert.equal(ofType(records, "failed").length, 1);
    assert.equal(ofType(records, "result_returned").length, 1);
    assert.equal(ofType(records, "completed").length, 1);
    assert.equal(ofType(records, "handoff").length, 0);
  });
});

test("refused transitions write nothing", () => {
  withTemp((dir) => {
    const file = join(dir, "refuse.jsonl");
    assignSpecialist(file, specialist(3, 2));
    startStep(file, specialist(4, 3));
    returnResult(file, specialist(5, 4));
    completeGoal(file, { eventId: uid(6), time: at(5), taskId: TASK_ID, description: "No goal yet." });
    assert.equal(existsSync(file), false);

    acceptGoal(file, goal(1, 2));
    const accepted = bytes(file);
    startStep(file, specialist(4, 3));
    returnResult(file, specialist(5, 4));
    completeGoal(file, { eventId: uid(6), time: at(5), taskId: TASK_ID, description: "Too early." });
    requestGate(file, gate(4));
    same(accepted, file);

    assignSpecialist(file, specialist(3, 2));
    const assigned = bytes(file);
    startStep(file, specialist(4, 3, OTHER));
    same(assigned, file);
    startStep(file, specialist(4, 3));
    const started = bytes(file);
    startStep(file, specialist(7, 4));
    same(started, file);

    assignSpecialist(file, specialist(8, 4, OTHER));
    startStep(file, specialist(9, 5, OTHER));
    const both = readAll(file);
    assert.equal(ofType(both, "assigned").filter((event) => event.agent === OTHER).length, 1);
    assert.equal(ofType(both, "started").filter((event) => event.agent === OTHER).length, 1);

    returnResult(file, specialist(10, 6));
    completeGoal(file, { eventId: uid(11), time: at(7), taskId: TASK_ID, description: "Done." });
    const done = bytes(file);
    requestGate(file, gate(8, { requestId: "22222222-2222-4222-8222-000000000002", waiting: { eventId: uid(41), time: at(9), description: "Too late." } }));
    same(done, file);
  });
});

test("acceptGoal validates both events before it writes either", () => {
  withTemp((dir) => {
    const file = join(dir, "atomic.jsonl");
    assert.throws(
      () =>
        acceptGoal(file, {
          ...goal(1, 1),
          assigned: { ...goal(1, 1).assigned, eventId: uid(1) },
        }),
      StoreError,
    );
    assert.equal(existsSync(file), false);
    assert.throws(
      () =>
        acceptGoal(file, {
          ...goal(1, 2),
          assigned: { ...goal(1, 2).assigned, description: "z".repeat(281) },
        }),
      ValidationError,
    );
    assert.equal(existsSync(file), false);
    assert.throws(
      () =>
        acceptGoal(file, {
          ...goal(1, 2),
          assigned: { ...goal(1, 2).assigned, time: at(0) },
          received: { ...goal(1, 2).received, time: at(1) },
        }),
      OrchestratorError,
    );
    assert.equal(existsSync(file), false);
    acceptGoal(file, goal(1, 2));
    assert.equal(readAll(file).length, 2);
  });
});

test("invalid input and duplicate ids leave the log unchanged", () => {
  withTemp((dir) => {
    const file = join(dir, "invalid.jsonl");
    assert.throws(() => acceptGoal(file, { ...goal(1, 2), taskId: " " }), ValidationError);
    assert.throws(
      () => acceptGoal(file, { ...goal(1, 2), received: { ...goal(1, 2).received, eventId: "not-a-uuid" } }),
      ValidationError,
    );
    assert.throws(
      () => acceptGoal(file, { ...goal(1, 2), received: { ...goal(1, 2).received, time: "2026-11-13T00:00:00Z" } }),
      ValidationError,
    );
    assert.throws(
      () => acceptGoal(file, { ...goal(1, 2), received: { ...goal(1, 2).received, description: "" } }),
      ValidationError,
    );
    assert.throws(
      () => acceptGoal(file, { ...goal(1, 2), assigned: { ...goal(1, 2).assigned, description: "   " } }),
      ValidationError,
    );
    assert.equal(existsSync(file), false);

    acceptGoal(file, goal(1, 2));
    const accepted = bytes(file);
    assert.throws(() => acceptGoal(file, { ...goal(3, 4), taskId: "" }), ValidationError);
    assert.throws(
      () => acceptGoal(file, { ...goal(1, 4), taskId: "goal-other" }),
      StoreError,
    );
    assert.throws(
      () => assignSpecialist(file, { ...specialist(3, 2), description: "z".repeat(281) }),
      ValidationError,
    );
    assert.throws(() => requestGate(file, gate(4, { gate: "not-a-gate" })), ValidationError);
    same(accepted, file);

    assignSpecialist(file, specialist(3, 2));
    const assigned = bytes(file);
    assert.throws(
      () => startStep(file, { ...specialist(4, 3), eventId: uid(1).toUpperCase() }),
      StoreError,
    );
    same(assigned, file);
    startStep(file, specialist(4, 3));
    const started = bytes(file);
    assert.throws(() => requestGate(file, gate(2)), OrchestratorError);
    same(started, file);
  });
});

test("an earlier timestamp throws before any write", () => {
  withTemp((dir) => {
    const file = join(dir, "time.jsonl");
    failStep(file, policy(20, 10, "A later failure already exists."));
    const failed = bytes(file);
    assert.throws(() => acceptGoal(file, goal(1, 2)), OrchestratorError);
    same(failed, file);

    acceptGoal(file, {
      taskId: "goal-orchestrator-2",
      received: { eventId: uid(21), time: at(11), description: "Later goal." },
      assigned: { eventId: uid(22), time: at(12), description: "Later assignment." },
    });
    const accepted = bytes(file);
    assert.throws(
      () => assignSpecialist(file, { ...specialist(23, 11), taskId: "goal-orchestrator-2" }),
      ManagerError,
    );
    same(accepted, file);
  });
});

test("repeated receipt and completion write nothing", () => {
  withTemp((dir) => {
    const file = join(dir, "idempotent.jsonl");
    acceptGoal(file, goal(1, 2));
    const accepted = bytes(file);
    acceptGoal(file, goal(30, 31, 20));
    same(accepted, file);
    assert.throws(() => acceptGoal(file, { ...goal(32, 33), received: { ...goal(32, 33).received, description: "" } }), ValidationError);
    same(accepted, file);

    assignSpecialist(file, specialist(3, 2));
    startStep(file, specialist(4, 3));
    returnResult(file, specialist(5, 4));
    completeGoal(file, { eventId: uid(6), time: at(5), taskId: TASK_ID, description: "Complete once." });
    const completed = bytes(file);
    completeGoal(file, { eventId: uid(34), time: at(0), taskId: TASK_ID, description: "Complete again." });
    same(completed, file);
    assert.throws(
      () => completeGoal(file, { eventId: uid(35), time: at(6), taskId: TASK_ID, description: "z".repeat(281) }),
      ValidationError,
    );
    same(completed, file);
    assert.equal(ofType(readAll(file), "completed").length, 1);
    assert.equal(ofType(readAll(file), "task_received").length, 1);
  });
});

test("new modules stay inside the journal, coordinator, and failure policy", () => {
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const orchestrator = readFileSync(join(src, "orchestrator.ts"), "utf8");
  const manager = readFileSync(join(src, "manager.ts"), "utf8");
  const forbidden = /assertApproved|from "\.\/gates\.ts"|recordType:\s*"approval_response"|node:net|node:http|node:https|\bfetch\s*\(|randomUUID|Date\.now|appendFile|writeFile|mkdir/;
  assert.match(orchestrator, /requestApproval/);
  assert.match(orchestrator, /projectCoordinatorDecision/);
  assert.doesNotMatch(orchestrator, forbidden);
  assert.doesNotMatch(orchestrator, /recordFailure|requestRetry|appendHandoff|appendFailed|appendStarted/);
  assert.match(manager, /recordFailure/);
  assert.match(manager, /requestRetry/);
  assert.doesNotMatch(manager, /approvals\.ts|requestApproval|projectDecision|appendFailed|appendHandoff/);
  assert.doesNotMatch(manager, forbidden);
  for (const name of [orchestrator, manager]) {
    const imported = name.match(/import \{([^}]+)\} from "\.\/store\.ts"/)?.[1] ?? "";
    assert.doesNotMatch(imported, /\bappend\b/);
  }
  const contentOffice = readFileSync(join(src, "content-office.ts"), "utf8");
  assert.match(contentOffice, /from "\.\/orchestrator\.ts"/);
  assert.match(contentOffice, /\bprojectDecision\b/);
  assert.match(contentOffice, /\brequestGate\b/);
  assert.doesNotMatch(contentOffice, /from "\.\/approvals\.ts"|requestApproval|recordType:\s*"approval_response"|\bfetch\s*\(|node:http|higgsfield|katana|claude/);
  for (const file of readdirSync(src)) {
    if (!file.endsWith(".ts") || file === "approvals.ts" || file === "orchestrator.ts" || file === "content-office.ts") {
      continue;
    }
    const source = readFileSync(join(src, file), "utf8");
    assert.doesNotMatch(source, /requestApproval|projectDecision|from "\.\/approvals\.ts"/);
  }
});
