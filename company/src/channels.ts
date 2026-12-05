// Channels whose videos go through review (D-081). Battle Atlas videos are made by the company; AI Atlas
// Myanmar videos are finished elsewhere and dropped into content/ai-atlas/ready (ai-atlas.ts).

import { join } from "node:path";

export const CHANNELS = { "battle-atlas": "Battle Atlas", "ai-atlas": "AI Atlas Myanmar" } as const;
export type Channel = keyof typeof CHANNELS;

export function channelOf(view: { channel?: string }): Channel {
  return view.channel === "ai-atlas" ? "ai-atlas" : "battle-atlas";
}
export function channelDir(dataDir: string, channel: Channel = "battle-atlas"): string {
  return join(dataDir, "..", "..", "content", channel);
}
// A finished video made outside the company (in chat) and dropped into content/<channel>/ready (ready-intake.ts).
export function isExternal(view: { channel?: string; source?: string }): boolean {
  return view.source === "ready" || channelOf(view) === "ai-atlas";
}
// Where a review's video file is before it is copied into its posting package.
export function sourceDirFor(dataDir: string, view: { channel?: string; source?: string }): string {
  return isExternal(view) ? join(channelDir(dataDir, channelOf(view)), "ready") : join(channelDir(dataDir), "drafts");
}
export function packageDirFor(dataDir: string, view: { id: string; channel?: string }): string {
  return join(channelDir(dataDir, channelOf(view)), "packages", view.id);
}
