// Lawn: a textured ground plane plus real grass blades (several 10k), clumped, curved and swaying in the wind.
// Blades are baked into a few merged chunks (one draw call each, frustum culled) with a TSL vertex shader for wind,
// so it runs the same on WebGPU and on the WebGL2 fallback used in a headset.
import * as THREE from 'three/webgpu';
import {
  attribute, clamp, normalMap, cos, float, mix, mx_noise_float, positionLocal, positionWorld, pow, sin, smoothstep, texture, time, uniform, uv, vec2, vec3,
} from 'three/tsl';
import { lawnMaps, rng } from './textures';

export interface GrassOptions {
  /** Total blades. */
  blades: number;
  /** Radius of the dense lawn, metres. */
  radius: number;
  /** Centre of the lawn. */
  center: [number, number];
  /** Rectangles (x0, z0, x1, z1) with no grass. */
  exclude: [number, number, number, number][];
  seed?: number;
}

export interface Lawn {
  group: THREE.Group;
  /** The ground mesh (the pointer targets this). */
  ground: THREE.Mesh;
  /** 0..1, updated each frame from the scene wind. */
  windStrength: THREE.UniformNode<'float', number>;
  windDirection: THREE.UniformNode<'vec2', THREE.Vector2>;
  setBladeCount(fraction: number): void;
}

const SEGMENTS = 4;
const VERTS = SEGMENTS * 2 + 1;
const INDICES = (SEGMENTS - 1) * 6 + 3;

export function createLawn(options: GrassOptions): Lawn {
  const group = new THREE.Group();
  group.name = 'lawn';
  const seed = options.seed ?? 1;

  // ---------- Ground ----------
  const maps = lawnMaps(seed);
  const groundSize = 400;
  const groundGeo = new THREE.PlaneGeometry(groundSize, groundSize, 1, 1).rotateX(-Math.PI / 2);
  const rep = groundSize / maps.tile[0];
  const groundMat = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  const st = uv().mul(rep);
  // Break up tiling with large-scale noise in colour and a second, rotated sample.
  const macro = mx_noise_float(positionWorld.xz.mul(0.045)).mul(0.5).add(0.5);
  const macro2 = mx_noise_float(positionWorld.xz.mul(0.2).add(13.1)).mul(0.5).add(0.5);
  const a = texture(maps.map, st);
  const b = texture(maps.map, st.mul(0.37).add(vec2(0.31, 0.77)));
  const lawnTint = vec3(0.7, 0.85, 0.6);
  const meadowFar = vec3(0.32, 0.4, 0.18);
  const dist = positionWorld.xz.sub(vec2(...options.center)).length();
  const base = mix(a.rgb, b.rgb, macro2.mul(0.6)).mul(mix(0.78, 1.12, macro)).mul(lawnTint);
  groundMat.colorNode = mix(base, meadowFar.mul(mix(0.85, 1.15, macro)), smoothstep(options.radius + 2, options.radius + 40, dist));
  groundMat.normalNode = normalMap(texture(maps.normalMap, st), vec2(0.8, 0.8));
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.name = 'ground';
  ground.receiveShadow = true;
  group.add(ground);

  // ---------- Blades ----------
  const windStrength = uniform(0.35);
  const windDirection = uniform(new THREE.Vector2(1, -0.3).normalize());

  const bladeMat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.85, metalness: 0 });
  const g = attribute<'vec4'>('grass', 'vec4');
  const t = g.x; // 0 root .. 1 tip
  const rnd = g.y;
  const root = vec2(g.z, g.w);
  // Gust field drifting downwind + per blade flutter.
  const drift = root.mul(0.12).sub(windDirection.mul(time.mul(0.9)));
  const gust = mx_noise_float(vec3(drift.x, drift.y, time.mul(0.15))).mul(0.5).add(0.5);
  const flutter = sin(time.mul(float(2.4).add(rnd.mul(1.6))).add(rnd.mul(6.283)).add(root.x.mul(0.8))).mul(0.18);
  const bend = windStrength.mul(gust.mul(1.4).add(0.15)).add(flutter.mul(windStrength.add(0.15)));
  const bendT = pow(t, 2).mul(bend).mul(0.32);
  const side = cos(rnd.mul(40.0)).mul(flutter).mul(0.25).mul(t);
  const dir3 = vec3(windDirection.x, 0, windDirection.y);
  const perp3 = vec3(windDirection.y.negate(), 0, windDirection.x);
  bladeMat.positionNode = positionLocal
    .add(dir3.mul(bendT))
    .add(perp3.mul(side).mul(0.05))
    .sub(vec3(0, bendT.mul(bendT).mul(1.2), 0));

  // Colour: dark, slightly blue base -> fresh green -> some yellowed/dry tips. Per blade hue jitter.
  const baseCol = vec3(0.02, 0.06, 0.012);
  const midCol = mix(vec3(0.07, 0.2, 0.025), vec3(0.12, 0.26, 0.035), rnd);
  const tipCol = mix(vec3(0.2, 0.36, 0.06), vec3(0.42, 0.42, 0.16), smoothstep(0.85, 1.0, rnd));
  const col = mix(mix(baseCol, midCol, smoothstep(0.0, 0.45, t)), tipCol, smoothstep(0.45, 1.0, t));
  // Patchy lawn variation (same macro noise as the ground).
  const patch = mx_noise_float(positionWorld.xz.mul(0.045)).mul(0.5).add(0.5);
  bladeMat.colorNode = col.mul(mix(0.8, 1.15, patch));
  // Self-occlusion near the root of the sward.
  bladeMat.aoNode = clamp(pow(t, 0.6).mul(0.85).add(0.15), 0, 1);

  const chunks: THREE.Mesh[] = [];
  const chunkSize = 6;
  const geometries = buildBlades(options, seed, chunkSize);
  for (const geo of geometries) {
    const m = new THREE.Mesh(geo, bladeMat);
    m.receiveShadow = true;
    m.castShadow = false;
    m.frustumCulled = true;
    chunks.push(m);
    group.add(m);
  }

  return {
    group,
    ground,
    windStrength,
    windDirection,
    setBladeCount(fraction: number) {
      for (const m of chunks) {
        const full = m.geometry.userData.fullIndexCount as number;
        m.geometry.setDrawRange(0, Math.floor((full / INDICES) * Math.max(0, Math.min(1, fraction))) * INDICES);
      }
    },
  };
}

/** Builds clumped blades in square chunks; blades in a chunk are shuffled so a draw range thins them evenly. */
function buildBlades(o: GrassOptions, seed: number, chunkSize: number): THREE.BufferGeometry[] {
  const r = rng(seed * 7919 + 1);
  const [cx, cz] = o.center;
  const inside = (x: number, z: number) => !o.exclude.some(([x0, z0, x1, z1]) => x >= x0 && x <= x1 && z >= z0 && z <= z1);
  // Clump centres, then blades round each centre. Density falls off past 70% of the radius.
  type Blade = { x: number; z: number; h: number; w: number; a: number; c: number; rnd: number };
  const blades: Blade[] = [];
  const perClump = 14;
  let guard = 0;
  while (blades.length < o.blades && guard++ < o.blades * 4) {
    const rr = o.radius * Math.sqrt(r());
    const th = r() * Math.PI * 2;
    const fall = rr / o.radius;
    if (fall > 0.7 && r() > 1 - (fall - 0.7) / 0.3 * 0.75) continue;
    const ccx = cx + Math.cos(th) * rr, ccz = cz + Math.sin(th) * rr;
    const clumpH = (0.07 + r() * 0.08 + (r() < 0.06 ? 0.12 : 0)) * (1 + Math.max(0, fall - 0.6) * 2.5);
    const lean = r() * Math.PI * 2;
    for (let k = 0; k < perClump && blades.length < o.blades; k++) {
      const d = 0.09 * Math.sqrt(r());
      const ang = r() * Math.PI * 2;
      const x = ccx + Math.cos(ang) * d, z = ccz + Math.sin(ang) * d;
      if (!inside(x, z)) continue;
      blades.push({
        x, z,
        h: clumpH * (0.55 + r() * 0.6),
        w: 0.006 + r() * 0.006,
        a: r() < 0.6 ? lean + (r() - 0.5) * 1.6 : r() * Math.PI * 2,
        c: 0.15 + r() * 0.45,
        rnd: r(),
      });
    }
  }
  // Bucket by chunk.
  const buckets = new Map<string, Blade[]>();
  for (const b of blades) {
    const key = `${Math.floor(b.x / chunkSize)},${Math.floor(b.z / chunkSize)}`;
    (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(b);
  }
  const out: THREE.BufferGeometry[] = [];
  for (const list of buckets.values()) {
    // Shuffle so setDrawRange thins uniformly.
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [list[i], list[j]] = [list[j]!, list[i]!]; }
    const n = list.length;
    const pos = new Float32Array(n * VERTS * 3);
    const nor = new Float32Array(n * VERTS * 3);
    const dat = new Float32Array(n * VERTS * 4);
    const idx = new Uint32Array(n * INDICES);
    list.forEach((b, bi) => {
      const fx = Math.cos(b.a), fz = Math.sin(b.a); // facing (bend) direction
      const sx = -fz, sz = fx; // blade width direction
      // Normal: mostly up, tilted toward the facing direction (soft, lawn-like lighting).
      const nl = Math.hypot(fx * 0.45, 1, fz * 0.45);
      let v = bi * VERTS;
      for (let j = 0; j <= SEGMENTS; j++) {
        const t = j / SEGMENTS;
        const y = b.h * t * (1 - 0.18 * t * t * b.c);
        const fwd = b.c * b.h * t * t * 0.55;
        const half = j === SEGMENTS ? 0 : (b.w / 2) * (1 - Math.pow(t, 1.6) * 0.85);
        const sides = j === SEGMENTS ? [0] : [-1, 1];
        for (const s of sides) {
          pos[v * 3] = b.x + fx * fwd + sx * half * s;
          pos[v * 3 + 1] = y;
          pos[v * 3 + 2] = b.z + fz * fwd + sz * half * s;
          nor[v * 3] = (fx * 0.45) / nl;
          nor[v * 3 + 1] = 1 / nl;
          nor[v * 3 + 2] = (fz * 0.45) / nl;
          dat[v * 4] = t;
          dat[v * 4 + 1] = b.rnd;
          dat[v * 4 + 2] = b.x;
          dat[v * 4 + 3] = b.z;
          v++;
        }
      }
      const base = bi * VERTS;
      let k = bi * INDICES;
      for (let j = 0; j < SEGMENTS - 1; j++) {
        const a0 = base + j * 2, a1 = a0 + 1, b0 = a0 + 2, b1 = a0 + 3;
        idx.set([a0, b0, a1, a1, b0, b1], k);
        k += 6;
      }
      const l0 = base + (SEGMENTS - 1) * 2;
      idx.set([l0, base + VERTS - 1, l0 + 1], k);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('grass', new THREE.BufferAttribute(dat, 4));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    // Wind bends blades a little outside their rest bounds.
    geo.boundingSphere!.radius += 0.3;
    out.push(geo);
    geo.userData.fullIndexCount = idx.length;
  }
  return out;
}
