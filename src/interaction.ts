// What a ray points at: a UI panel, a plant, or a spot on the ground or a structure to plant at.
import * as THREE from 'three/webgpu';
import type { Garden, GardenPlant } from './plants/garden';
import type { CanvasPanel, PanelButton } from './ui/panel';

export interface Aim {
  panel: { panel: CanvasPanel; button: PanelButton | null; point: THREE.Vector3; distance: number } | null;
  plant: { entry: GardenPlant; point: THREE.Vector3; distance: number } | null;
  /** Where a plant would be rooted (on the ground), and the surface point actually hit. */
  ground: { root: THREE.Vector3; point: THREE.Vector3; normal: THREE.Vector3; distance: number; onStructure: boolean } | null;
}

export class Interaction {
  private surfaces: THREE.Object3D[];
  constructor(
    private readonly garden: Garden,
    private readonly groundMesh: THREE.Mesh,
    private readonly structures: THREE.Mesh[],
    public panels: CanvasPanel[] = [],
  ) {
    this.surfaces = [groundMesh, ...structures];
  }

  aim(raycaster: THREE.Raycaster): Aim {
    const aim: Aim = { panel: null, plant: null, ground: null };
    const visiblePanels = this.panels.filter((p) => isShown(p.mesh));
    if (visiblePanels.length) {
      const hit = raycaster.intersectObjects(visiblePanels.map((p) => p.mesh), false)[0];
      if (hit?.uv) {
        const panel = hit.object.userData.panel as CanvasPanel;
        aim.panel = { panel, button: panel.hit(hit.uv), point: hit.point, distance: hit.distance };
        return aim; // a panel occludes the world
      }
    }
    const surf = raycaster.intersectObjects(this.surfaces, false)[0];
    if (surf) {
      const normal = surf.face ? surf.face.normal.clone().transformDirection(surf.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
      const onStructure = surf.object !== this.groundMesh;
      const root = surf.point.clone();
      if (onStructure) {
        // Pointing at a wall or fence: root at its foot, a little out from the face.
        const out = new THREE.Vector3(normal.x, 0, normal.z);
        if (out.lengthSq() < 1e-4) out.copy(raycaster.ray.direction).setY(0).negate();
        root.addScaledVector(out.normalize(), 0.12);
      }
      root.y = 0;
      aim.ground = { root, point: surf.point.clone(), normal, distance: surf.distance, onStructure };
    }
    const plant = this.garden.pick(raycaster);
    if (plant) aim.plant = plant;
    return aim;
  }
}

function isShown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}
