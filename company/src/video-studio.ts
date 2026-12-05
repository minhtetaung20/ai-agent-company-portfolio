import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { learnFromChecks } from "./lessons.ts";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parseClipPlan, readScriptLog, validateScriptRequest, type ClipPlan, type ScriptRequest, type ScriptRole } from "./script-desk.ts";
import { similarityChecks } from "./similarity.ts";

// The video studio turns a written script package into a storyboard: one card per shot with its time,
// type, on-screen text, narration line and generation prompt, and how it will be made. For now it runs
// only as a free mock. The Higgsfield provider refuses to run until the owner connects it with a key and
// a credit ceiling, so no credits can be spent from here.

export type ShotMedia = "map" | "image" | "clip";

export type Shot = {
  number: number;
  sourceShot?: number; // clip boards: the long video's shot this one comes from
  start: number;
  end: number;
  type: string;
  media: ShotMedia;
  onScreen: string;
  prompt: string;
  narration: string;
  lines?: [number, number]; // the narration lines (1-based, inclusive) this shot carries, when shots were grouped
};

// One shot per narration line is the plan. When the shot planner gives fewer shots than lines, no line is
// dropped: the lines are shared out in order over the shots (D-080; the first real long script had 103 shots
// for 130 lines, and the missing 27 lines would have been silent). Extra shots get no narration.
export function assignLines<T extends object>(plan: T[], lines: string[]): (T & { narration: string; lines?: [number, number] })[] {
  if (plan.length === 0) return [];
  if (plan.length >= lines.length) return plan.map((shot, i) => ({ ...shot, narration: lines[i] ?? "", ...(i < lines.length ? { lines: [i + 1, i + 1] as [number, number] } : {}) }));
  return plan.map((shot, k) => {
    const from = Math.floor((k * lines.length) / plan.length);
    const to = Math.floor(((k + 1) * lines.length) / plan.length);
    return { ...shot, narration: lines.slice(from, to).join(" "), lines: [from + 1, to] as [number, number] };
  });
}

// The shot that carries a narration line (for chapters and clips).
export function shotForLine<S extends { number: number; lines?: [number, number] }>(shots: S[], line: number): S | undefined {
  return shots.find((s) => (s.lines ? s.lines[0] <= line && line <= s.lines[1] : s.number === line));
}

// format: "short" (vertical, one video), "long" (16:9 weekly YouTube video with chapters and a clip plan) or
// "clip" (a vertical 65-90 s clip cut from a long video, D-074). Missing means short.
export type BoardFormat = "short" | "long" | "clip";
export type Aspect = "9:16" | "16:9";
export type Chapter = { title: string; line: number };

export type Storyboard = {
  requestId: string;
  topic: string;
  format?: BoardFormat;
  aspect?: Aspect;
  chapters?: Chapter[];
  clips?: ClipPlan[];
  parent?: string; // clip: the long video it was cut from
  thumbnail?: string; // long: the thumbnail words
  clip?: { number: number; hook: string; title: string; caption: string; fromLine: number; toLine: number };
  mode: "mock";
  provider: string;
  createdAt: string;
  targetSeconds: number;
  totalSeconds: number;
  shots: Shot[];
  counts: Record<ShotMedia, number>;
  checks: string[];
  creditsUsed: 0;
};

export class StudioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StudioError";
  }
}

const SHOT_LINE = /^\s*Shot\s+(\d+)\s*\|\s*([\d.]+)\s*[-–]\s*([\d.]+)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*(.+?)\s*$/i;

// Maps and globes are drawn in code for free; portraits and paper cut-outs need an image; cinematic shots need a clip.
export function mediaFor(type: string): ShotMedia {
  const t = type.toLowerCase();
  if (t.includes("cinematic")) return "clip";
  if (t.includes("portrait") || t.includes("cutout") || t.includes("cut-out")) return "image";
  return "map";
}

export function parseShotPlan(text: string): Omit<Shot, "narration">[] {
  const shots: Omit<Shot, "narration">[] = [];
  for (const line of text.split("\n")) {
    const match = SHOT_LINE.exec(line);
    if (match === null) continue;
    const type = match[4]!.trim();
    shots.push({
      number: Number(match[1]),
      start: Number(match[2]),
      end: Number(match[3]),
      type,
      media: mediaFor(type),
      onScreen: match[5]!.trim(),
      prompt: match[6]!.trim(),
    });
  }
  return shots;
}

export function narrationLines(section: string): string[] {
  const lines = section.split("\n");
  const start = lines.findIndex((line) => /^Narration:/i.test(line.trim()));
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (/^(Caption|Hashtags):/i.test(trimmed)) break;
    const match = /^\d+[.)]\s+(.*)$/.exec(trimmed);
    if (match !== null) out.push(match[1]!);
  }
  return out;
}

// "Chapter 2: The Trap at Salsu | starts at line 18"
export function parseChapters(section: string): Chapter[] {
  const out: Chapter[] = [];
  for (const line of section.split("\n")) {
    const m = /^\s*Chapter\s+\d+\s*[:.-]\s*(.+?)\s*\|\s*starts?\s+at\s+line\s+(\d+)\s*$/i.exec(line);
    if (m !== null) out.push({ title: m[1]!.slice(0, 80), line: Number(m[2]) });
  }
  return out;
}

export function boardFormat(board: { format?: BoardFormat }): BoardFormat {
  return board.format ?? "short";
}

export function buildStoryboard(request: ScriptRequest, sections: ReadonlyMap<ScriptRole, string>, now: Date, provider = "mock"): Storyboard {
  if (request.format === "long") return buildLongStoryboard(request, sections, now, provider);
  const plan = parseShotPlan(sections.get("shot_planner") ?? "");
  const lines = narrationLines(sections.get("scriptwriter") ?? "");
  const shots: Shot[] = assignLines(plan, lines);
  const totalSeconds = shots.length === 0 ? 0 : Math.max(...shots.map((shot) => shot.end));
  const counts: Record<ShotMedia, number> = { map: 0, image: 0, clip: 0 };
  for (const shot of shots) counts[shot.media] += 1;
  const checks: string[] = [];
  if (shots.length === 0) checks.push("No shots could be read from the shot plan.");
  if (shots.length > 0 && shots.length !== lines.length) checks.push(`${shots.length} shots for ${lines.length} narration lines.`);
  if (shots.length > 0 && totalSeconds <= 60) checks.push(`Runs ${totalSeconds} s; TikTok needs more than 60 s.`);
  if (shots.length > 0 && Math.abs(totalSeconds - request.targetSeconds) > request.targetSeconds * 0.15) checks.push(`Runs ${totalSeconds} s against a ${request.targetSeconds} s target.`);
  const first = shots[0];
  if (first !== undefined && first.start !== 0) checks.push("The first shot does not start at 0 s.");
  if (first !== undefined && first.end - first.start > 4) checks.push(`The first shot holds ${first.end - first.start} s; the hook needs a change within 3 s.`);
  for (let i = 1; i < shots.length; i += 1) {
    if (shots[i]!.start !== shots[i - 1]!.end) checks.push(`Gap or overlap between shot ${shots[i - 1]!.number} and shot ${shots[i]!.number}.`);
  }
  if (shots.some((shot) => shot.prompt.length < 10)) checks.push("A shot has no usable prompt.");
  if (checks.length === 0) checks.push("Storyboard OK.");
  return { requestId: request.requestId, topic: request.topic, mode: "mock", provider, createdAt: now.toISOString(), targetSeconds: request.targetSeconds, totalSeconds, shots, counts, checks, creditsUsed: 0 };
}

function timingChecks(shots: Shot[]): string[] {
  const checks: string[] = [];
  for (let i = 1; i < shots.length; i += 1) {
    if (shots[i]!.start !== shots[i - 1]!.end) checks.push(`Gap or overlap between shot ${shots[i - 1]!.number} and shot ${shots[i]!.number}.`);
  }
  if (shots.some((shot) => shot.prompt.length < 10)) checks.push("A shot has no usable prompt.");
  return checks;
}

function countMedia(shots: Shot[]): Record<ShotMedia, number> {
  const counts: Record<ShotMedia, number> = { map: 0, image: 0, clip: 0 };
  for (const shot of shots) counts[shot.media] += 1;
  return counts;
}

// The weekly long video: 16:9, chapters, and the clip plan the clip boards are cut from.
function buildLongStoryboard(request: ScriptRequest, sections: ReadonlyMap<ScriptRole, string>, now: Date, provider: string): Storyboard {
  const plan = parseShotPlan(sections.get("shot_planner") ?? "");
  const lines = narrationLines(sections.get("scriptwriter") ?? "");
  const shots: Shot[] = assignLines(plan, lines);
  const totalSeconds = shots.length === 0 ? 0 : Math.max(...shots.map((shot) => shot.end));
  const chapters = parseChapters(sections.get("scriptwriter") ?? "");
  const clips = parseClipPlan(sections.get("clip_editor") ?? "").filter((c) => c.toLine <= lines.length).slice(0, 7);
  const checks: string[] = [];
  if (shots.length === 0) checks.push("No shots could be read from the shot plan.");
  if (shots.length > 0 && shots.length !== lines.length) checks.push(`${shots.length} shots for ${lines.length} narration lines${shots.length < lines.length ? " (lines shared out over the shots; none dropped)" : ""}.`);
  if (shots.length > 0 && (totalSeconds < 480 || totalSeconds > 720)) checks.push(`Runs ${totalSeconds} s; a long video runs 8 to 12 minutes.`);
  if (chapters.length < 5) checks.push(`${chapters.length} chapters; a long video has 5 to 7.`);
  if (clips.length < 5) checks.push(`${clips.length} clips in the clip plan; a long video gives 5 to 7.`);
  for (let i = 1; i < clips.length; i += 1) if (clips[i]!.fromLine <= clips[i - 1]!.toLine) checks.push(`Clips ${clips[i - 1]!.number} and ${clips[i]!.number} overlap.`);
  checks.push(...timingChecks(shots));
  // playbook: never the same shot type more than three times in a row (YouTube "repetitive" rule)
  for (let i = 3; i < shots.length; i += 1) {
    const t = shots[i]!.type.toLowerCase();
    if ([1, 2, 3].every((k) => shots[i - k]!.type.toLowerCase() === t)) {
      checks.push(`Shots ${shots[i - 3]!.number}-${shots[i]!.number} are all "${shots[i]!.type}": mix the picture.`);
      break;
    }
  }
  if (checks.length === 0) checks.push("Storyboard OK.");
  const thumbnail = /^\s*Thumbnail:\s*(.+)$/im.exec(sections.get("scriptwriter") ?? "")?.[1]?.trim().slice(0, 60);
  return { requestId: request.requestId, topic: request.topic, format: "long", aspect: "16:9", chapters, clips, ...(thumbnail ? { thumbnail } : {}), mode: "mock", provider, createdAt: now.toISOString(), targetSeconds: request.targetSeconds, totalSeconds, shots, counts: countMedia(shots), checks, creditsUsed: 0 };
}

// Cuts the clip boards out of a long board (vertical, for TikTok and Shorts). Each clip opens with its hook
// (a new line, spoken over the picture of the clip's first shot) and then the long video's own lines, so
// the voice of those lines is reused rather than paid for again.
export function clipBoards(long: Storyboard, now: Date): Storyboard[] {
  if (boardFormat(long) !== "long" || long.clips === undefined) return [];
  return long.clips.map((c) => {
    // the shots that carry the clip's lines
    const picked = long.shots.filter((s) => { const [a, b] = s.lines ?? [s.number, s.number]; return a <= c.toLine && b >= c.fromLine; });
    const first = picked[0];
    const hookShot: Shot | undefined = first === undefined ? undefined : { ...first, number: 1, start: 0, end: 3, narration: c.hook, onScreen: c.hook.toUpperCase().slice(0, 40) };
    let t = hookShot?.end ?? 0;
    const body = picked.map((s, i) => {
      const length = s.end - s.start;
      const shot = { ...s, number: i + 2, start: t, end: t + length, sourceShot: s.number };
      t += length;
      return shot;
    });
    const shots = [...(hookShot ? [{ ...hookShot, sourceShot: first!.number }] : []), ...body] as Shot[];
    const total = shots.length === 0 ? 0 : shots[shots.length - 1]!.end;
    const checks: string[] = [];
    if (total <= 60) checks.push(`Clip ${c.number} runs ${total} s; TikTok needs more than 60 s.`);
    if (total > 180) checks.push(`Clip ${c.number} runs ${total} s; Shorts take at most 180 s.`);
    if (checks.length === 0) checks.push("Storyboard OK.");
    return {
      requestId: `${long.requestId}-c${c.number}`.slice(0, 60),
      topic: `${c.title} (${long.topic})`.slice(0, 300),
      format: "clip" as const,
      aspect: "9:16" as const,
      parent: long.requestId,
      clip: { number: c.number, hook: c.hook, title: c.title, caption: c.caption, fromLine: c.fromLine, toLine: c.toLine },
      mode: "mock" as const,
      provider: long.provider,
      createdAt: now.toISOString(),
      targetSeconds: total,
      totalSeconds: total,
      shots,
      counts: countMedia(shots),
      checks,
      creditsUsed: 0 as const,
    };
  });
}

// ---- providers ----

export type MediaProvider = { name: string; makeShot: (shot: Shot) => Promise<string> };

export const mockProvider: MediaProvider = {
  name: "mock",
  makeShot: async (shot) => `mock-${shot.media}-${shot.number}`,
};

// Not connected yet. It refuses before any network call, so it can never spend credits by mistake.
export const higgsfieldProvider: MediaProvider = {
  name: "higgsfield",
  makeShot: async () => {
    throw new StudioError("Higgsfield is not connected to the software yet: it needs the owner's approval, an API key and a credit ceiling.");
  },
};

// ---- run ----

export type StudioPaths = { scriptLog: string; requests: string; output: string; log: string };

export function studioPaths(eventLog: string): StudioPaths {
  const data = dirname(eventLog);
  return {
    scriptLog: join(data, "scripts.jsonl"),
    requests: join(data, "script-requests"),
    output: join(data, "..", "..", "content", "battle-atlas", "studio"),
    log: join(data, "studio.jsonl"),
  };
}

function liveSections(paths: StudioPaths, requestId: string): Map<ScriptRole, string> | undefined {
  const records = readScriptLog(paths.scriptLog);
  if (!records.some((record) => record.recordType === "script_done" && record.requestId === requestId && record.mode === "live")) return undefined;
  const sections = new Map<ScriptRole, string>();
  for (const record of records) {
    if (record.recordType === "script_role" && record.requestId === requestId && record.mode === "live") sections.set(record.role, record.text);
  }
  return sections;
}

// Makes a mock storyboard for every written live script that has none yet. Returns one line per request.
export async function mockAll(paths: StudioPaths, now: Date, provider: MediaProvider = mockProvider): Promise<string[]> {
  if (provider.name !== "mock") throw new StudioError("Only the mock studio can run from here.");
  if (!existsSync(paths.requests)) return ["no script requests"];
  const lines: string[] = [];
  for (const name of readdirSync(paths.requests).filter((file) => file.endsWith(".json")).sort()) {
    let request: ScriptRequest;
    try {
      request = validateScriptRequest(JSON.parse(readFileSync(join(paths.requests, name), "utf8")));
    } catch {
      lines.push(`${name}: skipped, request unreadable`);
      continue;
    }
    const sections = liveSections(paths, request.requestId);
    if (sections === undefined) {
      lines.push(`${request.requestId}: skipped, no written script yet`);
      continue;
    }
    if (existsSync(join(paths.output, `${request.requestId}.json`))) continue; // made already
    const board = buildStoryboard(request, sections, now, provider.name);
    // our own earlier videos: a title or opening too close to one is a "repetitive content" risk (D-074)
    const similar = similarityChecks(readScriptLog(paths.scriptLog), request.requestId);
    if (similar.length > 0) board.checks = [...board.checks.filter((c) => c !== "Storyboard OK."), ...similar];
    learnFromChecks(dirname(paths.log), board.checks, request.requestId, now);
    for (const shot of board.shots) await provider.makeShot(shot);
    mkdirSync(paths.output, { recursive: true });
    writeFileSync(join(paths.output, `${request.requestId}.json`), `${JSON.stringify(board, null, 2)}\n`, "utf8");
    for (const clip of clipBoards(board, now)) {
      writeFileSync(join(paths.output, `${clip.requestId}.json`), `${JSON.stringify(clip, null, 2)}\n`, "utf8");
      lines.push(`${clip.requestId}: clip ${clip.clip!.number} of ${request.requestId}, ${clip.shots.length} shots, ${clip.totalSeconds} s`);
    }
    mkdirSync(dirname(paths.log), { recursive: true });
    appendFileSync(paths.log, `${JSON.stringify({ recordType: "storyboard", requestId: request.requestId, time: now.toISOString(), mode: "mock", shots: board.shots.length, creditsUsed: 0 })}\n`, "utf8");
    lines.push(`${request.requestId}: storyboard, ${board.shots.length} shots (${board.counts.map} map, ${board.counts.image} image, ${board.counts.clip} clip), ${board.totalSeconds} s, 0 credits`);
  }
  return lines.length === 0 ? ["no script requests"] : lines;
}

const BOARD_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;

export function readStoryboard(paths: StudioPaths, id: string): Storyboard | undefined {
  if (!BOARD_ID.test(id)) return undefined;
  const file = join(paths.output, `${id}.json`);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Storyboard;
  } catch {
    return undefined;
  }
}

export function listStoryboards(paths: StudioPaths): Storyboard[] {
  if (!existsSync(paths.output)) return [];
  return readdirSync(paths.output).filter((name) => name.endsWith(".json")).sort()
    .map((name) => readStoryboard(paths, name.slice(0, -5)))
    .filter((board): board is Storyboard => board !== undefined);
}

// ---- pages ----

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const MEDIA: Record<ShotMedia, { label: string; color: string; note: string }> = {
  map: { label: "Map", color: "#3f7fd8", note: "drawn in code, free" },
  image: { label: "Image", color: "#c0749a", note: "Higgsfield image" },
  clip: { label: "Clip", color: "#d89a3f", note: "Higgsfield video" },
};

const STYLE = `:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--warn:#f2b84b;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI","Myanmar Text",sans-serif;padding:24px 16px}
main{max-width:1000px;margin:0 auto;display:grid;gap:16px}h1{margin:0;font-size:24px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
.muted{color:var(--muted)}.ok{color:var(--ok)}.warn{color:var(--warn)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px}
.card{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden;display:grid}
.card svg{display:block;width:100%;height:auto}.card div{padding:12px;display:grid;gap:6px}
.tag{display:inline-block;font-size:12px;border-radius:99px;padding:0 8px;color:#fff}
.prompt{font-size:13px;color:var(--muted)}ul{margin:0;padding-left:18px}section{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px;min-width:0}`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main><nav><a href="/">Office</a><a href="/today">Today</a><a href="/scripts">Scripts</a><a href="/studio">Studio</a><a href="/health">Health</a></nav>${body}</main></body></html>`;
}

function frame(shot: Shot): string {
  const media = MEDIA[shot.media];
  const words = shot.onScreen.length > 48 ? `${shot.onScreen.slice(0, 46)}…` : shot.onScreen;
  return `<svg viewBox="0 0 320 180" role="img" aria-label="Shot ${shot.number} placeholder"><rect width="320" height="180" fill="#0f1628"/><rect x="0" y="0" width="320" height="180" fill="${media.color}" opacity=".22"/><text x="16" y="34" fill="#fff" font-size="22" font-weight="700" font-family="system-ui,sans-serif">${shot.number}</text><text x="16" y="60" fill="#dfe6f5" font-size="13" font-family="system-ui,sans-serif">${escape(shot.type)}</text><text x="16" y="150" fill="#fff" font-size="12" font-family="system-ui,sans-serif">${escape(words)}</text><text x="304" y="34" fill="#fff" font-size="13" text-anchor="end" font-family="system-ui,sans-serif">${shot.start}–${shot.end} s</text><text x="304" y="168" fill="#c8d0e2" font-size="10" text-anchor="end" font-family="system-ui,sans-serif">mock frame</text></svg>`;
}

export function renderStudioList(paths: StudioPaths): string {
  const boards = listStoryboards(paths);
  const kind = (board: Storyboard): string => board.format === "long" ? "Long video (16:9) · " : board.format === "clip" ? `Clip ${board.clip?.number ?? ""} of ${board.parent ?? ""} · ` : "";
  const items = boards.map((board) => `<li><a href="/studio/${encodeURIComponent(board.requestId)}">${escape(board.topic)}</a><br><span class="muted">${escape(kind(board))}${board.shots.length} shots · ${board.totalSeconds} s · ${board.counts.map} map, ${board.counts.image} image, ${board.counts.clip} clip · ${board.creditsUsed} credits used</span></li>`).join("");
  return page("Studio", `<header><h1>Video Studio</h1><p class="muted">Storyboards made from written scripts. Mock only: nothing is generated and no credits are used until the owner connects Higgsfield.</p></header><section>${items === "" ? '<p class="muted">No storyboards yet.</p>' : `<ul>${items}</ul>`}</section>`);
}

export type MapStatus = { hasSpec: boolean; rendered: number[]; draftSaved?: boolean };

export function renderStoryboardPage(board: Storyboard, maps?: MapStatus): string {
  const checks = board.checks.map((check) => `<li class="${check === "Storyboard OK." ? "ok" : "warn"}">${escape(check)}</li>`).join("");
  const cards = board.shots.map((shot) => {
    const media = MEDIA[shot.media];
    return `<article class="card">${frame(shot)}<div><span><span class="tag" style="background:${media.color}">${media.label}</span> <span class="muted">${media.note}</span></span><b>${escape(shot.narration || "(no narration line)")}</b><span class="muted">On screen: ${escape(shot.onScreen)}</span><span class="prompt">${escape(shot.prompt)}</span></div></article>`;
  }).join("");
  const draftLine = maps === undefined ? "" : `<section><b>Draft cut</b> <span class="muted">the whole video put together, free, for checking</span><p><a href="/draft/${encodeURIComponent(board.requestId)}">Open the draft cut</a> · ${maps.draftSaved === true ? "a draft is saved" : "no draft saved yet"}</p></section>`;
  const mapLine = maps === undefined ? "" : maps.hasSpec
    ? `<section><b>Map shots</b> <span class="muted">drawn free on this laptop</span><p><a href="/render/${encodeURIComponent(board.requestId)}">Open the map renderer</a> · ${maps.rendered.length === 0 ? "no clips saved yet" : `saved: shot ${maps.rendered.join(", ")}`}</p></section>`
    : `<section><b>Map shots</b> <span class="muted">No map spec yet for this video.</span></section>`;
  return page(board.topic, `<header><h1>${escape(board.topic)}</h1><p class="muted">Storyboard · ${board.mode} · ${board.shots.length} shots · ${board.totalSeconds} s of ${board.targetSeconds} s target · ${board.counts.map} map, ${board.counts.image} image, ${board.counts.clip} clip · ${board.creditsUsed} credits used</p></header><section><ul>${checks}</ul></section>${draftLine}${mapLine}<div class="grid">${cards}</div>`);
}

// ---- CLI ----

const COMPANY = fileURLToPath(new URL("..", import.meta.url));

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "mock-all") {
    process.stderr.write("usage: video-studio.ts mock-all\n");
    process.exitCode = 1;
  } else {
    mockAll(studioPaths(join(COMPANY, "data", "events.jsonl")), new Date()).then((lines) => {
      process.stdout.write(`${lines.join("\n")}\n`);
    }, (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : "failed"}\n`);
      process.exitCode = 1;
    });
  }
}
