import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { BUILD_COMMIT, loadDaemonPort } from '../daemon/src/config'

const daemonTarget = `http://127.0.0.1:${loadDaemonPort()}`
const application = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {version: string}

// Ship the same complete third-party notices with every browser distribution.
function thirdPartyNotices(): Plugin {
  return {
    name: 'canvyard-third-party-notices',
    buildStart() {
      execFileSync(process.execPath, [fileURLToPath(new URL('../../scripts/generate-third-party-notices.mjs', import.meta.url))], { stdio: 'pipe' })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_NOTICES.md', source: readFileSync(new URL('../../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8') })
      this.emitFile({ type: 'asset', fileName: 'LICENSE', source: readFileSync(new URL('../../LICENSE', import.meta.url), 'utf8') })
    },
  }
}

export default defineConfig({
  define: {__CANVYARD_VERSION__: JSON.stringify(application.version), __CANVYARD_COMMIT__: JSON.stringify(BUILD_COMMIT)},
  plugins: [react(), thirdPartyNotices()],
  build: {
    cssMinify: 'esbuild',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('/node_modules/')) return
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react'
          if (/\/node_modules\/@xyflow\//.test(id)) return 'canvas'
          return 'vendor'
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: daemonTarget, changeOrigin: false },
      '/ws': { target: daemonTarget, ws: true, changeOrigin: false },
    },
  },
  preview: { host: '127.0.0.1', proxy: { '/api': { target: daemonTarget }, '/ws': { target: daemonTarget, ws: true } } },
})
