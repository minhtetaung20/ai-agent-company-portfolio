import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { startOfficeServer } from "../src/office-server.ts";
import { kindOf, parseWeather, placeFrom, weatherUrl, weatherWatcher } from "../src/weather.ts";

test("weather codes map to scene kinds", () => {
  assert.equal(kindOf(0).kind, "clear");
  assert.equal(kindOf(3).kind, "cloudy");
  assert.equal(kindOf(45).kind, "fog");
  assert.equal(kindOf(63).kind, "rain");
  assert.equal(kindOf(81).kind, "rain");
  assert.equal(kindOf(73).kind, "snow");
  assert.equal(kindOf(95).kind, "storm");
});

test("the place comes from the laptop first, then the settings file, rounded to about 1 km", () => {
  const dir = mkdtempSync(join(tmpdir(), "weather-"));
  try {
    const log = join(dir, "events.jsonl");
    assert.deepEqual(placeFrom({ OFFICE_LAT: "35.68951", OFFICE_LON: "139.69171" }, log), { latitude: 35.69, longitude: 139.69 });
    assert.equal(placeFrom({}, log), null);
    writeFileSync(join(dir, "weather-settings.json"), JSON.stringify({ latitude: 34.6937, longitude: 135.5023 }));
    assert.deepEqual(placeFrom({}, log), { latitude: 34.69, longitude: 135.5 });
    assert.deepEqual(placeFrom({ OFFICE_LAT: "999", OFFICE_LON: "1" }, log), { latitude: 34.69, longitude: 135.5 });
    assert.match(weatherUrl({ latitude: 35.69, longitude: 139.69 }), /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?latitude=35\.69&longitude=139\.69&current=/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reply is read safely and a failure keeps the last reading", async () => {
  const now = () => new Date("2026-11-29T00:00:00Z");
  assert.equal(parseWeather({ nope: 1 }, now()), null);
  const ok = { current: { temperature_2m: 6.04, weather_code: 61, cloud_cover: 90, precipitation: 0.4, snowfall: 0, is_day: 0, wind_speed_10m: 12 } };
  assert.deepEqual(parseWeather(ok, now()), { kind: "rain", label: "Light rain", temperatureC: 6, cloudCover: 90, precipitation: 0.4, snowfall: 0, windKmh: 12, isDay: false, fetchedAt: "2026-11-29T00:00:00.000Z" });
  let fail = false;
  const watcher = weatherWatcher({ latitude: 35.69, longitude: 139.69 }, async () => {
    if (fail) throw new Error("offline");
    return { ok: true, json: async () => ok };
  }, now);
  try {
    await watcher.refresh();
    assert.equal(watcher.current()?.kind, "rain");
    fail = true;
    await watcher.refresh();
    assert.equal(watcher.current()?.kind, "rain");
  } finally {
    watcher.stop();
  }
  const none = weatherWatcher(null, async () => { throw new Error("must not be called"); }, now);
  await none.refresh();
  assert.equal(none.current(), null);
});

test("the office puts the weather in its state, and makes no call without a place", async () => {
  const dir = mkdtempSync(join(tmpdir(), "weather-"));
  const file = join(dir, "events.jsonl");
  writeFileSync(file, "");
  let calls = 0;
  const running = await startOfficeServer({ filePath: file, env: {}, weatherFetch: async () => { calls += 1; return { ok: true, json: async () => ({}) }; } });
  try {
    const body = await new Promise<string>((resolve, reject) => {
      get(`${running.origin}/office-state.json`, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => { text += chunk; });
        response.on("end", () => resolve(text));
      }).on("error", reject);
    });
    assert.equal((JSON.parse(body) as { weather: unknown }).weather, null);
    assert.equal(calls, 0);
  } finally {
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
