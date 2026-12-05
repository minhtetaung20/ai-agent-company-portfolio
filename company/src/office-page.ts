import { channelAlias, taskAlias } from "./channel-name.ts";
import { channelRemainingCents } from "./content-office.ts";
import { cardState } from "./desk.ts";
import { formatSignedCents, manualSpendCents } from "./ledger.ts";
import { officeSnapshot, type OfficeSnapshot } from "./snapshot.ts";
import type { ApprovalRequest, ArtifactRecord, ChannelRecord, LedgerRecord, LogRecord, VideoRecord } from "./types.ts";

const ROW_FIELDS = ["floor", "agent", "eventType", "status"] as const;
const MESSAGE_IDS = ["notice", "loading", "missing", "malformed", "error"] as const;
const KNOWN_STATUSES = ["open", "waiting", "done", "failed"] as const;

type MessageId = (typeof MESSAGE_IDS)[number];

export type OfficeDecision = "approved" | "rejected";

export type OfficeReviewToken = {
  requestId: string;
  decision: OfficeDecision;
  csrfToken: string;
};

export type OfficeGoalToken = {
  csrfToken: string;
};

export type OfficeChannelToken = {
  csrfToken: string;
};

export type OfficeVideoToken = {
  csrfToken: string;
};

export type OfficeRetryToken = {
  taskId: string;
  kind: "image" | "voice" | "publish";
  csrfToken: string;
};

export type OfficeOnboarding = {
  csrfToken: string;
  channelId: string;
  name: string;
  audience: string;
  style: string;
  language: string;
  platform: string;
  budgetAmount: string;
  budgetCurrency: string;
  publishingRules: string;
  stages: readonly string[];
  prologueTitle: string;
  prologuePublication: string;
  prologueDuration: string;
  prologueOrigin: string;
  chapterTitle: string;
  chapterPublication: string;
  chapterOrigin: string;
  metaphorLabel: string;
  metaphorStory: string;
};

export type OfficeLedgerKind = "external_spend" | "character_reference" | "character_voice" | "provider_constraint";

export type OfficeLedgerToken = {
  kind: OfficeLedgerKind;
  csrfToken: string;
};

export type OfficeDoorMetaphor = {
  label: string;
  story: string;
};

export type OfficePageContext = {
  reviewTokens: readonly OfficeReviewToken[];
  notice?: string;
  goalToken?: OfficeGoalToken;
  channelToken?: OfficeChannelToken;
  videoToken?: OfficeVideoToken;
  retryTokens?: readonly OfficeRetryToken[];
  onboarding?: OfficeOnboarding;
  episodeUpdate?: OfficeEpisodeUpdate;
  textRun?: OfficeTextRunToken;
  textAdapter?: "mock" | "live";
  textSecret?: "missing" | "configured";
  textRunMode?: "mock" | "live";
  ledgerTokens?: readonly OfficeLedgerToken[];
  bibleForms?: readonly OfficeBibleForm[];
  doorMetaphor?: OfficeDoorMetaphor;
};

// The series bible editor on a channel card.
export type OfficeBibleForm = {
  channelId: string;
  csrfToken: string;
  text: string;
  bibleId: string;
  saved: boolean;
  limit: number;
};

export type OfficeTextRunToken = {
  csrfToken: string;
};

// Published episodes from the channel data that an older log does not record yet.
export type OfficeEpisodeUpdate = {
  csrfToken: string;
  titles: readonly string[];
};

export type OfficeTextRunReview = {
  mode: string;
  provider: string;
  model: string;
  maxInputTokens: string;
  maxOutputTokens: string;
  ceiling: string;
  charged: string;
  currency: string;
  remainingChannel: string;
  packageId: string;
  expected: string;
  liveModel: string;
  sections: readonly { title: string; body: string }[];
  // Roles reused from earlier runs of this episode, roles this run writes, and the episode's spend so far.
  reusedRoles: string;
  rolesToRun: string;
  episodeSpent: string;
  episodeCeiling: string;
  bibleId: string;
  // The episode target form: saved values, or the next unpublished episode when nothing is saved yet.
  episodeNumber: string;
  episodeTitle: string;
  brief: string;
  targetId: string;
  saved: boolean;
  titleLimit: number;
  briefLimit: number;
  numberMax: number;
  targetToken: string;
  // Absent, with blockedReason set, when the run cannot be decided yet.
  approveToken?: string;
  rejectToken?: string;
  blockedReason?: string;
};

export type OfficeChannelConfirmation = {
  channelId: string;
  name: string;
  audience: string;
  style: string;
  language: string;
  platform: string;
  budgetAmount: string;
  budgetCurrency: string;
  publishingRules: string;
  csrfToken: string;
};

export type OfficeVideoConfirmation = {
  channelId: string;
  taskId: string;
  description: string;
  csrfToken: string;
};

export type OfficeRetryConfirmation = {
  taskId: string;
  kind: "image" | "voice" | "publish";
  csrfToken: string;
};

export type OfficeConfirmation = {
  taskId: string;
  gate: string;
  exactAction: string;
  decision: OfficeDecision;
  requestId: string;
  csrfToken: string;
};

export type OfficeGoalConfirmation = {
  taskId: string;
  description: string;
  csrfToken: string;
};

export function officePage(records: readonly LogRecord[], context?: OfficePageContext): string {
  const rows = officeSnapshot(records);
  const tokens = context?.reviewTokens;
  const body = rows.length === 0 ? emptyFloor() : renderBuilding(rows, tokens);
  const notice = context?.notice === undefined ? "" : `<p id="notice" role="status">${escapeText(context.notice)}</p>`;
  const adapter = context?.textAdapter === undefined ? "" : renderTextAdapter(context.textAdapter, context.textSecret ?? "missing", context.textRunMode ?? "mock");
  const onboarding = context?.onboarding === undefined ? "" : renderOnboarding(context.onboarding);
  const update = context?.episodeUpdate === undefined ? "" : renderEpisodeUpdate(context.episodeUpdate);
  const textRun = context?.textRun === undefined ? "" : renderTextRun(context.textRun);
  const goal = context?.goalToken === undefined ? "" : renderGoal(context.goalToken);
  const channel = context?.channelToken === undefined ? "" : renderChannelForm(context.channelToken);
  const video = context?.videoToken === undefined ? "" : renderVideoForm(context.videoToken);
  const metaphor = context?.doorMetaphor === undefined ? "" : renderMetaphor(context.doorMetaphor);
  const ledger = context?.ledgerTokens === undefined ? "" : renderLedgerForms(context.ledgerTokens);
  const production = renderProduction(records, rows, context?.retryTokens, context?.bibleForms);
  return documentPage("Office", `${notice}${adapter}${onboarding}${update}${textRun}${goal}${channel}${video}${metaphor}${ledger}${production}${body}`);
}

export function officeOnboardingConfirmationPage(input: OfficeOnboarding): string {
  const stages = input.stages.map((stage) => `<li>${escapeText(stage)}</li>`).join("");
  const body = `<p>Confirming this prepares Capy Chapters and records the published prologue and Chapter 1, both made manually outside the system. It opens no episode task: you choose the episode for a text run on the text-run review page. The door metaphor is not written as an episode. No provider is called, no media is generated, and nothing is published.</p>
<dl class="fields">
${field("channelId", input.channelId)}
${field("name", input.name)}
${field("audience", input.audience)}
${field("style", input.style)}
${field("language", input.language)}
${field("platform", input.platform)}
${field("budgetAmount", input.budgetAmount)}
${field("budgetCurrency", input.budgetCurrency)}
${field("publishingRules", input.publishingRules)}
${field("prologue", input.prologueTitle)}
${field("prologue status", input.prologuePublication)}
${field("prologue duration", input.prologueDuration)}
${field("prologue origin", input.prologueOrigin)}
${field("chapter", input.chapterTitle)}
${field("chapter status", input.chapterPublication)}
${field("chapter origin", input.chapterOrigin)}
${field("door metaphor", input.metaphorLabel)}
</dl>
<p>${escapeText(input.metaphorStory)}</p>
<h2>Text-run checklist (each episode)</h2>
<ul>${stages}</ul>
<div class="confirm">
<form method="post" action="/onboarding">${hidden("stage", "commit")}${hidden("csrfToken", input.csrfToken)}<button type="submit">Confirm Capy Chapters</button></form>
<form method="get" action="/"><button type="submit">Cancel and return to the office</button></form>
</div>`;
  return documentPage("Confirm Capy Chapters", body);
}

export function officeEpisodeUpdatePage(input: OfficeEpisodeUpdate): string {
  const items = input.titles.map((title) => `<li>${escapeText(title)}: PUBLISHED, made manually outside the system</li>`).join("");
  const body = `<p>Confirming this adds a published entry to the Capy Chapters channel for each episode below. An older template entry for the same title stays in the log as history. No provider is called and nothing is published.</p>
<ul>${items}</ul>
<div class="confirm">
<form method="post" action="/onboarding">${hidden("stage", "commit")}${hidden("csrfToken", input.csrfToken)}<button type="submit">Record published episodes</button></form>
<form method="get" action="/"><button type="submit">Cancel and return to the office</button></form>
</div>`;
  return documentPage("Record published episodes", body);
}

function renderEpisodeUpdate(input: OfficeEpisodeUpdate): string {
  const items = input.titles.map((title) => `<li>${escapeText(title)}</li>`).join("");
  return `<section class="goal" id="episode-update"><h2>Update published episodes</h2><p>The channel data says these episodes are published, but this log does not record them as published yet.</p><ul>${items}</ul><form method="post" action="/onboarding">${hidden("stage", "review")}${hidden("csrfToken", input.csrfToken)}<button type="submit">Review published episodes</button></form></section>`;
}

function renderTextAdapter(adapter: "mock" | "live", secret: "missing" | "configured", mode: "mock" | "live"): string {
  const call = mode === "live" ? "A live text run is selected and still needs one approval." : "A real provider is not connected.";
  return `<p id="text-adapter">Text adapter: ${escapeText(adapter)}. ${call} Text provider secret: ${escapeText(secret)}. Text run: ${escapeText(mode)}.</p>`;
}

function renderTextRun(input: OfficeTextRunToken): string {
  return `<section class="goal"><h2>Prepare complete text run</h2><p>One approval covers all eight text roles. Nothing is written until you review it.</p><form method="post" action="/text-runs">${hidden("stage", "review")}${hidden("decision", "review")}${hidden("csrfToken", input.csrfToken)}<button type="submit">Prepare complete text run</button></form></section>`;
}

export function officeTextRunPage(input: OfficeTextRunReview): string {
  const sections = input.sections.map((section) => `<section><h2>${escapeText(section.title)}</h2><p>${escapeText(section.body)}</p></section>`).join("");
  const label = input.mode === "mock"
    ? "Mock output. Claude was not called. No image, voice, video, or publishing provider was called."
    : "Live quote. This approval has not called Claude yet. No image, voice, video, or publishing provider is included.";
  const body = `<p>${label}</p>
<dl class="fields">
${field("mode", input.mode)}
${field("provider", input.provider)}
${field("model", input.model)}
${field("maximum input tokens", input.maxInputTokens)}
${field("maximum output tokens", input.maxOutputTokens)}
${field("roles this run writes", input.rolesToRun)}
${field("roles reused from earlier runs", input.reusedRoles)}
${field("episode text ceiling", input.episodeCeiling)}
${field("episode text spent so far", input.episodeSpent)}
${field("series bible", input.bibleId)}
${field("maximum possible text cost", `${input.ceiling} ${input.currency}`)}
${field("this approval charges", `${input.charged} ${input.currency}`)}
${field("channel remaining budget", input.remainingChannel)}
${field("package", input.packageId)}
${field("expected artifacts", input.expected)}
${field("live model not called", input.liveModel)}
${field("episode target", input.saved ? `Chapter ${input.episodeNumber}, ${input.episodeTitle} (${input.targetId})` : "not saved")}
</dl>
${renderTargetForm(input)}
${sections}
<div class="confirm">
${renderTextDecision(input)}
<form method="get" action="/"><button type="submit">Cancel and return to the office</button></form>
</div>`;
  return documentPage("Review text run", body);
}

function renderTargetForm(input: OfficeTextRunReview): string {
  const titleLimit = escapeText(String(input.titleLimit));
  const briefLimit = escapeText(String(input.briefLimit));
  const numberMax = escapeText(String(input.numberMax));
  const state = input.saved
    ? "These values are saved in the log."
    : "Nothing is saved yet. The form starts at the next unpublished episode; edit it if needed.";
  return `<section class="goal" id="episode-target"><h2>Episode target</h2>
<p>Choose which episode this text run is for. Every role receives the chapter number and title, and the brief as "Owner's brief — the only true facts; do not invent major life events beyond it." Saving changed values makes a new package, so any earlier approval no longer applies. ${escapeText(state)}</p>
<form method="post" action="/text-runs">${hidden("stage", "commit")}${hidden("decision", "target")}${hidden("csrfToken", input.targetToken)}<label for="episode-number">Chapter number<input id="episode-number" name="episodeNumber" type="number" required min="1" max="${numberMax}" step="1" value="${escapeText(input.episodeNumber)}"></label><label for="episode-title">Episode title<input id="episode-title" name="episodeTitle" type="text" required maxlength="${titleLimit}" value="${escapeText(input.episodeTitle)}"></label><label for="episode-brief-text">Owner's brief<textarea id="episode-brief-text" name="brief" rows="8" required maxlength="${briefLimit}">${escapeText(input.brief)}</textarea></label><button type="submit">Save episode and refresh the quote</button></form>
</section>`;
}

function renderTextDecision(input: OfficeTextRunReview): string {
  if (input.approveToken === undefined || input.rejectToken === undefined) {
    const reason = input.blockedReason ?? "Approve is off: save the episode number, title, and brief first.";
    return `<p id="text-run-blocked">${escapeText(reason)}</p>
<button type="button" disabled>Approve text run</button>
<button type="button" disabled>Reject text run</button>`;
  }
  return `<form method="post" action="/text-runs">${hidden("stage", "commit")}${hidden("decision", "approved")}${hidden("csrfToken", input.approveToken)}<button type="submit">Approve text run</button></form>
<form method="post" action="/text-runs">${hidden("stage", "commit")}${hidden("decision", "rejected")}${hidden("csrfToken", input.rejectToken)}<button type="submit">Reject text run</button></form>`;
}

function renderOnboarding(input: OfficeOnboarding): string {
  const stages = input.stages.map((stage) => `<li>${escapeText(stage)}</li>`).join("");
  return `<section class="goal"><h2>Prepare Capy Chapters</h2><p>This is a template. It is not written into the log until you confirm it.</p><dl class="fields">${field("channelId", input.channelId)}${field("name", input.name)}${field("handle", "@capy_chapters")}${field("prologue", `${input.prologueTitle} ${input.prologuePublication}`)}${field("duration", input.prologueDuration)}${field("origin", input.prologueOrigin)}${field("chapter", `${input.chapterTitle} ${input.chapterPublication}`)}${field("door metaphor", input.metaphorLabel)}</dl><p>${escapeText(input.metaphorStory)}</p><ul>${stages}</ul><form method="post" action="/onboarding">${hidden("stage", "review")}${hidden("csrfToken", input.csrfToken)}<button type="submit">Prepare Capy Chapters</button></form></section>`;
}

export function officeConfirmationPage(input: OfficeConfirmation): string {
  const decisionLabel = input.decision === "approved" ? "Approved" : "Rejected";
  const confirmLabel = input.decision === "approved" ? "Confirm Approve" : "Confirm Reject";
  const body = `<p>Recording this decision answers the pending request. The current task event stays unchanged.</p>
<dl class="fields">
${field("taskId", input.taskId)}
${field("gate", input.gate)}
${field("exactAction", input.exactAction)}
${field("decision", decisionLabel)}
</dl>
<div class="confirm">
<form method="post" action="/decisions">${hidden("requestId", input.requestId)}${hidden("decision", input.decision)}${hidden("stage", "commit")}${hidden("csrfToken", input.csrfToken)}<button type="submit">${escapeText(`${confirmLabel} ${input.taskId}`)}</button></form>
<form method="get" action="/"><button type="submit">Cancel and return to the office</button></form>
</div>`;
  return documentPage("Confirm decision", body);
}

export function officeGoalConfirmationPage(input: OfficeGoalConfirmation): string {
  const body = `<p>Recording this goal asks the Chief Orchestrator to receive it and assign it to the Content Studio manager. The desk will show that assignment. A gated action still needs its own approval.</p>
<dl class="fields">
${field("taskId", input.taskId)}
${field("description", input.description)}
</dl>
<div class="confirm">
<form method="post" action="/goals">${hidden("taskId", input.taskId)}${hidden("description", input.description)}${hidden("stage", "commit")}${hidden("csrfToken", input.csrfToken)}<button type="submit">Confirm goal</button></form>
<form method="get" action="/"><button type="submit">Cancel and return to the office</button></form>
</div>`;
  return documentPage("Confirm goal", body);
}

export function officeChannelConfirmationPage(input: OfficeChannelConfirmation): string {
  const body = `<p>Recording this channel saves its identity and budget. It does not spend, generate, or publish.</p>
<dl class="fields">
${field("channelId", input.channelId)}
${field("name", input.name)}
${field("audience", input.audience)}
${field("style", input.style)}
${field("language", input.language)}
${field("platform", input.platform)}
${field("budgetAmount", input.budgetAmount)}
${field("budgetCurrency", input.budgetCurrency)}
${field("publishingRules", input.publishingRules)}
</dl>
<div class="confirm">
<form method="post" action="/channels">${hidden("channelId", input.channelId)}${hidden("name", input.name)}${hidden("audience", input.audience)}${hidden("style", input.style)}${hidden("language", input.language)}${hidden("platform", input.platform)}${hidden("budgetAmount", input.budgetAmount)}${hidden("budgetCurrency", input.budgetCurrency)}${hidden("publishingRules", input.publishingRules)}${hidden("stage", "commit")}${hidden("csrfToken", input.csrfToken)}<button type="submit">Confirm channel</button></form>
<form method="get" action="/"><button type="submit">Cancel and return to the office</button></form>
</div>`;
  return documentPage("Confirm channel", body);
}

export function officeVideoConfirmationPage(input: OfficeVideoConfirmation): string {
  const body = `<p>Recording this video asks the Chief Orchestrator to assign it to the Content Studio. Drafts stay local. A paid mock still needs its own approval, and publishing stays manual.</p>
<dl class="fields">
${field("channelId", input.channelId)}
${field("taskId", input.taskId)}
${field("description", input.description)}
</dl>
<div class="confirm">
<form method="post" action="/videos">${hidden("channelId", input.channelId)}${hidden("taskId", input.taskId)}${hidden("description", input.description)}${hidden("stage", "commit")}${hidden("csrfToken", input.csrfToken)}<button type="submit">Confirm video</button></form>
<form method="get" action="/"><button type="submit">Cancel and return to the office</button></form>
</div>`;
  return documentPage("Confirm video", body);
}

export function officeRetryConfirmationPage(input: OfficeRetryConfirmation): string {
  const body = `<p>This asks for another owner approval. It does not spend or publish by itself.</p>
<dl class="fields">
${field("taskId", input.taskId)}
${field("kind", input.kind)}
</dl>
<div class="confirm">
<form method="post" action="/retries">${hidden("taskId", input.taskId)}${hidden("kind", input.kind)}${hidden("stage", "commit")}${hidden("csrfToken", input.csrfToken)}<button type="submit">Confirm another attempt</button></form>
<form method="get" action="/"><button type="submit">Cancel and return to the office</button></form>
</div>`;
  return documentPage("Confirm another attempt", body);
}

export function officeMessagePage(message: string, id: MessageId = "notice"): string {
  const safe = (MESSAGE_IDS as readonly string[]).includes(id) ? id : "notice";
  return documentPage("Office", `<p id="${safe}" role="status">${escapeText(message)}</p>`);
}

export function officeLoadingPage(): string {
  return officeMessagePage("Loading the office.", "loading");
}

function renderChannelForm(token: OfficeChannelToken): string {
  return `<section class="goal"><h2>New channel</h2><form method="post" action="/channels">${hidden("stage", "review")}${hidden("csrfToken", token.csrfToken)}${textField("channel-id", "channelId", "Channel id")}${textField("channel-name", "name", "Name")}${textField("channel-audience", "audience", "Audience")}${textField("channel-style", "style", "Style")}${textField("channel-language", "language", "Language")}${textField("channel-platform", "platform", "Platform")}${textField("channel-budget", "budgetAmount", "Budget amount")}${textField("channel-currency", "budgetCurrency", "Budget currency")}${textArea("channel-rules", "publishingRules", "Publishing rules")}<button type="submit">Create a channel</button></form></section>`;
}

function renderVideoForm(token: OfficeVideoToken): string {
  return `<section class="goal"><h2>New video</h2><form method="post" action="/videos">${hidden("stage", "review")}${hidden("csrfToken", token.csrfToken)}${textField("video-channel", "channelId", "Channel id")}${textField("video-task", "taskId", "Task id")}${textArea("video-description", "description", "Description")}<button type="submit">Submit a video goal</button></form></section>`;
}

function textField(id: string, name: string, label: string): string {
  return `<label for="${id}">${escapeText(label)}<input id="${id}" name="${name}" type="text" required maxlength="280"></label>`;
}

function textArea(id: string, name: string, label: string): string {
  return `<label for="${id}">${escapeText(label)}<textarea id="${id}" name="${name}" required maxlength="280"></textarea></label>`;
}

function renderProduction(
  records: readonly LogRecord[],
  rows: readonly OfficeSnapshot[],
  retryTokens: readonly OfficeRetryToken[] | undefined,
  bibleForms: readonly OfficeBibleForm[] | undefined = undefined,
): string {
  const channels = records.filter((record): record is ChannelRecord => record.recordType === "channel");
  const videos = records.filter((record): record is VideoRecord => record.recordType === "video");
  if (channels.length === 0 && videos.length === 0) {
    return "";
  }
  const claude = records.some((record) => record.recordType === "artifact" && record.body.startsWith("Claude output."));
  const banner = claude
    ? "Claude text is labeled on the artifact. No image, voice, video, or publishing provider was called."
    : "Local drafts and dry-run mocks. No media file was generated and no provider was called.";
  const channelHtml = channels.map((channel) => renderChannel(records, channel, bibleForms?.find((form) => form.channelId === channel.channelId))).join("");
  const videoHtml = videos.map((video) => renderVideo(records, rows, video, retryTokens)).join("");
  return `<section class="production"><h2>Channels</h2><p>${banner}</p>${channelHtml}<h2>Videos</h2>${videoHtml}</section>`;
}

function renderBibleForm(form: OfficeBibleForm): string {
  const state = form.saved
    ? `Saved (${form.bibleId}). Every text role receives it as fixed facts.`
    : form.text.length > 0
      ? "Not saved yet. This is the default for this channel; text roles use it only after you save it."
      : "Not saved yet. Text roles receive no series bible until you save one.";
  const limit = escapeText(String(form.limit));
  return `<section class="series-bible"><h3>Series bible</h3><p>${escapeText(state)} Plain text, up to ${limit} characters. Saving a changed bible makes the roles that depend on it run again.</p><form method="post" action="/bible">${hidden("stage", "commit")}${hidden("csrfToken", form.csrfToken)}${hidden("channelId", form.channelId)}<label for="bible-${escapeText(form.channelId)}">Series bible<textarea id="bible-${escapeText(form.channelId)}" name="text" rows="8" required maxlength="${limit}">${escapeText(form.text)}</textarea></label><button type="submit">Save series bible</button></form></section>`;
}

function renderChannel(records: readonly LogRecord[], channel: ChannelRecord, bible: OfficeBibleForm | undefined = undefined): string {
  const alias = channelAlias(channel);
  const note = alias.note === undefined ? "" : `<p class="alias">${escapeText(alias.note)}</p>`;
  const handle = alias.handle === undefined ? "" : field("handle", alias.handle);
  const remaining = channelRemainingCents(records, channel.channelId);
  const remainingField = remaining === undefined ? "" : moneyField("remaining", formatSignedCents(remaining), channel.budgetCurrency);
  const manual = moneyField("manual spend", formatSignedCents(manualSpendCents(records, channel.channelId, channel.budgetCurrency)), channel.budgetCurrency);
  const episodes = renderEpisodes(records, channel.channelId);
  const ledger = renderLedgerEntries(records, channel.channelId);
  const bibleHtml = bible === undefined ? "" : renderBibleForm(bible);
  return `<section class="channel-card"><h3>${escapeText(alias.heading)}</h3>${note}<dl class="fields">${field("channelId", channel.channelId)}${field("name", channel.name)}${handle}${field("audience", channel.audience)}${field("style", channel.style)}${field("language", channel.language)}${field("platform", channel.platform)}${moneyField("budget", channel.budgetAmount, channel.budgetCurrency)}${remainingField}${manual}${field("publishingRules", channel.publishingRules)}</dl>${episodes}${ledger}${bibleHtml}</section>`;
}

function renderEpisodes(records: readonly LogRecord[], channelId: string): string {
  const episodes = records.filter((record): record is Extract<LedgerRecord, { kind: "episode" }> =>
    record.recordType === "ledger" && record.kind === "episode" && record.channelId === channelId
  );
  if (episodes.length === 0) {
    return "";
  }
  // One line per title: the latest entry wins, so a published entry replaces an earlier template.
  const latest = new Map<string, (typeof episodes)[number]>();
  for (const episode of episodes) {
    latest.set(episode.title.toLowerCase(), episode);
  }
  const items = [...latest.values()].map((episode) => {
    const publication = episode.publication === "published" ? "PUBLISHED" : "template";
    const duration = episode.duration === "none" ? "" : `${episode.duration}s`;
    return `<li><strong>${escapeText(episode.title)}</strong> ${escapeText(publication)} ${escapeText(duration)} ${escapeText(episode.origin)}</li>`;
  }).join("");
  return `<h3>Episodes</h3><ul>${items}</ul>`;
}

function renderLedgerEntries(records: readonly LogRecord[], channelId: string): string {
  const entries = records.filter((record): record is LedgerRecord =>
    record.recordType === "ledger" && record.channelId === channelId && record.kind !== "episode"
  );
  if (entries.length === 0) {
    return "";
  }
  const items = entries.map((entry) => `<li>${escapeText(ledgerLine(entry))}</li>`).join("");
  return `<h3>Production ledger</h3><ul>${items}</ul>`;
}

function ledgerLine(entry: LedgerRecord): string {
  if (entry.kind === "external_spend") {
    return `External spend ${entry.provider} ${entry.credits} credits ${entry.jpyAmount} JPY ${entry.spentOn} ${entry.output} ${entry.outcome}`;
  }
  if (entry.kind === "character_reference") {
    return `Locked reference ${entry.name} ${entry.providerJobId} ${entry.model}`;
  }
  if (entry.kind === "character_voice") {
    return `Voice ${entry.name} ${entry.voice}`;
  }
  if (entry.kind === "provider_constraint") {
    return `Constraint ${entry.text}`;
  }
  return `${entry.title} ${entry.publication}`;
}

function renderMetaphor(metaphor: OfficeDoorMetaphor): string {
  return `<section class="goal"><h2>Door metaphor</h2><p>${escapeText(metaphor.label)}</p><p>${escapeText(metaphor.story)}</p></section>`;
}

function renderLedgerForms(tokens: readonly OfficeLedgerToken[]): string {
  const forms = tokens.map((token) => ledgerForm(token)).join("");
  return `<section class="goal"><h2>Production ledger</h2><p>Owner-entered records stay in the log. Nothing is sent to a provider. Manual spend counts toward the channel budget.</p>${forms}</section>`;
}

function ledgerForm(token: OfficeLedgerToken): string {
  const open = `<form method="post" action="/ledger">${hidden("kind", token.kind)}${hidden("stage", "review")}${hidden("csrfToken", token.csrfToken)}${textField(`ledger-${token.kind}-channel`, "channelId", "Channel id")}`;
  if (token.kind === "external_spend") {
    return `${open}${textField("ledger-provider", "provider", "Provider")}${textField("ledger-credits", "credits", "Credits")}${textField("ledger-jpy", "jpyAmount", "JPY equivalent")}${textField("ledger-date", "spentOn", "Date")}${textField("ledger-output", "output", "Output")}${textField("ledger-outcome", "outcome", "Outcome")}<button type="submit">Record external spend</button></form>`;
  }
  if (token.kind === "character_reference") {
    return `${open}${textField("ledger-reference-name", "name", "Character")}${textField("ledger-job", "providerJobId", "Provider job id")}${textField("ledger-model", "model", "Model")}<button type="submit">Lock character reference</button></form>`;
  }
  if (token.kind === "character_voice") {
    return `${open}${textField("ledger-voice-name", "name", "Character")}${textField("ledger-voice", "voice", "Voice")}<button type="submit">Record a voice</button></form>`;
  }
  return `${open}${textArea("ledger-constraint", "text", "Provider constraint")}<button type="submit">Record a constraint</button></form>`;
}

export type OfficeLedgerConfirmation = {
  kind: OfficeLedgerKind;
  channelId: string;
  provider: string;
  credits: string;
  jpyAmount: string;
  spentOn: string;
  output: string;
  outcome: string;
  name: string;
  providerJobId: string;
  model: string;
  voice: string;
  constraint: string;
  csrfToken: string;
};

export function officeLedgerConfirmationPage(input: OfficeLedgerConfirmation): string {
  const lines = ledgerConfirmationFields(input);
  const body = `<p>Recording this appends one ledger entry. It does not call a provider.</p><dl class="fields">${lines}</dl><div class="confirm"><form method="post" action="/ledger">${ledgerHidden(input)}<button type="submit">Confirm ledger entry</button></form><form method="get" action="/"><button type="submit">Cancel and return to the office</button></form></div>`;
  return documentPage("Confirm ledger entry", body);
}

function ledgerConfirmationFields(input: OfficeLedgerConfirmation): string {
  const common = `${field("kind", input.kind)}${field("channelId", input.channelId)}`;
  if (input.kind === "external_spend") {
    return `${common}${field("provider", input.provider)}${field("credits", input.credits)}${field("jpyAmount", input.jpyAmount)}${field("spentOn", input.spentOn)}${field("output", input.output)}${field("outcome", input.outcome)}`;
  }
  if (input.kind === "character_reference") {
    return `${common}${field("name", input.name)}${field("providerJobId", input.providerJobId)}${field("model", input.model)}`;
  }
  if (input.kind === "character_voice") {
    return `${common}${field("name", input.name)}${field("voice", input.voice)}`;
  }
  return `${common}${field("text", input.constraint)}`;
}

function ledgerHidden(input: OfficeLedgerConfirmation): string {
  const common = `${hidden("kind", input.kind)}${hidden("stage", "commit")}${hidden("csrfToken", input.csrfToken)}${hidden("channelId", input.channelId)}`;
  if (input.kind === "external_spend") {
    return `${common}${hidden("provider", input.provider)}${hidden("credits", input.credits)}${hidden("jpyAmount", input.jpyAmount)}${hidden("spentOn", input.spentOn)}${hidden("output", input.output)}${hidden("outcome", input.outcome)}`;
  }
  if (input.kind === "character_reference") {
    return `${common}${hidden("name", input.name)}${hidden("providerJobId", input.providerJobId)}${hidden("model", input.model)}`;
  }
  if (input.kind === "character_voice") {
    return `${common}${hidden("name", input.name)}${hidden("voice", input.voice)}`;
  }
  return `${common}${hidden("text", input.constraint)}`;
}

function renderVideo(
  records: readonly LogRecord[],
  rows: readonly OfficeSnapshot[],
  video: VideoRecord,
  retryTokens: readonly OfficeRetryToken[] | undefined,
): string {
  const artifacts = records.filter((record): record is ArtifactRecord => record.recordType === "artifact" && record.taskId === video.taskId);
  const latest = artifacts[artifacts.length - 1];
  const row = rows.find((item) => item.taskId === video.taskId);
  const state = row === undefined ? undefined : cardState(row);
  const pending = state?.actionable === true
    ? records.filter((record): record is ApprovalRequest => record.recordType === "approval_request" && record.taskId === video.taskId && !answered(records, record.requestId))
    : [];
  const currency = records.find((record): record is ChannelRecord => record.recordType === "channel" && record.channelId === video.channelId)?.budgetCurrency ?? "JPY";
  const retries = (retryTokens ?? []).filter((token) => token.taskId === video.taskId).map((token) => `<form method="post" action="/retries">${hidden("taskId", video.taskId)}${hidden("kind", token.kind)}${hidden("stage", "review")}${hidden("csrfToken", token.csrfToken)}<button type="submit">${escapeText(`Request another ${token.kind} attempt`)}</button></form>`).join("");
  const proposalHtml = pending.map((request) => `<div class="proposal"><p>Dry-run proposal. Nothing is generated until you approve.</p><dl class="fields">${field("what", request.what)}${field("why", request.why)}${field("exactAction", request.exactAction)}${request.cost === null ? field("cost", "none") : moneyField("cost", request.cost.amount, request.cost.currency)}</dl></div>`).join("");
  const artifactHtml = artifacts.map((artifact) => `<li><strong>${escapeText(artifactLabel(artifact))}</strong> <strong>${escapeText(artifact.title)}</strong> ${escapeText(artifact.stage)} ${escapeText(artifact.agent)}<p>${escapeText(artifact.body)}</p>${artifact.paid && artifact.amount !== undefined && artifact.currency !== undefined ? moneyField("actual", artifact.amount, artifact.currency) : ""}</li>`).join("");
  const alias = taskAlias(video.taskId);
  const note = alias === undefined ? "" : `<p class="alias">${escapeText(alias)}</p>`;
  const label = state?.label ?? "No pending approval";
  return `<section class="video-card"><h3>${escapeText(video.taskId)}</h3>${note}<dl class="fields">${field("channel", video.channelId)}${field("stage", latest?.stage ?? "assigned")}${field("agent", latest?.agent ?? "content_studio_manager")}${field("status", row?.status ?? "open")}${field("state", label)}${field("pending approval", pending.length === 0 ? "no" : "yes")}${moneyField("estimated cost", pendingSpend(pending, currency), currency)}${moneyField("actual cost", actualSpend(artifacts, currency), currency)}</dl>${proposalHtml}<h3>Artifacts</h3><ul>${artifactHtml}</ul>${retries}</section>`;
}

function artifactLabel(artifact: ArtifactRecord): string {
  if (artifact.body.startsWith("Mock output.")) {
    return "Mock output";
  }
  if (artifact.body.startsWith("Claude output.")) {
    return "Claude output";
  }
  if (artifact.paid) {
    return "Dry-run mock";
  }
  if (artifact.stage === "manual_publish") {
    return "Manual packet";
  }
  if (artifact.stage === "revision") {
    return "Revision";
  }
  return "Local draft";
}

function pendingSpend(requests: readonly ApprovalRequest[], currency: string): string {
  return formatCents(requests.reduce((sum, request) => request.gate === "spend" && request.cost !== null && request.cost.currency === currency ? sum + cents(request.cost.amount) : sum, 0));
}

function actualSpend(artifacts: readonly ArtifactRecord[], currency: string): string {
  return formatCents(artifacts.reduce((sum, artifact) => artifact.paid && artifact.amount !== undefined && artifact.currency === currency ? sum + cents(artifact.amount) : sum, 0));
}

function answered(records: readonly LogRecord[], requestId: string): boolean {
  const key = requestId.toLowerCase();
  return records.some((record) => record.recordType === "approval_response" && record.requestId.toLowerCase() === key);
}

function moneyField(name: string, amount: string, currency: string): string {
  return `<dt>${escapeText(name)}</dt><dd><span class="amount">${escapeText(amount)}</span><span class="currency">${escapeText(currency)}</span></dd>`;
}

function cents(amount: string): number {
  const [whole = "0", fraction = ""] = amount.split(".");
  return Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
}

function formatCents(value: number): string {
  const sign = value < 0 ? "-" : "";
  const absolute = Math.abs(value);
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}

function renderGoal(token: OfficeGoalToken): string {
  return `<section class="goal"><h2>New goal</h2><form method="post" action="/goals">${hidden("stage", "review")}${hidden("csrfToken", token.csrfToken)}<label for="goal-task">Task id<input id="goal-task" name="taskId" type="text" required maxlength="280"></label><label for="goal-description">Description<textarea id="goal-description" name="description" required maxlength="280"></textarea></label><button type="submit">Record a goal</button></form></section>`;
}

function emptyFloor(): string {
  return `<div class="building"><section class="floor"><p class="floor-label">Office</p><p id="empty">No tasks.</p></section></div>`;
}

function renderBuilding(rows: readonly OfficeSnapshot[], tokens: readonly OfficeReviewToken[] | undefined): string {
  let html = `<div class="building"><p class="legend">Each desk is one task from the log. A manager has a ringed head and a brown torso. Another agent has a blue torso.</p>`;
  let index = 0;
  while (index < rows.length) {
    const floor = rows[index]?.floor;
    let next = index + 1;
    while (next < rows.length && rows[next]?.floor === floor) {
      next += 1;
    }
    const label = floor === undefined ? "No floor recorded" : floor;
    html += `<section class="floor"><p class="floor-label">${escapeText(label)}</p><div class="desks">`;
    for (let cursor = index; cursor < next; cursor += 1) {
      const row = rows[cursor];
      if (row !== undefined) {
        html += renderRow(row, tokens);
      }
    }
    html += `</div></section>`;
    index = next;
  }
  return `${html}</div>`;
}

function renderRow(row: OfficeSnapshot, tokens: readonly OfficeReviewToken[] | undefined): string {
  const fields = ROW_FIELDS.filter((name) => Object.hasOwn(row, name))
    .map((name) => field(name, row[name]))
    .join("");
  const state = cardState(row);
  const pending = state.actionable && row.pendingRequest !== undefined
    ? `<h3>pendingRequest</h3><dl class="request">${requestFields(row.pendingRequest)}</dl>`
    : "";
  const flag = state.actionable
    ? `<p class="pending-flag">${escapeText(state.label)}</p>`
    : state.label === "No pending approval"
      ? ""
      : `<p class="state-flag">${escapeText(state.label)}</p>`;
  const detail = pending.length > 0 ? pending : `<p>${escapeText(state.label === "No pending approval" ? "No pending approval." : state.label)}</p>`;
  const actions = !state.actionable || tokens === undefined ? "" : renderActions(row, tokens);
  const alias = taskAlias(row.taskId);
  const note = alias === undefined ? "" : `<p class="alias">${escapeText(alias)}</p>`;
  const status = row.status !== undefined && (KNOWN_STATUSES as readonly string[]).includes(row.status)
    ? ` data-status="${row.status}"`
    : "";
  return `<article><div class="desk"${status}>${renderPerson(row.agent)}<h2>${escapeText(row.taskId)}</h2>${note}${flag}<dl class="fields">${fields}</dl><details><summary>Task details</summary>${detail}</details>${actions}</div></article>`;
}

function renderPerson(agent: string | undefined): string {
  const manager = agent === "chief_orchestrator"
    || agent === "content_studio_manager"
    || (agent !== undefined && agent.endsWith("_manager"));
  const role = manager ? "manager" : "specialist";
  return `<div class="person ${role}" aria-hidden="true"><span class="head"></span><span class="torso"></span></div>`;
}

function renderActions(row: OfficeSnapshot, tokens: readonly OfficeReviewToken[]): string {
  const pending = row.pendingRequest;
  if (!Object.hasOwn(row, "pendingRequest") || pending === undefined) {
    return "";
  }
  const forms = tokens
    .filter((token) => token.requestId === pending.requestId)
    .map((token) => decisionForm(row.taskId, pending.requestId, token))
    .join("");
  if (forms.length === 0) {
    return "";
  }
  return `<div class="actions" role="group" aria-label="${escapeText(`Decision for ${row.taskId}`)}">${forms}</div>`;
}

function decisionForm(taskId: string, requestId: string, token: OfficeReviewToken): string {
  const label = token.decision === "approved" ? "Approve" : "Reject";
  return `<form method="post" action="/decisions">${hidden("requestId", requestId)}${hidden("decision", token.decision)}${hidden("stage", "review")}${hidden("csrfToken", token.csrfToken)}<button type="submit">${escapeText(`${label} ${taskId}`)}</button></form>`;
}

function requestFields(request: ApprovalRequest): string {
  return Object.keys(request)
    .map((key) => field(key, request[key as keyof ApprovalRequest]))
    .join("");
}

function field(name: string, value: ApprovalRequest[keyof ApprovalRequest] | string | undefined): string {
  return `<dt>${escapeText(name)}</dt><dd>${formatValue(value)}</dd>`;
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${escapeText(name)}" value="${escapeText(value)}">`;
}

function formatValue(value: ApprovalRequest[keyof ApprovalRequest] | string | undefined): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    return escapeText(value);
  }
  if (value === undefined) {
    return "";
  }
  return `<span class="amount">${escapeText(value.amount)}</span><span class="currency">${escapeText(value.currency)}</span>`;
}

function documentPage(heading: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(heading)}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; padding: 16px; font: 16px/1.45 system-ui, sans-serif; color: #1c1915; background: #f3eee6; }
  main { max-width: 52rem; margin: 0 auto; overflow-wrap: anywhere; }
  h1 { font-size: 1.5rem; margin: 0 0 12px; }
  .legend, .floor-label, #empty, #loading, #missing, #malformed, #error, #notice { overflow-wrap: anywhere; }
  .legend { margin: 0 0 12px; }
  .goal, .production, .channel-card, .video-card { margin: 0 0 12px; padding: 12px; border: 1px solid #d2c6b4; border-radius: 16px; background: #fff; }
  .production { background: #f7f1e7; }
  .video-card ul, .proposal { margin: 8px 0 0; padding-left: 1.1rem; }
  .video-card li { margin-top: 8px; overflow-wrap: anywhere; }
  .goal form { margin: 0; }
  .goal label { display: block; margin-top: 8px; font-weight: 600; }
  .goal input, .goal textarea { display: block; width: 100%; margin-top: 4px; font: inherit; color: #1c1915; background: #fff; border: 1px solid #1c1915; border-radius: 8px; min-height: 44px; padding: 10px 12px; }
  .goal textarea { min-height: 5.5rem; resize: vertical; }
  .goal input:focus-visible, .goal textarea:focus-visible { outline: 3px solid #1c1915; outline-offset: 2px; }
  .floor { margin-top: 12px; padding: 12px; border: 1px solid #d2c6b4; border-radius: 16px; background: linear-gradient(180deg, #f7f1e7, #e6dccb); }
  .floor-label { margin: 0 0 8px; font-weight: 700; }
  .desks { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .desk { position: relative; background: #fff; border: 1px solid #1c1915; border-radius: 12px; padding: 12px 12px 12px 56px; box-shadow: 5px 6px 0 rgba(28, 25, 21, .08); }
  .desk[data-status="open"] { border-color: #2c4f73; }
  .desk[data-status="waiting"] { border-color: #8a5a12; }
  .desk[data-status="done"] { border-color: #2f6f4e; }
  .desk[data-status="failed"] { border-color: #8a3b32; }
  .person { position: absolute; left: 12px; top: 14px; width: 28px; }
  .head, .torso { display: block; }
  .head { width: 16px; height: 16px; margin: 0 auto; border-radius: 50%; background: #e4c3a4; }
  .torso { width: 22px; height: 20px; margin: 3px auto 0; border-radius: 8px 8px 3px 3px; background: #3f5f86; }
  .person.manager .head { box-shadow: 0 0 0 2px #1c1915; }
  .person.manager .torso { background: #8d5a2b; }
  h2, h3 { font-size: 1.125rem; margin: 0 0 8px; overflow-wrap: anywhere; }
  h3 { margin-top: 16px; }
  p { overflow-wrap: anywhere; }
  .pending-flag, .state-flag, .alias { margin: 0 0 8px; font-weight: 700; }
  .alias { font-weight: 400; }
  dl { margin: 0; }
  dt { font-weight: 600; margin-top: 8px; }
  dd { margin: 0; overflow-wrap: anywhere; }
  details { margin-top: 12px; }
  summary { min-height: 44px; padding: 10px 0; cursor: pointer; }
  summary:focus-visible { outline: 3px solid #1c1915; outline-offset: 2px; }
  #empty, #loading, #missing, #malformed, #error, #notice { margin: 0 0 12px; padding: 12px; border-radius: 8px; }
  #empty { background: #fff; border: 1px dashed #8a8175; }
  #loading { background: #e7eef6; border: 1px solid #2c4f73; }
  #missing, #malformed, #error { background: #f8e8e4; border: 1px solid #8a3b32; }
  #notice { background: #e8f2ea; border: 1px solid #2f6f4e; }
  .actions, .confirm { display: flex; flex-direction: column; gap: 8px; margin-top: 16px; }
  .actions form, .confirm form { margin: 0; }
  button { font: inherit; color: #1c1915; background: #fff; border: 1px solid #1c1915; border-radius: 8px; min-height: 44px; width: 100%; padding: 10px 16px; text-align: left; overflow-wrap: anywhere; }
  button:focus-visible { outline: 3px solid #1c1915; outline-offset: 2px; }
  @media (min-width: 40rem) {
    .fields, .request { display: grid; grid-template-columns: 9rem 1fr; column-gap: 12px; row-gap: 4px; }
    dt { margin-top: 0; }
    .actions { flex-direction: row; }
    .actions form { flex: 1 1 0; }
    .desks { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
</style>
</head>
<body>
<main>
<h1>${escapeText(heading)}</h1>
${body}
</main>
</body>
</html>
`;
}

const LIVE_OFFICE_CSS = `
  body.office-live {
    --paper: #fffdf8; --ink: #1c1915; --muted: #5c5348; --teal: #2f7f7a; --brass: #b8893b;
    --floor: #e7d7c1; --card: #fffdf8; --line: #e4d3c0; --shadow: 0 10px 30px rgba(28, 25, 21, .12);
    font-family: ui-rounded, "Segoe UI", "Avenir Next", sans-serif;
  }
  body.office-live[data-theme="dark"] {
    --paper: #2a2826; --ink: #f3eee6; --muted: #d9cbb8; --teal: #8fd4cc; --brass: #e0c07a;
    --floor: #1c1915; --card: #322e29; --line: #4a433a; --shadow: 0 12px 32px rgba(0, 0, 0, .35);
    color-scheme: dark;
  }
  body.office-live:not(.scene-ready) #classic-view[hidden] { display: block !important; }
  #classic-view { color: #1c1915; }
  .classic-fallback { margin: 0 0 12px; }
  .classic-fallback a, .toolbar a {
    display: inline-flex; align-items: center; min-height: 44px; padding: 8px 14px; border-radius: 999px;
    border: 1px solid var(--line); background: var(--card); color: var(--ink); text-decoration: none; font-weight: 650;
  }
  body.office-live.scene-ready { margin: 0; padding: 0; height: 100%; overflow: hidden; background: var(--floor); color: var(--ink); }
  body.office-live.scene-ready .classic-fallback { display: none; }
  body.office-live.scene-ready #live-app { height: 100vh; height: 100dvh; display: flex; flex-direction: column; min-height: 0; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; padding: 10px 12px; background: color-mix(in srgb, var(--paper) 92%, transparent); }
  .brand { min-width: 0; }
  .brand h1 { margin: 0; font-size: 1.25rem; letter-spacing: -0.02em; }
  .status { margin: 2px 0 0; color: var(--muted); font-size: .92rem; min-height: 1.2em; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; }
  .toolbar button, .timelapse button, .panel button, .agent-card {
    font: inherit; color: var(--ink); background: var(--card); border: 1px solid var(--line); border-radius: 999px;
    width: auto; min-height: 44px; padding: 8px 14px; box-shadow: 0 1px 0 rgba(28, 25, 21, .04);
  }
  .toolbar button[aria-pressed="true"], .timelapse button[aria-pressed="true"] { background: var(--teal); color: #fffdf8; border-color: var(--teal); }
  button:focus-visible, a:focus-visible, input:focus-visible { outline: 3px solid var(--teal); outline-offset: 2px; }
  .banner { margin: 0 12px 8px; padding: 10px 12px; border-radius: 12px; background: color-mix(in srgb, var(--brass) 22%, var(--paper)); }
  .stage { position: relative; flex: 1; min-height: 220px; display: flex; }
  .viewport { position: relative; flex: 1; min-width: 0; touch-action: none; overflow: hidden; }
  .viewport canvas { display: block; width: 100%; height: 100%; }
  .tag, .budget-tag {
    position: absolute; transform: translate(-50%, -100%); pointer-events: none; white-space: nowrap;
    background: var(--card); color: var(--ink); border: 1px solid var(--line); border-radius: 999px;
    padding: 1px 6px; font-size: 12px; font-weight: 650; line-height: 1.15; box-shadow: var(--shadow);
  }
  .budget-tag { transform: translate(-50%, 8px); background: var(--teal); color: #fffdf8; border-color: transparent; }
  .tag { pointer-events: auto; cursor: pointer; }
  .panel {
    position: absolute; top: 0; right: 0; bottom: 0; width: min(380px, 100%); overflow: auto; z-index: 4;
    background: var(--paper); color: var(--ink); border-left: 1px solid var(--line); box-shadow: var(--shadow); padding: 12px 14px 20px;
  }
  .panel-bar { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
  .panel h2 { margin: 0; font-size: 1.15rem; }
  .panel dl { display: grid; grid-template-columns: 7.5rem 1fr; gap: 4px 8px; margin: 8px 0 12px; }
  .panel dt { color: var(--muted); }
  .panel dd { margin: 0; overflow-wrap: anywhere; }
  .timelapse { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 12px; background: color-mix(in srgb, var(--paper) 94%, transparent); }
  .timelapse label { display: flex; flex: 1 1 180px; align-items: center; gap: 8px; min-width: 0; }
  .timelapse input[type="range"] { flex: 1; min-width: 80px; accent-color: var(--teal); }
  #timelapse-caption { flex: 1 1 220px; overflow-wrap: anywhere; color: var(--muted); }
  .speeds { display: flex; gap: 6px; }
  .cards { display: flex; gap: 8px; overflow-x: auto; padding: 8px 12px 12px; scroll-snap-type: x proximity; }
  .agent-card { display: grid; grid-template-columns: 36px 1fr; gap: 1px 8px; align-items: center; min-width: 176px; max-width: 220px; min-height: 0; padding: 6px 10px; text-align: left; border-radius: 14px; scroll-snap-align: start; }
  .agent-card .avatar { grid-row: span 4; width: 36px; height: 36px; border-radius: 12px; align-self: center; box-shadow: inset 0 0 0 3px rgba(255,255,255,.35); }
  .agent-card .role { font-weight: 750; font-size: .9rem; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .agent-card .chip { justify-self: start; font-size: .72rem; font-weight: 700; line-height: 1.2; padding: 1px 7px; border-radius: 999px; }
  .agent-card .chip-working { background: #2f7f7a; color: #fffdf8; }
  .agent-card .chip-waiting { background: #b8893b; color: #1c1915; }
  .agent-card .chip-failed { background: #a64b45; color: #fffdf8; }
  .agent-card .chip-done { background: #2f6f4e; color: #fffdf8; }
  .agent-card .chip-idle { background: #e4d3c0; color: #1c1915; }
  .agent-card .chip-walking { background: #3e6b8a; color: #fffdf8; }
  body.office-live[data-theme="dark"] .agent-card .chip-idle { background: #4a433a; color: #f3eee6; }
  .agent-card .task { color: var(--muted); font-size: .78rem; line-height: 1.2; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .agent-card .usage { color: var(--muted); font-size: .7rem; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .agent-card[aria-current="true"] { border-color: var(--teal); box-shadow: 0 0 0 2px color-mix(in srgb, var(--teal) 45%, transparent); }
  body.office-live.scene-ready.show-records #classic-view {
    display: block !important; position: fixed; left: 0; right: 0; bottom: 0; max-height: 72vh; overflow: auto; z-index: 8;
    margin: 0; padding: 16px; background: #fffdf8; border-radius: 20px 20px 0 0; box-shadow: var(--shadow);
  }
  body.office-live.scene-ready.show-records #classic-view .building { display: none; }
  @media (max-width: 720px) {
    .panel { width: 100%; border-left: 0; }
    .agent-card { min-width: 168px; }
    .brand h1 { font-size: 1.1rem; }
  }
  @media (prefers-reduced-motion: reduce) {
    body.office-live * { scroll-behavior: auto !important; transition: none !important; animation: none !important; }
  }
`;

export function liveOfficePage(classicHtml: string): string {
  const named = classicHtml
    .replace(/<title>[^<]*<\/title>/, `<title>AI Agents Company</title>\n<link rel="icon" href="/app-icon.png">`);
  const styled = named.replace("</style>", `${LIVE_OFFICE_CSS}\n</style>`);
  const opened = styled.replace(
    "<body>\n<main>",
    `<body class="office-live">\n<p class="classic-fallback"><a href="/classic">Classic view</a></p>\n<div id="live-app"></div>\n<main id="classic-view" hidden>`,
  );
  // the "is the company working?" badge (D-081) sits next to the scene
  return opened.replace("</body>", `<script type="module" src="/office-scene.js"></script>\n<script src="/status-badge.js" defer></script>\n</body>`);
}

function escapeText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
