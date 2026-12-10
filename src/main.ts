import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { VRButton } from 'three/addons/webxr/VRButton.js';
import { createForest, sceneWind, STYLE_NAMES, styleLabel, type Forest, type StyleName } from '@casmo/tree.js';
import { loadSpecies } from '@casmo/tree.js/species';
import { createLawn } from './env/grass';
import { createSky } from './env/sky';
import { createStructures } from './env/structures';
import { Interaction, type Aim } from './interaction';
import { CATALOG, Garden, type CatalogEntry, type GardenPlant } from './plants/garden';
import { CanvasPanel, Tag, type PanelButton } from './ui/panel';
import { XRControls } from './xr/controls';
import './style.css';

const params = new URLSearchParams(location.search);
const status = document.getElementById('status')!;
const setStatus = (text: string) => (status.textContent = text);

async function main() {
  // ---------- Renderer ----------
  // WebXR on the Quest runs on WebGPURenderer's WebGL2 backend (no WebGPU XR binding there), so when the device
  // can do immersive VR we start on WebGL2 from the beginning. ?webgpu forces WebGPU, ?webgl forces WebGL2.
  const xr = navigator.xr;
  const vrSupported = xr ? await xr.isSessionSupported('immersive-vr').catch(() => false) : false;
  const forceWebGL = params.has('webgl') || (vrSupported && !params.has('webgpu'));
  const mobile = /Android|iPhone|iPad|Mobile|OculusBrowser|Quest/i.test(navigator.userAgent);
  const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL, multiview: params.get('multiview') === '1' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, mobile ? 1.5 : 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.xr.enabled = true;
  document.getElementById('app')!.appendChild(renderer.domElement);
  await renderer.init();
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  const scene = new THREE.Scene();
  const dolly = new THREE.Group();
  dolly.name = 'dolly';
  scene.add(dolly);
  const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.05, 2000);
  camera.position.set(0, 1.7, 5.5);
  dolly.add(camera);

  // ---------- Environment ----------
  setStatus('Building garden…');
  const quality = params.get('quality') ?? (vrSupported || mobile ? 'medium' : 'high');
  const sky = createSky(renderer, scene, quality === 'high' ? 4096 : 2048);
  let sunElevation = 38, sunAzimuth = 200;
  sky.setSun(sunElevation, sunAzimuth);

  const structures = createStructures();
  scene.add(structures.group);
  const lawn = createLawn({
    blades: quality === 'high' ? 160_000 : quality === 'medium' ? 80_000 : 40_000,
    radius: 13,
    center: [0, -1],
    exclude: structures.footprints,
  });
  scene.add(lawn.group);

  const garden = new Garden(structures.hostMeshes);
  scene.add(garden.group, garden.pickGroup);

  let windStrength = 0.3;
  const setWind = (s: number) => {
    windStrength = THREE.MathUtils.clamp(s, 0, 1);
    sceneWind.set({ direction: [1, 0, -0.3], strength: windStrength });
    lawn.windStrength.value = windStrength;
  };
  setWind(windStrength);

  // A ring of trees beyond the lawn, instanced as tree.js Forests (Detail Levels only on WebGPU).
  let backdrop: Forest[] = [];
  let backdropOn = params.get('backdrop') !== '0';
  async function buildBackdrop() {
    for (const f of backdrop) { f.removeFromParent(); f.dispose(); }
    backdrop = [];
    if (!backdropOn) return;
    const style = await garden.style();
    const kinds = [['beech', 22, 26], ['spruce', 18, 30], ['oak', 12, 34]] as const;
    let seed = 1;
    for (const [id, count, ring] of kinds) {
      const species = await loadSpecies(id);
      const placements = Array.from({ length: count }, (_, i) => {
        const a = (i / count) * Math.PI * 2 + seed * 0.7 + Math.random() * 0.2;
        const r = ring + (Math.random() - 0.5) * 10;
        return { position: [Math.cos(a) * r, 0, Math.sin(a) * r - 1] as [number, number, number], rotation: Math.random() * 6.28, scale: 0.85 + Math.random() * 0.3 };
      });
      const forest = createForest(style.apply(species as never), placements, { variants: 3, seed: seed++, season: garden.settings.season, lod: backend === 'WebGPU' });
      forest.traverse((o) => { o.castShadow = false; });
      scene.add(forest);
      backdrop.push(forest);
    }
  }

  // ---------- Picking state ----------
  let selected: CatalogEntry = CATALOG.find((c) => c.id === 'oak') ?? CATALOG[0]!;
  const tag = new Tag(0.55);
  scene.add(tag.mesh);
  const toast = (text: string) => {
    setStatus(text);
    clearTimeout((toast as { t?: number }).t);
    (toast as { t?: number }).t = window.setTimeout(() => setStatus(''), 3500);
  };
  garden.addEventListener('error', (e) => toast(`Failed: ${(e as CustomEvent).detail}`));

  const seasonName = (s: number) => ['Spring', 'Early summer', 'Summer', 'Late summer', 'Autumn', 'Late autumn', 'Winter', 'Late winter'][Math.floor((((s % 1) + 1) % 1) * 8)]!;

  // ---------- Shared actions (pointer, touch and controllers) ----------
  const actions = {
    plant(at: THREE.Vector3) {
      void garden.plantAt(selected, at).then((e) => e && toast(`${e.species.label} planted`));
    },
    primary(aim: Aim) {
      if (aim.panel) {
        if (aim.panel.button) aim.panel.panel.press(aim.panel.button);
        return;
      }
      const plantCloser = aim.plant && (!aim.ground || aim.plant.distance < aim.ground.distance);
      if (plantCloser) {
        const e = aim.plant!.entry;
        if (selected.habit === 'climber' && e.species.habit === 'tree') {
          // Plant the climber at the tree's foot, on the side facing the pointer: it rides the tree.
          const toward = aim.plant!.point.clone().sub(e.root).setY(0);
          const at = e.root.clone().addScaledVector(toward.lengthSq() > 1e-6 ? toward.normalize() : new THREE.Vector3(0, 0, 1), 0.45);
          actions.plant(at);
        } else {
          e.growing = !e.growing && e.plant.growth < 1;
          toast(`${e.species.label}: ${e.growing ? 'growing' : 'paused'}`);
        }
        return;
      }
      if (aim.ground) actions.plant(aim.ground.root);
    },
    scrub(aim: Aim, perSecond: number, dt: number) {
      if (aim.plant) garden.scrub(aim.plant.entry, perSecond * dt * 0.35);
    },
    remove(aim: Aim) {
      if (aim.plant) {
        toast(`${aim.plant.entry.species.label} removed`);
        garden.remove(aim.plant.entry);
      }
    },
    pointed(aims: (Aim | null)[]) {
      const a = aims.find((x) => x?.plant && !x.panel) ?? null;
      showTag(a?.plant?.entry ?? null, a?.plant?.point ?? null);
    },
  };

  const headPos = new THREE.Vector3();
  function showTag(entry: GardenPlant | null, at: THREE.Vector3 | null) {
    if (!entry || !at) {
      tag.mesh.visible = false;
      return;
    }
    tag.mesh.visible = true;
    const pct = Math.round(entry.plant.effectiveGrowth * 100);
    tag.set(`${entry.species.label}  ${pct}%`, entry.growing ? 'growing  ·  stick left/right to scrub' : 'paused  ·  stick left/right to scrub');
    camera.getWorldPosition(headPos);
    tag.mesh.position.copy(at).lerp(headPos, 0.25).add(new THREE.Vector3(0, 0.25, 0));
    tag.mesh.lookAt(headPos);
  }

  // ---------- Headset menu (wrist panel) ----------
  const menu = new CanvasPanel(1024, 1370, 0.34, 'Garden');
  buildMenu(menu);
  function buildMenu(panel: CanvasPanel) {
    const b: PanelButton[] = [];
    const cols = 4, pad = 24, gap = 8;
    const bw = (1024 - pad * 2 - gap * (cols - 1)) / cols, bh = 46;
    let y = 78;
    for (const habit of ['tree', 'shrub', 'climber'] as const) {
      b.push({ x: pad, y, w: 600, h: 30, label: habit === 'tree' ? 'Trees' : habit === 'shrub' ? 'Shrubs' : 'Climbers (plant at a wall, fence, arch or tree)', heading: true, small: true });
      y += 34;
      const list = CATALOG.filter((c) => c.habit === habit);
      list.forEach((c, i) => {
        const col = i % cols, row = Math.floor(i / cols);
        b.push({ x: pad + col * (bw + gap), y: y + row * (bh + gap), w: bw, h: bh, label: c.label, small: true, active: () => selected === c, onPress: () => { selected = c; syncHtml(); } });
      });
      y += Math.ceil(list.length / cols) * (bh + gap) + 8;
    }
    y += 6;
    const row = (label: string, controls: { label: string | (() => string); onPress?: () => void; active?: () => boolean }[]) => {
      b.push({ x: pad, y, w: 230, h: 52, label, heading: true });
      const w = (1024 - pad * 2 - 240 - gap * (controls.length - 1)) / controls.length;
      controls.forEach((c, i) => b.push({ x: pad + 240 + i * (w + gap), y, w, h: 52, ...c }));
      y += 60;
    };
    const cycleStyle = (d: number) => {
      const i = STYLE_NAMES.indexOf(garden.settings.style);
      garden.settings.style = STYLE_NAMES[(i + d + STYLE_NAMES.length) % STYLE_NAMES.length]!;
      syncHtml();
    };
    row('Style', [{ label: '<', onPress: () => cycleStyle(-1) }, { label: () => styleLabel(garden.settings.style) }, { label: '>', onPress: () => cycleStyle(1) }]);
    row('Season', [{ label: '-', onPress: () => setSeason(garden.settings.season - 0.0625) }, { label: () => seasonName(garden.settings.season) }, { label: '+', onPress: () => setSeason(garden.settings.season + 0.0625) }]);
    row('Wind', [{ label: '-', onPress: () => setWind(windStrength - 0.1) }, { label: () => `${Math.round(windStrength * 100)}%` }, { label: '+', onPress: () => setWind(windStrength + 0.1) }]);
    row('Grow time', [{ label: '-', onPress: () => setGrowSeconds(garden.settings.growSeconds - 10) }, { label: () => `${garden.settings.growSeconds} s` }, { label: '+', onPress: () => setGrowSeconds(garden.settings.growSeconds + 10) }]);
    row('Tree size', [
      { label: 'Real', active: () => garden.settings.scale === 'real', onPress: () => { garden.settings.scale = 'real'; syncHtml(); } },
      { label: 'Garden', active: () => garden.settings.scale === 'garden', onPress: () => { garden.settings.scale = 'garden'; syncHtml(); } },
    ]);
    row('Sun', [{ label: 'Lower', onPress: () => setSunElevation(sunElevation - 8) }, { label: () => `${Math.round(sunElevation)}°` }, { label: 'Higher', onPress: () => setSunElevation(sunElevation + 8) }]);
    row('Show', [
      { label: 'Shadows', active: () => sky.sun.castShadow, onPress: () => { sky.setShadows(!sky.sun.castShadow); syncHtml(); } },
      { label: 'Backdrop', active: () => backdropOn, onPress: () => { backdropOn = !backdropOn; void buildBackdrop(); syncHtml(); } },
      { label: () => `Grass ${Math.round(grassFraction * 100)}%`, onPress: () => setGrass(grassFraction <= 0.25 ? 1 : grassFraction - 0.25) },
    ]);
    row('Garden', [{ label: 'Regrow all', onPress: () => garden.regrowAll() }, { label: 'Clear all', onPress: () => garden.clear() }]);
    b.push({ x: pad, y: y + 4, w: 980, h: 30, heading: true, small: true, label: 'Trigger: plant / pause  ·  Stick L/R on a plant: grow  ·  B/Y: remove  ·  Grip: teleport  ·  X: menu' });
    panel.buttons = b;
    panel.invalidate();
  }

  let grassFraction = 1;
  function setGrass(f: number) {
    grassFraction = f;
    lawn.setBladeCount(f);
    syncHtml();
  }
  function setSeason(s: number) {
    garden.setSeason(((s % 1) + 1) % 1);
    for (const f of backdrop) f.season = garden.settings.season;
    syncHtml();
  }
  function setGrowSeconds(s: number) {
    garden.settings.growSeconds = THREE.MathUtils.clamp(s, 5, 300);
    syncHtml();
  }
  function setSunElevation(e: number) {
    sunElevation = THREE.MathUtils.clamp(e, 2, 85);
    sky.setSun(sunElevation, sunAzimuth);
    syncHtml();
  }

  const interaction = new Interaction(garden, lawn.ground, structures.hostMeshes, [menu]);
  const xrControls = new XRControls(renderer, dolly, camera, interaction, menu, actions, scene);
  menu.mesh.visible = true;

  // ---------- Desktop / phone: orbit + tap ----------
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.target.set(0, 1.2, -1.5);
  orbit.maxPolarAngle = Math.PI * 0.495;
  orbit.minDistance = 0.5;
  orbit.maxDistance = 60;
  orbit.enableDamping = true;
  orbit.update();
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down: { x: number; y: number; t: number } | null = null;
  let hoverAim: Aim | null = null;
  let htmlSelected: GardenPlant | null = null;
  const aimAt = (e: PointerEvent): Aim => {
    ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    return interaction.aim(ray);
  };
  renderer.domElement.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY, t: performance.now() }));
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') hoverAim = aimAt(e);
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || renderer.xr.isPresenting) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    const quick = performance.now() - down.t < 450;
    down = null;
    if (moved > 8 || !quick) return;
    const aim = aimAt(e);
    const plantCloser = aim.plant && (!aim.ground || aim.plant.distance < aim.ground.distance);
    if (plantCloser && !(selected.habit === 'climber' && aim.plant!.entry.species.habit === 'tree')) {
      htmlSelected = aim.plant!.entry; // tap a plant: select it for the Growth slider
      syncHtml();
      return;
    }
    actions.primary(aim);
  });
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    const target = htmlSelected ?? hoverAim?.plant?.entry;
    if (!target) return;
    if (e.key === 'ArrowRight' || e.key === ']') garden.scrub(target, 0.05);
    if (e.key === 'ArrowLeft' || e.key === '[') garden.scrub(target, -0.05);
    if (e.key === 'Delete' || e.key === 'Backspace') { garden.remove(target); htmlSelected = null; }
    syncHtml();
  });

  // ---------- Desktop: keyboard fly ----------
  // W/A/S/D move across the ground relative to where the camera faces, E/Q rise and sink, Shift is faster.
  // Camera and orbit target move together, so mouse orbiting keeps working around wherever you've flown to.
  // e.code is the physical key, so the layout is the same on AZERTY/Dvorak keyboards.
  const FLY_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight']);
  const held = new Set<string>();
  // Letters belong to a focused text field or dropdown (type-ahead); sliders and checkboxes ignore them, and they
  // keep focus after a click, so they must not swallow the fly keys.
  const typing = () => {
    const el = document.activeElement;
    if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return true;
    return el instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button'].includes(el.type);
  };
  window.addEventListener('keydown', (e) => {
    if (!FLY_KEYS.has(e.code) || e.ctrlKey || e.metaKey || e.altKey || typing()) return;
    held.add(e.code);
  });
  window.addEventListener('keyup', (e) => held.delete(e.code));
  window.addEventListener('blur', () => held.clear()); // a key released while the tab is unfocused never sends keyup
  const flyForward = new THREE.Vector3();
  const flyRight = new THREE.Vector3();
  const flyMove = new THREE.Vector3();
  const FLY_SPEED = 4; // m/s
  const FLY_MIN_HEIGHT = 0.3; // keeps the camera above the lawn
  function fly(dt: number) {
    if (held.size === 0) return;
    camera.getWorldDirection(flyForward).setY(0);
    if (flyForward.lengthSq() < 1e-6) return; // looking straight down: no horizontal heading
    flyForward.normalize();
    flyRight.crossVectors(flyForward, camera.up).normalize();
    const axis = (pos: string, neg: string) => (held.has(pos) ? 1 : 0) - (held.has(neg) ? 1 : 0);
    flyMove
      .copy(flyForward).multiplyScalar(axis('KeyW', 'KeyS'))
      .addScaledVector(flyRight, axis('KeyD', 'KeyA'))
      .setY(axis('KeyE', 'KeyQ'));
    if (flyMove.lengthSq() === 0) return;
    const fast = held.has('ShiftLeft') || held.has('ShiftRight') ? 3 : 1;
    flyMove.normalize().multiplyScalar(FLY_SPEED * fast * dt);
    flyMove.y = Math.max(flyMove.y, FLY_MIN_HEIGHT - camera.position.y);
    camera.position.add(flyMove);
    orbit.target.add(flyMove);
  }

  // ---------- HTML panel (non-XR) ----------
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const speciesSel = $<HTMLSelectElement>('species');
  for (const habit of ['tree', 'shrub', 'climber'] as const) {
    const og = document.createElement('optgroup');
    og.label = habit === 'tree' ? 'Trees' : habit === 'shrub' ? 'Shrubs' : 'Climbers';
    for (const c of CATALOG.filter((x) => x.habit === habit)) og.append(new Option(c.label, c.id));
    speciesSel.append(og);
  }
  speciesSel.onchange = () => { selected = CATALOG.find((c) => c.id === speciesSel.value)!; menu.invalidate(); };
  const styleSel = $<HTMLSelectElement>('style');
  for (const s of STYLE_NAMES) styleSel.append(new Option(styleLabel(s), s));
  styleSel.onchange = () => { garden.settings.style = styleSel.value as StyleName; menu.invalidate(); };
  const growth = $<HTMLInputElement>('growth');
  growth.oninput = () => htmlSelected && garden.setGrowth(htmlSelected, +growth.value);
  $<HTMLInputElement>('season').oninput = (e) => setSeason(+(e.target as HTMLInputElement).value);
  $<HTMLInputElement>('wind').oninput = (e) => { setWind(+(e.target as HTMLInputElement).value); menu.invalidate(); };
  $<HTMLInputElement>('grow-seconds').oninput = (e) => setGrowSeconds(+(e.target as HTMLInputElement).value);
  $<HTMLInputElement>('sun').oninput = (e) => setSunElevation(+(e.target as HTMLInputElement).value);
  $<HTMLSelectElement>('scale').onchange = (e) => { garden.settings.scale = (e.target as HTMLSelectElement).value as 'real' | 'garden'; menu.invalidate(); };
  $<HTMLInputElement>('shadows').onchange = (e) => { sky.setShadows((e.target as HTMLInputElement).checked); menu.invalidate(); };
  $<HTMLInputElement>('backdrop').onchange = (e) => { backdropOn = (e.target as HTMLInputElement).checked; void buildBackdrop(); menu.invalidate(); };
  $<HTMLButtonElement>('remove').onclick = () => { if (htmlSelected) garden.remove(htmlSelected); htmlSelected = null; syncHtml(); };
  $<HTMLButtonElement>('regrow').onclick = () => garden.regrowAll();
  $<HTMLButtonElement>('clear').onclick = () => { garden.clear(); htmlSelected = null; syncHtml(); };
  $<HTMLButtonElement>('toggle-panel').onclick = () => document.body.classList.toggle('panel-hidden');
  garden.addEventListener('change', () => {
    if (htmlSelected && !garden.plants.includes(htmlSelected)) htmlSelected = null;
    syncHtml();
  });

  function syncHtml() {
    speciesSel.value = selected.id;
    styleSel.value = garden.settings.style;
    $<HTMLInputElement>('season').value = String(garden.settings.season);
    $('season-label').textContent = seasonName(garden.settings.season);
    $<HTMLInputElement>('wind').value = String(windStrength);
    $<HTMLInputElement>('grow-seconds').value = String(garden.settings.growSeconds);
    $('grow-seconds-label').textContent = `${garden.settings.growSeconds} s`;
    $<HTMLInputElement>('sun').value = String(sunElevation);
    $<HTMLSelectElement>('scale').value = garden.settings.scale;
    $<HTMLInputElement>('shadows').checked = sky.sun.castShadow;
    $<HTMLInputElement>('backdrop').checked = backdropOn;
    $('selected').textContent = htmlSelected ? htmlSelected.species.label : 'Tap a plant to select it';
    growth.disabled = !htmlSelected;
    $<HTMLButtonElement>('remove').disabled = !htmlSelected;
    $('pending').textContent = garden.pending ? `Growing ${garden.pending}…` : `${garden.plants.length} plants`;
    menu.invalidate();
  }
  syncHtml();
  $('backend').textContent = `${backend}${vrSupported ? ' · VR ready' : ''} · ${quality}`;

  // ---------- XR ----------
  if (vrSupported) {
    const button = VRButton.createButton(renderer as never, { optionalFeatures: ['hand-tracking', 'local-floor', 'bounded-floor', 'layers'] });
    document.body.appendChild(button);
  }
  const savedCam = { pos: new THREE.Vector3(), target: new THREE.Vector3() };
  renderer.xr.addEventListener('sessionstart', () => {
    savedCam.pos.copy(camera.position);
    savedCam.target.copy(orbit.target);
    orbit.enabled = false;
    held.clear(); // keyboard fly is desktop-only; don't carry a held key through the session and drift on exit
    camera.position.set(0, 0, 0);
    camera.rotation.set(0, 0, 0);
    dolly.position.set(0, 0, 4);
    dolly.rotation.set(0, 0, 0);
    renderer.xr.setFoveation(0.6);
    menu.mesh.visible = true;
    document.body.classList.add('in-xr');
  });
  renderer.xr.addEventListener('sessionend', () => {
    dolly.position.set(0, 0, 0);
    dolly.rotation.set(0, 0, 0);
    camera.position.copy(savedCam.pos);
    orbit.target.copy(savedCam.target);
    orbit.enabled = true;
    orbit.update();
    document.body.classList.remove('in-xr');
  });

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  // ---------- Start ----------
  void buildBackdrop();
  // A few plants so the scene isn't empty: ivy on the wall, roses at the fence, a birch, a hydrangea.
  if (params.get('demo') !== '0') {
    const seedPlant = (id: string, x: number, z: number) => {
      const c = CATALOG.find((e) => e.id === id);
      if (c) void garden.plantAt(c, new THREE.Vector3(x, 0, z)).then((e) => { if (e) e.plant.growth = params.has('grown') ? 1 : 0.02; });
    };
    seedPlant('boston-ivy', -1.5, -5.6);
    seedPlant('clematis-montana', 1.25, -5.6);
    seedPlant('climbing-rose', 5.2, -2);
    seedPlant('birch', -4.5, 1.5);
    seedPlant('hydrangea', 3, 0.5);
  }
  setStatus('');
  // Debug hooks: ?cam=x,y,z,tx,ty,tz sets the orbit view; window.__garden for the console.
  const cam = params.get('cam')?.split(',').map(Number);
  if (cam?.length === 6) {
    camera.position.set(cam[0]!, cam[1]!, cam[2]!);
    orbit.target.set(cam[3]!, cam[4]!, cam[5]!);
    orbit.update();
  }
  Object.assign(window, { __garden: garden, __scene: scene, __renderer: renderer, __menu: menu });

  const timer = new THREE.Timer();
  timer.connect(document);
  renderer.setAnimationLoop(() => {
    timer.update();
    const dt = Math.min(0.1, timer.getDelta());
    garden.update(dt);
    if (renderer.xr.isPresenting) {
      xrControls.update(dt);
    } else {
      fly(dt);
      orbit.update();
      const tagged = hoverAim?.plant?.entry ?? htmlSelected;
      showTag(tagged ?? null, hoverAim?.plant?.point ?? (htmlSelected ? htmlSelected.root.clone().setY(1.5) : null));
      if (htmlSelected && document.activeElement !== growth) growth.value = String(htmlSelected.plant.growth);
      menu.mesh.visible = false;
    }
    if (renderer.xr.isPresenting && !menu.mesh.parent) xrControls.showMenuInFront();
    menu.update();
    renderer.render(scene, camera);
  });
}

main().catch((error) => {
  console.error(error);
  setStatus(`Error: ${(error as Error).message}`);
});
