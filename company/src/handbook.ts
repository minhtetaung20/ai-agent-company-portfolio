// The owner's Channels Operations Handbook (D-090): docs/CHANNELS_HANDBOOK.md is the single source of truth for
// how each channel is made, its quality bar, how it is published, the owner's hard rules and the roadmap.
// The company's agents read the parts they need from it every time (so a new version of the file changes how
// they work without code changes): the Chief gets the summary and the hard rules, the AI Atlas planner the
// AI Atlas definition and the lessons, the Analysis Desk the lessons and the channel's definition.
// Private: the file names accounts, so it never goes to the public portfolio.

import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const HANDBOOK_FILE = fileURLToPath(new URL("../../docs/CHANNELS_HANDBOOK.md", import.meta.url));

let cache: { file: string; mtime: number; text: string } | null = null;

export function handbookText(file = HANDBOOK_FILE): string {
  try {
    if (!existsSync(file)) return "";
    const mtime = statSync(file).mtimeMs;
    if (cache && cache.file === file && cache.mtime === mtime) return cache.text;
    const text = readFileSync(file, "utf8").replace(/^﻿/, "").replace(/\r/g, "");
    cache = { file, mtime, text };
    return text;
  } catch {
    return "";
  }
}

// "## 9." or "### 2.3" style headings; returns the section with its subsections, without the heading line.
export function section(id: string, file = HANDBOOK_FILE): string {
  const text = handbookText(file);
  if (text === "") return "";
  const lines = text.split("\n");
  const level = id.includes(".") ? 3 : 2;
  const head = new RegExp(`^#{${level}}\\s+${id.replace(".", "\\.")}[.\\s]`);
  const start = lines.findIndex((l) => head.test(l));
  if (start === -1) return "";
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s/.exec(lines[i]!);
    if (m && m[1]!.length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const cap = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n)}\n…` : text);

// What the Chief always knows: the owner's summary, every hard rule, the mistakes not to repeat and the
// Higgsfield credit protocol (the Chief is the one who estimates and asks before any credit is spent).
export function chiefHandbook(file = HANDBOOK_FILE): string {
  const summary = section("0", file);
  const rules = section("9", file);
  if (summary === "" && rules === "") return "";
  const incidents = section("8", file);
  const credits = section("6.1", file);
  return cap(
    `OWNER'S CHANNELS HANDBOOK (the owner's own rules; they override anything else you were told about the channels):\n${summary}\n\nHARD RULES:\n${rules}` +
      (incidents ? `\n\nINCIDENTS (do not repeat):\n${incidents}` : "") +
      (credits ? `\n\nHIGGSFIELD CREDIT PROTOCOL:\n${credits}` : ""),
    12000,
  );
}

// What the AI Atlas planner follows: the channel's definition, what the data says works, and the hard rules.
export function aiAtlasHandbook(file = HANDBOOK_FILE): string {
  const def = section("3", file);
  if (def === "") return "";
  const lessons = /\*\*Lessons → rules:\*\*([\s\S]*)$/.exec(section("5", file))?.[1]?.trim() ?? "";
  return cap(`The owner's handbook for AI Atlas Myanmar (follow it exactly):\n${def}${lessons ? `\n\nLessons from the numbers:\n${lessons}` : ""}\n\nThe owner's hard rules (content):\n${contentRules(file)}`, 7000);
}

// What the Analysis Desk reads: the channel's definition and the lessons already learned.
export function analysisHandbook(channel: string, file = HANDBOOK_FILE): string {
  const def = channel === "ai-atlas" ? section("3", file) : [section("2", file).split("### 2.4")[0] ?? ""].join("");
  const lessons = section("5", file);
  if (def === "" && lessons === "") return "";
  return cap(`The owner's handbook for this channel (data and rules the owner already has; build on them, don't repeat them as new findings):\n${def}\n\nAnalytics so far and lessons:\n${lessons}\n\nPublishing habits:\n${cap(section("4", file).split("### 4.1")[0] ?? "", 600)}`, 8000);
}

function contentRules(file: string): string {
  const rules = section("9", file);
  const m = /\*\*Content\*\*([\s\S]*?)\*\*Money & files\*\*/.exec(rules);
  return (m?.[1] ?? rules).trim();
}
