import { ApprovalError, assertApproved } from "./gates.ts";
import {
  type ApprovalRequest,
  type ApprovalResponse,
  type LogRecord,
  type TaskStatus,
} from "./types.ts";

export type TaskView = {
  taskId: string;
  status?: TaskStatus;
  pendingRequest?: ApprovalRequest;
  grantedResponse?: ApprovalResponse;
};

type TaskBucket = {
  status?: TaskStatus;
  requests: ApprovalRequest[];
};

export function taskView(records: readonly LogRecord[]): readonly TaskView[] {
  const order: string[] = [];
  const tasks = new Map<string, TaskBucket>();
  const answered = new Set<string>();

  for (const record of records) {
    if (record.recordType === "approval_response") {
      answered.add(record.requestId.toLowerCase());
      continue;
    }
    if (record.recordType !== "task_event" && record.recordType !== "approval_request") {
      continue;
    }
    let task = tasks.get(record.taskId);
    if (task === undefined) {
      task = { requests: [] };
      tasks.set(record.taskId, task);
      order.push(record.taskId);
    }
    if (record.recordType === "task_event") {
      task.status = record.status;
      continue;
    }
    task.requests.push(record);
  }

  const views: TaskView[] = [];
  for (const taskId of order) {
    const task = tasks.get(taskId);
    if (task === undefined) {
      continue;
    }
    const view: TaskView = { taskId };
    if (task.status !== undefined) {
      view.status = task.status;
    }
    let pending: ApprovalRequest | undefined;
    let granted: ApprovalResponse | undefined;
    for (const request of task.requests) {
      if (!answered.has(request.requestId.toLowerCase())) {
        pending = request;
      }
      try {
        granted = assertApproved(records, {
          requestId: request.requestId,
          gate: request.gate,
          exactAction: request.exactAction,
        });
      } catch (error) {
        if (!(error instanceof ApprovalError)) {
          throw error;
        }
      }
    }
    if (pending !== undefined) {
      view.pendingRequest = pending;
    }
    if (granted !== undefined) {
      view.grantedResponse = granted;
    }
    views.push(view);
  }
  return views;
}
