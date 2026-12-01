import type { LogRecord, TaskEvent, TaskEventType } from "./types.ts";

export const SECOND_APPROVAL = "a second approval of a completed or decided task is rejected";

const TERMINAL = new Set<TaskEventType>(["approved", "rejected", "completed", "failed"]);

const LABELS = {
  approved: "Approved",
  rejected: "Rejected",
  completed: "Completed",
  failed: "Failed",
} as const;

export type CardState = {
  label: "Pending approval" | "Approved" | "Rejected" | "Completed" | "Failed" | "No pending approval";
  actionable: boolean;
};

export function cardState(row: {
  eventType?: string;
  status?: string;
  pendingRequest?: unknown;
}): CardState {
  if (row.eventType === "approved" && row.status === "done") {
    return { label: LABELS.approved, actionable: false };
  }
  if (row.eventType === "rejected" && row.status === "failed") {
    return { label: LABELS.rejected, actionable: false };
  }
  if (row.eventType === "completed" && row.status === "done") {
    return { label: LABELS.completed, actionable: false };
  }
  if (row.eventType === "failed" && row.status === "failed") {
    return { label: LABELS.failed, actionable: false };
  }
  if (row.pendingRequest !== undefined) {
    return { label: "Pending approval", actionable: true };
  }
  return { label: "No pending approval", actionable: false };
}

export function taskClosed(records: readonly LogRecord[], taskId: string): boolean {
  const latest = latestTaskEvent(records, taskId);
  return latest !== undefined && TERMINAL.has(latest.eventType);
}

function latestTaskEvent(records: readonly LogRecord[], taskId: string): TaskEvent | undefined {
  let latest: TaskEvent | undefined;
  for (const record of records) {
    if (record.recordType === "task_event" && record.taskId === taskId) {
      latest = record;
    }
  }
  return latest;
}
