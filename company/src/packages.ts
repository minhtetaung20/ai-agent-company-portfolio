// Platform versions and posting packages.
//  - scriptSections: the English and Burmese title, narration lines and captions from a script package.
//  - buildPackage: when the owner approves a video, a folder with everything needed to post it from the
//    phone: the video file, the caption ready to paste, title/description where the platform has them, the
//    AI-label decision and step-by-step posting notes in Burmese (playbook section 7, item 8).
// Nothing is posted: the owner posts (playbook section 13).

import { shotForLine } from "./video-studio.ts";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ReviewView } from "./review.ts";
import { isExternal, packageDirFor, sourceDirFor } from "./channels.ts";

export type ScriptSections = { title: string; caption: string; hashtags: string; myTitle: string; myLines: string[]; myCaption: string; sources: string };

export function section(text: string, heading: string): string {
  const start = text.indexOf(`## ${heading}`);
  if (start < 0) return "";
  const rest = text.slice(start + heading.length + 3);
  const next = rest.search(/\n## /);
  return next < 0 ? rest : rest.slice(0, next);
}

function field(text: string, name: string): string {
  const m = new RegExp(`^${name}:[ \\t]*(.*)$`, "m").exec(text);
  if (m === null) return "";
  if (m[1]!.trim() !== "") return m[1]!.trim();
  // value on the following non-empty line
  const after = text.slice(m.index + m[0].length).split("\n").map((l) => l.trim()).find((l) => l !== "");
  return after !== undefined && !/^[A-Za-z]+:/.test(after) && !/^\d+[.)]\s/.test(after) ? after : "";
}

// Long videos (D-074): the YouTube description, the chapter list and the clip a clip board was cut from.
type BoardInfo = { format?: string; parent?: string; chapters?: { title: string; line: number }[]; shots?: { number: number; lines?: [number, number] }[]; clip?: { title: string; caption: string; hook: string } };
type TimelineInfo = { shots: { number: number; start: number }[]; chunks: { text: string; start: number; duration: number }[] };

function content(dataDir: string): string {
  return join(dataDir, "..", "..", "content", "battle-atlas");
}

export function boardInfo(dataDir: string, id: string): BoardInfo | undefined {
  if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(id)) return undefined;
  try {
    return JSON.parse(readFileSync(join(content(dataDir), "studio", `${id}.json`), "utf8")) as BoardInfo;
  } catch {
    return undefined;
  }
}

function timelineInfo(dataDir: string, id: string): TimelineInfo | undefined {
  try {
    return JSON.parse(readFileSync(join(content(dataDir), "voice", id, "timeline.json"), "utf8")) as TimelineInfo;
  } catch {
    return undefined;
  }
}

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// YouTube chapters: the first at 0:00, at least three, each at least 10 seconds (YouTube's own rules).
export function chapterLines(chapters: { title: string; line: number }[], timeline: TimelineInfo | undefined): string[] {
  if (timeline === undefined || chapters.length < 3) return [];
  const starts = new Map(timeline.shots.map((s) => [s.number, s.start]));
  const out: { at: number; title: string }[] = [];
  for (const c of chapters) {
    const at = out.length === 0 ? 0 : starts.get(c.line);
    if (at === undefined) return [];
    if (out.length > 0 && at - out[out.length - 1]!.at < 10) continue;
    out.push({ at, title: c.title });
  }
  return out.length >= 3 ? out.map((c) => `${clock(c.at)} ${c.title}`) : [];
}

// Subtitles file for YouTube (playbook 2.3: upload .srt).
export function srtFrom(timeline: TimelineInfo): string {
  const t = (x: number): string => {
    const ms = Math.max(0, Math.round(x * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const sec = Math.floor((ms % 60000) / 1000);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`;
  };
  return timeline.chunks.map((c, i) => `${i + 1}\n${t(c.start)} --> ${t(c.start + c.duration)}\n${c.text}\n`).join("\n");
}

export function scriptSections(dataDir: string, requestId: string): ScriptSections & { description: string } {
  // a clip has no script of its own: it uses its long video's
  const board = boardInfo(dataDir, requestId);
  if (board?.parent !== undefined && board.parent !== requestId) {
    const parent = scriptSections(dataDir, board.parent);
    return { ...parent, title: board.clip?.title ?? parent.title, caption: board.clip?.caption ?? parent.caption, description: "" };
  }
  const file = join(dataDir, "..", "..", "content", "battle-atlas", "scripts", `${requestId}.md`);
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const en = section(text, "English narration");
  const my = section(text, "Burmese narration");
  const myLines = my.split("\n").map((l) => /^\s*\d+[.)]\s+(.*)$/.exec(l)?.[1]?.trim() ?? "").filter(Boolean);
  const facts = section(text, "Fact sheet");
  const sources = /Sources?:([\s\S]*?)(\n\n|$)/i.exec(facts)?.[1]?.trim() ?? "";
  // long scripts: "Description:" runs until the next heading of the narration section
  const description = /^Description:[ \t]*([\s\S]*?)(?=^\s*(Caption|Hashtags):)/im.exec(en)?.[1]?.trim() ?? "";
  return {
    description,
    title: field(en, "Title"),
    caption: field(en, "Caption"),
    hashtags: field(en, "Hashtags"),
    myTitle: field(my, "Title"),
    myLines,
    myCaption: field(my, "Caption"),
    sources,
  };
}

export function captionFor(platform: string, s: ScriptSections): string {
  if (platform === "facebook" || platform === "youtube_my") return [s.myCaption, s.hashtags].filter(Boolean).join("\n\n");
  return [s.caption, s.hashtags].filter(Boolean).join("\n\n");
}

const STEPS: Record<string, string[]> = {
  tiktok: [
    "ဖုန်းထဲက TikTok app ကို ဖွင့်ပါ။",
    "+ ကို နှိပ်ပြီး Upload ကနေ FINAL.mp4 ကို ရွေးပါ။",
    "caption.txt ထဲက စာကို copy ကူးပြီး caption နေရာမှာ paste လုပ်ပါ။",
    "More options → \"AI-generated content\" ကို info.txt မှာ ပြောထားတဲ့အတိုင်း ဖွင့်/ပိတ် လုပ်ပါ။",
    "YouTube ကို ညွှန်းတဲ့ စာ မထည့်ပါနဲ့ (playbook)။",
    "Schedule ကို နှိပ်ပြီး info.txt ထဲက အချိန် (ဂျပန်စံတော်ချိန်) ကို ရွေးပြီး Post လုပ်ပါ။",
  ],
  youtube_shorts: [
    "YouTube app ကို ဖွင့်ပြီး + → Upload a video ကနေ FINAL.mp4 ကို ရွေးပါ။",
    "title.txt ထဲက ခေါင်းစဉ်ကို ထည့်ပါ။",
    "description.txt ထဲက စာကို description မှာ paste လုပ်ပါ (အရင်းအမြစ်တွေ ပါပါတယ်)။",
    "\"Altered or synthetic content\" ကို info.txt မှာ ပြောထားတဲ့အတိုင်း ရွေးပါ။",
    "Related video ရှိရင် long video ကို ချိတ်ပါ။",
    "Schedule ကို ရွေးပြီး info.txt ထဲက အချိန်ကို ထည့်ပါ။",
  ],
  youtube: [
    "YouTube Studio (ဖုန်း ဒါမှမဟုတ် laptop) ကို ဖွင့်ပြီး FINAL.mp4 ကို upload လုပ်ပါ။",
    "title.txt နဲ့ description.txt ထဲက စာတွေကို ထည့်ပါ (description ထဲမှာ chapter အချိန်တွေ ပါပါတယ်)။",
    "Subtitles → Upload file → captions.srt ကို ထည့်ပါ (English)။",
    "Thumbnail → Upload → thumbnail.jpg ကို ရွေးပါ။",
    "\"Altered or synthetic content\" ကို info.txt အတိုင်း ရွေးပါ။",
    "Schedule မှာ info.txt ထဲက အချိန်ကို ထည့်ပါ။",
  ],
  youtube_my: [
    "Battle Atlas မြန်မာ YouTube channel (battleatlas.official) ရဲ့ YouTube Studio မှာ FINAL.mp4 ကို upload လုပ်ပါ။",
    "title.txt နဲ့ description.txt ထဲက မြန်မာစာတွေကို ထည့်ပါ။",
    "Thumbnail ရှိရင် thumbnail.jpg ကို ထည့်ပါ။",
    "\"Altered or synthetic content\" ကို info.txt အတိုင်း ရွေးပါ။",
    "Schedule မှာ info.txt ထဲက အချိန်ကို ထည့်ပါ။",
  ],
  facebook: [
    "Facebook app (ဒါမှမဟုတ် Meta Business Suite) မှာ Page ကို ရွေးပါ။",
    "Reel → FINAL.mp4 ကို ရွေးပါ။",
    "caption.txt ထဲက မြန်မာ caption ကို paste လုပ်ပါ။",
    "YouTube logo/\"Subscribe\" မပါကြောင်း စစ်ပါ (playbook)။",
    "Schedule မှာ info.txt ထဲက အချိန်ကို ရွေးပါ။",
  ],
};

// Maps, illustrated cards and a narrated voice are not realistic AI content; realistic AI images or clips are.
export function aiLabel(realisticAi: boolean): string {
  return realisticAi
    ? "AI label: YES. This video has realistic AI images or clips: turn on TikTok \"AI-generated content\" / YouTube \"Altered or synthetic content\"."
    : "AI label: not needed. Illustrated maps, cards and narration are not realistic AI content (playbook 4.2, 4.3).";
}

export function buildPackage(dataDir: string, view: ReviewView, opts: { realisticAi?: boolean } = {}): string {
  const content = join(dataDir, "..", "..", "content", "battle-atlas");
  const dir = packageDirFor(dataDir, view);
  mkdirSync(dir, { recursive: true });
  const source = join(sourceDirFor(dataDir, view), view.video);
  if (existsSync(source)) copyFileSync(source, join(dir, "FINAL.mp4"));
  const s = scriptSections(dataDir, view.requestId);
  writeFileSync(join(dir, "caption.txt"), `${view.caption}\n`, "utf8");
  if (isExternal(view)) {
    // a finished video from the ready folder: its own title, the caption as the description, and a thumbnail
    // when one with the same name (.jpg) was put next to it
    if (view.platform.startsWith("youtube")) {
      writeFileSync(join(dir, "title.txt"), `${(view.title || view.caption.split("\n")[0] || view.requestId).slice(0, 100)}\n`, "utf8");
      writeFileSync(join(dir, "description.txt"), `${view.caption}\n`, "utf8");
      const thumb = join(sourceDirFor(dataDir, view), view.video.replace(/\.mp4$/i, ".jpg"));
      if (view.platform !== "youtube_shorts" && existsSync(thumb)) copyFileSync(thumb, join(dir, "thumbnail.jpg"));
    }
  } else if (view.platform === "youtube_my") {
    // the Burmese long video on the Myanmar YouTube channel (D-081): Burmese title and description; the
    // subtitles are burned in, and the English chapter times do not fit the Burmese voice, so neither is added
    writeFileSync(join(dir, "title.txt"), `${(s.myTitle || s.title || view.requestId).slice(0, 100)}\n`, "utf8");
    writeFileSync(join(dir, "description.txt"), `${[s.myCaption || view.caption, s.sources ? `Sources: ${s.sources}` : "", s.hashtags].filter(Boolean).join("\n\n")}\n`, "utf8");
    const myThumb = join(content, "drafts", `${view.requestId}.my.thumb.jpg`);
    if (existsSync(myThumb)) copyFileSync(myThumb, join(dir, "thumbnail.jpg"));
  }
  if (!isExternal(view) && (view.platform === "youtube" || view.platform === "youtube_shorts")) {
    writeFileSync(join(dir, "title.txt"), `${(s.title || view.requestId).slice(0, 100)}\n`, "utf8");
    const board = boardInfo(dataDir, view.requestId);
    const timeline = timelineInfo(dataDir, view.requestId);
    // a chapter starts at the shot carrying its line (shots can carry several lines, D-080)
    const atShot = (board?.chapters ?? []).map((c) => ({ title: c.title, line: board?.shots ? (shotForLine(board.shots, c.line)?.number ?? c.line) : c.line }));
    const chapters = view.platform === "youtube" ? chapterLines(atShot, timeline) : [];
    // the script's description already lists the chapter titles; with times they become YouTube chapters
    const intro = (s.description || s.caption).split("\n").filter((l) => !/^\s*Sources?:/i.test(l)).join("\n").trim();
    const parentTitle = board?.parent !== undefined ? scriptSections(dataDir, board.parent).title : "";
    writeFileSync(join(dir, "description.txt"), `${[intro, chapters.join("\n"), parentTitle ? `From the full story: ${parentTitle}` : "", s.sources ? `Sources: ${s.sources}` : "", s.hashtags].filter(Boolean).join("\n\n")}\n`, "utf8");
    if (view.platform === "youtube" && timeline !== undefined) writeFileSync(join(dir, "captions.srt"), srtFrom(timeline), "utf8");
    const thumb = join(content, "drafts", `${view.requestId}.thumb.jpg`);
    if (view.platform === "youtube" && existsSync(thumb)) copyFileSync(thumb, join(dir, "thumbnail.jpg"));
  }
  const info = [
    `Video: ${view.requestId}`,
    ...(view.channel === "ai-atlas" ? ["Channel: AI Atlas Myanmar"] : []),
    `Platform: ${view.platform}`,
    `Post at (Japan time): ${view.publishAt.replace("T", " ")}`,
    aiLabel(opts.realisticAi ?? false),
    "TEST PACKAGE until the owner hands over operations (playbook 13).",
  ].join("\n");
  writeFileSync(join(dir, "info.txt"), `${info}\n`, "utf8");
  const steps = (STEPS[view.platform] ?? []).map((line, i) => `${i + 1}. ${line}`).join("\n");
  writeFileSync(join(dir, "post-steps-my.txt"), `${steps}\n`, "utf8");
  return dir;
}
