// Rehearsal (D-077): the whole night-run path, end to end, in a throwaway copy of the company with no paid
// call and no real data touched. It plans a long video, writes its script with a stand-in for Claude (well
// formed texts, so every parser and check runs for real), builds the long and clip storyboards, the map
// specs and a quiet stand-in voice, starts a real office on its own port, sends each draft through the same
// upload the draft window uses (a placeholder video unless a rendered one is given), lets the review slots be
// filled, approves every video with the phone buttons (a stand-in Telegram) and checks the posting packages.
// It prints one line per step and exits 1 if any step failed.
//
//   node --experimental-strip-types company/src/rehearsal.ts [--keep] [--day 2026-12-07]
//
// Nothing here reads a key, calls Anthropic, ElevenLabs, Higgsfield or Telegram, or writes outside the temp
// folder (shown at the end with --keep).

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ANTHROPIC_MODEL, type AnthropicTransport } from "./anthropic-text.ts";
import { dailyPaths, planDay } from "./daily.ts";
import { planMaps, mapPlannerPaths } from "./map-planner.ts";
import { handleUpdates, sendCards, type Bot } from "./phone-review.ts";
import { reviewViews } from "./review.ts";
import { runScriptRequest, validateScriptRequest } from "./script-desk.ts";
import { mockAll, studioPaths } from "./video-studio.ts";
import { makeClipVoice, makeVoice, voiceOrder, voicePaths, type VoiceProvider } from "./voice.ts";

const LINES = 120; // 600 s at about 5 s a line
const CHAPTER_STARTS = [1, 21, 41, 61, 81, 101];
const CHAPTER_NAMES = ["A Kingdom of Fortresses", "The Tang Alliance", "The Brothers Divide", "The Fall of the Frontier", "The Siege of Pyongyang", "What Was Lost"];
const CLIPS = [[2, 17], [22, 37], [42, 57], [62, 77], [82, 97], [102, 117]] as const;
const SUBJECTS = ["the Goguryeo defenders", "the Tang generals", "the Silla envoys", "the mountain garrisons", "the court at Pyongyang", "the northern scouts", "the river boatmen", "the old king's sons"];
const ACTIONS = ["watched the passes", "sent urgent letters", "counted the grain", "rebuilt the walls", "argued about surrender", "marched through the snow", "burned the bridges", "waited for spring"];
const PLACES = ["near the Liao River", "beyond Ansi fortress", "below the eastern hills", "along the Yalu", "inside the capital", "at the border towns", "across the plain", "by the coast"];
const TYPES = ["map zoom", "portrait card", "cinematic clip", "map arrows", "paper-cutout animation"];

function narrationLine(i: number): string {
  // about 12 words, different on every line (the voice check flags duplicates)
  return `In ${600 + i}, ${SUBJECTS[i % 8]} ${ACTIONS[(i * 3) % 8]} ${PLACES[(i * 5) % 8]}.`;
}

export function rehearsalTexts(): Record<string, string> {
  const narration = Array.from({ length: LINES }, (_, k) => `${k + 1}. ${narrationLine(k + 1)}`);
  const chapters = CHAPTER_STARTS.map((start, k) => `Chapter ${k + 1}: ${CHAPTER_NAMES[k]} | starts at line ${start}`);
  const shots: string[] = [];
  let t = 0;
  for (let i = 1; i <= LINES; i += 1) {
    const type = i === 1 ? "globe" : CHAPTER_STARTS.includes(i) ? "chapter card" : TYPES[i % TYPES.length]!;
    shots.push(`Shot ${i} | ${t}-${t + 5} | ${type} | Goguryeo scene ${i} | Seventh-century Korean peninsula, Goguryeo kingdom, scene ${i}, painted documentary style`);
    t += 5;
  }
  const clips = CLIPS.map(([a, b], k) => `Clip ${k + 1} | lines ${a}-${b} | How did ${SUBJECTS[k]} change everything? | The Fall of Goguryeo, part ${k + 1} | One kingdom, ${k + 2} armies and a winter that decided it.`);
  return {
    historian: ["Who:", "Goguryeo, Tang China and Silla.", "When and where:", "668, northern Korea and Manchuria.", "Background:", "Decades of war.", "Forces:", "Large armies (traditional).", "Commanders:", "Yeon Namsaeng; Li Ji; Kim Yusin.", "What happened:", ...Array.from({ length: 12 }, (_, k) => `${k + 1}. Beat ${k + 1} of the war.`), "Turning point:", "The succession split.", "Aftermath:", "Goguryeo ended.", "Why it matters:", "It reshaped Korea.", "Uncertain points:", "Army sizes.", "Sources:", "Samguk Sagi; Old Book of Tang; New Book of Tang"].join("\n"),
    scriptwriter: ["Title: The Fall of Goguryeo: How 700 Years Ended in 668", "Thumbnail: 700 YEARS GONE", "Hook:", narration[0]!, narration[1]!, "Chapters:", ...chapters, "Narration:", ...narration, "Description: How the kingdom of fortresses fell after seven centuries. The war, the split and the siege.", "Caption: Seven hundred years of Goguryeo ended in one campaign.", "Hashtags: #history #korea #goguryeo #tang #documentary"].join("\n"),
    shot_planner: shots.join("\n"),
    clip_editor: clips.join("\n"),
    translator: ["Title: ဂိုဂူရီယို ကျဆုံးခြင်း", "Chapters:", ...CHAPTER_NAMES.map((_, k) => `Chapter ${k + 1}: အခန်း ${k + 1} | starts at line ${CHAPTER_STARTS[k]}`), "Narration:", ...Array.from({ length: LINES }, (_, k) => `${k + 1}. ခုနှစ် ${601 + k} မှာ ဂိုဂူရီယို ခံတပ်တွေ ဆက်ပြီး ကာကွယ်ကြတယ် (${k + 1})။`), "Caption: နှစ်ပေါင်း ၇၀၀ ကြာ နိုင်ငံ တစ်ခု ကျဆုံးခဲ့ပုံ။"].join("\n"),
  };
}

// A stand-in for Claude: the same reply shape the API returns, with the texts above.
export function rehearsalTransport(): AnthropicTransport {
  const texts = rehearsalTexts();
  const titles: Record<string, string> = { historian: "Fact sheet", scriptwriter: "English narration", shot_planner: "Shot plan", clip_editor: "Clip plan", translator: "Burmese narration" };
  return async (call) => {
    const prompt = (JSON.parse(call.body) as { messages: { content: string }[] }).messages[0]!.content;
    const role = Object.keys(texts).find((r) => prompt.includes(`Section: ${titles[r]}.`)) ?? "historian";
    return { status: 200, body: JSON.stringify({ model: ANTHROPIC_MODEL, stop_reason: "end_turn", content: [{ type: "text", text: texts[role] }], usage: { input_tokens: 500, output_tokens: 300 } }) };
  };
}

// A quiet stand-in voice: one WAV per chunk, as long as the words would take to say (2.5 words a second
// unless told otherwise; each file has its own pitch so the duplicate check does not fire).
export function rehearsalVoice(wordsPerSecond = 2.5): VoiceProvider {
  return {
    name: "rehearsal",
    credits: () => 0,
    make(items) {
      for (const [k, item] of items.entries()) {
        const words = item.text.split(/\s+/).filter((w) => w !== "").length;
        const seconds = Math.max(0.8, words / wordsPerSecond);
        const rate = 16000;
        const samples = Math.round(seconds * rate);
        const wav = Buffer.alloc(44 + samples * 2);
        wav.write("RIFF", 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write("WAVE", 8); wav.write("fmt ", 12);
        wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
        wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
        for (let s = 0; s < samples; s += 1) wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * (180 + (k % 50) * 3) * s) / rate) * 300), 44 + s * 2);
        mkdirSync(dirname(item.file), { recursive: true });
        writeFileSync(item.file, wav);
      }
    },
  };
}

// The smallest MP4 header the upload accepts ("ftyp" box), standing in for a rendered draft.
const PLACEHOLDER_MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.from([0, 0, 2, 0]), Buffer.from("isomiso2"), Buffer.alloc(4096)]);

type Step = { name: string; ok: boolean; detail: string };

export async function rehearse(options: { root?: string; day?: string; video?: Buffer; voiceWordsPerSecond?: number; log?: (line: string) => void } = {}): Promise<{ steps: Step[]; root: string }> {
  const say = options.log ?? (() => undefined);
  const repo = fileURLToPath(new URL("../..", import.meta.url));
  const root = options.root ?? mkdtempSync(join(tmpdir(), "company-rehearsal-"));
  const steps: Step[] = [];
  const step = (name: string, ok: boolean, detail: string): void => {
    steps.push({ name, ok, detail });
    say(`${ok ? "OK  " : "FAIL"} ${name}: ${detail}`);
  };
  // A throwaway company: the code's rules and assets, an empty data folder.
  mkdirSync(join(root, "company"), { recursive: true });
  for (const part of ["rules", "public"]) cpSync(join(repo, "company", part), join(root, "company", part), { recursive: true });
  const data = join(root, "company", "data");
  mkdirSync(data, { recursive: true });
  const eventLog = join(data, "events.jsonl");
  writeFileSync(eventLog, "");
  writeFileSync(join(data, "notify-settings.json"), JSON.stringify({ enabled: true, chatId: "1000001" }));
  const day = options.day ?? "2026-12-07"; // a Monday: the long video's planning day
  const now = new Date(`${day}T03:00:00Z`); // 12:00 in Japan

  // 1. plan
  const paths = dailyPaths(eventLog);
  writeFileSync(paths.settings, JSON.stringify({ scriptsPerDay: 0, maxUsdPerScript: "0.10", dailyCapUsd: "1.00", test: true, longPerWeek: 1, maxUsdPerLong: "0.60" }));
  writeFileSync(paths.topics, JSON.stringify([{ topicId: "fall-668", channelKey: "battle-atlas", topic: "The Fall of Goguryeo", facts: "", targetSeconds: 600, approvedBy: "owner", format: "long" }]));
  const planned = planDay(paths, day);
  const requests = existsSync(paths.requests) ? readdirSync(paths.requests).filter((n) => n.endsWith(".json")) : [];
  step("plan", requests.length === 1, planned.join("; "));
  if (requests.length !== 1) return { steps, root };
  const id = requests[0]!.slice(0, -5);

  // 2. script (stand-in Claude, the live code path)
  const request = validateScriptRequest(JSON.parse(readFileSync(join(paths.requests, requests[0]!), "utf8")));
  const scriptsDir = join(root, "content", "battle-atlas", "scripts");
  const written = await runScriptRequest({ request, logFile: join(data, "scripts.jsonl"), outputDir: scriptsDir, live: true, apiKey: "rehearsal", transport: rehearsalTransport(), now: () => now });
  step("script", written.status === "done", `${written.status}${written.reason ? ` — ${written.reason}` : ""}`);

  // 3. storyboards
  const studio = await mockAll(studioPaths(eventLog), now);
  const boards = existsSync(studioPaths(eventLog).output) ? readdirSync(studioPaths(eventLog).output).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)) : [];
  const board = boards.includes(id) ? (JSON.parse(readFileSync(join(studioPaths(eventLog).output, `${id}.json`), "utf8")) as { checks: string[]; totalSeconds: number; chapters?: unknown[]; clips?: unknown[] }) : undefined;
  const clipIds = boards.filter((b) => b.startsWith(`${id}-c`));
  step("storyboards", board !== undefined && clipIds.length === 6, `${board ? `${board.totalSeconds} s, ${board.chapters?.length ?? 0} chapters, ${clipIds.length} clips; checks: ${board.checks.join(" ")}` : studio.join("; ")}`);
  if (board === undefined) return { steps, root };

  // 4. map specs (no Claude: built from the storyboard)
  const mapLines: string[] = [];
  let mapOk = true;
  for (const one of [id, ...clipIds]) {
    const r = await planMaps({ paths: mapPlannerPaths(eventLog), id: one, eventLog, today: day, live: false });
    if (r.status !== "made" && r.status !== "rules" && r.status !== "kept") mapOk = false;
    mapLines.push(`${one}: ${r.status}`);
  }
  step("map specs", mapOk, mapLines.join(", "));

  // 5. voice (quiet stand-in): the long video first, then the clips reuse its chunks
  const vp = voicePaths(eventLog);
  const voiceLines: string[] = [];
  let voiceOk = true;
  for (const { id: one, clip } of voiceOrder(vp)) {
    try {
      const tl = clip ? makeClipVoice(vp, one, rehearsalVoice(options.voiceWordsPerSecond), now) : makeVoice(vp, one, rehearsalVoice(options.voiceWordsPerSecond), now);
      voiceLines.push(`${one} ${tl.totalSeconds.toFixed(0)} s`);
    } catch (error) {
      voiceOk = false;
      voiceLines.push(`${one}: ${error instanceof Error ? error.message : "failed"}`);
    }
  }
  step("voice", voiceOk && voiceLines.length === 7, voiceLines.join(", "));

  // 6. drafts through a real office (same upload as the draft window) → review slots
  const { startOfficeServer } = await import("./office-server.ts");
  const office = await startOfficeServer({ filePath: eventLog, now: () => now, env: {} });
  const draftLines: string[] = [];
  let draftOk = true;
  try {
    const get = globalThis["fetch"] as typeof fetch;
    for (const one of [id, ...clipIds]) {
      for (const lang of one === id ? ["en", "my"] : ["en"]) {
        const page = await get(`${office.origin}/draft/${one}${lang === "my" ? "?lang=my" : ""}`);
        const html = await page.text();
        const token = /[?&]token=([A-Za-z0-9_-]+)/.exec(html)?.[1] ?? /"token"\s*:\s*"([A-Za-z0-9_-]+)"/.exec(html)?.[1] ?? /data-token="([A-Za-z0-9_-]+)"/.exec(html)?.[1];
        if (page.status !== 200 || token === undefined) {
          draftOk = false;
          draftLines.push(`${one}/${lang}: draft page ${page.status}${token === undefined ? ", no upload token" : ""}`);
          continue;
        }
        const saved = await get(`${office.origin}/draft/${one}?token=${token}${lang === "my" ? "&lang=my" : ""}`, { method: "POST", headers: { "content-type": "video/mp4", origin: office.origin }, body: new Uint8Array(options.video ?? PLACEHOLDER_MP4) });
        if (saved.status !== 200) {
          draftOk = false;
          draftLines.push(`${one}/${lang}: upload ${saved.status}`);
        }
      }
    }
  } finally {
    await office.close();
  }
  const views = reviewViews(data, now);
  const byPlatform = views.reduce<Record<string, number>>((acc, v) => ({ ...acc, [v.platform]: (acc[v.platform] ?? 0) + 1 }), {});
  const errors = existsSync(join(data, "errors.jsonl")) ? readFileSync(join(data, "errors.jsonl"), "utf8").trim().split("\n").filter((l) => l !== "") : [];
  // expected (playbook 2.2): 1 YouTube long, 1 Facebook Burmese long, 6 TikTok clips, 3 Shorts
  const expected = { youtube: 1, facebook: 1, tiktok: 6, youtube_shorts: 3 } as Record<string, number>;
  const slotsOk = Object.entries(expected).every(([p, n]) => (byPlatform[p] ?? 0) === n);
  step("drafts to review", draftOk && slotsOk && errors.length === 0, `${views.length} waiting: ${Object.entries(byPlatform).map(([p, n]) => `${p} ${n}`).join(", ")}${draftLines.length ? `; ${draftLines.join("; ")}` : ""}${errors.length ? `; errors: ${errors.map((e) => (JSON.parse(e) as { message: string }).message).join(" | ").slice(0, 600)}` : ""}`);

  // 7. phone review: every card sent, every video approved with the button, packages built
  const calls: { method: string; payload: unknown }[] = [];
  let n = 1000;
  const bot: Bot = async (method, payload) => {
    calls.push({ method, payload });
    n += 1;
    return { ok: true, status: 200, result: { message_id: n } };
  };
  const later = new Date(now.getTime() + 11 * 60_000); // a card without a phone preview waits 10 minutes for one
  const sent = await sendCards(eventLog, bot, later);
  const cardFile = join(data, "phone-review.jsonl");
  const cards = (existsSync(cardFile) ? readFileSync(cardFile, "utf8") : "").trim().split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as { type: string; key?: string }).filter((r) => r.type === "card");
  await handleUpdates(eventLog, bot, cards.map((c, k) => ({ update_id: k + 1, callback_query: { id: `q${k}`, from: { id: 1000001 }, data: `a:${c.key}`, message: { chat: { id: 1000001 }, message_id: 1 } } })), later);
  const after = reviewViews(data, later);
  const approved = after.filter((v) => v.status === "approved").length;
  const pkgDir = join(root, "content", "battle-atlas", "packages");
  const pkgs = existsSync(pkgDir) ? readdirSync(pkgDir) : [];
  const missing = pkgs.filter((p) => !existsSync(join(pkgDir, p, "caption.txt")));
  const yt = pkgs.find((p) => p.includes("-youtube-") && !p.includes("shorts"));
  const ytDesc = yt && existsSync(join(pkgDir, yt, "description.txt")) ? readFileSync(join(pkgDir, yt, "description.txt"), "utf8") : "";
  const chaptersOk = /0:00/.test(ytDesc) && existsSync(join(pkgDir, yt ?? "-", "captions.srt"));
  step("phone review and packages", sent === views.length && approved === views.length && pkgs.length === views.length && missing.length === 0 && chaptersOk, `${sent} cards, ${approved} approved, ${pkgs.length} packages${missing.length ? `, no caption: ${missing.join(", ")}` : ""}${chaptersOk ? ", YouTube chapters and .srt present" : ", YouTube chapters or .srt missing"}; ${calls.filter((c) => c.method === "sendMessage").length} messages to the phone`);
  return { steps, root };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const keep = args.includes("--keep");
  const dayAt = args.indexOf("--day");
  const videoAt = args.indexOf("--video");
  const started = Date.now();
  rehearse({ ...(dayAt >= 0 ? { day: args[dayAt + 1] } : {}), ...(videoAt >= 0 ? { video: readFileSync(args[videoAt + 1]!) } : {}), log: (l) => process.stdout.write(`${l}\n`) })
    .then(({ steps, root }) => {
      const failed = steps.filter((s) => !s.ok).length;
      process.stdout.write(`\nRehearsal ${failed === 0 ? "passed" : `found ${failed} problem(s)`} in ${((Date.now() - started) / 1000).toFixed(0)} s. No provider was called; nothing real was changed.\n`);
      if (keep) process.stdout.write(`Kept: ${root}\n`);
      else rmSync(root, { recursive: true, force: true });
      process.exitCode = failed === 0 ? 0 : 1;
    })
    .catch((error: unknown) => {
      process.stderr.write(`Rehearsal stopped: ${error instanceof Error ? error.stack ?? error.message : "error"}\n`);
      process.exitCode = 1;
    });
}
