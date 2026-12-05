// Auto-upload to YouTube and Facebook (D-080, owner decision 2026-12-05; replaces "the software never posts"
// for these two platforms only; TikTok stays with the owner).
//
// Only videos the owner approved are uploaded, from their posting package. They are uploaded *scheduled*:
//   YouTube: private with status.publishAt = the posting time (YouTube makes it public then), AI disclosure on.
//   Facebook Page: published=false with scheduled_publish_time = the posting time. Never shared to Story.
// So the laptop may be off at the posting time. Undo on the phone (before the posting time) deletes the
// scheduled upload. A video whose posting time is less than 20 minutes away (or past) is not uploaded; the
// owner is told instead.
//
// Credentials never touch the repository or a log: the YouTube refresh token and OAuth client and the Facebook
// Page token are kept in Windows Credential Manager by scripts/setup-youtube.ps1 / setup-facebook.ps1 and given
// to the office as environment variables for its lifetime. Each platform also needs
// data/publish-settings.json {"youtube":{"enabled":true},"facebook":{"enabled":true,"pageId":"..."}}.
// Log: data/publish.jsonl (append-only).

import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { readJsonLines } from "./jsonl.ts";
import { queueNotice } from "./notify.ts";
import { insightsStep } from "./insights.ts";
import { jstToMs, reviewViews, type ReviewView } from "./review.ts";

export type HttpResponse = { ok: boolean; status: number; headers: { get(name: string): string | null }; json: () => Promise<unknown>; text: () => Promise<string> };
export type HttpFetch = (url: string, init: { method: string; headers?: Record<string, string>; body?: string | Uint8Array | FormData; signal?: AbortSignal }) => Promise<HttpResponse>;

export type PublishCredentials = {
  youtube?: { clientId: string; clientSecret: string; refreshToken: string };
  facebook?: { pageToken: string };
};
export type PublishSettings = { youtube: { enabled: boolean }; facebook: { enabled: boolean; pageId: string } };

type Uploaded = { type: "uploaded"; viewId: string; platform: "youtube" | "facebook"; remoteId: string; publishAt: string; time: string };
type Deleted = { type: "deleted"; viewId: string; platform: "youtube" | "facebook"; remoteId: string; time: string };
type Failed = { type: "failed"; viewId: string; platform: "youtube" | "facebook"; reason: string; time: string };
type Note = { type: "note"; viewId: string; platform: "youtube" | "facebook"; text: string; time: string };
type Row = Uploaded | Deleted | Failed | Note;

export const GRAPH = "https://graph-video.facebook.com/v23.0";
const LEAD_MINUTES = 20; // YouTube and Facebook need the scheduled time a little in the future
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
  const off: PublishSettings = { youtube: { enabled: false }, facebook: { enabled: false, pageId: "" } };
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, "publish-settings.json"), "utf8").replace(/^\uFEFF/, "")) as { youtube?: { enabled?: unknown }; facebook?: { enabled?: unknown; pageId?: unknown } };
    const pageId = typeof raw.facebook?.pageId === "string" && /^\d{5,30}$/.test(raw.facebook.pageId) ? raw.facebook.pageId : "";
    return { youtube: { enabled: raw.youtube?.enabled === true }, facebook: { enabled: raw.facebook?.enabled === true && pageId !== "", pageId } };
  } catch {
    return off;
  }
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
  const pageToken = env.CAPY_FB_PAGE_TOKEN ?? "";
  if (pageToken.length > 20) out.facebook = { pageToken };
  return out;
}

// Error text without anything that looks like a token.
function clean(text: string): string {
  return text.replace(/(access_token|refresh_token|client_secret|token)["'=:\s]+[^\s"'&,}]+/gi, "$1=…").replace(/ya29\.[\w-]+|EAA[\w]+/g, "…").slice(0, 300);
}

function packageDir(dataDir: string, viewId: string): string {
  return join(dataDir, "..", "..", "content", "battle-atlas", "packages", viewId);
}
function readText(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

// ---- YouTube ----

async function youtubeToken(c: NonNullable<PublishCredentials["youtube"]>, http: HttpFetch): Promise<string> {
  const body = new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: "refresh_token" }).toString();
  const r = await http("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(20_000) });
  const v = (await r.json()) as { access_token?: unknown; error?: unknown };
  if (!r.ok || typeof v.access_token !== "string") throw new Error(`YouTube sign-in failed (${r.status} ${clean(String(v.error ?? ""))}). Run setup-youtube.cmd again.`);
  return v.access_token;
}

export async function uploadYouTube(dataDir: string, view: ReviewView, c: NonNullable<PublishCredentials["youtube"]>, http: HttpFetch): Promise<string> {
  const dir = packageDir(dataDir, view.id);
  const video = join(dir, "FINAL.mp4");
  if (!existsSync(video)) throw new Error("FINAL.mp4 is missing in the package.");
  const token = await youtubeToken(c, http);
  const auth = { authorization: `Bearer ${token}` };
  const title = (readText(join(dir, "title.txt")) || view.requestId).slice(0, 100).replace(/[<>]/g, "");
  const description = readText(join(dir, "description.txt")).slice(0, 4900).replace(/[<>]/g, "");
  const tags = (description.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((t) => t.slice(1)).slice(0, 15);
  const meta = {
    snippet: { title, description, tags, categoryId: "27", defaultLanguage: "en", defaultAudioLanguage: "en" },
    status: { privacyStatus: "private", publishAt: new Date(jstToMs(view.publishAt)).toISOString(), selfDeclaredMadeForKids: false, containsSyntheticMedia: true, embeddable: true },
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
    if (!t.ok) write(dataDir, { type: "note", viewId: view.id, platform: "youtube", text: `thumbnail not set (${t.status}): the channel may need phone verification`, time: new Date().toISOString() });
  }
  const srt = join(dir, "captions.srt");
  if (existsSync(srt)) {
    const boundary = `capy${Date.now().toString(36)}`;
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ snippet: { videoId: id, language: "en", name: "English", isDraft: false } })}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n${readFileSync(srt, "utf8")}\r\n--${boundary}--\r\n`;
    const cap = await http("https://www.googleapis.com/upload/youtube/v3/captions?uploadType=multipart&part=snippet", { method: "POST", headers: { ...auth, "content-type": `multipart/related; boundary=${boundary}` }, body, signal: AbortSignal.timeout(60_000) });
    if (!cap.ok) write(dataDir, { type: "note", viewId: view.id, platform: "youtube", text: `captions not added (${cap.status})`, time: new Date().toISOString() });
  }
  return id;
}

async function deleteYouTube(remoteId: string, c: NonNullable<PublishCredentials["youtube"]>, http: HttpFetch): Promise<void> {
  const token = await youtubeToken(c, http);
  const r = await http(`https://www.googleapis.com/youtube/v3/videos?id=${encodeURIComponent(remoteId)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok && r.status !== 404) throw new Error(`YouTube delete failed (${r.status}).`);
}

// ---- Facebook Page ----

export async function uploadFacebook(dataDir: string, view: ReviewView, pageId: string, c: NonNullable<PublishCredentials["facebook"]>, http: HttpFetch): Promise<string> {
  const dir = packageDir(dataDir, view.id);
  const video = join(dir, "FINAL.mp4");
  if (!existsSync(video)) throw new Error("FINAL.mp4 is missing in the package.");
  const caption = readText(join(dir, "caption.txt")).slice(0, 5000);
  const form = new FormData();
  form.append("access_token", c.pageToken);
  form.append("title", (caption.split("\n")[0] ?? view.requestId).slice(0, 250));
  form.append("description", caption);
  form.append("published", "false");
  form.append("scheduled_publish_time", String(Math.floor(jstToMs(view.publishAt) / 1000)));
  form.append("source", new Blob([new Uint8Array(readFileSync(video))], { type: "video/mp4" }), basename(video));
  const r = await http(`${GRAPH}/${pageId}/videos`, { method: "POST", body: form, signal: AbortSignal.timeout(30 * 60_000) });
  const v = (await r.json()) as { id?: unknown; error?: { message?: unknown } };
  if (!r.ok || typeof v.id !== "string") throw new Error(`Facebook upload failed (${r.status} ${clean(String(v.error?.message ?? ""))}).`);
  return v.id;
}

async function deleteFacebook(remoteId: string, c: NonNullable<PublishCredentials["facebook"]>, http: HttpFetch): Promise<void> {
  const r = await http(`${GRAPH}/${encodeURIComponent(remoteId)}?access_token=${encodeURIComponent(c.pageToken)}`, { method: "DELETE", signal: AbortSignal.timeout(30_000) });
  if (!r.ok && r.status !== 404) throw new Error(`Facebook delete failed (${r.status}).`);
}

// ---- the loop step ----

function current(dataDir: string, viewId: string, platform: "youtube" | "facebook"): Uploaded | undefined {
  const rows = publishRows(dataDir).filter((r) => r.viewId === viewId && r.platform === platform);
  const up = rows.filter((r): r is Uploaded => r.type === "uploaded").at(-1);
  if (up === undefined) return undefined;
  return rows.some((r) => r.type === "deleted" && r.remoteId === up.remoteId) ? undefined : up;
}

// Uploads newly approved videos and deletes uploads whose approval was undone. Returns what it did.
export async function publishStep(eventLog: string, creds: PublishCredentials, http: HttpFetch, now = new Date()): Promise<string[]> {
  const dataDir = dirname(eventLog);
  const settings = readPublishSettings(dataDir);
  const done: string[] = [];
  for (const view of reviewViews(dataDir, now)) {
    const platform = view.platform === "youtube" ? "youtube" : view.platform === "facebook" ? "facebook" : undefined;
    if (platform === undefined || !settings[platform].enabled) continue;
    const c = platform === "youtube" ? creds.youtube : creds.facebook;
    if (c === undefined) continue;
    const up = current(dataDir, view.id, platform);
    const when = jstToMs(view.publishAt);
    const name = platform === "youtube" ? "YouTube" : "Facebook";
    // undone after upload: take the scheduled upload down
    if (up !== undefined && view.status !== "approved") {
      if (when <= now.getTime()) continue; // already public: the owner deletes it by hand
      try {
        if (platform === "youtube") await deleteYouTube(up.remoteId, creds.youtube!, http);
        else await deleteFacebook(up.remoteId, creds.facebook!, http);
        write(dataDir, { type: "deleted", viewId: view.id, platform, remoteId: up.remoteId, time: now.toISOString() });
        queueNotice(dataDir, "posted", `unpub:${view.id}`, `↩️ ${view.id}: ${name} မှာ ကြိုတင်ထားတဲ့ upload ကို ဖျက်ပြီးပါပြီ (Undo)။`, now);
        done.push(`${view.id}: deleted from ${name}`);
      } catch (error) {
        queueNotice(dataDir, "posted", `unpubfail:${view.id}`, `⚠️ ${view.id}: ${name} upload ကို ဖျက်လို့ မရပါ — ${name} app ထဲမှာ ကိုယ်တိုင် ဖျက်ပါ။ (${clean(error instanceof Error ? error.message : "error")})`, now);
      }
      continue;
    }
    if (view.status !== "approved" || up !== undefined) continue;
    const fails = publishRows(dataDir).filter((r) => r.type === "failed" && r.viewId === view.id && r.platform === platform).length;
    if (fails >= MAX_FAILS) continue;
    if (when - now.getTime() < LEAD_MINUTES * 60_000) {
      if (!publishRows(dataDir).some((r) => r.type === "note" && r.viewId === view.id && r.platform === platform && r.text === "too late")) {
        write(dataDir, { type: "note", viewId: view.id, platform, text: "too late", time: now.toISOString() });
        queueNotice(dataDir, "posted", `late:${view.id}:${platform}`, `⏰ ${view.id}: ${name} တင်ချိန် (${view.publishAt.replace("T", " ")}) နီးလွန်း/ကျော်သွားလို့ အလိုလို မတင်ပါ။ Package ထဲက ဖိုင်နဲ့ ကိုယ်တိုင် တင်ပါ။`, now);
      }
      continue;
    }
    try {
      const remoteId = platform === "youtube" ? await uploadYouTube(dataDir, view, creds.youtube!, http) : await uploadFacebook(dataDir, view, settings.facebook.pageId, creds.facebook!, http);
      write(dataDir, { type: "uploaded", viewId: view.id, platform, remoteId, publishAt: view.publishAt, time: now.toISOString() });
      const link = platform === "youtube" ? `https://studio.youtube.com/video/${remoteId}/edit` : `https://www.facebook.com/${settings.facebook.pageId}/videos/${remoteId}`;
      queueNotice(dataDir, "posted", `pub:${view.id}:${platform}`, `📤 ${view.id}: ${name} မှာ ${view.publishAt.replace("T", " ")} (ဂျပန်အချိန်) ထုတ်ဖို့ ကြိုတင် တင်ထားပြီးပါပြီ။\n${link}\nအဲ့ဒီအချိန်မတိုင်ခင် Undo နှိပ်ရင် ပြန်ဖျက်ပေးမယ်။`, now);
      done.push(`${view.id}: uploaded to ${name}`);
    } catch (error) {
      const reason = clean(error instanceof Error ? error.message : "error");
      write(dataDir, { type: "failed", viewId: view.id, platform, reason, time: now.toISOString() });
      if (fails + 1 >= MAX_FAILS) queueNotice(dataDir, "posted", `pubfail:${view.id}:${platform}`, `⚠️ ${view.id}: ${name} upload ${MAX_FAILS} ခါ မအောင်မြင်ပါ — ${reason}\nPackage ထဲက ဖိုင်နဲ့ ကိုယ်တိုင် တင်ပါ၊ ဒါမှမဟုတ် Claude ကို ပြောပါ။`, now);
      done.push(`${view.id}: ${name} upload failed`);
    }
  }
  return done;
}

export function publishedLink(dataDir: string, viewId: string): string | undefined {
  const up = current(dataDir, viewId, "youtube") ?? current(dataDir, viewId, "facebook");
  if (up === undefined) return undefined;
  return up.platform === "youtube" ? `https://youtu.be/${up.remoteId}` : `https://www.facebook.com/${readPublishSettings(dataDir).facebook.pageId}/videos/${up.remoteId}`;
}

export function publishStatus(dataDir: string, now = new Date()): string {
  const rows = publishRows(dataDir);
  const ups = rows.filter((r): r is Uploaded => r.type === "uploaded" && jstToMs(r.publishAt) > now.getTime());
  return ups.length === 0 ? "No scheduled uploads." : ups.map((u) => `${u.platform} ${u.viewId} at ${u.publishAt.replace("T", " ")}`).join("; ");
}


// The office runs this every 5 minutes. Only Google's and Facebook's own addresses are reached.
const ALLOWED = ["https://oauth2.googleapis.com/", "https://www.googleapis.com/", "https://youtubeanalytics.googleapis.com/", "https://graph-video.facebook.com/"];

export function platformHttp(): HttpFetch {
  const send = globalThis["fetch"] as typeof fetch;
  return async (url, init) => {
    if (!ALLOWED.some((a) => url.startsWith(a))) throw new Error("not an allowed address");
    const r = await send(url, init as RequestInit);
    return { ok: r.ok, status: r.status, headers: r.headers, json: () => r.json(), text: () => r.text() };
  };
}

export function publishLoop(eventLog: string, creds: PublishCredentials, now: () => Date, http: HttpFetch = platformHttp()): { stop: () => void } {
  if (creds.youtube === undefined && creds.facebook === undefined) return { stop: () => undefined };
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await publishStep(eventLog, creds, http, now());
      await insightsStep(eventLog, creds, http, now()); // weekly YouTube numbers (D-080)
    } catch {
      // the next tick tries again; failures are logged per video
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void tick(), 30_000);
  const timer = setInterval(() => void tick(), 5 * 60_000);
  first.unref();
  timer.unref();
  return { stop: () => { clearTimeout(first); clearInterval(timer); } };
}
