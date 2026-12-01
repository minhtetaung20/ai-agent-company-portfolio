// Content calendar: one row per video with the step it has reached
// (idea → script → storyboard → maps → voice → draft → review → approved / rejected).

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { readScriptLog } from "./script-desk.ts";
import { reviewViews, type ReviewView } from "./review.ts";

export const STEPS = ["idea", "script", "storyboard", "maps", "voice", "draft", "review", "approved"] as const;
export type Step = (typeof STEPS)[number] | "rejected";

export type CalendarRow = { id: string; topic: string; step: Step; done: Record<string, boolean>; review?: ReviewView; postAt?: string; note: string };

export function calendarRows(dataDir: string, now = new Date()): CalendarRow[] {
  const content = join(dataDir, "..", "..", "content", "battle-atlas");
  const requestsDir = join(dataDir, "script-requests");
  const ids = new Set<string>();
  const topics = new Map<string, string>();
  if (existsSync(requestsDir)) {
    for (const n of readdirSync(requestsDir).filter((f) => f.endsWith(".json"))) {
      const id = n.slice(0, -5);
      ids.add(id);
      try {
        topics.set(id, String((JSON.parse(readFileSync(join(requestsDir, n), "utf8")) as { topic?: unknown }).topic ?? id));
      } catch {
        topics.set(id, id);
      }
    }
  }
  const studio = join(content, "studio");
  if (existsSync(studio)) for (const n of readdirSync(studio).filter((f) => f.endsWith(".json"))) ids.add(n.slice(0, -5));
  const scripts = readScriptLog(join(dataDir, "scripts.jsonl"));
  const reviews = reviewViews(dataDir, now);
  const rows: CalendarRow[] = [];
  for (const id of [...ids].sort()) {
    const done = {
      script: scripts.some((r) => r.recordType === "script_done" && r.requestId === id),
      storyboard: existsSync(join(studio, `${id}.json`)),
      maps: existsSync(join(content, "maps", `${id}.json`)),
      voice: existsSync(join(content, "voice", id, "timeline.json")),
      draft: existsSync(join(content, "drafts", `${id}.mp4`)),
    };
    const mine = reviews.filter((r) => r.requestId === id);
    const last = mine[mine.length - 1];
    let step: Step = "idea";
    for (const s of ["script", "storyboard", "maps", "voice", "draft"] as const) if (done[s]) step = s;
    let note = "";
    if (last) {
      step = last.status === "waiting" ? "review" : last.status === "approved" ? "approved" : "rejected";
      note = last.status === "rejected" ? `Rejected: ${last.decision?.reason ?? ""}` : last.status === "waiting" ? `Review by ${last.dueAt.replace("T", " ")}` : "Ready to post";
    }
    rows.push({ id, topic: topics.get(id) ?? id, step, done, ...(last ? { review: last, postAt: last.publishAt } : {}), note });
  }
  return rows;
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function renderCalendarPage(rows: CalendarRow[]): string {
  const cell = (on: boolean) => (on ? '<td class="ok">✓</td>' : '<td class="muted">·</td>');
  const body = rows.map((r) => `<tr><td><b>${escape(r.id)}</b><br><span class="muted">${escape(r.topic)}</span></td>${cell(r.done.script ?? false)}${cell(r.done.storyboard ?? false)}${cell(r.done.maps ?? false)}${cell(r.done.voice ?? false)}${cell(r.done.draft ?? false)}<td class="${r.step === "approved" ? "ok" : r.step === "rejected" ? "bad" : r.step === "review" ? "warn" : ""}">${escape(r.step)}</td><td>${escape(r.postAt?.replace("T", " ") ?? "")}</td><td>${escape(r.note)}</td></tr>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Calendar</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--bad:#ff8a8a;--warn:#f2b84b;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,"Segoe UI","Myanmar Text",sans-serif;padding:24px 16px}main{max-width:1100px;margin:0 auto;display:grid;gap:16px}
a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px;overflow-x:auto}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:6px;border-top:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:500;border:0}.muted{color:var(--muted)}.ok{color:var(--ok)}.bad{color:var(--bad)}.warn{color:var(--warn)}h1{margin:0;font-size:24px}
</style></head><body><main><nav><a href="/">Office</a><a href="/today">Today</a><a href="/calendar">Calendar</a><a href="/review">Review</a><a href="/report">Report</a><a href="/assets">Assets</a></nav>
<header><h1>Content calendar</h1><p class="muted">Where every video is: idea → script → storyboard → maps → voice → draft → review → approved.</p></header>
<section>${rows.length === 0 ? '<p class="muted">No videos yet.</p>' : `<table><thead><tr><th>Video</th><th>Script</th><th>Story</th><th>Maps</th><th>Voice</th><th>Draft</th><th>Step</th><th>Post at</th><th>Note</th></tr></thead><tbody>${body}</tbody></table>`}</section></main></body></html>`;
}
