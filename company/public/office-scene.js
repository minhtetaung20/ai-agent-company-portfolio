import * as THREE from "/vendor/three.module.js";

// Live office v6: the company is one glass tower in the middle of a New York-style downtown. Light, sun,
// moon, stars, snow and what people wear follow the time and season in Japan.
// Hover a band of floors to see the department, click it to open that floor as a cut-away model
// with its agents at work and a card of live numbers. Display only: everything shown comes from
// /office-state.json. The classic view keeps every real action.

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const narrow = () => window.matchMedia("(max-width: 820px)").matches;

const FLOOR_H = 2.4;
const TOWER = { w: 20, d: 14, floors: 52 };

// The departments, top to bottom. Floors are the tower floors each one occupies.
const DEPARTMENTS = [
  {
    id: "executive", name: "Executive Floor", from: 44, to: 51, color: "#e8c27a",
    blurb: "The owner talks to the Chief; the Chief hands work to each floor's manager and their staff do it. Two assistants keep the money and the schedule; the wall shows the whole company.",
    agents: [
      { name: "Chief", role: "Orchestrator", shirt: "#2f3a56" },
      { name: "Ledger", role: "Cost guard", shirt: "#7a5c2e" },
      { name: "Atlas", role: "Channel manager", shirt: "#3d6b5a" },
      { name: "Mia", role: "Executive assistant", shirt: "#8a3d5c" },
      { name: "Ken", role: "Finance assistant", shirt: "#3d4f8a" },
    ],
    kind: "executive",
  },
  {
    id: "scripts", name: "Script Desk", from: 35, to: 43, color: "#8fb8ff",
    blurb: "Four writers turn a topic into a fact sheet, an English narration, a shot plan and a Burmese narration.",
    agents: [
      { name: "Historian", role: "Fact sheet", shirt: "#4a5d8f" },
      { name: "Writer", role: "English narration", shirt: "#8f4a5d" },
      { name: "Planner", role: "Shot plan", shirt: "#4a8f7a" },
      { name: "Translator", role: "Burmese narration", shirt: "#8f7a4a" },
    ],
    kind: "scripts",
  },
  {
    id: "studio", name: "Video Studio", from: 26, to: 34, color: "#ff9ec4",
    blurb: "Turns each written script into a storyboard: one card per shot with its time, narration line, prompt and how it will be made. Mock only, no credits.",
    agents: [
      { name: "Director", role: "Visual director", shirt: "#6b3d6b" },
      { name: "Voice", role: "Voice producer", shirt: "#3d556b" },
      { name: "Editor", role: "Video editor", shirt: "#6b5a3d" },
    ],
    kind: "studio",
  },
  {
    id: "posting", name: "Posting Desk", from: 17, to: 25, color: "#7fe0b5",
    blurb: "Keeps the day-by-day plan for every platform and checks each video against the channel rules.",
    agents: [
      { name: "Scheduler", role: "Posting plan", shirt: "#2e6b55" },
      { name: "Checker", role: "Platform rules", shirt: "#55402e" },
    ],
    kind: "posting",
  },
  {
    id: "analytics", name: "Analytics Lab", from: 8, to: 16, color: "#ffc36b",
    blurb: "Reads each post's numbers and says what to keep and what to change.",
    agents: [
      { name: "Analyst", role: "Retention and reach", shirt: "#6b4a2e" },
      { name: "Strategist", role: "Next video ideas", shirt: "#2e4a6b" },
    ],
    kind: "analytics",
  },
];

const STATUS = {
  working: { word: "Working", color: "#f5b942" },
  needs: { word: "Needs you", color: "#ff6b6b" },
  ready: { word: "Ready", color: "#46d19a" },
  building: { word: "Being built", color: "#9aa6c4" },
  idle: { word: "Idle", color: "#9aa6c4" },
};

let state = null;

// ---------- small helpers ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function rand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function canvasTexture(w, h, paint, srgb = true) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  paint(canvas.getContext("2d"), w, h);
  const texture = new THREE.CanvasTexture(canvas);
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

// Glass facade: blue-hour glass panes with a few warm lit rooms. Returns the colour and glow maps.
function facadeTextures(seed, cols, rows, warmShare, tint = [70, 120, 200]) {
  const r = rand(seed);
  const lit = [];
  for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) lit.push(r() < warmShare ? 0.55 + r() * 0.45 : 0);
  const W = 512;
  const H = 512;
  const map = canvasTexture(W, H, (g) => {
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, `rgb(${tint[0] + 40},${tint[1] + 50},${tint[2] + 45})`);
    grad.addColorStop(1, `rgb(${tint[0]},${tint[1]},${tint[2]})`);
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    const cw = W / cols;
    const ch = H / rows;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const v = lit[y * cols + x];
        const shade = 0.85 + r() * 0.3;
        g.fillStyle = v > 0 ? `rgb(${Math.round(255 * v)},${Math.round(210 * v)},${Math.round(150 * v)})` : `rgba(${Math.round(tint[0] * shade)},${Math.round(tint[1] * shade)},${Math.round(tint[2] * shade + 20)},1)`;
        g.fillRect(x * cw + 1.5, y * ch + 2, cw - 3, ch - 4);
        if (v === 0) {
          g.fillStyle = "rgba(255,255,255,0.06)";
          g.fillRect(x * cw + 1.5, y * ch + 2, cw * 0.35, ch - 4);
        }
      }
    }
    g.fillStyle = "rgba(225,235,245,0.55)";
    for (let y = 0; y <= rows; y += 1) g.fillRect(0, y * ch - 1, W, 2);
  });
  const glow = canvasTexture(W, H, (g) => {
    g.fillStyle = "#000";
    g.fillRect(0, 0, W, H);
    const cw = W / cols;
    const ch = H / rows;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const v = lit[y * cols + x];
        if (v > 0) {
          g.fillStyle = `rgb(${Math.round(255 * v)},${Math.round(190 * v)},${Math.round(120 * v)})`;
          g.fillRect(x * cw + 1.5, y * ch + 2, cw - 3, ch - 4);
        }
      }
    }
  });
  return { map, glow };
}

function skyTexture() {
  return canvasTexture(16, 512, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "#0c2a6b");
    grad.addColorStop(0.45, "#2f63b8");
    grad.addColorStop(0.72, "#5f93d8");
    grad.addColorStop(0.86, "#9cbbe6");
    grad.addColorStop(0.93, "#e8b7c4");
    grad.addColorStop(1, "#2a4f8f");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  });
}


// ---------- Japan time, sun, moon and season ----------

// Hour of day (0-24) and month (1-12) in Japan. "?hour=13.5&month=1" on the page URL overrides them for previews.
function japanClock(now = new Date()) {
  const params = new URLSearchParams(location.search);
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", month: "numeric", hour12: false }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  let hour = (get("hour") % 24) + get("minute") / 60;
  let month = get("month");
  const ho = Number(params.get("hour"));
  const mo = Number(params.get("month"));
  if (params.has("hour") && ho >= 0 && ho < 24) hour = ho;
  if (params.has("month") && mo >= 1 && mo <= 12) month = mo;
  return { hour, month };
}

function seasonOf(month) {
  if (month === 12 || month <= 2 || month === 11) return "winter";
  if (month <= 5) return "spring";
  if (month <= 9) return "summer";
  return "autumn";
}

// Sunrise and sunset in Tokyo by season, hours.
const SUN_HOURS = { winter: [6.6, 16.6], spring: [5.4, 18.1], summer: [4.6, 18.9], autumn: [5.7, 17.2] };
const MAX_SUN = { winter: 0.55, spring: 0.95, summer: 1.25, autumn: 0.8 };

// Sun and moon directions and how much daylight there is (0 night .. 1 full day).
function skyState(hour, season) {
  const [rise, set] = SUN_HOURS[season];
  let sunAlt;
  let f;
  if (hour >= rise && hour <= set) {
    f = (hour - rise) / (set - rise);
    sunAlt = Math.sin(Math.PI * f) * MAX_SUN[season];
  } else {
    const nightLen = 24 - (set - rise);
    const g = ((hour - set + 24) % 24) / nightLen;
    f = 1 + g;
    sunAlt = -Math.sin(Math.PI * g) * 0.9;
  }
  const az = Math.PI * f;
  const sun = new THREE.Vector3(Math.cos(az) * Math.cos(sunAlt), Math.sin(sunAlt), 0.55 * Math.cos(sunAlt) + 0.2).normalize();
  const g2 = f > 1 ? f - 1 : 0;
  const moonAlt = f > 1 ? Math.sin(Math.PI * g2) * 0.85 : -0.3;
  const moon = new THREE.Vector3(Math.cos(Math.PI * g2) * Math.cos(moonAlt), Math.sin(moonAlt), 0.5 * Math.cos(moonAlt) + 0.25).normalize();
  const sinAlt = Math.sin(sunAlt);
  const day = Math.max(0, Math.min(1, (sinAlt + 0.08) / 0.33));
  const golden = Math.max(0, 1 - Math.abs(sinAlt - 0.04) / 0.16) * (sinAlt > -0.12 ? 1 : 0);
  return { sun, moon, sinAlt, day, golden };
}

const SKY = {
  night: { top: "#040a1c", mid: "#0b1d45", low: "#17336b", hor: "#24467f", fog: "#16264a" },
  blue: { top: "#0c2a6b", mid: "#2f63b8", low: "#5f93d8", hor: "#e8b7c4", fog: "#5f86c6" },
  golden: { top: "#2f5aa8", mid: "#e89a6a", low: "#ffb37a", hor: "#ffd9a8", fog: "#c99a8a" },
  day: { top: "#3d7fd8", mid: "#76aeea", low: "#b3d3f2", hor: "#e2edf8", fog: "#b4cbe4" },
};

function mixPalette(a, b, t) {
  const out = {};
  for (const key of Object.keys(a)) out[key] = new THREE.Color(a[key]).lerp(new THREE.Color(b[key]), t);
  return out;
}

function paletteFor(state) {
  const e = state.sinAlt;
  if (e < -0.25) return mixPalette(SKY.night, SKY.night, 0);
  if (e < -0.06) return mixPalette(SKY.night, SKY.blue, (e + 0.25) / 0.19);
  if (e < 0.06) return mixPalette(SKY.blue, SKY.golden, (e + 0.06) / 0.12);
  if (e < 0.3) return mixPalette(SKY.golden, SKY.day, (e - 0.06) / 0.24);
  return mixPalette(SKY.day, SKY.day, 0);
}

function roundSprite(inner, outer) {
  return canvasTexture(128, 128, (g, w, h) => {
    const grad = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grad.addColorStop(0, inner);
    grad.addColorStop(0.35, inner);
    grad.addColorStop(1, outer);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  });
}


// What the weather does to the scene: rain or snow and how hard, clouds, haze, snow lying on the ground, storms.
function weatherEffects(weather, season, day) {
  if (weather === null || weather === undefined) {
    const winter = season === "winter";
    return { snow: winter, rain: false, intensity: winter ? 0.22 + 0.78 * (1 - day) : 0, cloud: 0, fog: 1, groundSnow: winter, wet: false, storm: false };
  }
  const k = weather.kind;
  const rain = k === "rain" || k === "drizzle" || k === "storm";
  const snow = k === "snow";
  const amount = Math.max(weather.precipitation || 0, (weather.snowfall || 0) * 1.5);
  const intensity = snow ? Math.min(1, 0.35 + amount / 2) : rain ? Math.min(1, (k === "drizzle" ? 0.25 : 0.5) + amount / 6) : 0;
  return {
    snow,
    rain,
    intensity,
    cloud: Math.min(1, (weather.cloudCover || 0) / 100) * (k === "clear" ? 0.3 : 1),
    fog: k === "fog" ? 0.3 : rain || snow ? 0.75 : 1,
    // The winter look (snow on sidewalks, roofs and trees) stays as before; the weather adds falling rain or snow.
    groundSnow: snow || season === "winter",
    wet: rain,
    storm: k === "storm",
  };
}

// "?weather=rain" (or snow, storm, fog, cloudy, clear) on the address previews a weather without a reading.
function previewWeather() {
  const kind = new URLSearchParams(location.search).get("weather");
  if (!kind) return null;
  return { kind, label: kind, temperatureC: kind === "snow" ? -1 : 8, cloudCover: kind === "clear" ? 5 : 90, precipitation: kind === "rain" || kind === "storm" ? 3 : 0, snowfall: kind === "snow" ? 1 : 0, windKmh: 10, isDay: true };
}

// ---------- page shell ----------

const CSS = `
.tw-root{position:fixed;inset:0;overflow:hidden;background:#0b1430;color:#eef2fb;font:14px/1.45 "Segoe UI",system-ui,-apple-system,"Myanmar Text",sans-serif;-webkit-font-smoothing:antialiased}
.tw-root [hidden]{display:none!important}
.tw-root canvas{display:block;width:100%;height:100%;touch-action:none}
.tw-top{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px max(16px,env(safe-area-inset-left));pointer-events:none}
.tw-brand{display:flex;align-items:center;gap:10px;pointer-events:auto}
.tw-mark{width:30px;height:30px;border-radius:50%;border:1.5px solid rgba(255,255,255,.85);display:grid;place-items:center;font-weight:700;font-size:12px;letter-spacing:.04em}
.tw-brand b{display:block;font-size:13px;letter-spacing:.18em;text-transform:uppercase;font-weight:600}
.tw-brand span{display:block;font-size:11px;opacity:.75;letter-spacing:.08em;text-transform:uppercase}
.tw-nav{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;pointer-events:auto}
.tw-nav a{color:#fff;text-decoration:none;font-size:12px;letter-spacing:.08em;text-transform:uppercase;padding:7px 12px;border-radius:999px;background:rgba(10,18,40,.35);border:1px solid rgba(255,255,255,.25);backdrop-filter:blur(8px)}
.tw-nav a:hover{background:rgba(255,255,255,.18)}
.tw-dir{position:absolute;left:max(16px,env(safe-area-inset-left));top:50%;transform:translateY(-50%);display:grid;gap:6px;pointer-events:auto}
.tw-dir button{all:unset;cursor:pointer;display:flex;align-items:center;gap:10px;padding:8px 12px 8px 8px;border-radius:12px;background:rgba(10,18,40,.42);border:1px solid rgba(255,255,255,.16);backdrop-filter:blur(10px);min-width:190px;transition:background .2s,transform .2s}
.tw-dir button:hover,.tw-dir button.hot{background:rgba(255,255,255,.2);transform:translateX(4px)}
.tw-dir button:focus-visible{outline:2px solid #fff;outline-offset:2px}
.tw-fl{font-weight:700;font-size:12px;width:38px;text-align:center;padding:4px 0;border-radius:8px;background:rgba(255,255,255,.12)}
.tw-dir small{display:block;font-size:11px;opacity:.72}
.tw-dot{width:8px;height:8px;border-radius:50%;flex:none;margin-left:auto}
.tw-tip{position:absolute;pointer-events:none;transform:translate(14px,-50%);background:rgba(255,255,255,.94);color:#16203a;border-radius:10px;padding:8px 12px;box-shadow:0 10px 30px rgba(0,0,0,.25);white-space:nowrap;font-size:13px;transition:opacity .15s}
.tw-tip b{display:block;font-size:14px}
.tw-hint{position:absolute;left:50%;bottom:max(18px,env(safe-area-inset-bottom));transform:translateX(-50%);font-size:12px;letter-spacing:.06em;opacity:.8;background:rgba(10,18,40,.4);padding:6px 14px;border-radius:999px;backdrop-filter:blur(8px);pointer-events:none;white-space:nowrap}
.tw-card{position:absolute;right:max(16px,env(safe-area-inset-right));top:72px;bottom:20px;width:min(360px,calc(100% - 32px));display:flex;flex-direction:column;background:rgba(14,20,40,.82);border:1px solid rgba(255,255,255,.12);border-radius:18px;backdrop-filter:blur(16px);box-shadow:0 20px 60px rgba(0,0,0,.35);overflow:hidden;transition:opacity .35s,transform .35s}
.tw-card[hidden]{display:none}
.tw-card header{padding:18px 18px 12px;border-bottom:1px solid rgba(255,255,255,.08)}
.tw-card h2{margin:2px 0 6px;font-size:20px;font-weight:600;letter-spacing:-.01em}
.tw-eyebrow{font-size:11px;letter-spacing:.16em;text-transform:uppercase;opacity:.7}
.tw-card p{margin:0;opacity:.82}
.tw-body{padding:14px 18px 18px;overflow:auto;display:grid;gap:16px;align-content:start}
.tw-body h3{margin:0 0 8px;font-size:11px;letter-spacing:.14em;text-transform:uppercase;opacity:.65;font-weight:600}
.tw-list{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.tw-list li{display:grid;gap:1px;padding:9px 11px;border-radius:10px;background:rgba(255,255,255,.05)}
.tw-list .row{display:flex;align-items:center;gap:8px}
.tw-list small{opacity:.7}
.tw-list a{color:#9cc0ff}
.tw-pill{font-size:11px;padding:1px 8px;border-radius:999px;background:rgba(255,255,255,.1);white-space:nowrap}
.tw-stat{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.tw-stat div{padding:10px;border-radius:10px;background:rgba(255,255,255,.05)}
.tw-stat b{display:block;font-size:18px}
.tw-stat small{opacity:.7;font-size:11px}
.tw-talk{display:block;text-align:center;padding:12px;border-radius:12px;background:#e8c27a;color:#1a1408;font-weight:700;text-decoration:none}
.tw-back{all:unset;position:absolute;left:max(16px,env(safe-area-inset-left));top:72px;cursor:pointer;padding:9px 16px;border-radius:999px;background:rgba(255,255,255,.92);color:#16203a;font-weight:600;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.25)}
.tw-back:focus-visible{outline:2px solid #fff;outline-offset:3px}
.tw-tags{position:absolute;inset:0;pointer-events:none}
.tw-tag{position:absolute;transform:translate(-50%,-100%);font-size:11px;font-weight:600;white-space:nowrap;padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.92);color:#16203a;box-shadow:0 4px 12px rgba(0,0,0,.2);display:flex;align-items:center;gap:5px}
.tw-tag i{width:7px;height:7px;border-radius:50%;display:inline-block}
.tw-fade{position:absolute;inset:0;background:#0b1430;opacity:0;pointer-events:none;transition:opacity .45s}
.tw-fade.on{opacity:1}
@media (max-width:820px){
 .tw-dir{top:auto;bottom:56px;transform:none;left:16px;right:16px;grid-auto-flow:column;grid-auto-columns:max-content;overflow-x:auto;padding-bottom:4px}
 .tw-dir button{min-width:0}
 .tw-dir small{display:none}
 .tw-card{top:auto;bottom:16px;height:46%;width:calc(100% - 32px)}
 .tw-back{top:64px}
 .tw-hint{display:none}
 .tw-nav a{padding:6px 10px;font-size:11px}
 .tw-brand span,.tw-brand b{display:none}
}
@media (prefers-reduced-motion:reduce){.tw-root *{transition:none!important}}
`;

// ---------- the city (tower view) ----------

function buildCity() {
  const scene = new THREE.Scene();
  const skyCanvas = document.createElement("canvas");
  skyCanvas.width = 16;
  skyCanvas.height = 512;
  const skyTex = new THREE.CanvasTexture(skyCanvas);
  skyTex.colorSpace = THREE.SRGBColorSpace;
  scene.background = skyTex;
  scene.fog = new THREE.Fog("#5f86c6", 260, 820);

  const hemi = new THREE.HemisphereLight("#a9c6ff", "#1b2a4a", 1.15);
  scene.add(hemi);
  const sunLight = new THREE.DirectionalLight("#fff1dc", 0);
  const moonLight = new THREE.DirectionalLight("#b8ccff", 0.9);
  scene.add(sunLight, moonLight);
  // Sun, moon and stars sit far out and ignore the haze.
  const sunDisc = new THREE.Sprite(new THREE.SpriteMaterial({ map: roundSprite("rgba(255,250,235,1)", "rgba(255,200,120,0)"), fog: false, depthWrite: false, transparent: true }));
  sunDisc.scale.set(150, 150, 1);
  const moonDisc = new THREE.Sprite(new THREE.SpriteMaterial({ map: roundSprite("rgba(240,244,255,1)", "rgba(160,190,255,0)"), fog: false, depthWrite: false, transparent: true }));
  moonDisc.scale.set(80, 80, 1);
  scene.add(sunDisc, moonDisc);
  const starPos = [];
  const sr = rand(31);
  for (let i = 0; i < 900; i += 1) {
    const a = sr() * Math.PI * 2;
    const el = 0.12 + sr() * 1.3;
    starPos.push(Math.cos(a) * Math.cos(el) * 1500, Math.sin(el) * 1500, Math.sin(a) * Math.cos(el) * 1500);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.Float32BufferAttribute(starPos, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: "#ffffff", size: 2.2, sizeAttenuation: false, fog: false, transparent: true, depthWrite: false }));
  scene.add(stars);

  const city = new THREE.Group();

  // Hero tower.
  const tower = new THREE.Group();
  const height = TOWER.floors * FLOOR_H;
  const front = facadeTextures(7, 12, TOWER.floors, 0.07, [70, 125, 205]);
  const side = facadeTextures(11, 8, TOWER.floors, 0.05, [58, 105, 185]);
  const glassFront = new THREE.MeshStandardMaterial({ map: front.map, emissiveMap: front.glow, emissive: "#ffffff", emissiveIntensity: 1.1, roughness: 0.18, metalness: 0.35 });
  const glassSide = new THREE.MeshStandardMaterial({ map: side.map, emissiveMap: side.glow, emissive: "#ffffff", emissiveIntensity: 1.1, roughness: 0.2, metalness: 0.35 });
  const top = new THREE.MeshStandardMaterial({ color: "#d9e2ee", roughness: 0.6 });
  const core = new THREE.Mesh(new THREE.BoxGeometry(TOWER.w, height, TOWER.d), [glassSide, glassSide, top, top, glassFront, glassFront]);
  core.position.y = height / 2;
  tower.add(core);

  // White slab edges on every floor, like balconies.
  const slabMat = new THREE.MeshStandardMaterial({ color: "#f2f5fa", roughness: 0.55 });
  const slabs = new THREE.InstancedMesh(new THREE.BoxGeometry(TOWER.w + 0.9, 0.22, TOWER.d + 0.9), slabMat, TOWER.floors);
  const m = new THREE.Matrix4();
  for (let i = 0; i < TOWER.floors; i += 1) {
    m.makeTranslation(0, (i + 1) * FLOOR_H - 0.11, 0);
    slabs.setMatrixAt(i, m);
  }
  tower.add(slabs);

  // Vertical fins on the front corners and a crown.
  const finMat = new THREE.MeshStandardMaterial({ color: "#e8eef6", roughness: 0.5 });
  for (const x of [-TOWER.w / 2 - 0.2, TOWER.w / 2 + 0.2]) {
    for (const z of [-TOWER.d / 2 - 0.2, TOWER.d / 2 + 0.2]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.5, height + 4, 0.5), finMat);
      fin.position.set(x, (height + 4) / 2, z);
      tower.add(fin);
    }
  }
  const crown = new THREE.Mesh(new THREE.BoxGeometry(TOWER.w - 3, 5, TOWER.d - 3), new THREE.MeshStandardMaterial({ color: "#cdd8e6", roughness: 0.4, emissive: "#ffe2b0", emissiveIntensity: 0.15 }));
  crown.position.y = height + 2.5;
  tower.add(crown);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12), new THREE.MeshBasicMaterial({ color: "#ff5a5a" }));
  beacon.position.y = height + 9;
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.25, 4, 8), finMat);
  mast.position.y = height + 7;
  tower.add(mast, beacon);

  // Lobby podium with warm light.
  // Lobby: two storeys of warm-lit glass with a white canopy.
  const lobbyTex = canvasTexture(512, 128, (g, w, h) => {
    g.fillStyle = "#2a2f3c";
    g.fillRect(0, 0, w, h);
    for (let x = 4; x < w; x += 42) {
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, "#ffe3b8");
      grad.addColorStop(1, "#d79a5a");
      g.fillStyle = grad;
      g.fillRect(x, 8, 36, h - 16);
    }
  });
  const lobbyMat = new THREE.MeshStandardMaterial({ map: lobbyTex, emissiveMap: lobbyTex, emissive: "#ffffff", emissiveIntensity: 0.55, roughness: 0.3 });
  const podium = new THREE.Mesh(new THREE.BoxGeometry(TOWER.w + 8, 6, TOWER.d + 8), [lobbyMat, lobbyMat, new THREE.MeshStandardMaterial({ color: "#e6ebf2", roughness: 0.6 }), lobbyMat, lobbyMat, lobbyMat]);
  podium.position.y = 3;
  tower.add(podium);
  city.add(tower);

  // Department hover zones.
  const zones = [];
  for (const dept of DEPARTMENTS) {
    const y0 = (dept.from - 1) * FLOOR_H;
    const y1 = dept.to * FLOOR_H;
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(TOWER.w + 1.6, y1 - y0, TOWER.d + 1.6),
      new THREE.MeshBasicMaterial({ color: dept.color, transparent: true, opacity: 0, depthWrite: false }),
    );
    box.position.y = (y0 + y1) / 2;
    box.userData.dept = dept;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), new THREE.LineBasicMaterial({ color: dept.color, transparent: true, opacity: 0 }));
    box.add(edges);
    box.userData.edges = edges;
    tower.add(box);
    zones.push(box);
  }

  // Downtown around the tower: a full street grid with offices, apartments, shops, parks, traffic and people.
  const town = buildDowntown(seasonOf(japanClock().month));
  const glowMats = [
    { mat: glassFront, base: 1.1 },
    { mat: glassSide, base: 1.1 },
    { mat: lobbyMat, base: 0.55 },
    ...town.glowMats,
  ];
  city.add(town.group);

  scene.add(city);
  const discs = { sun: { arc: 0, elev: 0 }, moon: { arc: 0, elev: 0 } };
  const up = new THREE.Vector3(0, 1, 0);
  // Sun and moon stay fixed in the sky (they do not follow the camera). They sit beyond the city on the
  // side the default view faces, crossing from east to west through the day.
  const SKY_FORWARD = new THREE.Vector3(0.52, 0, -0.85).normalize();
  const SKY_RIGHT = new THREE.Vector3(-SKY_FORWARD.z, 0, SKY_FORWARD.x);
  const SKY_ORIGIN = new THREE.Vector3(0, 60, 0);
  function placeDiscs() {
    for (const [disc, d] of [[sunDisc, discs.sun], [moonDisc, discs.moon]]) {
      const dir = SKY_FORWARD.clone().add(SKY_RIGHT.clone().multiplyScalar(-d.arc * 0.42)).add(up.clone().multiplyScalar(0.1 + d.elev * 0.05)).normalize();
      disc.position.copy(SKY_ORIGIN).addScaledVector(dir, 1400);
    }
  }

  // Re-lights the whole city for the hour and season in Japan, and the live weather where the laptop is.
  // Without a weather reading the season decides (winter: snow, heavier at night).
  function setTime(hour, season, weather = null) {
    const st = skyState(hour, season);
    const pal = paletteFor(st);
    const w = weatherEffects(weather, season, st.day);
    if (w.cloud > 0) {
      const grey = st.day > 0.4 ? new THREE.Color("#9aa4b2") : new THREE.Color("#141a26");
      for (const key of Object.keys(pal)) pal[key].lerp(grey, w.cloud * 0.75);
    }
    const g = skyCanvas.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, `#${pal.top.getHexString()}`);
    grad.addColorStop(0.45, `#${pal.mid.getHexString()}`);
    grad.addColorStop(0.78, `#${pal.low.getHexString()}`);
    grad.addColorStop(0.93, `#${pal.hor.getHexString()}`);
    grad.addColorStop(1, `#${pal.low.getHexString()}`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 16, 512);
    skyTex.needsUpdate = true;
    scene.fog.color.copy(pal.fog);
    scene.fog.near = 260 * w.fog;
    scene.fog.far = 820 * w.fog;
    const d = st.day;
    hemi.intensity = (0.75 + 0.95 * d) * (1 - 0.2 * w.cloud);
    hemi.color.set("#6f88c8").lerp(new THREE.Color("#e4efff"), d);
    hemi.groundColor.set("#1b2a4a").lerp(new THREE.Color(w.groundSnow ? "#9aa6b8" : "#6d7686"), d);
    sunLight.intensity = 2.4 * d * (1 - 0.7 * w.cloud);
    sunLight.color.set("#fff4e2").lerp(new THREE.Color("#ffa060"), st.golden * 0.8);
    sunLight.position.copy(st.sun).multiplyScalar(400);
    moonLight.intensity = 0.95 * (1 - d);
    moonLight.position.copy(st.moon.y > 0 ? st.moon : new THREE.Vector3(-0.3, 0.8, 0.4)).multiplyScalar(400);
    // The discs are placed in the sky in front of the viewer each frame (see placeDiscs): east to west across
    // the view through the day, higher at noon. The light itself comes from the viewer's side so facades are lit.
    discs.sun = { arc: st.sun.x, elev: Math.max(0, st.sinAlt) };
    discs.moon = { arc: st.moon.x, elev: Math.max(0, st.moon.y) };
    placeDiscs();
    sunDisc.visible = st.sinAlt > -0.05 && w.cloud < 0.75;
    sunDisc.material.opacity = 1 - w.cloud * 0.8;
    sunDisc.material.color.set("#ffffff").lerp(new THREE.Color("#ff9a50"), st.golden);

    moonDisc.visible = st.moon.y > 0.02 && d < 0.6 && w.cloud < 0.75;
    stars.material.opacity = Math.pow(1 - d, 3) * 0.9 * (1 - w.cloud);
    stars.visible = d < 0.5 && w.cloud < 0.6;
    for (const item of glowMats) item.mat.emissiveIntensity = item.base * (0.1 + 0.9 * (1 - d));
    town.setDaylight(d);
    town.setWeather(w);
    lightning = w.storm;
    return { ...st, weather: w };
  }

  let lightning = false;
  let flash = 0;
  // Thunderstorms: now and then a white flash lights the whole sky.
  function weatherTick(dt) {
    if (!lightning || reduceMotion) return;
    if (flash <= 0 && Math.random() < dt * 0.08) flash = 0.25;
    if (flash > 0) {
      flash -= dt;
      hemi.intensity += flash > 0.12 ? 2.5 : -2.5;
      hemi.intensity = Math.max(0.3, Math.min(4, hemi.intensity));
    }
  }

  return { scene, zones, beacon, towerHeight: height, street: town, setTime, weatherTick };
}

// ---------- downtown ----------

const BLOCK = 58;
const ROAD = 18;
const PITCH = BLOCK + ROAD;
const GRID = 5;
const EDGE = GRID * PITCH + PITCH / 2;

function shopTexture(seed) {
  const r = rand(seed);
  const signs = ["#ff5a5f", "#ffb400", "#00a699", "#7b61ff", "#ff7a00", "#2ec4b6", "#e63946", "#f4d35e"];
  return canvasTexture(512, 64, (g, w, h) => {
    g.fillStyle = "#1d2230";
    g.fillRect(0, 0, w, h);
    let x = 0;
    while (x < w) {
      const sw = 70 + r() * 90;
      const sign = signs[Math.floor(r() * signs.length)];
      g.fillStyle = sign;
      g.fillRect(x + 3, 4, sw - 6, 13);
      g.fillStyle = "rgba(255,255,255,0.85)";
      for (let k = 0; k < 4; k += 1) g.fillRect(x + 10 + k * ((sw - 26) / 4), 8, (sw - 40) / 5, 4);
      const grad = g.createLinearGradient(0, 20, 0, h);
      grad.addColorStop(0, "#ffe2b0");
      grad.addColorStop(1, "#e0a060");
      g.fillStyle = grad;
      g.fillRect(x + 4, 22, sw - 8, h - 26);
      g.fillStyle = "rgba(40,30,20,0.35)";
      g.fillRect(x + sw / 2 - 1, 22, 2, h - 26);
      x += sw;
    }
  });
}

function buildDowntown(season = "winter") {
  const winter = season === "winter";
  const group = new THREE.Group();
  const r = rand(1234);
  const m = new THREE.Matrix4();
  const q0 = new THREE.Quaternion();
  const flatQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
  const one = new THREE.Vector3(1, 1, 1);

  // Ground: asphalt everywhere, then a sidewalk slab on every block.
  // In winter the streets are wet and dusted with snow; sidewalks, lawns and roofs are white.
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(EDGE * 2 + 1400, EDGE * 2 + 1400), new THREE.MeshStandardMaterial({ color: "#1a1f2b", roughness: 0.95 }));
  ground.rotation.x = -Math.PI / 2;
  group.add(ground);

  const walkMat = new THREE.MeshStandardMaterial({ color: "#4a5165", roughness: 0.95 });
  const lawnMat = new THREE.MeshStandardMaterial({ color: season === "autumn" ? "#6b6a3b" : "#2f5a3b", roughness: 1 });
  const plazaMat = new THREE.MeshStandardMaterial({ color: "#6b7389", roughness: 0.8 });
  const blocks = [];
  for (let i = -GRID; i <= GRID; i += 1) {
    for (let j = -GRID; j <= GRID; j += 1) {
      const cx = i * PITCH;
      const cz = j * PITCH;
      const d = Math.hypot(i, j);
      let kind = "office";
      if (i === 0 && j === 0) kind = "tower";
      else if ((i === -2 && j === 1) || (i === 3 && j === -2) || (i === 1 && j === 3) || (i === -4 && j === -3)) kind = "park";
      else if (d < 1.5) kind = r() < 0.6 ? "shops" : "homes";
      else if (d > 3.2 && r() < 0.5) kind = "homes";
      else if (r() < 0.2) kind = "shops";
      blocks.push({ i, j, cx, cz, kind, d });
      const slab = new THREE.Mesh(new THREE.BoxGeometry(BLOCK, 0.3, BLOCK), kind === "tower" ? plazaMat : walkMat);
      slab.position.set(cx, 0.15, cz);
      slab.receiveShadow = true;
      group.add(slab);
      if (kind === "park") {
        const lawn = new THREE.Mesh(new THREE.PlaneGeometry(BLOCK - 8, BLOCK - 8), lawnMat);
        lawn.rotation.x = -Math.PI / 2;
        lawn.position.set(cx, 0.32, cz);
        group.add(lawn);
        for (const rot of [0, Math.PI / 2]) {
          const path = new THREE.Mesh(new THREE.PlaneGeometry(BLOCK - 8, 3), plazaMat);
          path.rotation.set(-Math.PI / 2, 0, rot);
          path.position.set(cx, 0.33, cz);
          group.add(path);
        }
        const fountain = new THREE.Mesh(new THREE.CylinderGeometry(4, 4.4, 0.8, 32), new THREE.MeshStandardMaterial({ color: "#8e98ad", roughness: 0.6 }));
        fountain.position.set(cx, 0.6, cz);
        const pool = new THREE.Mesh(new THREE.CircleGeometry(3.5, 32), new THREE.MeshStandardMaterial({ color: "#3d6fb5", emissive: "#2a5aa8", emissiveIntensity: 0.4, roughness: 0.1 }));
        pool.rotation.x = -Math.PI / 2;
        pool.position.set(cx, 1.02, cz);
        group.add(fountain, pool);
      }
    }
  }

  // Buildings. Facade textures are shared; each building gets its own repeat so windows keep their size.
  const tints = [[48, 78, 140], [62, 92, 150], [40, 64, 118], [78, 96, 132], [56, 80, 128]];
  const glassSets = tints.map((tint, i) => facadeTextures(300 + i, 8, 16, 0.12, tint));
  const brickSets = [[120, 72, 56], [138, 96, 70], [104, 84, 76]].map((tint, i) => facadeTextures(400 + i, 6, 10, 0.28, tint));
  const shopSets = [0, 1, 2, 3].map((i) => shopTexture(500 + i));
  const roofMat = new THREE.MeshStandardMaterial({ color: "#2c3448", roughness: 0.9 });
  const capMat = new THREE.MeshStandardMaterial({ color: "#56607a", roughness: 0.7 });
  const awningCols = ["#c0392b", "#16a085", "#2c3e50", "#d35400", "#8e44ad", "#27ae60"];
  const facadeCache = new Map();
  const facadeMat = (set, w, h, key) => {
    const rx = Math.max(1, Math.round(w / 12));
    const ry = Math.max(1, Math.round(h / 40));
    const id = `${key}-${rx}-${ry}`;
    if (!facadeCache.has(id)) {
      const map = set.map.clone();
      const glow = set.glow.clone();
      for (const t of [map, glow]) {
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.RepeatWrapping;
        t.repeat.set(rx, ry);
        t.needsUpdate = true;
      }
      facadeCache.set(id, new THREE.MeshStandardMaterial({ map, emissiveMap: glow, emissive: "#ffffff", emissiveIntensity: 0.75, roughness: 0.35, metalness: 0.15 }));
    }
    return facadeCache.get(id);
  };
  const shopMatCache = shopSets.map((tex) => new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: "#ffffff", emissiveIntensity: 0.65, roughness: 0.5 }));

  // Far towers sit deep in the haze; their lit windows are added afterwards as scattered points (see below).
  const farBoxes = [];
  const building = (x, z, w, d, h, kind) => {
    if (Math.hypot(x, z) > 280) farBoxes.push([x, z, w, d, h]);
    const sets = kind === "homes" ? brickSets : glassSets;
    const si = Math.floor(r() * sets.length);
    const mat = facadeMat(sets[si], Math.max(w, d), h, `${kind}${si}`);
    const shopH = kind === "office" && h < 30 ? 0 : 5;
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h - shopH, d), [mat, mat, roofMat, roofMat, mat, mat]);
    body.position.set(x, shopH + (h - shopH) / 2, z);
    group.add(body);
    if (shopH > 0) {
      const shop = shopMatCache[Math.floor(r() * shopMatCache.length)];
      const base = new THREE.Mesh(new THREE.BoxGeometry(w + 0.6, shopH, d + 0.6), [shop, shop, capMat, capMat, shop, shop]);
      base.position.set(x, shopH / 2, z);
      group.add(base);
      if (kind !== "office" || r() < 0.5) {
        const awning = new THREE.Mesh(new THREE.BoxGeometry(w + 2.4, 0.25, d + 2.4), new THREE.MeshStandardMaterial({ color: awningCols[Math.floor(r() * awningCols.length)], roughness: 0.8 }));
        awning.position.set(x, shopH + 0.1, z);
        group.add(awning);
      }
    }
    // Roof details: a cap, water tanks on brick buildings, plant boxes and spires on tall towers.
    const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.4, 0.6, d + 0.4), capMat);
    cap.position.set(x, h + 0.3, z);
    group.add(cap);
    if (kind === "homes" && r() < 0.7) {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.3, 2.4, 12), new THREE.MeshStandardMaterial({ color: "#6b4a34", roughness: 0.9 }));
      tank.position.set(x + (r() - 0.5) * w * 0.5, h + 2.4, z + (r() - 0.5) * d * 0.5);
      group.add(tank);
    } else if (h > 70) {
      const box2 = new THREE.Mesh(new THREE.BoxGeometry(w * 0.6, 4, d * 0.6), roofMat);
      box2.position.set(x, h + 2, z);
      group.add(box2);
      if (h > 110 && r() < 0.5) {
        const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.9, h * 0.16, 6), capMat);
        spire.position.set(x, h + 4 + h * 0.08, z);
        group.add(spire);
      }
    }
  };

  const treeSpots = [];
  const nearRng = rand(9090);
  for (const b of blocks) {
    const inner = BLOCK - 8;
    if (b.kind === "tower") {
      // Plaza: trees in planters along the edges and benches facing the lobby.
      for (let t = -BLOCK / 2 + 5; t <= BLOCK / 2 - 5; t += 8) {
        for (const e of [-1, 1]) {
          if (Math.abs(t) > 16) {
            treeSpots.push([b.cx + t, b.cz + e * (BLOCK / 2 - 4), 1]);
            treeSpots.push([b.cx + e * (BLOCK / 2 - 4), b.cz + t, 1]);
          }
        }
      }
      for (const [bx, bz] of [[-12, 20], [12, 20], [-20, 12], [20, 12], [-12, -20], [12, -20]]) {
        const bench = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.5, 0.7), new THREE.MeshStandardMaterial({ color: "#8a6a4a", roughness: 0.8 }));
        bench.position.set(b.cx + bx, 0.55, b.cz + bz);
        group.add(bench);
      }
      continue;
    }
    if (b.kind === "park") {
      for (let k = 0; k < 26; k += 1) {
        const tx = b.cx + (r() - 0.5) * (inner - 4);
        const tz = b.cz + (r() - 0.5) * (inner - 4);
        if (Math.abs(tx - b.cx) < 3 || Math.abs(tz - b.cz) < 3 || Math.hypot(tx - b.cx, tz - b.cz) < 7) continue;
        treeSpots.push([tx, tz, 1.3 + r() * 0.6]);
      }
      continue;
    }
    // Heights: lower right next to the company tower so it stands out, taller further out.
    // Low around the company tower so it is never hidden, rising to a dense skyline further out.
    const ring = b.d < 1.5 ? 0 : b.d < 2.5 ? 1 : b.d < 4 ? 2 : 3;
    const maxH = b.kind === "shops" ? 12 + r() * 12 : b.kind === "homes" ? [18, 26, 34, 40][ring] + r() * 14 : [24, 36, 50, 70][ring] + r() * [10, 24, 45, 140][ring];
    const split = r() < 0.5 ? 2 : 1;
    const splitZ = r() < 0.6 ? 2 : 1;
    const pw = inner / split;
    const pd = inner / splitZ;
    for (let a = 0; a < split; a += 1) {
      for (let c = 0; c < splitZ; c += 1) {
        const x = b.cx - inner / 2 + pw * (a + 0.5);
        const z = b.cz - inner / 2 + pd * (c + 0.5);
        let h = Math.max(10, maxH * (0.6 + r() * 0.4));
        // Right around the company tower: mid-rise neighbours about half its height. A separate
        // random stream keeps every other building in the city exactly as it was.
        if (ring === 0) h = 46 + nearRng() * 22;
        building(x, z, pw - 3 - r() * 4, pd - 3 - r() * 4, h, b.kind);
      }
    }
  }

  // Far skyline beyond the grid so the city never ends at an edge.
  for (let k = 0; k < 70; k += 1) {
    const ang = (k / 70) * Math.PI * 2 + r() * 0.05;
    const rad = EDGE + 120 + r() * 260;
    const w = 20 + r() * 30;
    building(Math.cos(ang) * rad, Math.sin(ang) * rad, w, w * (0.7 + r() * 0.6), 60 + r() * 120, "office");
  }

  // Street trees along every block edge near the centre, plus the park trees.
  const streetLines = [];
  for (let k = -GRID; k < GRID; k += 1) streetLines.push(k * PITCH + PITCH / 2);
  const sideOff = BLOCK / 2 - 1.6;
  for (const b of blocks) {
    if (b.d > 3.6 || b.kind === "park") continue;
    for (let t = -BLOCK / 2 + 6; t <= BLOCK / 2 - 6; t += 9) {
      treeSpots.push([b.cx + t, b.cz + sideOff, 0.8 + r() * 0.3]);
      treeSpots.push([b.cx + t, b.cz - sideOff, 0.8 + r() * 0.3]);
      treeSpots.push([b.cx + sideOff, b.cz + t, 0.8 + r() * 0.3]);
      treeSpots.push([b.cx - sideOff, b.cz + t, 0.8 + r() * 0.3]);
    }
  }
  const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.16, 0.24, 3.2, 6), new THREE.MeshStandardMaterial({ color: "#4a3a2e", roughness: 1 }), treeSpots.length);
  const crowns = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1.4, 1), new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.95, flatShading: true }), treeSpots.length * 3);
  const c = new THREE.Color();
  treeSpots.forEach(([x, z, sc], i) => {
    m.compose(new THREE.Vector3(x, 1.9 * sc, z), q0, new THREE.Vector3(sc, sc, sc));
    trunks.setMatrixAt(i, m);
    for (let k = 0; k < 3; k += 1) {
      const ox = (r() - 0.5) * 1.4 * sc;
      const oz = (r() - 0.5) * 1.4 * sc;
      const cs = sc * (0.85 + r() * 0.35);
      m.compose(new THREE.Vector3(x + ox, (3.6 + k * 0.7) * sc, z + oz), q0, new THREE.Vector3(cs, cs * 0.9, cs));
      crowns.setMatrixAt(i * 3 + k, m);
      if (season === "autumn" && r() < 0.6) c.setHSL(0.05 + r() * 0.08, 0.6, 0.4 + r() * 0.1);
      else c.setHSL(0.27 + r() * 0.08, 0.38 + r() * 0.15, 0.3 + r() * 0.12);
      crowns.setColorAt(i * 3 + k, c);
    }
  });
  group.add(trunks, crowns);

  // Lane paint and crosswalks.
  const paint = new THREE.MeshBasicMaterial({ color: "#c7cedc" });
  const dashes = new THREE.InstancedMesh(new THREE.PlaneGeometry(2.6, 0.2), paint, 3000);
  const stripes = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.8, 6), paint, 3000);
  let nd = 0;
  let ns = 0;
  const yaw90 = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, Math.PI / 2));
  for (const line of streetLines) {
    for (let t = -EDGE; t <= EDGE; t += 7) {
      if (streetLines.some((other) => Math.abs(other - t) < ROAD / 2 + 4)) continue;
      if (nd + 2 > 3000) break;
      m.compose(new THREE.Vector3(t, 0.05, line), flatQ, one);
      dashes.setMatrixAt(nd++, m);
      m.compose(new THREE.Vector3(line, 0.05, t), yaw90, one);
      dashes.setMatrixAt(nd++, m);
    }
    for (const other of streetLines) {
      if (Math.hypot(line, other) > 300) continue;
      for (let k = -3; k <= 3; k += 1) {
        if (ns + 4 > 3000) break;
        // Crosswalks on all four sides of the crossing.
        m.compose(new THREE.Vector3(line + k * 1.3, 0.06, other - ROAD / 2 - 3.5), flatQ, one);
        stripes.setMatrixAt(ns++, m);
        m.compose(new THREE.Vector3(line + k * 1.3, 0.06, other + ROAD / 2 + 3.5), flatQ, one);
        stripes.setMatrixAt(ns++, m);
        m.compose(new THREE.Vector3(line - ROAD / 2 - 3.5, 0.06, other + k * 1.3), yaw90, one);
        stripes.setMatrixAt(ns++, m);
        m.compose(new THREE.Vector3(line + ROAD / 2 + 3.5, 0.06, other + k * 1.3), yaw90, one);
        stripes.setMatrixAt(ns++, m);
      }
    }
  }
  dashes.count = nd;
  stripes.count = ns;
  group.add(dashes, stripes);

  // Street lamps on the sidewalks near the centre, with pools of light.
  const lampSpots = [];
  for (const line of streetLines) {
    for (let t = -300; t <= 300; t += 19) {
      if (streetLines.some((other) => Math.abs(other - t) < ROAD / 2 + 2)) continue;
      lampSpots.push([t, line - ROAD / 2 - 1], [t, line + ROAD / 2 + 1], [line - ROAD / 2 - 1, t], [line + ROAD / 2 + 1, t]);
    }
  }
  const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.13, 6, 6), new THREE.MeshStandardMaterial({ color: "#2b3142", roughness: 0.6 }), lampSpots.length);
  const heads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.35, 10, 8), new THREE.MeshBasicMaterial({ color: "#ffd59a" }), lampSpots.length);
  const pools = new THREE.InstancedMesh(new THREE.CircleGeometry(3.2, 20), new THREE.MeshBasicMaterial({ color: "#ffcf8a", transparent: true, opacity: 0.1, depthWrite: false }), lampSpots.length);
  lampSpots.forEach(([x, z], i) => {
    m.makeTranslation(x, 3, z);
    poles.setMatrixAt(i, m);
    m.makeTranslation(x, 6.1, z);
    heads.setMatrixAt(i, m);
    m.compose(new THREE.Vector3(x, 0.35, z), flatQ, one);
    pools.setMatrixAt(i, m);
  });
  group.add(poles, heads, pools);

  // Traffic on every street, both ways, two lanes each.
  const CARS = 170;
  const bodies = new THREE.InstancedMesh(new THREE.BoxGeometry(4.3, 0.95, 1.85), new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.5 }), CARS);
  const cabins = new THREE.InstancedMesh(new THREE.BoxGeometry(2.3, 0.75, 1.65), new THREE.MeshStandardMaterial({ color: "#1b2233", roughness: 0.15, metalness: 0.6 }), CARS);
  const fronts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 0.22, 1.5), new THREE.MeshBasicMaterial({ color: "#fff6d8" }), CARS);
  const backs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 0.18, 1.5), new THREE.MeshBasicMaterial({ color: "#ff3b3b" }), CARS);
  const paints = ["#e8e8ec", "#1d1f26", "#8a1f2b", "#2a4f8f", "#b9bcc6", "#3d4a3d", "#f4f4f4", "#5b6170"];
  const cars = [];
  for (let i = 0; i < CARS; i += 1) {
    const line = streetLines[Math.floor(r() * streetLines.length)];
    const axis = r() < 0.5 ? "x" : "z";
    const dir = r() < 0.5 ? 1 : -1;
    const lane = line + dir * (r() < 0.5 ? 2.4 : 6.2);
    cars.push({ axis, lane, dir, pos: -EDGE + r() * EDGE * 2, speed: 8 + r() * 8 });
    c.set(r() < 0.3 ? "#f2c230" : paints[Math.floor(r() * paints.length)]);
    bodies.setColorAt(i, c);
  }
  group.add(bodies, cabins, fronts, backs);

  // People on the sidewalks.
  const WALKERS = 320;
  const torsos = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.2, 0.55, 4, 8), new THREE.MeshStandardMaterial({ roughness: 0.9 }), WALKERS);
  const headsP = new THREE.InstancedMesh(new THREE.SphereGeometry(0.15, 10, 8), new THREE.MeshStandardMaterial({ roughness: 0.8 }), WALKERS);
  const legs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.8, 0.16), new THREE.MeshStandardMaterial({ color: "#232836", roughness: 0.9 }), WALKERS * 2);
  // Clothes follow the season: long dark coats with scarves and hats in winter, light colours in summer.
  const coats = winter
    ? ["#1f2430", "#2d3a55", "#5a2a30", "#3b3f47", "#8a6a4a", "#2f3b33", "#c2a27a", "#151821"]
    : season === "summer"
      ? ["#f4f1ea", "#9fd3e6", "#f2c4ce", "#ffe08a", "#b8e0c2", "#ffffff", "#e8a87c", "#c6d8ff"]
      : ["#c2a27a", "#2d3a55", "#7d2f3a", "#3d5c4a", "#d8d2c6", "#4b4b52", "#a3562f", "#1f2430", "#e0b04a"];
  const skins = ["#e8c4a0", "#c69472", "#8d5e3f", "#f1d2b6"];
  const walkers = [];
  const nearLines = streetLines.filter((line) => Math.abs(line) < 300);
  for (let i = 0; i < WALKERS; i += 1) {
    const line = nearLines[Math.floor(r() * nearLines.length)];
    const side = r() < 0.5 ? -1 : 1;
    walkers.push({ axis: r() < 0.5 ? "x" : "z", lane: line + side * (ROAD / 2 + 1.5 + r() * 2), pos: -300 + r() * 600, dir: r() < 0.5 ? 1 : -1, speed: 1.1 + r() * 0.6, phase: r() * 6 });
    c.set(coats[Math.floor(r() * coats.length)]);
    torsos.setColorAt(i, c);
    c.set(skins[Math.floor(r() * skins.length)]);
    headsP.setColorAt(i, c);
  }
  group.add(torsos, headsP, legs);
  const scarves = new THREE.InstancedMesh(new THREE.TorusGeometry(0.15, 0.06, 6, 12), new THREE.MeshStandardMaterial({ roughness: 1 }), WALKERS);
  const hats = new THREE.InstancedMesh(new THREE.SphereGeometry(0.165, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.5), new THREE.MeshStandardMaterial({ roughness: 1 }), WALKERS);
  const scarfCols = ["#c0392b", "#e8c547", "#f4f4f4", "#2e86c1", "#7d3c98", "#d35400"];
  for (let i = 0; i < WALKERS; i += 1) {
    c.set(scarfCols[Math.floor(r() * scarfCols.length)]);
    scarves.setColorAt(i, c);
    c.set(scarfCols[Math.floor(r() * scarfCols.length)]).multiplyScalar(0.8);
    hats.setColorAt(i, c);
  }
  scarves.visible = winter;
  hats.visible = winter;
  group.add(scarves, hats);

  // Snow: a field of flakes around the centre, falling and drifting. More at night than by day.
  const FLAKES = 7000;
  const flakePos = new Float32Array(FLAKES * 3);
  const flakeSpeed = new Float32Array(FLAKES);
  for (let i = 0; i < FLAKES; i += 1) {
    flakePos[i * 3] = (r() - 0.5) * 700;
    flakePos[i * 3 + 1] = r() * 230;
    flakePos[i * 3 + 2] = (r() - 0.5) * 700;
    flakeSpeed[i] = 1.4 + r() * 1.6;
  }
  const flakeGeo = new THREE.BufferGeometry();
  flakeGeo.setAttribute("position", new THREE.BufferAttribute(flakePos, 3));
  const snow = new THREE.Points(flakeGeo, new THREE.PointsMaterial({ color: "#ffffff", size: 1.4, map: roundSprite("rgba(255,255,255,1)", "rgba(255,255,255,0)"), transparent: true, depthWrite: false, opacity: 0.95 }));
  snow.visible = winter;
  group.add(snow);
  let flakeCount = FLAKES;

  const pos = new THREE.Vector3();
  const rot = new THREE.Quaternion();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const xAxis = new THREE.Vector3(1, 0, 0);
  const swing = new THREE.Quaternion();
  const off = new THREE.Vector3();
  const tmpV = new THREE.Vector3();

  function update(dt, t) {
    cars.forEach((car, i) => {
      car.pos += car.dir * car.speed * dt;
      if (car.pos > EDGE) car.pos = -EDGE;
      if (car.pos < -EDGE) car.pos = EDGE;
      const angle = car.axis === "x" ? (car.dir > 0 ? 0 : Math.PI) : car.dir > 0 ? -Math.PI / 2 : Math.PI / 2;
      rot.setFromAxisAngle(yAxis, angle);
      if (car.axis === "x") pos.set(car.pos, 0.75, car.lane);
      else pos.set(car.lane, 0.75, car.pos);
      m.compose(pos, rot, one);
      bodies.setMatrixAt(i, m);
      off.set(-0.2, 0.85, 0).applyQuaternion(rot);
      m.compose(tmpV.copy(pos).add(off), rot, one);
      cabins.setMatrixAt(i, m);
      off.set(2.16, 0, 0).applyQuaternion(rot);
      m.compose(tmpV.copy(pos).add(off), rot, one);
      fronts.setMatrixAt(i, m);
      off.set(-2.16, 0.1, 0).applyQuaternion(rot);
      m.compose(tmpV.copy(pos).add(off), rot, one);
      backs.setMatrixAt(i, m);
    });
    for (const mesh of [bodies, cabins, fronts, backs]) mesh.instanceMatrix.needsUpdate = true;
    walkers.forEach((w, i) => {
      w.pos += w.dir * w.speed * dt;
      if (Math.abs(w.pos) > 300) w.pos = -w.dir * 300;
      const ph = t * w.speed * 5 + w.phase;
      const bob = Math.abs(Math.sin(ph)) * 0.05;
      const face = w.axis === "x" ? (w.dir > 0 ? -Math.PI / 2 : Math.PI / 2) : w.dir > 0 ? Math.PI : 0;
      rot.setFromAxisAngle(yAxis, face);
      const x = w.axis === "x" ? w.pos : w.lane;
      const z = w.axis === "x" ? w.lane : w.pos;
      pos.set(x, 1.55 + bob, z);
      m.compose(pos, rot, one);
      torsos.setMatrixAt(i, m);
      pos.set(x, 2.16 + bob, z);
      m.compose(pos, rot, one);
      headsP.setMatrixAt(i, m);
      for (const side of [-1, 1]) {
        swing.setFromAxisAngle(xAxis, Math.sin(ph) * 0.45 * side);
        const q2 = rot.clone().multiply(swing);
        off.set(side * 0.1, -0.4, 0).applyQuaternion(q2);
        pos.set(x, 1.15 + bob, z).add(off);
        m.compose(pos, q2, one);
        legs.setMatrixAt(i * 2 + (side < 0 ? 0 : 1), m);
      }
      if (winter) {
        pos.set(x, 1.97 + bob, z);
        m.compose(pos, flatQ, one);
        scarves.setMatrixAt(i, m);
        pos.set(x, 2.2 + bob, z);
        m.compose(pos, rot, one);
        hats.setMatrixAt(i, m);
      }
    });
    for (const mesh of [torsos, headsP, legs, scarves, hats]) mesh.instanceMatrix.needsUpdate = true;
    moveUmbrellas();
    moveRain(dt);
    if (snow.visible) {
      for (let i = 0; i < flakeCount; i += 1) {
        const k = i * 3;
        flakePos[k + 1] -= flakeSpeed[i] * dt;
        flakePos[k] += Math.sin(t * 0.6 + i) * 0.4 * dt;
        if (flakePos[k + 1] < 0) flakePos[k + 1] = 230;
      }
      flakeGeo.attributes.position.needsUpdate = true;
    }
  }

  // Rain: short falling streaks.
  const DROPS = 6000;
  const dropPos = new Float32Array(DROPS * 6);
  for (let i = 0; i < DROPS; i += 1) {
    const x = (r() - 0.5) * 700;
    const y = r() * 230;
    const z = (r() - 0.5) * 700;
    dropPos.set([x, y, z, x + 0.15, y + 1.6, z], i * 6);
  }
  const dropGeo = new THREE.BufferGeometry();
  dropGeo.setAttribute("position", new THREE.BufferAttribute(dropPos, 3));
  const rain = new THREE.LineSegments(dropGeo, new THREE.LineBasicMaterial({ color: "#c9d6ea", transparent: true, opacity: 0.45, depthWrite: false }));
  rain.visible = false;
  group.add(rain);
  let dropCount = 0;
  const umbrellas = new THREE.InstancedMesh(new THREE.ConeGeometry(0.62, 0.32, 10, 1, true), new THREE.MeshStandardMaterial({ roughness: 0.6, side: THREE.DoubleSide }), WALKERS);
  const umbCols = ["#1d1f26", "#c0392b", "#2e86c1", "#f4f4f4", "#16a085", "#8e44ad"];
  for (let i = 0; i < WALKERS; i += 1) {
    c.set(umbCols[Math.floor(r() * umbCols.length)]);
    umbrellas.setColorAt(i, c);
  }
  umbrellas.visible = false;
  group.add(umbrellas);
  function moveUmbrellas() {
    if (!umbrellas.visible) return;
    walkers.forEach((w, i) => {
      const x = w.axis === "x" ? w.pos : w.lane;
      const z = w.axis === "x" ? w.lane : w.pos;
      m.makeTranslation(x, 2.65, z);
      umbrellas.setMatrixAt(i, m);
    });
    umbrellas.instanceMatrix.needsUpdate = true;
  }
  function moveRain(dt) {
    if (!rain.visible) return;
    for (let i = 0; i < dropCount; i += 1) {
      const k = i * 6;
      dropPos[k + 1] -= 28 * dt;
      dropPos[k + 4] -= 28 * dt;
      if (dropPos[k + 1] < 0) {
        dropPos[k + 1] = 230;
        dropPos[k + 4] = 231.6;
      }
    }
    dropGeo.attributes.position.needsUpdate = true;
  }

  // Snow lying on the ground, roofs and trees; wet dark roads in rain.
  const snowable = [
    [ground.material, "#1a1f2b", "#3a414f"],
    [walkMat, "#4a5165", "#c6d0dc"],
    [lawnMat, lawnMat.color.getStyle(), "#e8eef4"],
    [plazaMat, "#6b7389", "#d4dce6"],
    [roofMat, "#2c3448", "#e6edf4"],
    [capMat, "#56607a", "#dfe6ee"],
    [crowns.material, "#ffffff", "#dfe8ec"],
  ].map(([mat, plain, white]) => ({ mat, plain: new THREE.Color(plain), white: new THREE.Color(white) }));

  // Lit windows on the far towers: warm and cool points scattered here and there over each facade (not in
  // rows), drawn through the haze so they show at night. They use their own random stream, so nothing else
  // in the city changes, and they fade out by day.
  const farRng = rand(5150);
  const farPos = [];
  const farCol = [];
  const warm = [new THREE.Color("#ffc46b"), new THREE.Color("#ffb257"), new THREE.Color("#ffd28a"), new THREE.Color("#f7a64a"), new THREE.Color("#ffe0a8")];
  for (const [bx, bz, bw, bd, bh] of farBoxes) {
    const faces = [[0, 1, bw, bd / 2], [0, -1, bw, bd / 2], [1, 0, bd, bw / 2], [-1, 0, bd, bw / 2]];
    for (const [nx, nz, width, half] of faces) {
      const count = Math.round((width * bh) / 120 * (0.4 + farRng()));
      // A few busy floors and quiet floors, so lights cluster a little without forming lines.
      const busy = farRng();
      for (let k = 0; k < count; k += 1) {
        const along = (farRng() - 0.5) * (width - 1);
        let y = 6 + farRng() * (bh - 8);
        if (farRng() < busy * 0.5) y = 6 + Math.pow(farRng(), 0.6) * (bh - 8);
        const px = bx + (nx !== 0 ? nx * (half + 0.4) : along);
        const pz = bz + (nz !== 0 ? nz * (half + 0.4) : along);
        farPos.push(px, y, pz);
        const col = warm[Math.floor(farRng() * warm.length)];
        farCol.push(col.r, col.g, col.b);
      }
    }
  }
  const farGeo = new THREE.BufferGeometry();
  farGeo.setAttribute("position", new THREE.Float32BufferAttribute(farPos, 3));
  farGeo.setAttribute("color", new THREE.Float32BufferAttribute(farCol, 3));
  const farLights = new THREE.Points(farGeo, new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, vertexColors: true, fog: false, transparent: true, opacity: 0.75, depthWrite: false }));
  group.add(farLights);

  // Street lamps glow from dusk to dawn.
  let night = 0;
  function setDaylight(d) {
    night = 1 - d;
    farLights.material.opacity = 0.75 * Math.pow(Math.max(0, night), 1.5);
    farLights.visible = night > 0.15;
    heads.material.color.set("#5d6372").lerp(new THREE.Color("#ffd59a"), Math.min(1, night * 1.6));
    pools.material.opacity = 0.11 * Math.min(1, night * 1.4);
    pools.visible = night > 0.1;
  }

  function setWeather(w) {
    snow.visible = w.snow;
    flakeCount = Math.round(FLAKES * (w.snow ? w.intensity : 0));
    flakeGeo.setDrawRange(0, flakeCount);
    snow.material.color.set(night < 0.5 ? "#ffffff" : "#dfe8ff");
    rain.visible = w.rain;
    dropCount = Math.round(DROPS * (w.rain ? w.intensity : 0));
    dropGeo.setDrawRange(0, dropCount * 2);
    umbrellas.visible = w.rain || (w.snow && w.intensity > 0.6);
    for (const item of snowable) item.mat.color.copy(w.groundSnow ? item.white : item.plain);
    ground.material.roughness = w.wet ? 0.35 : w.groundSnow ? 0.6 : 0.95;
    ground.material.color.multiplyScalar(w.wet ? 0.8 : 1);
  }
  update(0, 0);
  const glowMats = [...facadeCache.values(), ...shopMatCache].map((mat) => ({ mat, base: mat.emissiveIntensity }));
  return { group, update, setDaylight, setWeather, glowMats };
}

// ---------- the floor (cut-away model) ----------

function woodTexture() {
  const t = canvasTexture(512, 512, (g, w, h) => {
    g.fillStyle = "#d9b98f";
    g.fillRect(0, 0, w, h);
    const r = rand(5);
    for (let y = 0; y < h; y += 32) {
      for (let x = (y / 32) % 2 === 0 ? 0 : -60; x < w; x += 128) {
        const tone = 200 + Math.floor(r() * 30);
        g.fillStyle = `rgb(${tone + 25},${tone - 5},${tone - 50})`;
        g.fillRect(x + 1, y + 1, 126, 30);
        g.strokeStyle = "rgba(120,80,40,0.08)";
        for (let k = 0; k < 4; k += 1) {
          g.beginPath();
          g.moveTo(x, y + 6 + k * 6 + r() * 3);
          g.lineTo(x + 126, y + 6 + k * 6 + r() * 3);
          g.stroke();
        }
      }
    }
  });
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 1.6);
  return t;
}

function windowViewTexture(day = false, snowy = false) {
  return canvasTexture(1024, 256, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, day ? "#4a8ad8" : "#0b1d45");
    grad.addColorStop(0.7, day ? "#a9cdf0" : "#24467f");
    grad.addColorStop(1, day ? "#e6f0fa" : "#3a5a95");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    const r = rand(9);
    for (let x = 0; x < w; x += 18 + r() * 22) {
      const bw = 14 + r() * 30;
      const bh = 40 + r() * 170;
      g.fillStyle = `rgb(${30 + r() * 20},${50 + r() * 25},${95 + r() * 30})`;
      g.fillRect(x, h - bh, bw, bh);
      for (let y = h - bh + 6; y < h - 4; y += 7) {
        for (let wx = x + 3; wx < x + bw - 3; wx += 5) {
          if (r() < 0.28) {
            g.fillStyle = "rgba(255,214,150,0.9)";
            g.fillRect(wx, y, 2, 3);
          }
        }
      }
    }
    if (snowy) {
      g.fillStyle = "rgba(255,255,255,0.8)";
      for (let i = 0; i < 260; i += 1) g.fillRect(r() * w, r() * h, 2, 2);
    }
  });
}

const MAT = {};
function mats() {
  if (MAT.ready) return MAT;
  MAT.ready = true;
  MAT.floor = new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.7 });
  MAT.wall = new THREE.MeshStandardMaterial({ color: "#f6f2ec", roughness: 0.9 });
  MAT.wallCut = new THREE.MeshStandardMaterial({ color: "#3a3f52", roughness: 0.9 });
  MAT.base = new THREE.MeshStandardMaterial({ color: "#e9e4dc", roughness: 0.9 });
  MAT.oak = new THREE.MeshStandardMaterial({ color: "#c79c6c", roughness: 0.6 });
  MAT.white = new THREE.MeshStandardMaterial({ color: "#fbfaf7", roughness: 0.55 });
  MAT.fabric = new THREE.MeshStandardMaterial({ color: "#efe7dc", roughness: 1 });
  MAT.dark = new THREE.MeshStandardMaterial({ color: "#2a2d36", roughness: 0.5 });
  MAT.screen = new THREE.MeshStandardMaterial({ color: "#101828", emissive: "#5a8dff", emissiveIntensity: 0.55, roughness: 0.3 });
  MAT.glass = new THREE.MeshStandardMaterial({ color: "#bcd4f0", transparent: true, opacity: 0.18, roughness: 0.05, depthWrite: false });
  const snowy = seasonOf(japanClock().month) === "winter";
  MAT.viewNight = windowViewTexture(false, snowy);
  MAT.viewDay = windowViewTexture(true, snowy);
  MAT.view = new THREE.MeshBasicMaterial({ map: MAT.viewNight });
  MAT.leaf = new THREE.MeshStandardMaterial({ color: "#4f7f4a", roughness: 0.9 });
  MAT.pot = new THREE.MeshStandardMaterial({ color: "#d8cfc2", roughness: 0.8 });
  MAT.skin = [new THREE.MeshStandardMaterial({ color: "#e8c4a0", roughness: 0.8 }), new THREE.MeshStandardMaterial({ color: "#c69472", roughness: 0.8 }), new THREE.MeshStandardMaterial({ color: "#8d5e3f", roughness: 0.8 })];
  MAT.hair = [new THREE.MeshStandardMaterial({ color: "#2b211b", roughness: 0.9 }), new THREE.MeshStandardMaterial({ color: "#5a3b22", roughness: 0.9 }), new THREE.MeshStandardMaterial({ color: "#16161a", roughness: 0.9 })];
  MAT.pants = new THREE.MeshStandardMaterial({ color: "#2f3545", roughness: 0.9 });
  return MAT;
}

function box(w, h, d, mat, x, y, z, parent) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function rounded(w, h, d, radius, mat, x, y, z, parent) {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, Math.max(0.01, w - radius * 2), 6, 12), mat);
  mesh.rotation.z = Math.PI / 2;
  mesh.scale.set(h / (radius * 2), 1, d / (radius * 2));
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function desk(g, x, z, rot = 0) {
  const M = mats();
  const d = new THREE.Group();
  box(1.8, 0.06, 0.8, M.oak, 0, 0.75, 0, d);
  box(0.05, 0.72, 0.7, M.white, -0.85, 0.37, 0, d);
  box(0.05, 0.72, 0.7, M.white, 0.85, 0.37, 0, d);
  box(0.7, 0.42, 0.04, M.dark, 0, 1.06, -0.25, d);
  box(0.66, 0.38, 0.01, M.screen, 0, 1.06, -0.226, d);
  box(0.08, 0.2, 0.08, M.dark, 0, 0.86, -0.28, d);
  box(0.45, 0.02, 0.15, M.white, 0, 0.79, 0.1, d);
  d.position.set(x, 0, z);
  d.rotation.y = rot;
  g.add(d);
  return d;
}

function chair(g, x, z, rot = 0) {
  const M = mats();
  const c = new THREE.Group();
  box(0.5, 0.08, 0.5, M.dark, 0, 0.48, 0, c);
  box(0.5, 0.5, 0.06, M.dark, 0, 0.78, 0.24, c);
  box(0.06, 0.44, 0.06, M.white, 0, 0.24, 0, c);
  c.position.set(x, 0, z);
  c.rotation.y = rot;
  g.add(c);
  return c;
}

function sofa(g, x, z, rot = 0, w = 2.6) {
  const M = mats();
  const s = new THREE.Group();
  rounded(w, 0.42, 0.95, 0.21, M.fabric, 0, 0.3, 0, s);
  rounded(w, 0.55, 0.28, 0.14, M.fabric, 0, 0.62, 0.36, s);
  rounded(0.3, 0.5, 0.95, 0.14, M.fabric, -w / 2 + 0.1, 0.48, 0, s);
  rounded(0.3, 0.5, 0.95, 0.14, M.fabric, w / 2 - 0.1, 0.48, 0, s);
  s.position.set(x, 0, z);
  s.rotation.y = rot;
  g.add(s);
}

function plant(g, x, z, size = 1) {
  const M = mats();
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.22 * size, 0.17 * size, 0.45 * size, 16), M.pot);
  pot.position.set(x, 0.225 * size, z);
  pot.castShadow = true;
  g.add(pot);
  for (let i = 0; i < 5; i += 1) {
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.24 * size, 10, 8), M.leaf);
    leaf.position.set(x + Math.cos(i * 1.3) * 0.15 * size, (0.6 + i * 0.12) * size, z + Math.sin(i * 1.3) * 0.15 * size);
    leaf.castShadow = true;
    g.add(leaf);
  }
}

function roundTable(g, x, z, r = 0.9) {
  const M = mats();
  const top = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.06, 32), M.white);
  top.position.set(x, 0.74, z);
  top.castShadow = true;
  g.add(top);
  const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.25, 0.72, 12), M.oak);
  leg.position.set(x, 0.36, z);
  g.add(leg);
}

function wallScreen(g, x, y, z, w, h, paint, rot = 0) {
  const tex = canvasTexture(512, Math.round(512 * (h / w)), paint);
  const s = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex }));
  s.position.set(x, y, z);
  s.rotation.y = rot;
  g.add(s);
  const frame = box(w + 0.1, h + 0.1, 0.05, mats().dark, x, y, z - 0.03, g);
  frame.rotation.y = rot;
  return s;
}

function person(agent, seed) {
  const M = mats();
  const r = rand(seed);
  const shirt = new THREE.MeshStandardMaterial({ color: agent.shirt, roughness: 0.85 });
  const pants = new THREE.MeshStandardMaterial({ color: ["#2f3545", "#3b3a36", "#1f2633", "#5a4a3a"][Math.floor(r() * 4)], roughness: 0.9 });
  const shoe = new THREE.MeshStandardMaterial({ color: ["#1b1b1f", "#f1efe9", "#5a3a26"][Math.floor(r() * 3)], roughness: 0.6 });
  const skin = M.skin[Math.floor(r() * M.skin.length)];
  const hair = M.hair[Math.floor(r() * M.hair.length)];
  const dark = new THREE.MeshBasicMaterial({ color: "#1a1412" });
  const root = new THREE.Group();
  const pelvis = new THREE.Group();
  pelvis.position.y = 0.95;
  root.add(pelvis);
  box(0.34, 0.16, 0.21, pants, 0, 0, 0, pelvis);
  const leg = (side) => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.095, -0.05, 0);
    pelvis.add(hip);
    box(0.15, 0.46, 0.17, pants, 0, -0.23, 0, hip);
    const knee = new THREE.Group();
    knee.position.y = -0.46;
    hip.add(knee);
    box(0.13, 0.42, 0.15, pants, 0, -0.21, 0, knee);
    box(0.13, 0.07, 0.27, shoe, 0, -0.45, -0.05, knee);
    return { hip, knee };
  };
  const legs = [leg(-1), leg(1)];
  const spine = new THREE.Group();
  spine.position.y = 0.06;
  pelvis.add(spine);
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.16, 0.56, 18), shirt);
  torso.position.y = 0.3;
  torso.scale.z = 0.72;
  torso.castShadow = true;
  spine.add(torso);
  const shoulders = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.32, 4, 10), shirt);
  shoulders.rotation.z = Math.PI / 2;
  shoulders.position.y = 0.54;
  shoulders.scale.set(1, 1, 0.8);
  shoulders.castShadow = true;
  spine.add(shoulders);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 0.1, 10), skin);
  neck.position.y = 0.65;
  spine.add(neck);
  const head = new THREE.Group();
  head.position.y = 0.8;
  spine.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.125, 22, 18), skin);
  skull.scale.set(0.95, 1.12, 1.02);
  skull.castShadow = true;
  head.add(skull);
  // Face looks toward -z, the way the body walks and sits.
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.017, 8, 6), dark);
    eye.position.set(side * 0.043, 0.02, -0.116);
    head.add(eye);
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.01, 0.01), hair);
    brow.position.set(side * 0.043, 0.055, -0.118);
    head.add(brow);
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), skin);
    ear.position.set(side * 0.123, 0, 0.005);
    ear.scale.set(0.5, 1, 0.8);
    head.add(ear);
  }
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 6), skin);
  nose.position.set(0, -0.012, -0.13);
  nose.scale.set(0.8, 1, 1);
  head.add(nose);
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.008, 0.008), new THREE.MeshBasicMaterial({ color: "#8a4a44" }));
  mouth.position.set(0, -0.06, -0.12);
  head.add(mouth);
  const style = Math.floor(r() * 3);
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.134, 22, 12, 0, Math.PI * 2, 0, Math.PI * 0.5), hair);
  cap.scale.set(0.97, 1.15, 1.06);
  cap.position.set(0, 0.012, 0.012);
  cap.rotation.x = 0.28;
  head.add(cap);
  const back = new THREE.Mesh(new THREE.SphereGeometry(0.128, 18, 12, 0, Math.PI * 2, Math.PI * 0.45, Math.PI * 0.3), hair);
  back.scale.set(0.98, 1.1, 1.04);
  back.rotation.x = -0.9;
  head.add(back);
  if (style === 1) {
    const long = box(0.24, 0.3, 0.07, hair, 0, -0.1, 0.09, head);
    long.castShadow = false;
  }
  if (style === 2) {
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 10), hair);
    bun.position.set(0, 0.08, 0.13);
    head.add(bun);
  }
  const arm = (side) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.25, 0.52, 0);
    spine.add(shoulder);
    box(0.1, 0.3, 0.11, shirt, 0, -0.15, 0, shoulder);
    const elbow = new THREE.Group();
    elbow.position.y = -0.3;
    shoulder.add(elbow);
    box(0.085, 0.26, 0.095, skin, 0, -0.13, 0, elbow);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), skin);
    hand.position.y = -0.28;
    hand.scale.set(0.8, 1, 0.6);
    elbow.add(hand);
    return { shoulder, elbow };
  };
  const arms = [arm(-1), arm(1)];
  root.userData = { pelvis, legs, arms, head, spine };
  return root;
}

// Poses. The body faces -z. Positive x rotation swings a limb forward.
function poseStand(p, t, gesture) {
  const u = p.userData;
  u.pelvis.position.y = 0.95;
  u.spine.rotation.x = 0;
  for (const l of u.legs) {
    l.hip.rotation.x = 0;
    l.knee.rotation.x = 0;
  }
  u.arms[0].shoulder.rotation.set(0.05, 0, 0.06);
  u.arms[1].shoulder.rotation.set(0.05, 0, -0.06);
  u.arms[0].elbow.rotation.x = 0.15;
  u.arms[1].elbow.rotation.x = 0.15;
  if (gesture === "coffee") {
    u.arms[1].shoulder.rotation.x = 0.85;
    u.arms[1].elbow.rotation.x = 1.0 + Math.sin(t * 3) * 0.12;
    u.arms[0].shoulder.rotation.x = 0.55;
    u.arms[0].elbow.rotation.x = 0.9;
  } else if (gesture === "talk") {
    u.arms[1].shoulder.rotation.x = 0.35 + Math.max(0, Math.sin(t * 1.7)) * 0.35;
    u.arms[1].elbow.rotation.x = 0.9;
  } else if (gesture === "drink") {
    u.arms[1].shoulder.rotation.x = 0.6;
    u.arms[1].elbow.rotation.x = 1.6 + Math.sin(t * 0.8) * 0.15;
  }
}

function poseWalk(p, ph) {
  const u = p.userData;
  u.pelvis.position.y = 0.95 + Math.abs(Math.sin(ph)) * 0.025;
  u.spine.rotation.x = 0.03;
  const s = Math.sin(ph);
  u.legs[0].hip.rotation.x = s * 0.45;
  u.legs[1].hip.rotation.x = -s * 0.45;
  u.legs[0].knee.rotation.x = -Math.max(0, -s) * 0.8;
  u.legs[1].knee.rotation.x = -Math.max(0, s) * 0.8;
  u.arms[0].shoulder.rotation.set(-s * 0.4, 0, 0.06);
  u.arms[1].shoulder.rotation.set(s * 0.4, 0, -0.06);
  u.arms[0].elbow.rotation.x = 0.3;
  u.arms[1].elbow.rotation.x = 0.3;
}

function poseSit(p, t, typing) {
  const u = p.userData;
  u.pelvis.position.y = 0.53;
  u.spine.rotation.x = 0.08;
  for (const l of u.legs) {
    l.hip.rotation.x = Math.PI / 2;
    l.knee.rotation.x = -Math.PI / 2;
  }
  const k0 = typing ? Math.sin(t * 9) * 0.06 : 0;
  const k1 = typing ? Math.sin(t * 9 + 2) * 0.06 : 0;
  u.arms[0].shoulder.rotation.set(0.55 + k0, 0, 0.08);
  u.arms[1].shoulder.rotation.set(0.55 + k1, 0, -0.08);
  u.arms[0].elbow.rotation.x = 0.85;
  u.arms[1].elbow.rotation.x = 0.85;
  u.head.rotation.x = typing ? -0.08 : 0.05;
}

function buildFloor(dept) {
  const M = mats();
  let dashboard = null;
  const scene = new THREE.Scene();
  scene.background = canvasTexture(16, 512, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "#2a3566");
    grad.addColorStop(1, "#0d1330");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  });
  scene.add(new THREE.HemisphereLight("#fff6ea", "#5a6690", 1.25));
  const sun = new THREE.DirectionalLight("#fff1dc", 2.1);
  sun.position.set(-14, 22, 12);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -18;
  sun.shadow.camera.right = 18;
  sun.shadow.camera.top = 12;
  sun.shadow.camera.bottom = -12;
  sun.shadow.bias = -0.0004;
  sun.shadow.radius = 4;
  scene.add(sun);

  const g = new THREE.Group();
  const W = 26;
  const D = 13;
  // Slab with a cut edge and the wood floor.
  box(W + 0.6, 0.6, D + 0.6, M.base, 0, -0.3, 0, g).castShadow = false;
  const floor = box(W, 0.04, D, M.floor, 0, 0.02, 0, g);
  floor.castShadow = false;
  // Back windows with the city behind.
  const view = new THREE.Mesh(new THREE.PlaneGeometry(W, 3.2), M.view);
  view.position.set(0, 1.65, -D / 2 - 0.6);
  g.add(view);
  const view2 = new THREE.Mesh(new THREE.PlaneGeometry(D, 3.2), M.view);
  view2.position.set(-W / 2 - 0.6, 1.65, 0);
  view2.rotation.y = Math.PI / 2;
  g.add(view2);
  box(W, 3.1, 0.05, M.glass, 0, 1.6, -D / 2, g).castShadow = false;
  box(0.05, 3.1, D, M.glass, -W / 2, 1.6, 0, g).castShadow = false;
  for (let x = -W / 2; x <= W / 2; x += 2.6) box(0.08, 3.1, 0.08, M.white, x, 1.6, -D / 2, g);
  for (let z = -D / 2; z <= D / 2; z += 2.6) box(0.08, 3.1, 0.08, M.white, -W / 2, 1.6, z, g);
  box(W, 0.12, 0.12, M.white, 0, 3.15, -D / 2, g);
  box(0.12, 0.12, D, M.white, -W / 2, 3.15, 0, g);
  // Cut-away interior walls (low, with a dark cut top like a model).
  const wall = (w, d, x, z) => {
    box(w, 2.2, d, M.wall, x, 1.1, z, g);
    box(w, 0.03, d, M.wallCut, x, 2.215, z, g);
  };
  wall(0.15, 5.2, -6.5, -3.9);
  wall(4.2, 0.15, -10.9, -1.3);
  wall(0.15, 5.2, 7, -3.9);
  wall(3, 0.15, 8.5, -1.3);
  wall(0.15, 4, 7, 4.5);
  // Front and right outer walls are cut low so the model reads like a doll's house.
  box(W, 0.45, 0.15, M.wall, 0, 0.225, D / 2, g);
  box(W, 0.03, 0.15, M.wallCut, 0, 0.465, D / 2, g);
  box(0.15, 0.45, D, M.wall, W / 2, 0.225, 0, g);
  box(0.15, 0.03, D, M.wallCut, W / 2, 0.465, 0, g);

  // Meeting room (back left): table and chairs.
  box(3.2, 0.06, 1.3, M.white, -10, 0.75, -4, g);
  box(0.1, 0.72, 0.9, M.oak, -11.3, 0.36, -4, g);
  box(0.1, 0.72, 0.9, M.oak, -8.7, 0.36, -4, g);
  for (const dx of [-1.1, 0, 1.1]) {
    chair(g, -10 + dx, -4.95, 0);
    chair(g, -10 + dx, -3.05, Math.PI);
  }
  plant(g, -12.2, -1.8, 1.2);

  // Lounge (front right): sofa, rug, coffee table, kitchen counter.
  const rug = new THREE.Mesh(new THREE.CircleGeometry(1.9, 48), new THREE.MeshStandardMaterial({ color: "#e3d6c4", roughness: 1 }));
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(10, 0.05, 2.6);
  g.add(rug);
  sofa(g, 10, 4.6, Math.PI, 3.2);
  roundTable(g, 10, 2.4, 0.6);
  box(4.6, 0.95, 0.75, M.white, 10, 0.48, -5.4, g);
  box(4.6, 0.05, 0.8, M.oak, 10, 0.97, -5.4, g);
  for (const sx of [8.4, 9.3]) {
    const stool = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.7, 16), M.dark);
    stool.position.set(sx, 0.35, -4.5);
    g.add(stool);
  }
  // Coffee machine, cups and a fridge.
  box(0.4, 0.5, 0.38, M.dark, 11.6, 1.25, -5.45, g);
  box(0.3, 0.06, 0.2, new THREE.MeshStandardMaterial({ color: "#c0392b", emissive: "#ff5a3c", emissiveIntensity: 0.6 }), 11.6, 1.42, -5.25, g);
  for (const cx of [10.6, 10.8]) {
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.04, 0.1, 12), M.white);
    cup.position.set(cx, 1.05, -5.3);
    g.add(cup);
  }
  box(0.9, 2.1, 0.75, new THREE.MeshStandardMaterial({ color: "#dfe3e8", roughness: 0.3, metalness: 0.4 }), 12.7, 1.05, -3.6, g);
  plant(g, 12.3, 0.2, 1.4);
  plant(g, -1, 5.6, 1.1);

  // Open office (centre): one desk per agent, in two facing rows.
  const people = [];
  const slots = [];
  const count = Math.max(6, dept.agents.length + 2);
  for (let i = 0; i < count; i += 1) {
    const row = i % 2;
    const col = Math.floor(i / 2);
    const x = -4.2 + col * 2.9;
    const z = row === 0 ? -1.2 : 1.4;
    const rot = row === 0 ? 0 : Math.PI;
    desk(g, x, z, rot);
    chair(g, x, z + (row === 0 ? 0.75 : -0.75), rot);
    slots.push({ x, z: z + (row === 0 ? 0.62 : -0.62), rot });
  }

  const deskRug = new THREE.Mesh(new THREE.PlaneGeometry(10.5, 5.4), new THREE.MeshStandardMaterial({ color: "#cfc3b2", roughness: 1 }));
  deskRug.rotation.x = -Math.PI / 2;
  deskRug.position.set(-0.6, 0.045, 0.1);
  deskRug.receiveShadow = true;
  g.add(deskRug);
  plant(g, -6, 2.8, 1.1);
  plant(g, 5.5, -5.6, 1.2);
  box(0.5, 1.6, 2.4, M.oak, -12.6, 0.8, 3.6, g);
  sofa(g, -10.4, 4.9, Math.PI, 2.6);

  // Department pieces.
  if (dept.kind === "scripts") {
    for (let i = 0; i < 4; i += 1) {
      box(1.4, 2, 0.4, M.oak, -5.4 + i * 1.5, 1, -5.9, g);
      for (let k = 0; k < 4; k += 1) box(1.3, 0.04, 0.38, M.white, -5.4 + i * 1.5, 0.25 + k * 0.5, -5.88, g);
    }
  }
  if (dept.kind === "studio") {
    const green = new THREE.Mesh(new THREE.PlaneGeometry(4, 2.6), new THREE.MeshStandardMaterial({ color: "#3fbf6a", roughness: 1 }));
    green.position.set(0, 1.3, -6.1);
    g.add(green);
    const tripod = new THREE.Group();
    for (let k = 0; k < 3; k += 1) {
      const leg = box(0.04, 1.4, 0.04, M.dark, Math.cos(k * 2.1) * 0.25, 0.65, Math.sin(k * 2.1) * 0.25, tripod);
      leg.rotation.z = Math.cos(k * 2.1) * 0.25;
      leg.rotation.x = -Math.sin(k * 2.1) * 0.25;
    }
    box(0.45, 0.3, 0.6, M.dark, 0, 1.45, 0, tripod);
    tripod.position.set(0, 0, -3.6);
    g.add(tripod);
    const softbox = box(0.9, 0.9, 0.1, new THREE.MeshStandardMaterial({ color: "#fff", emissive: "#fff6e0", emissiveIntensity: 0.9 }), 2.2, 2, -4.4, g);
    softbox.rotation.y = -0.6;
  }
  if (dept.kind === "posting") {
    wallScreen(g, 0, 1.75, -6.2, 4.2, 1.6, (c, w, h) => {
      c.fillStyle = "#0f172a";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#cbd5e1";
      c.font = "bold 22px sans-serif";
      c.fillText("Posting plan", 18, 34);
      for (let d = 0; d < 7; d += 1) {
        c.fillStyle = "rgba(255,255,255,0.08)";
        c.fillRect(18 + d * 69, 52, 62, h - 70);
        for (let k = 0; k < 3; k += 1) {
          c.fillStyle = ["#7fe0b5", "#8fb8ff", "#ff9ec4"][k];
          c.fillRect(24 + d * 69, 62 + k * 26, 50, 16);
        }
      }
    });
  }
  if (dept.kind === "analytics") {
    wallScreen(g, 0, 1.75, -6.2, 4.2, 1.6, (c, w, h) => {
      c.fillStyle = "#0f172a";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#cbd5e1";
      c.font = "bold 22px sans-serif";
      c.fillText("Watch time", 18, 34);
      const bars = [0.3, 0.45, 0.38, 0.62, 0.55, 0.8, 0.7];
      bars.forEach((v, i) => {
        c.fillStyle = "#ffc36b";
        c.fillRect(30 + i * 66, h - 20 - v * (h - 70), 44, v * (h - 70));
      });
    });
  }
  if (dept.kind === "executive") {
    box(3, 0.08, 1.2, M.oak, 3.5, 0.78, -4.6, g);
    box(2.9, 0.72, 0.1, M.dark, 3.5, 0.38, -4.1, g);
    chair(g, 3.5, -5.4, Math.PI);
    sofa(g, -2.5, -5.2, 0, 2.8);
    // The company dashboard on the wall, redrawn from the live numbers.
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 440;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 2.4), new THREE.MeshBasicMaterial({ map: tex }));
    screen.position.set(-1.2, 1.85, -6.2);
    g.add(screen);
    box(5.75, 2.55, 0.06, M.dark, -1.2, 1.85, -6.24, g);
    dashboard = { canvas, tex };
  }

  scene.add(g);

  // Agents: each has a desk; when not working they get coffee, chat in the lounge or look out.
  dept.agents.forEach((agent, index) => {
    const p = person(agent, index * 31 + dept.id.length * 7);
    const slot = slots[index];
    const s0 = { x: slot.x, z: slot.z + (slot.rot === 0 ? 0.13 : -0.13), rot: slot.rot };
    p.userData.agent = agent;
    p.userData.seat = s0;
    p.userData.phase = index * 1.7;
    p.userData.brain = { mode: "sit", path: [], task: "desk", until: 5 + index * 7, spot: null, gesture: "" };
    p.userData.lane = (index - (dept.agents.length - 1) / 2) * 0.55;
    p.position.set(s0.x, 0, s0.z);
    p.rotation.y = s0.rot;
    poseSit(p, 0, true);
    scene.add(p);
    people.push(p);
  });
  return { scene, people, size: { W, D }, spots: floorSpots(dept), dashboard };
}


// ---------- office life ----------

const CORRIDOR_Z = 3.2;
const AISLE_Z = 0.1;

function floorSpots(dept) {
  const window = dept.kind === "executive" ? [{ x: 3.6, z: -3.4, face: [3.5, -4.6] }, { x: 5.4, z: -3.3, face: [3.5, -4.6] }] : [{ x: 4.9, z: -3.8, face: [4.9, -6.5] }, { x: 3.3, z: -4.6, face: [3.3, -6.5] }];
  return {
    coffee: [{ x: 11.6, z: -4.55, face: [11.6, -5.5], gesture: "coffee" }, { x: 10.7, z: -4.55, face: [10.7, -5.5], gesture: "coffee" }],
    chat: [{ x: 8.8, z: 2.1, face: [10, 2.4], gesture: "talk" }, { x: 11.2, z: 1.7, face: [10, 2.4], gesture: "drink" }, { x: 10.1, z: 1.1, face: [10, 2.4], gesture: "talk" }],
    window: window.map((w) => ({ ...w, gesture: "drink" })),
  };
}

// Points from a place out to the corridor, nearest first.
function exitChain(place) {
  if (place.kind === "desk") {
    const gapX = place.x + 1.45;
    return [{ x: place.x, z: AISLE_Z }, { x: gapX, z: AISLE_Z }, { x: gapX, z: CORRIDOR_Z }];
  }
  if (place.kind === "coffee") return [{ x: 11.4, z: -3.4 }, { x: 11.6, z: 0.4 }, { x: 7.8, z: 1.5 }, { x: 6.4, z: CORRIDOR_Z }];
  if (place.kind === "chat") return [{ x: 7.8, z: 1.5 }, { x: 6.4, z: CORRIDOR_Z }];
  return [{ x: 5.6, z: -2.4 }, { x: 5.6, z: CORRIDOR_Z }];
}

// Each person keeps their own lane in the corridor so two people never walk inside each other.
function route(from, to, lane = 0) {
  const shift = (pt) => (pt.z === CORRIDOR_Z ? { x: pt.x, z: pt.z + lane } : pt);
  const out = exitChain(from).map(shift);
  const back = exitChain(to).slice().reverse().map(shift);
  return [...out, ...back, { x: to.x, z: to.z }];
}

function faceAngle(dx, dz) {
  return Math.atan2(-dx, -dz);
}

function chooseTask(p, busy, taken, spots, r) {
  const roll = r();
  const desk = busy ? 0.78 : 0.3;
  if (roll < desk) return { kind: "desk", x: p.userData.seat.x, z: p.userData.seat.z };
  const order = roll < desk + (1 - desk) * 0.4 ? ["coffee", "chat", "window"] : roll < desk + (1 - desk) * 0.75 ? ["chat", "coffee", "window"] : ["window", "chat", "coffee"];
  for (const kind of order) {
    const free = spots[kind].filter((spot) => !taken.has(spot));
    if (free.length > 0) {
      const spot = free[Math.floor(r() * free.length)];
      return { kind, x: spot.x, z: spot.z, spot };
    }
  }
  return { kind: "desk", x: p.userData.seat.x, z: p.userData.seat.z };
}

function lifeStep(f, busy, t, dt) {
  const r = f.rng || (f.rng = rand(4242));
  const taken = new Set(f.people.map((p) => p.userData.brain.spot).filter(Boolean));
  for (const p of f.people) {
    const u = p.userData;
    const b = u.brain;
    if (b.mode === "walk") {
      const target = b.path[0];
      const dx = target.x - p.position.x;
      const dz = target.z - p.position.z;
      const dist = Math.hypot(dx, dz);
      const step = 1.25 * dt;
      if (dist <= step) {
        p.position.x = target.x;
        p.position.z = target.z;
        b.path.shift();
        if (b.path.length === 0) {
          if (b.task === "desk") {
            b.mode = "sit";
            p.rotation.y = u.seat.rot;
            b.until = t + (busy ? 14 + r() * 16 : 6 + r() * 8);
          } else {
            b.mode = "stand";
            p.rotation.y = faceAngle(b.spot.face[0] - p.position.x, b.spot.face[1] - p.position.z);
            b.until = t + 7 + r() * 9;
          }
        }
      } else {
        p.position.x += (dx / dist) * step;
        p.position.z += (dz / dist) * step;
        const want = faceAngle(dx, dz);
        let diff = want - p.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        p.rotation.y += diff * Math.min(1, dt * 10);
      }
      poseWalk(p, t * 7.5 + u.phase);
      continue;
    }
    if (b.mode === "sit") poseSit(p, t + u.phase, busy || b.task === "desk");
    else poseStand(p, t + u.phase, b.spot ? b.spot.gesture : "");
    if (t < b.until || reduceMotion) continue;
    const from = b.task === "desk" ? { kind: "desk", x: u.seat.x, z: u.seat.z } : { kind: b.task, x: p.position.x, z: p.position.z };
    const next = chooseTask(p, busy, taken, f.spots, r);
    if (next.kind === "desk" && b.task === "desk") {
      b.until = t + 8 + r() * 10;
      continue;
    }
    b.task = next.kind;
    b.spot = next.spot || null;
    if (b.spot) taken.add(b.spot);
    b.path = route(from, next, u.lane);
    b.mode = "walk";
  }
}

// ---------- the company dashboard (Executive Floor wall) ----------

function yen(n) {
  return `¥${Math.round(n || 0).toLocaleString("en-US")}`;
}

function drawDashboard(board, st) {
  if (!board) return;
  const g = board.canvas.getContext("2d");
  const W = board.canvas.width;
  const H = board.canvas.height;
  g.fillStyle = "#0c1426";
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#e8c27a";
  g.font = "bold 26px sans-serif";
  g.fillText("AI AGENTS COMPANY · DASHBOARD", 28, 44);
  const desk = st && st.desk;
  const money = st && st.money;
  const tile = (x, y, label, value, color) => {
    g.fillStyle = "rgba(255,255,255,0.06)";
    g.fillRect(x, y, 230, 110);
    g.fillStyle = "#93a0bd";
    g.font = "18px sans-serif";
    g.fillText(label, x + 14, y + 30);
    g.fillStyle = color;
    g.font = "bold 36px sans-serif";
    g.fillText(value, x + 14, y + 80);
  };
  tile(28, 70, "Income today", money ? yen(money.incomeToday) : "-", "#46d19a");
  tile(270, 70, "Income this month", money ? yen(money.incomeMonth) : "-", "#46d19a");
  tile(512, 70, "Costs this month", money ? yen(money.costMonth) : "-", "#ff8a8a");
  tile(754, 70, "Profit this month", money ? yen(money.profitMonth) : "-", money && money.profitMonth < 0 ? "#ff8a8a" : "#46d19a");
  const posted = desk ? desk.posts.filter((p) => p.state === "Posted").length : 0;
  tile(28, 196, "Posts today", desk ? `${posted}/${desk.posts.length}` : "-", "#8fb8ff");
  tile(270, 196, "Scripts", desk ? String(desk.scripts.length) : "-", "#8fb8ff");
  tile(512, 196, "Storyboards", desk ? String((desk.storyboards || []).length) : "-", "#ff9ec4");
  const problems = st && st.health ? st.health.problems : 0;
  tile(754, 196, "Health", problems === 0 ? "OK" : `${problems} issue${problems === 1 ? "" : "s"}`, problems === 0 ? "#46d19a" : "#ff8a8a");
  // A small bar chart of recent post views.
  g.fillStyle = "#93a0bd";
  g.font = "18px sans-serif";
  g.fillText("Recent post views", 28, 342);
  const results = desk ? desk.results.slice(0, 8) : [];
  const max = Math.max(1, ...results.map((r) => r.views));
  results.forEach((r, i) => {
    const h = (r.views / max) * 70;
    g.fillStyle = "#ffc36b";
    g.fillRect(230 + i * 90, 420 - h, 56, h);
  });
  if (results.length === 0) {
    g.fillStyle = "#5d6884";
    g.fillText("no numbers yet", 230, 400);
  }
  board.tex.needsUpdate = true;
}

// ---------- status from live data ----------

function deptStatus(dept) {
  const desk = state && state.desk;
  if (!desk) return dept.kind === "studio" ? "building" : "idle";
  if (dept.kind === "studio") return (desk.storyboards || []).length > 0 ? "ready" : "building";
  if (dept.kind === "scripts") {
    if (desk.scripts.some((s) => s.state === "Stopped" || s.state === "Broken")) return "needs";
    if (desk.scripts.some((s) => s.state === "Waiting to run")) return "working";
    return desk.scripts.length > 0 ? "ready" : "idle";
  }
  if (dept.kind === "posting") {
    if (desk.overdue.length > 0) return "needs";
    if (desk.posts.some((p) => p.state === "Planned" || p.state === "Ready")) return "working";
    return "ready";
  }
  if (dept.kind === "analytics") return desk.results.length > 0 ? "working" : "idle";
  return "working";
}

// ---------- the app ----------

async function start() {
  const host = document.getElementById("live-app");
  if (!host) return;
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  } catch {
    return;
  }
  const style = el("style");
  style.textContent = CSS;
  document.head.append(style);

  const root = el("div", "tw-root");
  host.append(root);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  root.append(renderer.domElement);
  document.body.classList.add("scene-ready");

  // Shell.
  const top = el("div", "tw-top");
  const brand = el("div", "tw-brand");
  const mark = el("div", "tw-mark", "AI");
  const words = el("div");
  const brandSub = el("span", "", "New York HQ · Live");
  words.append(el("b", "", "AI Agents Company"), brandSub);
  brand.append(mark, words);
  const nav = el("nav", "tw-nav");
  const navLinks = new Map();
  for (const [href, label] of [["/chief", "Chief"], ["/today", "Today"], ["/money", "Money"], ["/posts", "Posting Desk"], ["/scripts", "Scripts"], ["/studio", "Studio"], ["/health", "Health"], ["/classic", "Classic"]]) {
    const a = el("a", "", label);
    a.href = href;
    nav.append(a);
    navLinks.set(href, a);
  }
  top.append(brand, nav);
  const dir = el("div", "tw-dir");
  const tip = el("div", "tw-tip");
  tip.style.opacity = "0";
  const hint = el("div", "tw-hint", "Click a floor to go inside · drag to turn around the city · scroll to zoom to the street");
  const card = el("aside", "tw-card");
  card.hidden = true;
  const back = el("button", "tw-back", "← Tower");
  back.hidden = true;
  const tags = el("div", "tw-tags");
  const fade = el("div", "tw-fade");
  root.append(tags, top, dir, tip, hint, card, back, fade);

  const dirButtons = new Map();
  for (const dept of DEPARTMENTS) {
    const b = el("button");
    const fl = el("span", "tw-fl", `${dept.from}F`);
    const text = el("span");
    text.append(el("span", "", dept.name), el("small", "", `${dept.agents.length} agents`));
    const dot = el("span", "tw-dot");
    b.append(fl, text, dot);
    b.addEventListener("click", () => enterFloor(dept));
    b.addEventListener("mouseenter", () => setHover(dept));
    b.addEventListener("mouseleave", () => setHover(null));
    dir.append(b);
    dirButtons.set(dept.id, { button: b, dot });
  }

  // Scenes and cameras.
  const city = buildCity();
  let lastSky = null;
  // Follow Japan time: re-light the city every 30 seconds.
  const applyClock = () => {
    const { hour, month } = japanClock();
    lastSky = city.setTime(hour, seasonOf(month), (state && state.weather) || previewWeather());
    const M = mats();
    M.view.map = lastSky.day > 0.5 ? M.viewDay : M.viewNight;
    M.view.needsUpdate = true;
    const wx = (state && state.weather) || previewWeather();
    brandSub.textContent = wx ? `New York HQ · Live · ${Math.round(wx.temperatureC)}°C ${wx.label}` : "New York HQ · Live";
  };
  applyClock();
  setInterval(applyClock, 30000);
  const cityCam = new THREE.PerspectiveCamera(32, 1, 1, 3000);
  const floorCam = new THREE.PerspectiveCamera(30, 1, 0.1, 400);
  const floors = new Map();
  let mode = "tower";
  let current = null;
  let hover = null;

  const view = { yaw: -0.55, pitch: 0.26, dist: 300, focusY: 72, targetFocusY: 72, targetDist: 300 };
  const fview = { yaw: 0.55, pitch: 0.78, dist: 34, targetDist: 34 };

  function resize() {
    const w = root.clientWidth;
    const h = root.clientHeight;
    renderer.setSize(w, h, false);
    cityCam.aspect = w / h;
    floorCam.aspect = w / h;
    cityCam.updateProjectionMatrix();
    floorCam.updateProjectionMatrix();
    view.targetDist = narrow() ? 420 : 300;
  }
  window.addEventListener("resize", resize);
  resize();

  function setHover(dept) {
    hover = dept;
    for (const zone of city.zones) {
      const on = dept !== null && zone.userData.dept.id === dept.id;
      zone.userData.target = on ? 1 : 0;
    }
    for (const [id, item] of dirButtons) item.button.classList.toggle("hot", dept !== null && id === dept.id);
    view.targetFocusY = dept === null ? 72 : ((dept.from + dept.to) / 2) * FLOOR_H;
    view.targetDist = dept === null ? (narrow() ? 420 : 300) : narrow() ? 300 : 185;
  }

  // Pointer: drag to turn, click to pick.
  const pointer = new THREE.Vector2();
  const ray = new THREE.Raycaster();
  let drag = null;
  renderer.domElement.addEventListener("pointerdown", (e) => {
    drag = { x: e.clientX, y: e.clientY, moved: 0 };
    renderer.domElement.setPointerCapture(e.pointerId);
  });
  renderer.domElement.addEventListener("pointermove", (e) => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    if (drag) {
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (mode === "tower") {
        view.yaw -= dx * 0.004;
        view.pitch = Math.max(0.14, Math.min(0.8, view.pitch + dy * 0.002));
      } else {
        fview.yaw -= dx * 0.005;
        fview.pitch = Math.max(0.25, Math.min(1.25, fview.pitch + dy * 0.004));
      }
      return;
    }
    if (mode === "tower") {
      ray.setFromCamera(pointer, cityCam);
      const hit = ray.intersectObjects(city.zones, false)[0];
      const dept = hit ? hit.object.userData.dept : null;
      if ((dept && dept.id) !== (hover && hover.id)) setHover(dept);
      renderer.domElement.style.cursor = dept ? "pointer" : "grab";
      if (dept) {
        tip.style.opacity = "1";
        tip.style.left = `${e.clientX - rect.left}px`;
        tip.style.top = `${e.clientY - rect.top}px`;
        const st = STATUS[deptStatus(dept)];
        tip.replaceChildren(el("b", "", `${dept.from}F – ${dept.to}F · ${dept.name}`), el("span", "", `${dept.agents.length} agents · ${st.word}`));
      } else {
        tip.style.opacity = "0";
      }
    }
  });
  renderer.domElement.addEventListener("pointerup", (e) => {
    const wasClick = drag && drag.moved < 6;
    drag = null;
    if (!wasClick || mode !== "tower") return;
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(pointer, cityCam);
    const hit = ray.intersectObjects(city.zones, false)[0];
    if (hit) enterFloor(hit.object.userData.dept);
  });
  renderer.domElement.addEventListener("pointerleave", () => {
    if (mode === "tower" && !drag) {
      setHover(null);
      tip.style.opacity = "0";
    }
  });
  renderer.domElement.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (mode === "tower") view.targetDist = Math.max(125, Math.min(420, view.targetDist + e.deltaY * 0.25));
    else fview.targetDist = Math.max(18, Math.min(90, fview.targetDist + e.deltaY * 0.03));
  }, { passive: false });
  back.addEventListener("click", () => leaveFloor());
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && mode === "floor") leaveFloor();
  });

  function transition(swap) {
    tip.style.opacity = "0";
    if (reduceMotion) {
      swap();
      return;
    }
    fade.classList.add("on");
    mode = "moving";
    setTimeout(() => {
      swap();
      tip.style.opacity = "0";
      requestAnimationFrame(() => fade.classList.remove("on"));
    }, 420);
  }

  function enterFloor(dept) {
    if (!floors.has(dept.id)) floors.set(dept.id, buildFloor(dept));
    drawDashboard(floors.get(dept.id).dashboard, state);
    setHover(dept);
    tip.style.opacity = "0";
    transition(() => {
      mode = "floor";
      current = dept;
      fview.yaw = 0.55;
      fview.pitch = 0.78;
      fview.dist = narrow() ? 90 : 66;
      fview.targetDist = narrow() ? 74 : 50;
      dir.hidden = true;
      hint.hidden = true;
      back.hidden = false;
      card.hidden = false;
      renderCard();
      try {
        history.replaceState(null, "", `#${dept.id}`);
      } catch {
        // ignore
      }
    });
  }

  function leaveFloor() {
    transition(() => {
      mode = "tower";
      current = null;
      dir.hidden = false;
      hint.hidden = false;
      back.hidden = true;
      card.hidden = true;
      tags.replaceChildren();
      setHover(null);
      try {
        history.replaceState(null, "", location.pathname);
      } catch {
        // ignore
      }
    });
  }

  // ---------- the card ----------

  function listOf(items, render, empty) {
    if (items.length === 0) return el("p", "", empty);
    const ul = el("ul", "tw-list");
    for (const item of items) ul.append(render(item));
    return ul;
  }

  function section(title, content) {
    const s = el("section");
    s.append(el("h3", "", title), content);
    return s;
  }

  function postItem(p) {
    const li = el("li");
    const row = el("div", "row");
    row.append(el("span", "tw-pill", p.platform), el("span", "", p.title));
    li.append(row, el("small", "", `${p.channel} · ${p.state}${p.date ? ` · ${p.date}` : ""}`));
    for (const problem of p.problems || []) li.append(el("small", "", `! ${problem}`));
    return li;
  }

  function renderCard() {
    if (!current) return;
    const dept = current;
    const desk = state && state.desk;
    const st = STATUS[deptStatus(dept)];
    const head = el("header");
    head.append(el("div", "tw-eyebrow", `Floors ${dept.from}–${dept.to}`), el("h2", "", dept.name), el("p", "", dept.blurb));
    const body = el("div", "tw-body");
    body.append(section("Agents", listOf(dept.agents, (a) => {
      const li = el("li");
      const row = el("div", "row");
      const dot = el("span", "tw-dot");
      dot.style.background = st.color;
      dot.style.marginLeft = "0";
      row.append(dot, el("b", "", a.name), el("small", "", a.role));
      li.append(row, el("small", "", st.word));
      return li;
    }, "")));
    if (!desk) {
      body.append(el("p", "", "The live numbers could not be read."));
    } else if (dept.kind === "scripts") {
      body.append(section("Scripts", listOf(desk.scripts, (s) => {
        const li = el("li");
        if (s.hasPackage) {
          const a = el("a", "", s.topic);
          a.href = `/scripts/${encodeURIComponent(s.id)}`;
          li.append(a);
        } else li.append(el("span", "", s.topic));
        li.append(el("small", "", `${s.state} · ${s.spent} USD${s.test ? " · test" : ""}${s.detail ? ` · ${s.detail}` : ""}`));
        return li;
      }, "No scripts yet.")));
    } else if (dept.kind === "posting") {
      body.append(section(`Today · ${desk.today}`, listOf(desk.posts, postItem, "Nothing to post today.")));
      if (desk.overdue.length > 0) body.append(section("Not recorded yet", listOf(desk.overdue, postItem, "")));
      body.append(section("Coming up", listOf(desk.upcoming.slice(0, 5), postItem, "Nothing planned.")));
    } else if (dept.kind === "analytics") {
      body.append(section("How posts did", listOf(desk.results, (r) => {
        const li = el("li");
        const row = el("div", "row");
        row.append(el("span", "tw-pill", r.platform), el("span", "", r.title));
        li.append(row, el("small", "", `${r.views} views · watched ${r.watched}`), el("small", "", r.verdict));
        return li;
      }, "No numbers yet. Send Claude a screenshot of a post's analytics.")));
    } else if (dept.kind === "studio") {
      body.append(section("Storyboards", listOf(desk.storyboards || [], (b) => {
        const li = el("li");
        const a = el("a", "", b.topic);
        a.href = `/studio/${encodeURIComponent(b.id)}`;
        li.append(a, el("small", "", `${b.shots} shots · ${b.seconds} s · ${b.map} map, ${b.image} image, ${b.clip} clip · mock, 0 credits`));
        for (const check of b.checks) li.append(el("small", "", check === "Storyboard OK." ? check : `! ${check}`));
        return li;
      }, "No storyboards yet.")));
      body.append(section("Status", el("p", "", "Mock only. Maps are drawn in code for free; images and clips will come from Higgsfield once the owner connects it with a key and a credit ceiling.")));
    } else {
      const s = state.summary || {};
      const stat = el("div", "tw-stat");
      const cell = (v, k) => {
        const d = el("div");
        d.append(el("b", "", v), el("small", "", k));
        return d;
      };
      const talk = el("a", "tw-talk", "Talk to the Chief →");
      talk.href = "/chief";
      body.append(talk);
      const m = state.money;
      stat.append(
        cell(m ? yen(m.incomeToday) : "-", "income today"),
        cell(m ? yen(m.incomeMonth) : "-", "this month"),
        cell(m ? yen(m.profitMonth) : "-", "profit"),
        cell(String(desk.posts.length), "posts today"),
        cell(String(desk.scripts.length), "scripts"),
        cell(s.mode === "live" ? "Live" : "Mock", "text mode"),
      );
      body.append(stat);
      body.append(section("Channels", listOf(desk.channels, (c) => {
        const li = el("li");
        li.append(el("b", "", c.name), el("small", "", c.active ? "Running" : "Paused"));
        return li;
      }, "No channels yet.")));
    }
    card.replaceChildren(head, body);
  }

  // ---------- data ----------

  async function load() {
    try {
      const response = await fetch("/office-state.json", { cache: "no-store" });
      if (response.ok) {
        state = await response.json();
        // Health shows a red mark when something needs attention.
        const healthLink = navLinks.get("/health");
        const problems = state.health ? state.health.problems : 0;
        healthLink.textContent = problems > 0 ? `Health · ${problems}` : "Health";
        healthLink.style.background = problems > 0 ? "rgba(255,90,90,.55)" : "";
        if (typeof applyClock === "function") applyClock();
        if (floors.has("executive")) drawDashboard(floors.get("executive").dashboard, state);
        for (const dept of DEPARTMENTS) {
          const item = dirButtons.get(dept.id);
          if (item) item.dot.style.background = STATUS[deptStatus(dept)].color;
        }
        if (mode === "floor") renderCard();
      }
    } catch {
      // keep the last state
    }
  }
  await load();
  setInterval(load, 15000);

  const wanted = DEPARTMENTS.find((d) => `#${d.id}` === location.hash);
  if (wanted) enterFloor(wanted);

  // ---------- frame loop ----------

  const clock = new THREE.Clock();
  const tmp = new THREE.Vector3();
  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    if (mode === "tower") {
      const k = 1 - Math.exp(-dt * 3);
      const streetFocus = 6 + 66 * Math.max(0, Math.min(1, (view.dist - 70) / 200));
      view.focusY += ((hover ? view.targetFocusY : streetFocus) - view.focusY) * k;
      view.dist += (view.targetDist - view.dist) * k;
      const drift = reduceMotion || drag ? 0 : Math.sin(t * 0.07) * 0.08;
      const yaw = view.yaw + drift;
      // Zoomed in, the camera tilts down to the street in front of the tower.
      const zf = Math.max(0, Math.min(1, (view.dist - 70) / 200));
      const near = hover ? 0 : 1 - zf;
      const pitch = view.pitch + near * 0.75;
      const tz = near * 16;
      cityCam.position.set(Math.sin(yaw) * view.dist, Math.max(4, view.focusY * 0.55 * (1 - near) + Math.sin(pitch) * view.dist), tz + Math.cos(yaw) * view.dist);
      const lookTarget = new THREE.Vector3(0, view.focusY * (1 - near * 0.8), tz);
      cityCam.lookAt(lookTarget);
      for (const zone of city.zones) {
        const target = zone.userData.target || 0;
        const cur = zone.userData.level || 0;
        const next = cur + (target - cur) * Math.min(1, dt * 8);
        zone.userData.level = next;
        zone.material.opacity = next * 0.28;
        zone.userData.edges.material.opacity = next * 0.95;
      }
      city.beacon.material.color.setHSL(0, 1, 0.4 + 0.25 * (Math.sin(t * 3) > 0 ? 1 : 0));
      if (!reduceMotion) city.street.update(dt, t);
      city.weatherTick(dt);
      renderer.render(city.scene, cityCam);
    } else if (current) {
      const f = floors.get(current.id);
      fview.dist += (fview.targetDist - fview.dist) * (1 - Math.exp(-dt * 3));
      floorCam.position.set(Math.sin(fview.yaw) * Math.cos(fview.pitch) * fview.dist, Math.sin(fview.pitch) * fview.dist, Math.cos(fview.yaw) * Math.cos(fview.pitch) * fview.dist);
      floorCam.lookAt(0, 0, 0);
      // Keep the model clear of the card: on wide screens shift the view left by half the card.
      const cw = root.clientWidth;
      const chh = root.clientHeight;
      const shiftX = narrow() ? 0 : Math.min(380, cw * 0.3) / 2;
      const shiftY = narrow() ? chh * 0.14 : 0;
      floorCam.setViewOffset(cw, chh, shiftX, shiftY, cw, chh);
      const status = deptStatus(current);
      const busy = status === "working" || status === "needs";
      lifeStep(f, busy, t, dt);
      const items = [];
      for (const p of f.people) {
        p.userData.head.getWorldPosition(tmp);
        tmp.y += 0.32;
        tmp.project(floorCam);
        items.push({ x: (tmp.x * 0.5 + 0.5) * root.clientWidth, y: (-tmp.y * 0.5 + 0.5) * root.clientHeight, agent: p.userData.agent, doing: p.userData.brain });
      }
      if (tags.childElementCount !== items.length) {
        tags.replaceChildren(...items.map(() => {
          const tag = el("div", "tw-tag");
          tag.append(el("i"), el("span"));
          return tag;
        }));
      }
      const color = STATUS[status].color;
      items.forEach((item, i) => {
        const tag = tags.children[i];
        tag.style.left = `${item.x}px`;
        tag.style.top = `${item.y}px`;
        tag.firstChild.style.background = color;
        const doing = item.doing.mode === "walk" ? "" : item.doing.task === "coffee" ? " · coffee" : item.doing.task === "chat" ? " · chatting" : item.doing.task === "window" ? " · break" : "";
        const label = `${item.agent.name}${doing}`;
        if (tag.lastChild.textContent !== label) tag.lastChild.textContent = label;
      });
      renderer.render(f.scene, floorCam);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

start();
