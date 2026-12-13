// Builds the theme JAR: Angular production build, then `keycloakify build`
// (needs Java and Maven, pinned in the repository's mise.toml). The JAR is
// renamed to carry the package version: dist_keycloak/vietstar-keycloak-theme-<version>.jar.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const { version, keycloakify } = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8'))
const built = keycloakify.keycloakVersionTargets['all-other-versions']
const outDir = join(projectDir, 'dist_keycloak')
const run = (script, args) => execFileSync(process.execPath, [join(projectDir, script), ...args], { cwd: projectDir, stdio: 'inherit' })

rmSync(outDir, { recursive: true, force: true })
run('scripts/update-kc-gen.mjs', [])
run('node_modules/@angular/cli/bin/ng.js', ['build'])
run('node_modules/keycloakify/bin/main.js', ['build'])

const source = join(outDir, built)
if (!existsSync(source)) throw new Error(`keycloakify build did not produce ${built}`)
const target = join(outDir, built.replace(/\.jar$/, `-${version}.jar`))
renameSync(source, target)
console.log(`Theme JAR: ${target}`)
console.log(`dist_keycloak: ${readdirSync(outDir).join(', ')}`)
