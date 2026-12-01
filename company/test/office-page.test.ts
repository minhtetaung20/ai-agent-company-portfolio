import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCli } from "../src/cli.ts";
import { officeConfirmationPage, officeGoalConfirmationPage, officeLoadingPage, officeMessagePage, officePage } from "../src/office-page.ts";
import { replay } from "../src/replay.ts";
import { officeSnapshot } from "../src/snapshot.ts";
import { StoreError } from "../src/store.ts";
import type { ApprovalGate, ApprovalRequest, ApprovalResponse, LogRecord, TaskEvent, TaskEventType, TaskStatus } from "../src/types.ts";

const PUBLISH = "Publish A & B <now>";

function at(second: number): string {
  return new Date(Date.UTC(2026, 10, 14, 0, 0, second)).toISOString();
}

function eventId(n: number): string {
  return `11111111-1111-4111-8abc-${n.toString(16).padStart(12, "0")}`;
}

function requestId(n: number): string {
  return `22222222-2222-4222-8abc-${n.toString(16).padStart(12, "0")}`;
}

function responseId(n: number): string {
  return `33333333-3333-4333-8abc-${n.toString(16).padStart(12, "0")}`;
}

function event(input: {
  eventId: string;
  time: string;
  taskId: string;
  floor: string;
  agent: string;
  eventType: TaskEventType;
  status: TaskStatus;
  gate?: ApprovalGate;
  approvalRequestId?: string;
}): TaskEvent {
  const linked = input.gate !== undefined;
  const record: TaskEvent = {
    recordType: "task_event",
    eventId: input.eventId,
    time: input.time,
    taskId: input.taskId,
    floor: input.floor,
    agent: input.agent,
    eventType: input.eventType,
    status: input.status,
    description: "Stored description that the page must not show.",
    approvalRequired: linked,
  };
  if (linked && input.approvalRequestId !== undefined) {
    record.gate = input.gate;
    record.approvalRequestId = input.approvalRequestId;
  }
  return record;
}

function request(
  taskId: string,
  id: string,
  time: string,
  exactAction: string,
  gate: ApprovalGate = "publish",
): ApprovalRequest {
  return {
    recordType: "approval_request",
    requestId: id,
    time,
    taskId,
    gate,
    requestedBy: "chief_orchestrator",
    what: "Perform the exact action.",
    why: "The owner must approve it.",
    cost: null,
    affected: "The named record.",
    undoPlan: "Leave the log as the only record.",
    exactAction,
    status: "pending",
  };
}

function response(
  id: string,
  asked: string,
  time: string,
  decision: "approved" | "rejected",
): ApprovalResponse {
  return {
    recordType: "approval_response",
    responseId: id,
    time,
    requestId: asked,
    decision,
    decidedBy: "owner",
  };
}

function articles(html: string): string[] {
  return html.split("<article>").slice(1).map((part) => part.split("</article>")[0] ?? "");
}

test("the valid fixture shows the last event and no pending request", () => {
  const valid = fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url));
  const records = replay(valid);
  const html = officePage(records);
  const rows = articles(html);
  assert.equal(rows.length, 1);
  assert.match(rows[0] ?? "", /<h2>task-1<\/h2>/);
  assert.match(rows[0] ?? "", /<dt>floor<\/dt><dd>content_studio<\/dd>/);
  assert.match(rows[0] ?? "", /<dt>agent<\/dt><dd>chief_orchestrator<\/dd>/);
  assert.match(rows[0] ?? "", /<dt>eventType<\/dt><dd>approved<\/dd>/);
  assert.match(rows[0] ?? "", /<dt>status<\/dt><dd>done<\/dd>/);
  assert.equal((rows[0] ?? "").includes("pendingRequest"), false);
  assert.equal(html.includes("grantedResponse"), false);
  assert.equal(html.includes("Task received."), false);
  assert.equal(html.includes("11111111-1111-4111-8111-111111111113"), false);
  assert.match(html, /name="viewport" content="width=device-width, initial-scale=1"/);
  assert.match(html, /font: 16px\/1\.45/);
  assert.match(html, /@media \(min-width: 40rem\)/);
  assert.equal(html.includes("<form"), false);
  assert.equal(html.includes("<button"), false);
});

test("an empty log and a response-only log show no tasks", () => {
  const empty = officePage([]);
  assert.equal(articles(empty).length, 0);
  assert.match(empty, /<p id="empty">No tasks\.<\/p>/);
  const answered = response(responseId(1), requestId(1), at(1), "approved");
  const onlyResponse = officePage([answered]);
  assert.equal(articles(onlyResponse).length, 0);
  assert.match(onlyResponse, /<p id="empty">No tasks\.<\/p>/);
  assert.equal(onlyResponse.includes("grantedResponse"), false);
});

test("a request without a task event omits location and shows the stored request", () => {
  const asked = request("request-only", requestId(1), at(0), PUBLISH);
  const html = officePage([asked]);
  const rows = articles(html);
  const view = officeSnapshot([asked]);
  assert.equal(rows.length, 1);
  const [fields = "", pending = ""] = (rows[0] ?? "").split("<h3>pendingRequest</h3>");
  assert.match(fields, /<h2>request-only<\/h2>/);
  assert.equal(fields.includes("<dt>floor</dt>"), false);
  assert.equal(fields.includes("<dt>agent</dt>"), false);
  assert.equal(fields.includes("<dt>eventType</dt>"), false);
  assert.equal(fields.includes("<dt>status</dt>"), false);
  assert.match(pending, /<dt>status<\/dt><dd>pending<\/dd>/);
  assert.match(rows[0] ?? "", /<dt>exactAction<\/dt><dd>Publish A &amp; B &lt;now&gt;<\/dd>/);
  assert.match(rows[0] ?? "", /<dt>requestId<\/dt><dd>22222222-2222-4222-8abc-000000000001<\/dd>/);
  assert.equal(html.includes(PUBLISH), false);
  assert.equal(html.includes("<script"), false);
  assert.equal(view[0]?.pendingRequest, asked);
});

test("floor spelling and row order follow the snapshot", () => {
  const records: LogRecord[] = [
    event({
      eventId: eventId(1),
      time: at(5),
      taskId: "task-1",
      floor: "content_studio",
      agent: "pilot_research",
      eventType: "task_received",
      status: "open",
    }),
    event({
      eventId: eventId(2),
      time: at(0),
      taskId: "Task-1",
      floor: "Content_Studio",
      agent: "Pilot_Research",
      eventType: "started",
      status: "open",
    }),
    event({
      eventId: eventId(3),
      time: at(1),
      taskId: "beta",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "handoff",
      status: "open",
    }),
  ];
  const html = officePage(records);
  const rows = articles(html);
  assert.deepEqual(
    officeSnapshot(records).map((row) => row.taskId),
    ["task-1", "Task-1", "beta"],
  );
  assert.deepEqual(
    rows.map((row) => row.match(/<h2>(.*?)<\/h2>/)?.[1]),
    ["task-1", "Task-1", "beta"],
  );
  assert.match(rows[1] ?? "", /<dt>floor<\/dt><dd>Content_Studio<\/dd>/);
  assert.match(rows[1] ?? "", /<dt>agent<\/dt><dd>Pilot_Research<\/dd>/);
  assert.match(rows[2] ?? "", /<dt>eventType<\/dt><dd>handoff<\/dd>/);
  assert.match(rows[2] ?? "", /<dt>status<\/dt><dd>open<\/dd>/);
  assert.equal(html.includes("handed_off"), false);
  assert.equal(html.includes("Stored description"), false);
});

test("an approved response clears the pending request and adds no grant", () => {
  const asked = request("goal", requestId(1), at(2), PUBLISH);
  const waiting = event({
    eventId: eventId(1),
    time: at(1),
    taskId: "goal",
    floor: "content_studio",
    agent: "pilot_research",
    eventType: "waiting_for_approval",
    status: "waiting",
    gate: "publish",
    approvalRequestId: asked.requestId,
  });
  const before = officePage([waiting, asked]);
  const after = officePage([
    waiting,
    asked,
    response(responseId(1), asked.requestId, at(3), "approved"),
  ]);
  assert.match(before, /<h3>pendingRequest<\/h3>/);
  assert.match(after, /<dt>eventType<\/dt><dd>waiting_for_approval<\/dd>/);
  assert.match(after, /<dt>status<\/dt><dd>waiting<\/dd>/);
  assert.match(after, /<dt>floor<\/dt><dd>content_studio<\/dd>/);
  assert.equal(after.includes("pendingRequest"), false);
  assert.equal(after.includes("grantedResponse"), false);
  assert.equal(after.includes(PUBLISH), false);
});

test("a rejected response is not pending and a rejected event shows failed", () => {
  const asked = request("goal", requestId(1), at(1), "publish the private review copy");
  const waiting = event({
    eventId: eventId(1),
    time: at(0),
    taskId: "goal",
    floor: "content_studio",
    agent: "pilot_research",
    eventType: "waiting_for_approval",
    status: "waiting",
    gate: "publish",
    approvalRequestId: asked.requestId,
  });
  const silent = officePage([
    waiting,
    asked,
    response(responseId(1), asked.requestId, at(2), "rejected"),
  ]);
  assert.match(silent, /<dt>status<\/dt><dd>waiting<\/dd>/);
  assert.equal(silent.includes("pendingRequest"), false);
  const projected = officePage([
    waiting,
    asked,
    response(responseId(1), asked.requestId, at(2), "rejected"),
    event({
      eventId: eventId(2),
      time: at(3),
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "rejected",
      status: "failed",
      gate: "publish",
      approvalRequestId: asked.requestId,
    }),
  ]);
  assert.match(projected, /<dt>eventType<\/dt><dd>rejected<\/dd>/);
  assert.match(projected, /<dt>status<\/dt><dd>failed<\/dd>/);
  assert.match(projected, /<dt>floor<\/dt><dd>headquarters<\/dd>/);
  assert.equal(projected.includes("pendingRequest"), false);
  assert.equal(projected.includes("grantedResponse"), false);
});

test("a later event replaces the visible floor and a decimal cost stays exact", () => {
  const asked = request("goal", requestId(4), at(2), "spend 1.50 JPY");
  asked.gate = "spend";
  asked.cost = { amount: "1.50", currency: "JPY" };
  const records: LogRecord[] = [
    event({
      eventId: eventId(1),
      time: at(9),
      taskId: "goal",
      floor: "content_studio",
      agent: "content_studio_manager",
      eventType: "assigned",
      status: "open",
    }),
    asked,
    event({
      eventId: eventId(2),
      time: at(1),
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "waiting_for_approval",
      status: "waiting",
      gate: "spend",
      approvalRequestId: asked.requestId,
    }),
  ];
  const html = officePage(records);
  assert.match(html, /<dt>floor<\/dt><dd>headquarters<\/dd>/);
  assert.equal(html.includes(">content_studio<"), false);
  assert.match(html, /<dt>eventType<\/dt><dd>waiting_for_approval<\/dd>/);
  assert.match(html, /<span class="amount">1\.50<\/span><span class="currency">JPY<\/span>/);
  assert.equal(html.includes("1.5<"), false);
  const before = structuredClone(records);
  officePage(records);
  assert.deepEqual(records, before);
});

test("the page does not write and replay stays unchanged", () => {
  const valid = fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url));
  const corrupt = fileURLToPath(new URL("./fixtures/corrupt.jsonl", import.meta.url));
  const validBefore = readFileSync(valid);
  const corruptBefore = readFileSync(corrupt);
  officePage(replay(valid));
  const replayed = runCli(["replay", "--file", valid]);
  const bare = runCli(["--file", valid]);
  assert.equal(replayed.exitCode, 0);
  assert.equal(replayed.stderr, "records 5\n");
  assert.equal(replayed.stdout.split("\n").filter((line) => line.length > 0).length, 5);
  assert.equal(bare.exitCode, 0);
  assert.equal(bare.stdout, replayed.stdout);
  const failed = runCli(["replay", "--file", corrupt]);
  assert.equal(failed.exitCode, 2);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /^line 2: malformed JSON\n$/);
  assert.throws(
    () => replay(corrupt),
    (error: unknown) => error instanceof StoreError && /line 2: malformed JSON/.test(error.message),
  );
  assert.deepEqual(readFileSync(valid), validBefore);
  assert.deepEqual(readFileSync(corrupt), corruptBefore);
});

test("the office page source only reads the snapshot", () => {
  const source = readFileSync(fileURLToPath(new URL("../src/office-page.ts", import.meta.url)), "utf8");
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(imports, [
    "./channel-name.ts",
    "./content-office.ts",
    "./desk.ts",
    "./ledger.ts",
    "./snapshot.ts",
    "./types.ts",
  ]);
  assert.equal((source.match(/\bofficeSnapshot\(/g) ?? []).length, 1);
  assert.doesNotMatch(source, /grantedResponse|assertApproved|recordOwnerDecision|projectDecision|runDryRun|requestApproval|finishTextRun|openTextRun|recordExternalSpend|recordEpisode/);
  assert.doesNotMatch(
    source,
    /gates\.ts|decisions\.ts|approvals\.ts|orchestrator\.ts|manager\.ts|adapter\.ts|store\.ts|replay\.ts|tasks\.ts|view\.ts|cli\.ts|node:fs|node:net|node:http|node:https|\breadAll\b|\bappend\b|\breplay\b|fetch\s*\(/,
  );
});

test("controls appear only beside a real pending request", () => {
  const asked = request("request-only", requestId(1), at(0), PUBLISH);
  const idle = event({
    eventId: eventId(1),
    time: at(1),
    taskId: "quiet-task",
    floor: "content_studio",
    agent: "chief_orchestrator",
    eventType: "started",
    status: "open",
  });
  const plain = officePage([asked, idle]);
  assert.equal(plain.includes("<form"), false);
  assert.equal(plain.includes("<button"), false);
  const token = `tok&"<id>'`;
  const html = officePage([asked, idle], {
    reviewTokens: [
      { requestId: asked.requestId, decision: "approved", csrfToken: token },
      { requestId: asked.requestId, decision: "rejected", csrfToken: "reject-token" },
      { requestId: requestId(9), decision: "approved", csrfToken: "other-task" },
    ],
  });
  const rows = articles(html);
  assert.match(rows[0] ?? "", /<button type="submit">Approve request-only<\/button>/);
  assert.match(rows[0] ?? "", /<button type="submit">Reject request-only<\/button>/);
  assert.match(rows[0] ?? "", /aria-label="Decision for request-only"/);
  assert.match(rows[0] ?? "", /value="tok&amp;&quot;&lt;id&gt;&#39;"/);
  assert.equal((rows[1] ?? "").includes("<button"), false);
  assert.equal(html.includes(token), false);
  assert.equal(html.includes("tabindex=\"-1\""), false);
  assert.match(html, /min-height: 44px/);
  assert.match(html, /width: 100%/);
  assert.match(html, /overflow-wrap: anywhere/);
});

test("the confirmation and message pages escape every displayed value", () => {
  const taskId = `task <id> & "co"`;
  const html = officeConfirmationPage({
    taskId,
    gate: "publish",
    exactAction: PUBLISH,
    decision: "rejected",
    requestId: requestId(1),
    csrfToken: `commit&"<token>"`,
    });
  assert.match(html, /Confirm Reject task &lt;id&gt; &amp; &quot;co&quot;/);
  assert.match(html, /<dd>Publish A &amp; B &lt;now&gt;<\/dd>/);
  assert.match(html, /<dd>Rejected<\/dd>/);
  assert.match(html, /value="commit&amp;&quot;&lt;token&gt;&quot;"/);
  assert.match(html, /<form method="get" action="\/"><button type="submit">Cancel and return to the office<\/button><\/form>/);
  assert.equal(html.includes(PUBLISH), false);
  assert.equal(html.includes(taskId), false);
  assert.equal(html.includes("<script"), false);
  assert.equal(html.includes("granted"), false);
  const message = officeMessagePage(`<script>alert("x")</script>`);
  assert.match(message, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.equal(message.includes("<script"), false);
});

test("desks keep snapshot order and task details do not add a decision", () => {
  const records: LogRecord[] = [
    event({
      eventId: eventId(1),
      time: at(0),
      taskId: "goal",
      floor: "headquarters",
      agent: "chief_orchestrator",
      eventType: "task_received",
      status: "open",
    }),
    event({
      eventId: eventId(2),
      time: at(1),
      taskId: "goal",
      floor: "content_studio",
      agent: "content_studio_manager",
      eventType: "assigned",
      status: "open",
    }),
    request("request-only", requestId(1), at(2), PUBLISH),
    event({
      eventId: eventId(3),
      time: at(3),
      taskId: "quiet-task",
      floor: "content_studio",
      agent: "pilot_research",
      eventType: "started",
      status: "open",
    }),
  ];
  const html = officePage(records);
  const rows = articles(html);
  assert.deepEqual(
    rows.map((row) => row.match(/<h2>(.*?)<\/h2>/)?.[1]),
    ["goal", "request-only", "quiet-task"],
  );
  assert.match(rows[0] ?? "", /class="person manager"/);
  assert.match(rows[0] ?? "", /<summary>Task details<\/summary><p>No pending approval\.<\/p>/);
  assert.equal((rows[0] ?? "").includes("pending-flag"), false);
  assert.match(rows[1] ?? "", /class="pending-flag">Pending approval</);
  assert.match(rows[1] ?? "", /<summary>Task details<\/summary><h3>pendingRequest<\/h3>/);
  assert.match(rows[2] ?? "", /class="person specialist"/);
  assert.equal(html.includes("<form"), false);
  assert.equal(html.includes("<button"), false);
  assert.equal(html.includes("Stored description"), false);
  assert.equal(html.includes("higgsfield"), false);
  assert.equal(html.includes(".mp4"), false);
  assert.match(html, /<p class="floor-label">content_studio<\/p>/);
  const loading = officeLoadingPage();
  assert.match(loading, /<p id="loading" role="status">Loading the office\.<\/p>/);
  assert.equal(loading.includes("<form"), false);
  assert.equal(loading.includes("<script"), false);
  const malformed = officeMessagePage("The office log is malformed.", "malformed");
  assert.match(malformed, /<p id="malformed" role="status">The office log is malformed\.<\/p>/);
});

test("a goal form is present only when the office supplies a token", () => {
  const plain = officePage([]);
  assert.equal(plain.includes('action="/goals"'), false);
  assert.match(plain, /id="empty"/);
  const html = officePage([], { reviewTokens: [], goalToken: { csrfToken: `tok&"<id>'` } });
  assert.match(html, /<section class="goal"><h2>New goal<\/h2>/);
  assert.match(html, /<form method="post" action="\/goals">/);
  assert.match(html, /<button type="submit">Record a goal<\/button>/);
  assert.match(html, /name="taskId"/);
  assert.match(html, /name="description"/);
  assert.match(html, /value="tok&amp;&quot;&lt;id&gt;&#39;"/);
  assert.match(html, /id="empty"/);
  assert.equal(articles(html).length, 0);
  const row = event({
    eventId: eventId(1),
    time: at(0),
    taskId: "quiet-task",
    floor: "content_studio",
    agent: "content_studio_manager",
    eventType: "assigned",
    status: "open",
  });
  const withRow = officePage([row], { reviewTokens: [], goalToken: { csrfToken: "goal-token" } });
  assert.equal((articles(withRow)[0] ?? "").includes("Record a goal"), false);
  assert.equal(withRow.includes("Stored description"), false);
  assert.match(withRow, /<button type="submit">Record a goal<\/button>/);
});

test("the goal confirmation shows the submitted text and no grant", () => {
  const html = officeGoalConfirmationPage({
    taskId: `id <a> & "z"`,
    description: `目標 <b> & "quote"`,
    csrfToken: "commit-token",
  });
  assert.match(html, /id &lt;a&gt; &amp; &quot;z&quot;/);
  assert.match(html, /目標 &lt;b&gt; &amp; &quot;quote&quot;/);
  assert.match(html, /<form method="post" action="\/goals">/);
  assert.match(html, /<button type="submit">Confirm goal<\/button>/);
  assert.match(html, /Cancel and return to the office/);
  assert.equal(html.includes("<script"), false);
  assert.equal(html.includes("<b>"), false);
  assert.equal(html.includes("granted"), false);
  assert.equal(html.includes('action="/decisions"'), false);
});
