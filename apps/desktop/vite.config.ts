import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  root: 'src/renderer',
  // Vite's default envDir is `root` (src/renderer), so .env.production placed
  // at the app root — alongside package.json, where every other env file in
  // this repo lives — would be silently ignored. Point it here explicitly so
  // VITE_API_URL is picked up from apps/desktop/.env.production.
  envDir: path.resolve(__dirname),
  // Relative base so the packaged app loads its assets over file:// (Electron
  // loadFile). Absolute "/assets" paths resolve to the drive root under file://
  // and render a blank window.
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src/renderer/src'),
      '@glorycast/media-engine': path.resolve(__dirname, '../../packages/media-engine/src/index.ts'),
      '@glorycast/ai-core': path.resolve(__dirname, '../../packages/ai-core/src/index.ts'),
      '@glorycast/licensing': path.resolve(__dirname, '../../packages/licensing/src/index.ts'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  // This renderer only ever runs in the Chromium that Electron 29 ships,
  // which is 122. Vite's default target is the open web's baseline - years
  // older - so modern syntax that Electron supports perfectly well was being
  // refused at build time. pdf.js is the case that found it: its entry point
  // uses top-level await, available since Chrome 89.
  //
  // Both targets are set. `build` governs our own code; `optimizeDeps`
  // governs the dependency pre-bundle in development, and they are separate
  // settings - setting only one leaves the dev server failing on a build
  // that works, or the reverse.
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    target: 'chrome122',
  },
  optimizeDeps: {
    esbuildOptions: { target: 'chrome122' },
  },
  define: {
    // Stub window.glorycast in browser dev mode
    'process.env.ELECTRON': JSON.stringify(false),
  },
})
