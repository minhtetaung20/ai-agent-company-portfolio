import { TEXT_AGENTS, type TextAgentId } from "./text-agent.ts";
import type { ArtifactStage } from "./types.ts";

export const CAPY_DOOR_LABEL = "metaphor \u2014 not a life event";

export const CAPY_DOOR_STORY = "Capy grows up believing his father's name can open every door, but he does not yet understand that borrowed status can disappear.";

export type EpisodeSection = {
  agent: TextAgentId;
  stage: ArtifactStage;
  title: string;
  text: string;
};

const STAGES: Readonly<Record<TextAgentId, ArtifactStage>> = {
  story_strategist: "story_hook",
  script_writer: "script",
  storyboard_director: "storyboard",
  visual_prompt_designer: "generation_prompts",
  voice_audio_producer: "audio_plan",
  video_editor: "edit_timeline",
  continuity_qa_reviewer: "continuity_review",
  cost_controller: "cost_estimate",
};

const TITLES: Readonly<Record<TextAgentId, string>> = {
  story_strategist: "Hook",
  script_writer: "Script",
  storyboard_director: "Storyboard and shot list",
  visual_prompt_designer: "Character references and generation prompts",
  voice_audio_producer: "Voice and audio plan",
  video_editor: "Edit timeline and captions",
  continuity_qa_reviewer: "Continuity review",
  cost_controller: "Cost-control checklist",
};

export function capyEpisodeSections(story: string): EpisodeSection[] {
  return sectionsFrom({
    story_strategist: chapterHook(story),
    script_writer: chapterScript(story),
    storyboard_director: chapterBoard(),
    visual_prompt_designer: chapterPrompts(),
    voice_audio_producer: voicePlan(),
    video_editor: timeline(),
    continuity_qa_reviewer: chapterContinuity(story),
    cost_controller: costs(),
  });
}

export function capyDoorMetaphorSections(): EpisodeSection[] {
  return sectionsFrom({
    story_strategist: doorHook(CAPY_DOOR_STORY),
    script_writer: doorScript(CAPY_DOOR_STORY),
    storyboard_director: doorBoard(),
    visual_prompt_designer: doorPrompts(),
    voice_audio_producer: voicePlan(),
    video_editor: timeline(),
    continuity_qa_reviewer: doorContinuity(CAPY_DOOR_STORY),
    cost_controller: costs(),
  });
}

function sectionsFrom(text: Record<TextAgentId, string>): EpisodeSection[] {
  return TEXT_AGENTS.map((agent, index) => {
    const prior = index === 0 ? "none" : TEXT_AGENTS[index - 1];
    return {
      agent,
      stage: STAGES[agent],
      title: TITLES[agent],
      text: `After ${prior}. ${text[agent]}`,
    };
  });
}

export function capySection(story: string, agent: TextAgentId): EpisodeSection {
  const section = capyEpisodeSections(story).find((item) => item.agent === agent);
  if (section === undefined) {
    throw new Error("the episode section is missing");
  }
  return section;
}

function chapterHook(story: string): string {
  return `Hook for the episode beat: ${story} Target 45-75 seconds, vertical 9:16, emotional cinematic illustrated animation. No real names, no identifying locations, and no added biography.`;
}

function chapterScript(story: string): string {
  return [
    "Planning draft, not a biography.",
    "Character motion is required in every shot.",
    "Environment motion is required in every shot.",
    "A camera zoom or pan over a still image does not qualify.",
    `Stay inside this beat and do not invent major life events: ${story}`,
  ].join(" ");
}

function chapterBoard(): string {
  return [
    "Planning storyboard, not a recorded life event.",
    "Shot 1. Character motion: the protagonist enters the scene. Environment motion: the setting moves around them.",
    "A camera zoom or pan over a still image does not qualify.",
  ].join(" ");
}

function chapterPrompts(): string {
  return [
    "Character reference: one consistent anthropomorphic capybara, illustrated, no real person's likeness, no identifying place.",
    "Style reference: emotional cinematic illustration, visibly animated.",
    "Prompt for every shot: the protagonist performs a named action while the setting moves.",
    "Do not prompt a camera zoom or pan over a still image. A still with a camera move does not qualify as animation.",
  ].join(" ");
}

function chapterContinuity(story: string): string {
  return `Pass: the package stays inside this beat: ${story} This is not a recorded life event. No real name and no identifying location appears. Every shot names character motion and environment motion. A camera zoom or pan over a still image is rejected. Publishing stays manual.`;
}

function doorHook(story: string): string {
  return `Hook: a door opens when Capy speaks his father's name, and he treats that borrowed name as if it were his. Target 45-75 seconds, vertical 9:16, emotional cinematic illustrated animation. Beat: ${story} No real names, no identifying locations, and no added biography. Label: ${CAPY_DOOR_LABEL}.`;
}

function doorScript(story: string): string {
  return [
    "Illustrated scene, not a biography. Capy stands in a quiet illustrated hall before a tall closed door.",
    "He lifts his chin and speaks his father's name.",
    "The door swings wide.",
    "Light travels across the floor while he walks through, shoulders back, certain that the name belongs to him.",
    "He comes to a second door and says only his own name.",
    "His hand turns the handle, but the handle does not move.",
    "Dust drifts in the light.",
    "He waits.",
    "Then he speaks the borrowed name again.",
    "The second door swings open, and he steps through, smiling.",
    "A third door waits ahead.",
    "He does not touch it.",
    "He still believes his father's name can open every door.",
    "He does not yet understand that borrowed status can disappear.",
    `The doors illustrate this beat and are not a biography: ${story}`,
    `Label: ${CAPY_DOOR_LABEL}.`,
  ].join(" ");
}

function doorBoard(): string {
  return [
    "Illustrated scene, not a recorded life event. Six shots, about 60 seconds, vertical 9:16.",
    "Shot 1, 8s. Character motion: Capy walks up to the door and lifts his chin. Environment motion: dust drifts in the hall.",
    "Shot 2, 8s. Character motion: his mouth moves as he speaks. Environment motion: the door swings wide and light travels across the floor.",
    "Shot 3, 10s. Character motion: he walks through with his shoulders back. Environment motion: the light keeps moving with him.",
    "Shot 4, 10s. Character motion: his hand turns a second handle. Environment motion: the handle stays still while dust drifts.",
    "Shot 5, 12s. Character motion: he speaks again and steps through. Environment motion: the second door swings open.",
    "Shot 6, 12s. Character motion: he stops and smiles before a third door. Environment motion: that door stays shut and the light settles.",
    "A camera zoom or pan over a still image does not qualify.",
    `Label: ${CAPY_DOOR_LABEL}.`,
  ].join(" ");
}

function doorPrompts(): string {
  return [
    "Character reference: one consistent anthropomorphic capybara, illustrated, no real person's likeness, no identifying place.",
    "Style reference: emotional cinematic illustration, visibly animated.",
    "Prompt for every shot: Capy performs the named action while the door, light, or dust moves.",
    "The handle that does not move is environment motion because his hand turns against it.",
    "Do not prompt a camera zoom or pan over a still image. A still with a camera move does not qualify as animation.",
    `Label: ${CAPY_DOOR_LABEL}.`,
  ].join(" ");
}

function voicePlan(): string {
  return "One synthetic English narration, warm and close, about 60 seconds. Not the owner's voice. No music and no sound file is generated. Burmese planning notes are optional and this narration does not use them. Captions follow the script lines.";
}

function timeline(): string {
  return "Edit on the local timeline only. Six animated shots in order, about 8, 8, 10, 10, 12, and 12 seconds. Captions: the script sentences, timed to the narration. No export, no image, no voice file, and no publishing.";
}

function doorContinuity(story: string): string {
  return `Pass: the package stays inside this beat: ${story} The extra doors are an illustration, not a recorded life event. Label: ${CAPY_DOOR_LABEL}. No real name and no identifying location appears. Every shot names character motion and environment motion. A camera zoom or pan over a still image is rejected. Publishing stays manual.`;
}

function costs(): string {
  return "Text is a separate capped category. The maximum possible text cost is the published list-price ceiling for the reserved tokens, not an invoice and not a live quote. JPY 4000 is a provisional cap for the whole episode, not a promise that a genuinely animated episode costs that much. Image, video, voice, and editing have no quote and stay unspent and unapproved. No automatic retry.";
}
