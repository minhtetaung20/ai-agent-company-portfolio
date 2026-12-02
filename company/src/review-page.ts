// Pages for owner review (/review) and the company's lessons (/lessons).

import { existsSync, readdirSync } from "node:fs";

import { LESSON_AREAS, readLessons, type Lesson } from "./lessons.ts";
import { PLATFORMS, draftsDir, jstToMs, reviewViews, type ReviewView } from "./review.ts";

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const AREA_LABELS: Record<string, string> = {
  script: "Script / story",
  facts: "Facts",
  visuals: "Pictures / maps",
  subtitles: "Subtitles",
  caption: "Caption / title",
  length: "Length",
  voice: "Voice / sound",
  other: "Other",
};

const STYLE = `:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--bad:#ff8a8a;--warn:#f2b84b;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI","Myanmar Text",sans-serif;padding:24px 16px}
main{max-width:980px;margin:0 auto;display:grid;gap:16px}h1{margin:0;font-size:24px}h2{margin:0 0 10px;font-size:17px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
section,article{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px}
article{display:grid;grid-template-columns:minmax(0,300px) minmax(0,1fr);gap:16px}@media (max-width:700px){article{grid-template-columns:1fr}}
video{width:100%;max-height:70vh;aspect-ratio:9/16;background:#000;border-radius:10px}
.muted{color:var(--muted)}.ok{color:var(--ok)}.bad{color:var(--bad)}.warn{color:var(--warn)}
pre{white-space:pre-wrap;background:#0f1628;border:1px solid var(--line);border-radius:8px;padding:10px;margin:0;font:14px/1.5 system-ui,"Myanmar Text",sans-serif}
textarea,input,select{font:15px system-ui,"Myanmar Text",sans-serif;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:#0f1628;color:var(--fg);width:100%;box-sizing:border-box}
.row{display:flex;gap:10px;flex-wrap:wrap}.row>*{flex:1 1 160px}
button{font:600 15px system-ui;padding:10px 16px;border-radius:9px;border:0;cursor:pointer;color:#fff}.approve{background:#1f9d6b}.reject{background:#c2453d}.send{background:#3f7fd8}
.areas{display:flex;flex-wrap:wrap;gap:8px 14px}.areas label{display:flex;gap:6px;align-items:center;width:auto}.areas input{width:auto}
ul{margin:0;padding-left:18px}.tag{display:inline-block;border-radius:99px;padding:0 9px;font-size:13px;background:#26304a}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:6px;border-top:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:500;border:0}`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main><nav><a href="/">Office</a><a href="/today">Today</a><a href="/review">Review</a><a href="/calendar">Calendar</a><a href="/report">Report</a><a href="/lessons">Lessons</a><a href="/assets">Assets</a><a href="/studio">Studio</a><a href="/budget">Budget</a><a href="/health">Health</a></nav>${body}</main></body></html>`;
}

function waitingCard(v: ReviewView, token: string): string {
  const checks = v.checks.length === 0 ? "" : `<ul>${v.checks.map((c) => `<li>${escape(c)}</li>`).join("")}</ul>`;
  const areas = LESSON_AREAS.map((a) => `<label><input type="checkbox" name="areas" value="${a}"> ${escape(AREA_LABELS[a] ?? a)}</label>`).join("");
  return `<article><video controls preload="metadata" src="/review/${encodeURIComponent(v.id)}/video"></video><div style="display:grid;gap:10px;min-width:0">
<h2>${escape(PLATFORMS[v.platform])} · <span class="muted">${escape(v.requestId)}</span></h2>
<p>Post at <b>${escape(v.publishAt.replace("T", " "))}</b> (Japan) · review by <b class="${v.late ? "bad" : "warn"}">${escape(v.dueAt.replace("T", " "))}</b>${v.late ? ' <span class="bad">(sent late: after 18:00 the day before posting)</span>' : ""}</p>
<div><b>Caption</b><pre>${escape(v.caption || "(no caption)")}</pre></div>${checks}
<form method="post" action="/review/${encodeURIComponent(v.id)}" style="display:grid;gap:10px"><input type="hidden" name="csrfToken" value="${escape(token)}">
<button class="approve" name="decision" value="approve" type="submit">✓ Approve</button>
<details><summary>✗ Reject and say what to fix</summary><div style="display:grid;gap:10px;margin-top:10px">
<textarea name="reason" rows="3" maxlength="600" placeholder="What is wrong? (Burmese or English)"></textarea>
<div class="areas">${areas}</div>
<button class="reject" name="decision" value="reject" type="submit">Reject</button></div></details></form></div></article>`;
}

function decidedRow(v: ReviewView, token: string, now: Date): string {
  const d = v.decision;
  const base = `/package/${encodeURIComponent(v.id)}`;
  const files = v.status === "approved"
    ? `<br><a href="${base}/FINAL.mp4">video</a> · <a href="${base}/caption.txt">caption</a>${v.platform.startsWith("youtube") ? ` · <a href="${base}/title.txt">title</a> · <a href="${base}/description.txt">description</a>` : ""} · <a href="${base}/info.txt">info</a> · <a href="${base}/post-steps-my.txt">တင်နည်း</a>`
    : "";
  // Undo until the posting time (D-073)
  const undo = jstToMs(v.publishAt) > now.getTime()
    ? `<form method="post" action="/review/${encodeURIComponent(v.id)}" style="margin-top:6px"><input type="hidden" name="csrfToken" value="${escape(token)}"><button name="decision" value="undo" type="submit">↩ Undo</button></form>`
    : "";
  return `<tr><td>${escape(v.publishAt.replace("T", " "))}</td><td>${escape(PLATFORMS[v.platform])}</td><td>${escape(v.requestId)}</td><td class="${v.status === "approved" ? "ok" : "bad"}">${v.status === "approved" ? "Approved" : "Rejected"}${files}${undo}</td><td>${escape(d?.reason ?? "")}</td></tr>`;
}

export function renderReviewPage(dataDir: string, token: string, message = "", now = new Date()): string {
  const views = reviewViews(dataDir, now);
  const waiting = views.filter((v) => v.status === "waiting");
  const decided = views.filter((v) => v.status !== "waiting").reverse().slice(0, 20);
  const dir = draftsDir(dataDir);
  const drafts = existsSync(dir) ? readdirSync(dir).filter((n) => /^[a-z0-9][a-z0-9-]{0,59}\.mp4$/.test(n)).map((n) => n.slice(0, -4)).sort() : [];
  // a Burmese draft is <id>.my.mp4 and is used for Facebook
  const tomorrow = new Date(now.getTime() + (9 + 48) * 3600 * 1000).toISOString().slice(0, 10);
  const send = drafts.length === 0
    ? '<p class="muted">No draft videos yet. Make one from a storyboard (Draft cut) first.</p>'
    : `<form method="post" action="/review/new" style="display:grid;gap:10px"><input type="hidden" name="csrfToken" value="${escape(token)}">
<div class="row"><label>Video<select name="requestId">${drafts.map((d) => `<option>${escape(d)}</option>`).join("")}</select></label>
<label>Platform<select name="platform">${Object.entries(PLATFORMS).map(([k, l]) => `<option value="${k}">${escape(l)}</option>`).join("")}</select></label>
<label>Post at (Japan time)<input type="datetime-local" name="publishAt" value="${tomorrow}T21:30" required></label></div>
<label>Caption<textarea name="caption" rows="3" maxlength="2200"></textarea></label>
<button class="send" type="submit">Send to review</button></form><p class="muted">Each video reaches you by 18:00 the day before posting and is reviewed by 22:00 that evening (Japan time); the page marks a video sent late.</p>`;
  return page("Review", `<header><h1>Review</h1><p class="muted">Watch each video before it is posted. Approve, or reject with the reason: the reason becomes a lesson for the company and a fix request.</p></header>
${message ? `<section class="ok">${escape(message)}</section>` : ""}
<section><h2>Waiting for you: ${waiting.length}</h2>${waiting.length === 0 ? '<p class="muted">Nothing to review.</p>' : ""}</section>
${waiting.map((v) => waitingCard(v, token)).join("")}
<section><h2>Send a draft to review</h2>${send}</section>
<section><h2>Decided</h2>${decided.length === 0 ? '<p class="muted">Nothing yet.</p>' : `<table><thead><tr><th>Post at</th><th>Platform</th><th>Video</th><th>Decision</th><th>Reason</th></tr></thead><tbody>${decided.map((v) => decidedRow(v, token, now)).join("")}</tbody></table>`}</section>`);
}

function lessonRow(l: Lesson, token: string): string {
  return `<tr><td>${escape(AREA_LABELS[l.area] ?? l.area)}</td><td>${escape(l.text)}<br><span class="muted">${l.source === "owner" ? "from your review" : "from a failed check"} · ${escape(l.from)} · ${l.seen}×</span></td><td><form method="post" action="/lessons/${encodeURIComponent(l.id)}"><input type="hidden" name="csrfToken" value="${escape(token)}"><input type="hidden" name="active" value="${l.active ? "0" : "1"}"><button class="${l.active ? "reject" : "approve"}" type="submit">${l.active ? "Turn off" : "Turn on"}</button></form></td></tr>`;
}

export function renderLessonsPage(dataDir: string, token: string): string {
  const lessons = readLessons(dataDir).sort((a, b) => Number(b.active) - Number(a.active) || (a.source === b.source ? b.seen - a.seen : a.source === "owner" ? -1 : 1));
  return page("Lessons", `<header><h1>Lessons</h1><p class="muted">What the company has learned from your rejections and from its own failed checks. Active lessons are added to the instructions of the agents they concern, so the same mistake is not made again.</p></header>
<section>${lessons.length === 0 ? '<p class="muted">No lessons yet.</p>' : `<table><thead><tr><th>Area</th><th>Lesson</th><th></th></tr></thead><tbody>${lessons.map((l) => lessonRow(l, token)).join("")}</tbody></table>`}</section>`);
}
