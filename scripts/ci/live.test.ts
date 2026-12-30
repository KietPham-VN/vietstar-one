import { expect, test } from 'bun:test'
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
