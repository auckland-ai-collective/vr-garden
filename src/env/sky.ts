// Physical sky, sun with soft shadows, sky-lit environment (IBL) and aerial-perspective fog.
import * as THREE from 'three/webgpu';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';

export interface Sky {
  sky: SkyMesh;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** Sun elevation and azimuth in degrees; rebuilds the environment map. */
  setSun(elevation: number, azimuth: number): void;
  setShadows(on: boolean): void;
}

export function createSky(renderer: THREE.WebGPURenderer, scene: THREE.Scene, shadowMapSize: number): Sky {
  const sky = new SkyMesh();
  sky.scale.setScalar(4500);
  sky.turbidity.value = 4;
  sky.rayleigh.value = 1.4;
  sky.mieCoefficient.value = 0.004;
  sky.mieDirectionalG.value = 0.82;
  scene.add(sky);

  const sun = new THREE.DirectionalLight('#fff3e0', 3.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  const cam = sun.shadow.camera;
  cam.left = -14; cam.right = 14; cam.top = 14; cam.bottom = -14; cam.near = 1; cam.far = 60;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);
  sun.target.position.set(0, 0, -1);

  const hemi = new THREE.HemisphereLight('#cfe3ff', '#4a5a2a', 0.2);
  scene.add(hemi);

  scene.fog = new THREE.Fog('#b9c9d6', 70, 420);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = new SkyMesh();
  envSky.scale.setScalar(1000);
  envScene.add(envSky);
  let envRT: THREE.RenderTarget | null = null;

  const sunDir = new THREE.Vector3();
  function setSun(elevation: number, azimuth: number) {
    const phi = THREE.MathUtils.degToRad(90 - elevation);
    const theta = THREE.MathUtils.degToRad(azimuth);
    sunDir.setFromSphericalCoords(1, phi, theta);
    sky.sunPosition.value.copy(sunDir);
    for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG'] as const) envSky[k].value = sky[k].value;
    envSky.sunPosition.value.copy(sunDir);
    sun.position.copy(sunDir).multiplyScalar(30).add(sun.target.position);
    // Warmer, dimmer light near the horizon.
    const low = THREE.MathUtils.smoothstep(elevation, 2, 30);
    sun.color.setRGB(1, 0.78 + 0.18 * low, 0.6 + 0.3 * low);
    sun.intensity = 0.6 + 2.8 * low;
    try {
      envRT?.dispose();
      envRT = pmrem.fromScene(envScene, 0, 0.1, 1000);
      scene.environment = envRT.texture;
      scene.environmentIntensity = 0.4;
    } catch (error) {
      console.warn('Environment map failed; hemisphere light only.', error);
    }
    // Fog colour follows the horizon tint a little.
    (scene.fog as THREE.Fog).color.setRGB(0.62 + 0.1 * (1 - low), 0.72 - 0.05 * (1 - low), 0.8 - 0.15 * (1 - low));
  }

  return {
    sky,
    sun,
    hemi,
    setSun,
    setShadows(on) {
      sun.castShadow = on;
    },
  };
}
