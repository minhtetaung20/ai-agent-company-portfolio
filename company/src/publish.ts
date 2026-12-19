// Auto-upload to YouTube and Facebook (D-080, owner decision 2026-12-05; replaces "the software never posts"
// for these two platforms only; TikTok stays with the owner).
//
// D-091 (owner, 2026-12-10): no Private, no schedule. A video goes up *public at its posting time* once the
// owner approved it: approved earlier, it waits for the time; approved at or after the time, it goes up at
// once. More than 6 hours after the time it is not posted by itself (the owner is told). The laptop has to be
// on and online then; offline, it goes up when the internet is back (within those 6 hours).
//   Facebook Page: published=true, never shared to Story.
//   YouTube: Google keeps every API upload from an app that has not passed YouTube's API audit locked as
//   Private, so the company uploads to YouTube only when publish-settings.json says the audit passed
//   ("youtube": {"enabled": true, "audited": true}); until then the owner posts from the YouTube app: the file
//   came with the approval and the title/description come again at the posting time.
// Any platform not uploaded by the company (off, not set up, or YouTube before the audit) gets that same
// posting-time reminder. Approvals made before this change (D-091 start) are never posted by themselves.
// Once a video is public, Undo does not delete it; the owner is told to delete it by hand.
//
// Credentials never touch the repository or a log: the YouTube refresh token and OAuth client and the Facebook
// Page token are kept in Windows Credential Manager by scripts/setup-youtube.ps1 / setup-facebook.ps1 and given
// to the office as environment variables for its lifetime. Each platform also needs
// data/publish-settings.json {"youtube":{"enabled":true},"facebook":{"enabled":true,"pageId":"..."}}.
// Log: data/publish.jsonl (append-only).
//
// D-081 adds: YouTube Shorts (the English channel), the Myanmar YouTube channel (youtube_my, a second sign-in
// with the same Google app), the AI Atlas Myanmar Facebook Page next to the Battle Atlas Page, and TikTok
// (tiktok.ts: a draft in the account's TikTok inbox about 90 minutes before the posting time, plus the caption
// on the phone; without a TikTok sign-in only the phone reminder). Work that cannot reach the internet waits
// for it (net.ts) and does not count as a failed try.

import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { clearBusy, setBusy } from "./activity.ts";
import { channelOf, packageDirFor, type Channel } from "./channels.ts";
import { readJsonLines } from "./jsonl.ts";
import { isNetworkError, netState, setOnline } from "./net.ts";
import { queueNotice } from "./notify.ts";
import { insightsStep } from "./insights.ts";
import { statsLine, statsStep } from "./channel-stats.ts";
import { jstToMs, reviewViews, type ReviewView } from "./review.ts";
import { readAutopilot } from "./aia-autopilot-settings.ts";
import { firstComment } from "./ai-atlas.ts";
import { tiktokFromEnv, tiktokStatus, uploadTikTokInbox, type TikTokCreds } from "./tiktok.ts";

export type HttpResponse = { ok: boolean; status: number; headers: { get(name: string): string | null }; json: () => Promise<unknown>; text: () => Promise<string> };
export type HttpFetch = (url: string, init: { method: string; headers?: Record<string, string>; body?: string | Uint8Array | FormData; signal?: AbortSignal }) => Promise<HttpResponse>;

type Google = { clientId: string; clientSecret: string; refreshToken: string };
export type PublishCredentials = {
  youtube?: Google; // the English Battle Atlas channel
  youtubeMy?: Google; // the Myanmar Battle Atlas channel (D-081)
  facebook?: { pageToken: string }; // the Battle Atlas Page
  facebookAiAtlas?: { pageToken: string }; // the AI Atlas Myanmar Page (D-081)
  tiktok?: TikTokCreds;
  githubStats?: { token: string }; // D-097: writes only the numbers file to the private repo's stats branch
  windsor?: { apiKey: string }; // D-105: TikTok comments through Windsor.ai
};
// aiAtlasAuto (D-103): the AI Atlas autopilot's auto-post — AI Atlas videos only (Facebook Page + TikTok inbox
// draft), whatever the switches for the other channels say.
// battleAtlasAuto (D-104): Battle Atlas posts the owner decided with Claude in chat ("Approved: chat" in the ready
// folder) go up on the Battle Atlas Facebook Page and into the Battle Atlas TikTok inbox by themselves at their time
// (publish-settings.json: "battleAtlas": {"auto": true}). YouTube still needs the audit.
export type PublishSettings = { youtube: { enabled: boolean; audited?: boolean }; youtubeMy: { enabled: boolean; audited?: boolean }; facebook: { enabled: boolean; pageId: string; aiAtlasPageId: string }; tiktok: { enabled: boolean }; aiAtlasAuto?: boolean; battleAtlasAuto?: boolean };

// Where a review goes: the English channel takes long videos and Shorts.
export type Target = "youtube" | "youtube_my" | "facebook" | "tiktok";
export function targetOf(platform: string): Target | undefined {
  if (platform === "youtube" || platform === "youtube_shorts") return "youtube";
  if (platform === "youtube_my" || platform === "facebook" || platform === "tiktok") return platform;
  return undefined;
}
const TARGET_NAME: Record<Target, string> = { youtube: "YouTube", youtube_my: "YouTube (မြန်မာ)", facebook: "Facebook", tiktok: "TikTok" };

type Uploaded = { type: "uploaded"; viewId: string; platform: Target; remoteId: string; publishAt: string; time: string };
type Deleted = { type: "deleted"; viewId: string; platform: Target; remoteId: string; time: string };
type Failed = { type: "failed"; viewId: string; platform: Target; reason: string; time: string };
type Note = { type: "note"; viewId: string; platform: Target; text: string; time: string };
type Row = Uploaded | Deleted | Failed | Note;

export const GRAPH = "https://graph-video.facebook.com/v23.0";
export const POST_LATE_MS = 6 * 3600_000; // later than this after the posting time, nothing is posted by itself
export const POST_ON_TIME_START = Date.parse("2026-12-10T09:30:00Z"); // D-091: older approvals are never posted
const MAX_FAILS = 3;

function logFile(dataDir: string): string {
  return join(dataDir, "publish.jsonl");
}
export function publishRows(dataDir: string): Row[] {
  return readJsonLines<Row>(logFile(dataDir));
}
function write(dataDir: string, row: Row): void {
  appendFileSync(logFile(dataDir), `${JSON.stringify(row)}\n`, "utf8");
}

export function readPublishSettings(dataDir: string): PublishSettings {
  const off: PublishSettings = { youtube: { enabled: false }, youtubeMy: { enabled: false }, facebook: { enabled: false, pageId: "", aiAtlasPageId: "" }, tiktok: { enabled: false } };
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, "publish-settings.json"), "utf8").replace(/^\uFEFF/, "")) as { youtube?: { enabled?: unknown; audited?: unknown }; youtubeMy?: { enabled?: unknown; audited?: unknown }; facebook?: { enabled?: unknown; pageId?: unknown; aiAtlasPageId?: unknown }; tiktok?: { enabled?: unknown }; battleAtlas?: { auto?: unknown } };
    const id = (v: unknown): string => (typeof v === "string" && /^\d{5,30}$/.test(v) ? v : "");
    const pageId = id(raw.facebook?.pageId);
    const aiAtlasPageId = id(raw.facebook?.aiAtlasPageId);
    return { youtube: { enabled: raw.youtube?.enabled === true, audited: raw.youtube?.audited === true }, youtubeMy: { enabled: raw.youtubeMy?.enabled === true, audited: raw.youtubeMy?.audited === true }, facebook: { enabled: raw.facebook?.enabled === true && (pageId !== "" || aiAtlasPageId !== ""), pageId, aiAtlasPageId }, tiktok: { enabled: raw.tiktok?.enabled === true }, ...(readAutopilot(dataDir).autoPost ? { aiAtlasAuto: true } : {}), ...(raw.battleAtlas?.auto === true ? { battleAtlasAuto: true } : {}) };
  } catch {
    return off;
  }
}

function pageFor(settings: PublishSettings, channel: Channel): string {
  return channel === "ai-atlas" ? settings.facebook.aiAtlasPageId : settings.facebook.pageId;
}

export function credentialsFromEnv(env: Record<string, string | undefined>): PublishCredentials {
  const out: PublishCredentials = {};
  try {
    const client = JSON.parse(env.CAPY_YT_CLIENT ?? "") as { clientId?: unknown; clientSecret?: unknown };
    const refreshToken = env.CAPY_YT_REFRESH ?? "";
    if (typeof client.clientId === "string" && typeof client.clientSecret === "string" && refreshToken.length > 10) out.youtube = { clientId: client.clientId, clientSecret: client.clientSecret, refreshToken };
  } catch {
    // no YouTube credentials
  }
  if (out.youtube !== undefined && (env.CAPY_YT_REFRESH_MY ?? "").length > 10) out.youtubeMy = { ...out.youtube, refreshToken: env.CAPY_YT_REFRESH_MY! };
  const pageToken = env.CAPY_FB_PAGE_TOKEN ?? "";
  if (pageToken.length > 20) out.facebook = { pageToken };
  const aiPage = env.CAPY_FB_PAGE_TOKEN_AIATLAS ?? "";
  if (aiPage.length > 20) out.facebookAiAtlas = { pageToken: aiPage };
  const tiktok = tiktokFromEnv(env);
  if (tiktok !== undefined) out.tiktok = tiktok;
  const gh = env.CAPY_GH_STATS_TOKEN ?? "";
  if (/^(github_pat_|ghp_)[\w]{20,}$/.test(gh)) out.githubStats = { token: gh };
  // D-105: Windsor.ai's API key — TikTok comments are read and answered through Windsor's approved TikTok app
  const windsor = env.CAPY_WINDSOR_KEY ?? "";
  if (/^[\w-]{16,200}$/.test(windsor)) out.windsor = { apiKey: windsor };
  return out;
}

// Error text without anything that looks like a token.
function clean(text: string): string {
  return text.replace(/(access_token|refresh_token|client_secret|token)["'=:\s]+[^\s"'&,}]+/gi, "$1=…").replace(/ya29\.[\w-]+|EAA[\w]+/g, "…").slice(0, 300);
}

function packageDir(dataDir: string, view: ReviewView): string {
  return packageDirFor(dataDir, view);
}
function readText(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

// ---- YouTube ----

export async function youtubeToken(c: NonNullable<PublishCredentials["youtube"]>, http: HttpFetch): Promise<string> {
  const body = new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: "refresh_token" }).toString();
  const r = await http("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(20_000) });
  const v = (await r.json()) as { access_token?: unknown; error?: unknown };
  if (!r.ok || typeof v.access_token !== "string") throw new Error(`YouTube sign-in failed (${r.status} ${clean(String(v.error ?? ""))}). Run setup/setup-youtube.cmd again.`);
  return v.access_token;
}

export async function uploadYouTube(dataDir: string, view: ReviewView, c: NonNullable<PublishCredentials["youtube"]>, http: HttpFetch): Promise<string> {
  const dir = packageDir(dataDir, view);
  const lang = view.platform === "youtube_my" ? "my" : "en";
  const video = join(dir, "FINAL.mp4");
  if (!existsSync(video)) throw new Error("FINAL.mp4 is missing in the package.");
  const token = await youtubeToken(c, http);
  const auth = { authorization: `Bearer ${token}` };
  const title = (readText(join(dir, "title.txt")) || view.requestId).slice(0, 100).replace(/[<>]/g, "");
  const description = readText(join(dir, "description.txt")).slice(0, 4900).replace(/[<>]/g, "");
  const tags = (description.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((t) => t.slice(1)).slice(0, 15);
  const meta = {
    snippet: { title, description, tags, categoryId: "27", defaultLanguage: lang, defaultAudioLanguage: lang },
    status: { privacyStatus: "public", selfDeclaredMadeForKids: false, containsSyntheticMedia: true, embeddable: true },
  };
  const size = statSync(video).size;
  const start = await http("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", { method: "POST", headers: { ...auth, "content-type": "application/json; charset=UTF-8", "x-upload-content-type": "video/mp4", "x-upload-content-length": String(size) }, body: JSON.stringify(meta), signal: AbortSignal.timeout(30_000) });
  const location = start.headers.get("location");
  if (!start.ok || location === null || !location.startsWith("https://www.googleapis.com/upload/youtube/v3/videos")) throw new Error(`YouTube did not start the upload (${start.status} ${clean(await start.text())}).`);
  const put = await http(location, { method: "PUT", headers: { ...auth, "content-type": "video/mp4" }, body: new Uint8Array(readFileSync(video)), signal: AbortSignal.timeout(30 * 60_000) });
  const done = (await put.json()) as { id?: unknown };
  if (!put.ok || typeof done.id !== "string") throw new Error(`YouTube upload failed (${put.status}).`);
  const id = done.id;
  // thumbnail and captions: helpful but not required (a thumbnail needs a verified channel)
  const thumb = join(dir, "thumbnail.jpg");
  if (existsSync(thumb)) {
    const t = await http(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(id)}&uploadType=media`, { method: "POST", headers: { ...auth, "content-type": "image/jpeg" }, body: new Uint8Array(readFileSync(thumb)), signal: AbortSignal.timeout(60_000) });
    if (!t.ok) write(dataDir, { type: "note", viewId: view.id, platform: targetOf(view.platform) ?? "youtube", text: `thumbnail not set (${t.status}): the channel may need phone verification`, time: new Date().toISOString() });
  }
  const srt = join(dir, "captions.srt");
  if (existsSync(srt)) {
    const boundary = `capy${Date.now().toString(36)}`;
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ snippet: { videoId: id, language: "en", name: "English", isDraft: false } })}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n${readFileSync(srt, "utf8")}\r\n--${boundary}--\r\n`;
    const cap = await http("https://www.googleapis.com/upload/youtube/v3/captions?uploadType=multipart&part=snippet", { method: "POST", headers: { ...auth, "content-type": `multipart/related; boundary=${boundary}` }, body, signal: AbortSignal.timeout(60_000) });
    if (!cap.ok) write(dataDir, { type: "note", viewId: view.id, platform: targetOf(view.platform) ?? "youtube", text: `captions not added (${cap.status})`, time: new Date().toISOString() });
  }
  return id;
}

export async function deleteYouTube(remoteId: string, c: NonNullable<PublishCredentials["youtube"]>, http: HttpFetch): Promise<void> {
  const token = await youtubeToken(c, http);
  const r = await http(`https://www.googleapis.com/youtube/v3/videos?id=${encodeURIComponent(remoteId)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok && r.status !== 404) throw new Error(`YouTube delete failed (${r.status}).`);
}

// ---- Facebook Page ----

export async function uploadFacebook(dataDir: string, view: ReviewView, pageId: string, c: NonNullable<PublishCredentials["facebook"]>, http: HttpFetch): Promise<string> {
  const dir = packageDir(dataDir, view);
  const video = join(dir, "FINAL.mp4");
  if (!existsSync(video)) throw new Error("FINAL.mp4 is missing in the package.");
  const caption = readText(join(dir, "caption.txt")).slice(0, 5000);
  const form = new FormData();
  form.append("access_token", c.pageToken);
  form.append("title", (caption.split("\n")[0] ?? view.requestId).slice(0, 250));
  form.append("description", caption);
  form.append("published", "true");
  form.append("source", new Blob([new Uint8Array(readFileSync(video))], { type: "video/mp4" }), basename(video));
  const r = await http(`${GRAPH}/${pageId}/videos`, { method: "POST", body: form, signal: AbortSignal.timeout(30 * 60_000) });
  const v = (await r.json()) as { id?: unknown; error?: { message?: unknown } };
  if (!r.ok || typeof v.id !== "string") throw new Error(`Facebook upload failed (${r.status} ${clean(String(v.error?.message ?? ""))}).`);
  return v.id;
}

export async function deleteFacebook(remoteId: string, c: NonNullable<PublishCredentials["facebook"]>, http: HttpFetch): Promise<void> {
  const r = await http(`${GRAPH}/${encodeURIComponent(remoteId)}?access_token=${encodeURIComponent(c.pageToken)}`, { method: "DELETE", signal: AbortSignal.timeout(30_000) });
  if (!r.ok && r.status !== 404) throw new Error(`Facebook delete failed (${r.status}).`);
}

// The posting-time message for a post the owner makes by hand (Burmese; the caption to copy).
function postReminder(dataDir: string, view: ReviewView, platform: Target, name: string): string {
  const dir = packageDir(dataDir, view);
  const at = view.publishAt.replace("T", " ");
  if (platform === "youtube" || platform === "youtube_my") {
    const title = readText(join(dir, "title.txt")) || view.requestId;
    const description = readText(join(dir, "description.txt")).slice(0, 2500);
    return `⏰ ${name} တင်ချိန် ရောက်ပါပြီ (${at}) — ${view.id}\nApprove လုပ်တုန်းက ပို့ထားတဲ့ ဖိုင်ကို YouTube app ကနေ Public တင်ပါ (Made for kids: No; Altered/synthetic content: Yes)။\n\nTitle (copy):\n${title}\n\nDescription (copy):\n${description}`;
  }
  const caption = (readText(join(dir, "caption.txt")) || view.caption).slice(0, 2200);
  return `⏰ ${name} တင်ချိန် ရောက်ပါပြီ (${at}) — ${view.id}\nApprove လုပ်တုန်းက ပို့ထားတဲ့ ဖိုင်နဲ့ တင်ပါ (Story ကို မမျှပါနဲ့)။\n\nCaption (copy):\n${caption}`;
}

// ---- D-104: the first comment under a post, and holding a scheduled post ----

export const GRAPH_API = "https://graph.facebook.com/v23.0";
// AI Atlas Myanmar asks a question under every video (talk under a post helps it reach more people)
export const AI_ATLAS_FIRST_COMMENT = "ဒီ video ထဲက ဘယ်အချက်က သင့်အတွက် အသုံးဝင်ဆုံးလဲ? နောက် video မှာ ဘာအကြောင်း သိချင်လဲ comment မှာ ရေးခဲ့ပါ 👇";

export function heldFile(dataDir: string): string {
  return join(dataDir, "publish-held.jsonl");
}
export function held(dataDir: string, viewId: string): boolean {
  return readJsonLines<{ viewId?: unknown }>(heldFile(dataDir)).some((r) => r.viewId === viewId);
}
export function holdPost(dataDir: string, viewId: string, now: Date): void {
  appendFileSync(heldFile(dataDir), `${JSON.stringify({ viewId, time: now.toISOString() })}\n`, "utf8");
}

export async function postFirstComment(target: Target, remoteId: string, text: string, token: string, http: HttpFetch): Promise<void> {
  if (target === "facebook") {
    const body = new URLSearchParams({ message: text, access_token: token });
    const r = await http(`${GRAPH_API}/${encodeURIComponent(remoteId)}/comments`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString(), signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`Facebook comment failed (${r.status})`);
    return;
  }
  const r = await http("https://www.googleapis.com/youtube/v3/commentThreads?part=snippet", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8" }, body: JSON.stringify({ snippet: { videoId: remoteId, topLevelComment: { snippet: { textOriginal: text } } } }), signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`YouTube comment failed (${r.status})`);
}

async function firstCommentStep(dataDir: string, view: ReviewView, platform: Target, up: Uploaded, creds: PublishCredentials, http: HttpFetch, now: Date): Promise<void> {
  if (platform === "tiktok" || noted(dataDir, view.id, platform, "commented") || noted(dataDir, view.id, platform, "comment failed")) return;
  if (now.getTime() - Date.parse(up.time) < 60_000 || now.getTime() - Date.parse(up.time) > 48 * 3600_000) return; // let the post settle
  const channel = channelOf(view);
  const text = firstComment(dataDir, view.requestId) ?? (channel === "ai-atlas" ? AI_ATLAS_FIRST_COMMENT : undefined);
  if (text === undefined) return;
  try {
    if (platform === "facebook") {
      const fb = facebookFor(creds, channel);
      if (fb === undefined) return;
      await postFirstComment("facebook", up.remoteId, text, fb.pageToken, http);
    } else {
      const google = googleFor(creds, platform);
      if (google === undefined) return;
      await postFirstComment(platform, up.remoteId, text, await youtubeToken(google, http), http);
    }
    write(dataDir, { type: "note", viewId: view.id, platform, text: "commented", time: now.toISOString() });
  } catch (error) {
    if (isNetworkError(error)) return;
    write(dataDir, { type: "note", viewId: view.id, platform, text: "comment failed", time: now.toISOString() });
    queueNotice(dataDir, "posted", `commentfail:${view.id}:${platform}`, `💬 ${view.id}: ${TARGET_NAME[platform]} မှာ ပထမ comment မရေးနိုင်ပါ (${clean(error instanceof Error ? error.message : "error")})။ Facebook ဆိုရင် setup-facebook ကို comment ခွင့်နဲ့ ပြန် run ဖို့ လိုနိုင်ပါတယ်။`, now);
  }
}

// ---- the loop step ----

function current(dataDir: string, viewId: string, platform: Target): Uploaded | undefined {
  const rows = publishRows(dataDir).filter((r) => r.viewId === viewId && r.platform === platform);
  const up = rows.filter((r): r is Uploaded => r.type === "uploaded").at(-1);
  if (up === undefined) return undefined;
  return rows.some((r) => r.type === "deleted" && r.remoteId === up.remoteId) ? undefined : up;
}

function noted(dataDir: string, viewId: string, platform: Target, text: string): boolean {
  return publishRows(dataDir).some((r) => r.type === "note" && r.viewId === viewId && r.platform === platform && r.text === text);
}

function googleFor(creds: PublishCredentials, target: Target): Google | undefined {
  return target === "youtube" ? creds.youtube : target === "youtube_my" ? creds.youtubeMy : undefined;
}
function facebookFor(creds: PublishCredentials, channel: Channel): { pageToken: string } | undefined {
  return channel === "ai-atlas" ? creds.facebookAiAtlas : creds.facebook;
}

// Is auto-upload set up for this review? (TikTok without a sign-in still gets the phone reminder.)
export function canUpload(settings: PublishSettings, creds: PublishCredentials, view: ReviewView): boolean {
  const target = targetOf(view.platform);
  const channel = channelOf(view);
  if (target === undefined) return false;
  if (target === "youtube") return channel === "battle-atlas" && settings.youtube.enabled && settings.youtube.audited === true && creds.youtube !== undefined;
  if (target === "youtube_my") return channel === "battle-atlas" && settings.youtubeMy.enabled && settings.youtubeMy.audited === true && creds.youtubeMy !== undefined;
  // D-104: Battle Atlas only for posts decided in chat (the ready folder); its other videos keep their switches
  const auto = (channel === "ai-atlas" && settings.aiAtlasAuto === true) || (channel === "battle-atlas" && view.source === "ready" && settings.battleAtlasAuto === true);
  if (target === "facebook") return (settings.facebook.enabled || auto) && pageFor(settings, channel) !== "" && facebookFor(creds, channel) !== undefined;
  return (settings.tiktok.enabled || auto) && creds.tiktok?.accounts[channel] !== undefined;
}

const TIKTOK_LEAD_MS = 90 * 60_000; // the TikTok draft arrives about 90 minutes before the posting time
const TIKTOK_LATE_MS = 6 * 3600_000; // after that it is no longer pushed (the owner posts from the phone file)

function packageCaption(dataDir: string, view: ReviewView): string {
  return (readText(join(packageDir(dataDir, view), "caption.txt")) || view.caption).slice(0, 2200);
}

// TikTok: a draft in the TikTok inbox (when signed in) and the caption on the phone, near the posting time.
async function tiktokStep(dataDir: string, view: ReviewView, settings: PublishSettings, creds: PublishCredentials, http: HttpFetch, now: Date, done: string[]): Promise<"offline" | void> {
  const channel = channelOf(view);
  const when = jstToMs(view.publishAt);
  const up = current(dataDir, view.id, "tiktok");
  const account = channel === "ai-atlas" ? "AI Atlas Myanmar" : "Battle Atlas";
  if (up !== undefined && view.status !== "approved") {
    if (!noted(dataDir, view.id, "tiktok", "undo told")) {
      write(dataDir, { type: "note", viewId: view.id, platform: "tiktok", text: "undo told", time: now.toISOString() });
      queueNotice(dataDir, "posted", `ttundo:${view.id}`, `↩️ ${view.id}: TikTok inbox ထဲက draft ကို TikTok က ဖျက်ခွင့်မပေးလို့ TikTok app ထဲမှာ မတင်ဘဲ ဖျက်လိုက်ပါ (${account})။`, now);
    }
    return;
  }
  if (view.status !== "approved") return;
  // after the upload: check once in a while that TikTok put it in the inbox
  if (up !== undefined) {
    if (creds.tiktok === undefined || noted(dataDir, view.id, "tiktok", "inbox ok") || noted(dataDir, view.id, "tiktok", "inbox failed") || now.getTime() - Date.parse(up.time) > 3 * 3600_000 || !netState().online) return;
    try {
      const st = await tiktokStatus(up.remoteId, creds.tiktok, channel, http);
      if (st.status === "SEND_TO_USER_INBOX" || st.status === "PUBLISH_COMPLETE") write(dataDir, { type: "note", viewId: view.id, platform: "tiktok", text: "inbox ok", time: now.toISOString() });
      else if (st.status === "FAILED") {
        write(dataDir, { type: "note", viewId: view.id, platform: "tiktok", text: "inbox failed", time: now.toISOString() });
        queueNotice(dataDir, "posted", `ttfail:${view.id}`, `⚠️ ${view.id}: TikTok က draft ကို လက်မခံပါ (${st.reason || "unknown"})။ Approve လုပ်တုန်းက ပို့ထားတဲ့ ဖိုင်နဲ့ ဖုန်းကနေ တင်ပါ။`, now);
      }
    } catch (error) {
      if (isNetworkError(error)) return "offline";
    }
    return;
  }
  if (now.getTime() < when - TIKTOK_LEAD_MS) return;
  if (now.getTime() > when + TIKTOK_LATE_MS) return;
  const caption = packageCaption(dataDir, view);
  const at = view.publishAt.replace("T", " ");
  if (!canUpload(settings, creds, view)) {
    if (noted(dataDir, view.id, "tiktok", "reminded")) return;
    write(dataDir, { type: "note", viewId: view.id, platform: "tiktok", text: "reminded", time: now.toISOString() });
    queueNotice(dataDir, "posted", `ttremind:${view.id}`, `⏰ TikTok တင်ချိန်: ${at} (${account})\n${view.id} — ဖိုင်ကို Approve လုပ်တုန်းက ပို့ထားပါတယ်။\n\nCaption (copy):\n${caption}`, now);
    done.push(`${view.id}: TikTok reminder`);
    return;
  }
  const fails = publishRows(dataDir).filter((r) => r.type === "failed" && r.viewId === view.id && r.platform === "tiktok").length;
  if (fails >= MAX_FAILS || !netState().online) return;
  setBusy(`upload:${view.id}`, `📤 TikTok inbox ထဲ ထည့်နေတယ်: ${view.id}`, "Sending to TikTok inbox", now);
  try {
    const id = await uploadTikTokInbox(join(packageDir(dataDir, view), "FINAL.mp4"), creds.tiktok!, channel, http);
    write(dataDir, { type: "uploaded", viewId: view.id, platform: "tiktok", remoteId: id, publishAt: view.publishAt, time: now.toISOString() });
    queueNotice(dataDir, "posted", `ttpub:${view.id}`, `📥 TikTok (${account}) inbox ထဲမှာ draft ရောက်ပါပြီ — ${view.id}\nTikTok notification ကို နှိပ် → caption ကို paste → ${at} မှာ Post လုပ်ပါ (AI label ကို info အတိုင်း)။\n\nCaption (copy):\n${caption}`, now);
    done.push(`${view.id}: sent to TikTok inbox`);
  } catch (error) {
    if (isNetworkError(error)) return "offline";
    const reason = clean(error instanceof Error ? error.message : "error");
    write(dataDir, { type: "failed", viewId: view.id, platform: "tiktok", reason, time: now.toISOString() });
    if (fails + 1 >= MAX_FAILS) queueNotice(dataDir, "posted", `ttpubfail:${view.id}`, `⚠️ ${view.id}: TikTok inbox ထဲ ${MAX_FAILS} ခါ မထည့်နိုင်ပါ — ${reason}\nApprove လုပ်တုန်းက ပို့ထားတဲ့ ဖိုင်နဲ့ ဖုန်းကနေ တင်ပါ။\n\nCaption (copy):\n${caption}`, now);
    done.push(`${view.id}: TikTok upload failed`);
  } finally {
    clearBusy(`upload:${view.id}`);
  }
}

// Uploads newly approved videos and deletes uploads whose approval was undone. Returns what it did.
// Without the internet it stops at the first unreachable call and tries again next time (no try is used up).
export async function publishStep(eventLog: string, creds: PublishCredentials, http: HttpFetch, now = new Date()): Promise<string[]> {
  const dataDir = dirname(eventLog);
  const settings = readPublishSettings(dataDir);
  const done: string[] = [];
  for (const view of reviewViews(dataDir, now)) {
    const platform = targetOf(view.platform);
    if (platform === undefined) continue;
    if (platform === "tiktok") {
      if ((await tiktokStep(dataDir, view, settings, creds, http, now, done)) === "offline") {
        setOnline(false, now);
        break;
      }
      continue;
    }
    const channel = channelOf(view);
    const when = jstToMs(view.publishAt);
    const name = channel === "ai-atlas" ? `${TARGET_NAME[platform]} (AI Atlas Myanmar)` : TARGET_NAME[platform];
    const up = current(dataDir, view.id, platform);
    // undone after it went public: the company does not delete a public post; the owner does it by hand
    if (up !== undefined && view.status !== "approved") {
      if (!noted(dataDir, view.id, platform, "undo told")) {
        write(dataDir, { type: "note", viewId: view.id, platform, text: "undo told", time: now.toISOString() });
        queueNotice(dataDir, "posted", `unpub:${view.id}:${platform}`, `↩️ ${view.id}: ${name} မှာ Public တင်ပြီးသွားပြီမို့ company က မဖျက်ပါ။ ဖျက်ချင်ရင် ${name} app ထဲမှာ ကိုယ်တိုင် ဖျက်ပါ။`, now);
      }
      continue;
    }
    if (up !== undefined && view.status === "approved") {
      await firstCommentStep(dataDir, view, platform, up, creds, http, now);
      continue;
    }
    if (view.status !== "approved" || up !== undefined) continue;
    if (Date.parse(view.decision?.time ?? "") < POST_ON_TIME_START) continue; // approved before D-091
    if (held(dataDir, view.id)) continue; // D-104: the owner pressed ⏸ on the day-before list
    if (now.getTime() < when) continue; // waits for the posting time
    const late = now.getTime() - when > POST_LATE_MS;
    if (!canUpload(settings, creds, view)) {
      // the owner posts this one: the file came with the approval; the words come now
      if (late || noted(dataDir, view.id, platform, "reminded")) continue;
      write(dataDir, { type: "note", viewId: view.id, platform, text: "reminded", time: now.toISOString() });
      queueNotice(dataDir, "posted", `postremind:${view.id}:${platform}`, postReminder(dataDir, view, platform, name), now);
      done.push(`${view.id}: ${name} reminder`);
      continue;
    }
    if (noted(dataDir, view.id, platform, "reminded")) continue; // the owner was asked to post it by hand
    if (late) {
      if (!noted(dataDir, view.id, platform, "too late")) {
        write(dataDir, { type: "note", viewId: view.id, platform, text: "too late", time: now.toISOString() });
        queueNotice(dataDir, "posted", `late:${view.id}:${platform}`, `⏰ ${view.id}: ${name} တင်ချိန် (${view.publishAt.replace("T", " ")}) ကျော်ပြီး ၆ နာရီထက် ပိုသွားလို့ အလိုလို မတင်တော့ပါ။ Approve လုပ်တုန်းက ပို့ထားတဲ့ ဖိုင်နဲ့ ကိုယ်တိုင် တင်ပါ၊ ဒါမှမဟုတ် Chief ကို အချိန်သစ် ပြောပါ။`, now);
      }
      continue;
    }
    const google = googleFor(creds, platform);
    const fb = facebookFor(creds, channel);
    const pageId = pageFor(settings, channel);
    const fails = publishRows(dataDir).filter((r) => r.type === "failed" && r.viewId === view.id && r.platform === platform).length;
    if (fails >= MAX_FAILS) continue;
    if (!netState().online) continue; // waits for the internet; no try used
    setBusy(`upload:${view.id}`, `📤 ${name} ကို upload လုပ်နေတယ်: ${view.id}`, `Uploading to ${TARGET_NAME[platform] === "YouTube (မြန်မာ)" ? "YouTube MM" : TARGET_NAME[platform]}`, now);
    try {
      const remoteId = platform === "facebook" ? await uploadFacebook(dataDir, view, pageId, fb!, http) : await uploadYouTube(dataDir, view, google!, http);
      write(dataDir, { type: "uploaded", viewId: view.id, platform, remoteId, publishAt: view.publishAt, time: now.toISOString() });
      const link = platform === "facebook" ? `https://www.facebook.com/${pageId}/videos/${remoteId}` : `https://studio.youtube.com/video/${remoteId}/edit`;
      queueNotice(dataDir, "posted", `pub:${view.id}:${platform}`, `✅ ${view.id}: ${name} မှာ Public တင်ပြီးပါပြီ။\n${link}${platform === "facebook" ? "\nCaption ပါမပါ တစ်ချက် ကြည့်ပေးပါ။" : ""}`, now);
      done.push(`${view.id}: uploaded to ${name}`);
    } catch (error) {
      if (isNetworkError(error)) {
        setOnline(false, now);
        break;
      }
      const reason = clean(error instanceof Error ? error.message : "error");
      write(dataDir, { type: "failed", viewId: view.id, platform, reason, time: now.toISOString() });
      if (fails + 1 >= MAX_FAILS) queueNotice(dataDir, "posted", `pubfail:${view.id}:${platform}`, `⚠️ ${view.id}: ${name} upload ${MAX_FAILS} ခါ မအောင်မြင်ပါ — ${reason}\nPackage ထဲက ဖိုင်နဲ့ ကိုယ်တိုင် တင်ပါ၊ ဒါမှမဟုတ် Claude ကို ပြောပါ။`, now);
      done.push(`${view.id}: ${name} upload failed`);
    } finally {
      clearBusy(`upload:${view.id}`);
    }
  }
  return done;
}

export function publishedLink(dataDir: string, viewId: string): string | undefined {
  const up = current(dataDir, viewId, "youtube") ?? current(dataDir, viewId, "youtube_my") ?? current(dataDir, viewId, "facebook");
  if (up === undefined) return undefined;
  if (up.platform !== "facebook") return `https://youtu.be/${up.remoteId}`;
  const view = reviewViews(dataDir).find((v) => v.id === viewId);
  return `https://www.facebook.com/${pageFor(readPublishSettings(dataDir), view ? channelOf(view) : "battle-atlas")}/videos/${up.remoteId}`;
}

// Approved posts still waiting for their posting time (D-091: they go up then, public).
function waitingToPost(dataDir: string, now: Date): ReviewView[] {
  return reviewViews(dataDir, now).filter((v) => v.status === "approved" && targetOf(v.platform) !== undefined && targetOf(v.platform) !== "tiktok" && Date.parse(v.decision?.time ?? "") >= POST_ON_TIME_START && jstToMs(v.publishAt) > now.getTime());
}

export function publishStatus(dataDir: string, now = new Date()): string {
  const wait = waitingToPost(dataDir, now);
  return wait.length === 0 ? "No approved post waiting for its time." : `Approved, going up at their time: ${wait.map((v) => `${v.platform} ${v.id} at ${v.publishAt.replace("T", " ")}`).join("; ")}`;
}

// For the phone status (Burmese): what is set up, and what is scheduled.
export function publishSetupLines(dataDir: string, creds: PublishCredentials, now = new Date()): string[] {
  const s = readPublishSettings(dataDir);
  const mark = (on: boolean) => (on ? "✅" : "—");
  const lines = [
    `Auto-upload: YouTube EN ${mark(s.youtube.enabled && creds.youtube !== undefined)} · YouTube MM ${mark(s.youtubeMy.enabled && creds.youtubeMy !== undefined)} · FB Battle Atlas ${mark(s.facebook.enabled && s.facebook.pageId !== "" && creds.facebook !== undefined)} · FB AI Atlas ${mark((s.facebook.enabled || s.aiAtlasAuto === true) && s.facebook.aiAtlasPageId !== "" && creds.facebookAiAtlas !== undefined)} · TikTok BA ${mark(s.tiktok.enabled && creds.tiktok?.accounts["battle-atlas"] !== undefined)} · TikTok AIA ${mark((s.tiktok.enabled || s.aiAtlasAuto === true) && creds.tiktok?.accounts["ai-atlas"] !== undefined)}`,
  ];
  if (s.youtube.enabled && s.youtube.audited !== true) lines.push("YouTube: API audit မအောင်သေးလို့ တင်ချိန်မှာ ဖုန်းကနေ ကိုယ်တိုင် တင်ရမယ်။");
  const wait = waitingToPost(dataDir, now);
  lines.push(statsLine(dataDir));
  if (wait.length > 0) lines.push(`⏳ Approve ပြီး တင်ချိန်စောင့်နေတာ: ${wait.slice(0, 5).map((v) => `${v.id} (${v.publishAt.slice(5).replace("T", " ")})`).join(", ")}`);
  return lines;
}

// The office runs this every 5 minutes. Only Google's, Facebook's and TikTok's own addresses are reached, and
// GitHub's repository API for the numbers file (D-097).
const ALLOWED = ["https://connectors.windsor.ai/", "https://oauth2.googleapis.com/", "https://www.googleapis.com/", "https://youtubeanalytics.googleapis.com/", "https://graph-video.facebook.com/", "https://graph.facebook.com/", "https://open.tiktokapis.com/", "https://api.github.com/repos/"];

export function platformHttp(): HttpFetch {
  const send = globalThis["fetch"] as typeof fetch;
  return async (url, init) => {
    if (!ALLOWED.some((a) => url.startsWith(a)) && !/^https:\/\/[a-z0-9-]+\.tiktokapis\.com\/upload/.test(url)) throw new Error("not an allowed address");
    const r = await send(url, init as RequestInit);
    return { ok: r.ok, status: r.status, headers: r.headers, json: () => r.json(), text: () => r.text() };
  };
}

export function publishLoop(eventLog: string, creds: PublishCredentials, now: () => Date, http: HttpFetch = platformHttp()): { stop: () => void; tick: () => Promise<void> } {
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      // runs even with no sign-in at all: TikTok reminders go to the phone near the posting time
      await publishStep(eventLog, creds, http, now());
      if (netState().online) await insightsStep(eventLog, creds, http, now()); // weekly YouTube numbers (D-080)
      if (netState().online) await statsStep(eventLog, creds, http, now()); // daily channel numbers for Channels HQ (D-097)
    } catch (error) {
      if (isNetworkError(error)) setOnline(false, now());
      // the next tick tries again; failures are logged per video
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void tick(), 30_000);
  const timer = setInterval(() => void tick(), 5 * 60_000);
  first.unref();
  timer.unref();
  return { stop: () => { clearTimeout(first); clearInterval(timer); }, tick };
}
