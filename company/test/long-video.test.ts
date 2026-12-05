import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { dailyPaths, planDay, validateSettings } from "../src/daily.ts";
import { draftQueue } from "../src/draft-queue.ts";
import { clipSpec, ruleSpec, type Board } from "../src/map-planner.ts";
import { chapterLines, srtFrom } from "../src/packages.ts";
import { longRelease, nextWeekly, notBefore, slotsFor } from "../src/release-plan.ts";
import { LONG_SCRIPT_MAX_USD, parseClipPlan, rolesFor, scriptPrompt, validateScriptRequest, type ScriptRequest, type ScriptRole } from "../src/script-desk.ts";
import { compareScripts, similarityChecks } from "../src/similarity.ts";
import { buildStoryboard, clipBoards, parseChapters } from "../src/video-studio.ts";
import { makeClipVoice, voiceOrder, voicePaths, type VoiceProvider } from "../src/voice.ts";

const LONG: ScriptRequest = { requestId: "ba-fall-668", channelKey: "battle-atlas", topic: "The Fall of Goguryeo (668)", facts: "", targetSeconds: 600, maxUsd: "0.60", approvedBy: "owner", test: true, format: "long" };

// A long script: 110 lines of 5 s, 6 chapters, 6 clips of 15 lines each (about 75 s).
function longSections(): Map<ScriptRole, string> {
  const lines = Array.from({ length: 110 }, (_, i) => `${i + 1}. Line ${i + 1} tells how the war went on.`);
  const chapters = [1, 19, 37, 55, 73, 91].map((l, i) => `Chapter ${i + 1}: Part ${i + 1} | starts at line ${l}`);
  const types = ["globe", "map arrows", "portrait card", "cinematic clip", "map zoom"];
  const shots = Array.from({ length: 110 }, (_, i) => `Shot ${i + 1} | ${i * 5}-${i * 5 + 5} | ${i === 0 ? "globe" : types[i % types.length]} | WORDS ${i + 1} | Goguryeo era fortress on a river, Korean style ${i + 1}`);
  shots[109] = "Shot 110 | 545-600 | map zoom | END | Goguryeo era fortress on a river, Korean style 110";
  const clips = [1, 2, 3, 4, 5, 6].map((n) => `Clip ${n} | lines ${(n - 1) * 18 + 1}-${(n - 1) * 18 + 15} | Hook ${n}: 300,000 men vanished? | Title ${n} | Caption ${n}`);
  return new Map<ScriptRole, string>([
    ["historian", "Who: x"],
    ["scriptwriter", ["Title: The Fall of Goguryeo", "Hook: How did it fall?", "Chapters:", ...chapters, "Narration:", ...lines, "Description: How a kingdom fell.", "Caption: x", "Hashtags: #a"].join("\n")],
    ["shot_planner", shots.join("\n")],
    ["clip_editor", clips.join("\n")],
    ["translator", "Title: x"],
  ]);
}

test("a long request runs 8 to 12 minutes, has its own ceiling, and adds the clip editor", () => {
  assert.equal(validateScriptRequest(LONG).format, "long");
  assert.throws(() => validateScriptRequest({ ...LONG, targetSeconds: 120 }), /8 to 12 minutes/);
  assert.throws(() => validateScriptRequest({ ...LONG, maxUsd: "1.50" }), new RegExp(`at most ${LONG_SCRIPT_MAX_USD}`));
  assert.throws(() => validateScriptRequest({ ...LONG, format: "huge" }), /short or long/);
  assert.deepEqual(rolesFor(LONG), ["historian", "scriptwriter", "shot_planner", "clip_editor", "translator"]);
  assert.deepEqual(rolesFor({}), ["historian", "scriptwriter", "shot_planner", "translator"]);
  const writer = scriptPrompt(LONG, "scriptwriter", new Map());
  assert.match(writer, /Chapters:/);
  assert.match(writer, /narrative arc/);
  assert.match(scriptPrompt(LONG, "clip_editor", new Map()), /65 to 90 seconds/);
  assert.match(scriptPrompt(LONG, "shot_planner", new Map()), /16:9/);
});

test("a long storyboard keeps chapters and clips, and the clips become vertical boards over 60 s", () => {
  const board = buildStoryboard(LONG, longSections(), new Date("2026-12-07T00:00:00Z"));
  assert.equal(board.format, "long");
  assert.equal(board.aspect, "16:9");
  assert.equal(board.totalSeconds, 600);
  assert.equal(board.chapters!.length, 6);
  assert.equal(board.clips!.length, 6);
  assert.deepEqual(board.checks, ["Storyboard OK."]);
  const clips = clipBoards(board, new Date());
  assert.equal(clips.length, 6);
  const c1 = clips[0]!;
  assert.equal(c1.requestId, "ba-fall-668-c1");
  assert.equal(c1.aspect, "9:16");
  assert.equal(c1.parent, "ba-fall-668");
  assert.equal(c1.shots[0]!.narration, "Hook 1: 300,000 men vanished?");
  assert.equal(c1.shots[1]!.sourceShot, 1);
  assert.equal(c1.shots.length, 16);
  assert.ok(c1.totalSeconds > 60);
  assert.equal(c1.shots.at(-1)!.end, c1.totalSeconds);
  assert.deepEqual(parseChapters("Chapter 3: The Siege | starts at line 40"), [{ title: "The Siege", line: 40 }]);
  assert.deepEqual(parseClipPlan("Clip 2 | lines 10-24 | Hook | T | C")[0]!.toLine, 24);
});

test("a long storyboard flags the same picture type too often", () => {
  const sections = longSections();
  sections.set("shot_planner", sections.get("shot_planner")!.replace(/\| (map arrows|portrait card|cinematic clip|map zoom) \|/g, "| map zoom |"));
  const board = buildStoryboard(LONG, sections, new Date());
  assert.ok(board.checks.some((c) => /mix the picture/.test(c)));
});

test("our own earlier scripts: a copied title or opening is flagged, revisions of one video are not", () => {
  const a = "Title: The Fall of Goguryeo\nNarration:\n1. In 668 the last fortress of Goguryeo fell to the Tang army.\n2. It had stood for seven hundred years.";
  const b = "Title: Goguryeo's Fall\nNarration:\n1. In 668 the last fortress of Goguryeo fell to the Tang army.\n2. Nobody expected it.";
  const c = "Title: Admiral Yi at Myeongnyang\nNarration:\n1. Thirteen ships against three hundred.\n2. The tide was turning.";
  assert.ok(compareScripts(a, b).opening > 0.35);
  assert.ok(compareScripts(a, c).opening < 0.1);
  const rec = (id: string, text: string) => ({ recordType: "script_role" as const, requestId: id, role: "scriptwriter" as const, time: "", mode: "live" as const, text, inputTokens: 0, outputTokens: 0, costMicros: "0" });
  const log = [rec("ba-a-1", a), rec("ba-b-2", b), rec("ba-c-3", c), rec("ba-b-2-r1", b)];
  const checks = similarityChecks(log, "ba-b-2");
  assert.equal(checks.length, 2, checks.join(" | ")); // title + opening vs ba-a-1, nothing vs its own revision
  assert.deepEqual(similarityChecks(log, "ba-c-3"), []);
});

test("release plan: YouTube long Sunday 23:00, clips daily on TikTok, three on Shorts, Burmese long on Wednesday", () => {
  const now = new Date("2026-12-07T01:00:00Z"); // Monday 10:00 Japan time
  const sunday = nextWeekly(now, 0, 23, 0);
  assert.equal(sunday, "2026-12-13T23:00");
  const plan = longRelease(sunday, 6);
  assert.equal(plan.facebook, "2026-12-16T21:30");
  assert.deepEqual(plan.tiktok.slice(0, 2), ["2026-12-14T09:00", "2026-12-15T09:00"]);
  assert.deepEqual(plan.shorts, ["2026-12-15T07:00", "2026-12-17T07:00", "2026-12-19T07:00"]);
  const daily = (h: number, m: number) => `2026-12-08T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  assert.deepEqual(slotsFor({ format: "long", lang: "en", now, nextDaily: daily }), [{ platform: "youtube", publishAt: "2026-12-13T23:00" }]);
  assert.deepEqual(slotsFor({ format: "long", lang: "my", youtubeAt: sunday, now, nextDaily: daily }), [{ platform: "facebook", publishAt: "2026-12-16T21:30" }]);
  assert.deepEqual(slotsFor({ format: "clip", lang: "en", clipNumber: 2, youtubeAt: sunday, clipCount: 6, now, nextDaily: daily }), [{ platform: "tiktok", publishAt: "2026-12-15T09:00" }, { platform: "youtube_shorts", publishAt: "2026-12-17T07:00" }]);
  assert.deepEqual(slotsFor({ format: "clip", lang: "en", clipNumber: 5, youtubeAt: sunday, clipCount: 6, now, nextDaily: daily }), [{ platform: "tiktok", publishAt: "2026-12-18T09:00" }]);
  assert.deepEqual(slotsFor({ format: "clip", lang: "my", clipNumber: 1, now, nextDaily: daily }), []);
  assert.deepEqual(slotsFor({ format: "short", lang: "my", now, nextDaily: daily }), [{ platform: "facebook", publishAt: "2026-12-08T21:30" }]);
  // a slot whose review evening has passed moves to a later day at the same time
  assert.equal(notBefore("2026-12-07T09:00", now), "2026-12-08T09:00");
});

test("the draft queue: the long video first, then its clips once their voice exists, then shorts", () => {
  const dir = mkdtempSync(join(tmpdir(), "queue-"));
  try {
    const data = join(dir, "company", "data");
    const studio = join(dir, "content", "battle-atlas", "studio");
    const voice = join(dir, "content", "battle-atlas", "voice");
    mkdirSync(data, { recursive: true });
    mkdirSync(studio, { recursive: true });
    const write = (id: string, board: object) => writeFileSync(join(studio, `${id}.json`), JSON.stringify({ requestId: id, ...board }));
    write("ba-short-1", { createdAt: "2026-12-08T00:00:00Z" });
    write("ba-long", { format: "long", createdAt: "2026-12-07T00:00:00Z" });
    write("ba-long-c2", { parent: "ba-long", clip: { number: 2 } });
    write("ba-long-c1", { parent: "ba-long", clip: { number: 1 } });
    const log = join(data, "events.jsonl");
    assert.deepEqual(draftQueue(log).map((q) => q.id), ["ba-long", "ba-short-1"], "clips wait for their voice");
    for (const id of ["ba-long-c1", "ba-long-c2"]) {
      mkdirSync(join(voice, id), { recursive: true });
      writeFileSync(join(voice, id, "timeline.json"), "{}");
    }
    assert.deepEqual(draftQueue(log).map((q) => `${q.id}:${q.then}`), ["ba-long:my", "ba-long-c1:next", "ba-long-c2:next", "ba-short-1:my"]);
    // voices: long videos and shorts before clips
    const order = voiceOrder(voicePaths(log)).map((v) => v.id);
    assert.deepEqual(order, ["ba-long", "ba-short-1"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a clip's voice reuses the long video's audio and only speaks the hook", () => {
  const dir = mkdtempSync(join(tmpdir(), "clipvoice-"));
  try {
    const paths = voicePaths(join(dir, "company", "data", "events.jsonl"));
    mkdirSync(paths.studio, { recursive: true });
    // a tiny valid WAV (16-bit mono 8 kHz) of n samples
    const wav = (n: number, fill: number) => {
      const b = Buffer.alloc(44 + n * 2);
      b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
      b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
      b.fill(fill, 44);
      return b;
    };
    mkdirSync(join(paths.voice, "ba-long"), { recursive: true });
    writeFileSync(join(paths.voice, "ba-long", "chunk-005.wav"), wav(16000, 1));
    writeFileSync(join(paths.voice, "ba-long", "chunk-006.wav"), wav(8000, 2));
    writeFileSync(join(paths.voice, "ba-long", "timeline.json"), JSON.stringify({ provider: "fake", chunks: [
      { index: 5, shot: 3, text: "Line three.", file: "chunk-005.wav", start: 10, duration: 2, md5: "a" },
      { index: 6, shot: 4, text: "Line four.", file: "chunk-006.wav", start: 12.5, duration: 1, md5: "b" },
    ], shots: [] }));
    writeFileSync(join(paths.studio, "ba-long-c1.json"), JSON.stringify({ requestId: "ba-long-c1", parent: "ba-long", shots: [
      { number: 1, narration: "A hook.", sourceShot: 3 }, { number: 2, narration: "Line three.", sourceShot: 3 }, { number: 3, narration: "Line four.", sourceShot: 4 },
    ] }));
    const spoken: string[] = [];
    const fake: VoiceProvider = { name: "fake", credits: (c) => c.length, make: (items) => { for (const it of items) { spoken.push(it.text); writeFileSync(it.file, wav(4000, 3)); } } };
    const t = makeClipVoice(paths, "ba-long-c1", fake);
    assert.deepEqual(spoken, ["A hook."], "only the hook is spoken");
    assert.equal(t.chunks.length, 3);
    assert.deepEqual(t.chunks.map((c) => c.shot), [1, 2, 3]);
    assert.equal(t.creditsUsed, 1);
    assert.deepEqual(readFileSync(join(paths.voice, "ba-long-c1", "chunk-002.wav")), readFileSync(join(paths.voice, "ba-long", "chunk-005.wav")));
    assert.throws(() => makeClipVoice(paths, "ba-long-c1", { ...fake, name: "windows" }), /same voice/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("maps: a 16:9 board puts notes at the bottom of the wide frame; a clip reuses its long video's maps", () => {
  const shots = [
    { number: 1, start: 0, end: 4, media: "map", type: "globe", onScreen: "KOREA 668", prompt: "p", narration: "n" },
    { number: 2, start: 4, end: 10, media: "map", type: "map arrows", onScreen: "TANG ARMY", prompt: "p", narration: "n" },
  ];
  const wide = ruleSpec({ requestId: "ba-long", topic: "Fall", shots, aspect: "16:9" } as Board);
  assert.deepEqual((wide.shots[0] as unknown as { labels: { screen: number[] }[] }).labels[0]!.screen, [960, 800]);
  const clip: Board = { requestId: "ba-long-c1", topic: "c", parent: "ba-long", shots: [{ ...shots[1]!, number: 1, start: 0, end: 3, sourceShot: 2 }, { ...shots[1]!, number: 2, start: 3, end: 9, sourceShot: 2 }] };
  const spec = clipSpec(clip, wide);
  assert.equal(spec.requestId, "ba-long-c1");
  assert.deepEqual(spec.shots.map((s) => s.number), [1, 2]);
  assert.deepEqual((spec.shots[0] as unknown as { labels: { screen: number[] }[] }).labels[0]!.screen, [540, 1610]);
  assert.equal(spec.shots[0]!.seconds, 3);
});

test("YouTube package: chapter times from the voice and an .srt file", () => {
  const timeline = { shots: [{ number: 1, start: 0 }, { number: 19, start: 95.4 }, { number: 37, start: 201 }, { number: 40, start: 205 }], chunks: [{ text: "Hello there.", start: 0, duration: 1.25 }, { text: "Next.", start: 3661.5, duration: 1 }] };
  assert.deepEqual(chapterLines([{ title: "Rise", line: 1 }, { title: "War", line: 19 }, { title: "Fall", line: 37 }, { title: "Too close", line: 40 }], timeline), ["0:00 Rise", "1:35 War", "3:21 Fall"]);
  assert.deepEqual(chapterLines([{ title: "Only", line: 1 }], timeline), []);
  assert.equal(srtFrom(timeline), "1\n00:00:00,000 --> 00:00:01,250\nHello there.\n\n2\n01:01:01,500 --> 01:01:02,500\nNext.\n");
});

test("the weekly long video is planned on Monday with its own ceiling, inside the daily cap", () => {
  const dir = mkdtempSync(join(tmpdir(), "daily-long-"));
  try {
    const data = join(dir, "data");
    mkdirSync(data);
    const paths = dailyPaths(join(data, "events.jsonl"));
    writeFileSync(paths.settings, JSON.stringify({ scriptsPerDay: 0, maxUsdPerScript: "0.10", dailyCapUsd: "1.00", test: true, longPerWeek: 1, maxUsdPerLong: "0.60" }));
    writeFileSync(paths.topics, JSON.stringify([
      { topicId: "fall-668", channelKey: "battle-atlas", topic: "The Fall of Goguryeo", facts: "", targetSeconds: 600, approvedBy: "owner", format: "long" },
      { topicId: "ansi", channelKey: "battle-atlas", topic: "Siege of Ansi", facts: "", targetSeconds: 600, approvedBy: "owner", format: "long" },
    ]));
    assert.deepEqual(planDay(paths, "2026-12-08"), ["scriptsPerDay is 0: nothing planned"], "Tuesday: no long video");
    assert.deepEqual(planDay(paths, "2026-12-07"), ["planned long video ba-fall-668-20261207 (ceiling 0.60 USD)"]);
    assert.deepEqual(planDay(paths, "2026-12-07").filter((l) => l.startsWith("planned")), [], "once a day");
    const request = JSON.parse(readFileSync(join(paths.requests, "ba-fall-668-20261207.json"), "utf8")) as ScriptRequest;
    assert.equal(request.format, "long");
    assert.deepEqual(planDay(paths, "2026-12-14").filter((l) => l.startsWith("planned")), ["planned long video ba-ansi-20261214 (ceiling 0.60 USD)"]);
    assert.throws(() => validateSettings({ scriptsPerDay: 0, maxUsdPerScript: "0.10", dailyCapUsd: "1.00", test: true, longPerWeek: 3 }), /0, 1 or 2/);
    assert.throws(() => validateSettings({ scriptsPerDay: 0, maxUsdPerScript: "0.10", dailyCapUsd: "1.00", test: true, maxUsdPerLong: "2.00" }), /at most 1.00/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void existsSync;
void utimesSync;

test("real-run fixes: fewer shots than lines drop no line; clip fields lose their labels; clips and chapters follow the lines", async () => {
  const { assignLines, shotForLine, clipBoards } = await import("../src/video-studio.ts");
  const { parseClipPlan, narrationLineCount } = await import("../src/script-desk.ts");
  const lines = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}.`);
  const plan = Array.from({ length: 4 }, (_, i) => ({ number: i + 1, start: i * 5, end: i * 5 + 5 }));
  const shots = assignLines(plan, lines);
  assert.deepEqual(shots.map((s) => s.lines), [[1, 2], [3, 5], [6, 7], [8, 10]]);
  assert.equal(shots.map((s) => s.narration).join(" "), lines.join(" "), "every line is spoken");
  assert.equal(shotForLine(shots, 6)?.number, 3);
  assert.deepEqual(assignLines([{ number: 1 }, { number: 2 }, { number: 3 }], ["a", "b"]).map((s) => [s.narration, s.lines]), [["a", [1, 1]], ["b", [2, 2]], ["", undefined]]);
  const clips = parseClipPlan("Clip 1 | lines 3-7 | hook: A trap. | title: The Trap | caption: It worked.");
  assert.deepEqual([clips[0]!.hook, clips[0]!.title, clips[0]!.caption], ["A trap.", "The Trap", "It worked."]);
  assert.equal(narrationLineCount("Title: X\nNarration:\n1. One.\n2. Two.\nDescription: d"), 2);
  const long = { requestId: "ba-l", topic: "t", format: "long", aspect: "16:9", clips, chapters: [], mode: "mock", provider: "mock", createdAt: "", targetSeconds: 20, totalSeconds: 20, shots: shots.map((s) => ({ ...s, type: "map zoom", media: "map", onScreen: "", prompt: "" })), counts: { map: 4, image: 0, clip: 0 }, checks: [], creditsUsed: 0 };
  const [clip] = clipBoards(long as never, new Date());
  assert.deepEqual(clip!.shots.slice(1).map((s) => s.sourceShot), [2, 3], "lines 3-7 are carried by shots 2 (3-5) and 3 (6-7)");
});
