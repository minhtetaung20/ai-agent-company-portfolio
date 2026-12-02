// Similarity check across our own videos (playbook 12.4, D-074). YouTube does not pay channels whose videos
// are generic or template-like, so a new script whose title or opening is too close to an earlier one is
// flagged on its storyboard (and on its review card) before anything is made. Free: plain text comparison.

import type { ScriptLogRecord } from "./script-desk.ts";

export const TITLE_LIMIT = 0.6; // share of title words in common
export const OPENING_LIMIT = 0.35; // share of 3-word phrases in common in the first narration lines

const STOP = new Set(["the", "a", "an", "of", "and", "to", "in", "on", "at", "for", "with", "how", "why", "what", "was", "is", "that", "this", "by", "from", "his", "her", "their"]);

export function words(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length > 0);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  for (const x of a) if (b.has(x)) common += 1;
  return common / (a.size + b.size - common);
}

function shingles(list: string[], n = 3): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + n <= list.length; i += 1) out.add(list.slice(i, i + n).join(" "));
  return out;
}

export function titleOf(scriptwriter: string): string {
  return /^\s*Title:\s*(.+)$/im.exec(scriptwriter)?.[1]?.trim() ?? "";
}

export function openingOf(scriptwriter: string, lines = 5): string {
  const all = scriptwriter.split("\n");
  const start = all.findIndex((l) => /^\s*Narration:/i.test(l));
  return all.slice(start + 1).map((l) => /^\s*\d+[.)]\s+(.*)$/.exec(l)?.[1]).filter((l): l is string => l !== undefined).slice(0, lines).join(" ");
}

export function compareScripts(a: string, b: string): { title: number; opening: number } {
  const ta = new Set(words(titleOf(a)).filter((w) => !STOP.has(w)));
  const tb = new Set(words(titleOf(b)).filter((w) => !STOP.has(w)));
  return { title: jaccard(ta, tb), opening: jaccard(shingles(words(openingOf(a))), shingles(words(openingOf(b)))) };
}

// Checks the written script of one request against every other written script (live, latest text per request).
// Revisions of the same video (<id>-rN) are not compared with each other.
export function similarityChecks(records: readonly ScriptLogRecord[], requestId: string): string[] {
  const latest = new Map<string, string>();
  for (const r of records) if (r.recordType === "script_role" && r.role === "scriptwriter" && r.mode === "live") latest.set(r.requestId, r.text);
  const mine = latest.get(requestId);
  if (mine === undefined) return [];
  const base = (id: string): string => id.replace(/-r\d+$/, "");
  const checks: string[] = [];
  for (const [id, text] of latest) {
    if (id === requestId || base(id) === base(requestId)) continue;
    const score = compareScripts(mine, text);
    if (score.title >= TITLE_LIMIT) checks.push(`The title is very close to ${id} ("${titleOf(text).slice(0, 60)}"): YouTube may see repetitive content.`);
    if (score.opening >= OPENING_LIMIT) checks.push(`The opening lines repeat ${id} (${Math.round(score.opening * 100)}% the same phrases): change the hook.`);
  }
  return checks.slice(0, 5);
}
