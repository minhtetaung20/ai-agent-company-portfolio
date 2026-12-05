import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { OFFICE_FLOORS, type FloorConfig } from "../src/office-floors.ts";
import { liveOfficePage, officePage } from "../src/office-page.ts";
import { replay } from "../src/replay.ts";
import { officeFrames, type RobotSample } from "../src/robot-state.ts";
import type {
  ArtifactRecord,
  ChannelRecord,
  ExternalSpendEntry,
  LogRecord,
  TaskEvent,
  TaskEventType,
  TaskStatus,
  VideoRecord,
} from "../src/types.ts";

const STATUS: Record<TaskEventType, TaskStatus> = {
  task_received: "open",
  assigned: "open",
  started: "open",
  handoff: "open",
  result_returned: "open",
  waiting_for_approval: "waiting",
  approved: "done",
  rejected: "failed",
  completed: "done",
  failed: "failed",
};

function event(agent: string, eventType: TaskEventType, description: string = eventType): TaskEvent {
  return {
    recordType: "task_event",
    eventId: `${agent}-${eventType}`,
    time: "2026-11-18T00:00:00.000Z",
    taskId: "task-1",
    floor: "content_studio",
    agent,
    eventType,
    status: STATUS[eventType],
    description,
    approvalRequired: eventType === "waiting_for_approval" || eventType === "approved" || eventType === "rejected",
  };
}

function robot(frame: { robots: readonly RobotSample[] }, roleId: string): RobotSample {
  const found = frame.robots.find((item) => item.roleId === roleId);
  assert.ok(found);
  return found;
}

function stationId(roleId: string): string {
  for (const floor of OFFICE_FLOORS) {
    for (const station of floor.stations) {
      if (station.roleId === roleId) {
        return station.id;
      }
    }
  }
  throw new Error(roleId);
}

test("a running role stands at its station and works", () => {
  const frames = officeFrames([event("script_writer", "started", "Draft the script")]);
  const writer = robot(frames.at(-1) ?? { robots: [] }, "script_writer");
  assert.equal(writer.activity, "working");
  assert.equal(writer.from, stationId("script_writer"));
  assert.equal(writer.to, stationId("script_writer"));
  assert.equal(writer.progress, 1);
  assert.equal(writer.carry, false);
  assert.equal(writer.taskLabel, "Draft the script");
  assert.equal(frames[0]?.robots.every((item) => item.activity === "idle"), true);
});

test("a finished role carries a document to the next station and walks back", () => {
  const frames = officeFrames([event("script_writer", "result_returned", "Script")]);
  const motion = frames.filter((frame) => frame.recordIndex === 0);
  assert.equal(motion.length, 4);
  const leaving = robot(motion[0] ?? { robots: [] }, "script_writer");
  const home = robot(motion[3] ?? { robots: [] }, "script_writer");
  assert.equal(leaving.activity, "walking");
  assert.equal(leaving.to, stationId("storyboard_director"));
  assert.equal(leaving.carry, true);
  assert.equal(leaving.progress, 0);
  assert.match(motion[0]?.caption ?? "", /carries a document/);
  assert.equal(home.activity, "done");
  assert.equal(home.to, stationId("script_writer"));
  assert.equal(home.from, stationId("storyboard_director"));
  assert.equal(home.progress, 1);
  assert.equal(home.carry, false);
  assert.equal(robot(motion[3] ?? { robots: [] }, "storyboard_director").activity, "idle");
});

test("approval walks the requester to the owner and a rejection walks them back", () => {
  const frames = officeFrames([
    event("visual_prompt_designer", "waiting_for_approval", "Waiting for the still"),
    event("visual_prompt_designer", "rejected", "Owner rejected image."),
  ]);
  const waiting = frames.find((frame) => robot(frame, "visual_prompt_designer").activity === "waiting");
  assert.ok(waiting);
  assert.equal(waiting.inbox, true);
  assert.equal(robot(waiting, "visual_prompt_designer").to, "owner");
  const last = frames.at(-1);
  assert.ok(last);
  assert.equal(robot(last, "visual_prompt_designer").activity, "idle");
  assert.equal(robot(last, "visual_prompt_designer").to, stationId("visual_prompt_designer"));
  assert.equal(robot(last, "visual_prompt_designer").eventType, "rejected");
  assert.equal(last.inbox, false);
});

test("an approval sends the robot home with a check and turns the lamp off", () => {
  const frames = officeFrames([
    event("chief_orchestrator", "waiting_for_approval"),
    event("chief_orchestrator", "approved", "The owner approved it."),
  ]);
  const last = frames.at(-1);
  assert.ok(last);
  assert.equal(robot(last, "chief_orchestrator").activity, "done");
  assert.equal(robot(last, "chief_orchestrator").to, stationId("chief_orchestrator"));
  assert.equal(last.inbox, false);
});

test("a failure sits the robot down and does not invent a retry", () => {
  const before = [event("script_writer", "started"), event("script_writer", "failed", "failed: truncated")];
  const frames = officeFrames([...before, event("story_strategist", "started", "Next idea")]);
  const failedAt = frames.findIndex((frame) => robot(frame, "script_writer").activity === "failed");
  assert.ok(failedAt > 0);
  for (const frame of frames.slice(failedAt)) {
    const writer = robot(frame, "script_writer");
    assert.equal(writer.activity, "failed");
    assert.equal(writer.to, stationId("script_writer"));
  }
  const failFrames = frames.filter((frame) => frame.recordIndex === 1);
  assert.equal(failFrames.length, 1);
  assert.equal(robot(frames.at(-1) ?? { robots: [] }, "story_strategist").activity, "working");
});

test("replay shows an earlier log moment without the later failure", () => {
  const records = [event("script_writer", "started", "Draft the script"), event("script_writer", "failed", "failed: truncated")];
  const frozen = JSON.stringify(records);
  const frames = officeFrames(records);
  assert.equal(JSON.stringify(records), frozen);
  const early = frames.find((frame) => frame.recordIndex === 0);
  assert.ok(early);
  assert.equal(robot(early, "script_writer").activity, "working");
  assert.equal(robot(early, "script_writer").detail, "Draft the script");
  assert.equal(robot(frames.at(-1) ?? { robots: [] }, "script_writer").activity, "failed");
  assert.equal(frames[0]?.recordIndex, -1);
});

test("the valid fixture replays the chief from the inbox back to the desk", () => {
  const records = replay(fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url)));
  const frames = officeFrames(records);
  const waiting = frames.find((frame) => frame.inbox && robot(frame, "chief_orchestrator").activity === "waiting");
  assert.ok(waiting);
  assert.equal(robot(waiting, "chief_orchestrator").to, "owner");
  const last = frames.at(-1);
  assert.ok(last);
  assert.equal(last.inbox, false);
  assert.equal(robot(last, "chief_orchestrator").activity, "done");
  assert.equal(robot(last, "chief_orchestrator").to, stationId("chief_orchestrator"));
});

test("the budget counter includes paid artifacts and manual ledger spend", () => {
  const channel: ChannelRecord = {
    recordType: "channel",
    channelId: "capy-chapters",
    time: "2026-11-18T00:00:00.000Z",
    name: "Capy Chapters",
    audience: "readers",
    style: "cartoon",
    language: "en",
    platform: "youtube",
    budgetAmount: "4000.00",
    budgetCurrency: "JPY",
    publishingRules: "manual",
  };
  const video: VideoRecord = {
    recordType: "video",
    videoId: "video-1",
    time: "2026-11-18T00:00:01.000Z",
    taskId: "task-1",
    channelId: "capy-chapters",
    description: "The River Boy",
  };
  const spend: ExternalSpendEntry = {
    recordType: "ledger",
    kind: "external_spend",
    entryId: "spend-1",
    time: "2026-11-18T00:00:02.000Z",
    channelId: "capy-chapters",
    provider: "manual",
    credits: "0",
    jpyAmount: "25.00",
    spentOn: "reference",
    output: "still",
    outcome: "success",
  };
  const still: ArtifactRecord = {
    recordType: "artifact",
    artifactId: "art-1",
    time: "2026-11-18T00:00:03.000Z",
    taskId: "task-1",
    channelId: "capy-chapters",
    stage: "mock_image",
    agent: "visual_prompt_designer",
    title: "Mock image",
    body: "Mock image recorded.",
    paid: true,
    amount: "1.00",
    currency: "JPY",
  };
  const frames = officeFrames([channel, video, spend, still]);
  const beforeSpend = frames.find((frame) => frame.recordIndex === 1);
  assert.equal(beforeSpend?.budget?.spent, "0.00");
  assert.equal(beforeSpend?.budget?.budget, "4000.00");
  const afterLedger = frames.find((frame) => frame.recordIndex === 2);
  assert.equal(afterLedger?.budget?.spent, "25.00");
  const last = frames.at(-1);
  assert.equal(last?.budget?.spent, "26.00");
  assert.equal(last?.budget?.currency, "JPY");
  assert.equal(robot(last ?? { robots: [] }, "visual_prompt_designer").cost, "1.00");
  assert.equal(robot(last ?? { robots: [] }, "cost_controller").cost, "0.00");
});

test("text artifacts estimate output tokens and mark a live reply", () => {
  const mock: ArtifactRecord = {
    recordType: "artifact",
    artifactId: "art-1",
    time: "2026-11-18T00:00:00.000Z",
    taskId: "task-1",
    channelId: "capy-chapters",
    stage: "script",
    agent: "script_writer",
    title: "Script",
    body: "Mock output. package abc. Hello",
    paid: false,
  };
  const live: ArtifactRecord = {
    recordType: "artifact",
    artifactId: "art-2",
    time: "2026-11-18T00:00:01.000Z",
    taskId: "task-1",
    channelId: "capy-chapters",
    stage: "story_hook",
    agent: "story_strategist",
    title: "Story",
    body: "Claude output. package abc. Hello",
    paid: true,
    amount: "0.04",
    currency: "USD",
  };
  const frames = officeFrames([mock, live]);
  const writer = robot(frames.find((frame) => frame.recordIndex === 0) ?? { robots: [] }, "script_writer");
  assert.equal(writer.outputTokens, 2);
  assert.equal(writer.inputTokens, 0);
  assert.equal(writer.mode, "mock");
  const strategist = robot(frames.at(-1) ?? { robots: [] }, "story_strategist");
  assert.equal(strategist.mode, "live");
  assert.equal(strategist.outputTokens, 2);
  assert.equal(strategist.cost, "0.04");
  assert.equal(strategist.currency, "USD");
  assert.equal(writer.outputTokens, 2);
});

test("a floor added in config gets a robot without a special case", () => {
  const floors: FloorConfig[] = [
    {
      id: "lab",
      level: 4,
      name: "Research Office",
      logFloor: "research",
      width: 20,
      depth: 16,
      elevator: { x: 0, z: 0 },
      plants: [],
      stations: [
        { id: "owner", roleId: null, label: "Owner", kind: "owner", prop: "none", color: "#B8893B", x: 0, z: 0 },
        { id: "bench", roleId: "analyst", label: "Analyst", kind: "desk", prop: "pen", color: "#234567", x: 3, z: 1 },
      ],
    },
  ];
  const frames = officeFrames([event("analyst", "started", "Read the notes")], floors);
  assert.equal(frames[0]?.robots.length, 1);
  assert.equal(frames.at(-1)?.robots[0]?.roleId, "analyst");
  assert.equal(frames.at(-1)?.robots[0]?.activity, "working");
  assert.equal(frames.at(-1)?.robots[0]?.to, "bench");
});

test("an unknown agent does not gain a robot or move the roster", () => {
  const frames = officeFrames([event("pilot_research", "started")]);
  assert.equal(frames[0]?.robots.length, 10);
  assert.equal(frames.at(-1)?.robots.some((item) => item.roleId === "pilot_research"), false);
  assert.equal(frames.at(-1)?.robots.every((item) => item.activity === "idle"), true);
});

test("the mapper and the scene stay local and read only", () => {
  const mapper = readFileSync(fileURLToPath(new URL("../src/robot-state.ts", import.meta.url)), "utf8");
  const scene = readFileSync(fileURLToPath(new URL("../public/office-scene.js", import.meta.url)), "utf8");
  assert.equal(mapper.includes("append("), false);
  assert.equal(mapper.includes("node:http"), false);
  assert.equal(/https?:\/\//.test(scene), false);
  assert.equal(scene.includes("POST"), false);
  assert.match(scene, /\/vendor\/three\.module\.js/);
  assert.match(scene, /\/office-state\.json/);
});

test("the live page keeps the classic office, one local scene script and the status badge", () => {
  const classic = officePage([]);
  assert.equal(classic.includes("<script"), false);
  const live = liveOfficePage(classic);
  const tags = [...live.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/g)];
  assert.equal(tags.length, 2);
  assert.equal(tags[0]?.[0], `<script type="module" src="/office-scene.js"></script>`);
  assert.equal(tags[1]?.[0], `<script src="/status-badge.js" defer></script>`);
  assert.match(live, /href="\/classic"/);
  assert.match(live, /<main id="classic-view" hidden>/);
  assert.match(live, /<p id="empty">No tasks\.<\/p>/);
});
