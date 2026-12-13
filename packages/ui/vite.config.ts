import { defineConfig } from 'vite-plus'

// Oxlint through `vp lint`, formerly .oxlintrc.json. Formatting comes from the
// workspace root vite.config.ts; type checks stay with `tsc --noEmit`.
export default defineConfig({
  lint: {
    plugins: ['react', 'typescript', 'oxc'],
    jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
    rules: {
      'react/rules-of-hooks': 'error',
      'vite-plus/prefer-vite-plus-imports': 'error',
    },
    options: { typeAware: false, typeCheck: false },
  },
})
