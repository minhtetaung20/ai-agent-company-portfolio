// Draft cut: puts a whole video together from its storyboard so the owner can watch the full length.
// Map shots are drawn by the map renderer; image and clip shots show a placeholder card until
// Higgsfield is connected; the narration is burned in as Battle Atlas style subtitles.
// Silent for now (the voice is the next step). Free: nothing is sent anywhere.
import { BRAND, chapterTimes, drawBrand, drawEmblem } from "/brand.js";
import { FPS, H, ShotPainter, W, audioEncoderConfig, easeOut, setAspect, encodeAudio, encodeFrames, encoderConfig, loadAssets, mixVoice } from "/map-render.js";

const PAPER = "rgb(236,228,208)";
const INK = "rgb(28,28,32)";
const RED = "rgb(186,38,28)";

// Splits a narration line into short caption chunks with a time share for each word.
export function captionChunks(text, maxWords = 4) {
  const words = String(text ?? "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const chunks = [];
  for (let i = 0; i < words.length; i += maxWords) chunks.push(words.slice(i, i + maxWords));
  return chunks;
}

// Which chunk and word are showing at fraction u (0..1) of the shot; weighted by word length.
export function captionAt(chunks, u) {
  const weights = chunks.flat().map((w) => 1 + w.length * 0.15);
  const total = weights.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  let acc = 0;
  let index = 0;
  for (let c = 0; c < chunks.length; c += 1) {
    for (let k = 0; k < chunks[c].length; k += 1) {
      acc += weights[index] / total;
      if (u <= acc || (c === chunks.length - 1 && k === chunks[c].length - 1)) return { chunk: c, word: k };
      index += 1;
    }
  }
  return null;
}

function drawCaption(g, words, active) {
  const size = 66;
  g.save();
  g.font = `700 ${size}px Oswald, 'Arial Narrow', sans-serif`;
  g.textBaseline = "middle";
  g.textAlign = "left";
  const upper = words.map((w) => w.toUpperCase());
  const space = size * 0.28;
  // wrap to at most two lines inside the frame
  const widths = upper.map((w) => g.measureText(w).width);
  const lines = [[]];
  let lineWidth = 0;
  upper.forEach((w, i) => {
    if (lineWidth > 0 && lineWidth + space + widths[i] > W - 140) {
      lines.push([]);
      lineWidth = 0;
    }
    lines[lines.length - 1].push(i);
    lineWidth += (lineWidth > 0 ? space : 0) + widths[i];
  });
  const y0 = captionY() - (lines.length - 1) * size * 0.6;
  lines.forEach((line, li) => {
    const total = line.reduce((acc, i, k) => acc + widths[i] + (k > 0 ? space : 0), 0);
    let x = (W - total) / 2;
    const y = y0 + li * size * 1.2;
    for (const i of line) {
      g.lineJoin = "round";
      g.lineWidth = 12;
      g.strokeStyle = "rgba(0,0,0,0.85)";
      g.strokeText(upper[i], x, y);
      g.fillStyle = i === active ? "rgb(255,214,10)" : "#fff";
      g.fillText(upper[i], x, y);
      x += widths[i] + space;
    }
  });
  g.restore();
}

// Subtitles sit low in the frame: above the TikTok buttons when vertical, near the bottom when 16:9.
function captionY() {
  return H > W ? 1420 : H - 150;
}

// Burmese subtitles: the whole phrase in white (Burmese has no word spaces to highlight), shaped by the
// browser's text engine with the Myanmar Text font, at most three lines.
export function burmeseChunks(line, maxChars = 34) {
  const parts = String(line ?? "").replace(/\s+/g, " ").trim().split(/(?<=[။၊])\s*|\s+/).filter(Boolean);
  const chunks = [];
  let cur = "";
  for (const p of parts) {
    const next = cur ? `${cur} ${p}` : p;
    if (cur && next.length > maxChars) {
      chunks.push(cur);
      cur = p;
    } else cur = next;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function drawBurmeseCaption(g, text) {
  const size = 58;
  g.save();
  g.font = `700 ${size}px 'Myanmar Text', 'Padauk', 'Noto Sans Myanmar', sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const lines = wrapText(g, text, W - 160).slice(0, 3);
  const y0 = captionY() - (lines.length - 1) * size * 0.75;
  lines.forEach((line, i) => {
    const y = y0 + i * size * 1.5;
    g.lineJoin = "round";
    g.lineWidth = 12;
    g.strokeStyle = "rgba(0,0,0,0.85)";
    g.strokeText(line, W / 2, y);
    g.fillStyle = "#fff";
    g.fillText(line, W / 2, y);
  });
  g.restore();
}

function wrapText(g, text, maxWidth) {
  const words = text.split(" ");
  const lines = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (g.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

// Placeholder for an image or clip shot that Higgsfield will make later.
function drawPlaceholder(g, shot, t, header) {
  // drawn in the vertical layout; a 16:9 frame shows it scaled in the middle
  g.fillStyle = PAPER;
  g.fillRect(0, 0, W, H);
  const PW = 1080;
  const PH = 1920;
  const k = Math.min(W / PW, H / PH);
  g.save();
  g.translate((W - PW * k) / 2, (H - PH * k) / 2);
  g.scale(k, k);
  drawPlaceholderPortrait(g, shot, t, header, PW, PH);
  g.restore();
}

function drawPlaceholderPortrait(g, shot, t, header, PW, PH) {
  const dur = shot.end - shot.start;
  g.fillStyle = PAPER;
  g.fillRect(0, 0, PW, PH);
  const zoom = 1 + 0.04 * (t / Math.max(0.1, dur));
  g.save();
  g.translate(PW / 2, PH / 2);
  g.scale(zoom, zoom);
  g.translate(-PW / 2, -PH / 2);
  g.fillStyle = "rgba(60,50,40,0.08)";
  g.beginPath();
  g.roundRect(90, 520, PW - 180, 820, 36);
  g.fill();
  g.strokeStyle = shot.media === "clip" ? "rgba(216,154,63,0.9)" : "rgba(192,116,154,0.9)";
  g.lineWidth = 6;
  g.setLineDash([22, 14]);
  g.stroke();
  g.setLineDash([]);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = shot.media === "clip" ? "rgb(170,110,30)" : "rgb(150,70,110)";
  g.font = "600 40px Oswald, sans-serif";
  g.fillText(`${shot.media === "clip" ? "VIDEO CLIP" : "IMAGE"} · SHOT ${shot.number}`, PW / 2, 600);
  g.fillStyle = INK;
  g.font = "700 58px Cinzel, Georgia, serif";
  const title = String(shot.onScreen || shot.type).replace(/^"|"$/g, "");
  wrapText(g, title.toUpperCase(), PW - 280).slice(0, 4).forEach((line, i) => g.fillText(line, PW / 2, 740 + i * 74));
  g.fillStyle = "rgb(110,100,85)";
  g.font = "400 30px Oswald, sans-serif";
  wrapText(g, String(shot.prompt), PW - 300).slice(0, 6).forEach((line, i) => g.fillText(line, PW / 2, 1050 + i * 42));
  g.restore();
  g.textAlign = "center";
  g.textBaseline = "middle";
  if (header) {
    g.fillStyle = RED;
    g.font = "700 56px Cinzel, Georgia, 'Myanmar Text', serif";
    g.fillText(header.date ?? "", PW / 2, 140);
    g.fillStyle = INK;
    // shrink a long title (for example the Burmese one) so it fits the frame
    const size = header.titleSize ?? 86;
    g.font = `700 ${size}px Oswald, 'Myanmar Text', sans-serif`;
    const w = g.measureText(header.title ?? "").width;
    if (w > 980) g.font = `700 ${Math.floor((size * 980) / w)}px Oswald, 'Myanmar Text', sans-serif`;
    g.fillText(header.title ?? "", PW / 2, 222);
  }
  g.fillStyle = "rgba(28,28,32,0.85)";
  g.font = "700 34px Cinzel, Georgia, serif";
  g.fillText("BATTLE ATLAS", PW / 2, PH - 120);
  g.fillStyle = "rgb(150,140,120)";
  g.font = "500 26px Oswald, sans-serif";
  g.fillText("DRAFT · placeholder until Higgsfield is connected", PW / 2, PH - 70);
}

export class DraftCut {
  constructor(canvas, board, spec, assets, timeline = null, burmese = null) {
    this.burmese = burmese;
    this.canvas = canvas;
    this.g = canvas.getContext("2d");
    this.timeline = timeline;
    if (timeline) {
      // with a voice, every shot lasts as long as its own narration
      const times = new Map(timeline.shots.map((s) => [s.number, s]));
      board = { ...board, shots: board.shots.map((s) => ({ ...s, start: times.get(s.number)?.start ?? s.start, end: times.get(s.number)?.end ?? s.end })) };
    }
    this.board = board;
    this.spec = spec;
    this.mapShots = new Map((spec?.shots ?? []).map((s) => [s.number, s]));
    this.painter = spec ? new ShotPainter(canvas, spec, assets) : null;
    if (this.painter) this.painter.noMark = true; // the brand pack's corner mark replaces the map's
    this.captions = new Map(board.shots.map((s) => [s.number, captionChunks(s.narration)]));
    this.chapters = chapterTimes(board); // brand pack lower-thirds (D-080)
    this.seconds = Math.ceil(board.shots.reduce((m, s) => Math.max(m, s.end), 0) * FPS) / FPS;
  }
  shotAt(t) {
    return this.board.shots.find((s) => t >= s.start && t < s.end) ?? this.board.shots[this.board.shots.length - 1];
  }
  draw(t) {
    const shot = this.shotAt(t);
    const local = t - shot.start;
    const dur = shot.end - shot.start;
    const mapShot = this.mapShots.get(shot.number);
    if (shot.media === "map" && mapShot && this.painter) {
      // the map shot is stretched or held to the storyboard's length
      const scaled = Math.min(mapShot.seconds, (local / dur) * mapShot.seconds);
      this.painter.draw({ ...mapShot, seconds: mapShot.seconds }, scaled);
    } else {
      drawPlaceholder(this.g, shot, local, this.spec?.header);
    }
    if (this.noCaptions) {
      // a thumbnail frame: no subtitles
    } else if (this.burmese) {
      // Burmese version: each shot shows its Burmese narration line, split into short phrases over the shot
      const index = this.board.shots.indexOf(shot);
      const parts = burmeseChunks(this.burmese.lines[index] ?? "");
      if (parts.length > 0) {
        const lengths = parts.map((p) => p.length + 4);
        const total = lengths.reduce((a, b) => a + b, 0);
        let acc = 0;
        const u = Math.min(0.999, local / dur) * total;
        let k = 0;
        for (; k < parts.length - 1; k += 1) {
          acc += lengths[k];
          if (u < acc) break;
        }
        drawBurmeseCaption(this.g, parts[k]);
      }
    } else if (this.timeline) {
      // subtitles follow the voice: each spoken chunk is shown while it is heard
      const c = this.timeline.chunks.find((k) => t >= k.start && t < k.start + k.duration + this.timeline.gap);
      if (c) {
        const words = c.text.split(" ").filter(Boolean);
        const parts = captionChunks(c.text, 4);
        const at = captionAt(parts, Math.min(1, (t - c.start) / Math.max(0.1, c.duration)));
        if (at) drawCaption(this.g, parts[at.chunk], at.word);
        void words;
      }
    } else {
      const chunks = this.captions.get(shot.number) ?? [];
      const at = captionAt(chunks, local / dur);
      if (at) drawCaption(this.g, chunks[at.chunk], at.word);
    }
    // the brand pack: opening sting, corner mark, chapter lower-thirds, end card (D-080)
    if (!this.noCaptions) drawBrand(this.g, t, this.seconds, { W, H, chapters: this.chapters, lang: this.burmese ? "my" : "en", clip: this.board.parent !== undefined && this.board.parent !== this.board.requestId });
    // short fade from paper at the very start and to paper at the very end
    const edge = Math.min(easeOut(t / 0.3), easeOut((this.seconds - t) / 0.4));
    if (edge < 1) {
      this.g.fillStyle = `rgba(236,228,208,${1 - edge})`;
      this.g.fillRect(0, 0, W, H);
    }
  }
}

// The YouTube thumbnail (D-075): a frame from the video without subtitles, darkened at the bottom, with the
// title in big letters. 1280x720 JPEG under YouTube's 2 MB limit. Free; drawn on this laptop.
export async function makeThumbnail(cut, canvas, title, sub) {
  const at = Math.min(cut.seconds * 0.3, 90);
  cut.noCaptions = true;
  cut.draw(at);
  cut.noCaptions = false;
  const out = new OffscreenCanvas(1280, 720);
  const g = out.getContext("2d");
  g.drawImage(canvas, 0, 0, 1280, 720);
  const shade = g.createLinearGradient(0, 260, 0, 720);
  shade.addColorStop(0, "rgba(0,0,0,0)");
  shade.addColorStop(1, "rgba(0,0,0,0.78)");
  g.fillStyle = shade;
  g.fillRect(0, 0, 1280, 720);
  // brand mark top-left, the same on every thumbnail (D-080)
  drawEmblem(g, 64, 62, 30);
  g.textAlign = "left";
  g.textBaseline = "middle";
  g.font = "700 34px Cinzel, Georgia, serif";
  g.lineWidth = 8;
  g.strokeStyle = "rgba(0,0,0,0.85)";
  g.strokeText(BRAND.name, 108, 64);
  g.fillStyle = BRAND.paper;
  g.fillText(BRAND.name, 108, 64);
  g.textAlign = "left";
  g.textBaseline = "alphabetic";
  const words = String(title || "").toUpperCase().split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  g.font = "700 108px Oswald, 'Arial Narrow', sans-serif";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (g.measureText(next).width > 1160 && line) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  const shown = lines.slice(0, 2);
  shown.forEach((l, i) => {
    const y = 690 - (shown.length - 1 - i) * 112;
    g.lineJoin = "round";
    g.lineWidth = 14;
    g.strokeStyle = "rgba(0,0,0,0.9)";
    g.strokeText(l, 56, y);
    g.fillStyle = i === shown.length - 1 ? "rgb(255,214,10)" : "#fff";
    g.fillText(l, 56, y);
  });
  if (sub) {
    g.font = "700 46px Cinzel, Georgia, serif";
    g.lineWidth = 10;
    g.strokeText(String(sub), 60, 690 - shown.length * 112 - 6);
    g.fillStyle = "rgb(255,120,100)";
    g.fillText(String(sub), 60, 690 - shown.length * 112 - 6);
  }
  for (const q of [0.9, 0.8, 0.65]) {
    const blob = await out.convertToBlob({ type: "image/jpeg", quality: q });
    if (blob.size < 1_900_000) return blob;
  }
  return null;
}

async function main() {
  const el = document.getElementById("draft-data");
  if (el === null) return;
  const data = JSON.parse(el.textContent);
  const status = document.getElementById("status");
  let lastSent = 0;
  // progress and errors also go to the office (data/render-status.json) so they can be checked later
  const report = (state, message) => {
    const now = Date.now();
    if (state === "working" && now - lastSent < 3000) return;
    lastSent = now;
    fetch(`${data.saveUrl}/status?token=${encodeURIComponent(data.token)}`, { method: data.saveMethod, headers: { "content-type": "application/json" }, body: JSON.stringify({ state, message: String(message).slice(0, 300) }) }).catch(() => {});
  };
  const say = (m, state = "working") => {
    if (status) status.textContent = m;
    report(state, m);
  };
  setAspect(data.aspect);
  const canvas = document.getElementById("frame");
  canvas.width = W;
  canvas.height = H;
  say("Loading map textures…", "started");
  const assets = await loadAssets();
  const burmese = data.lang === "my" ? { lines: data.burmeseLines ?? [] } : null;
  const spec = data.spec && burmese && data.burmeseTitle ? { ...data.spec, header: { ...(data.spec.header ?? {}), title: data.burmeseTitle, titleSize: 64 } } : data.spec;
  const cut = new DraftCut(canvas, data.board, spec, assets, data.timeline ?? null, burmese);
  const params = new URLSearchParams(location.search);
  if (params.has("t")) {
    cut.draw(Number(params.get("t")));
    document.body.dataset.ready = "1";
    say(`Preview at ${params.get("t")} s`);
    return;
  }
  const make = async () => {
    // vertical videos are posted from the phone: the bitrate keeps the file under Telegram's 50 MB so the
    // full 1080x1920 file can be sent there (D-075); 16:9 long videos keep 8 Mbps for YouTube
    const bitrate = W > H ? 6_000_000 : Math.max(2_500_000, Math.min(8_000_000, Math.floor((46e6 * 8) / Math.max(1, cut.seconds)) - 250_000));
    const config = await encoderConfig(bitrate);
    if (config === null) throw new Error("This window cannot encode H.264 video. Please use Microsoft Edge.");
    const total = Math.round(cut.seconds * FPS);
    let audio = null;
    let sound = data.lang === "my" ? "silent (Burmese voice not connected yet)" : "silent (no voice yet)";
    if (data.timeline && data.lang !== "my") {
      const audioConfig = await audioEncoderConfig();
      if (audioConfig === null) throw new Error("This window cannot encode audio. Please use Microsoft Edge.");
      say("Mixing the voice…");
      const extras = {};
      if (data.music) extras.bed = { url: `/audio-asset/${data.music.id}.json`, id: data.music.id, belowDb: 10 };
      if (data.sfx) extras.sfx = data.sfx.map((f) => ({ url: `/audio-asset/${f.id}.json`, id: f.id, start: f.start }));
      const mix = await mixVoice(data.timeline.chunks.map((c) => ({ url: `${data.voiceUrl}/${c.file}`, start: c.start })), cut.seconds, -14, extras);
      say(`Voice level ${mix.final.toFixed(1)} LUFS (target -14). Encoding the sound…`);
      audio = await encodeAudio(mix.channels, audioConfig);
      sound = `${audioConfig.kind === "aac" ? "AAC" : "Opus"} voice${mix.used.length ? ` + ${mix.used.join(", ")}` : ""} at ${mix.final.toFixed(1)} LUFS`;
    }
    // a small copy (720x1280, about 1.6 Mbps) for review on the phone, made in the same pass (D-072)
    const preview = config ? { width: W > H ? 640 : 720, height: W > H ? 360 : 1280, bitrate: W > H ? 350_000 : 1_600_000, out: { blob: null } } : null;
    const blob = await encodeFrames(canvas, total, (i) => cut.draw(i / FPS), config, (u) => say(`Putting the draft together: ${Math.round(u * 100)}%`), audio, preview);
    if (preview?.out.blob) {
      say("Saving the phone copy…");
      // saved before the full draft, so the phone review finds it; a failure here never stops the draft
      await fetch(`${data.saveUrl}/preview?token=${encodeURIComponent(data.token)}${data.lang === "my" ? "&lang=my" : ""}`, { method: data.saveMethod, headers: { "content-type": "video/mp4" }, body: preview.out.blob }).catch(() => {});
    }
    if (W > H && data.lang !== "my") {
      say("Making the thumbnail…");
      const header = data.spec?.header ?? {};
      const thumb = await makeThumbnail(cut, canvas, data.thumbTitle || header.title || data.board.topic, header.date || "").catch(() => null);
      if (thumb) await fetch(`${data.saveUrl}/thumb?token=${encodeURIComponent(data.token)}`, { method: data.saveMethod, headers: { "content-type": "image/jpeg" }, body: thumb }).catch(() => {});
    }
    say("Saving the draft…");
    const res = await fetch(`${data.saveUrl}?token=${encodeURIComponent(data.token)}${data.lang === "my" ? "&lang=my" : ""}`, { method: data.saveMethod, headers: { "content-type": "video/mp4" }, body: blob });
    if (!res.ok) throw new Error(`The office did not save it (${res.status}).`);
    document.body.dataset.done = "saved";
    // the daily run makes the Burmese (Facebook) version right after the English one, in the same window,
    // then goes on to the next video that needs a draft (the long video's clips, D-074)
    const then = params.get("then");
    if (then === "my" && data.lang !== "my" && data.hasBurmese) {
      setTimeout(() => location.assign(`${location.pathname}?auto=1&lang=my&then=next`), 1500);
    } else if (then === "my" || then === "next") {
      setTimeout(() => location.assign("/draft-next?auto=1"), 1500);
    }
    say(`Done. Draft saved (${cut.seconds.toFixed(1)} s, ${(blob.size / 1e6).toFixed(1)} MB, ${sound}).`, "done");
  };
  const fail = (e) => {
    say(`Stopped: ${e.message}`, "failed");
    document.body.dataset.error = e.message;
  };
  const button = document.getElementById("start");
  if (params.get("auto") === "1") make().catch(fail);
  else if (button) {
    button.hidden = false;
    button.addEventListener("click", () => {
      button.disabled = true;
      make().catch(fail);
    });
  }
  cut.draw(1.5);
  document.body.dataset.ready = "1";
  if (params.get("auto") !== "1") say(`Ready: ${cut.seconds} s, ${data.board.shots.length} shots. Keep this window open while it works.`);
}

main().catch((e) => {
  const status = document.getElementById("status");
  if (status) status.textContent = `Error: ${e.message}`;
  document.body.dataset.error = e.message;
});
