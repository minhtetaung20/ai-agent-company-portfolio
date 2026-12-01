import {
  APPROVAL_GATES,
  ARTIFACT_STAGES,
  EPISODE_BRIEF_LIMIT,
  EPISODE_CEILING_MAX,
  EPISODE_CEILING_MIN,
  EPISODE_NUMBER_MAX,
  EPISODE_TITLE_LIMIT,
  EVENT_STATUS,
  SERIES_BIBLE_LIMIT,
  EVENT_TYPES,
  LINKED_EVENT_TYPES,
  type ApprovalCost,
  type ApprovalGate,
  type ApprovalRequest,
  type ApprovalResponse,
  type ArtifactRecord,
  type ChannelRecord,
  type EpisodeBriefRecord,
  type EpisodeCeilingRecord,
  type EpisodeTargetRecord,
  type SeriesBibleRecord,
  type LedgerRecord,
  type LogRecord,
  type TaskEvent,
  type VideoRecord,
} from "./types.ts";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const DECIMAL_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const MONEY_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;
const CHANNEL_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

const TASK_EVENT_KEYS = [
  "recordType",
  "eventId",
  "time",
  "taskId",
  "floor",
  "agent",
  "eventType",
  "status",
  "description",
  "approvalRequired",
  "gate",
  "approvalRequestId",
] as const;

const REQUEST_KEYS = [
  "recordType",
  "requestId",
  "time",
  "taskId",
  "gate",
  "requestedBy",
  "what",
  "why",
  "cost",
  "affected",
  "undoPlan",
  "exactAction",
  "status",
] as const;

const RESPONSE_KEYS = [
  "recordType",
  "responseId",
  "time",
  "requestId",
  "decision",
  "decidedBy",
  "note",
] as const;

const CHANNEL_KEYS = [
  "recordType",
  "channelId",
  "time",
  "name",
  "audience",
  "style",
  "language",
  "platform",
  "budgetAmount",
  "budgetCurrency",
  "publishingRules",
] as const;

const VIDEO_KEYS = ["recordType", "videoId", "time", "taskId", "channelId", "description"] as const;

const ARTIFACT_KEYS = [
  "recordType",
  "artifactId",
  "time",
  "taskId",
  "channelId",
  "stage",
  "agent",
  "title",
  "body",
  "paid",
  "amount",
  "currency",
] as const;

const LEDGER_SPEND_KEYS = [
  "recordType",
  "entryId",
  "time",
  "channelId",
  "kind",
  "provider",
  "credits",
  "jpyAmount",
  "spentOn",
  "output",
  "outcome",
] as const;

const LEDGER_REFERENCE_KEYS = [
  "recordType",
  "entryId",
  "time",
  "channelId",
  "kind",
  "name",
  "providerJobId",
  "model",
] as const;

const LEDGER_VOICE_KEYS = ["recordType", "entryId", "time", "channelId", "kind", "name", "voice"] as const;

const LEDGER_CONSTRAINT_KEYS = ["recordType", "entryId", "time", "channelId", "kind", "text"] as const;

const LEDGER_EPISODE_KEYS = [
  "recordType",
  "entryId",
  "time",
  "channelId",
  "kind",
  "title",
  "publication",
  "duration",
  "origin",
  "taskId",
] as const;

const BRIEF_KEYS = ["recordType", "briefId", "time", "taskId", "text"] as const;

const CEILING_KEYS = ["recordType", "overrideId", "time", "taskId", "targetId", "ceiling", "currency", "decidedBy"] as const;

const BIBLE_KEYS = ["recordType", "bibleId", "time", "channelId", "text"] as const;

const TARGET_KEYS = ["recordType", "targetId", "time", "taskId", "episodeNumber", "episodeTitle", "brief"] as const;

// A title is one line: no control characters at all, line breaks included.
const TITLE_CONTROL = /[\u0000-\u001F\u007F]/;

// Control characters other than tab and line feed are refused in a brief.
const BRIEF_CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/;

const LINKED = new Set<string>(LINKED_EVENT_TYPES);

export class ValidationError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = "ValidationError";
    this.field = field;
  }
}

export function validateRecord(value: unknown): LogRecord {
  const record = plainObject(value, "record");
  const recordType = record.recordType;
  if (recordType === "task_event") {
    return validateTaskEvent(record);
  }
  if (recordType === "approval_request") {
    return validateApprovalRequest(record);
  }
  if (recordType === "approval_response") {
    return validateApprovalResponse(record);
  }
  if (recordType === "channel") {
    return validateChannel(record);
  }
  if (recordType === "video") {
    return validateVideo(record);
  }
  if (recordType === "artifact") {
    return validateArtifact(record);
  }
  if (recordType === "ledger") {
    return validateLedger(record);
  }
  if (recordType === "episode_brief") {
    return validateEpisodeBrief(record);
  }
  if (recordType === "episode_target") {
    return validateEpisodeTarget(record);
  }
  if (recordType === "series_bible") {
    return validateSeriesBible(record);
  }
  if (recordType === "episode_ceiling") {
    return validateEpisodeCeiling(record);
  }
  throw new ValidationError("recordType", "recordType is missing or unknown");
}

// Trims an episode title. Returns undefined when it is empty, longer than the limit, or not one line.
export function normalizeTitle(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const written = value.trim();
  if (written.length === 0 || written.length > EPISODE_TITLE_LIMIT || TITLE_CONTROL.test(written)) {
    return undefined;
  }
  return written;
}

// Reads an episode number: a whole number from 1 to EPISODE_NUMBER_MAX, as a number or digits only.
export function normalizeEpisodeNumber(value: unknown): number | undefined {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && /^\s*[0-9]{1,3}\s*$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > EPISODE_NUMBER_MAX) {
    return undefined;
  }
  return parsed;
}

function centsOf(amount: string): number {
  const [whole = "0", fraction = ""] = amount.split(".");
  return Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
}

function validateEpisodeCeiling(record: Record<string, unknown>): EpisodeCeilingRecord {
  requireKeys(record, CEILING_KEYS, CEILING_KEYS);
  const ceiling = money(record.ceiling, "ceiling");
  if (centsOf(ceiling) < centsOf(EPISODE_CEILING_MIN) || centsOf(ceiling) > centsOf(EPISODE_CEILING_MAX)) {
    throw new ValidationError("ceiling", `ceiling must be from ${EPISODE_CEILING_MIN} to ${EPISODE_CEILING_MAX} USD`);
  }
  if (record.currency !== "USD") {
    throw new ValidationError("currency", "currency must be USD");
  }
  if (record.decidedBy !== "owner") {
    throw new ValidationError("decidedBy", "decidedBy must be owner");
  }
  return {
    recordType: "episode_ceiling",
    overrideId: uuid(record.overrideId, "overrideId"),
    time: utcTimestamp(record.time, "time"),
    taskId: bounded(record.taskId, "taskId"),
    targetId: uuid(record.targetId, "targetId"),
    ceiling,
    currency: "USD",
    decidedBy: "owner",
  };
}

// Normalizes a series bible like a brief, with its own limit.
export function normalizeBible(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const written = value.replace(/\r\n?/g, "\n").trim();
  if (written.length === 0 || written.length > SERIES_BIBLE_LIMIT || BRIEF_CONTROL.test(written)) {
    return undefined;
  }
  return written;
}

function validateSeriesBible(record: Record<string, unknown>): SeriesBibleRecord {
  requireKeys(record, BIBLE_KEYS, BIBLE_KEYS);
  const text = normalizeBible(record.text);
  if (text === undefined || text !== record.text) {
    throw new ValidationError("text", `text must be a trimmed series bible of 1 to ${SERIES_BIBLE_LIMIT} characters`);
  }
  return {
    recordType: "series_bible",
    bibleId: uuid(record.bibleId, "bibleId"),
    time: utcTimestamp(record.time, "time"),
    channelId: channelId(record.channelId),
    text,
  };
}

function validateEpisodeTarget(record: Record<string, unknown>): EpisodeTargetRecord {
  requireKeys(record, TARGET_KEYS, TARGET_KEYS);
  if (typeof record.episodeNumber !== "number" || normalizeEpisodeNumber(record.episodeNumber) === undefined) {
    throw new ValidationError("episodeNumber", `episodeNumber must be a whole number from 1 to ${EPISODE_NUMBER_MAX}`);
  }
  const title = normalizeTitle(record.episodeTitle);
  if (title === undefined || title !== record.episodeTitle) {
    throw new ValidationError("episodeTitle", `episodeTitle must be one trimmed line of 1 to ${EPISODE_TITLE_LIMIT} characters`);
  }
  const brief = normalizeBrief(record.brief);
  if (brief === undefined || brief !== record.brief) {
    throw new ValidationError("brief", `brief must be a trimmed brief of 1 to ${EPISODE_BRIEF_LIMIT} characters`);
  }
  return {
    recordType: "episode_target",
    targetId: uuid(record.targetId, "targetId"),
    time: utcTimestamp(record.time, "time"),
    taskId: bounded(record.taskId, "taskId"),
    episodeNumber: record.episodeNumber,
    episodeTitle: title,
    brief,
  };
}

// Normalizes an owner's brief: line endings become \n and outer whitespace is trimmed.
// Returns undefined when the brief is empty, too long, or holds a control character.
export function normalizeBrief(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const written = value.replace(/\r\n?/g, "\n").trim();
  if (written.length === 0 || written.length > EPISODE_BRIEF_LIMIT || BRIEF_CONTROL.test(written)) {
    return undefined;
  }
  return written;
}

function validateEpisodeBrief(record: Record<string, unknown>): EpisodeBriefRecord {
  requireKeys(record, BRIEF_KEYS, BRIEF_KEYS);
  const brief = normalizeBrief(record.text);
  if (brief === undefined || brief !== record.text) {
    throw new ValidationError("text", `text must be a trimmed brief of 1 to ${EPISODE_BRIEF_LIMIT} characters`);
  }
  return {
    recordType: "episode_brief",
    briefId: uuid(record.briefId, "briefId"),
    time: utcTimestamp(record.time, "time"),
    taskId: bounded(record.taskId, "taskId"),
    text: brief,
  };
}

function validateTaskEvent(record: Record<string, unknown>): TaskEvent {
  requireKeys(record, TASK_EVENT_KEYS, [
    "recordType",
    "eventId",
    "time",
    "taskId",
    "floor",
    "agent",
    "eventType",
    "status",
    "description",
    "approvalRequired",
  ]);
  const eventType = oneOf(record.eventType, EVENT_TYPES, "eventType");
  const status = oneOf(record.status, ["open", "waiting", "done", "failed"] as const, "status");
  if (EVENT_STATUS[eventType] !== status) {
    throw new ValidationError(
      "status",
      `status ${status} is not valid for eventType ${eventType}`,
    );
  }
  const approvalRequired = booleanValue(record.approvalRequired, "approvalRequired");
  const linked = LINKED.has(eventType);
  if (linked && approvalRequired !== true) {
    throw new ValidationError(
      "approvalRequired",
      `${eventType} requires approvalRequired true`,
    );
  }
  const gate = readGate(record, approvalRequired);
  const approvalRequestId = readRequestLink(record, linked);
  const event: TaskEvent = {
    recordType: "task_event",
    eventId: uuid(record.eventId, "eventId"),
    time: utcTimestamp(record.time, "time"),
    taskId: text(record.taskId, "taskId"),
    floor: text(record.floor, "floor"),
    agent: text(record.agent, "agent"),
    eventType,
    status,
    description: description(record.description),
    approvalRequired,
  };
  if (gate !== undefined) {
    event.gate = gate;
  }
  if (approvalRequestId !== undefined) {
    event.approvalRequestId = approvalRequestId;
  }
  return event;
}

function validateApprovalRequest(record: Record<string, unknown>): ApprovalRequest {
  requireKeys(record, REQUEST_KEYS, REQUEST_KEYS);
  const gate = oneOf(record.gate, APPROVAL_GATES, "gate");
  if (record.requestedBy !== "chief_orchestrator") {
    throw new ValidationError("requestedBy", "requestedBy must be chief_orchestrator");
  }
  if (record.status !== "pending") {
    throw new ValidationError("status", "approval request status must be pending");
  }
  return {
    recordType: "approval_request",
    requestId: uuid(record.requestId, "requestId"),
    time: utcTimestamp(record.time, "time"),
    taskId: text(record.taskId, "taskId"),
    gate,
    requestedBy: "chief_orchestrator",
    what: text(record.what, "what"),
    why: text(record.why, "why"),
    cost: cost(record.cost, gate),
    affected: text(record.affected, "affected"),
    undoPlan: text(record.undoPlan, "undoPlan"),
    exactAction: text(record.exactAction, "exactAction"),
    status: "pending",
  };
}

function validateApprovalResponse(record: Record<string, unknown>): ApprovalResponse {
  requireKeys(record, RESPONSE_KEYS, [
    "recordType",
    "responseId",
    "time",
    "requestId",
    "decision",
    "decidedBy",
  ]);
  if (record.decision !== "approved" && record.decision !== "rejected") {
    throw new ValidationError("decision", "decision must be approved or rejected");
  }
  if (record.decidedBy !== "owner") {
    throw new ValidationError("decidedBy", "decidedBy must be owner");
  }
  const response: ApprovalResponse = {
    recordType: "approval_response",
    responseId: uuid(record.responseId, "responseId"),
    time: utcTimestamp(record.time, "time"),
    requestId: uuid(record.requestId, "requestId"),
    decision: record.decision,
    decidedBy: "owner",
  };
  if (Object.hasOwn(record, "note")) {
    response.note = text(record.note, "note");
  }
  return response;
}

function validateChannel(record: Record<string, unknown>): ChannelRecord {
  requireKeys(record, CHANNEL_KEYS, CHANNEL_KEYS);
  return {
    recordType: "channel",
    channelId: channelId(record.channelId),
    time: utcTimestamp(record.time, "time"),
    name: bounded(record.name, "name"),
    audience: bounded(record.audience, "audience"),
    style: bounded(record.style, "style"),
    language: bounded(record.language, "language"),
    platform: bounded(record.platform, "platform"),
    budgetAmount: money(record.budgetAmount, "budgetAmount"),
    budgetCurrency: bounded(record.budgetCurrency, "budgetCurrency"),
    publishingRules: bounded(record.publishingRules, "publishingRules"),
  };
}

function validateVideo(record: Record<string, unknown>): VideoRecord {
  requireKeys(record, VIDEO_KEYS, VIDEO_KEYS);
  return {
    recordType: "video",
    videoId: uuid(record.videoId, "videoId"),
    time: utcTimestamp(record.time, "time"),
    taskId: bounded(record.taskId, "taskId"),
    channelId: channelId(record.channelId),
    description: description(record.description),
  };
}

function validateArtifact(record: Record<string, unknown>): ArtifactRecord {
  requireKeys(record, ARTIFACT_KEYS, [
    "recordType",
    "artifactId",
    "time",
    "taskId",
    "channelId",
    "stage",
    "agent",
    "title",
    "body",
    "paid",
  ]);
  const paid = booleanValue(record.paid, "paid");
  const artifact: ArtifactRecord = {
    recordType: "artifact",
    artifactId: uuid(record.artifactId, "artifactId"),
    time: utcTimestamp(record.time, "time"),
    taskId: bounded(record.taskId, "taskId"),
    channelId: channelId(record.channelId),
    stage: oneOf(record.stage, ARTIFACT_STAGES, "stage"),
    agent: bounded(record.agent, "agent"),
    title: bounded(record.title, "title"),
    body: bounded(record.body, "body"),
    paid,
  };
  if (paid) {
    if (!Object.hasOwn(record, "amount") || !Object.hasOwn(record, "currency")) {
      throw new ValidationError("amount", "a paid artifact requires amount and currency");
    }
    artifact.amount = money(record.amount, "amount");
    artifact.currency = bounded(record.currency, "currency");
    return artifact;
  }
  if (Object.hasOwn(record, "amount") || Object.hasOwn(record, "currency")) {
    throw new ValidationError("amount", "an unpaid artifact cannot carry an amount");
  }
  return artifact;
}

function validateLedger(record: Record<string, unknown>): LedgerRecord {
  if (record.kind === "external_spend") {
    requireKeys(record, LEDGER_SPEND_KEYS, LEDGER_SPEND_KEYS);
    return {
      recordType: "ledger",
      entryId: uuid(record.entryId, "entryId"),
      time: utcTimestamp(record.time, "time"),
      channelId: channelId(record.channelId),
      kind: "external_spend",
      provider: bounded(record.provider, "provider"),
      credits: decimal(record.credits, "credits"),
      jpyAmount: money(record.jpyAmount, "jpyAmount"),
      spentOn: calendarDate(record.spentOn),
      output: bounded(record.output, "output"),
      outcome: oneOf(record.outcome, ["success", "failed"] as const, "outcome"),
    };
  }
  if (record.kind === "character_reference") {
    requireKeys(record, LEDGER_REFERENCE_KEYS, LEDGER_REFERENCE_KEYS);
    return {
      recordType: "ledger",
      entryId: uuid(record.entryId, "entryId"),
      time: utcTimestamp(record.time, "time"),
      channelId: channelId(record.channelId),
      kind: "character_reference",
      name: bounded(record.name, "name"),
      providerJobId: bounded(record.providerJobId, "providerJobId"),
      model: bounded(record.model, "model"),
    };
  }
  if (record.kind === "character_voice") {
    requireKeys(record, LEDGER_VOICE_KEYS, LEDGER_VOICE_KEYS);
    return {
      recordType: "ledger",
      entryId: uuid(record.entryId, "entryId"),
      time: utcTimestamp(record.time, "time"),
      channelId: channelId(record.channelId),
      kind: "character_voice",
      name: bounded(record.name, "name"),
      voice: bounded(record.voice, "voice"),
    };
  }
  if (record.kind === "provider_constraint") {
    requireKeys(record, LEDGER_CONSTRAINT_KEYS, LEDGER_CONSTRAINT_KEYS);
    return {
      recordType: "ledger",
      entryId: uuid(record.entryId, "entryId"),
      time: utcTimestamp(record.time, "time"),
      channelId: channelId(record.channelId),
      kind: "provider_constraint",
      text: bounded(record.text, "text"),
    };
  }
  if (record.kind === "episode") {
    requireKeys(record, LEDGER_EPISODE_KEYS, LEDGER_EPISODE_KEYS);
    return {
      recordType: "ledger",
      entryId: uuid(record.entryId, "entryId"),
      time: utcTimestamp(record.time, "time"),
      channelId: channelId(record.channelId),
      kind: "episode",
      title: bounded(record.title, "title"),
      publication: oneOf(record.publication, ["published", "template"] as const, "publication"),
      duration: duration(record.duration),
      origin: bounded(record.origin, "origin"),
      taskId: bounded(record.taskId, "taskId"),
    };
  }
  throw new ValidationError("kind", "kind is missing or unknown");
}

function readGate(record: Record<string, unknown>, approvalRequired: boolean): ApprovalGate | undefined {
  const present = Object.hasOwn(record, "gate");
  if (approvalRequired && !present) {
    throw new ValidationError("gate", "gate is required when approvalRequired is true");
  }
  if (!approvalRequired && present) {
    throw new ValidationError("gate", "gate is forbidden when approvalRequired is false");
  }
  if (!present) {
    return undefined;
  }
  return oneOf(record.gate, APPROVAL_GATES, "gate");
}

function readRequestLink(record: Record<string, unknown>, linked: boolean): string | undefined {
  const present = Object.hasOwn(record, "approvalRequestId");
  if (linked && !present) {
    throw new ValidationError("approvalRequestId", "approvalRequestId is required for this eventType");
  }
  if (!linked && present) {
    throw new ValidationError("approvalRequestId", "approvalRequestId is forbidden for this eventType");
  }
  if (!present) {
    return undefined;
  }
  return uuid(record.approvalRequestId, "approvalRequestId");
}

function requireKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  required: readonly string[],
  prefix = "",
): void {
  const allowedSet = new Set(allowed);
  const fieldName = (key: string): string => (prefix === "" ? key : `${prefix}.${key}`);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      const field = fieldName(key);
      throw new ValidationError(field, `unknown field ${field}`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key)) {
      const field = fieldName(key);
      throw new ValidationError(field, `missing field ${field}`);
    }
  }
}

function plainObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(field, "expected an object");
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    throw new ValidationError(field, "expected a plain object");
  }
  return value as Record<string, unknown>;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new ValidationError(field, `${field} is missing or unknown`);
  }
  return value as T;
}

function booleanValue(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new ValidationError(field, `${field} must be a boolean`);
  }
  return value;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError(field, `${field} must be a non-empty string`);
  }
  return value;
}

function description(value: unknown): string {
  return bounded(value, "description");
}

function bounded(value: unknown, field: string): string {
  const written = text(value, field);
  if (written.length > 280 || written.includes("\u0000")) {
    throw new ValidationError(field, `${field} must be 1 to 280 characters`);
  }
  return written;
}

function channelId(value: unknown): string {
  const written = bounded(value, "channelId");
  if (!CHANNEL_ID_PATTERN.test(written) || UUID_PATTERN.test(written)) {
    throw new ValidationError("channelId", "channelId must be a lowercase slug");
  }
  return written;
}

function money(value: unknown, field: string): string {
  if (typeof value !== "string" || !MONEY_PATTERN.test(value)) {
    throw new ValidationError(field, `${field} must be a decimal string`);
  }
  return value;
}

function decimal(value: unknown, field: string): string {
  if (typeof value !== "string" || !DECIMAL_PATTERN.test(value)) {
    throw new ValidationError(field, `${field} must be a decimal string`);
  }
  return value;
}

function calendarDate(value: unknown): string {
  const written = bounded(value, "spentOn");
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(written);
  if (match === null) {
    throw new ValidationError("spentOn", "spentOn must be a YYYY-MM-DD date");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new ValidationError("spentOn", "spentOn must be a YYYY-MM-DD date");
  }
  return written;
}

function duration(value: unknown): string {
  const written = bounded(value, "duration");
  if (written === "none" || DECIMAL_PATTERN.test(written)) {
    return written;
  }
  throw new ValidationError("duration", "duration must be a decimal string or none");
}

function uuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new ValidationError(field, `${field} must be a UUID`);
  }
  return value;
}

function utcTimestamp(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new ValidationError(field, `${field} must be an ISO-8601 UTC timestamp`);
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed) || new Date(parsed).toISOString() !== value) {
    throw new ValidationError(field, `${field} must be an ISO-8601 UTC timestamp`);
  }
  return value;
}

function cost(value: unknown, gate: ApprovalGate): ApprovalCost | null {
  if (value === null) {
    if (gate === "spend") {
      throw new ValidationError("cost", "spend requires a cost amount and currency");
    }
    return null;
  }
  const record = plainObject(value, "cost");
  requireKeys(record, ["amount", "currency"], ["amount", "currency"], "cost");
  if (typeof record.amount !== "string" || !DECIMAL_PATTERN.test(record.amount)) {
    throw new ValidationError("cost.amount", "cost.amount must be a decimal string");
  }
  return {
    amount: record.amount,
    currency: text(record.currency, "cost.currency"),
  };
}
