import * as THREE from "/vendor/three.module.js";

// Office interiors v7 (D-088): each department floor is a warm, lived-in office seen as a cut-away model:
// a glass meeting room, a block of cubicles on a rust carpet, the department's own work zone, a kitchen
// and a lounge, lit by warm pendant lamps. Agents sit at their own cubicle, go to their work station when
// the company really has work for them (from /office-live.json), and take breaks when it has none.
// Display only. The kit (materials, people, poses) comes from office-scene.js.

const W = 30;
const D = 18;
const HW = W / 2;
const HD = D / 2;

// Corridors people walk on: straight lines; a route goes from line to line at their crossings.
const LINES = {
  back: { z: -2.7, x0: -12.4, x1: 12.6 },
  aisle: { z: 1.55, x0: -12.4, x1: 7.6 },
  front: { z: 5.35, x0: -12.4, x1: 7.6 },
  left: { x: -12.4, z0: -2.7, z1: 5.35 },
  right: { x: 7.6, z0: -2.7, z1: 5.35 },
  east: { x: 12.6, z0: -2.7, z1: 1.0 },
};

const onLine = (name, p) => {
  const l = LINES[name];
  return l.z !== undefined ? Math.abs(p.z - l.z) < 0.01 && p.x >= l.x0 - 0.01 && p.x <= l.x1 + 0.01 : Math.abs(p.x - l.x) < 0.01 && p.z >= l.z0 - 0.01 && p.z <= l.z1 + 0.01;
};

const CROSSINGS = [];
for (const h of ["back", "aisle", "front"]) {
  for (const v of ["left", "right", "east"]) {
    const p = { x: LINES[v].x, z: LINES[h].z };
    if (onLine(h, p) && onLine(v, p)) CROSSINGS.push(p);
  }
}

// Shortest walk between two points that each lie on a corridor line.
function corridorPath(a, b) {
  const nodes = [a, b, ...CROSSINGS];
  const linked = (p, q) => Object.keys(LINES).some((n) => onLine(n, p) && onLine(n, q));
  const dist = nodes.map(() => Infinity);
  const prev = nodes.map(() => -1);
  const done = nodes.map(() => false);
  dist[0] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < nodes.length; i += 1) if (!done[i] && (u === -1 || dist[i] < dist[u])) u = i;
    if (u === -1 || dist[u] === Infinity) break;
    done[u] = true;
    if (u === 1) break;
    for (let v = 0; v < nodes.length; v += 1) {
      if (done[v] || !linked(nodes[u], nodes[v])) continue;
      const d = dist[u] + Math.hypot(nodes[u].x - nodes[v].x, nodes[u].z - nodes[v].z);
      if (d < dist[v]) {
        dist[v] = d;
        prev[v] = u;
      }
    }
  }
  const out = [];
  for (let i = 1; i !== -1 && i !== 0; i = prev[i]) out.unshift(nodes[i]);
  return out;
}

function rnd(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

let IM = null;
function interiorMats(kit) {
  if (IM) return IM;
  const tex = (w, h, paint, rx = 1, ry = 1) => {
    const t = kit.canvasTexture(w, h, paint);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry);
    return t;
  };
  const noise = (base, spread, seed) => (g, w, h) => {
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    const r = rnd(seed);
    for (let i = 0; i < 5200; i += 1) {
      const v = Math.floor(r() * spread);
      g.fillStyle = r() < 0.5 ? `rgba(255,255,255,${v / 900})` : `rgba(0,0,0,${v / 700})`;
      g.fillRect(r() * w, r() * h, 2, 2);
    }
  };
  const wood = tex(512, 512, (g, w, h) => {
    g.fillStyle = "#b8895a";
    g.fillRect(0, 0, w, h);
    const r = rnd(11);
    for (let y = 0; y < h; y += 32) {
      for (let x = (y / 32) % 2 === 0 ? 0 : -70; x < w; x += 140) {
        const t = r();
        g.fillStyle = `rgb(${172 + t * 34},${124 + t * 26},${78 + t * 20})`;
        g.fillRect(x + 1, y + 1, 138, 30);
        g.strokeStyle = "rgba(70,40,15,0.10)";
        for (let k = 0; k < 4; k += 1) {
          g.beginPath();
          g.moveTo(x, y + 5 + k * 7 + r() * 3);
          g.bezierCurveTo(x + 40, y + 4 + k * 7 + r() * 4, x + 90, y + 7 + k * 7 + r() * 4, x + 138, y + 5 + k * 7 + r() * 3);
          g.stroke();
        }
      }
    }
  }, 4, 2.4);
  IM = {
    wood: new THREE.MeshStandardMaterial({ map: wood, roughness: 0.62 }),
    rust: new THREE.MeshStandardMaterial({ map: tex(256, 256, noise("#a8523a", 60, 3), 6, 3), roughness: 1 }),
    slate: new THREE.MeshStandardMaterial({ map: tex(256, 256, noise("#4d5a66", 50, 5), 4, 3), roughness: 1 }),
    sand: new THREE.MeshStandardMaterial({ map: tex(256, 256, noise("#cdbb9c", 50, 7), 3, 3), roughness: 1 }),
    wall: new THREE.MeshStandardMaterial({ color: "#efe3d0", roughness: 0.92 }),
    wallDark: new THREE.MeshStandardMaterial({ color: "#3b4a4d", roughness: 0.9 }),
    cut: new THREE.MeshStandardMaterial({ color: "#2a2623", roughness: 0.9 }),
    slab: new THREE.MeshStandardMaterial({ color: "#d9cdb9", roughness: 0.9 }),
    walnut: new THREE.MeshStandardMaterial({ color: "#6d4a30", roughness: 0.5 }),
    oak: new THREE.MeshStandardMaterial({ color: "#c79c6c", roughness: 0.6 }),
    partition: new THREE.MeshStandardMaterial({ map: tex(128, 128, noise("#5d8c86", 40, 9), 2, 1), roughness: 1 }),
    partitionTrim: new THREE.MeshStandardMaterial({ color: "#c9ced1", roughness: 0.4, metalness: 0.5 }),
    metal: new THREE.MeshStandardMaterial({ color: "#b8bdc6", roughness: 0.35, metalness: 0.7 }),
    black: new THREE.MeshStandardMaterial({ color: "#1c1e23", roughness: 0.55 }),
    white: new THREE.MeshStandardMaterial({ color: "#f7f4ee", roughness: 0.6 }),
    cream: new THREE.MeshStandardMaterial({ color: "#e9dfcf", roughness: 1 }),
    leather: new THREE.MeshStandardMaterial({ color: "#7a4a2e", roughness: 0.6 }),
    green: new THREE.MeshStandardMaterial({ color: "#3f6b4f", roughness: 1 }),
    mustard: new THREE.MeshStandardMaterial({ color: "#d1a23f", roughness: 1 }),
    frame: new THREE.MeshStandardMaterial({ color: "#23262b", roughness: 0.5, metalness: 0.3 }),
    glass: new THREE.MeshStandardMaterial({ color: "#cfe3ee", transparent: true, opacity: 0.16, roughness: 0.05, depthWrite: false }),
    shade: new THREE.MeshStandardMaterial({ color: "#2a2a2e", roughness: 0.6, side: THREE.DoubleSide }),
    bulb: new THREE.MeshBasicMaterial({ color: "#ffd9a0" }),
    screenOff: new THREE.MeshStandardMaterial({ color: "#0c0f16", roughness: 0.25 }),
    paper: new THREE.MeshStandardMaterial({ color: "#fbf8f0", roughness: 0.9 }),
    red: new THREE.MeshStandardMaterial({ color: "#b8423a", roughness: 0.7 }),
    steel: new THREE.MeshStandardMaterial({ color: "#dfe3e8", roughness: 0.3, metalness: 0.5 }),
    leaf: new THREE.MeshStandardMaterial({ color: "#3f7a48", roughness: 0.9 }),
    leafDark: new THREE.MeshStandardMaterial({ color: "#2c5c3a", roughness: 0.9 }),
    pot: new THREE.MeshStandardMaterial({ color: "#c9b79f", roughness: 0.8 }),
    books: ["#b8423a", "#2f5d8a", "#d1a23f", "#3f6b4f", "#6b4a8a", "#e9dfcf", "#23262b", "#c96f3a"].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 })),
  };
  return IM;
}

export function buildInterior(dept, kit, month) {
  const K = kit.mats();
  const M = interiorMats(kit);
  const box = kit.box;
  const scene = new THREE.Scene();
  scene.background = kit.canvasTexture(16, 512, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "#252233");
    grad.addColorStop(1, "#0b0a10");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  });
  scene.add(new THREE.HemisphereLight("#ffe9d2", "#4a3f5e", 0.62));
  const sun = new THREE.DirectionalLight("#ffe2bd", 1.25);
  sun.position.set(-12, 26, 16);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -20;
  sun.shadow.camera.right = 20;
  sun.shadow.camera.top = 14;
  sun.shadow.camera.bottom = -14;
  sun.shadow.bias = -0.0004;
  sun.shadow.radius = 5;
  scene.add(sun);

  const g = new THREE.Group();
  const flat = (w, d, mat, x, z, y = 0.045) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z);
    m.receiveShadow = true;
    g.add(m);
    return m;
  };
  const at = (x, z, rot = 0) => {
    const n = new THREE.Group();
    n.position.set(x, 0, z);
    n.rotation.y = rot;
    g.add(n);
    return n;
  };
  const cyl = (rt, rb, h, mat, x, y, z, parent, seg = 16) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };

  // ---- shell: slab, floor, windows on the back and left, low cut walls at the front and right ----
  box(W + 0.7, 0.7, D + 0.7, M.slab, 0, -0.35, 0, g).castShadow = false;
  box(W, 0.04, D, M.wood, 0, 0.02, 0, g).castShadow = false;
  const view = new THREE.Mesh(new THREE.PlaneGeometry(W, 3.3), K.view);
  view.position.set(0, 1.7, -HD - 0.7);
  g.add(view);
  const view2 = new THREE.Mesh(new THREE.PlaneGeometry(D, 3.3), K.view);
  view2.position.set(-HW - 0.7, 1.7, 0);
  view2.rotation.y = Math.PI / 2;
  g.add(view2);
  box(W, 3.2, 0.05, M.glass, 0, 1.6, -HD, g).castShadow = false;
  box(0.05, 3.2, D, M.glass, -HW, 1.6, 0, g).castShadow = false;
  for (let x = -HW; x <= HW + 0.01; x += 3) box(0.1, 3.2, 0.1, M.frame, x, 1.6, -HD, g);
  for (let z = -HD; z <= HD + 0.01; z += 3) box(0.1, 3.2, 0.1, M.frame, -HW, 1.6, z, g);
  box(W, 0.14, 0.14, M.frame, 0, 3.22, -HD, g);
  box(0.14, 0.14, D, M.frame, -HW, 3.22, 0, g);
  box(W, 0.35, 0.3, M.wall, 0, 0.18, -HD + 0.12, g);
  box(0.3, 0.35, D, M.wall, -HW + 0.12, 0.18, 0, g);
  const lowWall = (w, d, x, z) => {
    box(w, 0.5, d, M.wall, x, 0.25, z, g);
    box(w, 0.03, d, M.cut, x, 0.515, z, g);
  };
  lowWall(W, 0.18, 0, HD);
  lowWall(0.18, D, HW, 0);
  const wall = (w, d, x, z, mat = M.wall, h = 2.5) => {
    box(w, h, d, mat, x, h / 2, z, g);
    box(w + 0.001, 0.03, d + 0.001, M.cut, x, h + 0.015, z, g);
  };
  const glassWall = (len, x, z, alongX) => {
    const w = alongX ? len : 0.05;
    const d = alongX ? 0.05 : len;
    box(w, 2.3, d, M.glass, x, 1.25, z, g).castShadow = false;
    box(alongX ? len : 0.1, 0.1, alongX ? 0.1 : len, M.frame, x, 0.1, z, g);
    box(alongX ? len : 0.1, 0.1, alongX ? 0.1 : len, M.frame, x, 2.42, z, g);
    const n = Math.max(1, Math.round(len / 1.5));
    for (let i = 0; i <= n; i += 1) {
      const o = -len / 2 + (len / n) * i;
      box(0.07, 2.4, 0.07, M.frame, alongX ? x + o : x, 1.25, alongX ? z : z + o, g);
    }
  };

  // ---- shared furniture ----
  const pendant = (x, z, y = 2.75, big = false, power = 16) => {
    const n = at(x, z);
    box(0.02, 3.4 - y, 0.02, M.black, 0, y + (3.4 - y) / 2 + 0.2, 0, n).castShadow = false;
    const r = big ? 0.42 : 0.26;
    const shade = new THREE.Mesh(new THREE.ConeGeometry(r, big ? 0.3 : 0.24, 20, 1, true), M.shade);
    shade.position.y = y + 0.12;
    n.add(shade);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(big ? 0.09 : 0.065, 12, 10), M.bulb);
    bulb.position.y = y + 0.03;
    n.add(bulb);
    if (power > 0) {
      const light = new THREE.PointLight("#ffc98f", power * 1.9, 9.5, 1.7);
      light.position.set(x, y - 0.1, z);
      g.add(light);
    }
  };
  const officeChair = (x, z, rot = 0, mat = M.black) => {
    const c = at(x, z, rot);
    cyl(0.03, 0.03, 0.36, M.metal, 0, 0.26, 0, c, 8);
    for (let k = 0; k < 5; k += 1) {
      const leg = box(0.05, 0.03, 0.3, M.black, Math.sin(k * 1.257) * 0.15, 0.06, Math.cos(k * 1.257) * 0.15, c);
      leg.rotation.y = k * 1.257;
    }
    kit.rounded(0.5, 0.09, 0.48, 0.045, mat, 0, 0.47, 0, c);
    const back = kit.rounded(0.46, 0.5, 0.08, 0.04, mat, 0, 0.82, 0.25, c);
    back.rotation.x = -0.1;
    box(0.05, 0.2, 0.04, M.metal, 0, 0.56, 0.27, c);
    return c;
  };
  const monitor = (parent, x, z, w = 0.62, mat = M.screenOff) => {
    box(w + 0.04, w * 0.6 + 0.04, 0.035, M.black, x, 0.79 + 0.14 + w * 0.3, z, parent);
    const s = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 0.6), mat);
    s.position.set(x, 0.79 + 0.14 + w * 0.3, z + 0.02);
    parent.add(s);
    box(0.05, 0.16, 0.05, M.black, x, 0.86, z - 0.02, parent);
    box(0.22, 0.015, 0.16, M.black, x, 0.79, z - 0.02, parent);
    return s;
  };
  const plant = (x, z, size = 1, tall = false) => {
    cyl(0.24 * size, 0.18 * size, 0.46 * size, M.pot, x, 0.23 * size, z, g);
    if (tall) {
      cyl(0.035, 0.05, 1.1 * size, M.walnut, x, 0.46 * size + 0.5 * size, z, g, 8);
      for (let i = 0; i < 7; i += 1) {
        const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.3 * size, 10, 8), i % 2 ? M.leaf : M.leafDark);
        leaf.scale.set(1, 0.35, 0.45);
        leaf.position.set(x + Math.cos(i * 0.9) * 0.32 * size, (1.35 + (i % 3) * 0.16) * size, z + Math.sin(i * 0.9) * 0.32 * size);
        leaf.rotation.set(0.3, i * 0.9, 0.5);
        leaf.castShadow = true;
        g.add(leaf);
      }
      return;
    }
    for (let i = 0; i < 6; i += 1) {
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.23 * size, 10, 8), i % 2 ? M.leaf : M.leafDark);
      leaf.position.set(x + Math.cos(i * 1.3) * 0.16 * size, (0.6 + i * 0.1) * size, z + Math.sin(i * 1.3) * 0.16 * size);
      leaf.castShadow = true;
      g.add(leaf);
    }
  };
  const bookshelf = (x, z, rot = 0, w = 1.6, h = 2.1, seed = 1) => {
    const s = at(x, z, rot);
    box(w, h, 0.38, M.walnut, 0, h / 2, 0, s);
    const r = rnd(seed * 97 + 3);
    const rows = Math.floor(h / 0.48);
    for (let k = 0; k < rows; k += 1) {
      const y = 0.12 + k * 0.48;
      box(w - 0.1, 0.38, 0.02, M.black, 0, y + 0.19, -0.1, s).castShadow = false;
      let bx = -w / 2 + 0.1;
      while (bx < w / 2 - 0.16) {
        const bw = 0.04 + r() * 0.06;
        const bh = 0.24 + r() * 0.12;
        if (r() < 0.86) box(bw, bh, 0.24, M.books[Math.floor(r() * M.books.length)], bx + bw / 2, y + bh / 2 + 0.02, 0.05, s).castShadow = false;
        bx += bw + 0.008;
      }
      box(w - 0.06, 0.03, 0.36, M.walnut, 0, y, 0.01, s).castShadow = false;
    }
    return s;
  };
  const screenCanvas = (w, h) => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    return { canvas, tex: texture, mat: new THREE.MeshBasicMaterial({ map: texture }) };
  };
  const wallTv = (x, y, z, w, h, rot, board) => {
    const n = at(x, z, rot);
    box(w + 0.12, h + 0.12, 0.06, M.black, 0, y, 0, n);
    const s = new THREE.Mesh(new THREE.PlaneGeometry(w, h), board.mat);
    s.position.set(0, y, 0.035);
    n.add(s);
  };
  const sofa = (x, z, rot, w, mat) => {
    const s = at(x, z, rot);
    box(w, 0.16, 0.9, M.walnut, 0, 0.14, 0, s);
    kit.rounded(w - 0.06, 0.26, 0.82, 0.13, mat, 0, 0.36, 0.02, s);
    kit.rounded(w - 0.06, 0.5, 0.26, 0.13, mat, 0, 0.66, 0.36, s);
    kit.rounded(0.26, 0.42, 0.86, 0.12, mat, -w / 2 + 0.1, 0.5, 0, s);
    kit.rounded(0.26, 0.42, 0.86, 0.12, mat, w / 2 - 0.1, 0.5, 0, s);
    for (const sx of [-w / 4, w / 4]) kit.rounded(0.42, 0.34, 0.12, 0.06, M.mustard, sx, 0.62, 0.2, s).rotation.x = -0.25;
    return s;
  };
  const armchair = (x, z, rot, mat) => {
    const s = at(x, z, rot);
    kit.rounded(0.8, 0.26, 0.76, 0.13, mat, 0, 0.36, 0, s);
    kit.rounded(0.8, 0.5, 0.22, 0.11, mat, 0, 0.66, 0.3, s);
    for (const k of [-1, 1]) box(0.05, 0.3, 0.05, M.walnut, k * 0.32, 0.12, -0.28, s);
    for (const k of [-1, 1]) box(0.05, 0.3, 0.05, M.walnut, k * 0.32, 0.12, 0.28, s);
  };
  const frameArt = (x, y, z, rot, w, h, colors) => {
    const n = at(x, z, rot);
    box(w + 0.08, h + 0.08, 0.04, M.walnut, 0, y, 0, n).castShadow = false;
    const art = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: kit.canvasTexture(128, Math.round((128 * h) / w), (c, cw, ch) => {
      c.fillStyle = colors[0];
      c.fillRect(0, 0, cw, ch);
      c.fillStyle = colors[1];
      c.beginPath();
      c.arc(cw * 0.36, ch * 0.58, ch * 0.3, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = colors[2];
      c.fillRect(cw * 0.55, ch * 0.2, cw * 0.3, ch * 0.6);
    }) }));
    art.position.set(0, y, 0.025);
    n.add(art);
  };

  // ---- 1. the glass meeting room (back left) ----
  flat(8.6, 5.6, M.slate, -10.5, -6);
  wall(0.16, 5.9, -6.1, -5.95, M.wallDark);
  glassWall(3.3, -13.15, -3.2, true);
  glassWall(3.6, -8, -3.2, true);
  const meetBoard = screenCanvas(768, 432);
  wallTv(-6.2, 1.55, -6, 3.1, 1.75, -Math.PI / 2, meetBoard);
  const table = at(-10.6, -6);
  box(5.4, 0.09, 1.5, M.walnut, 0, 0.75, 0, table);
  for (const tx of [-1.7, 1.7]) box(0.5, 0.7, 0.9, M.black, tx, 0.36, 0, table);
  const meetSeats = [];
  for (const dx of [-1.9, -0.65, 0.65, 1.9]) {
    officeChair(-10.6 + dx, -7.25, Math.PI, M.leather);
    officeChair(-10.6 + dx, -4.75, 0, M.leather);
    meetSeats.push({ x: -10.6 + dx, z: -4.75, rot: 0 }, { x: -10.6 + dx, z: -7.25, rot: Math.PI });
    box(0.3, 0.012, 0.21, M.paper, -10.6 + dx, 0.802, -5.62, g).castShadow = false;
  }
  box(0.36, 0.02, 0.26, M.metal, -10.6, 0.81, -6.25, g);
  for (const px of [-12.4, -10.6, -8.8]) pendant(px, -6, 2.3, false, px === -10.6 ? 10 : 0);
  plant(-14.1, -8.1, 1.3, true);
  frameArt(-13.2, 1.6, -8.86, 0, 1.2, 0.8, ["#e9dfcf", "#b8423a", "#2f5d8a"]);

  // ---- 2. the cubicle block on its carpet (centre) ----
  const n = dept.agents.length;
  const perRow = Math.max(3, Math.ceil(n / 2));
  const pitch = 3.3;
  const blockW = perRow * pitch;
  const cx0 = -2.6 - blockW / 2 + pitch / 2;
  flat(blockW + 2.2, 7.2, M.rust, -2.6, 1.55);
  const screens = [];
  const seats = [];
  const cubicle = (x, z, rot, index) => {
    const c = at(x, z, rot);
    // desk along the back partition with a return on the right; the person sits at local (0, 0.75) facing -z
    box(1.9, 0.05, 0.78, M.oak, 0, 0.765, -0.02, c);
    box(0.7, 0.05, 1.1, M.oak, 0.95, 0.765, 0.55, c);
    box(0.05, 0.74, 0.7, M.white, -0.9, 0.37, 0, c);
    box(0.45, 0.6, 0.55, M.white, 1.0, 0.3, 0.75, c);
    // fabric partitions with a trim on top
    const part = (w, d, px, pz) => {
      box(w, 1.32, d, M.partition, px, 0.68, pz, c);
      box(w + 0.02, 0.04, d + 0.02, M.partitionTrim, px, 1.36, pz, c).castShadow = false;
    };
    part(2.9, 0.07, 0.2, -0.46);
    part(0.07, 1.9, -1.24, 0.46);
    part(0.07, 1.9, 1.64, 0.46);
    const mat = new THREE.MeshBasicMaterial({ color: "#0c0f16" });
    const s1 = monitor(c, -0.18, -0.22, 0.6, mat);
    const s2 = monitor(c, 0.52, -0.2, 0.5, mat);
    s2.rotation.y = -0.35;
    box(0.42, 0.015, 0.14, M.black, -0.12, 0.8, 0.14, c).castShadow = false;
    box(0.07, 0.02, 0.11, M.black, 0.26, 0.8, 0.16, c).castShadow = false;
    const r = rnd(index * 53 + dept.id.length);
    // small personal things: a mug, papers, a lamp or a plant, notes pinned on the partition
    cyl(0.04, 0.035, 0.09, M.books[Math.floor(r() * 5)], -0.62, 0.84, 0.12, c, 10);
    box(0.24, 0.02, 0.32, M.paper, 0.95, 0.8, 0.5, c).castShadow = false;
    if (r() < 0.6) {
      cyl(0.07, 0.06, 0.1, M.pot, 1.0, 0.84, 0.05, c, 10);
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), M.leaf);
      leaf.position.set(1.0, 0.98, 0.05);
      c.add(leaf);
    } else {
      box(0.1, 0.02, 0.1, M.black, 1.0, 0.8, 0.05, c);
      box(0.02, 0.3, 0.02, M.black, 1.0, 0.95, 0.05, c);
      const head = box(0.22, 0.03, 0.08, M.black, 0.92, 1.1, 0.07, c);
      head.rotation.z = 0.2;
    }
    for (let k = 0; k < 3; k += 1) box(0.16, 0.16, 0.01, M.books[(index + k * 2) % M.books.length], -0.8 + k * 0.24 + r() * 0.05, 1.08 + r() * 0.08, -0.42, c).castShadow = false;
    officeChair(x + Math.sin(rot) * 0.78, z + Math.cos(rot) * 0.78, rot + (r() - 0.5) * 0.5);
    screens.push({ mat, on: false, seed: index });
    seats.push({ x: x + Math.sin(rot) * 0.76, z: z + Math.cos(rot) * 0.76, rot, door: { x: x + Math.sin(rot) * 0.76, z: LINES.aisle.z } });
  };
  for (let i = 0; i < perRow * 2; i += 1) {
    const col = Math.floor(i / 2);
    const backRow = i % 2 === 0;
    cubicle(cx0 + col * pitch, backRow ? -0.75 : 3.85, backRow ? 0 : Math.PI, i);
  }
  for (let c = 0; c < perRow; c += 1) pendant(cx0 + c * pitch + 0.2, 1.55, 2.9, false, c % 2 === 0 || perRow < 3 ? 8 : 0);
  // printer corner and a water cooler by the left corridor
  box(0.8, 0.75, 0.6, M.white, -14.2, 0.38, 1.0, g);
  box(0.7, 0.3, 0.5, M.black, -14.2, 0.9, 1.0, g);
  box(0.5, 0.02, 0.3, M.paper, -14.2, 1.06, 1.0, g).castShadow = false;
  cyl(0.17, 0.17, 0.95, M.white, -14.3, 0.48, 3.1, g);
  cyl(0.15, 0.13, 0.42, new THREE.MeshStandardMaterial({ color: "#9cc8e8", transparent: true, opacity: 0.6, roughness: 0.1 }), -14.3, 1.16, 3.1, g);
  plant(-14.2, 5.6, 1.2);

  // ---- 2b. the project corner (front left): a standing table, a whiteboard on wheels, shelves ----
  flat(8.4, 2.9, M.slate, -9.6, 7.35);
  bookshelf(-14.55, 7.4, Math.PI / 2, 1.9, 1.5, 4);
  const proj = at(-9.2, 7.5);
  box(3.4, 0.07, 0.9, M.oak, 0, 1.04, 0, proj);
  for (const lx of [-1.5, 1.5]) box(0.07, 1.0, 0.7, M.black, lx, 0.52, 0, proj);
  box(0.36, 0.02, 0.25, M.metal, -0.7, 1.09, 0.05, proj);
  box(0.3, 0.012, 0.21, M.paper, 0.3, 1.085, -0.1, proj).castShadow = false;
  cyl(0.04, 0.035, 0.09, M.red, 0.9, 1.12, 0.15, proj, 10);
  for (const sx of [-1, 0, 1]) {
    cyl(0.19, 0.19, 0.06, M.mustard, -9.2 + sx, 0.74, 6.75, g);
    cyl(0.025, 0.025, 0.72, M.metal, -9.2 + sx, 0.37, 6.75, g, 8);
    cyl(0.17, 0.17, 0.02, M.metal, -9.2 + sx, 0.02, 6.75, g);
  }
  const wb = at(-5.6, 7.7, -0.5);
  box(2.0, 1.2, 0.04, M.white, 0, 1.35, 0, wb);
  box(2.08, 0.05, 0.07, M.metal, 0, 1.97, 0, wb);
  box(2.08, 0.05, 0.07, M.metal, 0, 0.73, 0, wb);
  for (const lx of [-1, 1]) {
    box(0.05, 1.95, 0.05, M.metal, lx, 0.98, 0, wb);
    box(0.05, 0.05, 0.6, M.metal, lx, 0.04, 0, wb);
  }
  for (let k = 0; k < 9; k += 1) box(0.2, 0.2, 0.01, M.books[[0, 2, 3, 1][k % 4]], -0.7 + (k % 3) * 0.28, 1.65 - Math.floor(k / 3) * 0.28, -0.03, wb).castShadow = false;
  box(0.7, 0.5, 0.005, M.partition, 0.55, 1.4, -0.03, wb).castShadow = false;

  // ---- 2c. table tennis and bean bags (front centre) ----
  const pp = at(1.6, 7.45);
  box(2.74, 0.05, 1.52, new THREE.MeshStandardMaterial({ color: "#2f6d8f", roughness: 0.6 }), 0, 0.76, 0, pp);
  box(2.74, 0.052, 0.02, M.white, 0, 0.761, 0, pp).castShadow = false;
  box(0.02, 0.15, 1.6, M.white, 0, 0.86, 0, pp).castShadow = false;
  for (const lx of [-1.1, 1.1]) for (const lz of [-0.6, 0.6]) box(0.06, 0.74, 0.06, M.black, lx, 0.37, lz, pp);
  cyl(0.08, 0.08, 0.015, M.red, -0.8, 0.795, 0.3, pp, 14);
  cyl(0.08, 0.08, 0.015, M.black, 0.9, 0.795, -0.35, pp, 14);
  for (const [bx, bz, mat] of [[4.6, 7.7, M.mustard], [5.7, 7.0, M.red]]) {
    const bag = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 12), mat);
    bag.scale.set(1, 0.62, 1);
    bag.position.set(bx, 0.3, bz);
    bag.castShadow = true;
    g.add(bag);
  }
  pendant(1.6, 7.45, 2.5, true, 12);
  pendant(-9.2, 7.5, 2.5, true, 12);

  // ---- 3. the kitchen and café (back right) ----
  flat(8.6, 5.4, M.sand, 10.6, -6.1);
  wall(0.16, 3.3, 6.2, -7.3, M.wall);
  const kitchen = at(11.2, -8.45);
  box(6.4, 0.92, 0.7, M.wallDark, 0, 0.46, 0, kitchen);
  box(6.5, 0.05, 0.76, M.walnut, 0, 0.945, 0, kitchen);
  box(6.4, 0.7, 0.36, M.wallDark, 0, 2.05, -0.16, kitchen);
  box(0.42, 0.5, 0.4, M.black, -2.2, 1.22, -0.05, kitchen);
  box(0.3, 0.05, 0.2, new THREE.MeshStandardMaterial({ color: "#c0392b", emissive: "#ff5a3c", emissiveIntensity: 0.7 }), -2.2, 1.4, 0.16, kitchen);
  for (let k = 0; k < 4; k += 1) cyl(0.045, 0.04, 0.09, M.white, -1.5 + k * 0.16, 1.02, 0.1, kitchen, 10);
  box(0.6, 0.04, 0.45, M.steel, 0.4, 0.96, 0, kitchen);
  cyl(0.02, 0.02, 0.3, M.metal, 0.4, 1.12, -0.2, kitchen, 8);
  box(0.5, 0.32, 0.36, M.steel, 1.8, 1.14, -0.05, kitchen);
  box(0.95, 2.15, 0.78, M.steel, 14.25, 1.08, -6.6, g);
  box(0.03, 0.9, 0.04, M.metal, 13.74, 1.3, -6.3, g);
  const high = at(10.2, -5.4);
  box(2.6, 0.07, 0.8, M.walnut, 0, 1.05, 0, high);
  for (const hx of [-1.1, 1.1]) box(0.07, 1.02, 0.6, M.black, hx, 0.51, 0, high);
  for (const sx of [-0.75, 0, 0.75]) {
    for (const sz of [-0.62, 0.62]) {
      cyl(0.19, 0.19, 0.06, M.leather, 10.2 + sx, 0.74, -5.4 + sz, g);
      cyl(0.025, 0.025, 0.72, M.metal, 10.2 + sx, 0.37, -5.4 + sz, g, 8);
      cyl(0.17, 0.17, 0.02, M.metal, 10.2 + sx, 0.02, -5.4 + sz, g);
    }
  }
  pendant(9.6, -5.4, 2.35, false, 9);
  pendant(10.8, -5.4, 2.35, false, 0);
  plant(6.9, -8.2, 1.2, true);
  frameArt(8.2, 1.85, -8.86, 0, 0.9, 0.9, ["#3f6b4f", "#d1a23f", "#e9dfcf"]);

  // ---- 4. the lounge (front right) ----
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 4), new THREE.MeshStandardMaterial({ map: kit.canvasTexture(256, 196, (c, cw, ch) => {
    c.fillStyle = "#d9c9ad";
    c.fillRect(0, 0, cw, ch);
    c.strokeStyle = "#a8523a";
    c.lineWidth = 6;
    c.strokeRect(12, 12, cw - 24, ch - 24);
    c.strokeStyle = "#3b4a4d";
    c.lineWidth = 2;
    for (let i = 0; i < 9; i += 1) {
      c.beginPath();
      c.moveTo(30 + i * 24, 30);
      c.lineTo(42 + i * 24, ch / 2);
      c.lineTo(30 + i * 24, ch - 30);
      c.stroke();
    }
  }), roughness: 1 }));
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(11.4, 0.05, 3.2);
  rug.receiveShadow = true;
  g.add(rug);
  sofa(11.4, 5.3, Math.PI, 3.3, M.green);
  armchair(8.9, 2.6, Math.PI / 2 + 0.25, M.cream);
  armchair(13.9, 2.6, -Math.PI / 2 - 0.25, M.cream);
  const coffee = at(11.4, 3.1);
  box(1.5, 0.07, 0.8, M.walnut, 0, 0.42, 0, coffee);
  for (const [lx, lz] of [[-0.6, -0.28], [0.6, -0.28], [-0.6, 0.28], [0.6, 0.28]]) box(0.04, 0.4, 0.04, M.black, lx, 0.2, lz, coffee);
  box(0.3, 0.03, 0.22, M.books[1], -0.3, 0.47, 0.05, coffee).castShadow = false;
  cyl(0.05, 0.04, 0.09, M.white, 0.35, 0.5, -0.1, coffee, 10);
  // floor lamp
  cyl(0.16, 0.18, 0.03, M.black, 14.2, 0.02, 5.6, g);
  cyl(0.015, 0.015, 1.6, M.black, 14.2, 0.8, 5.6, g, 8);
  const lampShade = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.28, 0.34, 20, 1, true), new THREE.MeshStandardMaterial({ color: "#f3dfb8", emissive: "#ffcf8a", emissiveIntensity: 0.9, side: THREE.DoubleSide }));
  lampShade.position.set(14.2, 1.7, 5.6);
  g.add(lampShade);
  const lampLight = new THREE.PointLight("#ffc98f", 7, 7, 1.9);
  lampLight.position.set(13.9, 1.6, 5.3);
  g.add(lampLight);
  plant(8.6, 7.9, 1.3, true);
  pendant(11.4, 3.2, 2.6, true, 12);
  plant(14.2, 0.2, 1.2);
  bookshelf(14.55, 7.6, -Math.PI / 2, 1.9, 1.5, 9);
  if (month === 12) {
    // a small Christmas tree in December
    const tree = at(8.3, 5.6);
    cyl(0.07, 0.09, 0.3, M.walnut, 0, 0.15, 0, tree, 8);
    for (let k = 0; k < 4; k += 1) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.62 - k * 0.13, 0.62, 14), M.leafDark);
      cone.position.y = 0.55 + k * 0.36;
      cone.castShadow = true;
      tree.add(cone);
    }
    const r = rnd(12);
    for (let k = 0; k < 26; k += 1) {
      const a = r() * Math.PI * 2;
      const h = 0.4 + r() * 1.3;
      const rad = (0.62 - ((h - 0.3) / 1.6) * 0.5) * 0.9;
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), new THREE.MeshBasicMaterial({ color: ["#ffd27a", "#ff6b5e", "#8fd0ff", "#fff3c4"][k % 4] }));
      ball.position.set(Math.cos(a) * rad, h, Math.sin(a) * rad);
      tree.add(ball);
    }
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.09), new THREE.MeshBasicMaterial({ color: "#ffe08a" }));
    star.position.y = 2.0;
    tree.add(star);
    for (const [gx, gz, gc] of [[0.5, 0.2, 0], [-0.4, 0.4, 2], [0.15, 0.6, 4]]) box(0.26, 0.2, 0.26, M.books[gc], gx, 0.1, gz, tree);
  }

  // ---- 5. the department's own work zone (back centre) ----
  flat(11.6, 5.6, M.sand, -0.1, -6.05, 0.046);
  const stations = {};
  const boards = { meet: meetBoard };
  let dashboard = null;
  const accent = new THREE.MeshStandardMaterial({ color: dept.color, roughness: 0.8 });
  box(11.4, 0.08, 0.06, accent, -0.1, 2.9, -8.9, g).castShadow = false;
  const bigDesk = (x, z, rot, who) => {
    const d = at(x, z, rot);
    box(2.6, 0.08, 1.1, M.walnut, 0, 0.77, 0, d);
    box(2.3, 0.7, 0.08, M.walnut, 0, 0.38, -0.42, d);
    box(0.5, 0.7, 0.9, M.walnut, 0.95, 0.38, 0, d);
    const mat = new THREE.MeshBasicMaterial({ color: "#0c0f16" });
    monitor(d, -0.1, -0.2, 0.74, mat);
    box(0.44, 0.015, 0.15, M.black, -0.1, 0.82, 0.2, d).castShadow = false;
    box(0.3, 0.02, 0.22, M.paper, -0.85, 0.82, 0.1, d).castShadow = false;
    officeChair(x + Math.sin(rot) * 0.95, z + Math.cos(rot) * 0.95, rot, M.leather);
    screens.push({ mat, on: false, seed: 40, who });
    stations[who] = { x: x + Math.sin(rot) * 0.93, z: z + Math.cos(rot) * 0.93, rot, mode: "sit" };
  };
  if (dept.kind === "executive") {
    bigDesk(2.6, -6.6, 0, "Chief");
    const board = screenCanvas(1024, 440);
    wallTv(-2.6, 1.75, -8.86, 5.4, 2.3, 0, board);
    dashboard = { canvas: board.canvas, tex: board.tex };
    sofa(-2.6, -5.0, Math.PI, 2.6, M.leather);
    bookshelf(5.2, -8.7, 0, 1.6, 2.1, 2);
    plant(-5.5, -8.2, 1.2, true);
    stations.Atlas = { x: -1.2, z: -7.4, rot: 0, mode: "stand", gesture: "talk" };
    stations.Ledger = { x: -4.5, z: -7.4, rot: 0, mode: "stand", gesture: "talk" };
  } else if (dept.kind === "scripts") {
    for (let i = 0; i < 4; i += 1) bookshelf(-4.6 + i * 1.75, -8.7, 0, 1.6, 2.2, i + 20);
    const t = at(0.6, -5.6);
    box(3.6, 0.08, 1.3, M.oak, 0, 0.76, 0, t);
    for (const lx of [-1.5, 1.5]) box(0.08, 0.72, 1.0, M.white, lx, 0.36, 0, t);
    for (const dx of [-1.1, 0, 1.1]) {
      officeChair(0.6 + dx, -4.6, 0);
      officeChair(0.6 + dx, -6.6, Math.PI);
      box(0.3, 0.012, 0.22, M.paper, 0.6 + dx, 0.81, -5.3, g).castShadow = false;
    }
    stations.Historian = { x: -2.9, z: -7.9, rot: 0, mode: "stand", gesture: "talk" };
    stations.Writer = { x: 0.6, z: -4.62, rot: 0, mode: "sit" };
    stations.Translator = { x: 1.7, z: -6.58, rot: Math.PI, mode: "sit", via: [{ x: 3.3, z: -2.7 }, { x: 3.3, z: -6.6 }] };
    const cork = screenCanvas(512, 300);
    boards.cork = cork;
    wallTv(4.5, 1.7, -8.86, 2.4, 1.4, 0, cork);
    pendant(0.6, -5.6, 2.3, true, 10);
  } else if (dept.kind === "studio") {
    // sound booth, green screen stage, editing bay
    wall(0.14, 2.5, -3.5, -7.7, M.wallDark);
    glassWall(1.3, -5.1, -6.45, true);
    const foam = new THREE.MeshStandardMaterial({ color: "#3a3440", roughness: 1 });
    box(2.1, 2.2, 0.08, foam, -4.65, 1.25, -8.84, g);
    cyl(0.02, 0.02, 1.25, M.black, -4.7, 0.63, -7.8, g, 8);
    cyl(0.05, 0.05, 0.16, M.metal, -4.7, 1.33, -7.8, g, 12).rotation.x = Math.PI / 2;
    cyl(0.16, 0.16, 0.02, M.black, -4.7, 0.01, -7.8, g);
    stations.Voice = { x: -4.7, z: -7.25, rot: 0, mode: "stand", gesture: "talk", via: [{ x: -4.0, z: -2.7 }, { x: -4.0, z: -6.9 }] };
    const green = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.5), new THREE.MeshStandardMaterial({ color: "#39b866", roughness: 1 }));
    green.position.set(-0.9, 1.3, -8.85);
    g.add(green);
    flat(3.4, 1.6, new THREE.MeshStandardMaterial({ color: "#39b866", roughness: 1 }), -0.9, -8.1, 0.05);
    const tripod = at(-0.9, -5.6);
    for (let k = 0; k < 3; k += 1) {
      const leg = box(0.04, 1.4, 0.04, M.black, Math.cos(k * 2.1) * 0.25, 0.65, Math.sin(k * 2.1) * 0.25, tripod);
      leg.rotation.z = Math.cos(k * 2.1) * 0.25;
      leg.rotation.x = -Math.sin(k * 2.1) * 0.25;
    }
    box(0.4, 0.28, 0.55, M.black, 0, 1.45, 0, tripod);
    cyl(0.1, 0.12, 0.2, M.black, 0, 1.45, -0.36, tripod, 14).rotation.x = Math.PI / 2;
    for (const sx of [-2.6, 0.9]) {
      const soft = box(0.9, 0.9, 0.1, new THREE.MeshStandardMaterial({ color: "#fff", emissive: "#fff3dc", emissiveIntensity: 1 }), sx, 2, -6.3, g);
      soft.rotation.y = sx < 0 ? 0.6 : -0.6;
      cyl(0.02, 0.02, 1.6, M.black, sx, 0.8, -6.25, g, 8);
    }
    stations.Director = { x: -0.1, z: -5.3, rot: 0.2, mode: "stand", gesture: "talk" };
    // editing bay: a wide desk with three screens showing the live timeline
    const bay = at(3.6, -8.2);
    box(3.2, 0.07, 0.95, M.walnut, 0, 0.77, 0, bay);
    for (const lx of [-1.4, 1.4]) box(0.07, 0.74, 0.8, M.black, lx, 0.37, 0, bay);
    const edit = screenCanvas(1024, 384);
    boards.edit = edit;
    for (let k = 0; k < 3; k += 1) {
      box(1.0, 0.62, 0.04, M.black, -1.02 + k * 1.02, 1.3, -0.28, bay);
      const s = new THREE.Mesh(new THREE.PlaneGeometry(0.94, 0.56), new THREE.MeshBasicMaterial({ map: edit.tex.clone() }));
      s.material.map.repeat.set(1 / 3, 1);
      s.material.map.offset.set(k / 3, 0);
      s.material.map.needsUpdate = true;
      s.position.set(-1.02 + k * 1.02, 1.3, -0.255);
      if (k !== 1) s.rotation.y = k === 0 ? 0.22 : -0.22;
      bay.add(s);
      (edit.parts ||= []).push(s.material.map);
      box(0.06, 0.2, 0.06, M.black, -1.02 + k * 1.02, 0.9, -0.3, bay);
    }
    box(0.5, 0.015, 0.16, M.black, 0, 0.82, 0.18, bay).castShadow = false;
    for (const sx of [-1.25, 1.25]) box(0.2, 0.34, 0.2, M.black, sx, 0.98, -0.1, bay);
    officeChair(3.6, -7.25, 0);
    stations.Editor = { x: 3.6, z: -7.27, rot: 0, mode: "sit" };
  } else if (dept.kind === "posting") {
    const cal = screenCanvas(1024, 440);
    boards.calendar = cal;
    wallTv(-0.6, 1.75, -8.86, 5.4, 2.3, 0, cal);
    const stand = at(-0.6, -6.4);
    box(2.4, 0.07, 0.8, M.oak, 0, 1.08, 0, stand);
    for (const lx of [-1, 1]) box(0.08, 1.05, 0.6, M.metal, lx, 0.53, 0, stand);
    box(0.34, 0.02, 0.24, M.metal, -0.4, 1.13, 0, stand);
    stations.Scheduler = { x: -1.6, z: -7.4, rot: 0, mode: "stand", gesture: "talk", via: [{ x: -2.5, z: -2.7 }, { x: -2.5, z: -7.4 }] };
    stations.Checker = { x: -0.2, z: -5.75, rot: 0, mode: "stand", gesture: "" };
    bookshelf(4.6, -8.7, 0, 1.6, 2.1, 31);
    plant(-5.4, -8.2, 1.2, true);
  } else if (dept.kind === "analytics") {
    const chart = screenCanvas(1024, 440);
    boards.chart = chart;
    wallTv(-0.6, 1.75, -8.86, 5.4, 2.3, 0, chart);
    const round = at(1.4, -5.6);
    cyl(1.0, 1.0, 0.07, M.walnut, 0, 0.76, 0, round, 36);
    cyl(0.09, 0.3, 0.74, M.black, 0, 0.37, 0, round, 14);
    for (let k = 0; k < 4; k += 1) officeChair(1.4 + Math.sin(k * 1.57 + 0.4) * 1.45, -5.6 + Math.cos(k * 1.57 + 0.4) * 1.45, k * 1.57 + 0.4);
    stations.Analyst = { x: -1.8, z: -7.4, rot: 0, mode: "stand", gesture: "talk" };
    stations.Strategist = { x: 1.4 + Math.sin(0.4) * 1.43, z: -5.6 + Math.cos(0.4) * 1.43, rot: 0.4, mode: "sit" };
    bookshelf(4.9, -8.7, 0, 1.4, 2.1, 41);
    plant(-5.4, -8.2, 1.2, true);
    pendant(1.4, -5.6, 2.3, true, 9);
  }
  pendant(-0.6, -6.6, 2.6, true, dept.kind === "scripts" || dept.kind === "analytics" ? 0 : 10);

  for (const st of Object.values(stations)) if (!st.via) st.via = [{ x: st.x, z: -2.7 }];
  flat(18.4, 1.1, M.slate, 0.1, -2.7, 0.047);
  // corridor details
  plant(-6.9, -3.6, 1.1);
  plant(5.5, -3.6, 1.1);
  frameArt(6.11, 1.6, -7.2, -Math.PI / 2, 1.0, 0.7, ["#2f5d8a", "#e9dfcf", "#d1a23f"]);
  scene.add(g);

  // ---- the animated "someone is working here" screen ----
  const work = screenCanvas(256, 160);
  const workMat = work.mat;
  const paintWork = (t) => {
    const c = work.canvas.getContext("2d");
    c.fillStyle = "#0e1420";
    c.fillRect(0, 0, 256, 160);
    c.fillStyle = "#1b2536";
    c.fillRect(0, 0, 256, 16);
    const colors = ["#7fe0b5", "#8fb8ff", "#ffc36b", "#ff9ec4", "#c8d0e0"];
    const off = Math.floor(t * 2.2);
    for (let row = 0; row < 11; row += 1) {
      const r = rnd((row + off) * 131 + 7);
      let x = 10 + Math.floor(r() * 3) * 10;
      for (let k = 0; k < 4 && x < 236; k += 1) {
        const w = 14 + r() * 52;
        c.fillStyle = colors[Math.floor(r() * colors.length)];
        c.globalAlpha = 0.9;
        c.fillRect(x, 24 + row * 12, Math.min(w, 240 - x), 5);
        x += w + 7;
      }
    }
    c.globalAlpha = 1;
    if (Math.floor(t * 2) % 2 === 0) {
      c.fillStyle = "#fff";
      c.fillRect(12, 24 + 10 * 12 + 9, 6, 2);
    }
    work.tex.needsUpdate = true;
  };
  paintWork(0);

  // ---- people ----
  const people = [];
  dept.agents.forEach((agent, index) => {
    const p = kit.person(agent, index * 31 + dept.id.length * 7);
    const seat = seats[index];
    p.userData.agent = agent;
    p.userData.seat = seat;
    p.userData.screen = screens[index];
    p.userData.station = stations[agent.name] || null;
    p.userData.phase = index * 1.7;
    p.userData.lane = (index - (n - 1) / 2) * 0.32;
    p.userData.brain = { mode: "sit", path: [], task: "desk", until: 4 + index * 6, spot: null, at: "desk" };
    p.position.set(seat.x, 0, seat.z);
    p.rotation.y = seat.rot;
    kit.poseSit(p, 0, true);
    scene.add(p);
    people.push(p);
  });

  // Places to take a break, each reached from a point on a corridor line.
  const spots = {
    coffee: [
      { x: 9.2, z: -7.55, face: [9.2, -8.6], gesture: "coffee", via: [{ x: 8.4, z: -2.7 }, { x: 8.4, z: -6.6 }] },
      { x: 10.2, z: -7.55, face: [10.2, -8.6], gesture: "coffee", via: [{ x: 8.4, z: -2.7 }, { x: 8.4, z: -6.9 }] },
      { x: 11.8, z: -4.3, face: [10.6, -5.4], gesture: "drink", via: [{ x: 11.8, z: -2.7 }] },
    ],
    chat: [
      { x: 10.2, z: 1.2, face: [11.4, 3.1], gesture: "talk", via: [{ x: 7.6, z: 1.2 }] },
      { x: 12.6, z: 1.3, face: [11.4, 3.1], gesture: "drink", via: [{ x: 12.6, z: 0.6 }] },
      { x: 9.4, z: 4.4, face: [11.4, 3.1], gesture: "talk", via: [{ x: 7.6, z: 4.4 }] },
    ],
    window: [
      { x: -13.6, z: -1.2, face: [-16, -1.2], gesture: "drink", via: [{ x: -12.4, z: -1.2 }] },
      { x: -13.7, z: 4.2, face: [-16, 4.2], gesture: "", via: [{ x: -12.4, z: 4.2 }] },
    ],
    meeting: meetSeats.filter((s) => s.rot === 0).map((s) => ({ ...s, sit: true, via: [{ x: -10.65, z: -2.7 }, { x: -10.65, z: -3.95 }, { x: s.x, z: -3.95 }] })),
  };
  for (const list of Object.values(spots)) for (const s of list) s.via[0] = snapToLine(s.via[0]);

  return { scene, people, size: { W, D }, spots, dashboard, boards, screens, workMat, paintWork, v7: true };
}

function snapToLine(p) {
  let best = p;
  let bestD = Infinity;
  for (const l of Object.values(LINES)) {
    const q = l.z !== undefined ? { x: Math.max(l.x0, Math.min(l.x1, p.x)), z: l.z } : { x: l.x, z: Math.max(l.z0, Math.min(l.z1, p.z)) };
    const d = Math.hypot(q.x - p.x, q.z - p.z);
    if (d < bestD) {
      bestD = d;
      best = q;
    }
  }
  return best;
}

const face = (dx, dz) => Math.atan2(-dx, -dz);

// A walk from where someone is to a place: out to the corridor, along it, and in again.
function walkTo(p, target) {
  const u = p.userData;
  const b = u.brain;
  const leave = [];
  let from;
  if (b.at === "desk" || !b.place) from = { ...u.seat.door };
  else {
    const via = b.place.via;
    for (let i = via.length - 1; i >= 1; i -= 1) leave.push(via[i]);
    from = via[0];
  }
  const into = [];
  let to;
  if (target.kind === "desk") {
    to = { ...u.seat.door };
    into.push({ x: u.seat.x, z: u.seat.z });
  } else {
    const via = target.place.via;
    to = via[0];
    for (let i = 1; i < via.length; i += 1) into.push(via[i]);
    into.push({ x: target.place.x, z: target.place.z });
  }
  const lane = u.lane;
  const mid = [from, ...corridorPath(from, to)].map((q) => ({ x: q.x + lane, z: q.z + lane }));
  return [...leave, ...mid, ...into];
}

// One step of office life. live: { [agentName]: { state } } from /office-live.json (may be empty).
export function interiorStep(f, kit, live, fallbackBusy, t, dt, reduceMotion) {
  const r = f.rng || (f.rng = rnd(4242));
  const taken = new Set(f.people.map((p) => p.userData.brain.place).filter(Boolean));
  if (!f.lastPaint || t - f.lastPaint > 0.33) {
    f.lastPaint = t;
    f.paintWork(t);
  }
  for (const p of f.people) {
    const u = p.userData;
    const b = u.brain;
    const info = live && live[u.agent.name];
    const state = info ? info.state : fallbackBusy ? "working" : "idle";
    const busy = state === "working" || state === "thinking";
    u.state = state;
    // the screen at their desk is on while they sit there
    const atDesk = b.mode === "sit" && b.at === "desk";
    if (u.screen && u.screen.on !== atDesk) {
      u.screen.on = atDesk;
      u.screen.mat.map = atDesk ? f.workMat.map : null;
      u.screen.mat.color.set(atDesk ? "#ffffff" : "#0c0f16");
      u.screen.mat.needsUpdate = true;
    }
    if (b.mode === "walk") {
      const target = b.path[0];
      const dx = target.x - p.position.x;
      const dz = target.z - p.position.z;
      const dist = Math.hypot(dx, dz);
      const step = (busy ? 1.6 : 1.2) * dt;
      if (dist <= step) {
        p.position.x = target.x;
        p.position.z = target.z;
        b.path.shift();
        if (b.path.length === 0) {
          b.at = b.task;
          if (b.task === "desk") {
            b.mode = "sit";
            b.place = null;
            p.rotation.y = u.seat.rot;
            b.until = t + (busy ? 20 + r() * 20 : 7 + r() * 9);
          } else if (b.place.sit || b.place.mode === "sit") {
            b.mode = "sit";
            p.rotation.y = b.place.rot;
            b.until = t + 10 + r() * 12;
          } else {
            b.mode = "stand";
            p.rotation.y = b.place.rot !== undefined ? b.place.rot : face(b.place.face[0] - p.position.x, b.place.face[1] - p.position.z);
            b.until = t + 8 + r() * 9;
          }
        }
      } else {
        p.position.x += (dx / dist) * step;
        p.position.z += (dz / dist) * step;
        let diff = face(dx, dz) - p.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        p.rotation.y += diff * Math.min(1, dt * 10);
      }
      kit.poseWalk(p, t * (busy ? 9 : 7.5) + u.phase);
      continue;
    }
    if (b.mode === "sit") kit.poseSit(p, t + u.phase, b.at !== "meeting" && (busy || Math.sin(t * 0.3 + u.phase) > -0.2));
    else kit.poseStand(p, t + u.phase, b.place ? b.place.gesture || "" : "");
    if (reduceMotion) continue;
    // where should they be? real work first: their station (or desk); otherwise breaks
    const wantStation = busy && u.station ? "station" : busy ? "desk" : null;
    if (wantStation && b.task !== wantStation) {
      const target = wantStation === "desk" ? { kind: "desk" } : { kind: "station", place: u.station };
      b.path = walkTo(p, target);
      b.task = wantStation;
      b.place = target.place || null;
      b.mode = "walk";
      continue;
    }
    if (wantStation) {
      b.until = t + 5;
      continue;
    }
    if (t < b.until) continue;
    const roll = r();
    const stay = state === "waiting" ? 0.7 : 0.34;
    let target = null;
    if (roll >= stay || b.task !== "desk") {
      if (roll < stay && b.task !== "desk") target = { kind: "desk" };
      else {
        const order = roll < 0.6 ? ["coffee", "chat", "meeting", "window"] : roll < 0.8 ? ["chat", "window", "coffee", "meeting"] : roll < 0.92 ? ["meeting", "chat", "coffee", "window"] : ["window", "coffee", "chat", "meeting"];
        for (const kind of order) {
          const free = f.spots[kind].filter((s) => !taken.has(s) && s !== b.place);
          if (free.length > 0) {
            target = { kind, place: free[Math.floor(r() * free.length)] };
            break;
          }
        }
        if (!target) target = { kind: "desk" };
      }
    }
    if (!target || (target.kind === "desk" && b.task === "desk")) {
      b.until = t + 6 + r() * 8;
      continue;
    }
    b.path = walkTo(p, target);
    b.task = target.kind;
    if (target.place) taken.add(target.place);
    b.place = target.place || null;
    b.mode = "walk";
  }
}

// What an agent's tag says: real work first, else what they are doing in the office.
export function tagWord(p) {
  const u = p.userData;
  const b = u.brain;
  if (u.state === "working") return "Working";
  if (u.state === "thinking") return "Thinking";
  if (u.state === "waiting" && b.at === "desk" && b.mode !== "walk") return "Needs you";
  if (b.mode === "walk") return "Walking";
  if (b.at === "coffee") return "Coffee";
  if (b.at === "chat") return "Chatting";
  if (b.at === "meeting") return "Meeting";
  if (b.at === "window") return "Break";
  return u.state === "waiting" ? "Needs you" : "Idle";
}

// ---- wall screens redrawn from live data ----
export function paintBoards(f, live, dept) {
  if (!f.boards || !live) return;
  const text = (c, s, x, y, font, color, max) => {
    c.font = font;
    c.fillStyle = color;
    let out = String(s);
    if (max) while (out.length > 4 && c.measureText(out).width > max) out = `${out.slice(0, -2)}…`.replace(/……$/, "…");
    c.fillText(out, x, y);
  };
  const base = (b, title, color) => {
    const c = b.canvas.getContext("2d");
    const w = b.canvas.width;
    const h = b.canvas.height;
    c.fillStyle = "#0c1220";
    c.fillRect(0, 0, w, h);
    text(c, title, 28, 46, "bold 28px sans-serif", color);
    return { c, w, h };
  };
  const plan = live.plan || {};
  if (f.boards.meet) {
    const { c, w } = base(f.boards.meet, "THIS WEEK", "#e8c27a");
    text(c, `AI Atlas ${plan.week ?? 0}/${plan.perWeek ?? 0} videos`, 28, 110, "bold 44px sans-serif", "#ffffff", w - 56);
    const battle = plan.battle || {};
    text(c, `Battle Atlas ${battle.done ?? 0}/${battle.longVideos ?? 0} long videos`, 28, 170, "30px sans-serif", "#b9c4dc", w - 56);
    (plan.slots || []).slice(0, 4).forEach((s, i) => {
      c.fillStyle = "rgba(255,255,255,0.07)";
      c.fillRect(28 + i * 180, 220, 166, 150);
      text(c, s.slice(5, 10), 44 + i * 180, 280, "bold 40px sans-serif", "#7fe0b5");
      text(c, s.slice(11), 44 + i * 180, 330, "28px sans-serif", "#b9c4dc");
    });
    f.boards.meet.tex.needsUpdate = true;
  }
  if (f.boards.calendar) {
    const { c, w, h } = base(f.boards.calendar, `POSTING PLAN · ${plan.month || ""}`, "#7fe0b5");
    const slots = plan.slots || [];
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const today = new Date(Date.now() + 9 * 3600000);
    for (let d = 0; d < 7; d += 1) {
      const date = new Date(today.getTime() + d * 86400000);
      const key = date.toISOString().slice(0, 10);
      const x = 28 + d * 140;
      c.fillStyle = d === 0 ? "rgba(127,224,181,0.16)" : "rgba(255,255,255,0.06)";
      c.fillRect(x, 72, 130, h - 100);
      text(c, days[date.getUTCDay()], x + 12, 108, "bold 24px sans-serif", "#cbd5e1");
      text(c, key.slice(5), x + 12, 138, "20px sans-serif", "#8391ad");
      const slot = slots.find((s) => s.startsWith(key));
      if (slot) {
        c.fillStyle = "#7fe0b5";
        c.fillRect(x + 10, 160, 110, 56);
        text(c, "AI Atlas", x + 18, 184, "bold 18px sans-serif", "#0c1220");
        text(c, slot.slice(11), x + 18, 208, "18px sans-serif", "#0c1220");
      }
      (live.reviews || []).filter((v) => String(v.publishAt).startsWith(key)).slice(0, 3).forEach((v, i) => {
        c.fillStyle = v.status === "approved" ? "#8fb8ff" : v.status === "rejected" ? "#ff8a8a" : "#ffc36b";
        c.fillRect(x + 10, 228 + i * 44, 110, 36);
        text(c, v.platform, x + 16, 252 + i * 44, "bold 16px sans-serif", "#0c1220", 100);
      });
    }
    text(c, live.uploads && (live.uploads.facebook || live.uploads.youtube) ? "Automatic uploads ON" : "Automatic uploads OFF (owner)", w - 420, 46, "22px sans-serif", "#8391ad");
    f.boards.calendar.tex.needsUpdate = true;
  }
  if (f.boards.chart) {
    const a = (live.analyses || [])[0];
    const { c, w, h } = base(f.boards.chart, a ? `ANALYSIS · ${a.channel} · ${String(a.time).slice(0, 10)}` : "ANALYSIS", "#ffc36b");
    if (!a) text(c, "No analysis yet", 28, 120, "30px sans-serif", "#8391ad");
    else {
      text(c, `Best time: ${a.timing}`, 28, 100, "bold 30px sans-serif", "#ffffff", w - 56);
      text(c, `Length: ${a.length} s · confidence ${a.confidence}`, 28, 144, "24px sans-serif", "#b9c4dc", w - 56);
      (a.next || []).forEach((n, i) => {
        c.fillStyle = "rgba(255,255,255,0.07)";
        c.fillRect(28, 176 + i * 82, w - 56, 70);
        c.fillStyle = "#ffc36b";
        c.fillRect(28, 176 + i * 82, 8, 70);
        text(c, `${i + 1}. ${n.topic}`, 52, 206 + i * 82, "bold 24px sans-serif", "#ffffff", w - 110);
        text(c, `${n.when} · ${n.lengthSeconds}s`, 52, 234 + i * 82, "20px sans-serif", "#8391ad", w - 110);
      });
    }
    void h;
    f.boards.chart.tex.needsUpdate = true;
  }
  if (f.boards.cork) {
    const { c, w } = base(f.boards.cork, "PLANS", "#8fb8ff");
    (live.plans || []).slice(0, 4).forEach((p, i) => {
      c.fillStyle = p.decision === "approved" ? "#7fe0b5" : p.decision === "rejected" ? "#ff8a8a" : "#ffc36b";
      c.fillRect(24, 70 + i * 54, 8, 42);
      text(c, p.topic, 44, 98 + i * 54, "20px sans-serif", "#e6ebf5", w - 70);
    });
    f.boards.cork.tex.needsUpdate = true;
  }
  if (f.boards.edit) {
    const { c, w, h } = base(f.boards.edit, "AI ATLAS STUDIO", "#ff9ec4");
    const job = (live.pipeline || [])[0];
    if (!job) text(c, "Waiting for an approved plan", 28, 110, "26px sans-serif", "#8391ad");
    else {
      text(c, `${job.test ? "TEST · " : ""}${job.topic}`, 28, 92, "bold 24px sans-serif", "#ffffff", w - 56);
      const steps = [["PLAN", true], ["VOICE", !!job.voiced], ["VIDEO", !!job.rendered], ["REVIEW", job.review === "approved"], ["POST", false]];
      steps.forEach(([name, done], i) => {
        const x = 28 + i * 196;
        const active = !done && (i === 0 || steps[i - 1][1]);
        c.fillStyle = done ? "#46d19a" : active ? "#f5b942" : "rgba(255,255,255,0.1)";
        c.fillRect(x, 120, 180, 44);
        text(c, name, x + 14, 150, "bold 22px sans-serif", done || active ? "#0c1220" : "#8391ad");
      });
      const colors = ["#8fb8ff", "#ff9ec4", "#7fe0b5", "#ffc36b"];
      for (let lane = 0; lane < 4; lane += 1) {
        const r = rnd(lane * 17 + job.id.length);
        let x = 28;
        while (x < w - 60) {
          const cw = 40 + r() * 150;
          c.fillStyle = colors[lane];
          c.globalAlpha = 0.85;
          c.fillRect(x, 196 + lane * 44, Math.min(cw, w - 30 - x), 32);
          x += cw + 6;
        }
      }
      c.globalAlpha = 1;
      c.fillStyle = "#fff";
      const ph = job.rendered ? w - 40 : job.voiced ? w * 0.55 : w * 0.2;
      c.fillRect(ph, 186, 3, h - 200);
    }
    f.boards.edit.tex.needsUpdate = true;
    for (const m of f.boards.edit.parts || []) m.needsUpdate = true;
  }
  void dept;
}
