import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pins from '../../infra/config/images.json'
import { monitoringPrefix, qualified, selectEngine } from './live.ts'

test('the checks run on Docker where it is, on Podman where it is not, and on the one that is named', () => {
  expect(selectEngine(undefined, true)).toEqual(['docker'])
  expect(selectEngine('', false)).toEqual(['podman', '--remote=false'])
  expect(selectEngine('PODMAN', true)).toEqual(['podman', '--remote=false'])
  expect(selectEngine('docker', false)).toEqual(['docker'])
  expect(() => selectEngine('containerd', true)).toThrow('Set VIETSTAR_CONTAINER_RUNTIME to auto, docker or podman.')
})

test('Podman gets image names with their registry, Docker the pins as they are', () => {
  const podman = selectEngine('podman', true)
  expect(qualified(pins.postgres, podman)).toBe(`docker.io/library/${pins.postgres}`)
  expect(qualified(pins.loki, podman)).toBe(`docker.io/${pins.loki}`)
  // One that names its registry stays as it is.
  expect(pins.pause).toStartWith('registry.k8s.io/')
  expect(qualified(pins.pause, podman)).toBe(pins.pause)
  expect(qualified(pins.loki, ['docker'])).toBe(pins.loki)
})

test('the monitoring stack is named as monitoring.ps1 names it', () => {
  expect(monitoringPrefix('vietstar-candidate-bench')).toBe('vietstar-one-monitoring-candidate-bench')
  expect(monitoringPrefix('vietstar-one-demo-check')).toBe('vietstar-one-monitoring-demo-check')
})

test('the live checks use the engine that holds the watched candidate, unless one is named', () => {
  const work = mkdtempSync(join(tmpdir(), 'vietstar-live-'))
  try {
    // A process of its own: the module chooses its engine when it is loaded.
    const image = (state: string | undefined, choice: string) => {
      const base = join(work, `${state ?? 'none'}-state`)
      if (state) {
        const directory = state === 'podman' ? `${base}-podman` : base
        mkdirSync(directory, { recursive: true })
        writeFileSync(join(directory, 'terraform.tfstate'), '{}')
      }
      const code = `const live = await import('./scripts/ci/live.ts'); await live.useWatchedEngine(); console.log(live.images.loki, process.env.VIETSTAR_CONTAINER_RUNTIME)`
      const child = Bun.spawnSync([process.execPath, '-e', code], {
        cwd: join(import.meta.dir, '../..'),
        env: { ...process.env, VIETSTAR_CONTAINER_RUNTIME: choice, VIETSTAR_CANDIDATE_STATE_DIR: base, VIETSTAR_CANDIDATE_INSTANCE: '', MONITORING_WATCHED: '' },
      })
      expect(child.stderr.toString()).toBe('')
      return child.stdout.toString().trim()
    }
    expect(image('podman', '')).toBe(`docker.io/${pins.loki} podman`)
    expect(image('docker', 'auto')).toBe(`${pins.loki} docker`)
    expect(image('docker', 'podman')).toBe(`docker.io/${pins.loki} podman`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}, 60_000)
