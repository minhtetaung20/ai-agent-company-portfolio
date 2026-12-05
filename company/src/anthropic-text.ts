// The live text key uses its own name so that Claude Code never picks it up.
// ANTHROPIC_API_KEY is deliberately not read: setting it would switch Claude Code to paid API billing.
export const TEXT_RUN_KEY = "CAPY_TEXT_RUN_KEY";
export const ANTHROPIC_MODEL = "claude-sonnet-5-5";
export const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";
// Claude Sonnet 5.5 rejects {type: "disabled"}. {type: "between_tools"} is its lowest thinking setting:
// no extended thinking, so thinking does not use the per-role output caps. It is accepted at effort high or below.
export const ANTHROPIC_THINKING = { type: "between_tools" } as const;
export const ANTHROPIC_EFFORT = "high";

const FAILED = "the text provider call failed";
const MISSING = "the text provider secret is missing";
const MODEL = "the text model is not approved";
const CALL_TIMEOUT_MS = 30_000;
// Label values that carry no extra charge. Any other value (priority or batch tier, fast speed,
// a pinned region such as "us") is priced differently and fails closed as an unexpected charge.
const STANDARD_LABELS: Readonly<Record<string, string>> = {
  service_tier: "standard",
  speed: "standard",
  inference_geo: "global",
};
// Counts that are billed on top of input_tokens and output_tokens. They are accepted only when zero.
const ZERO_COUNTS = new Set(["cache_creation_input_tokens", "cache_read_input_tokens"]);
const ZERO_COUNT_OBJECTS = new Set(["cache_creation", "server_tool_use"]);

// Tokens the API reported for a reply that arrived (status 200) but was not kept.
// The call was billed, so the run records these tokens as a charge.
export type BilledUsage = {
  inputTokens: number;
  outputTokens: number;
};

// Every error raised after a 200 reply carries "billed": the usage the API returned, or undefined
// when the reply held no readable usage. An error raised before a reply arrived is a plain Error.
export class TextBudgetError extends Error {
  readonly billed: BilledUsage | undefined;

  constructor(billed?: BilledUsage) {
    super("the text run exceeded its ceiling");
    this.name = "TextBudgetError";
    this.billed = billed;
  }
}

export class TextTruncatedError extends Error {
  readonly billed: BilledUsage | undefined;

  constructor(billed?: BilledUsage) {
    super("failed: truncated");
    this.name = "TextTruncatedError";
    this.billed = billed;
  }
}

// A 200 reply that was refused, malformed, or named another model. Its message never holds reply text.
export class TextRejectedError extends Error {
  readonly billed: BilledUsage | undefined;

  constructor(message: string, billed: BilledUsage | undefined) {
    super(message);
    this.name = "TextRejectedError";
    this.billed = billed;
  }
}

class MalformedReplyError extends Error {
  constructor() {
    super(FAILED);
    this.name = "MalformedReplyError";
  }
}

export type AnthropicTransport = (request: {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
  // how long this call may take: longer answers need longer (D-080; 30 s cut the long shot plan)
  timeoutMs?: number;
}) => Promise<{ status: number; body: string }>;

// About 25 output tokens a second is a slow day; never under 30 s, never over 10 minutes.
export function callTimeoutMs(maxTokens: number): number {
  return Math.min(600_000, Math.max(CALL_TIMEOUT_MS, 30_000 + Math.ceil(maxTokens / 25) * 1000));
}

export type AnthropicResult = {
  text: string;
  inputTokens: number;
  outputTokens: number;
};

export function anthropicKeyConfigured(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env[TEXT_RUN_KEY];
  return typeof value === "string" && value.trim().length > 0;
}

export function platformTransport(): AnthropicTransport {
  const send = globalThis["fetch"] as typeof fetch;
  return async (request) => {
    const response = await send(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(request.timeoutMs ?? CALL_TIMEOUT_MS),
    });
    return { status: response.status, body: await response.text() };
  };
}

export async function requestClaudeMessage(
  input: {
    apiKey: string;
    maxTokens: number;
    system: string;
    user: string;
    transport: AnthropicTransport;
    // One picture sent before the text (a receipt screenshot, D-076). PNG, JPEG or WebP, base64.
    image?: { mediaType: "image/png" | "image/jpeg" | "image/webp"; base64: string };
  },
): Promise<AnthropicResult> {
  if (input.apiKey.trim().length === 0) {
    throw new Error(MISSING);
  }
  if (!Number.isInteger(input.maxTokens) || input.maxTokens < 1) {
    throw new Error(FAILED);
  }
  if (input.image !== undefined && (!/^[A-Za-z0-9+/]+=*$/.test(input.image.base64) || input.image.base64.length > 7_000_000)) {
    throw new Error(FAILED);
  }
  const body = JSON.stringify({
    model: ANTHROPIC_MODEL,
    max_tokens: input.maxTokens,
    thinking: ANTHROPIC_THINKING,
    output_config: { effort: ANTHROPIC_EFFORT },
    system: input.system,
    messages: [{
      role: "user",
      content: input.image === undefined
        ? input.user
        : [{ type: "image", source: { type: "base64", media_type: input.image.mediaType, data: input.image.base64 } }, { type: "text", text: input.user }],
    }],
  });
  let response: { status: number; body: string };
  try {
    response = await input.transport({
      url: ANTHROPIC_URL,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "anthropic-version": ANTHROPIC_VERSION,
        "x-api-key": input.apiKey,
      },
      body,
      timeoutMs: callTimeoutMs(input.maxTokens),
    });
  } catch {
    throw new Error(FAILED);
  }
  if (response.status !== 200) {
    throw new Error(FAILED);
  }
  try {
    return readResult(response.body, input.maxTokens);
  } catch (error) {
    // The reply arrived, so the call was billed. Attach the usage it reported, read on its own,
    // so the run can record the charge even though the reply is not kept.
    const billed = billedUsage(response.body);
    if (error instanceof TextBudgetError) {
      throw new TextBudgetError(billed);
    }
    if (error instanceof TextTruncatedError) {
      throw new TextTruncatedError(billed);
    }
    if (error instanceof Error && error.message === MODEL) {
      throw new TextRejectedError(MODEL, billed);
    }
    throw new TextRejectedError(FAILED, billed);
  }
}

// Reads only usage.input_tokens and usage.output_tokens, without judging the rest of the reply.
function billedUsage(body: string): BilledUsage | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }
  const usage = (parsed as { usage?: unknown }).usage;
  if (usage === null || typeof usage !== "object" || Array.isArray(usage)) {
    return undefined;
  }
  const counts = usage as { input_tokens?: unknown; output_tokens?: unknown };
  if (!isCount(counts.input_tokens) || !isCount(counts.output_tokens)) {
    return undefined;
  }
  return { inputTokens: counts.input_tokens as number, outputTokens: counts.output_tokens as number };
}

function readResult(body: string, maxTokens: number): AnthropicResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new MalformedReplyError();
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new MalformedReplyError();
  }
  const record = parsed as { model?: unknown; content?: unknown; usage?: unknown; stop_reason?: unknown };
  if (record.model !== ANTHROPIC_MODEL) {
    throw new Error(MODEL);
  }
  // Usage is read first, so an unexpected charge is noticed even when the reply is otherwise unusable.
  const usage = readUsage(record.usage);
  if (record.stop_reason === "max_tokens") {
    throw new TextTruncatedError();
  }
  if (record.stop_reason !== "end_turn") {
    throw new MalformedReplyError();
  }
  if (usage.outputTokens > maxTokens) {
    throw new TextBudgetError();
  }
  const text = readText(record.content);
  return { text, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
}

function readText(content: unknown): string {
  if (!Array.isArray(content)) {
    throw new MalformedReplyError();
  }
  const parts: string[] = [];
  for (const item of content) {
    if (item === null || typeof item !== "object") {
      throw new MalformedReplyError();
    }
    const block = item as { type?: unknown; text?: unknown; thinking?: unknown; citations?: unknown };
    if (block.type === "thinking" && block.thinking === "") {
      // An empty thinking block carries no text. Skip it; its signature is not needed for one-turn calls.
      continue;
    }
    if (
      block.type !== "text"
      || typeof block.text !== "string"
      || block.text.length === 0
      || (block.citations !== undefined && block.citations !== null)
    ) {
      throw new MalformedReplyError();
    }
    parts.push(block.text);
  }
  if (parts.length === 0) {
    throw new MalformedReplyError();
  }
  return parts.join("");
}

function readUsage(usage: unknown): { inputTokens: number; outputTokens: number } {
  if (usage === null || typeof usage !== "object" || Array.isArray(usage)) {
    throw new MalformedReplyError();
  }
  const record = usage as Record<string, unknown>;
  if (!isCount(record.input_tokens) || !isCount(record.output_tokens)) {
    throw new MalformedReplyError();
  }
  const outputTokens = record.output_tokens as number;
  for (const [key, value] of Object.entries(record)) {
    if (key === "input_tokens" || key === "output_tokens") {
      continue;
    }
    if (ZERO_COUNTS.has(key)) {
      requireZero(value);
    } else if (ZERO_COUNT_OBJECTS.has(key)) {
      requireZeroCounts(value);
    } else if (key in STANDARD_LABELS) {
      requireLabel(value, STANDARD_LABELS[key] as string);
    } else if (key === "output_tokens_details") {
      readOutputDetails(value, outputTokens);
    } else {
      // An unknown field is accepted only when it is empty or zero.
      requireZero(value);
    }
  }
  return { inputTokens: record.input_tokens as number, outputTokens };
}

// thinking_tokens is a share of output_tokens, not an extra charge. It must fit inside output_tokens.
function readOutputDetails(value: unknown, outputTokens: number): void {
  if (value === null || value === undefined) {
    return;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new MalformedReplyError();
  }
  for (const [key, detail] of Object.entries(value as Record<string, unknown>)) {
    if (key === "thinking_tokens") {
      if (!isCount(detail) || (detail as number) > outputTokens) {
        throw new MalformedReplyError();
      }
      continue;
    }
    requireZero(detail);
  }
}

function requireZero(value: unknown): void {
  if (value === null || value === undefined || value === 0) {
    return;
  }
  if (typeof value === "number" && value < 0) {
    throw new MalformedReplyError();
  }
  throw new TextBudgetError();
}

function requireZeroCounts(value: unknown): void {
  if (value === null || value === undefined) {
    return;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new TextBudgetError();
  }
  for (const count of Object.values(value as Record<string, unknown>)) {
    requireZero(count);
  }
}

function requireLabel(value: unknown, allowed: string): void {
  if (value === null || value === undefined || value === allowed) {
    return;
  }
  throw new TextBudgetError();
}

function isCount(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 0;
}
