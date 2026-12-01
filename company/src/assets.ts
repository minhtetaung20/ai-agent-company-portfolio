// Asset and license registry (company/rules/assets.json) and the record of which assets each video used.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ASSETS_FILE = fileURLToPath(new URL("../rules/assets.json", import.meta.url));

export type AssetEntry = { id: string; kind: string; name: string; file: string; source: string; license: string; added: string; usableInVideo: boolean };

export function loadAssets(file = ASSETS_FILE): AssetEntry[] {
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { assets?: AssetEntry[] };
    return Array.isArray(raw.assets) ? raw.assets : [];
  } catch {
    return [];
  }
}

// The assets a draft used: fonts and maps always; the voice that made it; music and sounds when present.
export function draftAssets(opts: { voiceProvider?: string; music?: string[] }): string[] {
  const used = ["font-cinzel", "font-oswald", "map-relief-korea", "map-east-asia"];
  if (opts.voiceProvider === "windows") used.push("voice-windows");
  for (const m of opts.music ?? []) used.push(m);
  return used;
}

// Writes content/battle-atlas/drafts/<id>.assets.json and returns problems (unknown or not allowed in a video).
export function recordDraftAssets(draftsDir: string, id: string, used: string[], registry = loadAssets(), now = new Date()): string[] {
  const known = new Map(registry.map((a) => [a.id, a]));
  const problems: string[] = [];
  for (const u of used) {
    const a = known.get(u);
    if (a === undefined) problems.push(`Asset ${u} is not in the license registry.`);
    else if (!a.usableInVideo) problems.push(`${a.name}: ${a.license}.`);
  }
  mkdirSync(draftsDir, { recursive: true });
  writeFileSync(join(draftsDir, `${id}.assets.json`), `${JSON.stringify({ id, time: now.toISOString(), used, problems }, null, 2)}\n`, "utf8");
  return problems;
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function renderAssetsPage(registry = loadAssets()): string {
  const rows = registry.map((a) => `<tr><td>${escape(a.kind)}</td><td>${escape(a.name)}<br><span class="muted">${escape(a.file)}</span></td><td>${escape(a.source)}</td><td class="${a.usableInVideo ? "" : "bad"}">${escape(a.license)}</td><td>${escape(a.added)}</td></tr>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Assets</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--bad:#ff8a8a;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,"Segoe UI","Myanmar Text",sans-serif;padding:24px 16px}main{max-width:1000px;margin:0 auto;display:grid;gap:16px}
a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px;overflow-x:auto}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:6px;border-top:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:500;border:0}.muted{color:var(--muted)}.bad{color:var(--bad)}h1{margin:0;font-size:24px}
</style></head><body><main><nav><a href="/">Office</a><a href="/calendar">Calendar</a><a href="/report">Report</a><a href="/assets">Assets</a><a href="/review">Review</a></nav>
<header><h1>Assets and licenses</h1><p class="muted">Everything a video uses, where it came from and its license (playbook R1). Each draft records the assets it used.</p></header>
<section><table><thead><tr><th>Kind</th><th>Asset</th><th>Source</th><th>License</th><th>Added</th></tr></thead><tbody>${rows}</tbody></table></section></main></body></html>`;
}

// ---- music and sound effects for a draft ----

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export type AudioAsset = AssetEntry & { tags?: string[] };

// Music and sounds that may be used in a posted video and whose file is on the laptop.
export function audioAssets(kind: "music" | "sfx", registry = loadAssets() as AudioAsset[], root = REPO_ROOT): AudioAsset[] {
  return registry.filter((a) => a.kind === kind && a.usableInVideo && /^assets\/(music|sfx)\/[A-Za-z0-9._ -]+\.(wav|mp3|m4a|ogg)$/.test(a.file) && existsSync(join(root, a.file)));
}

export function audioAssetFile(id: string, registry = loadAssets() as AudioAsset[], root = REPO_ROOT): string | undefined {
  const a = [...audioAssets("music", registry, root), ...audioAssets("sfx", registry, root)].find((x) => x.id === id);
  return a === undefined ? undefined : join(root, a.file);
}

type SpecShot = { number: number; seconds: number; arrows?: { start?: number }[]; stamp?: { start: number } };

// One music bed per video (a different one per video when several exist) and a short sound at the start
// of each arrow ("whoosh") and stamp ("hit"), at most 8, all placed on the voice timeline.
export function audioPlan(id: string, shots: { number: number; start: number; end: number }[], specShots: SpecShot[], registry = loadAssets() as AudioAsset[], root = REPO_ROOT): { music?: { id: string }; sfx: { id: string; start: number }[] } {
  const music = audioAssets("music", registry, root);
  const sfx = audioAssets("sfx", registry, root);
  const pick = (tag: string) => sfx.find((s) => (s.tags ?? []).includes(tag));
  const whoosh = pick("whoosh");
  const hit = pick("hit");
  const plan: { music?: { id: string }; sfx: { id: string; start: number }[] } = { sfx: [] };
  if (music.length > 0) {
    let h = 0;
    for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    plan.music = { id: music[h % music.length]!.id };
  }
  for (const spec of specShots) {
    const shot = shots.find((s) => s.number === spec.number);
    if (shot === undefined) continue;
    const scale = (shot.end - shot.start) / Math.max(0.1, spec.seconds);
    if (whoosh) for (const a of spec.arrows ?? []) plan.sfx.push({ id: whoosh.id, start: shot.start + (a.start ?? 0) * scale });
    if (hit && spec.stamp) plan.sfx.push({ id: hit.id, start: shot.start + spec.stamp.start * scale });
  }
  plan.sfx = plan.sfx.sort((a, b) => a.start - b.start).slice(0, 8);
  return plan;
}
