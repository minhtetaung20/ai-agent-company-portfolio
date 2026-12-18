// AI Atlas studio window (D-085): draws an AI Atlas Myanmar video from an approved plan and the ElevenLabs
// voice lines, frame by frame, encodes it (H.264 + AAC, the same encoder as the Battle Atlas drafts) and
// hands the MP4 to the office. Free; nothing is posted from here.
// Look: near-black, one lime accent, big Burmese key words in the middle, the spoken line as a subtitle
// (the key words are never the same sentence as the subtitle, so nothing is shown twice), an end card.
import { FPS, H, W, audioEncoderConfig, encodeAudio, encodeFrames, encoderConfig, mixVoice, setAspect } from "/map-render.js";

const BG = "#08090C";
const LIME = "#C6FF3D";
const FG = "#F2F5F7";
const MUTED = "#8A949E";
const MY = '"Myanmar Text", "Noto Sans Myanmar", "Padauk", sans-serif';
const LATIN = 'Oswald, "Segoe UI", sans-serif';
const START = 0.4;
const GAP = 0.22;
const END_CARD = 2.4;

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const easeOut = (x) => 1 - (1 - clamp01(x)) ** 3;

async function duration(url) {
  const res = await fetch(url.replace(/\.wav$/, ".json"));
  if (!res.ok) throw new Error(`Voice file ${url} could not be loaded (${res.status}).`);
  const text = atob((await res.json()).wav);
  const raw = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) raw[i] = text.charCodeAt(i);
  const buffer = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(raw.buffer);
  return buffer.duration;
}

// Burmese has few spaces: break into words with the browser's dictionary, then fill lines.
function wrap(ctx, text, width) {
  let words;
  try {
    words = [...new Intl.Segmenter("my", { granularity: "word" }).segment(text)].map((s) => s.segment);
  } catch {
    words = text.split(/(\s+)/);
  }
  const lines = [];
  let line = "";
  for (const w of words) {
    const next = line + w;
    if (ctx.measureText(next).width > width && line.trim() !== "") {
      lines.push(line.trim());
      line = w.trimStart();
    } else line = next;
  }
  if (line.trim() !== "") lines.push(line.trim());
  return lines;
}

// Digits (Burmese or Latin), % and $ in lime.
function drawAccented(ctx, text, x, y) {
  const parts = text.split(/([0-9၀-၉][0-9၀-၉.,%$]*%?)/);
  let width = 0;
  for (const p of parts) width += ctx.measureText(p).width;
  let cx = x - width / 2;
  for (const p of parts) {
    ctx.fillStyle = /^[0-9၀-၉]/.test(p) ? LIME : FG;
    ctx.fillText(p, cx, y);
    cx += ctx.measureText(p).width;
  }
}

class Studio {
  constructor(canvas, data, timing) {
    this.ctx = canvas.getContext("2d");
    this.data = data;
    this.timing = timing; // [{ start, end }]
    this.seconds = (timing.at(-1)?.end ?? 2) + END_CARD;
  }
  current(t) {
    for (let i = this.timing.length - 1; i >= 0; i -= 1) if (t >= this.timing[i].start) return i;
    return 0;
  }
  background(t) {
    const g = this.ctx;
    g.fillStyle = BG;
    g.fillRect(0, 0, W, H);
    const glow = g.createRadialGradient(W * 0.5, H * 0.18, 40, W * 0.5, H * 0.18, W * 0.95);
    glow.addColorStop(0, "rgba(198,255,61,0.10)");
    glow.addColorStop(1, "rgba(198,255,61,0)");
    g.fillStyle = glow;
    g.fillRect(0, 0, W, H);
    g.strokeStyle = "rgba(255,255,255,0.035)";
    g.lineWidth = 2;
    const off = (t * 12) % 90;
    for (let x = -90 + off; x < W; x += 90) {
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, H);
      g.stroke();
    }
    for (let y = -90 + off; y < H; y += 90) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(W, y);
      g.stroke();
    }
  }
  brand(i) {
    const g = this.ctx;
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.fillStyle = LIME;
    g.beginPath();
    g.arc(84, 150, 12, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = FG;
    g.font = `600 44px ${LATIN}`;
    g.fillText("AI ATLAS", 112, 152);
    g.fillStyle = MUTED;
    g.font = `400 34px ${LATIN}`;
    g.fillText("MYANMAR", 112 + g.measureText("AI ATLAS").width + 70, 152);
    // one segment per line, the spoken one in lime
    const n = this.timing.length;
    const gap = 8;
    const w = (W - 160 - gap * (n - 1)) / n;
    for (let k = 0; k < n; k += 1) {
      g.fillStyle = k < i ? "rgba(198,255,61,0.55)" : k === i ? LIME : "rgba(255,255,255,0.14)";
      g.fillRect(80 + k * (w + gap), 210, w, 8);
    }
  }
  keyWords(i, t) {
    const g = this.ctx;
    const line = this.data.lines[i];
    const phrase = (line.screen || "").trim();
    if (phrase === "") return;
    const local = t - this.timing[i].start;
    const k = easeOut(local / 0.45);
    const size = i === 0 ? 112 : 96;
    g.font = `700 ${size}px ${MY}`;
    g.textAlign = "left";
    g.textBaseline = "middle";
    const rows = wrap(g, phrase, W - 180).slice(0, 4);
    const lineH = size * 1.45;
    const top = H * 0.42 - (rows.length * lineH) / 2 + (1 - k) * 60;
    g.globalAlpha = k;
    rows.forEach((row, r) => drawAccented(g, row, W / 2, top + r * lineH));
    // the lime underline grows in
    g.fillStyle = LIME;
    const bar = 220 * easeOut((local - 0.2) / 0.5);
    g.fillRect(W / 2 - bar / 2, top + rows.length * lineH - lineH * 0.25, bar, 10);
    g.globalAlpha = 1;
  }
  subtitle(i, t) {
    const g = this.ctx;
    const text = this.data.lines[i].text;
    g.font = `500 50px ${MY}`;
    g.textAlign = "left";
    g.textBaseline = "middle";
    const rows = wrap(g, text, W - 200).slice(0, 4);
    const lineH = 78;
    const boxH = rows.length * lineH + 50;
    const y0 = H - 330 - boxH;
    const k = easeOut((t - this.timing[i].start) / 0.25);
    g.globalAlpha = k;
    g.fillStyle = "rgba(17,20,24,0.86)";
    g.beginPath();
    g.roundRect(60, y0, W - 120, boxH, 26);
    g.fill();
    g.fillStyle = LIME;
    g.fillRect(60, y0 + 24, 8, boxH - 48);
    g.fillStyle = FG;
    rows.forEach((row, r) => {
      const w = g.measureText(row).width;
      g.fillText(row, W / 2 - w / 2, y0 + 25 + lineH / 2 + r * lineH);
    });
    g.globalAlpha = 1;
  }
  endCard(t) {
    const g = this.ctx;
    const k = easeOut((t - (this.seconds - END_CARD)) / 0.5);
    g.globalAlpha = k;
    g.fillStyle = BG;
    g.fillRect(0, 0, W, H);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = FG;
    g.font = `600 96px ${LATIN}`;
    g.fillText("AI ATLAS", W / 2, H * 0.40);
    g.fillStyle = MUTED;
    g.font = `400 52px ${LATIN}`;
    g.fillText("MYANMAR", W / 2, H * 0.40 + 96);
    g.fillStyle = LIME;
    g.beginPath();
    g.roundRect(W / 2 - 330, H * 0.58 - 70, 660, 140, 70);
    g.fill();
    g.fillStyle = BG;
    g.font = `700 58px ${MY}`;
    g.fillText("Follow လုပ်ထားပါ", W / 2, H * 0.58 + 4);
    g.globalAlpha = 1;
  }
  draw(t) {
    this.background(t);
    if (t >= this.seconds - END_CARD) {
      this.endCard(t);
      return;
    }
    const i = this.current(t);
    this.brand(i);
    if (t >= this.timing[0].start) {
      this.keyWords(i, t);
      this.subtitle(i, t);
    }
  }
}

async function main() {
  const el = document.getElementById("aia-data");
  if (el === null) return;
  const data = JSON.parse(el.textContent);
  const status = document.getElementById("status");
  let lastSent = 0;
  const report = (state, message) => {
    const now = Date.now();
    if (state === "working" && now - lastSent < 3000) return;
    lastSent = now;
    fetch(`${data.saveUrl}/status?token=${encodeURIComponent(data.token)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ state, message: String(message).slice(0, 300) }) }).catch(() => {});
  };
  const say = (m, state = "working") => {
    if (status) status.textContent = m;
    report(state, m);
  };
  setAspect("9:16");
  const canvas = document.getElementById("frame");
  canvas.width = W;
  canvas.height = H;
  if (data.voice.length !== data.lines.length) throw new Error(`${data.voice.length} voice files for ${data.lines.length} lines.`);
  try {
    await document.fonts.load(`700 96px ${MY}`, "မြန်မာ");
    await new FontFace("Oswald", "url(/fonts/Oswald.ttf)", { weight: "200 700" }).load().then((f) => document.fonts.add(f));
  } catch {
    // system fonts still draw
  }
  say("Reading the voice…", "started");
  const timing = [];
  let at = START;
  for (const file of data.voice) {
    const d = await duration(`${data.voiceUrl}/${file.replace(/\.mp3$/, ".wav")}`);
    timing.push({ start: at, end: at + d, file });
    at += d + GAP;
  }
  const studio = new Studio(canvas, data, timing);
  const params = new URLSearchParams(location.search);
  if (params.has("t")) {
    studio.draw(Number(params.get("t")));
    document.body.dataset.ready = "1";
    say(`Preview at ${params.get("t")} s of ${studio.seconds.toFixed(1)} s`);
    return;
  }
  const make = async () => {
    if (studio.seconds <= 61) say(`Note: ${studio.seconds.toFixed(1)} s (TikTok needs over 60 s).`);
    // under Telegram's 50 MB for bots with room to spare (a 171 s test at 2.5 Mbps was 60.7 MB, 2026-12-09):
    // about 36 MB whatever the length; text on a dark ground stays sharp at 1-6 Mbps
    // about 22 MB whatever the length, so it reaches the phone over a hotspot in a few minutes (Telegram bots: 50 MB)
    const bitrate = Math.max(800_000, Math.min(5_000_000, Math.floor((22e6 * 8) / Math.max(1, studio.seconds)) - 200_000));
    const config = await encoderConfig(bitrate);
    if (config === null) throw new Error("This window cannot encode H.264 video. Please use Microsoft Edge.");
    const audioConfig = await audioEncoderConfig();
    if (audioConfig === null) throw new Error("This window cannot encode audio. Please use Microsoft Edge.");
    say("Mixing the voice…");
    const mix = await mixVoice(timing.map((c) => ({ url: `${data.voiceUrl}/${c.file.replace(/\.mp3$/, ".wav")}`, start: c.start })), studio.seconds, -14);
    const audio = await encodeAudio(mix.channels, audioConfig);
    const total = Math.round(studio.seconds * FPS);
    const blob = await encodeFrames(canvas, total, (i) => studio.draw(i / FPS), config, (u) => say(`Making the video: ${Math.round(u * 100)}%`), audio, null);
    say("Saving…");
    const res = await fetch(`${data.saveUrl}?token=${encodeURIComponent(data.token)}&seconds=${studio.seconds.toFixed(1)}`, { method: "POST", headers: { "content-type": "video/mp4" }, body: blob });
    if (!res.ok) throw new Error(`The office did not save it (${res.status}).`);
    document.body.dataset.done = "saved";
    say(`Done: ${studio.seconds.toFixed(1)} s, ${(blob.size / 1e6).toFixed(1)} MB. The review cards come to the phone in a few minutes.`, "done");
    setTimeout(() => window.close(), 4000);
  };
  const fail = (e) => {
    say(`Stopped: ${e.message}`, "failed");
    document.body.dataset.error = e.message;
  };
  studio.draw(timing[0].start + 1);
  document.body.dataset.ready = "1";
  const button = document.getElementById("start");
  if (params.get("auto") === "1") make().catch(fail);
  else if (button) {
    button.hidden = false;
    say(`Ready: ${studio.seconds.toFixed(1)} s, ${timing.length} lines.`);
    button.addEventListener("click", () => {
      button.disabled = true;
      make().catch(fail);
    });
  }
}

main().catch((e) => {
  const status = document.getElementById("status");
  if (status) status.textContent = `Error: ${e.message}`;
  document.body.dataset.error = e.message;
});
