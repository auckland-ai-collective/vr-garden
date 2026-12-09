// Places tree.js plants where the user points, grows them over time, and lets the user scrub their Growth.
// Climbers are routed over the garden's structures (wall, trellis, fence, arch) or ride a nearby tree.
import * as THREE from 'three/webgpu';
import { createPlantAsync, loadStyle, type Plant, type PlantStyle, type StyleName } from '@casmo/tree.js';
import { loadSpecies, SPECIES_HABITS, SPECIES_NAMES, type SpeciesName } from '@casmo/tree.js/species';

export type Habit = 'tree' | 'shrub' | 'climber';

export interface CatalogEntry {
  id: SpeciesName;
  habit: Habit;
  label: string;
}

const pretty = (id: string) => id.split('-').map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');

/** Every Species in tree.js, grouped trees -> shrubs -> climbers. */
export const CATALOG: CatalogEntry[] = (['tree', 'shrub', 'climber'] as const).flatMap((habit) =>
  SPECIES_NAMES.filter((id) => SPECIES_HABITS[id] === habit).map((id) => ({ id, habit, label: pretty(id) })),
);

export interface GardenPlant {
  uid: number;
  species: CatalogEntry;
  plant: Plant;
  /** Auto-growing toward 1 (until the user scrubs it). */
  growing: boolean;
  /** Box (world, at Growth 1) used for picking; scaled by Growth. */
  pick: THREE.Mesh;
  fullBox: THREE.Box3;
  /** Climber routing rig (holds the Host proxies). */
  rig?: THREE.Group;
  /** The tree a climber rides. */
  host?: GardenPlant;
  root: THREE.Vector3;
}

export interface GardenSettings {
  style: StyleName;
  /** Seconds for a fresh plant to grow from 0 to 1. */
  growSeconds: number;
  season: number;
  /** 'real' sizes, or 'garden' (trees capped to 4-8 m). */
  scale: 'real' | 'garden';
}

export class Garden extends EventTarget {
  readonly group = new THREE.Group();
  readonly pickGroup = new THREE.Group();
  readonly plants: GardenPlant[] = [];
  settings: GardenSettings = { style: 'realistic', growSeconds: 30, season: 0.35, scale: 'real' };
  pending = 0;

  private styles = new Map<StyleName, Promise<PlantStyle>>();
  private nextUid = 1;
  private pickMaterial = new THREE.MeshBasicNodeMaterial({ visible: false });

  constructor(private readonly hostMeshes: THREE.Mesh[]) {
    super();
    this.group.name = 'garden';
    this.pickGroup.name = 'garden-pick';
  }

  style(name: StyleName = this.settings.style): Promise<PlantStyle> {
    let s = this.styles.get(name);
    if (!s) this.styles.set(name, (s = loadStyle(name)));
    return s;
  }

  private changed() {
    this.dispatchEvent(new Event('change'));
  }

  /** Plants a Species at a ground point. Climbers find the nearest structure or ride a tree within 1.5 m. */
  async plantAt(species: CatalogEntry, point: THREE.Vector3, seed = Math.floor(Math.random() * 1e6)): Promise<GardenPlant | null> {
    this.pending++;
    this.changed();
    try {
      const [style, def] = await Promise.all([this.style(), loadSpecies(species.id)]);
      const targetHeight: [number, number] | undefined =
        this.settings.scale === 'garden' && species.habit === 'tree' ? [4, 8] : undefined;
      const definition = style.apply(def as never, undefined, targetHeight ? { targetHeight } : undefined);
      const root = point.clone().setY(0);
      let entry: GardenPlant;
      if (species.habit === 'climber') {
        entry = await this.makeClimber(species, definition, seed, root);
      } else {
        const plant = await createPlantAsync(definition, { seed, growth: 0, season: this.settings.season });
        plant.position.copy(root);
        plant.rotation.y = Math.random() * Math.PI * 2;
        this.group.add(plant);
        entry = this.register(species, plant, root);
      }
      return entry;
    } catch (error) {
      console.error(`Could not plant ${species.label}`, error);
      this.dispatchEvent(new CustomEvent('error', { detail: `${species.label}: ${(error as Error).message}` }));
      return null;
    } finally {
      this.pending--;
      this.changed();
    }
  }

  private async makeClimber(species: CatalogEntry, definition: unknown, seed: number, root: THREE.Vector3): Promise<GardenPlant> {
    // Ride a tree when planted at its foot.
    const tree = this.plants
      .filter((p) => p.species.habit === 'tree')
      .map((p) => ({ p, d: Math.hypot(p.root.x - root.x, p.root.z - root.z) }))
      .filter(({ d }) => d < 1.5)
      .sort((a, b) => a.d - b.d)[0]?.p;

    const rig = new THREE.Group();
    rig.name = `climber-rig-${species.id}`;
    let plant: Plant;
    if (tree) {
      // The Climber roots at its own origin and reads the Host in world space when created, so the tree is moved
      // to keep its offset from the rooting point, then put back with the climber placed at that point: the two
      // moved together, which the Host Watch sees as no change. worker: false reads the Host synchronously.
      const saved = tree.plant.position.clone();
      tree.plant.position.sub(root);
      tree.plant.updateMatrixWorld(true);
      const pending = createPlantAsync(definition as never, { seed, growth: 0, host: { objects: [tree.plant] }, worker: false, transition: 0.6 });
      tree.plant.position.copy(saved);
      tree.plant.updateMatrixWorld(true);
      plant = await pending;
      plant.position.copy(root);
      this.group.add(plant);
    } else {
      // Host proxies: invisible meshes sharing the structures' geometry, offset by -root inside a rig. The rig sits at
      // the origin while routing (so the Host is read relative to the rooting point), then moves to the root with the
      // climber inside it, so climber and Host move together.
      for (const mesh of this.hostMeshes) {
        const box = new THREE.Box3().setFromObject(mesh);
        if (box.distanceToPoint(root) > 9) continue;
        const proxy = new THREE.Mesh(mesh.geometry, this.pickMaterial);
        mesh.updateMatrixWorld();
        proxy.matrixAutoUpdate = true;
        mesh.matrixWorld.decompose(proxy.position, proxy.quaternion, proxy.scale);
        proxy.position.sub(root);
        proxy.visible = false;
        rig.add(proxy);
      }
      rig.updateMatrixWorld(true);
      const objects = [...rig.children];
      plant = await createPlantAsync(definition as never, { seed, growth: 0, season: this.settings.season, host: { objects }, transition: 0.6 });
      rig.add(plant);
      rig.position.copy(root);
      this.group.add(rig);
    }
    const entry = this.register(species, plant, root, rig.children.length ? rig : undefined);
    if (tree) entry.host = tree;
    return entry;
  }

  private register(species: CatalogEntry, plant: Plant, root: THREE.Vector3, rig?: THREE.Group): GardenPlant {
    (rig ?? plant).updateMatrixWorld(true);
    const fullBox = new THREE.Box3().setFromObject(plant);
    if (fullBox.isEmpty()) fullBox.setFromCenterAndSize(root.clone().setY(0.5), new THREE.Vector3(1, 1, 1));
    // Keep pick boxes reasonable: a tree's pick volume is its trunk zone plus a slimmer crown.
    const size = fullBox.getSize(new THREE.Vector3());
    const pick = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.pickMaterial);
    pick.userData.size = size;
    pick.userData.center = fullBox.getCenter(new THREE.Vector3());
    this.pickGroup.add(pick);
    const entry: GardenPlant = { uid: this.nextUid++, species, plant, growing: true, pick, fullBox, rig, root };
    pick.userData.entry = entry;
    this.plants.push(entry);
    this.updatePick(entry);
    this.changed();
    return entry;
  }

  private updatePick(e: GardenPlant) {
    const g = Math.max(0.08, e.plant.effectiveGrowth);
    const size = e.pick.userData.size as THREE.Vector3;
    const center = e.pick.userData.center as THREE.Vector3;
    const shrink = e.species.habit === 'tree' ? 0.6 : 1;
    e.pick.scale.set(Math.max(0.4, size.x * shrink * g), Math.max(0.3, size.y * g), Math.max(0.4, size.z * shrink * g));
    // Grow from the ground at the root for trees and shrubs; from the box's base for climbers.
    const base = e.species.habit === 'climber' ? new THREE.Vector3(center.x, e.fullBox.min.y, center.z) : e.root;
    const towards = new THREE.Vector3(center.x - base.x, 0, center.z - base.z).multiplyScalar(g);
    e.pick.position.set(base.x + towards.x, base.y + e.pick.scale.y / 2, base.z + towards.z);
  }

  /** Advances auto-growth. */
  update(dt: number) {
    const rate = dt / Math.max(1, this.settings.growSeconds);
    for (const e of this.plants) {
      if (e.growing) {
        e.plant.growth = Math.min(1, e.plant.growth + rate);
        if (e.plant.growth >= 1) e.growing = false;
      }
      this.updatePick(e);
    }
  }

  /** Scrubs a plant's Growth by delta (stops its auto-growth). */
  scrub(e: GardenPlant, delta: number) {
    e.growing = false;
    e.plant.growth = THREE.MathUtils.clamp(e.plant.growth + delta, 0, 1);
    // Riders follow their tree automatically (effectiveGrowth); scrubbing a tree also re-enables its riders' growth cap.
  }

  setGrowth(e: GardenPlant, value: number) {
    e.growing = false;
    e.plant.growth = THREE.MathUtils.clamp(value, 0, 1);
  }

  regrowAll() {
    for (const e of this.plants) {
      e.plant.growth = 0;
      e.growing = true;
    }
  }

  setSeason(season: number) {
    this.settings.season = season;
    for (const e of this.plants) {
      if (e.host) continue; // riders follow their tree
      e.plant.season = season;
    }
  }

  pick(raycaster: THREE.Raycaster): { entry: GardenPlant; distance: number; point: THREE.Vector3 } | null {
    const hit = raycaster.intersectObjects(this.pickGroup.children, false)[0];
    if (!hit) return null;
    return { entry: hit.object.userData.entry as GardenPlant, distance: hit.distance, point: hit.point };
  }

  remove(e: GardenPlant) {
    // Climbers riding this tree go with it.
    for (const rider of this.plants.filter((p) => p.host === e)) this.remove(rider);
    const i = this.plants.indexOf(e);
    if (i < 0) return;
    this.plants.splice(i, 1);
    e.plant.removeFromParent();
    e.rig?.removeFromParent();
    e.plant.dispose();
    e.pick.removeFromParent();
    e.pick.geometry.dispose();
    this.changed();
  }

  clear() {
    for (const e of [...this.plants]) this.remove(e);
  }
}
