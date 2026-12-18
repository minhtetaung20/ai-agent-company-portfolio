// Map-shot renderer support: map specs, the render page, saving finished clips.
// The drawing itself runs in the office window (public/map-render.js) and costs nothing.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const MAP_ASSETS = fileURLToPath(new URL("../../assets/maps/", import.meta.url));
export const FONT_ASSETS = fileURLToPath(new URL("../../assets/fonts/", import.meta.url));
export const RENDER_SCRIPT = fileURLToPath(new URL("../public/map-render.js", import.meta.url));
export const DRAFT_SCRIPT = fileURLToPath(new URL("../public/draft-cut.js", import.meta.url));
export const BRAND_SCRIPT = fileURLToPath(new URL("../public/brand.js", import.meta.url));
export const AIA_SCRIPT = fileURLToPath(new URL("../public/aia-render.js", import.meta.url));
export const BADGE_SCRIPT = fileURLToPath(new URL("../public/status-badge.js", import.meta.url));
// A 15-minute 16:9 draft at 6 Mbit/s is about 680 MB (D-080: a 10:42 draft at 8 Mbit/s hit the old 400 MB limit).
export const RENDER_BODY_LIMIT = 1000 * 1024 * 1024;

const ASSET_TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".png": "image/png", ".json": "application/json", ".ttf": "font/ttf" };
const ASSET_NAME = /^[a-z0-9][a-z0-9-]{0,40}\.(jpg|png|json|ttf)$/i;
const SPEC_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const COLORS = new Set(["red", "blue", "ink", "river", "gold", "grey", "paper"]);

export class MapSpecError extends Error {}

export type MapPaths = { specs: string; renders: string; drafts: string };

export function mapPaths(eventLog: string): MapPaths {
  const content = join(dirname(eventLog), "..", "..", "content", "battle-atlas");
  return { specs: join(content, "maps"), renders: join(content, "renders"), drafts: join(content, "drafts") };
}

type Key = number[];
export type MapShot = {
  number: number;
  seconds: number;
  view: "map" | "globe";
  camera: Key[];
  [extra: string]: unknown;
};
export type MapSpec = { requestId: string; header?: unknown; regions?: Record<string, unknown>; shots: MapShot[] };

function isNum(value: unknown, lo: number, hi: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= lo && value <= hi;
}

function checkLonLat(lon: unknown, lat: unknown, where: string): void {
  if (!isNum(lon, -180, 180) || !isNum(lat, -85, 85)) throw new MapSpecError(`${where}: longitude/latitude out of range`);
}

function checkText(value: unknown, where: string, max = 80): void {
  if (value !== undefined && (typeof value !== "string" || value.length > max)) throw new MapSpecError(`${where}: text must be under ${max} characters`);
}

function checkColor(value: unknown, where: string): void {
  if (value !== undefined && (typeof value !== "string" || !COLORS.has(value))) throw new MapSpecError(`${where}: unknown colour`);
}

function checkPath(path: unknown, where: string): void {
  if (!Array.isArray(path) || path.length < 2 || path.length > 40) throw new MapSpecError(`${where}: a path needs 2 to 40 points`);
  for (const point of path) {
    if (!Array.isArray(point) || point.length !== 2) throw new MapSpecError(`${where}: each point is [lon, lat]`);
    checkLonLat(point[0], point[1], where);
  }
}

// Checks a map spec so the page never draws something broken or unsafe.
export function validateMapSpec(raw: unknown): MapSpec {
  if (typeof raw !== "object" || raw === null) throw new MapSpecError("The map spec must be an object.");
  const spec = raw as Record<string, unknown>;
  if (typeof spec.requestId !== "string" || !SPEC_ID.test(spec.requestId)) throw new MapSpecError("requestId is missing or not a simple id.");
  if (spec.regions !== undefined) {
    if (typeof spec.regions !== "object" || spec.regions === null) throw new MapSpecError("regions must be an object.");
    for (const [name, region] of Object.entries(spec.regions)) {
      const r = region as Record<string, unknown>;
      checkColor(r.color, `region ${name}`);
      const polys = r.polygons ?? (r.polygon === undefined ? undefined : [r.polygon]);
      if (!Array.isArray(polys) || polys.length === 0) throw new MapSpecError(`region ${name}: needs polygons`);
      for (const poly of polys) {
        if (!Array.isArray(poly) || poly.length < 3 || poly.length > 400) throw new MapSpecError(`region ${name}: a polygon needs 3 to 400 points`);
        for (const p of poly) {
          if (!Array.isArray(p)) throw new MapSpecError(`region ${name}: bad point`);
          checkLonLat(p[0], p[1], `region ${name}`);
        }
      }
    }
  }
  // a weekly long video (8-12 minutes) has up to about 150 shots (D-074)
  if (!Array.isArray(spec.shots) || spec.shots.length === 0 || spec.shots.length > 150) throw new MapSpecError("shots must list 1 to 150 map shots.");
  const seen = new Set<number>();
  for (const s of spec.shots as Record<string, unknown>[]) {
    const where = `shot ${String(s.number)}`;
    if (!Number.isInteger(s.number) || (s.number as number) < 1 || (s.number as number) > 300 || seen.has(s.number as number)) throw new MapSpecError(`${where}: number must be a unique whole number 1-300`);
    seen.add(s.number as number);
    if (!isNum(s.seconds, 0.5, 30)) throw new MapSpecError(`${where}: seconds must be 0.5 to 30`);
    if (s.view !== "map" && s.view !== "globe") throw new MapSpecError(`${where}: view must be map or globe`);
    if (!Array.isArray(s.camera) || s.camera.length === 0 || s.camera.length > 20) throw new MapSpecError(`${where}: camera needs 1 to 20 keys`);
    for (const key of s.camera as unknown[]) {
      if (!Array.isArray(key)) throw new MapSpecError(`${where}: bad camera key`);
      if (s.view === "map") {
        if (key.length !== 5 || !isNum(key[0], 0, 30) || !isNum(key[3], 150, 6000) || !isNum(key[4], 20, 90)) throw new MapSpecError(`${where}: map camera keys are [t, lon, lat, distance 150-6000, pitch 20-90]`);
        checkLonLat(key[1], key[2], where);
      } else {
        if (key.length !== 4 || !isNum(key[0], 0, 30) || !isNum(key[3], 200, 9000)) throw new MapSpecError(`${where}: globe camera keys are [t, lon, lat, radius 200-9000]`);
        checkLonLat(key[1], key[2], where);
      }
    }
    for (const arrow of (s.arrows ?? []) as Record<string, unknown>[]) {
      checkPath(arrow.path, where);
      checkColor(arrow.color, where);
      checkText(arrow.label, where, 40);
    }
    for (const place of (s.places ?? []) as Record<string, unknown>[]) {
      checkLonLat(place.lon, place.lat, where);
      checkText(place.name, where, 40);
      checkColor(place.color, where);
    }
    for (const label of (s.labels ?? []) as Record<string, unknown>[]) {
      if (label.screen === undefined) checkLonLat(label.lon, label.lat, where);
      if (typeof label.text !== "string" || label.text.length === 0) throw new MapSpecError(`${where}: a label needs text`);
      checkText(label.text, where, 60);
      checkColor(label.color, where);
    }
    for (const name of (s.tint ?? []) as unknown[]) {
      if (typeof name !== "string" || spec.regions === undefined || !Object.hasOwn(spec.regions, name)) throw new MapSpecError(`${where}: tint names an unknown region`);
    }
  }
  return raw as MapSpec;
}

export function readMapSpec(paths: MapPaths, id: string): MapSpec | undefined {
  if (!SPEC_ID.test(id)) return undefined;
  const file = join(paths.specs, `${id}.json`);
  if (!existsSync(file)) return undefined;
  return validateMapSpec(JSON.parse(readFileSync(file, "utf8")));
}

export type RenderedClip = { shot: number; file: string; bytes: number };

export function listRenders(paths: MapPaths, id: string): RenderedClip[] {
  if (!SPEC_ID.test(id)) return [];
  const dir = join(paths.renders, id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const match = /^shot-(\d{2})\.(mp4|webm)$/.exec(name);
    return match === null ? [] : [{ shot: Number(match[1]), file: name, bytes: statSync(join(dir, name)).size }];
  }).sort((a, b) => a.shot - b.shot);
}

// Accepts only real MP4 or WebM video bytes; writes shot-NN.<ext> (replacing an older render).
export function saveRender(paths: MapPaths, id: string, shot: number, bytes: Buffer): RenderedClip {
  if (!SPEC_ID.test(id)) throw new MapSpecError("Bad id.");
  if (!Number.isInteger(shot) || shot < 1 || shot > 99) throw new MapSpecError("Bad shot number.");
  const isMp4 = bytes.length > 12 && bytes.subarray(4, 8).toString("latin1") === "ftyp";
  const isWebm = bytes.length > 4 && bytes.readUInt32BE(0) === 0x1a45dfa3;
  if (!isMp4 && !isWebm) throw new MapSpecError("That is not a video file.");
  const dir = join(paths.renders, id);
  mkdirSync(dir, { recursive: true });
  const name = `shot-${String(shot).padStart(2, "0")}.${isMp4 ? "mp4" : "webm"}`;
  const temp = join(dir, `.${name}.part`);
  writeFileSync(temp, bytes);
  renameSync(temp, join(dir, name));
  return { shot, file: name, bytes: bytes.length };
}

export function assetFile(kind: "maps" | "fonts", name: string): { body: Buffer; contentType: string } | undefined {
  if (!ASSET_NAME.test(name)) return undefined;
  const file = join(kind === "maps" ? MAP_ASSETS : FONT_ASSETS, name);
  if (!existsSync(file)) return undefined;
  const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
  return { body: readFileSync(file), contentType: ASSET_TYPES[ext] ?? "application/octet-stream" };
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// JSON placed inside a <script type="application/json"> block, safe against </script>.
function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export function renderMapPage(spec: MapSpec, token: string, done: RenderedClip[]): string {
  const data = { spec, token, saveUrl: `/render/${spec.requestId}`, saveMethod: "POST" };
  const doneList = done.length === 0 ? "none yet" : done.map((clip) => `shot ${clip.shot} (${(clip.bytes / 1e6).toFixed(1)} MB)`).join(", ");
  const shots = spec.shots.map((s) => `<li>Shot ${s.number}: ${s.view === "globe" ? "globe" : "map"}, ${s.seconds} s</li>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Map shots · ${escape(spec.requestId)}</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,"Segoe UI","Myanmar Text",sans-serif;padding:16px}
main{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;max-width:1100px;margin:0 auto}
canvas{height:min(86vh,1100px);max-width:100%;aspect-ratio:9/16;border-radius:10px;background:#ece4d0}
#side{flex:1 1 280px;min-width:0;display:grid;gap:12px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
section{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px}.muted{color:var(--muted)}
button{font:600 16px system-ui;padding:10px 16px;border-radius:10px;border:0;background:#3f7fd8;color:#fff;cursor:pointer}button:disabled{opacity:.5}
</style></head><body><main><canvas id="frame" width="1080" height="1920"></canvas><div id="side"><nav><a href="/">Office</a><a href="/studio">Studio</a><a href="/studio/${encodeURIComponent(spec.requestId)}">Storyboard</a></nav>
<section><h1 style="margin:0 0 6px;font-size:22px">Map shots</h1><p class="muted">Drawn on this laptop from the Battle Atlas map textures. Free: no credits are used. Test renders only, not for posting.</p><p id="status">Loading…</p><button id="start" hidden>Make the map clips</button></section>
<section><b>Shots</b><ul>${shots}</ul><p class="muted">Already saved: ${escape(doneList)}</p></section></div></main>
<script type="application/json" id="render-data">${safeJson(data)}</script><script type="module" src="/map-render.js"></script></body></html>`;
}

// ---- draft cut: the whole video put together (maps drawn, other shots as placeholders, subtitles) ----

export type DraftBoard = { requestId: string; topic: string; totalSeconds: number; aspect?: "9:16" | "16:9"; format?: string; parent?: string; thumbnail?: string; chapters?: { title: string; line: number }[]; shots: { number: number; start: number; end: number; media: string; type: string; onScreen: string; prompt: string; narration: string }[] };

export function draftInfo(paths: MapPaths, id: string, lang = "en"): { file: string; bytes: number; savedAt: string } | undefined {
  if (!SPEC_ID.test(id)) return undefined;
  const file = join(paths.drafts, `${id}${lang === "my" ? ".my" : ""}.mp4`);
  if (!existsSync(file)) return undefined;
  const st = statSync(file);
  return { file: `${id}${lang === "my" ? ".my" : ""}.mp4`, bytes: st.size, savedAt: st.mtime.toISOString() };
}

export function saveDraft(paths: MapPaths, id: string, bytes: Buffer, lang = "en"): { file: string; bytes: number } {
  if (!SPEC_ID.test(id)) throw new MapSpecError("Bad id.");
  if (!(bytes.length > 12 && bytes.subarray(4, 8).toString("latin1") === "ftyp")) throw new MapSpecError("That is not an MP4 video.");
  mkdirSync(paths.drafts, { recursive: true });
  const name = `${id}${lang === "my" ? ".my" : ""}.mp4`;
  const temp = join(paths.drafts, `.${name}.part`);
  writeFileSync(temp, bytes);
  renameSync(temp, join(paths.drafts, name));
  return { file: name, bytes: bytes.length };
}

// The small phone copy of a draft (D-072): drafts/<id>[.my].preview.mp4, at most 60 MB.
export const PREVIEW_BODY_LIMIT = 60 * 1024 * 1024;
export function savePreview(paths: MapPaths, id: string, bytes: Buffer, lang = "en"): { file: string; bytes: number } {
  if (!SPEC_ID.test(id)) throw new MapSpecError("Bad id.");
  if (!(bytes.length > 12 && bytes.subarray(4, 8).toString("latin1") === "ftyp")) throw new MapSpecError("That is not an MP4 video.");
  mkdirSync(paths.drafts, { recursive: true });
  const name = `${id}${lang === "my" ? ".my" : ""}.preview.mp4`;
  const temp = join(paths.drafts, `.${name}.part`);
  writeFileSync(temp, bytes);
  renameSync(temp, join(paths.drafts, name));
  return { file: name, bytes: bytes.length };
}

// The YouTube thumbnail of a long video (D-075): drafts/<id>.thumb.jpg, a JPEG under 2 MB.
export const THUMB_BODY_LIMIT = 2 * 1024 * 1024;
export function saveThumbnail(paths: MapPaths, id: string, bytes: Buffer): { file: string; bytes: number } {
  if (!SPEC_ID.test(id)) throw new MapSpecError("Bad id.");
  if (!(bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) throw new MapSpecError("That is not a JPEG picture.");
  mkdirSync(paths.drafts, { recursive: true });
  const name = `${id}.thumb.jpg`;
  const temp = join(paths.drafts, `.${name}.part`);
  writeFileSync(temp, bytes);
  renameSync(temp, join(paths.drafts, name));
  return { file: name, bytes: bytes.length };
}

export type DraftVoice = { provider: string; totalSeconds: number; chunks: { file: string }[]; checks: string[] };

export type DraftBurmese = { title: string; lines: string[] };

export type DraftAudio = { music?: { id: string }; sfx: { id: string; start: number }[] };

export function renderDraftPage(board: DraftBoard, spec: MapSpec | undefined, token: string, saved: ReturnType<typeof draftInfo>, timeline?: DraftVoice, lang = "en", burmese?: DraftBurmese, audio?: DraftAudio): string {
  const my = lang === "my";
  const wide = board.aspect === "16:9";
  const data = { aspect: wide ? "16:9" : "9:16", thumbTitle: board.thumbnail ?? "", board, spec: spec ?? null, timeline: timeline ?? null, music: audio?.music ?? null, sfx: audio?.sfx ?? [], voiceUrl: `/voice/${board.requestId}`, token, saveUrl: `/draft/${board.requestId}`, saveMethod: "POST", lang: my ? "my" : "en", hasBurmese: (burmese?.lines.length ?? 0) > 0, burmeseTitle: my ? burmese?.title ?? "" : "", burmeseLines: my ? burmese?.lines ?? [] : [] };
  const length = timeline?.totalSeconds ?? board.totalSeconds;
  const maps = board.shots.filter((s) => s.media === "map").length;
  const drawn = spec === undefined ? 0 : board.shots.filter((s) => s.media === "map" && spec.shots.some((m) => m.number === s.number)).length;
  const others = board.shots.length - maps;
  const notes = [
    `${board.shots.length} shots, ${Math.round(length * 10) / 10} s${timeline ? " (timed by the voice)" : ""}.`,
    `Map shots drawn: ${drawn} of ${maps}${drawn < maps ? " (the rest show a placeholder: no map spec for them yet)" : ""}.`,
    `Image and clip shots: ${others}, shown as placeholders until Higgsfield is connected.`,
    my ? `Burmese version for Facebook: Burmese subtitles${burmese && burmese.lines.length > 0 ? ` (${burmese.lines.length} lines)` : " (no Burmese lines in the script)"}, no voice until the Burmese voice is connected. No YouTube branding.` : timeline ? `Voice: ${timeline.provider === "windows" ? "free Windows test voice (not the channel voice)" : timeline.provider}, ${timeline.chunks.length} chunks. ${timeline.checks.join(" ")}` : "No voice yet: the narration is shown as subtitles.",
    my ? "" : audio?.music ? `Music: ${audio.music.id}, constant level 10 dB under the voice; ${audio.sfx.length} short sounds.` : "No music: add licensed music to assets/music and the license registry.",
    wide ? `Long video for YouTube (16:9), ${Math.round(length / 6) / 10} minutes.` : length <= 60 ? "Warning: 60 s or shorter. TikTok videos must be over 60 s." : "Length is over 60 s (TikTok rule OK).",
  ].filter((n) => n !== "").map((n) => `<li>${escape(n)}</li>`).join("");
  const savedLine = saved === undefined ? "No draft saved yet." : `Saved: content/battle-atlas/drafts/${escape(saved.file)} (${(saved.bytes / 1e6).toFixed(1)} MB, ${escape(saved.savedAt.slice(0, 16).replace("T", " "))} UTC).`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Draft cut · ${escape(board.requestId)}${my ? " · Burmese" : ""}</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--accent:#7aa7ff;--warn:#f2b84b;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,"Segoe UI","Myanmar Text",sans-serif;padding:16px}
main{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;max-width:1100px;margin:0 auto}
canvas{${wide ? "width:min(100%,960px);aspect-ratio:16/9" : "height:min(86vh,1100px);max-width:100%;aspect-ratio:9/16"};border-radius:10px;background:#ece4d0}
#side{flex:1 1 280px;min-width:0;display:grid;gap:12px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
section{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px}.muted{color:var(--muted)}ul{margin:0;padding-left:18px}
button{font:600 16px system-ui;padding:10px 16px;border-radius:10px;border:0;background:#3f7fd8;color:#fff;cursor:pointer}button:disabled{opacity:.5}
</style></head><body><main><canvas id="frame" width="${wide ? 1920 : 1080}" height="${wide ? 1080 : 1920}"></canvas><div id="side"><nav><a href="/">Office</a><a href="/studio">Studio</a><a href="/studio/${encodeURIComponent(board.requestId)}">Storyboard</a></nav>
<section><h1 style="margin:0 0 6px;font-size:22px">Draft cut${my ? " · မြန်မာ (Facebook)" : ""}</h1><p><a href="/draft/${encodeURIComponent(board.requestId)}${my ? "" : "?lang=my"}">${my ? "English version" : "Burmese version"}</a></p><p class="muted">${escape(board.topic)}</p><p class="muted">The whole video put together on this laptop so you can watch the full length. Free. A test draft, not for posting.</p><p id="status">Loading…</p><button id="start" hidden>Make the draft video</button></section>
<section><ul>${notes}</ul><p class="muted">${savedLine}</p></section></div></main>
<script type="application/json" id="draft-data">${safeJson(data)}</script><script type="module" src="/draft-cut.js"></script></body></html>`;
}

// Progress and errors reported by a draft or map page, so they can be seen after the window is closed.
export function recordRenderStatus(eventLog: string, id: string, raw: string): { state: string; message: string } {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new MapSpecError("Bad status.");
  }
  const v = value as Record<string, unknown>;
  const states = ["started", "working", "done", "failed"];
  if (typeof v.state !== "string" || !states.includes(v.state) || typeof v.message !== "string") throw new MapSpecError("Bad status.");
  const status = { id, state: v.state, message: v.message.replace(/[\u0000-\u001f]/g, " ").slice(0, 300), time: new Date().toISOString() };
  const file = join(dirname(eventLog), "render-status.json");
  writeFileSync(`${file}.part`, `${JSON.stringify(status, null, 2)}\n`, "utf8");
  renameSync(`${file}.part`, file);
  return status;
}
