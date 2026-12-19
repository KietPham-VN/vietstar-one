// Disposable Keycloak 26.8.2 with the built theme JAR, for looking at the theme
// against the real server (task theme:preview). Never for real data or real users.
//
//   node scripts/preview.mjs start [--optimized]   start Keycloak and create the preview realm
//   node scripts/preview.mjs stop                   remove the container (and the optimized image)
//   node scripts/preview.mjs status
//
// start-dev (default) mounts the JAR into /opt/keycloak/providers. --optimized
// builds a throwaway image that runs `kc.sh build` with the JAR and starts it with
// `start --optimized`, as a production image would.
//
// Credentials are synthetic and random per run. They are written to an owner-only
// file (.preview/credentials.json, git-ignored), passed to Docker through an env
// file and to Keycloak's admin API over loopback HTTP, never on a command line and
// never printed.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8'))

export const IMAGE = 'quay.io/keycloak/keycloak:26.8.2@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43'
export const CONTAINER = 'vs-theme-preview'
const OPTIMIZED_IMAGE = `vs-theme-preview-optimized:${version}`
const LABEL = 'io.vietstar-one.purpose=migration-tests'
const PORT = Number(process.env.THEME_PREVIEW_PORT ?? 28180)
export const BASE_URL = `http://127.0.0.1:${PORT}`
export const REALM = 'vietstar-preview'
export const CLIENT_ID = 'vietstar-preview-web'
export const REDIRECT_URI = `${BASE_URL}/realms/${REALM}/account/`
const previewDir = join(projectDir, '.preview')
export const credentialsFile = join(previewDir, 'credentials.json')
/** Authorization request of the preview client (PKCE S256 is required by the client). */
export function loginUrl() {
  const challenge = createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url')
  const query = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    scope: 'openid',
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  return `${BASE_URL}/realms/${REALM}/protocol/openid-connect/auth?${query}`
}
const jar = join(projectDir, 'dist_keycloak', `vietstar-keycloak-theme-${version}.jar`)

const docker = (args, options = {}) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim() // NOSONAR: the developer's docker from PATH, as every task runs it
const containerExists = () => spawnSync('docker', ['container', 'inspect', CONTAINER], { stdio: 'ignore' }).status === 0 // NOSONAR: the developer's docker from PATH, as every task runs it
const secret = () => randomBytes(18).toString('base64url')

export function readCredentials() {
  return JSON.parse(readFileSync(credentialsFile, 'utf8'))
}

function writeOwnerOnly(path, content) {
  writeFileSync(path, content, { mode: 0o600 })
  chmodSync(path, 0o600)
}

async function waitForKeycloak() {
  const deadline = Date.now() + 240_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE_URL}/realms/master`)
      if (response.ok) return
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  throw new Error(`Keycloak did not start within 4 minutes. Logs: docker logs ${CONTAINER}`)
}

async function adminApi(credentials) {
  const tokenResponse = await fetch(`${BASE_URL}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: credentials.admin.username,
      password: credentials.admin.password,
    }),
  })
  if (!tokenResponse.ok) throw new Error(`Admin token request failed: HTTP ${tokenResponse.status}`)
  const { access_token: token } = await tokenResponse.json()
  return async (method, path, body) => {
    const response = await fetch(`${BASE_URL}/admin${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${await response.text()}`)
    return response
  }
}

async function createPreviewRealm(credentials) {
  const api = await adminApi(credentials)
  await api('POST', '/realms', {
    realm: REALM,
    displayName: 'Vietstar One',
    enabled: true,
    loginTheme: 'vietstar',
    emailTheme: 'vietstar',
    internationalizationEnabled: true,
    supportedLocales: ['vi'],
    defaultLocale: 'vi',
    resetPasswordAllowed: true,
    rememberMe: false,
    registrationAllowed: false,
    loginWithEmailAllowed: true,
    bruteForceProtected: true,
    failureFactor: 5,
    clients: [
      {
        clientId: CLIENT_ID,
        name: 'Vietstar One (preview)',
        publicClient: true,
        standardFlowEnabled: true,
        directAccessGrantsEnabled: false,
        redirectUris: [REDIRECT_URI],
        webOrigins: [BASE_URL],
        attributes: { 'pkce.code.challenge.method': 'S256' },
      },
    ],
    users: Object.values(credentials.users).map((user) => ({
      username: user.username,
      email: `${user.username}@example.test`,
      emailVerified: true,
      firstName: user.firstName,
      lastName: 'Thử nghiệm',
      enabled: user.enabled,
      requiredActions: user.requiredActions,
      credentials: [{ type: 'password', value: user.password, temporary: false }],
    })),
  })
}

function buildOptimizedImage() {
  const context = join(previewDir, 'image')
  rmSync(context, { recursive: true, force: true })
  mkdirSync(context, { recursive: true })
  writeFileSync(
    join(context, 'Dockerfile'),
    [
      `FROM ${IMAGE}`,
      `LABEL ${LABEL}`,
      'COPY vietstar-keycloak-theme.jar /opt/keycloak/providers/vietstar-keycloak-theme.jar',
      'RUN /opt/keycloak/bin/kc.sh build',
      '',
    ].join('\n'),
  )
  writeFileSync(join(context, 'vietstar-keycloak-theme.jar'), readFileSync(jar))
  execFileSync('docker', ['build', '--quiet', '--tag', OPTIMIZED_IMAGE, context], { stdio: 'inherit' }) // NOSONAR: the developer's docker from PATH, as every task runs it
}

async function start(optimized) {
  if (!existsSync(jar)) throw new Error(`Missing ${jar}. Run: task theme:build`)
  if (containerExists()) throw new Error(`${CONTAINER} already exists. Stop it first: task theme:preview -- stop`)
  mkdirSync(previewDir, { recursive: true })

  const credentials = {
    note: 'Synthetic credentials for the disposable theme preview only.',
    admin: { username: 'preview-admin', password: secret() },
    users: {
      active: { username: 'nhanvien01', firstName: 'Nhân viên', password: secret(), enabled: true, requiredActions: [] },
      updatePassword: {
        username: 'doimatkhau01',
        firstName: 'Đổi mật khẩu',
        password: secret(),
        enabled: true,
        requiredActions: ['UPDATE_PASSWORD'],
      },
      disabled: { username: 'vohieu01', firstName: 'Vô hiệu', password: secret(), enabled: false, requiredActions: [] },
    },
  }
  writeOwnerOnly(credentialsFile, JSON.stringify(credentials, null, 2))
  const envFile = join(previewDir, 'keycloak.env')
  writeOwnerOnly(
    envFile,
    `KC_BOOTSTRAP_ADMIN_USERNAME=${credentials.admin.username}\nKC_BOOTSTRAP_ADMIN_PASSWORD=${credentials.admin.password}\n`,
  )

  const common = [
    'run',
    '--detach',
    '--name',
    CONTAINER,
    '--label',
    LABEL,
    '--publish',
    `127.0.0.1:${PORT}:8080`,
    '--memory',
    '1536m',
    '--env-file',
    envFile,
    '--env',
    'JAVA_OPTS_KC_HEAP=-XX:MaxRAMPercentage=40 -XX:InitialRAMPercentage=10',
  ]
  try {
    if (optimized) {
      buildOptimizedImage()
      docker([...common, OPTIMIZED_IMAGE, 'start', '--optimized', '--http-enabled=true', `--hostname=${BASE_URL}`])
    } else {
      docker([...common, '--volume', `${jar}:/opt/keycloak/providers/vietstar-keycloak-theme.jar:ro`, IMAGE, 'start-dev'])
    }
  } finally {
    // Keycloak has read the bootstrap credentials once the container exists; the env file is no longer needed.
    rmSync(envFile, { force: true })
  }

  await waitForKeycloak()
  await createPreviewRealm(credentials)
  console.log(`Keycloak ${optimized ? '(start --optimized)' : '(start-dev)'} is running with the Vietstar theme.`)
  console.log(`Login page: ${loginUrl()}`)
  console.log(`Synthetic users and the admin login: ${credentialsFile} (owner-only, git-ignored)`)
  console.log('Stop and remove: task theme:preview -- stop')
}

function stop() {
  if (containerExists()) {
    docker(['rm', '--force', CONTAINER])
    console.log(`Removed container ${CONTAINER}.`)
  } else {
    console.log(`No ${CONTAINER} container.`)
  }
  const imageExists = spawnSync('docker', ['image', 'inspect', OPTIMIZED_IMAGE], { stdio: 'ignore' }).status === 0 // NOSONAR: the developer's docker from PATH, as every task runs it
  if (imageExists) {
    docker(['image', 'rm', OPTIMIZED_IMAGE])
    console.log(`Removed image ${OPTIMIZED_IMAGE}.`)
  }
  rmSync(previewDir, { recursive: true, force: true })
}

function status() {
  console.log(
    containerExists()
      ? docker(['ps', '--all', '--filter', `name=^${CONTAINER}$`, '--format', '{{.Names}} {{.Status}} {{.Ports}}'])
      : `No ${CONTAINER} container.`,
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command = 'start', ...flags] = process.argv.slice(2)
  if (command === 'start') await start(flags.includes('--optimized'))
  else if (command === 'stop') stop()
  else if (command === 'status') status()
  else throw new Error(`Unknown command ${command}. Use start [--optimized], stop or status.`)
}
