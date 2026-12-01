import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import { CAPY_CHAPTERS_CHANNEL, CAPY_DOOR_STORY, CAPY_PILOT_STORY, CAPY_PILOT_TASK, capyEpisodeTask, prepareCapyPilot } from "../src/capy-pilot.ts";
import { channelRemainingCents, finishTextRun, openTextRun, recordEpisodeTarget, registerChannel, submitVideo, type ProductionClock } from "../src/content-office.ts";
import { DecisionError, recordOwnerDecision } from "../src/decisions.ts";
import { SECOND_APPROVAL } from "../src/desk.ts";
import { recordCharacterReference, recordCharacterVoice, recordExternalSpend, recordProviderConstraint } from "../src/ledger.ts";
import { officePage } from "../src/office-page.ts";
import { replay } from "../src/replay.ts";
import { officeSnapshot } from "../src/snapshot.ts";
import { append, readAll } from "../src/store.ts";
import { TEXT_AGENTS } from "../src/text-agent.ts";
import { BRIEF_HEADER, ROLE_OUTPUT_TOKENS, reservedMicros, runTextRoles, type TextRunApproval, quoteTextRun } from "../src/text-run.ts";
import type { ApprovalRequest, LogRecord } from "../src/types.ts";

const SECRET = "super-secret-value";
const MARKER = "DO_NOT_FORWARD_THIS";
const BRIEF_TEXT = "Chapter 1: as a boy, the capybara spends his days by the river near home.";

function clock(time: string, prefix: string): ProductionClock {
  let n = 0;
  return {
    time,
    id: () => {
      n += 1;
      return `${prefix}-${n.toString(16).padStart(12, "0")}`;
    },
  };
}

function withFile(run: (file: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "company-ledger-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  return Promise.resolve(run(file)).finally(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

test("a decided task hides approval buttons and rejects a second approval", async () => {
  await withFile(async (file) => {
    // An older-style log: the Chapter 1 task was opened with drafts and a pending mock image request.
    // The owner then saves Chapter 1 as the episode target on that same task.
    const setup = clock("2026-11-15T01:00:00.000Z", "15151515-1515-4515-8515");
    prepareCapyPilot(file, setup);
    submitVideo(file, { taskId: CAPY_PILOT_TASK, channelId: CAPY_CHAPTERS_CHANNEL.channelId, description: CAPY_PILOT_STORY, clock: setup });
    recordEpisodeTarget(file, {
      targetId: "1b1b1b1b-1b1b-4b1b-8b1b-000000000002",
      clock: clock("2026-11-15T01:30:00.000Z", "1c1c1c1c-1c1c-4c1c-8c1c"),
      channelId: CAPY_CHAPTERS_CHANNEL.channelId,
      taskId: CAPY_PILOT_TASK,
      episodeNumber: 1,
      episodeTitle: "The River Boy",
      brief: BRIEF_TEXT,
    });
    const opened = openTextRun(file, {
      taskId: CAPY_PILOT_TASK,
      clock: clock("2026-11-15T02:00:00.000Z", "16161616-1616-4616-8616"),
      env: {},
    });
    const decisionClock = clock("2026-11-15T02:00:01.000Z", "17171717-1717-4717-8717");
    recordOwnerDecision(file, {
      responseId: decisionClock.id(),
      time: decisionClock.time,
      requestId: opened.requestId,
      decision: "approved",
    });
    const status = await finishTextRun(file, {
      requestId: opened.requestId,
      clock: decisionClock,
      env: {},
    });
    assert.equal(status, "complete");
    const records = readAll(file);
    const row = officeSnapshot(records).find((item) => item.taskId === CAPY_PILOT_TASK);
    assert.equal(row?.eventType, "approved");
    assert.equal(row?.status, "done");
    assert.notEqual(row?.pendingRequest, undefined);
    const html = officePage(records, {
      reviewTokens: [
        { requestId: row?.pendingRequest?.requestId ?? "", decision: "approved", csrfToken: "approve" },
        { requestId: row?.pendingRequest?.requestId ?? "", decision: "rejected", csrfToken: "reject" },
      ],
    });
    const article = html.split("<article>").slice(1).find((part) => part.includes(`<h2>${CAPY_PILOT_TASK}</h2>`)) ?? "";
    assert.match(article, /class="state-flag">Approved</);
    assert.equal(article.includes("Pending approval"), false);
    assert.equal(article.includes(">Approve "), false);
    assert.equal(article.includes(">Reject "), false);
    assert.match(html, /<dt>state<\/dt><dd>Approved<\/dd>/);
    assert.match(html, /<dt>pending approval<\/dt><dd>no<\/dd>/);
    const stale = records.find((record): record is ApprovalRequest =>
      record.recordType === "approval_request" && record.requestId !== opened.requestId && responseMissing(records, record)
    );
    assert.ok(stale);
    const before = readFileSync(file);
    assert.throws(
      () => recordOwnerDecision(file, {
        responseId: "18181818-1818-4818-8818-000000000001",
        time: "2026-11-15T03:00:00.000Z",
        requestId: stale.requestId,
        decision: "approved",
      }),
      (error: unknown) => error instanceof DecisionError && error.message === SECOND_APPROVAL,
    );
    assert.deepEqual(readFileSync(file), before);
  });
});

test("a second approval of a completed task is rejected", async () => {
  await withFile((file) => {
    append(received("11111111-1111-4111-8111-0000000000c1"), file);
    append(request("22222222-2222-4222-8222-0000000000c1", "2026-11-15T00:00:01.000Z"), file);
    append(response("33333333-3333-4333-8333-0000000000c1", "22222222-2222-4222-8222-0000000000c1", "2026-11-15T00:00:02.000Z"), file);
    append(approved("11111111-1111-4111-8111-0000000000c2", "22222222-2222-4222-8222-0000000000c1", "2026-11-15T00:00:02.000Z"), file);
    append(completed("11111111-1111-4111-8111-0000000000c3", "2026-11-15T00:00:03.000Z"), file);
    append(request("22222222-2222-4222-8222-0000000000c4", "2026-11-15T00:00:04.000Z", "publish the completed task again"), file);
    const before = readFileSync(file);
    assert.throws(
      () => recordOwnerDecision(file, {
        responseId: "33333333-3333-4333-8333-0000000000c4",
        time: "2026-11-15T00:00:05.000Z",
        requestId: "22222222-2222-4222-8222-0000000000c4",
        decision: "approved",
      }),
      (error: unknown) => error instanceof DecisionError && error.message === SECOND_APPROVAL,
    );
    assert.deepEqual(readFileSync(file), before);
  });
});

test("a truncated role stops the run and is not passed forward", async () => {
  const prompts: string[] = [];
  let calls = 0;
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const chapter2 = capyEpisodeTask(2);
  const target = { targetId: "1b1b1b1b-1b1b-4b1b-8b1b-000000000001", episodeNumber: 2, episodeTitle: "Festival Lights", brief: BRIEF_TEXT };
  const quote = quoteTextRun({ env: live, taskId: chapter2, target });
  const transport = async (request: { body: string }) => {
    calls += 1;
    const body = JSON.parse(request.body) as { max_tokens?: unknown; messages?: { content?: string }[] };
    prompts.push(body.messages?.[0]?.content ?? "");
    assert.equal(body.max_tokens, ROLE_OUTPUT_TOKENS[TEXT_AGENTS[calls - 1]]);
    if (calls === 2) {
      return truncatedBody(MARKER);
    }
    return keptBody("Kept line.");
  };
  const result = await runTextRoles({
    quote,
    approval: approvalFor(quote),
    remainingMicros: 120_000n,
    usedRequestIds: [],
    apiKey: SECRET,
    transport,
  });
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "failed: truncated");
  assert.equal(calls, 2);
  assert.equal(result.produced.length, 1);
  assert.equal(result.produced[0]?.text, "Kept line.");
  // The truncated reply was billed: its reported usage (20 in, 600 out) is returned as a charge.
  assert.equal(result.billedMicros, reservedMicros(20, 600));
  assert.equal(result.overBudget, undefined);
  assert.equal(prompts.some((prompt) => prompt.includes(MARKER)), false);
  assert.ok(prompts.every((prompt) => prompt.includes(BRIEF_HEADER) && prompt.includes(BRIEF_TEXT)));
  assert.equal(result.produced.some((role) => role.text.includes(MARKER)), false);

  await withFile(async (file) => {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "19191919-1919-4919-8919"));
    recordEpisodeTarget(file, {
      ...target,
      clock: clock("2026-11-15T01:30:00.000Z", "1d1d1d1d-1d1d-4d1d-8d1d"),
      channelId: CAPY_CHAPTERS_CHANNEL.channelId,
      taskId: chapter2,
    });
    calls = 0;
    prompts.length = 0;
    const runClock = clock("2026-11-15T02:00:00.000Z", "1a1a1a1a-1a1a-4a1a-8a1a");
    const opened = openTextRun(file, { taskId: chapter2, clock: runClock, env: live });
    recordOwnerDecision(file, {
      responseId: runClock.id(),
      time: runClock.time,
      requestId: opened.requestId,
      decision: "approved",
    });
    const status = await finishTextRun(file, {
      requestId: opened.requestId,
      clock: runClock,
      env: live,
      transport,
    });
    assert.equal(status, "truncated");
    assert.equal(calls, 2);
    // One kept role (20 in, 8 out) plus the billed truncated reply (20 in, 600 out) = 6,160 micros,
    // recorded rounded up to whole cents.
    const charges = readAll(file).flatMap((record) => record.recordType === "artifact" && record.paid && record.currency === "USD" ? [record] : []);
    assert.deepEqual(charges.map((record) => record.amount), ["0.01"]);
    assert.match(charges[0]?.body ?? "", /billed reply that was not kept/);
    const log = readFileSync(file, "utf8");
    assert.match(log, /Kept line\./);
    assert.match(log, /failed: truncated/);
    assert.equal(log.includes(MARKER), false);
    assert.equal(log.includes(SECRET), false);
    assert.equal(prompts.some((prompt) => prompt.includes(MARKER)), false);
  });
});

test("manual spend counts toward the channel budget and references stay locked", async () => {
  await withFile((file) => {
    registerChannel(file, { ...CAPY_CHAPTERS_CHANNEL, time: "2026-11-15T00:00:00.000Z" });
    const before = channelRemainingCents(readAll(file), CAPY_CHAPTERS_CHANNEL.channelId);
    assert.equal(before, 400_000n);
    recordExternalSpend(file, {
      entryId: "22222222-2222-4222-8222-000000000101",
      time: "2026-11-15T00:00:01.000Z",
      channelId: CAPY_CHAPTERS_CHANNEL.channelId,
      provider: "example-image",
      credits: "12.5",
      jpyAmount: "100.00",
      spentOn: "2026-11-14",
      output: "character still",
      outcome: "success",
    });
    recordExternalSpend(file, {
      entryId: "22222222-2222-4222-8222-000000000102",
      time: "2026-11-15T00:00:02.000Z",
      channelId: CAPY_CHAPTERS_CHANNEL.channelId,
      provider: "example-voice",
      credits: "3",
      jpyAmount: "50.50",
      spentOn: "2026-11-14",
      output: "failed take",
      outcome: "failed",
    });
    assert.equal(channelRemainingCents(readAll(file), CAPY_CHAPTERS_CHANNEL.channelId), 400_000n - 15_050n);
    recordCharacterReference(file, {
      entryId: "22222222-2222-4222-8222-000000000103",
      time: "2026-11-15T00:00:03.000Z",
      channelId: CAPY_CHAPTERS_CHANNEL.channelId,
      name: "Capy",
      providerJobId: "job-100",
      model: "example-model",
    });
    const locked = readFileSync(file);
    assert.throws(() => recordCharacterReference(file, {
      entryId: "22222222-2222-4222-8222-000000000104",
      time: "2026-11-15T00:00:04.000Z",
      channelId: CAPY_CHAPTERS_CHANNEL.channelId,
      name: "capy",
      providerJobId: "job-101",
      model: "other-model",
    }));
    assert.deepEqual(readFileSync(file), locked);
    recordCharacterVoice(file, {
      entryId: "22222222-2222-4222-8222-000000000105",
      time: "2026-11-15T00:00:05.000Z",
      channelId: CAPY_CHAPTERS_CHANNEL.channelId,
      name: "Capy",
      voice: "warm synthetic English",
    });
    recordProviderConstraint(file, {
      entryId: "22222222-2222-4222-8222-000000000106",
      time: "2026-11-15T00:00:06.000Z",
      channelId: CAPY_CHAPTERS_CHANNEL.channelId,
      text: "No real names and no identifying places.",
    });
    const page = officePage(readAll(file));
    assert.match(page, /External spend example-image/);
    assert.match(page, /failed take/);
    assert.match(page, /Locked reference Capy job-100 example-model/);
    assert.match(page, /warm synthetic English/);
    assert.match(page, /No real names and no identifying places/);
    assert.match(page, /3849\.50/);
    assert.equal(page.includes(CAPY_DOOR_STORY) && page.includes("recordType"), false);
  });
});

test("an old capy-life record stays readable under the current channel name", () => {
  const file = fileURLToPath(new URL("./fixtures/capy-life-alias.jsonl", import.meta.url));
  const records = replay(file);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.recordType === "channel" ? records[0].channelId : "", "capy-life");
  assert.equal(records[0]?.recordType === "channel" ? records[0].name : "", "Capy\u2019s Life");
  const html = officePage(records);
  assert.match(html, /Capy Chapters/);
  assert.match(html, /capy-life/);
  assert.match(html, /Capy’s Life/);
  assert.match(html, /capy-chapters/);
  assert.match(html, /@capy_chapters/);
  assert.equal(readFileSync(file, "utf8").includes("capy-chapters"), false);
});

function responseMissing(records: readonly LogRecord[], request: ApprovalRequest): boolean {
  return !records.some((record) => record.recordType === "approval_response" && record.requestId === request.requestId);
}

function received(eventId: string): LogRecord {
  return {
    recordType: "task_event",
    eventId,
    time: "2026-11-15T00:00:00.000Z",
    taskId: "closed-task",
    floor: "headquarters",
    agent: "chief_orchestrator",
    eventType: "task_received",
    status: "open",
    description: "Received.",
    approvalRequired: false,
  };
}

function request(requestId: string, time: string, exactAction = "Publish the named cut."): LogRecord {
  return {
    recordType: "approval_request",
    requestId,
    time,
    taskId: "closed-task",
    gate: "publish",
    requestedBy: "chief_orchestrator",
    what: "Publish the named cut.",
    why: "The owner must approve it.",
    cost: null,
    affected: "The named record.",
    undoPlan: "Leave the log as the only record.",
    exactAction,
    status: "pending",
  };
}

function response(responseId: string, requestId: string, time: string): LogRecord {
  return {
    recordType: "approval_response",
    responseId,
    time,
    requestId,
    decision: "approved",
    decidedBy: "owner",
  };
}

function approved(eventId: string, requestId: string, time: string): LogRecord {
  return {
    recordType: "task_event",
    eventId,
    time,
    taskId: "closed-task",
    floor: "headquarters",
    agent: "chief_orchestrator",
    eventType: "approved",
    status: "done",
    description: "Approved.",
    approvalRequired: true,
    gate: "publish",
    approvalRequestId: requestId,
  };
}

function completed(eventId: string, time: string): LogRecord {
  return {
    recordType: "task_event",
    eventId,
    time,
    taskId: "closed-task",
    floor: "headquarters",
    agent: "chief_orchestrator",
    eventType: "completed",
    status: "done",
    description: "Completed.",
    approvalRequired: false,
  };
}

function approvalFor(quote: ReturnType<typeof quoteTextRun>): TextRunApproval {
  return {
    requestId: "quote-1",
    provider: quote.provider,
    model: quote.model,
    maxInputTokens: quote.maxInputTokens,
    maxOutputTokens: quote.maxOutputTokens,
    ceiling: quote.ceiling,
    charged: quote.charged,
    currency: quote.currency,
    packageId: quote.packageId,
    exactAction: quote.exactAction,
  };
}

function keptBody(text: string): { status: number; body: string } {
  return {
    status: 200,
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      stop_reason: "end_turn",
      content: [{ type: "text", text }],
      usage: { input_tokens: 20, output_tokens: 8 },
    }),
  };
}

function truncatedBody(text: string): { status: number; body: string } {
  return {
    status: 200,
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      stop_reason: "max_tokens",
      content: [{ type: "text", text }],
      usage: { input_tokens: 20, output_tokens: 600 },
    }),
  };
}
