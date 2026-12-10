# vr-garden

A WebXR garden for testing how realistic a fully immersive three.js environment can get, and what
[tree.js](https://github.com/sygnaltech/tree.js) can do. Point at the lawn, pick a tree, shrub or climber, and watch
it grow. Point at a plant and push the thumbstick left or right to grow it backward or forward.

Built for a Quest 3 (immersive VR) and phones (touch, no headset).

## What's in the scene

- **Lawn**: a textured ground plane plus about 80,000–160,000 individual grass blades in clumps. They're curved and
  tapered, with a GPU wind shader driven by the same wind as the trees.
- **Brick wall**: 10 m long with piers and stone coping. The bricks, mortar and normal maps are generated in code,
  so there are no downloaded textures.
- **Timber trellis** on the wall: thin lattice that clematis and wisteria twine on.
- **Picket fence** down the right side, for roses and creepers.
- **Timber arch**: round 10 cm posts (supports for wisteria) with horizontal wires (for clematis).
- **Sky**: physical sky with clouds, a sun with shadows, sky-based image lighting and distance fog.
- **Backdrop**: a ring of instanced tree.js Forests beyond the lawn.

Every Species in tree.js can be planted: 29 trees, 2 shrubs and 6 climbers, in any of the 7 Styles.
Climbers planted at the wall, fence or arch grow over them. Planted at the foot of a tree (or by pulling the
trigger on a tree while a climber is selected), they ride that tree: they sway with it, grow with it, and are removed
with it.

## Controls

### Quest 3 / WebXR

| Input | Action |
| --- | --- |
| Trigger on lawn, wall or fence | Plant the selected species there (climbers root at the foot of the wall or fence) |
| Trigger on a plant | Pause or resume its growth. With a climber selected and a tree targeted, plant the climber on that tree |
| Thumbstick left/right while pointing at a plant | Grow it backward or forward |
| B / Y while pointing at a plant | Remove it |
| Grip (hold, aim, release) | Teleport |
| Left thumbstick (not on a plant) | Move |
| Right thumbstick left/right (not on a plant) | Snap turn 30° |
| X | Show or hide the wrist menu |
| Wrist menu (left hand, point with the right) | Species, Style, Season, Wind, grow time, real or garden size, sun height, shadows, backdrop, grass density, regrow all, clear all |

### Phone / desktop

Tap or click the lawn to plant. Tap a plant to select it, then use the Growth slider (or ← → / `[` `]` on a keyboard;
Delete removes it). Drag to orbit, pinch or scroll to zoom. On a keyboard, W A S D fly across the garden in the
direction you're facing, E and Q rise and sink, and Shift goes faster; the orbit centre travels with you. On a phone,
the **Panel** button shows or hides the controls.

## Running it

```bash
git clone --recurse-submodules https://github.com/auckland-ai-collective/vr-garden.git
```

```bash
cd vr-garden && npm install
```

```bash
npm run dev
```

The dev server listens on your LAN over HTTPS with a self-signed certificate, because WebXR only works in a secure
context. On the Quest, open `https://<your-computer's-LAN-IP>:5173` in the Quest Browser, accept the certificate
warning, and press **Enter VR**.

`npm run build` writes a static site to `dist/`. The included workflow (`.github/workflows/pages.yml`) builds and
deploys it to GitHub Pages on every push to `main` (enable Pages with "GitHub Actions" as the source in the repo
settings).

## URL options

| Option | Effect |
| --- | --- |
| `?webgpu` / `?webgl` | Force the backend. By default a VR-capable browser starts on WebGL2, because WebXR in three.js's WebGPURenderer needs the WebGL2 backend on the Quest; anything else uses WebGPU when available |
| `?multiview=1` | Try OVR_multiview2 rendering in VR (faster on Quest; experimental with node materials) |
| `?quality=high\|medium\|low` | Grass blade count and shadow map size (default: `high` on desktop, `medium` on Quest and phones) |
| `?demo=0` | Start with an empty garden |
| `?grown` | Start the demo plants fully grown |
| `?backdrop=0` | No backdrop forest |
| `?cam=x,y,z,tx,ty,tz` | Initial camera position and target (non-VR) |

## How tree.js is used

`vendor/tree.js` is a git submodule of `sygnaltech/tree.js`, consumed from source: `vite.config.ts` points
`@casmo/tree.js` at `vendor/tree.js/src`, the way the library's own examples do. The npm package is an older 0.x
release, without the plant, shrub and climber APIs used here. To update tree.js:

```bash
git submodule update --remote vendor/tree.js
```

Main touchpoints:

- `createPlantAsync` grows every plant (climbers route in tree.js's Re-route Worker, off the main thread).
- `plant.growth` and `plant.season` are animated every frame (GPU uniforms, so this is cheap).
- Climbers get their Host as invisible proxies of the structure meshes inside a rig at the rooting point, so they
  root where you point (see `src/plants/garden.ts`).
- `sceneWind` drives tree sway; the grass shader reads the same strength and direction.
- `createForest` draws the backdrop, with Detail Levels and Impostors when running on WebGPU.

## Layout

```
src/
  main.ts              renderer, scene, HTML panel, wrist menu, render loop
  interaction.ts       what a ray points at: menu, plant, or a spot to plant
  plants/garden.ts     plant catalog, planting, growth, picking, climber hosts
  xr/controls.ts       controllers, pointers, thumbstick growth, teleport, turning
  env/grass.ts         ground and grass blades (TSL wind shader)
  env/structures.ts    brick wall, trellis, fence, arch
  env/sky.ts           sky, sun, shadows, environment light, fog
  env/textures.ts      procedural brick, wood and lawn textures
  ui/panel.ts          canvas-drawn in-headset panel and floating plant tag
```

## License

MIT, see [LICENSE](LICENSE). [tree.js](https://github.com/sygnaltech/tree.js) (in `vendor/tree.js`), three.js and
three-mesh-bvh are also MIT and keep their own copyright notices.
