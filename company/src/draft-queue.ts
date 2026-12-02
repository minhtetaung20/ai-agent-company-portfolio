// Which storyboard needs its draft video next (D-074). The weekly long video comes first, then its clips in
// order (a clip waits until its voice is made, because its voice is cut from the long video's), then shorts.
// A storyboard needs a draft when it has none, or when its voice is newer than its draft.
// CLI: node draft-queue.ts next | count   (prints an id or "none", or the number waiting)

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;

type BoardHead = { requestId: string; format?: string; parent?: string; clip?: { number: number }; createdAt?: string };

export type DraftQueueItem = { id: string; kind: "long" | "short" | "clip"; then: "my" | "next" };

export function draftQueue(eventLog: string): DraftQueueItem[] {
  const content = join(dirname(eventLog), "..", "..", "content", "battle-atlas");
  const studio = join(content, "studio");
  const drafts = join(content, "drafts");
  const voice = join(content, "voice");
  if (!existsSync(studio)) return [];
  const items: (DraftQueueItem & { order: string })[] = [];
  for (const name of readdirSync(studio).filter((n) => n.endsWith(".json"))) {
    const id = name.slice(0, -5);
    if (!ID.test(id)) continue;
    let board: BoardHead;
    try {
      board = JSON.parse(readFileSync(join(studio, name), "utf8")) as BoardHead;
    } catch {
      continue;
    }
    const draft = join(drafts, `${id}.mp4`);
    const timeline = join(voice, id, "timeline.json");
    const isClip = typeof board.parent === "string";
    if (isClip && !existsSync(timeline)) continue;
    const needs = !existsSync(draft) || (existsSync(timeline) && statSync(timeline).mtimeMs > statSync(draft).mtimeMs);
    if (!needs) continue;
    const kind = isClip ? "clip" : board.format === "long" ? "long" : "short";
    // long first, then clips (by their long video, then number), then shorts; newest first inside a kind
    const rank = kind === "long" ? "0" : kind === "clip" ? "1" : "2";
    const stamp = String(9_999_999_999_999 - Date.parse(board.createdAt ?? "1970-01-01")).padStart(13, "0");
    const order = kind === "clip" ? `${rank}|${board.parent}|${String(board.clip?.number ?? 0).padStart(2, "0")}` : `${rank}|${stamp}|${id}`;
    items.push({ id, kind, then: kind === "clip" ? "next" : "my", order });
  }
  return items.sort((a, b) => a.order.localeCompare(b.order)).map(({ order: _o, ...item }) => item);
}

const COMPANY = fileURLToPath(new URL("..", import.meta.url));

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const queue = draftQueue(join(COMPANY, "data", "events.jsonl"));
  const cmd = process.argv[2];
  if (cmd === "next") process.stdout.write(`${queue[0] ? `${queue[0].id} ${queue[0].then}` : "none"}\n`);
  else if (cmd === "count") process.stdout.write(`${queue.length}\n`);
  else {
    process.stderr.write("usage: draft-queue.ts next | count\n");
    process.exitCode = 1;
  }
}
