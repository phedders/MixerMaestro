import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const bridge = {
  '/ws': {
    target: 'ws://127.0.0.1:8090',
    ws: true,
  },
  '/api': {
    target: 'http://127.0.0.1:8090',
  },
}

export default defineConfig({
  plugins: [react()],
  server: { proxy: bridge },
  preview: { proxy: bridge },
})
