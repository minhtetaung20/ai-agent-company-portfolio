import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { renderDraftPage } from "../src/map-render.ts";
import { aiLabel, captionFor, scriptSections } from "../src/packages.ts";
import { createPackage, decide, nextSlot } from "../src/review.ts";
import { startOfficeServer } from "../src/office-server.ts";

const NOW = new Date("2026-12-04T03:00:00Z");
const SCRIPT = `# Battle Atlas: Salsu

## Fact sheet

Sources: Samguk Sagi; Book of Sui

## English narration

Title: How Goguryeo Won
Hook: x
Narration:
1. One.
2. Two.
Caption: In 612 Goguryeo won.
Hashtags: #BattleAtlas #Goguryeo

## Burmese narration

Title:
Goguryeo ဘယ်လိုနိုင်ခဲ့သလဲ

Narration:
1. တစ်။
2. နှစ်၊ သုံး။

Caption:
၆၁၂ မှာ Goguryeo နိုင်ခဲ့တယ်။
`;

function setup(): { dir: string; data: string; events: string; content: string } {
  const dir = mkdtempSync(join(tmpdir(), "pkg-"));
  const data = join(dir, "company", "data");
  const content = join(dir, "content", "battle-atlas");
  for (const d of ["scripts", "drafts", "studio"]) mkdirSync(join(content, d), { recursive: true });
  mkdirSync(data, { recursive: true });
  const events = join(data, "events.jsonl");
  writeFileSync(events, "");
  writeFileSync(join(content, "scripts", "ba-a.md"), SCRIPT);
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64)]);
  writeFileSync(join(content, "drafts", "ba-a.mp4"), mp4);
  writeFileSync(join(content, "drafts", "ba-a.my.mp4"), mp4);
  writeFileSync(join(content, "studio", "ba-a.json"), JSON.stringify({ requestId: "ba-a", topic: "Salsu", totalSeconds: 72, shots: [{ number: 1, start: 0, end: 36, media: "map", type: "globe", onScreen: "", prompt: "", narration: "One." }, { number: 2, start: 36, end: 72, media: "image", type: "card", onScreen: "", prompt: "", narration: "Two." }], counts: { map: 1, image: 1, clip: 0 }, checks: [] }));
  return { dir, data, events, content };
}

test("script sections: English and Burmese titles, lines, captions and sources", () => {
  const { dir, data } = setup();
  try {
    const s = scriptSections(data, "ba-a");
    assert.equal(s.title, "How Goguryeo Won");
    assert.equal(s.myTitle, "Goguryeo ဘယ်လိုနိုင်ခဲ့သလဲ");
    assert.deepEqual(s.myLines, ["တစ်။", "နှစ်၊ သုံး။"]);
    assert.equal(s.sources, "Samguk Sagi; Book of Sui");
    assert.equal(captionFor("facebook", s), "၆၁၂ မှာ Goguryeo နိုင်ခဲ့တယ်။\n\n#BattleAtlas #Goguryeo");
    assert.equal(captionFor("tiktok", s), "In 612 Goguryeo won.\n\n#BattleAtlas #Goguryeo");
    assert.equal(scriptSections(data, "ba-none").myLines.length, 0);
    assert.match(aiLabel(false), /not needed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Facebook uses the Burmese draft; approving builds the posting package", () => {
  const { dir, data, content } = setup();
  try {
    assert.equal(nextSlot(NOW, 21, 30), "2026-12-05T21:30");
    const fb = createPackage(data, { requestId: "ba-a", platform: "facebook", publishAt: nextSlot(NOW, 21, 30), caption: "x" }, NOW);
    assert.equal(fb.video, "ba-a.my.mp4");
    const yt = createPackage(data, { requestId: "ba-a", platform: "youtube_shorts", publishAt: "2026-12-06T06:00", caption: "In 612" }, NOW);
    decide(data, yt.id, "approved", "", [], NOW);
    const pkg = join(content, "packages", yt.id);
    for (const f of ["FINAL.mp4", "caption.txt", "title.txt", "description.txt", "info.txt", "post-steps-my.txt"]) assert.ok(existsSync(join(pkg, f)), f);
    assert.match(readFileSync(join(pkg, "description.txt"), "utf8"), /Sources: Samguk Sagi; Book of Sui/);
    assert.match(readFileSync(join(pkg, "post-steps-my.txt"), "utf8"), /^1\. YouTube app/);
    assert.match(readFileSync(join(pkg, "info.txt"), "utf8"), /2026-12-06 06:00/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Burmese draft page carries the Burmese lines and title, without the English voice", () => {
  const page = renderDraftPage({ requestId: "ba-a", topic: "t", totalSeconds: 72, shots: [] }, undefined, "tok", undefined, undefined, "my", { title: "မြန်မာ <b>", lines: ["တစ်။"] });
  assert.match(page, /"lang":"my"/);
  assert.match(page, /"burmeseLines":\["တစ်။"\]/);
  assert.ok(!page.includes("<b>"));
  assert.match(page, /No YouTube branding/);
  const en = renderDraftPage({ requestId: "ba-a", topic: "t", totalSeconds: 72, shots: [] }, undefined, "tok", undefined, undefined, "en", { title: "x", lines: ["a"] });
  assert.match(en, /"burmeseLines":\[\]/);
  assert.match(en, /"hasBurmese":true/);
});

function call(url: string, method: string, body?: Buffer, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers: { ...headers, ...(body ? { "content-length": String(body.length) } : {}) } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

test("the office saves the Burmese draft as <id>.my.mp4 and serves package files", async () => {
  const { dir, data, events, content } = setup();
  try {
    const running = await startOfficeServer({ filePath: events });
    try {
      const page = await call(`${running.origin}/draft/ba-a?lang=my`, "GET");
      assert.equal(page.status, 200);
      const token = /"token":"([^"]+)"/.exec(page.body)?.[1];
      const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(10, 3)]);
      const saved = await call(`${running.origin}/draft/ba-a?token=${token}&lang=my`, "POST", mp4, { origin: running.origin, "content-type": "video/mp4" });
      assert.equal(saved.status, 200);
      assert.equal(readFileSync(join(content, "drafts", "ba-a.my.mp4")).length, mp4.length);
      const pkg = createPackage(data, { requestId: "ba-a", platform: "tiktok", publishAt: "2026-12-30T09:00", caption: "c" }, new Date());
      decide(data, pkg.id, "approved", "", [], new Date());
      const cap = await call(`${running.origin}/package/${pkg.id}/caption.txt`, "GET");
      assert.equal(cap.body, "c\n");
      assert.equal((await call(`${running.origin}/package/${pkg.id}/..%2F..%2Fsecret`, "GET")).status, 404);
      assert.match((await call(`${running.origin}/review`, "GET")).body, new RegExp(`/package/${pkg.id}/FINAL.mp4`));
    } finally {
      await running.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
