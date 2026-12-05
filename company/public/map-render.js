// Battle Atlas map-shot renderer. Runs in the office app (Edge) and draws each map
// shot of a storyboard in the paper + ink style, then records it as a video clip.
// Free: everything is drawn locally from the textures in assets/maps.
import * as THREE from "/vendor/three.module.js";

// The frame size: vertical 1080x1920 for shorts and clips, 1920x1080 for the weekly long video (D-074).
// Set once, before anything is drawn, from the page data.
export let W = 1080;
export let H = 1920;
export function setAspect(aspect) {
  if (aspect === "16:9") {
    W = 1920;
    H = 1080;
  } else {
    W = 1080;
    H = 1920;
  }
}
export const FPS = 30;
const PAPER = [236, 228, 208];
const SKY = [234, 226, 206];
const INK = [28, 28, 32];
const COLORS = { red: [186, 38, 28], blue: [36, 62, 130], ink: INK, river: [50, 80, 110], gold: [196, 150, 40], grey: [120, 110, 95], paper: PAPER };
const VEX = 0.05; // metres -> texture pixels (same as the original pipeline)
const FOV = (2 * Math.atan(960 / 1750) * 180) / Math.PI;

const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const colorOf = (name) => (Array.isArray(name) ? name : COLORS[name] ?? COLORS.ink);
const clamp01 = (x) => Math.max(0, Math.min(1, x));
export const ease = (x) => { x = clamp01(x); return x * x * x * (x * (x * 6 - 15) + 10); };
export const easeOut = (x) => { x = clamp01(x); return 1 - (1 - x) ** 3; };
export const back = (x) => { x = clamp01(x); const c = 1.5; return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2; };

// Camera keys: [t, lon, lat, dist, pitch] for maps, [t, lon, lat, radiusPx] for the globe.
export function keyAt(keys, t) {
  if (keys.length === 0) return [];
  if (t <= keys[0][0]) return keys[0].slice(1);
  for (let i = 0; i + 1 < keys.length; i += 1) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t >= a[0] && t <= b[0]) {
      const u = ease((t - a[0]) / Math.max(1e-6, b[0] - a[0]));
      return a.slice(1).map((v, k) => v + (b[k + 1] - v) * u);
    }
  }
  return keys[keys.length - 1].slice(1);
}

function globeRadiusAt(keys, t) {
  // zoom on a log scale so a 400 -> 6000 px push feels even
  if (t <= keys[0][0]) return keys[0][3];
  for (let i = 0; i + 1 < keys.length; i += 1) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t >= a[0] && t <= b[0]) {
      const u = ease((t - a[0]) / Math.max(1e-6, b[0] - a[0]));
      return Math.exp(Math.log(a[3]) + (Math.log(b[3]) - Math.log(a[3])) * u);
    }
  }
  return keys[keys.length - 1][3];
}

// Arc-length cut of a polyline at fraction u (0..1), densified for smooth drawing.
export function cutPath(pts, u, n = 160) {
  if (pts.length < 2) return pts.slice();
  const L = [0];
  for (let i = 1; i < pts.length; i += 1) L.push(L[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = L[L.length - 1] * clamp01(u);
  if (total <= 0) return [pts[0]];
  const out = [];
  for (let k = 0; k <= n; k += 1) {
    const s = (total * k) / n;
    let i = 0;
    while (i < pts.length - 2 && L[i + 1] < s) i += 1;
    const f = (s - L[i]) / Math.max(1e-9, L[i + 1] - L[i]);
    out.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f]);
  }
  return out;
}

// Smooth a few hand-placed points into a gentle curve (Catmull-Rom).
export function smooth(pts, per = 8) {
  if (pts.length < 3) return pts.slice();
  const out = [];
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < per; k += 1) {
      const t = k / per;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push([0, 1].map((j) => 0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3)));
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

async function loadFonts() {
  const faces = [new FontFace("Cinzel", "url(/fonts/Cinzel.ttf)", { weight: "400 900" }), new FontFace("Oswald", "url(/fonts/Oswald.ttf)", { weight: "200 700" })];
  for (const face of faces) {
    try {
      document.fonts.add(await face.load());
    } catch {
      // fall back to system serif / sans; the shot still renders
    }
  }
}

// Region masks: up to three regions in the R, G and B channels, blurred, and kept to land only.
// Built once per surface; the tint itself is applied on the GPU every frame.
function regionMask(width, height, regions, toPx, blur, landFrom) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const g = c.getContext("2d", { willReadFrequently: true });
  const channels = [];
  for (const region of regions.slice(0, 3)) {
    g.clearRect(0, 0, width, height);
    g.filter = `blur(${blur}px)`;
    g.fillStyle = "#fff";
    for (const poly of region.polygons) {
      g.beginPath();
      poly.forEach(([lon, lat], i) => {
        const [x, y] = toPx(lon, lat);
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      });
      g.closePath();
      g.fill();
    }
    g.filter = "none";
    channels.push(g.getImageData(0, 0, width, height).data);
  }
  let land = null;
  if (landFrom) {
    g.clearRect(0, 0, width, height);
    g.drawImage(landFrom, 0, 0, width, height);
    land = g.getImageData(0, 0, width, height).data;
  }
  const out = g.createImageData(width, height);
  const p = out.data;
  for (let i = 0; i < p.length; i += 4) {
    // land = warm paper/ink (red above green); sea = grey-green wash
    const onLand = land === null ? 1 : land[i] - land[i + 1] > 2 || land[i] < 120 ? 1 : 0;
    p[i] = channels[0] ? channels[0][i + 3] * onLand : 0;
    p[i + 1] = channels[1] ? channels[1][i + 3] * onLand : 0;
    p[i + 2] = channels[2] ? channels[2][i + 3] * onLand : 0;
    p[i + 3] = 255;
  }
  g.putImageData(out, 0, 0);
  return c;
}

function rawTexture(image, renderer) {
  const t = new THREE.Texture(image);
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  t.needsUpdate = true;
  return t;
}

const SURFACE_VERT = `
varying vec2 vUv;
varying float vDepth;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
const SURFACE_FRAG = `
uniform sampler2D map;
uniform sampler2D mask;
uniform vec3 tintColor[3];
uniform vec3 tintAmount;
uniform float snow;
uniform float opacity;
uniform float feather;
uniform vec3 fogColor;
uniform vec2 fogRange;
varying vec2 vUv;
varying float vDepth;
void main() {
  vec4 c = texture2D(map, vUv);
  vec3 m = texture2D(mask, vUv).rgb;
  vec3 col = c.rgb;
  col = mix(col, tintColor[0], 0.2 * tintAmount.x * m.r);
  col = mix(col, tintColor[1], 0.2 * tintAmount.y * m.g);
  col = mix(col, tintColor[2], 0.2 * tintAmount.z * m.b);
  col = mix(col, vec3(0.961, 0.965, 0.973), 0.35 * snow);
  if (fogRange.y > 0.0) col = mix(col, fogColor, smoothstep(fogRange.x, fogRange.y, vDepth));
  float a = opacity;
  if (feather > 0.0) {
    a *= smoothstep(0.0, feather, vUv.x) * smoothstep(0.0, feather, 1.0 - vUv.x) * smoothstep(0.0, feather, vUv.y) * smoothstep(0.0, feather, 1.0 - vUv.y);
  }
  gl_FragColor = vec4(col, a);
}`;

function surfaceMaterial(map, mask, { feather = 0, transparent = false, fog = null } = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: SURFACE_VERT,
    fragmentShader: SURFACE_FRAG,
    transparent,
    depthWrite: !transparent,
    uniforms: {
      map: { value: map },
      mask: { value: mask },
      tintColor: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
      tintAmount: { value: new THREE.Vector3() },
      snow: { value: 0 },
      opacity: { value: 1 },
      feather: { value: feather },
      fogColor: { value: new THREE.Vector3(SKY[0] / 255, SKY[1] / 255, SKY[2] / 255) },
      fogRange: { value: new THREE.Vector2(0, fog === null ? 0 : 1) },
    },
  });
}

function setSurfaceTint(material, regions, amount, snow = 0) {
  const u = material.uniforms;
  for (let k = 0; k < 3; k += 1) {
    const r = regions[k];
    const c = r ? colorOf(r.color) : [0, 0, 0];
    u.tintColor.value[k].set(c[0] / 255, c[1] / 255, c[2] / 255);
  }
  u.tintAmount.value.set(regions[0] ? amount * (regions[0].strength ?? 1) : 0, regions[1] ? amount * (regions[1].strength ?? 1) : 0, regions[2] ? amount * (regions[2].strength ?? 1) : 0);
  u.snow.value = snow;
}

class Overlay {
  constructor(ctx) {
    this.g = ctx;
  }
  text(x, y, txt, { font = "serif", size = 40, color = INK, alpha = 1, stroke = 6, weight = 700, align = "center", maxWidth = 0 } = {}) {
    const g = this.g;
    g.save();
    const family = font === "serif" ? "Cinzel, Georgia, 'Myanmar Text', serif" : "Oswald, 'Arial Narrow', 'Myanmar Text', sans-serif";
    g.font = `${weight} ${Math.max(4, size)}px ${family}`;
    if (maxWidth > 0) {
      const w = g.measureText(txt).width;
      if (w > maxWidth) g.font = `${weight} ${Math.max(4, Math.floor((size * maxWidth) / w))}px ${family}`;
    }
    g.textAlign = align;
    g.textBaseline = "middle";
    if (stroke > 0) {
      g.lineJoin = "round";
      g.lineWidth = stroke * 2;
      g.strokeStyle = rgb(PAPER, alpha * 0.95);
      g.strokeText(txt, x, y);
    }
    g.fillStyle = rgb(color, alpha);
    g.fillText(txt, x, y);
    g.restore();
  }
  arrow(pts, color, width, alpha = 1) {
    if (pts.length < 2) return;
    const g = this.g;
    const n = pts.length;
    g.save();
    g.lineCap = "round";
    for (const pass of ["shadow", "body"]) {
      for (let k = 1; k < n; k += 1) {
        const w = width * (0.35 + (0.65 * k) / n) * 2;
        g.lineWidth = w;
        g.strokeStyle = pass === "shadow" ? `rgba(0,0,0,${0.22 * alpha})` : rgb(color, alpha);
        const dx = pass === "shadow" ? 5 : 0;
        const dy = pass === "shadow" ? 7 : 0;
        g.beginPath();
        g.moveTo(pts[k - 1][0] + dx, pts[k - 1][1] + dy);
        g.lineTo(pts[k][0] + dx, pts[k][1] + dy);
        g.stroke();
      }
    }
    const k0 = Math.max(0, n - 6);
    const [x0, y0] = pts[k0];
    const [x1, y1] = pts[n - 1];
    const a = Math.atan2(y1 - y0, x1 - x0);
    const s = width * 2.4;
    g.fillStyle = rgb(color, alpha);
    g.beginPath();
    g.moveTo(x1 + Math.cos(a) * s, y1 + Math.sin(a) * s);
    g.lineTo(x1 + Math.cos(a + 2.4) * s, y1 + Math.sin(a + 2.4) * s);
    g.lineTo(x1 + Math.cos(a - 2.4) * s, y1 + Math.sin(a - 2.4) * s);
    g.closePath();
    g.fill();
    g.restore();
  }
  fortress(x, y, s, color, alpha = 1) {
    const g = this.g;
    g.save();
    g.fillStyle = rgb(color, alpha);
    g.strokeStyle = rgb(PAPER, alpha);
    g.lineWidth = 3;
    g.beginPath();
    g.rect(x - s, y - s * 0.5, 2 * s, s);
    for (let k = -2; k <= 2; k += 1) g.rect(x + k * s * 0.4 - s * 0.12, y - s * 0.85, s * 0.24, s * 0.36);
    g.stroke();
    g.fill();
    g.restore();
  }
  city(x, y, s, color, alpha = 1) {
    const g = this.g;
    g.save();
    g.fillStyle = rgb(PAPER, alpha);
    g.strokeStyle = rgb(color, alpha);
    g.lineWidth = s * 0.35;
    g.beginPath();
    g.arc(x, y, s, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = rgb(color, alpha);
    g.beginPath();
    g.arc(x, y, s * 0.45, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }
  cross(x, y, s, alpha = 1) {
    const g = this.g;
    g.save();
    g.strokeStyle = rgb(COLORS.red, alpha);
    g.lineWidth = 10;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(x - s, y - s);
    g.lineTo(x + s, y + s);
    g.moveTo(x - s, y + s);
    g.lineTo(x + s, y - s);
    g.stroke();
    g.restore();
  }
  box(x0, y0, x1, y1, r, fill, outline, w = 5) {
    const g = this.g;
    g.save();
    g.beginPath();
    g.roundRect(x0, y0, x1 - x0, y1 - y0, r);
    if (fill) {
      g.fillStyle = fill;
      g.fill();
    }
    if (outline) {
      g.lineWidth = w;
      g.strokeStyle = outline;
      g.stroke();
    }
    g.restore();
  }
}

// ---------- the 3D map (relief) ----------
class ReliefMap {
  constructor(renderer, info, texImg, heightImg, east, regions, details = []) {
    this.info = info;
    this.east = east;
    this.texImg = texImg;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(SKY[0] / 255, SKY[1] / 255, SKY[2] / 255);
    this.camera = new THREE.PerspectiveCamera(FOV, W / H, 5, 20000);
    const hc = document.createElement("canvas");
    hc.width = heightImg.width;
    hc.height = heightImg.height;
    const hg = hc.getContext("2d", { willReadFrequently: true });
    hg.drawImage(heightImg, 0, 0);
    this.hdata = hg.getImageData(0, 0, hc.width, hc.height).data;
    this.hw = hc.width;
    this.hh = hc.height;
    const geo = new THREE.PlaneGeometry(info.width, info.height, 575, 450);
    geo.rotateX(-Math.PI / 2);
    geo.translate(info.width / 2, 0, info.height / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i += 1) pos.setY(i, this.heightAtPx(pos.getX(i), pos.getZ(i)));
    // masks are drawn at half size: they are blurred anyway
    const mask = regionMask(info.width / 2, info.height / 2, regions, (lon, lat) => this.toPx(lon, lat).map((v) => v / 2), 4, texImg);
    this.material = surfaceMaterial(rawTexture(texImg, renderer), rawTexture(mask, renderer), { feather: 0.025, transparent: true, fog: true });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.renderOrder = 2;
    this.scene.add(this.mesh);
    // a wide, flat paper map of East Asia under the relief map so no edge shows
    const b = east.info;
    const [x0, z0] = this.toPx(b.lon0, b.lat1);
    const [x1, z1] = this.toPx(b.lon1, b.lat0);
    const baseGeo = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
    baseGeo.rotateX(-Math.PI / 2);
    baseGeo.translate((x0 + x1) / 2, -2, (z0 + z1) / 2);
    const bw = Math.round(east.img.width / 2);
    const bh = Math.round(east.img.height / 2);
    const baseMask = regionMask(bw, bh, regions, (lon, lat) => [((lon - b.lon0) / (b.lon1 - b.lon0)) * bw, ((b.lat1 - lat) / (b.lat1 - b.lat0)) * bh], 2, east.img);
    this.baseMaterial = surfaceMaterial(rawTexture(east.img, renderer), rawTexture(baseMask, renderer), { fog: true });
    const base = new THREE.Mesh(baseGeo, this.baseMaterial);
    base.renderOrder = 0;
    this.scene.add(base);
    // flat detail maps (sharper coasts) for places outside the relief map
    this.detailMaterials = [];
    for (const d of details) {
      const [dx0, dz0] = this.toPx(d.info.lon0, d.info.lat1);
      const [dx1, dz1] = this.toPx(d.info.lon1, d.info.lat0);
      const geo = new THREE.PlaneGeometry(dx1 - dx0, dz1 - dz0);
      geo.rotateX(-Math.PI / 2);
      geo.translate((dx0 + dx1) / 2, -1, (dz0 + dz1) / 2);
      const mw = Math.round(d.img.width / 2);
      const mh = Math.round(d.img.height / 2);
      const i = d.info;
      const mask = regionMask(mw, mh, regions, (lon, lat) => [((lon - i.lon0) / (i.lon1 - i.lon0)) * mw, ((i.lat1 - lat) / (i.lat1 - i.lat0)) * mh], 4, d.img);
      const material = surfaceMaterial(rawTexture(d.img, renderer), rawTexture(mask, renderer), { feather: 0.04, transparent: true, fog: true });
      const mesh = new THREE.Mesh(geo, material);
      mesh.renderOrder = 1;
      this.scene.add(mesh);
      this.detailMaterials.push(material);
    }
  }
  toPx(lon, lat) {
    const i = this.info;
    return [((lon - i.lon0) / (i.lon1 - i.lon0)) * i.width, ((i.lat1 - lat) / (i.lat1 - i.lat0)) * i.height];
  }
  heightAtPx(x, z) {
    // outside the relief map the ground is the flat East Asia map at sea level
    if (x < 0 || z < 0 || x > this.info.width || z > this.info.height) return 0;
    const fx = Math.min(this.hw - 1.001, Math.max(0, (x / this.info.width) * (this.hw - 1)));
    const fz = Math.min(this.hh - 1.001, Math.max(0, (z / this.info.height) * (this.hh - 1)));
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const ax = fx - x0;
    const az = fz - z0;
    const at = (xx, zz) => this.hdata[(zz * this.hw + xx) * 4];
    const v = (at(x0, z0) * (1 - ax) + at(x0 + 1, z0) * ax) * (1 - az) + (at(x0, z0 + 1) * (1 - ax) + at(x0 + 1, z0 + 1) * ax) * az;
    return (v / 255) * this.info.maxHeightM * VEX;
  }
  setTint(regions, amount, snow) {
    setSurfaceTint(this.material, regions, amount, snow);
    setSurfaceTint(this.baseMaterial, regions, amount, snow);
    for (const m of this.detailMaterials) setSurfaceTint(m, regions, amount, snow);
  }
  setCamera([lon, lat, dist, pitch]) {
    const [tx, tz] = this.toPx(lon, lat);
    const th = (pitch * Math.PI) / 180;
    this.camera.position.set(tx, dist * Math.sin(th), tz + dist * Math.cos(th));
    this.camera.up.set(0, pitch > 88 ? 0 : 1, pitch > 88 ? -1 : 0);
    this.camera.lookAt(tx, 0, tz);
    this.camera.updateMatrixWorld();
    for (const m of [this.material, this.baseMaterial, ...this.detailMaterials]) m.uniforms.fogRange.value.set(dist * 1.1, dist * 3.2);
  }
  project(lon, lat, lift = 15) {
    const [x, z] = this.toPx(lon, lat);
    const v = new THREE.Vector3(x, this.heightAtPx(x, z) + lift, z).project(this.camera);
    return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H, v.z < 1];
  }
}

// ---------- the globe ----------
function spherePatch(info, radius, segX, segY) {
  return new THREE.SphereGeometry(radius, segX, segY, ((info.lon0 + 180) * Math.PI) / 180, ((info.lon1 - info.lon0) * Math.PI) / 180, ((90 - info.lat1) * Math.PI) / 180, ((info.lat1 - info.lat0) * Math.PI) / 180);
}

class Globe {
  constructor(renderer, worldImg, relief, east, regions) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(PAPER[0] / 255, PAPER[1] / 255, PAPER[2] / 255);
    this.camera = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -100000, 100000);
    this.camera.position.set(0, 0, 50000);
    this.tilt = new THREE.Group();
    this.spin = new THREE.Group();
    this.tilt.add(this.spin);
    this.scene.add(this.tilt);
    const ww = 2048;
    const wh = 1024;
    const worldMask = regionMask(ww, wh, regions, (lon, lat) => [((lon + 180) / 360) * ww, ((90 - lat) / 180) * wh], 1.5, null);
    this.worldMat = surfaceMaterial(rawTexture(worldImg, renderer), rawTexture(worldMask, renderer));
    this.spin.add(new THREE.Mesh(new THREE.SphereGeometry(1, 192, 128), this.worldMat));
    // East Asia, then the relief map, laid on the globe as patches and faded in when close
    const e = east.info;
    const ew = Math.round(east.img.width / 2);
    const eh = Math.round(east.img.height / 2);
    const eastMask = regionMask(ew, eh, regions, (lon, lat) => [((lon - e.lon0) / (e.lon1 - e.lon0)) * ew, ((e.lat1 - lat) / (e.lat1 - e.lat0)) * eh], 2, east.img);
    this.eastMat = surfaceMaterial(rawTexture(east.img, renderer), rawTexture(eastMask, renderer), { feather: 0.06, transparent: true });
    this.eastPatch = new THREE.Mesh(spherePatch(e, 1.0002, 128, 96), this.eastMat);
    this.eastPatch.renderOrder = 1;
    this.spin.add(this.eastPatch);
    this.reliefMat = surfaceMaterial(relief.material.uniforms.map.value, relief.material.uniforms.mask.value, { feather: 0.1, transparent: true });
    this.patch = new THREE.Mesh(spherePatch(relief.info, 1.0004, 96, 64), this.reliefMat);
    this.patch.renderOrder = 2;
    this.spin.add(this.patch);
    this.rim = new THREE.Mesh(new THREE.RingGeometry(1, 1.012, 256), new THREE.MeshBasicMaterial({ color: new THREE.Color(INK[0] / 255, INK[1] / 255, INK[2] / 255) }));
    this.rim.position.z = 2;
    this.scene.add(this.rim);
  }
  setTint(regions, amount) {
    // the world texture is coarse, so its wash is a little stronger to read at a distance
    setSurfaceTint(this.worldMat, regions, Math.min(1.6, amount * 1.6));
    setSurfaceTint(this.eastMat, regions, amount);
    setSurfaceTint(this.reliefMat, regions, amount);
  }
  setCamera(lon, lat, radius) {
    this.spin.rotation.y = (-(lon + 90) * Math.PI) / 180;
    this.tilt.rotation.x = (lat * Math.PI) / 180;
    this.tilt.scale.setScalar(radius);
    this.rim.scale.setScalar(radius);
    this.eastMat.uniforms.opacity.value = clamp01((radius - 700) / 900);
    this.reliefMat.uniforms.opacity.value = clamp01((radius - 2200) / 1800);
    this.scene.updateMatrixWorld(true);
    this.camera.updateMatrixWorld();
  }
  project(lon, lat) {
    const la = (lat * Math.PI) / 180;
    const phi = ((lon + 180) * Math.PI) / 180;
    const local = new THREE.Vector3(-Math.cos(phi) * Math.cos(la), Math.sin(la), Math.sin(phi) * Math.cos(la));
    const world = local.applyMatrix4(this.spin.matrixWorld);
    const front = world.z > 0;
    const v = world.clone().project(this.camera);
    return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H, front];
  }
}

// ---------- one frame ----------
export class ShotPainter {
  constructor(canvas, spec, assets) {
    this.spec = spec;
    this.out = canvas;
    this.outCtx = canvas.getContext("2d");
    this.gl = document.createElement("canvas");
    this.gl.width = W;
    this.gl.height = H;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.gl, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(W, H, false);
    // tints follow the order of the spec's regions (up to three)
    this.regionOrder = Object.keys(spec.regions ?? {}).slice(0, 3);
    const regions = this.regionOrder.map((n) => this.region(n));
    const east = { info: assets.info.eastasia, img: assets.east };
    this.relief = new ReliefMap(this.renderer, assets.info.korea, assets.koreaTex, assets.koreaHeight, east, regions, assets.details ?? []);
    this.globe = new Globe(this.renderer, assets.world, this.relief, east, regions);
    this.gl.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.lost = true;
    });
    this.overlay = new Overlay(this.outCtx);
  }
  region(name) {
    const r = this.spec.regions[name];
    return { name, ...r, polygons: r.polygons ?? [r.polygon] };
  }
  // one entry per mask channel; regions not tinted in this shot get no strength
  regionsFor(names) {
    const on = new Set(names ?? []);
    return this.regionOrder.map((n) => ({ ...this.region(n), strength: on.has(n) ? this.region(n).strength ?? 1 : 0 }));
  }
  draw(shot, t) {
    if (this.lost) throw new Error("The graphics card stopped drawing (WebGL context lost). Close other apps and try again.");
    const g = this.outCtx;
    const o = this.overlay;
    const isGlobe = shot.view === "globe";
    const regions = this.regionsFor(shot.tint);
    const tintIn = shot.tintStart === undefined ? 1 : ease((t - shot.tintStart) / 1.0);
    let project;
    if (isGlobe) {
      const [lon, lat] = keyAt(shot.camera, t);
      const radius = globeRadiusAt(shot.camera, t);
      this.globe.setTint(regions, tintIn);
      this.globe.setCamera(lon, lat, radius);
      this.renderer.render(this.globe.scene, this.globe.camera);
      project = (lo, la) => this.globe.project(lo, la);
      this.zoomFactor = radius;
    } else {
      const cam = keyAt(shot.camera, t);
      const snow = shot.snow === undefined ? 0 : ease((t - shot.snow) / 1.5);
      this.relief.setTint(regions, tintIn, snow);
      this.relief.setCamera(cam);
      this.renderer.render(this.relief.scene, this.relief.camera);
      project = (lo, la, lift) => this.relief.project(lo, la, lift);
      this.zoomFactor = cam[2];
    }
    g.drawImage(this.gl, 0, 0);
    // horizon fade for tilted views
    if (!isGlobe) {
      const grad = g.createLinearGradient(0, 0, 0, 620);
      grad.addColorStop(0, rgb(SKY, 1));
      grad.addColorStop(0.55, rgb(SKY, 0.85));
      grad.addColorStop(1, rgb(SKY, 0));
      g.fillStyle = grad;
      g.fillRect(0, 0, W, 620);
    }
    const within = (a, b) => t >= (a ?? 0) && t < (b ?? Infinity);
    const fadeOut = (end) => (end === undefined ? 1 : 1 - ease((t - (end - 0.3)) / 0.3));
    // arrows
    for (const arrow of shot.arrows ?? []) {
      if (!within(arrow.start, arrow.until)) continue;
      const u = ease((t - (arrow.start ?? 0)) / Math.max(0.2, (arrow.end ?? (arrow.start ?? 0) + 2) - (arrow.start ?? 0)));
      const pts = cutPath(smooth(arrow.path), u).map(([lo, la]) => project(lo, la, 20));
      const alpha = fadeOut(arrow.until) * (arrow.faint ? 0.45 : 1);
      o.arrow(pts, colorOf(arrow.color ?? "red"), arrow.width ?? 26, alpha);
      if (arrow.label !== undefined && u > 0.6 && pts.length > 1) {
        const [x, y] = pts[pts.length - 1];
        const off = arrow.labelOffset ?? [0, -80];
        o.text(x + off[0], y + off[1], arrow.label, { font: "sans", size: arrow.labelSize ?? 46, color: colorOf(arrow.color ?? "red"), alpha: alpha * easeOut((u - 0.6) / 0.3) });
      }
    }
    // places
    for (const place of shot.places ?? []) {
      if (!within(place.start, place.until)) continue;
      const [x, y, front] = project(place.lon, place.lat, 25);
      if (!front) continue;
      const p = back((t - (place.start ?? 0)) / 0.35);
      const alpha = fadeOut(place.until);
      const color = colorOf(place.color ?? "blue");
      if (place.kind === "fortress") o.fortress(x, y, 20 * Math.max(0.2, p), color, alpha);
      else if (place.kind === "x") o.cross(x, y, 26 * Math.max(0.2, p), alpha);
      else o.city(x, y, 14 * Math.max(0.2, p), color, alpha);
      if (place.fallsAt !== undefined && t > place.fallsAt) o.cross(x, y - 8, 26 * back((t - place.fallsAt) / 0.35), alpha);
      if (place.name) o.text(x + (place.labelOffset?.[0] ?? 0), y + (place.labelOffset?.[1] ?? -55), place.name, { font: "sans", size: place.size ?? 32, color: place.labelColor ? colorOf(place.labelColor) : INK, alpha: alpha * clamp01(p) });
    }
    // labels
    for (const label of shot.labels ?? []) {
      if (!within(label.start, label.until)) continue;
      const [x, y, front] = label.screen ? [label.screen[0], label.screen[1], true] : project(label.lon, label.lat, 20);
      if (!front) continue;
      const p = back((t - (label.start ?? 0)) / 0.4);
      o.text(x, y, label.text, { font: label.font ?? "serif", size: (label.size ?? 40) * Math.max(0.2, p), color: colorOf(label.color ?? "ink"), alpha: fadeOut(label.until) });
    }
    // counter (big number that ticks)
    if (shot.counter && t >= (shot.counter.start ?? 0)) {
      const c = shot.counter;
      const u = ease((t - (c.start ?? 0)) / Math.max(0.2, (c.end ?? 2) - (c.start ?? 0)));
      const value = Math.round(c.from + (c.to - c.from) * u);
      const y = c.y ?? 470;
      o.box(W / 2 - 330, y - 70, W / 2 + 330, y + 70, 30, rgb(PAPER, 0.92), rgb(colorOf(c.color ?? "red")), 5);
      o.text(W / 2, y, `${c.prefix ?? ""}${value.toLocaleString("en-US")}${c.suffix ?? ""}`, { font: "sans", size: 84, color: colorOf(c.color ?? "red"), stroke: 0 });
      if (c.caption) o.text(W / 2, y + 108, c.caption, { font: "sans", size: 34, color: INK });
    }
    // stamp
    if (shot.stamp && t >= shot.stamp.start) {
      const s = shot.stamp;
      const p = back((t - s.start) / 0.5);
      const color = colorOf(s.color ?? "blue");
      const y = s.y ?? 470;
      const half = Math.min(500, 40 + s.text.length * 21);
      if (s.style === "outline") o.box(W / 2 - half, y - 70, W / 2 + half, y + 70, 24, rgb(PAPER, 0.94), rgb(color), 5);
      else o.box(W / 2 - half, y - 70, W / 2 + half, y + 70, 24, rgb(color, 0.92), null);
      o.text(W / 2, y, s.text, { font: s.font ?? "sans", size: (s.size ?? 68) * Math.max(0.3, p), color: s.style === "outline" ? color : PAPER, stroke: 0 });
      if (s.sub) o.text(W / 2, y + 112, s.sub, { font: "sans", size: 34, color: INK });
    }
    // header band
    const header = shot.header ?? this.spec.header;
    if (header && shot.header !== false) {
      o.text(W / 2, 140, header.date ?? "", { font: "serif", size: 56, color: COLORS.red, stroke: 6 });
      o.text(W / 2, 222, header.title ?? "", { font: "sans", size: header.titleSize ?? 86, color: INK, stroke: 7, maxWidth: 980 });
      if (header.sub) o.text(W / 2, 292, header.sub, { font: "sans", size: 34, color: COLORS.grey, stroke: 5, weight: 500 });
    }
    // footer (the draft cut's brand pack draws its own mark instead, D-080)
    if (!this.noMark) o.text(W > H ? W - 200 : W / 2, W > H ? 70 : H - 120, "BATTLE ATLAS", { font: "serif", size: 34, color: INK, stroke: 5, alpha: 0.85 });
    // fade in / out at the cut
    const dur = shot.seconds;
    const edge = Math.min(clamp01(t / 0.15), clamp01((dur - t) / 0.15));
    if (edge < 1 && shot.fade !== false) {
      g.fillStyle = rgb(PAPER, 1 - edge);
      g.fillRect(0, 0, W, H);
    }
  }
}

export async function loadAssets(base = "/maps") {
  const info = await (await fetch(`${base}/maps.json`)).json();
  const [koreaTex, koreaHeight, world, east] = await Promise.all([info.korea.texture, info.korea.heightmap, info.world.texture, info.eastasia.texture].map((f) => loadImage(`${base}/${f}`)));
  const details = await Promise.all((info.details ?? []).map(async (d) => ({ info: d, img: await loadImage(`${base}/${d.texture}`) })));
  await loadFonts();
  return { info, koreaTex, koreaHeight, world, east, details };
}

function pickMime() {
  const options = ["video/mp4;codecs=avc1.640028", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"];
  return options.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) ?? "";
}

// Records one shot in real time from the canvas. Resolves to a Blob.
export function recordShot(painter, canvas, shot) {
  return new Promise((resolve, reject) => {
    const mime = pickMime();
    const stream = canvas.captureStream(FPS);
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 14_000_000 });
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => resolve(new Blob(chunks, { type: (mime || "video/webm").split(";")[0] }));
    recorder.onerror = () => reject(new Error("Recording failed"));
    painter.draw(shot, 0);
    recorder.start(500);
    const t0 = performance.now();
    const tick = () => {
      const t = (performance.now() - t0) / 1000;
      painter.draw(shot, Math.min(t, shot.seconds));
      if (t >= shot.seconds) {
        setTimeout(() => recorder.stop(), 120);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

// ---------- frame-exact H.264 encoding (WebCodecs) + a tiny MP4 writer ----------
function box(type, ...parts) {
  const body = parts.flat();
  const size = 8 + body.reduce((n, p) => n + p.length, 0);
  const head = new Uint8Array(8);
  new DataView(head.buffer).setUint32(0, size);
  for (let i = 0; i < 4; i += 1) head[4 + i] = type.charCodeAt(i);
  return [head, ...body];
}
function u8(...bytes) {
  return new Uint8Array(bytes);
}
function u32(...values) {
  const a = new Uint8Array(values.length * 4);
  const d = new DataView(a.buffer);
  values.forEach((v, i) => d.setUint32(i * 4, v >>> 0));
  return a;
}
function u16(...values) {
  const a = new Uint8Array(values.length * 2);
  const d = new DataView(a.buffer);
  values.forEach((v, i) => d.setUint16(i * 2, v));
  return a;
}
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

// samples: [{ data: Uint8Array, key: boolean }], all one frame long.
function runLengths(values) {
  const out = [];
  for (const v of values) {
    const last = out[out.length - 1];
    if (last && last[1] === v) last[0] += 1;
    else out.push([1, v]);
  }
  return out;
}

function descriptor(tag, ...parts) {
  const body = parts.flat();
  const len = body.reduce((n, p) => n + p.length, 0);
  return [u8(tag, len), ...body];
}

// samples: [{ data: Uint8Array, key: boolean }], all one frame long.
// audio (optional): { codec: "aac" | "opus", samples: [{ data, duration }], description, sampleRate, channels, preSkip }
export function muxMp4(samples, avcC, width, height, fps, audio = null) {
  const timescale = fps * 1000;
  const frameDur = 1000;
  const duration = samples.length * frameDur;
  const ftyp = box("ftyp", new TextEncoder().encode("isom"), u32(0x200), new TextEncoder().encode("isomiso2avc1mp41"));
  const ftypLen = ftyp.reduce((n, p) => n + p.length, 0);
  const videoBytes = samples.reduce((n, s) => n + s.data.length, 0);
  const mdat = box("mdat", ...samples.map((s) => s.data), ...(audio ? audio.samples.map((s) => s.data) : []));
  const chunkOffset = ftypLen + 8;
  const keys = samples.map((s, i) => (s.key ? i + 1 : 0)).filter((i) => i > 0);
  const stbl = box(
    "stbl",
    box("stsd", u32(0, 1), box("avc1", u8(0, 0, 0, 0, 0, 0), u16(1), u16(0, 0), u32(0, 0, 0), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), new Uint8Array(32), u16(0x18, 0xffff), box("avcC", avcC))),
    box("stts", u32(0, 1, samples.length, frameDur)),
    box("stss", u32(0, keys.length, ...keys)),
    box("stsc", u32(0, 1, 1, samples.length, 1)),
    box("stsz", u32(0, 0, samples.length, ...samples.map((s) => s.data.length))),
    box("stco", u32(0, 1, chunkOffset)),
  );
  const videoTrak = box(
    "trak",
    box("tkhd", u32(3, 0, 0, 1, 0, duration, 0, 0), u16(0, 0, 0, 0), MATRIX, u32(width << 16, height << 16)),
    box(
      "mdia",
      box("mdhd", u32(0, 0, 0, timescale, duration), u16(0x55c4, 0)),
      box("hdlr", u32(0, 0), new TextEncoder().encode("vide"), u32(0, 0, 0), new TextEncoder().encode("VideoHandler\0")),
      box("minf", box("vmhd", u32(1), u16(0, 0, 0, 0)), box("dinf", box("dref", u32(0, 1), box("url ", u32(1)))), stbl),
    ),
  );
  const traks = [videoTrak];
  let audioMovieDur = 0;
  if (audio) {
    const rate = audio.sampleRate;
    const total = audio.samples.reduce((n, s) => n + s.duration, 0);
    const movieDur = Math.round((total / rate) * timescale);
    audioMovieDur = movieDur;
    const entry = audio.codec === "aac"
      ? box("mp4a", u8(0, 0, 0, 0, 0, 0), u16(1), u32(0, 0), u16(audio.channels, 16, 0, 0), u32(rate << 16),
        box("esds", u32(0), descriptor(3, u16(1), u8(0), descriptor(4, u8(0x40, 0x15, 0, 0, 0), u32(192000, 192000), descriptor(5, audio.description)), descriptor(6, u8(2)))))
      : box("Opus", u8(0, 0, 0, 0, 0, 0), u16(1), u32(0, 0), u16(audio.channels, 16, 0, 0), u32(rate << 16),
        box("dOps", u8(0, audio.channels), u16(audio.preSkip ?? 312), u32(rate), u16(0), u8(0)));
    const stts = runLengths(audio.samples.map((s) => s.duration));
    const astbl = box(
      "stbl",
      box("stsd", u32(0, 1), entry),
      box("stts", u32(0, stts.length, ...stts.flat())),
      box("stsc", u32(0, 1, 1, audio.samples.length, 1)),
      box("stsz", u32(0, 0, audio.samples.length, ...audio.samples.map((s) => s.data.length))),
      box("stco", u32(0, 1, chunkOffset + videoBytes)),
    );
    traks.push(box(
      "trak",
      box("tkhd", u32(3, 0, 0, 2, 0, movieDur, 0, 0), u16(0, 0, 0x0100, 0), MATRIX, u32(0, 0)),
      box(
        "mdia",
        box("mdhd", u32(0, 0, 0, rate, total), u16(0x55c4, 0)),
        box("hdlr", u32(0, 0), new TextEncoder().encode("soun"), u32(0, 0, 0), new TextEncoder().encode("SoundHandler\0")),
        box("minf", box("smhd", u32(0), u16(0, 0)), box("dinf", box("dref", u32(0, 1), box("url ", u32(1)))), astbl),
      ),
    ));
  }
  const movieDuration = Math.max(duration, audioMovieDur);
  const moov = box("moov", box("mvhd", u32(0, 0, 0, timescale, movieDuration, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, u32(0, 0, 0, 0, 0, 0, traks.length + 1)), ...traks);
  return new Blob([...ftyp, ...mdat, ...moov], { type: "video/mp4" });
}

// ---------- audio: mix the voice chunks, set the loudness, encode AAC (or Opus if AAC is missing) ----------
const AUDIO_RATE = 48000;

export async function audioEncoderConfig() {
  if (typeof AudioEncoder === "undefined") return null;
  for (const [codec, kind] of [["mp4a.40.2", "aac"], ["opus", "opus"]]) {
    const config = { codec, sampleRate: AUDIO_RATE, numberOfChannels: 2, bitrate: 192000 };
    try {
      if ((await AudioEncoder.isConfigSupported(config)).supported) return { config, kind };
    } catch {
      // try the next codec
    }
  }
  return null;
}

// Rough integrated loudness (LUFS-like): mean square over 400 ms blocks, ignoring near-silent blocks.
export function loudness(channels) {
  const n = channels[0].length;
  const block = Math.round(AUDIO_RATE * 0.4);
  const values = [];
  for (let i = 0; i + block <= n; i += block / 4) {
    let sum = 0;
    for (const ch of channels) for (let k = i; k < i + block; k += 1) sum += ch[k] * ch[k];
    const ms = sum / (block * channels.length);
    if (ms > 1e-7) values.push(ms);
  }
  if (values.length === 0) return -70;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return -0.691 + 10 * Math.log10(mean * 2);
}

// Reads a PCM WAV (8/16/24/32-bit integer or 32-bit float) into mono Float32 samples at its own rate.
export function parseWav(bytes) {
  const v = new DataView(bytes);
  const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (bytes.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let pos = 12;
  let fmt = null;
  while (pos + 8 <= bytes.byteLength) {
    const id = tag(pos);
    const size = v.getUint32(pos + 4, true);
    if (id === "fmt ") fmt = { format: v.getUint16(pos + 8, true), channels: v.getUint16(pos + 10, true), rate: v.getUint32(pos + 12, true), bits: v.getUint16(pos + 22, true) };
    if (id === "data" && fmt) {
      const end = Math.min(bytes.byteLength, pos + 8 + size);
      const step = (fmt.bits / 8) * fmt.channels;
      const frames = Math.floor((end - pos - 8) / step);
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i += 1) {
        let sum = 0;
        for (let c = 0; c < fmt.channels; c += 1) {
          const o = pos + 8 + i * step + (c * fmt.bits) / 8;
          if (fmt.format === 3 && fmt.bits === 32) sum += v.getFloat32(o, true);
          else if (fmt.bits === 16) sum += v.getInt16(o, true) / 32768;
          else if (fmt.bits === 24) sum += ((v.getUint8(o) | (v.getUint8(o + 1) << 8) | (v.getInt8(o + 2) << 16)) / 8388608);
          else if (fmt.bits === 32) sum += v.getInt32(o, true) / 2147483648;
          else if (fmt.bits === 8) sum += (v.getUint8(o) - 128) / 128;
        }
        out[i] = sum / fmt.channels;
      }
      return { samples: out, rate: fmt.rate };
    }
    pos += 8 + size + (size % 2);
  }
  return null;
}

function resample(samples, from, to) {
  if (from === to) return samples;
  const n = Math.floor((samples.length * to) / from);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const x = (i * from) / to;
    const k = Math.floor(x);
    const f = x - k;
    out[i] = (samples[k] ?? 0) * (1 - f) + (samples[k + 1] ?? samples[k] ?? 0) * f;
  }
  return out;
}

// Loads one audio file sent as JSON ({ wav: base64 }) and returns mono samples at AUDIO_RATE.
// The audio comes wrapped in JSON: download managers (for example IDM) catch .wav requests and answer the
// window with an empty reply, so the audio would never arrive.
async function loadMono(url) {
  const res = await fetch(url.replace(/\.wav$/, ".json"));
  if (!res.ok || res.status !== 200) throw new Error(`Audio file ${url} could not be loaded (${res.status}).`);
  const text = atob((await res.json()).wav);
  const raw = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) raw[i] = text.charCodeAt(i);
  const bytes = raw.buffer;
  const head = Array.from(new Uint8Array(bytes.slice(0, 16))).map((b) => b.toString(16).padStart(2, "0")).join(" ");
  const wav = parseWav(bytes);
  if (wav !== null) return resample(wav.samples, wav.rate, AUDIO_RATE);
  // other formats (for example MP3 music or a paid voice) are decoded by the browser
  try {
    const buffer = await new OfflineAudioContext(1, 1, AUDIO_RATE).decodeAudioData(bytes);
    const ch = buffer.getChannelData(0);
    if (buffer.numberOfChannels > 1) {
      const r = buffer.getChannelData(1);
      const mono = new Float32Array(ch.length);
      for (let i = 0; i < ch.length; i += 1) mono[i] = (ch[i] + r[i]) / 2;
      return resample(mono, buffer.sampleRate, AUDIO_RATE);
    }
    return resample(ch, buffer.sampleRate, AUDIO_RATE);
  } catch {
    throw new Error(`Audio file ${url} is not audio this window can read (${bytes.byteLength} bytes, starts ${head}).`);
  }
}

const KNEE = 0.6;
const CEILING = 0.89;
function limit(x) {
  const a = Math.abs(x);
  if (a <= KNEE) return x;
  return Math.sign(x) * (KNEE + (CEILING - KNEE) * Math.tanh((a - KNEE) / (CEILING - KNEE)));
}

// clips: [{ url, start }] voice chunks placed on a timeline of `seconds`.
// extras.bed: { url } a music bed, looped, at a constant level `bedBelowDb` under the voice (no ducking:
//   the owner rejected pumping), with one-second fades at the start and end.
// extras.sfx: [{ url, start }] sounds of at most 3 s each, kept under the voice (playbook 3.1 and 7).
// Returns planar stereo Float32Arrays at about `targetLufs`, peaks under about -1 dBFS.
export async function mixVoice(clips, seconds, targetLufs = -14, extras = {}) {
  const length = Math.ceil(seconds * AUDIO_RATE);
  const voice = new Float32Array(length);
  for (const clip of clips) {
    const mono = await loadMono(clip.url);
    const at = Math.max(0, Math.round(clip.start * AUDIO_RATE));
    for (let i = 0; i < mono.length && at + i < length; i += 1) voice[at + i] += mono[i];
    await yieldNow();
  }
  const measured = loudness([voice]);
  const voiceGain = Math.pow(10, (targetLufs - measured) / 20);
  const mix = new Float32Array(length);
  for (let i = 0; i < length; i += 1) mix[i] = voice[i] * voiceGain;
  const used = [];
  if (extras.bed) {
    const bed = await loadMono(extras.bed.url);
    if (bed.length > 0) {
      const bedLevel = loudness([bed]);
      const gain = Math.pow(10, (targetLufs - (extras.bed.belowDb ?? 10) - bedLevel) / 20);
      const fade = AUDIO_RATE;
      for (let i = 0; i < length; i += 1) {
        const env = Math.min(1, i / fade, (length - i) / fade);
        mix[i] += bed[i % bed.length] * gain * env;
      }
      used.push(extras.bed.id ?? "music");
    }
  }
  for (const fx of extras.sfx ?? []) {
    const sound = await loadMono(fx.url);
    const max = Math.min(sound.length, 3 * AUDIO_RATE);
    let peak = 0;
    for (let i = 0; i < max; i += 1) peak = Math.max(peak, Math.abs(sound[i]));
    const gain = peak > 0 ? 0.35 / peak : 0; // well under the voice peaks
    const at = Math.max(0, Math.round(fx.start * AUDIO_RATE));
    for (let i = 0; i < max && at + i < length; i += 1) {
      const env = Math.min(1, (max - i) / (0.1 * AUDIO_RATE));
      mix[at + i] += sound[i] * gain * env;
    }
    used.push(fx.id ?? "sfx");
  }
  // final level: correct the gain once more after the limiter
  let gain = 1;
  const out = new Float32Array(length);
  for (let pass = 0; pass < 3; pass += 1) {
    for (let i = 0; i < length; i += 1) out[i] = limit(mix[i] * gain);
    const now = loudness([out]);
    if (Math.abs(now - targetLufs) < 0.3) break;
    gain *= Math.pow(10, (targetLufs - now) / 20);
  }
  const channels = [out, new Float32Array(out)];
  return { channels, measured, applied: 20 * Math.log10(voiceGain * gain), final: loudness(channels), used };
}

export async function encodeAudio(channels, encoder) {
  const samples = [];
  let description = null;
  let failure = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig?.description && description === null) description = new Uint8Array(meta.decoderConfig.description instanceof ArrayBuffer ? meta.decoderConfig.description : meta.decoderConfig.description.buffer);
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, duration: Math.round(((chunk.duration ?? 0) * AUDIO_RATE) / 1e6) });
    },
    error: (e) => {
      failure = e;
    },
  });
  enc.configure(encoder.config);
  const n = channels[0].length;
  const frame = 1024;
  for (let i = 0; i < n; i += frame) {
    const len = Math.min(frame, n - i);
    const planar = new Float32Array(len * 2);
    planar.set(channels[0].subarray(i, i + len), 0);
    planar.set(channels[1].subarray(i, i + len), len);
    const data = new AudioData({ format: "f32-planar", sampleRate: AUDIO_RATE, numberOfFrames: len, numberOfChannels: 2, timestamp: Math.round((i / AUDIO_RATE) * 1e6), data: planar });
    enc.encode(data);
    data.close();
    if (i % (frame * 64) === 0) await yieldNow();
    if (failure) throw failure;
  }
  await enc.flush();
  enc.close();
  if (failure) throw failure;
  if (encoder.kind === "aac" && description === null) throw new Error("The AAC encoder gave no stream header");
  // durations: AAC frames are 1024 samples; fill any missing duration from that
  for (const s of samples) if (!s.duration) s.duration = encoder.kind === "aac" ? 1024 : 960;
  return { codec: encoder.kind, samples, description: description ?? new Uint8Array(0), sampleRate: AUDIO_RATE, channels: 2, preSkip: 312 };
}

const AVC_CODECS = ["avc1.640028", "avc1.4d0028", "avc1.42002a"];

export async function encoderConfig(bitrate = 12_000_000) {
  if (typeof VideoEncoder === "undefined") return null;
  for (const codec of AVC_CODECS) {
    const config = { codec, width: W, height: H, bitrate, framerate: FPS, avc: { format: "avc" } };
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    } catch {
      // try the next profile
    }
  }
  return null;
}

// Draws every frame at its exact time and encodes it; speed of the laptop does not matter.
// drawFrame(i) paints frame i onto canvas.
// Yields to the browser without timers: timers are slowed down when the window is behind other windows.
const channel = new MessageChannel();
const waiting = [];
channel.port1.onmessage = () => waiting.shift()?.();
export function yieldNow() {
  return new Promise((resolve) => {
    waiting.push(resolve);
    channel.port2.postMessage(0);
  });
}

// preview (optional): { width, height, bitrate, out } also encodes a small copy from the same frames in the
// same pass (for the phone review, D-072); its MP4 blob is put in preview.out.blob.
export async function encodeFrames(canvas, total, drawFrame, config, onProgress = () => {}, audio = null, preview = null) {
  const samples = [];
  let avcC = null;
  let failure = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig?.description && avcC === null) avcC = new Uint8Array(meta.decoderConfig.description instanceof ArrayBuffer ? meta.decoderConfig.description : meta.decoderConfig.description.buffer);
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, key: chunk.type === "key" });
    },
    error: (e) => {
      failure = e;
    },
  });
  encoder.configure(config);
  // the small copy: same frames drawn scaled onto a second canvas
  let small = null;
  if (preview) {
    small = { samples: [], avcC: null, canvas: new OffscreenCanvas(preview.width, preview.height) };
    small.ctx = small.canvas.getContext("2d");
    small.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig?.description && small.avcC === null) small.avcC = new Uint8Array(meta.decoderConfig.description instanceof ArrayBuffer ? meta.decoderConfig.description : meta.decoderConfig.description.buffer);
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        small.samples.push({ data, key: chunk.type === "key" });
      },
      error: (e) => {
        failure = e;
      },
    });
    small.encoder.configure({ ...config, width: preview.width, height: preview.height, bitrate: preview.bitrate });
  }
  let lastReport = 0;
  for (let i = 0; i < total; i += 1) {
    if (failure) throw failure;
    await drawFrame(i);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
    encoder.encode(frame, { keyFrame: i % FPS === 0 });
    frame.close();
    if (small) {
      small.ctx.drawImage(canvas, 0, 0, small.canvas.width, small.canvas.height);
      const sf = new VideoFrame(small.canvas, { timestamp: Math.round((i * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
      small.encoder.encode(sf, { keyFrame: i % (FPS * 2) === 0 });
      sf.close();
    }
    // keep the encoder's queue short so memory stays small and the window stays responsive
    let spins = 0;
    while ((encoder.encodeQueueSize > 3 || (small && small.encoder.encodeQueueSize > 3)) && !failure) {
      await new Promise((r) => setTimeout(r, spins++ < 20 ? 0 : 5));
    }
    await yieldNow();
    const now = performance.now();
    if (now - lastReport > 500) {
      lastReport = now;
      onProgress(i / total);
    }
  }
  await encoder.flush();
  encoder.close();
  if (small) {
    await small.encoder.flush();
    small.encoder.close();
  }
  if (failure) throw failure;
  if (avcC === null) throw new Error("The video encoder gave no stream header");
  if (small && small.avcC !== null) preview.out.blob = muxMp4(small.samples, small.avcC, preview.width, preview.height, FPS, audio);
  return muxMp4(samples, avcC, W, H, FPS, audio);
}

export function encodeShot(painter, canvas, shot, config, onProgress = () => {}) {
  return encodeFrames(canvas, Math.round(shot.seconds * FPS), (i) => painter.draw(shot, i / FPS), config, onProgress);
}

// ---------- page wiring ----------
async function main() {
  const dataEl = document.getElementById("render-data");
  if (dataEl === null) return;
  const data = JSON.parse(dataEl.textContent);
  const spec = data.spec;
  const status = document.getElementById("status");
  const say = (msg) => {
    if (status) status.textContent = msg;
  };
  setAspect(data.aspect);
  const canvas = document.getElementById("frame");
  canvas.width = W;
  canvas.height = H;
  say("Loading map textures...");
  const assets = await loadAssets();
  const painter = new ShotPainter(canvas, spec, assets);
  const params = new URLSearchParams(location.search);
  const only = params.get("shot");
  const shots = spec.shots.filter((s) => only === null || String(s.number) === only);
  if (params.has("t")) {
    // still preview of one moment
    painter.draw(shots[0], Number(params.get("t")));
    document.body.dataset.ready = "1";
    say(`Preview: shot ${shots[0].number} at ${params.get("t")} s`);
    return;
  }
  const start = async () => {
    const results = [];
    const config = params.get("realtime") === "1" ? null : await encoderConfig();
    for (const shot of shots) {
      say(`Drawing shot ${shot.number} (${shot.seconds} s)...`);
      const blob = config === null ? await recordShot(painter, canvas, shot) : await encodeShot(painter, canvas, shot, config, (u) => say(`Drawing shot ${shot.number}: ${Math.round(u * 100)}%`));
      say(`Saving shot ${shot.number}...`);
      const res = await fetch(`${data.saveUrl}/${shot.number}?token=${encodeURIComponent(data.token)}`, { method: data.saveMethod, headers: { "content-type": blob.type }, body: blob });
      results.push(`${shot.number}:${res.ok ? "saved" : "failed"}`);
    }
    document.body.dataset.done = results.join(",");
    say(`Done. ${results.join("  ")}`);
  };
  const button = document.getElementById("start");
  if (params.get("auto") === "1") {
    start().catch((e) => {
      say(`Stopped: ${e.message}`);
      document.body.dataset.error = e.message;
    });
  }
  else if (button) {
    button.hidden = false;
    button.addEventListener("click", () => {
      button.disabled = true;
      start().catch((e) => say(`Stopped: ${e.message}`));
    });
    painter.draw(shots[0], 1.5);
    say(`Ready: ${shots.length} map shot(s). Keep this window open while it records.`);
  }
  document.body.dataset.ready = "1";
}

main().catch((e) => {
  const status = document.getElementById("status");
  if (status) status.textContent = `Error: ${e.message}`;
  document.body.dataset.error = e.message;
});
