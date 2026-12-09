// Quest / WebXR controllers: laser pointers, trigger to plant, thumbstick left/right to grow a pointed plant
// back or forward, grip to teleport, smooth move + snap turn, and a wrist menu on the left hand.
import * as THREE from 'three/webgpu';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import type { Aim, Interaction } from '../interaction';
import type { CanvasPanel } from '../ui/panel';

export interface XRActions {
  /** Trigger. */
  primary(aim: Aim): void;
  /** Thumbstick X on a plant: -1..1 per second. */
  scrub(aim: Aim, amountPerSecond: number, dt: number): void;
  /** B / Y on a plant. */
  remove(aim: Aim): void;
  /** Called each frame with what each hand points at (for tags). */
  pointed(aims: (Aim | null)[]): void;
}

interface Hand {
  index: number;
  controller: THREE.Group;
  grip: THREE.Group;
  source: XRInputSource | null;
  ray: THREE.Mesh;
  reticle: THREE.Mesh;
  aim: Aim | null;
  prevButtons: boolean[];
  turnLatched: boolean;
}

const UP = new THREE.Vector3(0, 1, 0);

export class XRControls {
  readonly hands: Hand[] = [];
  private raycaster = new THREE.Raycaster();
  private tmpMat = new THREE.Matrix4();
  private menuAttachedTo: Hand | null = null;
  private teleportMarker: THREE.Mesh;
  moveSpeed = 2.0;
  snapAngle = THREE.MathUtils.degToRad(30);

  constructor(
    private readonly renderer: THREE.WebGPURenderer,
    private readonly dolly: THREE.Group,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly interaction: Interaction,
    private readonly menu: CanvasPanel,
    private readonly actions: XRActions,
    scene: THREE.Scene,
  ) {
    this.raycaster.far = 60;
    const modelFactory = new XRControllerModelFactory();
    for (let i = 0; i < 2; i++) {
      const controller = renderer.xr.getController(i);
      const grip = renderer.xr.getControllerGrip(i);
      try {
        grip.add(modelFactory.createControllerModel(grip));
      } catch (error) {
        console.warn('Controller model unavailable', error);
      }
      const ray = new THREE.Mesh(
        new THREE.BoxGeometry(0.003, 0.003, 1).translate(0, 0, -0.5),
        new THREE.MeshBasicNodeMaterial({ color: '#e8ffd8', transparent: true, opacity: 0.55, toneMapped: false, depthWrite: false }),
      );
      (ray.material as THREE.MeshBasicNodeMaterial).fog = false;
      ray.visible = false;
      controller.add(ray);
      const reticle = new THREE.Mesh(
        new THREE.RingGeometry(0.08, 0.1, 32).rotateX(-Math.PI / 2),
        new THREE.MeshBasicNodeMaterial({ color: '#ffffff', transparent: true, opacity: 0.85, toneMapped: false, depthWrite: false }),
      );
      (reticle.material as THREE.MeshBasicNodeMaterial).fog = false;
      reticle.visible = false;
      scene.add(reticle);
      const hand: Hand = { index: i, controller, grip, source: null, ray, reticle, aim: null, prevButtons: [], turnLatched: false };
      controller.addEventListener('connected', (e: { data?: XRInputSource }) => {
        hand.source = e.data ?? null;
        ray.visible = !!hand.source && hand.source.targetRayMode === 'tracked-pointer';
        if (hand.source?.handedness === 'left' && hand.source.gamepad) this.attachMenu(hand);
      });
      controller.addEventListener('disconnected', () => {
        hand.source = null;
        ray.visible = false;
        reticle.visible = false;
        if (this.menuAttachedTo === hand) this.detachMenu();
      });
      controller.addEventListener('selectstart', () => this.onSelect(hand));
      controller.addEventListener('squeezeend', () => this.onSqueeze(hand));
      dolly.add(controller, grip);
      this.hands.push(hand);
    }
    this.teleportMarker = new THREE.Mesh(
      new THREE.CylinderGeometry(0.3, 0.3, 0.02, 32, 1, true),
      new THREE.MeshBasicNodeMaterial({ color: '#9fe07a', transparent: true, opacity: 0.6, toneMapped: false, side: THREE.DoubleSide }),
    );
    this.teleportMarker.visible = false;
    scene.add(this.teleportMarker);
  }

  private attachMenu(hand: Hand) {
    this.menuAttachedTo = hand;
    // Over the back of the left wrist, tilted toward the face.
    this.menu.mesh.position.set(0.02, 0.07, 0.07);
    this.menu.mesh.rotation.set(-Math.PI / 2.6, 0, 0);
    hand.grip.add(this.menu.mesh);
  }

  private detachMenu() {
    this.menu.mesh.removeFromParent();
    this.menuAttachedTo = null;
  }

  /** The menu without a left controller (e.g. hand tracking): float it in front of the user. */
  showMenuInFront() {
    if (this.menuAttachedTo) return;
    const head = this.camera.getWorldPosition(new THREE.Vector3());
    const dir = this.camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
    this.menu.mesh.position.copy(head).addScaledVector(dir, 0.6).add(new THREE.Vector3(0, -0.2, 0));
    this.menu.mesh.lookAt(head);
    this.dolly.parent?.add(this.menu.mesh);
  }

  toggleMenu() {
    this.menu.mesh.visible = !this.menu.mesh.visible;
  }

  private onSelect(hand: Hand) {
    if (!hand.aim) return;
    if (this.menuAttachedTo === hand && hand.aim.panel) return; // can't point at your own wrist
    this.actions.primary(hand.aim);
  }

  private onSqueeze(hand: Hand) {
    const g = hand.aim?.ground;
    if (!g || g.onStructure || hand.aim?.panel) return;
    // Teleport: put the user's head (horizontally) at the target.
    const head = this.camera.getWorldPosition(new THREE.Vector3());
    this.dolly.position.x += g.point.x - head.x;
    this.dolly.position.z += g.point.z - head.z;
  }

  update(dt: number) {
    if (!this.renderer.xr.isPresenting) return;
    const aims: (Aim | null)[] = [];
    for (const hand of this.hands) {
      if (!hand.source || hand.source.targetRayMode !== 'tracked-pointer') {
        hand.aim = null;
        hand.reticle.visible = false;
        aims.push(null);
        continue;
      }
      // Ray from the controller.
      hand.controller.updateMatrixWorld(true);
      this.tmpMat.identity().extractRotation(hand.controller.matrixWorld);
      this.raycaster.ray.origin.setFromMatrixPosition(hand.controller.matrixWorld);
      this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(this.tmpMat).normalize();
      // The menu hand can't target its own panel.
      const panels = this.interaction.panels;
      if (this.menuAttachedTo === hand) this.interaction.panels = panels.filter((p) => p !== this.menu);
      const aim = this.interaction.aim(this.raycaster);
      this.interaction.panels = panels;
      hand.aim = aim;
      aims.push(aim);

      // Ray length + reticle.
      let length = 6;
      if (aim.panel) {
        length = aim.panel.distance;
        aim.panel.panel.setHover(aim.panel.button);
      } else {
        this.menu.setHover(this.menuAttachedTo === hand ? this.menu.hover : null);
        const plantCloser = aim.plant && (!aim.ground || aim.plant.distance < aim.ground.distance);
        if (plantCloser) length = aim.plant!.distance;
        else if (aim.ground) length = aim.ground.distance;
      }
      hand.ray.scale.z = Math.max(0.05, length);
      if (aim.ground && !aim.panel) {
        hand.reticle.visible = true;
        hand.reticle.position.copy(aim.ground.point).addScaledVector(aim.ground.normal, 0.01);
        hand.reticle.quaternion.setFromUnitVectors(UP, aim.ground.normal);
        const mat = hand.reticle.material as THREE.MeshBasicNodeMaterial;
        mat.color.set(aim.plant ? '#ffd27a' : aim.ground.onStructure ? '#9fd0ff' : '#ffffff');
      } else hand.reticle.visible = false;

      // Gamepad.
      const gp = hand.source.gamepad;
      if (!gp) continue;
      const sx = gp.axes[2] ?? 0, sy = gp.axes[3] ?? 0;
      const dead = 0.15;
      if (aim.plant && !aim.panel && Math.abs(sx) > dead) {
        // Thumbstick left/right on a plant: grow it backward/forward.
        this.actions.scrub(aim, Math.sign(sx) * (Math.abs(sx) - dead) / (1 - dead), dt);
      } else if (hand.source.handedness === 'right') {
        // Snap turn.
        if (!hand.turnLatched && Math.abs(sx) > 0.7) {
          hand.turnLatched = true;
          this.turn(-Math.sign(sx) * this.snapAngle);
        } else if (Math.abs(sx) < 0.3) hand.turnLatched = false;
      } else if (Math.hypot(sx, sy) > dead) {
        // Smooth move (left stick), relative to where the head looks.
        const fwd = this.camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
        const right = new THREE.Vector3().crossVectors(fwd, UP).normalize();
        this.dolly.position.addScaledVector(fwd, -sy * this.moveSpeed * dt).addScaledVector(right, sx * this.moveSpeed * dt);
      }
      const pressed = gp.buttons.map((b) => b.pressed);
      const edge = (i: number) => pressed[i] && !hand.prevButtons[i];
      if (edge(5) && aim.plant) this.actions.remove(aim); // B / Y
      if (edge(4) && hand.source.handedness === 'left') this.toggleMenu(); // X
      if (edge(4) && hand.source.handedness === 'right' && !this.menuAttachedTo) this.showMenuInFront(); // A, no left hand
      hand.prevButtons = pressed;
    }
    // Teleport preview while gripping.
    const gripping = this.hands.find((h) => h.source?.gamepad?.buttons[1]?.pressed && h.aim?.ground && !h.aim.ground.onStructure);
    this.teleportMarker.visible = !!gripping;
    if (gripping) this.teleportMarker.position.copy(gripping.aim!.ground!.point);
    this.actions.pointed(aims);
    this.menu.update();
  }

  private turn(angle: number) {
    const head = this.camera.getWorldPosition(new THREE.Vector3());
    this.dolly.position.sub(head).applyAxisAngle(UP, angle).add(head);
    this.dolly.rotation.y += angle;
  }
}
