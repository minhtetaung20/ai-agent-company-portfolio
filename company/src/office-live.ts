// Live data for the 3D office and its control room (D-088). Read only: what every agent is doing right now,
// the AI Atlas pipeline (plan -> voice -> video -> review -> post), the newest plans, analyses, reviews and
// phone talk, the credits and the content plan. Everything shown in the office comes from the company's own
// logs, never invented. Served as /office-live.json and read by the office every few seconds.

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { busyNow } from "./activity.ts";
import { planRows, type Plan } from "./ai-atlas-planner.ts";
import { charactersThisMonth, charactersToday, jobState, jobs, loadPlan, studioRows, workDir } from "./aia-studio.ts";
import { analysisRows, type Advice } from "./analysis-desk.ts";
import { chiefCapUsd, chiefSpentToday } from "./chief.ts";
import { channelDir } from "./channels.ts";
import { aiAtlasThisWeek, monthOf, planFor, planLog, upcomingSlots } from "./content-plan.ts";
import { recentTalk } from "./conversation.ts";
import { readPublishSettings } from "./publish.ts";
import { msToJst, reviewViews } from "./review.ts";

export type AgentState = "working" | "thinking" | "waiting" | "idle";
export type AgentLive = { state: AgentState; text: string };
export type LiveEvent = { lane: string; label: string; start: string; end?: string; state?: string };

const hm = (iso: string): string => msToJst(Date.parse(iso)).slice(11, 16);
const short = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

export function studioVideoFile(dataDir: string, id: string): string | undefined {
  const job = jobs(dataDir).find((j) => j.id === id);
  if (job === undefined) return undefined;
  const file = job.test === true ? join(workDir(dataDir, id), "TEST.mp4") : join(channelDir(dataDir, "ai-atlas"), "ready", `${id}.mp4`);
  return existsSync(file) ? file : undefined;
}

export function officeLive(eventLog: string, dataDir: string, now = new Date()): Record<string, unknown> {
  const busy = busyNow();
  const busyText = (prefix: string): string | undefined => busy.find((b) => b.key.startsWith(prefix))?.text;
  const today = msToJst(now.getTime()).slice(0, 10);
  const month = monthOf(now);
  const plan = planFor(dataDir, month);
  const rows = studioRows(dataDir);
  const allJobs = jobs(dataDir);
  const plans = planRows(dataDir);
  const talk = recentTalk(dataDir, 12);
  let views: ReturnType<typeof reviewViews> = [];
  try {
    views = reviewViews(dataDir, now);
  } catch {
    views = [];
  }
  const waiting = views.filter((v) => v.status === "waiting");

  // ---- pipeline: the newest studio videos, each step with its real time ----
  const pipeline = allJobs.slice(-6).reverse().map((j) => {
    const mine = rows.filter((r) => "id" in r && r.id === j.id);
    const at = (type: string): string | undefined => mine.filter((r) => r.type === type).at(-1)?.time;
    const state = jobState(rows, j.id, now);
    const cards = views.filter((v) => v.requestId === `aia-${j.id}`);
    const failed = mine.filter((r) => r.type === "failed").at(-1);
    const rendered = mine.find((r) => r.type === "rendered");
    return {
      id: j.id,
      topic: j.topic,
      test: j.test === true,
      state,
      started: j.time,
      voiced: at("voiced"),
      opened: at("opened"),
      rendered: at("rendered"),
      seconds: rendered !== undefined && rendered.type === "rendered" ? rendered.seconds : undefined,
      review: cards.length === 0 ? undefined : cards.every((c) => c.status === "approved") ? "approved" : cards.some((c) => c.status === "rejected") ? "rejected" : "waiting",
      publishAt: cards[0]?.publishAt,
      failed: failed !== undefined && failed.type === "failed" && state === "failed" ? failed.reason : undefined,
      video: studioVideoFile(dataDir, j.id) !== undefined ? `/aia/${j.id}/video` : undefined,
    };
  });

  // ---- plans with their script ----
  const planList = plans.filter((r) => r.type === "plan").slice(-5).reverse().map((p) => {
    if (p.type !== "plan") return null;
    const decision = plans.filter((r) => r.type === "decision" && r.key === p.key).at(-1);
    const full: Plan | undefined = loadPlan(dataDir, p.file);
    return {
      key: p.key,
      topic: p.topic,
      time: p.time,
      decision: decision !== undefined && decision.type === "decision" ? decision.decision : "waiting",
      hook: full?.hook ?? "",
      why: full?.why ?? "",
      lengthSeconds: full?.lengthSeconds ?? 0,
      style: full?.style ?? "",
      lines: (full?.script ?? []).slice(0, 24).map((s) => ({ line: s.line, screen: String(s.screen ?? "") })),
    };
  }).filter((p) => p !== null);

  // ---- analyses ----
  const analyses = analysisRows(dataDir).filter((r) => r.type === "analysis").slice(-4).reverse().map((r) => {
    if (r.type !== "analysis") return null;
    let advice: Advice | undefined;
    try {
      advice = JSON.parse(readFileSync(join(dataDir, "..", "..", r.file.replace(/\.md$/, ".json")), "utf8")) as Advice;
    } catch {
      advice = undefined;
    }
    return { channel: r.channel, time: r.time, summary: r.summary, timing: advice?.timing.best ?? "", length: advice?.length.seconds ?? "", confidence: advice?.confidence ?? "low", findings: (advice?.findings ?? []).slice(0, 5), next: (advice?.next ?? []).slice(0, 3).map((n) => ({ topic: n.topic, when: n.when, lengthSeconds: n.lengthSeconds, why: n.why })) };
  }).filter((a) => a !== null);

  // ---- money and credits ----
  const chiefSpent = chiefSpentToday(eventLog, today) / 1_000_000;
  const chiefCap = Number(chiefCapUsd(eventLog)) || 0;
  const elevenMonth = charactersThisMonth(dataDir, now);
  const elevenDay = charactersToday(dataDir, now);
  let uploads = { youtube: false, facebook: false };
  try {
    const s = readPublishSettings(dataDir);
    uploads = { youtube: s.youtube.enabled, facebook: s.facebook.enabled };
  } catch {
    // off
  }
  const slots = upcomingSlots(dataDir, now, 14).slice(0, 5);
  const week = aiAtlasThisWeek(dataDir, now);

  // ---- what each agent is doing ----
  const agents: Record<string, AgentLive> = {};
  const set = (name: string, state: AgentState, text: string): void => {
    agents[name] = { state, text: short(text, 80) };
  };
  const lastTalk = talk.at(-1);
  const chiefBusy = busyText("chief");
  if (chiefBusy !== undefined || (lastTalk?.who === "owner" && now.getTime() - Date.parse(lastTalk.time) < 90_000)) set("Chief", "thinking", "Reading your message");
  else set("Chief", "idle", lastTalk ? `Last talk ${hm(lastTalk.time)}` : "Ready on Telegram");
  const brief = planLog(dataDir).some((r) => r.type === "brief" && r.date === today);
  if (waiting.length > 0) set("Mia", "waiting", `${waiting.length} video${waiting.length === 1 ? "" : "s"} wait for your review`);
  else set("Mia", "idle", brief ? "Morning brief sent" : "Brief at 09:00");
  set("Ledger", elevenMonth >= plan.elevenlabs.aiAtlasCharacters ? "waiting" : "idle", `Voice ${elevenMonth.toLocaleString("en-US")}/${plan.elevenlabs.aiAtlasCharacters.toLocaleString("en-US")} · Chief $${chiefSpent.toFixed(2)}/$${chiefCap.toFixed(2)}`);
  set("Ken", "idle", "Books up to date");
  set("Atlas", "idle", slots[0] ? `Next AI Atlas ${slots[0].slice(5).replace("T", " ")}` : "No posting day planned");
  const planBusy = busyText("aiatlas-plan");
  const planWaiting = planList.find((p) => p.decision === "waiting" && now.getTime() - Date.parse(p.time) < 3 * 86400_000);
  if (planBusy !== undefined) set("Strategist", "thinking", "Writing the next AI Atlas plan");
  else if (planWaiting !== undefined) set("Strategist", "waiting", `Plan waits for your OK: ${planWaiting.topic}`);
  else set("Strategist", "idle", planList[0] ? `Last plan ${planList[0].time.slice(5, 10)}` : "No plan yet");
  const analysisBusy = busyText("analysis-");
  if (analysisBusy !== undefined) set("Analyst", "working", "Studying the channel's numbers");
  else set("Analyst", "idle", analyses[0] ? `Last analysis ${analyses[0].time.slice(5, 10)} (${analyses[0].channel})` : "No analysis yet");
  const active = pipeline.find((p) => p.state === "voice" || p.state === "render" || p.state === "rendering");
  const renderText = active ? busyText(`aia-${active.id}`) : undefined;
  if (active !== undefined) set("Director", "working", `Making: ${active.topic}`);
  else set("Director", "idle", pipeline[0] ? `Last video ${pipeline[0].id}` : "Waiting for an approved plan");
  if (active?.state === "voice") set("Voice", "working", active.test ? "Recording the test voice" : "Recording the Yan voice");
  else set("Voice", "idle", active ? "Voice done" : "Ready");
  if (active !== undefined && active.state !== "voice") set("Editor", "working", renderText ? renderText.replace(/^🎬 AI Atlas video: /, "") : "Putting the video together");
  else set("Editor", "idle", pipeline.find((p) => p.state === "done") ? "Last video finished" : "Ready");
  for (const [name, text] of [["Historian", "Ready for the next Battle Atlas topic"], ["Writer", "Ready to write"], ["Planner", "Ready to plan the shots"], ["Translator", "Ready to translate"]] as const) set(name, "idle", text);
  set("Scheduler", waiting.length > 0 ? "waiting" : "idle", slots[0] ? `Next slot ${slots[0].slice(5).replace("T", " ")} · this week ${week}/${plan.aiAtlas.perWeek}` : "Nothing planned");
  set("Checker", "idle", uploads.facebook || uploads.youtube ? "Uploads on" : "Uploads off (owner)");

  // ---- the last 24 hours as lanes ----
  const since = now.getTime() - 24 * 3600_000;
  const events: LiveEvent[] = [];
  for (const t of recentTalk(dataDir, 60)) if (Date.parse(t.time) >= since && t.who === "owner") events.push({ lane: "chief", label: short(t.text, 40), start: t.time });
  for (const a of analysisRows(dataDir)) if (a.type === "analysis" && Date.parse(a.time) >= since) events.push({ lane: "analysis", label: `Analysis ${a.channel}`, start: a.time });
  for (const p of plans) {
    if (Date.parse(p.time) < since) continue;
    if (p.type === "plan") events.push({ lane: "plan", label: short(p.topic, 40), start: p.time });
    if (p.type === "decision") events.push({ lane: "plan", label: p.decision === "approved" ? "Plan approved" : "Plan turned down", start: p.time, state: p.decision });
  }
  for (const p of pipeline) {
    if (Date.parse(p.started) < since) continue;
    if (p.voiced) events.push({ lane: "voice", label: p.test ? "Test voice" : "Yan voice", start: p.started, end: p.voiced });
    if (p.opened) events.push({ lane: "video", label: short(p.topic, 30), start: p.opened, ...(p.rendered ? { end: p.rendered } : {}), ...(p.failed ? { state: "failed" } : {}) });
  }
  for (const v of views) if (v.decision !== undefined && Date.parse(v.decision.time) >= since) events.push({ lane: "review", label: `${v.status} · ${v.platform}`, start: v.decision.time, state: v.status });

  const videos = pipeline.filter((p) => p.video !== undefined).map((p) => {
    let bytes = 0;
    try {
      bytes = statSync(studioVideoFile(dataDir, p.id)!).size;
    } catch {
      bytes = 0;
    }
    return { id: p.id, topic: p.topic, url: p.video, seconds: p.seconds ?? 0, test: p.test, time: p.rendered ?? p.started, megabytes: Math.round(bytes / 1e5) / 10 };
  });

  return {
    time: now.toISOString(),
    agents,
    pipeline,
    plans: planList,
    analyses,
    videos,
    reviews: views.slice(-8).reverse().map((v) => ({ id: v.id, requestId: v.requestId, channel: v.channel ?? "battle-atlas", platform: v.platform, publishAt: v.publishAt, status: v.status, reason: v.decision?.reason ?? "" })),
    talk: talk.map((t) => ({ who: t.who, text: short(t.text, 400), time: t.time })),
    credits: {
      elevenMonth,
      elevenShare: plan.elevenlabs.aiAtlasCharacters,
      elevenDay,
      elevenDaily: plan.elevenlabs.dailyCharacters,
      chiefSpent: Math.round(chiefSpent * 1000) / 1000,
      chiefCap,
    },
    plan: { month, perWeek: plan.aiAtlas.perWeek, week, days: plan.aiAtlas.days, time: plan.aiAtlas.time, slots, battle: { done: plan.battleAtlas.done, longVideos: plan.battleAtlas.longVideos, due: plan.battleAtlas.due } },
    uploads,
    events: events.sort((a, b) => a.start.localeCompare(b.start)).slice(-80),
  };
}
