// AI Atlas Myanmar intake (D-081). AI Atlas Myanmar videos are finished outside the company (with Claude in
// chat). To have the company review-and-post one, put two files in content/ai-atlas/ready/:
//   <name>.mp4  the finished video (vertical, Burmese)
//   <name>.txt  the caption; an optional first line "Post: 2026-12-08 20:00" sets the posting time (Japan time)
// Within 5 minutes the office makes two review cards (Facebook AI Atlas Myanmar Page and TikTok aiatlas.mm),
// at the given time or the next free evening at 20:00. After Approve they go out like Battle Atlas videos:
// Facebook scheduled by itself, TikTok as an inbox draft plus the caption on the phone.
// Works offline (it only reads files and writes the review log).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { channelDir } from "./channels.ts";
import { readJsonLines } from "./jsonl.ts";
import { queueNotice } from "./notify.ts";
import { createPackage, jstToMs, nextSlot, reviewsFile, reviewViews } from "./review.ts";

const POST = /^\s*post\s*:\s*(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})\s*$/i;

export function readyDir(dataDir: string): string {
  return join(channelDir(dataDir, "ai-atlas"), "ready");
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "video";
}

// The first evening (20:00) from the next reviewable day with no AI Atlas video on that platform yet.
function freeEvening(dataDir: string, platform: string, now: Date): string {
  const taken = new Set(reviewViews(dataDir, now).filter((v) => v.channel === "ai-atlas" && v.platform === platform).map((v) => v.publishAt.slice(0, 10)));
  let slot = nextSlot(now, 20, 0);
  for (let i = 0; i < 30 && taken.has(slot.slice(0, 10)); i += 1) {
    const d = new Date(Date.parse(`${slot.slice(0, 10)}T00:00:00Z`) + 86400000);
    slot = `${d.toISOString().slice(0, 10)}T20:00`;
  }
  return slot;
}

export function aiAtlasIntake(dataDir: string, now = new Date()): string[] {
  const dir = readyDir(dataDir);
  if (!existsSync(dir)) return [];
  const known = new Set(readJsonLines<{ type?: string; requestId?: string }>(reviewsFile(dataDir)).filter((r) => r.type === "package").map((r) => r.requestId));
  const made: string[] = [];
  for (const file of readdirSync(dir).filter((f) => /^[\w .()-]{1,120}\.mp4$/i.test(f) && !f.endsWith(".preview.mp4"))) {
    const base = file.replace(/\.mp4$/i, "");
    const requestId = `aia-${slug(base)}`;
    if (known.has(requestId)) continue;
    const video = join(dir, file);
    const text = join(dir, `${base}.txt`);
    // still being copied? wait until the files have rested for 2 minutes
    if (now.getTime() - statSync(video).mtimeMs < 2 * 60_000) continue;
    if (!existsSync(text)) {
      queueNotice(dataDir, "review_blocked", `aia-nocaption:${requestId}`, `🟡 AI Atlas: ${file} အတွက် caption ဖိုင် (${base}.txt) မရှိသေးလို့ စောင့်နေပါတယ်။`, now);
      continue;
    }
    const lines = readFileSync(text, "utf8").replace(/^﻿/, "").replace(/\r/g, "").split("\n");
    const post = POST.exec(lines[0] ?? "");
    const caption = (post ? lines.slice(1) : lines).join("\n").trim();
    const fixed = post ? `${post[1]}T${post[2]!.padStart(2, "0")}:${post[3]}` : undefined;
    const ids: string[] = [];
    for (const platform of ["facebook", "tiktok"]) {
      const publishAt = fixed !== undefined && jstToMs(fixed) > now.getTime() + 60 * 60_000 ? fixed : freeEvening(dataDir, platform, now);
      try {
        ids.push(createPackage(dataDir, { requestId, platform, publishAt, caption, channel: "ai-atlas", video: file, checks: ["AI Atlas Myanmar: finished outside the company (no automatic checks; watch it fully)."] }, now).id);
      } catch (error) {
        queueNotice(dataDir, "review_blocked", `aia-fail:${requestId}:${platform}`, `🚫 AI Atlas ${file} (${platform}) ကို Review မပို့နိုင်ပါ: ${error instanceof Error ? error.message : "error"}`, now);
      }
    }
    made.push(...ids);
  }
  return made;
}
