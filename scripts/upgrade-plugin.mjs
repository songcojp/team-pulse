import { execFile } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { marketKey, packageDir, runtimePaths } from '../worker/paths.mjs'
import { exportBackup, unpack } from '../worker/portable.mjs'

const execFileAsync = promisify(execFile)

export const PLUGIN_KEY = marketKey
export const REPOSITORY = 'songcojp/team-pulse'
export const CATALOG_URL = 'https://raw.githubusercontent.com/stablyai/orca-community-plugins/main/orca-catalog.json'
export const STATUS_URL = 'https://raw.githubusercontent.com/stablyai/orca-community-plugins/main/status.json'
export const DEFAULT_TIMEOUT_SEC = 2100
export const DEFAULT_POLL_SEC = 30

const SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

export function createUpgradeError(code, message, details = {}) {
  const error = new Error(message)
  error.code = code
  error.exitCode = details.exitCode ?? 1
  error.details = details
  return error
}

export function defaultManifestVersion(directory = packageDir) {
  const raw = JSON.parse(readFileSync(join(directory, 'orca-plugin.json'), 'utf8'))
  return normalizeVersion(raw.version)
}

export function parseSemver(value) {
  if (typeof value !== 'string') {
    throw createUpgradeError('invalid_version', `Invalid semantic version: ${String(value)}`)
  }
  const match = SEMVER_RE.exec(value.trim())
  if (!match) {
    throw createUpgradeError('invalid_version', `Invalid semantic version: ${value}`)
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : []
  }
}

export function normalizeVersion(value) {
  const parsed = parseSemver(value)
  const core = `${parsed.major}.${parsed.minor}.${parsed.patch}`
  return parsed.prerelease.length > 0 ? `${core}-${parsed.prerelease.join('.')}` : core
}

export function compareSemver(left, right) {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (a.major !== b.major) return a.major > b.major ? 1 : -1
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const len = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < len; i += 1) {
    const idA = a.prerelease[i]
    const idB = b.prerelease[i]
    if (idA === undefined) return -1
    if (idB === undefined) return 1
    if (idA === idB) continue
    const numA = /^\d+$/.test(idA)
    const numB = /^\d+$/.test(idB)
    if (numA && numB) return Number(idA) > Number(idB) ? 1 : -1
    if (numA !== numB) return numA ? -1 : 1
    return idA > idB ? 1 : -1
  }
  return 0
}

export function resolveOrcaExecutable(env = process.env, platform = process.platform) {
  if (env.ORCA_CLI_COMMAND) return env.ORCA_CLI_COMMAND
  if (env.ORCA_DEV_REPO_ROOT) return 'orca-dev'
  const name = { win32: 'orca.exe', linux: 'orca-ide' }[platform] ?? 'orca'
  const candidates = [
    join(dirname(process.execPath), 'resources', 'bin', name),
    platform === 'linux' && join(dirname(process.execPath), 'resources', 'bin', 'orca'),
    join(dirname(process.execPath), '../Resources/bin', name),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Orca', 'resources', 'bin', name),
    '/Applications/Orca.app/Contents/Resources/bin/orca'
  ]
  return candidates.find(candidate => candidate && existsSync(candidate)) || name
}

export function parseArgs(argv, fallbackVersion = defaultManifestVersion()) {
  const options = {
    environment: 'local',
    version: normalizeVersion(fallbackVersion),
    wait: true,
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    pollSec: DEFAULT_POLL_SEC,
    backup: null,
    dryRun: false,
    json: false,
    help: false
  }

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    const eqIndex = token.indexOf('=')
    const flag = eqIndex === -1 ? token : token.slice(0, eqIndex)
    const inlineValue = eqIndex === -1 ? undefined : token.slice(eqIndex + 1)

    const takeValue = (name) => {
      if (inlineValue !== undefined) {
        if (!inlineValue) throw createUpgradeError('invalid_arguments', `Missing value for ${name}`)
        return inlineValue
      }
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('-')) {
        throw createUpgradeError('invalid_arguments', `Missing value for ${name}`)
      }
      i += 1
      return next
    }

    switch (flag) {
      case '--environment':
        options.environment = takeValue('--environment').trim()
        if (!options.environment) {
          throw createUpgradeError('invalid_arguments', '--environment must not be empty')
        }
        break
      case '--version':
        options.version = normalizeVersion(takeValue('--version'))
        break
      case '--wait':
        if (inlineValue !== undefined) {
          throw createUpgradeError('invalid_arguments', '--wait does not accept a value')
        }
        options.wait = true
        break
      case '--no-wait':
        if (inlineValue !== undefined) {
          throw createUpgradeError('invalid_arguments', '--no-wait does not accept a value')
        }
        options.wait = false
        break
      case '--timeout-sec': {
        const raw = Number(takeValue('--timeout-sec'))
        if (!Number.isFinite(raw) || raw < 0) {
          throw createUpgradeError('invalid_arguments', '--timeout-sec must be a non-negative number')
        }
        options.timeoutSec = raw
        break
      }
      case '--poll-sec': {
        const raw = Number(takeValue('--poll-sec'))
        if (!Number.isFinite(raw) || raw <= 0) {
          throw createUpgradeError('invalid_arguments', '--poll-sec must be a positive number')
        }
        options.pollSec = raw
        break
      }
      case '--backup':
        options.backup = takeValue('--backup')
        if (!options.backup.trim()) {
          throw createUpgradeError('invalid_arguments', '--backup path must not be empty')
        }
        break
      case '--dry-run':
        if (inlineValue !== undefined) {
          throw createUpgradeError('invalid_arguments', '--dry-run does not accept a value')
        }
        options.dryRun = true
        break
      case '--json':
        if (inlineValue !== undefined) {
          throw createUpgradeError('invalid_arguments', '--json does not accept a value')
        }
        options.json = true
        break
      case '--help':
      case '-h':
        options.help = true
        break
      default:
        throw createUpgradeError('invalid_arguments', `Unknown option: ${token}`)
    }
  }

  return options
}

export function usageText() {
  return [
    'Usage: node scripts/upgrade-plugin.mjs [options]',
    '',
    'Safely upgrade installed songcojp.pulse in place without uninstalling or losing plugin data.',
    '',
    'Options:',
    '  --environment <selector>  Target Orca environment (default: local)',
    '  --version <X.Y.Z>         Target plugin version (default: orca-plugin.json version)',
    '  --wait / --no-wait        Wait for Orca community catalog indexing when needed (default: --wait)',
    `  --timeout-sec <n>         Maximum catalog wait time in seconds (default: ${DEFAULT_TIMEOUT_SEC})`,
    `  --poll-sec <n>            Catalog polling interval in seconds (default: ${DEFAULT_POLL_SEC})`,
    '  --backup <path>           Export a verified private backup before updating (local environment)',
    '  --dry-run                 Inspect current status and plan without mutating plugin state',
    '  --json                    Emit machine-readable JSON output',
    '  -h, --help                Show this help message'
  ].join('\n')
}

export async function defaultRunOrca(args, { env = process.env, platform = process.platform, timeoutMs = 120_000 } = {}) {
  if (Array.isArray(args) && args.includes('uninstall')) {
    throw createUpgradeError('unsafe_command', 'Refusing to run orca plugin uninstall because it deletes saved plugin data.')
  }
  const executable = resolveOrcaExecutable(env, platform)
  let stdout = ''
  let stderr = ''
  try {
    ;({ stdout, stderr } = await execFileAsync(executable, args, {
      encoding: 'utf8',
      env,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 12 * 1024 * 1024
    }))
  } catch (error) {
    let parsed = null
    try {
      parsed = JSON.parse(error.stdout || '')
    } catch {}
    const apiError = parsed?.error
    const code = apiError?.code || (typeof error.code === 'string' ? error.code : 'orca_cli_failed')
    const exitCode = Number.isInteger(error.code)
      ? error.code
      : (code === 'approval_required' || code === 'approval_stale' ? 3 : 1)
    const message = apiError?.message || (error.stderr || error.message || 'Orca CLI command failed').trim()
    throw createUpgradeError(code, message, {
      exitCode,
      ...(apiError?.data ? { data: apiError.data } : {})
    })
  }
  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw createUpgradeError('invalid_cli_json', `Orca CLI returned non-JSON output${stderr ? ': ' + stderr.trim() : ''}`)
  }
  if (parsed && parsed.ok === false) {
    const code = parsed.error?.code || 'orca_cli_failed'
    const exitCode = code === 'approval_required' || code === 'approval_stale' ? 3 : 1
    throw createUpgradeError(code, parsed.error?.message || 'Orca CLI reported failure', {
      exitCode,
      ...(parsed.error?.data ? { data: parsed.error.data } : {})
    })
  }
  return parsed?.result ?? parsed
}

export async function defaultFetchJson(url, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      'Cache-Control': 'no-cache',
      ...(init.headers || {})
    }
  })
  if (!response.ok) {
    throw createUpgradeError('catalog_fetch_failed', `HTTP ${response.status} fetching ${url}`, {
      url,
      httpStatus: response.status
    })
  }
  return response.json()
}

export function exportVerifiedBackup(targetPath, { pluginKey = PLUGIN_KEY, directory = packageDir, env = process.env } = {}) {
  const resolved = resolve(targetPath)
  const paths = { ...runtimePaths(directory, env), key: pluginKey }
  exportBackup(resolved, paths)
  const bundle = JSON.parse(readFileSync(resolved, 'utf8'))
  unpack(bundle)
  return resolved
}

export async function readCatalogSnapshot(
  fetchJson = defaultFetchJson,
  {
    pluginKey = PLUGIN_KEY,
    repository = REPOSITORY,
    catalogUrl = CATALOG_URL,
    statusUrl = STATUS_URL
  } = {}
) {
  const headers = { 'Cache-Control': 'no-cache' }
  const [catalog, statusDoc] = await Promise.all([
    fetchJson(catalogUrl, { headers }),
    fetchJson(statusUrl, { headers })
  ])
  const pluginEntry = Array.isArray(catalog?.plugins)
    ? catalog.plugins.find(item => item?.id === pluginKey) ?? null
    : null
  const release = Array.isArray(pluginEntry?.releases) && pluginEntry.releases.length > 0
    ? pluginEntry.releases[0]
    : null
  let catalogVersion = null
  if (typeof release?.version === 'string') {
    try {
      catalogVersion = normalizeVersion(release.version)
    } catch {
      catalogVersion = null
    }
  }
  const repoStatus = statusDoc?.repos?.[repository] ?? null
  const state = typeof repoStatus?.state === 'string' ? repoStatus.state : null
  const reasons = Array.isArray(repoStatus?.reasons) ? repoStatus.reasons : []
  const rejectionDetail = reasons
    .map(reason => (typeof reason?.detail === 'string' && reason.detail.trim()) ||
      (typeof reason?.category === 'string' && reason.category.trim()) || '')
    .filter(Boolean)
    .join('; ')

  return {
    catalogVersion,
    release,
    repoStatus,
    state,
    reasons,
    rejectionDetail
  }
}

function findInstalledPlugin(listResponse, pluginKey) {
  const payload = listResponse?.result ?? listResponse
  const plugins = Array.isArray(payload?.plugins) ? payload.plugins : []
  return plugins.find(item => (item?.pluginKey ?? item?.id) === pluginKey) ?? null
}

function assertNotRejected(snapshot, { repository, pluginKey, environment, installedVersion, targetVersion, polls }) {
  if (snapshot.state === 'rejected') {
    throw createUpgradeError(
      'catalog_rejected',
      `Orca community catalog rejected ${repository}${snapshot.rejectionDetail ? ': ' + snapshot.rejectionDetail : '.'}`,
      {
        exitCode: 1,
        status: 'rejected',
        pluginKey,
        repository,
        environment,
        installedVersion,
        catalogVersion: snapshot.catalogVersion,
        catalogState: snapshot.state,
        targetVersion,
        polls,
        reasons: snapshot.reasons
      }
    )
  }
}

export async function upgradePlugin(options = {}, deps = {}) {
  const environment = (options.environment ?? 'local').trim()
  if (!environment) {
    throw createUpgradeError('invalid_arguments', '--environment must not be empty')
  }
  const targetVersion = normalizeVersion(options.version ?? defaultManifestVersion())
  const wait = options.wait ?? true
  const timeoutSec = options.timeoutSec ?? DEFAULT_TIMEOUT_SEC
  const pollSec = options.pollSec ?? DEFAULT_POLL_SEC
  const backupTarget = options.backup ?? null
  const dryRun = Boolean(options.dryRun)
  const pluginKey = options.pluginKey ?? PLUGIN_KEY
  const repository = options.repository ?? REPOSITORY
  const catalogUrl = options.catalogUrl ?? CATALOG_URL
  const statusUrl = options.statusUrl ?? STATUS_URL

  if (!Number.isFinite(timeoutSec) || timeoutSec < 0) {
    throw createUpgradeError('invalid_arguments', '--timeout-sec must be a non-negative number')
  }
  if (!Number.isFinite(pollSec) || pollSec <= 0) {
    throw createUpgradeError('invalid_arguments', '--poll-sec must be a positive number')
  }
  if (backupTarget && environment !== 'local' && !deps.backup) {
    throw createUpgradeError('invalid_arguments', '--backup is only supported for --environment local')
  }

  const rawRunOrca = deps.runOrca ?? defaultRunOrca
  const runOrca = async (args) => {
    if (Array.isArray(args) && args.includes('uninstall')) {
      throw createUpgradeError('unsafe_command', 'Refusing to run orca plugin uninstall because it deletes saved plugin data.')
    }
    return rawRunOrca(args)
  }
  const fetchJson = deps.fetchJson ?? defaultFetchJson
  const sleep = deps.sleep ?? (ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms)))
  const now = deps.now ?? (() => Date.now())
  const backupRunner = deps.backup ?? (path => exportVerifiedBackup(path, { pluginKey }))

  const readInstalled = async () => {
    const listResult = await runOrca(['plugin', 'list', '--environment', environment, '--json'])
    return findInstalledPlugin(listResult, pluginKey)
  }

  // 1. Check currently installed plugin without touching unrelated plugins.
  const initial = await readInstalled()
  if (!initial) {
    const installCommand = `orca plugin install ${pluginKey} --environment ${environment}`
    return {
      ok: true,
      action: 'install_required',
      status: 'not_installed',
      pluginKey,
      environment,
      installed: false,
      installedVersion: null,
      targetVersion,
      upgraded: false,
      restarted: false,
      waited: false,
      polls: 0,
      backupPath: null,
      dryRun,
      installCommand,
      message: `${pluginKey} is not installed on "${environment}". Install with: ${installCommand}`
    }
  }

  const initialVersion = normalizeVersion(initial.version)

  // Already at or above target version -> clean no-op status confirmation.
  if (compareSemver(initialVersion, targetVersion) >= 0) {
    return {
      ok: true,
      action: 'none',
      status: 'up_to_date',
      pluginKey,
      environment,
      installed: true,
      previousVersion: initialVersion,
      installedVersion: initialVersion,
      targetVersion,
      pluginStatus: initial.status ?? null,
      resolvedCommit: initial.source?.resolvedCommit ?? null,
      contentHash: initial.source?.contentHash ?? null,
      upgraded: false,
      restarted: false,
      waited: false,
      polls: 0,
      backupPath: null,
      dryRun,
      message: `${pluginKey} ${initialVersion} is already at or above target ${targetVersion} (${initial.status ?? 'installed'}).`
    }
  }

  // Dry-run mode skips mutating backup, update, and restart commands.
  if (dryRun) {
    const resolvedBackup = backupTarget ? resolve(backupTarget) : null
    const plannedCommands = [
      ...(resolvedBackup ? [`backup:${resolvedBackup}`] : []),
      `orca plugin update ${pluginKey} --environment ${environment} --json`,
      `orca plugin restart ${pluginKey} --environment ${environment} --json`
    ]
    return {
      ok: true,
      action: 'dry_run',
      status: 'dry_run',
      pluginKey,
      environment,
      installed: true,
      previousVersion: initialVersion,
      installedVersion: initialVersion,
      targetVersion,
      pluginStatus: initial.status ?? null,
      upgraded: false,
      restarted: false,
      waited: false,
      polls: 0,
      backupPath: resolvedBackup,
      dryRun: true,
      plannedCommands,
      message: `Dry run: would upgrade ${pluginKey} from ${initialVersion} to ${targetVersion} on "${environment}".`
    }
  }

  // 2. Optional verified pre-upgrade backup before running orca plugin update.
  let backupPath = null
  if (backupTarget) {
    const exported = await backupRunner(backupTarget)
    backupPath = typeof exported === 'string' ? exported : resolve(backupTarget)
  }

  // 4. First in-place update attempt (never uninstall).
  await runOrca(['plugin', 'update', pluginKey, '--environment', environment, '--json'])

  // 5. Re-read installed version.
  const afterUpdate = await readInstalled()
  if (!afterUpdate) {
    throw createUpgradeError('plugin_missing_after_update', `${pluginKey} could not be found after update on "${environment}".`)
  }
  const afterUpdateVersion = normalizeVersion(afterUpdate.version)

  if (compareSemver(afterUpdateVersion, targetVersion) >= 0) {
    await runOrca(['plugin', 'restart', pluginKey, '--environment', environment, '--json'])
    const verified = await readInstalled()
    if (!verified) {
      throw createUpgradeError('plugin_missing_after_restart', `${pluginKey} could not be found after restart on "${environment}".`)
    }
    const verifiedVersion = normalizeVersion(verified.version)
    if (compareSemver(verifiedVersion, targetVersion) < 0) {
      throw createUpgradeError(
        'upgrade_incomplete',
        `Expected ${pluginKey} >= ${targetVersion} after restart, found ${verifiedVersion}.`
      )
    }
    return {
      ok: true,
      action: 'upgraded',
      status: 'upgraded',
      pluginKey,
      environment,
      installed: true,
      previousVersion: initialVersion,
      installedVersion: verifiedVersion,
      targetVersion,
      pluginStatus: verified.status ?? null,
      resolvedCommit: verified.source?.resolvedCommit ?? null,
      contentHash: verified.source?.contentHash ?? null,
      upgraded: true,
      restarted: true,
      waited: false,
      polls: 0,
      backupPath,
      dryRun: false,
      message: `Upgraded ${pluginKey} from ${initialVersion} to ${verifiedVersion} and restarted (${verified.status ?? 'ok'}).`
    }
  }

  // Installed version is still below targetVersion -> community catalog has not indexed targetVersion yet (or wait disabled).
  let currentInstalledVersion = afterUpdateVersion
  let partialRestarted = false
  if (compareSemver(afterUpdateVersion, initialVersion) > 0) {
    await runOrca(['plugin', 'restart', pluginKey, '--environment', environment, '--json'])
    partialRestarted = true
  }

  if (!wait) {
    const snapshot = await readCatalogSnapshot(fetchJson, { pluginKey, repository, catalogUrl, statusUrl })
    assertNotRejected(snapshot, {
      repository,
      pluginKey,
      environment,
      installedVersion: currentInstalledVersion,
      targetVersion,
      polls: 1
    })
    return {
      ok: true,
      action: 'awaiting_catalog',
      status: 'pending_catalog',
      pluginKey,
      environment,
      installed: true,
      previousVersion: initialVersion,
      installedVersion: currentInstalledVersion,
      catalogVersion: snapshot.catalogVersion,
      catalogState: snapshot.state,
      targetVersion,
      pluginStatus: afterUpdate.status ?? null,
      upgraded: compareSemver(currentInstalledVersion, initialVersion) > 0,
      restarted: partialRestarted,
      waited: false,
      polls: 1,
      backupPath,
      dryRun: false,
      message: `${pluginKey} is at ${currentInstalledVersion} (catalog: ${snapshot.catalogVersion ?? 'unlisted'}, target: ${targetVersion}); catalog indexing is still pending.`
    }
  }

  // Poll community catalog & status until releases[0].version reaches targetVersion or timeout/rejected.
  const startedAt = now()
  const timeoutMs = timeoutSec * 1000
  const pollMs = pollSec * 1000
  let sleptMs = 0
  let polls = 0
  let snapshot = null

  while (true) {
    polls += 1
    try {
      snapshot = await readCatalogSnapshot(fetchJson, { pluginKey, repository, catalogUrl, statusUrl })
    } catch (error) {
      const elapsedOnError = Math.max(now() - startedAt, sleptMs)
      const remainingOnError = timeoutMs - elapsedOnError
      const transientHttp = error?.code === 'catalog_fetch_failed' && error?.details?.httpStatus >= 500
      if (!transientHttp || remainingOnError <= 0) throw error
      const retryDelay = Math.min(pollMs, remainingOnError)
      await sleep(retryDelay)
      sleptMs += retryDelay
      continue
    }

    assertNotRejected(snapshot, {
      repository,
      pluginKey,
      environment,
      installedVersion: currentInstalledVersion,
      targetVersion,
      polls
    })

    if (snapshot.catalogVersion && compareSemver(snapshot.catalogVersion, targetVersion) >= 0) {
      break
    }

    const elapsedMs = Math.max(now() - startedAt, sleptMs)
    const remainingMs = timeoutMs - elapsedMs
    if (remainingMs <= 0) {
      throw createUpgradeError(
        'catalog_timeout',
        `Timed out after ${timeoutSec}s waiting for ${pluginKey} ${targetVersion} in Orca community catalog (installed: ${currentInstalledVersion}, catalog: ${snapshot.catalogVersion ?? 'unlisted'}).`,
        {
          exitCode: 1,
          status: 'timeout',
          pluginKey,
          environment,
          installedVersion: currentInstalledVersion,
          catalogVersion: snapshot.catalogVersion,
          catalogState: snapshot.state,
          targetVersion,
          polls,
          timeoutSec
        }
      )
    }

    const delayMs = Math.min(pollMs, remainingMs)
    await sleep(delayMs)
    sleptMs += delayMs
  }

  // Catalog now lists >= targetVersion -> update, restart, and verify.
  await runOrca(['plugin', 'update', pluginKey, '--environment', environment, '--json'])
  await runOrca(['plugin', 'restart', pluginKey, '--environment', environment, '--json'])
  const finalPlugin = await readInstalled()
  if (!finalPlugin) {
    throw createUpgradeError('plugin_missing_after_restart', `${pluginKey} could not be found after post-wait restart on "${environment}".`)
  }
  currentInstalledVersion = normalizeVersion(finalPlugin.version)
  if (compareSemver(currentInstalledVersion, targetVersion) < 0) {
    throw createUpgradeError(
      'upgrade_incomplete',
      `Catalog indexed ${snapshot.catalogVersion}, but ${pluginKey} remained at ${currentInstalledVersion} (target: ${targetVersion}).`,
      {
        exitCode: 1,
        status: 'incomplete',
        pluginKey,
        environment,
        installedVersion: currentInstalledVersion,
        catalogVersion: snapshot.catalogVersion,
        targetVersion,
        polls
      }
    )
  }

  return {
    ok: true,
    action: 'upgraded',
    status: 'upgraded',
    pluginKey,
    environment,
    installed: true,
    previousVersion: initialVersion,
    installedVersion: currentInstalledVersion,
    catalogVersion: snapshot.catalogVersion,
    catalogState: snapshot.state,
    targetVersion,
    pluginStatus: finalPlugin.status ?? null,
    resolvedCommit: finalPlugin.source?.resolvedCommit ?? null,
    contentHash: finalPlugin.source?.contentHash ?? null,
    upgraded: true,
    restarted: true,
    waited: true,
    polls,
    backupPath,
    dryRun: false,
    message: `Upgraded ${pluginKey} from ${initialVersion} to ${currentInstalledVersion} after ${polls} catalog check(s) and restarted (${finalPlugin.status ?? 'ok'}).`
  }
}

export function formatUpgradeResult(result) {
  if (result.status === 'not_installed') {
    return `${result.message}\n${result.installCommand}`
  }
  if (result.status === 'dry_run') {
    return [result.message, ...result.plannedCommands.map(cmd => `  - ${cmd}`)].join('\n')
  }
  if (result.status === 'pending_catalog') {
    return `${result.pluginKey}: installed=${result.installedVersion}, catalog=${result.catalogVersion ?? 'unlisted'}, target=${result.targetVersion} (awaiting community catalog indexing)`
  }
  if (result.backupPath) {
    return `${result.message}\nVerified backup: ${result.backupPath}`
  }
  return result.message
}

export async function runCli(argv = process.argv.slice(2), deps = {}) {
  const stdout = deps.stdout ?? (line => console.log(line))
  const stderr = deps.stderr ?? (line => console.error(line))
  const jsonRequested = argv.includes('--json')
  try {
    const parsed = parseArgs(argv)
    if (parsed.help) {
      stdout(usageText())
      return 0
    }
    const result = await upgradePlugin(parsed, deps)
    if (parsed.json) {
      stdout(JSON.stringify(result, null, 2))
    } else {
      stdout(formatUpgradeResult(result))
    }
    return 0
  } catch (error) {
    const exitCode = Number.isInteger(error?.exitCode) && error.exitCode > 0 ? error.exitCode : 1
    if (jsonRequested) {
      stdout(JSON.stringify({
        ok: false,
        error: {
          code: error?.code || 'upgrade_failed',
          message: error?.message || 'Plugin upgrade failed',
          ...(error?.details || {})
        }
      }, null, 2))
    } else {
      stderr(error?.message || 'Plugin upgrade failed')
    }
    return exitCode
  }
}

function isDirectRun(argv1 = process.argv[1]) {
  if (!argv1) return false
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return resolve(argv1) === fileURLToPath(import.meta.url)
  }
}

if (isDirectRun()) {
  const code = await runCli()
  if (code !== 0) process.exitCode = code
}
