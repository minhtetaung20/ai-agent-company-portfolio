import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCli } from "../src/cli.ts";
import { replay } from "../src/replay.ts";
import { officeSnapshot, type OfficeSnapshot } from "../src/snapshot.ts";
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
  floor: string;
  agent: string;
  eventType: TaskEventType;
  status: TaskStatus;
  gate?: ApprovalGate;
  approvalRequestId?: string;
}): TaskEvent {
  const linked = input.gate !== undefined;
  const record: TaskEvent = {
    recordType: "task_event",
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: input.floor,
    agent: input.agent,
    eventType: input.eventType,
    status: input.status,
    description: input.eventType,
    approvalRequired: linked,
  };
  if (linked && input.approvalRequestId !== undefined) {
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

function placed(row: OfficeSnapshot | undefined): {
  floor: string | undefined;
  agent: string | undefined;
  eventType: TaskEventType | undefined;
  status: TaskStatus | undefined;
} {
  return {
    floor: row?.floor,
    agent: row?.agent,
    eventType: row?.eventType,
    status: row?.status,
  };
}

test("the valid fixture reports the last event and hides the grant", () => {
  const valid = fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url));
  const records = replay(valid);
  const rows = officeSnapshot(records);
  const view = taskView(records);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    taskId: "task-1",
    floor: "content_studio",
    agent: "chief_orchestrator",
    eventType: "approved",
    status: "done",
  });
  assert.equal(rows[0]?.status, view[0]?.status);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "pendingRequest"), false);
  assert.equal(Object.hasOwn(view[0] ?? {}, "pendingRequest"), false);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "grantedResponse"), false);
  assert.equal(view[0]?.grantedResponse?.decision, "approved");
  assert.deepEqual(Object.keys(rows[0] ?? {}), ["taskId", "floor", "agent", "eventType", "status"]);
});

test("the last handoff stays open and replaces the earlier assignment", () => {
  const records: LogRecord[] = [
    event({
      eventId: eventId(1),
      time: at(1),
      taskId: "goal",
      floor: "content_studio",
      agent: "content_studio_manager",
      eventType: "assigned",
      status: "open",
    }),
    event({
      eventId: eventId(2),
      time: at(2),
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "handoff",
      status: "open",
    }),
  ];
  const rows = officeSnapshot(records);
  assert.deepEqual(rows, [
    {
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "handoff",
      status: "open",
    },
  ]);
  assert.equal(JSON.stringify(rows).includes("handed_off"), false);
});

test("a later array element wins when its timestamp is earlier", () => {
  const records: LogRecord[] = [
    event({
      eventId: eventId(1),
      time: at(40),
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "failed",
      status: "failed",
    }),
    event({
      eventId: eventId(2),
      time: at(1),
      taskId: "goal",
      floor: "content_studio",
      agent: "pilot_research",
      eventType: "task_received",
      status: "open",
    }),
  ];
  const rows = officeSnapshot(records);
  assert.deepEqual(placed(rows[0]), {
    floor: "content_studio",
    agent: "pilot_research",
    eventType: "task_received",
    status: "open",
  });
  assert.equal(rows[0]?.status, taskView(records)[0]?.status);
});

test("task ids stay case-sensitive and floor spelling is preserved", () => {
  const asked = request("task-1", "22222222-2222-4222-8abc-00000000000c", at(1), PUBLISH);
  const spelled = asked.requestId.toUpperCase();
  assert.notEqual(spelled, asked.requestId);
  const other = request("Task-1", requestId(2), at(1), "publish the other copy");
  const records: LogRecord[] = [
    event({
      eventId: eventId(1),
      time: at(0),
      taskId: "task-1",
      floor: "content_studio",
      agent: "pilot_research",
      eventType: "task_received",
      status: "open",
    }),
    event({
      eventId: eventId(2),
      time: at(0),
      taskId: "Task-1",
      floor: "Content_Studio",
      agent: "Pilot_Research",
      eventType: "started",
      status: "open",
    }),
    asked,
    response(responseId(1), spelled, at(2), "approved"),
    other,
  ];
  const rows = officeSnapshot(records);
  const view = taskView(records);
  assert.deepEqual(
    rows.map((row) => row.taskId),
    ["task-1", "Task-1"],
  );
  assert.equal(rows[0]?.floor, "content_studio");
  assert.equal(rows[0]?.agent, "pilot_research");
  assert.equal(Object.hasOwn(rows[0] ?? {}, "pendingRequest"), false);
  assert.equal(rows[0]?.pendingRequest, view[0]?.pendingRequest);
  assert.equal(rows[1]?.floor, "Content_Studio");
  assert.equal(rows[1]?.agent, "Pilot_Research");
  assert.equal(rows[1]?.pendingRequest, other);
  assert.equal(rows[1]?.pendingRequest, view[1]?.pendingRequest);
  assert.equal(asked.requestId, "22222222-2222-4222-8abc-00000000000c");
});

test("interleaved tasks stay in first-seen order", () => {
  const alphaReceived = event({
    eventId: eventId(1),
    time: at(1),
    taskId: "alpha",
    floor: "headquarters",
    agent: "chief_orchestrator",
    eventType: "task_received",
    status: "open",
  });
  const betaReceived = event({
    eventId: eventId(2),
    time: at(2),
    taskId: "beta",
    floor: "content_studio",
    agent: "content_studio_manager",
    eventType: "task_received",
    status: "open",
  });
  const alphaAssigned = event({
    eventId: eventId(3),
    time: at(0),
    taskId: "alpha",
    floor: "content_studio",
    agent: "pilot_research",
    eventType: "assigned",
    status: "open",
  });
  const betaStarted = event({
    eventId: eventId(4),
    time: at(4),
    taskId: "beta",
    floor: "content_studio",
    agent: "pilot_script",
    eventType: "started",
    status: "open",
  });
  const rows = officeSnapshot([alphaReceived, betaReceived, alphaAssigned, betaStarted]);
  assert.deepEqual(
    rows.map((row) => row.taskId),
    ["alpha", "beta"],
  );
  assert.deepEqual(placed(rows[0]), {
    floor: "content_studio",
    agent: "pilot_research",
    eventType: "assigned",
    status: "open",
  });
  assert.deepEqual(placed(rows[1]), {
    floor: "content_studio",
    agent: "pilot_script",
    eventType: "started",
    status: "open",
  });

  const alphaFailed = event({
    eventId: eventId(5),
    time: at(5),
    taskId: "alpha",
    floor: "headquarters",
    agent: "chief_orchestrator",
    eventType: "failed",
    status: "failed",
  });
  const after = officeSnapshot([alphaReceived, betaReceived, alphaAssigned, betaStarted, alphaFailed]);
  assert.deepEqual(after[1], rows[1]);
  assert.deepEqual(placed(after[0]), {
    floor: "headquarters",
    agent: "chief_orchestrator",
    eventType: "failed",
    status: "failed",
  });
});

test("reassignment reports the later assigned event", () => {
  const records: LogRecord[] = [
    event({
      eventId: eventId(1),
      time: at(2),
      taskId: "goal",
      floor: "content_studio",
      agent: "specialist_one",
      eventType: "assigned",
      status: "open",
    }),
    event({
      eventId: eventId(2),
      time: at(1),
      taskId: "goal",
      floor: "headquarters",
      agent: "specialist_two",
      eventType: "assigned",
      status: "open",
    }),
  ];
  assert.deepEqual(officeSnapshot(records), [
    {
      taskId: "goal",
      floor: "headquarters",
      agent: "specialist_two",
      eventType: "assigned",
      status: "open",
    },
  ]);
});

test("a later task event replaces floor, agent, event type, and status together", () => {
  const steps: TaskEvent[] = [
    event({
      eventId: eventId(1),
      time: at(1),
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "task_received",
      status: "open",
    }),
    event({
      eventId: eventId(2),
      time: at(2),
      taskId: "goal",
      floor: "content_studio",
      agent: "content_studio_manager",
      eventType: "assigned",
      status: "open",
    }),
    event({
      eventId: eventId(3),
      time: at(3),
      taskId: "goal",
      floor: "content_studio",
      agent: "pilot_research",
      eventType: "started",
      status: "open",
    }),
    event({
      eventId: eventId(4),
      time: at(4),
      taskId: "goal",
      floor: "content_studio",
      agent: "pilot_research",
      eventType: "waiting_for_approval",
      status: "waiting",
      gate: "publish",
      approvalRequestId: requestId(4),
    }),
    event({
      eventId: eventId(5),
      time: at(5),
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "approved",
      status: "done",
      gate: "publish",
      approvalRequestId: requestId(4),
    }),
    event({
      eventId: eventId(6),
      time: at(6),
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "completed",
      status: "done",
    }),
    event({
      eventId: eventId(7),
      time: at(0),
      taskId: "goal",
      floor: "content_studio",
      agent: "pilot_research",
      eventType: "failed",
      status: "failed",
    }),
  ];
  for (let index = 0; index < steps.length; index += 1) {
    const current = steps[index];
    assert.ok(current !== undefined);
    const rows = officeSnapshot(steps.slice(0, index + 1));
    assert.deepEqual(placed(rows[0]), {
      floor: current.floor,
      agent: current.agent,
      eventType: current.eventType,
      status: current.status,
    });
    assert.equal(rows[0]?.status, taskView(steps.slice(0, index + 1))[0]?.status);
  }
});

test("an unanswered request keeps the same object taskView returns", () => {
  const asked = request("goal", requestId(1), at(2), PUBLISH);
  const records: LogRecord[] = [
    event({
      eventId: eventId(1),
      time: at(1),
      taskId: "goal",
      floor: "content_studio",
      agent: "pilot_research",
      eventType: "waiting_for_approval",
      status: "waiting",
      gate: "publish",
      approvalRequestId: asked.requestId,
    }),
    asked,
  ];
  const rows = officeSnapshot(records);
  const view = taskView(records);
  assert.equal(rows[0]?.pendingRequest, asked);
  assert.equal(rows[0]?.pendingRequest, view[0]?.pendingRequest);
  assert.equal(rows[0]?.pendingRequest?.exactAction, PUBLISH);
  assert.equal(rows[0]?.status, "waiting");
  assert.equal(Object.hasOwn(rows[0] ?? {}, "grantedResponse"), false);
});

test("an approved response clears pending and does not change the stored event", () => {
  const asked = request("goal", requestId(1), at(2), PUBLISH);
  const waiting = event({
    eventId: eventId(1),
    time: at(1),
    taskId: "goal",
    floor: "content_studio",
    agent: "pilot_research",
    eventType: "waiting_for_approval",
    status: "waiting",
    gate: "publish",
    approvalRequestId: asked.requestId,
  });
  const before = officeSnapshot([waiting, asked]);
  const records: LogRecord[] = [
    waiting,
    asked,
    response(responseId(1), asked.requestId, at(3), "approved"),
  ];
  const rows = officeSnapshot(records);
  const view = taskView(records);
  assert.deepEqual(placed(rows[0]), placed(before[0]));
  assert.equal(rows[0]?.status, "waiting");
  assert.equal(rows[0]?.eventType, "waiting_for_approval");
  assert.equal(Object.hasOwn(rows[0] ?? {}, "pendingRequest"), false);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "grantedResponse"), false);
  assert.equal(view[0]?.grantedResponse?.decision, "approved");
  assert.equal(Object.hasOwn(view[0] ?? {}, "pendingRequest"), false);
});

test("a rejected response is not pending and a rejected event reports failed", () => {
  const asked = request("goal", requestId(1), at(1), PUBLISH);
  const rejected = response(responseId(1), asked.requestId, at(2), "rejected");
  const waiting = event({
    eventId: eventId(1),
    time: at(0),
    taskId: "goal",
    floor: "content_studio",
    agent: "pilot_research",
    eventType: "waiting_for_approval",
    status: "waiting",
    gate: "publish",
    approvalRequestId: asked.requestId,
  });
  const silent = officeSnapshot([waiting, asked, rejected]);
  assert.equal(silent[0]?.status, "waiting");
  assert.equal(silent[0]?.eventType, "waiting_for_approval");
  assert.deepEqual(Object.keys(silent[0] ?? {}), ["taskId", "floor", "agent", "eventType", "status"]);

  const projected = officeSnapshot([
    waiting,
    asked,
    rejected,
    event({
      eventId: eventId(2),
      time: at(3),
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "rejected",
      status: "failed",
      gate: "publish",
      approvalRequestId: asked.requestId,
    }),
  ]);
  assert.deepEqual(placed(projected[0]), {
    floor: "headquarters",
    agent: "chief_orchestrator",
    eventType: "rejected",
    status: "failed",
  });
  assert.equal(Object.hasOwn(projected[0] ?? {}, "pendingRequest"), false);
  assert.equal(Object.hasOwn(projected[0] ?? {}, "grantedResponse"), false);
  assert.equal(taskView([waiting, asked, rejected])[0]?.grantedResponse, undefined);
});

test("several requests keep Slice 7's last unanswered request", () => {
  const first = request("alpha", requestId(10), at(2), "publish the first copy");
  const second = request("alpha", requestId(11), at(4), "publish the second copy");
  const third = request("alpha", requestId(12), at(6), "publish the third copy");
  const records: LogRecord[] = [
    event({
      eventId: eventId(1),
      time: at(0),
      taskId: "alpha",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "task_received",
      status: "open",
    }),
    event({
      eventId: eventId(2),
      time: at(1),
      taskId: "beta",
      floor: "content_studio",
      agent: "content_studio_manager",
      eventType: "task_received",
      status: "open",
    }),
    first,
    response(responseId(10), first.requestId, at(3), "approved"),
    second,
    response(responseId(11), second.requestId, at(5), "approved"),
    third,
    event({
      eventId: eventId(3),
      time: at(1),
      taskId: "alpha",
      floor: "content_studio",
      agent: "pilot_research",
      eventType: "completed",
      status: "done",
    }),
  ];
  const rows = officeSnapshot(records);
  const view = taskView(records);
  assert.deepEqual(
    rows.map((row) => row.taskId),
    ["alpha", "beta"],
  );
  assert.equal(rows[0]?.pendingRequest, third);
  assert.equal(rows[0]?.pendingRequest, view[0]?.pendingRequest);
  assert.notEqual(rows[0]?.pendingRequest, first);
  assert.equal(rows[0]?.status, "done");
  assert.equal(rows[0]?.floor, "content_studio");
  assert.equal(rows[0]?.eventType, "completed");
  assert.equal(Object.hasOwn(rows[0] ?? {}, "grantedResponse"), false);
  assert.equal(view[0]?.grantedResponse?.requestId, second.requestId);
  assert.equal(rows[1]?.status, "open");
  assert.equal(Object.hasOwn(rows[1] ?? {}, "pendingRequest"), false);
});

test("an empty log returns no rows", () => {
  assert.deepEqual(officeSnapshot([]), []);
});

test("a request without a task event does not invent a location or status", () => {
  const asked = request("request-only", requestId(40), at(0), PUBLISH);
  const rows = officeSnapshot([asked]);
  const view = taskView([asked]);
  assert.deepEqual(rows, [{ taskId: "request-only", pendingRequest: asked }]);
  assert.equal(rows[0]?.pendingRequest, view[0]?.pendingRequest);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "floor"), false);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "agent"), false);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "eventType"), false);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "status"), false);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "grantedResponse"), false);
});

test("store-illegal order still reports the last task event", () => {
  const asked = request("goal", requestId(1), at(3), PUBLISH);
  const assigned = event({
    eventId: eventId(1),
    time: at(9),
    taskId: "goal",
    floor: "content_studio",
    agent: "content_studio_manager",
    eventType: "assigned",
    status: "open",
  });
  const approved = event({
    eventId: eventId(2),
    time: at(1),
    taskId: "goal",
    floor: "headquarters",
    agent: "chief_orchestrator",
    eventType: "approved",
    status: "done",
    gate: "publish",
    approvalRequestId: asked.requestId,
  });
  const records: LogRecord[] = [
    assigned,
    response(responseId(1), asked.requestId, at(2), "approved"),
    asked,
    approved,
  ];
  const rows = officeSnapshot(records);
  const view = taskView(records);
  assert.deepEqual(rows, [
    {
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "approved",
      status: "done",
    },
  ]);
  assert.equal(rows[0]?.status, view[0]?.status);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "pendingRequest"), false);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "grantedResponse"), false);
  assert.equal(view[0]?.grantedResponse, undefined);
});

test("the snapshot does not change records, views, or fixture bytes", () => {
  const valid = fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url));
  const corrupt = fileURLToPath(new URL("./fixtures/corrupt.jsonl", import.meta.url));
  const validBefore = readFileSync(valid);
  const corruptBefore = readFileSync(corrupt);
  const records = replay(valid);
  const before = structuredClone(records);
  for (const record of records) {
    Object.freeze(record);
  }
  Object.freeze(records);
  const view = taskView(records);
  Object.freeze(view);
  for (const row of view) {
    Object.freeze(row);
  }
  const rows = officeSnapshot(records);
  assert.deepEqual(records, before);
  assert.equal(rows[0]?.status, view[0]?.status);
  assert.equal(Object.hasOwn(rows[0] ?? {}, "grantedResponse"), false);
  assert.deepEqual(readFileSync(valid), validBefore);

  const replayed = runCli(["replay", "--file", valid]);
  const bare = runCli(["--file", valid]);
  assert.equal(replayed.exitCode, 0);
  assert.equal(replayed.stderr, "records 5\n");
  assert.equal(replayed.stdout.split("\n").filter((line) => line.length > 0).length, 5);
  assert.equal(bare.exitCode, 0);
  assert.equal(bare.stderr, "records 5\n");
  assert.equal(bare.stdout, replayed.stdout);

  const failed = runCli(["replay", "--file", corrupt]);
  assert.equal(failed.exitCode, 2);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /^line 2: malformed JSON\n$/);
  assert.throws(
    () => replay(corrupt),
    (error: unknown) => error instanceof StoreError && /line 2: malformed JSON/.test(error.message),
  );
  assert.deepEqual(readFileSync(valid), validBefore);
  assert.deepEqual(readFileSync(corrupt), corruptBefore);
});

test("the office snapshot source stays a pure reader", () => {
  const source = readFileSync(fileURLToPath(new URL("../src/snapshot.ts", import.meta.url)), "utf8");
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(imports, ["./types.ts", "./view.ts"]);
  assert.equal((source.match(/\btaskView\(/g) ?? []).length, 1);
  assert.doesNotMatch(source, /\bassertApproved\b/);
  assert.doesNotMatch(source, /grantedResponse/);
  assert.doesNotMatch(
    source,
    /gates\.ts|decisions\.ts|approvals\.ts|orchestrator\.ts|manager\.ts|adapter\.ts|store\.ts|replay\.ts|tasks\.ts|cli\.ts|node:fs|node:net|node:http|node:https|\breadAll\b|\bappend\b|\breplay\b|recordOwnerDecision|projectDecision|runDryRun|requestApproval|fetch\s*\(/,
  );
});
