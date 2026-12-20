// Builds the theme JAR: Angular production build, module preload hints for the sign-in page (scripts/preload.mjs),
// then `keycloakify build` (needs Java and Maven, pinned in the repository's mise.toml). The JAR is
// renamed to carry the package version: dist_keycloak/vietstar-keycloak-theme-<version>.jar.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { preloadFiles, withPreloads } from './preload.mjs'

const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const { version, keycloakify } = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8'))
const built = keycloakify.keycloakVersionTargets['all-other-versions']
const outDir = join(projectDir, 'dist_keycloak')
const run = (script, args) => execFileSync(process.execPath, [join(projectDir, script), ...args], { cwd: projectDir, stdio: 'inherit' })

rmSync(outDir, { recursive: true, force: true })
run('scripts/update-kc-gen.mjs', [])
run('node_modules/@angular/cli/bin/ng.js', ['build', '--stats-json'])

// The statistics are build input only: they must not ship in the JAR.
const distDir = join(projectDir, 'dist')
const statsPath = join(distDir, 'browser-stats.json')
const indexPath = join(distDir, 'index.html')
const index = readFileSync(indexPath, 'utf8')
const entry = /<script src="(main-[^"]+\.js)"/.exec(index)?.[1]
if (!entry) throw new Error('the built index.html does not load main-*.js')
const preloads = preloadFiles(JSON.parse(readFileSync(statsPath, 'utf8')), entry)
writeFileSync(indexPath, withPreloads(index, preloads))
rmSync(statsPath)
console.log(`Sign-in page preloads ${preloads.length} chunks`)

run('node_modules/keycloakify/bin/main.js', ['build'])

const source = join(outDir, built)
if (!existsSync(source)) throw new Error(`keycloakify build did not produce ${built}`)
const target = join(outDir, built.replace(/\.jar$/, `-${version}.jar`))
renameSync(source, target)
console.log(`Theme JAR: ${target}`)
console.log(`dist_keycloak: ${readdirSync(outDir).join(', ')}`)
