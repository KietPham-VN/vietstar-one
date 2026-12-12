import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/vietstar.system.v1.SystemService': process.env.VIETSTAR_GRPC_PROXY_TARGET ?? 'http://127.0.0.1:50051',
      '/api': process.env.VIETSTAR_HTTP_PROXY_TARGET ?? 'http://127.0.0.1:8000',
    },
  },
})
