import { append } from "./store.ts";
import type { LogRecord } from "./types.ts";
import { validateRecord } from "./validate.ts";

export type EpisodeInput = {
  entryId: string;
  time: string;
  channelId: string;
  title: string;
  publication: "published" | "template";
  duration: string;
  origin: string;
  taskId: string;
};

export type ExternalSpendInput = {
  entryId: string;
  time: string;
  channelId: string;
  provider: string;
  credits: string;
  jpyAmount: string;
  spentOn: string;
  output: string;
  outcome: "success" | "failed";
};

export type CharacterReferenceInput = {
  entryId: string;
  time: string;
  channelId: string;
  name: string;
  providerJobId: string;
  model: string;
};

export type CharacterVoiceInput = {
  entryId: string;
  time: string;
  channelId: string;
  name: string;
  voice: string;
};

export type ProviderConstraintInput = {
  entryId: string;
  time: string;
  channelId: string;
  text: string;
};

export function recordExternalSpend(filePath: string, input: ExternalSpendInput): void {
  append(validateRecord({ recordType: "ledger", kind: "external_spend", ...input }), filePath);
}

export function recordCharacterReference(filePath: string, input: CharacterReferenceInput): void {
  append(validateRecord({ recordType: "ledger", kind: "character_reference", ...input }), filePath);
}

export function recordCharacterVoice(filePath: string, input: CharacterVoiceInput): void {
  append(validateRecord({ recordType: "ledger", kind: "character_voice", ...input }), filePath);
}

export function recordProviderConstraint(filePath: string, input: ProviderConstraintInput): void {
  append(validateRecord({ recordType: "ledger", kind: "provider_constraint", ...input }), filePath);
}

export function recordEpisode(filePath: string, input: EpisodeInput): void {
  append(validateRecord({ recordType: "ledger", kind: "episode", ...input }), filePath);
}

export function manualSpendCents(records: readonly LogRecord[], channelId: string, budgetCurrency: string): bigint {
  if (budgetCurrency !== "JPY") {
    return 0n;
  }
  let used = 0n;
  for (const record of records) {
    if (record.recordType === "ledger" && record.kind === "external_spend" && record.channelId === channelId) {
      used += cents(record.jpyAmount);
    }
  }
  return used;
}

export function formatSignedCents(cents: bigint): string {
  const sign = cents < 0n ? "-" : "";
  const absolute = cents < 0n ? -cents : cents;
  const whole = absolute / 100n;
  const fraction = absolute % 100n;
  return `${sign}${whole}.${fraction.toString().padStart(2, "0")}`;
}

function cents(amount: string): bigint {
  const [whole = "0", fraction = ""] = amount.split(".");
  return BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
}
