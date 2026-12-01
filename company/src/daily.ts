import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parseMicros } from "./text-run.ts";
import { SCRIPT_MAX_USD, validateScriptRequest, type ScriptRequest } from "./script-desk.ts";
import { budgetAllows } from "./budget.ts";
import { yenPerDollar } from "./money.ts";

// The daily planner keeps a queue of owner-approved topics and turns the next ones into script requests,
// inside a daily money cap the owner set. It only writes request files; write-script.cmd runs them.

export type Topic = {
  topicId: string;
  channelKey: string;
  topic: string;
  facts: string;
  targetSeconds: number;
  approvedBy: "owner";
};

export type DailySettings = {
  scriptsPerDay: number;
  maxUsdPerScript: string;
  dailyCapUsd: string;
  test: boolean;
};

export class DailyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DailyError";
  }
}

const ID = /^[a-z0-9][a-z0-9-]{0,49}$/;
const MONEY = /^\d{1,2}\.\d{2}$/;

export function validateSettings(value: unknown): DailySettings {
  if (typeof value !== "object" || value === null) throw new DailyError("settings must be an object");
  const v = value as Record<string, unknown>;
  if (typeof v.scriptsPerDay !== "number" || !Number.isInteger(v.scriptsPerDay) || v.scriptsPerDay < 0 || v.scriptsPerDay > 5) throw new DailyError("scriptsPerDay must be 0 to 5");
  for (const key of ["maxUsdPerScript", "dailyCapUsd"] as const) {
    if (typeof v[key] !== "string" || !MONEY.test(v[key] as string)) throw new DailyError(`${key} must be like 0.10`);
  }
  if (parseMicros(v.maxUsdPerScript as string) > parseMicros(SCRIPT_MAX_USD)) throw new DailyError(`maxUsdPerScript must be at most ${SCRIPT_MAX_USD}`);
  if (parseMicros(v.dailyCapUsd as string) > parseMicros("2.00")) throw new DailyError("dailyCapUsd must be at most 2.00");
  if (typeof v.test !== "boolean") throw new DailyError("test must be true or false");
  return { scriptsPerDay: v.scriptsPerDay, maxUsdPerScript: v.maxUsdPerScript as string, dailyCapUsd: v.dailyCapUsd as string, test: v.test };
}

export function validateTopic(value: unknown): Topic {
  if (typeof value !== "object" || value === null) throw new DailyError("topic must be an object");
  const v = value as Record<string, unknown>;
  if (typeof v.topicId !== "string" || !ID.test(v.topicId)) throw new DailyError("topicId must be a short lowercase id");
  if (v.approvedBy !== "owner") throw new DailyError(`${v.topicId}: approvedBy must be owner`);
  // Reuse the script request checks for the rest.
  const probe = validateScriptRequest({ requestId: `ba-${v.topicId}`, channelKey: v.channelKey, topic: v.topic, facts: v.facts, targetSeconds: v.targetSeconds, maxUsd: "0.10", approvedBy: "owner", test: true });
  return { topicId: v.topicId, channelKey: probe.channelKey, topic: probe.topic, facts: probe.facts, targetSeconds: probe.targetSeconds, approvedBy: "owner" };
}

export type DailyPaths = { topics: string; settings: string; requests: string };

export function dailyPaths(eventLog: string): DailyPaths {
  const data = dirname(eventLog);
  return { topics: join(data, "topics.json"), settings: join(data, "daily-settings.json"), requests: join(data, "script-requests") };
}

export function readQueue(paths: DailyPaths): { topics: Topic[]; settings: DailySettings | null } {
  const topics = existsSync(paths.topics) ? (JSON.parse(readFileSync(paths.topics, "utf8")) as unknown[]).map(validateTopic) : [];
  const settings = existsSync(paths.settings) ? validateSettings(JSON.parse(readFileSync(paths.settings, "utf8"))) : null;
  return { topics, settings };
}

// Turns the next queued topics into request files for one day. A topic that already has a request is
// skipped. The day's ceilings together never pass the daily cap.
export function planDay(paths: DailyPaths, day: string): string[] {
  const { topics, settings } = readQueue(paths);
  if (settings === null) return ["no daily settings: nothing planned"];
  if (settings.scriptsPerDay === 0) return ["scriptsPerDay is 0: nothing planned"];
  const existing = existsSync(paths.requests) ? new Set(readdirSync(paths.requests).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5))) : new Set<string>();
  const plannedToday = [...existing].filter((id) => id.endsWith(`-${day.replaceAll("-", "")}`)).length;
  const lines: string[] = [];
  let room = parseMicros(settings.dailyCapUsd) - BigInt(plannedToday) * parseMicros(settings.maxUsdPerScript);
  let slots = settings.scriptsPerDay - plannedToday;
  // The monthly budget gate: today's new ceilings are counted on top of this month's spending.
  const eventLog = join(dirname(paths.settings), "events.jsonl");
  const ceilingYen = (Number(parseMicros(settings.maxUsdPerScript)) / 1_000_000) * yenPerDollar(eventLog);
  let plannedYen = 0;
  for (const topic of topics) {
    if (slots <= 0) break;
    if ([...existing].some((id) => id.startsWith(`ba-${topic.topicId}-`))) continue;
    const gate = budgetAllows(eventLog, day, plannedYen + ceilingYen);
    if (!gate.ok) {
      lines.push(`stopped: ${gate.reason}`);
      break;
    }
    if (room < parseMicros(settings.maxUsdPerScript)) {
      lines.push(`stopped: the daily cap ${settings.dailyCapUsd} USD is used`);
      break;
    }
    const request: ScriptRequest = {
      requestId: `ba-${topic.topicId}-${day.replaceAll("-", "")}`,
      channelKey: topic.channelKey,
      topic: topic.topic,
      facts: topic.facts,
      targetSeconds: topic.targetSeconds,
      maxUsd: settings.maxUsdPerScript,
      approvedBy: "owner",
      test: settings.test,
    };
    validateScriptRequest(request);
    mkdirSync(paths.requests, { recursive: true });
    writeFileSync(join(paths.requests, `${request.requestId}.json`), `${JSON.stringify(request, null, 2)}\n`, "utf8");
    lines.push(`planned ${request.requestId} (ceiling ${request.maxUsd} USD)`);
    room -= parseMicros(settings.maxUsdPerScript);
    plannedYen += ceilingYen;
    slots -= 1;
  }
  if (lines.length === 0) lines.push("no new topics in the queue");
  return lines;
}

const COMPANY = fileURLToPath(new URL("..", import.meta.url));

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const day = process.argv[3] ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (process.argv[2] !== "plan") {
    process.stderr.write("usage: daily.ts plan [YYYY-MM-DD]\n");
    process.exitCode = 1;
  } else {
    try {
      process.stdout.write(`${planDay(dailyPaths(join(COMPANY, "data", "events.jsonl")), day).join("\n")}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : "failed"}\n`);
      process.exitCode = 1;
    }
  }
}
