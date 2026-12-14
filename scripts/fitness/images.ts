// I3 — container image pins. infra/config/images.json is the one place to
// change a version: Terraform and the operator scripts read it. Files that
// cannot read it (the CI workflow's service images and step scripts, a Dockerfile's ARG
// default, a Terraform variable default) must repeat it exactly; this check
// finds every reference to a pinned repository in tracked files and fails on
// any other tag or digest.
//   bun scripts/fitness/images.ts

import { fail, read, report, trackedFiles } from './common'

const PINS_PATH = 'infra/config/images.json'
const pins: Record<string, string> = JSON.parse(read(PINS_PATH))
const SCANNED = /\.(tf|ps1|sh|ya?ml|ts|json)$|(^|\/|\.)Dockerfile$/

// "postgres:17.12-alpine3.24" -> repository "postgres"; a digest pin keeps its tag.
const repository = (reference: string) => reference.replace(/@sha256:[0-9a-f]+$/, '').replace(/:[^:/]+$/, '')

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const problems: string[] = []
const seen: string[] = []

for (const [name, pinned] of Object.entries(pins)) {
  // The repository, then a tag and an optional digest, not preceded by a
  // path character (so "dxflrs/garage" does not match a "garage:" key).
  const pattern = new RegExp(`(?<![\\w./-])${escape(repository(pinned))}:[\\w.-]+(@sha256:[0-9a-f]{64})?`, 'g')
  let count = 0
  for (const path of trackedFiles()) {
    if (path === PINS_PATH || !SCANNED.test(path) || path.startsWith('scripts/fitness/')) continue
    for (const match of read(path).matchAll(pattern)) {
      count++
      if (match[0] !== pinned) problems.push(`${path}: ${match[0]} differs from ${name} = ${pinned} in ${PINS_PATH}`)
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
