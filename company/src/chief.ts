import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

import { ANTHROPIC_MODEL, requestClaudeMessage, platformTransport, type AnthropicTransport } from "./anthropic-text.ts";
import { appendDesk, postViews, rankedPerformance, readDesk } from "./posting-desk.ts";
import { dailyPaths, readQueue, validateTopic } from "./daily.ts";
import { mockAll, studioPaths } from "./video-studio.ts";
import { addMoney, moneySummary, yenPerDollar } from "./money.ts";
import { budgetAllows } from "./budget.ts";
import { parseMicros, promptTokens, reservedMicros, moneyFromMicros } from "./text-run.ts";

// The Chief: the owner talks to one agent. The Chief decides which floors should act and hands each a task;
// each floor's manager turns its task into concrete actions from a fixed list; the floor's staff carry them
// out with plain code. Nothing here spends Higgsfield credits, publishes or deletes; Claude API spend is
// counted and stops at the owner's daily cap.

export const FLOORS = ["scripts", "studio", "posting", "analytics", "finance"] as const;
export type Floor = (typeof FLOORS)[number];

export const FLOOR_PEOPLE: Record<Floor, { manager: string; staff: string; name: string }> = {
  scripts: { manager: "Script Desk manager", staff: "Planner", name: "Script Desk" },
  studio: { manager: "Video Studio manager", staff: "Director", name: "Video Studio" },
  posting: { manager: "Posting Desk manager", staff: "Scheduler", name: "Posting Desk" },
  analytics: { manager: "Analytics Lab manager", staff: "Analyst", name: "Analytics Lab" },
  finance: { manager: "Finance assistant", staff: "Ken", name: "Executive Floor" },
};

export type ChiefRecord =
  | { type: "owner"; id: string; time: string; text: string }
  | { type: "chief"; id: string; replyTo: string; time: string; text: string; delegations: { floor: Floor; task: string }[]; mode: "live" | "mock" }
  | { type: "manager"; replyTo: string; time: string; floor: Floor; task: string; text: string }
  | { type: "action"; replyTo: string; time: string; floor: Floor; staff: string; action: string; ok: boolean; result: string }
  | { type: "cost"; replyTo: string; time: string; micros: number; calls: number }
  | { type: "stopped"; replyTo: string; time: string; reason: string };

export function chiefFile(eventLog: string): string {
  return join(dirname(eventLog), "chief.jsonl");
}

export function readChief(eventLog: string): ChiefRecord[] {
  const file = chiefFile(eventLog);
  if (!existsSync(file)) return [];
  const out: ChiefRecord[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      out.push(JSON.parse(line) as ChiefRecord);
    } catch {
      // skip a broken line
    }
  }
  return out;
}

function write(eventLog: string, record: ChiefRecord): void {
  mkdirSync(dirname(chiefFile(eventLog)), { recursive: true });
  appendFileSync(chiefFile(eventLog), `${JSON.stringify(record)}\n`, "utf8");
}

export function chiefCapUsd(eventLog: string): string {
  const file = join(dirname(eventLog), "chief-settings.json");
  try {
    const cap = (JSON.parse(readFileSync(file, "utf8")) as { dailyCapUsd?: unknown }).dailyCapUsd;
    if (typeof cap === "string" && /^\d\.\d{2}$/.test(cap) && parseMicros(cap) <= parseMicros("2.00")) return cap;
  } catch {
    // no settings
  }
  return "0.00";
}

function japanDay(time: string): string {
  return new Date(Date.parse(time) + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

export function chiefSpentToday(eventLog: string, today: string): number {
  return readChief(eventLog).filter((r) => r.type === "cost" && japanDay(r.time) === today).reduce((sum, r) => sum + (r.type === "cost" ? r.micros : 0), 0);
}

// ---- prompts ----

const CHIEF_SYSTEM = [
  "You are Chief, the head agent of the owner's AI Agents Company, which runs content channels (Battle Atlas: history and war strategy shorts; Capy Builds: AI and business explained; Capy Chapters is paused).",
  "The owner talks only to you. Answer in the same language the owner writes in (Burmese when they write Burmese). Be short, warm and concrete.",
  "You lead five floors: scripts (topic queue and script writing), studio (storyboards; mock only, no Higgsfield credits), posting (posting plan, posted state, post numbers), analytics (how posts did), finance (income and costs).",
  "Hand work to a floor only when the owner asks for something that floor can do. Never promise to publish, upload, delete or spend credits: those need the owner's own approval outside this chat; say so plainly.",
  "Reply with JSON only: {\"reply\": string, \"delegations\": [{\"floor\": \"scripts\"|\"studio\"|\"posting\"|\"analytics\"|\"finance\", \"task\": string}]}. At most 3 delegations. Put every fact the floor needs (dates, numbers, titles) in its task.",
].join(" ");

const MANAGER_ACTIONS: Record<Floor, string> = {
  scripts: `{"type":"queue_topic","topic":string (1-300 chars),"facts":string (owner notes, may be empty),"format":"long"|"short" (Battle Atlas works long-video first: use "long" unless the owner asks for a short),"targetSeconds":number (long: 480-720, normally 600; short: 61-180)}`,
  studio: `{"type":"make_storyboards"}`,
  posting: `{"type":"plan_post","channel":"battle-atlas"|"capy-builds","platform":"tiktok"|"youtube_shorts"|"youtube"|"facebook","date":"YYYY-MM-DD","title":string,"language":"en"|"my","subtitles":"en"|"my"|"none"} | {"type":"mark_post","postId":string,"state":"ready"|"posted"|"skipped","note":string?} | {"type":"record_metrics","postId":string,"views":number,"likes":number,"comments":number,"shares":number,"saves":number,"averageWatchSeconds":number,"fullWatchPercent":number,"newFollowers":number}`,
  analytics: `{"type":"report"}`,
  finance: `{"type":"record_income"|"record_expense","date":"YYYY-MM-DD","source":string (e.g. TikTok, Facebook, Higgsfield, Claude Max),"channel":string (may be empty),"amount":number,"currency":"JPY"|"USD","note":string} | {"type":"summary"}`,
};

function managerSystem(floor: Floor): string {
  return [
    `You are the ${FLOOR_PEOPLE[floor].manager} in the owner's AI Agents Company. The Chief gave you a task.`,
    "Turn it into actions your staff can do, using only these action shapes:",
    MANAGER_ACTIONS[floor],
    "Use only facts in the task and the floor data. If something is missing or not allowed, do no action and say what is missing in the note.",
    "Reply with JSON only: {\"note\": string (one or two short sentences, in the owner's language used in the task), \"actions\": [ ... at most 5 ... ]}.",
  ].join("\n");
}

function floorData(eventLog: string, floor: Floor, today: string): string {
  const data = dirname(eventLog);
  if (floor === "posting") {
    const views = postViews(readDesk(join(data, "posts.jsonl"))).filter((v) => v.post.date >= addDays(today, -7));
    return `Today ${today}. Posts (id | date | channel | platform | title | state):\n${views.map((v) => `${v.post.postId} | ${v.post.date} | ${v.post.channelKey} | ${v.post.platform} | ${v.post.title} | ${v.state}`).join("\n") || "(none)"}`;
  }
  if (floor === "scripts") {
    const { topics, settings } = readQueue(dailyPaths(eventLog));
    return `Today ${today}. Topic queue: ${topics.map((t) => t.topic).join("; ") || "(empty)"}. Daily settings: ${settings === null ? "none" : `${settings.scriptsPerDay} per day`}.`;
  }
  if (floor === "finance") {
    const m = moneySummary(eventLog, today);
    return `Today ${today}. This month: income ¥${m.incomeMonth}, costs ¥${m.costMonth} (Claude API ¥${m.apiCostMonth}), plans ¥${m.planCostMonth}, profit ¥${m.profitMonth}.`;
  }
  return `Today ${today}.`;
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

function parseJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ---- staff: plain code that carries out one action ----

export async function runAction(eventLog: string, floor: Floor, action: Record<string, unknown>, today: string, now: Date): Promise<{ ok: boolean; result: string }> {
  const data = dirname(eventLog);
  const type = String(action.type ?? "");
  try {
    if (floor === "scripts" && type === "queue_topic") {
      const paths = dailyPaths(eventLog);
      const { topics } = readQueue(paths);
      const topicId = `${String(action.topic ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "topic"}-${topics.length + 1}`;
      const topic = validateTopic({ topicId, channelKey: "battle-atlas", topic: action.topic, facts: typeof action.facts === "string" ? action.facts : "", targetSeconds: action.targetSeconds, approvedBy: "owner", ...(action.format === "long" ? { format: "long" } : {}) });
      const raw = existsSync(paths.topics) ? (JSON.parse(readFileSync(paths.topics, "utf8")) as unknown[]) : [];
      raw.push(topic);
      writeFileSync(paths.topics, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
      return { ok: true, result: `queued "${topic.topic}" (${topic.format === "long" ? "long video, " : ""}${topic.targetSeconds} s)` };
    }
    if (floor === "studio" && type === "make_storyboards") {
      const lines = await mockAll(studioPaths(eventLog), now);
      return { ok: true, result: lines.join("; ") };
    }
    if (floor === "posting" && type === "plan_post") {
      const postId = `${String(action.channel ?? "").slice(0, 12)}-${String(action.platform ?? "").slice(0, 3)}-${String(action.date ?? "").replaceAll("-", "")}-${randomUUID().slice(0, 4)}`;
      appendDesk({ recordType: "planned_post", postId, time: now.toISOString(), channelKey: action.channel, platform: action.platform, date: action.date, title: typeof action.title === "string" ? action.title.trim() : action.title, language: action.language, subtitles: action.subtitles }, join(data, "posts.jsonl"));
      return { ok: true, result: `planned ${postId}` };
    }
    if (floor === "posting" && type === "mark_post") {
      const record: Record<string, unknown> = { recordType: "post_status", postId: action.postId, time: now.toISOString(), state: action.state };
      if (typeof action.note === "string" && action.note.trim() !== "") record.note = action.note.trim().slice(0, 200);
      appendDesk(record, join(data, "posts.jsonl"));
      return { ok: true, result: `${String(action.postId)} is now ${String(action.state)}` };
    }
    if (floor === "posting" && type === "record_metrics") {
      const keys = ["views", "likes", "comments", "shares", "saves", "averageWatchSeconds", "fullWatchPercent", "newFollowers"];
      const record: Record<string, unknown> = { recordType: "post_metrics", postId: action.postId, time: now.toISOString() };
      for (const key of keys) record[key] = action[key] ?? 0;
      appendDesk(record, join(data, "posts.jsonl"));
      return { ok: true, result: `numbers saved for ${String(action.postId)}` };
    }
    if (floor === "analytics" && type === "report") {
      const ranked = rankedPerformance(readDesk(join(data, "posts.jsonl"))).slice(0, 5);
      return { ok: true, result: ranked.length === 0 ? "no numbers yet" : ranked.map((r) => `${r.view.post.title}: ${r.view.metrics!.views} views, watched ${r.watchedShare === undefined ? "-" : `${Math.round(r.watchedShare * 100)}%`} — ${r.verdict}`).join(" | ") };
    }
    if (floor === "finance" && (type === "record_income" || type === "record_expense")) {
      const entry = addMoney(eventLog, { recordType: type === "record_income" ? "income" : "expense", id: `m-${randomUUID().slice(0, 8)}`, date: action.date ?? today, source: action.source, channel: action.channel ?? "", amount: action.amount, currency: action.currency, note: action.note ?? "" });
      return { ok: true, result: `${entry.recordType} ${entry.currency === "JPY" ? "¥" : "$"}${entry.amount} from ${entry.source} on ${entry.date}` };
    }
    if (floor === "finance" && type === "summary") {
      const m = moneySummary(eventLog, today);
      return { ok: true, result: `today ¥${m.incomeToday} in; this month ¥${m.incomeMonth} in, ¥${m.costMonth} costs, ¥${m.planCostMonth} plans, profit ¥${m.profitMonth}` };
    }
    return { ok: false, result: `"${type}" is not something the ${FLOOR_PEOPLE[floor].name} can do` };
  } catch (error) {
    return { ok: false, result: error instanceof Error ? error.message.slice(0, 200) : "failed" };
  }
}

// ---- one conversation turn ----

export type ChiefInput = {
  eventLog: string;
  message: string;
  context: string;
  today: string;
  now?: () => Date;
  live: boolean;
  apiKey?: string;
  transport?: AnthropicTransport;
  // From the phone (D-079): actions that change records are not run but handed back, so the owner confirms
  // each one with a button. Reports and summaries still run.
  holdActions?: boolean;
};

export const CHANGING_ACTIONS = new Set(["queue_topic", "plan_post", "mark_post", "record_metrics", "record_income", "record_expense"]);
export type HeldAction = { floor: Floor; action: Record<string, unknown> };
export type ChiefTurn = { ok: boolean; reason?: string; reply?: string; results: string[]; held: HeldAction[] };

const CHIEF_TOKENS = 900;
const MANAGER_TOKENS = 700;

export async function talkToChief(input: ChiefInput): Promise<ChiefTurn> {
  const now = input.now ?? ((): Date => new Date());
  const text = input.message.trim().slice(0, 2000);
  if (text.length === 0) return { ok: false, reason: "empty message", results: [], held: [] };
  const results: string[] = [];
  const held: HeldAction[] = [];
  const id = randomUUID();
  write(input.eventLog, { type: "owner", id, time: now().toISOString(), text });
  const cap = parseMicros(chiefCapUsd(input.eventLog));
  let spent = chiefSpentToday(input.eventLog, input.today);
  let calls = 0;
  let micros = 0;
  const transport = input.transport ?? platformTransport();

  const ask = async (system: string, user: string, maxTokens: number): Promise<string | null> => {
    if (!input.live) {
      return null;
    }
    const reserve = Number(reservedMicros(promptTokens(system + user), maxTokens));
    if (BigInt(spent + reserve) > cap) {
      write(input.eventLog, { type: "stopped", replyTo: id, time: now().toISOString(), reason: `today's Chief limit (${moneyFromMicros(cap)} USD) is reached` });
      return null;
    }
    const gate = budgetAllows(input.eventLog, input.today, ((micros + reserve) / 1_000_000) * yenPerDollar(input.eventLog));
    if (!gate.ok) {
      write(input.eventLog, { type: "stopped", replyTo: id, time: now().toISOString(), reason: gate.reason });
      return null;
    }
    let result;
    try {
      result = await requestClaudeMessage({ apiKey: input.apiKey ?? "", maxTokens, system, user, transport });
    } catch (error) {
      // A reply that arrived but was not usable was still billed: count it before stopping.
      const billed = (error as { billed?: { inputTokens: number; outputTokens: number } }).billed;
      if (billed !== undefined) {
        const lost = Number(reservedMicros(billed.inputTokens, billed.outputTokens));
        spent += lost;
        micros += lost;
        calls += 1;
      }
      throw error;
    }
    const cost = Number(reservedMicros(result.inputTokens, result.outputTokens));
    spent += cost;
    micros += cost;
    calls += 1;
    return result.text;
  };

  try {
    const history = readChief(input.eventLog).filter((r) => r.type === "owner" || r.type === "chief").slice(-9, -1).map((r) => `${r.type === "owner" ? "Owner" : "Chief"}: ${r.text}`).join("\n");
    const chiefText = await ask(CHIEF_SYSTEM, `Company now:\n${input.context}\n\nRecent conversation:\n${history || "(none)"}\n\nOwner: ${text}`, CHIEF_TOKENS);
    if (chiefText === null) {
      const reason = input.live ? "limit" : "mock";
      write(input.eventLog, { type: "chief", id: randomUUID(), replyTo: id, time: now().toISOString(), text: input.live ? "ဒီနေ့အတွက် Chief နဲ့ စကားပြောခွင့် limit ပြည့်သွားပြီ။ မနက်ဖြန် ပြန်ပြောလို့ရမယ်။" : "(mock) Chief is not connected to Claude in this mode.", delegations: [], mode: input.live ? "live" : "mock" });
      return { ok: false, reason, ...(input.live ? { reply: "ဒီနေ့အတွက် Chief နဲ့ စကားပြောခွင့် limit ပြည့်သွားပြီ။ မနက်ဖြန် ပြန်ပြောလို့ရမယ်။" } : {}), results, held };
    }
    const parsed = parseJson(chiefText);
    const reply = typeof parsed?.reply === "string" ? parsed.reply : chiefText;
    const delegations = (Array.isArray(parsed?.delegations) ? parsed!.delegations : [])
      .filter((d): d is { floor: Floor; task: string } => typeof d === "object" && d !== null && (FLOORS as readonly string[]).includes((d as { floor?: string }).floor ?? "") && typeof (d as { task?: unknown }).task === "string")
      .slice(0, 3);
    write(input.eventLog, { type: "chief", id: randomUUID(), replyTo: id, time: now().toISOString(), text: reply, delegations, mode: "live" });
    for (const delegation of delegations) {
      const managerText = await ask(managerSystem(delegation.floor), `Floor data:\n${floorData(input.eventLog, delegation.floor, input.today)}\n\nTask from the Chief: ${delegation.task}`, MANAGER_TOKENS);
      if (managerText === null) break;
      const plan = parseJson(managerText);
      const note = typeof plan?.note === "string" ? plan.note : managerText.slice(0, 300);
      write(input.eventLog, { type: "manager", replyTo: id, time: now().toISOString(), floor: delegation.floor, task: delegation.task, text: note });
      const actions = (Array.isArray(plan?.actions) ? plan!.actions : []).filter((a): a is Record<string, unknown> => typeof a === "object" && a !== null).slice(0, 5);
      for (const action of actions) {
        if (input.holdActions === true && CHANGING_ACTIONS.has(String(action.type ?? ""))) {
          held.push({ floor: delegation.floor, action });
          write(input.eventLog, { type: "action", replyTo: id, time: now().toISOString(), floor: delegation.floor, staff: FLOOR_PEOPLE[delegation.floor].staff, action: String(action.type ?? "?"), ok: true, result: "waiting for the owner's ✅ on the phone" });
          continue;
        }
        const done = await runAction(input.eventLog, delegation.floor, action, input.today, now());
        results.push(done.result);
        write(input.eventLog, { type: "action", replyTo: id, time: now().toISOString(), floor: delegation.floor, staff: FLOOR_PEOPLE[delegation.floor].staff, action: String(action.type ?? "?"), ok: done.ok, result: done.result });
      }
    }
    return { ok: true, reply, results, held };
  } catch (error) {
    write(input.eventLog, { type: "stopped", replyTo: id, time: now().toISOString(), reason: error instanceof Error ? error.message.slice(0, 200) : "the call failed" });
    return { ok: false, reason: "failed", results, held };
  } finally {
    if (calls > 0) write(input.eventLog, { type: "cost", replyTo: id, time: now().toISOString(), micros, calls });
  }
}

export const CHIEF_MODEL = ANTHROPIC_MODEL;
