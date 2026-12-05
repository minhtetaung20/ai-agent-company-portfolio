import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { prepareCapyPilot } from "../src/capy-pilot.ts";
import { runCli } from "../src/cli.ts";
import { currentTextQuote, recordEpisodeCeiling, recordEpisodeTarget } from "../src/content-office.ts";
import { outputBodies, reservedMicros } from "../src/text-run.ts";
import { recordOwnerDecision } from "../src/decisions.ts";
import { ApprovalError, assertApproved } from "../src/gates.ts";
import { GOAL_BODY_LIMIT, startOfficeServer, TOKEN_TTL_MS, type RunningOfficeServer } from "../src/office-server.ts";
import { replay } from "../src/replay.ts";
import { officeSnapshot } from "../src/snapshot.ts";
import { append, readAll } from "../src/store.ts";
import type { ApprovalRequest, ApprovalResponse, LogRecord, TaskEvent } from "../src/types.ts";

const REQUEST = "22222222-2222-4222-8abc-0000000000c1";
const SECOND = "22222222-2222-4222-8abc-0000000000c2";
const EVENT = "11111111-1111-4111-8abc-0000000000e1";
const SECOND_EVENT = "11111111-1111-4111-8abc-0000000000e2";
const EXACT = `Publish A & B <script>alert("x")</script>`;
const TASK = `task <id> & "co"`;

type PageResponse = {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
};

type PostOptions = {
  method?: string;
  path?: string;
  host?: string;
  contentType?: string | null;
  origin?: string | null;
  referer?: string;
};

function bytes(file: string): Buffer {
  return readFileSync(file);
}

function requestRecord(requestId: string, taskId: string, exactAction: string): ApprovalRequest {
  return {
    recordType: "approval_request",
    requestId,
    time: "2020-01-01T00:00:00.000Z",
    taskId,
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

function waitingEvent(eventId: string, taskId: string, requestId: string): TaskEvent {
  return {
    recordType: "task_event",
    eventId,
    time: "2020-01-01T00:00:01.000Z",
    taskId,
    floor: "content_studio",
    agent: "chief_orchestrator",
    eventType: "waiting_for_approval",
    status: "waiting",
    description: "Stored description that the page must not change.",
    approvalRequired: true,
    gate: "publish",
    approvalRequestId: requestId,
  };
}

function seed(file: string): void {
  append(requestRecord(REQUEST, TASK, EXACT), file);
  append(waitingEvent(EVENT, TASK, REQUEST), file);
}

async function withOffice(
  run: (ctx: { dir: string; file: string; server: RunningOfficeServer }) => Promise<void>,
  options: { seedFile?: (file: string) => void; now?: () => Date; env?: Readonly<Record<string, string | undefined>> } = {},
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "company-office-"));
  const file = join(dir, "office.jsonl");
  try {
    (options.seedFile ?? seed)(file);
    const server = await startOfficeServer({
      filePath: file,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.env === undefined ? {} : { env: options.env }),
    });
    try {
      await run({ dir, file, server });
    } finally {
      await server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function exchange(
  server: RunningOfficeServer,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<PageResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server.port,
        method,
        path,
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

function getPage(server: RunningOfficeServer, path = "/", host?: string): Promise<PageResponse> {
  return exchange(server, "GET", path, {
    host: host ?? `127.0.0.1:${server.port}`,
  });
}

function postPage(server: RunningOfficeServer, body: string, options: PostOptions = {}): Promise<PageResponse> {
  const headers: Record<string, string> = {
    host: options.host ?? `127.0.0.1:${server.port}`,
  };
  if (options.contentType !== null) {
    headers["content-type"] = options.contentType ?? "application/x-www-form-urlencoded";
  }
  if (options.origin !== null) {
    headers.origin = options.origin ?? server.origin;
  }
  if (options.referer !== undefined) {
    headers.referer = options.referer;
  }
  if (body.length > 0 || options.contentType === null) {
    headers["content-length"] = String(Buffer.byteLength(body));
  }
  return exchange(server, options.method ?? "POST", options.path ?? "/decisions", headers, body);
}

function assertSafeHeaders(headers: IncomingHttpHeaders): void {
  assert.equal(
    headers["content-security-policy"],
    "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; media-src 'self'; font-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
  );
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["referrer-policy"], "same-origin");
  assert.equal(headers["cache-control"], "no-store");
  for (const name of Object.keys(headers)) {
    assert.equal(name.toLowerCase().startsWith("access-control-"), false);
  }
}

function assertSceneScript(html: string): void {
  const tags = [...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/g)];
  assert.equal(tags.length, 2);
  assert.equal(tags[0]?.[0], `<script type="module" src="/office-scene.js"></script>`);
  assert.equal(tags[1]?.[0], `<script src="/status-badge.js" defer></script>`, "the status badge (D-081)");
}

function forms(html: string): Array<Map<string, string>> {
  return [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].map((match) => {
    const tag = match[1] ?? "";
    const fields = new Map<string, string>();
    fields.set("__method", /method="([^"]*)"/.exec(tag)?.[1] ?? "get");
    fields.set("__action", /action="([^"]*)"/.exec(tag)?.[1] ?? "");
    const inner = match[2] ?? "";
    for (const input of inner.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)">/g)) {
      fields.set(input[1] ?? "", input[2] ?? "");
    }
    fields.set("__button", /<button type="submit">([\s\S]*?)<\/button>/.exec(inner)?.[1] ?? "");
    return fields;
  });
}

function encode(fields: Map<string, string>): string {
  const params = new URLSearchParams();
  for (const name of ["requestId", "decision", "stage", "csrfToken"]) {
    params.set(name, fields.get(name) ?? "");
  }
  return params.toString();
}

function reviewForm(html: string, decision: "approved" | "rejected"): Map<string, string> {
  const found = forms(html).find((form) => form.get("stage") === "review" && form.get("decision") === decision);
  assert.ok(found);
  return found;
}

async function confirm(server: RunningOfficeServer, decision: "approved" | "rejected"): Promise<Map<string, string>> {
  const page = await getPage(server);
  assert.equal(page.status, 200);
  const reviewed = await postPage(server, encode(reviewForm(page.body, decision)));
  assert.equal(reviewed.status, 200);
  const commit = forms(reviewed.body).find((form) => form.get("stage") === "commit");
  assert.ok(commit);
  assert.equal(commit.get("__method"), "post");
  assert.equal(commit.get("decision"), decision);
  return commit;
}

function emptyLog(file: string): void {
  writeFileSync(file, "");
}

function goalBody(input: { taskId: string; description: string; stage: string; csrfToken: string }): string {
  const params = new URLSearchParams();
  params.set("taskId", input.taskId);
  params.set("description", input.description);
  params.set("stage", input.stage);
  params.set("csrfToken", input.csrfToken);
  return params.toString();
}

function goalToken(html: string, stage: "review" | "commit"): string {
  const form = forms(html).find((item) => item.get("__action") === "/goals" && item.get("stage") === stage);
  assert.ok(form);
  const token = form.get("csrfToken");
  assert.equal(typeof token, "string");
  assert.ok(token !== undefined && token.length > 0);
  return token;
}

function responses(records: readonly LogRecord[]): ApprovalResponse[] {
  return records.filter((record): record is ApprovalResponse => record.recordType === "approval_response");
}

test("the server binds only to loopback and a get does not write", async () => {
  await withOffice(async ({ file, server }) => {
    assert.equal(server.host, "127.0.0.1");
    assert.notEqual(server.port, 0);
    assert.equal(server.origin, `http://127.0.0.1:${server.port}`);
    const before = bytes(file);
    const page = await getPage(server);
    assert.equal(page.status, 200);
    assertSafeHeaders(page.headers);
    assert.match(page.body, /Approve task &lt;id&gt; &amp; &quot;co&quot;/);
    assert.match(page.body, /Reject task &lt;id&gt; &amp; &quot;co&quot;/);
    assert.match(page.body, /Publish A &amp; B &lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
    assert.equal(page.body.includes(EXACT), false);
    assert.equal(page.body.includes(TASK), false);
    assertSceneScript(page.body);
    assert.equal(page.body.includes("granted"), false);
    const queried = await getPage(server, "/?decision=%3Cscript%3Eapproved");
    assert.equal(queried.status, 200);
    assertSceneScript(queried.body);
    assert.equal(queried.body.includes("INJECT"), false);
    assert.deepEqual(bytes(file), before);
  });
});

test("approve appends one approval response and leaves the task event unchanged", async () => {
  await withOffice(async ({ file, server }) => {
    const before = bytes(file);
    const commit = await confirm(server, "approved");
    assert.deepEqual(bytes(file), before);
    const upper = encode(commit).replaceAll(REQUEST, REQUEST.toUpperCase());
    const posted = await postPage(server, upper);
    assert.equal(posted.status, 303);
    assert.equal(posted.headers.location, "/");
    assertSafeHeaders(posted.headers);
    assert.equal(posted.body.includes(file), false);
    assert.equal(posted.body.includes("Error"), false);
    const after = bytes(file);
    assert.equal(after.subarray(0, before.length).equals(before), true);
    const records = readAll(file);
    assert.equal(records.length, 3);
    const written = responses(records);
    assert.equal(written.length, 1);
    const response = written[0];
    assert.ok(response);
    assert.equal(response.decision, "approved");
    assert.equal(response.decidedBy, "owner");
    assert.equal(response.requestId, REQUEST);
    assert.equal(Object.hasOwn(response, "note"), false);
    assert.equal(response.time, new Date(response.time).toISOString());
    assert.match(response.responseId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(records.filter((record) => record.recordType === "task_event").length, 1);
    const row = officeSnapshot(records)[0];
    assert.equal(Object.hasOwn(row ?? {}, "pendingRequest"), false);
    assert.equal(row?.status, "waiting");
    assert.equal(row?.eventType, "waiting_for_approval");
    assert.equal(row?.floor, "content_studio");
    assert.equal(row?.agent, "chief_orchestrator");
    assert.deepEqual(assertApproved(records, { requestId: REQUEST, gate: "publish", exactAction: EXACT }), response);
    assert.deepEqual(replay(file), records);
    const refreshed = await getPage(server);
    assert.match(refreshed.body, /Decision recorded\./);
    assert.equal(refreshed.body.includes("pendingRequest"), false);
    assert.equal(refreshed.body.includes(">Approve "), false);
    assert.equal(refreshed.body.includes(">Reject "), false);
    assert.match(refreshed.body, /<button type="submit">Record a goal<\/button>/);
    assert.equal(refreshed.body.includes("granted"), false);
    assert.match(refreshed.body, /<dt>status<\/dt><dd>waiting<\/dd>/);
    assert.match(refreshed.body, /<dt>eventType<\/dt><dd>waiting_for_approval<\/dd>/);
  });
});

test("reject appends one rejected response and does not grant permission", async () => {
  await withOffice(async ({ file, server }) => {
    const before = bytes(file);
    const commit = await confirm(server, "rejected");
    assert.match(commit.get("__button") ?? "", /Confirm Reject/);
    assert.deepEqual(bytes(file), before);
    const posted = await postPage(server, encode(commit));
    assert.equal(posted.status, 303);
    const records = readAll(file);
    const written = responses(records);
    assert.equal(written.length, 1);
    assert.equal(written[0]?.decision, "rejected");
    assert.equal(written[0]?.requestId, REQUEST);
    assert.equal(records.filter((record) => record.recordType === "task_event").length, 1);
    const row = officeSnapshot(records)[0];
    assert.equal(Object.hasOwn(row ?? {}, "pendingRequest"), false);
    assert.equal(row?.eventType, "waiting_for_approval");
    assert.equal(row?.status, "waiting");
    assert.throws(
      () => assertApproved(records, { requestId: REQUEST, gate: "publish", exactAction: EXACT }),
      (error: unknown) => error instanceof ApprovalError && /was rejected, not approved/.test(error.message),
    );
    assert.deepEqual(replay(file), records);
    const page = await getPage(server);
    assert.equal(page.body.includes("granted"), false);
    assert.equal(page.body.includes("pendingRequest"), false);
  });
});

test("cancel and a repeated get leave the log unchanged", async () => {
  await withOffice(async ({ file, server }) => {
    const before = bytes(file);
    const page = await getPage(server);
    const reviewed = await postPage(server, encode(reviewForm(page.body, "approved")));
    const cancel = forms(reviewed.body).find((form) => form.get("__method") === "get");
    assert.equal(cancel?.get("__action"), "/");
    assert.match(cancel?.get("__button") ?? "", /Cancel and return to the office/);
    const returned = await getPage(server, cancel?.get("__action") ?? "/");
    assert.equal(returned.status, 200);
    assert.equal(returned.body.includes("<button"), true);
    assert.deepEqual(bytes(file), before);
  });
});

test("missing, invalid, expired, reused, and wrong-stage tokens write nothing", async () => {
  let current = Date.parse("2026-01-01T00:00:00.000Z");
  await withOffice(async ({ file, server }) => {
    const before = bytes(file);
    const page = await getPage(server);
    const form = reviewForm(page.body, "approved");
    const missing = await postPage(server, "requestId=" + REQUEST + "&decision=approved&stage=review&csrfToken=");
    assert.equal(missing.status, 400);
    const invalid = await postPage(server, encode(new Map([
      ["requestId", REQUEST],
      ["decision", "approved"],
      ["stage", "review"],
      ["csrfToken", "not-a-real-token"],
    ])));
    assert.equal(invalid.status, 403);
    const wrongStage = new Map(form);
    wrongStage.set("stage", "commit");
    const staged = await postPage(server, encode(wrongStage));
    assert.equal(staged.status, 403);
    current += TOKEN_TTL_MS + 1;
    const expired = await postPage(server, encode(form));
    assert.equal(expired.status, 403);
    assert.equal(expired.body.includes("earlier than"), false);
    assert.equal(expired.body.includes(file), false);
    assert.deepEqual(bytes(file), before);
  }, { now: () => new Date(current) });

  await withOffice(async ({ file, server }) => {
    const commit = await confirm(server, "approved");
    const first = await postPage(server, encode(commit));
    assert.equal(first.status, 303);
    const stored = bytes(file);
    const second = await postPage(server, encode(commit));
    assert.equal(second.status, 403);
    assert.deepEqual(bytes(file), stored);
    assert.equal(responses(readAll(file)).length, 1);
  });
});

test("bad origin, referer, host, content type, method, route, size, query, and fields write nothing", async () => {
  await withOffice(async ({ file, server }) => {
    const before = bytes(file);
    const page = await getPage(server);
    const body = encode(reviewForm(page.body, "approved"));
    const cases: Array<{ options: PostOptions; body?: string; status: number }> = [
      { options: { origin: "http://evil.example" }, status: 403 },
      { options: { origin: "http://evil.example", referer: server.origin }, status: 403 },
      { options: { origin: null, referer: `${server.origin}/` }, status: 403 },
      { options: { origin: null }, status: 403 },
      { options: { host: `localhost:${server.port}` }, status: 403 },
      { options: { host: "127.0.0.1" }, status: 403 },
      { options: { host: `127.0.0.1:${server.port},evil.example` }, status: 403 },
      { options: { contentType: "application/json" }, status: 400 },
      { options: { contentType: null }, status: 400 },
      { options: { method: "PUT" }, status: 405 },
      { options: { method: "GET", path: "/decisions" }, status: 405 },
      { options: { path: "/office" }, status: 404 },
      { options: { path: "/decisions?decision=approved" }, status: 400 },
    ];
    for (const item of cases) {
      const response = await postPage(server, item.body ?? body, item.options);
      assert.equal(response.status, item.status);
      assertSafeHeaders(response.headers);
      assert.equal(response.body.includes("<script"), false);
      assert.equal(response.body.includes(file), false);
    }
    const compatible = await postPage(server, body, {
      origin: null,
      referer: server.origin,
      contentType: "application/x-www-form-urlencoded; charset=UTF-8",
    });
    assert.equal(compatible.status, 200);
    assert.deepEqual(bytes(file), before);
    const oversized = await postPage(server, `${body}&${"a".repeat(4097)}`, { path: "/decisions" });
    assert.equal(oversized.status, 400);
    const malformed = [
      body.replace("decision=approved", "decision=maybe"),
      `${body}&decision=rejected`,
      `${body}&file=..%2Fsecret`,
      `${body}&path=C%3A%5Csecret`,
      `${body}&responseId=33333333-3333-4333-8abc-0000000000d1`,
      `${body}&time=2020-01-01T00%3A00%3A00.000Z`,
      `${body}&recordType=approval_response`,
      `${body}&decidedBy=intruder`,
      `${body}&gate=spend`,
      `${body}&exactAction=publish%20something%20else`,
      `${body}&event=%7B%22recordType%22%3A%22task_event%22%7D`,
      "requestId=%3Cscript%3E&decision=approved&stage=review&csrfToken=abc",
      "requestId=" + REQUEST + "&decision=%3Cscript%3E&stage=review&csrfToken=abc",
    ];
    for (const payload of malformed) {
      const response = await postPage(server, payload);
      assert.equal(response.status, 400);
      assert.equal(response.body.includes("<script>"), false);
      assert.equal(response.body.includes(file), false);
    }
    assert.deepEqual(bytes(file), before);
  });
});

test("unknown, stale, and already decided requests write nothing", async () => {
  await withOffice(async ({ file, server }) => {
    const before = bytes(file);
    const page = await getPage(server);
    const form = reviewForm(page.body, "approved");
    form.set("requestId", SECOND);
    const unknown = await postPage(server, encode(form));
    assert.equal(unknown.status, 403);
    assert.deepEqual(bytes(file), before);

    const commit = await confirm(server, "approved");
    recordOwnerDecision(file, {
      responseId: "33333333-3333-4333-8abc-0000000000d9",
      time: "2026-01-01T00:00:00.000Z",
      requestId: REQUEST,
      decision: "approved",
    });
    const stored = bytes(file);
    const stale = await postPage(server, encode(commit));
    assert.equal(stale.status, 409);
    assert.match(stale.body, /This request is no longer pending\./);
    assert.equal(stale.body.includes(file), false);
    assert.equal(stale.body.includes("earlier than"), false);
    assert.deepEqual(bytes(file), stored);
    assert.equal(responses(readAll(file)).length, 1);
  });
});

test("one pending decision does not answer another task", async () => {
  await withOffice(async ({ file, server }) => {
    const commit = await confirm(server, "rejected");
    assert.equal(commit.get("requestId"), REQUEST);
    const posted = await postPage(server, encode(commit));
    assert.equal(posted.status, 303);
    const records = readAll(file);
    assert.equal(responses(records).length, 1);
    const rows = officeSnapshot(records);
    assert.equal(rows[0]?.taskId, TASK);
    assert.equal(Object.hasOwn(rows[0] ?? {}, "pendingRequest"), false);
    assert.equal(rows[1]?.pendingRequest?.requestId, SECOND);
    assert.equal(rows[1]?.eventType, "waiting_for_approval");
  }, {
    seedFile: (file) => {
      append(requestRecord(REQUEST, TASK, EXACT), file);
      append(waitingEvent(EVENT, TASK, REQUEST), file);
      append(requestRecord(SECOND, "other-task", "Publish the other cut."), file);
      append(waitingEvent(SECOND_EVENT, "other-task", SECOND), file);
    },
  });
});

test("concurrent final posts append one response", async () => {
  await withOffice(async ({ file, server }) => {
    const first = await confirm(server, "approved");
    const second = await confirm(server, "approved");
    const [left, right] = await Promise.all([
      postPage(server, encode(first)),
      postPage(server, encode(second)),
    ]);
    const statuses = [left.status, right.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [303, 409]);
    assert.equal(responses(readAll(file)).length, 1);
    const same = await confirm(server, "rejected");
    const [again, duplicate] = await Promise.all([
      postPage(server, encode(same)),
      postPage(server, encode(same)),
    ]);
    const repeated = [again.status, duplicate.status].sort((a, b) => a - b);
    assert.deepEqual(repeated, [303, 403]);
    const records = readAll(file);
    assert.equal(responses(records).length, 2);
    assert.equal(responses(records).filter((item) => item.decision === "approved").length, 1);
    assert.equal(responses(records).filter((item) => item.decision === "rejected").length, 1);
  }, {
    seedFile: (file) => {
      append(requestRecord(REQUEST, TASK, EXACT), file);
      append(waitingEvent(EVENT, TASK, REQUEST), file);
      append(requestRecord(SECOND, "other-task", "Publish the other cut."), file);
      append(waitingEvent(SECOND_EVENT, "other-task", SECOND), file);
    },
  });
});

test("a clock-rejected decision exposes no internal error and writes nothing", async () => {
  await withOffice(async ({ dir, file, server }) => {
    const before = bytes(file);
    const commit = await confirm(server, "approved");
    const failed = await postPage(server, encode(commit));
    assert.equal(failed.status, 400);
    assert.match(failed.body, /The decision was not recorded\./);
    assert.equal(failed.body.includes("earlier than"), false);
    assert.equal(failed.body.includes("line "), false);
    assert.equal(failed.body.includes(dir), false);
    assert.equal(failed.body.includes(EXACT), false);
    assert.equal(failed.body.includes(".ts"), false);
    assert.deepEqual(bytes(file), before);
  }, { now: () => new Date("2019-01-01T00:00:00.000Z") });
});

test("a missing log is not created and fixture outcomes stay unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-office-"));
  try {
    const missing = join(dir, "absent", "no-log.jsonl");
    await assert.rejects(
      () => startOfficeServer({ filePath: missing }),
      (error: unknown) => error instanceof Error && error.message === "cannot read file" && !error.message.includes(dir),
    );
    assert.equal(existsSync(missing), false);
    assert.equal(existsSync(join(dir, "absent")), false);

    const valid = fileURLToPath(new URL("./fixtures/valid.jsonl", import.meta.url));
    const corrupt = fileURLToPath(new URL("./fixtures/corrupt.jsonl", import.meta.url));
    const validBefore = bytes(valid);
    const corruptBefore = bytes(corrupt);
    const copy = join(dir, "valid.jsonl");
    writeFileSync(copy, validBefore);
    const server = await startOfficeServer({ filePath: copy });
    try {
      const page = await getPage(server);
      assert.equal(page.status, 200);
      assert.equal(page.body.includes(">Approve "), false);
      assert.equal(page.body.includes(">Reject "), false);
      assert.match(page.body, /<form method="post" action="\/goals">/);
      assert.deepEqual(bytes(copy), validBefore);
    } finally {
      await server.close();
    }
    await assert.rejects(() => startOfficeServer({ filePath: corrupt }), /cannot read file/);
    const replayed = runCli(["replay", "--file", valid]);
    const failed = runCli(["replay", "--file", corrupt]);
    assert.equal(replayed.exitCode, 0);
    assert.equal(replayed.stderr, "records 5\n");
    assert.equal(failed.exitCode, 2);
    assert.match(failed.stderr, /^line 2: malformed JSON\n$/);
    assert.deepEqual(bytes(valid), validBefore);
    assert.deepEqual(bytes(corrupt), corruptBefore);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the existing decide command still appends one owner response", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-office-"));
  try {
    const file = join(dir, "decide.jsonl");
    seed(file);
    const result = runCli([
      "decide",
      "--file",
      file,
      "--response-id",
      "33333333-3333-4333-8abc-0000000000d1",
      "--time",
      "2026-01-01T00:00:00.000Z",
      "--request-id",
      REQUEST,
      "--decision",
      "approved",
    ]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    const records = readAll(file);
    assert.equal(responses(records).length, 1);
    assert.equal(responses(records)[0]?.decidedBy, "owner");
    assert.deepEqual(replay(file), records);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("opening shows loading, and a broken or missing log is not rewritten", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-office-"));
  let release = (): void => undefined;
  try {
    const file = join(dir, "office.jsonl");
    seed(file);
    const before = bytes(file);
    const opening = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hear: (page: Promise<PageResponse>) => void = () => undefined;
    const heard = new Promise<Promise<PageResponse>>((resolve) => {
      hear = resolve;
    });
    const started = startOfficeServer({
      filePath: file,
      opening,
      onListening: (server) => {
        hear(getPage(server));
      },
    });
    const page = await await heard;
    assert.equal(page.status, 200);
    assert.match(page.body, /id="loading"/);
    assert.match(page.body, /Loading the office\./);
    assert.equal(page.body.includes("<button"), false);
    assert.deepEqual(bytes(file), before);
    release();
    const server = await started;
    try {
      const office = await getPage(server);
      assert.match(office.body, /<article/);
      assert.deepEqual(bytes(file), before);
      writeFileSync(file, "{not-json}\n");
      const malformed = await getPage(server);
      assert.equal(malformed.status, 404);
      assert.match(malformed.body, /id="malformed"/);
      assert.match(malformed.body, /The office log is malformed\./);
      assert.equal(malformed.body.includes(dir), false);
      assert.equal(malformed.body.includes("line "), false);
      assert.equal(malformed.body.includes("<button"), false);
      assert.equal(readFileSync(file, "utf8"), "{not-json}\n");
      rmSync(file);
      const missing = await getPage(server);
      assert.equal(missing.status, 404);
      assert.match(missing.body, /id="missing"/);
      assert.match(missing.body, /The office log cannot be read\./);
      assert.equal(missing.body.includes(dir), false);
      assert.equal(existsSync(file), false);
    } finally {
      await server.close();
    }
  } finally {
    release();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an owner goal is received, assigned, and shown without an approval response", async () => {
  const taskId = `goal <id> & "co"`;
  const description = `目標 <b> & "quote" + note`;
  const fixed = Date.parse("2026-11-15T00:00:00.000Z");
  await withOffice(async ({ dir, file, server }) => {
    const page = await getPage(server);
    assert.equal(page.status, 200);
    assert.match(page.body, /<p id="empty">No tasks\.<\/p>/);
    assert.match(page.body, /<button type="submit">Record a goal<\/button>/);
    const reviewed = await postPage(server, goalBody({
      taskId,
      description,
      stage: "review",
      csrfToken: goalToken(page.body, "review"),
    }), {
      path: "/goals",
      contentType: "application/x-www-form-urlencoded; charset=UTF-8",
    });
    assert.equal(reviewed.status, 200);
    assert.match(reviewed.body, /goal &lt;id&gt; &amp; &quot;co&quot;/);
    assert.match(reviewed.body, /目標 &lt;b&gt; &amp; &quot;quote&quot; \+ note/);
    assert.match(reviewed.body, /<button type="submit">Confirm goal<\/button>/);
    assert.match(reviewed.body, /Cancel and return to the office/);
    assert.equal(reviewed.body.includes("<script"), false);
    assert.equal(reviewed.body.includes("<b>"), false);
    assert.equal(reviewed.body.includes("granted"), false);
    assert.equal(reviewed.body.includes('action="/decisions"'), false);
    assert.equal(reviewed.body.includes(dir), false);
    assert.equal(readFileSync(file, "utf8"), "");
    const commit = goalBody({
      taskId,
      description,
      stage: "commit",
      csrfToken: goalToken(reviewed.body, "commit"),
    });
    const posted = await postPage(server, commit, { path: "/goals" });
    assert.equal(posted.status, 303);
    assert.equal(posted.headers.location, "/");
    assertSafeHeaders(posted.headers);
    assert.match(posted.body, /Goal recorded\./);
    assert.equal(posted.body.includes(description), false);
    assert.equal(posted.body.includes(dir), false);
    const records = readAll(file);
    assert.equal(records.length, 2);
    assert.equal(records.every((record) => record.recordType === "task_event"), true);
    const [received, assigned] = records;
    assert.equal(received?.recordType, "task_event");
    assert.equal(assigned?.recordType, "task_event");
    if (received?.recordType !== "task_event" || assigned?.recordType !== "task_event") {
      assert.fail("goal records must be task events");
    }
    assert.equal(received.taskId, taskId);
    assert.equal(assigned.taskId, taskId);
    assert.equal(received.description, description);
    assert.equal(assigned.description, description);
    assert.equal(received.eventType, "task_received");
    assert.equal(received.floor, "headquarters");
    assert.equal(received.agent, "chief_orchestrator");
    assert.equal(received.status, "open");
    assert.equal(assigned.eventType, "assigned");
    assert.equal(assigned.floor, "content_studio");
    assert.equal(assigned.agent, "content_studio_manager");
    assert.equal(assigned.status, "open");
    assert.equal(received.time, "2026-11-15T00:00:00.000Z");
    assert.equal(assigned.time, received.time);
    assert.notEqual(received.eventId, assigned.eventId);
    assert.match(received.eventId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.match(assigned.eventId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(responses(records).length, 0);
    assert.equal(readFileSync(file, "utf8").includes("\r"), false);
    assert.deepEqual(replay(file), records);
    const office = await getPage(server);
    assert.match(office.body, /Goal recorded\./);
    assert.match(office.body, /<h2>goal &lt;id&gt; &amp; &quot;co&quot;<\/h2>/);
    assert.match(office.body, /<dt>floor<\/dt><dd>content_studio<\/dd>/);
    assert.match(office.body, /<dt>agent<\/dt><dd>content_studio_manager<\/dd>/);
    assert.match(office.body, /<dt>eventType<\/dt><dd>assigned<\/dd>/);
    assert.match(office.body, /<dt>status<\/dt><dd>open<\/dd>/);
    assert.match(office.body, /class="person manager"/);
    assert.equal(office.body.includes("目標"), false);
    assert.equal(office.body.includes("pendingRequest"), false);
    assert.equal(office.body.includes("<b>"), false);
    assert.equal(office.body.includes("granted"), false);
    const again = await getPage(server);
    assert.equal(again.body.includes("Goal recorded."), false);
    assert.equal(readAll(file).length, 2);
    const repeated = await postPage(server, commit, { path: "/goals" });
    assert.equal(repeated.status, 403);
    assert.match(repeated.body, /The goal was not recorded\./);
    assert.equal(readAll(file).length, 2);
  }, { seedFile: emptyLog, now: () => new Date(fixed) });
});

test("a goal leaves an existing pending decision unchanged", async () => {
  await withOffice(async ({ file, server }) => {
    const before = bytes(file);
    const page = await getPage(server);
    const reviewed = await postPage(server, goalBody({
      taskId: "fresh-goal",
      description: "A second task.",
      stage: "review",
      csrfToken: goalToken(page.body, "review"),
    }), { path: "/goals" });
    assert.equal(reviewed.status, 200);
    assert.deepEqual(bytes(file), before);
    const posted = await postPage(server, goalBody({
      taskId: "fresh-goal",
      description: "A second task.",
      stage: "commit",
      csrfToken: goalToken(reviewed.body, "commit"),
    }), { path: "/goals" });
    assert.equal(posted.status, 303);
    const after = bytes(file);
    assert.equal(after.subarray(0, before.length).equals(before), true);
    const records = readAll(file);
    assert.equal(records.length, 4);
    const rows = officeSnapshot(records);
    assert.equal(rows[0]?.taskId, TASK);
    assert.equal(rows[0]?.status, "waiting");
    assert.equal(rows[0]?.pendingRequest?.requestId, REQUEST);
    assert.equal(rows[1]?.taskId, "fresh-goal");
    assert.equal(rows[1]?.eventType, "assigned");
    assert.equal(rows[1]?.status, "open");
    const commit = await confirm(server, "approved");
    const decided = await postPage(server, encode(commit));
    assert.equal(decided.status, 303);
    const finalRecords = readAll(file);
    assert.equal(responses(finalRecords).length, 1);
    assert.equal(finalRecords.filter((record) => record.recordType === "task_event").length, 3);
    assert.equal(officeSnapshot(finalRecords)[1]?.taskId, "fresh-goal");
    assert.equal(officeSnapshot(finalRecords)[1]?.eventType, "assigned");
  });
});

test("a duplicate, cancelled, expired, or malformed goal writes nothing", async () => {
  let current = Date.parse("2026-11-15T00:00:00.000Z");
  await withOffice(async ({ dir, file, server }) => {
    const before = bytes(file);
    const page = await getPage(server);
    const token = goalToken(page.body, "review");
    const reviewed = await postPage(server, goalBody({
      taskId: TASK,
      description: "Already in the log.",
      stage: "review",
      csrfToken: token,
    }), { path: "/goals" });
    assert.equal(reviewed.status, 200);
    assert.deepEqual(bytes(file), before);
    const duplicate = await postPage(server, goalBody({
      taskId: TASK,
      description: "Already in the log.",
      stage: "commit",
      csrfToken: goalToken(reviewed.body, "commit"),
    }), { path: "/goals" });
    assert.equal(duplicate.status, 409);
    assert.match(duplicate.body, /This task was already received\./);
    assert.equal(duplicate.body.includes(dir), false);
    assert.deepEqual(bytes(file), before);
    const refresh = await getPage(server);
    assert.equal(refresh.body.includes("This task was already received."), false);

    const cancelled = await getPage(server);
    const holding = await postPage(server, goalBody({
      taskId: "brand-new",
      description: "Do not store this.",
      stage: "review",
      csrfToken: goalToken(cancelled.body, "review"),
    }), { path: "/goals" });
    const back = await getPage(server, "/");
    assert.equal(back.status, 200);
    assert.match(back.body, /Record a goal/);
    assert.deepEqual(bytes(file), before);

    const mismatched = goalBody({
      taskId: "brand-new",
      description: "Changed after confirmation.",
      stage: "commit",
      csrfToken: goalToken(holding.body, "commit"),
    });
    const mismatch = await postPage(server, mismatched, { path: "/goals" });
    assert.equal(mismatch.status, 403);
    assert.deepEqual(bytes(file), before);
    const original = await postPage(server, goalBody({
      taskId: "brand-new",
      description: "Do not store this.",
      stage: "commit",
      csrfToken: goalToken(holding.body, "commit"),
    }), { path: "/goals" });
    assert.equal(original.status, 303);
    const stored = bytes(file);
    assert.equal(readAll(file).length, 4);

    const cases = [
      { body: goalBody({ taskId: " ", description: "Blank id.", stage: "review", csrfToken: goalToken((await getPage(server)).body, "review") }), status: 400 },
      { body: `${goalBody({ taskId: "extra", description: "Extra field.", stage: "review", csrfToken: "abc" })}&gate=publish`, status: 400 },
      { body: goalBody({ taskId: "long", description: "a".repeat(281), stage: "review", csrfToken: "abc" }), status: 400 },
      { body: goalBody({ taskId: "route", description: "Wrong route.", stage: "review", csrfToken: "abc" }), status: 400, path: "/decisions" },
    ];
    for (const item of cases) {
      const response = await postPage(server, item.body, { path: item.path ?? "/goals" });
      assert.equal(response.status, item.status);
      assert.equal(response.body.includes("<script>"), false);
      assert.equal(response.body.includes(dir), false);
    }
    const goalOnDecision = await postPage(server, encode(reviewForm((await getPage(server)).body, "approved")), { path: "/goals" });
    assert.equal(goalOnDecision.status, 400);
    assert.match(goalOnDecision.body, /The goal was not recorded\./);
    const goalsGet = await getPage(server, "/goals");
    assert.equal(goalsGet.status, 405);
    const queried = await postPage(server, goalBody({
      taskId: "query",
      description: "Query.",
      stage: "review",
      csrfToken: "abc",
    }), { path: "/goals?taskId=query" });
    assert.equal(queried.status, 400);
    const evil = await postPage(server, goalBody({
      taskId: "evil",
      description: "Origin.",
      stage: "review",
      csrfToken: "abc",
    }), { path: "/goals", origin: "http://evil.example" });
    assert.equal(evil.status, 403);
    assert.deepEqual(bytes(file), stored);

    current += TOKEN_TTL_MS + 1;
    const expiredPage = await getPage(server);
    const expiredToken = goalToken(expiredPage.body, "review");
    current += TOKEN_TTL_MS + 1;
    const expired = await postPage(server, goalBody({
      taskId: "late",
      description: "Too late.",
      stage: "review",
      csrfToken: expiredToken,
    }), { path: "/goals" });
    assert.equal(expired.status, 403);
    assert.deepEqual(bytes(file), stored);

    const live = await getPage(server);
    const liveToken = goalToken(live.body, "review");
    const spare = goalToken((await getPage(server)).body, "review");
    writeFileSync(file, "{not-json}\n");
    const broken = await postPage(server, goalBody({
      taskId: "broken",
      description: "Broken log.",
      stage: "review",
      csrfToken: liveToken,
    }), { path: "/goals" });
    assert.equal(broken.status, 400);
    assert.match(broken.body, /The goal was not recorded\./);
    assert.equal(broken.body.includes("line "), false);
    assert.equal(broken.body.includes(dir), false);
    assert.equal(readFileSync(file, "utf8"), "{not-json}\n");
    rmSync(file);
    const missing = await postPage(server, goalBody({
      taskId: "missing",
      description: "Missing log.",
      stage: "review",
      csrfToken: spare,
    }), { path: "/goals" });
    assert.equal(missing.status, 400);
    assert.equal(existsSync(file), false);
  }, { now: () => new Date(current) });
});

test("one commit token records one goal when two posts race", async () => {
  await withOffice(async ({ file, server }) => {
    const page = await getPage(server);
    const reviewed = await postPage(server, goalBody({
      taskId: "race-goal",
      description: "Race.",
      stage: "review",
      csrfToken: goalToken(page.body, "review"),
    }), { path: "/goals" });
    const commit = goalBody({
      taskId: "race-goal",
      description: "Race.",
      stage: "commit",
      csrfToken: goalToken(reviewed.body, "commit"),
    });
    const [first, second] = await Promise.all([
      postPage(server, commit, { path: "/goals" }),
      postPage(server, commit, { path: "/goals" }),
    ]);
    const statuses = [first.status, second.status].sort((left, right) => left - right);
    assert.deepEqual(statuses, [303, 403]);
    assert.equal(readAll(file).length, 4);
    assert.equal(responses(readAll(file)).length, 0);
  });
});

test("a goal posted while the office is loading writes nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-office-"));
  let release = (): void => undefined;
  try {
    const file = join(dir, "office.jsonl");
    writeFileSync(file, "");
    const opening = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hear: (page: Promise<PageResponse>) => void = () => undefined;
    const heard = new Promise<Promise<PageResponse>>((resolve) => {
      hear = resolve;
    });
    const started = startOfficeServer({
      filePath: file,
      opening,
      onListening: (server) => {
        hear(postPage(server, "taskId=a&description=b&stage=commit&csrfToken=x", { path: "/goals" }));
      },
    });
    const page = await await heard;
    assert.equal(page.status, 200);
    assert.match(page.body, /id="loading"/);
    assert.equal(page.body.includes("<form"), false);
    assert.equal(readFileSync(file, "utf8"), "");
    release();
    const server = await started;
    await server.close();
  } finally {
    release();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a maximum non-ASCII goal is stored and an oversized goal body writes nothing", async () => {
  const text = "あ".repeat(280);
  await withOffice(async ({ file, server }) => {
    const page = await getPage(server);
    const reviewed = await postPage(server, goalBody({
      taskId: text,
      description: text,
      stage: "review",
      csrfToken: goalToken(page.body, "review"),
    }), { path: "/goals" });
    assert.equal(reviewed.status, 200);
    assert.equal(reviewed.body.includes("<script"), false);
    assert.equal(readFileSync(file, "utf8"), "");
    const posted = await postPage(server, goalBody({
      taskId: text,
      description: text,
      stage: "commit",
      csrfToken: goalToken(reviewed.body, "commit"),
    }), { path: "/goals" });
    assert.equal(posted.status, 303);
    assert.equal(posted.headers.location, "/");
    const records = readAll(file);
    assert.equal(records.length, 2);
    const [received, assigned] = records;
    assert.equal(received?.recordType, "task_event");
    assert.equal(assigned?.recordType, "task_event");
    if (received?.recordType !== "task_event" || assigned?.recordType !== "task_event") {
      assert.fail("goal records must be task events");
    }
    assert.equal(received.taskId, text);
    assert.equal(assigned.taskId, text);
    assert.equal(received.description, text);
    assert.equal(assigned.description, text);
    assert.equal(received.floor, "headquarters");
    assert.equal(received.agent, "chief_orchestrator");
    assert.equal(received.eventType, "task_received");
    assert.equal(assigned.floor, "content_studio");
    assert.equal(assigned.agent, "content_studio_manager");
    assert.equal(assigned.eventType, "assigned");
    assert.equal(responses(records).length, 0);
    assert.deepEqual(replay(file), records);
    const stored = bytes(file);
    const oversized = await postPage(server, "a".repeat(GOAL_BODY_LIMIT + 1), { path: "/goals" });
    assert.equal(oversized.status, 400);
    assert.match(oversized.body, /The goal was not recorded\./);
    assert.deepEqual(bytes(file), stored);
  }, { seedFile: emptyLog });
});

test("the office records a channel and video, then approves one mock without a second spend", async () => {
  await withOffice(async ({ file, server }) => {
    const opened = await getPage(server);
    assert.match(opened.body, /<button type="submit">Create a channel<\/button>/);
    assert.match(opened.body, /<button type="submit">Submit a video goal<\/button>/);
    const channelToken = forms(opened.body).find((form) => form.get("__action") === "/channels")?.get("csrfToken");
    assert.equal(typeof channelToken, "string");
    const channel = {
      channelId: "capy",
      name: `Capy <b> & "x"`,
      audience: "International viewers",
      style: "Polished cartoon",
      language: "English",
      platform: "YouTube",
      budgetAmount: "4000",
      budgetCurrency: "JPY",
      publishingRules: "The owner publishes manually.",
    };
    const reviewed = await postPage(server, formBody({ ...channel, stage: "review", csrfToken: channelToken ?? "" }), { path: "/channels" });
    assert.equal(reviewed.status, 200);
    assert.match(reviewed.body, /Capy &lt;b&gt; &amp; &quot;x&quot;/);
    assert.equal(reviewed.body.includes("<b>"), false);
    assert.equal(reviewed.body.includes("<script"), false);
    assert.equal(bytes(file).length, 0);
    const commitToken = forms(reviewed.body).find((form) => form.get("__action") === "/channels" && form.get("stage") === "commit")?.get("csrfToken");
    assert.equal(typeof commitToken, "string");
    const saved = await postPage(server, formBody({ ...channel, stage: "commit", csrfToken: commitToken ?? "" }), { path: "/channels" });
    assert.equal(saved.status, 303);
    const office = await getPage(server);
    assert.match(office.body, /Capy &lt;b&gt;/);
    assert.equal(office.body.includes("<b>"), false);
    const videoToken = forms(office.body).find((form) => form.get("__action") === "/videos")?.get("csrfToken");
    const video = { channelId: "capy", taskId: "episode-1", description: `Draft <b> & "note"` };
    const videoReview = await postPage(server, formBody({ ...video, stage: "review", csrfToken: videoToken ?? "" }), { path: "/videos" });
    assert.equal(videoReview.status, 200);
    assert.match(videoReview.body, /Draft &lt;b&gt;/);
    const videoCommit = forms(videoReview.body).find((form) => form.get("__action") === "/videos" && form.get("stage") === "commit")?.get("csrfToken");
    const recorded = await postPage(server, formBody({ ...video, stage: "commit", csrfToken: videoCommit ?? "" }), { path: "/videos" });
    assert.equal(recorded.status, 303);
    const shown = await getPage(server);
    assert.match(shown.body, /provider mock-image/);
    assert.match(shown.body, /estimated cost/);
    assert.match(shown.body, /story_hook/);
    assert.match(shown.body, /Local draft/);
    assert.match(shown.body, /No media file was generated/);
    assert.equal(shown.body.includes("<b>"), false);
    assert.equal(responses(readAll(file)).length, 0);
    const before = readAll(file).length;
    const commit = await confirm(server, "approved");
    const decided = await postPage(server, encode(commit));
    assert.equal(decided.status, 303);
    const after = await getPage(server);
    assert.match(after.body, /Decision recorded\./);
    assert.match(after.body, /Mock image/);
    assert.match(after.body, /Dry-run mock/);
    assert.equal(responses(readAll(file)).length, 1);
    const count = readAll(file).length;
    assert.ok(count > before);
    const refreshed = await getPage(server);
    assert.equal(refreshed.body.includes("Decision recorded."), false);
    assert.equal(readAll(file).length, count);
    assert.equal(replay(file).length, count);
  }, { seedFile: emptyLog });
});

function formBody(fields: Record<string, string>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) {
    params.set(name, value);
  }
  return params.toString();
}

test("only the office server adds a loopback listener beside the decision writer", () => {
  const source = readFileSync(fileURLToPath(new URL("../src/office-server.ts", import.meta.url)), "utf8");
  assert.match(source, /from "\.\/decisions\.ts"/);
  assert.match(source, /recordOwnerDecision\(/);
  assert.match(source, /acceptGoal\(/);
  assert.match(source, /from "\.\/orchestrator\.ts"/);
  // Loopback only; the port is free (0) unless the desktop app asks for its fixed port (D-049).
  assert.match(source, /server\.listen\(options\.port \?\? 0, "127\.0\.0\.1",/);
  assert.equal(source.includes("0.0.0.0"), false);
  assert.doesNotMatch(source, /recordType:\s*"approval_response"/);
  assert.doesNotMatch(source, /\bappend\(/);
  assert.doesNotMatch(source, /projectDecision|requestApproval|from "\.\/approvals\.ts"/);
  const cli = readFileSync(fileURLToPath(new URL("../src/cli.ts", import.meta.url)), "utf8");
  const decisions = readFileSync(fileURLToPath(new URL("../src/decisions.ts", import.meta.url)), "utf8");
  assert.equal(cli.includes("office-server"), false);
  assert.equal(decisions.includes("node:http"), false);
  const page = readFileSync(fileURLToPath(new URL("../src/office-page.ts", import.meta.url)), "utf8");
  assert.equal(page.includes("node:http"), false);
});

test("the Capy pilot is written only after confirmation and a secret stays off the page", async () => {
  const secret = "super-secret-value";
  await withOffice(async ({ file, server }) => {
    const opened = await getPage(server);
    assert.match(opened.body, /Prepare Capy Chapters/);
    assert.match(opened.body, /The River Boy/);
    assert.match(opened.body, /The Last Night at Home/);
    assert.match(opened.body, /60\.9s/);
    assert.match(opened.body, /PUBLISHED/);
    assert.match(opened.body, /metaphor — not a life event/);
    assert.match(opened.body, /borrowed status can disappear/);
    assert.match(opened.body, /Text adapter: mock/);
    assert.match(opened.body, /Text provider secret: configured/);
    assert.equal(opened.body.includes(secret), false);
    assertSceneScript(opened.body);
    const token = forms(opened.body).find((form) => form.get("__action") === "/onboarding")?.get("csrfToken");
    assert.equal(typeof token, "string");
    const reviewed = await postPage(server, `stage=review&csrfToken=${token ?? ""}`, { path: "/onboarding" });
    assert.equal(reviewed.status, 200);
    assert.match(reviewed.body, /Confirm Capy Chapters/);
    assert.match(reviewed.body, /No provider is called/);
    assert.equal(readAll(file).length, 0);
    const cancelled = await getPage(server);
    assert.equal(readAll(file).length, 0);
    assert.match(cancelled.body, /Prepare Capy Chapters/);
    const commitToken = forms(reviewed.body).find((form) => form.get("stage") === "commit")?.get("csrfToken");
    const saved = await postPage(server, `stage=commit&csrfToken=${commitToken ?? ""}`, { path: "/onboarding" });
    assert.equal(saved.status, 303);
    const office = await getPage(server);
    assert.match(office.body, /Capy Chapters recorded locally/);
    assert.match(office.body, /capy-chapters/);
    assert.match(office.body, /@capy_chapters/);
    assert.match(office.body, /<strong>The River Boy<\/strong> PUBLISHED/);
    assert.match(office.body, /<strong>The Last Night at Home<\/strong> PUBLISHED/);
    // No Chapter 1 drafts: the owner chooses the episode for a text run on the review page.
    assert.equal(office.body.includes("story_hook"), false);
    assert.equal(readAll(file).some((record) => record.recordType === "video"), false);
    assert.match(office.body, /Prepare complete text run/);
    assert.equal(office.body.includes("Update published episodes"), false);
    assert.equal(office.body.includes("Prepare Capy Chapters"), false);
    assert.equal(office.body.includes(secret), false);
    assert.equal(readAll(file).some((record) => record.recordType === "approval_response"), false);
    const again = await postPage(server, `stage=commit&csrfToken=${commitToken ?? ""}`, { path: "/onboarding" });
    assert.equal(again.status, 403);
    const method = await getPage(server, "/onboarding");
    assert.equal(method.status, 405);
  }, { seedFile: emptyLog, env: { CAPY_TEXT_RUN_KEY: secret } });
});

test("one approval records the mock text package and the secret stays off the page", async () => {
  const secret = "super-secret-value";
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
    calls.push(String(args[0]));
    throw new Error("network");
  }) as typeof fetch;
  try {
    await withOffice(async ({ file, server }) => {
      const opened = await getPage(server);
      const token = forms(opened.body).find((form) => form.get("__action") === "/onboarding")?.get("csrfToken");
      const reviewed = await postPage(server, `stage=review&csrfToken=${token ?? ""}`, { path: "/onboarding" });
      const commitToken = forms(reviewed.body).find((form) => form.get("stage") === "commit")?.get("csrfToken");
      await postPage(server, `stage=commit&csrfToken=${commitToken ?? ""}`, { path: "/onboarding" });
      const office = await getPage(server);
      assert.match(office.body, /Prepare complete text run/);
      assert.equal(office.body.includes(secret), false);
      const before = readAll(file).length;
      const textToken = forms(office.body).find((form) => form.get("__action") === "/text-runs")?.get("csrfToken");
      const preview = await postPage(server, `stage=review&decision=review&csrfToken=${textToken ?? ""}`, { path: "/text-runs" });
      assert.equal(preview.status, 200);
      assert.match(preview.body, /Mock output\. Claude was not called/);
      assert.match(preview.body, /No image, voice, video, or publishing provider was called/);
      // Nothing saved yet: the form starts at the next unpublished episode and approval is off.
      assert.match(preview.body, /name="episodeNumber"[^>]*value="2"/);
      assert.match(preview.body, /name="episodeTitle"[^>]*value="Festival Lights"/);
      assert.match(preview.body, /<button type="button" disabled>Approve text run<\/button>/);
      assert.equal(preview.body.includes("father"), false);
      assert.match(preview.body, /0\.12 USD/);
      assert.match(preview.body, /0\.00 USD/);
      assert.equal(preview.body.includes("<script"), false);
      assert.equal(preview.body.includes(secret), false);
      assert.equal(readAll(file).length, before);
      const cancelled = await getPage(server);
      assert.equal(readAll(file).length, before);
      assert.match(cancelled.body, /Prepare complete text run/);
      const targetForm = forms(preview.body).find((form) => form.get("decision") === "target");
      const targeted = await postPage(server, formBody({
        stage: "commit",
        decision: "target",
        csrfToken: targetForm?.get("csrfToken") ?? "",
        episodeNumber: "2",
        episodeTitle: "Festival Lights",
        brief: "The capybara goes to the town festival for the first time.",
      }), { path: "/text-runs" });
      assert.equal(targeted.status, 200);
      assert.match(targeted.body, /<dt>roles reused from earlier runs<\/dt><dd>none<\/dd>/);
      assert.match(targeted.body, /<dt>roles this run writes<\/dt><dd>story_strategist, script_writer, storyboard_director/);
      assert.match(targeted.body, /<dt>episode text spent so far<\/dt><dd>0\.00 of 0\.12 USD<\/dd>/);
      assert.match(targeted.body, /Approve text run/);
      assert.match(targeted.body, /Reject text run/);
      assert.match(targeted.body, /Chapter 2, &quot;Festival Lights&quot;|Chapter 2, "Festival Lights"/);
      const approve = forms(targeted.body).find((form) => form.get("decision") === "approved" && form.get("stage") === "commit");
      const saved = await postPage(server, `stage=commit&decision=approved&csrfToken=${approve?.get("csrfToken") ?? ""}`, { path: "/text-runs" });
      assert.equal(saved.status, 303);
      const done = await getPage(server);
      assert.match(done.body, /Mock text run recorded/);
      assert.match(done.body, /Mock output/);
      assert.equal(done.body.includes(secret), false);
      assertSceneScript(done.body);
      assert.equal(calls.length, 0);
      // The mock artifacts sit on the Chapter 2 task, not on Chapter 1.
      assert.ok(readAll(file).some((record) => record.recordType === "artifact" && record.taskId === "capy-chapters-chapter-2" && record.body.startsWith("Mock output.")));
      assert.equal(readAll(file).some((record) => "taskId" in record && record.taskId === "capy-chapters-chapter-1"), false);
      const repeat = await postPage(server, `stage=commit&decision=approved&csrfToken=${approve?.get("csrfToken") ?? ""}`, { path: "/text-runs" });
      assert.equal(repeat.status, 403);
      // The same episode again: its run is complete, so approval stays off until the episode changes.
      const again = await postPage(server, `stage=review&decision=review&csrfToken=${forms(done.body).find((form) => form.get("__action") === "/text-runs")?.get("csrfToken") ?? ""}`, { path: "/text-runs" });
      assert.match(again.body, /this episode&#39;s text run is complete|this episode's text run is complete/);
      assert.equal(forms(again.body).some((form) => form.get("decision") === "approved"), false);
    }, { seedFile: emptyLog, env: { CAPY_TEXT_RUN_KEY: secret } });
  } finally {
    globalThis.fetch = original;
  }
});

test("the page names the live adapter in live mode and ignores ANTHROPIC_API_KEY", async () => {
  const secret = "super-secret-value";
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
    calls.push(String(args[0]));
    throw new Error("network");
  }) as typeof fetch;
  try {
    await withOffice(async ({ server }) => {
      const page = await getPage(server);
      assert.match(page.body, /Text adapter: live\./);
      assert.match(page.body, /A live text run is selected and still needs one approval\./);
      assert.match(page.body, /Text provider secret: configured/);
      assert.match(page.body, /Text run: live\./);
      assert.equal(page.body.includes(secret), false);
    }, { seedFile: emptyLog, env: { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: secret } });
    await withOffice(async ({ server }) => {
      const page = await getPage(server);
      assert.match(page.body, /Text adapter: mock\./);
      assert.match(page.body, /Text provider secret: missing/);
      assert.match(page.body, /Text run: mock\./);
      assert.equal(page.body.includes(secret), false);
    }, { seedFile: emptyLog, env: { TEXT_RUN_MODE: "live", ANTHROPIC_API_KEY: secret } });
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("a live text run needs a saved episode target, and changing it refuses an earlier approve button", async () => {
  const secret = "super-secret-value";
  const calls: string[] = [];
  const original = globalThis.fetch;
  // Every provider call is intercepted here. Nothing leaves the machine.
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
    calls.push(String(args[0]));
    throw new Error("network");
  }) as typeof fetch;
  const textForm = (html: string, decision: string): Map<string, string> => {
    const found = forms(html).find((form) => form.get("__action") === "/text-runs" && form.get("decision") === decision);
    assert.ok(found, `missing ${decision} form`);
    return found;
  };
  const openReview = async (server: RunningOfficeServer): Promise<PageResponse> => {
    const office = await getPage(server);
    const review = await postPage(server, formBody({ stage: "review", decision: "review", csrfToken: textForm(office.body, "review").get("csrfToken") ?? "" }), { path: "/text-runs" });
    assert.equal(review.status, 200);
    return review;
  };
  const saveTarget = (server: RunningOfficeServer, page: PageResponse, fields: { episodeNumber: string; episodeTitle: string; brief: string }): Promise<PageResponse> =>
    postPage(server, formBody({ stage: "commit", decision: "target", csrfToken: textForm(page.body, "target").get("csrfToken") ?? "", ...fields }), { path: "/text-runs" });
  const brief = "The boy grows up by the river.\r\nNo other facts.";
  try {
    await withOffice(async ({ file, server }) => {
      const opened = await getPage(server);
      const token = forms(opened.body).find((form) => form.get("__action") === "/onboarding")?.get("csrfToken");
      const reviewed = await postPage(server, `stage=review&csrfToken=${token ?? ""}`, { path: "/onboarding" });
      const commitToken = forms(reviewed.body).find((form) => form.get("stage") === "commit")?.get("csrfToken");
      await postPage(server, `stage=commit&csrfToken=${commitToken ?? ""}`, { path: "/onboarding" });

      // Nothing saved: the live quote shows the episode form at Chapter 2, "Festival Lights", and approval is off.
      const empty = await openReview(server);
      assert.match(empty.body, /Live quote/);
      assert.match(empty.body, /name="episodeNumber"[^>]*value="2"/);
      assert.match(empty.body, /name="episodeTitle"[^>]*value="Festival Lights"/);
      assert.match(empty.body, /<button type="button" disabled>Approve text run<\/button>/);
      assert.equal(forms(empty.body).some((form) => form.get("decision") === "approved" || form.get("decision") === "rejected"), false);

      // Each missing or bad field is refused and nothing is written.
      const before = readAll(file).length;
      const bad = [
        { episodeNumber: "2", episodeTitle: "Festival Lights", brief: "   " },
        { episodeNumber: "2", episodeTitle: "", brief },
        { episodeNumber: "0", episodeTitle: "Festival Lights", brief },
        { episodeNumber: "two", episodeTitle: "Festival Lights", brief },
        { episodeNumber: "2", episodeTitle: "x".repeat(81), brief },
        { episodeNumber: "2", episodeTitle: "Festival Lights", brief: "x".repeat(1501) },
      ];
      for (const fields of bad) {
        const refused = await saveTarget(server, await openReview(server), fields);
        assert.equal(refused.status, 400, JSON.stringify(fields).slice(0, 80));
        assert.match(refused.body, /The episode was not saved/);
      }
      assert.equal(readAll(file).length, before);

      // Saving number, title, and brief records one target record and turns approval on.
      const first = await saveTarget(server, await openReview(server), { episodeNumber: "2", episodeTitle: "Festival Lights", brief });
      assert.equal(first.status, 200);
      assert.match(first.body, /The boy grows up by the river\.\nNo other facts\.<\/textarea>/);
      const targets = readAll(file).filter((record) => record.recordType === "episode_target");
      assert.equal(targets.length, 1);
      const saved = targets[0];
      assert.ok(saved?.recordType === "episode_target");
      assert.deepEqual([saved.taskId, saved.episodeNumber, saved.episodeTitle, saved.brief], ["capy-chapters-chapter-2", 2, "Festival Lights", "The boy grows up by the river.\nNo other facts."]);
      const staleApprove = textForm(first.body, "approved").get("csrfToken") ?? "";

      // Changing the title refuses the approve button from the earlier page.
      const second = await saveTarget(server, first, { episodeNumber: "2", episodeTitle: "Festival Night", brief });
      assert.equal(second.status, 200);
      const stale = await postPage(server, formBody({ stage: "commit", decision: "approved", csrfToken: staleApprove }), { path: "/text-runs" });
      assert.equal(stale.status, 409);
      assert.match(stale.body, /The episode, the brief, or the quote changed after you reviewed it/);
      // Changing the number does the same, and the new chapter gets its own task.
      const staleAgain = textForm(second.body, "approved").get("csrfToken") ?? "";
      const third = await saveTarget(server, second, { episodeNumber: "3", episodeTitle: "The Long Road", brief });
      assert.equal(third.status, 200);
      const staleNumber = await postPage(server, formBody({ stage: "commit", decision: "approved", csrfToken: staleAgain }), { path: "/text-runs" });
      assert.equal(staleNumber.status, 409);
      assert.ok(readAll(file).some((record) => record.recordType === "video" && record.taskId === "capy-chapters-chapter-3"));
      assert.equal(readAll(file).some((record) => record.recordType === "approval_request" && record.exactAction.startsWith("Text run")), false);
      assert.equal(calls.length, 0);

      // Target fields on any other step are refused by the form parser.
      const smuggled = await postPage(server, formBody({ stage: "commit", decision: "approved", csrfToken: textForm(third.body, "approved").get("csrfToken") ?? "", brief: "x" }), { path: "/text-runs" });
      assert.equal(smuggled.status, 400);

      // Approving the current page makes the one live call (intercepted above) for the latest target.
      const current = await openReview(server);
      const approved = await postPage(server, formBody({ stage: "commit", decision: "approved", csrfToken: textForm(current.body, "approved").get("csrfToken") ?? "" }), { path: "/text-runs" });
      assert.equal(approved.status, 303);
      assert.deepEqual(calls, ["https://api.anthropic.com/v1/messages"]);
      const latest = readAll(file).filter((record) => record.recordType === "episode_target").at(-1);
      const request = readAll(file).find((record) => record.recordType === "approval_request" && record.exactAction.startsWith("Text run"));
      assert.ok(latest?.recordType === "episode_target" && request?.recordType === "approval_request");
      assert.ok(request.exactAction.includes(`target ${latest.targetId}`));
      assert.equal(request.taskId, "capy-chapters-chapter-3");
      assert.equal(readFileSync(file, "utf8").includes(secret), false);
    }, { seedFile: emptyLog, env: { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: secret } });
  } finally {
    globalThis.fetch = original;
  }
});

test("an older log can record Chapter 1 as published after the owner confirms it", async () => {
  const olderLog = (file: string): void => {
    writeFileSync(file, "");
    append({ recordType: "channel", channelId: "capy-chapters", time: "2026-11-15T00:00:00.000Z", name: "Capy Chapters", audience: "a", style: "s", language: "English", platform: "Shorts", budgetAmount: "4000", budgetCurrency: "JPY", publishingRules: "Manual only." }, file);
    append({ recordType: "ledger", entryId: "40404040-4040-4040-8040-000000000001", time: "2026-11-15T00:00:00.000Z", channelId: "capy-chapters", kind: "episode", title: "The Last Night at Home", publication: "published", duration: "60.9", origin: "Made manually outside the system.", taskId: "none" }, file);
    append({ recordType: "ledger", entryId: "40404040-4040-4040-8040-000000000002", time: "2026-11-15T00:00:00.000Z", channelId: "capy-chapters", kind: "episode", title: "The River Boy", publication: "template", duration: "none", origin: "Target of the first live text run.", taskId: "capy-chapters-chapter-1" }, file);
  };
  await withOffice(async ({ file, server }) => {
    const opened = await getPage(server);
    assert.match(opened.body, /Update published episodes/);
    assert.match(opened.body, /<strong>The River Boy<\/strong> template/);
    const before = readAll(file).length;
    const token = forms(opened.body).find((form) => form.get("__action") === "/onboarding")?.get("csrfToken");
    const reviewed = await postPage(server, `stage=review&csrfToken=${token ?? ""}`, { path: "/onboarding" });
    assert.equal(reviewed.status, 200);
    assert.match(reviewed.body, /Record published episodes/);
    assert.match(reviewed.body, /The River Boy: PUBLISHED, made manually outside the system/);
    assert.equal(readAll(file).length, before);
    const commitToken = forms(reviewed.body).find((form) => form.get("stage") === "commit")?.get("csrfToken");
    const saved = await postPage(server, `stage=commit&csrfToken=${commitToken ?? ""}`, { path: "/onboarding" });
    assert.equal(saved.status, 303);
    const added = readAll(file).slice(before);
    assert.equal(added.length, 1);
    assert.ok(added[0]?.recordType === "ledger" && added[0].kind === "episode" && added[0].title === "The River Boy" && added[0].publication === "published");
    const office = await getPage(server);
    assert.match(office.body, /Published episodes recorded in the channel/);
    assert.match(office.body, /<strong>The River Boy<\/strong> PUBLISHED/);
    assert.equal(office.body.includes("<strong>The River Boy</strong> template"), false);
    assert.equal(office.body.includes("Update published episodes"), false);
  }, { seedFile: olderLog });
});

test("the channel card edits the series bible", async () => {
  const onboarded = (file: string): void => {
    writeFileSync(file, "");
    prepareCapyPilot(file, { time: "2026-11-15T00:00:00.000Z", id: () => randomUUID() });
  };
  const bibleForm = (html: string): Map<string, string> => {
    const found = forms(html).find((form) => form.get("__action") === "/bible");
    assert.ok(found, "missing bible form");
    return found;
  };
  await withOffice(async ({ file, server }) => {
    const page = await getPage(server);
    assert.match(page.body, /<h3>Series bible<\/h3><p>Saved \(/);
    assert.match(page.body, /teal vest with one brass button/);
    const form = bibleForm(page.body);
    assert.equal(form.get("channelId"), "capy-chapters");
    const before = readAll(file).length;
    // A blank or too-long bible, or a token used for another channel, is refused and nothing is written.
    const blank = await postPage(server, formBody({ stage: "commit", csrfToken: form.get("csrfToken") ?? "", channelId: "capy-chapters", text: "   " }), { path: "/bible" });
    assert.equal(blank.status, 400);
    const long = await postPage(server, formBody({ stage: "commit", csrfToken: bibleForm((await getPage(server)).body).get("csrfToken") ?? "", channelId: "capy-chapters", text: "x".repeat(1201) }), { path: "/bible" });
    assert.equal(long.status, 400);
    const other = await postPage(server, formBody({ stage: "commit", csrfToken: bibleForm((await getPage(server)).body).get("csrfToken") ?? "", channelId: "other-channel", text: "Style: watercolour." }), { path: "/bible" });
    assert.equal(other.status, 403);
    assert.equal(readAll(file).length, before);
    // Saving a changed bible appends one record and shows the notice.
    const text = "Style: cinematic 2.5D paper-cut.\r\nChild Capy: teal vest.";
    const saved = await postPage(server, formBody({ stage: "commit", csrfToken: bibleForm((await getPage(server)).body).get("csrfToken") ?? "", channelId: "capy-chapters", text }), { path: "/bible" });
    assert.equal(saved.status, 303);
    const added = readAll(file).slice(before);
    assert.equal(added.length, 1);
    assert.ok(added[0]?.recordType === "series_bible" && added[0].text === "Style: cinematic 2.5D paper-cut.\nChild Capy: teal vest.");
    const after = await getPage(server);
    assert.match(after.body, /Series bible saved/);
    // The token is single-use.
    const reused = await postPage(server, formBody({ stage: "commit", csrfToken: form.get("csrfToken") ?? "", channelId: "capy-chapters", text: "again" }), { path: "/bible" });
    assert.equal(reused.status, 403);
  }, { seedFile: onboarded });

  // An older log has no bible yet: the card offers the Capy Chapters default, unsaved.
  await withOffice(async ({ file, server }) => {
    const page = await getPage(server);
    assert.match(page.body, /Not saved yet\. This is the default for this channel/);
    assert.match(page.body, /teal vest with one brass button/);
    assert.equal(readAll(file).some((record) => record.recordType === "series_bible"), false);
  }, {
    seedFile: (file) => {
      writeFileSync(file, "");
      append({ recordType: "channel", channelId: "capy-chapters", time: "2026-11-15T00:00:00.000Z", name: "Capy Chapters", audience: "a", style: "s", language: "English", platform: "Shorts", budgetAmount: "4000", budgetCurrency: "JPY", publishingRules: "Manual only." }, file);
    },
  });
});

test("a live text run stays off while the channel has no series bible", async () => {
  const env = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: "super-secret-value" };
  const noBible = (file: string): void => {
    writeFileSync(file, "");
    const clock = { time: "2026-11-15T00:00:00.000Z", id: () => randomUUID() };
    prepareCapyPilot(file, clock);
    recordEpisodeTarget(file, { targetId: randomUUID(), clock, channelId: "capy-chapters", taskId: "capy-chapters-chapter-2", episodeNumber: 2, episodeTitle: "Festival Lights", brief: "A short brief." });
    const kept = readAll(file).filter((record) => record.recordType !== "series_bible");
    writeFileSync(file, "");
    for (const record of kept) {
      append(record, file);
    }
  };
  await withOffice(async ({ file, server }) => {
    assert.equal(readAll(file).some((record) => record.recordType === "series_bible"), false);
    const office = await getPage(server);
    const token = forms(office.body).find((form) => form.get("__action") === "/text-runs")?.get("csrfToken") ?? "";
    const review = await postPage(server, formBody({ stage: "review", decision: "review", csrfToken: token }), { path: "/text-runs" });
    assert.equal(review.status, 200);
    assert.match(review.body, /this channel has no series bible yet/);
    assert.match(review.body, /<button type="button" disabled>Approve text run<\/button>/);
    assert.equal(forms(review.body).some((form) => form.get("decision") === "approved"), false);
  }, { seedFile: noBible, env });
});

test("the review page shows the exact shortfall when the remaining roles do not fit", async () => {
  const env = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: "super-secret-value" };
  const tight = (file: string): void => {
    writeFileSync(file, "");
    const clock = { time: "2026-11-15T00:00:00.000Z", id: () => randomUUID() };
    prepareCapyPilot(file, clock);
    recordEpisodeTarget(file, { targetId: randomUUID(), clock, channelId: "capy-chapters", taskId: "capy-chapters-chapter-2", episodeNumber: 2, episodeTitle: "Festival Lights", brief: "x".repeat(1300) });
    const quote = currentTextQuote(readAll(file), env, "capy-chapters-chapter-2");
    assert.ok(quote);
    for (const agent of ["story_strategist", "script_writer", "storyboard_director"]) {
      for (const body of outputBodies({ text: "y".repeat(1500) }, quote.roleFingerprints[agent] ?? "", "live")) {
        append({ recordType: "artifact", artifactId: randomUUID(), time: clock.time, taskId: "capy-chapters-chapter-2", channelId: "capy-chapters", stage: "script", agent, title: "Stored", body, paid: false }, file);
      }
    }
    append({ recordType: "artifact", artifactId: randomUUID(), time: clock.time, taskId: "capy-chapters-chapter-2", channelId: "capy-chapters", stage: "cost_estimate", agent: "cost_controller", title: "Text run charge", body: "Text charge.", paid: true, amount: "0.07", currency: "USD" }, file);
  };
  await withOffice(async ({ file, server }) => {
    const office = await getPage(server);
    const token = forms(office.body).find((form) => form.get("__action") === "/text-runs")?.get("csrfToken") ?? "";
    const review = await postPage(server, formBody({ stage: "review", decision: "review", csrfToken: token }), { path: "/text-runs" });
    assert.equal(review.status, 200);
    const quote = currentTextQuote(readAll(file), env, "capy-chapters-chapter-2");
    assert.ok(quote && !quote.fits);
    const usd = (micros: bigint): string => `${micros / 1_000_000n}.${(micros % 1_000_000n).toString().padStart(6, "0")}`;
    const needed = 70_000n + reservedMicros(quote.plannedInputTokens, quote.maxOutputTokens);
    assert.ok(review.body.includes(`the remaining roles need ${usd(quote.shortfallMicros)} USD more than this episode`));
    assert.ok(review.body.includes(`The smallest episode ceiling that fits is ${usd(needed)} USD`));
    assert.match(review.body, /The ceiling is not changed without the owner/);
    assert.match(review.body, /<dt>episode text spent so far<\/dt><dd>0\.07 of 0\.12 USD<\/dd>/);
    assert.match(review.body, /<button type="button" disabled>Approve text run<\/button>/);
    assert.equal(forms(review.body).some((form) => form.get("decision") === "approved"), false);
  }, { seedFile: tight, env });
});

test("the review page shows an episode ceiling raised by the owner", async () => {
  const env = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: "super-secret-value" };
  const targetId = "59595959-5959-4959-8959-000000000001";
  const raised = (file: string): void => {
    writeFileSync(file, "");
    const clock = { time: "2026-11-15T00:00:00.000Z", id: () => randomUUID() };
    prepareCapyPilot(file, clock);
    recordEpisodeTarget(file, { targetId, clock, channelId: "capy-chapters", taskId: "capy-chapters-chapter-2", episodeNumber: 2, episodeTitle: "Festival Lights", brief: "The boy goes to the festival." });
    append({ recordType: "artifact", artifactId: randomUUID(), time: clock.time, taskId: "capy-chapters-chapter-2", channelId: "capy-chapters", stage: "cost_estimate", agent: "cost_controller", title: "Text run charge", body: "Text charge.", paid: true, amount: "0.07", currency: "USD" }, file);
    recordEpisodeCeiling(file, { overrideId: randomUUID(), time: "2026-11-15T01:00:00.000Z", taskId: "capy-chapters-chapter-2", targetId, ceiling: "0.15" });
  };
  const review = async (server: RunningOfficeServer): Promise<PageResponse> => {
    const office = await getPage(server);
    const token = forms(office.body).find((form) => form.get("__action") === "/text-runs" && form.get("decision") === "review")?.get("csrfToken") ?? "";
    return postPage(server, formBody({ stage: "review", decision: "review", csrfToken: token }), { path: "/text-runs" });
  };
  await withOffice(async ({ server }) => {
    const page = await review(server);
    assert.equal(page.status, 200);
    assert.match(page.body, /<dt>episode text ceiling<\/dt><dd>0\.15 USD, raised by the owner on 2026-11-15T01:00:00\.000Z \(standard 0\.12\)<\/dd>/);
    assert.match(page.body, /<dt>episode text spent so far<\/dt><dd>0\.07 of 0\.15 USD<\/dd>/);
    // Moving to another chapter shows the standard ceiling there.
    const moved = await postPage(server, formBody({
      stage: "commit",
      decision: "target",
      csrfToken: forms(page.body).find((form) => form.get("decision") === "target")?.get("csrfToken") ?? "",
      episodeNumber: "3",
      episodeTitle: "The Long Road",
      brief: "The family travels.",
    }), { path: "/text-runs" });
    assert.equal(moved.status, 200);
    assert.match(moved.body, /<dt>episode text ceiling<\/dt><dd>0\.12 USD \(standard\)<\/dd>/);
    assert.match(moved.body, /<dt>episode text spent so far<\/dt><dd>0\.00 of 0\.12 USD<\/dd>/);
  }, { seedFile: raised, env });
});

test("the live office serves a local scene and a read-only state document", async () => {
  await withOffice(async ({ file, server }) => {
    const before = bytes(file);
    const classic = await getPage(server, "/classic");
    assert.equal(classic.status, 200);
    assert.equal(classic.body.includes("<script"), false);
    assert.match(classic.body, /Each desk is one task/);
    const scene = await getPage(server, "/office-scene.js");
    assert.equal(scene.status, 200);
    assert.equal(scene.headers["content-type"], "text/javascript; charset=utf-8");
    assert.match(scene.body, /\/vendor\/three\.module\.js/);
    assert.equal(/https?:\/\//.test(scene.body), false);
    const library = await getPage(server, "/vendor/three.module.js");
    assert.equal(library.status, 200);
    assert.match(library.body, /WebGLRenderer/);
    const core = await getPage(server, "/vendor/three.core.js");
    assert.equal(core.status, 200);
    assert.match(core.body, /from '\.\/three\.core\.js'|OrthographicCamera|Scene/);
    const state = await getPage(server, "/office-state.json");
    assert.equal(state.status, 200);
    assert.equal(state.headers["content-type"], "application/json; charset=utf-8");
    const model = JSON.parse(state.body) as { floors: { name: string }[]; frames: { robots: { activity: string }[] }[] };
    assert.equal(model.floors.some((floor) => floor.name === "Headquarters"), true);
    assert.equal(model.floors.some((floor) => floor.name === "Content Production Office"), true);
    assert.equal(model.frames.at(-1)?.robots.some((robot) => robot.activity === "waiting"), true);
    assert.equal(state.body.includes(file), false);
    assert.deepEqual(bytes(file), before);
  });
});
