// I3 — container image pins. infra/config/images.json is the one place to
// change a version: Terraform and the operator scripts read it. The
// docker/*.Dockerfile base images are pinned in their `ARG <NAME>_IMAGE=`
// defaults. Every pin carries a tag and a digest. Files that cannot read a pin
// (the CI workflow's service images and step scripts, another Dockerfile, a
// Terraform variable default, a .NET test harness, a theme script) must repeat
// it exactly; this check finds every reference to a pinned repository in
// tracked files and fails on any other tag or digest.
//   bun scripts/fitness/images.ts

import { fail, read, report, trackedFiles } from './common'

const PINS_PATH = 'infra/config/images.json'
const SCANNED = /\.(tf|ps1|sh|ya?ml|ts|mjs|json|cs)$|(^|\/|\.)Dockerfile$/
const DIGEST = /@sha256:[0-9a-f]{64}$/

// "postgres:17.12-alpine3.24" -> repository "postgres"; a digest pin keeps its tag.
const repository = (reference: string) => reference.replace(/@sha256:[0-9a-f]+$/, '').replace(/:[^:/]+$/, '')

const files = trackedFiles()
const pins = new Map<string, string>(Object.entries(JSON.parse(read(PINS_PATH)) as Record<string, string>))
for (const path of files.filter((f) => /^docker\/[^/]+\.Dockerfile$/.test(f))) {
  for (const [, name, reference] of read(path).matchAll(/^ARG (\w+_IMAGE)=(\S+)$/gm)) {
    // The first definition of a repository is its pin; the scan compares later copies with it.
    if (![...pins.values()].some((pinned) => repository(pinned) === repository(reference))) pins.set(`${path} ${name}`, reference)
  }
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const problems: string[] = []
const seen: string[] = []

for (const [name, pinned] of pins) {
  if (!DIGEST.test(pinned)) problems.push(`${name} = ${pinned} has no digest: pin it as <repository>:<tag>@sha256:<digest>`)
  const repo = repository(pinned)
  // The repository, then a tag and an optional digest, not preceded by a
  // path character (so "dxflrs/garage" does not match a "garage:" key). A
  // repository without a namespace that only a Dockerfile pins (node, maven)
  // needs a tag that starts with a digit, so "node:fs" imports are not images.
  const tag = repo.includes('/') || !name.includes(' ') ? '[\\w.-]+' : '\\d[\\w.-]*'
  const pattern = new RegExp(`(?<![\\w./-])${escape(repo)}:${tag}(@sha256:[0-9a-f]{64})?`, 'g')
  let count = 0
  for (const path of files) {
    if (path === PINS_PATH || !SCANNED.test(path) || path.startsWith('scripts/fitness/')) continue
    for (const match of read(path).matchAll(pattern)) {
      count++
      if (match[0] !== pinned) problems.push(`${path}: ${match[0]} differs from ${name} = ${pinned}`)
    }
  }
  seen.push(`${name}: ${pinned} (${count} literal ${count === 1 ? 'copy' : 'copies'})`)
}

report('Image pins', seen)
if (problems.length) {
  report('Image pin problems', problems)
  fail(false, problems)
}
console.log('image pins: consistent')
