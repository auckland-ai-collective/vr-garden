import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// tree.js is consumed straight from its sources (vendor/tree.js is a git submodule of sygnaltech/tree.js),
// the same way the library's own examples and editor do: the package name resolves to src/.
const TREE = resolve(import.meta.dirname, 'vendor/tree.js');

export default defineConfig(({ command }) => ({
  base: './',
  // The tree.js textures (bark, leaf cards) are served from the submodule's assets/ folder.
  publicDir: resolve(TREE, 'assets'),
  // WebXR needs a secure context: `npm run dev` serves https on the LAN so a Quest or phone can open it.
  plugins: [basicSsl()],
  define: {
    // src/textures in tree.js finds its textures relative to its own module URL.
    __TREE_TEXTURES_DIR__: JSON.stringify(command === 'build' ? '../textures/' : '../../assets/textures/'),
  },
  resolve: {
    alias: [
      { find: /^@casmo\/tree\.js\/([\w/-]+)$/, replacement: resolve(TREE, 'src/$1/index.ts') },
      { find: /^@casmo\/tree\.js$/, replacement: resolve(TREE, 'src/index.ts') },
    ],
    dedupe: ['three', 'three-mesh-bvh'],
  },
  // Keeps tree.js's Re-route Worker next to its module (see the tree.js guide, "Re-routing on Host changes").
  optimizeDeps: { exclude: ['@casmo/tree.js'] },
  worker: { format: 'es' },
  server: { host: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 2500 },
}));
