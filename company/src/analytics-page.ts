// The Analytics page (/analytics): numbers to enter for posted videos, and the detailed analyses.

import { allAnalyses, analyticsDue, metricsFor, type Analysis } from "./analytics.ts";
import { PLATFORMS } from "./review.ts";

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const STYLE = `:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--bad:#ff8a8a;--warn:#f2b84b;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI","Myanmar Text",sans-serif;padding:24px 16px}
main{max-width:1000px;margin:0 auto;display:grid;gap:16px}h1{margin:0;font-size:24px}h2{margin:0 0 10px;font-size:17px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px;overflow-x:auto}.muted{color:var(--muted)}.good{color:var(--ok)}.bad{color:var(--bad)}.note{color:var(--fg)}
form{display:grid;gap:10px}.row{display:flex;gap:10px;flex-wrap:wrap}.row label{flex:1 1 130px;display:grid;gap:4px}
input,textarea{font:15px system-ui;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:#0f1628;color:var(--fg);box-sizing:border-box;width:100%}
button{font:600 15px system-ui;padding:10px 16px;border-radius:9px;border:0;background:#3f7fd8;color:#fff;cursor:pointer;justify-self:start}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:6px;border-top:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:500;border:0}ul{margin:0;padding-left:18px}
.bar{height:8px;border-radius:99px;background:#26304a;min-width:60px}.bar i{display:block;height:100%;border-radius:99px;background:var(--bad)}`;

function numbersForm(item: { id: string; requestId: string; platform: string; publishAt: string }, token: string): string {
  const f = (name: string, label: string) => `<label>${label}<input name="${name}" inputmode="decimal"></label>`;
  return `<section><h2>${escape(PLATFORMS[item.platform as keyof typeof PLATFORMS] ?? item.platform)} · ${escape(item.requestId)}</h2><p class="muted">Posted ${escape(item.publishAt.replace("T", " "))} (Japan). Copy the numbers from the app's analytics after 24 hours.</p>
<form method="post" action="/analytics/${encodeURIComponent(item.id)}"><input type="hidden" name="csrfToken" value="${escape(token)}">
<div class="row">${f("views", "Views *")}${f("likes", "Likes")}${f("comments", "Comments")}${f("shares", "Shares")}${f("saves", "Saves")}${f("followersGained", "New followers")}</div>
<div class="row">${f("avgWatchSeconds", "Average watch (s)")}${f("completionRate", "Watched full video (%)")}</div>
<label>Retention points (second:percent, e.g. 0:100, 3:72, 10:55, 30:41, 60:30)<textarea name="retention" rows="2"></textarea></label>
<label>Or paste the YouTube Studio retention export (CSV)<textarea name="retentionCsv" rows="2"></textarea></label>
<label>Countries (% of views, e.g. US 38, JP 12, MM 20)<input name="countries"></label>
<button type="submit">Save and analyse</button></form></section>`;
}

function analysisBlock(a: Analysis): string {
  const drops = a.shotDrops.length === 0 ? "" : `<table><thead><tr><th>Shot</th><th>Type</th><th>Time</th><th>Viewers lost</th><th></th></tr></thead><tbody>${a.shotDrops.map((d) => `<tr><td>${d.shot}</td><td>${escape(d.type)}</td><td>${Math.round(d.from)}-${Math.round(d.to)} s</td><td>${d.lostPct}%</td><td><div class="bar"><i style="width:${Math.min(100, d.lostPct * 4)}%"></i></div></td></tr>`).join("")}</tbody></table>`;
  return `<section><h2>${escape(PLATFORMS[a.platform as keyof typeof PLATFORMS] ?? a.platform)} · ${escape(a.requestId)} <span class="muted">(${escape(a.time.slice(0, 16).replace("T", " "))} UTC)</span></h2>
<ul>${a.findings.map((f) => `<li class="${f.tone}">${escape(f.text)}</li>`).join("")}</ul>
<h2 style="margin-top:12px">Plan for the next videos</h2><ul>${a.plan.map((p) => `<li>${escape(p)}</li>`).join("")}</ul>${drops}</section>`;
}

export function renderAnalyticsPage(dataDir: string, token: string, message = "", now = new Date()): string {
  const due = analyticsDue(dataDir, now);
  const analyses = allAnalyses(dataDir).reverse();
  const latest = new Map<string, Analysis>();
  for (const a of analyses) if (!latest.has(a.reviewId)) latest.set(a.reviewId, a);
  const waiting = due.needNumbers.filter((n) => metricsFor(dataDir, n.id) === undefined);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Analytics</title><style>${STYLE}</style></head><body><main>
<nav><a href="/">Office</a><a href="/today">Today</a><a href="/review">Review</a><a href="/analytics">Analytics</a><a href="/inbox">Inbox</a><a href="/calendar">Calendar</a><a href="/report">Report</a></nav>
<header><h1>Analytics</h1><p class="muted">24 hours after a video is posted, its numbers are analysed shot by shot. Weak points become lessons for the agents and a plan for the next videos.</p></header>
${message ? `<section class="good">${escape(message)}</section>` : ""}
<section><h2>Numbers to enter: ${waiting.length}</h2>${waiting.length === 0 ? '<p class="muted">Nothing due. Videos appear here 24 hours after their posting time.</p>' : ""}</section>
${waiting.map((w) => numbersForm(w, token)).join("")}
${[...latest.values()].map(analysisBlock).join("") || '<section><p class="muted">No analyses yet.</p></section>'}
</main></body></html>`;
}
