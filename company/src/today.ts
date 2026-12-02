import { latestChannels, overduePosts, postViews, postsForDay, rankedPerformance, type DeskRecord, type PostView } from "./posting-desk.ts";
import { requestStates, type ScriptPaths } from "./script-page.ts";
import { listStoryboards, type StudioPaths } from "./video-studio.ts";

// One read-only summary of the running channels for a day: what goes up today, what is late, what is
// coming, which scripts are ready, and how recent posts did. Shared by the /today page and the office.

export type TodayPost = { channel: string; platform: string; title: string; date: string; state: string; problems: string[] };
export type TodayScript = { id: string; topic: string; state: string; spent: string; detail: string; test: boolean; hasPackage: boolean };
export type TodayResult = { channel: string; platform: string; title: string; views: number; watched: string; verdict: string };

export type TodaySummary = {
  today: string;
  posts: TodayPost[];
  overdue: TodayPost[];
  upcoming: TodayPost[];
  scripts: TodayScript[];
  results: TodayResult[];
  channels: { name: string; active: boolean }[];
  storyboards: TodayStoryboard[];
};

export type TodayStoryboard = { id: string; topic: string; shots: number; seconds: number; map: number; image: number; clip: number; checks: string[] };

const PLATFORM: Record<string, string> = { tiktok: "TikTok", youtube_shorts: "YouTube Shorts", youtube: "YouTube", facebook: "Facebook" };
const STATE: Record<string, string> = { planned: "Planned", ready: "Ready", posted: "Posted", skipped: "Skipped" };

function post(view: PostView): TodayPost {
  return { channel: view.channel.name, platform: PLATFORM[view.post.platform] ?? view.post.platform, title: view.post.title, date: view.post.date, state: STATE[view.state] ?? view.state, problems: view.problems };
}

export function todaySummary(desk: readonly DeskRecord[], scripts: ScriptPaths, today: string, studio?: StudioPaths): TodaySummary {
  return {
    today,
    posts: postsForDay(desk, today).map(post),
    overdue: overduePosts(desk, today).map(post),
    upcoming: postViews(desk).filter((view) => view.channel.active && view.post.date > today).slice(0, 8).map(post),
    scripts: requestStates(scripts).map((item) => ({ id: item.id, topic: item.topic, state: item.state, spent: item.spent, detail: item.detail, test: item.test, hasPackage: item.hasPackage })),
    results: rankedPerformance(desk).slice(0, 6).map((item) => ({
      channel: item.view.channel.name,
      platform: PLATFORM[item.view.post.platform] ?? item.view.post.platform,
      title: item.view.post.title,
      views: item.view.metrics!.views,
      watched: item.watchedShare === undefined ? "-" : `${Math.round(item.watchedShare * 100)}%`,
      verdict: item.verdict,
    })),
    channels: [...latestChannels(desk).values()].map((channel) => ({ name: channel.name, active: channel.active })),
    storyboards: studio === undefined ? [] : listStoryboards(studio).map((board) => ({ id: board.requestId, topic: board.topic, shots: board.shots.length, seconds: board.totalSeconds, map: board.counts.map, image: board.counts.image, clip: board.counts.clip, checks: board.checks })),
  };
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const STYLE = `:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--warn:#f2b84b;--bad:#ff6b6b;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI","Myanmar Text",sans-serif;padding:24px 16px}
main{max-width:900px;margin:0 auto;display:grid;gap:16px}h1{margin:0;font-size:24px}h2{margin:0 0 10px;font-size:16px}
section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px}
ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}li{display:grid;gap:2px}
.muted{color:var(--muted)}.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}a{color:var(--accent)}
.tag{display:inline-block;font-size:12px;border:1px solid var(--line);border-radius:99px;padding:0 8px;margin-right:6px}nav{display:flex;gap:14px;flex-wrap:wrap}`;

function stateTone(state: string): string {
  return state === "Posted" || state === "Written" ? "ok" : state === "Stopped" || state === "Broken" ? "bad" : "warn";
}

function postList(posts: TodayPost[], empty: string, withDate = false): string {
  if (posts.length === 0) return `<p class="muted">${empty}</p>`;
  return `<ul>${posts.map((item) => `<li><span><span class="tag">${escape(item.platform)}</span>${withDate ? `<span class="muted">${escape(item.date)}</span> ` : ""}${escape(item.title)}</span><span class="muted">${escape(item.channel)} · <span class="${stateTone(item.state)}">${escape(item.state)}</span></span>${item.problems.map((problem) => `<span class="bad">! ${escape(problem)}</span>`).join("")}</li>`).join("")}</ul>`;
}

export function renderTodayPage(summary: TodaySummary, reviews?: { waiting: number; overdue: number; nextDue: string }, followUp?: { numbersDue: number; inboxWaiting: number }): string {
  const scripts = summary.scripts.length === 0 ? '<p class="muted">No scripts yet.</p>' : `<ul>${summary.scripts.map((item) => `<li><span>${item.hasPackage ? `<a href="/scripts/${encodeURIComponent(item.id)}">${escape(item.topic)}</a>` : escape(item.topic)}${item.test ? ' <span class="muted">(test)</span>' : ""}</span><span class="muted"><span class="${stateTone(item.state)}">${escape(item.state)}</span> · ${escape(item.spent)} USD${item.detail === "" ? "" : ` · ${escape(item.detail)}`}</span></li>`).join("")}</ul>`;
  const results = summary.results.length === 0 ? '<p class="muted">No numbers yet.</p>' : `<ul>${summary.results.map((item) => `<li><span><span class="tag">${escape(item.platform)}</span>${escape(item.title)}</span><span class="muted">${item.views} views · watched ${escape(item.watched)}</span><span>${escape(item.verdict)}</span></li>`).join("")}</ul>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Today</title><style>${STYLE}</style></head><body><main>
<nav><a href="/">Office</a><a href="/today">Today</a><a href="/posts">Posting Desk</a><a href="/review">Review</a><a href="/analytics">Analytics</a><a href="/money">Money</a><a href="/policy">Policy</a><a href="/calendar">Calendar</a><a href="/report">Report</a><a href="/scripts">Scripts</a><a href="/studio">Studio</a><a href="/budget">Budget</a><a href="/health">Health</a></nav>
<header><h1>Today</h1><p class="muted">${escape(summary.today)} · ${summary.channels.filter((channel) => channel.active).map((channel) => escape(channel.name)).join(", ") || "no running channels"}</p></header>
${reviews === undefined || reviews.waiting === 0 ? "" : `<section><h2>Videos waiting for your review: ${reviews.waiting}</h2><p>${reviews.overdue > 0 ? `<span class="bad">${reviews.overdue} past the review time.</span> ` : ""}${reviews.nextDue === "" ? "" : `Next review by ${escape(reviews.nextDue.replace("T", " "))}. `}<a href="/review">Open Review</a></p></section>`}
${followUp === undefined || (followUp.numbersDue === 0 && followUp.inboxWaiting === 0) ? "" : `<section><h2>After posting</h2><p>${followUp.numbersDue > 0 ? `<a href="/analytics">${followUp.numbersDue} video(s) need their 24-hour numbers</a>. ` : ""}${followUp.inboxWaiting > 0 ? `<a href="/inbox">${followUp.inboxWaiting} comment(s) waiting for a reply</a>.` : ""}</p></section>`}
<section><h2>Post today</h2>${postList(summary.posts, "Nothing to post today.")}</section>
${summary.overdue.length === 0 ? "" : `<section><h2>Not recorded yet</h2><p class="muted">Tell Claude whether these went up.</p>${postList(summary.overdue, "", true)}</section>`}
<section><h2>Scripts</h2>${scripts}</section>
<section><h2>Coming up</h2>${postList(summary.upcoming, "Nothing planned.", true)}</section>
<section><h2>How posts did</h2>${results}</section>
</main></body></html>`;
}
