// Policy watch (playbook section 6, D-075). Once a day the software reads a few official blogs and news
// searches about YouTube, TikTok and Facebook rules and monetization (rules/policy-sources.json), keeps the
// new headlines in data/policy-watch.jsonl, shows them on the Policy page and sends the owner one phone notice
// with the new headlines and their links. Free: plain RSS, no AI. (A Burmese summary by Claude can be added
// later with the owner's approval.)
//
// Safety: only the addresses in the sources file are read (https, at most 300 KB each, 15 s each). Only titles,
// links and dates are kept, as plain text; nothing in a feed is followed, opened or acted on.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { readJsonLines } from "./jsonl.ts";
import { queueNotice, sendPending, type NotifyFetch } from "./notify.ts";
import { msToJst } from "./review.ts";

export type PolicySource = { id: string; name: string; url: string; filter: boolean };
export type PolicyConfig = { keywords: string[]; sources: PolicySource[] };
export type PolicyItem = { type: "item"; id: string; source: string; title: string; link: string; date: string; time: string };
type CheckRecord = { type: "check"; time: string; ok: string[]; failed: string[]; added: number };
type Row = PolicyItem | CheckRecord;

export type FeedFetch = (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

const MAX_FEED = 300_000;

export function loadPolicyConfig(file = fileURLToPath(new URL("../rules/policy-sources.json", import.meta.url))): PolicyConfig {
  const raw = JSON.parse(readFileSync(file, "utf8")) as { keywords?: unknown; sources?: unknown };
  const keywords = Array.isArray(raw.keywords) ? raw.keywords.filter((k): k is string => typeof k === "string").map((k) => k.toLowerCase()) : [];
  const sources = (Array.isArray(raw.sources) ? raw.sources : []).filter((s): s is PolicySource => {
    const v = s as Record<string, unknown>;
    return typeof v.id === "string" && /^[a-z0-9-]{1,40}$/.test(v.id) && typeof v.name === "string" && typeof v.url === "string" && /^https:\/\/[a-z0-9.-]+\//i.test(v.url) && typeof v.filter === "boolean";
  });
  return { keywords, sources };
}

function plain(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n) % 65536)).replace(/&amp;/g, "&")
    .replace(/<[^>]*>/g, " ") // markup that was escaped inside the title
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// RSS <item> and Atom <entry>: title, link (https only) and date.
export function parseFeed(xml: string): { title: string; link: string; date: string }[] {
  const out: { title: string; link: string; date: string }[] = [];
  const blocks = xml.slice(0, MAX_FEED).match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) ?? [];
  for (const block of blocks.slice(0, 60)) {
    const title = plain(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? "").slice(0, 200);
    let link = plain(/<link\b[^>]*>([\s\S]*?)<\/link>/i.exec(block)?.[1] ?? "");
    if (link === "") link = /<link\b[^>]*href="([^"]+)"/i.exec(block)?.[1] ?? "";
    const date = plain(/<(pubDate|published|updated)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(block)?.[2] ?? "");
    if (title === "" || !/^https:\/\/[^\s"'<>]+$/i.test(link) || link.length > 600) continue;
    const ms = Date.parse(date);
    out.push({ title, link, date: Number.isNaN(ms) ? "" : new Date(ms).toISOString() });
  }
  return out;
}

export function matches(title: string, keywords: string[]): boolean {
  const t = title.toLowerCase();
  return keywords.some((k) => t.includes(k));
}

function logFile(dataDir: string): string {
  return join(dataDir, "policy-watch.jsonl");
}

export function policyItems(dataDir: string): PolicyItem[] {
  return readJsonLines<Row>(logFile(dataDir)).filter((r): r is PolicyItem => r.type === "item");
}

export function lastCheck(dataDir: string): CheckRecord | undefined {
  return readJsonLines<Row>(logFile(dataDir)).filter((r): r is CheckRecord => r.type === "check").at(-1);
}

// Reads every source and keeps the new matching headlines (only those from the last 30 days on the first run).
export async function checkPolicies(eventLog: string, fetchFeed: FeedFetch, now = new Date(), config = loadPolicyConfig()): Promise<{ added: PolicyItem[]; failed: string[] }> {
  const dataDir = dirname(eventLog);
  const seen = new Set(policyItems(dataDir).map((i) => i.id));
  const added: PolicyItem[] = [];
  const ok: string[] = [];
  const failed: string[] = [];
  const monthAgo = now.getTime() - 30 * 86400000;
  for (const source of config.sources) {
    let items: { title: string; link: string; date: string }[];
    try {
      const response = await fetchFeed(source.url);
      if (!response.ok) throw new Error(String(response.status));
      items = parseFeed((await response.text()).slice(0, MAX_FEED));
      ok.push(source.id);
    } catch {
      failed.push(source.id);
      continue;
    }
    for (const item of items) {
      if (source.filter && !matches(item.title, config.keywords)) continue;
      if (item.date !== "" && Date.parse(item.date) < monthAgo) continue;
      const id = createHash("sha256").update(item.link).digest("hex").slice(0, 16);
      if (seen.has(id)) continue;
      seen.add(id);
      const row: PolicyItem = { type: "item", id, source: source.name, title: item.title, link: item.link, date: item.date, time: now.toISOString() };
      added.push(row);
    }
  }
  mkdirSync(dataDir, { recursive: true });
  for (const row of added) appendFileSync(logFile(dataDir), `${JSON.stringify(row)}\n`, "utf8");
  appendFileSync(logFile(dataDir), `${JSON.stringify({ type: "check", time: now.toISOString(), ok, failed, added: added.length } satisfies CheckRecord)}\n`, "utf8");
  if (added.length > 0) {
    const lines = added.slice(0, 6).map((a) => `• ${a.title.slice(0, 120)}\n  ${a.link}`);
    queueNotice(dataDir, "policy", `policy:${msToJst(now.getTime()).slice(0, 10)}`, `📰 Platform policy / monetization သတင်း အသစ် ${added.length} ခု:\n${lines.join("\n")}${added.length > 6 ? `\n… Office app → Policy မှာ ကျန်တာ ကြည့်ပါ။` : ""}`, now);
  }
  return { added, failed };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function renderPolicyPage(dataDir: string): string {
  const items = policyItems(dataDir).slice(-60).reverse();
  const check = lastCheck(dataDir);
  const list = items.map((i) => `<li><a href="${escapeHtml(i.link)}" rel="noreferrer noopener" target="_blank">${escapeHtml(i.title)}</a><br><span class="muted">${escapeHtml(i.source)}${i.date ? ` · ${escapeHtml(i.date.slice(0, 10))}` : ""}</span></li>`).join("");
  const status = check === undefined ? "Not checked yet: the daily run checks once a day." : `Last checked ${escapeHtml(msToJst(Date.parse(check.time)).replace("T", " "))} · ${check.ok.length} sources read${check.failed.length ? `, could not read: ${escapeHtml(check.failed.join(", "))}` : ""}.`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Policy watch</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px 16px}
main{max-width:860px;margin:0 auto;display:grid;gap:16px}h1{margin:0;font-size:24px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px}.muted{color:var(--muted)}ul{margin:0;padding-left:18px;display:grid;gap:10px}
</style></head><body><main><nav><a href="/">Office</a><a href="/today">Today</a><a href="/money">Money</a><a href="/health">Health</a></nav>
<header><h1>Policy watch</h1><p class="muted">Headlines about YouTube, TikTok and Facebook rules and monetization, from official blogs and news searches. Read the source before changing anything; the playbook stays the rulebook until you update it.</p><p class="muted">${status}</p></header>
<section>${list === "" ? '<p class="muted">No headlines yet.</p>' : `<ul>${list}</ul>`}</section></main></body></html>`;
}

const COMPANY = fileURLToPath(new URL("..", import.meta.url));

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "check") {
    process.stderr.write("usage: policy-watch.ts check\n");
    process.exitCode = 1;
  } else {
    const eventLog = join(COMPANY, "data", "events.jsonl");
    const config = loadPolicyConfig();
    const hosts = new Set(config.sources.map((s) => new URL(s.url).host));
    const get = globalThis["fetch"] as typeof fetch;
    const feed: FeedFetch = async (url) => {
      if (!hosts.has(new URL(url).host)) throw new Error("not a listed source");
      const r = await get(url, { redirect: "follow", signal: AbortSignal.timeout(15_000), headers: { "user-agent": "AI-Agents-Company-policy-watch/1.0" } });
      return { ok: r.ok, status: r.status, text: () => r.text() };
    };
    const post = globalThis["fetch"] as typeof fetch;
    const notify: NotifyFetch = async (url, init) => {
      const r = await post(url, { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) });
      return { ok: r.ok, status: r.status };
    };
    checkPolicies(eventLog, feed)
      .then(async (r) => {
        process.stdout.write(`policy watch: ${r.added.length} new headlines${r.failed.length ? `; could not read ${r.failed.join(", ")}` : ""}\n`);
        if (existsSync(join(dirname(eventLog), "notify-settings.json"))) await sendPending(eventLog, process.env.CAPY_NOTIFY_TOKEN, notify);
      })
      .catch((error: unknown) => {
        process.stderr.write(`policy watch failed: ${error instanceof Error ? error.message : "error"}\n`);
        process.exitCode = 1;
      });
  }
}
