import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { BudgetError, budgetAllows, budgetStatus, readBudget, renderBudgetPage, setMonthlyBudget, validateBudget } from "../src/budget.ts";
import { dailyPaths, planDay } from "../src/daily.ts";
import { addMoney } from "../src/money.ts";
import { startOfficeServer } from "../src/office-server.ts";

function setup(): { dir: string; events: string; data: string } {
  const dir = mkdtempSync(join(tmpdir(), "budget-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const events = join(data, "events.jsonl");
  writeFileSync(events, "");
  return { dir, events, data };
}

test("budget settings are checked", () => {
  assert.equal(validateBudget({ monthlyBudgetYen: 5000 }).yenPerImageShot, null);
  assert.throws(() => validateBudget({ monthlyBudgetYen: -1 }), BudgetError);
  assert.throws(() => validateBudget({ monthlyBudgetYen: 2_000_000 }), BudgetError);
  assert.throws(() => validateBudget({ monthlyBudgetYen: 10.5 }), BudgetError);
  assert.throws(() => validateBudget({ monthlyBudgetYen: 10, yenPerClipShot: "a lot" }), BudgetError);
});

test("the gate: no budget keeps the daily limits, 0 stops, and spending plus the ceiling must fit", () => {
  const { dir, events } = setup();
  try {
    assert.equal(budgetAllows(events, "2026-12-05", 20).ok, true);
    setMonthlyBudget(events, 0);
    assert.equal(budgetAllows(events, "2026-12-05", 1).ok, false);
    setMonthlyBudget(events, 1000);
    assert.equal(readBudget(events)?.monthlyBudgetYen, 1000);
    addMoney(events, { recordType: "expense", id: "hf-1", date: "2026-12-02", source: "Higgsfield", channel: "", amount: 990, currency: "JPY", note: "" });
    assert.equal(budgetAllows(events, "2026-12-05", 5).ok, true);
    const no = budgetAllows(events, "2026-12-05", 20);
    assert.equal(no.ok, false);
    assert.match(no.reason, /¥1,000 would be passed/);
    // last month's spending does not count
    assert.equal(budgetAllows(events, "2027-01-02", 20).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the daily run stops planning when the monthly budget would be passed", () => {
  const { dir, events, data } = setup();
  try {
    writeFileSync(join(data, "daily-settings.json"), JSON.stringify({ scriptsPerDay: 3, maxUsdPerScript: "0.10", dailyCapUsd: "0.50", test: true }));
    const topic = (id: string) => ({ topicId: id, channelKey: "battle-atlas", topic: `Topic ${id}`, facts: "", targetSeconds: 70, approvedBy: "owner" });
    writeFileSync(join(data, "topics.json"), JSON.stringify([topic("a"), topic("b"), topic("c")]));
    // 0.10 USD is 15.5 yen at the default rate: a 40 yen budget fits two scripts, not three
    setMonthlyBudget(events, 40);
    const lines = planDay(dailyPaths(events), "2026-12-05");
    assert.equal(lines.filter((l) => l.startsWith("planned")).length, 2);
    assert.match(lines.at(-1)!, /stopped: the monthly budget/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("status: cost of one video from real records, videos left, and an escaped page", () => {
  const { dir, events, data } = setup();
  try {
    writeFileSync(join(data, "scripts.jsonl"), `${JSON.stringify({ recordType: "script_done", requestId: "ba-x", time: "2026-12-01T00:00:00Z", mode: "live", outputFile: "x", costMicros: "80000" })}\n`);
    setMonthlyBudget(events, 3100);
    const status = budgetStatus(events, "2026-12-05");
    assert.equal(status.set, true);
    assert.equal(status.perVideo[0]?.yen, 12.4);
    assert.equal(status.perVideoComplete, false);
    assert.equal(status.videosLeft, 250);
    assert.equal(status.daysLeft, 27);
    assert.equal(status.suggestedPerDay, 5);
    const page = renderBudgetPage(status, `"><script>x</script>`);
    assert.ok(!page.includes("<script>x"));
    assert.match(page, /about 250 more videos/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function call(url: string, method: string, body?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; location?: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers: { ...headers, ...(body ? { "content-length": String(Buffer.byteLength(body)) } : {}) } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text, ...(typeof res.headers.location === "string" ? { location: res.headers.location } : {}) }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

test("the owner sets the budget on the Budget page; the form needs its token and the office origin", async () => {
  const { dir, events } = setup();
  try {
    const running = await startOfficeServer({ filePath: events });
    try {
      const page = await call(`${running.origin}/budget`, "GET");
      assert.equal(page.status, 200);
      const token = /name="csrfToken" value="([^"]+)"/.exec(page.body)?.[1];
      assert.ok(token);
      const form = { origin: running.origin, "content-type": "application/x-www-form-urlencoded" };
      assert.equal((await call(`${running.origin}/budget`, "POST", `csrfToken=${token}&monthlyBudgetYen=3000`, { ...form, origin: "http://evil.example" })).status, 403);
      const ok = await call(`${running.origin}/budget`, "POST", `csrfToken=${token}&monthlyBudgetYen=3%2C000`, form);
      assert.equal(ok.status, 303);
      assert.equal(ok.location, "/budget?saved=1");
      assert.equal(JSON.parse(readFileSync(join(events, "..", "budget-settings.json"), "utf8")).monthlyBudgetYen, 3000);
      // a token works once
      await call(`${running.origin}/budget`, "POST", `csrfToken=${token}&monthlyBudgetYen=99`, form);
      assert.equal(readBudget(events)?.monthlyBudgetYen, 3000);
    } finally {
      await running.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
