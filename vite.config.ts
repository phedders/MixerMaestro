import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { resolve } from 'node:path'

const bridge = {
  '/ws': {
    target: 'ws://127.0.0.1:8090',
    ws: true,
  },
  '/api': {
    target: 'http://127.0.0.1:8090',
  },
}

const proxyApp = {
  '/proxy/api': {
    target: 'http://127.0.0.1:8091',
  },
  '/proxy/ws': {
    target: 'ws://127.0.0.1:8091',
    ws: true,
  },
  '/main/api': {
    target: 'http://127.0.0.1:8091',
  },
}

export default defineConfig({
  plugins: [react()],
  server: { proxy: { ...bridge, ...proxyApp } },
  preview: { proxy: { ...bridge, ...proxyApp } },
  build: {
    rollupOptions: {
      input: {
        main: resolve(process.cwd(), 'main.html'),
        flows: resolve(process.cwd(), 'index.html'),
        mixer: resolve(process.cwd(), 'mixer.html'),
        proxy: resolve(process.cwd(), 'proxy.html'),
        surfaces: resolve(process.cwd(), 'surfaces.html'),
      },
    },
  },
})
