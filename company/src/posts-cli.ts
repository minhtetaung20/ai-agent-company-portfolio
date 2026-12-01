import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { DeskError, appendDesk, checkDesk, overduePosts, ownerToday, postsForDay, rankedPerformance, readDesk } from "./posting-desk.ts";

export const DEFAULT_DESK_FILE = fileURLToPath(new URL("../data/posts.jsonl", import.meta.url));

export type DeskCliResult = { exitCode: number; stdout: string; stderr: string };

// Commands:
//   add <records.json>   append a JSON array of desk records (all checked before any is written)
//   today [YYYY-MM-DD]   what goes up today, and past days not recorded yet
//   report [channelKey]  how posts did, best hold first
// --desk <file> picks another desk log (used by tests).
export function runDeskCli(argv: readonly string[], now: Date = new Date()): DeskCliResult {
  const args = [...argv];
  let deskFile = DEFAULT_DESK_FILE;
  const deskAt = args.indexOf("--desk");
  if (deskAt !== -1) {
    const value = args[deskAt + 1];
    if (value === undefined) return { exitCode: 1, stdout: "", stderr: "missing --desk file\n" };
    deskFile = value;
    args.splice(deskAt, 2);
  }
  const [command, argument] = args;
  try {
    if (command === "add") {
      if (argument === undefined) return { exitCode: 1, stdout: "", stderr: "missing records file\n" };
      const parsed: unknown = JSON.parse(readFileSync(argument, "utf8"));
      if (!Array.isArray(parsed)) return { exitCode: 1, stdout: "", stderr: "records file must hold a JSON array\n" };
      // Check everything first so a bad record leaves the log unchanged.
      const before = readDesk(deskFile);
      checkDesk([...before, ...parsed]);
      for (const record of parsed) appendDesk(record, deskFile);
      return { exitCode: 0, stdout: `added ${parsed.length}\n`, stderr: "" };
    }
    if (command === "today") {
      const day = argument ?? ownerToday(now);
      const records = readDesk(deskFile);
      const lines = [`Today ${day}`];
      const todays = postsForDay(records, day);
      if (todays.length === 0) lines.push("  nothing planned");
      for (const view of todays) {
        lines.push(`  [${view.state}] ${view.channel.name} · ${view.post.platform} · ${view.post.title}`);
        for (const problem of view.problems) lines.push(`      ! ${problem}`);
      }
      const overdue = overduePosts(records, day);
      if (overdue.length > 0) {
        lines.push("Not recorded yet");
        for (const view of overdue) lines.push(`  ${view.post.date} ${view.channel.name} · ${view.post.platform} · ${view.post.title}`);
      }
      return { exitCode: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
    }
    if (command === "report") {
      const ranked = rankedPerformance(readDesk(deskFile), argument);
      if (ranked.length === 0) return { exitCode: 0, stdout: "no numbers yet\n", stderr: "" };
      const lines = ranked.map((item) => {
        const m = item.view.metrics!;
        const share = item.watchedShare === undefined ? "-" : `${Math.round(item.watchedShare * 100)}%`;
        return `${item.view.channel.name} · ${item.view.post.platform} · ${item.view.post.title}: ${m.views} views, avg ${m.averageWatchSeconds}s, watched ${share} — ${item.verdict}`;
      });
      return { exitCode: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
    }
    return { exitCode: 1, stdout: "", stderr: "usage: add <records.json> | today [date] | report [channel]\n" };
  } catch (error) {
    if (error instanceof DeskError || error instanceof SyntaxError) return { exitCode: 2, stdout: "", stderr: `${error.message}\n` };
    throw error;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = runDeskCli(process.argv.slice(2));
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}
