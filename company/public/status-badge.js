// The "is the company working?" badge on every office page (D-081). Bottom-right corner:
//   green = working (what, and how far), blue = ready and waiting, orange = no internet, red = stopped.
// Click it for the details. It asks the office every 10 seconds; no answer means the office has stopped.
(() => {
  if (document.getElementById("capy-status-badge")) return;
  const COLORS = { working: "#22c55e", idle: "#3b82f6", offline: "#f59e0b", stopped: "#ef4444" };
  const LABEL = { working: "Working", idle: "Ready", offline: "No internet", stopped: "Stopped" };
  const box = document.createElement("div");
  box.id = "capy-status-badge";
  box.setAttribute("role", "status");
  box.style.cssText = "position:fixed;right:14px;bottom:14px;z-index:99999;max-width:min(360px,calc(100vw - 28px));font:13px/1.35 system-ui,'Segoe UI','Myanmar Text',sans-serif;color:#f8fafc;background:rgba(15,23,42,.92);border:1px solid rgba(148,163,184,.35);border-radius:14px;padding:8px 12px;box-shadow:0 6px 24px rgba(0,0,0,.35);cursor:pointer;user-select:none";
  const head = document.createElement("div");
  head.style.cssText = "display:flex;align-items:center;gap:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
  const dot = document.createElement("span");
  dot.style.cssText = "width:10px;height:10px;border-radius:50%;flex:none";
  const text = document.createElement("span");
  text.style.cssText = "overflow:hidden;text-overflow:ellipsis";
  head.append(dot, text);
  const more = document.createElement("div");
  more.hidden = true;
  more.style.cssText = "margin-top:6px;white-space:normal;color:#cbd5e1";
  box.append(head, more);
  box.addEventListener("click", () => { more.hidden = !more.hidden; });
  document.body.append(box);
  let pulse = false;
  const show = (state, short, lines) => {
    dot.style.background = COLORS[state];
    pulse = state === "working";
    text.textContent = short || LABEL[state];
    more.replaceChildren(...lines.map((l) => { const p = document.createElement("div"); p.textContent = l; return p; }));
  };
  setInterval(() => { if (pulse) dot.style.opacity = dot.style.opacity === "0.35" ? "1" : "0.35"; else dot.style.opacity = "1"; }, 700);
  const tick = async () => {
    try {
      const r = await fetch("/activity.json", { cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      const a = await r.json();
      const lines = [...(a.doing || [])];
      if (!a.online) lines.push("Internet မရှိပါ — upload/Telegram တွေ စောင့်နေပြီး ပြန်ရတာနဲ့ ဆက်လုပ်မယ်။");
      lines.push(`Review စောင့်နေတာ: ${a.waitingReviews}`, `နောက် night run: ${a.nextRun}`);
      show(a.state, a.short, lines);
    } catch {
      show("stopped", "Stopped: the office is not answering", ["Office ရပ်နေပါတယ်။ Desktop က app icon ကို နှိပ်ပြီး ပြန်ဖွင့်ပါ။"]);
    }
  };
  void tick();
  setInterval(tick, 10_000);
})();
