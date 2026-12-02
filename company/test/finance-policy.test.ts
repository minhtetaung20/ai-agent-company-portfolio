import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { addMoney, moneySummary, renderMoneyPage } from "../src/money.ts";
import { handleUpdates, sendPostFile, sendRenewalCards, type Bot } from "../src/phone-review.ts";
import { checkPolicies, matches, parseFeed, renderPolicyPage, type FeedFetch } from "../src/policy-watch.ts";
import { chargesOf, changeSubscription, nextRenewal, startSubscription, stopSubscription, subscriptions, SubscriptionError } from "../src/subscriptions.ts";
import type { ReviewView } from "../src/review.ts";

function setup(): { dir: string; data: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "finance-"));
  const data = join(dir, "company", "data");
  mkdirSync(data, { recursive: true });
  const log = join(data, "events.jsonl");
  writeFileSync(log, "");
  writeFileSync(join(data, "money-settings.json"), JSON.stringify({ usdToJpy: 150 }));
  return { dir, data, log };
}

test("plans: every monthly charge from the start day, price changes from their date, stop ends the charges", () => {
  const { dir, log } = setup();
  try {
    const claude = startSubscription(log, { provider: "Claude", plan: "Pro", amount: "3000", currency: "JPY", cycle: "monthly", date: "2026-10-31" });
    assert.equal(claude.id, "claude");
    changeSubscription(log, { id: "claude", plan: "Max 5x", amount: "15000", currency: "JPY", date: "2026-11-28" });
    const charges = chargesOf(subscriptions(log)[0]!, "2027-01-31").map((c) => `${c.date} ${c.plan} ${c.amount}`);
    // 31st: November has 30 days, so the charge falls on its last day
    assert.deepEqual(charges, ["2026-10-31 Pro 3000", "2026-11-30 Max 5x 15000", "2026-12-31 Max 5x 15000", "2027-01-31 Max 5x 15000"]);
    assert.equal(nextRenewal(subscriptions(log)[0]!, "2026-12-02"), "2026-12-31");
    startSubscription(log, { provider: "ElevenLabs", plan: "Creator", amount: "11", currency: "USD", cycle: "monthly", date: "2026-11-29" });
    changeSubscription(log, { id: "elevenlabs", plan: "Creator", amount: "22", currency: "USD", date: "2026-12-29" });
    stopSubscription(log, { id: "elevenlabs", date: "2027-01-29" });
    const el = subscriptions(log).find((s) => s.id === "elevenlabs")!;
    assert.deepEqual(chargesOf(el, "2027-03-01").map((c) => `${c.date} ${c.amount}`), ["2026-11-29 11", "2026-12-29 22"]);
    assert.equal(nextRenewal(el, "2026-12-02"), undefined);
    assert.throws(() => startSubscription(log, { provider: "<b>", plan: "x", amount: "1", currency: "JPY", cycle: "monthly", date: "2026-11-01" }), SubscriptionError);
    assert.throws(() => changeSubscription(log, { id: "claude", plan: "x", amount: "-5", date: "2026-12-01" }), /positive/);
    assert.throws(() => stopSubscription(log, { id: "nope", date: "2026-12-01" }), /not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the money page: plans and income month by month, profit, and the budget still counts only variable costs", () => {
  const { dir, log } = setup();
  try {
    startSubscription(log, { provider: "Higgsfield", plan: "Starter", amount: "9", currency: "USD", cycle: "monthly", date: "2026-11-20" });
    addMoney(log, { recordType: "expense", id: "topup-1", date: "2026-11-25", source: "Higgsfield", channel: "", amount: 1500, currency: "JPY", note: "credits" });
    addMoney(log, { recordType: "income", id: "yt-1", date: "2026-12-01", source: "YouTube", channel: "Battle Atlas", amount: 4000, currency: "JPY", note: "" });
    const s = moneySummary(log, "2026-12-20");
    assert.equal(s.planCostMonth, 1350); // $9 at 150
    assert.equal(s.costMonth, 0, "the budget page counts variable costs only");
    assert.equal(s.profitMonth, 4000 - 1350);
    assert.deepEqual(s.months.map((m) => [m.month, m.income, m.plans, m.other, m.net]), [["2026-12", 4000, 1350, 0, 2650], ["2026-11", 0, 1350, 1500, -2850]]);
    assert.deepEqual(s.allTime, { income: 4000, cost: 4200, net: -200 });
    assert.equal(s.plans[0]!.next, "2027-01-20");
    assert.equal(s.plans[0]!.paidYen, 2700);
    const page = renderMoneyPage(s, "tok", "Saved.");
    assert.match(page, /Month by month/);
    assert.match(page, /name="csrfToken" value="tok"/);
    assert.doesNotMatch(renderMoneyPage(s), /csrfToken/, "no forms without a token");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function fakeBot(): { calls: { method: string; payload: unknown }[]; bot: Bot } {
  const calls: { method: string; payload: unknown }[] = [];
  let n = 500;
  return { calls, bot: async (method, payload) => { calls.push({ method, payload }); n += 1; return { ok: true, status: 200, result: { message_id: n } }; } };
}

test("a day before a renewal the phone asks; Same is recorded, Cancelled stops the plan from that day", async () => {
  const { dir, data, log } = setup();
  try {
    writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: "777" }));
    startSubscription(log, { provider: "ElevenLabs", plan: "Creator", amount: "22", currency: "USD", cycle: "monthly", date: "2026-11-29" });
    startSubscription(log, { provider: "Higgsfield", plan: "Starter", amount: "9", currency: "USD", cycle: "monthly", date: "2026-11-29" });
    const noon = new Date("2026-12-28T03:00:00Z"); // 12:00 Japan time, the day before the renewal
    const tg = fakeBot();
    assert.equal(await sendRenewalCards(log, tg.bot, new Date("2026-12-20T03:00:00Z")), 0, "not yet");
    assert.equal(await sendRenewalCards(log, tg.bot, noon), 2);
    assert.equal(await sendRenewalCards(log, tg.bot, noon), 0, "once");
    const keys = readFileSync(join(data, "phone-review.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { key: string; sub: string });
    const press = (id: number, d: string, from = 777) => ({ update_id: id, callback_query: { id: `q${id}`, from: { id: from }, data: d, message: { chat: { id: from }, message_id: 1 } } });
    await handleUpdates(log, tg.bot, [press(1, `p:${keys[0]!.key}:same`), press(2, `p:${keys[1]!.key}:stop`), press(3, `p:${keys[1]!.key}:same`, 999)], noon);
    const subs = subscriptions(log);
    assert.deepEqual(subs.find((s) => s.id === "elevenlabs")!.confirmed, ["2026-12-29"]);
    assert.equal(subs.find((s) => s.id === "higgsfield")!.stopped, "2026-12-29");
    assert.deepEqual(chargesOf(subs.find((s) => s.id === "higgsfield")!, "2027-02-01").map((c) => c.date), ["2026-11-29"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the approved file goes to the phone as a document when it fits Telegram's limit", async () => {
  const { dir, data } = setup();
  try {
    const view = { id: "ba-x-tiktok-1", requestId: "ba-x", platform: "tiktok" } as ReviewView;
    const pkg = join(dir, "content", "battle-atlas", "packages", view.id);
    const tg = fakeBot();
    assert.equal(await sendPostFile(data, tg.bot, "777", view), "missing");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "FINAL.mp4"), Buffer.alloc(1000));
    assert.equal(await sendPostFile(data, tg.bot, "777", view), "sent");
    assert.equal(tg.calls.at(-1)!.method, "sendDocument");
    writeFileSync(join(pkg, "FINAL.mp4"), Buffer.alloc(50 * 1024 * 1024));
    assert.equal(await sendPostFile(data, tg.bot, "777", view), "too-large");
    assert.match(JSON.stringify(tg.calls.at(-1)!.payload), /laptop/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const RSS = `<?xml version="1.0"?><rss><channel><title>Blog</title>
<item><title><![CDATA[Updates to the YouTube Partner Program &amp; monetization]]></title><link>https://blog.youtube/news/ypp-update/</link><pubDate>Mon, 30 Nov 2026 10:00:00 GMT</pubDate></item>
<item><title>A new music feature</title><link>https://blog.youtube/news/music/</link><pubDate>Mon, 30 Nov 2026 09:00:00 GMT</pubDate></item>
<item><title>Bad link policy</title><link>javascript:alert(1)</link></item>
<item><title>Old policy news</title><link>https://blog.youtube/news/old/</link><pubDate>Mon, 01 Jun 2026 09:00:00 GMT</pubDate></item>
</channel></rss>`;
const ATOM = `<feed><entry><title type="html">TikTok &lt;b&gt;Creator Rewards&lt;/b&gt; changes</title><link href="https://news.example.com/a"/><updated>2026-12-01T00:00:00Z</updated></entry></feed>`;

test("policy watch: reads RSS and Atom, keeps new matching headlines once, and tells the phone", async () => {
  const { dir, data, log } = setup();
  try {
    assert.equal(parseFeed(RSS).length, 3, "the javascript: link is dropped");
    assert.equal(parseFeed(ATOM)[0]!.title, "TikTok Creator Rewards changes");
    assert.ok(matches("Updates to the YouTube Partner Program", ["partner program"]));
    const config = { keywords: ["partner program", "policy"], sources: [
      { id: "blog", name: "YouTube Blog", url: "https://blog.youtube/rss/", filter: true },
      { id: "news", name: "News", url: "https://news.example.com/rss", filter: false },
      { id: "down", name: "Down", url: "https://down.example.com/rss", filter: false },
    ] };
    const fetchFeed: FeedFetch = async (url) => {
      if (url.includes("down")) return { ok: false, status: 503, text: async () => "" };
      return { ok: true, status: 200, text: async () => (url.includes("blog") ? RSS : ATOM) };
    };
    const now = new Date("2026-12-02T03:00:00Z");
    const first = await checkPolicies(log, fetchFeed, now, config);
    assert.deepEqual(first.added.map((a) => a.title), ["Updates to the YouTube Partner Program & monetization", "TikTok Creator Rewards changes"]);
    assert.deepEqual(first.failed, ["down"]);
    assert.equal((await checkPolicies(log, fetchFeed, now, config)).added.length, 0, "only new headlines");
    assert.match(readFileSync(join(data, "notify.jsonl"), "utf8"), /Partner Program/);
    const page = renderPolicyPage(data);
    assert.match(page, /could not read: down/);
    assert.doesNotMatch(page, /<b>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
