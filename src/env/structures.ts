// Garden hardscape for climbers to grow on: a brick wall with piers and coping, a timber trellis on the wall,
// a picket fence, and a timber arch. Everything is a plain Mesh, so tree.js Climbers can use it as a Host.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { boxProjectUVs, brickMaps, rng, woodMaps, type SurfaceMaps } from './textures';

export interface Structures {
  group: THREE.Group;
  /** Meshes a Climber may grow on. */
  hostMeshes: THREE.Mesh[];
  /** Footprints (x0, z0, x1, z1) where grass must not grow. */
  footprints: [number, number, number, number][];
}

function material(maps: SurfaceMaps, extra: Partial<THREE.MeshStandardNodeMaterialParameters> = {}): THREE.MeshStandardNodeMaterial {
  return new THREE.MeshStandardNodeMaterial({ map: maps.map, normalMap: maps.normalMap, roughnessMap: maps.roughnessMap, roughness: 1, metalness: 0, ...extra });
}

/** A box geometry placed in world space with world-scaled UVs. */
function box(w: number, h: number, d: number, x: number, y: number, z: number, tile: [number, number], rotY = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rotY) g.rotateY(rotY);
  g.translate(x, y, z);
  boxProjectUVs(g, tile);
  return g;
}

function cylinder(r: number, h: number, x: number, y: number, z: number, tile: [number, number]): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r * 1.05, h, 14, 1);
  g.translate(x, y, z);
  // Wrap u round the post, v along its height.
  const pos = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) uv.setXY(i, uv.getX(i) * (Math.PI * 2 * r) / tile[1], (pos.getY(i)) / tile[0]);
  return g;
}

function mesh(geometries: THREE.BufferGeometry[], mat: THREE.Material, name: string): THREE.Mesh {
  const m = new THREE.Mesh(mergeGeometries(geometries), mat);
  m.name = name;
  m.castShadow = true;
  m.receiveShadow = true;
  for (const g of geometries) g.dispose();
  return m;
}

export function createStructures(): Structures {
  const group = new THREE.Group();
  group.name = 'structures';
  const hostMeshes: THREE.Mesh[] = [];
  const footprints: Structures['footprints'] = [];

  const brick = brickMaps();
  const coping = woodMaps(5, [150, 146, 138]); // reads as weathered sandstone at this scale
  const timber = woodMaps(11, [122, 92, 64]);
  const paleTimber = woodMaps(23, [196, 184, 160]);

  // --- Brick wall: 10 m long, 2.1 m high, with piers every 2.5 m and a stone coping. ---
  const wallZ = -6;
  const wallLen = 10;
  const wallH = 2.1;
  const wallT = 0.23;
  const brickParts: THREE.BufferGeometry[] = [box(wallLen, wallH, wallT, 0, wallH / 2, wallZ, brick.tile)];
  for (let i = 0; i <= 4; i++) {
    const x = -wallLen / 2 + i * (wallLen / 4);
    brickParts.push(box(0.45, wallH + 0.25, 0.45, x, (wallH + 0.25) / 2, wallZ, brick.tile));
  }
  const copingParts: THREE.BufferGeometry[] = [box(wallLen + 0.1, 0.07, wallT + 0.1, 0, wallH + 0.035, wallZ, coping.tile)];
  for (let i = 0; i <= 4; i++) {
    const x = -wallLen / 2 + i * (wallLen / 4);
    copingParts.push(box(0.55, 0.08, 0.55, x, wallH + 0.25 + 0.04, wallZ, coping.tile));
  }
  const wall = mesh(brickParts, material(brick), 'brick-wall');
  const wallCap = mesh(copingParts, material(coping, { color: new THREE.Color('#c9c2b4') }), 'wall-coping');
  group.add(wall, wallCap);
  hostMeshes.push(wall, wallCap);
  footprints.push([-wallLen / 2 - 0.3, wallZ - 0.3, wallLen / 2 + 0.3, wallZ + 0.3]);

  // --- Timber trellis fixed 4 cm off the wall: thin diagonal lattice, ideal for clematis and roses. ---
  {
    const x0 = 0.4, x1 = 2.1, y0 = 0.35, y1 = 1.95;
    const z = wallZ + wallT / 2 + 0.05;
    const slat = 0.02, thick = 0.012, pitch = 0.2;
    const parts: THREE.BufferGeometry[] = [];
    const w = x1 - x0, h = y1 - y0;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    // Two layers of 45° slats clipped to the frame (approximated: slats run the panel's diagonal span).
    for (const dir of [1, -1]) {
      for (let s = -w - h; s < w + h; s += pitch) {
        // Line x - dir*y = s, clipped to the rectangle.
        const pts: [number, number][] = [];
        for (const yy of [0, h]) { const xx = s + dir * yy; if (xx >= 0 && xx <= w) pts.push([xx, yy]); }
        for (const xx of [0, w]) { const yy = (xx - s) * dir; if (yy > 0 && yy < h) pts.push([xx, yy]); }
        if (pts.length < 2) continue;
        const [a, b] = pts as [[number, number], [number, number]];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 0.05) continue;
        const g = new THREE.BoxGeometry(len, slat, thick);
        g.rotateZ(Math.atan2(b[1] - a[1], b[0] - a[0]));
        g.translate(x0 + (a[0] + b[0]) / 2, y0 + (a[1] + b[1]) / 2, z + (dir > 0 ? 0 : thick));
        boxProjectUVs(g, paleTimber.tile);
        parts.push(g);
      }
    }
    // Frame.
    parts.push(box(w + 0.06, 0.05, 0.03, cx, y0, z + thick / 2, paleTimber.tile));
    parts.push(box(w + 0.06, 0.05, 0.03, cx, y1, z + thick / 2, paleTimber.tile));
    parts.push(box(0.05, h, 0.03, x0, cy, z + thick / 2, paleTimber.tile));
    parts.push(box(0.05, h, 0.03, x1, cy, z + thick / 2, paleTimber.tile));
    const trellis = mesh(parts, material(paleTimber), 'trellis');
    group.add(trellis);
    hostMeshes.push(trellis);
  }

  // --- Picket fence along the right of the garden: posts, two rails, pointed pickets. ---
  {
    const x = 5.6, z0 = -5.7, z1 = 4;
    const posts: THREE.BufferGeometry[] = [];
    const pickets: THREE.BufferGeometry[] = [];
    const r = rng(42);
    for (let z = z0; z <= z1 + 1e-6; z += 1.95) posts.push(box(0.1, 1.35, 0.1, x, 0.675, z, timber.tile));
    for (const y of [0.32, 0.95]) posts.push(box(0.04, 0.09, z1 - z0, x - 0.07, y, (z0 + z1) / 2, timber.tile));
    for (let z = z0 + 0.08; z < z1 - 0.04; z += 0.13) {
      const h = 1.08 + (r() - 0.5) * 0.02;
      const g = box(0.018, h, 0.075, x - 0.1, h / 2 + 0.04, z, paleTimber.tile);
      pickets.push(g);
      // Pointed top: a small wedge (a rotated box is enough at this size).
      const tip = new THREE.BoxGeometry(0.018, 0.053, 0.053);
      tip.rotateX(Math.PI / 4);
      tip.translate(x - 0.1, h + 0.04, z);
      boxProjectUVs(tip, paleTimber.tile);
      pickets.push(tip);
    }
    const postMesh = mesh(posts, material(timber), 'fence-posts');
    const picketMesh = mesh(pickets, material(paleTimber, { color: new THREE.Color('#efe9dd') }), 'fence-pickets');
    group.add(postMesh, picketMesh);
    hostMeshes.push(postMesh, picketMesh);
    footprints.push([x - 0.2, z0 - 0.1, x + 0.1, z1 + 0.1]);
  }

  // --- Timber arch: two round 10 cm posts (good Supports for wisteria) and a twin beam. ---
  {
    const cx = -3.2, cz = -2.2, span = 1.6, h = 2.4;
    const parts: THREE.BufferGeometry[] = [];
    for (const dx of [-span / 2, span / 2]) {
      for (const dz of [-0.35, 0.35]) {
        parts.push(cylinder(0.05, h, cx + dx, h / 2, cz + dz, timber.tile));
        footprints.push([cx + dx - 0.12, cz + dz - 0.12, cx + dx + 0.12, cz + dz + 0.12]);
      }
    }
    for (const dz of [-0.35, 0.35]) parts.push(box(span + 0.6, 0.14, 0.05, cx, h - 0.05, cz + dz, timber.tile));
    for (let i = 0; i < 6; i++) parts.push(box(0.05, 0.06, 1.05, cx - span / 2 - 0.15 + i * ((span + 0.3) / 5), h + 0.05, cz, timber.tile));
    // Horizontal wires between posts, every 30 cm: thin Supports clematis can hook.
    for (const dx of [-span / 2, span / 2]) {
      for (let y = 0.4; y < h - 0.2; y += 0.3) {
        const g = new THREE.CylinderGeometry(0.004, 0.004, 0.7, 5);
        g.rotateX(Math.PI / 2);
        g.translate(cx + dx, y, cz);
        boxProjectUVs(g, timber.tile);
        parts.push(g);
      }
    }
    const arch = mesh(parts, material(timber), 'arch');
    group.add(arch);
    hostMeshes.push(arch);
  }

  return { group, hostMeshes, footprints };
}
