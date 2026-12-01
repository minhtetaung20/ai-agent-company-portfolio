import { append, logIdentity, readAll } from "./store.ts";
import {
  EVENT_STATUS,
  type ApprovalRequest,
  type ApprovalResponse,
  type LogRecord,
  type TaskEvent,
} from "./types.ts";
import { validateRecord } from "./validate.ts";

export class CoordinatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoordinatorError";
  }
}

export type ApprovalCostInput = {
  amount: string;
  currency: string;
};

export type WaitingEventInput = {
  eventId: string;
  time: string;
  floor: string;
  agent: string;
  description: string;
};

export type ApprovalRequestInput = {
  requestId: string;
  time: string;
  taskId: string;
  gate: string;
  exactAction: string;
  requestedBy: string;
  what: string;
  why: string;
  affected: string;
  undoPlan: string;
  cost: ApprovalCostInput | null;
  waiting: WaitingEventInput;
};

export type DecisionProjectionInput = {
  requestId: string;
  gate: string;
  exactAction: string;
  eventId: string;
  time: string;
  taskId: string;
  floor: string;
  agent: string;
  description: string;
};

export function requestApproval(filePath: string, input: ApprovalRequestInput): void {
  const request = asRequest(validateRecord(requestRecord(input)));
  const waiting = asEvent(
    validateRecord({
      recordType: "task_event",
      eventId: input.waiting.eventId,
      time: input.waiting.time,
      taskId: input.taskId,
      floor: input.waiting.floor,
      agent: input.waiting.agent,
      eventType: "waiting_for_approval",
      status: EVENT_STATUS.waiting_for_approval,
      description: input.waiting.description,
      approvalRequired: true,
      gate: request.gate,
      approvalRequestId: request.requestId,
    }),
  );
  const records = readAll(filePath);
  reserveIdentities(records, [request.requestId, waiting.eventId]);
  if (Date.parse(waiting.time) < Date.parse(request.time)) {
    throw new CoordinatorError("event time is earlier than the record it follows");
  }
  append(request, filePath);
  append(waiting, filePath);
}

export function projectDecision(filePath: string, input: DecisionProjectionInput): void {
  const records = readAll(filePath);
  const request = oneRequest(records, input.requestId);
  if (request.gate !== input.gate) {
    throw new CoordinatorError("gate does not match the request");
  }
  if (request.exactAction !== input.exactAction) {
    throw new CoordinatorError("exactAction does not match the request");
  }
  const response = oneResponse(records, request.requestId);
  if (projectionFor(records, request.requestId) !== undefined) {
    throw new CoordinatorError("projection already recorded for this request");
  }
  if (Date.parse(input.time) < Date.parse(response.time)) {
    throw new CoordinatorError("event time is earlier than the record it follows");
  }
  const eventType = response.decision;
  const event = asEvent(
    validateRecord({
      recordType: "task_event",
      eventId: input.eventId,
      time: input.time,
      taskId: input.taskId,
      floor: input.floor,
      agent: input.agent,
      eventType,
      status: EVENT_STATUS[eventType],
      description: input.description,
      approvalRequired: true,
      gate: request.gate,
      approvalRequestId: input.requestId,
    }),
  );
  reserveIdentities(records, [event.eventId]);
  append(event, filePath);
}

function requestRecord(input: ApprovalRequestInput): Record<string, unknown> {
  return {
    recordType: "approval_request",
    requestId: input.requestId,
    time: input.time,
    taskId: input.taskId,
    gate: input.gate,
    requestedBy: input.requestedBy,
    what: input.what,
    why: input.why,
    cost: input.cost,
    affected: input.affected,
    undoPlan: input.undoPlan,
    exactAction: input.exactAction,
    status: "pending",
  };
}

function asRequest(record: LogRecord): ApprovalRequest {
  if (record.recordType !== "approval_request") {
    throw new CoordinatorError("record must be an approval_request");
  }
  return record;
}

function asEvent(record: LogRecord): TaskEvent {
  if (record.recordType !== "task_event") {
    throw new CoordinatorError("record must be a task_event");
  }
  return record;
}

function oneRequest(records: readonly LogRecord[], requestId: string): ApprovalRequest {
  const key = requestId.toLowerCase();
  const found = records.filter(
    (record): record is ApprovalRequest =>
      record.recordType === "approval_request" && record.requestId.toLowerCase() === key,
  );
  if (found.length !== 1) {
    throw new CoordinatorError("no single approval_request matches this requestId");
  }
  const request = found[0];
  if (request === undefined) {
    throw new CoordinatorError("no single approval_request matches this requestId");
  }
  return request;
}

function oneResponse(records: readonly LogRecord[], requestId: string): ApprovalResponse {
  const key = requestId.toLowerCase();
  const found = records.filter(
    (record): record is ApprovalResponse =>
      record.recordType === "approval_response" && record.requestId.toLowerCase() === key,
  );
  if (found.length !== 1) {
    throw new CoordinatorError("no approval_response for this request");
  }
  const response = found[0];
  if (response === undefined) {
    throw new CoordinatorError("no approval_response for this request");
  }
  return response;
}

function projectionFor(records: readonly LogRecord[], requestId: string): TaskEvent | undefined {
  const key = requestId.toLowerCase();
  return records.find(
    (record): record is TaskEvent =>
      record.recordType === "task_event" &&
      (record.eventType === "approved" || record.eventType === "rejected") &&
      record.approvalRequestId?.toLowerCase() === key,
  );
}

function reserveIdentities(records: readonly LogRecord[], values: readonly string[]): void {
  const seen = new Set<string>();
  for (const record of records) {
    seen.add(logIdentity(record).toLowerCase());
  }
  for (const value of values) {
    const key = value.toLowerCase();
    if (seen.has(key)) {
      throw new CoordinatorError("identifier already appears in the log");
    }
    seen.add(key);
  }
}
