// The day-before list (D-104): every evening from 20:00 Japan time the owner gets tomorrow's approved posts (Battle
// Atlas posts decided in chat, AI Atlas posts approved on the phone), one ⏸ button each. ⏸ holds that post: the
// company does not post it (nothing is deleted; Claude or the owner sets a new time later). Nothing to do = it
// all goes out by itself.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { channelOf } from "./channels.ts";
import { held, holdPost } from "./publish.ts";
import { jstToMs, msToJst, PLATFORMS, reviewViews, type ReviewView } from "./review.ts";

const NAMES: Record<string, string> = { ...PLATFORMS, youtube_my: "YouTube (မြန်မာ)" };
type State = { sent?: string; keys?: Record<string, string> };

function stateFile(dataDir: string): string {
  return join(dataDir, "post-schedule.json");
}
function readState(dataDir: string): State {
  try {
    return JSON.parse(readFileSync(stateFile(dataDir), "utf8")) as State;
  } catch {
    return {};
  }
}
function writeState(dataDir: string, state: State): void {
  writeFileSync(stateFile(dataDir), `${JSON.stringify(state, null, 1)}\n`, "utf8");
}
export const holdKey = (viewId: string): string => createHash("sha256").update(viewId).digest("hex").slice(0, 10);

export function tomorrowPosts(dataDir: string, now: Date): ReviewView[] {
  const tomorrow = msToJst(now.getTime() + 86_400_000).slice(0, 10);
  return reviewViews(dataDir, now)
    .filter((v) => v.status === "approved" && v.publishAt.slice(0, 10) === tomorrow && !held(dataDir, v.id))
    .sort((a, b) => a.publishAt.localeCompare(b.publishAt));
}

// Due once a day from 20:00 Japan time, when there is something for tomorrow.
export function dayBeforeList(dataDir: string, now: Date): { text: string; reply_markup?: Record<string, unknown> } | undefined {
  const jst = msToJst(now.getTime());
  if (jst.slice(11, 16) < "20:00") return undefined;
  const state = readState(dataDir);
  if (state.sent === jst.slice(0, 10)) return undefined;
  const posts = tomorrowPosts(dataDir, now);
  writeState(dataDir, { ...state, sent: jst.slice(0, 10), keys: Object.fromEntries(posts.map((v) => [holdKey(v.id), v.id])) });
  if (posts.length === 0) return undefined;
  const line = (v: ReviewView) => {
    const channel = channelOf(v) === "ai-atlas" ? "AI Atlas" : "Battle Atlas";
    const words = (v.title ?? v.caption).split("\n")[0]!.slice(0, 50);
    return `• ${v.publishAt.slice(11)} ${NAMES[v.platform] ?? v.platform} (${channel}) — ${words}`;
  };
  return {
    text: `📅 မနက်ဖြန် (${posts[0]!.publishAt.slice(0, 10)}) အလိုလို တင်မယ့် post တွေ:\n${posts.map(line).join("\n")}\n\nဘာမှ မလုပ်ရင် အချိန်ရောက်တာနဲ့ တင်ပါမယ်။ တစ်ခုခုကို မတင်စေချင်ရင် ⏸ နှိပ်ပါ။`,
    reply_markup: { inline_keyboard: posts.slice(0, 8).map((v) => [{ text: `⏸ ${v.publishAt.slice(11)} ${NAMES[v.platform] ?? v.platform}`, callback_data: `hold:${holdKey(v.id)}` }]) },
  };
}

// ⏸ pressed: returns the held post, or undefined when the button is old or its time has passed.
export function holdByKey(dataDir: string, key: string, now: Date): ReviewView | undefined {
  const id = readState(dataDir).keys?.[key];
  if (id === undefined) return undefined;
  const view = reviewViews(dataDir, now).find((v) => v.id === id);
  if (view === undefined || view.status !== "approved" || jstToMs(view.publishAt) <= now.getTime()) return undefined;
  if (!held(dataDir, id)) holdPost(dataDir, id, now);
  return view;
}
