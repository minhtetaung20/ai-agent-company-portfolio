import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ANTHROPIC_MODEL } from "../src/anthropic-text.ts";
import { analyticsDue, analyze, analyzeDue, parseRetention, parseRetentionCsv, recordMetrics, retentionAt } from "../src/analytics.ts";
import { addComments, classify, decideReply, inboxItems, ruleDraft } from "../src/inbox.ts";
import { readLessons } from "../src/lessons.ts";
import { apiSpendByDay } from "../src/money.ts";
import { createPackage, decide } from "../src/review.ts";
import { startOfficeServer } from "../src/office-server.ts";

const POSTED = new Date("2026-12-04T03:00:00Z");
const LATER = new Date("2026-12-06T03:00:00Z");

function setup(): { dir: string; data: string; events: string; reviewId: string } {
  const dir = mkdtempSync(join(tmpdir(), "ana-"));
  const data = join(dir, "company", "data");
  const content = join(dir, "content", "battle-atlas");
  for (const d of ["drafts", "studio", "voice/ba-a"]) mkdirSync(join(content, d), { recursive: true });
  mkdirSync(data, { recursive: true });
  const events = join(data, "events.jsonl");
  writeFileSync(events, "");
  writeFileSync(join(content, "drafts", "ba-a.mp4"), "x");
  const shots = [
    { number: 1, start: 0, end: 3, media: "map", type: "globe", onScreen: "305,000", prompt: "", narration: "" },
    { number: 2, start: 3, end: 20, media: "image", type: "portrait card", onScreen: "Eulji", prompt: "", narration: "" },
    { number: 3, start: 20, end: 40, media: "map", type: "map arrows", onScreen: "Salsu", prompt: "", narration: "" },
    { number: 4, start: 40, end: 64, media: "map", type: "map zoom", onScreen: "End", prompt: "", narration: "" },
  ];
  writeFileSync(join(content, "studio", "ba-a.json"), JSON.stringify({ requestId: "ba-a", totalSeconds: 64, shots }));
  writeFileSync(join(content, "voice", "ba-a", "timeline.json"), JSON.stringify({ shots: shots.map((s) => ({ number: s.number, start: s.start, end: s.end })) }));
  const pkg = createPackage(data, { requestId: "ba-a", platform: "tiktok", publishAt: "2026-12-05T09:00", caption: "" }, POSTED);
  decide(data, pkg.id, "approved", "", [], POSTED);
  return { dir, data, events, reviewId: pkg.id };
}

test("retention input: typed points and the YouTube Studio CSV", () => {
  assert.deepEqual(parseRetention("0:100, 3:72; 10 55\n1:00 30, junk"), [[0, 100], [3, 72], [10, 55], [60, 30]]);
  assert.deepEqual(parseRetentionCsv("Video position,Absolute audience retention\n0.0,1.0\n0.5,0.4\n1.0,0.2", 60), [[0, 100], [30, 40], [60, 20]]);
  assert.equal(retentionAt([[0, 100], [10, 50]], 5), 75);
});

test("24 hours after posting the numbers are due; the analysis ties drops to shots and teaches the agents", () => {
  const { dir, data, events, reviewId } = setup();
  try {
    assert.equal(analyticsDue(data, new Date("2026-12-05T10:00:00Z")).needNumbers.length, 0);
    assert.equal(analyticsDue(data, LATER).needNumbers[0]?.id, reviewId);
    assert.throws(() => recordMetrics(data, { reviewId: "nope", views: 1, source: "manual" }, LATER), /approved/);
    recordMetrics(data, { reviewId, views: 2000, likes: 150, shares: 12, followersGained: 30, avgWatchSeconds: 15, completionRate: 12, retention: [[0, 100], [3, 52], [20, 45], [40, 20], [64, 12]], countries: { US: 20, MM: 70, JP: 5 }, source: "manual" }, LATER);
    assert.deepEqual(analyticsDue(data, LATER).needAnalysis, [reviewId]);
    const lines = analyzeDue(events, LATER);
    assert.match(lines[0]!, /weak points/);
    const a = analyze(data, reviewId, LATER);
    const text = a.findings.map((f) => f.text).join(" | ");
    assert.match(text, /Hook: only 52% still watching at 3 s/);
    assert.match(text, /Shot 3 \(map arrows, 20-40 s, "Salsu"\) lost 25% of viewers/);
    assert.match(text, /Creator Rewards countries: 25%/);
    assert.match(text, /Per 100 views: likes 7.50, shares 0.60/);
    assert.ok(a.plan.some((p) => /sharper contrast/.test(p)));
    assert.ok(a.plan.some((p) => /map arrows shots like shot 3/.test(p)));
    assert.equal(a.shotDrops.find((d) => d.shot === 2)?.lostPct, 7);
    assert.ok(readLessons(data).some((l) => l.area === "visuals" && /Shot 3/.test(l.text)));
    assert.deepEqual(analyticsDue(data, LATER).needAnalysis, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("comments are sorted; spam, insults and sensitive topics get no draft", () => {
  assert.equal(classify("Great video, thank you!"), "praise");
  assert.equal(classify("Why did the Sui army cross there?"), "question");
  assert.equal(classify("Actually it was 613, not 612"), "correction");
  assert.equal(classify("follow me for free followers www.spam.com"), "spam");
  assert.equal(classify("you are an idiot"), "hostile");
  assert.equal(classify("what about the junta today"), "sensitive");
  assert.equal(classify("ဗီဒီယို ကောင်းလိုက်တာ"), "praise");
  assert.equal(ruleDraft({ kind: "hostile", lang: "en", author: "x" }), "");
  assert.match(ruleDraft({ kind: "praise", lang: "my", author: "x" }), /ကျေးဇူး/);
});

const reply = (text: string) => JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 200, output_tokens: 40 } });

test("inbox: pasted comments get drafts; Claude only when turned on; the owner approves; TikTok replies never point to YouTube", async () => {
  const { dir, data, events } = setup();
  try {
    let calls = 0;
    const transport = async () => {
      calls += 1;
      return { status: 200, body: reply("Thank you! The crossing was at the Salsu River, see https://x.y") };
    };
    const added = await addComments({ eventLog: events, platform: "tiktok", video: "ba-a", text: "Ko Ko: Great video!\nidiot: you are an idiot\nMa Ma: ဘယ်နှစ်မှာ ဖြစ်တာလဲ", today: "2026-12-06", live: true, apiKey: "k", transport, now: () => LATER });
    assert.equal(added.length, 3);
    assert.equal(calls, 0);
    assert.equal(added[1]?.draft, "");
    assert.equal(added[2]?.lang, "my");
    assert.equal((await addComments({ eventLog: events, platform: "tiktok", video: "ba-a", text: "Ko Ko: Great video!", today: "2026-12-06" })).length, 0);
    writeFileSync(join(data, "inbox-settings.json"), JSON.stringify({ live: true }));
    const live = await addComments({ eventLog: events, platform: "youtube", video: "ba-a", text: "Jo: Where was the crossing?", today: "2026-12-06", live: true, apiKey: "k", transport, now: () => LATER });
    assert.equal(calls, 1);
    assert.equal(live[0]?.draftBy, "claude");
    assert.ok(!live[0]!.draft.includes("https://"));
    assert.ok((apiSpendByDay(events).get("2026-12-06") ?? 0) > 0);
    assert.throws(() => decideReply(data, added[0]!.id, "approve", "Watch the full one on YouTube", LATER), /must not point to YouTube/);
    assert.equal(decideReply(data, added[0]!.id, "approve", "Thank you so much!", LATER).status, "approved");
    assert.throws(() => decideReply(data, added[0]!.id, "skip", "", LATER), /already handled/);
    assert.equal(decideReply(data, added[1]!.id, "skip", "", LATER).status, "skipped");
    assert.equal(inboxItems(data).filter((i) => i.status === "new").length, 2);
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

test("the Analytics and Inbox pages work through the office with tokens", async () => {
  const { dir, data, events, reviewId } = setup();
  try {
    const running = await startOfficeServer({ filePath: events, now: () => LATER } as never);
    try {
      const form = { origin: running.origin, "content-type": "application/x-www-form-urlencoded" };
      const token = async (p: string) => /name="csrfToken" value="([^"]+)"/.exec((await call(`${running.origin}${p}`, "GET")).body)?.[1] ?? "";
      const page = await call(`${running.origin}/analytics`, "GET");
      assert.equal(page.status, 200);
      const saved = await call(`${running.origin}/analytics/${reviewId}`, "POST", `csrfToken=${await token("/analytics")}&views=1%2C500&retention=${encodeURIComponent("0:100, 3:80, 64:30")}&countries=${encodeURIComponent("US 60, JP 10")}`, form);
      assert.equal(saved.location, "/analytics?done=1");
      assert.match((await call(`${running.origin}/analytics`, "GET")).body, /Creator Rewards countries: 70%/);
      const added = await call(`${running.origin}/inbox/new`, "POST", `csrfToken=${await token("/inbox")}&platform=tiktok&video=ba-a&comments=${encodeURIComponent("Ko: Love this")}`, form);
      assert.equal(added.location, "/inbox?done=added");
      const id = inboxItems(data)[0]!.id;
      const ok = await call(`${running.origin}/inbox/${id}`, "POST", `csrfToken=${await token("/inbox")}&action=approve&reply=${encodeURIComponent("Thank you!")}`, form);
      assert.equal(ok.location, "/inbox?done=approved");
    } finally {
      await running.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
