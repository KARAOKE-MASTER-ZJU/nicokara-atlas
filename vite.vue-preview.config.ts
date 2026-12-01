import {fileURLToPath} from 'node:url'
import {defineConfig} from 'vite'
import type {Plugin} from 'vite'
import vue from '@vitejs/plugin-vue'
import {publicRuntimeConfigPath, runtimeConfig, vuePreviewDist} from './scripts/dev/vue-preview-config.ts'

const project = fileURLToPath(new URL('.', import.meta.url))
const isolatedRuntimeJson = JSON.stringify(runtimeConfig('isolated')) + '\n'
const runtimeConfigAsset: Plugin = {
  name: 'atlas-preview-runtime-config',
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url?.split('?', 1)[0] !== publicRuntimeConfigPath) return next()
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, {Allow: 'GET, HEAD'}).end()
        return
      }
      response.writeHead(200, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'})
      response.end(request.method === 'HEAD' ? undefined : isolatedRuntimeJson)
    })
  },
  generateBundle() {
    this.emitFile({type: 'asset', fileName: publicRuntimeConfigPath.slice(1), source: isolatedRuntimeJson})
  },
}

export default defineConfig({
  root: fileURLToPath(new URL('./preview/vue/', import.meta.url)),
  publicDir: fileURLToPath(new URL('./public/', import.meta.url)),
  base: '/',
  plugins: [vue(), runtimeConfigAsset],
  server: {host: '127.0.0.1', fs: {allow: [project]}},
  build: {outDir: fileURLToPath(new URL(vuePreviewDist, import.meta.url)), emptyOutDir: true},
})
