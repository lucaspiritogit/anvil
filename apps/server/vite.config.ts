import { cp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

// The server runs under plain Node (or Electron with ELECTRON_RUN_AS_NODE) and
// must never pull in Electron APIs.
const forbidElectron: Plugin = {
  name: 'forbid-electron',
  enforce: 'pre',
  resolveId(id) {
    if (id === 'electron' || id.startsWith('electron/')) {
      throw new Error('The server cannot import Electron')
    }
    return null
  }
}

// Drizzle reads migration SQL from disk next to the bundle at runtime.
const copyRuntimeAssets: Plugin = {
  name: 'copy-runtime-assets',
  async closeBundle() {
    await cp(
      resolve(import.meta.dirname, 'src/ofs'),
      resolve(import.meta.dirname, '../../out/server/ofs'),
      { recursive: true }
    )
    await cp(
      resolve(import.meta.dirname, 'src/db/migrations'),
      resolve(import.meta.dirname, '../../out/server/db/migrations'),
      { recursive: true }
    )
    await cp(
      resolve(import.meta.dirname, '../../out/renderer'),
      resolve(import.meta.dirname, '../../out/server/public'),
      { recursive: true }
    )
  }
}

export default defineConfig({
  plugins: [forbidElectron, copyRuntimeAssets],
  publicDir: false,
  ssr: {
    noExternal: ['@anvil/app-data', '@anvil/protocol']
  },
  build: {
    ssr: resolve(import.meta.dirname, 'src/index.ts'),
    outDir: resolve(import.meta.dirname, '../../out/server'),
    emptyOutDir: true,
    target: 'node22',
    sourcemap: true,
    rollupOptions: {
      output: { format: 'cjs', entryFileNames: 'index.js' }
    }
  }
})
