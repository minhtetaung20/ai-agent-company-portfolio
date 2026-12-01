import { taskView } from "./view.ts";
import {
  type ApprovalRequest,
  type LogRecord,
  type TaskEventType,
  type TaskStatus,
} from "./types.ts";

export type OfficeSnapshot = {
  taskId: string;
  floor?: string;
  agent?: string;
  eventType?: TaskEventType;
  status?: TaskStatus;
  pendingRequest?: ApprovalRequest;
};

export function officeSnapshot(records: readonly LogRecord[]): readonly OfficeSnapshot[] {
  const views = taskView(records);
  const latest = new Map<string, { floor: string; agent: string; eventType: TaskEventType }>();
  for (const record of records) {
    if (record.recordType !== "task_event") {
      continue;
    }
    latest.set(record.taskId, {
      floor: record.floor,
      agent: record.agent,
      eventType: record.eventType,
    });
  }

  const rows: OfficeSnapshot[] = [];
  for (const view of views) {
    const row: OfficeSnapshot = { taskId: view.taskId };
    const event = latest.get(view.taskId);
    if (event !== undefined) {
      row.floor = event.floor;
      row.agent = event.agent;
      row.eventType = event.eventType;
    }
    if (view.status !== undefined) {
      row.status = view.status;
    }
    if (view.pendingRequest !== undefined) {
      row.pendingRequest = view.pendingRequest;
    }
    rows.push(row);
  }
  return rows;
}
