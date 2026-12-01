import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { moneyFromMicros } from "./text-run.ts";
import { readScriptLog, validateScriptRequest, type ScriptLogRecord } from "./script-desk.ts";

// Read-only pages for the script desk: the list of requests and their state, and one script package.
// Paths follow the event log: company/data/... and the repository's content/battle-atlas/scripts.

export type ScriptPaths = { log: string; requests: string; output: string };

export function scriptPaths(eventLog: string): ScriptPaths {
  const data = dirname(eventLog);
  return {
    log: join(data, "scripts.jsonl"),
    requests: join(data, "script-requests"),
    output: join(data, "..", "..", "content", "battle-atlas", "scripts"),
  };
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const STYLE = `:root{--bg:#0d1117;--panel:#161b22;--line:#30363d;--fg:#e6edf3;--muted:#8b949e;--ok:#3fb950;--warn:#d29922;--bad:#f85149;--accent:#58a6ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,"Segoe UI","Myanmar Text",sans-serif;padding:24px 16px}
main{max-width:900px;margin:0 auto;display:grid;gap:18px}h1{margin:0;font-size:22px}h2{margin:0 0 8px;font-size:17px}
section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:16px}
.muted{color:var(--muted)}.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}a{color:var(--accent)}
.body{white-space:pre-wrap;overflow-wrap:anywhere}ul{margin:0;padding-left:18px}li{margin:4px 0}nav{display:flex;gap:14px;flex-wrap:wrap}`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main><nav><a href="/">Office</a><a href="/posts">Posting Desk</a><a href="/scripts">Scripts</a><a href="/studio">Studio</a><a href="/health">Health</a></nav>${body}</main></body></html>`;
}

type RequestState = { id: string; topic: string; test: boolean; state: string; tone: string; spent: string; detail: string; hasPackage: boolean };

export function requestStates(paths: ScriptPaths): RequestState[] {
  const records: ScriptLogRecord[] = readScriptLog(paths.log);
  const files = existsSync(paths.requests) ? readdirSync(paths.requests).filter((name) => name.endsWith(".json")).sort() : [];
  return files.map((name) => {
    try {
      const request = validateScriptRequest(JSON.parse(readFileSync(join(paths.requests, name), "utf8")));
      const mine = records.filter((record) => record.requestId === request.requestId && (!("mode" in record) || record.mode === "live"));
      let spent = 0n;
      for (const record of mine) if (record.recordType === "script_role" || record.recordType === "script_charge") spent += BigInt(record.costMicros);
      const done = mine.some((record) => record.recordType === "script_done");
      const lastStop = [...mine].reverse().find((record) => record.recordType === "script_stopped");
      const hasPackage = existsSync(join(paths.output, `${request.requestId}.md`));
      const state = done ? "Written" : lastStop !== undefined ? "Stopped" : "Waiting to run";
      const tone = done ? "ok" : lastStop !== undefined ? "bad" : "warn";
      const detail = done ? "" : lastStop !== undefined && lastStop.recordType === "script_stopped" ? lastStop.reason : `ceiling ${request.maxUsd} USD`;
      return { id: request.requestId, topic: request.topic, test: request.test, state, tone, spent: moneyFromMicros(spent), detail, hasPackage };
    } catch {
      return { id: name, topic: "(request file could not be read)", test: false, state: "Broken", tone: "bad", spent: "0.00", detail: "", hasPackage: false };
    }
  });
}

export function renderScriptList(paths: ScriptPaths): string {
  const states = requestStates(paths);
  const items = states.map((item) => {
    const link = item.hasPackage ? `<a href="/scripts/${encodeURIComponent(item.id)}">${escape(item.topic)}</a>` : escape(item.topic);
    return `<li>${link}${item.test ? ' <span class="muted">(test)</span>' : ""}<br><span class="${item.tone}">${escape(item.state)}</span> <span class="muted">· ${escape(item.spent)} USD${item.detail === "" ? "" : ` · ${escape(item.detail)}`}</span></li>`;
  }).join("");
  return page("Scripts", `<header><h1>Scripts</h1><p class="muted">Battle Atlas script packages. Read only. Claude prepares requests; each live run stays inside its owner-approved ceiling.</p></header><section>${items === "" ? '<p class="muted">No script requests yet.</p>' : `<ul>${items}</ul>`}</section>`);
}

const PACKAGE_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;

// One package, shown as text with its headings. Undefined when the id is not a written package.
export function renderScriptPackage(paths: ScriptPaths, id: string): string | undefined {
  if (!PACKAGE_ID.test(id)) return undefined;
  const file = join(paths.output, `${id}.md`);
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  const blocks = text.split(/\n(?=## )/);
  const [head = "", ...sections] = blocks;
  const headLines = head.split("\n").filter((line) => line.trim().length > 0);
  const title = (headLines[0] ?? id).replace(/^#\s*/, "");
  const intro = headLines.slice(1).map((line) => {
    const tone = /^Checks:/.test(line) ? (/(Too long|Too short|not found|Burmese has)/.test(line) ? "warn" : "ok") : "muted";
    return `<p class="${tone}">${escape(line)}</p>`;
  }).join("");
  const body = sections.map((section) => {
    const [heading = "", ...rest] = section.split("\n");
    return `<section><h2>${escape(heading.replace(/^##\s*/, ""))}</h2><div class="body">${escape(rest.join("\n").trim())}</div></section>`;
  }).join("");
  return page(title, `<header><h1>${escape(title)}</h1>${intro}</header>${body}`);
}
