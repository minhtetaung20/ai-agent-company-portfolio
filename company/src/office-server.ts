import { createHash, randomBytes, randomUUID } from "node:crypto";
import { logTalk, recentTalk, talkText } from "./conversation.ts";
import { ANALYSIS_CHANNELS, analysisDue, latestAdviceLine, runAnalysis } from "./analysis-desk.ts";
import { checkCredits, elevenLabsAccount, recordSpend, type AccountFetch } from "./provider-credits.ts";
import { DECISION_VERSION, readAutopilot, readAutopilotState } from "./aia-autopilot-settings.ts";
import { apiSpentThisMonth, autopilotLine, decideWeek, markResult24h, markWeekly, results24hDue, voiceAllowed, voiceBudget, weekDue, weeklyReport as autopilotReport } from "./aia-autopilot.ts";
import { agreedNote, askMessage, understand, videoChange, type UnderstandKind } from "./aia-understand.ts";
import { dayBeforeList } from "./post-schedule.ts";
import { commentRun, commentsDue, commentSummary } from "./comment-replies.ts";
import { clipIdeas, weeklyTrends } from "./youtube-insights.ts";
import { battleReminderDue, briefDue, markPlanLog, monthOf, morningBrief, myanmarTime, planCardDue, planFor, planText } from "./content-plan.ts";
import { officeLive, studioVideoFile } from "./office-live.ts";
import { sendTestVideo, isTestJob, markVoiced, testVoiceItems, charactersThisMonth, RENDER_WAIT_MS, studioLines, elevenHttp, fail as studioFail, jobState, jobs as studioJobs, markRemake, newJobs, readStudioSettings, planVoiceWarning, remakeNote, remakesDue, renderData, saveStudioVideo, studioPage, studioRows, validJobId, voiceHolds, voiceJob, workDir, loadPlan, scriptCharacters } from "./aia-studio.ts";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolveLogPath } from "./cli.ts";
import { recordOwnerDecision } from "./decisions.ts";
import { cardState, taskClosed } from "./desk.ts";
import {
  CAPY_CHAPTER_1,
  CAPY_CHAPTERS_CHANNEL,
  CAPY_DOOR_LABEL,
  CAPY_DOOR_STORY,
  CAPY_PILOT_STAGES,
  CAPY_PROLOGUE,
  CAPY_SERIES_BIBLE,
  capyEpisodeTask,
  capyPilotReady,
  missingPublishedEpisodes,
  nextUnpublishedEpisode,
  prepareCapyPilot,
  recordPublishedEpisodes,
} from "./capy-pilot.ts";
import {
  recordCharacterReference,
  recordCharacterVoice,
  recordExternalSpend,
  recordProviderConstraint,
} from "./ledger.ts";
import { ANTHROPIC_MODEL, platformTransport } from "./anthropic-text.ts";
import {
  channelRemainingCents,
  currentTextQuote,
  finishTextRun,
  latestBible,
  latestTarget,
  openTextRun,
  recordEpisodeTarget,
  recordSeriesBible,
  registerChannel,
  textRemainingMicros,
  textSpentMicros,
  episodeCeiling,
  requestAnotherPaidAttempt,
  retryChoices,
  settleProductionDecision,
  submitVideo,
  type RetryKind,
} from "./content-office.ts";
import {
  officeChannelConfirmationPage,
  officeConfirmationPage,
  officeEpisodeUpdatePage,
  officeGoalConfirmationPage,
  officeLedgerConfirmationPage,
  officeLoadingPage,
  officeMessagePage,
  officeOnboardingConfirmationPage,
  officePage,
  officeRetryConfirmationPage,
  officeTextRunPage,
  officeVideoConfirmationPage,
  liveOfficePage,
  type OfficeBibleForm,
  type OfficeDecision,
  type OfficeLedgerConfirmation,
  type OfficeLedgerKind,
  type OfficeLedgerToken,
  type OfficeOnboarding,
  type OfficeRetryToken,
  type OfficeReviewToken,
  type OfficeTextRunReview,
} from "./office-page.ts";
import { textSecretConfigured } from "./text-agent.ts";
import {
  EPISODE_TEXT_CEILING,
  formatCents,
  moneyFromMicros,
  parseMicros,
  quoteTextRun,
  textRunComplete,
  textRunMode,
  textRunNeedsTarget,
} from "./text-run.ts";
import { normalizeBrief, normalizeEpisodeNumber, normalizeTitle } from "./validate.ts";
import { EPISODE_BRIEF_LIMIT, EPISODE_NUMBER_MAX, EPISODE_TITLE_LIMIT, SERIES_BIBLE_LIMIT } from "./types.ts";
import { acceptGoal } from "./orchestrator.ts";
import { officeSnapshot } from "./snapshot.ts";
import { officeSceneModel } from "./robot-state.ts";
import { readAll, StoreError } from "./store.ts";
import { DeskError, ownerToday, readDesk, renderPostingDesk } from "./posting-desk.ts";
import { renderScriptList, renderScriptPackage, scriptPaths } from "./script-page.ts";
import { renderTodayPage, todaySummary, type TodaySummary } from "./today.ts";
import { readStoryboard, renderStoryboardPage, renderStudioList, studioPaths, type MapStatus } from "./video-studio.ts";
import { placeFrom, weatherWatcher, type WeatherFetch } from "./weather.ts";
import { notifyState, notifyWatcher, queueNotice, readNotifySettings, type NotifyFetch } from "./notify.ts";
import { makeBot, phoneReviewLoop, type Bot } from "./phone-review.ts";
import { credentialsFromEnv, platformHttp, publishLoop, publishSetupLines, publishStatus, readPublishSettings } from "./publish.ts";
import { clearBusy, setBusy, statusText, writeActivity } from "./activity.ts";
import { makeAiAtlasPlan, takePlanRequest, planRows } from "./ai-atlas-planner.ts";
import { allReadyIntake } from "./ai-atlas.ts";
import { netState, probeOnline, setOnline, type Probe } from "./net.ts";
import { spawn } from "node:child_process";
import type { Channel } from "./channels.ts";
import { insightsLine } from "./insights.ts";
import { slotsFor } from "./release-plan.ts";
import { renderPolicyPage } from "./policy-watch.ts";
import { draftQueue } from "./draft-queue.ts";
import { backupData, healthChecks, recentErrors, recordError, renderHealthPage } from "./health.ts";
import { BudgetError, budgetStatus, renderBudgetPage, setMonthlyBudget } from "./budget.ts";
import { LessonError, setLessonActive } from "./lessons.ts";
import { ReviewError, createPackage, decide, nextSlot, undoDecision, reviewSummary, reviewViews, scriptCaption, videoFile } from "./review.ts";
import { renderLessonsPage, renderReviewPage } from "./review-page.ts";
import { loadRules, releaseGate } from "./rules.ts";
import { readTimeline, voicePaths } from "./voice.ts";
import { audioAssetFile, audioPlan, draftAssets, recordDraftAssets, renderAssetsPage } from "./assets.ts";
import { calendarRows, renderCalendarPage } from "./calendar.ts";
import { renderReportPage, weeklyReport } from "./report.ts";
import { scriptSections } from "./packages.ts";
import { AnalyticsError, analyticsDue, analyze, parseRetention, parseRetentionCsv, recordMetrics } from "./analytics.ts";
import { renderAnalyticsPage } from "./analytics-page.ts";
import { InboxError, addComments, decideReply, inboxItems } from "./inbox.ts";
import { renderInboxPage } from "./inbox-page.ts";
import { AIA_SCRIPT, BADGE_SCRIPT, BRAND_SCRIPT, DRAFT_SCRIPT, MapSpecError, PREVIEW_BODY_LIMIT, RENDER_BODY_LIMIT, RENDER_SCRIPT, THUMB_BODY_LIMIT, saveThumbnail, assetFile, draftInfo, recordRenderStatus, listRenders, mapPaths, readMapSpec, renderDraftPage, renderMapPage, saveDraft, savePreview, saveRender, type DraftBoard } from "./map-render.ts";
import { talkToChief, type ChiefTurn } from "./chief.ts";
import { renderChiefPage } from "./chief-page.ts";
import { MoneyError, addMoney, moneySummary, renderMoneyPage, type MoneySummary } from "./money.ts";
import { SubscriptionError, changeSubscription, startSubscription, stopSubscription } from "./subscriptions.ts";
import { liveKey } from "./text-run.ts";
import { packageDirFor } from "./channels.ts";
import { dirname, join } from "node:path";
import type { ApprovalRequest, LogRecord } from "./types.ts";

const SCENE_FILE = fileURLToPath(new URL("../public/office-scene.js", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP_ICON = fileURLToPath(new URL("../../assets/app/app-icon.png", import.meta.url));
const THREE_MODULE = fileURLToPath(new URL("../node_modules/three/build/three.module.js", import.meta.url));
const THREE_CORE = fileURLToPath(new URL("../node_modules/three/build/three.core.js", import.meta.url));
const STATIC_CACHE = new Map<string, string>();

let ICON_CACHE: Buffer | undefined;

// The app icon, used as the window and taskbar icon of the desktop app.
function appIcon(): HttpResult {
  if (ICON_CACHE === undefined) {
    if (!existsSync(APP_ICON)) {
      return { status: 404, body: officeMessagePage("The app icon is missing.", "missing") };
    }
    ICON_CACHE = readFileSync(APP_ICON);
  }
  return { status: 200, body: ICON_CACHE, contentType: "image/png" };
}

function staticFile(filePath: string): HttpResult {
  let body = STATIC_CACHE.get(filePath);
  if (body === undefined) {
    if (!existsSync(filePath)) {
      return { status: 404, body: officeMessagePage("The office scene is missing.", "missing") };
    }
    body = readFileSync(filePath, "utf8");
    STATIC_CACHE.set(filePath, body);
  }
  return { status: 200, body, contentType: "text/javascript; charset=utf-8" };
}

export const TOKEN_TTL_MS = 10 * 60 * 1000;
const DECISION_BODY_LIMIT = 4096;
// Two 280-character fields can percent-encode past 4 KB. 8192 still covers that pair.
export const GOAL_BODY_LIMIT = 8192;
export const CHANNEL_BODY_LIMIT = 32768;
const VIDEO_BODY_LIMIT = 8192;
const RETRY_BODY_LIMIT = 4096;
const PILOT_BODY_LIMIT = 4096;
// Room for a 1,200-character bible even when every character is percent-encoded UTF-8.
const BIBLE_BODY_LIMIT = 16384;
// Room for a 1,500-character brief even when every character is percent-encoded UTF-8 (up to 12 bytes each).
const TEXT_BODY_LIMIT = 20480;
const LEDGER_BODY_LIMIT = 8192;
const LOOPBACK_HOST = "127.0.0.1";
const NOT_RECORDED = "The decision was not recorded.";
const NOT_GOAL = "The goal was not recorded.";
const NOT_CHANNEL = "The channel was not recorded.";
const NOT_VIDEO = "The video was not recorded.";
const NOT_RETRY = "The paid attempt was not recorded.";
const NOT_PILOT = "The Capy pilot was not recorded.";
const NOT_BIBLE = `The series bible was not saved. Enter 1 to ${SERIES_BIBLE_LIMIT} characters of plain text.`;
const BIBLE_RECORDED = "Series bible saved. Roles that depend on it will run again. No provider was called.";
const PILOT_RECORDED = "Capy Chapters recorded locally. No provider was called.";
const NOT_TEXT = "The text run was not recorded.";
const TEXT_RECORDED = "Mock text run recorded. Claude was not called.";
const TEXT_LIVE_RECORDED = "Live text run recorded. Claude wrote all eight sections. No image, voice, video, or publishing provider was called.";
const TEXT_STOPPED = "Text run stopped. Completed local artifacts were kept. No retry was made.";
const TEXT_TRUNCATED = "Text run failed: truncated. Earlier artifacts were kept. No retry was made.";
const TEXT_REJECTED = "Text run rejected. No provider was called.";
const TEXT_CHANGED = "The episode, the brief, or the quote changed after you reviewed it. Nothing was approved. Open the review page again.";
const TEXT_NO_TARGET = "A text run needs a saved episode number, title, and brief, and an episode whose text run is not complete. Nothing was approved.";
const NOT_TARGET = `The episode was not saved. Enter a chapter number from 1 to ${EPISODE_NUMBER_MAX}, a one-line title of 1 to ${EPISODE_TITLE_LIMIT} characters, and a brief of 1 to ${EPISODE_BRIEF_LIMIT} characters.`;
const EPISODES_RECORDED = "Published episodes recorded in the channel. No provider was called.";
const NOT_LEDGER = "The ledger entry was not recorded.";
const LEDGER_RECORDED = "Ledger entry recorded. No provider was called.";
const ALREADY_DECIDED = "A second approval of a completed or decided task was rejected.";
const ALREADY_RECEIVED = "This task was already received.";
const GOAL_RECORDED = "Goal recorded.";
const CHANNEL_RECORDED = "Channel recorded.";
const VIDEO_RECORDED = "Video recorded.";
const ATTEMPT_RECORDED = "Another attempt is waiting for approval.";
const NO_LONGER_PENDING = "This request is no longer pending.";
const TEXT_LIMIT = 280;
const UNREADABLE = "The office log cannot be read.";
const MALFORMED = "The office log is malformed.";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CHANNEL_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const MONEY_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;
const ALLOWED_FIELDS = ["requestId", "decision", "stage", "csrfToken"] as const;
const ALLOWED_GOAL_FIELDS = ["taskId", "description", "stage", "csrfToken"] as const;
const ALLOWED_CHANNEL_FIELDS = [
  "channelId",
  "name",
  "audience",
  "style",
  "language",
  "platform",
  "budgetAmount",
  "budgetCurrency",
  "publishingRules",
  "stage",
  "csrfToken",
] as const;
const ALLOWED_VIDEO_FIELDS = ["channelId", "taskId", "description", "stage", "csrfToken"] as const;
const ALLOWED_RETRY_FIELDS = ["taskId", "kind", "stage", "csrfToken"] as const;
const ALLOWED_BIBLE_FIELDS = ["stage", "csrfToken", "channelId", "text"] as const;
const ALLOWED_SPEND_FIELDS = ["kind", "stage", "csrfToken", "channelId", "provider", "credits", "jpyAmount", "spentOn", "output", "outcome"] as const;
const ALLOWED_REFERENCE_FIELDS = ["kind", "stage", "csrfToken", "channelId", "name", "providerJobId", "model"] as const;
const ALLOWED_VOICE_FIELDS = ["kind", "stage", "csrfToken", "channelId", "name", "voice"] as const;
const ALLOWED_CONSTRAINT_FIELDS = ["kind", "stage", "csrfToken", "channelId", "text"] as const;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

type Stage = "review" | "commit";

type DecisionForm = {
  requestId: string;
  decision: OfficeDecision;
  stage: Stage;
  csrfToken: string;
};

type StoredToken = {
  requestId: string;
  decision: OfficeDecision;
  stage: Stage;
  expiresAt: number;
};

type GoalForm = {
  taskId: string;
  description: string;
  stage: Stage;
  csrfToken: string;
};

type StoredGoalToken = {
  taskId: string;
  description: string;
  stage: Stage;
  expiresAt: number;
};

type ChannelForm = {
  channelId: string;
  name: string;
  audience: string;
  style: string;
  language: string;
  platform: string;
  budgetAmount: string;
  budgetCurrency: string;
  publishingRules: string;
  stage: Stage;
  csrfToken: string;
};

type StoredChannelToken = ChannelForm & { expiresAt: number };

type VideoForm = {
  channelId: string;
  taskId: string;
  description: string;
  stage: Stage;
  csrfToken: string;
};

type StoredVideoToken = VideoForm & { expiresAt: number };

type RetryForm = {
  taskId: string;
  kind: RetryKind;
  stage: Stage;
  csrfToken: string;
};

type StoredRetryToken = RetryForm & { expiresAt: number };

type OnboardingForm = {
  stage: Stage;
  csrfToken: string;
};

type TextDecision = "review" | "target" | "approved" | "rejected";

type TextRunForm = {
  stage: Stage;
  decision: TextDecision;
  csrfToken: string;
  episodeNumber?: string;
  episodeTitle?: string;
  brief?: string;
};

// An approve or reject token remembers the package the owner saw, so a changed brief or quote
// between review and decision is refused instead of approving something not shown.
type StoredTextToken = { stage: Stage; decision: TextDecision; csrfToken: string; packageId?: string; expiresAt: number };

type StoredOnboardingToken = OnboardingForm & { expiresAt: number };

type BibleForm = { stage: Stage; csrfToken: string; channelId: string; text: string };

// A bible token is tied to one channel.
type StoredBibleToken = { stage: Stage; csrfToken: string; channelId: string; expiresAt: number };

type LedgerForm = OfficeLedgerConfirmation & { stage: Stage };

type StoredLedgerToken = LedgerForm & { expiresAt: number };

type HttpResult = {
  status: number;
  body: string | Buffer;
  location?: string;
  contentType?: string;
};

export type RunningOfficeServer = {
  host: typeof LOOPBACK_HOST;
  port: number;
  origin: string;
  close: () => Promise<void>;
};

export type OfficeServerOptions = {
  filePath: string;
  now?: () => Date;
  opening?: Promise<void>;
  onListening?: (running: RunningOfficeServer) => void;
  env?: Readonly<Record<string, string | undefined>>;
  // A fixed loopback port for the desktop app shortcut. 0 or missing picks a free port.
  port?: number;
  // How the weather is fetched. Missing means no weather (tests); the CLI entry passes the platform fetch.
  weatherFetch?: WeatherFetch;
  // How phone notices are sent (D-070). Missing means none (tests); the CLI entry passes the platform fetch.
  notifyFetch?: NotifyFetch;
  // How the internet is checked (D-081). Missing with notifyFetch missing (tests): always online, no checks.
  probe?: Probe;
};

export async function startOfficeServer(options: OfficeServerOptions): Promise<RunningOfficeServer> {
  const filePath = options.filePath;
  const now = options.now ?? ((): Date => new Date());
  const env = options.env ?? process.env;
  if (!existsSync(filePath)) {
    throw new Error("cannot read file");
  }
  try {
    readAll(filePath);
  } catch {
    throw new Error("cannot read file");
  }

  const weatherPlace = placeFrom(env, filePath);
  const weather = weatherWatcher(weatherPlace, options.weatherFetch, now);
  // A copy of the data files once a day, checked at start and every six hours.
  const backupNow = (): void => {
    try {
      backupData(filePath, ownerToday(now()));
    } catch (error) {
      recordError(filePath, "daily backup", error, now());
    }
  };
  backupNow();
  const backupTimer = setInterval(backupNow, 6 * 3600 * 1000);
  backupTimer.unref();
  const health = () => healthChecks({
    eventLog: filePath,
    keyConfigured: textSecretConfigured(env),
    textMode: textRunMode(env),
    weather: weather.current(),
    weatherPlace: weatherPlace !== null,
    sceneFile: SCENE_FILE,
    today: ownerToday(now()),
    now: now(),
    notify: notifyState(dirname(filePath), env.CAPY_NOTIFY_TOKEN),
  });
  const notices = notifyWatcher(filePath, env.CAPY_NOTIFY_TOKEN, options.notifyFetch, now);
  // The phone can talk to the Chief (D-079): the same conversation as the Chief page, with changes held for ✅.
  const askChief = async (message: string, at: Date): Promise<ChiefTurn> => {
    const key = liveKey(env);
    if (key === undefined) return { ok: false, reason: "off", results: [], held: [] };
    // the phone chat as the owner saw it (D-083): the bot's cards and notices and the owner's words
    const history = talkText(recentTalk(dirname(filePath), 30).slice(0, -1));
    setBusy("chief", "🧑‍💼 Chief က မင်းရဲ့ စာကို ဖတ်နေတယ်", "The Chief is reading your message");
    try {
      return await talkToChief({ eventLog: filePath, message, context: companyContext(true), today: ownerToday(at), now, live: true, apiKey: key, holdActions: true, history });
    } finally {
      clearBusy("chief");
    }
  };
  // Auto-upload (D-080, D-081): approved videos, scheduled, deleted again on Undo; TikTok as inbox drafts.
  const creds = credentialsFromEnv(env);
  if (creds.tiktok !== undefined && process.platform === "win32") {
    // TikTok sometimes hands out a new refresh token: keep it in Windows Credential Manager (never in a file)
    creds.tiktok.save = (channel: Channel, token: string) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(REPO_ROOT, "scripts", "store-secret.ps1"), "-Name", channel === "ai-atlas" ? "tiktok-refresh-ai-atlas" : "tiktok-refresh-battle-atlas"], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
      child.on("error", (error) => recordError(filePath, "tiktok token", error, now()));
      child.stdin.end(token);
    };
  }
  const publisher = publishLoop(filePath, creds, now);
  const phoneStatus = (): string => statusText(dirname(filePath), publishSetupLines(dirname(filePath), creds, now()), now());
  // AI Atlas Myanmar planner (D-082): reads the Page's past videos, proposes the next one, Approve on the phone.
  // D-093: the owner sees each studio step at once on the phone (not through the 5-minute notice queue)
  const progressSent = new Set<string>();
  const studioProgress = async (key: string, text: string): Promise<boolean> => {
    if (progressSent.has(key)) return true;
    if (env.CAPY_NOTIFY_TOKEN === undefined || options.notifyFetch === undefined) return false;
    const chatId = readNotifySettings(dirname(filePath))?.chatId ?? "";
    if (chatId === "") return false;
    progressSent.add(key);
    try {
      const bot = makeBot(env.CAPY_NOTIFY_TOKEN, options.notifyFetch, (t) => logTalk(dirname(filePath), "bot", t, now()));
      await bot("sendMessage", { chat_id: chatId, text });
      return true;
    } catch (error) {
      progressSent.delete(key);
      recordError(filePath, "studio progress", error, now());
      return false;
    }
  };
  const aiAtlasPlan = async (bot: Bot, note?: string, auto = false): Promise<{ ok: boolean; reason: string }> => {
    const key = liveKey(env);
    if (key === undefined) return { ok: false, reason: "the Claude API key is not set" };
    const settings = readPublishSettings(dirname(filePath));
    setBusy("aiatlas-plan", "🧭 AI Atlas နောက် video ကို စီစဉ်နေတယ်", "Planning the next AI Atlas video");
    try {
      // the Analysis Desk's newest advice goes with the owner's wish (D-084)
      const advice = latestAdviceLine(dirname(filePath), "ai-atlas");
      const wish = [note ?? "", advice ? `Latest analysis (use it unless the owner's wish says otherwise): ${advice}` : ""].filter(Boolean).join("\n");
      return await makeAiAtlasPlan(filePath, { apiKey: key, pageId: settings.facebook.aiAtlasPageId, pageToken: creds.facebookAiAtlas?.pageToken ?? "", http: platformHttp(), bot, ...(wish ? { note: wish } : {}), now: now(), ...(auto ? { auto } : {}), voiceWarning: (planFile) => planVoiceWarning(dirname(filePath), planFile, now()) });
    } finally {
      clearBusy("aiatlas-plan");
    }
  };
  // Analysis Desk (D-084): studies a channel's numbers and the owner's decisions, then advises what/when/how long.
  const analysis = async (bot: Bot, channel: "ai-atlas" | "battle-atlas", note?: string): Promise<{ ok: boolean; reason: string }> => {
    const key = liveKey(env);
    if (key === undefined) return { ok: false, reason: "the Claude API key is not set" };
    const settings = readPublishSettings(dirname(filePath));
    const pageId = channel === "ai-atlas" ? settings.facebook.aiAtlasPageId : settings.facebook.pageId;
    const pageToken = (channel === "ai-atlas" ? creds.facebookAiAtlas : creds.facebook)?.pageToken ?? "";
    setBusy(`analysis-${channel}`, `📊 ${channel} analysis လုပ်နေတယ်`, `Analysing ${channel}`);
    try {
      return await runAnalysis(filePath, channel, { apiKey: key, pageId, pageToken, http: platformHttp(), bot, ...(note ? { note } : {}), now: now() });
    } finally {
      clearBusy(`analysis-${channel}`);
    }
  };
  // ElevenLabs' own balance (read only), for the credit guard and the AI Atlas autopilot (D-103)
  const elevenAccountFetch: AccountFetch = async (u, init) => {
    const r = await elevenHttp()(u, { method: "GET", headers: init.headers, ...(init.signal ? { signal: init.signal } : {}) });
    return { ok: r.ok, status: r.status, json: async () => JSON.parse(await r.text()) as unknown };
  };
  // D-103: "this is what I understood" before a rejected AI Atlas plan or video is changed (only ✅ spends anything)
  const understandChange = async (bot: Bot, input: { kind: UnderstandKind; target: string; words: string }): Promise<void> => {
    const dataDir = dirname(filePath);
    const chatId = readNotifySettings(dataDir)?.chatId ?? "";
    if (chatId === "") return;
    let topic = input.target;
    let context = "";
    if (input.kind === "plan") {
      const p = planRows(dataDir).find((r) => r.type === "plan" && r.key === input.target);
      if (p?.type === "plan") {
        topic = p.topic;
        const plan = loadPlan(dataDir, p.file);
        context = plan ? JSON.stringify(plan) : p.topic;
      }
    } else {
      const job = studioJobs(dataDir).find((j) => `aia-${j.id}` === input.target);
      if (job !== undefined) {
        topic = job.topic;
        const plan = loadPlan(dataDir, job.planFile);
        context = plan ? JSON.stringify(plan) : job.topic;
      }
    }
    const ask = await understand(dataDir, { kind: input.kind, target: input.target, topic, words: input.words, context }, { apiKey: liveKey(env) ?? "", transport: platformTransport(), now: now() });
    const message = askMessage(ask);
    await bot("sendMessage", { chat_id: chatId, text: message.text, ...(message.reply_markup ? { reply_markup: message.reply_markup } : {}) });
  };
  const phoneReview = phoneReviewLoop(filePath, env.CAPY_NOTIFY_TOKEN, options.notifyFetch, now, { ...(liveKey(env) !== undefined ? { apiKey: liveKey(env)! } : {}), askChief, status: phoneStatus, aiAtlasPlan, analysis, understand: understandChange });
  // weekly analysis: Monday from 12:00 Japan time, each channel once (only with the key, the phone and internet)
  const analysisTimer = setInterval(() => {
    if (env.CAPY_NOTIFY_TOKEN === undefined || options.notifyFetch === undefined || liveKey(env) === undefined || !netState().online) return;
    const due = ANALYSIS_CHANNELS.find((c) => analysisDue(dirname(filePath), c, now()));
    if (due === undefined) return;
    const bot = makeBot(env.CAPY_NOTIFY_TOKEN, options.notifyFetch, (text) => logTalk(dirname(filePath), "bot", text, now()));
    void analysis(bot, due).then((r) => { if (!r.ok) recordError(filePath, `analysis ${due}`, new Error(r.reason), now()); }).catch((error: unknown) => recordError(filePath, `analysis ${due}`, error, now()));
  }, 15 * 60_000);
  analysisTimer.unref();
  // AI Atlas studio (D-085): approved plans become videos: voice (ElevenLabs), then a drawing window.
  let studioBusy = false;
  let lastAutopilotTry = 0;
  const studioTick = async (): Promise<void> => {
    if (studioBusy) return;
    studioBusy = true;
    const dataDir = dirname(filePath);
    try {
      newJobs(dataDir, now());
      // a drawing window that never sent its video (closed, crashed): say so once
      for (const j of studioJobs(dataDir)) {
        const mine = studioRows(dataDir).filter((r) => "id" in r && r.id === j.id);
        const last = mine.at(-1);
        if (last?.type === "opened" && now().getTime() - Date.parse(last.time) >= RENDER_WAIT_MS) {
          studioFail(dataDir, j.id, "render", "the drawing window did not finish in 40 minutes", now());
          queueNotice(dataDir, "review_blocked", `studio-fail:${j.id}`, `🚫 AI Atlas video "${j.topic}" ကို ၄၀ မိနစ်အတွင်း မထုတ်နိုင်ခဲ့ပါ (window ပိတ်သွားတာ ဖြစ်နိုင်)။ Chief ကို "ပြန်ထုတ်" လို့ ပြောပါ။`, now());
        }
      }
      const rows = studioRows(dataDir);
      const open = studioJobs(dataDir).map((j) => ({ j, state: jobState(rows, j.id, now()) })).filter((x) => x.state !== "done" && x.state !== "failed");
      // D-103: with the autopilot on, nothing is voiced before this week's decision (made further down this tick)
      const waitForDecision = readAutopilot(dataDir).enabled && readAutopilotState(dataDir).decision?.v !== DECISION_VERSION;
      const voicing = waitForDecision ? undefined : open.find((x) => x.state === "voice");
      if (voicing !== undefined && isTestJob(dataDir, voicing.j.id)) {
        // test run (D-087): the free Windows voice, no credits
        if (process.platform !== "win32") studioFail(dataDir, voicing.j.id, "voice", "the Windows voice only runs on Windows", now());
        else {
          const items = testVoiceItems(dataDir, voicing.j.id);
          const list = join(workDir(dataDir, voicing.j.id), "test-voice.json");
          writeFileSync(list, JSON.stringify(items), "utf8");
          setBusy(`aia-${voicing.j.id}`, "🧪 Test အသံ ထုတ်နေတယ်", "Making the test voice");
          const code = await new Promise<number>((resolve) => {
            const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(REPO_ROOT, "scripts", "tts-windows.ps1"), "-List", list], { windowsHide: true, stdio: "ignore" });
            child.on("error", () => resolve(-1));
            child.on("close", (c) => resolve(c ?? -1));
          });
          clearBusy(`aia-${voicing.j.id}`);
          if (code === 0 && items.length > 0 && items.every((i) => existsSync(i.file))) markVoiced(dataDir, voicing.j.id, items.length, 0, now());
          else studioFail(dataDir, voicing.j.id, "voice", `the Windows voice failed (${code})`, now());
        }
      } else if (voicing !== undefined) {
        const settings = readStudioSettings(dataDir);
        const key = env.CAPY_ELEVEN_KEY;
        // D-096: the limits are checked BEFORE the owner is told the voice is being made; a job that has to wait
        // says why at once (once a day) and nothing is called
        const holds = voiceHolds(dataDir, scriptCharacters(loadPlan(dataDir, voicing.j.planFile)), now());
        if (settings === null || key === undefined || key.length < 20) {
          queueNotice(dataDir, "review_blocked", `studio-nokey:${voicing.j.id}`, `🎙 AI Atlas video "${voicing.j.topic}" ကို ထုတ်ဖို့ အသံ (ElevenLabs) ချိတ်ရသေးတယ်: setup/setup-elevenlabs.cmd ကို တစ်ခါ run ပေးပါ။`, now());
        } else if (holds.length > 0) {
          const hkey = `studio-hold:${voicing.j.id}:${ownerToday(now())}:${holds.map((h) => h.kind).join(",")}`;
          const text = `⏸ "${voicing.j.topic}" — အသံ မထုတ်သေးပါ၊ credit မသုံးပါ:\n${holds.map((h) => `• ${h.text}`).join("\n")}`;
          if (!(await studioProgress(hkey, text))) queueNotice(dataDir, "review_blocked", hkey, text, now());
        } else if (netState().online) {
          await studioProgress(`step:voice:${voicing.j.id}`, `🎙 (၁/၃) "${voicing.j.topic}" — script စစ်ပြီး အောင်တယ်။ Yan အသံ ထုတ်နေပါတယ် (၁ မိနစ်လောက်)...`);
          setBusy(`aia-${voicing.j.id}`, "🎙 AI Atlas အသံ ထုတ်နေတယ်", "Making the AI Atlas voice");
          // the content plan sets the daily limit and AI Atlas's share of the month (D-086)
          const plan = planFor(dataDir, monthOf(now()));
          // the credit guard (D-079) with ElevenLabs' own balance: keeps the Battle Atlas reserve whatever else used credits
          const guard = async (characters: number): Promise<{ ok: boolean; reason: string }> => {
            const account = await elevenLabsAccount(key, elevenAccountFetch);
            // D-103: with the autopilot on, the live balance decides: Battle Atlas's share is kept, AI Atlas uses the rest
            if (readAutopilot(dataDir).enabled) {
              if (account === undefined) return { ok: false, reason: "ElevenLabs balance ကို ဖတ်မရလို့ credit မသုံးပါ" };
              return voiceAllowed(voiceBudget(dataDir, account, now()), characters);
            }
            const check = checkCredits(dataDir, "elevenlabs", `AI Atlas ${voicing.j.id}`, characters, account?.left, now());
            // and the content plan's reserve for the Battle Atlas long videos still to make this month (about 30,000 each)
            const reserve = Math.max(0, plan.battleAtlas.longVideos - plan.battleAtlas.done) * 30_000;
            if (check.ok && account !== undefined && account.left - characters < reserve) return { ok: false, reason: `only ${account.left} characters left; ${reserve} are kept for Battle Atlas` };
            return check;
          };
          const r = await voiceJob(dataDir, voicing.j.id, { apiKey: key, settings: { ...settings, dailyCharacters: plan.elevenlabs.dailyCharacters }, http: elevenHttp(), now: now(), monthlyCharacters: plan.elevenlabs.aiAtlasCharacters, guard });
          if (r.ok) {
            const voiced = studioRows(dataDir).filter((x) => x.type === "voiced" && x.id === voicing.j.id).at(-1);
            if (voiced?.type === "voiced") recordSpend(dataDir, "elevenlabs", `AI Atlas ${voicing.j.id}`, voiced.characters, voiced.characters, now());
          }
          clearBusy(`aia-${voicing.j.id}`);
          if (!r.ok && r.reason === "month") queueNotice(dataDir, "review_blocked", `studio-month:${voicing.j.id}:${monthOf(now())}`, `🎙 ဒီလ AI Atlas အတွက် ElevenLabs share (${plan.elevenlabs.aiAtlasCharacters} စာလုံး) ပြည့်ပါပြီ။ ကျန်တာကို Battle Atlas အတွက် ချန်ထားလို့ "${voicing.j.topic}" ကို မထုတ်သေးပါ။ ထပ်သုံးချင်ရင် Chief ကို ပြောပါ။`, now());
          if (!r.ok && r.reason === "wait") queueNotice(dataDir, "review_blocked", `studio-limit:${voicing.j.id}:${ownerToday(now())}`, `🎙 ဒီနေ့ ElevenLabs limit (${plan.elevenlabs.dailyCharacters} စာလုံး) ပြည့်လို့ "${voicing.j.topic}" ကို မနက်ဖြန် ဆက်ထုတ်ပါမယ်။`, now());
          else if (!r.ok && jobState(studioRows(dataDir), voicing.j.id, now()) === "failed") queueNotice(dataDir, "review_blocked", `studio-voice:${voicing.j.id}`, `🚫 AI Atlas အသံ မထုတ်နိုင်ပါ: ${r.reason}`, now());
        }
      }
      const toDraw = open.find((x) => x.state === "render");
      if (toDraw !== undefined && !open.some((x) => x.state === "rendering") && process.platform === "win32") {
        const edge = [join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"), join(process.env.ProgramFiles ?? "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe")].find((p) => existsSync(p));
        if (edge === undefined) studioFail(dataDir, toDraw.j.id, "render", "Microsoft Edge was not found", now());
        else {
          appendFileSync(join(dataDir, "aia-studio.jsonl"), `${JSON.stringify({ type: "opened", id: toDraw.j.id, time: now().toISOString() })}\n`, "utf8");
          if (!isTestJob(dataDir, toDraw.j.id)) await studioProgress(`step:render:${toDraw.j.id}`, `🎬 (၂/၃) "${toDraw.j.topic}" — video ဆွဲနေပါတယ် (၂–၃ မိနစ်)။ Laptop မှာ Edge window ပွင့်နေရင် မပိတ်ပါနဲ့။`);
          const profile = join(process.env.LOCALAPPDATA ?? dataDir, "AIAgentsCompany", "edge-draw");
          mkdirSync(profile, { recursive: true });
          const child = spawn(edge, [`--app=${origin}/aia/${toDraw.j.id}/render?auto=1`, `--user-data-dir=${profile}`, "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--no-first-run"], { detached: true, stdio: "ignore", windowsHide: false });
          child.on("error", (error) => recordError(filePath, "aia studio window", error, now()));
          child.unref();
        }
      }
      // the content plan (D-086): morning brief 09:00, the AI Atlas plan card the day before (12:00), Battle Atlas reminders
      if (env.CAPY_NOTIFY_TOKEN !== undefined && options.notifyFetch !== undefined && netState().online) {
        const chatId = readNotifySettings(dataDir)?.chatId ?? "";
        const bot = makeBot(env.CAPY_NOTIFY_TOKEN, options.notifyFetch, (text) => logTalk(dataDir, "bot", text, now()));
        const briefDate = briefDue(dataDir, now());
        if (briefDate !== undefined && chatId !== "") {
          markPlanLog(dataDir, { type: "brief", date: briefDate, time: now().toISOString() });
          const views = reviewViews(dataDir, now());
          const waiting = views.filter((v) => v.status === "waiting").length;
          const queued = views.filter((v) => v.status === "waiting" || v.status === "approved").map((v) => v.publishAt);
          await bot("sendMessage", { chat_id: chatId, text: morningBrief(dataDir, now(), { aiAtlasCharacters: charactersThisMonth(dataDir, now()) }, waiting, queued) });
        }
        const reminder = battleReminderDue(dataDir, now());
        if (reminder !== undefined && chatId !== "") {
          markPlanLog(dataDir, { type: "reminder", key: reminder.key, time: now().toISOString() });
          await bot("sendMessage", { chat_id: chatId, text: reminder.text });
        }
        // D-103: the AI Atlas autopilot — the week's decision from the real balance, with the weekly report
        const auto = readAutopilot(dataDir);
        if (weekDue(dataDir, now()) && chatId !== "" && now().getTime() - lastAutopilotTry > 30 * 60_000) {
          lastAutopilotTry = now().getTime();
          const account = env.CAPY_ELEVEN_KEY ? await elevenLabsAccount(env.CAPY_ELEVEN_KEY, elevenAccountFetch) : undefined;
          if (account === undefined) queueNotice(dataDir, "review_blocked", `autopilot-balance:${ownerToday(now())}`, "🧭 AI Atlas: ElevenLabs balance ကို ဖတ်မရလို့ ဒီအပတ် အစီအစဉ် မချရသေးပါ (credit မသုံးပါ)။ ElevenLabs key ကို စစ်ပါ (setup/setup-elevenlabs.cmd)။", now());
          else {
            const budget = voiceBudget(dataDir, account, now());
            const decision = decideWeek(dataDir, budget, now());
            markWeekly(dataDir, now());
            await bot("sendMessage", { chat_id: chatId, text: autopilotReport(dataDir, budget, decision, now()) });
          }
        }
        // D-104: answer the day's new YouTube and Facebook comments (TikTok has no way for apps)
        if (commentsDue(dataDir, now()) && liveKey(env) !== undefined && chatId !== "") {
          const run = await commentRun(dataDir, { creds, settings: readPublishSettings(dataDir), apiKey: liveKey(env)!, http: platformHttp(), transport: platformTransport(), now: now() });
          const summary = commentSummary(run);
          if (summary !== undefined) await bot("sendMessage", { chat_id: chatId, text: summary });
        }
        // D-104: clip ideas from YouTube retention (daily) and the week's YouTube trends (Mondays); free
        if (chatId !== "") {
          try {
            for (const text of await clipIdeas(dataDir, creds, platformHttp(), now())) await bot("sendMessage", { chat_id: chatId, text });
            const trends = await weeklyTrends(dataDir, creds, platformHttp(), now());
            if (trends !== undefined) await bot("sendMessage", { chat_id: chatId, text: trends });
          } catch (error) {
            recordError(filePath, "youtube ideas", error, now());
          }
        }
        // D-104: tomorrow's approved posts, with ⏸ for each
        const list = chatId !== "" ? dayBeforeList(dataDir, now()) : undefined;
        if (list !== undefined) await bot("sendMessage", { chat_id: chatId, text: list.text, ...(list.reply_markup ? { reply_markup: list.reply_markup } : {}) });
        for (const result of chatId !== "" ? results24hDue(dataDir, now()) : []) {
          markResult24h(dataDir, result.key);
          await bot("sendMessage", { chat_id: chatId, text: result.text });
        }
        const slot = planCardDue(dataDir, now());
        if (slot !== undefined && liveKey(env) !== undefined) {
          markPlanLog(dataDir, { type: "asked", slot, time: now().toISOString() });
          // D-103: before a title is chosen, the credits and the API money must still cover the video
          let hold: string | undefined;
          if (auto.enabled) {
            const account = env.CAPY_ELEVEN_KEY ? await elevenLabsAccount(env.CAPY_ELEVEN_KEY, elevenAccountFetch) : undefined;
            if (account === undefined) hold = "ElevenLabs balance ကို ဖတ်မရလို့";
            else {
              const budget = voiceBudget(dataDir, account, now());
              if (budget.aiAtlasCan < budget.expected) hold = `ElevenLabs မလောက်လို့ (Battle Atlas အတွက် ${budget.battleReserve.toLocaleString("en-US")} ချန်ပြီး AI Atlas သုံးလို့ရ ${budget.aiAtlasCan.toLocaleString("en-US")}၊ video တစ်ခု ~${budget.expected.toLocaleString("en-US")} လို)`;
            }
            if (hold === undefined && apiSpentThisMonth(dataDir, now()) + 0.15 > auto.apiMonthlyUsd) hold = `ဒီလ AI Atlas API ပိုက်ဆံ ($${auto.apiMonthlyUsd}) ကုန်လို့`;
          }
          if (hold !== undefined) {
            if (chatId !== "") await bot("sendMessage", { chat_id: chatId, text: `⏸ ${slot.slice(0, 10)} AI Atlas video မထုတ်ပါ — ${hold}။ Credit မသုံးပါ။` });
          } else {
            const r = await aiAtlasPlan(bot, `This video posts on ${slot.replace("T", " ")} Japan time (${myanmarTime(slot.slice(11))} Myanmar), as the content plan says. Choose a topic not made before, from what the numbers show works on Facebook and TikTok.`);
            if (!r.ok) recordError(filePath, "aia plan card", new Error(r.reason), now());
          }
        }
      }
      // a Reject with the owner's words on a video: the planner rewrites the script (checked) and the studio makes the
      // video again at once; the owner gets the new video as review cards, not a plan to approve (D-093)
      if (env.CAPY_NOTIFY_TOKEN !== undefined && options.notifyFetch !== undefined && netState().online) {
        // D-103: first "this is what I understood" (✅ / ✏️); the remake starts only after ✅
        const bot = makeBot(env.CAPY_NOTIFY_TOKEN, options.notifyFetch, (text) => logTalk(dataDir, "bot", text, now()));
        let remade = false;
        for (const item of remakesDue(dataDir, now())) {
          const change = videoChange(dataDir, item.requestId);
          if (change.state === "none") {
            // a Reject from before D-103 that never got a remake is not brought up again
            if (now().getTime() - Date.parse(item.rejectedAt) < 48 * 3600_000) await understandChange(bot, { kind: "video", target: item.requestId, words: item.feedback });
            continue;
          }
          if (change.state === "waiting" || remade) continue;
          remade = true;
          markRemake(dataDir, item.requestId, item.reviewId, now());
          const r = await aiAtlasPlan(bot, remakeNote(dataDir, { ...item, feedback: agreedNote(change.ask) }), true);
          if (!r.ok) recordError(filePath, "aia remake", new Error(r.reason), now());
        }
      }
    } catch (error) {
      recordError(filePath, "aia studio", error, now());
    } finally {
      studioBusy = false;
    }
  };
  const studioTimer = setInterval(() => void studioTick(), 60_000);
  studioTimer.unref();
  // ...or a request file dropped by Claude or the owner: data/ai-atlas-plan-request.json
  const planTimer = setInterval(() => {
    if (env.CAPY_NOTIFY_TOKEN === undefined || options.notifyFetch === undefined) return;
    const request = takePlanRequest(dirname(filePath));
    if (request === undefined) return;
    const bot = makeBot(env.CAPY_NOTIFY_TOKEN, options.notifyFetch);
    void aiAtlasPlan(bot, request.note, request.auto === true).then((r) => { if (!r.ok) recordError(filePath, "ai atlas plan", new Error(r.reason), now()); }).catch((error: unknown) => recordError(filePath, "ai atlas plan", error, now()));
  }, 60_000);
  planTimer.unref();
  // Internet watch (D-081): every minute; when it comes back after a while, the waiting uploads start at once.
  const netCheck = async (): Promise<void> => {
    const back = setOnline(await probeOnline(options.probe), now());
    if (back !== undefined) {
      if (back >= 10) queueNotice(dirname(filePath), "net", `net-back:${now().toISOString().slice(0, 16)}`, `🌐 Internet ပြန်ရပါပြီ (${back} မိနစ် ပြတ်ခဲ့)။ စောင့်နေတဲ့ upload/message တွေ ဆက်လုပ်နေပါပြီ။`, now());
      void publisher.tick();
    }
  };
  const watchNet = options.probe !== undefined || options.notifyFetch !== undefined;
  const netTimer = setInterval(() => void (watchNet ? netCheck() : undefined), 60_000);
  netTimer.unref();
  if (watchNet) void netCheck();
  // Heartbeat for the tray icon and the badge (D-081), and the AI Atlas Myanmar intake (works offline).
  const beat = (): void => {
    try {
      writeActivity(dirname(filePath), now());
    } catch (error) {
      recordError(filePath, "activity", error, now());
    }
  };
  beat();
  const beatTimer = setInterval(beat, 15_000);
  beatTimer.unref();
  // Not through exclusive(): a long job holding that queue kept the intake from ever running (2026-12-07).
  const intake = (): void => {
    try {
      allReadyIntake(dirname(filePath), now());
    } catch (error) {
      recordError(filePath, "ready intake", error, now());
    }
  };
  const intakeTimer = setInterval(intake, 5 * 60_000);
  intakeTimer.unref();
  setTimeout(intake, 20_000).unref();
  const tokens = new Map<string, StoredToken>();
  const chiefTokens = new Map<string, number>();
  const budgetTokens = new Map<string, number>();
  const moneyTokens = new Map<string, number>();
  const reviewTokens = new Map<string, number>();
  // Draft/render page tokens survive an office restart (D-081 fix): a restart while a 10-minute video was being
  // drawn made its token unknown, so its progress and the finished video were refused. Only a hash is kept.
  const renderTokenFile = join(dirname(filePath), "render-tokens.json");
  const renderTokens = new Map<string, { id: string; expiresAt: number }>();
  try {
    const saved = JSON.parse(readFileSync(renderTokenFile, "utf8")) as Record<string, { id?: unknown; expiresAt?: unknown }>;
    for (const [hash, r] of Object.entries(saved)) if (typeof r.id === "string" && typeof r.expiresAt === "number" && r.expiresAt > now().getTime()) renderTokens.set(hash, { id: r.id, expiresAt: r.expiresAt });
  } catch {
    // none saved yet
  }
  const tokenHash = (token: string): string => createHash("sha256").update(token).digest("hex");
  const goalTokens = new Map<string, StoredGoalToken>();
  const channelTokens = new Map<string, StoredChannelToken>();
  const videoTokens = new Map<string, StoredVideoToken>();
  const retryTokens = new Map<string, StoredRetryToken>();
  const onboardingTokens = new Map<string, StoredOnboardingToken>();
  const bibleTokens = new Map<string, StoredBibleToken>();
  const textTokens = new Map<string, StoredTextToken>();
  const ledgerTokens = new Map<string, StoredLedgerToken>();
  let pendingNotice: string | undefined;
  let ready = false;
  let tail: Promise<void> = Promise.resolve();

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      recordError(filePath, `${request.method ?? "?"} ${(request.url ?? "").split("?")[0]}`, error, now());
      if (!response.headersSent) {
        send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
      }
    });
  });

  // Slow or half-open connections are dropped instead of holding the office (headers 20 s, whole request
  // 15 min for the largest draft upload, idle keep-alive 5 s, at most 64 headers).
  server.headersTimeout = 20_000;
  server.requestTimeout = 15 * 60_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;
  server.maxRequestsPerSocket = 1000;

  let port = 0;
  let origin = "";
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string" || address.address !== "127.0.0.1") {
        server.close();
        reject(new Error("loopback bind failed"));
        return;
      }
      port = address.port;
      origin = `http://127.0.0.1:${port}`;
      server.removeListener("error", reject);
      server.on("error", () => undefined);
      resolve();
    });
  });

  const running: RunningOfficeServer = {
    host: LOOPBACK_HOST,
    port,
    origin,
    close: () => new Promise((resolve, reject) => {
      weather.stop();
      notices.stop();
      phoneReview.stop();
      publisher.stop();
      clearInterval(backupTimer);
      clearInterval(netTimer);
      clearInterval(beatTimer);
      clearInterval(intakeTimer);
      clearInterval(planTimer);
      clearInterval(analysisTimer);
      clearInterval(studioTimer);
      server.close((error) => {
        if (error !== undefined) {
          reject(error);
          return;
        }
        resolve();
      });
    }),
  };
  if (options.opening === undefined) {
    ready = true;
  }
  options.onListening?.(running);
  if (options.opening !== undefined) {
    await options.opening;
    ready = true;
  }
  return running;

  function exclusive<T>(work: () => T): Promise<T> {
    const result = tail.then(work);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  function issue(requestId: string, decision: OfficeDecision, stage: Stage): string {
    const csrfToken = randomBytes(32).toString("base64url");
    tokens.set(csrfToken, {
      requestId,
      decision,
      stage,
      expiresAt: now().getTime() + TOKEN_TTL_MS,
    });
    return csrfToken;
  }

  function issueGoal(stage: Stage, taskId: string, description: string): string {
    const csrfToken = randomBytes(32).toString("base64url");
    goalTokens.set(csrfToken, {
      taskId,
      description,
      stage,
      expiresAt: now().getTime() + TOKEN_TTL_MS,
    });
    return csrfToken;
  }

  function issueChannel(form: Omit<ChannelForm, "csrfToken">): string {
    const csrfToken = randomBytes(32).toString("base64url");
    channelTokens.set(csrfToken, { ...form, csrfToken, expiresAt: now().getTime() + TOKEN_TTL_MS });
    return csrfToken;
  }

  function issueVideo(form: Omit<VideoForm, "csrfToken">): string {
    const csrfToken = randomBytes(32).toString("base64url");
    videoTokens.set(csrfToken, { ...form, csrfToken, expiresAt: now().getTime() + TOKEN_TTL_MS });
    return csrfToken;
  }

  function issueLedger(form: Omit<LedgerForm, "csrfToken">): string {
    const csrfToken = randomBytes(32).toString("base64url");
    ledgerTokens.set(csrfToken, { ...form, csrfToken, expiresAt: now().getTime() + TOKEN_TTL_MS });
    return csrfToken;
  }

  function issueRetry(taskId: string, kind: RetryKind, stage: Stage): string {
    const csrfToken = randomBytes(32).toString("base64url");
    retryTokens.set(csrfToken, { taskId, kind, stage, csrfToken, expiresAt: now().getTime() + TOKEN_TTL_MS });
    return csrfToken;
  }

  function issueBible(channelId: string): string {
    const csrfToken = randomBytes(32).toString("base64url");
    bibleTokens.set(csrfToken, { stage: "commit", csrfToken, channelId, expiresAt: now().getTime() + TOKEN_TTL_MS });
    return csrfToken;
  }

  function applyBible(form: BibleForm): HttpResult {
    return applyBound(bibleTokens, form, NOT_BIBLE, (record) => {
      try {
        recordSeriesBible(filePath, { bibleId: randomUUID(), time: now().toISOString(), channelId: record.channelId, text: form.text });
      } catch {
        return { status: 400, body: officeMessagePage(NOT_BIBLE, "error") };
      }
      pendingNotice = BIBLE_RECORDED;
      return { status: 303, body: officeMessagePage(BIBLE_RECORDED), location: "/" };
    }, (record) => record.channelId === form.channelId);
  }

  // One bible form per channel: the saved bible, or for Capy Chapters the default text until one is saved.
  function bibleForms(records: readonly LogRecord[]): OfficeBibleForm[] {
    return records.flatMap((record) => {
      if (record.recordType !== "channel") {
        return [];
      }
      const saved = latestBible(records, record.channelId);
      const fallback = record.channelId === CAPY_CHAPTERS_CHANNEL.channelId ? CAPY_SERIES_BIBLE : "";
      return [{
        channelId: record.channelId,
        csrfToken: issueBible(record.channelId),
        text: saved?.text ?? fallback,
        bibleId: saved?.bibleId ?? "none",
        saved: saved !== null,
        limit: SERIES_BIBLE_LIMIT,
      }];
    });
  }

  function issueOnboarding(stage: Stage): string {
    const csrfToken = randomBytes(32).toString("base64url");
    onboardingTokens.set(csrfToken, { stage, csrfToken, expiresAt: now().getTime() + TOKEN_TTL_MS });
    return csrfToken;
  }

  function issueText(stage: Stage, decision: TextDecision, packageId?: string): string {
    const csrfToken = randomBytes(32).toString("base64url");
    textTokens.set(csrfToken, {
      stage,
      decision,
      csrfToken,
      ...(packageId === undefined ? {} : { packageId }),
      expiresAt: now().getTime() + TOKEN_TTL_MS,
    });
    return csrfToken;
  }

  function sweep(time: number): void {
    for (const [csrfToken, record] of tokens) {
      if (record.expiresAt <= time) {
        tokens.delete(csrfToken);
      }
    }
    for (const [csrfToken, record] of goalTokens) {
      if (record.expiresAt <= time) {
        goalTokens.delete(csrfToken);
      }
    }
    for (const [csrfToken, record] of channelTokens) {
      if (record.expiresAt <= time) {
        channelTokens.delete(csrfToken);
      }
    }
    for (const [csrfToken, record] of videoTokens) {
      if (record.expiresAt <= time) {
        videoTokens.delete(csrfToken);
      }
    }
    for (const [csrfToken, record] of retryTokens) {
      if (record.expiresAt <= time) {
        retryTokens.delete(csrfToken);
      }
    }
    for (const [csrfToken, record] of onboardingTokens) {
      if (record.expiresAt <= time) {
        onboardingTokens.delete(csrfToken);
      }
    }
    for (const [csrfToken, record] of bibleTokens) {
      if (record.expiresAt <= time) {
        bibleTokens.delete(csrfToken);
      }
    }
    for (const [csrfToken, record] of textTokens) {
      if (record.expiresAt <= time) {
        textTokens.delete(csrfToken);
      }
    }
    for (const [csrfToken, record] of ledgerTokens) {
      if (record.expiresAt <= time) {
        ledgerTokens.delete(csrfToken);
      }
    }
  }

  function loadRecords(): { kind: "records"; records: LogRecord[] } | { kind: "missing" } | { kind: "malformed" } {
    if (!existsSync(filePath)) {
      return { kind: "missing" };
    }
    try {
      return { kind: "records", records: readAll(filePath) };
    } catch (error) {
      return error instanceof StoreError ? { kind: "malformed" } : { kind: "missing" };
    }
  }

  function renderOffice(live = true): HttpResult {
    sweep(now().getTime());
    const loaded = loadRecords();
    if (loaded.kind === "missing") {
      return { status: 404, body: officeMessagePage(UNREADABLE, "missing") };
    }
    if (loaded.kind === "malformed") {
      return { status: 404, body: officeMessagePage(MALFORMED, "malformed") };
    }
    const records = loaded.records;
    const reviewTokens: OfficeReviewToken[] = [];
    for (const row of officeSnapshot(records)) {
      if (!cardState(row).actionable) {
        continue;
      }
      const pending = row.pendingRequest;
      if (!Object.hasOwn(row, "pendingRequest") || pending === undefined) {
        continue;
      }
      reviewTokens.push({
        requestId: pending.requestId,
        decision: "approved",
        csrfToken: issue(pending.requestId, "approved", "review"),
      });
      reviewTokens.push({
        requestId: pending.requestId,
        decision: "rejected",
        csrfToken: issue(pending.requestId, "rejected", "review"),
      });
    }
    const retries: OfficeRetryToken[] = retryChoices(records).map((choice) => ({
      taskId: choice.taskId,
      kind: choice.kind,
      csrfToken: issueRetry(choice.taskId, choice.kind, "review"),
    }));
    const notice = pendingNotice;
    pendingNotice = undefined;
    const page = officePage(records, {
      reviewTokens,
      goalToken: { csrfToken: issueGoal("review", "", "") },
      channelToken: { csrfToken: issueChannel(blankChannel()) },
      videoToken: { csrfToken: issueVideo({ channelId: "", taskId: "", description: "", stage: "review" }) },
      retryTokens: retries,
      ...(capyPilotReady(records) ? { onboarding: onboardingView(issueOnboarding("review")) } : {}),
      ...(missingPublishedEpisodes(records).length > 0
        ? { episodeUpdate: { csrfToken: issueOnboarding("review"), titles: missingPublishedEpisodes(records) } }
        : {}),
      ...(textRunOffer(records) ? { textRun: { csrfToken: issueText("review", "review") } } : {}),
      textAdapter: textRunMode(env),
      textSecret: textSecretConfigured(env) ? "configured" : "missing",
      textRunMode: textRunMode(env),
      ledgerTokens: ledgerReviewTokens(),
      bibleForms: bibleForms(records),
      doorMetaphor: { label: CAPY_DOOR_LABEL, story: CAPY_DOOR_STORY },
      ...(notice === undefined ? {} : { notice }),
    });
    return {
      status: 200,
      body: live ? liveOfficePage(page) : page,
    };
  }

  function renderState(): HttpResult {
    const loaded = loadRecords();
    if (loaded.kind !== "records") {
      return { status: 404, body: "{\"error\":\"unavailable\"}", contentType: "application/json; charset=utf-8" };
    }
    return {
      status: 200,
      body: JSON.stringify({ ...officeSceneModel(loaded.records), summary: stateSummary(loaded.records), desk: deskState(), weather: weather.current(), health: healthSummary(), money: moneyState() }),
      contentType: "application/json; charset=utf-8",
    };
  }

  // Read-only numbers for the live dashboard: mode, the current episode and its text spend.
  function stateSummary(records: readonly LogRecord[]): {
    mode: string;
    secret: string;
    episode: { taskId: string; number: number; title: string } | null;
    textSpentUsd: string;
    ceilingUsd: string;
    ceilingRaised: boolean;
  } {
    const saved = latestTarget(records);
    const limit = saved === null ? null : episodeCeiling(records, saved.taskId);
    return {
      mode: textRunMode(env),
      secret: textSecretConfigured(env) ? "configured" : "missing",
      episode: saved === null ? null : { taskId: saved.taskId, number: saved.target.episodeNumber, title: saved.target.episodeTitle },
      textSpentUsd: saved === null ? "0.000000" : microsToUsd(textSpentMicros(records, saved.taskId)),
      ceilingUsd: limit === null ? EPISODE_TEXT_CEILING : limit.ceiling,
      ceilingRaised: limit !== null && limit.override !== null,
    };
  }

  function ledgerReviewTokens(): OfficeLedgerToken[] {
    const kinds: OfficeLedgerKind[] = ["external_spend", "character_reference", "character_voice", "provider_constraint"];
    return kinds.map((kind) => ({ kind, csrfToken: issueLedger(blankLedger(kind)) }));
  }

  function blankLedger(kind: OfficeLedgerKind): Omit<LedgerForm, "csrfToken"> {
    return {
      kind,
      stage: "review",
      channelId: "",
      provider: "",
      credits: "",
      jpyAmount: "",
      spentOn: "",
      output: "",
      outcome: "",
      name: "",
      providerJobId: "",
      model: "",
      voice: "",
      constraint: "",
    };
  }

  function onboardingView(csrfToken: string): OfficeOnboarding {
    return {
      csrfToken,
      channelId: CAPY_CHAPTERS_CHANNEL.channelId,
      name: CAPY_CHAPTERS_CHANNEL.name,
      audience: CAPY_CHAPTERS_CHANNEL.audience,
      style: CAPY_CHAPTERS_CHANNEL.style,
      language: CAPY_CHAPTERS_CHANNEL.language,
      platform: CAPY_CHAPTERS_CHANNEL.platform,
      budgetAmount: CAPY_CHAPTERS_CHANNEL.budgetAmount,
      budgetCurrency: CAPY_CHAPTERS_CHANNEL.budgetCurrency,
      publishingRules: CAPY_CHAPTERS_CHANNEL.publishingRules,
      stages: CAPY_PILOT_STAGES,
      prologueTitle: CAPY_PROLOGUE.title,
      prologuePublication: "PUBLISHED",
      prologueDuration: `${CAPY_PROLOGUE.duration}s`,
      prologueOrigin: CAPY_PROLOGUE.origin,
      chapterTitle: `Chapter ${CAPY_CHAPTER_1.number}, ${CAPY_CHAPTER_1.title}`,
      chapterPublication: "PUBLISHED",
      chapterOrigin: CAPY_CHAPTER_1.origin,
      metaphorLabel: CAPY_DOOR_LABEL,
      metaphorStory: CAPY_DOOR_STORY,
    };
  }

  // One route serves both: onboarding a new log, and recording published episodes an older log is missing.
  function applyOnboarding(form: OnboardingForm): HttpResult {
    return applyBound(onboardingTokens, form, NOT_PILOT, () => {
      const records = readAll(filePath);
      const create = capyPilotReady(records);
      const missing = create ? [] : missingPublishedEpisodes(records);
      if (!create && missing.length === 0) {
        return { status: 400, body: officeMessagePage(NOT_PILOT, "error") };
      }
      if (form.stage === "review") {
        const page = create
          ? officeOnboardingConfirmationPage(onboardingView(issueOnboarding("commit")))
          : officeEpisodeUpdatePage({ csrfToken: issueOnboarding("commit"), titles: missing });
        return { status: 200, body: page };
      }
      try {
        const clock = { time: now().toISOString(), id: () => randomUUID() };
        if (create) {
          prepareCapyPilot(filePath, clock);
        } else {
          recordPublishedEpisodes(filePath, clock);
        }
      } catch {
        return { status: 400, body: officeMessagePage(NOT_PILOT, "error") };
      }
      const notice = create ? PILOT_RECORDED : EPISODES_RECORDED;
      pendingNotice = notice;
      return { status: 303, body: officeMessagePage(notice), location: "/" };
    }, () => true);
  }

  function capyChannel(records: readonly LogRecord[]): boolean {
    return records.some((record) => record.recordType === "channel" && record.channelId === CAPY_CHAPTERS_CHANNEL.channelId);
  }

  // The text run is offered once the Capy channel exists. The owner picks the episode on the review page.
  function textRunOffer(records: LogRecord[]): boolean {
    return capyChannel(records);
  }

  function textRunView(): OfficeTextRunReview | undefined {
    const records = readAll(filePath);
    if (!capyChannel(records)) {
      return undefined;
    }
    const saved = latestTarget(records);
    const fallback = nextUnpublishedEpisode(records);
    const quote = saved === null
      ? quoteTextRun({ env, taskId: capyEpisodeTask(fallback.episodeNumber), story: "No episode is saved yet." })
      : currentTextQuote(records, env, saved.taskId);
    if (quote === undefined) {
      return undefined;
    }
    const complete = saved !== null && textRunComplete(quote);
    const spent = saved === null ? 0n : textSpentMicros(records, saved.taskId);
    const limit = saved === null ? { ceiling: EPISODE_TEXT_CEILING, micros: parseMicros(EPISODE_TEXT_CEILING), override: null } : episodeCeiling(records, saved.taskId);
    // When the remaining roles do not fit, say exactly how much room is missing and the smallest episode
    // ceiling that would fit. The ceiling itself is not changed here.
    const needed = spent + quote.shortfallMicros + textRemainingMicros(records, quote.taskId);
    const blockedReason = saved === null || textRunNeedsTarget(quote)
      ? "Approve is off: save the episode number, title, and brief first."
      : complete
        ? "Approve is off: this episode's text run is complete. Change the episode number or title to start another."
        : quote.mode === "live" && latestBible(records, CAPY_CHAPTERS_CHANNEL.channelId) === null
          ? "Approve is off: this channel has no series bible yet. Save it on the channel card first, so the roles know the locked characters and style."
        : !quote.fits
          ? `Approve is off: the remaining roles need ${microsToUsd(quote.shortfallMicros)} USD more than this episode's ${limit.ceiling} USD text ceiling has left. The smallest episode ceiling that fits is ${microsToUsd(needed)} USD (${moneyFromMicros(needed)} USD in whole cents). The ceiling is not changed without the owner's OK.`
          : undefined;
    const channel = records.find((record) => record.recordType === "channel" && record.channelId === CAPY_CHAPTERS_CHANNEL.channelId);
    const remaining = channel?.recordType === "channel" ? channelRemainingCents(records, channel.channelId) : undefined;
    return {
      mode: quote.mode,
      provider: quote.provider,
      model: quote.model,
      maxInputTokens: String(quote.maxInputTokens),
      maxOutputTokens: String(quote.maxOutputTokens),
      ceiling: quote.ceiling,
      charged: quote.charged,
      currency: quote.currency,
      remainingChannel: remaining === undefined || channel?.recordType !== "channel"
        ? "none"
        : `${formatCents(remaining)} ${channel.budgetCurrency}`,
      packageId: quote.packageId,
      expected: quote.expected,
      liveModel: ANTHROPIC_MODEL,
      sections: quote.sections.map((section) => ({ title: section.title, body: section.text })),
      reusedRoles: quote.reused.map((role) => role.agent).join(", ") || "none",
      rolesToRun: quote.remaining.join(", ") || "none",
      episodeSpent: `${moneyFromMicros(spent)} of ${limit.ceiling} ${quote.currency}`,
      episodeCeiling: limit.override === null
        ? `${limit.ceiling} USD (standard)`
        : `${limit.ceiling} USD, raised by the owner on ${limit.override.time} (standard ${EPISODE_TEXT_CEILING})`,
      bibleId: quote.bible?.bibleId ?? "none saved",
      episodeNumber: String(saved?.target.episodeNumber ?? fallback.episodeNumber),
      episodeTitle: saved?.target.episodeTitle ?? fallback.episodeTitle,
      brief: saved?.target.brief ?? "",
      targetId: saved?.target.targetId ?? "none",
      saved: saved !== null,
      titleLimit: EPISODE_TITLE_LIMIT,
      briefLimit: EPISODE_BRIEF_LIMIT,
      numberMax: EPISODE_NUMBER_MAX,
      targetToken: issueText("commit", "target"),
      ...(blockedReason === undefined
        ? {
          approveToken: issueText("commit", "approved", quote.packageId),
          rejectToken: issueText("commit", "rejected", quote.packageId),
        }
        : { blockedReason }),
    };
  }

  async function applyTextRun(form: TextRunForm): Promise<HttpResult> {
    sweep(now().getTime());
    const record = textTokens.get(form.csrfToken);
    if (record === undefined || record.expiresAt <= now().getTime()) {
      if (record !== undefined) {
        textTokens.delete(form.csrfToken);
      }
      return { status: 403, body: officeMessagePage(NOT_TEXT, "error") };
    }
    if (record.stage !== form.stage || record.decision !== form.decision) {
      return { status: 403, body: officeMessagePage(NOT_TEXT, "error") };
    }
    textTokens.delete(form.csrfToken);
    if (form.stage === "review") {
      const view = textRunView();
      if (view === undefined) {
        return { status: 400, body: officeMessagePage(NOT_TEXT, "error") };
      }
      return { status: 200, body: officeTextRunPage(view) };
    }
    if (form.decision === "target") {
      const episodeNumber = normalizeEpisodeNumber(form.episodeNumber);
      const episodeTitle = normalizeTitle(form.episodeTitle);
      const brief = normalizeBrief(form.brief);
      if (episodeNumber === undefined || episodeTitle === undefined || brief === undefined) {
        return { status: 400, body: officeMessagePage(NOT_TARGET, "error") };
      }
      try {
        recordEpisodeTarget(filePath, {
          targetId: randomUUID(),
          clock: { time: now().toISOString(), id: () => randomUUID() },
          channelId: CAPY_CHAPTERS_CHANNEL.channelId,
          taskId: capyEpisodeTask(episodeNumber),
          episodeNumber,
          episodeTitle,
          brief,
        });
      } catch {
        return { status: 400, body: officeMessagePage(NOT_TARGET, "error") };
      }
      const view = textRunView();
      if (view === undefined) {
        return { status: 400, body: officeMessagePage(NOT_TEXT, "error") };
      }
      return { status: 200, body: officeTextRunPage(view) };
    }
    if (form.decision !== "approved" && form.decision !== "rejected") {
      return { status: 400, body: officeMessagePage(NOT_TEXT, "error") };
    }
    const records = readAll(filePath);
    const saved = latestTarget(records);
    if (saved === null) {
      return { status: 400, body: officeMessagePage(TEXT_NO_TARGET, "error") };
    }
    const current = currentTextQuote(records, env, saved.taskId);
    if (current === undefined) {
      return { status: 400, body: officeMessagePage(NOT_TEXT, "error") };
    }
    if (record.packageId === undefined || record.packageId !== current.packageId) {
      return { status: 409, body: officeMessagePage(TEXT_CHANGED, "error") };
    }
    if (current.mode === "live" && latestBible(records, CAPY_CHAPTERS_CHANNEL.channelId) === null) {
      return { status: 400, body: officeMessagePage(TEXT_NO_TARGET, "error") };
    }
    if (textRunNeedsTarget(current) || textRunComplete(current) || !current.fits) {
      return { status: 400, body: officeMessagePage(TEXT_NO_TARGET, "error") };
    }
    try {
      const clock = { time: now().toISOString(), id: () => randomUUID() };
      const opened = openTextRun(filePath, { taskId: saved.taskId, clock, env });
      recordOwnerDecision(filePath, {
        responseId: clock.id(),
        time: clock.time,
        requestId: opened.requestId,
        decision: form.decision,
      });
      const status = await finishTextRun(filePath, { requestId: opened.requestId, clock, env });
      const recorded = opened.quote.mode === "live" ? TEXT_LIVE_RECORDED : TEXT_RECORDED;
      const notice = status === "rejected" ? TEXT_REJECTED : status === "complete" ? recorded : status === "truncated" ? TEXT_TRUNCATED : TEXT_STOPPED;
      pendingNotice = notice;
      return { status: 303, body: officeMessagePage(notice), location: "/" };
    } catch {
      return { status: 400, body: officeMessagePage(NOT_TEXT, "error") };
    }
  }

  function blankChannel(): Omit<ChannelForm, "csrfToken"> {
    return {
      channelId: "",
      name: "",
      audience: "",
      style: "",
      language: "",
      platform: "",
      budgetAmount: "",
      budgetCurrency: "",
      publishingRules: "",
      stage: "review",
    };
  }

  function applyDecision(form: DecisionForm): HttpResult {
    sweep(now().getTime());
    const record = tokens.get(form.csrfToken);
    if (record === undefined || record.expiresAt <= now().getTime()) {
      if (record !== undefined) {
        tokens.delete(form.csrfToken);
      }
      return { status: 403, body: officeMessagePage(NOT_RECORDED, "error") };
    }
    const sameRequest = record.requestId.toLowerCase() === form.requestId.toLowerCase();
    if (!sameRequest || record.decision !== form.decision || record.stage !== form.stage) {
      return { status: 403, body: officeMessagePage(NOT_RECORDED, "error") };
    }
    tokens.delete(form.csrfToken);
    const loaded = loadRecords();
    if (loaded.kind !== "records") {
      return { status: 400, body: officeMessagePage(NOT_RECORDED, "error") };
    }
    const records = loaded.records;
    const pending = pendingFor(records, record.requestId);
    if (pending === undefined || taskClosed(records, pending.taskId)) {
      pendingNotice = pending === undefined ? NO_LONGER_PENDING : ALREADY_DECIDED;
      const page = renderOffice();
      return { status: page.status === 200 ? 409 : page.status, body: page.body };
    }
    if (form.stage === "review") {
      return {
        status: 200,
        body: officeConfirmationPage({
          taskId: pending.taskId,
          gate: pending.gate,
          exactAction: pending.exactAction,
          decision: form.decision,
          requestId: pending.requestId,
          csrfToken: issue(pending.requestId, form.decision, "commit"),
        }),
      };
    }
    const time = now().toISOString();
    try {
      recordOwnerDecision(filePath, {
        responseId: randomUUID(),
        time,
        requestId: pending.requestId,
        decision: form.decision,
      });
      settleProductionDecision(filePath, {
        requestId: pending.requestId,
        time,
        id: () => randomUUID(),
      });
    } catch {
      return { status: 400, body: officeMessagePage(NOT_RECORDED, "error") };
    }
    pendingNotice = "Decision recorded.";
    return { status: 303, body: officeMessagePage("Decision recorded."), location: "/" };
  }

  function applyGoal(form: GoalForm): HttpResult {
    sweep(now().getTime());
    const record = goalTokens.get(form.csrfToken);
    if (record === undefined || record.expiresAt <= now().getTime()) {
      if (record !== undefined) {
        goalTokens.delete(form.csrfToken);
      }
      return { status: 403, body: officeMessagePage(NOT_GOAL, "error") };
    }
    const sameText = form.stage === "review" || (record.taskId === form.taskId && record.description === form.description);
    if (record.stage !== form.stage || !sameText) {
      return { status: 403, body: officeMessagePage(NOT_GOAL, "error") };
    }
    goalTokens.delete(form.csrfToken);
    const loaded = loadRecords();
    if (loaded.kind !== "records") {
      return { status: 400, body: officeMessagePage(NOT_GOAL, "error") };
    }
    if (form.stage === "review") {
      return {
        status: 200,
        body: officeGoalConfirmationPage({
          taskId: form.taskId,
          description: form.description,
          csrfToken: issueGoal("commit", form.taskId, form.description),
        }),
      };
    }
    if (taskExists(loaded.records, form.taskId)) {
      pendingNotice = ALREADY_RECEIVED;
      const page = renderOffice();
      return { status: page.status === 200 ? 409 : page.status, body: page.body };
    }
    const time = now().toISOString();
    try {
      const before = loaded.records.length;
      acceptGoal(filePath, {
        taskId: form.taskId,
        received: { eventId: randomUUID(), time, description: form.description },
        assigned: { eventId: randomUUID(), time, description: form.description },
      });
      if (readAll(filePath).length === before) {
        pendingNotice = ALREADY_RECEIVED;
        const page = renderOffice();
        return { status: page.status === 200 ? 409 : page.status, body: page.body };
      }
    } catch {
      return { status: 400, body: officeMessagePage(NOT_GOAL, "error") };
    }
    pendingNotice = GOAL_RECORDED;
    return { status: 303, body: officeMessagePage(GOAL_RECORDED), location: "/" };
  }

  function applyChannel(form: ChannelForm): HttpResult {
    return applyBound(channelTokens, form, NOT_CHANNEL, (record) => {
      if (form.stage === "review") {
        return {
          status: 200,
          body: officeChannelConfirmationPage({
            channelId: form.channelId,
            name: form.name,
            audience: form.audience,
            style: form.style,
            language: form.language,
            platform: form.platform,
            budgetAmount: form.budgetAmount,
            budgetCurrency: form.budgetCurrency,
            publishingRules: form.publishingRules,
            csrfToken: issueChannel({ ...form, stage: "commit" }),
          }),
        };
      }
      try {
        registerChannel(filePath, {
          channelId: form.channelId,
          name: form.name,
          audience: form.audience,
          style: form.style,
          language: form.language,
          platform: form.platform,
          budgetAmount: form.budgetAmount,
          budgetCurrency: form.budgetCurrency,
          publishingRules: form.publishingRules,
          time: now().toISOString(),
        });
      } catch {
        return { status: 400, body: officeMessagePage(NOT_CHANNEL, "error") };
      }
      pendingNotice = CHANNEL_RECORDED;
      return { status: 303, body: officeMessagePage(CHANNEL_RECORDED), location: "/" };
    }, (record) => form.stage === "review" || sameChannel(record, form));
  }

  function applyVideo(form: VideoForm): HttpResult {
    return applyBound(videoTokens, form, NOT_VIDEO, () => {
      if (form.stage === "review") {
        return {
          status: 200,
          body: officeVideoConfirmationPage({
            channelId: form.channelId,
            taskId: form.taskId,
            description: form.description,
            csrfToken: issueVideo({ ...form, stage: "commit" }),
          }),
        };
      }
      try {
        submitVideo(filePath, {
          channelId: form.channelId,
          taskId: form.taskId,
          description: form.description,
          clock: { time: now().toISOString(), id: () => randomUUID() },
        });
      } catch {
        return { status: 400, body: officeMessagePage(NOT_VIDEO, "error") };
      }
      pendingNotice = VIDEO_RECORDED;
      return { status: 303, body: officeMessagePage(VIDEO_RECORDED), location: "/" };
    }, (record) => form.stage === "review" || (record.channelId === form.channelId && record.taskId === form.taskId && record.description === form.description));
  }

  function applyLedger(form: LedgerForm): HttpResult {
    return applyBound(ledgerTokens, form, NOT_LEDGER, () => {
      if (form.stage === "review") {
        return { status: 200, body: officeLedgerConfirmationPage({ ...form, csrfToken: issueLedger({ ...form, stage: "commit" }) }) };
      }
      try {
        const entryId = randomUUID();
        const time = now().toISOString();
        if (form.kind === "external_spend") {
          recordExternalSpend(filePath, {
            entryId,
            time,
            channelId: form.channelId,
            provider: form.provider,
            credits: form.credits,
            jpyAmount: form.jpyAmount,
            spentOn: form.spentOn,
            output: form.output,
            outcome: form.outcome === "failed" ? "failed" : "success",
          });
        } else if (form.kind === "character_reference") {
          recordCharacterReference(filePath, {
            entryId,
            time,
            channelId: form.channelId,
            name: form.name,
            providerJobId: form.providerJobId,
            model: form.model,
          });
        } else if (form.kind === "character_voice") {
          recordCharacterVoice(filePath, {
            entryId,
            time,
            channelId: form.channelId,
            name: form.name,
            voice: form.voice,
          });
        } else {
          recordProviderConstraint(filePath, {
            entryId,
            time,
            channelId: form.channelId,
            text: form.constraint,
          });
        }
      } catch {
        return { status: 400, body: officeMessagePage(NOT_LEDGER, "error") };
      }
      pendingNotice = LEDGER_RECORDED;
      return { status: 303, body: officeMessagePage(LEDGER_RECORDED), location: "/" };
    }, (record) => form.stage === "review" || sameLedger(record, form));
  }

  function applyRetry(form: RetryForm): HttpResult {
    return applyBound(retryTokens, form, NOT_RETRY, () => {
      if (form.stage === "review") {
        return {
          status: 200,
          body: officeRetryConfirmationPage({
            taskId: form.taskId,
            kind: form.kind,
            csrfToken: issueRetry(form.taskId, form.kind, "commit"),
          }),
        };
      }
      try {
        requestAnotherPaidAttempt(filePath, {
          taskId: form.taskId,
          kind: form.kind,
          time: now().toISOString(),
          id: () => randomUUID(),
        });
      } catch {
        return { status: 400, body: officeMessagePage(NOT_RETRY, "error") };
      }
      pendingNotice = ATTEMPT_RECORDED;
      return { status: 303, body: officeMessagePage(ATTEMPT_RECORDED), location: "/" };
    }, (record) => form.stage === "review" || (record.taskId === form.taskId && record.kind === form.kind));
  }

  function applyBound<T extends { csrfToken: string; stage: Stage; expiresAt: number }>(
    store: Map<string, T>,
    form: { csrfToken: string; stage: Stage },
    rejected: string,
    commit: (record: T) => HttpResult,
    matches: (record: T) => boolean,
  ): HttpResult {
    sweep(now().getTime());
    const record = store.get(form.csrfToken);
    if (record === undefined || record.expiresAt <= now().getTime()) {
      if (record !== undefined) {
        store.delete(form.csrfToken);
      }
      return { status: 403, body: officeMessagePage(rejected, "error") };
    }
    if (record.stage !== form.stage || !matches(record)) {
      return { status: 403, body: officeMessagePage(rejected, "error") };
    }
    store.delete(form.csrfToken);
    const loaded = loadRecords();
    if (loaded.kind !== "records") {
      return { status: 400, body: officeMessagePage(rejected, "error") };
    }
    return commit(record);
  }

  // Chief chat: one-time form tokens, and the short company picture the Chief reads before answering.
  function issueChiefToken(): string {
    const token = randomBytes(32).toString("base64url");
    chiefTokens.set(token, now().getTime() + TOKEN_TTL_MS);
    return token;
  }
  function issueRenderToken(id: string): string {
    const token = randomBytes(32).toString("base64url");
    // a page records several clips (and a long video takes a while), so its token lives 3 hours and is not
    // used up per clip
    for (const [hash, r] of renderTokens) if (r.expiresAt <= now().getTime()) renderTokens.delete(hash);
    renderTokens.set(tokenHash(token), { id, expiresAt: now().getTime() + 18 * TOKEN_TTL_MS });
    try {
      writeFileSync(`${renderTokenFile}.part`, JSON.stringify(Object.fromEntries(renderTokens)), "utf8");
      renameSync(`${renderTokenFile}.part`, renderTokenFile);
    } catch (error) {
      recordError(filePath, "render token", error, now());
    }
    return token;
  }
  function renderTokenOk(token: string | null, id: string): boolean {
    if (token === null) return false;
    const record = renderTokens.get(tokenHash(token));
    return record !== undefined && record.id === id && record.expiresAt > now().getTime();
  }
  function takeChiefToken(token: string | null): boolean {
    if (token === null) return false;
    const expires = chiefTokens.get(token);
    chiefTokens.delete(token);
    return expires !== undefined && expires > now().getTime();
  }
  function moneyState(): MoneySummary | null {
    try {
      return moneySummary(filePath, ownerToday(now()));
    } catch (error) {
      recordError(filePath, "money summary", error, now());
      return null;
    }
  }
  function todayReviews(): { waiting: number; overdue: number; nextDue: string } | undefined {
    try {
      const r = reviewSummary(dirname(filePath), now());
      return { waiting: r.waiting, overdue: r.overdue.length, nextDue: r.dueSoon[0]?.dueAt ?? "" };
    } catch {
      return undefined;
    }
  }
  function todayFollowUp(): { numbersDue: number; inboxWaiting: number } | undefined {
    try {
      return { numbersDue: analyticsDue(dirname(filePath), now()).needNumbers.length, inboxWaiting: inboxItems(dirname(filePath)).filter((i) => i.status === "new").length };
    } catch {
      return undefined;
    }
  }
  function planDecisionOf(plans: ReturnType<typeof planRows>, key: string): string {
    for (const r of plans) if (r.type === "decision" && r.key === key) return r.decision;
    return "waiting";
  }
  function companyContext(full = false): string {
    const desk = deskState();
    const money = moneyState();
    const checks = health();
    const lines = [`Today in Japan: ${ownerToday(now())}.`];
    if (desk !== null) {
      lines.push(`Channels: ${desk.channels.map((c) => `${c.name} (${c.active ? "running" : "paused"})`).join(", ")}.`);
      lines.push(`Posts today: ${desk.posts.map((p) => `${p.platform} "${p.title}" ${p.state}`).join("; ") || "none"}.`);
      lines.push(`Not recorded yet: ${desk.overdue.map((p) => `${p.date} ${p.platform} "${p.title}"`).join("; ") || "none"}.`);
      lines.push(`Coming up: ${desk.upcoming.slice(0, 5).map((p) => `${p.date} ${p.platform} "${p.title}"`).join("; ") || "none"}.`);
      lines.push(`Scripts: ${desk.scripts.map((x) => `${x.topic} (${x.state})`).join("; ") || "none"}. Storyboards: ${desk.storyboards.length}.`);
      lines.push(`Best posts: ${desk.results.slice(0, 3).map((r) => `${r.title} ${r.views} views watched ${r.watched}`).join("; ") || "no numbers yet"}.`);
    }
    if (money !== null) lines.push(`Money this month: income ¥${money.incomeMonth}, costs ¥${money.costMonth}, profit ¥${money.profitMonth}; today income ¥${money.incomeToday}.`);
    lines.push(`Health: ${checks.filter((c) => !c.ok).map((c) => c.name).join(", ") || "all fine"}.`);
    lines.push(insightsLine(dirname(filePath)));
    lines.push(`Scheduled uploads: ${publishStatus(dirname(filePath), now())}`);
    try {
      const reviews = reviewSummary(dirname(filePath), now());
      lines.push(`Videos waiting for the owner's review: ${reviews.waiting} (overdue ${reviews.overdue.length}).`);
      const waiting = reviewViews(dirname(filePath), now()).filter((v) => v.status === "waiting").slice(0, 6);
      if (waiting.length > 0) lines.push(`Waiting review cards (id | channel | platform | posts at, Japan time | caption start): ${waiting.map((v) => `${v.id} | ${v.channel ?? "battle-atlas"} | ${v.platform} | ${v.publishAt}${full ? ` | ${v.caption.slice(0, 160).replace(/\n+/g, " ")}` : ""}`).join(" ;; ")}.`);
      if (full) {
        const decided = reviewViews(dirname(filePath), now()).filter((v) => v.status !== "waiting" && v.decision !== undefined).sort((a, b) => (b.decision!.time > a.decision!.time ? 1 : -1)).slice(0, 4);
        if (decided.length > 0) lines.push(`Recent review decisions: ${decided.map((v) => `${v.id} ${v.status}${v.decision!.reason ? ` ("${v.decision!.reason.slice(0, 120)}")` : ""}`).join(" ;; ")}.`);
      }
    } catch {
      // the review log is optional
    }
    if (full) {
      try {
        const settings = readPublishSettings(dirname(filePath));
        lines.push(autopilotLine(dirname(filePath)));
        lines.push(`Automatic uploads: YouTube ${settings.youtube.enabled ? "on" : "off"}${settings.youtube.audited ? "" : " (YouTube API audit not passed yet: the owner posts YouTube from the phone)"}, Facebook ${settings.facebook.enabled ? "on" : "off"} (the owner switched them off on 2026-12-07 until the company is ready). TikTok: the owner posts. How posting works (D-091): no Private, no schedule; an approved post goes up public at its posting time (approved later, at once; more than 6 h late, not by itself); the laptop must be on and online then; a post the company does not upload gets its caption/title on the phone at the posting time.`);
      } catch {
        // optional
      }
      const plans = planRows(dirname(filePath));
      const recent = plans.filter((r): r is Extract<(typeof plans)[number], { type: "plan" }> => r.type === "plan").slice(-3);
      if (recent.length > 0) lines.push(`AI Atlas plans (key | topic | decision): ${recent.map((p) => `${p.key} | ${p.topic} | ${planDecisionOf(plans, p.key)}`).join(" ;; ")}.`);
      for (const c of ANALYSIS_CHANNELS) {
        const line = latestAdviceLine(dirname(filePath), c);
        lines.push(line || `${c}: no analysis yet.`);
      }
      lines.push(studioLines(dirname(filePath), now()));
      lines.push(planText(dirname(filePath), now(), { aiAtlasCharacters: charactersThisMonth(dirname(filePath), now()) }));
      lines.push(`Company status: ${statusText(dirname(filePath), [], now()).replace(/\n+/g, " / ").slice(0, 400)}`);
    }
    return lines.join("\n").slice(0, full ? 7000 : 3000);
  }

  function healthSummary(): { problems: number; checks: number } {
    const checks = health();
    return { problems: checks.filter((item) => !item.ok).length, checks: checks.length };
  }

  // The running channels' day, or null when the desk log cannot be read.
  function deskState(): TodaySummary | null {
    try {
      return todaySummary(readDesk(join(dirname(filePath), "posts.jsonl")), scriptPaths(filePath), ownerToday(now()), studioPaths(filePath));
    } catch {
      return null;
    }
  }

  // The posting desk is read only here: its log sits beside the event log as posts.jsonl.
  function renderPosts(): HttpResult {
    try {
      const records = readDesk(join(dirname(filePath), "posts.jsonl"));
      return { status: 200, body: renderPostingDesk(records, ownerToday(now())) };
    } catch (error) {
      if (error instanceof DeskError) {
        return { status: 500, body: officeMessagePage("The posting desk log could not be read.", "error") };
      }
      throw error;
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!isLoopback(request.socket.remoteAddress)) {
      request.resume();
      send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
      return;
    }
    if (request.headers.host !== `${LOOPBACK_HOST}:${port}`) {
      request.resume();
      send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
      return;
    }
    if (!ready) {
      request.resume();
      send(response, { status: 200, body: officeLoadingPage() });
      return;
    }
    const url = parseRequestUrl(request.url, origin);
    if (url === undefined || url.origin !== origin) {
      request.resume();
      send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
      return;
    }
    if (request.method === "GET" && url.pathname === "/office-state.json") {
      send(response, await exclusive(() => renderState()));
      return;
    }
    if (request.method === "GET" && (url.pathname === "/app-icon.png" || url.pathname === "/favicon.ico")) {
      send(response, appIcon());
      return;
    }
    if (request.method === "GET" && url.pathname === "/office-live.json") {
      try {
        send(response, { status: 200, body: JSON.stringify(officeLive(filePath, dirname(filePath), now())), contentType: "application/json; charset=utf-8" });
      } catch (error) {
        recordError(filePath, "office live", error, now());
        send(response, { status: 200, body: "{}", contentType: "application/json; charset=utf-8" });
      }
      return;
    }
    if (request.method === "GET" && (url.pathname === "/office-interior.js" || url.pathname === "/office-console.js")) {
      send(response, staticFile(fileURLToPath(new URL(`../public${url.pathname}`, import.meta.url))));
      return;
    }
    if (request.method === "GET" && url.pathname === "/office-scene.js") {
      send(response, staticFile(SCENE_FILE));
      return;
    }
    if (request.method === "GET" && url.pathname === "/vendor/three.module.js") {
      send(response, staticFile(THREE_MODULE));
      return;
    }
    if (request.method === "GET" && url.pathname === "/vendor/three.core.js") {
      send(response, staticFile(THREE_CORE));
      return;
    }
    if (request.method === "GET" && url.pathname === "/scripts") {
      send(response, await exclusive(() => ({ status: 200, body: renderScriptList(scriptPaths(filePath)) })));
      return;
    }
    if (request.method === "GET" && url.pathname.startsWith("/scripts/")) {
      let id = "";
      try {
        id = decodeURIComponent(url.pathname.slice("/scripts/".length));
      } catch {
        id = "";
      }
      const body = await exclusive(() => renderScriptPackage(scriptPaths(filePath), id));
      send(response, body === undefined ? { status: 404, body: officeMessagePage("That script was not found.", "error") } : { status: 200, body });
      return;
    }
    if (request.method === "GET" && url.pathname === "/chief") {
      send(response, { status: 200, body: renderChiefPage(filePath, ownerToday(now()), issueChiefToken(), liveKey(env) !== undefined) });
      return;
    }
    if (request.method === "POST" && url.pathname === "/chief") {
      if (url.search !== "" || !validOrigin(request.headers.origin, request.headers.referer, origin) || !validContentType(request.headers["content-type"])) {
        request.resume();
        send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const body = await readBody(request, 16384);
      if (body === "too-large" || body === "invalid") {
        send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const form = new URLSearchParams(body);
      const message = form.get("message") ?? "";
      if (!takeChiefToken(form.get("csrfToken")) || message.trim().length === 0) {
        send(response, { status: 303, body: officeMessagePage(NOT_RECORDED), location: "/chief" });
        return;
      }
      const key = liveKey(env);
      await talkToChief({ eventLog: filePath, message, context: companyContext(), today: ownerToday(now()), now, live: key !== undefined, ...(key !== undefined ? { apiKey: key } : {}) });
      send(response, { status: 303, body: officeMessagePage(NOT_RECORDED), location: "/chief" });
      return;
    }
    const dataDir = dirname(filePath);
    const issueReviewToken = (): string => {
      const token = randomBytes(32).toString("base64url");
      reviewTokens.set(token, now().getTime() + TOKEN_TTL_MS);
      return token;
    };
    const takeReviewToken = (token: string | null): boolean => {
      if (token === null) return false;
      const expires = reviewTokens.get(token);
      reviewTokens.delete(token);
      return expires !== undefined && expires > now().getTime();
    };
    const readForm = async (): Promise<URLSearchParams | null> => {
      if (url.search !== "" || !validOrigin(request.headers.origin, request.headers.referer, origin) || !validContentType(request.headers["content-type"])) {
        request.resume();
        send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
        return null;
      }
      const body = await readBody(request, 16384);
      if (body === "too-large" || body === "invalid") {
        send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
        return null;
      }
      const form = new URLSearchParams(body);
      if (!takeReviewToken(form.get("csrfToken"))) {
        send(response, { status: 303, body: officeMessagePage(NOT_RECORDED), location: url.pathname.startsWith("/lessons") ? "/lessons" : url.pathname.startsWith("/analytics") ? "/analytics" : url.pathname.startsWith("/inbox") ? "/inbox" : "/review" });
        return null;
      }
      return form;
    };
    if (request.method === "GET" && url.pathname === "/review") {
      const notes: Record<string, string> = { sent: "Sent. It is waiting for your review.", approved: "Approved.", rejected: "Rejected. The reason was saved as a lesson and a fix request was made.", undone: "Undone. The video is waiting for your review again." };
      const message = notes[url.searchParams.get("done") ?? ""] ?? "";
      send(response, await exclusive(() => ({ status: 200, body: renderReviewPage(dataDir, issueReviewToken(), message, now()) })));
      return;
    }
    const reviewVideo = /^\/review\/([a-z0-9][a-z0-9-]{0,59})\/video$/.exec(url.pathname);
    if (request.method === "GET" && reviewVideo !== null) {
      const file = videoFile(dataDir, reviewVideo[1]!);
      if (file === undefined) {
        send(response, { status: 404, body: officeMessagePage("That video was not found.", "missing") });
        return;
      }
      sendVideo(request, response, file);
      return;
    }
    if (request.method === "POST" && url.pathname === "/review/new") {
      const form = await readForm();
      if (form === null) return;
      try {
        await exclusive(() => {
          const requestId = form.get("requestId") ?? "";
          const platform = form.get("platform") ?? "";
          const caption = form.get("caption") ?? "";
          // the quality gate: the playbook's hard rules must pass before the owner sees the video
          const board = readStoryboard(studioPaths(filePath), requestId);
          if (board === undefined) throw new ReviewError("That video has no storyboard.");
          const gate = releaseGate(loadRules(), platform, board.totalSeconds, caption);
          if (!gate.ok) throw new ReviewError(`Blocked by the quality check: ${gate.problems.join(" ")}`);
          return createPackage(dataDir, { requestId, platform, publishAt: form.get("publishAt") ?? "", caption, checks: [...gate.notes, ...board.checks] }, now());
        });
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof ReviewError ? error.message : NOT_RECORDED, "error") });
        return;
      }
      send(response, { status: 303, body: officeMessagePage("Sent."), location: "/review?done=sent" });
      return;
    }
    const reviewDecision = /^\/review\/([a-z0-9][a-z0-9-]{0,59})$/.exec(url.pathname);
    if (request.method === "POST" && reviewDecision !== null) {
      const form = await readForm();
      if (form === null) return;
      const choice = form.get("decision");
      if (choice !== "approve" && choice !== "reject" && choice !== "undo") {
        send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      if (choice === "undo") {
        try {
          await exclusive(() => undoDecision(dataDir, reviewDecision[1]!, now()));
        } catch (error) {
          send(response, { status: 400, body: officeMessagePage(error instanceof ReviewError ? error.message : NOT_RECORDED, "error") });
          return;
        }
        send(response, { status: 303, body: officeMessagePage("Saved."), location: "/review?done=undone" });
        return;
      }
      try {
        await exclusive(() => decide(dataDir, reviewDecision[1]!, choice === "approve" ? "approved" : "rejected", form.get("reason") ?? "", form.getAll("areas"), now()));
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof ReviewError || error instanceof LessonError ? error.message : NOT_RECORDED, "error") });
        return;
      }
      send(response, { status: 303, body: officeMessagePage("Saved."), location: `/review?done=${choice === "approve" ? "approved" : "rejected"}` });
      return;
    }
    const packageFile = /^\/package\/([a-z0-9][a-z0-9-]{0,59})\/(FINAL\.mp4|caption\.txt|title\.txt|description\.txt|info\.txt|post-steps-my\.txt)$/.exec(url.pathname);
    if (request.method === "GET" && packageFile !== null) {
      const pkgView = reviewViews(dataDir, now()).find((v) => v.id === packageFile[1]);
      const file = join(pkgView !== undefined ? packageDirFor(dataDir, pkgView) : join(dirname(filePath), "..", "..", "content", "battle-atlas", "packages", packageFile[1]!), packageFile[2]!);
      if (!existsSync(file)) {
        send(response, { status: 404, body: officeMessagePage("That file was not found.", "missing") });
        return;
      }
      if (packageFile[2] === "FINAL.mp4") sendVideo(request, response, file);
      else send(response, { status: 200, body: readFileSync(file), contentType: "text/plain; charset=utf-8" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/analytics") {
      const message = url.searchParams.get("done") === "1" ? "Saved and analysed." : "";
      send(response, await exclusive(() => ({ status: 200, body: renderAnalyticsPage(dataDir, issueReviewToken(), message, now()) })));
      return;
    }
    const analyticsPost = /^\/analytics\/([a-z0-9][a-z0-9-]{0,59})$/.exec(url.pathname);
    if (request.method === "POST" && analyticsPost !== null) {
      const form = await readForm();
      if (form === null) return;
      const num = (k: string): number | undefined => {
        const v = (form.get(k) ?? "").replace(/[,\s%]/g, "");
        return v === "" ? undefined : Number(v);
      };
      try {
        await exclusive(() => {
          const id = analyticsPost[1]!;
          const board = readStoryboard(studioPaths(filePath), id.replace(/-(tiktok|facebook|youtube|youtube-shorts)-\d+$/, ""));
          const length = board?.totalSeconds ?? 60;
          const csv = form.get("retentionCsv") ?? "";
          const retention = csv.trim() !== "" ? parseRetentionCsv(csv, length) : parseRetention(form.get("retention") ?? "");
          const countries: Record<string, number> = {};
          for (const m of (form.get("countries") ?? "").matchAll(/([A-Za-z]{2})\s*[:= ]\s*(\d+(?:\.\d+)?)/g)) countries[m[1]!.toUpperCase()] = Number(m[2]);
          const metric = { reviewId: id, views: num("views") ?? Number.NaN, source: (csv.trim() ? "csv" : "manual") as "csv" | "manual" } as Parameters<typeof recordMetrics>[1];
          for (const k of ["likes", "comments", "shares", "saves", "followersGained", "avgWatchSeconds", "completionRate"] as const) {
            const v = num(k);
            if (v !== undefined) (metric as Record<string, unknown>)[k] = v;
          }
          if (retention.length > 0) metric.retention = retention;
          if (Object.keys(countries).length > 0) metric.countries = countries;
          recordMetrics(dataDir, metric, now());
          analyze(dataDir, id, now());
        });
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof AnalyticsError ? error.message : NOT_RECORDED, "error") });
        return;
      }
      send(response, { status: 303, body: officeMessagePage("Saved."), location: "/analytics?done=1" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/inbox") {
      const notes: Record<string, string> = { added: "Added. Check the drafts below.", approved: "Reply approved.", skipped: "Skipped." };
      send(response, await exclusive(() => ({ status: 200, body: renderInboxPage(dataDir, issueReviewToken(), notes[url.searchParams.get("done") ?? ""] ?? "") })));
      return;
    }
    if (request.method === "POST" && url.pathname === "/inbox/new") {
      const form = await readForm();
      if (form === null) return;
      try {
        const key = liveKey(env);
        await addComments({ eventLog: filePath, platform: form.get("platform") ?? "", video: form.get("video") ?? "", text: form.get("comments") ?? "", today: ownerToday(now()), now, live: key !== undefined, ...(key !== undefined ? { apiKey: key } : {}) });
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof InboxError ? error.message : NOT_RECORDED, "error") });
        return;
      }
      send(response, { status: 303, body: officeMessagePage("Added."), location: "/inbox?done=added" });
      return;
    }
    const inboxPost = /^\/inbox\/([a-f0-9]{12})$/.exec(url.pathname);
    if (request.method === "POST" && inboxPost !== null) {
      const form = await readForm();
      if (form === null) return;
      const action = form.get("action");
      if (action !== "approve" && action !== "skip") {
        send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      try {
        await exclusive(() => decideReply(dataDir, inboxPost[1]!, action, form.get("reply") ?? "", now()));
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof InboxError ? error.message : NOT_RECORDED, "error") });
        return;
      }
      send(response, { status: 303, body: officeMessagePage("Saved."), location: `/inbox?done=${action === "approve" ? "approved" : "skipped"}` });
      return;
    }
    if (request.method === "GET" && url.pathname === "/lessons") {
      send(response, await exclusive(() => ({ status: 200, body: renderLessonsPage(dataDir, issueReviewToken()) })));
      return;
    }
    const lessonToggle = /^\/lessons\/([a-f0-9]{12})$/.exec(url.pathname);
    if (request.method === "POST" && lessonToggle !== null) {
      const form = await readForm();
      if (form === null) return;
      await exclusive(() => setLessonActive(dataDir, lessonToggle[1]!, form.get("active") === "1", now()));
      send(response, { status: 303, body: officeMessagePage("Saved."), location: "/lessons" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/calendar") {
      send(response, await exclusive(() => ({ status: 200, body: renderCalendarPage(calendarRows(dirname(filePath), now())) })));
      return;
    }
    if (request.method === "GET" && url.pathname === "/report") {
      send(response, await exclusive(() => ({ status: 200, body: renderReportPage(weeklyReport(filePath, now())) })));
      return;
    }
    if (request.method === "GET" && url.pathname === "/assets") {
      send(response, { status: 200, body: renderAssetsPage() });
      return;
    }
    if (request.method === "GET" && url.pathname === "/budget") {
      const token = randomBytes(32).toString("base64url");
      budgetTokens.set(token, now().getTime() + TOKEN_TTL_MS);
      const saved = url.searchParams.get("saved") === "1" ? "Saved. The daily run and the Chief now keep this month inside the budget." : "";
      try {
        const status = await exclusive(() => budgetStatus(filePath, ownerToday(now())));
        send(response, { status: 200, body: renderBudgetPage(status, token, saved) });
      } catch (error) {
        recordError(filePath, "budget", error, now());
        send(response, { status: 500, body: officeMessagePage("The budget could not be read.", "error") });
      }
      return;
    }
    if (request.method === "POST" && url.pathname === "/budget") {
      if (url.search !== "" || !validOrigin(request.headers.origin, request.headers.referer, origin) || !validContentType(request.headers["content-type"])) {
        request.resume();
        send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const body = await readBody(request, 2048);
      if (body === "too-large" || body === "invalid") {
        send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const form = new URLSearchParams(body);
      const token = form.get("csrfToken");
      const expires = token === null ? undefined : budgetTokens.get(token);
      if (token !== null) budgetTokens.delete(token);
      const raw = (form.get("monthlyBudgetYen") ?? "").replace(/[,\s¥]/g, "");
      if (expires === undefined || expires <= now().getTime() || !/^\d{1,7}$/.test(raw)) {
        send(response, { status: 303, body: officeMessagePage(NOT_RECORDED), location: "/budget" });
        return;
      }
      try {
        await exclusive(() => setMonthlyBudget(filePath, Number(raw)));
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof BudgetError ? error.message : NOT_RECORDED, "error") });
        return;
      }
      send(response, { status: 303, body: officeMessagePage("Saved."), location: "/budget?saved=1" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/policy") {
      send(response, { status: 200, body: renderPolicyPage(dirname(filePath)) });
      return;
    }
    if (request.method === "GET" && url.pathname === "/money") {
      const summary = moneyState();
      const token = randomUUID();
      moneyTokens.set(token, now().getTime() + TOKEN_TTL_MS);
      const notes: Record<string, string> = { saved: "Saved." };
      send(response, summary === null ? { status: 500, body: officeMessagePage("The money log could not be read.", "error") } : { status: 200, body: renderMoneyPage(summary, token, notes[url.searchParams.get("done") ?? ""] ?? "") });
      return;
    }
    // Money records (D-075): income, one-off costs, and the plan history (start, change, stop).
    if (request.method === "POST" && url.pathname === "/money") {
      if (url.search !== "" || !validOrigin(request.headers.origin, request.headers.referer, origin) || !validContentType(request.headers["content-type"])) {
        request.resume();
        send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const body = await readBody(request, 4096);
      if (body === "too-large" || body === "invalid") {
        send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const form = new URLSearchParams(body);
      const token = form.get("csrfToken");
      const expires = token === null ? undefined : moneyTokens.get(token);
      if (token !== null) moneyTokens.delete(token);
      if (expires === undefined || expires <= now().getTime()) {
        send(response, { status: 303, body: officeMessagePage(NOT_RECORDED), location: "/money" });
        return;
      }
      const f = Object.fromEntries(form.entries());
      try {
        await exclusive(() => {
          const action = f.action;
          if (action === "income" || action === "expense") {
            const amount = Number(String(f.amount ?? "").replace(/[,\s¥$]/g, ""));
            addMoney(filePath, { recordType: action, id: `${action}-${randomUUID().slice(0, 8)}`, date: f.date ?? "", source: f.source ?? "", channel: f.channel ?? "", amount, currency: f.currency, note: f.note ?? "" });
          } else if (action === "start") startSubscription(filePath, { ...f, amount: String(f.amount ?? "").replace(/[,\s¥$]/g, "") });
          else if (action === "change") changeSubscription(filePath, { ...f, amount: String(f.amount ?? "").replace(/[,\s¥$]/g, "") });
          else if (action === "stop") stopSubscription(filePath, f);
          else throw new SubscriptionError("Unknown action.");
        });
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof SubscriptionError || error instanceof MoneyError ? error.message : NOT_RECORDED, "error") });
        return;
      }
      send(response, { status: 303, body: officeMessagePage("Saved."), location: "/money?done=saved" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/health") {
      send(response, await exclusive(() => ({ status: 200, body: renderHealthPage(health(), recentErrors(filePath)) })));
      return;
    }
    if (request.method === "GET" && url.pathname === "/studio") {
      send(response, await exclusive(() => ({ status: 200, body: renderStudioList(studioPaths(filePath)) })));
      return;
    }
    if (request.method === "GET" && url.pathname.startsWith("/studio/")) {
      let id = "";
      try {
        id = decodeURIComponent(url.pathname.slice("/studio/".length));
      } catch {
        id = "";
      }
      const board = await exclusive(() => readStoryboard(studioPaths(filePath), id));
      let maps: MapStatus | undefined;
      if (board !== undefined) {
        const paths = mapPaths(filePath);
        maps = { hasSpec: existsSync(join(paths.specs, `${board.requestId}.json`)), rendered: listRenders(paths, board.requestId).map((clip) => clip.shot), draftSaved: draftInfo(paths, board.requestId) !== undefined };
      }
      send(response, board === undefined ? { status: 404, body: officeMessagePage("That storyboard was not found.", "error") } : { status: 200, body: renderStoryboardPage(board, maps) });
      return;
    }
    if (request.method === "GET" && url.pathname === "/map-render.js") {
      send(response, staticFile(RENDER_SCRIPT));
      return;
    }
    if (request.method === "GET" && (url.pathname.startsWith("/maps/") || url.pathname.startsWith("/fonts/"))) {
      const kind = url.pathname.startsWith("/maps/") ? "maps" : "fonts";
      const asset = assetFile(kind, url.pathname.slice(kind.length + 2));
      send(response, asset === undefined ? { status: 404, body: officeMessagePage("That map file was not found.", "missing") } : { status: 200, body: asset.body, contentType: asset.contentType });
      return;
    }
    if (request.method === "GET" && url.pathname === "/aia-render.js") {
      send(response, staticFile(AIA_SCRIPT));
      return;
    }
    // AI Atlas studio (D-085): the drawing window, its voice files, its progress and the finished video
    const aiaMatch = /^\/aia\/([a-z0-9][a-z0-9-]{0,59})(\/render|\/video|\/status|\/voice\/line-(\d{2})\.json)?$/.exec(url.pathname);
    if (aiaMatch !== null && validJobId(aiaMatch[1]!)) {
      const id = aiaMatch[1]!;
      const dataDir = dirname(filePath);
      if (request.method === "GET" && aiaMatch[2] === "/video") {
        const file = studioVideoFile(dataDir, id);
        if (file === undefined) send(response, { status: 404, body: officeMessagePage("That video was not found.", "missing") });
        else sendVideo(request, response, file);
        return;
      }
      if (request.method === "GET" && aiaMatch[2] === "/render") {
        const data = renderData(dataDir, id, issueRenderToken(`aia:${id}`));
        send(response, data === undefined ? { status: 404, body: officeMessagePage("That AI Atlas video is not known.", "missing") } : { status: 200, body: studioPage(data) });
        return;
      }
      if (request.method === "GET" && aiaMatch[3] !== undefined) {
        const file = [".mp3", ".wav"].map((ext) => join(workDir(dataDir, id), `line-${aiaMatch[3]}${ext}`)).find((f) => existsSync(f)) ?? "";
        if (file === "") {
          send(response, { status: 404, body: officeMessagePage("That voice file was not found.", "missing") });
          return;
        }
        send(response, { status: 200, body: JSON.stringify({ wav: readFileSync(file).toString("base64") }), contentType: "application/json" });
        return;
      }
      if (request.method === "POST" && aiaMatch[2] === "/status") {
        if (!validOrigin(request.headers.origin, request.headers.referer, origin) || !renderTokenOk(url.searchParams.get("token"), `aia:${id}`)) {
          request.resume();
          send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
          return;
        }
        const body = await readBody(request, 2048);
        try {
          const st = JSON.parse(typeof body === "string" && body !== "too-large" && body !== "invalid" ? body : "{}") as { state?: unknown; message?: unknown };
          const message = String(st.message ?? "").slice(0, 300);
          if (st.state === "done") clearBusy(`aia-${id}`);
          else setBusy(`aia-${id}`, `🎬 AI Atlas video: ${message}`.slice(0, 120), "Making an AI Atlas video");
          if (st.state === "failed") {
            studioFail(dataDir, id, "render", message, now());
            clearBusy(`aia-${id}`);
            queueNotice(dataDir, "review_blocked", `studio-fail:${id}`, `🚫 AI Atlas video (${id}) မထုတ်နိုင်ခဲ့ပါ: ${message}`, now());
          }
          send(response, { status: 204, body: "" });
        } catch {
          send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
        }
        return;
      }
      if (request.method === "POST" && aiaMatch[2] === undefined) {
        const type = request.headers["content-type"];
        if (!validOrigin(request.headers.origin, request.headers.referer, origin) || typeof type !== "string" || !/^video\/mp4\b/.test(type) || !renderTokenOk(url.searchParams.get("token"), `aia:${id}`)) {
          request.resume();
          send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
          return;
        }
        const bytes = await readBytes(request, PREVIEW_BODY_LIMIT);
        if (bytes === "too-large" || bytes === "invalid") {
          send(response, { status: 413, body: officeMessagePage("That video is too large.", "error") });
          return;
        }
        try {
          const saved = saveStudioVideo(dataDir, id, bytes, Number(url.searchParams.get("seconds")) || 0, now());
          clearBusy(`aia-${id}`);
          if (!isTestJob(dataDir, id) && !/HELD\.mp4$/.test(saved)) {
            const done = studioRows(dataDir).filter((r) => r.type === "rendered" && r.id === id).at(-1);
            void studioProgress(`step:checked:${id}`, `🔎 (၃/၃) Company စစ်ပြီး အောင်တယ် (${done?.type === "rendered" ? Math.round(done.seconds) : "?"} စက္ကန့်၊ 1080×1920)။ Review card ၁ မိနစ်အတွင်း ရောက်မယ်။`);
            intake(); // the cards go out with the next card round (every minute)
          }
          // a test video goes straight to the phone, marked TEST (no review card, never posted)
          if (isTestJob(dataDir, id) && env.CAPY_NOTIFY_TOKEN !== undefined && options.notifyFetch !== undefined) {
            const chatId = readNotifySettings(dataDir)?.chatId ?? "";
            const bot = makeBot(env.CAPY_NOTIFY_TOKEN, options.notifyFetch, (text) => logTalk(dataDir, "bot", text, now()));
            void sendTestVideo(bot, chatId, id, readFileSync(saved)).catch((error: unknown) => {
              recordError(filePath, "aia test send", error, now());
              queueNotice(dataDir, "review_blocked", `studio-test-send:${id}`, `🧪 Test video ထုတ်ပြီးပါပြီ၊ ဒါပေမဲ့ Telegram ကို မပို့နိုင်ပါ (${error instanceof Error ? error.message.slice(0, 120) : "error"})။ Laptop ထဲက content/ai-atlas/work/${id}/TEST.mp4 မှာ ကြည့်လို့ရပါတယ်။`, now());
            });
          }
          send(response, { status: 200, contentType: "application/json; charset=utf-8", body: JSON.stringify({ file: saved.slice(saved.indexOf("content")) }) });
        } catch (error) {
          send(response, { status: 400, body: officeMessagePage(error instanceof Error ? error.message : NOT_RECORDED, "error") });
        }
        return;
      }
    }
    if (request.method === "GET" && url.pathname === "/draft-cut.js") {
      send(response, staticFile(DRAFT_SCRIPT));
      return;
    }
    if (request.method === "GET" && url.pathname === "/brand.js") {
      send(response, staticFile(BRAND_SCRIPT));
      return;
    }
    if (request.method === "GET" && url.pathname === "/status-badge.js") {
      send(response, staticFile(BADGE_SCRIPT));
      return;
    }
    if (request.method === "GET" && url.pathname === "/activity.json") {
      send(response, { status: 200, body: JSON.stringify(writeActivity(dataDir, now())), contentType: "application/json" });
      return;
    }
    const audioAsset = /^\/audio-asset\/([a-z0-9][a-z0-9-]{0,59})\.json$/.exec(url.pathname);
    if (request.method === "GET" && audioAsset !== null) {
      const file = audioAssetFile(audioAsset[1]!);
      if (file === undefined) {
        send(response, { status: 404, body: officeMessagePage("That sound is not in the license registry.", "missing") });
        return;
      }
      send(response, { status: 200, body: JSON.stringify({ wav: readFileSync(file).toString("base64") }), contentType: "application/json" });
      return;
    }
    // Voice chunks are sent wrapped in JSON: download managers (IDM) catch .wav requests in the window.
    const voiceMatch = /^\/voice\/([a-z0-9][a-z0-9-]{0,59})\/(chunk-\d{3})\.json$/.exec(url.pathname);
    if (request.method === "GET" && voiceMatch !== null) {
      const file = join(voicePaths(filePath).voice, voiceMatch[1]!, `${voiceMatch[2]!}.wav`);
      if (!existsSync(file)) {
        send(response, { status: 404, body: officeMessagePage("That voice file was not found.", "missing") });
        return;
      }
      send(response, { status: 200, body: JSON.stringify({ wav: readFileSync(file).toString("base64") }), contentType: "application/json" });
      return;
    }
    // The daily run's draft window goes from one video to the next: the long video, then its clips (D-074).
    if (request.method === "GET" && url.pathname === "/draft-next") {
      const next = draftQueue(filePath)[0];
      if (next === undefined) {
        send(response, { status: 200, body: officeMessagePage("Every video has its draft. You can close this window.") });
        return;
      }
      send(response, { status: 303, body: officeMessagePage("Next draft."), location: `/draft/${encodeURIComponent(next.id)}?auto=1&then=${next.then}` });
      return;
    }
    const thumbMatch = /^\/draft\/([a-z0-9][a-z0-9-]{0,59})\/thumb$/.exec(url.pathname);
    if (request.method === "POST" && thumbMatch !== null) {
      const id = thumbMatch[1]!;
      const type = request.headers["content-type"];
      if (!validOrigin(request.headers.origin, request.headers.referer, origin) || typeof type !== "string" || !/^image\/jpeg\b/.test(type) || !renderTokenOk(url.searchParams.get("token"), `draft:${id}`)) {
        request.resume();
        send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const bytes = await readBytes(request, THUMB_BODY_LIMIT);
      if (bytes === "too-large" || bytes === "invalid") {
        send(response, { status: 413, body: officeMessagePage("That picture is too large.", "error") });
        return;
      }
      try {
        const saved = await exclusive(() => saveThumbnail(mapPaths(filePath), id, bytes));
        send(response, { status: 200, contentType: "application/json; charset=utf-8", body: JSON.stringify(saved) });
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof MapSpecError ? error.message : NOT_RECORDED, "error") });
      }
      return;
    }
    const previewMatch = /^\/draft\/([a-z0-9][a-z0-9-]{0,59})\/preview$/.exec(url.pathname);
    if (request.method === "POST" && previewMatch !== null) {
      const id = previewMatch[1]!;
      const type = request.headers["content-type"];
      if (!validOrigin(request.headers.origin, request.headers.referer, origin) || typeof type !== "string" || !/^video\/mp4\b/.test(type) || !renderTokenOk(url.searchParams.get("token"), `draft:${id}`)) {
        request.resume();
        send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const bytes = await readBytes(request, PREVIEW_BODY_LIMIT);
      if (bytes === "too-large" || bytes === "invalid") {
        send(response, { status: 413, body: officeMessagePage("That video is too large.", "error") });
        return;
      }
      try {
        const lang = url.searchParams.get("lang") === "my" ? "my" : "en";
        const saved = await exclusive(() => savePreview(mapPaths(filePath), id, bytes, lang));
        send(response, { status: 200, contentType: "application/json; charset=utf-8", body: JSON.stringify(saved) });
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof MapSpecError ? error.message : NOT_RECORDED, "error") });
      }
      return;
    }
    const statusMatch = /^\/draft\/([a-z0-9][a-z0-9-]{0,59})\/status$/.exec(url.pathname);
    if (request.method === "POST" && statusMatch !== null) {
      const id = statusMatch[1]!;
      if (!validOrigin(request.headers.origin, request.headers.referer, origin) || !renderTokenOk(url.searchParams.get("token"), `draft:${id}`)) {
        request.resume();
        send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const body = await readBody(request, 2048);
      try {
        if (body === "too-large" || body === "invalid") throw new MapSpecError("Bad status.");
        const status = recordRenderStatus(filePath, id, body);
        if (status.state === "failed") recordError(filePath, `draft ${id}`, new Error(status.message), now());
        send(response, { status: 204, body: "" });
      } catch {
        send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
      }
      return;
    }
    const draftMatch = /^\/draft\/([a-z0-9][a-z0-9-]{0,59})$/.exec(url.pathname);
    if (request.method === "GET" && draftMatch !== null) {
      const id = draftMatch[1]!;
      const board = await exclusive(() => readStoryboard(studioPaths(filePath), id));
      if (board === undefined) {
        send(response, { status: 404, body: officeMessagePage("There is no storyboard for that video yet.", "missing") });
        return;
      }
      const paths = mapPaths(filePath);
      let spec;
      try {
        spec = readMapSpec(paths, id);
      } catch {
        spec = undefined;
      }
      const lang = url.searchParams.get("lang") === "my" ? "my" : "en";
      const sections = scriptSections(dirname(filePath), id);
      const timeline = readTimeline(voicePaths(filePath), id);
      const audio = timeline === undefined ? undefined : audioPlan(id, timeline.shots, (spec?.shots ?? []) as never);
      send(response, { status: 200, body: renderDraftPage(board as unknown as DraftBoard, spec, issueRenderToken(`draft:${id}`), draftInfo(paths, id, lang), timeline, lang, { title: sections.myTitle, lines: sections.myLines }, audio) });
      return;
    }
    if (request.method === "POST" && draftMatch !== null) {
      const id = draftMatch[1]!;
      const type = request.headers["content-type"];
      if (!validOrigin(request.headers.origin, request.headers.referer, origin) || typeof type !== "string" || !/^video\/mp4\b/.test(type) || !renderTokenOk(url.searchParams.get("token"), `draft:${id}`)) {
        request.resume();
        send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const bytes = await readBytes(request, RENDER_BODY_LIMIT);
      if (bytes === "too-large" || bytes === "invalid") {
        send(response, { status: 413, body: officeMessagePage("That video is too large.", "error") });
        return;
      }
      try {
        const lang = url.searchParams.get("lang") === "my" ? "my" : "en";
        const saved = await exclusive(() => saveDraft(mapPaths(filePath), id, bytes, lang));
        await exclusive(() => {
          try {
            const problems = recordDraftAssets(mapPaths(filePath).drafts, lang === "my" ? `${id}.my` : id, draftAssets(lang === "my" ? {} : (() => {
              const tl = readTimeline(voicePaths(filePath), id);
              let specShots: never[] = [];
              try {
                specShots = (readMapSpec(mapPaths(filePath), id)?.shots ?? []) as never[];
              } catch {
                specShots = [];
              }
              const plan = tl === undefined ? undefined : audioPlan(id, tl.shots, specShots);
              return { voiceProvider: tl?.provider, music: [...(plan?.music ? [plan.music.id] : []), ...new Set((plan?.sfx ?? []).map((f) => f.id))] };
            })()), undefined, now());
            if (problems.some((p) => !p.includes("Test drafts only"))) recordError(filePath, `assets ${id}`, new Error(problems.join(" ")), now());
          } catch (error) {
            recordError(filePath, `assets ${id}`, error, now());
          }
        });
        // A draft with a voice goes to the owner's review automatically, on the release plan's slots
        // (D-074: YouTube long Sunday 23:00, its clips on TikTok daily and three on Shorts, the Burmese long
        // on Facebook the Wednesday after; a stand-alone short keeps the daily TikTok/Facebook slots).
        await exclusive(() => {
          try {
            if (readTimeline(voicePaths(filePath), id) === undefined) return;
            const dataDir = dirname(filePath);
            const board = readStoryboard(studioPaths(filePath), id);
            const format = board?.format ?? "short";
            const views = reviewViews(dataDir, now());
            const parentId = format === "clip" ? board?.parent : format === "long" ? id : undefined;
            const youtubeAt = parentId === undefined ? undefined : views.filter((v) => v.requestId === parentId && v.platform === "youtube").at(-1)?.publishAt;
            const clipCount = parentId === undefined ? undefined : readStoryboard(studioPaths(filePath), parentId)?.clips?.length;
            const slots = slotsFor({ format, lang: lang === "my" ? "my" : "en", myYoutube: readPublishSettings(dataDir).youtubeMy.enabled, ...(board?.clip ? { clipNumber: board.clip.number } : {}), ...(youtubeAt ? { youtubeAt } : {}), ...(clipCount ? { clipCount } : {}), now: now(), nextDaily: (h, m) => nextSlot(now(), h, m) });
            const seconds = readTimeline(voicePaths(filePath), id)?.totalSeconds ?? board?.totalSeconds ?? 0;
            for (const slot of slots) {
              if (views.some((v) => v.requestId === id && v.platform === slot.platform && v.status === "waiting")) continue;
              const caption = scriptCaption(dataDir, id, slot.platform);
              const gate = releaseGate(loadRules(), slot.platform, seconds, caption);
              if (!gate.ok) {
                recordError(filePath, `review ${id}`, new Error(`Not sent to review (${slot.platform}): ${gate.problems.join(" ")}`), now());
                // Not silent (D-077): the owner hears which video was held back and why.
                const mmss = `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
                queueNotice(dataDir, "review_blocked", `blocked:${id}:${slot.platform}`, `🚫 ${id} (${slot.platform}) ကို Review မပို့ရသေးပါ — rule မကိုက်လို့ပါ (အရှည် ${mmss})။\n${gate.problems.join("\n")}\nOffice app → Health မှာ ကြည့်ပါ၊ ဒါမှမဟုတ် Claude ကို ပြင်ခိုင်းပါ။`, now());
                continue;
              }
              createPackage(dataDir, { requestId: id, platform: slot.platform, publishAt: slot.publishAt, caption, checks: [...gate.notes, ...(board?.checks ?? []).filter((c) => c !== "Storyboard OK."), ...(readTimeline(voicePaths(filePath), id)?.checks ?? [])] }, now());
            }
          } catch (error) {
            recordError(filePath, `review ${id}`, error, now());
          }
        });
        send(response, { status: 200, body: JSON.stringify(saved), contentType: "application/json" });
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof MapSpecError ? error.message : NOT_RECORDED, "error") });
      }
      return;
    }
    const renderMatch = /^\/render\/([a-z0-9][a-z0-9-]{0,59})(?:\/(\d{1,2}))?$/.exec(url.pathname);
    if (request.method === "GET" && renderMatch !== null && renderMatch[2] === undefined) {
      const id = renderMatch[1]!;
      const paths = mapPaths(filePath);
      let spec;
      try {
        spec = readMapSpec(paths, id);
      } catch (error) {
        send(response, { status: 422, body: officeMessagePage(error instanceof MapSpecError ? `The map spec has a problem: ${error.message}` : "The map spec could not be read.", "error") });
        return;
      }
      send(response, spec === undefined ? { status: 404, body: officeMessagePage("There is no map spec for that video yet.", "missing") } : { status: 200, body: renderMapPage(spec, issueRenderToken(id), listRenders(paths, id)) });
      return;
    }
    if (request.method === "POST" && renderMatch !== null && renderMatch[2] !== undefined) {
      const id = renderMatch[1]!;
      const type = request.headers["content-type"];
      if (!validOrigin(request.headers.origin, request.headers.referer, origin) || typeof type !== "string" || !/^video\/(mp4|webm)\b/.test(type) || !renderTokenOk(url.searchParams.get("token"), id)) {
        request.resume();
        send(response, { status: 403, body: officeMessagePage(NOT_RECORDED, "error") });
        return;
      }
      const bytes = await readBytes(request, RENDER_BODY_LIMIT);
      if (bytes === "too-large" || bytes === "invalid") {
        send(response, { status: 413, body: officeMessagePage("That clip is too large.", "error") });
        return;
      }
      try {
        const saved = await exclusive(() => saveRender(mapPaths(filePath), id, Number(renderMatch[2]), bytes));
        send(response, { status: 200, body: JSON.stringify(saved), contentType: "application/json" });
      } catch (error) {
        send(response, { status: 400, body: officeMessagePage(error instanceof MapSpecError ? error.message : NOT_RECORDED, "error") });
      }
      return;
    }
    if (request.method === "GET" && url.pathname === "/today") {
      const summary = await exclusive(() => deskState());
      send(response, summary === null ? { status: 500, body: officeMessagePage("The posting desk log could not be read.", "error") } : { status: 200, body: renderTodayPage(summary, todayReviews(), todayFollowUp()) });
      return;
    }
    if (request.method === "GET" && url.pathname === "/posts") {
      send(response, await exclusive(() => renderPosts()));
      return;
    }
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/classic")) {
      send(response, await exclusive(() => renderOffice(url.pathname === "/")));
      return;
    }
    const goalRoute = url.pathname === "/goals";
    const channelRoute = url.pathname === "/channels";
    const videoRoute = url.pathname === "/videos";
    const retryRoute = url.pathname === "/retries";
    const onboardingRoute = url.pathname === "/onboarding";
    const bibleRoute = url.pathname === "/bible";
    const textRoute = url.pathname === "/text-runs";
    const ledgerRoute = url.pathname === "/ledger";
    const decisionRoute = url.pathname === "/decisions";
    const known = url.pathname === "/" || decisionRoute || goalRoute || channelRoute || videoRoute || retryRoute || onboardingRoute || textRoute || ledgerRoute || bibleRoute;
    if (!known) {
      request.resume();
      send(response, { status: 404, body: officeMessagePage(NOT_RECORDED, "error") });
      return;
    }
    const postRoute = decisionRoute || goalRoute || channelRoute || videoRoute || retryRoute || onboardingRoute || textRoute || ledgerRoute || bibleRoute;
    if (request.method !== "POST" || !postRoute) {
      request.resume();
      const rejectedPage = bibleRoute ? NOT_BIBLE : ledgerRoute ? NOT_LEDGER : textRoute ? NOT_TEXT : onboardingRoute ? NOT_PILOT : goalRoute ? NOT_GOAL : channelRoute ? NOT_CHANNEL : videoRoute ? NOT_VIDEO : retryRoute ? NOT_RETRY : NOT_RECORDED;
      send(response, { status: 405, body: officeMessagePage(rejectedPage, "error") });
      return;
    }
    const rejected = bibleRoute ? NOT_BIBLE : ledgerRoute ? NOT_LEDGER : textRoute ? NOT_TEXT : onboardingRoute ? NOT_PILOT : goalRoute ? NOT_GOAL : channelRoute ? NOT_CHANNEL : videoRoute ? NOT_VIDEO : retryRoute ? NOT_RETRY : NOT_RECORDED;
    if (url.search !== "") {
      request.resume();
      send(response, { status: 400, body: officeMessagePage(rejected, "error") });
      return;
    }
    if (!validOrigin(request.headers.origin, request.headers.referer, origin)) {
      request.resume();
      send(response, { status: 403, body: officeMessagePage(rejected, "error") });
      return;
    }
    if (!validContentType(request.headers["content-type"])) {
      request.resume();
      send(response, { status: 400, body: officeMessagePage(rejected, "error") });
      return;
    }
    const body = await readBody(request, bibleRoute ? BIBLE_BODY_LIMIT : ledgerRoute ? LEDGER_BODY_LIMIT : textRoute ? TEXT_BODY_LIMIT : onboardingRoute ? PILOT_BODY_LIMIT : goalRoute ? GOAL_BODY_LIMIT : channelRoute ? CHANNEL_BODY_LIMIT : videoRoute ? VIDEO_BODY_LIMIT : retryRoute ? RETRY_BODY_LIMIT : DECISION_BODY_LIMIT);
    if (body === "too-large" || body === "invalid") {
      send(response, { status: 400, body: officeMessagePage(rejected, "error") });
      return;
    }
    if (goalRoute) {
      const form = parseGoalFields(body);
      if (form === undefined) {
        send(response, { status: 400, body: officeMessagePage(NOT_GOAL, "error") });
        return;
      }
      send(response, await exclusive(() => applyGoal(form)));
      return;
    }
    if (channelRoute) {
      const form = parseChannelFields(body);
      if (form === undefined) {
        send(response, { status: 400, body: officeMessagePage(NOT_CHANNEL, "error") });
        return;
      }
      send(response, await exclusive(() => applyChannel(form)));
      return;
    }
    if (videoRoute) {
      const form = parseVideoFields(body);
      if (form === undefined) {
        send(response, { status: 400, body: officeMessagePage(NOT_VIDEO, "error") });
        return;
      }
      send(response, await exclusive(() => applyVideo(form)));
      return;
    }
    if (retryRoute) {
      const form = parseRetryFields(body);
      if (form === undefined) {
        send(response, { status: 400, body: officeMessagePage(NOT_RETRY, "error") });
        return;
      }
      send(response, await exclusive(() => applyRetry(form)));
      return;
    }
    if (bibleRoute) {
      const form = parseBibleFields(body);
      if (form === undefined) {
        send(response, { status: 400, body: officeMessagePage(NOT_BIBLE, "error") });
        return;
      }
      send(response, await exclusive(() => applyBible(form)));
      return;
    }
    if (onboardingRoute) {
      const form = parseOnboardingFields(body);
      if (form === undefined) {
        send(response, { status: 400, body: officeMessagePage(NOT_PILOT, "error") });
        return;
      }
      send(response, await exclusive(() => applyOnboarding(form)));
      return;
    }
    if (ledgerRoute) {
      const form = parseLedgerFields(body);
      if (form === undefined) {
        send(response, { status: 400, body: officeMessagePage(NOT_LEDGER, "error") });
        return;
      }
      send(response, await exclusive(() => applyLedger(form)));
      return;
    }
    if (textRoute) {
      const form = parseTextFields(body);
      if (form === undefined) {
        send(response, { status: 400, body: officeMessagePage(NOT_TEXT, "error") });
        return;
      }
      send(response, await exclusive(() => applyTextRun(form)));
      return;
    }
    const form = parseFields(body);
    if (form === undefined) {
      send(response, { status: 400, body: officeMessagePage(NOT_RECORDED, "error") });
      return;
    }
    const outcome = await exclusive(() => applyDecision(form));
    send(response, outcome);
  }
}

function taskExists(records: readonly LogRecord[], taskId: string): boolean {
  for (const record of records) {
    if (
      (record.recordType === "task_event" || record.recordType === "approval_request" || record.recordType === "video" || record.recordType === "artifact") &&
      record.taskId === taskId
    ) {
      return true;
    }
  }
  return false;
}

function sameChannel(record: ChannelForm, form: ChannelForm): boolean {
  return record.channelId === form.channelId
    && record.name === form.name
    && record.audience === form.audience
    && record.style === form.style
    && record.language === form.language
    && record.platform === form.platform
    && record.budgetAmount === form.budgetAmount
    && record.budgetCurrency === form.budgetCurrency
    && record.publishingRules === form.publishingRules;
}

function pendingFor(records: readonly LogRecord[], requestId: string): ApprovalRequest | undefined {
  const key = requestId.toLowerCase();
  for (const row of officeSnapshot(records)) {
    const pending = row.pendingRequest;
    if (Object.hasOwn(row, "pendingRequest") && pending !== undefined && pending.requestId.toLowerCase() === key) {
      return pending;
    }
  }
  return undefined;
}

// Sent with every answer: no sniffing, no framing, no sharing with other sites or windows, and no camera,
// microphone or location for any page the office serves.
export const HARDENING_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
};

function send(response: ServerResponse, result: HttpResult): void {
  const headers: Record<string, string | number> = {
    "content-type": result.contentType ?? "text/html; charset=utf-8",
    "content-security-policy": "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; media-src 'self'; font-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    ...HARDENING_HEADERS,
    "referrer-policy": "same-origin",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(result.body),
  };
  if (result.location !== undefined) {
    headers.location = result.location;
  }
  response.writeHead(result.status, headers);
  response.end(result.body);
}

function isLoopback(address: string | undefined): boolean {
  return address === LOOPBACK_HOST;
}

function parseRequestUrl(raw: string | undefined, origin: string): URL | undefined {
  try {
    return new URL(raw ?? "/", origin);
  } catch {
    return undefined;
  }
}

function validOrigin(
  originHeader: string | string[] | undefined,
  refererHeader: string | string[] | undefined,
  origin: string,
): boolean {
  if (Array.isArray(originHeader) || Array.isArray(refererHeader)) {
    return false;
  }
  if (originHeader !== undefined) {
    return originHeader === origin;
  }
  return refererHeader === origin;
}

function validContentType(value: string | string[] | undefined): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const [type, ...params] = value.split(";").map((part) => part.trim().toLowerCase());
  if (type !== "application/x-www-form-urlencoded") {
    return false;
  }
  return params.length === 0 || (params.length === 1 && params[0] === "charset=utf-8");
}

// Streams an MP4 with Range support so the video player can seek.
function sendVideo(request: IncomingMessage, response: ServerResponse, file: string): void {
  const size = statSync(file).size;
  const base: Record<string, string | number> = {
    "content-type": "video/mp4",
    "accept-ranges": "bytes",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    ...HARDENING_HEADERS,
    "cache-control": "no-store",
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range ?? ""));
  if (range !== null && (range[1] !== "" || range[2] !== "")) {
    let start = range[1] === "" ? size - Number(range[2]) : Number(range[1]);
    let end = range[1] === "" || range[2] === "" ? size - 1 : Number(range[2]);
    start = Math.max(0, start);
    end = Math.min(size - 1, end);
    if (start > end || start >= size) {
      response.writeHead(416, { ...base, "content-range": `bytes */${size}` });
      response.end();
      return;
    }
    response.writeHead(206, { ...base, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
    createReadStream(file, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, { ...base, "content-length": size });
  createReadStream(file).pipe(response);
}

function readBytes(request: IncomingMessage, limit: number): Promise<Buffer | "too-large" | "invalid"> {
  const declared = request.headers["content-length"];
  if (declared !== undefined && (Array.isArray(declared) || !/^\d+$/.test(declared) || Number(declared) > limit)) {
    request.resume();
    return Promise.resolve("too-large");
  }
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (result: Buffer | "too-large" | "invalid"): void => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    request.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) {
        request.resume();
        finish("too-large");
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => finish(Buffer.concat(chunks)));
    request.on("error", () => finish("invalid"));
  });
}

function readBody(request: IncomingMessage, limit: number): Promise<string | "too-large" | "invalid"> {
  const declared = request.headers["content-length"];
  if (declared !== undefined && (Array.isArray(declared) || !/^\d+$/.test(declared) || Number(declared) > limit)) {
    request.resume();
    return Promise.resolve("too-large");
  }
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (result: string | "too-large" | "invalid"): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };
    request.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) {
        request.resume();
        finish("too-large");
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (settled) {
        return;
      }
      try {
        finish(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
      } catch {
        finish("invalid");
      }
    });
    request.on("error", () => {
      finish("invalid");
    });
  });
}

function parseFields(raw: string): DecisionForm | undefined {
  if (raw.length === 0) {
    return undefined;
  }
  const seen = new Set<string>();
  const values = new Map<string, string>();
  for (const part of raw.split("&")) {
    if (part.length === 0) {
      return undefined;
    }
    const separator = part.indexOf("=");
    if (separator <= 0) {
      return undefined;
    }
    const name = decodePart(part.slice(0, separator));
    const value = decodePart(part.slice(separator + 1));
    if (name === undefined || value === undefined || !(ALLOWED_FIELDS as readonly string[]).includes(name) || seen.has(name)) {
      return undefined;
    }
    seen.add(name);
    values.set(name, value);
  }
  if (seen.size !== ALLOWED_FIELDS.length) {
    return undefined;
  }
  const requestId = values.get("requestId");
  const decision = values.get("decision");
  const stage = values.get("stage");
  const csrfToken = values.get("csrfToken");
  if (
    requestId === undefined ||
    !UUID_PATTERN.test(requestId) ||
    (decision !== "approved" && decision !== "rejected") ||
    (stage !== "review" && stage !== "commit") ||
    csrfToken === undefined ||
    csrfToken.length === 0 ||
    csrfToken.length > 256
  ) {
    return undefined;
  }
  return { requestId, decision, stage, csrfToken };
}

const ALLOWED_ONBOARDING_FIELDS = ["stage", "csrfToken"] as const;

function parseOnboardingFields(raw: string): OnboardingForm | undefined {
  if (raw.length === 0) {
    return undefined;
  }
  const seen = new Set<string>();
  const values = new Map<string, string>();
  for (const part of raw.split("&")) {
    if (part.length === 0) {
      return undefined;
    }
    const separator = part.indexOf("=");
    if (separator <= 0) {
      return undefined;
    }
    const name = decodePart(part.slice(0, separator));
    const value = decodePart(part.slice(separator + 1));
    if (name === undefined || value === undefined || !(ALLOWED_ONBOARDING_FIELDS as readonly string[]).includes(name) || seen.has(name)) {
      return undefined;
    }
    seen.add(name);
    values.set(name, value);
  }
  if (seen.size !== ALLOWED_ONBOARDING_FIELDS.length) {
    return undefined;
  }
  const stage = values.get("stage");
  const csrfToken = values.get("csrfToken");
  if (
    (stage !== "review" && stage !== "commit") ||
    csrfToken === undefined ||
    csrfToken.length === 0 ||
    csrfToken.length > 256
  ) {
    return undefined;
  }
  return { stage, csrfToken };
}

const TARGET_TEXT_FIELDS = ["episodeNumber", "episodeTitle", "brief"] as const;
const ALLOWED_TEXT_FIELDS = ["stage", "decision", "csrfToken", ...TARGET_TEXT_FIELDS] as const;

function parseTextFields(raw: string): TextRunForm | undefined {
  if (raw.length === 0) {
    return undefined;
  }
  const seen = new Set<string>();
  const values = new Map<string, string>();
  for (const part of raw.split("&")) {
    if (part.length === 0) {
      return undefined;
    }
    const separator = part.indexOf("=");
    if (separator <= 0) {
      return undefined;
    }
    const name = decodePart(part.slice(0, separator));
    const value = decodePart(part.slice(separator + 1));
    if (name === undefined || value === undefined || !(ALLOWED_TEXT_FIELDS as readonly string[]).includes(name) || seen.has(name)) {
      return undefined;
    }
    seen.add(name);
    values.set(name, value);
  }
  const stage = values.get("stage");
  const decision = values.get("decision");
  const csrfToken = values.get("csrfToken");
  // The three target fields are required together on the save-target step and refused on every other step.
  const targetStep = stage === "commit" && decision === "target";
  const targetFields = TARGET_TEXT_FIELDS.filter((name) => seen.has(name)).length;
  if (targetFields !== (targetStep ? TARGET_TEXT_FIELDS.length : 0) || seen.size !== 3 + targetFields) {
    return undefined;
  }
  if (
    (stage !== "review" && stage !== "commit") ||
    (decision !== "review" && decision !== "target" && decision !== "approved" && decision !== "rejected") ||
    csrfToken === undefined ||
    csrfToken.length === 0 ||
    csrfToken.length > 256
  ) {
    return undefined;
  }
  if (!targetStep) {
    return { stage, decision, csrfToken };
  }
  return {
    stage,
    decision,
    csrfToken,
    episodeNumber: values.get("episodeNumber") ?? "",
    episodeTitle: values.get("episodeTitle") ?? "",
    brief: values.get("brief") ?? "",
  };
}

function parseGoalFields(raw: string): GoalForm | undefined {
  if (raw.length === 0) {
    return undefined;
  }
  const seen = new Set<string>();
  const values = new Map<string, string>();
  for (const part of raw.split("&")) {
    if (part.length === 0) {
      return undefined;
    }
    const separator = part.indexOf("=");
    if (separator <= 0) {
      return undefined;
    }
    const name = decodePart(part.slice(0, separator));
    const value = decodePart(part.slice(separator + 1));
    if (name === undefined || value === undefined || !(ALLOWED_GOAL_FIELDS as readonly string[]).includes(name) || seen.has(name)) {
      return undefined;
    }
    seen.add(name);
    values.set(name, value);
  }
  if (seen.size !== ALLOWED_GOAL_FIELDS.length) {
    return undefined;
  }
  const taskId = values.get("taskId");
  const description = values.get("description");
  const stage = values.get("stage");
  const csrfToken = values.get("csrfToken");
  if (
    taskId === undefined ||
    description === undefined ||
    !validGoalText(taskId) ||
    !validGoalText(description) ||
    (stage !== "review" && stage !== "commit") ||
    csrfToken === undefined ||
    csrfToken.length === 0 ||
    csrfToken.length > 256
  ) {
    return undefined;
  }
  return { taskId, description, stage, csrfToken };
}

function validGoalText(value: string): boolean {
  return value.trim().length > 0 && value.length <= TEXT_LIMIT && !value.includes("\u0000");
}

function parseChannelFields(raw: string): ChannelForm | undefined {
  const values = readForm(raw, ALLOWED_CHANNEL_FIELDS);
  if (values === undefined) {
    return undefined;
  }
  const stage = values.get("stage");
  const csrfToken = values.get("csrfToken");
  const fields = ["channelId", "name", "audience", "style", "language", "platform", "budgetAmount", "budgetCurrency", "publishingRules"] as const;
  const channelId = values.get("channelId") ?? "";
  if ((stage !== "review" && stage !== "commit") || !validToken(csrfToken) || fields.some((name) => !validGoalText(values.get(name) ?? "")) || !CHANNEL_ID_PATTERN.test(channelId) || UUID_PATTERN.test(channelId) || !MONEY_PATTERN.test(values.get("budgetAmount") ?? "")) {
    return undefined;
  }
  return {
    channelId: values.get("channelId") ?? "",
    name: values.get("name") ?? "",
    audience: values.get("audience") ?? "",
    style: values.get("style") ?? "",
    language: values.get("language") ?? "",
    platform: values.get("platform") ?? "",
    budgetAmount: values.get("budgetAmount") ?? "",
    budgetCurrency: values.get("budgetCurrency") ?? "",
    publishingRules: values.get("publishingRules") ?? "",
    stage,
    csrfToken: csrfToken ?? "",
  };
}

function parseVideoFields(raw: string): VideoForm | undefined {
  const values = readForm(raw, ALLOWED_VIDEO_FIELDS);
  if (values === undefined) {
    return undefined;
  }
  const stage = values.get("stage");
  const csrfToken = values.get("csrfToken");
  if ((stage !== "review" && stage !== "commit") || !validToken(csrfToken) || !validGoalText(values.get("channelId") ?? "") || !validGoalText(values.get("taskId") ?? "") || !validGoalText(values.get("description") ?? "")) {
    return undefined;
  }
  return {
    channelId: values.get("channelId") ?? "",
    taskId: values.get("taskId") ?? "",
    description: values.get("description") ?? "",
    stage,
    csrfToken: csrfToken ?? "",
  };
}

function parseRetryFields(raw: string): RetryForm | undefined {
  const values = readForm(raw, ALLOWED_RETRY_FIELDS);
  if (values === undefined) {
    return undefined;
  }
  const stage = values.get("stage");
  const kind = values.get("kind");
  const csrfToken = values.get("csrfToken");
  if ((stage !== "review" && stage !== "commit") || (kind !== "image" && kind !== "voice" && kind !== "publish") || !validToken(csrfToken) || !validGoalText(values.get("taskId") ?? "")) {
    return undefined;
  }
  return { taskId: values.get("taskId") ?? "", kind, stage, csrfToken: csrfToken ?? "" };
}

// Micros as USD with six decimals, for exact amounts.
function microsToUsd(micros: bigint): string {
  const sign = micros < 0n ? "-" : "";
  const value = micros < 0n ? -micros : micros;
  return `${sign}${value / 1_000_000n}.${(value % 1_000_000n).toString().padStart(6, "0")}`;
}

function parseBibleFields(raw: string): BibleForm | undefined {
  const values = readForm(raw, ALLOWED_BIBLE_FIELDS);
  const stage = values?.get("stage");
  const csrfToken = values?.get("csrfToken");
  const channelId = values?.get("channelId");
  const text = values?.get("text");
  if (stage !== "commit" || !validToken(csrfToken) || channelId === undefined || channelId.length === 0 || channelId.length > 64 || text === undefined) {
    return undefined;
  }
  return { stage, csrfToken, channelId, text };
}

function readForm(raw: string, allowed: readonly string[]): Map<string, string> | undefined {
  if (raw.length === 0) {
    return undefined;
  }
  const seen = new Set<string>();
  const values = new Map<string, string>();
  for (const part of raw.split("&")) {
    if (part.length === 0) {
      return undefined;
    }
    const separator = part.indexOf("=");
    if (separator <= 0) {
      return undefined;
    }
    const name = decodePart(part.slice(0, separator));
    const value = decodePart(part.slice(separator + 1));
    if (name === undefined || value === undefined || !allowed.includes(name) || seen.has(name)) {
      return undefined;
    }
    seen.add(name);
    values.set(name, value);
  }
  if (seen.size !== allowed.length) {
    return undefined;
  }
  return values;
}

function validToken(value: string | undefined): value is string {
  return value !== undefined && value.length > 0 && value.length <= 256;
}

function decodePart(value: string): string | undefined {
  if (/%(?![0-9A-Fa-f]{2})/.test(value)) {
    return undefined;
  }
  try {
    return decodeURIComponent(value.replaceAll("+", " "));
  } catch {
    return undefined;
  }
}

function sameLedger(record: LedgerForm, form: LedgerForm): boolean {
  return record.kind === form.kind
    && record.channelId === form.channelId
    && record.provider === form.provider
    && record.credits === form.credits
    && record.jpyAmount === form.jpyAmount
    && record.spentOn === form.spentOn
    && record.output === form.output
    && record.outcome === form.outcome
    && record.name === form.name
    && record.providerJobId === form.providerJobId
    && record.model === form.model
    && record.voice === form.voice
    && record.constraint === form.constraint;
}

function parseLedgerFields(raw: string): LedgerForm | undefined {
  const kind = peekLedgerKind(raw);
  if (kind === undefined) {
    return undefined;
  }
  const allowed = kind === "external_spend"
    ? ALLOWED_SPEND_FIELDS
    : kind === "character_reference"
      ? ALLOWED_REFERENCE_FIELDS
      : kind === "character_voice"
        ? ALLOWED_VOICE_FIELDS
        : ALLOWED_CONSTRAINT_FIELDS;
  const values = readForm(raw, allowed);
  if (values === undefined || values.get("kind") !== kind) {
    return undefined;
  }
  const stage = values.get("stage");
  const csrfToken = values.get("csrfToken");
  const channelId = values.get("channelId") ?? "";
  if ((stage !== "review" && stage !== "commit") || !validToken(csrfToken) || !CHANNEL_ID_PATTERN.test(channelId) || UUID_PATTERN.test(channelId)) {
    return undefined;
  }
  const form = blankParsedLedger(kind, stage, csrfToken, channelId);
  if (kind === "external_spend") {
    const provider = values.get("provider") ?? "";
    const credits = values.get("credits") ?? "";
    const jpyAmount = values.get("jpyAmount") ?? "";
    const spentOn = values.get("spentOn") ?? "";
    const output = values.get("output") ?? "";
    const outcome = values.get("outcome") ?? "";
    if (!validGoalText(provider) || !DECIMAL_PATTERN.test(credits) || !MONEY_PATTERN.test(jpyAmount) || !DATE_PATTERN.test(spentOn) || !validGoalText(output) || (outcome !== "success" && outcome !== "failed")) {
      return undefined;
    }
    return { ...form, provider, credits, jpyAmount, spentOn, output, outcome };
  }
  if (kind === "character_reference") {
    const name = values.get("name") ?? "";
    const providerJobId = values.get("providerJobId") ?? "";
    const model = values.get("model") ?? "";
    if (!validGoalText(name) || !validGoalText(providerJobId) || !validGoalText(model)) {
      return undefined;
    }
    return { ...form, name, providerJobId, model };
  }
  if (kind === "character_voice") {
    const name = values.get("name") ?? "";
    const voice = values.get("voice") ?? "";
    if (!validGoalText(name) || !validGoalText(voice)) {
      return undefined;
    }
    return { ...form, name, voice };
  }
  const constraint = values.get("text") ?? "";
  if (!validGoalText(constraint)) {
    return undefined;
  }
  return { ...form, constraint };
}

function blankParsedLedger(kind: OfficeLedgerKind, stage: Stage, csrfToken: string, channelId: string): LedgerForm {
  return {
    kind,
    stage,
    csrfToken,
    channelId,
    provider: "",
    credits: "",
    jpyAmount: "",
    spentOn: "",
    output: "",
    outcome: "",
    name: "",
    providerJobId: "",
    model: "",
    voice: "",
    constraint: "",
  };
}

function peekLedgerKind(raw: string): OfficeLedgerKind | undefined {
  for (const part of raw.split("&")) {
    const separator = part.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const name = decodePart(part.slice(0, separator));
    const value = decodePart(part.slice(separator + 1));
    if (name === "kind" && (value === "external_spend" || value === "character_reference" || value === "character_voice" || value === "provider_constraint")) {
      return value;
    }
  }
  return undefined;
}

function parseFileArgument(argv: readonly string[]): string | undefined {
  if (argv.length !== 2 || argv[0] !== "--file") {
    return undefined;
  }
  const file = argv[1];
  if (file === undefined || file.length === 0 || file.startsWith("--")) {
    return undefined;
  }
  return file;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const file = parseFileArgument(process.argv.slice(2));
  if (file === undefined) {
    process.stderr.write("missing --file\n");
    process.exit(1);
  }
  const wanted = Number(process.env.OFFICE_PORT ?? "");
  const fixedPort = Number.isInteger(wanted) && wanted >= 1024 && wanted <= 65535 ? wanted : 0;
  // Outside calls: the free weather forecast for the laptop's area (D-052) and the owner's phone notices (D-070).
  const send = globalThis["fetch"] as typeof fetch;
  const platformFetch: WeatherFetch = (url) => send(url, { signal: AbortSignal.timeout(10_000) });
  // Phone notices go only to Telegram's own address (D-070), and only when the owner set them up.
  const notifyFetch: NotifyFetch = async (url, init) => {
    const file = url.startsWith("https://api.telegram.org/file/bot");
    if (!url.startsWith("https://api.telegram.org/bot") && !file) return { ok: false, status: 0 };
    if (file !== (init.method === "GET")) return { ok: false, status: 0 }; // downloads are GET, methods are POST
    const response = await send(url, { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) });
    return { ok: response.ok, status: response.status, json: () => response.json(), bytes: () => response.arrayBuffer() };
  };
  // Anything unexpected is written to the error log (no secrets) before the office stops.
  process.on("uncaughtException", (error) => {
    recordError(resolveLogPath(file), "office process", error);
    process.exit(1);
  });
  process.on("unhandledRejection", (error) => {
    recordError(resolveLogPath(file), "office process (promise)", error);
  });
  void startOfficeServer({ filePath: resolveLogPath(file), port: fixedPort, weatherFetch: platformFetch, notifyFetch }).then(
    (running) => {
      process.stdout.write(`listening ${running.origin}\n`);
    },
    () => {
      process.stderr.write("cannot read file\n");
      process.exit(1);
    },
  );
}
