// Confirmed floor and role identifiers for the Phase 1C control plane.
// Older callers may still pass any non-empty specialist string. The Content Studio roster is listed below.

export const headquarters = "headquarters";
export const content_studio = "content_studio";

export const chief_orchestrator = "chief_orchestrator";
export const content_studio_manager = "content_studio_manager";

// Owner-approved Content Studio roster for the local production office.
// Specialist ids used by older callers may still be any non-empty string.
export const story_strategist = "story_strategist";
export const script_writer = "script_writer";
export const storyboard_director = "storyboard_director";
export const visual_prompt_designer = "visual_prompt_designer";
export const voice_audio_producer = "voice_audio_producer";
export const video_editor = "video_editor";
export const continuity_qa_reviewer = "continuity_qa_reviewer";
export const cost_controller = "cost_controller";

export const CONTENT_SPECIALISTS = [
  story_strategist,
  script_writer,
  storyboard_director,
  visual_prompt_designer,
  voice_audio_producer,
  video_editor,
  continuity_qa_reviewer,
  cost_controller,
] as const;
