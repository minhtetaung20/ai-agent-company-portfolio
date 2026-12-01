import {
  projectDecision as projectCoordinatorDecision,
  requestApproval,
  type ApprovalCostInput,
  type DecisionProjectionInput,
} from "./approvals.ts";
import { chief_orchestrator, content_studio, content_studio_manager, headquarters } from "./roles.ts";
import { logIdentity, readAll, StoreError } from "./store.ts";
import { appendAssigned, appendCompleted, appendTaskReceived } from "./tasks.ts";
import { EVENT_STATUS, type LogRecord, type TaskEvent, type TaskEventType } from "./types.ts";
import { validateRecord } from "./validate.ts";

export class OrchestratorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrchestratorError";
  }
}

export type GoalEventInput = {
  eventId: string;
  time: string;
  description: string;
};

export type AcceptGoalInput = {
  taskId: string;
  received: GoalEventInput;
  assigned: GoalEventInput;
};

export type HeadquartersEventInput = {
  eventId: string;
  time: string;
  taskId: string;
  description: string;
};

export type GateRequestInput = {
  requestId: string;
  time: string;
  taskId: string;
  gate: string;
  exactAction: string;
  what: string;
  why: string;
  affected: string;
  undoPlan: string;
  cost: ApprovalCostInput | null;
  waiting: GoalEventInput;
};

const EARLIER = "event time is earlier than the latest event for this task";

export function acceptGoal(filePath: string, input: AcceptGoalInput): void {
  assertJournal({
    eventId: input.received.eventId,
    time: input.received.time,
    taskId: input.taskId,
    floor: headquarters,
    agent: chief_orchestrator,
    eventType: "task_received",
    description: input.received.description,
  });
  assertJournal({
    eventId: input.assigned.eventId,
    time: input.assigned.time,
    taskId: input.taskId,
    floor: content_studio,
    agent: content_studio_manager,
    eventType: "assigned",
    description: input.assigned.description,
  });
  const records = readAll(filePath);
  if (hasType(records, input.taskId, "task_received")) {
    return;
  }
  if (Date.parse(input.assigned.time) < Date.parse(input.received.time)) {
    throw new OrchestratorError(EARLIER);
  }
  assertNotEarlier(records, input.taskId, input.received.time);
  reserve(records, [input.received.eventId, input.assigned.eventId]);
  appendTaskReceived(filePath, {
    eventId: input.received.eventId,
    time: input.received.time,
    taskId: input.taskId,
    floor: headquarters,
    agent: chief_orchestrator,
    description: input.received.description,
  });
  appendAssigned(filePath, {
    eventId: input.assigned.eventId,
    time: input.assigned.time,
    taskId: input.taskId,
    floor: content_studio,
    agent: content_studio_manager,
    description: input.assigned.description,
  });
}

export function requestGate(filePath: string, input: GateRequestInput): void {
  validateRecord({
    recordType: "approval_request",
    requestId: input.requestId,
    time: input.time,
    taskId: input.taskId,
    gate: input.gate,
    requestedBy: chief_orchestrator,
    what: input.what,
    why: input.why,
    cost: input.cost,
    affected: input.affected,
    undoPlan: input.undoPlan,
    exactAction: input.exactAction,
    status: "pending",
  });
  assertJournal({
    eventId: input.waiting.eventId,
    time: input.waiting.time,
    taskId: input.taskId,
    floor: headquarters,
    agent: chief_orchestrator,
    eventType: "task_received",
    description: input.waiting.description,
  });
  const records = readAll(filePath);
  if (Date.parse(input.waiting.time) < Date.parse(input.time)) {
    throw new OrchestratorError(EARLIER);
  }
  assertNotEarlier(records, input.taskId, input.time);
  assertNotEarlier(records, input.taskId, input.waiting.time);
  if (hasType(records, input.taskId, "completed")) {
    return;
  }
  if (!anyOpenAttempt(taskEvents(records, input.taskId))) {
    return;
  }
  requestApproval(filePath, {
    requestId: input.requestId,
    time: input.time,
    taskId: input.taskId,
    gate: input.gate,
    exactAction: input.exactAction,
    requestedBy: chief_orchestrator,
    what: input.what,
    why: input.why,
    affected: input.affected,
    undoPlan: input.undoPlan,
    cost: input.cost,
    waiting: {
      eventId: input.waiting.eventId,
      time: input.waiting.time,
      floor: headquarters,
      agent: chief_orchestrator,
      description: input.waiting.description,
    },
  });
}

export function projectDecision(filePath: string, input: DecisionProjectionInput): void {
  assertJournal({
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: input.floor,
    agent: input.agent,
    eventType: "task_received",
    description: input.description,
  });
  const records = readAll(filePath);
  assertNotEarlier(records, input.taskId, input.time);
  reserve(records, [input.eventId]);
  projectCoordinatorDecision(filePath, input);
}

export function completeGoal(filePath: string, input: HeadquartersEventInput): void {
  assertJournal({
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: headquarters,
    agent: chief_orchestrator,
    eventType: "completed",
    description: input.description,
  });
  const records = readAll(filePath);
  if (hasType(records, input.taskId, "completed")) {
    return;
  }
  assertNotEarlier(records, input.taskId, input.time);
  if (!hasType(records, input.taskId, "result_returned")) {
    return;
  }
  if (unresolved(records, input.taskId) || blockedByRejection(taskEvents(records, input.taskId))) {
    return;
  }
  reserve(records, [input.eventId]);
  appendCompleted(filePath, {
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: headquarters,
    agent: chief_orchestrator,
    description: input.description,
  });
}

function assertJournal(input: {
  eventId: string;
  time: string;
  taskId: string;
  floor: string;
  agent: string;
  eventType: "task_received" | "assigned" | "completed";
  description: string;
}): void {
  validateRecord({
    recordType: "task_event",
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: input.floor,
    agent: input.agent,
    eventType: input.eventType,
    status: EVENT_STATUS[input.eventType],
    description: input.description,
    approvalRequired: false,
  });
}

function assertNotEarlier(records: readonly LogRecord[], taskId: string, time: string): void {
  const latest = latestTime(records, taskId);
  if (latest !== undefined && Date.parse(time) < Date.parse(latest)) {
    throw new OrchestratorError(EARLIER);
  }
}

function reserve(records: readonly LogRecord[], values: readonly string[]): void {
  const seen = new Set<string>();
  for (const record of records) {
    seen.add(logIdentity(record).toLowerCase());
  }
  for (const value of values) {
    const key = value.toLowerCase();
    if (seen.has(key)) {
      throw new StoreError(records.length + 1, `duplicate eventId ${value}`);
    }
    seen.add(key);
  }
}

function latestTime(records: readonly LogRecord[], taskId: string): string | undefined {
  let time: string | undefined;
  for (const record of records) {
    if (record.recordType !== "task_event" && record.recordType !== "approval_request") {
      continue;
    }
    if (record.taskId !== taskId) {
      continue;
    }
    time = record.time;
  }
  return time;
}

function taskEvents(records: readonly LogRecord[], taskId: string): TaskEvent[] {
  return records.filter(
    (record): record is TaskEvent =>
      record.recordType === "task_event" && record.taskId === taskId,
  );
}

function hasType(records: readonly LogRecord[], taskId: string, eventType: TaskEventType): boolean {
  return taskEvents(records, taskId).some((event) => event.eventType === eventType);
}

function anyOpenAttempt(events: readonly TaskEvent[]): boolean {
  const agents = new Set<string>();
  for (const event of events) {
    if (event.eventType === "started") {
      agents.add(event.agent);
    }
  }
  for (const agent of agents) {
    if (attemptOpen(events, agent)) {
      return true;
    }
  }
  return false;
}

function attemptOpen(events: readonly TaskEvent[], agent: string): boolean {
  let open = false;
  for (const event of events) {
    if (event.agent !== agent) {
      continue;
    }
    if (event.eventType === "started") {
      open = true;
    }
    if (event.eventType === "failed" || event.eventType === "result_returned") {
      open = false;
    }
  }
  return open;
}

function unresolved(records: readonly LogRecord[], taskId: string): boolean {
  for (const record of records) {
    if (record.recordType !== "approval_request" || record.taskId !== taskId) {
      continue;
    }
    const requestId = record.requestId.toLowerCase();
    const answered = records.some(
      (item) =>
        item.recordType === "approval_response" && item.requestId.toLowerCase() === requestId,
    );
    if (!answered) {
      return true;
    }
  }
  return false;
}

function blockedByRejection(events: readonly TaskEvent[]): boolean {
  let blocked = false;
  for (const event of events) {
    if (event.eventType === "rejected") {
      blocked = true;
    }
    if (
      event.eventType === "failed" ||
      event.eventType === "started" ||
      event.eventType === "handoff"
    ) {
      if (blocked) {
        blocked = false;
      }
    }
  }
  return blocked;
}
