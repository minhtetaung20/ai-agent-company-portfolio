// The shared name and term dictionary (company/rules/names.json): how the English voice says names, and how
// names and terms are written in Burmese. Used by the voice, the translator's prompt and the Burmese checks.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const NAMES_FILE = fileURLToPath(new URL("../rules/names.json", import.meta.url));

export type NameEntry = { en: string; say?: string; my?: string | null; status?: string };
export type Dictionary = { names: NameEntry[]; terms: NameEntry[] };

export function loadNames(file = NAMES_FILE): Dictionary {
  if (!existsSync(file)) return { names: [], terms: [] };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Dictionary>;
    return { names: Array.isArray(raw.names) ? raw.names : [], terms: Array.isArray(raw.terms) ? raw.terms : [] };
  } catch {
    return { names: [], terms: [] };
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Replaces names with their spoken form for the voice (longest names first, whole words only).
export function sayNames(text: string, dict = loadNames()): string {
  let out = text;
  for (const n of [...dict.names].filter((n) => n.say).sort((a, b) => b.en.length - a.en.length)) {
    out = out.replace(new RegExp(`(?<![A-Za-z])${escapeRegExp(n.en)}(?![A-Za-z])`, "g"), n.say!);
  }
  return out;
}

// The block for the translator's prompt.
export function namesPrompt(dict = loadNames()): string {
  const spelled = dict.names.filter((n) => n.my).map((n) => `${n.en} = ${n.my}`);
  const latin = dict.names.filter((n) => !n.my).map((n) => n.en);
  const terms = dict.terms.filter((t) => t.my).map((t) => `${t.en} = ${t.my}`);
  return [
    terms.length ? `Use these Burmese words: ${terms.join("; ")}.` : "",
    spelled.length ? `Write these names in Burmese like this: ${spelled.join("; ")}.` : "",
    latin.length ? `Keep these names in Latin letters: ${latin.join(", ")}.` : "",
  ].filter(Boolean).join("\n");
}

// Notes for Burmese text: dictionary names left in Latin where a Burmese spelling exists.
export function burmeseNameChecks(lines: string[], dict = loadNames()): string[] {
  const notes: string[] = [];
  lines.forEach((line, i) => {
    for (const n of dict.names) if (n.my && line.includes(n.en)) notes.push(`Burmese line ${i + 1}: write ${n.en} as ${n.my}.`);
  });
  return notes;
}
