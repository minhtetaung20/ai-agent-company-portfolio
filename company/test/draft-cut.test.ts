import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { draftInfo, mapPaths, renderDraftPage, saveDraft, type DraftBoard } from "../src/map-render.ts";
import { startOfficeServer } from "../src/office-server.ts";

const BOARD: DraftBoard = {
  requestId: "ba-test-009",
  topic: "Salsu </script><b>",
  totalSeconds: 64,
  shots: [
    { number: 1, start: 0, end: 3, media: "map", type: "globe", onScreen: "x", prompt: "p", narration: "One two three." },
    { number: 2, start: 3, end: 64, media: "image", type: "portrait card", onScreen: "<img src=x>", prompt: "p", narration: "Four." },
  ],
};
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(40)]);

test("drafts must be MP4 and are saved as drafts/<id>.mp4", () => {
  const dir = mkdtempSync(join(tmpdir(), "draft-"));
  try {
    const paths = { specs: join(dir, "maps"), renders: join(dir, "renders"), drafts: join(dir, "drafts") };
    assert.throws(() => saveDraft(paths, "ba-test-009", Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0, 0])), /not an MP4/);
    assert.throws(() => saveDraft(paths, "../x", MP4), /Bad id/);
    assert.equal(draftInfo(paths, "ba-test-009"), undefined);
    saveDraft(paths, "ba-test-009", MP4);
    assert.equal(draftInfo(paths, "ba-test-009")?.bytes, MP4.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the draft page escapes the storyboard and warns about short videos", () => {
  const page = renderDraftPage(BOARD, undefined, "tok", undefined);
  assert.ok(!page.includes("</script><b>"));
  assert.ok(!page.includes("<img src=x>"));
  assert.match(page, /Length is over 60 s/);
  assert.match(page, /Map shots drawn: 0 of 1/);
  assert.match(renderDraftPage({ ...BOARD, totalSeconds: 50 }, undefined, "tok", undefined), /TikTok videos must be over 60 s/);
  const script = readFileSync(new URL("../public/draft-cut.js", import.meta.url), "utf8");
  assert.equal(/https?:\/\//.test(script), false);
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

test("the office serves the draft page and saves the draft only with its own token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "draft-server-"));
  try {
    const data = join(dir, "company", "data");
    mkdirSync(data, { recursive: true });
    const events = join(data, "events.jsonl");
    writeFileSync(events, "");
    const studio = join(dir, "content", "battle-atlas", "studio");
    mkdirSync(studio, { recursive: true });
    writeFileSync(join(studio, "ba-test-009.json"), JSON.stringify({ ...BOARD, mode: "mock", targetSeconds: 70, counts: { map: 1, image: 1, clip: 0 }, checks: [], creditsUsed: 0 }));
    const running = await startOfficeServer({ filePath: events });
    try {
      const page = await call(`${running.origin}/draft/ba-test-009`, "GET");
      assert.equal(page.status, 200);
      const token = /"token":"([^"]+)"/.exec(page.body)?.[1];
      assert.ok(token);
      assert.equal((await call(`${running.origin}/draft/ba-none`, "GET")).status, 404);
      assert.equal((await call(`${running.origin}/draft-cut.js`, "GET")).status, 200);
      const headers = { origin: running.origin, "content-type": "video/mp4" };
      assert.equal((await call(`${running.origin}/draft/ba-test-009?token=bad`, "POST", MP4, headers)).status, 403);
      assert.equal((await call(`${running.origin}/draft/ba-test-009?token=${token}`, "POST", MP4, { ...headers, origin: "http://evil.example" })).status, 403);
      assert.equal((await call(`${running.origin}/draft/ba-test-009?token=${token}`, "POST", Buffer.from("nope nope nope"), headers)).status, 400);
      assert.equal((await call(`${running.origin}/draft/ba-test-009?token=${token}`, "POST", MP4, headers)).status, 200);
      assert.ok(existsSync(join(mapPaths(events).drafts, "ba-test-009.mp4")));
      const board = await call(`${running.origin}/studio/ba-test-009`, "GET");
      assert.match(board.body, /a draft is saved/);
    } finally {
      await running.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("draft pages report progress and failures to data/render-status.json and the error log", async () => {
  const dir = mkdtempSync(join(tmpdir(), "draft-status-"));
  try {
    const data = join(dir, "company", "data");
    mkdirSync(data, { recursive: true });
    const events = join(data, "events.jsonl");
    writeFileSync(events, "");
    const studio = join(dir, "content", "battle-atlas", "studio");
    mkdirSync(studio, { recursive: true });
    writeFileSync(join(studio, "ba-test-009.json"), JSON.stringify({ ...BOARD, mode: "mock", targetSeconds: 70, counts: { map: 1, image: 1, clip: 0 }, checks: [], creditsUsed: 0 }));
    const running = await startOfficeServer({ filePath: events, port: 0 });
    let token: string | undefined;
    try {
      const page = await call(`${running.origin}/draft/ba-test-009`, "GET");
      token = /"token":"([^"]+)"/.exec(page.body)?.[1];
      const headers = { origin: running.origin, "content-type": "application/json" };
      assert.equal((await call(`${running.origin}/draft/ba-test-009/status?token=bad`, "POST", Buffer.from('{"state":"working","message":"x"}'), headers)).status, 403);
      assert.equal((await call(`${running.origin}/draft/ba-test-009/status?token=${token}`, "POST", Buffer.from('{"state":"hacked","message":"x"}'), headers)).status, 400);
      assert.equal((await call(`${running.origin}/draft/ba-test-009/status?token=${token}`, "POST", Buffer.from('{"state":"working","message":"Putting the draft together: 40%"}'), headers)).status, 204);
      assert.match(readFileSync(join(data, "render-status.json"), "utf8"), /40%/);
      assert.equal((await call(`${running.origin}/draft/ba-test-009/status?token=${token}`, "POST", Buffer.from('{"state":"failed","message":"encoder broke"}'), headers)).status, 204);
      assert.match(readFileSync(join(data, "errors.jsonl"), "utf8"), /encoder broke/);
      assert.doesNotMatch(readFileSync(join(data, "render-tokens.json"), "utf8"), new RegExp(String(token)), "only a hash is kept");
    } finally {
      await running.close();
    }
    // the office restarts while the window is still drawing (D-081 fix): the page's token still works
    const again = await startOfficeServer({ filePath: events });
    try {
      const headers = { origin: again.origin, "content-type": "application/json" };
      assert.equal((await call(`${again.origin}/draft/ba-test-009/status?token=${token}`, "POST", Buffer.from('{"state":"working","message":"Putting the draft together: 60%"}'), headers)).status, 204);
      assert.match(readFileSync(join(data, "render-status.json"), "utf8"), /60%/);
    } finally {
      await again.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
