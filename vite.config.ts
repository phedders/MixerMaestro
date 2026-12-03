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

const xremote = {
  '/xremote/api': {
    target: 'http://127.0.0.1:8091',
  },
  '/xremote/ws': {
    target: 'ws://127.0.0.1:8091',
    ws: true,
  },
}

export default defineConfig({
  plugins: [react()],
  server: { proxy: { ...bridge, ...xremote } },
  preview: { proxy: { ...bridge, ...xremote } },
  build: {
    rollupOptions: {
      input: {
        main: resolve(process.cwd(), 'index.html'),
        xremote: resolve(process.cwd(), 'xremote.html'),
      },
    },
  },
})
