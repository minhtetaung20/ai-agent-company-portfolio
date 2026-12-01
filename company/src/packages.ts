// Platform versions and posting packages.
//  - scriptSections: the English and Burmese title, narration lines and captions from a script package.
//  - buildPackage: when the owner approves a video, a folder with everything needed to post it from the
//    phone: the video file, the caption ready to paste, title/description where the platform has them, the
//    AI-label decision and step-by-step posting notes in Burmese (playbook section 7, item 8).
// Nothing is posted: the owner posts (playbook section 13).

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ReviewView } from "./review.ts";

export type ScriptSections = { title: string; caption: string; hashtags: string; myTitle: string; myLines: string[]; myCaption: string; sources: string };

function section(text: string, heading: string): string {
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

export function scriptSections(dataDir: string, requestId: string): ScriptSections {
  const file = join(dataDir, "..", "..", "content", "battle-atlas", "scripts", `${requestId}.md`);
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const en = section(text, "English narration");
  const my = section(text, "Burmese narration");
  const myLines = my.split("\n").map((l) => /^\s*\d+[.)]\s+(.*)$/.exec(l)?.[1]?.trim() ?? "").filter(Boolean);
  const facts = section(text, "Fact sheet");
  const sources = /Sources?:([\s\S]*?)(\n\n|$)/i.exec(facts)?.[1]?.trim() ?? "";
  return {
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
  if (platform === "facebook") return [s.myCaption, s.hashtags].filter(Boolean).join("\n\n");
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
    "title.txt နဲ့ description.txt ထဲက စာတွေကို ထည့်ပါ။",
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
  const dir = join(content, "packages", view.id);
  mkdirSync(dir, { recursive: true });
  const source = join(content, "drafts", view.video);
  if (existsSync(source)) copyFileSync(source, join(dir, "FINAL.mp4"));
  const s = scriptSections(dataDir, view.requestId);
  writeFileSync(join(dir, "caption.txt"), `${view.caption}\n`, "utf8");
  if (view.platform === "youtube" || view.platform === "youtube_shorts") {
    writeFileSync(join(dir, "title.txt"), `${(s.title || view.requestId).slice(0, 100)}\n`, "utf8");
    writeFileSync(join(dir, "description.txt"), `${[s.caption, s.sources ? `Sources: ${s.sources}` : "", s.hashtags].filter(Boolean).join("\n\n")}\n`, "utf8");
  }
  const info = [
    `Video: ${view.requestId}`,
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
