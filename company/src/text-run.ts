import { createHash } from "node:crypto";

import {
  TEXT_RUN_KEY,
  ANTHROPIC_MODEL,
  TextBudgetError,
  TextRejectedError,
  TextTruncatedError,
  anthropicKeyConfigured,
  requestClaudeMessage,
  type AnthropicTransport,
} from "./anthropic-text.ts";
import { capyEpisodeSections, type EpisodeSection } from "./capy-episode.ts";
import { TEXT_AGENTS, type TextAgentId } from "./text-agent.ts";

export const TEXT_RUN_MODE = "TEXT_RUN_MODE";
export const LIVE_TEXT_RUN = "live";
export const MOCK_PROVIDER = "mock-text";
export const MOCK_MODEL = "mock-text-1";
export const LIVE_PROVIDER = "anthropic";
// Input tokens reserved per role in a quote. A resumed run may reserve less to fit the episode's room.
export const PER_ROLE_INPUT_TOKENS = 4000;
// When planning a run's input, a role that has not run yet is assumed to pass forward this share of its
// output cap. Measured kept outputs were 48% to 69% of their caps.
export const PLANNED_OUTPUT_SHARE = 0.7;
// Each episode (task) has one text ceiling, shared by every run and resume for it.
export const EPISODE_TEXT_CEILING = "0.12";
// Per-call max_tokens. The heavy roles return fixed rows and have more room. Total 5,750 output tokens.
// A full run reserves input up to what fits the episode's 0.12 USD: (120,000 - 57,500) / 2 = 31,250 tokens.
export const ROLE_OUTPUT_TOKENS = {
  story_strategist: 600,
  script_writer: 800,
  storyboard_director: 1200,
  visual_prompt_designer: 1200,
  voice_audio_producer: 700,
  video_editor: 400,
  continuity_qa_reviewer: 600,
  cost_controller: 250,
} as const satisfies Record<TextAgentId, number>;
export const MAX_TEXT_OUTPUT_TOKENS = TEXT_AGENTS.reduce((sum, agent) => sum + ROLE_OUTPUT_TOKENS[agent], 0);
// The word limit each role is told. Prose roles use about 55% of their cap at 1.3 tokens per word.
// Fixed-row roles get a backstop word limit well inside their cap; the row format does the real work.
export const ROLE_WORD_LIMITS = {
  story_strategist: 250,
  script_writer: 350,
  storyboard_director: 360,
  visual_prompt_designer: 330,
  voice_audio_producer: 260,
  video_editor: 150,
  continuity_qa_reviewer: 240,
  cost_controller: 100,
} as const satisfies Record<TextAgentId, number>;
// The fixed headings each role must use, in order.
export const ROLE_HEADINGS = {
  story_strategist: ["Hook", "Story spine", "Emotional turn", "Final beat"],
  script_writer: ["Narration lines with seconds", "On-screen text"],
  storyboard_director: ["Shots", "Continuity notes"],
  visual_prompt_designer: ["Character reference", "Style reference", "Shot prompts"],
  voice_audio_producer: ["Voice", "Lines", "Music and sound"],
  video_editor: ["Timeline"],
  continuity_qa_reviewer: ["Passes", "Problems", "Fixes"],
  cost_controller: ["Paid steps still needed", "Ways to stay under budget"],
} as const satisfies Record<TextAgentId, readonly string[]>;
// Rows in each fixed-row section: one per shot, matching the script's narration lines.
export const SHOT_ROWS = 8;
// Extra format rules for some roles. They are part of the role's settings.
export const ROLE_FORMAT = {
  story_strategist: [
    "Under Hook, write a short hook of at most 3 sentences. No shots, camera directions, timings, or storyboard anywhere in this section.",
  ],
  script_writer: [],
  storyboard_director: [
    `Under Shots, write exactly ${SHOT_ROWS} rows, one per line, numbered 1 to ${SHOT_ROWS}, each in this form: # | seconds | character action (max 10 words) | environment motion (max 8 words) | camera (max 4 words) | caption (max 8 words).`,
    "Nothing else under Shots. Under Continuity notes, at most 3 short lines.",
  ],
  visual_prompt_designer: [
    "Under Character reference, at most 50 words. Under Style reference, at most 40 words.",
    `Under Shot prompts, write exactly ${SHOT_ROWS} rows, one per line, numbered 1 to ${SHOT_ROWS}, each in this form: # | prompt (max 25 words). Nothing else under Shot prompts.`,
  ],
  voice_audio_producer: [
    "Under Voice, at most 30 words.",
    `Under Lines, write exactly ${SHOT_ROWS} rows, one per line, numbered 1 to ${SHOT_ROWS}, each in this form: # | seconds | narration line | delivery note (max 6 words). Nothing else under Lines.`,
    "Under Music and sound, at most 3 short lines.",
  ],
  video_editor: [
    `Under Timeline, write exactly ${SHOT_ROWS} rows, one per line, numbered 1 to ${SHOT_ROWS}, each in this form: # | in-out seconds | transition (max 4 words) | caption (max 8 words). Nothing else.`,
  ],
  continuity_qa_reviewer: [
    "The whole answer is at most 14 short lines. No preamble, no summary, no restating the shots.",
    "Under Passes, at most 6 lines of at most 8 words each.",
    "Under Problems, at most 4 lines, each in this form: shot # | problem (max 12 words). Write None if there are none.",
    "Under Fixes, one line per problem, each in this form: shot # | fix (max 12 words). Check every character description against the series bible.",
  ],
  cost_controller: [],
} as const satisfies Record<TextAgentId, readonly string[]>;
export const BRIEF_HEADER = "Owner's brief — the only true facts; do not invent major life events beyond it.";
export const BIBLE_HEADER = "Series bible — fixed facts for every episode of this channel; follow them exactly.";
// Roles whose output depends on the series bible. A changed bible gives these roles a new fingerprint, so
// they run again. Every role still receives the bible in its prompt.
export const BIBLE_ROLES: readonly TextAgentId[] = ["visual_prompt_designer", "continuity_qa_reviewer"];
export const TEXT_COST_CURRENCY = "USD";

const INPUT_MICROS_PER_TOKEN = 2n;
const OUTPUT_MICROS_PER_TOKEN = 10n;
const MICROS_PER_CENT = 10_000n;
// Stored outputs are split into parts that fit the 280-character artifact body. The prefix length assumes
// a two-digit part count, so every part fits whatever the count.
const BODY_LIMIT = 280;
const MAX_PARTS = 99;

const MISMATCH = "this text run is not approved";
const USED = "this text run approval was already used";
const SECRET = "the text provider secret is missing";
const COST = "the cost ceiling stopped the text run";
const INPUT = "the input token ceiling stopped the text run";
const OUTPUT = "the output token ceiling stopped the text run";
const FAILED = "the text run stopped on a failed role";
const NO_TARGET = "the episode target is missing";
const NO_ROOM = "the remaining roles do not fit in the episode's text ceiling";

// The channel's series bible as the owner saved it.
export type SeriesBible = {
  bibleId: string;
  text: string;
};

export type TextRunMode = "mock" | "live";

// The episode a text run is for, as the owner saved it: number, title, and the brief with its only true facts.
export type EpisodeTarget = {
  targetId: string;
  episodeNumber: number;
  episodeTitle: string;
  brief: string;
};

export function episodeLabel(target: Pick<EpisodeTarget, "episodeNumber" | "episodeTitle">): string {
  return `Chapter ${target.episodeNumber}, "${target.episodeTitle}"`;
}

// A finished role reused by this run: its stored text, and whether it was found under the current
// role marker or under the older whole-package marker.
export type ReusedRole = {
  agent: string;
  text: string;
  source: "role" | "legacy";
};

export type TextRunQuote = {
  mode: TextRunMode;
  provider: string;
  model: string;
  maxInputTokens: number;
  maxOutputTokens: number;
  ceiling: string;
  charged: string;
  currency: typeof TEXT_COST_CURRENCY;
  packageId: string;
  exactAction: string;
  expected: string;
  taskId: string;
  sections: readonly EpisodeSection[];
  target: EpisodeTarget | null;
  // Roles already written for this target with unchanged settings. They are not run again.
  reused: readonly ReusedRole[];
  // Roles this run will write, in order.
  remaining: readonly string[];
  // Each role's fingerprint: its target and its own settings. A stored output carries it.
  roleFingerprints: Readonly<Record<string, string>>;
  // False when the remaining roles do not fit in the episode's room. Such a quote cannot be approved.
  fits: boolean;
  bible: SeriesBible | null;
  // Planned input for the remaining roles, from the real prompt sizes (see plannedInputTokens).
  plannedInputTokens: number;
  // When it does not fit: the micros missing from the episode's room for this run. Zero when it fits.
  shortfallMicros: bigint;
};

export type TextRunApproval = {
  requestId: string;
  provider: string;
  model: string;
  maxInputTokens: number;
  maxOutputTokens: number;
  ceiling: string;
  charged: string;
  currency: string;
  packageId: string;
  exactAction: string;
};

export type TextRunOutput = EpisodeSection & {
  reservedMicros: bigint;
  // The tokens the API reported for this role. Zero in mock mode.
  inputTokens: number;
  outputTokens: number;
};

// The tokens a reply reported when it was billed but not kept, and which role it was for.
export type BilledReply = {
  agent: string;
  stage: EpisodeSection["stage"];
  inputTokens: number | null;
  outputTokens: number | null;
  reason: string;
};

export type TextRunResult = {
  status: "complete" | "partial" | "blocked" | "failed";
  reason?: string;
  produced: TextRunOutput[];
  overBudget?: boolean;
  // Cost of a reply that arrived and was billed but was not kept (truncated, refused, malformed).
  billedMicros?: bigint;
  billedReply?: BilledReply;
};

const SYSTEM_PROMPT = [
  "You write one section of a planning package for a short vertical Capy Chapters episode.",
  "Use exactly the headings you are given, in order, each on its own line, followed by short plain-text lines.",
  "Stay under the word limit you are given. A longer answer is cut off and lost.",
  "No preamble, no closing remarks, no Markdown tables.",
  "The owner's brief holds the only true facts. Do not invent major life events beyond it.",
  "Do not present an illustration as a biography.",
].join(" ");
const USER_RULES = "Vertical 9:16. Target 45-75 seconds. Character action and environment motion are required. A camera zoom or pan over a still image does not qualify. Do not invent major life events.";

// Role settings as they were when outputs were marked with one whole-package id (D-031, D-032).
// Kept only to recognize those stored outputs: a role is reused from them when its settings then
// match its settings now.
const LEGACY_CAPS = {
  story_strategist: 600,
  script_writer: 800,
  storyboard_director: 900,
  visual_prompt_designer: 900,
  voice_audio_producer: 450,
  video_editor: 500,
  continuity_qa_reviewer: 400,
  cost_controller: 250,
} as const;
const LEGACY_WORDS = {
  story_strategist: 250,
  script_writer: 350,
  storyboard_director: 400,
  visual_prompt_designer: 400,
  voice_audio_producer: 200,
  video_editor: 220,
  continuity_qa_reviewer: 180,
  cost_controller: 100,
} as const;
const LEGACY_HEADINGS = {
  story_strategist: ["Hook", "Story spine", "Emotional turn", "Final beat"],
  script_writer: ["Narration lines with seconds", "On-screen text"],
  storyboard_director: ["Shots: number, seconds, character motion, environment motion, camera", "Continuity notes"],
  visual_prompt_designer: ["Character reference", "Style reference", "Shot prompts"],
  voice_audio_producer: ["Narration voice", "Music and sound", "Caption notes"],
  video_editor: ["Timeline", "Captions", "Transitions"],
  continuity_qa_reviewer: ["Passes", "Problems", "Fixes"],
  cost_controller: ["Paid steps still needed", "Ways to stay under budget"],
} as const;

type RoleSettings = {
  cap: number;
  words: number;
  headings: readonly string[];
  format: readonly string[];
};

function roleSettings(agent: TextAgentId): RoleSettings {
  return { cap: ROLE_OUTPUT_TOKENS[agent], words: ROLE_WORD_LIMITS[agent], headings: ROLE_HEADINGS[agent], format: ROLE_FORMAT[agent] };
}

function legacyRoleSettings(agent: TextAgentId): RoleSettings {
  return { cap: LEGACY_CAPS[agent], words: LEGACY_WORDS[agent], headings: LEGACY_HEADINGS[agent], format: [] };
}

type QuoteContext = { mode: TextRunMode; provider: string; model: string; target: EpisodeTarget | null; bible?: SeriesBible | null };

// A role's fingerprint covers what decides its output: model, shared prompt rules, the episode target,
// and the role's own settings, plus the series bible for the roles that depend on it. Another role's
// settings do not change it.
function roleFingerprint(context: QuoteContext, agent: TextAgentId, settings: RoleSettings): string {
  const usesBible = BIBLE_ROLES.includes(agent);
  return createHash("sha256")
    .update(JSON.stringify({
      mode: context.mode,
      provider: context.provider,
      model: context.model,
      system: SYSTEM_PROMPT,
      rules: USER_RULES,
      briefHeader: BRIEF_HEADER,
      target: context.target,
      agent,
      settings,
      ...(usesBible ? { bibleHeader: BIBLE_HEADER, bible: context.bible?.text ?? null } : {}),
    }))
    .digest("hex")
    .slice(0, 12);
}

// The whole-package id that D-031/D-032 runs stamped on their outputs, rebuilt from the same inputs.
export function legacyPackageId(context: QuoteContext & { target: EpisodeTarget }): string {
  const story = `${episodeLabel(context.target)}.`;
  const target = {
    targetId: context.target.targetId,
    episodeNumber: context.target.episodeNumber,
    episodeTitle: context.target.episodeTitle,
    brief: context.target.brief,
  };
  return createHash("sha256")
    .update(JSON.stringify({
      story,
      mode: context.mode,
      provider: context.provider,
      model: context.model,
      maxInputTokens: 32000,
      maxOutputTokens: 4800,
      ceiling: "0.12",
      system: SYSTEM_PROMPT,
      rules: USER_RULES,
      sections: capyEpisodeSections(story),
      caps: LEGACY_CAPS,
      words: LEGACY_WORDS,
      headings: LEGACY_HEADINGS,
      briefHeader: BRIEF_HEADER,
      target,
    }))
    .digest("hex")
    .slice(0, 12);
}

export function textRunMode(env: Readonly<Record<string, string | undefined>>): TextRunMode {
  if (env[TEXT_RUN_MODE] !== LIVE_TEXT_RUN || !anthropicKeyConfigured(env)) {
    return "mock";
  }
  return "live";
}

function outputLabel(mode: TextRunMode): string {
  return mode === "mock" ? "Mock output" : "Claude output";
}

// Finds the roles already written for this target whose settings are unchanged, with their full text.
// Current outputs carry "role <fingerprint>. part i/n."; older outputs carry "package <id>." and are
// used only for roles whose settings did not change since then.
export function storedOutputs(
  outputs: readonly { agent: string; body: string }[],
  context: QuoteContext,
): Map<string, ReusedRole> {
  const found = new Map<string, ReusedRole>();
  const label = outputLabel(context.mode);
  const legacy = context.target === null ? undefined : legacyPackageId({ ...context, target: context.target });
  const sections = new Map(capyEpisodeSections("").map((section) => [section.agent, section.title]));
  for (const agent of TEXT_AGENTS) {
    const mine = outputs.filter((item) => item.agent === agent).map((item) => item.body);
    const current = assembleParts(mine, `${label}. role ${roleFingerprint(context, agent, roleSettings(agent))}. `);
    if (current !== undefined) {
      found.set(agent, { agent, text: current, source: "role" });
      continue;
    }
    const unchanged = JSON.stringify(roleSettings(agent)) === JSON.stringify(legacyRoleSettings(agent));
    if (legacy !== undefined && unchanged) {
      const old = assembleLegacy(mine, `${label}. package ${legacy}. `, sections.get(agent) ?? "");
      if (old !== undefined) {
        found.set(agent, { agent, text: old, source: "legacy" });
      }
    }
  }
  return found;
}

// The last complete set of parts under this prefix, joined exactly as written.
function assembleParts(bodies: readonly string[], prefix: string): string | undefined {
  let group: string[] = [];
  let expected = 0;
  let complete: string | undefined;
  for (const body of bodies) {
    if (!body.startsWith(prefix)) {
      continue;
    }
    const match = /^part (\d{1,2})\/(\d{1,2})\. /.exec(body.slice(prefix.length));
    if (match === null) {
      continue;
    }
    const index = Number(match[1]);
    const count = Number(match[2]);
    const content = body.slice(prefix.length + match[0].length);
    if (index === 1) {
      group = [content];
      expected = count;
    } else if (count === expected && index === group.length + 1) {
      group.push(content);
    } else {
      group = [];
      expected = 0;
      continue;
    }
    if (group.length === expected) {
      complete = group.join("");
      group = [];
      expected = 0;
    }
  }
  return complete;
}

// Older outputs: parts were trimmed and the first began with "<title>. ". A space that fell on a part
// boundary is lost in those records; the text is joined as stored.
function assembleLegacy(bodies: readonly string[], prefix: string, title: string): string | undefined {
  const parts = bodies.filter((body) => body.startsWith(prefix)).map((body) => body.slice(prefix.length));
  if (parts.length === 0) {
    return undefined;
  }
  const joined = parts.join("");
  const lead = `${title}. `;
  return joined.startsWith(lead) ? joined.slice(lead.length) : joined;
}

export function quoteTextRun(input: {
  env: Readonly<Record<string, string | undefined>>;
  taskId: string;
  // Used only when no target is saved yet (a preview). A saved target supplies the episode instead.
  story?: string;
  // The task's stored artifact bodies, to find roles that can be reused.
  outputs?: readonly { agent: string; body: string }[];
  // The episode's remaining text room in micros. A resumed run reserves less input to fit it.
  roomMicros?: bigint;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  target?: EpisodeTarget | null;
  bible?: SeriesBible | null;
}): TextRunQuote {
  const mode = textRunMode(input.env);
  const provider = mode === "mock" ? MOCK_PROVIDER : LIVE_PROVIDER;
  const model = mode === "mock" ? MOCK_MODEL : ANTHROPIC_MODEL;
  const target = input.target ?? null;
  const bible = input.bible ?? null;
  const context: QuoteContext = { mode, provider, model, target, bible };
  const story = target === null ? input.story ?? "No episode is chosen yet." : `${episodeLabel(target)}.`;
  const sections = capyEpisodeSections(story);
  const stored = target === null ? new Map<string, ReusedRole>() : storedOutputs(input.outputs ?? [], context);
  const reused = TEXT_AGENTS.flatMap((agent) => {
    const role = stored.get(agent);
    return role === undefined ? [] : [role];
  });
  const remaining = TEXT_AGENTS.filter((agent) => !stored.has(agent));
  const roleFingerprints = Object.fromEntries(TEXT_AGENTS.map((agent) => [agent, roleFingerprint(context, agent, roleSettings(agent))]));
  // This run reserves output for its remaining roles' caps. It reserves input for the larger of 4,000
  // tokens per remaining role and the planned input (from the real prompt sizes), reduced when needed to
  // fit the episode's room. If the reduced reserve is below the planned input, the run does not fit, and
  // shortfallMicros says how much room is missing.
  const maxOutputTokens = input.maxOutputTokens ?? remaining.reduce((sum, agent) => sum + ROLE_OUTPUT_TOKENS[agent], 0);
  const planned = target === null ? 0 : plannedInputTokens({ sections, reused: stored, target, bible });
  let maxInputTokens = input.maxInputTokens ?? Math.max(PER_ROLE_INPUT_TOKENS * remaining.length, planned);
  let fits = true;
  let shortfallMicros = 0n;
  // Without a stated room, a quote is held to a fresh episode's full ceiling.
  const roomMicros = input.roomMicros ?? parseMicros(EPISODE_TEXT_CEILING);
  if (input.maxInputTokens === undefined && remaining.length > 0) {
    const outputMicros = BigInt(maxOutputTokens) * OUTPUT_MICROS_PER_TOKEN;
    if (reservedMicros(maxInputTokens, maxOutputTokens) > roomMicros) {
      const room = roomMicros - outputMicros;
      maxInputTokens = room > 0n ? Number(room / INPUT_MICROS_PER_TOKEN) : 0;
    }
    fits = maxInputTokens >= planned;
    if (!fits) {
      shortfallMicros = reservedMicros(planned, maxOutputTokens) - roomMicros;
    }
  }
  const ceilingMicros = reservedMicros(maxInputTokens, maxOutputTokens);
  const ceiling = moneyFromMicros(ceilingMicros);
  const charged = mode === "mock" || remaining.length === 0 ? "0.00" : ceiling;
  // The package covers this run's limits, the target, and every role's fingerprint, and records which
  // roles are reused. Changing any of them gives a new package id and invalidates an earlier approval.
  const packageId = createHash("sha256")
    .update(JSON.stringify({
      story,
      mode,
      provider,
      model,
      maxInputTokens,
      maxOutputTokens,
      ceiling,
      charged,
      target,
      bible,
      roles: roleFingerprints,
      reused: reused.map((role) => [role.agent, role.source]),
    }))
    .digest("hex")
    .slice(0, 12);
  const exactAction = `Text run ${mode} ${provider} ${model} in ${maxInputTokens} out ${maxOutputTokens} ceiling ${ceiling} ${TEXT_COST_CURRENCY} charge ${charged} ${TEXT_COST_CURRENCY} roles ${remaining.length} reused ${reused.length} package ${packageId} target ${target?.targetId ?? "none"} task ${input.taskId}`;
  return {
    mode,
    provider,
    model,
    maxInputTokens,
    maxOutputTokens,
    ceiling,
    charged,
    currency: TEXT_COST_CURRENCY,
    packageId,
    exactAction,
    expected: remaining.length === TEXT_AGENTS.length
      ? "eight local text sections for one episode"
      : `${remaining.length} remaining text sections; ${reused.length} reused`,
    taskId: input.taskId,
    sections,
    target,
    reused,
    remaining,
    roleFingerprints,
    fits,
    bible,
    plannedInputTokens: planned,
    shortfallMicros,
  };
}

// The input a run is planned to use: each remaining role's real prompt (system prompt, brief, bible, rules,
// and the sections before it), counted conservatively. A reused role passes forward its stored text; a role
// that has not run yet is assumed to pass forward PLANNED_OUTPUT_SHARE of its output cap.
export function plannedInputTokens(input: {
  sections: readonly EpisodeSection[];
  reused: ReadonlyMap<string, ReusedRole>;
  target: EpisodeTarget | null;
  bible: SeriesBible | null;
}): number {
  let total = 0;
  const prior: EpisodeSection[] = [];
  const shape = { packageId: "000000000000", target: input.target, bible: input.bible };
  for (const section of input.sections) {
    const kept = input.reused.get(section.agent);
    if (kept !== undefined) {
      prior.push({ ...section, text: kept.text });
      continue;
    }
    total += promptTokens(`${SYSTEM_PROMPT}
${rolePrompt(shape, section, prior)}`);
    const plannedTokens = Math.ceil(ROLE_OUTPUT_TOKENS[section.agent as TextAgentId] * PLANNED_OUTPUT_SHARE);
    prior.push({ ...section, text: "x".repeat(Math.ceil(plannedTokens * TOKEN_BYTES)) });
  }
  return total;
}

// Every run, mock or live, needs a saved episode target: number, title, and a non-empty brief.
export function textRunNeedsTarget(quote: Pick<TextRunQuote, "target">): boolean {
  return quote.target === null
    || quote.target.brief.trim().length === 0
    || quote.target.episodeTitle.trim().length === 0;
}

// Complete when every role is already written for this target with unchanged settings.
export function textRunComplete(quote: Pick<TextRunQuote, "remaining">): boolean {
  return quote.remaining.length === 0;
}

export async function runTextRoles(input: {
  quote: TextRunQuote;
  approval: TextRunApproval;
  remainingMicros: bigint;
  usedRequestIds: readonly string[];
  apiKey?: string;
  transport?: AnthropicTransport;
  onRole?: (role: TextRunOutput) => void;
}): Promise<TextRunResult> {
  if (!approvalMatches(input.approval, input.quote) || input.usedRequestIds.includes(input.approval.requestId)) {
    return {
      status: "blocked",
      reason: input.usedRequestIds.includes(input.approval.requestId) ? USED : MISMATCH,
      produced: [],
    };
  }
  if (textRunNeedsTarget(input.quote)) {
    return { status: "blocked", reason: NO_TARGET, produced: [] };
  }
  if (!input.quote.fits) {
    return { status: "blocked", reason: NO_ROOM, produced: [] };
  }
  const reused = new Map(input.quote.reused.map((role) => [role.agent, role.text]));
  const authorized = input.quote.mode === "mock" ? 0n : parseMicros(input.quote.charged);
  let spent = 0n;
  let usedInput = 0;
  let usedOutput = 0;
  const produced: TextRunOutput[] = [];
  const prior: EpisodeSection[] = [];
  for (const section of input.quote.sections) {
    const kept = reused.get(section.agent);
    if (kept !== undefined) {
      // A reused role is passed forward with the text it actually wrote.
      prior.push({ ...section, text: kept });
      continue;
    }
    const agent = section.agent as TextAgentId;
    const prompt = rolePrompt(input.quote, section, prior);
    const billedInput = promptTokens(`${SYSTEM_PROMPT}\n${prompt}`);
    if (usedInput + billedInput > input.quote.maxInputTokens) {
      return { status: "partial", reason: INPUT, produced };
    }
    if (input.quote.mode === "live") {
      const callCap = ROLE_OUTPUT_TOKENS[agent];
      const outputRoom = input.quote.maxOutputTokens - usedOutput;
      const moneyRoom = authorized - spent < input.remainingMicros - spent ? authorized - spent : input.remainingMicros - spent;
      const inputCost = BigInt(billedInput) * INPUT_MICROS_PER_TOKEN;
      const outputBudget = moneyRoom > inputCost ? Number((moneyRoom - inputCost) / OUTPUT_MICROS_PER_TOKEN) : 0;
      const maxTokens = Math.min(outputRoom, callCap, outputBudget);
      if (maxTokens < 1 || spent + reservedMicros(billedInput, maxTokens) > authorized || spent + reservedMicros(billedInput, maxTokens) > input.remainingMicros) {
        return { status: "partial", reason: maxTokens < 1 && outputRoom < 1 ? OUTPUT : COST, produced };
      }
      if (input.apiKey === undefined || input.transport === undefined) {
        return { status: "blocked", reason: SECRET, produced };
      }
      try {
        const result = await requestClaudeMessage({
          apiKey: input.apiKey,
          maxTokens,
          system: SYSTEM_PROMPT,
          user: prompt,
          transport: input.transport,
        });
        const nextInput = usedInput + result.inputTokens;
        const nextOutput = usedOutput + result.outputTokens;
        const actual = reservedMicros(result.inputTokens, result.outputTokens);
        if (nextInput > input.quote.maxInputTokens || nextOutput > input.quote.maxOutputTokens || spent + actual > authorized || spent + actual > input.remainingMicros) {
          return {
            status: "partial",
            reason: COST,
            produced,
            overBudget: true,
            billedReply: billedReply(section, result.inputTokens, result.outputTokens, COST),
          };
        }
        const role = remember(section, result.text, actual, result.inputTokens, result.outputTokens);
        produced.push(role);
        prior.push(role);
        usedInput = nextInput;
        usedOutput = nextOutput;
        spent += actual;
        input.onRole?.(role);
      } catch (error) {
        const responded = error instanceof TextTruncatedError || error instanceof TextBudgetError || error instanceof TextRejectedError;
        if (!responded) {
          // No reply arrived (network error, timeout, or a non-200 status). Nothing was billed.
          return { status: "partial", reason: FAILED, produced };
        }
        // A reply arrived, so the call was billed. Record the usage it reported. When the usage is
        // unreadable, or the charge is above the remaining ceiling, the whole remaining ceiling is
        // treated as used (fail closed).
        const billed = error.billed === undefined ? undefined : reservedMicros(error.billed.inputTokens, error.billed.outputTokens);
        const overBudget = error instanceof TextBudgetError
          || billed === undefined
          || spent + billed > authorized
          || spent + billed > input.remainingMicros;
        const reason = error instanceof TextTruncatedError ? "failed: truncated" : error instanceof TextBudgetError ? COST : FAILED;
        const charge = {
          ...(billed === undefined ? {} : { billedMicros: billed }),
          ...(overBudget ? { overBudget: true } : {}),
          billedReply: billedReply(section, error.billed?.inputTokens ?? null, error.billed?.outputTokens ?? null, reason),
        };
        return { status: error instanceof TextTruncatedError ? "failed" : "partial", reason, produced, ...charge };
      }
      continue;
    }
    const text = section.text;
    const outputTokens = promptTokens(text);
    if (usedOutput + outputTokens > input.quote.maxOutputTokens) {
      return { status: "partial", reason: OUTPUT, produced };
    }
    const role = remember(section, text, 0n, 0, 0);
    produced.push(role);
    prior.push(role);
    usedOutput += outputTokens;
    input.onRole?.(role);
  }
  const finished = input.quote.reused.length + produced.length;
  return { status: finished === input.quote.sections.length ? "complete" : "partial", produced };
}

function billedReply(section: EpisodeSection, inputTokens: number | null, outputTokens: number | null, reason: string): BilledReply {
  return { agent: section.agent, stage: section.stage, inputTokens, outputTokens, reason };
}

function remember(section: EpisodeSection, text: string, reservedMicros: bigint, inputTokens: number, outputTokens: number): TextRunOutput {
  return { ...section, text, reservedMicros, inputTokens, outputTokens };
}

export function rolePrompt(
  quote: Pick<TextRunQuote, "packageId" | "target"> & { bible?: SeriesBible | null },
  section: EpisodeSection,
  prior: readonly EpisodeSection[],
): string {
  const agent = section.agent as TextAgentId;
  const earlier = prior.map((item) => `${item.agent}: ${item.text}`).join("\n");
  return [
    `Package ${quote.packageId}. Role ${section.agent}: ${section.title}.`,
    `Episode: ${quote.target === null ? "(no episode chosen)" : episodeLabel(quote.target)}.`,
    BRIEF_HEADER,
    quote.target === null ? "(no brief recorded)" : quote.target.brief,
    BIBLE_HEADER,
    quote.bible === undefined || quote.bible === null ? "(no series bible saved)" : quote.bible.text,
    `Format rules: ${USER_RULES}`,
    `Word limit: at most ${ROLE_WORD_LIMITS[agent]} words in total. Stay under it.`,
    `Headings, in this order: ${ROLE_HEADINGS[agent].join("; ")}.`,
    ...ROLE_FORMAT[agent],
    `Previous sections: ${earlier.length === 0 ? "none" : `\n${earlier}`}`,
  ].join("\n");
}

export function reservedMicros(inputTokens: number, outputTokens: number): bigint {
  return BigInt(inputTokens) * INPUT_MICROS_PER_TOKEN + BigInt(outputTokens) * OUTPUT_MICROS_PER_TOKEN;
}

export function moneyFromMicros(micros: bigint): string {
  const cents = (micros + MICROS_PER_CENT - 1n) / MICROS_PER_CENT;
  return formatCents(cents);
}

// Splits a role's text into artifact bodies: "<label>. role <fingerprint>. part i/n. <text>". Nothing is
// trimmed, so joining the parts gives back the exact text. The title is stored in the artifact's title.
export function outputBodies(role: Pick<TextRunOutput, "text">, fingerprint: string, mode: TextRunMode): string[] {
  const label = `${outputLabel(mode)}. role ${fingerprint}. `;
  const room = BODY_LIMIT - `${label}part ${MAX_PARTS}/${MAX_PARTS}. `.length;
  const pieces: string[] = [];
  for (let at = 0; at < role.text.length; at += room) {
    pieces.push(role.text.slice(at, at + room));
  }
  if (pieces.length === 0) {
    pieces.push("(empty)");
  }
  if (pieces.length > MAX_PARTS) {
    throw new Error("the role output is too long to store");
  }
  return pieces.map((piece, index) => `${label}part ${index + 1}/${pieces.length}. ${piece}`);
}

// One line per role with the tokens the API reported, kept or not.
export function usageBody(input: {
  fingerprint: string;
  agent: string;
  inputTokens: number | null;
  outputTokens: number | null;
  outcome: string;
}): string {
  const cap = ROLE_OUTPUT_TOKENS[input.agent as TextAgentId];
  const tokens = input.inputTokens === null || input.outputTokens === null
    ? "usage unreadable"
    : `input ${input.inputTokens} output ${input.outputTokens}`;
  return `Token usage. role ${input.fingerprint}. ${input.agent}: ${tokens}, output cap ${cap}. ${input.outcome}.`;
}

export function formatCents(cents: bigint): string {
  const whole = cents / 100n;
  const fraction = cents % 100n;
  return `${whole}.${fraction.toString().padStart(2, "0")}`;
}

export function parseCents(amount: string): bigint {
  const [whole = "0", fraction = ""] = amount.split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
}

export function parseMicros(amount: string): bigint {
  return parseCents(amount) * MICROS_PER_CENT;
}

export function liveKey(env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (textRunMode(env) !== "live") {
    return undefined;
  }
  return env[TEXT_RUN_KEY];
}

function approvalMatches(approval: TextRunApproval, quote: TextRunQuote): boolean {
  return approval.provider === quote.provider
    && approval.model === quote.model
    && approval.maxInputTokens === quote.maxInputTokens
    && approval.maxOutputTokens === quote.maxOutputTokens
    && approval.ceiling === quote.ceiling
    && approval.charged === quote.charged
    && approval.currency === quote.currency
    && approval.packageId === quote.packageId
    && approval.exactAction === quote.exactAction;
}

// About 3 UTF-8 bytes per token was measured for English prompts; 2.5 leaves a margin. Burmese text uses
// 3 bytes per character, so it is counted as more tokens, which is also on the safe side.
const TOKEN_BYTES = 2.5;

export function promptTokens(text: string): number {
  return Math.max(1, Math.ceil(Buffer.byteLength(text, "utf8") / TOKEN_BYTES));
}
