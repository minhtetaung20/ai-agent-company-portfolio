import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ApprovalError, assertApproved } from "../src/gates.ts";
import { runCli } from "../src/cli.ts";
import { replay } from "../src/replay.ts";
import { append } from "../src/store.ts";
import { APPROVAL_GATES, type ApprovalGate, type LogRecord } from "../src/types.ts";
import { validateRecord } from "../src/validate.ts";

const REQUEST_A = "22222222-2222-4222-8222-222222222222";
const REQUEST_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RESPONSE_A = "33333333-3333-4333-8333-333333333333";
const RESPONSE_B = "33333333-3333-4333-8333-333333333334";
const EVENT_A = "11111111-1111-4111-8111-111111111111";
const TIME = "2026-11-08T13:00:00.000Z";
const ACTION = "publish pilot-001 to the private review folder";

const validFixture = fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url));
const corruptFixture = fileURLToPath(new URL("./fixtures/corrupt.jsonl", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function taskEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordType: "task_event",
    eventId: EVENT_A,
    time: TIME,
    taskId: "task-1",
    floor: "content_studio",
    agent: "chief_orchestrator",
    eventType: "task_received",
    status: "open",
    description: "Task received.",
    approvalRequired: false,
    ...overrides,
  };
}

function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordType: "approval_request",
    requestId: REQUEST_A,
    time: TIME,
    taskId: "task-1",
    gate: "publish",
    requestedBy: "chief_orchestrator",
    what: "Publish the pilot.",
    why: "The owner asked to review it.",
    cost: null,
    affected: "Pilot 001",
    undoPlan: "Unpublish the video.",
    exactAction: ACTION,
    status: "pending",
    ...overrides,
  };
}

function response(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recordType: "approval_response",
    responseId: RESPONSE_A,
    time: TIME,
    requestId: REQUEST_A,
    decision: "approved",
    decidedBy: "owner",
    ...overrides,
  };
}

function withTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "company-replay-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeLog(file: string, records: Record<string, unknown>[]): void {
  writeFileSync(file, records.map((record) => `${JSON.stringify(validateRecord(record))}\n`).join(""));
}

function replayFile(file: string) {
  return runCli(["replay", "--file", file]);
}

test("replays the valid fixture in order and the CLI exits 0", () => {
  const records = replay(validFixture);
  assert.deepEqual(
    records.map((record) => record.recordType),
    ["task_event", "approval_request", "task_event", "approval_response", "task_event"],
  );
  assert.equal(records[3]?.recordType === "approval_response" ? records[3].decision : "", "approved");
  const granted = assertApproved(records, { requestId: REQUEST_A, gate: "publish", exactAction: ACTION });
  assert.equal(granted.decision, "approved");

  const before = readFileSync(validFixture);
  const result = replayFile(validFixture);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "records 5\n");
  assert.equal(result.stdout, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
  assert.deepEqual(readFileSync(validFixture), before);
});

test("rejects the corrupt fixture on its bad line and does not report success", () => {
  const before = readFileSync(corruptFixture);
  const result = replayFile(corruptFixture);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^line 2: malformed JSON\n$/);
  assert.equal(result.stderr.includes("records "), false);
  assert.deepEqual(readFileSync(corruptFixture), before);
  assert.throws(() => replay(corruptFixture));
});

test("exits 1 when --file is missing or the path cannot be read", () => {
  assert.equal(runCli(["replay"]).exitCode, 1);
  assert.match(runCli(["replay"]).stderr, /missing --file/);
  assert.equal(runCli(["--file"]).exitCode, 1);
  const missing = replayFile(join(tmpdir(), "company-replay-missing", "no-such.jsonl"));
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "cannot read file\n");
});

test("exits 2 when a response appears before its request", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    writeLog(file, [response(), request()]);
    const before = readFileSync(file);
    const result = replayFile(file);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /^line 1: .*no earlier approval_request\n$/);
    assert.equal(result.stdout, "");
    assert.deepEqual(readFileSync(file), before);
  });
});

test("exits 2 when a response is dated earlier than its request", () => {
  withTemp((dir) => {
    const file = join(dir, "events.jsonl");
    writeLog(file, [request({ time: "2026-11-08T14:00:00.000Z" }), response({ time: TIME })]);
    const before = readFileSync(file);
    const result = replayFile(file);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /^line 2: .*earlier than request time /);
    assert.deepEqual(readFileSync(file), before);
  });
});

test("exits 2 for a duplicate request or response", () => {
  withTemp((dir) => {
    const requests = join(dir, "requests.jsonl");
    writeLog(requests, [request(), request({ exactAction: "publish a different cut" })]);
    assert.match(replayFile(requests).stderr, /^line 2: duplicate requestId/);

    const responses = join(dir, "responses.jsonl");
    writeLog(responses, [request(), response(), response({ responseId: RESPONSE_B, decision: "rejected" })]);
    const result = replayFile(responses);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /^line 3: .*already has a response/);
  });
});

test("exits 2 for a schema-invalid line and a broken task-event link", () => {
  withTemp((dir) => {
    const schema = join(dir, "schema.jsonl");
    writeFileSync(schema, `${JSON.stringify(validateRecord(taskEvent()))}\n{"recordType":"task_event"}\n`);
    assert.match(replayFile(schema).stderr, /^line 2: missing field/);

    const mismatch = join(dir, "mismatch.jsonl");
    writeLog(mismatch, [
      request(),
      taskEvent({
        eventId: "11111111-1111-4111-8111-111111111112",
        eventType: "waiting_for_approval",
        status: "waiting",
        approvalRequired: true,
        gate: "delete",
        approvalRequestId: REQUEST_A,
        description: "Waiting.",
      }),
    ]);
    const before = readFileSync(mismatch);
    const result = replayFile(mismatch);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /^line 2: .*does not match request gate/);
    assert.deepEqual(readFileSync(mismatch), before);
  });
});

test("a rejected or missing response is a valid chain and is not approval", () => {
  withTemp((dir) => {
    const rejected = join(dir, "rejected.jsonl");
    append(request(), rejected);
    append(response({ decision: "rejected", note: "Not this cut." }), rejected);
    const before = readFileSync(rejected);
    const result = replayFile(rejected);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "records 2\n");
    assert.throws(
      () => assertApproved(replay(rejected), { requestId: REQUEST_A, gate: "publish", exactAction: ACTION }),
      (error: unknown) => error instanceof ApprovalError && error.message.includes("rejected"),
    );
    assert.deepEqual(readFileSync(rejected), before);

    const pending = join(dir, "pending.jsonl");
    append(request({ requestId: REQUEST_B }), pending);
    assert.equal(replayFile(pending).exitCode, 0);
    assert.throws(
      () => assertApproved(replay(pending), { requestId: REQUEST_B, gate: "publish", exactAction: ACTION }),
      (error: unknown) => error instanceof ApprovalError && error.message.includes("no approval_response"),
    );
  });
});

test("exits 2 for an unknown request and never lets a task event grant permission", () => {
  withTemp((dir) => {
    const unknown = join(dir, "unknown.jsonl");
    writeLog(unknown, [response({ requestId: REQUEST_B })]);
    assert.match(replayFile(unknown).stderr, /^line 1: .*no earlier approval_request/);

    const eventOnly = join(dir, "event.jsonl");
    writeLog(eventOnly, [
      request(),
      taskEvent({
        eventId: "11111111-1111-4111-8111-111111111114",
        eventType: "approved",
        status: "done",
        approvalRequired: true,
        gate: "publish",
        approvalRequestId: REQUEST_A,
        description: "Recorded as approved.",
      }),
    ]);
    const before = readFileSync(eventOnly);
    const result = replayFile(eventOnly);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /^line 2: .*no earlier approval_response/);
    assert.deepEqual(readFileSync(eventOnly), before);
    assert.throws(
      () => assertApproved([validateRecord(request())], { requestId: REQUEST_A, gate: "publish", exactAction: ACTION }),
      (error: unknown) => error instanceof ApprovalError,
    );
  });
});

test("keeps gate and exactAction exact and matches UUID references without regard to case", () => {
  const records = replay(validFixture);
  const grant = { requestId: REQUEST_A, gate: "publish" as const, exactAction: ACTION };
  assert.equal(assertApproved(records, grant).decision, "approved");
  assert.throws(
    () => assertApproved(records, { ...grant, exactAction: ACTION.toUpperCase() }),
    (error: unknown) => error instanceof ApprovalError,
  );
  assert.throws(
    () => assertApproved(records, { ...grant, exactAction: `${ACTION} ` }),
    (error: unknown) => error instanceof ApprovalError,
  );
  assert.throws(
    () => assertApproved(records, { ...grant, gate: "spend" }),
    (error: unknown) => error instanceof ApprovalError,
  );

  withTemp((dir) => {
    const file = join(dir, "case.jsonl");
    const upper = REQUEST_A.toUpperCase();
    append(request({ requestId: upper }), file);
    append(response({ requestId: REQUEST_A.toLowerCase() }), file);
    const before = readFileSync(file);
    const result = replayFile(file);
    assert.equal(result.exitCode, 0);
    const replayed = replay(file);
    assert.equal(replayed[0]?.recordType === "approval_request" ? replayed[0].requestId : "", upper);
    assert.equal(
      assertApproved(replayed, { requestId: REQUEST_A.toLowerCase(), gate: "publish", exactAction: ACTION }).decision,
      "approved",
    );
    assert.deepEqual(readFileSync(file), before);
  });
});

test("keeps the five gates isolated on a replayed log", () => {
  withTemp((dir) => {
    const file = join(dir, "gates.jsonl");
    for (const [index, gate] of APPROVAL_GATES.entries()) {
      const requestId = `55555555-5555-4555-8555-${String(index + 1).padStart(12, "0")}`;
      const responseId = `66666666-6666-4666-8666-${String(index + 1).padStart(12, "0")}`;
      const cost = gate === "spend" ? { amount: "4000", currency: "JPY" } : null;
      const exactAction = `${gate} the named pilot cut`;
      append(request({ requestId, gate, cost, exactAction }), file);
      append(response({ responseId, requestId, decision: "approved" }), file);
    }
    const before = readFileSync(file);
    const result = replayFile(file);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "records 10\n");
    const records: LogRecord[] = replay(file);
    for (const gate of APPROVAL_GATES) {
      const requestId = `55555555-5555-4555-8555-${String(APPROVAL_GATES.indexOf(gate) + 1).padStart(12, "0")}`;
      const exactAction = `${gate} the named pilot cut`;
      assert.equal(assertApproved(records, { requestId, gate, exactAction }).decision, "approved");
      for (const other of APPROVAL_GATES) {
        if (other !== gate) {
          assert.throws(
            () => assertApproved(records, { requestId, gate: other as ApprovalGate, exactAction }),
            (error: unknown) => error instanceof ApprovalError,
          );
        }
      }
    }
    assert.deepEqual(readFileSync(file), before);
  });
});

test("replay and the CLI do not use the network or write the log", () => {
  const sources = ["../src/replay.ts", "../src/cli.ts"].map((path) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"),
  );
  for (const source of sources) {
    assert.equal(/node:net|node:https?|node:http/.test(source), false);
    assert.equal(/\bfetch\s*\(/.test(source), false);
    assert.equal(/\b(writeFile|appendFile|mkdir|createWriteStream|unlink|rmSync)\s*\(/.test(source), false);
  }
});

test("the planned CLI command replays the fixtures from the repository root", () => {
  const run = (relativePath: string) =>
    spawnSync(
      process.execPath,
      ["--experimental-strip-types", cliPath, "replay", "--file", relativePath],
      {
        cwd: repoRoot,
        env: { ...process.env, INIT_CWD: repoRoot },
        encoding: "utf8",
      },
    );
  const valid = run("company/test/fixtures/valid.jsonl");
  assert.equal(valid.status, 0);
  assert.equal(valid.stderr, "records 5\n");
  assert.equal(valid.stdout.split("\n").filter((line) => line.length > 0).length, 5);
  const corrupt = run("company/test/fixtures/corrupt.jsonl");
  assert.equal(corrupt.status, 2);
  assert.match(corrupt.stderr, /^line 2: malformed JSON\n$/);
  assert.equal(corrupt.stdout, "");
  assert.equal(resolve(repoRoot, "company/test/fixtures/valid.jsonl"), validFixture);
});
