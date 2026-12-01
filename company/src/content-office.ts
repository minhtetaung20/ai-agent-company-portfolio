import { runDryRun, dryRunAdapter } from "./adapter.ts";
import { manualSpendCents } from "./ledger.ts";
import { platformTransport } from "./anthropic-text.ts";
import { assignSpecialist, returnResult, startStep } from "./manager.ts";
import { appendFailed } from "./tasks.ts";
import { acceptGoal, projectDecision, requestGate } from "./orchestrator.ts";
import {
  content_studio,
  content_studio_manager,
  chief_orchestrator,
  continuity_qa_reviewer,
  cost_controller,
  headquarters,
  script_writer,
  story_strategist,
  storyboard_director,
  video_editor,
  visual_prompt_designer,
  voice_audio_producer,
} from "./roles.ts";
import { append, logIdentity, readAll } from "./store.ts";
import {
  EPISODE_TEXT_CEILING,
  liveKey,
  moneyFromMicros,
  outputBodies,
  parseCents,
  parseMicros,
  quoteTextRun,
  runTextRoles,
  TEXT_COST_CURRENCY,
  textRunNeedsTarget,
  usageBody,
  type EpisodeTarget,
  type SeriesBible,
  type TextRunApproval,
  type TextRunQuote,
} from "./text-run.ts";
import type {
  ApprovalRequest,
  ApprovalResponse,
  ArtifactRecord,
  ChannelRecord,
  EpisodeCeilingRecord,
  EpisodeTargetRecord,
  LogRecord,
  SeriesBibleRecord,
  TaskEvent,
  VideoRecord,
} from "./types.ts";
import { normalizeBible, normalizeBrief, normalizeEpisodeNumber, normalizeTitle, validateRecord } from "./validate.ts";

export class ContentOfficeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContentOfficeError";
  }
}

export type ProductionClock = {
  id: () => string;
  time: string;
};

export type ChannelInput = {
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

export type VideoInput = {
  taskId: string;
  channelId: string;
  description: string;
  clock: ProductionClock;
};

export const CAPY_CHANNEL = {
  channelId: "capy",
  name: "Capy",
  audience: "International viewers of a fictional capybara life story",
  style: "Polished cartoon that should not look obviously generated",
  language: "English",
  platform: "TikTok, YouTube, and Instagram",
  budgetAmount: "4000",
  budgetCurrency: "JPY",
  publishingRules: "The owner publishes manually. Never publish automatically.",
} as const;

type PaidKind = "image" | "voice";
export type RetryKind = PaidKind | "publish";

type Proposal = {
  kind: RetryKind;
  agent: string;
  gate: "spend" | "publish";
  exactAction: string;
  provider: string;
  model: string;
  amount: string | null;
  expected: string;
  alternatives: string;
};

const IMAGE: Proposal = {
  kind: "image",
  agent: visual_prompt_designer,
  gate: "spend",
  exactAction: "Generate one mock still for this video. No provider is called.",
  provider: "mock-image",
  model: "mock-image-1",
  amount: "1.00",
  expected: "one still of the character",
  alternatives: "use the storyboard text and skip the still",
};

const VOICE: Proposal = {
  kind: "voice",
  agent: voice_audio_producer,
  gate: "spend",
  exactAction: "Generate one mock voice track for this video. No provider is called.",
  provider: "mock-voice",
  model: "mock-voice-1",
  amount: "1.00",
  expected: "one voice track",
  alternatives: "use captions without a generated voice",
};

const PUBLISH: Proposal = {
  kind: "publish",
  agent: content_studio_manager,
  gate: "publish",
  exactAction: "Hold this video for the owner to publish manually.",
  provider: "none",
  model: "none",
  amount: null,
  expected: "a manual publish packet",
  alternatives: "leave the video unpublished",
};

const PROPOSALS = [IMAGE, VOICE, PUBLISH] as const;

const TEXT_STEPS: readonly { agent: string; stage: ArtifactRecord["stage"]; title: string }[] = [
  { agent: story_strategist, stage: "story_hook", title: "Story and hook" },
  { agent: script_writer, stage: "script", title: "Script" },
  { agent: storyboard_director, stage: "storyboard", title: "Storyboard and shot list" },
  { agent: visual_prompt_designer, stage: "character_reference", title: "Character and style reference" },
  { agent: visual_prompt_designer, stage: "generation_prompts", title: "Image and video prompts" },
  { agent: voice_audio_producer, stage: "audio_plan", title: "Voiceover and audio plan" },
  { agent: video_editor, stage: "edit_timeline", title: "Edit timeline and captions" },
  { agent: continuity_qa_reviewer, stage: "continuity_review", title: "Quality and continuity review" },
  { agent: cost_controller, stage: "cost_estimate", title: "Cost estimate" },
];

export function registerChannel(filePath: string, input: ChannelInput): void {
  const validated = validateRecord({ recordType: "channel", ...input });
  if (validated.recordType !== "channel") {
    throw new ContentOfficeError("channel was not valid");
  }
  const records = readAll(filePath);
  if (records.some((record) => record.recordType === "channel" && record.channelId === validated.channelId)) {
    throw new ContentOfficeError("channel already exists");
  }
  append(validated, filePath);
}

export function submitVideo(filePath: string, input: VideoInput): void {
  const records = readAll(filePath);
  const channel = channelById(records, input.channelId);
  if (channel === undefined) {
    throw new ContentOfficeError("channel was not found");
  }
  if (records.some((record) => ownsTask(record) && record.taskId === input.taskId)) {
    throw new ContentOfficeError("task already exists");
  }
  const received = input.clock.id();
  const assigned = input.clock.id();
  acceptGoal(filePath, {
    taskId: input.taskId,
    received: { eventId: received, time: input.clock.time, description: input.description },
    assigned: { eventId: assigned, time: input.clock.time, description: input.description },
  });
  requireWritten(filePath, received);
  const videoId = input.clock.id();
  append(validateRecord({
    recordType: "video",
    videoId,
    time: input.clock.time,
    taskId: input.taskId,
    channelId: channel.channelId,
    description: input.description,
  }), filePath);
  for (const step of TEXT_STEPS) {
    const body = step.stage === "cost_estimate"
      ? fit(`Cost estimate before paid work: mock-image 1.00 ${channel.budgetCurrency}; mock-voice 1.00 ${channel.budgetCurrency}. Nothing is spent before approval.`)
      : fit(`${step.title}: ${input.description}`);
    writeDraft(filePath, {
      clock: input.clock,
      taskId: input.taskId,
      channelId: channel.channelId,
      agent: step.agent,
      stage: step.stage,
      title: step.title,
      body,
    });
  }
  openNext(filePath, input.taskId, input.clock);
}

export function settleProductionDecision(
  filePath: string,
  input: { requestId: string; time: string; id: () => string },
): void {
  const records = readAll(filePath);
  const request = requestById(records, input.requestId);
  if (request === undefined || proposalFor(request.exactAction) === undefined) {
    return;
  }
  if (projected(records, request.requestId)) {
    return;
  }
  const response = responseFor(records, request.requestId);
  const video = videoFor(records, request.taskId);
  if (response === undefined || video === undefined) {
    return;
  }
  const proposal = proposalFor(request.exactAction);
  if (proposal === undefined) {
    return;
  }
  const clock: ProductionClock = { time: input.time, id: input.id };
  const approved = response.decision === "approved";
  projectDecision(filePath, {
    requestId: request.requestId,
    gate: request.gate,
    exactAction: request.exactAction,
    eventId: clock.id(),
    time: clock.time,
    taskId: request.taskId,
    floor: content_studio,
    agent: proposal.agent,
    description: fit(approved ? `Owner approved ${proposal.kind}.` : `Owner rejected ${proposal.kind}.`),
  });
  if (proposal.gate === "spend" && approved && attemptOpen(taskEvents(readAll(filePath), request.taskId), proposal.agent)) {
    const description = fit(`Mock ${proposal.kind} recorded. No provider was called.`);
    const result = runDryRun(filePath, dryRunAdapter(proposal.gate, proposal.exactAction), {
      eventId: clock.id(),
      time: clock.time,
      taskId: request.taskId,
      requestId: request.requestId,
      specialist: proposal.agent,
      description,
    });
    if (result !== undefined && proposal.amount !== null) {
      const channel = channelById(readAll(filePath), video.channelId);
      writeArtifact(filePath, {
        artifactId: clock.id(),
        time: clock.time,
        taskId: request.taskId,
        channelId: video.channelId,
        stage: proposal.kind === "image" ? "mock_image" : "mock_voice",
        agent: proposal.agent,
        title: `Mock ${proposal.kind}`,
        body: description,
        paid: true,
        amount: proposal.amount,
        currency: request.cost?.currency ?? channel?.budgetCurrency ?? "JPY",
      });
    }
  } else if (proposal.gate === "publish" && approved) {
    writeArtifact(filePath, {
      artifactId: clock.id(),
      time: clock.time,
      taskId: request.taskId,
      channelId: video.channelId,
      stage: "manual_publish",
      agent: content_studio_manager,
      title: "Manual publish packet",
      body: "Publishing stays manual. No platform was contacted.",
      paid: false,
    });
  } else {
    writeArtifact(filePath, {
      artifactId: clock.id(),
      time: clock.time,
      taskId: request.taskId,
      channelId: video.channelId,
      stage: "revision",
      agent: proposal.agent,
      title: "Revision",
      body: "Revise this step without a new paid attempt.",
      paid: false,
    });
  }
  openNext(filePath, request.taskId, clock);
}

export function requestAnotherPaidAttempt(
  filePath: string,
  input: { taskId: string; kind: RetryKind; time: string; id: () => string },
): void {
  const records = readAll(filePath);
  if (!retryChoices(records).some((choice) => choice.taskId === input.taskId && choice.kind === input.kind)) {
    throw new ContentOfficeError("this paid attempt was not requested");
  }
  const proposal = PROPOSALS.find((item) => item.kind === input.kind);
  const video = videoFor(records, input.taskId);
  if (proposal === undefined || video === undefined) {
    throw new ContentOfficeError("this paid attempt was not requested");
  }
  appendProposal(filePath, video, proposal, { time: input.time, id: input.id });
}

export function retryChoices(records: readonly LogRecord[]): { taskId: string; kind: RetryKind }[] {
  const choices: { taskId: string; kind: RetryKind }[] = [];
  for (const video of records) {
    if (video.recordType !== "video" || unanswered(records, video.taskId)) {
      continue;
    }
    const channel = channelById(records, video.channelId);
    if (channel === undefined) {
      continue;
    }
    for (const proposal of PROPOSALS) {
      const requests = records.filter(
        (record): record is ApprovalRequest =>
          record.recordType === "approval_request" &&
          record.taskId === video.taskId &&
          record.exactAction === proposal.exactAction,
      );
      const latest = requests[requests.length - 1];
      if (latest === undefined) {
        continue;
      }
      const response = responseFor(records, latest.requestId);
      if (response?.decision !== "rejected") {
        continue;
      }
      if (proposal.amount !== null && remainingCents(records, channel) < cents(proposal.amount)) {
        continue;
      }
      choices.push({ taskId: video.taskId, kind: proposal.kind });
    }
  }
  return choices;
}

function writeDraft(
  filePath: string,
  input: {
    clock: ProductionClock;
    taskId: string;
    channelId: string;
    agent: string;
    stage: ArtifactRecord["stage"];
    title: string;
    body: string;
  },
): void {
  const assigned = input.clock.id();
  assignSpecialist(filePath, {
    eventId: assigned,
    time: input.clock.time,
    taskId: input.taskId,
    specialist: input.agent,
    description: input.title,
  });
  requireWritten(filePath, assigned);
  const started = input.clock.id();
  startStep(filePath, {
    eventId: started,
    time: input.clock.time,
    taskId: input.taskId,
    specialist: input.agent,
    description: input.title,
  });
  requireWritten(filePath, started);
  writeArtifact(filePath, {
    artifactId: input.clock.id(),
    time: input.clock.time,
    taskId: input.taskId,
    channelId: input.channelId,
    stage: input.stage,
    agent: input.agent,
    title: input.title,
    body: input.body,
    paid: false,
  });
  const returned = input.clock.id();
  returnResult(filePath, {
    eventId: returned,
    time: input.clock.time,
    taskId: input.taskId,
    specialist: input.agent,
    description: input.title,
  });
  requireWritten(filePath, returned);
}

function openNext(filePath: string, taskId: string, clock: ProductionClock): void {
  const records = readAll(filePath);
  if (unanswered(records, taskId)) {
    return;
  }
  const video = videoFor(records, taskId);
  if (video === undefined) {
    return;
  }
  const channel = channelById(records, video.channelId);
  if (channel === undefined) {
    return;
  }
  for (const proposal of [IMAGE, VOICE]) {
    if (existsAction(records, taskId, proposal.exactAction)) {
      continue;
    }
    if (proposal.amount !== null && remainingCents(records, channel) < cents(proposal.amount)) {
      continue;
    }
    appendProposal(filePath, video, proposal, clock);
    return;
  }
  if (!existsAction(readAll(filePath), taskId, PUBLISH.exactAction)) {
    appendProposal(filePath, video, PUBLISH, clock);
  }
}

function appendProposal(filePath: string, video: VideoRecord, proposal: Proposal, clock: ProductionClock): void {
  const channel = channelById(readAll(filePath), video.channelId);
  if (channel === undefined) {
    throw new ContentOfficeError("channel was not found");
  }
  ensureStarted(filePath, video.taskId, proposal.agent, proposal.expected, clock);
  const requestId = clock.id();
  const waitingId = clock.id();
  requestGate(filePath, {
    requestId,
    time: clock.time,
    taskId: video.taskId,
    gate: proposal.gate,
    exactAction: proposal.exactAction,
    what: fit(proposal.provider === "none"
      ? "Publishing stays manual. No platform is contacted."
      : `provider ${proposal.provider}; model ${proposal.model}; expected ${proposal.expected}`),
    why: fit(`alternatives: ${proposal.alternatives}`),
    affected: fit(`agent ${proposal.agent}; channel ${channel.channelId}`),
    undoPlan: proposal.gate === "spend"
      ? "No provider is called. Rejecting spends nothing."
      : "Leave the video unpublished.",
    cost: proposal.amount === null ? null : { amount: proposal.amount, currency: channel.budgetCurrency },
    waiting: {
      eventId: waitingId,
      time: clock.time,
      description: fit(`Waiting for the owner to approve ${proposal.kind}.`),
    },
  });
  requireWritten(filePath, requestId);
}

function ensureStarted(filePath: string, taskId: string, agent: string, description: string, clock: ProductionClock): void {
  const events = taskEvents(readAll(filePath), taskId);
  if (!events.some((event) => event.eventType === "assigned" && event.agent === agent && event.floor === content_studio)) {
    const assigned = clock.id();
    assignSpecialist(filePath, {
      eventId: assigned,
      time: clock.time,
      taskId,
      specialist: agent,
      description: fit(description),
    });
    requireWritten(filePath, assigned);
  }
  if (!attemptOpen(taskEvents(readAll(filePath), taskId), agent)) {
    const started = clock.id();
    startStep(filePath, {
      eventId: started,
      time: clock.time,
      taskId,
      specialist: agent,
      description: fit(description),
    });
    requireWritten(filePath, started);
  }
}

function writeArtifact(filePath: string, input: {
  artifactId: string;
  time: string;
  taskId: string;
  channelId: string;
  stage: ArtifactRecord["stage"];
  agent: string;
  title: string;
  body: string;
  paid: boolean;
  amount?: string;
  currency?: string;
}): void {
  const record: Record<string, unknown> = {
    recordType: "artifact",
    artifactId: input.artifactId,
    time: input.time,
    taskId: input.taskId,
    channelId: input.channelId,
    stage: input.stage,
    agent: input.agent,
    title: fit(input.title),
    body: fit(input.body),
    paid: input.paid,
  };
  if (input.paid) {
    record.amount = input.amount;
    record.currency = input.currency;
  }
  append(validateRecord(record), filePath);
}

function requireWritten(filePath: string, id: string): void {
  const key = id.toLowerCase();
  if (!readAll(filePath).some((record) => logIdentity(record).toLowerCase() === key)) {
    throw new ContentOfficeError("the content step was not recorded");
  }
}

function proposalFor(exactAction: string): Proposal | undefined {
  return PROPOSALS.find((proposal) => proposal.exactAction === exactAction);
}

function channelById(records: readonly LogRecord[], channelId: string): ChannelRecord | undefined {
  return records.find((record): record is ChannelRecord => record.recordType === "channel" && record.channelId === channelId);
}

function videoFor(records: readonly LogRecord[], taskId: string): VideoRecord | undefined {
  return records.find((record): record is VideoRecord => record.recordType === "video" && record.taskId === taskId);
}

function requestById(records: readonly LogRecord[], requestId: string): ApprovalRequest | undefined {
  const key = requestId.toLowerCase();
  return records.find((record): record is ApprovalRequest => record.recordType === "approval_request" && record.requestId.toLowerCase() === key);
}

function responseFor(records: readonly LogRecord[], requestId: string): ApprovalResponse | undefined {
  const key = requestId.toLowerCase();
  return records.find((record): record is ApprovalResponse => record.recordType === "approval_response" && record.requestId.toLowerCase() === key);
}

function projected(records: readonly LogRecord[], requestId: string): boolean {
  const key = requestId.toLowerCase();
  return records.some(
    (record) =>
      record.recordType === "task_event" &&
      (record.eventType === "approved" || record.eventType === "rejected") &&
      record.approvalRequestId?.toLowerCase() === key,
  );
}

function existsAction(records: readonly LogRecord[], taskId: string, exactAction: string): boolean {
  return records.some(
    (record) => record.recordType === "approval_request" && record.taskId === taskId && record.exactAction === exactAction,
  );
}

function unanswered(records: readonly LogRecord[], taskId: string): boolean {
  return records.some(
    (record) =>
      record.recordType === "approval_request" &&
      record.taskId === taskId &&
      responseFor(records, record.requestId) === undefined,
  );
}

function ownsTask(record: LogRecord): record is TaskEvent | ApprovalRequest | VideoRecord | ArtifactRecord {
  return record.recordType === "task_event" || record.recordType === "approval_request" || record.recordType === "video" || record.recordType === "artifact";
}

function taskEvents(records: readonly LogRecord[], taskId: string): TaskEvent[] {
  return records.filter((record): record is TaskEvent => record.recordType === "task_event" && record.taskId === taskId);
}

function attemptOpen(events: readonly TaskEvent[], agent: string): boolean {
  let open = false;
  for (const event of events) {
    if (event.agent !== agent) {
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

export function channelRemainingCents(records: readonly LogRecord[], channelId: string): bigint | undefined {
  const channel = channelById(records, channelId);
  if (channel === undefined) {
    return undefined;
  }
  return remainingCents(records, channel);
}

export function openTextRun(
  filePath: string,
  input: { taskId: string; clock: ProductionClock; env: Readonly<Record<string, string | undefined>> },
): { requestId: string; quote: TextRunQuote } {
  const records = readAll(filePath);
  const video = videoFor(records, input.taskId);
  const quote = currentTextQuote(records, input.env, input.taskId);
  if (video === undefined || quote === undefined) {
    throw new ContentOfficeError("the text run was not recorded");
  }
  if (textRunNeedsTarget(quote)) {
    throw new ContentOfficeError("the episode target is missing");
  }
  if (!quote.fits || quote.remaining.length === 0) {
    throw new ContentOfficeError("the remaining roles do not fit in the episode's text ceiling");
  }
  if (quote.exactAction.length > 280) {
    throw new ContentOfficeError("the text run was not recorded");
  }
  ensureStarted(filePath, video.taskId, cost_controller, "One complete text run.", input.clock);
  const requestId = input.clock.id();
  const waitingId = input.clock.id();
  requestGate(filePath, {
    requestId,
    time: input.clock.time,
    taskId: video.taskId,
    gate: "spend",
    exactAction: quote.exactAction,
    what: fit(`One text run. ${quote.mode} ${quote.provider} ${quote.model}. Charge ${quote.charged} ${quote.currency}.`),
    why: fit("One approval covers all eight roles. A changed model, token limit, price, or package invalidates it."),
    affected: fit(`task ${video.taskId}; channel ${video.channelId}`),
    undoPlan: "No automatic retry. Rejecting spends nothing.",
    cost: { amount: quote.charged, currency: quote.currency },
    waiting: {
      eventId: waitingId,
      time: input.clock.time,
      description: fit("Waiting for one text-run decision."),
    },
  });
  requireWritten(filePath, requestId);
  return { requestId, quote };
}

export async function finishTextRun(
  filePath: string,
  input: {
    requestId: string;
    clock: ProductionClock;
    env: Readonly<Record<string, string | undefined>>;
    transport?: Parameters<typeof runTextRoles>[0]["transport"];
  },
): Promise<"complete" | "partial" | "rejected" | "blocked" | "truncated"> {
  const records = readAll(filePath);
  const request = requestById(records, input.requestId);
  const response = request === undefined ? undefined : responseFor(records, request.requestId);
  const video = request === undefined ? undefined : videoFor(records, request.taskId);
  if (request === undefined || response === undefined || video === undefined || request.gate !== "spend") {
    throw new ContentOfficeError("the text run was not recorded");
  }
  if (projected(records, request.requestId)) {
    return "blocked";
  }
  const quote = currentTextQuote(records, input.env, video.taskId);
  if (quote === undefined) {
    throw new ContentOfficeError("the text run was not recorded");
  }
  projectDecision(filePath, {
    requestId: request.requestId,
    gate: request.gate,
    exactAction: request.exactAction,
    eventId: input.clock.id(),
    time: input.clock.time,
    taskId: video.taskId,
    floor: headquarters,
    agent: chief_orchestrator,
    description: fit(response.decision === "approved" ? "Owner approved one text run." : "Owner rejected one text run."),
  });
  if (response.decision !== "approved") {
    writeArtifact(filePath, {
      artifactId: input.clock.id(),
      time: input.clock.time,
      taskId: video.taskId,
      channelId: video.channelId,
      stage: "revision",
      agent: cost_controller,
      title: "Text run rejected",
      body: "Revision. The text run was rejected. No provider was called.",
      paid: false,
    });
    return "rejected";
  }
  // The owner moved to another episode (a different chapter number) after approving: the approval is
  // for an episode that is no longer the current target, so nothing is called.
  if (latestTarget(records)?.taskId !== video.taskId) {
    return "blocked";
  }
  const approval: TextRunApproval = {
    requestId: request.requestId,
    provider: quote.provider,
    model: quote.model,
    maxInputTokens: quote.maxInputTokens,
    maxOutputTokens: quote.maxOutputTokens,
    ceiling: quote.ceiling,
    charged: quote.charged,
    currency: quote.currency,
    packageId: quote.packageId,
    exactAction: request.exactAction,
  };
  const result = await runTextRoles({
    quote,
    approval,
    remainingMicros: textRemainingMicros(records, video.taskId),
    usedRequestIds: usedTextRequests(records, video.taskId, request.requestId),
    apiKey: liveKey(input.env),
    transport: input.transport ?? (quote.mode === "live" ? platformTransport() : undefined),
    onRole: () => undefined,
  });
  if (result.status === "blocked") {
    return "blocked";
  }
  const truncated = result.reason === "failed: truncated";
  const remainingBefore = textRemainingMicros(records, video.taskId);
  let reserved = 0n;
  for (const role of result.produced) {
    reserved += role.reservedMicros;
    const fingerprint = quote.roleFingerprints[role.agent] ?? "unknown";
    for (const body of outputBodies(role, fingerprint, quote.mode)) {
      writeArtifact(filePath, {
        artifactId: input.clock.id(),
        time: input.clock.time,
        taskId: video.taskId,
        channelId: video.channelId,
        stage: role.stage,
        agent: role.agent,
        title: role.title,
        body,
        paid: false,
      });
    }
    // Each live role's real tokens, as the API reported them.
    if (quote.mode === "live") {
      writeArtifact(filePath, {
        artifactId: input.clock.id(),
        time: input.clock.time,
        taskId: video.taskId,
        channelId: video.channelId,
        stage: role.stage,
        agent: role.agent,
        title: "Token usage",
        body: usageBody({ fingerprint, agent: role.agent, inputTokens: role.inputTokens, outputTokens: role.outputTokens, outcome: "kept" }),
        paid: false,
      });
    }
  }
  // A billed reply that was not kept still gets its token line.
  if (quote.mode === "live" && result.billedReply !== undefined) {
    const reply = result.billedReply;
    writeArtifact(filePath, {
      artifactId: input.clock.id(),
      time: input.clock.time,
      taskId: video.taskId,
      channelId: video.channelId,
      stage: reply.stage,
      agent: reply.agent,
      title: "Token usage",
      body: usageBody({
        fingerprint: quote.roleFingerprints[reply.agent] ?? "unknown",
        agent: reply.agent,
        inputTokens: reply.inputTokens,
        outputTokens: reply.outputTokens,
        outcome: `billed, not kept (${reply.reason})`,
      }),
      paid: false,
    });
  }
  // A reply that arrived but was not kept (truncated, refused, malformed) was still billed.
  const billed = result.billedMicros ?? 0n;
  reserved += billed;
  if (result.overBudget === true) {
    reserved = remainingBefore;
  }
  if (reserved > 0n) {
    const unkept = billed > 0n && result.overBudget !== true
      ? ` Includes ${moneyFromMicros(billed)} ${TEXT_COST_CURRENCY} for a billed reply that was not kept.`
      : "";
    writeArtifact(filePath, {
      artifactId: input.clock.id(),
      time: input.clock.time,
      taskId: video.taskId,
      channelId: video.channelId,
      stage: "cost_estimate",
      agent: cost_controller,
      title: "Text run charge",
      body: `Text charge. package ${quote.packageId}. Reserved text cost ${moneyFromMicros(reserved)} ${TEXT_COST_CURRENCY}.${unkept}`,
      paid: true,
      amount: moneyFromMicros(reserved),
      currency: TEXT_COST_CURRENCY,
    });
  }
  if (truncated) {
    appendFailed(filePath, {
      eventId: input.clock.id(),
      time: input.clock.time,
      taskId: video.taskId,
      floor: content_studio,
      agent: cost_controller,
      description: "failed: truncated",
    });
    return "truncated";
  }
  return result.status === "complete" ? "complete" : "partial";
}

// The quote for the task as the log stands now: the latest episode target saved for that task, the roles
// already written for it with unchanged settings (reused, not run again), and the episode's remaining room.
export function currentTextQuote(
  records: readonly LogRecord[],
  env: Readonly<Record<string, string | undefined>>,
  taskId: string,
): TextRunQuote | undefined {
  const video = videoFor(records, taskId);
  if (video === undefined) {
    return undefined;
  }
  return quoteTextRun({
    env,
    taskId: video.taskId,
    story: video.description,
    target: latestTargetFor(records, video.taskId),
    bible: latestBible(records, video.channelId),
    outputs: textBodies(records, video.taskId),
    roomMicros: textRemainingMicros(records, video.taskId),
  });
}

// The latest series bible saved for a channel, or null when none is saved.
export function latestBible(records: readonly LogRecord[], channelId: string): SeriesBible | null {
  let latest: SeriesBibleRecord | undefined;
  for (const record of records) {
    if (record.recordType === "series_bible" && record.channelId === channelId) {
      latest = record;
    }
  }
  return latest === undefined ? null : { bibleId: latest.bibleId, text: latest.text };
}

// Saves the owner's series bible for a channel. Saving the same text again appends nothing. A changed
// bible gives the roles that depend on it a new fingerprint, so they run again.
export function recordSeriesBible(
  filePath: string,
  input: { bibleId: string; time: string; channelId: string; text: unknown },
): SeriesBible {
  const text = normalizeBible(input.text);
  if (text === undefined) {
    throw new ContentOfficeError("the series bible was not recorded");
  }
  const records = readAll(filePath);
  if (channelById(records, input.channelId) === undefined) {
    throw new ContentOfficeError("channel was not found");
  }
  const current = latestBible(records, input.channelId);
  if (current !== null && current.text === text) {
    return current;
  }
  append(validateRecord({ recordType: "series_bible", bibleId: input.bibleId, time: input.time, channelId: input.channelId, text }), filePath);
  requireWritten(filePath, input.bibleId);
  return { bibleId: input.bibleId, text };
}

function targetFrom(record: EpisodeTargetRecord): EpisodeTarget {
  return {
    targetId: record.targetId,
    episodeNumber: record.episodeNumber,
    episodeTitle: record.episodeTitle,
    brief: record.brief,
  };
}

// The latest episode target saved for one task.
export function latestTargetFor(records: readonly LogRecord[], taskId: string): EpisodeTarget | null {
  let latest: EpisodeTargetRecord | undefined;
  for (const record of records) {
    if (record.recordType === "episode_target" && record.taskId === taskId) {
      latest = record;
    }
  }
  return latest === undefined ? null : targetFrom(latest);
}

// The latest episode target saved anywhere in the log, with its task. This is the episode the office offers.
export function latestTarget(records: readonly LogRecord[]): { taskId: string; target: EpisodeTarget } | null {
  let latest: EpisodeTargetRecord | undefined;
  for (const record of records) {
    if (record.recordType === "episode_target") {
      latest = record;
    }
  }
  return latest === undefined ? null : { taskId: latest.taskId, target: targetFrom(latest) };
}

// Saves the owner's episode target (number, title, brief) as one record. When the task has no video yet,
// it is opened first: a goal and a video record, with no drafts and no paid proposals. Saving exactly the
// same values again appends nothing, so the package and any pending approval stay valid. Changing any of
// the three gives a new package id.
export function recordEpisodeTarget(
  filePath: string,
  input: {
    targetId: string;
    clock: ProductionClock;
    channelId: string;
    taskId: string;
    episodeNumber: unknown;
    episodeTitle: unknown;
    brief: unknown;
  },
): EpisodeTarget {
  const episodeNumber = normalizeEpisodeNumber(input.episodeNumber);
  const episodeTitle = normalizeTitle(input.episodeTitle);
  const brief = normalizeBrief(input.brief);
  if (episodeNumber === undefined || episodeTitle === undefined || brief === undefined) {
    throw new ContentOfficeError("the episode target was not recorded");
  }
  let records = readAll(filePath);
  const channel = channelById(records, input.channelId);
  if (channel === undefined) {
    throw new ContentOfficeError("channel was not found");
  }
  const video = videoFor(records, input.taskId);
  if (video !== undefined && video.channelId !== channel.channelId) {
    throw new ContentOfficeError("the episode target was not recorded");
  }
  if (video === undefined) {
    if (records.some((record) => ownsTask(record) && record.taskId === input.taskId)) {
      throw new ContentOfficeError("the episode target was not recorded");
    }
    const description = fit(`Chapter ${episodeNumber} text run. The owner's episode target holds the title and brief.`);
    acceptGoal(filePath, {
      taskId: input.taskId,
      received: { eventId: input.clock.id(), time: input.clock.time, description },
      assigned: { eventId: input.clock.id(), time: input.clock.time, description },
    });
    const videoId = input.clock.id();
    append(validateRecord({
      recordType: "video",
      videoId,
      time: input.clock.time,
      taskId: input.taskId,
      channelId: channel.channelId,
      description,
    }), filePath);
    requireWritten(filePath, videoId);
    records = readAll(filePath);
  }
  const current = latestTargetFor(records, input.taskId);
  const unchanged = current !== null
    && current.episodeNumber === episodeNumber
    && current.episodeTitle === episodeTitle
    && current.brief === brief
    && latestTarget(records)?.target.targetId === current.targetId;
  if (unchanged) {
    return current;
  }
  append(validateRecord({
    recordType: "episode_target",
    targetId: input.targetId,
    time: input.clock.time,
    taskId: input.taskId,
    episodeNumber,
    episodeTitle,
    brief,
  }), filePath);
  requireWritten(filePath, input.targetId);
  return { targetId: input.targetId, episodeNumber, episodeTitle, brief };
}

function textBodies(records: readonly LogRecord[], taskId: string): { agent: string; body: string }[] {
  return records.filter((record): record is ArtifactRecord => record.recordType === "artifact" && record.taskId === taskId);
}

// The episode's text room: its 0.12 USD ceiling minus every text charge already recorded for the task.
export function textRemainingMicros(records: readonly LogRecord[], taskId: string): bigint {
  return episodeCeiling(records, taskId).micros - textSpentMicros(records, taskId);
}

// The episode's text ceiling: 0.12 USD, unless the owner recorded a higher ceiling for the episode's
// current target. An override for another target (or another task) does not apply.
export function episodeCeiling(
  records: readonly LogRecord[],
  taskId: string,
): { ceiling: string; micros: bigint; override: EpisodeCeilingRecord | null } {
  const target = latestTargetFor(records, taskId);
  let override: EpisodeCeilingRecord | null = null;
  if (target !== null) {
    for (const record of records) {
      if (record.recordType === "episode_ceiling" && record.taskId === taskId && record.targetId.toLowerCase() === target.targetId.toLowerCase()) {
        override = record;
      }
    }
  }
  const ceiling = override?.ceiling ?? EPISODE_TEXT_CEILING;
  return { ceiling, micros: parseMicros(ceiling), override };
}

// Records an owner-approved ceiling for one episode target. Only that episode uses it.
export function recordEpisodeCeiling(
  filePath: string,
  input: { overrideId: string; time: string; taskId: string; targetId: string; ceiling: string },
): EpisodeCeilingRecord {
  const record = validateRecord({
    recordType: "episode_ceiling",
    overrideId: input.overrideId,
    time: input.time,
    taskId: input.taskId,
    targetId: input.targetId,
    ceiling: input.ceiling,
    currency: "USD",
    decidedBy: "owner",
  });
  append(record, filePath);
  requireWritten(filePath, input.overrideId);
  return record as EpisodeCeilingRecord;
}

export function textSpentMicros(records: readonly LogRecord[], taskId: string): bigint {
  let spent = 0n;
  for (const record of records) {
    if (
      record.recordType === "artifact" &&
      record.paid &&
      record.taskId === taskId &&
      record.currency === TEXT_COST_CURRENCY &&
      record.amount !== undefined
    ) {
      spent += parseCents(record.amount) * 10_000n;
    }
  }
  return spent;
}

function usedTextRequests(records: readonly LogRecord[], taskId: string, current: string): string[] {
  return records
    .filter((record): record is TaskEvent =>
      record.recordType === "task_event"
      && record.taskId === taskId
      && record.eventType === "approved"
      && record.approvalRequestId !== undefined
      && record.approvalRequestId !== current
      && record.description.includes("text run")
    )
    .map((record) => record.approvalRequestId ?? "");
}

function remainingCents(records: readonly LogRecord[], channel: ChannelRecord): bigint {
  const tasks = new Set<string>();
  for (const record of records) {
    if (record.recordType === "video" && record.channelId === channel.channelId) {
      tasks.add(record.taskId);
    }
  }
  let used = 0n;
  for (const record of records) {
    if (
      record.recordType === "artifact" &&
      record.paid &&
      tasks.has(record.taskId) &&
      record.amount !== undefined &&
      record.currency === channel.budgetCurrency
    ) {
      used += cents(record.amount);
    }
    if (
      record.recordType === "approval_request" &&
      tasks.has(record.taskId) &&
      record.gate === "spend" &&
      record.cost !== null &&
      record.cost.currency === channel.budgetCurrency &&
      responseFor(records, record.requestId) === undefined
    ) {
      used += cents(record.cost.amount);
    }
  }
  used += manualSpendCents(records, channel.channelId, channel.budgetCurrency);
  return cents(channel.budgetAmount) - used;
}

function cents(amount: string): bigint {
  const [whole = "0", fraction = ""] = amount.split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
}

function fit(value: string): string {
  const chars = Array.from(value);
  return chars.length <= 280 ? value : chars.slice(0, 280).join("");
}
