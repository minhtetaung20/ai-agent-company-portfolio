// The phone conversation as the owner sees it (D-083): every message the owner types to the bot and every
// message the bot sends (review cards, notices, Chief replies). The Chief reads the newest part of it before
// answering, so "this video" or "change that" means what was just on the owner's screen, as in a normal chat.
// Log: data/conversation.jsonl (append-only, text only, at most 1,500 characters a message; no tokens, no files).

import { appendFileSync, existsSync, mkdirSync, openSync, readSync, closeSync, statSync } from "node:fs";
import { join } from "node:path";

import { msToJst } from "./review.ts";

export type TalkRow = { who: "owner" | "bot"; text: string; time: string };

const MAX_TEXT = 1500;
const TAIL_BYTES = 256 * 1024;

export function talkFile(dataDir: string): string {
  return join(dataDir, "conversation.jsonl");
}

export function logTalk(dataDir: string, who: "owner" | "bot", text: string, now = new Date()): void {
  const clean = String(text ?? "").replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim();
  if (clean === "") return;
  try {
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(talkFile(dataDir), `${JSON.stringify({ who, text: clean.slice(0, MAX_TEXT), time: now.toISOString() } satisfies TalkRow)}\n`, "utf8");
  } catch {
    // the conversation log is a help, never a reason to fail
  }
}

// The newest rows (only the end of the file is read, so a long history stays cheap).
export function recentTalk(dataDir: string, count = 24): TalkRow[] {
  const file = talkFile(dataDir);
  if (!existsSync(file)) return [];
  let text = "";
  try {
    const size = statSync(file).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buffer, 0, buffer.length, start);
    } finally {
      closeSync(fd);
    }
    text = buffer.toString("utf8");
    if (start > 0) text = text.slice(text.indexOf("\n") + 1);
  } catch {
    return [];
  }
  const rows: TalkRow[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line) as TalkRow;
      if ((row.who === "owner" || row.who === "bot") && typeof row.text === "string" && typeof row.time === "string") rows.push(row);
    } catch {
      // skip a broken line
    }
  }
  return rows.slice(-count);
}

// The rows as plain lines for the Chief, oldest first, with Japan time.
export function talkText(rows: TalkRow[], perMessage = 600): string {
  return rows.map((r) => `[${msToJst(Date.parse(r.time)).slice(5).replace("T", " ")}] ${r.who === "owner" ? "Owner" : "Bot"}: ${r.text.slice(0, perMessage).replace(/\n+/g, " / ")}`).join("\n");
}
