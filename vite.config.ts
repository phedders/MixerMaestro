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
  '/proxy': {
    target: 'http://127.0.0.1:8091',
    ws: true,
  },
}

export default defineConfig({
  plugins: [react()],
  server: { proxy: { ...bridge, ...proxyApp } },
  preview: { proxy: { ...bridge, ...proxyApp } },
  build: {
    rollupOptions: {
      input: {
        flows: resolve(process.cwd(), 'index.html'),
        mixer: resolve(process.cwd(), 'mixer.html'),
      },
    },
  },
})
