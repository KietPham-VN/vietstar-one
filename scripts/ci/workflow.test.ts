// The CI workflow and the rules agree on the jobs (task test:ci): every job
// in rules.ts exists, waits for change detection and the jobs rules.ts says it
// needs, is gated on its own id and feeds the CI status job; no job escapes
// the gate.

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { brokenLinks, relativeLinks } from './docs'
import { JOB_IDS, NEEDS } from './rules'

interface WorkflowJob {
  needs?: string | string[]
  if?: string
  name?: string
}

const workflow = Bun.YAML.parse(readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')) as {
  on: Record<string, unknown>
  jobs: Record<string, WorkflowJob>
}

describe('ci.yml', () => {
  test('defines exactly the rule jobs plus change detection and status', () => {
    expect(Object.keys(workflow.jobs).sort()).toEqual([...JOB_IDS, 'changes', 'status'].sort())
  })

  test.each([...JOB_IDS])('%s waits for change detection (and the jobs it needs) and is gated on its own id', (job) => {
    const definition = workflow.jobs[job]
    const needs = NEEDS[job]
    expect(definition.needs).toEqual(needs ? ['changes', ...needs] : 'changes')
    expect(definition.if).toBe(`contains(fromJSON(needs.changes.outputs.jobs), '${job}')`)
  })

  test('the status job needs every job and always runs', () => {
    const status = workflow.jobs.status
    expect(status.name).toBe('CI status')
    expect(status.if).toBe('always()')
    expect([...(status.needs as string[])].sort()).toEqual([...JOB_IDS, 'changes'].sort())
  })

  test('supports pull requests, pushes, manual and scheduled full runs', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push', 'schedule', 'workflow_dispatch'])
  })
})

describe('documentation links', () => {
  test('finds relative links and ignores external ones, anchors and code', () => {
    const markdown = [
      '[a](../adr/0001.md#context) [b](https://example.com) [c](#local) ![d](img/x.png)',
      '`[e](not-a-link.md)`',
      '```',
      '[f](inside-fence.md)',
      '```',
      '[ref]: ./other.md',
    ].join('\n')
    expect(relativeLinks(markdown)).toEqual(['../adr/0001.md', 'img/x.png', './other.md'])
  })

  test('reports links to missing files and outside the repository', () => {
    const files: Record<string, string> = { 'docs/a.md': '[ok](b.md) [missing](c.md) [up](../../x.md)', 'docs/b.md': '' }
    const problems = brokenLinks(Object.keys(files), (p) => p in files || p === 'docs', (p) => files[p])
    expect(problems).toEqual(['docs/a.md: broken link to c.md', 'docs/a.md: broken link to ../../x.md'])
  })
})
