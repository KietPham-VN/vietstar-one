import { expect, test } from 'bun:test'
import { DOCKER, PODMAN, selectEngine, type Engine } from './runtime.ts'

const prefix = 'vietstar-candidate-bench'
/** What each engine answers: true (has the instance), false (has none of it) or undefined (does not answer). */
const engines = (answers: Partial<Record<Engine['name'], boolean>>) => (engine: Engine) => answers[engine.name]

test('auto measures the engine that has the instance', () => {
  expect(selectEngine(undefined, true, prefix, engines({ podman: true, docker: false }))).toBe(PODMAN)
  expect(selectEngine('auto', true, prefix, engines({ podman: false, docker: true }))).toBe(DOCKER)
  expect(selectEngine('', true, prefix, engines({ podman: true }))).toBe(PODMAN)
  expect(selectEngine('Docker', true, prefix, engines({ podman: true, docker: true }))).toBe(DOCKER)
  expect(selectEngine(undefined, true, prefix, engines({ docker: true }))).toBe(DOCKER)
})

test('auto never asks Podman outside Linux', () => {
  const asked: string[] = []
  expect(selectEngine(undefined, false, prefix, (engine) => (asked.push(engine.name), true))).toBe(DOCKER)
  expect(asked).toEqual(['docker'])
})

test('with the instance in neither engine, auto takes the first that answers: Podman first on Linux', () => {
  expect(selectEngine(undefined, true, prefix, engines({ podman: false, docker: false }))).toBe(PODMAN)
  expect(selectEngine(undefined, true, prefix, engines({ docker: false }))).toBe(DOCKER)
})

test('an instance in both engines needs an explicit choice', () => {
  const both = engines({ podman: true, docker: true })
  expect(() => selectEngine(undefined, true, prefix, both)).toThrow('Docker and Podman both have containers of vietstar-candidate-bench')
  expect(selectEngine('docker', true, prefix, both)).toBe(DOCKER)
  expect(selectEngine('podman', true, prefix, both)).toBe(PODMAN)
})

test('no engine that answers stops with what is needed, not with a missing command', () => {
  expect(() => selectEngine(undefined, true, prefix, engines({}))).toThrow('need a container runtime, and podman or docker does not answer: start Docker, or rootless Podman on Linux (docs/infrastructure/container-runtime.md)')
  expect(() => selectEngine(undefined, false, prefix, engines({}))).toThrow('and docker does not answer')
  expect(() => selectEngine('docker', true, prefix, engines({ podman: true }))).toThrow('and docker does not answer')
  expect(() => selectEngine('podman', true, prefix, engines({ docker: true }))).toThrow('and podman does not answer')
})

test('an unknown choice and Podman outside Linux are refused', () => {
  expect(() => selectEngine('containerd', true, prefix, engines({ docker: true }))).toThrow('Set VIETSTAR_CONTAINER_RUNTIME to auto, docker or podman.')
  expect(() => selectEngine('podman', false, prefix, engines({ podman: true }))).toThrow('Native rootless Podman is supported on Linux.')
})

test('Podman is run as the operator scripts run it, Docker as it is', () => {
  expect([PODMAN.executable, ...PODMAN.args]).toEqual(['podman', '--remote=false'])
  expect([DOCKER.executable, ...DOCKER.args]).toEqual(['docker'])
})
