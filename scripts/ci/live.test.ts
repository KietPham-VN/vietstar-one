import { expect, test } from 'bun:test'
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
  expect(qualified('postgres:18@sha256:0', podman)).toBe('docker.io/library/postgres:18@sha256:0')
  expect(qualified('grafana/loki:3@sha256:0', podman)).toBe('docker.io/grafana/loki:3@sha256:0')
  expect(qualified('registry.k8s.io/pause:3@sha256:0', podman)).toBe('registry.k8s.io/pause:3@sha256:0')
  expect(qualified('grafana/loki:3@sha256:0', ['docker'])).toBe('grafana/loki:3@sha256:0')
})

test('the monitoring stack is named as monitoring.ps1 names it', () => {
  expect(monitoringPrefix('vietstar-candidate-bench')).toBe('vietstar-one-monitoring-candidate-bench')
  expect(monitoringPrefix('vietstar-one-demo-check')).toBe('vietstar-one-monitoring-demo-check')
})
