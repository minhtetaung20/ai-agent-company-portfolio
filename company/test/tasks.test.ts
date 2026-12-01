import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { chief_orchestrator, content_studio, content_studio_manager, headquarters } from "../src/roles.ts";
import { readAll } from "../src/store.ts";
import {
  appendAssigned,
  appendCompleted,
  appendFailed,
  appendHandoff,
  appendResultReturned,
  appendStarted,
  appendTaskReceived,
  JOURNAL_EVENT_TYPES,
  type JournalEventType,
  type TaskJournalInput,
} from "../src/tasks.ts";
import { EVENT_STATUS } from "../src/types.ts";
import { ValidationError } from "../src/validate.ts";

const TASK_ID = "task-journal-1";
const SPECIALIST = "pilot_research";
const TIME = "2026-11-11T12:00:00.000Z";

const EVENT_IDS = [
  "11111111-1111-4111-8111-111111111111",
  "11111111-1111-4111-8111-111111111112",
  "11111111-1111-4111-8111-111111111113",
  "11111111-1111-4111-8111-111111111114",
  "11111111-1111-4111-8111-111111111115",
  "11111111-1111-4111-8111-111111111116",
  "11111111-1111-4111-8111-111111111117",
  "11111111-1111-4111-8111-111111111118",
  "11111111-1111-4111-8111-111111111119",
] as const;

const appenders = {
  task_received: appendTaskReceived,
  assigned: appendAssigned,
  started: appendStarted,
  handoff: appendHandoff,
  result_returned: appendResultReturned,
  completed: appendCompleted,
  failed: appendFailed,
} as const satisfies Record<JournalEventType, (filePath: string, input: TaskJournalInput) => void>;

function withTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "company-tasks-"));
  assert.equal(resolve(dir).startsWith(resolve("data")), false);
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function input(eventId: string, overrides: Partial<TaskJournalInput> = {}): TaskJournalInput {
  return {
    eventId,
    time: TIME,
    taskId: TASK_ID,
    floor: headquarters,
    agent: chief_orchestrator,
    description: "Recorded by the task journal.",
    ...overrides,
  };
}

function rejectUnchanged(file: string, run: () => void): void {
  const existed = existsSync(file);
  const before = existed ? readFileSync(file) : undefined;
  assert.throws(run, (error: unknown) => error instanceof ValidationError);
  if (!existed || before === undefined) {
    assert.equal(existsSync(file), false);
    return;
  }
  assert.deepEqual(readFileSync(file), before);
}

test("confirmed floors and roles are the two headquarters and studio identifiers", () => {
  assert.equal(headquarters, "headquarters");
  assert.equal(content_studio, "content_studio");
  assert.equal(chief_orchestrator, "chief_orchestrator");
  assert.equal(content_studio_manager, "content_studio_manager");
  const confirmedRoles: readonly string[] = [chief_orchestrator, content_studio_manager];
  assert.equal(confirmedRoles.includes(SPECIALIST), false);
});

test("appends a task from receipt through completion and reads it back in order", () => {
  withTemp((dir) => {
    const file = join(dir, "path.jsonl");
    const steps: Array<{ eventType: JournalEventType; eventId: string; floor: string; agent: string; description: string }> = [
      {
        eventType: "task_received",
        eventId: EVENT_IDS[0],
        floor: headquarters,
        agent: chief_orchestrator,
        description: "Owner goal received.",
      },
      {
        eventType: "assigned",
        eventId: EVENT_IDS[1],
        floor: content_studio,
        agent: content_studio_manager,
        description: "Assigned to the Content Studio manager.",
      },
      {
        eventType: "started",
        eventId: EVENT_IDS[2],
        floor: content_studio,
        agent: SPECIALIST,
        description: "Specialist started the step.",
      },
      {
        eventType: "result_returned",
        eventId: EVENT_IDS[3],
        floor: content_studio,
        agent: SPECIALIST,
        description: "Specialist returned the result.",
      },
      {
        eventType: "completed",
        eventId: EVENT_IDS[4],
        floor: headquarters,
        agent: chief_orchestrator,
        description: "Goal completed.",
      },
    ];

    for (const step of steps) {
      appenders[step.eventType](file, input(step.eventId, step));
    }

    const records = readAll(file);
    assert.equal(records.length, steps.length);
    const raw = readFileSync(file, "utf8");
    assert.equal(raw, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      const record = records[index];
      assert.ok(step !== undefined && record !== undefined);
      assert.equal(record.recordType, "task_event");
      if (record.recordType !== "task_event") {
        continue;
      }
      assert.equal(record.eventId, step.eventId);
      assert.equal(record.time, TIME);
      assert.equal(record.taskId, TASK_ID);
      assert.equal(record.floor, step.floor);
      assert.equal(record.agent, step.agent);
      assert.equal(record.eventType, step.eventType);
      assert.equal(record.status, EVENT_STATUS[step.eventType]);
      assert.equal(record.description, step.description);
      assert.equal(record.approvalRequired, false);
      assert.equal(record.gate, undefined);
      assert.equal(record.approvalRequestId, undefined);
    }
  });
});

test("writes every supported event type with its legal status", () => {
  withTemp((dir) => {
    const file = join(dir, "types.jsonl");
    const descriptions: Record<JournalEventType, string> = {
      task_received: "Received.",
      assigned: "Assigned.",
      started: "Started.",
      handoff: "Handed off.",
      result_returned: "Returned.",
      completed: "Completed.",
      failed: "Failed.",
    };
    JOURNAL_EVENT_TYPES.forEach((eventType, index) => {
      const eventId = EVENT_IDS[index];
      assert.ok(eventId !== undefined);
      appenders[eventType](
        file,
        input(eventId, {
          time: `2026-11-11T12:00:0${index}.000Z`,
          description: descriptions[eventType],
          floor: eventType === "task_received" ? headquarters : content_studio,
          agent: eventType === "failed" ? SPECIALIST : content_studio_manager,
        }),
      );
    });

    const records = readAll(file);
    assert.deepEqual(
      records.map((record) => (record.recordType === "task_event" ? [record.eventType, record.status, record.time, record.eventId] : [])),
      JOURNAL_EVENT_TYPES.map((eventType, index) => [
        eventType,
        EVENT_STATUS[eventType],
        `2026-11-11T12:00:0${index}.000Z`,
        EVENT_IDS[index],
      ]),
    );
    assert.equal(EVENT_STATUS.handoff, "open");
    assert.equal(EVENT_STATUS.failed, "failed");
    assert.equal(EVENT_STATUS.completed, "done");
  });
});

test("keeps the first line byte-for-byte unchanged after a second append", () => {
  withTemp((dir) => {
    const file = join(dir, "stable.jsonl");
    appendTaskReceived(file, input(EVENT_IDS[0], { description: "First line." }));
    const first = readFileSync(file);
    appendAssigned(
      file,
      input(EVENT_IDS[1], {
        time: "2026-11-11T12:00:01.000Z",
        floor: content_studio,
        agent: content_studio_manager,
        description: "Second line.",
      }),
    );
    const both = readFileSync(file);
    assert.deepEqual(both.subarray(0, first.length), first);
    assert.equal(both.subarray(first.length).toString("utf8").endsWith("\n"), true);
    assert.equal(readAll(file)[0]?.recordType, "task_event");
  });
});

test("accepts descriptions of 1 and 280 characters and stores them unchanged", () => {
  withTemp((dir) => {
    const file = join(dir, "bounds.jsonl");
    const short = "x";
    const full = `  ${"y".repeat(276)}  `;
    assert.equal(full.length, 280);
    appendTaskReceived(file, input(EVENT_IDS[0], { description: short }));
    appendAssigned(file, input(EVENT_IDS[1], { description: full }));
    const records = readAll(file);
    assert.equal(records[0]?.recordType === "task_event" ? records[0].description : undefined, short);
    assert.equal(records[1]?.recordType === "task_event" ? records[1].description : undefined, full);
  });
});

test("rejects empty identifiers and illegal description lengths without changing the log", () => {
  withTemp((dir) => {
    const file = join(dir, "reject.jsonl");
    appendTaskReceived(file, input(EVENT_IDS[0], { description: "Seed." }));
    const cases: Array<Partial<TaskJournalInput>> = [
      { taskId: "" },
      { eventId: "" },
      { floor: "" },
      { agent: "" },
      { description: "" },
      { description: "z".repeat(281) },
    ];
    for (const eventType of JOURNAL_EVENT_TYPES) {
      for (const overrides of cases) {
        rejectUnchanged(file, () => {
          appenders[eventType](file, input(EVENT_IDS[1], overrides));
        });
      }
    }
  });
});

test("a rejected first append does not create the log", () => {
  withTemp((dir) => {
    const file = join(dir, "absent.jsonl");
    rejectUnchanged(file, () => {
      appendFailed(file, input(EVENT_IDS[0], { description: "" }));
    });
  });
});

test("the journal appends task events only", () => {
  const sources = ["../src/tasks.ts", "../src/roles.ts"].map((path) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"),
  );
  for (const source of sources) {
    assert.equal(source.includes("gates.ts"), false);
    assert.equal(source.includes("assertApproved"), false);
    assert.equal(source.includes("approval_request"), false);
    assert.equal(source.includes("approval_response"), false);
    assert.equal(source.includes("randomUUID"), false);
    assert.equal(source.includes("Date.now"), false);
    assert.equal(/node:net|node:https?|node:http/.test(source), false);
    assert.equal(/\bfetch\s*\(/.test(source), false);
  }
  withTemp((dir) => {
    const file = join(dir, "kinds.jsonl");
    appendHandoff(
      file,
      input(EVENT_IDS[0], {
        floor: content_studio,
        agent: content_studio_manager,
        description: "Escalation is a later slice.",
      }),
    );
    const records = readAll(file);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.recordType, "task_event");
    assert.equal(records.every((record) => record.recordType === "task_event"), true);
  });
});
