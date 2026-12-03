// Credit guard for the paid media tools (D-079): ElevenLabs (voice characters) and Higgsfield (credits).
// Before any job that spends credits, the job asks checkCredits() with its own estimate and the balance the
// provider reports right then. The job is refused when:
//   - the owner set no limits for that provider yet (data/provider-limits.json; nothing is spent by default),
//   - the estimate is over the per-video limit,
//   - this month's spend plus the estimate would pass the monthly limit,
//   - or the balance after the job would fall under the amount to keep.
// A refusal is told to the phone once a day per provider. Every job that ran is kept with its estimate and,
// when known, what it really used (data/provider-spend.jsonl), so the Money and Health pages can show when
// the estimates drift. ElevenLabs reports its balance and plan through its API (elevenLabsAccount), so a plan
// change there is noticed without the owner saying it.

import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readJsonLines } from "./jsonl.ts";
import { queueNotice } from "./notify.ts";
import { msToJst } from "./review.ts";

export const PROVIDERS = ["elevenlabs", "higgsfield"] as const;
export type Provider = (typeof PROVIDERS)[number];
export type ProviderLimit = { maxPerVideo: number; monthly: number; keepAtLeast: number };
type SpendRow = { type: "spend"; provider: Provider; job: string; estimated: number; actual?: number; time: string };

const UNIT: Record<Provider, string> = { elevenlabs: "characters", higgsfield: "credits" };

export function readLimits(dataDir: string): Partial<Record<Provider, ProviderLimit>> {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, "provider-limits.json"), "utf8")) as Record<string, unknown>;
    const out: Partial<Record<Provider, ProviderLimit>> = {};
    for (const p of PROVIDERS) {
      const v = raw[p] as Record<string, unknown> | undefined;
      const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : NaN);
      if (v === undefined) continue;
      const limit = { maxPerVideo: n(v.maxPerVideo), monthly: n(v.monthly), keepAtLeast: n(v.keepAtLeast) };
      if (Object.values(limit).every((x) => !Number.isNaN(x))) out[p] = limit;
    }
    return out;
  } catch {
    return {};
  }
}

function spendFile(dataDir: string): string {
  return join(dataDir, "provider-spend.jsonl");
}

export function spendRows(dataDir: string): SpendRow[] {
  return readJsonLines<SpendRow>(spendFile(dataDir)).filter((r) => r.type === "spend");
}

export function spentThisMonth(dataDir: string, provider: Provider, now: Date): number {
  const month = msToJst(now.getTime()).slice(0, 7);
  return spendRows(dataDir).filter((r) => r.provider === provider && msToJst(Date.parse(r.time)).slice(0, 7) === month).reduce((sum, r) => sum + (r.actual ?? r.estimated), 0);
}

export type CreditCheck = { ok: boolean; reason: string };

// balance: what the provider says is left right now (undefined when it could not be read: then refused).
export function checkCredits(dataDir: string, provider: Provider, job: string, estimate: number, balance: number | undefined, now: Date): CreditCheck {
  const unit = UNIT[provider];
  const limit = readLimits(dataDir)[provider];
  const refuse = (reason: string): CreditCheck => {
    queueNotice(dataDir, "budget", `credits:${provider}:${msToJst(now.getTime()).slice(0, 10)}`, `🛑 ${provider} ${unit} မသုံးဘဲ ရပ်ထားပါတယ် (${job})။\n${reason}\nOffice app → Money မှာ ကြည့်ပါ၊ ဒါမှမဟုတ် Claude ကို ပြောပါ။`, now);
    return { ok: false, reason };
  };
  if (limit === undefined) return refuse(`No ${provider} limits are set yet, so nothing is spent.`);
  if (!(estimate > 0)) return refuse("The job could not estimate its cost.");
  if (estimate > limit.maxPerVideo) return refuse(`This job needs about ${estimate} ${unit}, over the ${limit.maxPerVideo} per video limit.`);
  const month = spentThisMonth(dataDir, provider, now);
  if (month + estimate > limit.monthly) return refuse(`This month ${month} ${unit} are used; with this job (${estimate}) it would pass the monthly limit of ${limit.monthly}.`);
  if (balance === undefined) return refuse(`The ${provider} balance could not be read, so nothing is spent.`);
  if (balance - estimate < limit.keepAtLeast) return refuse(`Only ${balance} ${unit} are left; after this job (${estimate}) less than ${limit.keepAtLeast} would remain.`);
  return { ok: true, reason: `${estimate} ${unit} of ${balance} left (this month ${month + estimate} of ${limit.monthly}).` };
}

export function recordSpend(dataDir: string, provider: Provider, job: string, estimated: number, actual: number | undefined, now: Date): void {
  const row: SpendRow = { type: "spend", provider, job: job.slice(0, 80), estimated, ...(actual !== undefined ? { actual } : {}), time: now.toISOString() };
  appendFileSync(spendFile(dataDir), `${JSON.stringify(row)}\n`, "utf8");
}

// Jobs whose real use was more than 25% above the estimate (the estimate needs fixing).
export function drift(dataDir: string): { provider: Provider; job: string; estimated: number; actual: number }[] {
  return spendRows(dataDir).filter((r): r is SpendRow & { actual: number } => r.actual !== undefined && r.actual > r.estimated * 1.25).map((r) => ({ provider: r.provider, job: r.job, estimated: r.estimated, actual: r.actual }));
}

// ---- ElevenLabs: balance and plan from its own API (read only) ----

export type AccountFetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
export type ElevenLabsAccount = { tier: string; used: number; limit: number; left: number; resetsOn: string | undefined };

export async function elevenLabsAccount(apiKey: string, get: AccountFetch): Promise<ElevenLabsAccount | undefined> {
  if (apiKey.trim() === "") return undefined;
  try {
    const r = await get("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": apiKey }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return undefined;
    const v = (await r.json()) as { tier?: unknown; character_count?: unknown; character_limit?: unknown; next_character_count_reset_unix?: unknown };
    const used = Number(v.character_count);
    const limit = Number(v.character_limit);
    if (!Number.isFinite(used) || !Number.isFinite(limit)) return undefined;
    const reset = Number(v.next_character_count_reset_unix);
    return { tier: typeof v.tier === "string" ? v.tier.slice(0, 30) : "unknown", used, limit, left: Math.max(0, limit - used), resetsOn: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString().slice(0, 10) : undefined };
  } catch {
    return undefined;
  }
}
