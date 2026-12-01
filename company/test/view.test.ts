import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCli } from "../src/cli.ts";
import { ApprovalError, assertApproved } from "../src/gates.ts";
import { replay } from "../src/replay.ts";
import { StoreError } from "../src/store.ts";
import {
  type ApprovalGate,
  type ApprovalRequest,
  type ApprovalResponse,
  type LogRecord,
  type TaskEvent,
  type TaskEventType,
  type TaskStatus,
} from "../src/types.ts";
import { taskView } from "../src/view.ts";

const PUBLISH = "publish the private review copy";

function at(second: number): string {
  return new Date(Date.UTC(2026, 10, 14, 0, 0, second)).toISOString();
}

function eventId(n: number): string {
  return `11111111-1111-4111-8abc-${n.toString(16).padStart(12, "0")}`;
}

function requestId(n: number): string {
  return `22222222-2222-4222-8abc-${n.toString(16).padStart(12, "0")}`;
}

function responseId(n: number): string {
  return `33333333-3333-4333-8abc-${n.toString(16).padStart(12, "0")}`;
}

function event(input: {
  eventId: string;
  time: string;
  taskId: string;
  eventType: TaskEventType;
  status: TaskStatus;
  gate?: ApprovalGate;
  approvalRequestId?: string;
}): TaskEvent {
  const linked = input.approvalRequestId !== undefined;
  const record: TaskEvent = {
    recordType: "task_event",
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: "content_studio",
    agent: "pilot_research",
    eventType: input.eventType,
    status: input.status,
    description: input.eventType,
    approvalRequired: linked,
  };
  if (linked && input.gate !== undefined) {
    record.gate = input.gate;
    record.approvalRequestId = input.approvalRequestId;
  }
  return record;
}

function request(
  taskId: string,
  id: string,
  time: string,
  exactAction: string,
  gate: ApprovalGate = "publish",
): ApprovalRequest {
  return {
    recordType: "approval_request",
    requestId: id,
    time,
    taskId,
    gate,
    requestedBy: "chief_orchestrator",
    what: "Perform the exact action.",
    why: "The owner must approve it.",
    cost: null,
    affected: "The named record.",
    undoPlan: "Leave the log as the only record.",
    exactAction,
    status: "pending",
  };
}

function response(
  id: string,
  asked: string,
  time: string,
  decision: "approved" | "rejected",
): ApprovalResponse {
  return {
    recordType: "approval_response",
    responseId: id,
    time,
    requestId: asked,
    decision,
    decidedBy: "owner",
  };
}

test("the valid fixture reports done and the granted response", () => {
  const valid = fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url));
  const records = replay(valid);
  const view = taskView(records);
  const granted = assertApproved(records, {
    requestId: "22222222-2222-4222-8222-222222222222",
    gate: "publish",
    exactAction: "publish pilot-001 to the private review folder",
  });
  assert.equal(view.length, 1);
  assert.deepEqual(view[0], {
    taskId: "task-1",
    status: "done",
    grantedResponse: granted,
  });
  assert.equal(Object.hasOwn(view[0] ?? {}, "pendingRequest"), false);
});

test("latest status follows the last event and handoff stays open", () => {
  const taskId = "status-task";
  const steps: Array<{ eventType: TaskEventType; status: TaskStatus; linked?: boolean }> = [
    { eventType: "task_received", status: "open" },
    { eventType: "assigned", status: "open" },
    { eventType: "started", status: "open" },
    { eventType: "result_returned", status: "open" },
    { eventType: "handoff", status: "open" },
    { eventType: "waiting_for_approval", status: "waiting", linked: true },
    { eventType: "completed", status: "done" },
    { eventType: "failed", status: "failed" },
  ];
  const records: TaskEvent[] = [];
  for (const [index, step] of steps.entries()) {
    records.push(
      event({
        eventId: eventId(index + 1),
        time: at(index),
        taskId,
        eventType: step.eventType,
        status: step.status,
        gate: step.linked === true ? "publish" : undefined,
        approvalRequestId: step.linked === true ? requestId(1) : undefined,
      }),
    );
    const view = taskView(records);
    assert.equal(view.length, 1);
    assert.equal(view[0]?.taskId, taskId);
    assert.equal(view[0]?.status, step.status);
    assert.equal(JSON.stringify(view).includes("handed_off"), false);
  }
  const handoff = taskView(records.slice(0, 5));
  assert.equal(records[4]?.eventType, "handoff");
  assert.equal(handoff[0]?.status, "open");

  const reversed = taskView([
    event({
      eventId: eventId(20),
      time: at(40),
      taskId: "time-order",
      eventType: "failed",
      status: "failed",
    }),
    event({
      eventId: eventId(21),
      time: at(1),
      taskId: "time-order",
      eventType: "task_received",
      status: "open",
    }),
  ]);
  assert.equal(reversed[0]?.status, "open");
});

test("a request with no response is pending and not granted", () => {
  const asked = request("goal-1", requestId(1), at(1), PUBLISH);
  const records: LogRecord[] = [
    event({
      eventId: eventId(1),
      time: at(0),
      taskId: "goal-1",
      eventType: "waiting_for_approval",
      status: "waiting",
      gate: "publish",
      approvalRequestId: asked.requestId,
    }),
    asked,
  ];
  const view = taskView(records);
  assert.equal(view.length, 1);
  assert.equal(view[0]?.status, "waiting");
  assert.equal(view[0]?.pendingRequest, asked);
  assert.equal(asked.status, "pending");
  assert.equal(Object.hasOwn(view[0] ?? {}, "grantedResponse"), false);
  assert.throws(
    () => assertApproved(records, { requestId: asked.requestId, gate: "publish", exactAction: PUBLISH }),
    (error: unknown) => {
      assert.ok(error instanceof ApprovalError);
      assert.match(error.message, /no approval_response yet/);
      return true;
    },
  );
});

test("an approved response grants without a projection and a projection does not grant", () => {
  const asked = request("goal-2", requestId(2), at(1), PUBLISH);
  const approved = response(responseId(2), asked.requestId, at(2), "approved");
  const waiting = event({
    eventId: eventId(2),
    time: at(0),
    taskId: "goal-2",
    eventType: "waiting_for_approval",
    status: "waiting",
    gate: "publish",
    approvalRequestId: asked.requestId,
  });
  const withResponse = [waiting, asked, approved];
  const granted = taskView(withResponse);
  assert.equal(granted[0]?.status, "waiting");
  assert.equal(Object.hasOwn(granted[0] ?? {}, "pendingRequest"), false);
  assert.deepEqual(
    granted[0]?.grantedResponse,
    assertApproved(withResponse, { requestId: asked.requestId, gate: "publish", exactAction: PUBLISH }),
  );

  const projection = event({
    eventId: eventId(3),
    time: at(3),
    taskId: "goal-2",
    eventType: "approved",
    status: "done",
    gate: "publish",
    approvalRequestId: asked.requestId,
  });
  const withoutResponse = [waiting, asked, projection];
  const reported = taskView(withoutResponse);
  assert.equal(reported[0]?.status, "done");
  assert.equal(reported[0]?.pendingRequest, asked);
  assert.equal(Object.hasOwn(reported[0] ?? {}, "grantedResponse"), false);
  assert.throws(
    () => assertApproved(withoutResponse, { requestId: asked.requestId, gate: asked.gate, exactAction: asked.exactAction }),
    ApprovalError,
  );
});

test("a rejected response is neither pending nor granted", () => {
  const asked = request("goal-3", requestId(3), at(1), PUBLISH);
  const rejected = response(responseId(3), asked.requestId, at(2), "rejected");
  const waiting = event({
    eventId: eventId(4),
    time: at(0),
    taskId: "goal-3",
    eventType: "waiting_for_approval",
    status: "waiting",
    gate: "publish",
    approvalRequestId: asked.requestId,
  });
  const silent = taskView([waiting, asked, rejected]);
  assert.equal(silent.length, 1);
  assert.equal(silent[0]?.status, "waiting");
  assert.deepEqual(Object.keys(silent[0] ?? {}), ["taskId", "status"]);
  assert.throws(
    () => assertApproved([waiting, asked, rejected], { requestId: asked.requestId, gate: "publish", exactAction: PUBLISH }),
    (error: unknown) => {
      assert.ok(error instanceof ApprovalError);
      assert.match(error.message, /was rejected, not approved/);
      return true;
    },
  );

  const projected = taskView([
    waiting,
    asked,
    rejected,
    event({
      eventId: eventId(5),
      time: at(3),
      taskId: "goal-3",
      eventType: "rejected",
      status: "failed",
      gate: "publish",
      approvalRequestId: asked.requestId,
    }),
  ]);
  assert.equal(projected[0]?.status, "failed");
  assert.deepEqual(Object.keys(projected[0] ?? {}), ["taskId", "status"]);
});

test("tasks keep first-seen order and approval does not override status", () => {
  const first = request("alpha", requestId(10), at(2), "publish the first copy");
  const second = request("alpha", requestId(11), at(4), "publish the second copy");
  const third = request("alpha", requestId(12), at(6), "publish the third copy");
  const firstResponse = response(responseId(10), first.requestId, at(3), "approved");
  const secondResponse = response(responseId(11), second.requestId, at(5), "approved");
  const opened: LogRecord[] = [
    event({ eventId: eventId(10), time: at(0), taskId: "alpha", eventType: "task_received", status: "open" }),
    event({ eventId: eventId(11), time: at(1), taskId: "beta", eventType: "task_received", status: "open" }),
  ];
  assert.deepEqual(
    taskView(opened).map((row) => [row.taskId, row.status]),
    [
      ["alpha", "open"],
      ["beta", "open"],
    ],
  );

  const completed: LogRecord[] = [
    ...opened,
    first,
    firstResponse,
    second,
    secondResponse,
    third,
    event({ eventId: eventId(12), time: at(1), taskId: "alpha", eventType: "completed", status: "done" }),
  ];
  const done = taskView(completed);
  assert.deepEqual(
    done.map((row) => row.taskId),
    ["alpha", "beta"],
  );
  assert.equal(done[0]?.status, "done");
  assert.equal(done[0]?.pendingRequest, third);
  assert.equal(done[0]?.grantedResponse?.responseId, secondResponse.responseId);
  assert.notEqual(done[0]?.grantedResponse?.requestId, first.requestId);
  assert.deepEqual(
    done[0]?.grantedResponse,
    assertApproved(completed, { requestId: second.requestId, gate: "publish", exactAction: second.exactAction }),
  );
  assert.equal(done[1]?.status, "open");
  assert.equal(Object.hasOwn(done[1] ?? {}, "pendingRequest"), false);
  assert.equal(Object.hasOwn(done[1] ?? {}, "grantedResponse"), false);

  const afterBeta = taskView([
    ...completed,
    event({ eventId: eventId(13), time: at(8), taskId: "beta", eventType: "failed", status: "failed" }),
  ]);
  assert.deepEqual(afterBeta[0], done[0]);
  assert.equal(afterBeta[1]?.taskId, "beta");
  assert.equal(afterBeta[1]?.status, "failed");
});

test("task ids are case-sensitive and request ids are not", () => {
  const asked = request("task-1", "22222222-2222-4222-8abc-00000000000c", at(1), PUBLISH);
  const spelled = asked.requestId.toUpperCase();
  assert.notEqual(spelled, asked.requestId);
  const approved = response(responseId(30), spelled, at(2), "approved");
  const records: LogRecord[] = [
    event({ eventId: eventId(30), time: at(0), taskId: "task-1", eventType: "task_received", status: "open" }),
    event({ eventId: eventId(31), time: at(0), taskId: "Task-1", eventType: "started", status: "open" }),
    asked,
    approved,
  ];
  const view = taskView(records);
  assert.deepEqual(
    view.map((row) => row.taskId),
    ["task-1", "Task-1"],
  );
  assert.equal(view[0]?.status, "open");
  assert.equal(Object.hasOwn(view[0] ?? {}, "pendingRequest"), false);
  assert.equal(view[0]?.grantedResponse?.requestId, spelled);
  assert.equal(asked.requestId, "22222222-2222-4222-8abc-00000000000c");
  assert.equal(view[1]?.taskId, "Task-1");
  assert.equal(view[1]?.status, "open");
  assert.equal(Object.hasOwn(view[1] ?? {}, "pendingRequest"), false);
  assert.deepEqual(
    view[0]?.grantedResponse,
    assertApproved(records, { requestId: asked.requestId, gate: "publish", exactAction: PUBLISH }),
  );
});

test("an empty log and a request without a task event", () => {
  assert.deepEqual(taskView([]), []);
  const asked = request("request-only", requestId(40), at(0), PUBLISH);
  const view = taskView([asked]);
  assert.equal(view.length, 1);
  assert.deepEqual(view[0], { taskId: "request-only", pendingRequest: asked });
  assert.equal(Object.hasOwn(view[0] ?? {}, "status"), false);
  assert.equal(Object.hasOwn(view[0] ?? {}, "grantedResponse"), false);
});

test("the view does not write and replay stays unchanged", () => {
  const valid = fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url));
  const corrupt = fileURLToPath(new URL("./fixtures/corrupt.jsonl", import.meta.url));
  const validBefore = readFileSync(valid);
  const corruptBefore = readFileSync(corrupt);
  taskView(replay(valid));
  assert.deepEqual(readFileSync(valid), validBefore);

  const replayed = runCli(["replay", "--file", valid]);
  const bare = runCli(["--file", valid]);
  assert.equal(replayed.exitCode, 0);
  assert.equal(replayed.stderr, "records 5\n");
  assert.equal(replayed.stdout.split("\n").filter((line) => line.length > 0).length, 5);
  assert.equal(bare.exitCode, 0);
  assert.equal(bare.stderr, "records 5\n");
  assert.equal(bare.stdout, replayed.stdout);
  assert.deepEqual(readFileSync(valid), validBefore);

  const failed = runCli(["replay", "--file", corrupt]);
  assert.equal(failed.exitCode, 2);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /^line 2: malformed JSON\n$/);
  assert.throws(
    () => replay(corrupt),
    (error: unknown) => error instanceof StoreError && /line 2: malformed JSON/.test(error.message),
  );
  assert.deepEqual(readFileSync(corrupt), corruptBefore);
});

test("the task view source stays read-only", () => {
  const source = readFileSync(fileURLToPath(new URL("../src/view.ts", import.meta.url)), "utf8");
  assert.match(source, /assertApproved\(\s*records,\s*\{[^}]*requestId:\s*request\.requestId[^}]*gate:\s*request\.gate[^}]*exactAction:\s*request\.exactAction/s);
  assert.equal((source.match(/for \(const record of records\)/g) ?? []).length, 1);
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(imports, ["./gates.ts", "./types.ts"]);
  assert.doesNotMatch(
    source,
    /decisions\.ts|approvals\.ts|orchestrator\.ts|manager\.ts|adapter\.ts|node:fs|node:net|node:http|node:https|\breadAll\b|\bappend\b|recordOwnerDecision|projectDecision|runDryRun|requestApproval|fetch\s*\(/,
  );
});
