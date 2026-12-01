import { recordFailure, requestRetry, type FailurePolicyInput } from "./failures.ts";
import { content_studio, content_studio_manager } from "./roles.ts";
import { logIdentity, readAll, StoreError } from "./store.ts";
import { appendAssigned, appendResultReturned, appendStarted } from "./tasks.ts";
import { EVENT_STATUS, type LogRecord, type TaskEvent } from "./types.ts";
import { validateRecord } from "./validate.ts";

export class ManagerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagerError";
  }
}

export type SpecialistInput = {
  eventId: string;
  time: string;
  taskId: string;
  specialist: string;
  description: string;
};

const EARLIER = "event time is earlier than the latest event for this task";

export function assignSpecialist(filePath: string, input: SpecialistInput): void {
  assertStep(input, "assigned");
  const records = readAll(filePath);
  assertNotEarlier(records, input.taskId, input.time);
  const events = taskEvents(records, input.taskId);
  if (!assignedTo(events, content_studio_manager)) {
    return;
  }
  reserve(records, [input.eventId]);
  appendAssigned(filePath, {
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: content_studio,
    agent: input.specialist,
    description: input.description,
  });
}

export function startStep(filePath: string, input: SpecialistInput): void {
  assertStep(input, "started");
  const records = readAll(filePath);
  assertNotEarlier(records, input.taskId, input.time);
  const events = taskEvents(records, input.taskId);
  if (!assignedTo(events, input.specialist) || attemptOpen(events, input.specialist)) {
    return;
  }
  reserve(records, [input.eventId]);
  appendStarted(filePath, {
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: content_studio,
    agent: input.specialist,
    description: input.description,
  });
}

export function returnResult(filePath: string, input: SpecialistInput): void {
  assertStep(input, "result_returned");
  const records = readAll(filePath);
  assertNotEarlier(records, input.taskId, input.time);
  const events = taskEvents(records, input.taskId);
  if (unresolved(records, input.taskId) || blockedByRejection(events)) {
    return;
  }
  if (!attemptOpen(events, input.specialist)) {
    return;
  }
  reserve(records, [input.eventId]);
  appendResultReturned(filePath, {
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: content_studio,
    agent: input.specialist,
    description: input.description,
  });
}

export function failStep(filePath: string, input: FailurePolicyInput): void {
  validateRecord({
    recordType: "task_event",
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: input.floor,
    agent: input.agent,
    eventType: "failed",
    status: EVENT_STATUS.failed,
    description: input.description,
    approvalRequired: false,
  });
  const records = readAll(filePath);
  assertNotEarlier(records, input.taskId, input.time);
  reserve(records, [input.eventId]);
  recordFailure(filePath, input);
}

export function retryStep(filePath: string, input: FailurePolicyInput): void {
  requestRetry(filePath, input);
}

function assertStep(
  input: SpecialistInput,
  eventType: "assigned" | "started" | "result_returned",
): void {
  validateRecord({
    recordType: "task_event",
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: content_studio,
    agent: input.specialist,
    eventType,
    status: EVENT_STATUS[eventType],
    description: input.description,
    approvalRequired: false,
  });
}

function assertNotEarlier(records: readonly LogRecord[], taskId: string, time: string): void {
  const latest = latestTime(records, taskId);
  if (latest !== undefined && Date.parse(time) < Date.parse(latest)) {
    throw new ManagerError(EARLIER);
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

function assignedTo(events: readonly TaskEvent[], agent: string): boolean {
  return events.some(
    (event) =>
      event.eventType === "assigned" && event.agent === agent && event.floor === content_studio,
  );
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
      continue;
    }
    if (
      blocked &&
      (event.eventType === "failed" ||
        event.eventType === "started" ||
        event.eventType === "handoff")
    ) {
      blocked = false;
    }
  }
  return blocked;
}
