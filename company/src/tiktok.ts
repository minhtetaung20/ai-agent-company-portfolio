// TikTok (D-081). TikTok lets an app put a video into the account's TikTok *inbox* as a draft (Content Posting
// API, "upload"); the owner gets a TikTok notification, opens it, pastes the caption (sent to the phone at the
// same time) and posts. Direct public posting needs a TikTok app audit, so the owner keeps the final tap, which
// also keeps the owner in control of TikTok as decided on 2026-12-05.
//
// Accounts: Battle Atlas (battleatlas.official) and AI Atlas Myanmar (aiatlas.mm), each signed in once with
// scripts/setup-tiktok.ps1. TikTok gives a new refresh token now and then; the office keeps it in Windows
// Credential Manager through scripts/store-secret.ps1 (the save callback below). Nothing secret is logged.

import { existsSync, readFileSync, statSync } from "node:fs";

import type { Channel } from "./channels.ts";
import type { HttpFetch } from "./publish.ts";

export const TIKTOK_API = "https://open.tiktokapis.com/v2";

export type TikTokCreds = {
  clientKey: string;
  clientSecret: string;
  accounts: Partial<Record<Channel, string>>; // refresh tokens
  save?: (channel: Channel, refreshToken: string) => void;
};

const access = new Map<Channel, { token: string; until: number }>();

export function resetTikTokCache(): void {
  access.clear();
}

function clean(text: string): string {
  return text.replace(/(access_token|refresh_token|client_secret|token)["'=:\s]+[^\s"'&,}]+/gi, "$1=…").slice(0, 300);
}

export async function tiktokToken(c: TikTokCreds, channel: Channel, http: HttpFetch, now = Date.now()): Promise<string> {
  const cached = access.get(channel);
  if (cached !== undefined && cached.until > now + 5 * 60_000) return cached.token;
  const refresh = c.accounts[channel];
  if (refresh === undefined) throw new Error(`TikTok is not signed in for ${channel}. Run setup/setup-tiktok.cmd.`);
  const body = new URLSearchParams({ client_key: c.clientKey, client_secret: c.clientSecret, grant_type: "refresh_token", refresh_token: refresh }).toString();
  const r = await http(`${TIKTOK_API}/oauth/token/`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(20_000) });
  const v = (await r.json()) as { access_token?: unknown; expires_in?: unknown; refresh_token?: unknown; error?: unknown; error_description?: unknown };
  if (!r.ok || typeof v.access_token !== "string") throw new Error(`TikTok sign-in failed (${r.status} ${clean(String(v.error ?? ""))}). Run setup/setup-tiktok.cmd again.`);
  if (typeof v.refresh_token === "string" && v.refresh_token.length > 10 && v.refresh_token !== refresh) {
    c.accounts[channel] = v.refresh_token;
    try {
      c.save?.(channel, v.refresh_token);
    } catch {
      // kept in memory for this run; the next sign-in setup fixes it
    }
  }
  const seconds = typeof v.expires_in === "number" ? v.expires_in : 3600;
  access.set(channel, { token: v.access_token, until: now + seconds * 1000 });
  return v.access_token;
}

// Puts the video into the account's TikTok inbox. Returns TikTok's publish id.
export async function uploadTikTokInbox(video: string, c: TikTokCreds, channel: Channel, http: HttpFetch): Promise<string> {
  if (!existsSync(video)) throw new Error("FINAL.mp4 is missing in the package.");
  const token = await tiktokToken(c, channel, http);
  const size = statSync(video).size;
  // TikTok: one chunk up to 64 MB; above that 10 MB chunks, the last one taking the rest
  const chunk = size <= 64 * 1024 * 1024 ? size : 10_000_000;
  const count = size <= 64 * 1024 * 1024 ? 1 : Math.floor(size / chunk);
  const init = await http(`${TIKTOK_API}/post/publish/inbox/video/init/`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8" }, body: JSON.stringify({ source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunk, total_chunk_count: count } }), signal: AbortSignal.timeout(30_000) });
  const v = (await init.json()) as { data?: { publish_id?: unknown; upload_url?: unknown }; error?: { code?: unknown; message?: unknown } };
  const url = v.data?.upload_url;
  const id = v.data?.publish_id;
  if (!init.ok || typeof url !== "string" || typeof id !== "string" || !/^https:\/\/[a-z0-9.-]+\.tiktokapis\.com\//.test(url)) throw new Error(`TikTok did not start the upload (${init.status} ${clean(String(v.error?.code ?? ""))} ${clean(String(v.error?.message ?? ""))}).`);
  const bytes = new Uint8Array(readFileSync(video));
  for (let i = 0; i < count; i += 1) {
    const start = i * chunk;
    const end = i === count - 1 ? size - 1 : start + chunk - 1;
    const put = await http(url, { method: "PUT", headers: { "content-type": "video/mp4", "content-range": `bytes ${start}-${end}/${size}` }, body: bytes.subarray(start, end + 1), signal: AbortSignal.timeout(15 * 60_000) });
    if (!put.ok) throw new Error(`TikTok upload failed (${put.status}).`);
  }
  return id;
}

// PROCESSING_UPLOAD / PROCESSING_DOWNLOAD / SEND_TO_USER_INBOX / PUBLISH_COMPLETE / FAILED
export async function tiktokStatus(publishId: string, c: TikTokCreds, channel: Channel, http: HttpFetch): Promise<{ status: string; reason: string }> {
  const token = await tiktokToken(c, channel, http);
  const r = await http(`${TIKTOK_API}/post/publish/status/fetch/`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8" }, body: JSON.stringify({ publish_id: publishId }), signal: AbortSignal.timeout(20_000) });
  const v = (await r.json()) as { data?: { status?: unknown; fail_reason?: unknown } };
  if (!r.ok) throw new Error(`TikTok status failed (${r.status}).`);
  return { status: String(v.data?.status ?? "UNKNOWN"), reason: clean(String(v.data?.fail_reason ?? "")) };
}

export function tiktokFromEnv(env: Record<string, string | undefined>): TikTokCreds | undefined {
  try {
    const client = JSON.parse(env.CAPY_TT_CLIENT ?? "") as { clientKey?: unknown; clientSecret?: unknown };
    if (typeof client.clientKey !== "string" || typeof client.clientSecret !== "string") return undefined;
    const accounts: Partial<Record<Channel, string>> = {};
    if ((env.CAPY_TT_REFRESH_BA ?? "").length > 10) accounts["battle-atlas"] = env.CAPY_TT_REFRESH_BA!;
    if ((env.CAPY_TT_REFRESH_AIA ?? "").length > 10) accounts["ai-atlas"] = env.CAPY_TT_REFRESH_AIA!;
    if (Object.keys(accounts).length === 0) return undefined;
    return { clientKey: client.clientKey, clientSecret: client.clientSecret, accounts };
  } catch {
    return undefined;
  }
}
