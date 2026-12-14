import { defineConfig } from 'vitest/config'

// Merged into the configuration of the Angular unit-test builder (angular.json `runnerConfig`).
export default defineConfig({
  test: {
    server: {
      deps: {
        // Keycloakify ships ES modules with directory imports, which Node's resolver rejects; let Vite resolve them.
        inline: [/keycloakify/],
      },
    },
  },
})
