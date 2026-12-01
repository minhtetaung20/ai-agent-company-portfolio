// Floor plan for the live office. The scene and the robot mapper both read this
// list. A new office is a new entry here: the renderer lays out whatever stations
// are described. Unknown station kinds fall back to a desk in the scene.

export const STATION_KINDS = [
  "owner",
  "orchestrator",
  "lounge",
  "meeting",
  "manager",
  "idea",
  "writer",
  "storyboard",
  "visual",
  "booth",
  "edit",
  "review",
  "finance",
  "kitchen",
  "desk",
] as const;

export type StationKind = (typeof STATION_KINDS)[number];

export const ROLE_PROPS = ["clipboard", "pen", "headphones", "film", "magnifier", "calculator", "none"] as const;

export type RoleProp = (typeof ROLE_PROPS)[number];

export type StationConfig = {
  id: string;
  roleId: string | null;
  label: string;
  kind: StationKind;
  prop: RoleProp;
  color: string;
  x: number;
  z: number;
};

export type FloorPoint = {
  x: number;
  z: number;
};

export type FloorConfig = {
  id: string;
  level: number;
  name: string;
  logFloor: string;
  width: number;
  depth: number;
  elevator: FloorPoint;
  plants: readonly FloorPoint[];
  stations: readonly StationConfig[];
};

const TEAL = "#2F7F7A";
const BRASS = "#B8893B";

export const OFFICE_FLOORS: readonly FloorConfig[] = [
  {
    id: "headquarters",
    level: 1,
    name: "Headquarters",
    logFloor: "headquarters",
    width: 12,
    depth: 9,
    elevator: { x: 0, z: 3.7 },
    plants: [
      { x: -5.2, z: -3.6 },
      { x: 5.2, z: 3.5 },
      { x: -5.2, z: 3.5 },
    ],
    stations: [
      {
        id: "owner",
        roleId: null,
        label: "Owner's office",
        kind: "owner",
        prop: "none",
        color: BRASS,
        x: -3.6,
        z: -2.3,
      },
      {
        id: "chief",
        roleId: "chief_orchestrator",
        label: "Chief Orchestrator",
        kind: "orchestrator",
        prop: "clipboard",
        color: TEAL,
        x: 3.6,
        z: -2.3,
      },
      {
        id: "lounge",
        roleId: null,
        label: "Lounge",
        kind: "lounge",
        prop: "none",
        color: TEAL,
        x: -3.6,
        z: 2.4,
      },
      {
        id: "meeting",
        roleId: null,
        label: "Meeting room",
        kind: "meeting",
        prop: "none",
        color: BRASS,
        x: 3.6,
        z: 2.4,
      },
    ],
  },
  {
    id: "content-production",
    level: 2,
    name: "Content Production Office",
    logFloor: "content_studio",
    width: 15,
    depth: 10.6,
    elevator: { x: -2.45, z: 4.55 },
    plants: [
      { x: -6.6, z: -4.4 },
      { x: 6.6, z: -4.4 },
      { x: 6.6, z: 4.5 },
    ],
    stations: [
      {
        id: "manager",
        roleId: "content_studio_manager",
        label: "Content Studio Manager",
        kind: "manager",
        prop: "clipboard",
        color: BRASS,
        x: -5,
        z: -3.1,
      },
      {
        id: "strategist",
        roleId: "story_strategist",
        label: "Story Strategist",
        kind: "idea",
        prop: "pen",
        color: "#C46B4A",
        x: 0,
        z: -3.1,
      },
      {
        id: "writer",
        roleId: "script_writer",
        label: "Script Writer",
        kind: "writer",
        prop: "pen",
        color: "#3E6B8A",
        x: 5,
        z: -3.1,
      },
      {
        id: "storyboard",
        roleId: "storyboard_director",
        label: "Storyboard Director",
        kind: "storyboard",
        prop: "film",
        color: "#7A5C8A",
        x: -5,
        z: 0,
      },
      {
        id: "visual",
        roleId: "visual_prompt_designer",
        label: "Visual Prompt Designer",
        kind: "visual",
        prop: "pen",
        color: "#2F6F4E",
        x: 0,
        z: 0,
      },
      {
        id: "voice",
        roleId: "voice_audio_producer",
        label: "Voice and Audio Producer",
        kind: "booth",
        prop: "headphones",
        color: "#8A4E6A",
        x: 5,
        z: 0,
      },
      {
        id: "editor",
        roleId: "video_editor",
        label: "Video Editor",
        kind: "edit",
        prop: "film",
        color: "#3F5F86",
        x: -5,
        z: 3,
      },
      {
        id: "review",
        roleId: "continuity_qa_reviewer",
        label: "Continuity QA Reviewer",
        kind: "review",
        prop: "magnifier",
        color: "#8A5A32",
        x: 0,
        z: 3,
      },
      {
        id: "finance",
        roleId: "cost_controller",
        label: "Cost Controller",
        kind: "finance",
        prop: "calculator",
        color: "#6E6248",
        x: 5,
        z: 3,
      },
      {
        id: "kitchen",
        roleId: null,
        label: "Kitchen",
        kind: "kitchen",
        prop: "none",
        color: BRASS,
        x: 0,
        z: 4.55,
      },
    ],
  },
];
