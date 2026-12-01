import {
  continuity_qa_reviewer,
  cost_controller,
  script_writer,
  story_strategist,
  storyboard_director,
  video_editor,
  visual_prompt_designer,
  voice_audio_producer,
} from "./roles.ts";
import { TEXT_RUN_KEY } from "./anthropic-text.ts";

export const TEXT_PROVIDER_SECRET = TEXT_RUN_KEY;

export const TEXT_AGENTS = [
  story_strategist,
  script_writer,
  storyboard_director,
  visual_prompt_designer,
  voice_audio_producer,
  video_editor,
  continuity_qa_reviewer,
  cost_controller,
] as const;

export type TextAgentId = (typeof TEXT_AGENTS)[number];

export type TextSelection = {
  provider: string;
  model: string;
};

export type TextQuote = {
  agent: TextAgentId;
  requestId: string;
  provider: string;
  model: string;
  amount: string;
  currency: string;
  expected: string;
  alternatives: string;
  exactAction: string;
};

export type TextApproval = {
  requestId: string;
  provider: string;
  model: string;
  amount: string;
  currency: string;
  exactAction: string;
};

export type TextPreparation =
  | { adapter: "mock"; connected: false; quote: TextQuote }
  | { adapter: "real"; connected: false; quote: TextQuote; reason: "the real text provider is not connected" }
  | { adapter: "blocked"; connected: false; reason: string };

const MISSING_SECRET = "the text provider secret is missing";
const NOT_APPROVED = "this text call is not approved";
const OVER_BUDGET = "this quote exceeds the remaining channel budget";
const QUOTE_REQUIRED = "an exact quote is required";
const NOT_CONNECTED = "the real text provider is not connected";
const MONEY = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;

export type TextPreparationInput = {
  agent: TextAgentId;
  requestId: string;
  currency: string;
  selection?: TextSelection;
  secretConfigured: boolean;
  quotedAmount?: string;
  approval?: TextApproval;
  remainingCents: bigint;
};

export function textSecretConfigured(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env[TEXT_PROVIDER_SECRET];
  return typeof value === "string" && value.trim().length > 0;
}

export function resolveTextPreparation(input: TextPreparationInput): TextPreparation {
  if (input.selection === undefined) {
    return { adapter: "mock", connected: false, quote: mockQuote(input) };
  }
  const quote = realQuote(input, input.selection);
  if (quote === undefined) {
    return { adapter: "blocked", connected: false, reason: QUOTE_REQUIRED };
  }
  if (!input.secretConfigured) {
    return { adapter: "blocked", connected: false, reason: MISSING_SECRET };
  }
  if (!approvalMatches(input.approval, quote)) {
    return { adapter: "blocked", connected: false, reason: NOT_APPROVED };
  }
  if (input.remainingCents < cents(quote.amount)) {
    return { adapter: "blocked", connected: false, reason: OVER_BUDGET };
  }
  return { adapter: "real", connected: false, quote, reason: NOT_CONNECTED };
}

function mockQuote(input: TextPreparationInput): TextQuote {
  return quoteFor(input, "mock-text", "mock-text-1", "0.00");
}

function realQuote(input: TextPreparationInput, selection: TextSelection): TextQuote | undefined {
  if (selection.provider.trim().length === 0 || selection.model.trim().length === 0) {
    return undefined;
  }
  if (selection.provider === "mock-text" || selection.model === "mock-text-1") {
    return undefined;
  }
  if (input.quotedAmount === undefined || !MONEY.test(input.quotedAmount)) {
    return undefined;
  }
  return quoteFor(input, selection.provider, selection.model, input.quotedAmount);
}

function quoteFor(input: TextPreparationInput, provider: string, model: string, amount: string): TextQuote {
  return {
    agent: input.agent,
    requestId: input.requestId,
    provider,
    model,
    amount,
    currency: input.currency,
    expected: `one local text draft from ${input.agent}`,
    alternatives: "keep the current local draft and skip this call",
    exactAction: `Draft ${input.agent} with ${provider} ${model} for ${amount} ${input.currency}. No provider is called.`,
  };
}

function approvalMatches(approval: TextApproval | undefined, quote: TextQuote): boolean {
  if (approval === undefined) {
    return false;
  }
  return approval.requestId === quote.requestId
    && approval.provider === quote.provider
    && approval.model === quote.model
    && approval.amount === quote.amount
    && approval.currency === quote.currency
    && approval.exactAction === quote.exactAction;
}

function cents(amount: string): bigint {
  const [whole = "0", fraction = ""] = amount.split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
}
