import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CAPY_LIFE_CHANNEL, CAPY_PILOT_STORY, CAPY_PILOT_TASK, prepareCapyPilot } from "../src/capy-pilot.ts";
import { channelRemainingCents, registerChannel, settleProductionDecision, submitVideo, type ProductionClock } from "../src/content-office.ts";
import { recordOwnerDecision } from "../src/decisions.ts";
import { readAll } from "../src/store.ts";
import {
  resolveTextPreparation,
  TEXT_AGENTS,
  TEXT_PROVIDER_SECRET,
  textSecretConfigured,
  type TextAgentId,
  type TextApproval,
  type TextQuote,
} from "../src/text-agent.ts";
import type { ApprovalRequest } from "../src/types.ts";

const SECRET = "super-secret-value";

function input(agent: TextAgentId, overrides: Partial<Parameters<typeof resolveTextPreparation>[0]> = {}) {
  return {
    agent,
    requestId: "quote-1",
    currency: "JPY",
    secretConfigured: false,
    remainingCents: 400000n,
    ...overrides,
  };
}

function approvalFor(quote: TextQuote): TextApproval {
  return {
    requestId: quote.requestId,
    provider: quote.provider,
    model: quote.model,
    amount: quote.amount,
    currency: quote.currency,
    exactAction: quote.exactAction,
  };
}

test("the mock text adapter is the default for every content role", () => {
  assert.equal(TEXT_AGENTS.length, 8);
  for (const agent of TEXT_AGENTS) {
    const result = resolveTextPreparation(input(agent, { secretConfigured: true }));
    assert.equal(result.adapter, "mock");
    assert.equal(result.connected, false);
    if (result.adapter !== "mock") {
      continue;
    }
    assert.equal(result.quote.provider, "mock-text");
    assert.equal(result.quote.model, "mock-text-1");
    assert.equal(result.quote.amount, "0.00");
    assert.match(result.quote.exactAction, /No provider is called/);
  }
});

test("a missing secret, a changed call, and a stale approval block a real text call", () => {
  const selection = { provider: "example-text", model: "example-1" };
  const missing = resolveTextPreparation(input("script_writer", { selection, quotedAmount: "1.00" }));
  assert.deepEqual(missing, { adapter: "blocked", connected: false, reason: "the text provider secret is missing" });
  assert.equal(JSON.stringify(missing).includes(SECRET), false);

  const configured = textSecretConfigured({ [TEXT_PROVIDER_SECRET]: SECRET });
  assert.equal(configured, true);
  assert.equal(textSecretConfigured({ MODEL_PROVIDER_API_KEY: SECRET }), false);
  assert.equal(String(configured).includes(SECRET), false);
  const preview = resolveTextPreparation(input("script_writer", {
    selection,
    secretConfigured: configured,
    quotedAmount: "1.00",
    approval: {
      requestId: "quote-1",
      provider: selection.provider,
      model: selection.model,
      amount: "1.00",
      currency: "JPY",
      exactAction: "Draft script_writer with example-text example-1 for 1.00 JPY. No provider is called.",
    },
  }));
  assert.equal(preview.adapter, "real");
  assert.equal(preview.connected, false);
  if (preview.adapter !== "real") {
    return;
  }
  const approval = approvalFor(preview.quote);
  assert.equal(JSON.stringify(preview).includes(SECRET), false);

  const stale = resolveTextPreparation(input("script_writer", {
    selection,
    secretConfigured: true,
    quotedAmount: "1.00",
    requestId: "quote-2",
    approval,
  }));
  assert.equal(stale.adapter, "blocked");
  const otherModel = resolveTextPreparation(input("script_writer", {
    selection: { provider: selection.provider, model: "example-2" },
    secretConfigured: true,
    quotedAmount: "1.00",
    approval,
  }));
  assert.equal(otherModel.adapter, "blocked");
  const otherCost = resolveTextPreparation(input("script_writer", {
    selection,
    secretConfigured: true,
    quotedAmount: "2.00",
    approval,
  }));
  assert.equal(otherCost.adapter, "blocked");
  const retry = resolveTextPreparation(input("script_writer", {
    selection,
    secretConfigured: true,
    quotedAmount: "1.00",
    requestId: "quote-3",
    approval,
    remainingCents: 100n,
  }));
  assert.equal(retry.adapter, "blocked");
  assert.equal(retry.adapter === "blocked" ? retry.reason : "", "this text call is not approved");
});

test("a text quote cannot pass a cumulative channel budget", () => {
  const selection = { provider: "example-text", model: "example-1" };
  const first = resolveTextPreparation(input("story_strategist", {
    selection,
    secretConfigured: true,
    quotedAmount: "1.00",
    remainingCents: 100n,
    approval: {
      requestId: "quote-1",
      provider: selection.provider,
      model: selection.model,
      amount: "1.00",
      currency: "JPY",
      exactAction: "Draft story_strategist with example-text example-1 for 1.00 JPY. No provider is called.",
    },
  }));
  assert.equal(first.adapter, "real");
  const second = resolveTextPreparation(input("script_writer", {
    selection,
    secretConfigured: true,
    quotedAmount: "1.00",
    requestId: "quote-2",
    remainingCents: 0n,
    approval: {
      requestId: "quote-2",
      provider: selection.provider,
      model: selection.model,
      amount: "1.00",
      currency: "JPY",
      exactAction: "Draft script_writer with example-text example-1 for 1.00 JPY. No provider is called.",
    },
  }));
  assert.equal(second.adapter, "blocked");
  assert.equal(second.adapter === "blocked" ? second.reason : "", "this quote exceeds the remaining channel budget");

  const dir = mkdtempSync(join(tmpdir(), "company-text-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  try {
    const clock: ProductionClock = {
      time: "2026-11-15T00:00:03.000Z",
      id: (() => {
        let n = 0;
        return () => {
          n += 1;
          return `11111111-1111-4111-8111-${n.toString(16).padStart(12, "0")}`;
        };
      })(),
    };
    registerChannel(file, { ...CAPY_LIFE_CHANNEL, budgetAmount: "1.00", time: "2026-11-15T00:00:00.000Z" });
    submitVideo(file, { taskId: "episode-1", channelId: "capy-chapters", description: "One episode", clock });
    const request = readAll(file).find((record): record is ApprovalRequest => record.recordType === "approval_request");
    assert.ok(request);
    const time = "2026-11-15T00:01:00.000Z";
    recordOwnerDecision(file, {
      responseId: "33333333-3333-4333-8333-000000000001",
      time,
      requestId: request.requestId,
      decision: "approved",
    });
    settleProductionDecision(file, {
      requestId: request.requestId,
      time,
      id: (() => {
        let n = 0;
        return () => {
          n += 1;
          return `44444444-4444-4444-8444-${n.toString(16).padStart(12, "0")}`;
        };
      })(),
    });
    assert.equal(channelRemainingCents(readAll(file), "capy-chapters"), 0n);
    const blocked = resolveTextPreparation(input("cost_controller", {
      selection,
      secretConfigured: true,
      quotedAmount: "0.01",
      remainingCents: channelRemainingCents(readAll(file), "capy-chapters") ?? 0n,
      approval: {
        requestId: "quote-1",
        provider: selection.provider,
        model: selection.model,
        amount: "0.01",
        currency: "JPY",
        exactAction: "Draft cost_controller with example-text example-1 for 0.01 JPY. No provider is called.",
      },
    }));
    assert.equal(blocked.adapter, "blocked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Capy template is explicit and the suite does not call the network", async () => {
  assert.ok(CAPY_PILOT_STORY.length <= 280);
  assert.ok(CAPY_LIFE_CHANNEL.style.length <= 280);
  const dir = mkdtempSync(join(tmpdir(), "company-capy-"));
  const file = join(dir, "office.jsonl");
  writeFileSync(file, "");
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
    calls.push(String(args[0]));
    throw new Error("network");
  }) as typeof fetch;
  try {
    assert.equal(readAll(file).length, 0);
    let n = 0;
    prepareCapyPilot(file, {
      time: "2026-11-15T00:00:00.000Z",
      id: () => {
        n += 1;
        return `12121212-1212-4212-8212-${n.toString(16).padStart(12, "0")}`;
      },
    });
    const records = readAll(file);
    assert.equal(records.some((record) => record.recordType === "channel" && record.channelId === "capy-chapters"), true);
    // Onboarding records the channel and its published episodes. It opens no episode task: the owner
    // chooses the episode on the text-run review page.
    assert.equal(records.some((record) => record.recordType === "video" && record.taskId === CAPY_PILOT_TASK), false);
    assert.equal(records.some((record) => record.recordType === "artifact" && record.body.includes(CAPY_PILOT_STORY)), false);
    assert.deepEqual(
      records.flatMap((record) => record.recordType === "ledger" && record.kind === "episode" ? [`${record.title} ${record.publication}`] : []),
      ["The Last Night at Home published", "The River Boy published"],
    );
    assert.equal(calls.length, 0);
    assert.throws(() => prepareCapyPilot(file, {
      time: "2026-11-15T00:00:01.000Z",
      id: () => "13131313-1313-4313-8313-000000000001",
    }));
    assert.equal(readAll(file).filter((record) => record.recordType === "channel").length, 1);
  } finally {
    globalThis.fetch = original;
    rmSync(dir, { recursive: true, force: true });
  }

  const src = fileURLToPath(new URL("../src/", import.meta.url));
  for (const fileName of readdirSync(src)) {
    if (!fileName.endsWith(".ts")) {
      continue;
    }
    const source = readFileSync(join(src, fileName), "utf8");
    assert.equal(source.includes(SECRET), false);
    assert.doesNotMatch(source, /\bfetch\s*\(|node:https|axios|undici/);
    if (fileName !== "office-server.ts") {
      assert.doesNotMatch(source, /node:http|node:net/);
    }
  }
});
