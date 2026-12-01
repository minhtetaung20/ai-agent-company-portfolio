import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import type { ApprovalRequest, ApprovalResponse, ArtifactRecord, EpisodeBriefRecord, EpisodeTargetRecord, LedgerRecord, SeriesBibleRecord, EpisodeCeilingRecord, LogRecord, TaskEvent, VideoRecord } from "./types.ts";
import { validateRecord } from "./validate.ts";

export class StoreError extends Error {
  readonly line: number;

  constructor(line: number, message: string) {
    super(`line ${line}: ${message}`);
    this.name = "StoreError";
    this.line = line;
  }
}

type RecordId = {
  kind: "eventId" | "requestId" | "responseId" | "channelId" | "videoId" | "artifactId" | "entryId" | "briefId" | "targetId" | "bibleId" | "overrideId";
  value: string;
};

// What the chain rules need to know about the log so far. Keys are lowercase ids.
type Log = {
  records: LogRecord[];
  seen: Set<string>;
  requests: Map<string, ApprovalRequest>;
  responses: Map<string, ApprovalResponse>;
};

export function append(record: unknown, filePath: string): void {
  const valid = validateRecord(record);
  const log = loadLog(filePath);
  const lineNumber = log.records.length + 1;
  const id = recordId(valid);
  if (log.seen.has(idKey(id))) {
    throw new StoreError(lineNumber, `duplicate ${id.kind} ${id.value}`);
  }
  const problem = chainProblem(valid, log);
  if (problem !== undefined) {
    throw new StoreError(lineNumber, problem);
  }
  mkdirSync(dirname(filePath), { recursive: true });
  appendFileSync(filePath, `${JSON.stringify(valid)}\n`, "utf8");
}

export function readAll(filePath: string): LogRecord[] {
  return loadLog(filePath).records;
}

function loadLog(filePath: string): Log {
  const log: Log = {
    records: [],
    seen: new Set<string>(),
    requests: new Map<string, ApprovalRequest>(),
    responses: new Map<string, ApprovalResponse>(),
  };
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (error) {
    if (isEnoent(error)) {
      return log;
    }
    throw error;
  }
  if (text.length === 0) {
    return log;
  }
  // Check each line in file order so the earliest bad line is the one reported.
  const lines = text.split("\n");
  const tail = lines.pop();
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index];
    if (line === undefined) {
      throw new StoreError(lineNumber, "blank line");
    }
    if (line.includes("\r")) {
      throw new StoreError(lineNumber, "line ending must be \\n");
    }
    if (line.trim().length === 0) {
      throw new StoreError(lineNumber, "blank line");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new StoreError(lineNumber, "malformed JSON");
    }
    let record: LogRecord;
    try {
      record = validateRecord(parsed);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid record";
      throw new StoreError(lineNumber, message);
    }
    const id = recordId(record);
    const key = idKey(id);
    if (log.seen.has(key)) {
      throw new StoreError(lineNumber, `duplicate ${id.kind} ${id.value}`);
    }
    const problem = chainProblem(record, log);
    if (problem !== undefined) {
      throw new StoreError(lineNumber, problem);
    }
    log.seen.add(key);
    log.records.push(record);
    if (record.recordType === "approval_request") {
      log.requests.set(key, record);
    } else if (record.recordType === "approval_response") {
      log.responses.set(record.requestId.toLowerCase(), record);
    }
  }
  if (tail !== undefined && tail.length > 0) {
    throw new StoreError(lines.length + 1, "incomplete line");
  }
  return log;
}

// Chain rules from the plan (sections 3.1, 3.3 and 6). Returns the first problem, or undefined.
// ApprovalResponse is the only record that grants or refuses permission; task events only mirror it.
function chainProblem(record: LogRecord, log: Log): string | undefined {
  if (record.recordType === "approval_response") {
    return responseProblem(record, log);
  }
  if (record.recordType === "task_event") {
    return taskEventProblem(record, log);
  }
  if (record.recordType === "video") {
    return videoProblem(record, log);
  }
  if (record.recordType === "artifact") {
    return artifactProblem(record, log);
  }
  if (record.recordType === "ledger") {
    return ledgerProblem(record, log);
  }
  if (record.recordType === "episode_brief") {
    return briefProblem(record, log);
  }
  if (record.recordType === "episode_target") {
    return targetProblem(record, log);
  }
  if (record.recordType === "series_bible") {
    return bibleProblem(record, log);
  }
  if (record.recordType === "episode_ceiling") {
    return ceilingProblem(record, log);
  }
  return undefined;
}

// A ceiling override names an episode target that already exists, on the same task.
function ceilingProblem(override: EpisodeCeilingRecord, log: Log): string | undefined {
  const target = log.records.find((record) => record.recordType === "episode_target" && record.targetId.toLowerCase() === override.targetId.toLowerCase());
  if (target === undefined || target.recordType !== "episode_target") {
    return `episode ceiling names targetId ${override.targetId} with no earlier episode target`;
  }
  if (target.taskId !== override.taskId) {
    return `episode ceiling taskId ${override.taskId} does not match its episode target`;
  }
  return undefined;
}

function bibleProblem(bible: SeriesBibleRecord, log: Log): string | undefined {
  if (!log.records.some((record) => record.recordType === "channel" && record.channelId === bible.channelId)) {
    return `series bible names channelId ${bible.channelId} with no earlier channel`;
  }
  return undefined;
}

function targetProblem(target: EpisodeTargetRecord, log: Log): string | undefined {
  if (!log.records.some((record) => record.recordType === "video" && record.taskId === target.taskId)) {
    return `episode target names taskId ${target.taskId} with no earlier video`;
  }
  return undefined;
}

function briefProblem(brief: EpisodeBriefRecord, log: Log): string | undefined {
  if (!log.records.some((record) => record.recordType === "video" && record.taskId === brief.taskId)) {
    return `episode brief names taskId ${brief.taskId} with no earlier video`;
  }
  return undefined;
}

function ledgerProblem(entry: LedgerRecord, log: Log): string | undefined {
  if (!log.records.some((record) => record.recordType === "channel" && record.channelId === entry.channelId)) {
    return `ledger names channelId ${entry.channelId} with no earlier channel`;
  }
  if (entry.kind === "character_reference") {
    const name = entry.name.toLowerCase();
    const locked = log.records.some((record) =>
      record.recordType === "ledger"
      && record.kind === "character_reference"
      && record.channelId === entry.channelId
      && record.name.toLowerCase() === name
    );
    if (locked) {
      return `character reference ${entry.name} is locked`;
    }
  }
  if (entry.kind === "episode") {
    const title = entry.title.toLowerCase();
    const earlier = log.records.filter((record) =>
      record.recordType === "ledger"
      && record.kind === "episode"
      && record.channelId === entry.channelId
      && record.title.toLowerCase() === title
    );
    // An episode is recorded once. The one allowed update is template -> published: a published entry may
    // follow entries that were all templates. The page shows the latest entry for each title.
    const upgrade = entry.publication === "published"
      && earlier.every((record) => record.recordType === "ledger" && record.kind === "episode" && record.publication === "template");
    if (earlier.length > 0 && !upgrade) {
      return `episode ${entry.title} is already recorded`;
    }
  }
  return undefined;
}

function videoProblem(video: VideoRecord, log: Log): string | undefined {
  if (!log.records.some((record) => record.recordType === "channel" && record.channelId === video.channelId)) {
    return `video names channelId ${video.channelId} with no earlier channel`;
  }
  if (log.records.some((record) => record.recordType === "video" && record.taskId === video.taskId)) {
    return `taskId ${video.taskId} already has a video`;
  }
  return undefined;
}

function artifactProblem(artifact: ArtifactRecord, log: Log): string | undefined {
  const video = log.records.find(
    (record) => record.recordType === "video" && record.taskId === artifact.taskId,
  );
  if (video === undefined || video.recordType !== "video") {
    return `artifact names taskId ${artifact.taskId} with no earlier video`;
  }
  if (video.channelId !== artifact.channelId) {
    return `artifact channelId ${artifact.channelId} does not match the video`;
  }
  return undefined;
}

function responseProblem(response: ApprovalResponse, log: Log): string | undefined {
  const key = response.requestId.toLowerCase();
  const request = log.requests.get(key);
  if (request === undefined) {
    return `response names requestId ${response.requestId} with no earlier approval_request`;
  }
  if (log.responses.has(key)) {
    return `requestId ${response.requestId} already has a response`;
  }
  if (Date.parse(response.time) < Date.parse(request.time)) {
    return `response time ${response.time} is earlier than request time ${request.time}`;
  }
  if (taskIsClosed(log, request.taskId)) {
    return "a second approval of a completed or decided task is rejected";
  }
  return undefined;
}

function taskIsClosed(log: Log, taskId: string): boolean {
  let latest: TaskEvent | undefined;
  for (const record of log.records) {
    if (record.recordType === "task_event" && record.taskId === taskId) {
      latest = record;
    }
  }
  if (latest === undefined) {
    return false;
  }
  return latest.eventType === "approved"
    || latest.eventType === "rejected"
    || latest.eventType === "completed"
    || latest.eventType === "failed";
}

function taskEventProblem(event: TaskEvent, log: Log): string | undefined {
  if (
    event.eventType !== "waiting_for_approval" &&
    event.eventType !== "approved" &&
    event.eventType !== "rejected"
  ) {
    return undefined;
  }
  const requestId = event.approvalRequestId;
  if (requestId === undefined) {
    return `${event.eventType} requires approvalRequestId`;
  }
  const key = requestId.toLowerCase();
  const request = log.requests.get(key);
  if (request === undefined) {
    return `${event.eventType} names approvalRequestId ${requestId} with no earlier approval_request`;
  }
  if (request.gate !== event.gate) {
    return `${event.eventType} gate ${String(event.gate)} does not match request gate ${request.gate}`;
  }
  const response = log.responses.get(key);
  if (event.eventType === "waiting_for_approval") {
    return response === undefined
      ? undefined
      : `waiting_for_approval for requestId ${requestId} comes after its response`;
  }
  if (response === undefined) {
    return `${event.eventType} for requestId ${requestId} has no earlier approval_response`;
  }
  if (response.decision !== event.eventType) {
    return `${event.eventType} does not match response decision ${response.decision}`;
  }
  return undefined;
}

// UUIDs that differ only by hex letter case are the same id. The stored record keeps its original text.
function idKey(id: RecordId): string {
  return id.value.toLowerCase();
}

export function logIdentity(record: LogRecord): string {
  return recordId(record).value;
}

function recordId(record: LogRecord): RecordId {
  if (record.recordType === "task_event") {
    return { kind: "eventId", value: record.eventId };
  }
  if (record.recordType === "approval_request") {
    return { kind: "requestId", value: record.requestId };
  }
  if (record.recordType === "approval_response") {
    return { kind: "responseId", value: record.responseId };
  }
  if (record.recordType === "channel") {
    return { kind: "channelId", value: record.channelId };
  }
  if (record.recordType === "video") {
    return { kind: "videoId", value: record.videoId };
  }
  if (record.recordType === "ledger") {
    return { kind: "entryId", value: record.entryId };
  }
  if (record.recordType === "episode_brief") {
    return { kind: "briefId", value: record.briefId };
  }
  if (record.recordType === "episode_target") {
    return { kind: "targetId", value: record.targetId };
  }
  if (record.recordType === "series_bible") {
    return { kind: "bibleId", value: record.bibleId };
  }
  if (record.recordType === "episode_ceiling") {
    return { kind: "overrideId", value: record.overrideId };
  }
  return { kind: "artifactId", value: record.artifactId };
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
