import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCli } from "../src/cli.ts";
import { recordOwnerDecision, type OwnerDecisionInput } from "../src/decisions.ts";
import { ApprovalError, assertApproved } from "../src/gates.ts";
import { assignSpecialist, startStep } from "../src/manager.ts";
import { acceptGoal, projectDecision, requestGate } from "../src/orchestrator.ts";
import { replay } from "../src/replay.ts";
import { chief_orchestrator, headquarters } from "../src/roles.ts";
import { readAll, StoreError } from "../src/store.ts";
import { type ApprovalRequest, type ApprovalResponse, type LogRecord, type TaskEvent } from "../src/types.ts";
import { ValidationError } from "../src/validate.ts";

const TASK = "goal-owner-1";
const SPECIALIST = "pilot_research";
const EXACT = "publish the private review copy";
const REQUEST = "22222222-2222-4222-8abc-00000000000c";
const RESPONSE = "33333333-3333-4333-8abc-00000000000d";
const RESPONSE_REPEAT = "33333333-3333-4333-8abc-00000000000e";
const RESPONSE_CONFLICT = "33333333-3333-4333-8abc-00000000000f";
const NOTE = "  Owner note kept.  ";

function uid(n: number): string {
  return `11111111-1111-4111-8abc-${n.toString(16).padStart(12, "0")}`;
}

function at(second: number): string {
  return `2026-11-14T00:00:${second.toString().padStart(2, "0")}.000Z`;
}

function withTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "company-owner-"));
  assert.equal(resolve(dir).startsWith(resolve("data")), false);
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function bytes(file: string): Buffer {
  return existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
}

function events(records: readonly LogRecord[]): TaskEvent[] {
  return records.filter((record): record is TaskEvent => record.recordType === "task_event");
}

function ofType(records: readonly LogRecord[], eventType: TaskEvent["eventType"]): TaskEvent[] {
  return events(records).filter((event) => event.eventType === eventType);
}

function requestOf(records: readonly LogRecord[]): ApprovalRequest {
  const request = records.find((record): record is ApprovalRequest => record.recordType === "approval_request");
  assert.ok(request);
  return request;
}

function responseOf(records: readonly LogRecord[]): ApprovalResponse {
  const response = records.find((record): record is ApprovalResponse => record.recordType === "approval_response");
  assert.ok(response);
  return response;
}

function decision(overrides: Partial<OwnerDecisionInput> = {}): OwnerDecisionInput {
  return {
    responseId: RESPONSE,
    time: at(6),
    requestId: REQUEST,
    decision: "approved",
    ...overrides,
  };
}

function decideArgs(file: string, overrides: Record<string, string | undefined> = {}): string[] {
  const flags: Record<string, string | undefined> = {
    "--file": file,
    "--response-id": RESPONSE,
    "--time": at(6),
    "--request-id": REQUEST,
    "--decision": "approved",
    ...overrides,
  };
  const args = ["decide"];
  for (const [flag, value] of Object.entries(flags)) {
    if (value !== undefined) {
      args.push(flag, value);
    }
  }
  return args;
}

function prepare(file: string): void {
  acceptGoal(file, {
    taskId: TASK,
    received: { eventId: uid(1), time: at(0), description: "Owner goal received." },
    assigned: { eventId: uid(2), time: at(1), description: "Assign the goal to Content Studio." },
  });
  assignSpecialist(file, {
    eventId: uid(3),
    time: at(2),
    taskId: TASK,
    specialist: SPECIALIST,
    description: "Research the name.",
  });
  startStep(file, {
    eventId: uid(4),
    time: at(3),
    taskId: TASK,
    specialist: SPECIALIST,
    description: "Start the research.",
  });
}

function ask(file: string, requestId = REQUEST): void {
  requestGate(file, {
    requestId,
    time: at(4),
    taskId: TASK,
    gate: "publish",
    exactAction: EXACT,
    what: "Perform the exact action.",
    why: "The owner must approve it.",
    affected: "The named record.",
    undoPlan: "Leave the log as the only record.",
    cost: null,
    waiting: {
      eventId: uid(5),
      time: at(5),
      description: "Waiting for the owner.",
    },
  });
}

function pending(file: string, requestId = REQUEST): void {
  prepare(file);
  ask(file, requestId);
}

function throwsUnchanged(
  file: string,
  type: new (...args: never[]) => Error,
  pattern: RegExp,
  run: () => void,
): void {
  const before = bytes(file);
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof type);
    assert.match(error.message, pattern);
    return true;
  });
  assert.deepEqual(bytes(file), before);
}

test("an approved response appends one approval_response and the CLI prints it", () => {
  withTemp((dir) => {
    const file = join(dir, "approved.jsonl");
    pending(file);
    const before = bytes(file);
    const requestLine = before.toString("utf8").split("\n").find((line) => line.includes('"approval_request"'));
    const written = recordOwnerDecision(file, decision({ note: NOTE }));
    const after = bytes(file);
    assert.deepEqual(Buffer.concat([before, Buffer.from(`${JSON.stringify(written)}\n`, "utf8")]), after);
    assert.equal(requestLine === undefined ? "" : after.toString("utf8").includes(requestLine), true);
    const records = readAll(file);
    assert.equal(records.length, 7);
    assert.equal(records.filter((record) => record.recordType === "approval_response").length, 1);
    assert.deepEqual(responseOf(records), written);
    assert.equal(written.recordType, "approval_response");
    assert.equal(written.decision, "approved");
    assert.equal(written.decidedBy, "owner");
    assert.equal(written.note, NOTE);
    assert.equal(written.responseId, RESPONSE);
    assert.equal(written.requestId, REQUEST);
    assert.equal(written.time, at(6));
    assert.equal(requestOf(records).status, "pending");
    assert.equal(ofType(records, "approved").length, 0);
    assert.equal(ofType(records, "rejected").length, 0);
    assert.equal(ofType(records, "result_returned").length, 0);
    assert.deepEqual(assertApproved(records, { requestId: REQUEST, gate: "publish", exactAction: EXACT }), written);
    assert.deepEqual(replay(file), records);

    const commandFile = join(dir, "approved-cli.jsonl");
    pending(commandFile);
    const cli = runCli(decideArgs(commandFile, { "--note": NOTE }));
    assert.equal(cli.exitCode, 0);
    assert.equal(cli.stderr, "");
    const cliResponse = responseOf(readAll(commandFile));
    assert.equal(cli.stdout, `${JSON.stringify(cliResponse)}\n`);
    assert.deepEqual(JSON.parse(cli.stdout), cliResponse);
    assert.equal(cliResponse.note, NOTE);
    assert.equal(readAll(commandFile).length, 7);
  });
});

test("a rejected response appends one rejected approval_response", () => {
  withTemp((dir) => {
    const file = join(dir, "rejected.jsonl");
    pending(file);
    const before = bytes(file);
    const written = recordOwnerDecision(file, decision({ decision: "rejected" }));
    const after = bytes(file);
    assert.deepEqual(Buffer.concat([before, Buffer.from(`${JSON.stringify(written)}\n`, "utf8")]), after);
    const records = readAll(file);
    assert.equal(records.filter((record) => record.recordType === "approval_response").length, 1);
    assert.equal(written.decision, "rejected");
    assert.equal(written.decidedBy, "owner");
    assert.equal(Object.hasOwn(written, "note"), false);
    assert.equal(JSON.stringify(written).includes('"note"'), false);
    assert.equal(ofType(records, "approved").length, 0);
    assert.equal(ofType(records, "rejected").length, 0);
    assert.equal(ofType(records, "result_returned").length, 0);
    assert.equal(requestOf(records).status, "pending");
    assert.throws(
      () => assertApproved(records, { requestId: REQUEST, gate: "publish", exactAction: EXACT }),
      (error: unknown) => {
        assert.ok(error instanceof ApprovalError);
        assert.match(error.message, /was rejected, not approved/);
        return true;
      },
    );
  });
});

test("a missing request writes nothing and a missing file is not created", () => {
  withTemp((dir) => {
    const absent = join(dir, "absent", "no-log.jsonl");
    throwsUnchanged(absent, StoreError, /line 1: response names requestId .+ with no earlier approval_request/, () => {
      recordOwnerDecision(absent, decision());
    });
    assert.equal(existsSync(absent), false);
    assert.equal(existsSync(join(dir, "absent")), false);

    const unanswered = join(dir, "unanswered.jsonl");
    prepare(unanswered);
    throwsUnchanged(
      unanswered,
      StoreError,
      /^line 5: response names requestId .+ with no earlier approval_request$/,
      () => {
        recordOwnerDecision(unanswered, decision());
      },
    );

    const other = join(dir, "other-request.jsonl");
    pending(other);
    throwsUnchanged(
      other,
      StoreError,
      /^line 7: response names requestId .+ with no earlier approval_request$/,
      () => {
        recordOwnerDecision(other, decision({ requestId: "22222222-2222-4222-8abc-0000000000aa" }));
      },
    );

    const missing = join(dir, "missing.jsonl");
    const cli = runCli(decideArgs(missing));
    assert.equal(cli.exitCode, 1);
    assert.equal(cli.stdout, "");
    assert.equal(cli.stderr, "cannot read file\n");
    assert.equal(existsSync(missing), false);
  });
});

test("an invalid decision writes nothing", () => {
  withTemp((dir) => {
    const file = join(dir, "bad-decision.jsonl");
    pending(file);
    throwsUnchanged(file, ValidationError, /^decision must be approved or rejected$/, () => {
      recordOwnerDecision(file, decision({ decision: "maybe" as "approved" }));
    });
    const cli = runCli(decideArgs(file, { "--decision": "maybe" }));
    assert.equal(cli.exitCode, 1);
    assert.equal(cli.stdout, "");
    assert.equal(cli.stderr, "decision must be approved or rejected\n");
    assert.equal(readAll(file).some((record) => record.recordType === "approval_response"), false);

    const ignored = join(dir, "ignored-decided-by.jsonl");
    pending(ignored);
    const written = recordOwnerDecision(ignored, {
      ...decision(),
      decidedBy: "intruder",
    } as OwnerDecisionInput);
    assert.equal(written.decidedBy, "owner");
    assert.equal(Object.hasOwn(written, "decidedBy"), true);
    assert.equal(JSON.parse(bytes(ignored).toString("utf8").trim().split("\n").at(-1) ?? "{}").decidedBy, "owner");
  });
});

test("invalid ids, a non-canonical time, and a blank note fail validation", () => {
  withTemp((dir) => {
    const file = join(dir, "invalid.jsonl");
    pending(file);
    const cases: Array<{ input: OwnerDecisionInput; message: RegExp }> = [
      { input: decision({ responseId: "" }), message: /^responseId must be a UUID$/ },
      { input: decision({ requestId: "" }), message: /^requestId must be a UUID$/ },
      { input: decision({ responseId: "not-a-uuid" }), message: /^responseId must be a UUID$/ },
      { input: decision({ requestId: "not-a-uuid" }), message: /^requestId must be a UUID$/ },
      { input: decision({ time: "2026-11-14T00:00:07Z" }), message: /^time must be an ISO-8601 UTC timestamp$/ },
      { input: decision({ note: "" }), message: /^note must be a non-empty string$/ },
      { input: decision({ note: "   " }), message: /^note must be a non-empty string$/ },
    ];
    for (const item of cases) {
      throwsUnchanged(file, ValidationError, item.message, () => {
        recordOwnerDecision(file, item.input);
      });
    }
    const cli = runCli(decideArgs(file, { "--note": "   ", "--response-id": RESPONSE_REPEAT }));
    assert.equal(cli.exitCode, 1);
    assert.equal(cli.stdout, "");
    assert.equal(cli.stderr, "note must be a non-empty string\n");
    assert.equal(readAll(file).some((record) => record.recordType === "approval_response"), false);
  });
});

test("an earlier response time fails and an equal request time succeeds", () => {
  withTemp((dir) => {
    const file = join(dir, "times.jsonl");
    pending(file);
    throwsUnchanged(
      file,
      StoreError,
      /^line 7: response time 2026-11-14T00:00:03\.000Z is earlier than request time 2026-11-14T00:00:04\.000Z$/,
      () => {
        recordOwnerDecision(file, decision({ time: at(3) }));
      },
    );
    const unchanged = bytes(file);
    const cli = runCli(decideArgs(file, { "--time": at(3), "--response-id": RESPONSE_REPEAT }));
    assert.equal(cli.exitCode, 2);
    assert.equal(cli.stdout, "");
    assert.equal(
      cli.stderr,
      "line 7: response time 2026-11-14T00:00:03.000Z is earlier than request time 2026-11-14T00:00:04.000Z\n",
    );
    assert.deepEqual(bytes(file), unchanged);

    const before = bytes(file);
    const written = recordOwnerDecision(file, decision({ time: at(4) }));
    assert.equal(written.time, at(4));
    assert.equal(requestOf(readAll(file)).time, at(4));
    assert.deepEqual(Buffer.concat([before, Buffer.from(`${JSON.stringify(written)}\n`, "utf8")]), bytes(file));
    assert.deepEqual(
      assertApproved(readAll(file), { requestId: REQUEST, gate: "publish", exactAction: EXACT }).time,
      at(4),
    );
  });
});

test("a duplicate response id, including a case variant, leaves the log unchanged", () => {
  withTemp((dir) => {
    const file = join(dir, "duplicate.jsonl");
    pending(file);
    throwsUnchanged(file, StoreError, new RegExp(`^line 7: duplicate responseId ${uid(1)}$`), () => {
      recordOwnerDecision(file, decision({ responseId: uid(1) }));
    });
    const upper = uid(1).toUpperCase();
    throwsUnchanged(file, StoreError, new RegExp(`^line 7: duplicate responseId ${upper}$`), () => {
      recordOwnerDecision(file, decision({ responseId: upper }));
    });
    assert.equal(readAll(file).some((record) => record.recordType === "approval_response"), false);
  });
});

test("an identical repeat and a conflicting second response leave the first response unchanged", () => {
  withTemp((dir) => {
    const file = join(dir, "repeat.jsonl");
    pending(file);
    const first = recordOwnerDecision(file, decision({ note: NOTE }));
    const stored = bytes(file);
    throwsUnchanged(
      file,
      StoreError,
      new RegExp(`^line 8: requestId ${REQUEST} already has a response$`),
      () => {
        recordOwnerDecision(file, decision({ responseId: RESPONSE_REPEAT, note: NOTE }));
      },
    );
    throwsUnchanged(
      file,
      StoreError,
      new RegExp(`^line 8: requestId ${REQUEST} already has a response$`),
      () => {
        recordOwnerDecision(file, decision({ responseId: RESPONSE_CONFLICT, decision: "rejected" }));
      },
    );
    assert.deepEqual(bytes(file), stored);
    assert.deepEqual(responseOf(readAll(file)), first);

    const cli = runCli(
      decideArgs(file, { "--response-id": RESPONSE_REPEAT, "--decision": "rejected", "--note": "no" }),
    );
    assert.equal(cli.exitCode, 2);
    assert.equal(cli.stdout, "");
    assert.equal(cli.stderr, `line 8: requestId ${REQUEST} already has a response\n`);
    assert.deepEqual(bytes(file), stored);
    assert.deepEqual(responseOf(readAll(file)), first);
  });
});

test("a case-variant request id matches and the caller spelling is stored", () => {
  withTemp((dir) => {
    const file = join(dir, "case.jsonl");
    pending(file);
    const spelled = REQUEST.toUpperCase();
    assert.notEqual(spelled, REQUEST);
    const before = bytes(file);
    const written = recordOwnerDecision(file, decision({ requestId: spelled }));
    assert.equal(written.requestId, spelled);
    const records = readAll(file);
    assert.equal(requestOf(records).requestId, REQUEST);
    assert.equal(requestOf(records).gate, "publish");
    assert.equal(requestOf(records).exactAction, EXACT);
    assert.equal(requestOf(records).status, "pending");
    assert.equal(responseOf(records).requestId, spelled);
    assert.deepEqual(Buffer.concat([before, Buffer.from(`${JSON.stringify(written)}\n`, "utf8")]), bytes(file));
    assert.equal(assertApproved(records, { requestId: spelled, gate: "publish", exactAction: EXACT }).responseId, RESPONSE);
    assert.equal(assertApproved(records, { requestId: REQUEST, gate: "publish", exactAction: EXACT }).requestId, spelled);
  });
});

test("the response stores no gate, exactAction, task id, or event id", () => {
  withTemp((dir) => {
    const file = join(dir, "shape.jsonl");
    pending(file);
    const requestBefore = requestOf(readAll(file));
    const written = recordOwnerDecision(file, {
      ...decision(),
      eventId: uid(30),
      taskId: TASK,
      gate: "spend",
      exactAction: "spend a different action",
      status: "done",
      description: "not stored",
      reason: "not stored",
    } as OwnerDecisionInput);
    const keys = Object.keys(written);
    assert.deepEqual(keys, ["recordType", "responseId", "time", "requestId", "decision", "decidedBy"]);
    for (const key of ["eventId", "taskId", "gate", "exactAction", "status", "description", "reason", "note"]) {
      assert.equal(Object.hasOwn(written, key), false);
    }
    const parsed: unknown = JSON.parse(bytes(file).toString("utf8").trim().split("\n").at(-1) ?? "");
    assert.deepEqual(Object.keys(parsed as object), keys);
    const requestAfter = requestOf(readAll(file));
    assert.deepEqual(requestAfter, requestBefore);
    assert.equal(requestAfter.status, "pending");
    assert.equal(requestAfter.gate, "publish");
    assert.equal(requestAfter.exactAction, EXACT);
  });
});

test("recording a response does not project or run an effect, and assertApproved reads the response", () => {
  withTemp((dir) => {
    const file = join(dir, "permission.jsonl");
    pending(file);
    const written = recordOwnerDecision(file, decision());
    const granted = readAll(file);
    assert.equal(ofType(granted, "approved").length, 0);
    assert.equal(ofType(granted, "result_returned").length, 0);
    assert.deepEqual(assertApproved(granted, { requestId: REQUEST, gate: "publish", exactAction: EXACT }), written);
    assert.throws(
      () => assertApproved(granted, { requestId: REQUEST, gate: "spend", exactAction: EXACT }),
      (error: unknown) => {
        assert.ok(error instanceof ApprovalError);
        assert.match(error.message, /not spend/);
        return true;
      },
    );
    assert.throws(
      () => assertApproved(granted, { requestId: REQUEST, gate: "publish", exactAction: `${EXACT} again` }),
      (error: unknown) => {
        assert.ok(error instanceof ApprovalError);
        assert.match(error.message, /different exactAction/);
        return true;
      },
    );

    const silent = join(dir, "silent.jsonl");
    pending(silent);
    assert.throws(
      () => assertApproved(readAll(silent), { requestId: REQUEST, gate: "publish", exactAction: EXACT }),
      (error: unknown) => {
        assert.ok(error instanceof ApprovalError);
        assert.match(error.message, /no approval_response yet/);
        return true;
      },
    );

    const refused = join(dir, "refused.jsonl");
    pending(refused);
    recordOwnerDecision(refused, decision({ decision: "rejected", responseId: RESPONSE_REPEAT }));
    assert.throws(
      () => assertApproved(readAll(refused), { requestId: REQUEST, gate: "publish", exactAction: EXACT }),
      (error: unknown) => {
        assert.ok(error instanceof ApprovalError);
        assert.match(error.message, /was rejected, not approved/);
        return true;
      },
    );
    assert.equal(ofType(readAll(refused), "rejected").length, 0);
    assert.equal(ofType(readAll(refused), "result_returned").length, 0);

    projectDecision(file, {
      requestId: REQUEST,
      gate: "publish",
      exactAction: EXACT,
      eventId: uid(40),
      time: at(7),
      taskId: TASK,
      floor: headquarters,
      agent: chief_orchestrator,
      description: "Project the owner decision.",
    });
    const projected = readAll(file);
    assert.equal(ofType(projected, "approved").length, 1);
    assert.equal(ofType(projected, "approved")[0]?.status, "done");
    assert.deepEqual(assertApproved(projected, { requestId: REQUEST, gate: "publish", exactAction: EXACT }), written);
    assert.equal(responseOf(projected).responseId, written.responseId);

    const valid = fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url));
    const fixtureBefore = readFileSync(valid);
    const replayed = runCli(["replay", "--file", valid]);
    assert.equal(replayed.exitCode, 0);
    assert.equal(replayed.stderr, "records 5\n");
    assert.equal(replayed.stdout.split("\n").filter((line) => line.length > 0).length, 5);
    const bare = runCli(["--file", valid]);
    assert.equal(bare.exitCode, 0);
    assert.equal(bare.stderr, "records 5\n");
    assert.equal(bare.stdout, replayed.stdout);
    assert.deepEqual(readFileSync(valid), fixtureBefore);
    assert.equal(runCli(["replay", "decide"]).exitCode, 1);
    assert.equal(runCli(["replay", "decide"]).stderr, "unexpected argument decide\n");

    const flagFile = join(dir, "flags.jsonl");
    pending(flagFile);
    const flagBytes = bytes(flagFile);
    assert.equal(runCli(["decide"]).stderr, "missing --file\n");
    assert.equal(runCli(["decide", "--file"]).stderr, "missing --file\n");
    assert.equal(runCli(["decide", "--file", flagFile]).stderr, "missing --response-id\n");
    assert.equal(runCli(["decide", "--file", flagFile, "--response-id", RESPONSE]).stderr, "missing --time\n");
    assert.equal(
      runCli(["decide", "--file", flagFile, "--response-id", RESPONSE, "--time", at(6)]).stderr,
      "missing --request-id\n",
    );
    assert.equal(
      runCli(["decide", "--file", flagFile, "--response-id", RESPONSE, "--time", at(6), "--request-id", REQUEST])
        .stderr,
      "missing --decision\n",
    );
    assert.equal(runCli(["decide", "--decided-by", "owner"]).stderr, "unexpected argument --decided-by\n");
    assert.equal(runCli(["decide", "now"]).stderr, "unexpected argument now\n");
    assert.equal(
      runCli(["decide", "--file", flagFile, "--file", flagFile]).stderr,
      "unexpected argument --file\n",
    );
    for (const result of [
      runCli(["decide"]),
      runCli(["decide", "--file", flagFile]),
      runCli(["decide", "--decided-by", "owner"]),
    ]) {
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
    }
    assert.deepEqual(bytes(flagFile), flagBytes);
  });
});

test("the owner-decision source is the only production approval_response writer", () => {
  const srcDir = fileURLToPath(new URL("../src/", import.meta.url));
  const constructors: string[] = [];
  const writers: string[] = [];
  const importers: string[] = [];
  for (const name of readdirSync(srcDir)) {
    if (!name.endsWith(".ts")) {
      continue;
    }
    const source = readFileSync(join(srcDir, name), "utf8");
    const constructs = /recordType:\s*"approval_response"/.test(source);
    const appends = /\bappend\(/.test(source);
    if (constructs) {
      constructors.push(name);
    }
    if (constructs && appends) {
      writers.push(name);
    }
    if (source.includes('from "./decisions.ts"') || source.includes("from './decisions.ts'")) {
      importers.push(name);
    }
  }
  assert.deepEqual(constructors.sort(), ["decisions.ts", "types.ts", "validate.ts"]);
  assert.deepEqual(writers, ["decisions.ts"]);
  assert.deepEqual([...importers].sort(), ["cli.ts", "office-server.ts"]);

  const decisions = readFileSync(join(srcDir, "decisions.ts"), "utf8");
  const imports = [...decisions.matchAll(/from "([^"]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(imports, ["./store.ts", "./types.ts", "./validate.ts"]);
  assert.equal((decisions.match(/\bvalidateRecord\(/g) ?? []).length, 1);
  assert.equal((decisions.match(/\bappend\(/g) ?? []).length, 1);
  assert.match(decisions, /decidedBy: "owner"/);
  assert.doesNotMatch(decisions, /decidedBy\?:/);
  assert.doesNotMatch(
    decisions,
    /eventId|taskId|\bgate\b|exactAction|\bstatus\b|description|\breason\b|node:net|node:http|node:https|node:fs|from "\.\/orchestrator\.ts"|from "\.\/manager\.ts"|from "\.\/adapter\.ts"|from "\.\/approvals\.ts"|projectDecision|runDryRun|requestApproval|failStep|fetch\s*\(|higgsfield|katana|claude|content\/|\.env/,
  );

  const cli = readFileSync(join(srcDir, "cli.ts"), "utf8");
  assert.match(cli, /recordOwnerDecision\(/);
  assert.doesNotMatch(cli, /recordType:\s*"approval_response"|\brunDryRun\b|\bprojectDecision\b|\brequestApproval\b|\bfetch\s*\(/);
  for (const name of ["orchestrator.ts", "manager.ts", "adapter.ts"]) {
    const source = readFileSync(join(srcDir, name), "utf8");
    assert.equal(source.includes("decisions.ts"), false);
    assert.equal(source.includes("recordOwnerDecision"), false);
    assert.equal(/recordType:\s*"approval_response"/.test(source), false);
  }
});
