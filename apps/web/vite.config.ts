import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const grpcTarget = process.env.VIETSTAR_GRPC_PROXY_TARGET ?? 'http://127.0.0.1:50051'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/vietstar.system.v1.SystemService': grpcTarget,
      // Every identity service (AuthService, UserService, RoleService, ...).
      '/vietstar.identity.v1.': grpcTarget,
      '/api': process.env.VIETSTAR_HTTP_PROXY_TARGET ?? 'http://127.0.0.1:8000',
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
  },
})
