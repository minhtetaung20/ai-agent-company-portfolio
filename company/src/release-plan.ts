// The release plan for Battle Atlas (playbook 2.1 and 2.2, D-074). Times are Japan time.
//  - YouTube long (English, 16:9): Sunday 23:00 (US Sunday morning).
//  - Its clips on TikTok (English, vertical): one a day at 09:00 from the next day, in story order.
//  - Its first three clips on YouTube Shorts: Tuesday, Thursday and Saturday at 07:00 after the long video.
//  - Facebook long (Burmese voice and subtitles, 16:9): the Wednesday after, 21:30.
//  - A stand-alone short keeps the daily slots (TikTok 09:00, Facebook 21:30).
// Order of release: YouTube long first, then Shorts and TikTok clips, then the Burmese Facebook version.
// Every slot leaves the owner the review evening before (ready 18:00, due 22:00).

import { jstToMs, msToJst, reviewDeadlines } from "./review.ts";

export const RELEASE = {
  youtubeLong: { weekday: 0, hour: 23, minute: 0 },
  facebookLong: { daysAfter: 3, hour: 21, minute: 30 },
  youtubeMyLong: { daysAfter: 3, hour: 20, minute: 0 }, // Myanmar YouTube channel (D-081): 17:30 Myanmar time
  tiktokClip: { hour: 9, minute: 0 },
  shortsClip: { daysAfter: [2, 4, 6], hour: 7, minute: 0 },
} as const;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function dateOf(jst: string): Date {
  return new Date(`${jst.slice(0, 10)}T00:00:00Z`);
}

function at(day: Date, hour: number, minute: number): string {
  return `${day.toISOString().slice(0, 10)}T${pad(hour)}:${pad(minute)}`;
}

function addDays(jst: string, days: number, hour: number, minute: number): string {
  const d = dateOf(jst);
  d.setUTCDate(d.getUTCDate() + days);
  return at(d, hour, minute);
}

// A slot is usable when its review evening is still ahead.
export function reviewable(slot: string, now: Date): boolean {
  return jstToMs(reviewDeadlines(slot).readyBy) >= now.getTime();
}

// The next date on the weekday (0 = Sunday) whose review evening is still ahead.
export function nextWeekly(now: Date, weekday: number, hour: number, minute: number): string {
  const today = dateOf(msToJst(now.getTime()));
  for (let i = 0; i < 15; i += 1) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() + i);
    if (d.getUTCDay() !== weekday) continue;
    const slot = at(d, hour, minute);
    if (reviewable(slot, now)) return slot;
  }
  return addDays(msToJst(now.getTime()), 7, hour, minute);
}

// Moves a slot day by day (same time) until the owner can still review it.
export function notBefore(slot: string, now: Date): string {
  let s = slot;
  for (let i = 0; i < 30 && !reviewable(s, now); i += 1) s = addDays(s, 1, Number(s.slice(11, 13)), Number(s.slice(14, 16)));
  return s;
}

export type LongRelease = { youtube: string; facebook: string; youtubeMy: string; tiktok: string[]; shorts: string[] };

export function longRelease(youtube: string, clips: number): LongRelease {
  return {
    youtube,
    facebook: addDays(youtube, RELEASE.facebookLong.daysAfter, RELEASE.facebookLong.hour, RELEASE.facebookLong.minute),
    youtubeMy: addDays(youtube, RELEASE.youtubeMyLong.daysAfter, RELEASE.youtubeMyLong.hour, RELEASE.youtubeMyLong.minute),
    tiktok: Array.from({ length: clips }, (_, i) => addDays(youtube, i + 1, RELEASE.tiktokClip.hour, RELEASE.tiktokClip.minute)),
    shorts: RELEASE.shortsClip.daysAfter.slice(0, clips).map((d) => addDays(youtube, d, RELEASE.shortsClip.hour, RELEASE.shortsClip.minute)),
  };
}

// Which packages a finished draft goes to review as, and when.
export type ReleaseSlot = { platform: "youtube" | "youtube_shorts" | "youtube_my" | "tiktok" | "facebook"; publishAt: string };

// myYoutube: the Myanmar YouTube channel is connected (D-081): the Burmese long video goes there too.
export function slotsFor(input: { format: "short" | "long" | "clip"; lang: "en" | "my"; clipNumber?: number; youtubeAt?: string; clipCount?: number; myYoutube?: boolean; now: Date; nextDaily: (hour: number, minute: number) => string }): ReleaseSlot[] {
  const { format, lang, now } = input;
  if (format === "short") return [{ platform: lang === "my" ? "facebook" : "tiktok", publishAt: lang === "my" ? input.nextDaily(21, 30) : input.nextDaily(9, 0) }];
  const youtube = input.youtubeAt ?? nextWeekly(now, RELEASE.youtubeLong.weekday, RELEASE.youtubeLong.hour, RELEASE.youtubeLong.minute);
  const plan = longRelease(youtube, Math.max(input.clipCount ?? 7, input.clipNumber ?? 0));
  if (format === "long" && lang === "my") return [{ platform: "facebook", publishAt: notBefore(plan.facebook, now) }, ...(input.myYoutube ? [{ platform: "youtube_my" as const, publishAt: notBefore(plan.youtubeMy, now) }] : [])];
  if (format === "long") return [{ platform: "youtube", publishAt: notBefore(plan.youtube, now) }];
  if (lang === "my") return []; // clips are English only (TikTok and Shorts); Facebook gets the long Burmese video
  const n = input.clipNumber ?? 1;
  const slots: ReleaseSlot[] = [{ platform: "tiktok", publishAt: notBefore(plan.tiktok[n - 1]!, now) }];
  const short = plan.shorts[n - 1];
  if (short !== undefined) slots.push({ platform: "youtube_shorts", publishAt: notBefore(short, now) });
  return slots;
}
