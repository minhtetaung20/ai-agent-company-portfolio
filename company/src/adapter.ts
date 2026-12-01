import { assertApproved } from "./gates.ts";
import { content_studio } from "./roles.ts";
import { logIdentity, readAll, StoreError } from "./store.ts";
import { appendResultReturned } from "./tasks.ts";
import {
  EVENT_STATUS,
  type ApprovalGate,
  type ApprovalResponse,
  type LogRecord,
  type TaskEvent,
} from "./types.ts";
import { validateRecord } from "./validate.ts";

export class AdapterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdapterError";
  }
}

export type ToolAdapter = {
  readonly gate: ApprovalGate;
  readonly exactAction: string;
};

export type DryRunInput = {
  eventId: string;
  time: string;
  taskId: string;
  requestId: string;
  specialist: string;
  description: string;
};

export type DryRunResult = {
  gate: ApprovalGate;
  exactAction: string;
  requestId: string;
  taskId: string;
  eventId: string;
  description: string;
};

const EARLIER_THAN_TASK = "event time is earlier than the latest event for this task";
const EARLIER_THAN_RESPONSE = "event time is earlier than the approval response";

export function dryRunAdapter(gate: ApprovalGate, exactAction: string): ToolAdapter {
  return { gate, exactAction };
}

export function runDryRun(
  filePath: string,
  adapter: ToolAdapter,
  input: DryRunInput,
): DryRunResult | undefined {
  validateRecord({
    recordType: "task_event",
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: content_studio,
    agent: input.specialist,
    eventType: "result_returned",
    status: EVENT_STATUS.result_returned,
    description: input.description,
    approvalRequired: false,
  });
  const records = readAll(filePath);
  const latest = latestTime(records, input.taskId);
  if (latest !== undefined && Date.parse(input.time) < Date.parse(latest)) {
    throw new AdapterError(EARLIER_THAN_TASK);
  }
  const events = taskEvents(records, input.taskId);
  if (!attemptOpen(events, input.specialist)) {
    return undefined;
  }
  if (hasType(events, "completed") || hasType(events, "handoff")) {
    return undefined;
  }
  const approvedAt = approvedResponseTime(records, input.requestId);
  if (approvedAt !== undefined && effectRecorded(events, approvedAt)) {
    return undefined;
  }
  const response = assertApproved(records, {
    requestId: input.requestId,
    gate: adapter.gate,
    exactAction: adapter.exactAction,
  });
  if (Date.parse(input.time) < Date.parse(response.time)) {
    throw new AdapterError(EARLIER_THAN_RESPONSE);
  }
  reserve(records, input.eventId);
  const result: DryRunResult = {
    gate: adapter.gate,
    exactAction: adapter.exactAction,
    requestId: input.requestId,
    taskId: input.taskId,
    eventId: input.eventId,
    description: input.description,
  };
  appendResultReturned(filePath, {
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: content_studio,
    agent: input.specialist,
    description: input.description,
  });
  return result;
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

function hasType(events: readonly TaskEvent[], eventType: TaskEvent["eventType"]): boolean {
  return events.some((event) => event.eventType === eventType);
}

function attemptOpen(events: readonly TaskEvent[], specialist: string): boolean {
  let open = false;
  for (const event of events) {
    if (event.agent !== specialist) {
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

function approvedResponseTime(records: readonly LogRecord[], requestId: string): string | undefined {
  const key = requestId.toLowerCase();
  const found = records.filter(
    (record): record is ApprovalResponse =>
      record.recordType === "approval_response" &&
      record.requestId.toLowerCase() === key &&
      record.decision === "approved",
  );
  if (found.length !== 1) {
    return undefined;
  }
  return found[0]?.time;
}

function effectRecorded(events: readonly TaskEvent[], responseTime: string): boolean {
  const responseAt = Date.parse(responseTime);
  return events.some(
    (event) =>
      event.eventType === "result_returned" && Date.parse(event.time) >= responseAt,
  );
}

function reserve(records: readonly LogRecord[], eventId: string): void {
  const seen = new Set<string>();
  for (const record of records) {
    seen.add(logIdentity(record).toLowerCase());
  }
  if (seen.has(eventId.toLowerCase())) {
    throw new StoreError(records.length + 1, `duplicate eventId ${eventId}`);
  }
}
