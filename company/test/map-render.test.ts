import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { MapSpecError, assetFile, listRenders, mapPaths, renderMapPage, saveRender, validateMapSpec } from "../src/map-render.ts";
import { startOfficeServer } from "../src/office-server.ts";

const SPEC = {
  requestId: "ba-test-009",
  header: { date: "612 AD", title: "TEST </script><b>" },
  regions: { gog: { color: "blue", polygons: [[[121.8, 39], [125, 44], [129, 44], [126.5, 38.1]]] } },
  shots: [
    { number: 2, seconds: 4, view: "map", tint: ["gog"], camera: [[0, 122, 40.6, 2000, 70]], arrows: [{ path: [[120, 41], [123, 41.2]], color: "red", label: "~1,130,000" }] },
    { number: 1, seconds: 3, view: "globe", camera: [[0, 40, 15, 430], [3, 123, 40, 5000]] },
  ],
};

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(40)]);

// The public portfolio copy leaves out the map data and fonts (licenses); these tests then say so and skip.
const MAP_DATA_SKIP = existsSync(fileURLToPath(new URL("../../assets/maps/maps.json", import.meta.url))) ? false : "map data is not in this copy";

test("map specs are checked before anything is drawn", () => {
  assert.equal(validateMapSpec(SPEC).shots.length, 2);
  const bad = (change: (s: any) => void, pattern: RegExp) => {
    const copy = structuredClone(SPEC) as any;
    change(copy);
    assert.throws(() => validateMapSpec(copy), (e: unknown) => e instanceof MapSpecError && pattern.test(e.message));
  };
  bad((s) => { s.requestId = "../x"; }, /requestId/);
  bad((s) => { s.shots[0].seconds = 99; }, /seconds/);
  bad((s) => { s.shots[0].view = "space"; }, /view/);
  bad((s) => { s.shots[0].camera = [[0, 122, 40, 10, 70]]; }, /distance/);
  bad((s) => { s.shots[1].camera = [[0, 400, 15, 430]]; }, /out of range/);
  bad((s) => { s.shots[0].arrows[0].path = [[120, 41]]; }, /2 to 40 points/);
  bad((s) => { s.shots[0].arrows[0].color = "javascript:x"; }, /colour/);
  bad((s) => { s.shots[0].tint = ["sui"]; }, /unknown region/);
  bad((s) => { s.shots[1].number = 2; }, /unique/);
  bad((s) => { s.shots = []; }, /1 to 150/);
});

test("saved clips must be real video bytes and land as shot-NN files", () => {
  const dir = mkdtempSync(join(tmpdir(), "maps-"));
  try {
    const paths = { specs: join(dir, "maps"), renders: join(dir, "renders"), drafts: join(dir, "drafts") };
    assert.throws(() => saveRender(paths, "ba-test-009", 3, Buffer.from("<html>not video</html>")), /not a video/);
    assert.throws(() => saveRender(paths, "../evil", 3, MP4), /Bad id/);
    assert.throws(() => saveRender(paths, "ba-test-009", 0, MP4), /Bad shot/);
    assert.equal(saveRender(paths, "ba-test-009", 3, MP4).file, "shot-03.mp4");
    const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)]);
    assert.equal(saveRender(paths, "ba-test-009", 12, webm).file, "shot-12.webm");
    assert.deepEqual(listRenders(paths, "ba-test-009").map((c) => c.shot), [3, 12]);
    assert.deepEqual(listRenders(paths, "../x"), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the render page escapes the spec and assets are limited to the map folders", { skip: MAP_DATA_SKIP }, () => {
  const page = renderMapPage(validateMapSpec(SPEC), "tok", []);
  assert.ok(!page.includes("</script><b>"));
  assert.ok(page.includes('src="/map-render.js"'));
  assert.equal(assetFile("maps", "../../package.json"), undefined);
  assert.equal(assetFile("maps", "maps.json")?.contentType, "application/json");
  assert.equal(assetFile("fonts", "Cinzel.ttf")?.contentType, "font/ttf");
  const info = JSON.parse(assetFile("maps", "maps.json")!.body.toString("utf8"));
  for (const part of [info.korea.texture, info.korea.heightmap, info.world.texture, info.eastasia.texture]) assert.ok(assetFile("maps", part), part);
});

test("the renderer script stays local: no outside addresses", () => {
  const script = readFileSync(new URL("../public/map-render.js", import.meta.url), "utf8");
  assert.equal(/https?:\/\//.test(script), false);
  assert.match(script, /from "\/vendor\/three\.module\.js"/);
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

test("the office serves the render page and saves a clip only with its token", { skip: MAP_DATA_SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "maps-server-"));
  try {
    const data = join(dir, "company", "data");
    mkdirSync(data, { recursive: true });
    const events = join(data, "events.jsonl");
    writeFileSync(events, "");
    const paths = mapPaths(events);
    mkdirSync(paths.specs, { recursive: true });
    writeFileSync(join(paths.specs, "ba-test-009.json"), JSON.stringify(SPEC));
    writeFileSync(join(paths.specs, "ba-bad.json"), JSON.stringify({ ...SPEC, requestId: "ba-bad", shots: [] }));
    const running = await startOfficeServer({ filePath: events });
    try {
      const page = await call(`${running.origin}/render/ba-test-009`, "GET");
      assert.equal(page.status, 200);
      const token = /"token":"([^"]+)"/.exec(page.body)?.[1];
      assert.ok(token);
      assert.equal((await call(`${running.origin}/render/ba-missing`, "GET")).status, 404);
      assert.equal((await call(`${running.origin}/render/ba-bad`, "GET")).status, 422);
      assert.equal((await call(`${running.origin}/map-render.js`, "GET")).status, 200);
      assert.equal((await call(`${running.origin}/maps/maps.json`, "GET")).status, 200);
      assert.equal((await call(`${running.origin}/maps/..%2F..%2Fpackage.json`, "GET")).status, 404);
      const headers = { origin: running.origin, "content-type": "video/mp4" };
      assert.equal((await call(`${running.origin}/render/ba-test-009/3?token=wrong`, "POST", MP4, headers)).status, 403);
      assert.equal((await call(`${running.origin}/render/ba-test-009/3?token=${token}`, "POST", MP4, { ...headers, origin: "http://evil.example" })).status, 403);
      assert.equal((await call(`${running.origin}/render/ba-test-009/3?token=${token}`, "POST", MP4, { ...headers, "content-type": "text/html" })).status, 403);
      assert.equal((await call(`${running.origin}/render/ba-test-009/3?token=${token}`, "POST", Buffer.from("hello"), headers)).status, 400);
      const ok = await call(`${running.origin}/render/ba-test-009/3?token=${token}`, "POST", MP4, headers);
      assert.equal(ok.status, 200);
      assert.ok(existsSync(join(paths.renders, "ba-test-009", "shot-03.mp4")));
      assert.equal((await call(`${running.origin}/render/ba-test-009/4?token=${token}`, "POST", MP4, headers)).status, 200);
    } finally {
      await running.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
