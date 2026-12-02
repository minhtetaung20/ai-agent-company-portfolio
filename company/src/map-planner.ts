// Map planner: turns a storyboard's map shots into a map spec the renderer can draw
// (content/battle-atlas/maps/<id>.json).
//  - Live: Claude reads the shot plan and writes the spec (camera, regions, arrows, places, labels). The
//    answer is checked by validateMapSpec; a spec that fails the checks is not saved. Costs about 0.03 USD a
//    video, inside its per-call ceiling and the monthly budget. Off until the owner turns it on in
//    data/map-planner-settings.json ({"live": true}).
//  - Free fallback: a plain spec made by rules (globe opening, then the region with the shot's on-screen
//    words), so a draft can always be made.
// Never overwrites a spec the owner or Claude already made.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ANTHROPIC_MODEL, platformTransport, requestClaudeMessage, type AnthropicTransport } from "./anthropic-text.ts";
import { budgetAllows } from "./budget.ts";
import { lessonsPrompt } from "./lessons.ts";
import { MapSpecError, validateMapSpec, type MapSpec } from "./map-render.ts";
import { yenPerDollar } from "./money.ts";
import { moneyFromMicros, parseMicros, promptTokens, reservedMicros } from "./text-run.ts";

export const MAP_PLANNER_MAX_USD = "0.05";
const MAX_TOKENS = 3000;
// The weekly long video has about seven times the map shots (D-074).
export const LONG_MAP_PLANNER_MAX_USD = "0.25";
const LONG_MAX_TOKENS = 16000;

type BoardShot = { number: number; start: number; end: number; media: string; type: string; onScreen: string; prompt: string; narration: string };
export type Board = { requestId: string; topic: string; shots: (BoardShot & { sourceShot?: number })[]; aspect?: "9:16" | "16:9"; format?: string; parent?: string };

// Where the note under the map sits: bottom centre of the frame.
function noteSpot(board: { aspect?: string }): [number, number] {
  return board.aspect === "16:9" ? [960, 800] : [540, 1610];
}

export type MapPlannerPaths = { studio: string; specs: string; log: string; dataDir: string };
export function mapPlannerPaths(eventLog: string): MapPlannerPaths {
  const data = dirname(eventLog);
  const content = join(data, "..", "..", "content", "battle-atlas");
  return { studio: join(content, "studio"), specs: join(content, "maps"), log: join(data, "maps.jsonl"), dataDir: data };
}

const SYSTEM = "You plan the map animations of a history video channel. Answer with one JSON object only: no prose, no markdown fences. Use only coordinates you are confident about; never invent places.";

// Where the map textures exist (map views must stay inside the East Asia map).
const COVER = "Map views (view \"map\") can only be used inside longitude 98 to 152 and latitude 22 to 54 (East Asia). Relief detail exists for 118.5-128.5 E, 37.5-43.5 N; sharp flat coasts for 124-131 E, 32.5-38.5 N. For places outside East Asia use only view \"globe\".";

export function mapPrompt(board: Board, lessons: string): string {
  const shots = board.shots.filter((s) => s.media === "map").map((s) => `Shot ${s.number} | ${Math.round((s.end - s.start) * 10) / 10} s | ${s.type} | on screen: ${s.onScreen} | picture: ${s.prompt} | narration: ${s.narration}`).join("\n");
  return [
    `Video topic: ${board.topic}`,
    "Map shots to plan:",
    shots,
    lessons,
    COVER,
    "Write a JSON object with these keys:",
    '"requestId": "' + board.requestId + '",',
    '"header": {"date": short date like "612 AD", "title": the battle name in capitals (at most 26 characters), "sub": two sides like "GOGURYEO VS SUI"},',
    '"regions": an object of up to 3 named regions, each {"color": "red" or "blue", "polygons": [[[lon, lat], ...]]} with 6 to 20 points tracing the realm on land (enemy red, the side the story follows blue),',
    '"shots": one entry per map shot above, same numbers, each {"number", "seconds" (the shot length above), "view": "globe" or "map", "tint": [region names], "camera": keys, optional "arrows", "places", "labels", "counter", "stamp"}.',
    "Globe camera keys are [t, lon, lat, radius] with radius 430 (whole Earth) to 6000 (one region). Map camera keys are [t, lon, lat, distance, pitch] with distance 600 (close) to 2600 (wide) and pitch 55 to 85 degrees. t runs from 0 to the shot length; use 2 keys, a slow push in.",
    'Arrows: {"path": [[lon, lat], 3 to 6 points], "color": "red" or "blue", "width": 18 to 32, "start": s, "end": s, "label": short text}. Places: {"lon", "lat", "kind": "fortress" | "city" | "x", "name": capitals, "color", "start"}. Labels: {"lon", "lat", "text": capitals, "color": "red" | "blue" | "ink" | "river", "size": 28 to 60, "start"}, or {"screen": ' + JSON.stringify(noteSpot(board)) + ', "text", "font": "sans", "size": 34} for a note under the map. Counter: {"from", "to", "start", "end", "color", "caption"}. Stamp: {"text", "start", "color", "style": "outline" or "fill"}.',
    board.aspect === "16:9" ? "The video is 16:9 (1920x1080): screen notes go at [960, 800]; keep map content wide rather than tall." : "",
    "Rules: the first shot is a globe that zooms toward the region. Every arrow, place and label must sit inside the camera's view at that moment. Keep labels apart so they do not overlap. Put the on-screen words of each shot on screen. All texts in English capitals, at most 40 characters.",
  ].filter((line) => line !== "").join("\n");
}

// A clip's spec from its long video's spec: shots renumbered to the clip, notes moved to the vertical frame.
export function clipSpec(board: Board, parent: MapSpec): MapSpec {
  const byNumber = new Map(parent.shots.map((s) => [s.number, s]));
  const shots = board.shots.filter((s) => s.media === "map" && s.sourceShot !== undefined && byNumber.has(s.sourceShot)).map((s) => {
    const from = byNumber.get(s.sourceShot!)!;
    const seconds = Math.max(0.5, Math.min(30, Math.round((s.end - s.start) * 10) / 10));
    const scale = seconds / Math.max(0.5, from.seconds);
    const json = JSON.parse(JSON.stringify(from)) as Record<string, unknown> & { labels?: { screen?: [number, number] }[]; camera: number[][] };
    for (const label of json.labels ?? []) if (label.screen !== undefined) label.screen = [540, label.screen[1] >= 700 ? 1610 : Math.round((label.screen[1] * 1920) / 1080)];
    json.camera = json.camera.map((k) => [Math.round(k[0]! * scale * 100) / 100, ...k.slice(1)]);
    return { ...json, number: s.number, seconds };
  });
  return validateMapSpec({ ...parent, requestId: board.requestId, shots });
}

// The free fallback: a simple spec from rules.
export function ruleSpec(board: Board): MapSpec {
  const mapShots = board.shots.filter((s) => s.media === "map");
  const shots = mapShots.map((s, i) => {
    const seconds = Math.max(0.5, Math.min(30, Math.round((s.end - s.start) * 10) / 10));
    const words = s.onScreen.replace(/["“”]/g, "").toUpperCase().slice(0, 40);
    if (i === 0 || /globe/i.test(s.type)) {
      return { number: s.number, seconds, view: "globe" as const, camera: [[0, 40, 15, 430], [seconds, 124, 39, 3200]], labels: words ? [{ screen: noteSpot(board), text: words, font: "sans", size: 40, start: Math.min(1, seconds / 3) }] : [] };
    }
    return { number: s.number, seconds, view: "map" as const, camera: [[0, 123.5, 39.5, 2200, 72], [seconds, 124.5, 39.5, 1700, 64]], labels: words ? [{ screen: noteSpot(board), text: words, font: "sans", size: 40, start: 0.4 }] : [] };
  });
  return validateMapSpec({ requestId: board.requestId, header: { date: "", title: board.topic.split(":")[0]!.toUpperCase().slice(0, 26), sub: "" }, regions: {}, shots });
}

export function claudeAllowed(dataDir: string): boolean {
  const file = join(dataDir, "map-planner-settings.json");
  if (!existsSync(file)) return false;
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as { live?: unknown }).live === true;
  } catch {
    return false;
  }
}

function parseJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new MapSpecError("Claude did not answer with JSON.");
  return JSON.parse(text.slice(start, end + 1));
}

// Map views outside the textures would show an empty page: refuse them.
export function coverageProblems(spec: MapSpec): string[] {
  const problems: string[] = [];
  for (const s of spec.shots) {
    if (s.view !== "map") continue;
    for (const k of s.camera) if (k[1]! < 98 || k[1]! > 152 || k[2]! < 22 || k[2]! > 54) problems.push(`shot ${s.number}: the map camera leaves East Asia`);
  }
  return problems;
}

export type PlanResult = { id: string; status: "made" | "kept" | "rules" | "skipped"; note: string; costMicros: number };

export async function planMaps(input: { paths: MapPlannerPaths; id: string; eventLog: string; today: string; live: boolean; apiKey?: string; transport?: AnthropicTransport; now?: () => Date }): Promise<PlanResult> {
  const now = input.now ?? ((): Date => new Date());
  const specFile = join(input.paths.specs, `${input.id}.json`);
  if (existsSync(specFile)) return { id: input.id, status: "kept", note: "a map spec already exists", costMicros: 0 };
  const boardFile = join(input.paths.studio, `${input.id}.json`);
  if (!existsSync(boardFile)) return { id: input.id, status: "skipped", note: "no storyboard", costMicros: 0 };
  const board = JSON.parse(readFileSync(boardFile, "utf8")) as Board;
  if (!board.shots.some((s) => s.media === "map")) return { id: input.id, status: "skipped", note: "no map shots", costMicros: 0 };
  const save = (spec: MapSpec): void => {
    mkdirSync(input.paths.specs, { recursive: true });
    writeFileSync(specFile, `${JSON.stringify(spec, null, 1)}\n`, "utf8");
  };
  const log = (record: Record<string, unknown>): void => {
    mkdirSync(dirname(input.paths.log), { recursive: true });
    appendFileSync(input.paths.log, `${JSON.stringify({ requestId: input.id, time: now().toISOString(), ...record })}\n`, "utf8");
  };
  const fallback = (why: string, cost: number): PlanResult => {
    save(ruleSpec(board));
    log({ type: "rules", reason: why });
    return { id: input.id, status: "rules", note: `simple map spec by rules (${why})`, costMicros: cost };
  };
  // A clip uses the long video's own map shots (the same pictures), turned to the vertical frame.
  if (board.parent !== undefined) {
    const parentFile = join(input.paths.specs, `${board.parent}.json`);
    if (!existsSync(parentFile)) return { id: input.id, status: "skipped", note: "the long video has no map spec yet", costMicros: 0 };
    try {
      save(clipSpec(board, validateMapSpec(JSON.parse(readFileSync(parentFile, "utf8")))));
      log({ type: "clip", parent: board.parent });
      return { id: input.id, status: "made", note: `map spec cut from ${board.parent}`, costMicros: 0 };
    } catch (error) {
      return fallback(error instanceof Error ? error.message.slice(0, 160) : "the long video's spec could not be used", 0);
    }
  }
  if (!input.live || input.apiKey === undefined || input.apiKey.trim() === "") return fallback("free mode", 0);
  // Paid planning is off until the owner turns it on (data/map-planner-settings.json {"live": true}).
  if (!claudeAllowed(input.paths.dataDir)) return fallback("Claude map planning is not turned on by the owner", 0);
  const user = mapPrompt(board, lessonsPrompt(input.paths.dataDir, "shot_planner"));
  const long = board.format === "long";
  const maxTokens = long ? LONG_MAX_TOKENS : MAX_TOKENS;
  const capUsd = long ? LONG_MAP_PLANNER_MAX_USD : MAP_PLANNER_MAX_USD;
  const reserve = reservedMicros(promptTokens(SYSTEM + user), maxTokens);
  if (reserve > parseMicros(capUsd)) return fallback(`the call could cost more than ${capUsd} USD`, 0);
  const gate = budgetAllows(input.eventLog, input.today, (Number(reserve) / 1_000_000) * yenPerDollar(input.eventLog));
  if (!gate.ok) return fallback(gate.reason, 0);
  let cost = 0;
  try {
    const result = await requestClaudeMessage({ apiKey: input.apiKey, maxTokens, system: SYSTEM, user, transport: input.transport ?? platformTransport() });
    cost = Number(reservedMicros(result.inputTokens, result.outputTokens));
    log({ type: "cost", model: ANTHROPIC_MODEL, micros: cost, inputTokens: result.inputTokens, outputTokens: result.outputTokens });
    const spec = validateMapSpec(parseJson(result.text));
    if (spec.requestId !== input.id) throw new MapSpecError("the spec names another video");
    const coverage = coverageProblems(spec);
    if (coverage.length > 0) throw new MapSpecError(coverage.join("; "));
    const planned = new Set(board.shots.filter((s) => s.media === "map").map((s) => s.number));
    if (spec.shots.some((s) => !planned.has(s.number))) throw new MapSpecError("the spec has shots that are not map shots");
    save(spec);
    log({ type: "made", shots: spec.shots.length });
    return { id: input.id, status: "made", note: `map spec by Claude, ${spec.shots.length} shots, ${moneyFromMicros(BigInt(cost))} USD`, costMicros: cost };
  } catch (error) {
    const billed = (error as { billed?: { inputTokens: number; outputTokens: number } }).billed;
    if (billed !== undefined && cost === 0) {
      cost = Number(reservedMicros(billed.inputTokens, billed.outputTokens));
      log({ type: "cost", model: ANTHROPIC_MODEL, micros: cost, inputTokens: billed.inputTokens, outputTokens: billed.outputTokens });
    }
    return fallback(error instanceof Error ? error.message.slice(0, 160) : "the answer could not be used", cost);
  }
}

const COMPANY = fileURLToPath(new URL("..", import.meta.url));

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const eventLog = join(COMPANY, "data", "events.jsonl");
  const paths = mapPlannerPaths(eventLog);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const live = process.env.TEXT_RUN_MODE === "live";
  const key = process.env.CAPY_TEXT_RUN_KEY;
  // long videos and shorts first, then clips (a clip's maps are cut from its long video's spec)
  const isClip = (id: string): boolean => {
    try {
      return typeof (JSON.parse(readFileSync(join(paths.studio, `${id}.json`), "utf8")) as { parent?: unknown }).parent === "string";
    } catch {
      return false;
    }
  };
  const ids = process.argv[2] === "plan-all"
    ? (existsSync(paths.studio) ? readdirSync(paths.studio).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).sort((a, b) => Number(isClip(a)) - Number(isClip(b)) || a.localeCompare(b)) : [])
    : process.argv[2] === "plan" && process.argv[3] ? [process.argv[3]] : null;
  if (ids === null) {
    process.stderr.write("usage: map-planner.ts plan <id> | plan-all\n");
    process.exitCode = 1;
  } else {
    (async () => {
      for (const id of ids) {
        const r = await planMaps({ paths, id, eventLog, today, live, ...(key ? { apiKey: key } : {}) });
        process.stdout.write(`${id}: ${r.status}, ${r.note}\n`);
      }
    })().catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : "failed"}\n`);
      process.exitCode = 1;
    });
  }
}
