// Procedural, tileable canvas textures (no downloaded assets): bricks, wood and lawn soil.
// Each returns colour + normal (+ roughness) maps sized for a known world tile, so geometry UVs are in metres / tile.
import * as THREE from 'three/webgpu';

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Periodic value noise on a `period`-cell lattice, so the texture tiles seamlessly. */
function periodicNoise(seed: number, period: number): (x: number, y: number) => number {
  const r = rng(seed);
  const grid = new Float32Array(period * period).map(() => r());
  const at = (i: number, j: number) => grid[(((j % period) + period) % period) * period + (((i % period) + period) % period)]!;
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = smooth(x - xi), fy = smooth(y - yi);
    const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
}

/** Fractal noise, tileable over [0,1)² (u, v in 0..1). */
function fbm(seed: number, base: number, octaves: number): (u: number, v: number) => number {
  const layers = Array.from({ length: octaves }, (_, o) => ({ n: periodicNoise(seed + o * 101, base << o), f: base << o, a: 0.5 ** o }));
  const norm = layers.reduce((s, l) => s + l.a, 0);
  return (u, v) => layers.reduce((s, l) => s + l.n(u * l.f, v * l.f) * l.a, 0) / norm;
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })!];
}

/** A normal map (tangent space) from a height field, wrapping at the edges. */
function normalFromHeight(height: Float32Array, w: number, h: number, strength: number): HTMLCanvasElement {
  const [c, ctx] = canvas(w, h);
  const img = ctx.createImageData(w, h);
  const H = (x: number, y: number) => height[((y + h) % h) * w + ((x + w) % w)]!;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * w + x) * 4;
      img.data[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((dy / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function tex(c: HTMLCanvasElement, color: boolean, anisotropy = 8): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = anisotropy;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

export interface SurfaceMaps {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  /** World size of one texture tile, metres (u, v). */
  tile: [number, number];
}

/**
 * Running-bond brick: 4 bricks × 8 courses per tile. A UK/AU-ish brick, 215 × 65 mm with 10 mm mortar,
 * so a tile is 0.9 m × 0.6 m.
 */
export function brickMaps(seed = 7): SurfaceMaps {
  const W = 1024, Hh = 683;
  const cols = 4, rows = 8;
  const mortar = 0.01 / 0.9 * W; // px
  const [c, ctx] = canvas(W, Hh);
  const img = ctx.createImageData(W, Hh);
  const height = new Float32Array(W * Hh);
  const rough = new Uint8ClampedArray(W * Hh);
  const grain = fbm(seed, 8, 5);
  const fine = fbm(seed + 9, 64, 2);
  const blotch = fbm(seed + 3, 4, 3);
  const r = rng(seed);
  // Per brick colour: a palette of fired-clay reds/browns with the odd darker "clinker".
  const brickColor: [number, number, number][] = [];
  for (let i = 0; i < cols * rows * 2; i++) {
    const base: [number, number, number][] = [
      [148, 66, 46], [160, 78, 52], [132, 58, 42], [170, 92, 64], [120, 52, 40], [156, 84, 62], [102, 46, 36],
    ];
    const b = base[Math.floor(r() * base.length)]!;
    const k = 0.85 + r() * 0.3;
    brickColor.push([b[0] * k, b[1] * k, b[2] * k]);
  }
  const bw = W / cols, bh = Hh / rows;
  for (let y = 0; y < Hh; y++) {
    const row = Math.floor(y / bh);
    const yIn = y - row * bh;
    const offset = row % 2 ? bw / 2 : 0;
    for (let x = 0; x < W; x++) {
      const xs = (x + offset) % W;
      const col = Math.floor(xs / bw);
      const xIn = xs - col * bw;
      const u = x / W, v = y / Hh;
      const fv = fine(u, v);
      // Distance into the brick from its nearest edge (px), with a slightly irregular, chipped edge.
      const edge = Math.min(xIn, bw - xIn, yIn, bh - yIn) - mortar / 2 + (fv - 0.5) * 3;
      const i = y * W + x;
      const n = grain(u, v);
      if (edge <= 0) {
        // Mortar: light grey-beige sand, recessed.
        const m = 150 + (fv - 0.5) * 50 + (n - 0.5) * 30;
        img.data[i * 4] = m * 1.02;
        img.data[i * 4 + 1] = m * 0.98;
        img.data[i * 4 + 2] = m * 0.9;
        height[i] = 0.1 + fv * 0.15;
        rough[i] = 245;
      } else {
        const bc = brickColor[(row * cols + col) % brickColor.length]!;
        const shade = 0.78 + n * 0.32 + (fv - 0.5) * 0.18 - (blotch(u, v) - 0.5) * 0.2;
        // Darker, sootier edges; faint lighter faces.
        const rim = Math.min(1, edge / 6);
        const k = shade * (0.86 + 0.14 * rim);
        img.data[i * 4] = bc[0] * k;
        img.data[i * 4 + 1] = bc[1] * k;
        img.data[i * 4 + 2] = bc[2] * k;
        height[i] = 0.55 + 0.45 * Math.min(1, edge / 3) + (fv - 0.5) * 0.12 + (n - 0.5) * 0.08;
        rough[i] = 200 + (fv - 0.5) * 60;
      }
      img.data[i * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const [rc, rctx] = canvas(W, Hh);
  const rimg = rctx.createImageData(W, Hh);
  for (let i = 0; i < W * Hh; i++) {
    rimg.data[i * 4] = rimg.data[i * 4 + 1] = rimg.data[i * 4 + 2] = rough[i]!;
    rimg.data[i * 4 + 3] = 255;
  }
  rctx.putImageData(rimg, 0, 0);
  return { map: tex(c, true), normalMap: tex(normalFromHeight(height, W, Hh, 4), false), roughnessMap: tex(rc, false), tile: [0.9, 0.6] };
}

/** Weathered sawn timber, grain running along u. Tile 1.2 m × 0.3 m. */
export function woodMaps(seed = 11, tint: [number, number, number] = [128, 96, 66]): SurfaceMaps {
  const W = 1024, Hh = 256;
  const [c, ctx] = canvas(W, Hh);
  const img = ctx.createImageData(W, Hh);
  const height = new Float32Array(W * Hh);
  const along = fbm(seed, 2, 3);
  const ring = fbm(seed + 5, 8, 4);
  const fine = fbm(seed + 2, 64, 2);
  for (let y = 0; y < Hh; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W, v = y / Hh;
      // Long streaks: stretch noise along u.
      const s = ring(u * 0.25 + along(u, v) * 0.1, v);
      const lines = 0.5 + 0.5 * Math.sin((v * 40 + s * 12) * Math.PI);
      const k = 0.7 + 0.25 * lines + (fine(u, v) - 0.5) * 0.2;
      const i = y * W + x;
      img.data[i * 4] = tint[0] * k;
      img.data[i * 4 + 1] = tint[1] * k;
      img.data[i * 4 + 2] = tint[2] * k;
      img.data[i * 4 + 3] = 255;
      height[i] = lines * 0.6 + fine(u, v) * 0.4;
    }
  }
  ctx.putImageData(img, 0, 0);
  const [rc, rctx] = canvas(4, 4);
  rctx.fillStyle = 'rgb(215,215,215)';
  rctx.fillRect(0, 0, 4, 4);
  return { map: tex(c, true), normalMap: tex(normalFromHeight(height, W, Hh, 2), false), roughnessMap: tex(rc, false), tile: [1.2, 0.3] };
}

/** Lawn soil: dark loam with dead grass, thatch and green. Seen between the blades. Tile 4 m. */
export function lawnMaps(seed = 3): SurfaceMaps {
  const W = 512;
  const [c, ctx] = canvas(W, W);
  const img = ctx.createImageData(W, W);
  const height = new Float32Array(W * W);
  const big = fbm(seed, 4, 4);
  const mid = fbm(seed + 1, 16, 3);
  const fine = fbm(seed + 2, 128, 2);
  const r = rng(seed);
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W, v = y / W;
      const g = big(u, v), m = mid(u, v), f = fine(u, v);
      // Green coverage vs. soil/thatch.
      const green = Math.min(1, Math.max(0, (g * 0.6 + m * 0.6 - 0.35) * 2.2));
      const soil: [number, number, number] = [74 + f * 30, 62 + f * 22, 42 + f * 16];
      const thatch: [number, number, number] = [118 + f * 40, 104 + f * 32, 62 + f * 20];
      const grass: [number, number, number] = [52 + f * 30 + m * 20, 92 + f * 40 + m * 30, 34 + f * 16];
      const t = Math.min(1, Math.max(0, (m - 0.45) * 3));
      const base = soil.map((s, k) => s + (thatch[k]! - s) * t * 0.6);
      const i = y * W + x;
      for (let k = 0; k < 3; k++) img.data[i * 4 + k] = base[k]! + (grass[k]! - base[k]!) * green;
      img.data[i * 4 + 3] = 255;
      height[i] = f * 0.6 + m * 0.4;
    }
  }
  // Scatter small blade strokes for texture up close.
  ctx.putImageData(img, 0, 0);
  ctx.lineCap = 'round';
  for (let s = 0; s < 9000; s++) {
    const x = r() * W, y = r() * W, a = r() * Math.PI * 2, l = 2 + r() * 5;
    const gr = 60 + r() * 60;
    ctx.strokeStyle = `rgba(${gr * 0.6 + 20},${gr + 30},${gr * 0.35},${0.25 + r() * 0.35})`;
    ctx.lineWidth = 1 + r() * 1.2;
    for (const dx of [0, -W, W]) for (const dy of [0, -W, W]) {
      if (x + dx < -20 || x + dx > W + 20 || y + dy < -20 || y + dy > W + 20) continue;
      ctx.beginPath();
      ctx.moveTo(x + dx, y + dy);
      ctx.lineTo(x + dx + Math.cos(a) * l, y + dy + Math.sin(a) * l);
      ctx.stroke();
    }
  }
  const [rc, rctx] = canvas(4, 4);
  rctx.fillStyle = 'rgb(240,240,240)';
  rctx.fillRect(0, 0, 4, 4);
  return { map: tex(c, true, 16), normalMap: tex(normalFromHeight(height, W, W, 3), false, 16), roughnessMap: tex(rc, false), tile: [4, 4] };
}

/** Rewrites a geometry's UVs as world-scaled box projection (metres / tile), per face orientation. */
export function boxProjectUVs(geometry: THREE.BufferGeometry, tile: [number, number], offset = new THREE.Vector3()): void {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const nor = geometry.getAttribute('normal') as THREE.BufferAttribute;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + offset.x, y = pos.getY(i) + offset.y, z = pos.getZ(i) + offset.z;
    const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i)), nz = Math.abs(nor.getZ(i));
    let u: number, v: number;
    if (ny >= nx && ny >= nz) [u, v] = [x, z];
    else if (nx >= nz) [u, v] = [z, y];
    else [u, v] = [x, y];
    uv[i * 2] = u / tile[0];
    uv[i * 2 + 1] = v / tile[1];
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}
