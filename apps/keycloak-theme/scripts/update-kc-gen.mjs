// Runs `keycloakify update-kc-gen`, which delegates to the Angular handler of
// @keycloakify/angular (bin `_keycloakify-custom-handler`) to write src/kc.gen.ts.
//
// Keycloakify finds that handler by the extension-less file name in
// node_modules/.bin and runs `<name>.cmd` on Windows. Bun installs Windows
// shims as `.exe`/`.bunx`, so Keycloakify would fall back to its React
// generator (src/kc.gen.tsx). On Windows this adds the two small shims npm
// would have created; elsewhere Bun's symlink already works.
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const binDir = join(projectDir, 'node_modules', '.bin')
const handler = join(projectDir, 'node_modules', '@keycloakify', 'angular', 'bin', 'index.js')

if (process.platform === 'win32') {
  const marker = join(binDir, '_keycloakify-custom-handler')
  if (!existsSync(marker)) writeFileSync(marker, `#!/usr/bin/env node\nimport(${JSON.stringify(handler.replaceAll('\\', '/'))})\n`)
  writeFileSync(`${marker}.cmd`, `@"${process.execPath}" "${handler}" %*\r\n`)
}

execFileSync(process.execPath, [join(projectDir, 'node_modules', 'keycloakify', 'bin', 'main.js'), 'update-kc-gen'], {
  cwd: projectDir,
  stdio: 'inherit',
})

// A React kc.gen.tsx means the Angular handler was not used; never keep it.
const reactGen = join(projectDir, 'src', 'kc.gen.tsx')
if (existsSync(reactGen)) {
  rmSync(reactGen)
  throw new Error('keycloakify update-kc-gen did not use the @keycloakify/angular handler')
}
if (!existsSync(join(projectDir, 'src', 'kc.gen.ts'))) throw new Error('src/kc.gen.ts was not generated')
