import { CAPY_DOOR_LABEL, CAPY_DOOR_STORY } from "./capy-episode.ts";
import { CAPY_CURRENT_ID, CAPY_CURRENT_NAME, CAPY_HANDLE } from "./channel-name.ts";
import { recordSeriesBible, registerChannel, type ProductionClock } from "./content-office.ts";
import { recordEpisode } from "./ledger.ts";
import { readAll } from "./store.ts";
import type { LogRecord } from "./types.ts";

export class CapyPilotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CapyPilotError";
  }
}

export const CAPY_CHAPTERS_CHANNEL = {
  channelId: CAPY_CURRENT_ID,
  name: CAPY_CURRENT_NAME,
  audience: "Viewers of a life-story short. No real names or identifying locations.",
  style: "Emotional cinematic illustrated animation. Consistent anthropomorphic capybara characters. Visibly animated, not a slideshow. Vertical 9:16. Target 45-75 seconds.",
  language: "English narration with optional Burmese planning notes",
  platform: "TikTok, Instagram Reels, YouTube Shorts",
  budgetAmount: "4000",
  budgetCurrency: "JPY",
  publishingRules: `Manual owner approval only. Never publish automatically. Handle ${CAPY_HANDLE}.`,
} as const;

export const CAPY_LIFE_CHANNEL = CAPY_CHAPTERS_CHANNEL;

export const CAPY_PROLOGUE = {
  title: "The Last Night at Home",
  publication: "published",
  duration: "60.9",
  origin: "Made manually outside the system.",
} as const;

export const CAPY_CHAPTER_TITLE = "The River Boy";

// Older logs hold this task and story from when Chapter 1 was the fixed text-run target. They stay
// readable. New text runs take their episode from the owner's episode target instead.
export const CAPY_PILOT_TASK = "capy-chapters-chapter-1";

export const CAPY_PILOT_STORY = "Chapter 1, The River Boy. This is the target of the first live text run. Do not invent major life events beyond the title.";

export { CAPY_DOOR_LABEL, CAPY_DOOR_STORY };

export const CAPY_PILOT_STAGES = [
  "Hook",
  "Script",
  "Storyboard and shot list",
  "Character and style references",
  "Generation prompts",
  "Voice and audio plan",
  "Edit timeline and captions",
  "Continuity review",
  "Cost-control checklist",
] as const;

export function capyPilotReady(records: readonly { recordType: string; channelId?: string; taskId?: string }[]): boolean {
  return !records.some((record) =>
    (record.recordType === "channel" && record.channelId === CAPY_CHAPTERS_CHANNEL.channelId)
    || (record.recordType !== "channel" && record.taskId === CAPY_PILOT_TASK)
  );
}

// The channel's episodes as the owner knows them. Published episodes were made manually outside the
// system and are recorded in the log at onboarding. Unpublished chapters are only a default for the
// text-run review page; the owner can edit the number and title there.
export const CAPY_CHAPTER_1 = {
  number: 1,
  title: CAPY_CHAPTER_TITLE,
  publication: "published",
  duration: "none",
  origin: "Made manually outside the system.",
} as const;

export const CAPY_CHAPTER_2_TITLE = "Festival Lights";

// The locked look for Capy Chapters. Onboarding saves it as the channel's series bible; the owner can edit it.
export const CAPY_SERIES_BIBLE = [
  "Style: cinematic 2.5D paper-cut storybook illustration, handcrafted layered paper texture, matte. Not glossy 3D, not photorealistic, not a generic AI cartoon. Vertical 9:16.",
  "Child Capy (about 5-7): warm tan-brown fur, flat blunt capybara snout, small round ears, cream short-sleeve shirt, teal vest with one brass button, navy shorts.",
  "Father: broad mature capybara, chestnut-brown fur with subtle grey flecks, cream rolled-sleeve shirt, deep forest-green waistcoat with brass buttons, dark charcoal trousers. His face may be shown; he just has no dialogue.",
  "Other children: different capybaras with clearly different fur shades and clothes.",
].join("\n");

export const CAPY_PUBLISHED_EPISODES = [
  { title: CAPY_PROLOGUE.title, duration: CAPY_PROLOGUE.duration, origin: CAPY_PROLOGUE.origin },
  { title: CAPY_CHAPTER_1.title, duration: CAPY_CHAPTER_1.duration, origin: CAPY_CHAPTER_1.origin },
] as const;

export const CAPY_CHAPTERS = [
  { number: 1, title: CAPY_CHAPTER_1.title, published: true },
  { number: 2, title: CAPY_CHAPTER_2_TITLE, published: false },
] as const;

// Each chapter's text run lives on its own task, so its artifacts never mix with another chapter's.
// Chapter 1 keeps the task id that older logs already use.
export function capyEpisodeTask(episodeNumber: number): string {
  return `capy-chapters-chapter-${episodeNumber}`;
}

function publishedTitles(records: readonly LogRecord[]): Set<string> {
  const titles = new Set<string>();
  for (const record of records) {
    if (
      record.recordType === "ledger"
      && record.kind === "episode"
      && record.channelId === CAPY_CHAPTERS_CHANNEL.channelId
      && record.publication === "published"
    ) {
      titles.add(record.title.toLowerCase());
    }
  }
  return titles;
}

// The default for the review page: the first known chapter that is not published, either in the
// channel data above or in the log. After the known chapters, the next number with an empty title.
export function nextUnpublishedEpisode(records: readonly LogRecord[]): { episodeNumber: number; episodeTitle: string } {
  const published = publishedTitles(records);
  for (const chapter of CAPY_CHAPTERS) {
    if (!chapter.published && !published.has(chapter.title.toLowerCase())) {
      return { episodeNumber: chapter.number, episodeTitle: chapter.title };
    }
  }
  const last = CAPY_CHAPTERS[CAPY_CHAPTERS.length - 1]?.number ?? 0;
  return { episodeNumber: last + 1, episodeTitle: "" };
}

// Published episodes from the channel data that an older log does not record as published yet.
export function missingPublishedEpisodes(records: readonly LogRecord[]): string[] {
  if (!records.some((record) => record.recordType === "channel" && record.channelId === CAPY_CHAPTERS_CHANNEL.channelId)) {
    return [];
  }
  const published = publishedTitles(records);
  return CAPY_PUBLISHED_EPISODES.filter((episode) => !published.has(episode.title.toLowerCase())).map((episode) => episode.title);
}

// Records the published episodes an older log is missing. It writes only ledger entries, after the
// owner confirms it on the office page. A template entry for the same title stays in the log as history.
export function recordPublishedEpisodes(filePath: string, clock: ProductionClock): string[] {
  const missing = new Set(missingPublishedEpisodes(readAll(filePath)));
  if (missing.size === 0) {
    throw new CapyPilotError("no published episode is missing");
  }
  const written: string[] = [];
  for (const episode of CAPY_PUBLISHED_EPISODES) {
    if (!missing.has(episode.title)) {
      continue;
    }
    recordEpisode(filePath, {
      entryId: clock.id(),
      time: clock.time,
      channelId: CAPY_CHAPTERS_CHANNEL.channelId,
      title: episode.title,
      publication: "published",
      duration: episode.duration,
      origin: episode.origin,
      taskId: "none",
    });
    written.push(episode.title);
  }
  return written;
}

// Onboarding records the channel and its published episodes (the prologue and Chapter 1). It opens no
// episode task: the owner chooses the episode for a text run on the review page.
export function prepareCapyPilot(filePath: string, clock: ProductionClock): void {
  const records = readAll(filePath);
  if (!capyPilotReady(records)) {
    throw new CapyPilotError("the Capy pilot was already recorded");
  }
  registerChannel(filePath, {
    ...CAPY_CHAPTERS_CHANNEL,
    time: clock.time,
  });
  recordPublishedEpisodes(filePath, clock);
  recordSeriesBible(filePath, { bibleId: clock.id(), time: clock.time, channelId: CAPY_CHAPTERS_CHANNEL.channelId, text: CAPY_SERIES_BIBLE });
}
