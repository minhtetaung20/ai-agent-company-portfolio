// The control room (D-088): one screen for the whole company, opened from the 3D office.
// Left: every agent with what they are doing right now. Centre: the chosen agent's real work (the newest
// video, the plan's script cards, the analysis, the phone talk, the calendar). Right: credits and limits.
// Bottom: the last 24 hours as tracks. Display only: everything comes from /office-live.json and
// /office-state.json; nothing here changes the company.

const LANES = [
  ["chief", "Chief", "#e8c27a"],
  ["analysis", "Analysis", "#ffc36b"],
  ["plan", "Plan", "#8fb8ff"],
  ["voice", "Voice", "#c49bff"],
  ["video", "Video", "#ff9ec4"],
  ["review", "Review", "#7fe0b5"],
];
const STATE = {
  working: ["Working", "#46d19a"],
  thinking: ["Thinking", "#f5b942"],
  waiting: ["Needs you", "#ff6b6b"],
  idle: ["Idle", "#8794b0"],
};
const VIEW = {
  Chief: "talk", Mia: "reviews", Ledger: "money", Ken: "money", Atlas: "calendar",
  Historian: "scripts", Writer: "scripts", Planner: "scripts", Translator: "scripts",
  Director: "studio", Voice: "studio", Editor: "studio",
  Scheduler: "calendar", Checker: "reviews", Analyst: "analysis", Strategist: "plan",
};

export const CONSOLE_CSS = `
.cr{position:absolute;inset:0;z-index:30;display:grid;grid-template-columns:232px minmax(0,1fr) 264px;grid-template-rows:auto minmax(0,1fr) 190px;gap:10px;padding:12px max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));background:rgba(6,7,11,.9);backdrop-filter:blur(18px);color:#e9edf6;font:13px/1.45 "Segoe UI",system-ui,-apple-system,"Myanmar Text",sans-serif;opacity:0;transform:scale(1.015);transition:opacity .28s,transform .28s}
.cr.on{opacity:1;transform:none}
body.cr-open #capy-status-badge{display:none}
.cr *{box-sizing:border-box}
.cr-head{grid-column:1/-1;display:flex;align-items:center;gap:12px;min-width:0}
.cr-head h2{margin:0;font-size:17px;font-weight:650;letter-spacing:.01em;white-space:nowrap}
.cr-head .role{opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cr-live{display:inline-flex;align-items:center;gap:6px;font-size:11px;letter-spacing:.14em;text-transform:uppercase;padding:3px 9px;border-radius:999px;background:rgba(255,255,255,.07)}
.cr-live i{width:7px;height:7px;border-radius:50%;background:#46d19a;animation:crp 1.6s infinite}
@keyframes crp{50%{opacity:.25}}
.cr-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(255,255,255,.08);white-space:nowrap}
.cr-pill i,.cr-dot{width:8px;height:8px;border-radius:50%;flex:none;display:inline-block}
.cr-sp{flex:1}
.cr-btn{all:unset;cursor:pointer;padding:7px 14px;border-radius:999px;background:rgba(255,255,255,.09);font-size:12px;font-weight:600;white-space:nowrap}
.cr-btn:hover{background:rgba(255,255,255,.18)}
.cr-btn:focus-visible{outline:2px solid #fff;outline-offset:2px}
.cr-panel{background:#0d1017;border:1px solid rgba(255,255,255,.07);border-radius:14px;min-width:0;min-height:0;overflow:hidden;display:flex;flex-direction:column}
.cr-panel>h3{margin:0;padding:10px 14px 8px;font-size:10.5px;letter-spacing:.16em;text-transform:uppercase;opacity:.55;font-weight:600;flex:none}
.cr-scroll{overflow:auto;padding:0 10px 10px;min-height:0;flex:1;scrollbar-width:thin;scrollbar-color:#2a3040 transparent}
.cr-agents{display:grid;gap:4px}
.cr-dept{font-size:10px;letter-spacing:.14em;text-transform:uppercase;opacity:.4;margin:8px 6px 2px}
.cr-agent{all:unset;cursor:pointer;display:grid;grid-template-columns:auto 1fr;gap:1px 9px;align-items:center;padding:7px 9px;border-radius:10px;border:1px solid transparent}
.cr-agent:hover{background:rgba(255,255,255,.05)}
.cr-agent.sel{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.14)}
.cr-agent:focus-visible{outline:2px solid #fff}
.cr-agent b{font-weight:600}
.cr-agent small{grid-column:2;opacity:.62;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11.5px}
.cr-agent.busy .cr-dot{box-shadow:0 0 0 4px rgba(70,209,154,.15);animation:crp 1.2s infinite}
.cr-stage{position:relative}
.cr-stage .cr-scroll{padding:0 14px 14px}
.cr-empty{opacity:.5;padding:30px 0;text-align:center}
.cr-wall{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px}
.cr-tile{all:unset;cursor:pointer;display:flex;flex-direction:column;gap:6px;padding:12px;border-radius:12px;background:#121723;border:1px solid rgba(255,255,255,.06);min-height:112px;position:relative;overflow:hidden}
.cr-tile:hover{border-color:rgba(255,255,255,.25)}
.cr-tile::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--c,#8794b0)}
.cr-tile .top{display:flex;align-items:center;gap:8px}
.cr-tile .who{font-weight:650;font-size:14px}
.cr-tile .role{opacity:.5;font-size:11px}
.cr-tile .txt{opacity:.8;font-size:12.5px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.cr-tile .st{margin-left:auto;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;font-weight:700}
.cr-studio{display:grid;grid-template-columns:minmax(180px,300px) minmax(0,1fr);gap:14px;align-items:start}
.cr-player{background:#000;border-radius:12px;overflow:hidden;aspect-ratio:9/16;max-height:calc(100vh - 380px);min-height:220px;margin:0 auto;width:100%;display:grid;place-items:center;border:1px solid rgba(255,255,255,.08)}
.cr-player video{width:100%;height:100%;object-fit:contain;background:#000}
.cr-steps{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin:4px 0 12px}
.cr-step{padding:8px 8px 7px;border-radius:9px;background:rgba(255,255,255,.05);font-size:11px;letter-spacing:.08em;text-transform:uppercase;font-weight:700;color:#7d8aa6;min-width:0}
.cr-step small{display:block;font-weight:500;letter-spacing:0;text-transform:none;opacity:.85;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cr-step.done{background:rgba(70,209,154,.16);color:#6fe3b3}
.cr-step.now{background:rgba(245,185,66,.18);color:#f5c765;animation:crp 1.4s infinite}
.cr-step.bad{background:rgba(255,107,107,.18);color:#ff8f8f}
.cr-h{font-size:18px;font-weight:650;margin:2px 0 4px;line-height:1.3}
.cr-sub{opacity:.65;margin:0 0 10px}
.cr-thumbs{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:8px;margin-top:12px}
.cr-thumb{all:unset;cursor:pointer;border-radius:9px;overflow:hidden;background:#000;aspect-ratio:9/16;position:relative;border:2px solid transparent}
.cr-thumb.sel{border-color:#ff9ec4}
.cr-thumb video{width:100%;height:100%;object-fit:cover;pointer-events:none}
.cr-thumb span{position:absolute;left:0;right:0;bottom:0;padding:14px 6px 5px;font-size:10px;background:linear-gradient(transparent,rgba(0,0,0,.85));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cr-thumb em{position:absolute;left:5px;top:5px;font-style:normal;font-size:9px;font-weight:800;letter-spacing:.1em;padding:1px 5px;border-radius:4px;background:#f5b942;color:#1a1408}
.cr-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:8px}
.cr-card{padding:10px 11px;border-radius:10px;background:#121723;border:1px solid rgba(255,255,255,.06);display:grid;gap:5px;align-content:start}
.cr-card .n{font-size:10px;opacity:.45;letter-spacing:.1em}
.cr-card .big{font-size:15px;font-weight:700;color:#c6ff3d;line-height:1.5}
.cr-card .line{font-size:12px;opacity:.78;line-height:1.7}
.cr-find{display:grid;gap:8px}
.cr-find>div{padding:10px 12px;border-radius:10px;background:#121723;border-left:3px solid #ffc36b}
.cr-find small{display:block;opacity:.55;margin-top:3px}
.cr-chat{display:grid;gap:8px}
.cr-msg{max-width:82%;padding:8px 12px;border-radius:14px;background:#161c2a;white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.7}
.cr-msg.me{justify-self:end;background:#2b5f8f}
.cr-msg small{display:block;opacity:.5;font-size:10.5px;margin-top:2px}
.cr-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px}
.cr-day{padding:8px;border-radius:10px;background:#121723;min-height:120px;display:grid;gap:5px;align-content:start}
.cr-day.today{outline:1px solid rgba(127,224,181,.6)}
.cr-day b{font-size:12px}
.cr-day small{opacity:.5;font-size:11px}
.cr-chip{font-size:11px;font-weight:650;padding:3px 7px;border-radius:6px;background:#7fe0b5;color:#0b1210;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cr-list{display:grid;gap:6px}
.cr-row{display:flex;gap:10px;align-items:center;padding:9px 11px;border-radius:10px;background:#121723}
.cr-row .g{flex:1;min-width:0}
.cr-row .g b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cr-row .g small{opacity:.6;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cr-row a{color:#9cc0ff}
.cr-meter{padding:10px 12px;border-radius:10px;background:#121723;margin-bottom:8px}
.cr-meter .k{display:flex;justify-content:space-between;gap:8px;font-size:11.5px;opacity:.72}
.cr-meter .v{font-size:19px;font-weight:700;font-variant-numeric:tabular-nums;margin:1px 0 6px}
.cr-meter .v small{font-size:12px;opacity:.5;font-weight:500}
.cr-bar{height:6px;border-radius:3px;background:rgba(255,255,255,.08);overflow:hidden}
.cr-bar i{display:block;height:100%;border-radius:3px;background:var(--c,#7fe0b5);transition:width .5s}
.cr-time{grid-column:1/-1}
.cr-tracks{position:relative;flex:1;min-height:0;margin:0 12px 10px;display:grid;grid-template-rows:16px repeat(6,1fr);gap:3px}
.cr-ticks{position:relative;font-size:10px;opacity:.45;font-variant-numeric:tabular-nums}
.cr-ticks span{position:absolute;transform:translateX(-50%)}
.cr-lane{position:relative;border-radius:5px;background:rgba(255,255,255,.035);margin-left:70px}
.cr-lane::before{content:attr(data-name);position:absolute;left:-70px;top:50%;transform:translateY(-50%);font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--c);font-weight:700}
.cr-clip{position:absolute;top:2px;bottom:2px;min-width:5px;border-radius:4px;background:var(--c);opacity:.92;overflow:hidden;font-size:10px;line-height:1;color:#0b0d12;font-weight:700;padding:0 4px;display:flex;align-items:center;white-space:nowrap}
.cr-clip.bad{background:#ff6b6b}
.cr-now{position:absolute;top:16px;bottom:0;right:0;width:2px;background:#fff;box-shadow:0 0 8px #fff}
.cr-ticks{margin-left:70px}
@media (max-width:980px){
 .cr{grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto minmax(0,1fr) auto 150px;overflow:auto}
 .cr-agentsP{max-height:92px}
 .cr-agentsP .cr-agents{grid-auto-flow:column;grid-auto-columns:max-content}
 .cr-dept{display:none}
 .cr-agent small{display:none}
 .cr-studio{grid-template-columns:minmax(0,1fr)}
 .cr-player{max-height:46vh;width:auto}
 .cr-metersP .cr-scroll{display:grid;grid-auto-flow:column;grid-auto-columns:170px;gap:8px;overflow-x:auto}
 .cr-meter{margin:0}
 .cr-head .role,.cr-head .cr-sp{display:none}
 .cr-head{flex-wrap:wrap;gap:8px}
 .cr-head h2{margin-right:auto}
 .cr-week{grid-template-columns:repeat(4,minmax(0,1fr))}
}
@media (prefers-reduced-motion:reduce){.cr,.cr *{transition:none!important;animation:none!important}}
`;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const jst = (iso) => new Date(Date.parse(iso) + 9 * 3600000).toISOString();
const hm = (iso) => (iso ? jst(iso).slice(11, 16) : "");
const md = (iso) => (iso ? jst(iso).slice(5, 10) : "");

export function createConsole(root, { departments, onClose }) {
  const box = el("div", "cr");
  box.hidden = true;
  const head = el("div", "cr-head");
  const agentsP = el("section", "cr-panel cr-agentsP");
  const stage = el("section", "cr-panel cr-stage");
  const metersP = el("section", "cr-panel cr-metersP");
  const timeP = el("section", "cr-panel cr-time");
  box.append(head, agentsP, stage, metersP, timeP);
  root.append(box);

  let live = null;
  let state = null;
  let selected = null; // agent name or null for the wall
  let videoId = null;
  let sig = "";
  const roleOf = new Map();
  for (const d of departments) for (const a of d.agents) roleOf.set(a.name, { role: a.role, dept: d });

  const info = (name) => (live && live.agents && live.agents[name]) || { state: "idle", text: "" };
  const pill = (name) => {
    const [word, color] = STATE[info(name).state] || STATE.idle;
    const p = el("span", "cr-pill");
    const dot = el("i");
    dot.style.background = color;
    p.append(dot, document.createTextNode(word));
    return p;
  };

  function drawHead() {
    const liveTag = el("span", "cr-live");
    liveTag.append(el("i"), document.createTextNode("Live"));
    const title = el("h2", "", selected || "Control room");
    const role = el("span", "role", selected ? `${roleOf.get(selected)?.role || ""} · ${roleOf.get(selected)?.dept.name || ""} · ${info(selected).text}` : "Every agent, the pipeline, the credits and the last 24 hours");
    const all = el("button", "cr-btn", "All agents");
    all.hidden = selected === null;
    all.addEventListener("click", () => api.open(null));
    const close = el("button", "cr-btn", "Back to the office");
    close.addEventListener("click", () => api.close());
    head.replaceChildren(liveTag, title, ...(selected ? [pill(selected)] : []), role, el("span", "cr-sp"), all, close);
  }

  function drawAgents() {
    const list = el("div", "cr-agents");
    for (const d of departments) {
      list.append(el("div", "cr-dept", d.name));
      for (const a of d.agents) {
        const i = info(a.name);
        const b = el("button", `cr-agent${selected === a.name ? " sel" : ""}${i.state === "working" || i.state === "thinking" ? " busy" : ""}`);
        const dot = el("span", "cr-dot");
        dot.style.background = (STATE[i.state] || STATE.idle)[1];
        b.append(dot, el("b", "", a.name), el("small", "", i.text || a.role));
        b.addEventListener("click", () => api.open(a.name));
        list.append(b);
      }
    }
    const scroll = el("div", "cr-scroll");
    scroll.append(list);
    agentsP.replaceChildren(el("h3", "", "Agents"), scroll);
    const sel = list.querySelector(".sel");
    if (sel) sel.scrollIntoView({ block: "nearest" });
  }

  const meter = (label, value, max, unit, color, note) => {
    const m = el("div", "cr-meter");
    const k = el("div", "k");
    k.append(el("span", "", label), el("span", "", note || ""));
    const v = el("div", "v", String(value));
    v.append(el("small", "", ` / ${max}${unit ? ` ${unit}` : ""}`));
    const bar = el("div", "cr-bar");
    const fill = el("i");
    const num = (x) => Number(String(x).replace(/[^0-9.]/g, "")) || 0;
    fill.style.width = `${Math.max(0, Math.min(100, (num(value) / Math.max(0.0001, num(max))) * 100))}%`;
    fill.style.setProperty("--c", color);
    bar.append(fill);
    m.append(k, v, bar);
    return m;
  };

  function drawMeters() {
    const scroll = el("div", "cr-scroll");
    const c = (live && live.credits) || {};
    const p = (live && live.plan) || {};
    const fmt = (n) => Number(n || 0).toLocaleString("en-US");
    scroll.append(
      meter("ElevenLabs · AI Atlas this month", fmt(c.elevenMonth), fmt(c.elevenShare), "chars", "#c49bff"),
      meter("ElevenLabs · today", fmt(c.elevenDay), fmt(c.elevenDaily), "chars", "#c49bff"),
      meter("Chief · Claude today", `$${Number(c.chiefSpent || 0).toFixed(2)}`, `$${Number(c.chiefCap || 0).toFixed(2)}`, "", "#e8c27a"),
      meter("AI Atlas this week", p.week ?? 0, p.perWeek ?? 0, "videos", "#7fe0b5", (p.days || []).join(" ")),
      meter("Battle Atlas this month", p.battle ? p.battle.done : 0, p.battle ? p.battle.longVideos : 0, "long", "#8fb8ff", p.battle && p.battle.due && p.battle.due[0] ? `next ${p.battle.due[0].slice(5)}` : ""),
    );
    const up = el("div", "cr-meter");
    const on = live && live.uploads && (live.uploads.youtube || live.uploads.facebook);
    const k = el("div", "k");
    k.append(el("span", "", "Automatic uploads"));
    const v = el("div", "v", on ? "On" : "Off");
    v.style.color = on ? "#46d19a" : "#8794b0";
    up.append(k, v, el("div", "k", on ? "" : "Switched off by the owner"));
    scroll.append(up);
    metersP.replaceChildren(el("h3", "", "Credits and limits"), scroll);
  }

  function drawTimeline() {
    const tracks = el("div", "cr-tracks");
    const end = live ? Date.parse(live.time) : Date.now();
    const start = end - 24 * 3600000;
    const pos = (iso) => Math.max(0, Math.min(100, ((Date.parse(iso) - start) / (end - start)) * 100));
    const ticks = el("div", "cr-ticks");
    const first = Math.ceil((start + 9 * 3600000) / (3 * 3600000)) * 3 * 3600000 - 9 * 3600000;
    for (let t = first; t < end; t += 3 * 3600000) {
      const s = el("span", "", hm(new Date(t).toISOString()));
      s.style.left = `${((t - start) / (end - start)) * 100}%`;
      ticks.append(s);
    }
    tracks.append(ticks);
    for (const [id, name, color] of LANES) {
      const lane = el("div", "cr-lane");
      lane.dataset.name = name;
      lane.style.setProperty("--c", color);
      for (const e of ((live && live.events) || []).filter((x) => x.lane === id)) {
        const clip = el("div", `cr-clip${e.state === "failed" || e.state === "rejected" ? " bad" : ""}`);
        const a = pos(e.start);
        const b = e.end ? pos(e.end) : a;
        clip.style.left = `${a}%`;
        clip.style.width = `max(6px, ${Math.max(0, b - a)}%)`;
        clip.title = `${hm(e.start)} ${e.label}`;
        if (b - a > 4) clip.textContent = e.label;
        lane.append(clip);
      }
      tracks.append(lane);
    }
    tracks.append(el("div", "cr-now"));
    timeP.replaceChildren(el("h3", "", "Last 24 hours · Japan time"), tracks);
  }

  // ---- the stage ----

  function wall() {
    const grid = el("div", "cr-wall");
    for (const d of departments) {
      for (const a of d.agents) {
        const i = info(a.name);
        const [word, color] = STATE[i.state] || STATE.idle;
        const t = el("button", "cr-tile");
        t.style.setProperty("--c", d.color);
        const top = el("div", "top");
        const dot = el("span", "cr-dot");
        dot.style.background = color;
        const st = el("span", "st", word);
        st.style.color = color;
        top.append(dot, el("span", "who", a.name), st);
        t.append(top, el("div", "role", `${a.role} · ${d.name}`), el("div", "txt", i.text || "—"));
        t.addEventListener("click", () => api.open(a.name));
        grid.append(t);
      }
    }
    return grid;
  }

  function studio() {
    const wrap = el("div", "cr-studio");
    const jobs = (live && live.pipeline) || [];
    const videos = (live && live.videos) || [];
    if (jobs.length === 0) return el("div", "cr-empty", "No video yet. Approve an AI Atlas plan on Telegram, or say \"test\" to the Chief for a free test run.");
    if (videoId === null || !jobs.some((j) => j.id === videoId)) videoId = (jobs.find((j) => j.state !== "done" && j.state !== "failed") || jobs[0]).id;
    const job = jobs.find((j) => j.id === videoId);
    const player = el("div", "cr-player");
    if (job.video) {
      const v = el("video");
      v.src = job.video;
      v.controls = true;
      v.playsInline = true;
      v.preload = "metadata";
      player.append(v);
    } else player.append(el("div", "cr-empty", job.failed ? "Stopped" : "Being made…"));
    const side = el("div");
    side.append(el("div", "cr-h", `${job.test ? "TEST · " : ""}${job.topic}`), el("p", "cr-sub", `${job.id}${job.seconds ? ` · ${Math.round(job.seconds)} s` : ""}${job.publishAt ? ` · posts ${job.publishAt.replace("T", " ")}` : ""}`));
    const steps = el("div", "cr-steps");
    const step = (name, done, now, note, bad) => {
      const s = el("div", `cr-step${bad ? " bad" : done ? " done" : now ? " now" : ""}`, name);
      s.append(el("small", "", note || (done ? "done" : now ? "now" : "—")));
      steps.append(s);
    };
    const failed = job.state === "failed";
    step("Plan", true, false, hm(job.started));
    step("Voice", !!job.voiced, job.state === "voice", job.voiced ? hm(job.voiced) : "", failed && !job.voiced);
    step("Video", !!job.rendered, job.state === "render" || job.state === "rendering", job.rendered ? hm(job.rendered) : "", failed && !!job.voiced && !job.rendered);
    step("Review", job.review === "approved", !!job.rendered && !job.test && job.review !== "approved" && job.review !== "rejected", job.test ? "test only" : job.review || "", job.review === "rejected");
    step("Post", false, false, job.test ? "never" : job.publishAt ? job.publishAt.slice(5).replace("T", " ") : "");
    side.append(steps);
    if (job.failed) side.append(el("p", "cr-sub", `Stopped: ${job.failed}`));
    const plan = ((live && live.plans) || []).find((p) => p.topic === job.topic);
    if (plan && plan.lines.length > 0) side.append(el("h3", "", "Script"), scriptCards(plan));
    if (videos.length > 0) {
      const thumbs = el("div", "cr-thumbs");
      for (const v of videos) {
        const b = el("button", `cr-thumb${v.id === videoId ? " sel" : ""}`);
        const tv = el("video");
        tv.src = `${v.url}#t=3`;
        tv.muted = true;
        tv.preload = "metadata";
        b.append(tv, el("span", "", v.topic));
        if (v.test) b.append(el("em", "", "TEST"));
        b.addEventListener("click", () => {
          videoId = v.id;
          sig = "";
          draw();
        });
        thumbs.append(b);
      }
      side.append(el("h3", "", "Videos"), thumbs);
    }
    wrap.append(player, side);
    return wrap;
  }

  function scriptCards(plan) {
    const cards = el("div", "cr-cards");
    plan.lines.forEach((l, i) => {
      const c = el("div", "cr-card");
      c.append(el("div", "n", String(i + 1).padStart(2, "0")), el("div", "big", l.screen || "…"), el("div", "line", l.line));
      cards.append(c);
    });
    return cards;
  }

  function planView() {
    const plans = (live && live.plans) || [];
    if (plans.length === 0) return el("div", "cr-empty", "No plan yet. Ask the Chief on Telegram for the next AI Atlas video.");
    const wrap = el("div");
    plans.forEach((p, idx) => {
      const color = p.decision === "approved" ? "#46d19a" : p.decision === "rejected" ? "#ff6b6b" : "#f5b942";
      const h = el("div", "cr-h", p.topic);
      const sub = el("p", "cr-sub", `${md(p.time)} ${hm(p.time)} · ${p.lengthSeconds || "?"} s · `);
      const st = el("b", "", p.decision === "waiting" ? "waits for your OK on Telegram" : p.decision);
      st.style.color = color;
      sub.append(st);
      wrap.append(h, sub);
      if (idx === 0) {
        if (p.hook) wrap.append(el("p", "cr-sub", `Hook: ${p.hook}`));
        wrap.append(scriptCards(p));
      }
      wrap.append(el("div", "cr-dept", ""));
    });
    return wrap;
  }

  function analysisView() {
    const list = (live && live.analyses) || [];
    if (list.length === 0) return el("div", "cr-empty", "No analysis yet. Ask the Chief: what should I post next?");
    const wrap = el("div");
    const a = list[0];
    wrap.append(el("div", "cr-h", `${a.channel} · ${md(a.time)}`), el("p", "cr-sub", a.summary));
    const find = el("div", "cr-find");
    const top = el("div");
    top.append(el("b", "", `Best time: ${a.timing}`), el("small", "", `Length ${a.length} s · confidence ${a.confidence}`));
    find.append(top);
    for (const f of a.findings || []) {
      const d = el("div");
      d.append(document.createTextNode(f.point), el("small", "", f.evidence));
      find.append(d);
    }
    wrap.append(find, el("h3", "", "Next videos"));
    const cards = el("div", "cr-cards");
    (a.next || []).forEach((n, i) => {
      const c = el("div", "cr-card");
      c.append(el("div", "n", `IDEA ${i + 1}`), el("div", "big", n.topic), el("div", "line", `${n.when} · ${n.lengthSeconds} s`), el("div", "line", n.why));
      cards.append(c);
    });
    wrap.append(cards);
    return wrap;
  }

  function talkView() {
    const rows = (live && live.talk) || [];
    if (rows.length === 0) return el("div", "cr-empty", "No talk yet. Write to the bot on Telegram.");
    const chat = el("div", "cr-chat");
    for (const r of rows) {
      const m = el("div", `cr-msg${r.who === "owner" ? " me" : ""}`, r.text);
      m.append(el("small", "", `${md(r.time)} ${hm(r.time)}`));
      chat.append(m);
    }
    return chat;
  }

  function calendarView() {
    const p = (live && live.plan) || {};
    const wrap = el("div");
    wrap.append(el("div", "cr-h", `AI Atlas ${p.week ?? 0}/${p.perWeek ?? 0} this week`), el("p", "cr-sub", `${(p.days || []).join(" · ")} at ${p.time || ""} Japan time`));
    const week = el("div", "cr-week");
    const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const base = new Date((live ? Date.parse(live.time) : Date.now()) + 9 * 3600000);
    for (let d = 0; d < 7; d += 1) {
      const date = new Date(base.getTime() + d * 86400000);
      const key = date.toISOString().slice(0, 10);
      const cell = el("div", `cr-day${d === 0 ? " today" : ""}`);
      cell.append(el("b", "", names[date.getUTCDay()]), el("small", "", key.slice(5)));
      const slot = (p.slots || []).find((s) => s.startsWith(key));
      if (slot) cell.append(el("div", "cr-chip", `AI Atlas ${slot.slice(11)}`));
      for (const v of ((live && live.reviews) || []).filter((r) => String(r.publishAt).startsWith(key))) {
        const chip = el("div", "cr-chip", `${v.platform} · ${v.status}`);
        chip.style.background = v.status === "approved" ? "#8fb8ff" : v.status === "rejected" ? "#ff8a8a" : "#ffc36b";
        cell.append(chip);
      }
      if (p.battle && (p.battle.due || []).includes(key)) {
        const chip = el("div", "cr-chip", "Battle Atlas");
        chip.style.background = "#e8c27a";
        cell.append(chip);
      }
      week.append(cell);
    }
    wrap.append(week);
    return wrap;
  }

  function reviewsView() {
    const rows = (live && live.reviews) || [];
    if (rows.length === 0) return el("div", "cr-empty", "No videos in review.");
    const list = el("div", "cr-list");
    for (const v of rows) {
      const row = el("div", "cr-row");
      const dot = el("span", "cr-dot");
      dot.style.background = v.status === "approved" ? "#46d19a" : v.status === "rejected" ? "#ff6b6b" : "#f5b942";
      const g = el("div", "g");
      g.append(el("b", "", `${v.requestId} · ${v.platform}`), el("small", "", `${v.channel} · posts ${String(v.publishAt).replace("T", " ")} · ${v.status}${v.reason ? ` · ${v.reason}` : ""}`));
      row.append(dot, g);
      list.append(row);
    }
    return list;
  }

  function scriptsView() {
    const scripts = (state && state.desk && state.desk.scripts) || [];
    if (scripts.length === 0) return el("div", "cr-empty", "No scripts yet.");
    const list = el("div", "cr-list");
    for (const s of scripts) {
      const row = el("div", "cr-row");
      const g = el("div", "g");
      const title = el("b");
      if (s.hasPackage) {
        const a = el("a", "", s.topic);
        a.href = `/scripts/${encodeURIComponent(s.id)}`;
        title.append(a);
      } else title.textContent = s.topic;
      g.append(title, el("small", "", `${s.state} · ${s.spent} USD${s.detail ? ` · ${s.detail}` : ""}`));
      row.append(g);
      list.append(row);
    }
    return list;
  }

  function moneyView() {
    const m = (state && state.money) || null;
    const wrap = el("div");
    const yen = (n) => `¥${Math.round(n || 0).toLocaleString("en-US")}`;
    const cards = el("div", "cr-cards");
    for (const [k, v] of [["INCOME THIS MONTH", m ? yen(m.incomeMonth) : "-"], ["COSTS THIS MONTH", m ? yen(m.costMonth) : "-"], ["PROFIT THIS MONTH", m ? yen(m.profitMonth) : "-"], ["INCOME TODAY", m ? yen(m.incomeToday) : "-"]]) {
      const c = el("div", "cr-card");
      c.append(el("div", "n", k), el("div", "big", v));
      cards.append(c);
    }
    const link = el("a", "", "Open the Money page →");
    link.href = "/money";
    link.style.color = "#9cc0ff";
    wrap.append(cards, el("p", "cr-sub", ""), link);
    return wrap;
  }

  function drawStage() {
    const scroll = el("div", "cr-scroll");
    const kind = selected === null ? "wall" : VIEW[selected] || "wall";
    const title = { wall: "All agents", studio: "AI Atlas studio", plan: "Plans", analysis: "Analysis", talk: "Telegram", calendar: "Posting calendar", reviews: "Reviews", scripts: "Scripts", money: "Money" }[kind];
    const body = kind === "studio" ? studio() : kind === "plan" ? planView() : kind === "analysis" ? analysisView() : kind === "talk" ? talkView() : kind === "calendar" ? calendarView() : kind === "reviews" ? reviewsView() : kind === "scripts" ? scriptsView() : kind === "money" ? moneyView() : wall();
    scroll.append(body);
    stage.replaceChildren(el("h3", "", title), scroll);
    if (kind === "talk") scroll.scrollTop = scroll.scrollHeight;
  }

  // each part is rebuilt only when its own data changed, so buttons never vanish under the pointer
  const sigs = {};
  const fresh = (name, value, paint) => {
    const next = JSON.stringify(value);
    if (sigs[name] === next) return;
    sigs[name] = next;
    paint();
  };
  function draw() {
    if (box.hidden) return;
    fresh("head", [selected, selected && info(selected)], drawHead);
    fresh("agents", [selected, live && live.agents], drawAgents);
    fresh("meters", [live && live.credits, live && live.plan, live && live.uploads], drawMeters);
    fresh("time", [live && live.events, live && String(live.time).slice(0, 15)], drawTimeline);
    // the stage is rebuilt only when its own data changed, so a playing video is never interrupted
    const kind = selected === null ? "wall" : VIEW[selected] || "wall";
    const part = !live ? "" : kind === "studio" ? JSON.stringify([live.pipeline, videoId]) : kind === "plan" ? JSON.stringify(live.plans) : kind === "analysis" ? JSON.stringify(live.analyses) : kind === "talk" ? JSON.stringify(live.talk) : kind === "calendar" || kind === "reviews" ? JSON.stringify([live.plan, live.reviews]) : kind === "wall" ? JSON.stringify(live.agents) : JSON.stringify(state && (state.desk ? [state.desk.scripts, state.money] : 0));
    const next = `${selected}|${part}`;
    if (next !== sig) {
      sig = next;
      drawStage();
    }
  }

  const api = {
    get isOpen() {
      return !box.hidden;
    },
    open(name) {
      selected = name && roleOf.has(name) ? name : null;
      box.hidden = false;
      document.body.classList.add("cr-open");
      sig = "";
      for (const k of Object.keys(sigs)) delete sigs[k];
      draw();
      requestAnimationFrame(() => box.classList.add("on"));
    },
    close() {
      box.classList.remove("on");
      document.body.classList.remove("cr-open");
      for (const v of box.querySelectorAll("video")) v.pause();
      setTimeout(() => {
        box.hidden = true;
      }, 260);
      if (onClose) onClose();
    },
    update(nextLive, nextState) {
      if (nextLive) live = nextLive;
      if (nextState) state = nextState;
      draw();
    },
  };
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !box.hidden) {
      e.stopPropagation();
      api.close();
    }
  }, true);
  return api;
}
