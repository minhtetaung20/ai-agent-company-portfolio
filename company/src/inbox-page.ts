// The Inbox page (/inbox): paste comments, check the polite reply drafts, approve, edit or skip.

import { inboxItems, type InboxItem } from "./inbox.ts";
import { PLATFORMS } from "./review.ts";

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const KIND_LABEL: Record<string, string> = { praise: "praise", question: "question", correction: "correction", other: "comment", spam: "spam: no reply", hostile: "hostile: no reply", sensitive: "sensitive: owner decides" };

function card(i: InboxItem, token: string): string {
  const flagged = i.kind === "spam" || i.kind === "hostile" || i.kind === "sensitive";
  return `<section><p><b>${escape(i.author)}</b> <span class="muted">· ${escape(PLATFORMS[i.platform as keyof typeof PLATFORMS] ?? i.platform)} · ${escape(i.video)} · <span class="${flagged ? "bad" : "muted"}">${escape(KIND_LABEL[i.kind] ?? i.kind)}</span></span></p>
<blockquote>${escape(i.text)}</blockquote>
<form method="post" action="/inbox/${encodeURIComponent(i.id)}"><input type="hidden" name="csrfToken" value="${escape(token)}">
<textarea name="reply" rows="2" maxlength="500" placeholder="${flagged ? "No draft: write a reply only if you want to" : ""}">${escape(i.draft)}</textarea>
<div class="row"><button class="ok" name="action" value="approve" type="submit">✓ Approve reply</button><button class="skip" name="action" value="skip" type="submit">Skip</button><span class="muted">${i.draftBy === "claude" ? "draft by Claude" : i.draftBy === "rules" ? "draft by rules" : ""}</span></div></form></section>`;
}

export function renderInboxPage(dataDir: string, token: string, message = ""): string {
  const items = inboxItems(dataDir);
  const waiting = items.filter((i) => i.status === "new");
  const approved = items.filter((i) => i.status === "approved").reverse().slice(0, 30);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Inbox</title><style>
:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--bad:#ff8a8a;--accent:#7aa7ff;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI","Myanmar Text",sans-serif;padding:24px 16px}
main{max-width:860px;margin:0 auto;display:grid;gap:14px}h1{margin:0;font-size:24px}h2{margin:0 0 8px;font-size:17px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
section{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px}.muted{color:var(--muted)}.bad{color:var(--bad)}
blockquote{margin:6px 0 10px;padding:8px 12px;border-left:3px solid var(--line);background:#0f1628;border-radius:6px}
form{display:grid;gap:8px}.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
textarea,input,select{font:15px system-ui,"Myanmar Text",sans-serif;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:#0f1628;color:var(--fg);width:100%;box-sizing:border-box}
button{font:600 14px system-ui;padding:8px 14px;border-radius:9px;border:0;cursor:pointer;color:#fff}.ok{background:#1f9d6b}.skip{background:#4a5675}.add{background:#3f7fd8}
li{margin-bottom:6px}
</style></head><body><main>
<nav><a href="/">Office</a><a href="/today">Today</a><a href="/review">Review</a><a href="/analytics">Analytics</a><a href="/inbox">Inbox</a></nav>
<header><h1>Inbox</h1><p class="muted">Comments and messages with polite reply drafts. Nothing is sent without your approval. Spam, insults and sensitive topics get no draft.</p></header>
${message ? `<section>${escape(message)}</section>` : ""}
<section><h2>Add comments</h2><form method="post" action="/inbox/new"><input type="hidden" name="csrfToken" value="${escape(token)}">
<div class="row"><select name="platform">${Object.entries(PLATFORMS).map(([k, l]) => `<option value="${k}">${escape(l)}</option>`).join("")}</select><input name="video" placeholder="Video (for example ba-test-001)"></div>
<textarea name="comments" rows="4" placeholder="One comment per line, as  name: comment"></textarea><button class="add" type="submit">Add and draft replies</button></form></section>
<section><h2>Waiting: ${waiting.length}</h2>${waiting.length === 0 ? '<p class="muted">No comments waiting.</p>' : ""}</section>
${waiting.map((i) => card(i, token)).join("")}
<section><h2>Approved replies</h2><p class="muted">TikTok: copy each reply and paste it under the comment in the app. YouTube and Facebook replies are sent automatically once those accounts are connected.</p>${approved.length === 0 ? '<p class="muted">None yet.</p>' : `<ul>${approved.map((i) => `<li><b>${escape(i.author)}</b>: ${escape(i.text)}<br>↳ ${escape(i.final ?? "")} <span class="muted">(${escape(i.platform)})</span></li>`).join("")}</ul>`}</section>
</main></body></html>`;
}
