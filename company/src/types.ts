export const APPROVAL_GATES = [
  "publish",
  "spend",
  "delete",
  "external_contact",
  "production_change",
] as const;

export type ApprovalGate = (typeof APPROVAL_GATES)[number];

export const EVENT_TYPES = [
  "task_received",
  "assigned",
  "started",
  "handoff",
  "result_returned",
  "waiting_for_approval",
  "approved",
  "rejected",
  "completed",
  "failed",
] as const;

export type TaskEventType = (typeof EVENT_TYPES)[number];

export const TASK_STATUSES = ["open", "waiting", "done", "failed"] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const EVENT_STATUS = {
  task_received: "open",
  assigned: "open",
  started: "open",
  handoff: "open",
  result_returned: "open",
  waiting_for_approval: "waiting",
  approved: "done",
  rejected: "failed",
  completed: "done",
  failed: "failed",
} as const satisfies Record<TaskEventType, TaskStatus>;

export const LINKED_EVENT_TYPES = [
  "waiting_for_approval",
  "approved",
  "rejected",
] as const;

export type LinkedEventType = (typeof LINKED_EVENT_TYPES)[number];

export type ApprovalCost = {
  amount: string;
  currency: string;
};

export type TaskEvent = {
  recordType: "task_event";
  eventId: string;
  time: string;
  taskId: string;
  floor: string;
  agent: string;
  eventType: TaskEventType;
  status: TaskStatus;
  description: string;
  approvalRequired: boolean;
  gate?: ApprovalGate;
  approvalRequestId?: string;
};

export type ApprovalRequest = {
  recordType: "approval_request";
  requestId: string;
  time: string;
  taskId: string;
  gate: ApprovalGate;
  requestedBy: "chief_orchestrator";
  what: string;
  why: string;
  cost: ApprovalCost | null;
  affected: string;
  undoPlan: string;
  exactAction: string;
  status: "pending";
};

export type ApprovalResponse = {
  recordType: "approval_response";
  responseId: string;
  time: string;
  requestId: string;
  decision: "approved" | "rejected";
  decidedBy: "owner";
  note?: string;
};

export const ARTIFACT_STAGES = [
  "story_hook",
  "script",
  "storyboard",
  "character_reference",
  "generation_prompts",
  "audio_plan",
  "edit_timeline",
  "continuity_review",
  "cost_estimate",
  "revision",
  "mock_image",
  "mock_voice",
  "manual_publish",
] as const;

export type ArtifactStage = (typeof ARTIFACT_STAGES)[number];

export type ChannelRecord = {
  recordType: "channel";
  channelId: string;
  time: string;
  name: string;
  audience: string;
  style: string;
  language: string;
  platform: string;
  budgetAmount: string;
  budgetCurrency: string;
  publishingRules: string;
};

export type VideoRecord = {
  recordType: "video";
  videoId: string;
  time: string;
  taskId: string;
  channelId: string;
  description: string;
};

export type ArtifactRecord = {
  recordType: "artifact";
  artifactId: string;
  time: string;
  taskId: string;
  channelId: string;
  stage: ArtifactStage;
  agent: string;
  title: string;
  body: string;
  paid: boolean;
  amount?: string;
  currency?: string;
};

export const LEDGER_KINDS = [
  "external_spend",
  "character_reference",
  "character_voice",
  "provider_constraint",
  "episode",
] as const;

export type LedgerKind = (typeof LEDGER_KINDS)[number];

type LedgerBase = {
  recordType: "ledger";
  entryId: string;
  time: string;
  channelId: string;
};

export type ExternalSpendEntry = LedgerBase & {
  kind: "external_spend";
  provider: string;
  credits: string;
  jpyAmount: string;
  spentOn: string;
  output: string;
  outcome: "success" | "failed";
};

export type CharacterReferenceEntry = LedgerBase & {
  kind: "character_reference";
  name: string;
  providerJobId: string;
  model: string;
};

export type CharacterVoiceEntry = LedgerBase & {
  kind: "character_voice";
  name: string;
  voice: string;
};

export type ProviderConstraintEntry = LedgerBase & {
  kind: "provider_constraint";
  text: string;
};

export type EpisodeEntry = LedgerBase & {
  kind: "episode";
  title: string;
  publication: "published" | "template";
  duration: string;
  origin: string;
  taskId: string;
};

export type LedgerRecord =
  | ExternalSpendEntry
  | CharacterReferenceEntry
  | CharacterVoiceEntry
  | ProviderConstraintEntry
  | EpisodeEntry;

// The owner's episode brief: the only true facts the text roles may use. The latest brief for a task is
// part of the text-run package, so saving a changed brief invalidates any earlier text-run approval.
export const EPISODE_BRIEF_LIMIT = 1500;

export type EpisodeBriefRecord = {
  recordType: "episode_brief";
  briefId: string;
  time: string;
  taskId: string;
  text: string;
};

// The owner's episode target: which episode a text run is for, and the brief that holds its only true
// facts. Number, title, and brief are stored together as one record. The latest target for a task is part
// of the text-run package, so changing any of them invalidates an earlier text-run approval.
// (EpisodeBriefRecord above is the older brief-only record. It stays readable in old logs and is not used.)
export const EPISODE_TITLE_LIMIT = 80;
export const EPISODE_NUMBER_MAX = 999;

export type EpisodeTargetRecord = {
  recordType: "episode_target";
  targetId: string;
  time: string;
  taskId: string;
  episodeNumber: number;
  episodeTitle: string;
  brief: string;
};

// The owner's series bible for a channel: the locked look and characters, given to every text role as
// fixed facts. The latest bible for a channel is used.
export const SERIES_BIBLE_LIMIT = 1200;

export type SeriesBibleRecord = {
  recordType: "series_bible";
  bibleId: string;
  time: string;
  channelId: string;
  text: string;
};

// An owner-approved text ceiling for one episode, tied to that episode's target. Every other episode keeps
// the standard 0.12 USD. The ceiling may only be raised within these bounds.
export const EPISODE_CEILING_MIN = "0.12";
export const EPISODE_CEILING_MAX = "1.00";

export type EpisodeCeilingRecord = {
  recordType: "episode_ceiling";
  overrideId: string;
  time: string;
  taskId: string;
  targetId: string;
  ceiling: string;
  currency: "USD";
  decidedBy: "owner";
};

export type LogRecord =
  | EpisodeCeilingRecord
  | SeriesBibleRecord
  | TaskEvent
  | ApprovalRequest
  | ApprovalResponse
  | ChannelRecord
  | VideoRecord
  | ArtifactRecord
  | LedgerRecord
  | EpisodeBriefRecord
  | EpisodeTargetRecord;
