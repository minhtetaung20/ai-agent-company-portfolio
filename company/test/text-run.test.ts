import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  ANTHROPIC_MODEL,
  TEXT_RUN_KEY,
  TextBudgetError,
  TextRejectedError,
  TextTruncatedError,
  anthropicKeyConfigured,
  platformTransport,
  requestClaudeMessage,
} from "../src/anthropic-text.ts";
import {
  CAPY_CHAPTER_2_TITLE,
  CAPY_CHAPTERS_CHANNEL,
  CAPY_PILOT_STORY,
  CAPY_SERIES_BIBLE,
  capyEpisodeTask,
  missingPublishedEpisodes,
  nextUnpublishedEpisode,
  prepareCapyPilot,
  recordPublishedEpisodes,
} from "../src/capy-pilot.ts";
import { capyDoorMetaphorSections, capyEpisodeSections } from "../src/capy-episode.ts";
import {
  channelRemainingCents,
  currentTextQuote,
  episodeCeiling,
  finishTextRun,
  latestBible,
  latestTargetFor,
  openTextRun,
  recordEpisodeCeiling,
  recordEpisodeTarget,
  recordSeriesBible,
  registerChannel,
  textRemainingMicros,
  type ProductionClock,
} from "../src/content-office.ts";
import { recordOwnerDecision } from "../src/decisions.ts";
import { officeTextRunPage } from "../src/office-page.ts";
import { recordEpisode } from "../src/ledger.ts";
import { append, readAll } from "../src/store.ts";
import { TEXT_AGENTS, textSecretConfigured } from "../src/text-agent.ts";
import {
  BIBLE_HEADER,
  BIBLE_ROLES,
  BRIEF_HEADER,
  MAX_TEXT_OUTPUT_TOKENS,
  legacyPackageId,
  outputBodies,
  parseMicros,
  ROLE_FORMAT,
  storedOutputs,
  moneyFromMicros,
  quoteTextRun,
  ROLE_HEADINGS,
  ROLE_OUTPUT_TOKENS,
  ROLE_WORD_LIMITS,
  reservedMicros,
  rolePrompt,
  runTextRoles,
  liveKey,
  textRunMode,
  textRunNeedsTarget,
  type TextRunApproval,
} from "../src/text-run.ts";
import { EPISODE_BRIEF_LIMIT, EPISODE_TITLE_LIMIT, SERIES_BIBLE_LIMIT } from "../src/types.ts";
import { normalizeBible, normalizeBrief, normalizeEpisodeNumber, normalizeTitle, validateRecord } from "../src/validate.ts";

const SECRET = "super-secret-value";
const BRIEF_TEXT = "Chapter 1: as a boy, the capybara spends his days by the river near home. Nothing else is known.";
// The default next episode. Each chapter's text run has its own task.
const TASK = capyEpisodeTask(2);
const TARGET = { targetId: "1c1c1c1c-1c1c-4c1c-8c1c-000000000001", episodeNumber: 2, episodeTitle: "Festival Lights", brief: BRIEF_TEXT };

function saveTarget(file: string, time: string, overrides: Partial<typeof TARGET> = {}): void {
  const target = { ...TARGET, ...overrides };
  recordEpisodeTarget(file, {
    targetId: target.targetId,
    clock: { time, id: () => randomUUID() },
    channelId: "capy-chapters",
    taskId: capyEpisodeTask(target.episodeNumber),
    episodeNumber: target.episodeNumber,
    episodeTitle: target.episodeTitle,
    brief: target.brief,
  });
}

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

function approvalFor(quote: ReturnType<typeof quoteTextRun>, requestId = "quote-1"): TextRunApproval {
  return {
    requestId,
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

// The documented non-streaming Messages API response shape (platform.claude.com, Create a Message,
// checked 2026-11-21), with every usage field present at its no-extra-charge value.
function documentedReply(
  text: string,
  usage: Record<string, unknown> = {},
  top: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "msg_013Zva2CMHLNnXjNJJKqJ2EF",
    type: "message",
    role: "assistant",
    model: ANTHROPIC_MODEL,
    container: null,
    diagnostics: null,
    content: [
      { type: "thinking", thinking: "", signature: "opaque-signature" },
      { type: "text", text, citations: null },
    ],
    stop_reason: "end_turn",
    stop_sequence: null,
    stop_details: null,
    usage: {
      cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      inference_geo: "global",
      input_tokens: 20,
      output_tokens: 8,
      output_tokens_details: { thinking_tokens: 0 },
      server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
      service_tier: "standard",
      speed: "standard",
      ...usage,
    },
    ...top,
  };
}

function okBody(text = "A short planning line."): { status: number; body: string } {
  return { status: 200, body: JSON.stringify(documentedReply(text)) };
}

function sendOnce(reply: Record<string, unknown>, maxTokens = 600): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
  return requestClaudeMessage({
    apiKey: SECRET,
    maxTokens,
    system: "plan",
    user: "plan",
    transport: async () => ({ status: 200, body: JSON.stringify(reply) }),
  });
}

async function rejectsWith(promise: Promise<unknown>, kind: "budget" | "failed" | "truncated"): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof Error);
    if (kind === "budget") {
      assert.ok(error instanceof TextBudgetError);
    } else if (kind === "truncated") {
      assert.ok(error instanceof TextTruncatedError);
    } else {
      assert.equal(error.message, "the text provider call failed");
    }
    assert.equal(error.message.includes(SECRET), false);
    return true;
  });
}

test("the request turns thinking off for Claude Sonnet 5.5 and keeps the role cap", async () => {
  let sent: Record<string, unknown> = {};
  let headers: Record<string, string> = {};
  await requestClaudeMessage({
    apiKey: SECRET,
    maxTokens: 400,
    system: "plan",
    user: "plan",
    transport: async (request) => {
      sent = JSON.parse(request.body) as Record<string, unknown>;
      headers = request.headers;
      return okBody();
    },
  });
  assert.equal(sent.model, "claude-sonnet-5-5");
  assert.equal(sent.max_tokens, 400);
  assert.deepEqual(sent.thinking, { type: "between_tools" });
  assert.deepEqual(sent.output_config, { effort: "high" });
  assert.equal(JSON.stringify(sent).includes(SECRET), false);
  assert.equal(headers["x-api-key"], SECRET);
  assert.equal(headers["anthropic-version"], "2023-06-01");
});

test("a documented reply is accepted: harmless usage fields pass and an empty thinking block is skipped", async () => {
  const full = await sendOnce(documentedReply("Kept line."));
  assert.deepEqual(full, { text: "Kept line.", inputTokens: 20, outputTokens: 8 });
  const nulls = await sendOnce(documentedReply("Kept line.", {
    cache_creation: null,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    inference_geo: null,
    output_tokens_details: null,
    server_tool_use: null,
    service_tier: null,
    speed: null,
  }));
  assert.equal(nulls.text, "Kept line.");
  const thinkingShare = await sendOnce(documentedReply("Kept line.", { output_tokens: 8, output_tokens_details: { thinking_tokens: 3 } }));
  assert.equal(thinkingShare.outputTokens, 8);
  const textOnly = await sendOnce(documentedReply("Kept line.", {}, { content: [{ type: "text", text: "Kept line." }] }));
  assert.equal(textOnly.text, "Kept line.");
});

test("a usage field that implies an extra charge fails closed", async () => {
  const charged: Record<string, unknown>[] = [
    { cache_creation_input_tokens: 5 },
    { cache_read_input_tokens: 5 },
    { cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 5 } },
    { cache_creation: { ephemeral_1h_input_tokens: 5, ephemeral_5m_input_tokens: 0 } },
    { cache_creation: "unknown" },
    { server_tool_use: { web_fetch_requests: 0, web_search_requests: 1 } },
    { service_tier: "priority" },
    { service_tier: "batch" },
    { speed: "fast" },
    { inference_geo: "us" },
    { new_billed_tokens: 7 },
    { new_billed_label: "premium" },
    { output_tokens_details: { thinking_tokens: 0, new_billed_tokens: 2 } },
  ];
  for (const usage of charged) {
    await rejectsWith(sendOnce(documentedReply("x", usage)), "budget");
  }
  await rejectsWith(sendOnce(documentedReply("x", { output_tokens: 700 }), 600), "budget");
  assert.equal(await sendOnce(documentedReply("x", { new_zero_field: 0, new_null_field: null })).then((r) => r.text), "x");
});

test("an unexpected reply shape is rejected", async () => {
  const shapes: Record<string, unknown>[] = [
    documentedReply("x", {}, { content: [{ type: "thinking", thinking: "visible reasoning", signature: "s" }, { type: "text", text: "x" }] }),
    documentedReply("x", {}, { content: [{ type: "redacted_thinking", data: "opaque" }, { type: "text", text: "x" }] }),
    documentedReply("x", {}, { content: [{ type: "thinking", thinking: "", signature: "s" }] }),
    documentedReply("x", {}, { content: [{ type: "text", text: "x", citations: [{ cited_text: "y" }] }] }),
    documentedReply("x", {}, { content: [{ type: "tool_use", id: "t", name: "n", input: {} }] }),
    documentedReply("x", {}, { content: [] }),
    documentedReply("x", {}, { stop_reason: "refusal", stop_details: { type: "refusal", category: null, explanation: null } }),
    documentedReply("x", {}, { stop_reason: "pause_turn" }),
    documentedReply("x", {}, { stop_reason: null }),
    documentedReply("x", { input_tokens: -1 }),
    documentedReply("x", { cache_read_input_tokens: -1 }),
    documentedReply("x", { output_tokens_details: { thinking_tokens: 9 } }),
    documentedReply("x", {}, { usage: null }),
  ];
  for (const shape of shapes) {
    await rejectsWith(sendOnce(shape), "failed");
  }
  await rejectsWith(sendOnce(documentedReply("x", { output_tokens: 600 }, { stop_reason: "max_tokens" })), "truncated");
  await assert.rejects(sendOnce(documentedReply("x", {}, { model: "claude-opus-5-5" })), /the text model is not approved/);
});

test("the live adapter reads CAPY_TEXT_RUN_KEY and ignores ANTHROPIC_API_KEY", () => {
  const anthropicOnly = { TEXT_RUN_MODE: "live", ANTHROPIC_API_KEY: SECRET };
  assert.equal(TEXT_RUN_KEY, "CAPY_TEXT_RUN_KEY");
  assert.equal(textRunMode(anthropicOnly), "mock");
  assert.equal(liveKey(anthropicOnly), undefined);
  assert.equal(anthropicKeyConfigured(anthropicOnly), false);
  assert.equal(textSecretConfigured(anthropicOnly), false);
  const quote = quoteTextRun({ env: anthropicOnly, taskId: TASK, story: CAPY_PILOT_STORY });
  assert.equal(quote.mode, "mock");
  assert.equal(quote.provider, "mock-text");
  assert.equal(quote.charged, "0.00");
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  assert.equal(textRunMode(live), "live");
  assert.equal(liveKey(live), SECRET);
  assert.equal(liveKey({ ...live, TEXT_RUN_MODE: "LIVE" }), undefined);
  assert.equal(liveKey({ TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: "   " }), undefined);
});

test("the mock text run is the default and one approval cannot be reused", async () => {
  assert.equal(textRunMode({}), "mock");
  assert.equal(textRunMode({ CAPY_TEXT_RUN_KEY: SECRET }), "mock");
  assert.equal(textRunMode({ TEXT_RUN_MODE: "live" }), "mock");
  assert.equal(textRunMode({ TEXT_RUN_MODE: "live", MODEL_PROVIDER_API_KEY: SECRET }), "mock");
  assert.equal(textRunMode({ TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET }), "live");

  const quote = quoteTextRun({ env: {}, taskId: TASK, target: TARGET });
  assert.equal(quote.mode, "mock");
  assert.equal(quote.provider, "mock-text");
  assert.equal(quote.model, "mock-text-1");
  assert.equal(quote.charged, "0.00");
  assert.equal(quote.ceiling, "0.12");
  assert.equal(quote.sections.length, 8);
  assert.ok(quote.exactAction.length <= 280);
  const script = quote.sections.find((section) => section.agent === "script_writer");
  assert.ok(script);
  const door = capyDoorMetaphorSections().find((section) => section.agent === "script_writer");
  assert.ok(door);
  const words = door.text.split("The doors illustrate")[0]?.trim().split(/\s+/).length ?? 0;
  assert.ok(words >= 99 && words <= 165);
  assert.match(door.text, /metaphor — not a life event/);
  const board = quote.sections.find((section) => section.agent === "storyboard_director");
  assert.match(board?.text ?? "", /Character motion/);
  assert.match(board?.text ?? "", /Environment motion/);
  assert.match(board?.text ?? "", /still image does not qualify/);
  assert.match(board?.text ?? "", /not a recorded life event/);
  assert.match(script.text, /not a biography/);
  // The sections take the episode from the saved target, not from a hard-coded Chapter 1.
  assert.match(script.text, /Chapter 2, "Festival Lights"/);
  assert.doesNotMatch(script.text, /The River Boy/);
  assert.doesNotMatch(script.text, /father/);
  assert.doesNotMatch(quote.sections.map((section) => section.text).join("\n"), /Yangon|funeral|school/);
  const prompt = rolePrompt(quote, quote.sections[1], [quote.sections[0]]);
  assert.match(prompt, /story_strategist/);
  assert.match(prompt, /does not qualify/);

  let calls = 0;
  const result = await runTextRoles({
    quote,
    approval: approvalFor(quote),
    remainingMicros: 0n,
    usedRequestIds: [],
    transport: async () => {
      calls += 1;
      return okBody();
    },
  });
  assert.equal(result.status, "complete");
  assert.equal(result.produced.length, 8);
  assert.equal(calls, 0);
  const reused = await runTextRoles({
    quote,
    approval: approvalFor(quote),
    remainingMicros: 0n,
    usedRequestIds: ["quote-1"],
    transport: async () => {
      calls += 1;
      return okBody();
    },
  });
  assert.equal(reused.status, "blocked");
  assert.equal(calls, 0);
});

test("a changed quote, a missing secret, and a token or cost ceiling stop the run", async () => {
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const quote = quoteTextRun({ env: live, taskId: TASK, target: TARGET });
  assert.equal(quote.mode, "live");
  assert.equal(quote.model, ANTHROPIC_MODEL);
  assert.equal(quote.charged, "0.12");
  let calls = 0;
  const transport = async () => {
    calls += 1;
    return okBody();
  };
  const changed = { ...approvalFor(quote), model: "other-model" };
  const mismatch = await runTextRoles({
    quote,
    approval: changed,
    remainingMicros: 1_000_000n,
    usedRequestIds: [],
    apiKey: SECRET,
    transport,
  });
  assert.equal(mismatch.status, "blocked");
  const missing = await runTextRoles({
    quote,
    approval: approvalFor(quote),
    remainingMicros: 1_000_000n,
    usedRequestIds: [],
    transport,
  });
  assert.equal(missing.status, "blocked");
  assert.equal(missing.reason, "the text provider secret is missing");
  const tiny = quoteTextRun({
    env: {},
    taskId: TASK,
    target: TARGET,
    maxOutputTokens: 8,
  });
  const capped = await runTextRoles({
    quote: tiny,
    approval: approvalFor(tiny, "tiny"),
    remainingMicros: 0n,
    usedRequestIds: [],
  });
  assert.equal(capped.status, "partial");
  assert.equal(capped.reason, "the output token ceiling stopped the text run");
  assert.equal(capped.produced.length, 0);
  const broke = await runTextRoles({
    quote,
    approval: approvalFor(quote, "cost"),
    remainingMicros: 0n,
    usedRequestIds: [],
    apiKey: SECRET,
    transport,
  });
  assert.equal(broke.status, "partial");
  assert.equal(broke.reason, "the cost ceiling stopped the text run");
  assert.equal(calls, 0);

  await assert.rejects(
    () => requestClaudeMessage({
      apiKey: SECRET,
      maxTokens: 600,
      system: "plan",
      user: "plan",
      transport: async () => ({ status: 500, body: SECRET }),
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "the text provider call failed");
      assert.equal(error.message.includes(SECRET), false);
      return true;
    },
  );
});

test("a partial text run keeps finished roles, does not retry, and leaves the channel budget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-text-run-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  const calls: number[] = [];
  let failOn = 3;
  const original = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("network");
  }) as typeof fetch;
  try {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "15151515-1515-4515-8515"));
    saveTarget(file, "2026-11-15T01:30:00.000Z");
    const remaining = channelRemainingCents(readAll(file), "capy-chapters");
    const env = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
    const transport = async () => {
      calls.push(1);
      if (calls.length === failOn) {
        throw new Error("stop");
      }
      return okBody("Forwarded line.");
    };
    const firstClock = clock("2026-11-15T02:00:00.000Z", "16161616-1616-4616-8616");
    const opened = openTextRun(file, { taskId: TASK, clock: firstClock, env });
    recordOwnerDecision(file, {
      responseId: firstClock.id(),
      time: firstClock.time,
      requestId: opened.requestId,
      decision: "approved",
    });
    const first = await finishTextRun(file, { requestId: opened.requestId, clock: firstClock, env, transport });
    assert.equal(first, "partial");
    assert.equal(calls.length, 3);
    assert.equal(channelRemainingCents(readAll(file), "capy-chapters"), remaining);
    const again = await finishTextRun(file, { requestId: opened.requestId, clock: firstClock, env, transport });
    assert.equal(again, "blocked");
    assert.equal(calls.length, 3);
    failOn = -1;
    const secondClock = clock("2026-11-15T03:00:00.000Z", "17171717-1717-4717-8717");
    const next = openTextRun(file, { taskId: TASK, clock: secondClock, env });
    assert.notEqual(next.quote.charged, opened.quote.charged);
    recordOwnerDecision(file, {
      responseId: secondClock.id(),
      time: secondClock.time,
      requestId: next.requestId,
      decision: "approved",
    });
    const second = await finishTextRun(file, { requestId: next.requestId, clock: secondClock, env, transport });
    assert.equal(second, "complete");
    assert.equal(calls.length, 9);
    const paid = readAll(file).flatMap((record) => record.recordType === "artifact" && record.paid && record.currency === "USD" ? [record] : []);
    const cents = paid.reduce((sum, record) => sum + Number((record.amount ?? "0").replace(".", "")), 0);
    assert.equal(cents, 2);
    assert.ok(paid.every((record) => record.amount === "0.01"));
    assert.equal(channelRemainingCents(readAll(file), "capy-chapters"), remaining);
    assert.equal(readFileSync(file, "utf8").includes(SECRET), false);
    let sawSignal = false;
    globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
      sawSignal = args[1]?.signal instanceof AbortSignal;
      throw new Error(SECRET);
    }) as typeof fetch;
    await assert.rejects(
      () => requestClaudeMessage({
        apiKey: SECRET,
        maxTokens: 600,
        system: "plan",
        user: "plan",
        transport: platformTransport(),
      }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, "the text provider call failed");
        assert.equal(error.message.includes(SECRET), false);
        return true;
      },
    );
    assert.equal(sawSignal, true);
  } finally {
    globalThis.fetch = original;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the text run page escapes the package", () => {
  const page = officeTextRunPage({
    mode: "mock",
    provider: "mock-text",
    model: "mock-text-1",
    maxInputTokens: "32000",
    maxOutputTokens: "4800",
    ceiling: "0.12",
    charged: "0.00",
    currency: "USD",
    remainingChannel: "3999.00 JPY",
    packageId: "package-1",
    expected: "eight local text sections",
    liveModel: ANTHROPIC_MODEL,
    reusedRoles: "none",
    rolesToRun: "all eight",
    episodeSpent: "0.00 of 0.12 USD",
    episodeCeiling: "0.12 USD (standard)",
    bibleId: "none saved",
    sections: capyEpisodeSections(CAPY_PILOT_STORY).map((section) => ({
      title: section.title,
      body: section.agent === "story_strategist" ? `${section.text} <script>` : section.text,
    })),
    episodeNumber: "2",
    episodeTitle: "Lights \"<b>\"",
    brief: "A brief with </textarea><script> in it.",
    targetId: TARGET.targetId,
    saved: true,
    titleLimit: EPISODE_TITLE_LIMIT,
    briefLimit: EPISODE_BRIEF_LIMIT,
    numberMax: 999,
    targetToken: "target",
    approveToken: "approve",
    rejectToken: "reject",
  });
  assert.match(page, /The River Boy/);
  assert.equal(page.includes("father"), false);
  assert.match(page, /&lt;script&gt;/);
  assert.equal(page.includes("<script>"), false);
  assert.equal(page.includes("</textarea><script>"), false);
  assert.match(page, /&lt;\/textarea&gt;&lt;script&gt; in it\./);
  assert.equal(page.includes("<b>"), false);
  assert.equal(page.includes(SECRET), false);
});

test("the review page shows the episode form and turns approval off until number, title, and brief are saved", () => {
  const base = {
    mode: "live",
    provider: "anthropic",
    model: ANTHROPIC_MODEL,
    maxInputTokens: "32000",
    maxOutputTokens: "4800",
    ceiling: "0.12",
    charged: "0.12",
    currency: "USD",
    remainingChannel: "3999.00 JPY",
    packageId: "package-1",
    expected: "eight local text sections",
    liveModel: ANTHROPIC_MODEL,
    sections: [],
    reusedRoles: "script_writer",
    rolesToRun: "story_strategist, storyboard_director",
    episodeSpent: "0.03 of 0.12 USD",
    episodeCeiling: "0.12 USD (standard)",
    bibleId: "none saved",
    titleLimit: EPISODE_TITLE_LIMIT,
    briefLimit: EPISODE_BRIEF_LIMIT,
    numberMax: 999,
    targetToken: "target-token",
  };
  const blocked = officeTextRunPage({
    ...base,
    episodeNumber: "2",
    episodeTitle: "Festival Lights",
    brief: "",
    targetId: "none",
    saved: false,
    blockedReason: "Approve is off: save the episode number, title, and brief first.",
  });
  assert.match(blocked, /name="episodeNumber"[^>]*value="2"/);
  assert.match(blocked, /name="episodeTitle"[^>]*maxlength="80"[^>]*value="Festival Lights"/);
  assert.match(blocked, /name="brief"/);
  assert.match(blocked, /maxlength="1500"/);
  assert.match(blocked, /Owner&#39;s brief — the only true facts|Owner's brief — the only true facts/);
  assert.match(blocked, /<button type="button" disabled>Approve text run<\/button>/);
  assert.match(blocked, /save the episode number, title, and brief first/);
  assert.match(blocked, /Nothing is saved yet/);
  assert.equal(blocked.includes('value="approved"'), false);
  assert.equal(blocked.includes('value="rejected"'), false);
  const ready = officeTextRunPage({
    ...base,
    episodeNumber: "2",
    episodeTitle: "Festival Lights",
    brief: BRIEF_TEXT,
    targetId: TARGET.targetId,
    saved: true,
    approveToken: "a",
    rejectToken: "r",
  });
  assert.match(ready, /<button type="submit">Approve text run<\/button>/);
  assert.equal(ready.includes("disabled"), false);
  assert.ok(ready.includes(TARGET.targetId));
  assert.match(ready, /Chapter 2, Festival Lights/);
});

test("the combined ceiling is one 0.12 USD run and an over-budget response is not stored", async () => {
  assert.equal(reservedMicros(32_000, 4_800), 112_000n);
  assert.equal(moneyFromMicros(112_000n), "0.12");
  // A full run: 5,750 output tokens; input is reserved up to what fits 0.12 USD:
  // (120,000 - 57,500) / 2 = 31,250 tokens, so 31,250 x 2 + 5,750 x 10 = 120,000 micros.
  assert.equal(MAX_TEXT_OUTPUT_TOKENS, 5_750);
  assert.equal(TEXT_AGENTS.reduce((sum, agent) => sum + ROLE_OUTPUT_TOKENS[agent], 0), 5_750);
  assert.equal(reservedMicros(31_250, MAX_TEXT_OUTPUT_TOKENS), 120_000n);

  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const quote = quoteTextRun({ env: live, taskId: TASK, target: TARGET });
  assert.equal(quote.maxInputTokens, 31_250);
  assert.equal(quote.maxOutputTokens, 5_750);
  assert.equal(quote.ceiling, "0.12");
  assert.equal(quote.charged, "0.12");
  assert.ok(quote.plannedInputTokens <= quote.maxInputTokens);
  assert.equal(quote.remaining.length, 8);
  assert.equal(quote.fits, true);
  const changedStory = quoteTextRun({
    env: live,
    taskId: TASK,
    target: { ...TARGET, episodeTitle: "Festival Night" },
  });
  assert.notEqual(changedStory.packageId, quote.packageId);
  const limits: number[] = [];
  let calls = 0;
  const within = await runTextRoles({
    quote,
    approval: approvalFor(quote),
    remainingMicros: 120_000n,
    usedRequestIds: [],
    apiKey: SECRET,
    transport: async (request) => {
      calls += 1;
      const body = JSON.parse(request.body) as { max_tokens?: unknown };
      limits.push(typeof body.max_tokens === "number" ? body.max_tokens : 0);
      return okBody();
    },
  });
  assert.equal(within.status, "complete");
  assert.equal(calls, 8);
  assert.deepEqual(limits, TEXT_AGENTS.map((agent) => ROLE_OUTPUT_TOKENS[agent]));
  const spent = within.produced.reduce((sum, role) => sum + role.reservedMicros, 0n);
  assert.ok(spent <= 112_000n);
  calls = 0;
  const stale = await runTextRoles({
    quote: changedStory,
    approval: approvalFor(quote),
    remainingMicros: 120_000n,
    usedRequestIds: [],
    apiKey: SECRET,
    transport: async () => {
      calls += 1;
      return okBody();
    },
  });
  assert.equal(stale.status, "blocked");
  const repriced = { ...approvalFor(quote, "price"), ceiling: "0.11", exactAction: quote.exactAction.replace("0.12", "0.11") };
  const priceBlocked = await runTextRoles({
    quote,
    approval: repriced,
    remainingMicros: 120_000n,
    usedRequestIds: [],
    apiKey: SECRET,
    transport: async () => {
      calls += 1;
      return okBody();
    },
  });
  assert.equal(priceBlocked.status, "blocked");
  assert.equal(calls, 0);

  // billedMicros is the reported usage of a 200 reply that was not kept. A non-200 status was not
  // billed. A 200 reply with no readable usage fails closed: the remaining ceiling counts as used.
  const failures: { status: number; body: string; overBudget?: boolean; billedMicros?: bigint }[] = [
    { status: 429, body: SECRET },
    { status: 500, body: "{\"error\":\"no\"}" },
    { status: 200, body: "{not-json", overBudget: true },
    {
      status: 200,
      body: JSON.stringify(documentedReply("cached", { cache_creation_input_tokens: 5 })),
      overBudget: true,
      billedMicros: reservedMicros(20, 8),
    },
    {
      status: 200,
      body: JSON.stringify(documentedReply("too much", { input_tokens: 32_001, output_tokens: 1 })),
      overBudget: true,
    },
    {
      status: 200,
      body: JSON.stringify(documentedReply("premium", { service_tier: "priority" })),
      overBudget: true,
      billedMicros: reservedMicros(20, 8),
    },
    {
      status: 200,
      body: JSON.stringify(documentedReply("refused", {}, { stop_reason: "refusal" })),
      billedMicros: reservedMicros(20, 8),
    },
  ];
  for (const failure of failures) {
    calls = 0;
    const stopped = await runTextRoles({
      quote,
      approval: approvalFor(quote, "stop"),
      remainingMicros: 120_000n,
      usedRequestIds: [],
      apiKey: SECRET,
      transport: async () => {
        calls += 1;
        return { status: failure.status, body: failure.body };
      },
    });
    assert.equal(stopped.status, "partial");
    assert.equal(stopped.produced.length, 0);
    assert.equal(stopped.overBudget, failure.overBudget);
    assert.equal(stopped.billedMicros, failure.billedMicros);
    assert.equal(calls, 1);
    assert.equal(stopped.reason?.includes(SECRET), false);
  }
});

test("an unexpected charge consumes the text ceiling and does not call the provider again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-text-ceiling-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("network");
  }) as typeof fetch;
  try {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "18181818-1818-4818-8818"));
    saveTarget(file, "2026-11-15T01:30:00.000Z");
    const remaining = channelRemainingCents(readAll(file), "capy-chapters");
    const env = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
    const transport = async () => {
      calls += 1;
      return {
        status: 200,
        body: JSON.stringify(documentedReply("over the ceiling", { input_tokens: 40_000, output_tokens: 1 })),
      };
    };
    const firstClock = clock("2026-11-15T02:00:00.000Z", "19191919-1919-4919-8919");
    const opened = openTextRun(file, { taskId: TASK, clock: firstClock, env });
    recordOwnerDecision(file, {
      responseId: firstClock.id(),
      time: firstClock.time,
      requestId: opened.requestId,
      decision: "approved",
    });
    const first = await finishTextRun(file, { requestId: opened.requestId, clock: firstClock, env, transport });
    assert.equal(first, "partial");
    assert.equal(calls, 1);
    const again = await finishTextRun(file, { requestId: opened.requestId, clock: firstClock, env, transport });
    assert.equal(again, "blocked");
    assert.equal(calls, 1);
    // The episode's 0.12 USD ceiling is used up, so no new run can even be opened for it.
    const secondClock = clock("2026-11-15T03:00:00.000Z", "1a1a1a1a-1a1a-4a1a-8a1a");
    assert.throws(() => openTextRun(file, { taskId: TASK, clock: secondClock, env }), /do not fit/);
    const left = currentTextQuote(readAll(file), env, TASK);
    assert.equal(left?.fits, false);
    assert.equal(calls, 1);
    const paid = readAll(file).flatMap((record) => record.recordType === "artifact" && record.paid && record.currency === "USD" ? [record] : []);
    assert.deepEqual(paid.map((record) => record.amount), ["0.12"]);
    assert.equal(channelRemainingCents(readAll(file), "capy-chapters"), remaining);
    const log = readFileSync(file, "utf8");
    assert.equal(log.includes(SECRET), false);
    assert.equal(log.includes("Claude output"), false);
    assert.equal(log.includes("Mock output"), false);
  } finally {
    globalThis.fetch = original;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the per-role split totals 5,750 output tokens and each prompt states a word limit, headings, and the brief", () => {
  assert.deepEqual(ROLE_OUTPUT_TOKENS, {
    story_strategist: 600,
    script_writer: 800,
    storyboard_director: 1200,
    visual_prompt_designer: 1200,
    voice_audio_producer: 700,
    video_editor: 400,
    continuity_qa_reviewer: 600,
    cost_controller: 250,
  });
  assert.equal(TEXT_AGENTS.reduce((sum, agent) => sum + ROLE_OUTPUT_TOKENS[agent], 0), 5_750);
  const rowRoles = new Set(["storyboard_director", "visual_prompt_designer", "voice_audio_producer", "video_editor"]);
  for (const agent of TEXT_AGENTS) {
    // Prose roles: the word limit uses 50% to 60% of the cap at about 1.3 tokens per word.
    // Fixed-row roles: the backstop word limit stays at or under 50% of the cap.
    const share = (ROLE_WORD_LIMITS[agent] * 1.3) / ROLE_OUTPUT_TOKENS[agent];
    const ok = rowRoles.has(agent) ? share <= 0.5 : share >= 0.5 && share <= 0.6;
    assert.ok(ok, `${agent} word limit uses ${share.toFixed(2)} of its cap`);
    assert.ok(ROLE_HEADINGS[agent].length >= 1);
  }
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const quote = quoteTextRun({ env: live, taskId: TASK, target: TARGET });
  for (const [index, section] of quote.sections.entries()) {
    const agent = section.agent as (typeof TEXT_AGENTS)[number];
    const prompt = rolePrompt(quote, section, quote.sections.slice(0, index));
    assert.ok(prompt.includes(BRIEF_HEADER));
    assert.ok(prompt.includes(BRIEF_TEXT));
    assert.ok(prompt.includes(`Episode: Chapter 2, "Festival Lights".`));
    assert.ok(prompt.includes(`at most ${ROLE_WORD_LIMITS[agent]} words`));
    assert.ok(prompt.includes(`Headings, in this order: ${ROLE_HEADINGS[agent].join("; ")}.`));
    // No hard-coded Chapter 1 text and no internal task id reaches the model.
    assert.equal(prompt.includes("River Boy"), false);
    assert.equal(prompt.includes("capy-chapters-chapter"), false);
  }
  assert.equal(BRIEF_HEADER, "Owner's brief — the only true facts; do not invent major life events beyond it.");
  const preview = quoteTextRun({ env: {}, taskId: TASK, story: CAPY_PILOT_STORY });
  assert.match(rolePrompt(preview, preview.sections[0], []), /\(no episode chosen\)[\s\S]*\(no brief recorded\)/);
  assert.ok(quote.exactAction.length <= 280);
  assert.ok(quote.exactAction.includes(`target ${TARGET.targetId}`));
  assert.ok(quote.exactAction.includes(`task ${TASK}`));
});

test("a 200 reply that is not kept carries the usage the API reported", async () => {
  const billedOf = async (reply: Record<string, unknown> | string): Promise<unknown> => {
    try {
      await requestClaudeMessage({
        apiKey: SECRET,
        maxTokens: 600,
        system: "plan",
        user: "plan",
        transport: async () => ({ status: 200, body: typeof reply === "string" ? reply : JSON.stringify(reply) }),
      });
    } catch (error) {
      return error;
    }
    return undefined;
  };
  const usage = { input_tokens: 31, output_tokens: 600 };
  const truncated = await billedOf(documentedReply("cut", usage, { stop_reason: "max_tokens" }));
  assert.ok(truncated instanceof TextTruncatedError);
  assert.deepEqual(truncated.billed, { inputTokens: 31, outputTokens: 600 });
  const refused = await billedOf(documentedReply("no", { input_tokens: 31, output_tokens: 4 }, { stop_reason: "refusal" }));
  assert.ok(refused instanceof TextRejectedError);
  assert.equal(refused.message, "the text provider call failed");
  assert.deepEqual(refused.billed, { inputTokens: 31, outputTokens: 4 });
  const malformed = await billedOf(documentedReply("x", { input_tokens: 31, output_tokens: 5 }, { content: [{ type: "tool_use", id: "t", name: "n", input: {} }] }));
  assert.ok(malformed instanceof TextRejectedError);
  assert.deepEqual(malformed.billed, { inputTokens: 31, outputTokens: 5 });
  const otherModel = await billedOf(documentedReply("x", { input_tokens: 31, output_tokens: 5 }, { model: "claude-opus-5-5" }));
  assert.ok(otherModel instanceof TextRejectedError);
  assert.equal(otherModel.message, "the text model is not approved");
  assert.deepEqual(otherModel.billed, { inputTokens: 31, outputTokens: 5 });
  const premium = await billedOf(documentedReply("x", { input_tokens: 31, output_tokens: 5, service_tier: "priority" }));
  assert.ok(premium instanceof TextBudgetError);
  assert.deepEqual(premium.billed, { inputTokens: 31, outputTokens: 5 });
  const unreadable = await billedOf("{not-json");
  assert.ok(unreadable instanceof TextRejectedError);
  assert.equal(unreadable.billed, undefined);
  await assert.rejects(
    requestClaudeMessage({
      apiKey: SECRET,
      maxTokens: 600,
      system: "plan",
      user: "plan",
      transport: async () => ({ status: 529, body: JSON.stringify(documentedReply("x")) }),
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error instanceof TextRejectedError || error instanceof TextTruncatedError || error instanceof TextBudgetError, false);
      return true;
    },
  );
});

test("a refused reply is billed and recorded as a text charge", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-text-refusal-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  let calls = 0;
  try {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "1d1d1d1d-1d1d-4d1d-8d1d"));
    saveTarget(file, "2026-11-15T01:30:00.000Z");
    const env = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
    const transport = async () => {
      calls += 1;
      return { status: 200, body: JSON.stringify(documentedReply("no", { input_tokens: 300, output_tokens: 40 }, { stop_reason: "refusal" })) };
    };
    const runClock = clock("2026-11-15T02:00:00.000Z", "1e1e1e1e-1e1e-4e1e-8e1e");
    const opened = openTextRun(file, { taskId: TASK, clock: runClock, env });
    recordOwnerDecision(file, { responseId: runClock.id(), time: runClock.time, requestId: opened.requestId, decision: "approved" });
    const status = await finishTextRun(file, { requestId: opened.requestId, clock: runClock, env, transport });
    assert.equal(status, "partial");
    assert.equal(calls, 1);
    // 300 x 2 + 40 x 10 = 1,000 micros, recorded rounded up to 0.01 USD.
    const charges = readAll(file).flatMap((record) => record.recordType === "artifact" && record.paid && record.currency === "USD" ? [record] : []);
    assert.deepEqual(charges.map((record) => record.amount), ["0.01"]);
    assert.match(charges[0]?.body ?? "", /Includes 0\.01 USD for a billed reply that was not kept\./);
    const log = readFileSync(file, "utf8");
    assert.equal(log.includes("Claude output"), false);
    assert.equal(log.includes(SECRET), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the episode target record holds number, title, and brief together", () => {
  assert.equal(normalizeBrief("  line one\r\nline two  "), "line one\nline two");
  assert.equal(normalizeBrief("x".repeat(EPISODE_BRIEF_LIMIT + 1)), undefined);
  assert.equal(normalizeTitle("  Festival Lights  "), "Festival Lights");
  assert.equal(normalizeTitle("x".repeat(EPISODE_TITLE_LIMIT)), "x".repeat(EPISODE_TITLE_LIMIT));
  assert.equal(normalizeTitle("x".repeat(EPISODE_TITLE_LIMIT + 1)), undefined);
  assert.equal(normalizeTitle("two\nlines"), undefined);
  assert.equal(normalizeTitle("   "), undefined);
  assert.equal(normalizeEpisodeNumber("2"), 2);
  assert.equal(normalizeEpisodeNumber(999), 999);
  for (const bad of ["0", "1000", "2.5", "-1", "two", "", 0, 2.5]) {
    assert.equal(normalizeEpisodeNumber(bad), undefined, `episode number ${String(bad)}`);
  }
  const good = {
    recordType: "episode_target",
    targetId: TARGET.targetId,
    time: "2026-11-15T01:30:00.000Z",
    taskId: TASK,
    episodeNumber: 2,
    episodeTitle: "Festival Lights",
    brief: BRIEF_TEXT,
  };
  assert.deepEqual(validateRecord(good), good);
  for (const bad of [
    { ...good, episodeNumber: "2" },
    { ...good, episodeNumber: 0 },
    { ...good, episodeTitle: " Festival Lights" },
    { ...good, episodeTitle: "x".repeat(EPISODE_TITLE_LIMIT + 1) },
    { ...good, brief: " padded " },
    { ...good, extra: true },
  ]) {
    assert.throws(() => validateRecord(bad));
  }
  // Older brief-only records stay readable.
  assert.equal(validateRecord({ recordType: "episode_brief", briefId: TARGET.targetId, time: good.time, taskId: TASK, text: "old" }).recordType, "episode_brief");

  const dir = mkdtempSync(join(tmpdir(), "company-text-target-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  try {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "24242424-2424-4424-8424"));
    // The store refuses a target for a task with no video.
    assert.throws(() => append({ ...good }, file), /no earlier video/);
    saveTarget(file, "2026-11-15T01:30:00.000Z");
    const records = readAll(file);
    const targets = records.filter((record) => record.recordType === "episode_target");
    assert.equal(targets.length, 1);
    assert.deepEqual(targets[0], { ...good });
    // Saving the target opened the Chapter 2 task: one video and its goal, no drafts and no paid proposals.
    assert.equal(records.filter((record) => record.recordType === "video" && record.taskId === TASK).length, 1);
    assert.equal(records.some((record) => record.recordType === "artifact" && record.taskId === TASK), false);
    assert.equal(records.some((record) => record.recordType === "approval_request" && record.taskId === TASK), false);
    assert.deepEqual(latestTargetFor(records, TASK), TARGET);
    // The same values again append nothing.
    saveTarget(file, "2026-11-15T01:31:00.000Z", { targetId: "25252525-2525-4525-8525-000000000001" });
    assert.equal(readAll(file).length, records.length);
    // A bad title or number is refused and nothing is written.
    assert.throws(() => saveTarget(file, "2026-11-15T01:32:00.000Z", { episodeTitle: "" }));
    assert.throws(() => saveTarget(file, "2026-11-15T01:32:00.000Z", { episodeNumber: 0 }));
    assert.equal(readAll(file).length, records.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every run needs a saved target, and changing the number, title, or brief invalidates an earlier approval", async () => {
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  for (const env of [{}, live]) {
    const none = quoteTextRun({ env, taskId: TASK, story: "preview" });
    assert.equal(textRunNeedsTarget(none), true);
    const blocked = await runTextRoles({
      quote: none,
      approval: approvalFor(none),
      remainingMicros: 120_000n,
      usedRequestIds: [],
      apiKey: SECRET,
      transport: async () => okBody(),
    });
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.reason, "the episode target is missing");
  }
  const base = quoteTextRun({ env: live, taskId: TASK, target: TARGET });
  assert.equal(textRunNeedsTarget(base), false);
  const variants = [
    { ...TARGET, episodeNumber: 3 },
    { ...TARGET, episodeTitle: "Festival Night" },
    { ...TARGET, brief: `${BRIEF_TEXT} More.` },
  ];
  for (const target of variants) {
    assert.notEqual(quoteTextRun({ env: live, taskId: TASK, target }).packageId, base.packageId);
  }

  const dir = mkdtempSync(join(tmpdir(), "company-text-invalidate-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  let calls = 0;
  const transport = async () => {
    calls += 1;
    return okBody();
  };
  try {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "26262626-2626-4626-8626"));
    // No target saved yet: there is no episode task to run.
    assert.throws(() => openTextRun(file, { taskId: TASK, clock: clock("2026-11-15T01:10:00.000Z", "27272727-2727-4727-8727"), env: live }));
    const changes: Partial<typeof TARGET>[] = [
      { episodeTitle: "Festival Night" },
      { brief: `${BRIEF_TEXT} He likes the rain.` },
      { episodeNumber: 3, episodeTitle: "The Long Road" },
    ];
    for (const [index, change] of changes.entries()) {
      const minute = String(10 + index * 10);
      saveTarget(file, `2026-11-15T02:${minute}:00.000Z`, { targetId: `28282828-2828-4828-8828-00000000000${index}` });
      const runClock = clock(`2026-11-15T02:${minute}:01.000Z`, `29292929-2929-4929-892${index}`);
      const opened = openTextRun(file, { taskId: TASK, clock: runClock, env: live });
      recordOwnerDecision(file, { responseId: runClock.id(), time: runClock.time, requestId: opened.requestId, decision: "approved" });
      saveTarget(file, `2026-11-15T02:${minute}:02.000Z`, { ...change, targetId: `30303030-3030-4030-8030-00000000000${index}` });
      const status = await finishTextRun(file, { requestId: opened.requestId, clock: runClock, env: live, transport });
      assert.equal(status, "blocked", `change ${JSON.stringify(Object.keys(change))}`);
      assert.equal(calls, 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Chapter 1 is published in the channel data and the review page defaults to Chapter 2, Festival Lights", () => {
  const dir = mkdtempSync(join(tmpdir(), "company-text-default-"));
  const file = join(dir, "office.jsonl");
  const old = join(dir, "older.jsonl");
  writeFileSync(file, "");
  writeFileSync(old, "");
  try {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "31313131-3131-4131-8131"));
    const records = readAll(file);
    const episodes = records.flatMap((record) => record.recordType === "ledger" && record.kind === "episode" ? [record] : []);
    assert.deepEqual(episodes.map((episode) => [episode.title, episode.publication, episode.origin]), [
      ["The Last Night at Home", "published", "Made manually outside the system."],
      ["The River Boy", "published", "Made manually outside the system."],
    ]);
    // Onboarding opens no episode task and no paid proposal.
    assert.equal(records.some((record) => record.recordType === "video"), false);
    assert.equal(records.some((record) => record.recordType === "approval_request"), false);
    assert.deepEqual(nextUnpublishedEpisode(records), { episodeNumber: 2, episodeTitle: "Festival Lights" });
    assert.deepEqual(missingPublishedEpisodes(records), []);
    assert.equal(CAPY_CHAPTER_2_TITLE, "Festival Lights");

    // An older log recorded Chapter 1 as a template. The default is still Chapter 2, and the owner can
    // record Chapter 1 as published once; a template entry may be followed by one published entry.
    registerChannel(old, { ...CAPY_CHAPTERS_CHANNEL, time: "2026-11-15T00:00:00.000Z" });
    recordEpisode(old, { entryId: "32323232-3232-4232-8232-000000000001", time: "2026-11-15T00:00:00.000Z", channelId: "capy-chapters", title: "The Last Night at Home", publication: "published", duration: "60.9", origin: "Made manually outside the system.", taskId: "none" });
    recordEpisode(old, { entryId: "32323232-3232-4232-8232-000000000002", time: "2026-11-15T00:00:00.000Z", channelId: "capy-chapters", title: "The River Boy", publication: "template", duration: "none", origin: "Target of the first live text run.", taskId: "capy-chapters-chapter-1" });
    assert.deepEqual(nextUnpublishedEpisode(readAll(old)), { episodeNumber: 2, episodeTitle: "Festival Lights" });
    assert.deepEqual(missingPublishedEpisodes(readAll(old)), ["The River Boy"]);
    assert.deepEqual(recordPublishedEpisodes(old, clock("2026-11-15T00:01:00.000Z", "33333333-3333-4333-8333")), ["The River Boy"]);
    assert.deepEqual(missingPublishedEpisodes(readAll(old)), []);
    assert.throws(() => recordPublishedEpisodes(old, clock("2026-11-15T00:02:00.000Z", "34343434-3434-4434-8434")));
    assert.throws(() => recordEpisode(old, { entryId: "35353535-3535-4535-8535-000000000001", time: "2026-11-15T00:03:00.000Z", channelId: "capy-chapters", title: "The River Boy", publication: "template", duration: "none", origin: "again", taskId: "none" }), /already recorded/);

    // Once Festival Lights is published, the default moves past the known chapters with an empty title.
    recordEpisode(old, { entryId: "36363636-3636-4636-8636-000000000001", time: "2026-11-15T00:04:00.000Z", channelId: "capy-chapters", title: "Festival Lights", publication: "published", duration: "none", origin: "Made manually outside the system.", taskId: "none" });
    assert.deepEqual(nextUnpublishedEpisode(readAll(old)), { episodeNumber: 3, episodeTitle: "" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a resume quote covers only the remaining roles and fits the episode's room", () => {
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const fresh = quoteTextRun({ env: live, taskId: TASK, target: TARGET, roomMicros: 120_000n });
  // Full run: 5,750 out; input up to what fits: (120,000 - 57,500) / 2 = 31,250.
  assert.deepEqual([fresh.maxInputTokens, fresh.maxOutputTokens, fresh.charged, fresh.fits], [31_250, 5_750, "0.12", true]);
  const stored = (agents: readonly string[]): { agent: string; body: string }[] =>
    agents.flatMap((agent) => outputBodies({ text: `Stored ${agent} text.` }, fresh.roleFingerprints[agent] ?? "", "live").map((body) => ({ agent, body })));
  // Story and script done: 6 roles, 6 x 4,000 = 24,000 in, 1,200 + 1,200 + 800 + 500 + 400 + 250 = 4,350 out.
  const six = quoteTextRun({ env: live, taskId: TASK, target: TARGET, outputs: stored(["story_strategist", "script_writer"]), roomMicros: 120_000n });
  assert.deepEqual(six.reused.map((role) => role.agent), ["story_strategist", "script_writer"]);
  assert.deepEqual(six.remaining, ["storyboard_director", "visual_prompt_designer", "voice_audio_producer", "video_editor", "continuity_qa_reviewer", "cost_controller"]);
  assert.deepEqual([six.maxInputTokens, six.maxOutputTokens], [24_000, 4_350]);
  assert.equal(reservedMicros(six.maxInputTokens, six.maxOutputTokens), 91_500n);
  assert.deepEqual([six.ceiling, six.charged, six.fits], ["0.10", "0.10", true]);
  assert.ok(six.exactAction.includes("roles 6 reused 2"));
  // Only the script reused, 0.03 already spent (90,000 micros of room): 7 roles need 4,950 out, so the
  // input reserve shrinks from 28,000 to (90,000 - 49,500) / 2 = 20,250, still above the planned input.
  const seven = quoteTextRun({ env: live, taskId: TASK, target: TARGET, outputs: stored(["script_writer"]), roomMicros: 90_000n });
  assert.deepEqual([seven.remaining.length, seven.maxInputTokens, seven.maxOutputTokens, seven.charged, seven.fits], [7, 20_250, 4_950, "0.09", true]);
  assert.ok(seven.plannedInputTokens <= 20_250);
  assert.ok(reservedMicros(seven.maxInputTokens, seven.maxOutputTokens) <= 90_000n);
  // Too little room left: the reserve would fall under 1,500 input tokens per role, so it does not fit.
  const cramped = quoteTextRun({ env: live, taskId: TASK, target: TARGET, outputs: stored(["script_writer"]), roomMicros: 50_000n });
  assert.equal(cramped.fits, false);
  assert.equal(cramped.shortfallMicros, reservedMicros(cramped.plannedInputTokens, cramped.maxOutputTokens) - 50_000n);
  // Everything done: nothing to run and nothing to charge.
  const done = quoteTextRun({ env: live, taskId: TASK, target: TARGET, outputs: stored([...TEXT_AGENTS]), roomMicros: 120_000n });
  assert.deepEqual([done.remaining.length, done.charged], [0, "0.00"]);
  // Another target, or one role's settings, does not match: nothing from the old target is reused.
  const other = quoteTextRun({ env: live, taskId: TASK, target: { ...TARGET, brief: `${BRIEF_TEXT} More.` }, outputs: stored(["story_strategist"]), roomMicros: 120_000n });
  assert.equal(other.reused.length, 0);
  assert.notEqual(other.roleFingerprints.story_strategist, fresh.roleFingerprints.story_strategist);
});

test("a truncated run keeps its finished roles and the resume runs only the rest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-text-resume-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  const env = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const sent: { agent: string; maxTokens: number; prompt: string }[] = [];
  let truncateOn = "storyboard_director";
  const transport = async (request: { body: string }) => {
    const body = JSON.parse(request.body) as { max_tokens: number; messages: { content: string }[] };
    const prompt = body.messages[0]?.content ?? "";
    const agent = /Role ([a-z_]+):/.exec(prompt)?.[1] ?? "";
    sent.push({ agent, maxTokens: body.max_tokens, prompt });
    if (agent === truncateOn) {
      return { status: 200, body: JSON.stringify(documentedReply("cut", { input_tokens: 1400, output_tokens: body.max_tokens }, { stop_reason: "max_tokens" })) };
    }
    // A real reply never reports more output than max_tokens (cost_controller's cap is 250).
    return { status: 200, body: JSON.stringify(documentedReply(`Kept ${agent} text.`, { input_tokens: 700, output_tokens: Math.min(300, body.max_tokens) })) };
  };
  try {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "41414141-4141-4141-8141"));
    saveTarget(file, "2026-11-15T01:30:00.000Z");
    const firstClock = clock("2026-11-15T02:00:00.000Z", "42424242-4242-4242-8242");
    const first = openTextRun(file, { taskId: TASK, clock: firstClock, env });
    recordOwnerDecision(file, { responseId: firstClock.id(), time: firstClock.time, requestId: first.requestId, decision: "approved" });
    assert.equal(await finishTextRun(file, { requestId: first.requestId, clock: firstClock, env, transport }), "truncated");
    assert.deepEqual(sent.map((call) => call.agent), ["story_strategist", "script_writer", "storyboard_director"]);
    // 700 x 2 + 300 x 10 = 4,400 per kept role, plus 1,400 x 2 + 1,200 x 10 = 14,800 billed: 23,600 -> 0.03.
    const charges = () => readAll(file).flatMap((record) => record.recordType === "artifact" && record.paid && record.currency === "USD" ? [record.amount] : []);
    assert.deepEqual(charges(), ["0.03"]);

    // Resume: the two finished roles are reused and only six roles are quoted and run.
    const resume = currentTextQuote(readAll(file), env, TASK);
    assert.ok(resume);
    assert.deepEqual(resume.reused.map((role) => [role.agent, role.source, role.text]), [
      ["story_strategist", "role", "Kept story_strategist text."],
      ["script_writer", "role", "Kept script_writer text."],
    ]);
    assert.equal(resume.remaining.length, 6);
    assert.equal(textRemainingMicros(readAll(file), TASK), 90_000n);
    // 6 roles: 4,350 out; 24,000 in would need 91,500, so input shrinks to (90,000 - 43,500) / 2 = 23,250.
    assert.deepEqual([resume.maxInputTokens, resume.maxOutputTokens, resume.charged, resume.fits], [23_250, 4_350, "0.09", true]);
    sent.length = 0;
    truncateOn = "none";
    const secondClock = clock("2026-11-15T03:00:00.000Z", "43434343-4343-4343-8343");
    const second = openTextRun(file, { taskId: TASK, clock: secondClock, env });
    assert.equal(second.quote.packageId, resume.packageId);
    recordOwnerDecision(file, { responseId: secondClock.id(), time: secondClock.time, requestId: second.requestId, decision: "approved" });
    assert.equal(await finishTextRun(file, { requestId: second.requestId, clock: secondClock, env, transport }), "complete");
    assert.deepEqual(sent.map((call) => call.agent), resume.remaining);
    assert.deepEqual(sent.map((call) => call.maxTokens), [1200, 1200, 700, 400, 600, 250]);
    // The reused roles are passed forward with the text they actually wrote, not the template.
    assert.ok(sent[0]?.prompt.includes("story_strategist: Kept story_strategist text."));
    assert.ok(sent[0]?.prompt.includes("script_writer: Kept script_writer text."));
    // The finished roles were not written again, and the episode is now complete.
    const parts = (agent: string) => readAll(file).filter((record) => record.recordType === "artifact" && record.agent === agent && record.body.startsWith("Claude output.")).length;
    assert.equal(parts("story_strategist"), 1);
    assert.equal(parts("cost_controller"), 1);
    assert.equal(currentTextQuote(readAll(file), env, TASK)?.remaining.length, 0);
    // 6 x 4,400 = 26,400 -> 0.03 more. The episode total stays inside 0.12.
    assert.deepEqual(charges(), ["0.03", "0.03"]);

    // Each live role's real tokens are in the log, including the billed reply that was not kept.
    const usage = readAll(file).flatMap((record) => record.recordType === "artifact" && record.title === "Token usage" ? [record.body] : []);
    assert.equal(usage.length, 9);
    assert.match(usage[0] ?? "", /^Token usage\. role [0-9a-f]{12}\. story_strategist: input 700 output 300, output cap 600\. kept\.$/);
    assert.match(usage[2] ?? "", /storyboard_director: input 1400 output 1200, output cap 1200\. billed, not kept \(failed: truncated\)\./);
    assert.match(usage[3] ?? "", /storyboard_director: input 700 output 300, output cap 1200\. kept\./);
    assert.equal(readFileSync(file, "utf8").includes(SECRET), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("outputs stored under the older package marker are reused only for roles whose settings did not change", () => {
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const context = { mode: "live" as const, provider: "anthropic", model: ANTHROPIC_MODEL, target: TARGET };
  const legacy = legacyPackageId(context);
  // The older format: trimmed parts, and the first part began with "<title>. ".
  const old = (agent: string, title: string, text: string): { agent: string; body: string }[] => {
    const prefix = `Claude output. package ${legacy}. `;
    const room = 280 - prefix.length;
    const all = `${title}. ${text}`;
    const parts: { agent: string; body: string }[] = [];
    for (let at = 0; at < all.length; at += room) {
      parts.push({ agent, body: (prefix + all.slice(at, at + room)).trim() });
    }
    return parts;
  };
  const outputs = [
    ...old("story_strategist", "Hook", "Hook\n\nA long storyboard under the hook."),
    ...old("script_writer", "Script", "Narration lines with seconds\n\n0-4: \"I was five.\""),
  ];
  const quote = quoteTextRun({ env: live, taskId: TASK, target: TARGET, outputs, roomMicros: 90_000n });
  // story_strategist now has the 3-sentence hook rule, so its old output is not reused. script_writer is.
  assert.deepEqual(quote.reused.map((role) => [role.agent, role.source]), [["script_writer", "legacy"]]);
  assert.equal(quote.reused[0]?.text, "Narration lines with seconds\n\n0-4: \"I was five.\"");
  assert.equal(quote.remaining.includes("story_strategist"), true);
  // Old outputs for another target are not reused.
  const elsewhere = quoteTextRun({ env: live, taskId: TASK, target: { ...TARGET, episodeTitle: "Festival Night" }, outputs, roomMicros: 90_000n });
  assert.equal(elsewhere.reused.length, 0);
});

test("the heavy roles ask for fixed rows and the hook is at most three sentences", () => {
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const quote = quoteTextRun({ env: live, taskId: TASK, target: TARGET });
  const prompt = (agent: string): string => {
    const index = quote.sections.findIndex((section) => section.agent === agent);
    const section = quote.sections[index];
    assert.ok(section);
    return rolePrompt(quote, section, quote.sections.slice(0, index));
  };
  const board = prompt("storyboard_director");
  assert.ok(board.includes("Headings, in this order: Shots; Continuity notes."));
  assert.ok(board.includes("Under Shots, write exactly 8 rows, one per line, numbered 1 to 8, each in this form: # | seconds | character action (max 10 words) | environment motion (max 8 words) | camera (max 4 words) | caption (max 8 words)."));
  const visual = prompt("visual_prompt_designer");
  assert.ok(visual.includes("Under Character reference, at most 50 words. Under Style reference, at most 40 words."));
  assert.ok(visual.includes("Under Shot prompts, write exactly 8 rows, one per line, numbered 1 to 8, each in this form: # | prompt (max 25 words)."));
  const editor = prompt("video_editor");
  assert.ok(editor.includes("Headings, in this order: Timeline."));
  assert.ok(editor.includes("Under Timeline, write exactly 8 rows, one per line, numbered 1 to 8, each in this form: # | in-out seconds | transition (max 4 words) | caption (max 8 words)."));
  const story = prompt("story_strategist");
  assert.ok(story.includes("Under Hook, write a short hook of at most 3 sentences. No shots, camera directions, timings, or storyboard anywhere in this section."));
  // Roles without extra rules get exactly the same prompt lines as before.
  assert.deepEqual(ROLE_FORMAT.script_writer, []);
  assert.equal(prompt("script_writer").includes("exactly 8 rows"), false);
});

test("stored output keeps every space and the heading is not doubled", () => {
  const fingerprint = "abcdef012345";
  // Spaces and line breaks land on part boundaries on purpose.
  const room = 280 - "Claude output. role abcdef012345. part 99/99. ".length;
  const text = `Hook\n\n${"a".repeat(room - 1)} Capy's face${" ".repeat(3)}${"b".repeat(room - 4)}\nfeels safe ${"c".repeat(200)} end`;
  const bodies = outputBodies({ text }, fingerprint, "live");
  assert.ok(bodies.length >= 3);
  for (const [index, body] of bodies.entries()) {
    assert.ok(body.length <= 280);
    assert.ok(body.startsWith(`Claude output. role ${fingerprint}. part ${index + 1}/${bodies.length}. `));
  }
  // The text starts straight after the marker: no "Hook. Hook".
  assert.ok(bodies[0]?.startsWith(`Claude output. role ${fingerprint}. part 1/${bodies.length}. Hook\n\n`));
  assert.equal(bodies.join("").includes("Hook. Hook"), false);
  // Joining the parts gives back the exact text, spaces included.
  const joined = bodies.map((body) => body.replace(/^Claude output\. role [0-9a-f]{12}\. part \d+\/\d+\. /, "")).join("");
  assert.equal(joined, text);
  // The parts survive a round trip through the log unchanged.
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const quote = quoteTextRun({ env: live, taskId: TASK, target: TARGET });
  const outputs = outputBodies({ text }, quote.roleFingerprints.story_strategist ?? "", "live").map((body) => ({ agent: "story_strategist", body }));
  assert.equal(storedOutputs(outputs, { mode: "live", provider: "anthropic", model: ANTHROPIC_MODEL, target: TARGET }).get("story_strategist")?.text, text);
  // An incomplete set of parts is not treated as finished.
  assert.equal(storedOutputs(outputs.slice(0, -1), { mode: "live", provider: "anthropic", model: ANTHROPIC_MODEL, target: TARGET }).has("story_strategist"), false);
});

test("a mock run writes no token-usage lines", async () => {
  const dir = mkdtempSync(join(tmpdir(), "company-text-mock-usage-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  try {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "44444444-4444-4444-8444"));
    saveTarget(file, "2026-11-15T01:30:00.000Z");
    const runClock = clock("2026-11-15T02:00:00.000Z", "45454545-4545-4545-8545");
    const opened = openTextRun(file, { taskId: TASK, clock: runClock, env: {} });
    recordOwnerDecision(file, { responseId: runClock.id(), time: runClock.time, requestId: opened.requestId, decision: "approved" });
    assert.equal(await finishTextRun(file, { requestId: opened.requestId, clock: runClock, env: {} }), "complete");
    const records = readAll(file);
    assert.equal(records.some((record) => record.recordType === "artifact" && record.title === "Token usage"), false);
    assert.ok(records.some((record) => record.recordType === "artifact" && record.body.startsWith("Mock output. role ")));
    assert.equal(currentTextQuote(records, {}, TASK)?.remaining.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the series bible is stored per channel and onboarding saves the Capy Chapters seed", () => {
  const good = { recordType: "series_bible", bibleId: "46464646-4646-4646-8646-000000000001", time: "2026-11-15T01:00:00.000Z", channelId: "capy-chapters", text: "Style: paper-cut." };
  assert.deepEqual(validateRecord(good), good);
  for (const bad of [{ ...good, text: " padded " }, { ...good, text: "x".repeat(SERIES_BIBLE_LIMIT + 1) }, { ...good, text: "" }, { ...good, extra: 1 }]) {
    assert.throws(() => validateRecord(bad));
  }
  assert.equal(normalizeBible("x".repeat(SERIES_BIBLE_LIMIT)), "x".repeat(SERIES_BIBLE_LIMIT));
  const dir = mkdtempSync(join(tmpdir(), "company-bible-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  try {
    // The store refuses a bible for a channel that does not exist yet.
    assert.throws(() => append({ ...good }, file), /no earlier channel/);
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "47474747-4747-4747-8747"));
    const seeded = latestBible(readAll(file), "capy-chapters");
    assert.equal(seeded?.text, CAPY_SERIES_BIBLE);
    assert.ok(CAPY_SERIES_BIBLE.length <= SERIES_BIBLE_LIMIT);
    for (const fact of [
      "cinematic 2.5D paper-cut storybook illustration",
      "Not glossy 3D, not photorealistic, not a generic AI cartoon",
      "teal vest with one brass button, navy shorts",
      "deep forest-green waistcoat with brass buttons, dark charcoal trousers",
      "His face may be shown; he just has no dialogue",
      "clearly different fur shades and clothes",
    ]) {
      assert.ok(CAPY_SERIES_BIBLE.includes(fact), fact);
    }
    // The same text again appends nothing; a changed text becomes the latest bible.
    const before = readAll(file).length;
    recordSeriesBible(file, { bibleId: "48484848-4848-4848-8848-000000000001", time: "2026-11-15T01:10:00.000Z", channelId: "capy-chapters", text: CAPY_SERIES_BIBLE });
    assert.equal(readAll(file).length, before);
    recordSeriesBible(file, { bibleId: "48484848-4848-4848-8848-000000000002", time: "2026-11-15T01:11:00.000Z", channelId: "capy-chapters", text: `${CAPY_SERIES_BIBLE}\nRain: soft paper droplets.` });
    assert.equal(readAll(file).length, before + 1);
    assert.equal(latestBible(readAll(file), "capy-chapters")?.bibleId, "48484848-4848-4848-8848-000000000002");
    assert.throws(() => recordSeriesBible(file, { bibleId: "48484848-4848-4848-8848-000000000003", time: "2026-11-15T01:12:00.000Z", channelId: "capy-chapters", text: "   " }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every role receives the series bible, and a changed bible re-runs only the roles that depend on it", () => {
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const bibleA = { bibleId: "49494949-4949-4949-8949-000000000001", text: CAPY_SERIES_BIBLE };
  const bibleB = { bibleId: "49494949-4949-4949-8949-000000000002", text: `${CAPY_SERIES_BIBLE}\nRain: soft paper droplets.` };
  const quoteA = quoteTextRun({ env: live, taskId: TASK, target: TARGET, bible: bibleA });
  for (const [index, section] of quoteA.sections.entries()) {
    const prompt = rolePrompt(quoteA, section, quoteA.sections.slice(0, index));
    assert.ok(prompt.includes(BIBLE_HEADER), section.agent);
    assert.ok(prompt.includes("teal vest with one brass button"), section.agent);
  }
  const none = quoteTextRun({ env: live, taskId: TASK, target: TARGET });
  assert.match(rolePrompt(none, none.sections[0], []), /\(no series bible saved\)/);
  const quoteB = quoteTextRun({ env: live, taskId: TASK, target: TARGET, bible: bibleB });
  const changed = TEXT_AGENTS.filter((agent) => quoteA.roleFingerprints[agent] !== quoteB.roleFingerprints[agent]);
  assert.deepEqual(changed, ["visual_prompt_designer", "continuity_qa_reviewer"]);
  assert.deepEqual([...BIBLE_ROLES], ["visual_prompt_designer", "continuity_qa_reviewer"]);
  assert.notEqual(quoteA.packageId, quoteB.packageId);
  // Outputs written under bible A: the story is reused under bible B, the visual prompts run again.
  const outputs = ["story_strategist", "visual_prompt_designer"].flatMap((agent) =>
    outputBodies({ text: `Stored ${agent}.` }, quoteA.roleFingerprints[agent] ?? "", "live").map((body) => ({ agent, body })));
  const resumed = quoteTextRun({ env: live, taskId: TASK, target: TARGET, bible: bibleB, outputs });
  assert.deepEqual(resumed.reused.map((role) => role.agent), ["story_strategist"]);
  assert.ok(resumed.remaining.includes("visual_prompt_designer"));
  const same = quoteTextRun({ env: live, taskId: TASK, target: TARGET, bible: bibleA, outputs });
  assert.deepEqual(same.reused.map((role) => role.agent), ["story_strategist", "visual_prompt_designer"]);
});

test("voice_audio_producer returns fixed rows and has room for them", () => {
  const live = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const quote = quoteTextRun({ env: live, taskId: TASK, target: TARGET });
  const index = quote.sections.findIndex((section) => section.agent === "voice_audio_producer");
  const section = quote.sections[index];
  assert.ok(section);
  const prompt = rolePrompt(quote, section, quote.sections.slice(0, index));
  assert.ok(prompt.includes("Headings, in this order: Voice; Lines; Music and sound."));
  assert.ok(prompt.includes("Under Lines, write exactly 8 rows, one per line, numbered 1 to 8, each in this form: # | seconds | narration line | delivery note (max 6 words). Nothing else under Lines."));
  assert.equal(ROLE_OUTPUT_TOKENS.voice_audio_producer, 700);
  // 8 rows of about 32 words, plus voice and music lines, is about 450 tokens: inside 700 (512 seen live).
  assert.ok((ROLE_WORD_LIMITS.voice_audio_producer * 1.3) / ROLE_OUTPUT_TOKENS.voice_audio_producer <= 0.5);
});

test("a run that does not fit the episode's room is refused with the exact shortfall", () => {
  const dir = mkdtempSync(join(tmpdir(), "company-text-shortfall-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  const env = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  try {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "50505050-5050-4050-8050"));
    saveTarget(file, "2026-11-15T01:30:00.000Z", { brief: "x".repeat(1300) });
    // Three roles already written, with realistic lengths, and 0.07 USD already spent on the episode.
    const quote = currentTextQuote(readAll(file), env, TASK);
    assert.ok(quote);
    let n = 0;
    const id = () => `51515151-5151-4151-8151-${(++n).toString(16).padStart(12, "0")}`;
    for (const agent of ["story_strategist", "script_writer", "storyboard_director"]) {
      for (const body of outputBodies({ text: "y".repeat(1500) }, quote.roleFingerprints[agent] ?? "", "live")) {
        append({ recordType: "artifact", artifactId: id(), time: "2026-11-15T02:00:00.000Z", taskId: TASK, channelId: "capy-chapters", stage: "script", agent, title: "Stored", body, paid: false }, file);
      }
    }
    append({ recordType: "artifact", artifactId: id(), time: "2026-11-15T02:00:00.000Z", taskId: TASK, channelId: "capy-chapters", stage: "cost_estimate", agent: "cost_controller", title: "Text run charge", body: "Text charge.", paid: true, amount: "0.07", currency: "USD" }, file);
    assert.equal(textRemainingMicros(readAll(file), TASK), 50_000n);
    const tight = currentTextQuote(readAll(file), env, TASK);
    assert.ok(tight);
    assert.equal(tight.remaining.length, 5);
    assert.equal(tight.maxOutputTokens, 1200 + 800 + 500 + 400 + 250);
    assert.equal(tight.fits, false);
    assert.ok(tight.plannedInputTokens > tight.maxInputTokens);
    assert.equal(tight.shortfallMicros, reservedMicros(tight.plannedInputTokens, tight.maxOutputTokens) - 50_000n);
    assert.throws(() => openTextRun(file, { taskId: TASK, clock: clock("2026-11-15T03:00:00.000Z", "52525252-5252-4252-8252"), env }), /do not fit/);
    assert.equal(readAll(file).some((record) => record.recordType === "approval_request" && record.exactAction.startsWith("Text run")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an owner-approved ceiling applies only to its episode target and stays within what is recorded", () => {
  const dir = mkdtempSync(join(tmpdir(), "company-episode-ceiling-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  const env = { TEXT_RUN_MODE: "live", CAPY_TEXT_RUN_KEY: SECRET };
  const chapter3 = capyEpisodeTask(3);
  try {
    prepareCapyPilot(file, clock("2026-11-15T01:00:00.000Z", "53535353-5353-4353-8353"));
    saveTarget(file, "2026-11-15T01:30:00.000Z");
    saveTarget(file, "2026-11-15T01:31:00.000Z", { targetId: "54545454-5454-4454-8454-000000000003", episodeNumber: 3, episodeTitle: "The Long Road" });
    assert.deepEqual([episodeCeiling(readAll(file), TASK).ceiling, episodeCeiling(readAll(file), chapter3).ceiling], ["0.12", "0.12"]);
    // 0.07 already spent on Chapter 2.
    append({ recordType: "artifact", artifactId: "55555555-5555-4555-8555-000000000001", time: "2026-11-15T02:00:00.000Z", taskId: TASK, channelId: "capy-chapters", stage: "cost_estimate", agent: "cost_controller", title: "Text run charge", body: "Text charge.", paid: true, amount: "0.07", currency: "USD" }, file);
    assert.equal(textRemainingMicros(readAll(file), TASK), 50_000n);

    const override = { overrideId: "56565656-5656-4656-8656-000000000001", time: "2026-11-15T03:00:00.000Z", taskId: TASK, targetId: TARGET.targetId, ceiling: "0.15" };
    // Out of bounds, wrong decider, unknown target, or a target from another task: refused, nothing written.
    const before = readAll(file).length;
    assert.throws(() => recordEpisodeCeiling(file, { ...override, ceiling: "0.11" }));
    assert.throws(() => recordEpisodeCeiling(file, { ...override, ceiling: "1.01" }));
    assert.throws(() => recordEpisodeCeiling(file, { ...override, targetId: "57575757-5757-4757-8757-000000000001" }), /no earlier episode target/);
    assert.throws(() => recordEpisodeCeiling(file, { ...override, taskId: chapter3 }), /does not match its episode target/);
    assert.throws(() => validateRecord({ recordType: "episode_ceiling", ...override, currency: "USD", decidedBy: "agent" }));
    assert.equal(readAll(file).length, before);

    const written = recordEpisodeCeiling(file, override);
    assert.deepEqual(written, { recordType: "episode_ceiling", ...override, currency: "USD", decidedBy: "owner" });
    const limit = episodeCeiling(readAll(file), TASK);
    assert.deepEqual([limit.ceiling, limit.micros, limit.override?.overrideId], ["0.15", 150_000n, override.overrideId]);
    assert.equal(textRemainingMicros(readAll(file), TASK), 80_000n);
    // Other episodes keep 0.12.
    assert.deepEqual([episodeCeiling(readAll(file), chapter3).ceiling, episodeCeiling(readAll(file), chapter3).override], ["0.12", null]);
    assert.equal(textRemainingMicros(readAll(file), chapter3), 120_000n);
    // A quote for Chapter 2 never reserves more than the recorded ceiling leaves.
    const quote = currentTextQuote(readAll(file), env, TASK);
    assert.ok(quote);
    assert.ok(reservedMicros(quote.maxInputTokens, quote.maxOutputTokens) <= 80_000n);
    assert.ok(parseMicros(quote.charged) <= 80_000n);
    assert.ok(70_000n + reservedMicros(quote.maxInputTokens, quote.maxOutputTokens) <= 150_000n);
    // The override is tied to the target: a new target for Chapter 2 goes back to 0.12.
    saveTarget(file, "2026-11-15T04:00:00.000Z", { targetId: "58585858-5858-4858-8858-000000000002", brief: `${BRIEF_TEXT} More.` });
    assert.deepEqual([episodeCeiling(readAll(file), TASK).ceiling, episodeCeiling(readAll(file), TASK).override], ["0.12", null]);
    assert.equal(textRemainingMicros(readAll(file), TASK), 50_000n);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the live starter asks for the key hidden and keeps it in its own window", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const cmd = readFileSync(join(root, "tools", "start-live.cmd"), "utf8");
  const script = readFileSync(join(root, "scripts", "start-live.ps1"), "utf8");
  assert.match(cmd, /powershell\.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0\.\.\\scripts\\start-live\.ps1"/);
  assert.match(script, /Read-Host "CAPY_TEXT_RUN_KEY \(typing is hidden\)" -AsSecureString/);
  assert.match(script, /\$env:Path = "\$nodeDir;" \+ \$env:Path/);
  assert.match(script, /\$env:TEXT_RUN_MODE = "live"/);
  assert.match(script, /Start-Process "\$\(\$Matches\[1\]\)\/"/);
  assert.match(script, /Remove-Item Env:CAPY_TEXT_RUN_KEY/);
  // Never written to disk, the machine or user environment, a transcript, or the screen.
  for (const banned of [/SetEnvironmentVariable/, /Set-Content/, /Out-File/, /Add-Content/, /Start-Transcript/, /sk-ant/, /ANTHROPIC_API_KEY\s*=/, /Write-Host[^\n]*\$key/, /Write-Output[^\n]*\$key/]) {
    assert.doesNotMatch(script, banned);
  }
});
