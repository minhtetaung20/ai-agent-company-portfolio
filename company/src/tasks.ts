import { append } from "./store.ts";
import { EVENT_STATUS, type TaskEvent } from "./types.ts";

export const JOURNAL_EVENT_TYPES = [
  "task_received",
  "assigned",
  "started",
  "handoff",
  "result_returned",
  "completed",
  "failed",
] as const;

export type JournalEventType = (typeof JOURNAL_EVENT_TYPES)[number];

export type TaskJournalInput = {
  eventId: string;
  time: string;
  taskId: string;
  floor: string;
  agent: string;
  description: string;
};

function taskEvent(eventType: JournalEventType, input: TaskJournalInput): TaskEvent {
  return {
    recordType: "task_event",
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: input.floor,
    agent: input.agent,
    eventType,
    status: EVENT_STATUS[eventType],
    description: input.description,
    approvalRequired: false,
  };
}

function appendJournal(filePath: string, eventType: JournalEventType, input: TaskJournalInput): void {
  append(taskEvent(eventType, input), filePath);
}

export function appendTaskReceived(filePath: string, input: TaskJournalInput): void {
  appendJournal(filePath, "task_received", input);
}

export function appendAssigned(filePath: string, input: TaskJournalInput): void {
  appendJournal(filePath, "assigned", input);
}

export function appendStarted(filePath: string, input: TaskJournalInput): void {
  appendJournal(filePath, "started", input);
}

export function appendHandoff(filePath: string, input: TaskJournalInput): void {
  appendJournal(filePath, "handoff", input);
}

export function appendResultReturned(filePath: string, input: TaskJournalInput): void {
  appendJournal(filePath, "result_returned", input);
}

export function appendCompleted(filePath: string, input: TaskJournalInput): void {
  appendJournal(filePath, "completed", input);
}

export function appendFailed(filePath: string, input: TaskJournalInput): void {
  appendJournal(filePath, "failed", input);
}
