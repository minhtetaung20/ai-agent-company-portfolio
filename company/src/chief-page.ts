import { readChief, chiefCapUsd, chiefSpentToday, FLOOR_PEOPLE, type ChiefRecord } from "./chief.ts";
import { moneyFromMicros } from "./text-run.ts";

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const STYLE = `:root{--bg:#0b1020;--panel:#121a2e;--line:#26304a;--fg:#eef2fb;--muted:#93a0bd;--ok:#46d19a;--bad:#ff6b6b;--accent:#7aa7ff;--me:#2b4f9a;color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,"Segoe UI","Myanmar Text",sans-serif;padding:20px 16px 140px}
main{max-width:820px;margin:0 auto;display:grid;gap:14px}h1{margin:0;font-size:22px}a{color:var(--accent)}nav{display:flex;gap:14px;flex-wrap:wrap}
.muted{color:var(--muted)}.ok{color:var(--ok)}.bad{color:var(--bad)}
.turn{display:grid;gap:8px}.me{justify-self:end;max-width:80%;background:var(--me);border-radius:14px 14px 4px 14px;padding:10px 14px;white-space:pre-wrap;overflow-wrap:anywhere}
.chief{max-width:88%;background:var(--panel);border:1px solid var(--line);border-radius:14px 14px 14px 4px;padding:10px 14px;display:grid;gap:6px}
.chief b{font-size:13px;color:#e8c27a}.reply{white-space:pre-wrap;overflow-wrap:anywhere}
.trace{display:grid;gap:4px;border-left:2px solid var(--line);padding-left:10px;font-size:13px}
form{position:fixed;left:0;right:0;bottom:0;background:rgba(11,16,32,.96);border-top:1px solid var(--line);padding:12px max(16px,env(safe-area-inset-left)) 16px}
form div{max-width:820px;margin:0 auto;display:flex;gap:8px}textarea{flex:1;min-width:0;min-height:52px;max-height:160px;resize:vertical;background:var(--panel);color:var(--fg);border:1px solid var(--line);border-radius:12px;padding:10px;font:inherit}
button{background:#e8c27a;color:#1a1408;border:0;border-radius:12px;padding:0 18px;font-weight:700;font:inherit;cursor:pointer}`;

function turnHtml(owner: ChiefRecord & { type: "owner" }, related: ChiefRecord[]): string {
  const parts: string[] = [`<div class="me">${escape(owner.text)}</div>`];
  const chief = related.find((r) => r.type === "chief");
  const trace: string[] = [];
  for (const r of related) {
    if (r.type === "manager") trace.push(`<span>→ <b>${escape(FLOOR_PEOPLE[r.floor].manager)}</b>: ${escape(r.text)}</span>`);
    if (r.type === "action") trace.push(`<span class="${r.ok ? "ok" : "bad"}">${r.ok ? "✓" : "✗"} ${escape(r.staff)} (${escape(FLOOR_PEOPLE[r.floor].name)}): ${escape(r.result)}</span>`);
    if (r.type === "stopped") trace.push(`<span class="bad">Stopped: ${escape(r.reason)}</span>`);
  }
  const cost = related.filter((r) => r.type === "cost").reduce((sum, r) => sum + (r.type === "cost" ? r.micros : 0), 0);
  if (chief !== undefined && chief.type === "chief") {
    parts.push(`<div class="chief"><b>Chief</b><div class="reply">${escape(chief.text)}</div>${trace.length > 0 ? `<div class="trace">${trace.join("")}</div>` : ""}${cost > 0 ? `<span class="muted" style="font-size:12px">${moneyFromMicros(BigInt(cost))} USD</span>` : ""}</div>`);
  } else if (trace.length > 0) {
    parts.push(`<div class="chief"><b>Chief</b><div class="trace">${trace.join("")}</div></div>`);
  }
  return `<div class="turn">${parts.join("")}</div>`;
}

export function renderChiefPage(eventLog: string, today: string, csrfToken: string, live: boolean): string {
  const records = readChief(eventLog);
  const turns: string[] = [];
  for (const r of records) {
    if (r.type !== "owner") continue;
    turns.push(turnHtml(r, records.filter((x) => x.type !== "owner" && x.replyTo === r.id)));
  }
  const spent = moneyFromMicros(BigInt(chiefSpentToday(eventLog, today)));
  const cap = chiefCapUsd(eventLog);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="/app-icon.png"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Chief</title><style>${STYLE}</style></head><body><main>
<nav><a href="/">Office</a><a href="/today">Today</a><a href="/money">Money</a><a href="/health">Health</a></nav>
<header><h1>Chief</h1><p class="muted">Tell the Chief what you want. The Chief hands work to the floor managers, and their staff do it. ${live ? "Live" : "Mock mode (no Claude calls)"} · today ${spent} of ${cap} USD.</p></header>
${turns.length === 0 ? '<p class="muted">No messages yet. Try: "ဒီနေ့ Battle Atlas Clip A ကို TikTok မှာ တင်ပြီးပြီ" or "ဒီလ ဝင်ငွေ ဘယ်လောက်လဲ".</p>' : turns.slice(-30).join("")}
</main>
<form method="post" action="/chief"><div><input type="hidden" name="csrfToken" value="${escape(csrfToken)}"><textarea name="message" maxlength="2000" required placeholder="Chief ကို ပြောပါ…"></textarea><button type="submit">Send</button></div></form>
</body></html>`;
}
