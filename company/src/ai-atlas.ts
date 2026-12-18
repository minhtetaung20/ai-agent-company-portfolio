// Ready folders (D-081): finished videos made outside the company (with Claude in chat) are reviewed and
// posted by the company. Put two files in content/<channel>/ready/ (channel: battle-atlas or ai-atlas):
//   <name>.mp4  the finished video
//   <name>.txt  a few optional header lines, then the caption:
//                 Post: 2026-12-08 21:30        posting time, Japan time
//                 Platform: facebook, tiktok    where it goes (facebook, tiktok, youtube, youtube_shorts, youtube_my)
//                 Title: ...                    YouTube title (else the caption's first line)
//                 Approved: chat                D-104: the owner already decided it with Claude in chat — no
//                                               review card; it goes out at its time like an approved video
//                 Comment: ...                  D-104: the first comment the company writes under the post
//               (an optional <name>.jpg is the YouTube thumbnail)
// D-104 checks for Battle Atlas (owner's language split): Facebook and the Myanmar YouTube get the Burmese file and
// a Burmese caption; TikTok and the English YouTube the English one; no links in a Facebook caption. A file that
// breaks these is not taken, and the owner is told why.
// AI Atlas Myanmar defaults to Facebook + TikTok at the next free evening 20:00. A Battle Atlas video needs its
// Platform line (the Burmese Facebook file and the English TikTok file are different files); without Post it
// takes the release plan's daily time (Facebook 21:30, TikTok 09:00, Shorts 07:00, YouTube 23:00).
// Within 5 minutes the office makes one review card per platform; after Approve they go out like the company's
// own videos (YouTube/Facebook scheduled by themselves, TikTok as an inbox draft plus the caption on the phone).
// Works offline (it only reads files and writes the review log).

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { channelDir, type Channel } from "./channels.ts";
import { readJsonLines } from "./jsonl.ts";
import { queueNotice } from "./notify.ts";
import { createPackage, decide, jstToMs, nextSlot, reviewsFile, reviewViews } from "./review.ts";

const POST = /^\s*post\s*:\s*(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})\s*$/i;
const PLATFORM = /^\s*platforms?\s*:\s*(.+)$/i;
const TITLE = /^\s*title\s*:\s*(.+)$/i;
const CHECKS = /^\s*checks\s*:\s*(.+)$/i; // the studio's own checks (D-093), shown on the review card
const APPROVED = /^\s*approved\s*:\s*(.+)$/i;
const COMMENT = /^\s*comment\s*:\s*(.+)$/i;
const BURMESE = /[\u1000-\u109F]/g;

// D-104: Burmese where the owner's split says Burmese, English where it says English; no links on Facebook.
export function scheduleProblem(channel: Channel, platform: string, caption: string): string | undefined {
  if (channel !== "battle-atlas") return undefined;
  const letters = caption.replace(/[\s\d\p{P}\p{S}]/gu, "");
  const burmeseShare = letters.length === 0 ? 0 : (caption.match(BURMESE)?.length ?? 0) / letters.length;
  const burmese = platform === "facebook" || platform === "youtube_my";
  if (burmese && burmeseShare < 0.3) return `${platform} က မြန်မာ version (မြန်မာ caption) ဖြစ်ရမယ်`;
  if (!burmese && burmeseShare > 0.3) return `${platform} က English version (English caption) ဖြစ်ရမယ်`;
  if (platform === "facebook" && /https?:\/\/|www\.|youtu\.?be/i.test(caption)) return "Facebook caption ထဲမှာ link မထည့်ရ";
  return undefined;
}

// The first comments the company writes under a post (D-104), by video id.
export function firstCommentsFile(dataDir: string): string {
  return join(dataDir, "first-comments.json");
}
export function firstComment(dataDir: string, requestId: string): string | undefined {
  try {
    const all = JSON.parse(readFileSync(firstCommentsFile(dataDir), "utf8")) as Record<string, unknown>;
    const c = all[requestId];
    return typeof c === "string" && c.trim() !== "" ? c.trim().slice(0, 1000) : undefined;
  } catch {
    return undefined;
  }
}
function saveFirstComment(dataDir: string, requestId: string, text: string): void {
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(readFileSync(firstCommentsFile(dataDir), "utf8")) as Record<string, unknown>;
  } catch {
    // a new file
  }
  all[requestId] = text;
  writeFileSync(firstCommentsFile(dataDir), `${JSON.stringify(all, null, 1)}\n`, "utf8");
}
const KNOWN = ["facebook", "tiktok", "youtube", "youtube_shorts", "youtube_my"];
const DEFAULT_TIME: Record<string, [number, number]> = { facebook: [21, 30], tiktok: [9, 0], youtube_shorts: [7, 0], youtube: [23, 0], youtube_my: [20, 0] };

export function readyDir(dataDir: string, channel: Channel = "ai-atlas"): string {
  return join(channelDir(dataDir, channel), "ready");
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "video";
}

// The first reviewable day at the platform's time with no ready-folder video of this channel there yet.
function freeSlot(dataDir: string, channel: Channel, platform: string, now: Date): string {
  const [h, m] = channel === "ai-atlas" ? [20, 0] : DEFAULT_TIME[platform] ?? [21, 30];
  const taken = new Set(reviewViews(dataDir, now).filter((v) => (v.channel ?? "battle-atlas") === channel && v.platform === platform && (v.source === "ready" || v.channel === "ai-atlas")).map((v) => v.publishAt.slice(0, 10)));
  let slot = nextSlot(now, h, m);
  for (let i = 0; i < 30 && taken.has(slot.slice(0, 10)); i += 1) {
    const d = new Date(Date.parse(`${slot.slice(0, 10)}T00:00:00Z`) + 86400000);
    slot = `${d.toISOString().slice(0, 10)}T${slot.slice(11)}`;
  }
  return slot;
}

export function readyIntake(dataDir: string, channel: Channel, now = new Date()): string[] {
  const dir = readyDir(dataDir, channel);
  if (!existsSync(dir)) return [];
  const prefix = channel === "ai-atlas" ? "aia" : "ext";
  const known = new Set(readJsonLines<{ type?: string; requestId?: string }>(reviewsFile(dataDir)).filter((r) => r.type === "package").map((r) => r.requestId));
  const made: string[] = [];
  for (const file of readdirSync(dir).filter((f) => /^[\w .()-]{1,120}\.mp4$/i.test(f) && !f.endsWith(".preview.mp4"))) {
    const base = file.replace(/\.mp4$/i, "");
    const requestId = `${prefix}-${slug(base)}`;
    if (known.has(requestId)) continue;
    const video = join(dir, file);
    const text = join(dir, `${base}.txt`);
    // still being copied? wait until the files have rested for 2 minutes (the studio's own files are written whole
    // and carry its Checks line, so they go at once: D-093)
    const own = existsSync(text) && /^\s*checks\s*:/im.test(readFileSync(text, "utf8").split("\n\n")[0] ?? "");
    if (!own && now.getTime() - statSync(video).mtimeMs < 2 * 60_000) continue;
    if (!existsSync(text)) {
      queueNotice(dataDir, "review_blocked", `ready-nocaption:${requestId}`, `🟡 ${file}: caption ဖိုင် (${base}.txt) မရှိသေးလို့ စောင့်နေပါတယ်။`, now);
      continue;
    }
    const lines = readFileSync(text, "utf8").replace(/^﻿/, "").replace(/\r/g, "").split("\n");
    let post: RegExpExecArray | null = null;
    let platforms: string[] = channel === "ai-atlas" ? ["facebook", "tiktok"] : [];
    let title = "";
    let checks: string[] = [];
    let approved = false;
    let comment = "";
    let i = 0;
    for (; i < lines.length && i < 8; i += 1) {
      const line = lines[i]!;
      const p = POST.exec(line);
      const pl = PLATFORM.exec(line);
      const t = TITLE.exec(line);
      const c = CHECKS.exec(line);
      const a = APPROVED.exec(line);
      const cm = COMMENT.exec(line);
      if (p) post = p;
      else if (a) approved = !/^(no|false|0)$/i.test(a[1]!.trim());
      else if (cm) comment = cm[1]!.trim();
      else if (c) checks = c[1]!.split(" | ").map((x) => x.trim()).filter(Boolean).slice(0, 6);
      else if (pl) platforms = pl[1]!.toLowerCase().split(/[,\s]+/).map((x) => x.replace(/^youtube-?shorts$|^shorts$/, "youtube_shorts").replace(/^youtube-?my$/, "youtube_my")).filter((x) => KNOWN.includes(x));
      else if (t) title = t[1]!.trim();
      else break;
    }
    const caption = lines.slice(i).join("\n").trim();
    if (platforms.length === 0) {
      queueNotice(dataDir, "review_blocked", `ready-noplatform:${requestId}`, `🟡 ${file}: ဘယ်မှာ တင်မလဲ မသိလို့ စောင့်နေပါတယ်။ ${base}.txt ရဲ့ ပထမစာကြောင်းမှာ "Platform: facebook" (ဒါမှမဟုတ် tiktok, youtube, youtube_shorts) ထည့်ပါ။`, now);
      continue;
    }
    const fixed = post ? `${post[1]}T${post[2]!.padStart(2, "0")}:${post[3]}` : undefined;
    const problems = [...new Set(platforms)].map((pl) => scheduleProblem(channel, pl, caption)).filter((x): x is string => x !== undefined);
    if (problems.length > 0) {
      queueNotice(dataDir, "review_blocked", `ready-split:${requestId}`, `🚫 ${file}: မယူပါ — ${problems.join("၊ ")}။ ${base}.txt ကို ပြင်ပါ (ဒါမှမဟုတ် Claude ကို ပြင်ခိုင်းပါ)။`, now);
      continue;
    }
    // a time decided in chat is kept even when it is soon; a time already passed is not posted by itself
    if (approved && (fixed === undefined || jstToMs(fixed) <= now.getTime())) {
      queueNotice(dataDir, "review_blocked", `ready-time:${requestId}`, `🚫 ${file}: "Approved" ဖြစ်ပေမဲ့ "Post:" အချိန် မရှိ (ဒါမှမဟုတ် ကျော်သွားပြီ) လို့ မယူပါ။`, now);
      continue;
    }
    if (comment !== "") saveFirstComment(dataDir, requestId, comment);
    for (const platform of [...new Set(platforms)]) {
      const publishAt = approved ? fixed! : fixed !== undefined && jstToMs(fixed) > now.getTime() + 30 * 60_000 ? fixed : freeSlot(dataDir, channel, platform, now);
      try {
        const id = createPackage(dataDir, { requestId, platform, publishAt, caption, channel, source: "ready", video: file, ...(title ? { title } : {}), checks: checks.length ? checks : ["Finished outside the company (no automatic checks): watch it fully before Approve."] }, now).id;
        // D-104: decided with Claude in chat: no review card, it waits for its time
        if (approved) decide(dataDir, id, "approved", "", [], now);
        made.push(id);
      } catch (error) {
        queueNotice(dataDir, "review_blocked", `ready-fail:${requestId}:${platform}`, `🚫 ${file} (${platform}) ကို Review မပို့နိုင်ပါ: ${error instanceof Error ? error.message : "error"}`, now);
      }
    }
  }
  return made;
}

export function aiAtlasIntake(dataDir: string, now = new Date()): string[] {
  return readyIntake(dataDir, "ai-atlas", now);
}

// Both ready folders (the office runs this every 5 minutes).
export function allReadyIntake(dataDir: string, now = new Date()): string[] {
  return [...readyIntake(dataDir, "battle-atlas", now), ...readyIntake(dataDir, "ai-atlas", now)];
}
