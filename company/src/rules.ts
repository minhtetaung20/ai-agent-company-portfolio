// The playbook's hard rules in machine form (company/rules/rules-vX.Y.json). The quality gate uses them
// before a video goes to the owner; a failed hard rule blocks it. Rule files are versioned and only change
// through the change process in docs/PLAYBOOK.md section 8.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export const RULES_DIR = fileURLToPath(new URL("../rules/", import.meta.url));

type PlatformRule = { minSeconds?: number; minSecondsExclusive?: number; maxSeconds?: number; warnAboveSeconds?: number };
export type Rules = {
  version: string;
  operationalHandover: boolean;
  platforms: Record<string, PlatformRule>;
  captionMaxChars: number;
  bannedInCaption: Record<string, string[]>;
  escalate: string[];
};

function versionKey(name: string): number[] {
  return (/^rules-v(\d+)\.(\d+)\.json$/.exec(name) ?? ["", "0", "0"]).slice(1).map(Number);
}

// The newest rules file.
export function loadRules(dir = RULES_DIR): Rules {
  const files = existsSync(dir) ? readdirSync(dir).filter((n) => /^rules-v\d+\.\d+\.json$/.test(n)) : [];
  if (files.length === 0) throw new Error("No rules file found.");
  files.sort((a, b) => {
    const [a1, a2] = versionKey(a);
    const [b1, b2] = versionKey(b);
    return a1! - b1! || a2! - b2!;
  });
  return JSON.parse(readFileSync(join(dir, files[files.length - 1]!), "utf8")) as Rules;
}

export type GateResult = { ok: boolean; problems: string[]; notes: string[] };

// Checks one video for one platform before it can go to review.
export function releaseGate(rules: Rules, platform: string, seconds: number, caption: string): GateResult {
  const problems: string[] = [];
  const notes: string[] = [];
  // the Myanmar YouTube channel follows YouTube's rules (D-081)
  const p = rules.platforms[platform] ?? (platform === "youtube_my" ? rules.platforms.youtube : undefined);
  if (p === undefined) return { ok: false, problems: [`No rules for platform ${platform}.`], notes };
  if (p.minSecondsExclusive !== undefined && !(seconds > p.minSecondsExclusive)) problems.push(`Too short: ${seconds} s. This platform needs more than ${p.minSecondsExclusive} s.`);
  if (p.minSeconds !== undefined && seconds < p.minSeconds) problems.push(`Too short: ${seconds} s. This platform needs at least ${p.minSeconds} s.`);
  if (p.maxSeconds !== undefined && seconds > p.maxSeconds) problems.push(`Too long: ${seconds} s. At most ${p.maxSeconds} s here.`);
  if (caption.length > rules.captionMaxChars) problems.push(`Caption too long: ${caption.length} characters.`);
  const lower = caption.toLowerCase();
  for (const phrase of rules.bannedInCaption[platform] ?? rules.bannedInCaption[platform === "youtube_my" ? "youtube" : platform] ?? []) {
    if (lower.includes(phrase)) problems.push(`Caption must not contain "${phrase}" on this platform.`);
  }
  for (const word of rules.escalate) {
    if (lower.includes(word)) notes.push(`Sensitive topic ("${word}"): the owner must decide before publishing.`);
  }
  const clock = (n: number): string => `${Math.floor(n / 60)}:${String(Math.round(n % 60)).padStart(2, "0")}`;
  if (p.minSeconds !== undefined && seconds < p.minSeconds && (platform === "youtube" || platform === "youtube_my")) problems.push(`Under ${clock(p.minSeconds)}: no mid-roll ads.`);
  if (problems.length === 0 && p.warnAboveSeconds !== undefined && seconds > p.warnAboveSeconds) notes.push(`⚠️ ${clock(seconds)} is longer than the ${clock(p.warnAboveSeconds)} target: check that it keeps moving, or ask for a shorter cut.`);
  if (problems.length === 0) notes.unshift(`Rules v${rules.version}: length ${seconds} s OK.`);
  return { ok: problems.length === 0, problems, notes };
}
