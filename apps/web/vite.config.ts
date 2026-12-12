import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const grpcTarget = process.env.VIETSTAR_GRPC_PROXY_TARGET ?? 'http://127.0.0.1:50051'
const httpTarget = process.env.VIETSTAR_HTTP_PROXY_TARGET ?? 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/vietstar.system.v1.SystemService': grpcTarget,
      // Every identity service (AuthService, UserService, RoleService, ...).
      '/vietstar.identity.v1.': grpcTarget,
      // Every catalog service (PublicCatalogService, ProductService, ...).
      '/vietstar.catalog.v1.': grpcTarget,
      '/api': httpTarget,
      // Product photographs, served by the HTTP listener.
      '/media': httpTarget,
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
  },
})
