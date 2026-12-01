import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { audioAssetFile, audioAssets, audioPlan, type AudioAsset } from "../src/assets.ts";

const entry = (id: string, kind: string, file: string, extra: Partial<AudioAsset> = {}): AudioAsset => ({ id, kind, name: id, file, source: "Epidemic", license: "licensed", added: "2026-12-01", usableInVideo: true, ...extra });

test("only licensed music and sounds whose files exist are used; sounds follow the voice timing", () => {
  const root = mkdtempSync(join(tmpdir(), "audio-"));
  try {
    mkdirSync(join(root, "assets", "music"), { recursive: true });
    mkdirSync(join(root, "assets", "sfx"), { recursive: true });
    writeFileSync(join(root, "assets", "music", "a.mp3"), "x");
    writeFileSync(join(root, "assets", "sfx", "w.wav"), "x");
    const registry = [
      entry("music-a", "music", "assets/music/a.mp3"),
      entry("music-missing", "music", "assets/music/none.mp3"),
      entry("music-banned", "music", "assets/music/a.mp3", { usableInVideo: false }),
      entry("music-outside", "music", "../secret.mp3"),
      entry("sfx-whoosh", "sfx", "assets/sfx/w.wav", { tags: ["whoosh"] }),
    ];
    assert.deepEqual(audioAssets("music", registry, root).map((a) => a.id), ["music-a"]);
    assert.equal(audioAssetFile("music-outside", registry, root), undefined);
    assert.equal(audioAssetFile("music-a", registry, root), join(root, "assets/music/a.mp3"));
    const plan = audioPlan("ba-x", [{ number: 1, start: 0, end: 4 }, { number: 3, start: 10, end: 20 }], [{ number: 3, seconds: 5, arrows: [{ start: 1 }, { start: 2.5 }] }], registry, root);
    assert.equal(plan.music?.id, "music-a");
    assert.deepEqual(plan.sfx, [{ id: "sfx-whoosh", start: 12 }, { id: "sfx-whoosh", start: 15 }]);
    assert.deepEqual(audioPlan("ba-x", [], [], [], root), { sfx: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
