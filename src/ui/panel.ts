// A canvas-drawn UI panel shown in the headset (wrist menu), hit-tested by a controller ray via the hit UV.
import * as THREE from 'three/webgpu';

export interface PanelButton {
  x: number; y: number; w: number; h: number;
  label: string | (() => string);
  onPress?: () => void;
  active?: () => boolean;
  /** Plain text row (not pressable). */
  heading?: boolean;
  small?: boolean;
}

export class CanvasPanel {
  readonly mesh: THREE.Mesh;
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  buttons: PanelButton[] = [];
  hover: PanelButton | null = null;
  private dirty = true;

  constructor(width: number, height: number, worldWidth: number, private readonly title = '') {
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    const mat = new THREE.MeshBasicNodeMaterial({ map: this.texture, transparent: true, toneMapped: false, side: THREE.DoubleSide, depthTest: true });
    mat.fog = false;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(worldWidth, (worldWidth * height) / width), mat);
    this.mesh.renderOrder = 10;
    this.mesh.userData.panel = this;
  }

  invalidate() {
    this.dirty = true;
  }

  /** Button under a UV on the panel (uv from a raycast hit). */
  hit(uv: THREE.Vector2): PanelButton | null {
    const px = uv.x * this.canvas.width, py = (1 - uv.y) * this.canvas.height;
    return this.buttons.find((b) => !b.heading && px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) ?? null;
  }

  setHover(b: PanelButton | null) {
    if (b !== this.hover) {
      this.hover = b;
      this.dirty = true;
    }
  }

  press(b: PanelButton) {
    b.onPress?.();
    this.dirty = true;
  }

  /** Redraws when something changed. Call once per frame. */
  update() {
    if (!this.dirty) return;
    this.dirty = false;
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    roundRect(ctx, 0, 0, canvas.width, canvas.height, 28);
    ctx.fillStyle = 'rgba(16, 22, 18, 0.86)';
    ctx.fill();
    if (this.title) {
      ctx.fillStyle = '#e8f0e0';
      ctx.font = '600 34px system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.title, 28, 40);
    }
    for (const b of this.buttons) {
      const label = typeof b.label === 'function' ? b.label() : b.label;
      ctx.textBaseline = 'middle';
      if (b.heading) {
        ctx.fillStyle = '#9fb894';
        ctx.font = `600 ${b.small ? 22 : 24}px system-ui, sans-serif`;
        ctx.fillText(label, b.x + 4, b.y + b.h / 2);
        continue;
      }
      const active = b.active?.() ?? false;
      roundRect(ctx, b.x, b.y, b.w, b.h, 10);
      ctx.fillStyle = active ? '#5f9a46' : b === this.hover ? '#3a4a3a' : 'rgba(255,255,255,0.08)';
      ctx.fill();
      if (b === this.hover) {
        ctx.strokeStyle = '#cfe8b0';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.fillStyle = active ? '#ffffff' : '#dfe8d8';
      ctx.font = `${active ? 600 : 500} ${b.small ? 22 : 25}px system-ui, sans-serif`;
      const tw = ctx.measureText(label).width;
      ctx.fillText(label, b.x + Math.max(10, (b.w - tw) / 2), b.y + b.h / 2 + 1, b.w - 16);
    }
    this.texture.needsUpdate = true;
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** A small text tag that faces the camera (plant name + growth). */
export class Tag {
  readonly mesh: THREE.Mesh;
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private last = '';

  constructor(worldWidth = 0.5) {
    this.canvas.width = 640;
    this.canvas.height = 128;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicNodeMaterial({ map: this.texture, transparent: true, toneMapped: false, depthTest: false });
    mat.fog = false;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(worldWidth, worldWidth / 5), mat);
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
  }

  set(line1: string, line2: string) {
    const key = line1 + '|' + line2;
    if (key === this.last) return;
    this.last = key;
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    roundRect(ctx, 4, 4, canvas.width - 8, canvas.height - 8, 24);
    ctx.fillStyle = 'rgba(12,18,12,0.78)';
    ctx.fill();
    ctx.fillStyle = '#f2f7ec';
    ctx.font = '600 40px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(line1, 26, 44, canvas.width - 52);
    ctx.fillStyle = '#b8cfa8';
    ctx.font = '500 28px system-ui, sans-serif';
    ctx.fillText(line2, 26, 92, canvas.width - 52);
    this.texture.needsUpdate = true;
  }
}
