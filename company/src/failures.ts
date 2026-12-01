import { chief_orchestrator } from "./roles.ts";
import { readAll } from "./store.ts";
import { appendFailed, appendHandoff, appendStarted, type TaskJournalInput } from "./tasks.ts";
import { EVENT_STATUS, type LogRecord, type TaskEvent } from "./types.ts";
import { validateRecord } from "./validate.ts";

/** Started events allowed after a failure. The original start is not a retry. */
export const RETRY_LIMIT = 1;

export type FailurePolicyInput = TaskJournalInput;

export class FailurePolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FailurePolicyError";
  }
}

export function recordFailure(filePath: string, input: FailurePolicyInput): void {
  appendFailed(filePath, input);
}

export function requestRetry(filePath: string, input: FailurePolicyInput): void {
  assertShape(input);
  const events = eventsFor(readAll(filePath), input.taskId);
  const latestFailure = latestOf(events, "failed");
  if (latestFailure === undefined) {
    return;
  }
  if (Date.parse(input.time) < Date.parse(latestFailure.time)) {
    throw new FailurePolicyError("event time is earlier than the failure it follows");
  }
  if (events.some((event) => event.eventType === "handoff")) {
    return;
  }
  if (attemptOpen(events)) {
    return;
  }
  if (retryCount(events) >= RETRY_LIMIT) {
    appendHandoff(filePath, { ...input, agent: chief_orchestrator });
    return;
  }
  appendStarted(filePath, input);
}

function assertShape(input: FailurePolicyInput): void {
  const record = validateRecord({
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
  if (record.recordType !== "task_event") {
    throw new FailurePolicyError("record must be a task_event");
  }
}

function eventsFor(records: readonly LogRecord[], taskId: string): TaskEvent[] {
  return records.filter(
    (record): record is TaskEvent => record.recordType === "task_event" && record.taskId === taskId,
  );
}

function latestOf(events: readonly TaskEvent[], eventType: TaskEvent["eventType"]): TaskEvent | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event !== undefined && event.eventType === eventType) {
      return event;
    }
  }
  return undefined;
}

function attemptOpen(events: readonly TaskEvent[]): boolean {
  let lastStarted = -1;
  for (let index = 0; index < events.length; index += 1) {
    if (events[index]?.eventType === "started") {
      lastStarted = index;
    }
  }
  if (lastStarted < 0) {
    return false;
  }
  for (let index = lastStarted + 1; index < events.length; index += 1) {
    if (events[index]?.eventType === "failed") {
      return false;
    }
  }
  return true;
}

function retryCount(events: readonly TaskEvent[]): number {
  let seenFailure = false;
  let count = 0;
  for (const event of events) {
    if (event.eventType === "failed") {
      seenFailure = true;
    } else if (seenFailure && event.eventType === "started") {
      count += 1;
    }
  }
  return count;
}
