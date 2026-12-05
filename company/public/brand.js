// Battle Atlas brand pack (D-080): the same look on every video, drawn on top of the picture.
//   - a 2.4 s opening sting (emblem + name) over the first shot,
//   - a small corner mark through the video (top-left on vertical, where TikTok and Shorts leave room),
//   - a lower-third at each chapter of a long video ("CHAPTER 2" + its title),
//   - an end card over the last 4 s (subscribe / full story on YouTube; Burmese on the Facebook version).
// Free: drawn in the draft window. Colours come from one place so a change is one edit here.

export const BRAND = {
  name: "BATTLE ATLAS",
  tagline: "History's turning points, on the map",
  ink: "rgb(18,20,26)",
  paper: "rgb(236,228,208)",
  gold: "rgb(214,170,72)",
  red: "rgb(178,42,36)",
  introSeconds: 2.4,
  outroSeconds: 4,
};

const clamp = (x) => Math.max(0, Math.min(1, x));
const ease = (x) => 1 - Math.pow(1 - clamp(x), 3);

// The emblem: a compass rose inside a ring, in gold.
export function drawEmblem(g, x, y, r, alpha = 1) {
  g.save();
  g.globalAlpha = alpha;
  g.translate(x, y);
  g.strokeStyle = BRAND.gold;
  g.fillStyle = BRAND.gold;
  g.lineWidth = Math.max(2, r * 0.08);
  g.beginPath();
  g.arc(0, 0, r, 0, Math.PI * 2);
  g.stroke();
  for (let k = 0; k < 4; k += 1) {
    g.save();
    g.rotate((k * Math.PI) / 2);
    g.beginPath();
    g.moveTo(0, -r * 0.86);
    g.lineTo(r * 0.16, 0);
    g.lineTo(-r * 0.16, 0);
    g.closePath();
    g.fill();
    g.restore();
  }
  g.fillStyle = BRAND.red;
  g.beginPath();
  g.arc(0, 0, r * 0.14, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

function band(g, x, y, w, h, alpha) {
  g.fillStyle = `rgba(18,20,26,${0.82 * alpha})`;
  g.fillRect(x, y, w, h);
  g.fillStyle = BRAND.gold;
  g.globalAlpha = alpha;
  g.fillRect(x, y, Math.max(6, w * 0.006), h);
  g.globalAlpha = 1;
}

// chapters: [{ title, start }] in seconds (long videos only); lang "my" for the Burmese version.
export function drawBrand(g, t, total, opts) {
  const { W, H, chapters = [], lang = "en", clip = false } = opts;
  const vertical = H > W;
  const s = Math.min(W, H) / 1080; // 1 at 1080p
  g.save();
  g.textBaseline = "middle";

  // opening sting
  if (t < BRAND.introSeconds) {
    const a = t < 0.35 ? ease(t / 0.35) : 1 - ease((t - (BRAND.introSeconds - 0.6)) / 0.6);
    g.fillStyle = `rgba(18,20,26,${0.55 * a})`;
    g.fillRect(0, 0, W, H);
    const cy = vertical ? H * 0.42 : H * 0.46;
    drawEmblem(g, W / 2, cy - 120 * s, 70 * s, a);
    g.globalAlpha = a;
    g.textAlign = "center";
    g.fillStyle = BRAND.paper;
    g.font = `700 ${Math.round(96 * s)}px Cinzel, Georgia, serif`;
    g.fillText(BRAND.name, W / 2, cy + 20 * s);
    g.fillStyle = BRAND.gold;
    g.font = `500 ${Math.round(34 * s)}px Oswald, sans-serif`;
    g.fillText(BRAND.tagline.toUpperCase(), W / 2, cy + 90 * s);
    g.globalAlpha = 1;
  }

  const outroStart = total - BRAND.outroSeconds;
  // corner mark (not over the sting or the end card)
  if (t >= BRAND.introSeconds && t < outroStart) {
    g.font = `700 ${Math.round(24 * s)}px Cinzel, Georgia, serif`;
    const tw = g.measureText(BRAND.name).width;
    const pw = tw + 80 * s;
    const ph = 50 * s;
    const px = vertical ? 40 * s : W - pw - 40 * s;
    const py = vertical ? 300 * s : 36 * s; // vertical: under the title, clear of the app buttons
    g.fillStyle = "rgba(18,20,26,0.62)";
    g.beginPath();
    g.roundRect(px, py, pw, ph, ph / 2);
    g.fill();
    drawEmblem(g, px + 28 * s, py + ph / 2, 15 * s, 0.95);
    g.textAlign = "left";
    g.fillStyle = "rgba(236,228,208,0.92)";
    g.fillText(BRAND.name, px + 52 * s, py + ph / 2 + 2 * s);
  }

  // chapter lower-third, 4 s from each chapter's start (not the first, which the sting covers)
  for (let i = 0; i < chapters.length; i += 1) {
    const c = chapters[i];
    const local = t - c.start;
    if (local < 0 || local > 4 || c.start < BRAND.introSeconds) continue;
    const a = local < 0.4 ? ease(local / 0.4) : local > 3.4 ? 1 - ease((local - 3.4) / 0.6) : 1;
    const bw = Math.min(W * 0.62, 900 * s);
    const bh = 130 * s;
    const bx = 70 * s;
    // clear of the title at the top and of the subtitles at the bottom
    const by = vertical ? H * 0.2 : 290 * s;
    band(g, bx, by, bw, bh, a);
    g.globalAlpha = a;
    g.textAlign = "left";
    g.fillStyle = BRAND.gold;
    g.font = lang === "my" ? `600 ${Math.round(28 * s)}px 'Myanmar Text', 'Noto Sans Myanmar', sans-serif` : `600 ${Math.round(28 * s)}px Oswald, sans-serif`;
    g.fillText(lang === "my" ? `အခန်း ${i + 1}` : `CHAPTER ${i + 1}`, bx + 34 * s, by + 38 * s);
    g.fillStyle = BRAND.paper;
    let size = Math.round(52 * s);
    g.font = `700 ${size}px Cinzel, Georgia, 'Myanmar Text', serif`;
    const maxW = bw - 60 * s;
    const w = g.measureText(c.title).width;
    if (w > maxW) {
      size = Math.floor((size * maxW) / w);
      g.font = `700 ${size}px Cinzel, Georgia, 'Myanmar Text', serif`;
    }
    g.fillText(c.title, bx + 34 * s, by + 88 * s);
    g.globalAlpha = 1;
  }

  // end card
  if (t >= outroStart && total > BRAND.outroSeconds + BRAND.introSeconds) {
    const a = ease((t - outroStart) / 0.5);
    g.fillStyle = `rgba(18,20,26,${0.72 * a})`;
    g.fillRect(0, 0, W, H);
    g.globalAlpha = a;
    const cy = H * (vertical ? 0.46 : 0.55);
    drawEmblem(g, W / 2, cy - 120 * s, 56 * s, a);
    g.textAlign = "center";
    g.fillStyle = BRAND.paper;
    g.font = `700 ${Math.round(72 * s)}px Cinzel, Georgia, serif`;
    g.fillText(BRAND.name, W / 2, cy);
    g.fillStyle = BRAND.gold;
    g.font = lang === "my" ? `600 ${Math.round(40 * s)}px 'Myanmar Text', 'Noto Sans Myanmar', sans-serif` : `600 ${Math.round(40 * s)}px Oswald, sans-serif`;
    const line = lang === "my" ? "နောက်ထပ် စစ်ပွဲ ဇာတ်လမ်းတွေအတွက် Follow လုပ်ထားပါ" : clip ? "FULL STORY ON YOUTUBE · BATTLE ATLAS" : "SUBSCRIBE FOR THE NEXT TURNING POINT";
    g.fillText(line, W / 2, cy + 80 * s);
    g.globalAlpha = 1;
  }
  g.restore();
}

// Chapter start times from the storyboard (a chapter starts at the shot of its narration line).
export function chapterTimes(board) {
  const chapters = Array.isArray(board.chapters) ? board.chapters : [];
  return chapters
    .map((c) => {
      const has = (s) => (Array.isArray(s.lines) ? s.lines[0] <= c.line && c.line <= s.lines[1] : s.number === c.line);
      const shot = board.shots.find(has) ?? board.shots.find((s) => s.number >= c.line);
      return shot ? { title: String(c.title).slice(0, 80), start: shot.start } : null;
    })
    .filter(Boolean);
}
