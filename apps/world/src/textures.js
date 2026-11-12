// Every texture is painted on a canvas at start-up, so the world needs no image files.
import * as THREE from 'three';
import { mulberry32, Simplex } from './noise.js';

function canvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

function tex(c, { repeat = true, srgb = true, nearest = false, aniso = 8 } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (nearest) { t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestMipmapLinearFilter; }
  t.anisotropy = aniso;
  return t;
}

/**
 * Facade atlas: one tile = 4 windows across × 4 floors. UVs on building faces are scaled in metres,
 * so a tile covers 12 m × 14 m. The bottom-left 8×8 px is plain wall, used for roofs.
 */
export function makeFacade(seed, wall, glass, frame, litChance) {
  const rnd = mulberry32(seed);
  const S = 512;
  const [c, g] = canvas(S);
  const [e, ge] = canvas(S);
  g.fillStyle = wall; g.fillRect(0, 0, S, S);
  // subtle wall grain
  for (let i = 0; i < 3000; i++) {
    g.fillStyle = `rgba(0,0,0,${rnd() * 0.05})`;
    g.fillRect(rnd() * S, rnd() * S, 2, 2);
  }
  ge.fillStyle = '#000'; ge.fillRect(0, 0, S, S);
  const cols = 4, rows = 4;
  const cw = S / cols, rh = S / rows;
  for (let r = 0; r < rows; r++) {
    // floor slab line
    g.fillStyle = frame; g.fillRect(0, r * rh, S, 6);
    for (let k = 0; k < cols; k++) {
      const x = k * cw + cw * 0.14, y = r * rh + rh * 0.2, w = cw * 0.72, h = rh * 0.62;
      const grad = g.createLinearGradient(x, y, x + w, y + h);
      grad.addColorStop(0, glass); grad.addColorStop(0.5, '#7fa3bd'); grad.addColorStop(1, glass);
      g.fillStyle = frame; g.fillRect(x - 4, y - 4, w + 8, h + 8);
      g.fillStyle = grad; g.fillRect(x, y, w, h);
      g.fillStyle = frame; g.fillRect(x + w / 2 - 2, y, 4, h);
      if (rnd() < litChance) {
        const warm = rnd() < 0.8;
        ge.fillStyle = warm ? `hsl(${38 + rnd() * 12},95%,${55 + rnd() * 20}%)` : `hsl(${190 + rnd() * 30},70%,70%)`;
        ge.fillRect(x, y, w, h);
        ge.fillStyle = 'rgba(0,0,0,0.35)'; ge.fillRect(x + w / 2 - 2, y, 4, h);
      }
    }
  }
  g.fillStyle = wall; g.fillRect(0, S - 10, 10, 10);
  ge.fillStyle = '#000'; ge.fillRect(0, S - 10, 10, 10);
  return { map: tex(c), emissive: tex(e) };
}

export function makeRoad() {
  const [c, g] = canvas(256);
  g.fillStyle = '#2b2c2f'; g.fillRect(0, 0, 256, 256);
  const rnd = mulberry32(7);
  for (let i = 0; i < 9000; i++) {
    const v = 30 + rnd() * 40;
    g.fillStyle = `rgb(${v},${v},${v + 3})`;
    g.fillRect(rnd() * 256, rnd() * 256, 1.5, 1.5);
  }
  // road runs along V. Edge lines and centre dashes.
  g.fillStyle = '#e8e4d8';
  g.fillRect(14, 0, 5, 256); g.fillRect(256 - 19, 0, 5, 256);
  g.fillStyle = '#e6b422';
  g.fillRect(124, 0, 3, 256); g.fillRect(130, 0, 3, 256);
  g.fillStyle = '#e8e4d8';
  for (let y = 0; y < 256; y += 64) { g.fillRect(66, y, 4, 34); g.fillRect(186, y, 4, 34); }
  return tex(c);
}

export function makeIntersection() {
  const [c, g] = canvas(256);
  g.fillStyle = '#2b2c2f'; g.fillRect(0, 0, 256, 256);
  const rnd = mulberry32(8);
  for (let i = 0; i < 9000; i++) {
    const v = 30 + rnd() * 40;
    g.fillStyle = `rgb(${v},${v},${v + 3})`;
    g.fillRect(rnd() * 256, rnd() * 256, 1.5, 1.5);
  }
  g.fillStyle = '#e8e4d8';
  for (let i = 0; i < 10; i++) {
    g.fillRect(20 + i * 22, 4, 12, 26); g.fillRect(20 + i * 22, 226, 12, 26);
    g.fillRect(4, 20 + i * 22, 26, 12); g.fillRect(226, 20 + i * 22, 26, 12);
  }
  return tex(c);
}

export function makeConcrete(base = '#b9b4a8', seed = 3, tile = true) {
  const [c, g] = canvas(256);
  g.fillStyle = base; g.fillRect(0, 0, 256, 256);
  const rnd = mulberry32(seed);
  for (let i = 0; i < 6000; i++) {
    g.fillStyle = `rgba(${rnd() < 0.5 ? '0,0,0' : '255,255,255'},${rnd() * 0.07})`;
    g.fillRect(rnd() * 256, rnd() * 256, 2, 2);
  }
  if (tile) {
    g.strokeStyle = 'rgba(0,0,0,0.18)'; g.lineWidth = 2;
    for (let i = 0; i <= 256; i += 64) {
      g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke();
      g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke();
    }
  }
  return tex(c);
}

/** Detail texture multiplied over terrain vertex colours. */
export function makeGroundDetail() {
  const [c, g] = canvas(512);
  const n = new Simplex(99);
  const img = g.createImageData(512, 512);
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
    const v = 0.78 + 0.22 * (0.5 + 0.5 * n.fbm(x / 22, y / 22, 4)) + (Math.random() - 0.5) * 0.12;
    const k = Math.max(0, Math.min(255, v * 255));
    const i = (y * 512 + x) * 4;
    img.data[i] = k; img.data[i + 1] = k; img.data[i + 2] = k; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return tex(c, { srgb: false });
}

/** Tileable normal map for the ocean. */
export function makeWaterNormals() {
  const S = 512;
  const [c, g] = canvas(S);
  const img = g.createImageData(S, S);
  const h = new Float32Array(S * S);
  // sum of periodic waves -> seamless tiling
  const waves = [];
  const rnd = mulberry32(42);
  for (let i = 0; i < 40; i++) {
    waves.push([Math.floor(rnd() * 12 - 6), Math.floor(rnd() * 12 - 6), rnd() * Math.PI * 2, 1 / (1 + i * 0.35)]);
  }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let v = 0;
    for (const [kx, ky, ph, a] of waves) v += a * Math.sin(((kx * x + ky * y) / S) * Math.PI * 2 + ph);
    h[y * S + x] = v;
  }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = h[y * S + ((x + 1) % S)] - h[y * S + ((x - 1 + S) % S)];
    const dy = h[((y + 1) % S) * S + x] - h[((y - 1 + S) % S) * S + x];
    const nx = -dx * 0.6, ny = -dy * 0.6, nz = 1;
    const l = Math.hypot(nx, ny, nz);
    const i = (y * S + x) * 4;
    img.data[i] = ((nx / l) * 0.5 + 0.5) * 255;
    img.data[i + 1] = ((ny / l) * 0.5 + 0.5) * 255;
    img.data[i + 2] = ((nz / l) * 0.5 + 0.5) * 255;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return tex(c, { srgb: false });
}

// ---------- 16×16 pixel-art block textures ----------
function pixel(seed, painter) {
  const [c, g] = canvas(16);
  const rnd = mulberry32(seed);
  painter(g, rnd);
  return tex(c, { nearest: true, aniso: 1 });
}
const noisy = (base, spread) => (g, rnd) => {
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const k = (rnd() - 0.5) * spread;
    g.fillStyle = `rgb(${base[0] + k},${base[1] + k},${base[2] + k})`;
    g.fillRect(x, y, 1, 1);
  }
};

export function makeBlockTextures() {
  const T = {};
  T.grassTop = pixel(1, (g, r) => {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const k = r() * 40;
      g.fillStyle = `rgb(${70 + k * 0.5},${140 + k},${50 + k * 0.3})`; g.fillRect(x, y, 1, 1);
    }
  });
  T.dirt = pixel(2, noisy([134, 96, 67], 40));
  T.grassSide = pixel(3, (g, r) => {
    noisy([134, 96, 67], 40)(g, r);
    for (let x = 0; x < 16; x++) {
      const d = 3 + Math.floor(r() * 3);
      for (let y = 0; y < d; y++) { const k = r() * 30; g.fillStyle = `rgb(${70 + k},${140 + k},${50})`; g.fillRect(x, y, 1, 1); }
    }
  });
  T.stone = pixel(4, noisy([125, 125, 125], 35));
  T.cobble = pixel(5, (g, r) => {
    noisy([110, 110, 110], 30)(g, r);
    g.fillStyle = 'rgba(30,30,30,0.6)';
    for (let i = 0; i < 16; i += 4) { g.fillRect(0, i, 16, 1); g.fillRect((i * 3) % 16, 0, 1, 16); }
  });
  T.planks = pixel(6, (g, r) => {
    noisy([162, 130, 78], 25)(g, r);
    g.fillStyle = 'rgba(60,40,20,0.6)';
    for (let y = 3; y < 16; y += 4) g.fillRect(0, y, 16, 1);
    for (let y = 0; y < 16; y += 4) g.fillRect(((y / 4) % 2) * 8 + 3, y, 1, 3);
  });
  T.logSide = pixel(7, (g, r) => {
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) {
      const k = (x % 3 === 0 ? -25 : 0) + r() * 20;
      g.fillStyle = `rgb(${102 + k},${76 + k},${44 + k})`; g.fillRect(x, y, 1, 1);
    }
  });
  T.logTop = pixel(8, (g) => {
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) {
      const d = Math.hypot(x - 7.5, y - 7.5);
      const k = Math.sin(d * 1.6) * 18;
      g.fillStyle = d > 7 ? 'rgb(100,74,42)' : `rgb(${176 + k},${142 + k},${88 + k})`; g.fillRect(x, y, 1, 1);
    }
  });
  T.leaves = pixel(9, (g, r) => {
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) {
      if (r() < 0.18) continue;
      const k = r() * 50;
      g.fillStyle = `rgb(${40 + k * 0.4},${110 + k},${35})`; g.fillRect(x, y, 1, 1);
    }
  });
  T.glass = pixel(10, (g) => {
    g.fillStyle = 'rgba(200,230,255,0.25)'; g.fillRect(0, 0, 16, 16);
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.fillRect(0, 0, 16, 1); g.fillRect(0, 15, 16, 1); g.fillRect(0, 0, 1, 16); g.fillRect(15, 0, 1, 16);
    g.fillRect(3, 3, 1, 3); g.fillRect(4, 3, 2, 1);
  });
  T.brick = pixel(11, (g, r) => {
    g.fillStyle = '#c8c0b4'; g.fillRect(0, 0, 16, 16);
    for (let row = 0; row < 4; row++) for (let k = -1; k < 3; k++) {
      const x = k * 8 + (row % 2) * 4, y = row * 4;
      const v = r() * 30;
      g.fillStyle = `rgb(${150 + v},${62 + v * 0.4},${50})`; g.fillRect(x, y, 7, 3);
    }
  });
  T.sand = pixel(12, noisy([219, 205, 152], 22));
  T.water = pixel(13, (g, r) => {
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) {
      const k = r() * 25; g.fillStyle = `rgba(${40 + k},${100 + k},${200 + k},0.7)`; g.fillRect(x, y, 1, 1);
    }
  });
  const solid = (seed, rgb) => pixel(seed, noisy(rgb, 12));
  T.white = solid(14, [230, 230, 228]);
  T.red = solid(15, [180, 40, 40]);
  T.blue = solid(16, [45, 70, 170]);
  T.yellow = solid(17, [235, 195, 40]);
  T.black = solid(18, [28, 28, 32]);
  T.pink = solid(19, [240, 120, 180]);
  T.teal = solid(20, [40, 180, 170]);
  T.gold = pixel(21, (g, r) => {
    noisy([235, 190, 50], 30)(g, r);
    g.fillStyle = 'rgba(255,255,220,0.8)'; g.fillRect(2, 2, 3, 1); g.fillRect(10, 9, 3, 1);
  });
  T.glow = pixel(22, (g, r) => {
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) {
      const k = r() * 60; g.fillStyle = `rgb(${255},${190 + k * 0.6},${90 + k})`; g.fillRect(x, y, 1, 1);
    }
  });
  T.snow = solid(23, [245, 248, 252]);
  T.obsidian = pixel(24, noisy([30, 18, 46], 25));
  T.marble = pixel(25, (g, r) => {
    noisy([236, 234, 228], 10)(g, r);
    g.fillStyle = 'rgba(120,120,130,0.5)';
    for (let i = 0; i < 16; i++) g.fillRect(i, Math.floor(8 + Math.sin(i * 0.7) * 4), 1, 1);
  });
  T.neonBlue = solid(26, [60, 200, 255]);
  T.asphalt = solid(27, [45, 45, 48]);
  T.ice = pixel(28, (g, r) => {
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) {
      const k = r() * 25; g.fillStyle = `rgba(${170 + k},${210 + k},${255},0.85)`; g.fillRect(x, y, 1, 1);
    }
  });
  return T;
}
