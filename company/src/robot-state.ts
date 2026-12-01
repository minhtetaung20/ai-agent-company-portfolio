// Display-only projection of the append-only log onto robot poses.
// Nothing in this module writes a record or calls a provider.

import { formatSignedCents, manualSpendCents } from "./ledger.ts";
import { OFFICE_FLOORS, type FloorConfig, type RoleProp } from "./office-floors.ts";
import type { ChannelRecord, LogRecord, TaskEvent } from "./types.ts";

export type RobotActivity = "idle" | "working" | "walking" | "waiting" | "failed" | "done";

export type RobotSample = {
  roleId: string;
  label: string;
  color: string;
  prop: RoleProp;
  activity: RobotActivity;
  from: string;
  to: string;
  progress: number;
  carry: boolean;
  waitSlot: number;
  taskId: string;
  taskLabel: string;
  detail: string;
  eventType: string;
  status: string;
  mode: "mock" | "live";
  inputTokens: number;
  outputTokens: number;
  cost: string;
  currency: string;
};

export type BudgetView = {
  channelId: string;
  name: string;
  spent: string;
  budget: string;
  currency: string;
};

export type OfficeFrame = {
  recordIndex: number;
  time: string;
  caption: string;
  inbox: boolean;
  budget: BudgetView | null;
  robots: RobotSample[];
};

export type OfficeSceneModel = {
  floors: readonly FloorConfig[];
  frames: OfficeFrame[];
};

type RoleSeat = {
  roleId: string;
  stationId: string;
  label: string;
  color: string;
  prop: RoleProp;
};

type Pose = {
  activity: RobotActivity;
  from: string;
  to: string;
  progress: number;
  carry: boolean;
  taskId: string;
  taskLabel: string;
  detail: string;
  eventType: string;
  status: string;
};

export function officeSceneModel(
  records: readonly LogRecord[],
  floors: readonly FloorConfig[] = OFFICE_FLOORS,
): OfficeSceneModel {
  return { floors, frames: officeFrames(records, floors) };
}

export function officeFrames(
  records: readonly LogRecord[],
  floors: readonly FloorConfig[] = OFFICE_FLOORS,
): OfficeFrame[] {
  const seats = roleSeats(floors);
  const ownerId = ownerStation(floors);
  const poses = new Map<string, Pose>();
  for (const seat of seats) {
    poses.set(seat.roleId, {
      activity: "idle",
      from: seat.stationId,
      to: seat.stationId,
      progress: 1,
      carry: false,
      taskId: "",
      taskLabel: "",
      detail: "",
      eventType: "",
      status: "",
    });
  }

  const frames: OfficeFrame[] = [];
  let recordIndex = -1;
  let time = "";

  const snapshot = (caption: string): void => {
    frames.push({
      recordIndex,
      time,
      caption,
      inbox: inboxOn(poses, ownerId),
      budget: budgetAt(records, recordIndex),
      robots: samples(seats, poses, records, recordIndex),
    });
  };

  const poseOf = (roleId: string): Pose => {
    const pose = poses.get(roleId);
    if (pose === undefined) {
      throw new Error("missing role");
    }
    return pose;
  };

  const snap = (roleId: string, activity: RobotActivity): void => {
    const pose = poseOf(roleId);
    const home = stationFor(seats, roleId);
    pose.activity = activity;
    pose.from = home;
    pose.to = home;
    pose.progress = 1;
    pose.carry = false;
  };

  const walk = (
    roleId: string,
    destination: string,
    arrive: RobotActivity,
    carry: boolean,
    going: string,
    arrived: string,
  ): void => {
    const pose = poseOf(roleId);
    const start = pose.progress >= 1 ? pose.to : pose.from;
    if (start === destination) {
      pose.activity = arrive;
      pose.from = destination;
      pose.to = destination;
      pose.progress = 1;
      pose.carry = false;
      snapshot(arrived);
      return;
    }
    pose.activity = "walking";
    pose.from = start;
    pose.to = destination;
    pose.progress = 0;
    pose.carry = carry;
    snapshot(going);
    pose.progress = 1;
    pose.activity = arrive;
    pose.carry = arrive === "walking" ? carry : false;
    snapshot(arrived);
  };

  snapshot("The office is quiet.");

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined) {
      continue;
    }
    recordIndex = index;
    time = record.time;
    if (record.recordType !== "task_event") {
      snapshot(recordCaption(record));
      continue;
    }
    if (!poses.has(record.agent)) {
      snapshot(`${record.eventType} was recorded.`);
      continue;
    }
    const pose = poseOf(record.agent);
    pose.taskId = record.taskId;
    pose.taskLabel = record.description;
    pose.detail = record.description;
    pose.eventType = record.eventType;
    pose.status = record.status;
    const label = seatLabel(seats, record.agent);
    applyTaskEvent(record, label, ownerId, seats, pose, snap, walk, snapshot);
  }

  return frames;
}

function applyTaskEvent(
  event: TaskEvent,
  label: string,
  ownerId: string,
  seats: readonly RoleSeat[],
  pose: Pose,
  snap: (roleId: string, activity: RobotActivity) => void,
  walk: (
    roleId: string,
    destination: string,
    arrive: RobotActivity,
    carry: boolean,
    going: string,
    arrived: string,
  ) => void,
  snapshot: (caption: string) => void,
): void {
  const roleId = event.agent;
  const home = stationFor(seats, roleId);
  if (event.eventType === "started" || event.eventType === "task_received") {
    snap(roleId, "working");
    snapshot(`${label} is working.`);
    return;
  }
  if (event.eventType === "assigned") {
    snap(roleId, "idle");
    snapshot(`${label} has the assignment.`);
    return;
  }
  if (event.eventType === "completed") {
    snap(roleId, "done");
    snapshot(`${label} is done.`);
    return;
  }
  if (event.eventType === "failed") {
    snap(roleId, "failed");
    snapshot(`${label} stopped after a failure.`);
    return;
  }
  if (event.eventType === "result_returned" || event.eventType === "handoff") {
    const next = nextStation(seats, roleId);
    if (next === undefined) {
      snap(roleId, "done");
      snapshot(`${label} finished this step.`);
      return;
    }
    walk(
      roleId,
      next,
      "walking",
      true,
      `${label} carries a document to ${stationName(seats, next)}.`,
      `${label} reaches ${stationName(seats, next)} with the document.`,
    );
    walk(
      roleId,
      home,
      "done",
      false,
      `${label} walks back to ${stationName(seats, home)}.`,
      `${label} is back at the desk.`,
    );
    return;
  }
  if (event.eventType === "waiting_for_approval") {
    walk(
      roleId,
      ownerId,
      "waiting",
      false,
      `${label} walks to the Owner's office.`,
      `${label} waits in the Owner's office.`,
    );
    return;
  }
  if (event.eventType === "approved") {
    if (pose.to === ownerId && pose.activity === "waiting") {
      walk(roleId, home, "done", false, `${label} leaves the Owner's office.`, `${label} is done.`);
      return;
    }
    snap(roleId, "done");
    snapshot(`${label} is done.`);
    return;
  }
  if (event.eventType === "rejected") {
    if (pose.to === ownerId && pose.activity === "waiting") {
      walk(roleId, home, "idle", false, `${label} leaves the Owner's office.`, `${label} is back at the desk.`);
      return;
    }
    snap(roleId, "idle");
    snapshot(`${label} is back at the desk.`);
  }
}

function roleSeats(floors: readonly FloorConfig[]): RoleSeat[] {
  const seats: RoleSeat[] = [];
  const seen = new Set<string>();
  const ordered = [...floors].sort((a, b) => a.level - b.level);
  for (const floor of ordered) {
    for (const station of floor.stations) {
      if (station.roleId === null || seen.has(station.roleId)) {
        continue;
      }
      seen.add(station.roleId);
      seats.push({
        roleId: station.roleId,
        stationId: station.id,
        label: station.label,
        color: station.color,
        prop: station.prop,
      });
    }
  }
  return seats;
}

function ownerStation(floors: readonly FloorConfig[]): string {
  for (const floor of floors) {
    for (const station of floor.stations) {
      if (station.kind === "owner") {
        return station.id;
      }
    }
  }
  return "owner";
}

function stationFor(seats: readonly RoleSeat[], roleId: string): string {
  return seats.find((seat) => seat.roleId === roleId)?.stationId ?? roleId;
}

function seatLabel(seats: readonly RoleSeat[], roleId: string): string {
  return seats.find((seat) => seat.roleId === roleId)?.label ?? roleId;
}

function nextStation(seats: readonly RoleSeat[], roleId: string): string | undefined {
  const index = seats.findIndex((seat) => seat.roleId === roleId);
  if (index < 0) {
    return undefined;
  }
  return seats[index + 1]?.stationId;
}

function stationName(seats: readonly RoleSeat[], stationId: string): string {
  return seats.find((seat) => seat.stationId === stationId)?.label ?? stationId;
}

function inboxOn(poses: ReadonlyMap<string, Pose>, ownerId: string): boolean {
  for (const pose of poses.values()) {
    if (pose.activity === "waiting") {
      return true;
    }
    if (pose.activity === "walking" && pose.to === ownerId && !pose.carry) {
      return true;
    }
  }
  return false;
}

function samples(
  seats: readonly RoleSeat[],
  poses: ReadonlyMap<string, Pose>,
  records: readonly LogRecord[],
  index: number,
): RobotSample[] {
  const taskId = runTaskId(records, index);
  const currency = budgetAt(records, index)?.currency ?? "";
  let slot = 0;
  const robots: RobotSample[] = [];
  for (const seat of seats) {
    const pose = poses.get(seat.roleId);
    if (pose === undefined) {
      continue;
    }
    const usage = usageFor(records, index, seat.roleId, taskId, currency);
    const waiting = pose.activity === "waiting";
    robots.push({
      roleId: seat.roleId,
      label: seat.label,
      color: seat.color,
      prop: seat.prop,
      activity: pose.activity,
      from: pose.from,
      to: pose.to,
      progress: pose.progress,
      carry: pose.carry,
      waitSlot: waiting ? slot : 0,
      taskId: pose.taskId,
      taskLabel: pose.taskLabel,
      detail: pose.detail,
      eventType: pose.eventType,
      status: pose.status,
      mode: usage.mode,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cost: usage.cost,
      currency: usage.currency,
    });
    if (waiting) {
      slot += 1;
    }
  }
  return robots;
}

function runTaskId(records: readonly LogRecord[], index: number): string {
  if (index < 0) {
    return "";
  }
  let videoTask = "";
  let anyTask = "";
  for (const record of records.slice(0, index + 1)) {
    if (record.recordType === "video") {
      videoTask = record.taskId;
    }
    if (
      record.recordType === "task_event" ||
      record.recordType === "artifact" ||
      record.recordType === "approval_request"
    ) {
      anyTask = record.taskId;
    }
  }
  return videoTask || anyTask;
}

function usageFor(
  records: readonly LogRecord[],
  index: number,
  roleId: string,
  taskId: string,
  budgetCurrency: string,
): { mode: "mock" | "live"; inputTokens: number; outputTokens: number; cost: string; currency: string } {
  let output = 0;
  let live = false;
  const totals = new Map<string, bigint>();
  if (index >= 0 && taskId.length > 0) {
    for (const record of records.slice(0, index + 1)) {
      if (record.recordType !== "artifact" || record.agent !== roleId || record.taskId !== taskId) {
        continue;
      }
      const tokens = textTokens(record.body);
      if (tokens !== undefined) {
        output += tokens.output;
        live = live || tokens.live;
      }
      if (record.paid && record.amount !== undefined && record.currency !== undefined) {
        totals.set(record.currency, (totals.get(record.currency) ?? 0n) + cents(record.amount));
      }
    }
  }
  let currency = budgetCurrency;
  let amount = budgetCurrency.length > 0 ? totals.get(budgetCurrency) : undefined;
  if (amount === undefined) {
    const first = totals.entries().next();
    if (first.done) {
      amount = 0n;
    } else {
      currency = first.value[0];
      amount = first.value[1];
    }
  }
  return {
    mode: live ? "live" : "mock",
    inputTokens: 0,
    outputTokens: output,
    cost: formatSignedCents(amount),
    currency,
  };
}

// The log stores the text, not a separate token count. Output tokens follow the
// same 4-characters-per-token estimate the mock text run uses. Input tokens are
// not in the log, so they stay 0.
function textTokens(body: string): { output: number; live: boolean } | undefined {
  const live = body.startsWith("Claude output.");
  const mock = body.startsWith("Mock output.");
  if (!live && !mock) {
    return undefined;
  }
  const packageAt = body.indexOf("package ");
  const afterPackage = packageAt === -1 ? -1 : body.indexOf(". ", packageAt);
  const text = afterPackage === -1 ? body : body.slice(afterPackage + 2);
  return { output: Math.max(1, Math.ceil(text.length / 4)), live };
}

function budgetAt(records: readonly LogRecord[], index: number): BudgetView | null {
  if (index < 0) {
    return null;
  }
  const slice = records.slice(0, index + 1);
  const channels = new Map<string, ChannelRecord>();
  let latest: ChannelRecord | undefined;
  let videoChannel = "";
  for (const record of slice) {
    if (record.recordType === "channel") {
      latest = record;
      channels.set(record.channelId, record);
    }
    if (record.recordType === "video") {
      videoChannel = record.channelId;
    }
  }
  const channel = (videoChannel.length > 0 ? channels.get(videoChannel) : undefined) ?? latest;
  if (channel === undefined) {
    return null;
  }
  return {
    channelId: channel.channelId,
    name: channel.name,
    spent: formatSignedCents(spentCents(slice, channel)),
    budget: formatSignedCents(cents(channel.budgetAmount)),
    currency: channel.budgetCurrency,
  };
}

function spentCents(records: readonly LogRecord[], channel: ChannelRecord): bigint {
  const tasks = new Set<string>();
  for (const record of records) {
    if (record.recordType === "video" && record.channelId === channel.channelId) {
      tasks.add(record.taskId);
    }
  }
  let spent = 0n;
  for (const record of records) {
    if (
      record.recordType === "artifact" &&
      record.paid &&
      record.amount !== undefined &&
      record.currency === channel.budgetCurrency &&
      tasks.has(record.taskId)
    ) {
      spent += cents(record.amount);
    }
  }
  return spent + manualSpendCents(records, channel.channelId, channel.budgetCurrency);
}

function cents(amount: string): bigint {
  const negative = amount.startsWith("-");
  const [whole = "0", fraction = ""] = (negative ? amount.slice(1) : amount).split(".");
  const value = BigInt(whole || "0") * 100n + BigInt((fraction + "00").slice(0, 2));
  return negative ? -value : value;
}

function recordCaption(record: LogRecord): string {
  if (record.recordType === "channel") {
    return `Channel ${record.name} is on the board.`;
  }
  if (record.recordType === "video") {
    return "A video goal was recorded.";
  }
  if (record.recordType === "artifact") {
    return `${record.title} was stored.`;
  }
  if (record.recordType === "ledger") {
    return record.kind === "external_spend" ? "Manual spend was added to the ledger." : "A ledger entry was recorded.";
  }
  if (record.recordType === "approval_request") {
    return "An approval is waiting for the owner.";
  }
  if (record.recordType === "approval_response") {
    return record.decision === "approved" ? "The owner approved the request." : "The owner rejected the request.";
  }
  return "The log moved forward.";
}
