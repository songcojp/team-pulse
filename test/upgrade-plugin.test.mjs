import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  CATALOG_URL,
  DEFAULT_POLL_SEC,
  DEFAULT_TIMEOUT_SEC,
  PLUGIN_KEY,
  REPOSITORY,
  STATUS_URL,
  compareSemver,
  exportVerifiedBackup,
  parseArgs,
  runCli,
  upgradePlugin
} from '../scripts/upgrade-plugin.mjs'
import { marketKey, runtimePaths } from '../worker/paths.mjs'
import { portableStore, unpack } from '../worker/portable.mjs'

function pluginEntry(version, status = 'running') {
  return {
    pluginKey: PLUGIN_KEY,
    name: 'Team Pulse',
    version,
    status,
    source: {
      kind: 'marketplace',
      resolvedCommit: version === '0.20.0'
        ? '589e2f3192055a69ea0428573ba0c6534b78132d'
        : '46bbd1151ebeb09e59328f8aa626d1ae8ffe83eb',
      contentHash: '175c4582855f3ea5e10efd2e25ca5bd379e1c5877c6d29867c5f3822b011689e'
    }
  }
}

function catalogFixture(version, state = 'listed', reasons = []) {
  return {
    catalog: {
      plugins: [
        {
          id: PLUGIN_KEY,
          releases: version ? [{ version, commit: '589e2f3192055a69ea0428573ba0c6534b78132d' }] : []
        }
      ]
    },
    status: {
      repos: {
        [REPOSITORY]: {
          state,
          ref: version ? `v${version}` : null,
          plugins: state === 'listed' ? [PLUGIN_KEY] : [],
          ...(reasons.length ? { reasons } : {})
        }
      }
    }
  }
}

test('already at target version (0.20.0) performs a clean no-op status confirmation', async () => {
  const calls = []
  const result = await upgradePlugin(
    { environment: 'local', version: '0.20.0' },
    {
      runOrca: async (args) => {
        calls.push(args)
        return { plugins: [pluginEntry('0.20.0', 'running')] }
      },
      fetchJson: async () => {
        throw new Error('fetchJson should not be called when already up to date')
      }
    }
  )

  assert.equal(result.ok, true)
  assert.equal(result.status, 'up_to_date')
  assert.equal(result.action, 'none')
  assert.equal(result.installedVersion, '0.20.0')
  assert.equal(result.targetVersion, '0.20.0')
  assert.equal(result.upgraded, false)
  assert.equal(result.restarted, false)
  assert.deepEqual(calls, [['plugin', 'list', '--environment', 'local', '--json']])
  assert.equal(compareSemver('0.20.0', '0.9.9'), 1)
  assert.equal(compareSemver('0.21.0', '0.20.0'), 1)
})

test('immediate orca plugin update upgrade (0.19.1 -> 0.20.0) restarts worker and verifies new version', async () => {
  const calls = []
  let currentVersion = '0.19.1'
  let currentStatus = 'idle'

  const result = await upgradePlugin(
    { environment: 'local', version: '0.20.0' },
    {
      runOrca: async (args) => {
        calls.push(args)
        if (args[1] === 'list') {
          return { plugins: [pluginEntry(currentVersion, currentStatus)] }
        }
        if (args[1] === 'update') {
          currentVersion = '0.20.0'
          return { updated: [PLUGIN_KEY] }
        }
        if (args[1] === 'restart') {
          currentStatus = 'running'
          return { restarted: true }
        }
        throw new Error(`Unexpected command: ${args.join(' ')}`)
      },
      fetchJson: async () => {
        throw new Error('fetchJson should not be called on immediate upgrade')
      }
    }
  )

  assert.equal(result.ok, true)
  assert.equal(result.status, 'upgraded')
  assert.equal(result.previousVersion, '0.19.1')
  assert.equal(result.installedVersion, '0.20.0')
  assert.equal(result.pluginStatus, 'running')
  assert.equal(result.upgraded, true)
  assert.equal(result.restarted, true)
  assert.equal(result.waited, false)
  assert.equal(result.polls, 0)
  assert.deepEqual(calls, [
    ['plugin', 'list', '--environment', 'local', '--json'],
    ['plugin', 'update', PLUGIN_KEY, '--environment', 'local', '--json'],
    ['plugin', 'list', '--environment', 'local', '--json'],
    ['plugin', 'restart', PLUGIN_KEY, '--environment', 'local', '--json'],
    ['plugin', 'list', '--environment', 'local', '--json']
  ])
  assert.ok(calls.every(args => !args.includes('uninstall')))
})

test('catalog indexing lag (0.19.1 on poll 1 -> 0.20.0 on poll 2) waits, updates, and restarts with zero uninstall calls', async () => {
  const calls = []
  const sleeps = []
  const fetched = []
  let installedVersion = '0.19.1'
  let catalogIndexedVersion = '0.19.1'
  let catalogChecks = 0

  const result = await upgradePlugin(
    { environment: 'local', version: '0.20.0', pollSec: 30, timeoutSec: 2100 },
    {
      runOrca: async (args) => {
        calls.push(args)
        if (args[1] === 'list') {
          return { plugins: [pluginEntry(installedVersion, 'running')] }
        }
        if (args[1] === 'update') {
          installedVersion = catalogIndexedVersion
          return { updated: [PLUGIN_KEY] }
        }
        if (args[1] === 'restart') {
          return { restarted: true }
        }
        throw new Error(`Unexpected command: ${args.join(' ')}`)
      },
      fetchJson: async (url, init) => {
        fetched.push({ url, headers: init?.headers })
        if (url === CATALOG_URL) {
          catalogChecks += 1
          if (catalogChecks >= 2) {
            catalogIndexedVersion = '0.20.0'
          }
          return catalogFixture(catalogIndexedVersion).catalog
        }
        if (url === STATUS_URL) {
          return catalogFixture(catalogIndexedVersion).status
        }
        throw new Error(`Unexpected URL: ${url}`)
      },
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    }
  )

  assert.equal(result.ok, true)
  assert.equal(result.status, 'upgraded')
  assert.equal(result.previousVersion, '0.19.1')
  assert.equal(result.installedVersion, '0.20.0')
  assert.equal(result.catalogVersion, '0.20.0')
  assert.equal(result.upgraded, true)
  assert.equal(result.restarted, true)
  assert.equal(result.waited, true)
  assert.equal(result.polls, 2)
  assert.deepEqual(sleeps, [30_000])
  assert.ok(fetched.every(req => req.headers?.['Cache-Control'] === 'no-cache'))
  assert.deepEqual(calls, [
    ['plugin', 'list', '--environment', 'local', '--json'],
    ['plugin', 'update', PLUGIN_KEY, '--environment', 'local', '--json'],
    ['plugin', 'list', '--environment', 'local', '--json'],
    ['plugin', 'update', PLUGIN_KEY, '--environment', 'local', '--json'],
    ['plugin', 'restart', PLUGIN_KEY, '--environment', 'local', '--json'],
    ['plugin', 'list', '--environment', 'local', '--json']
  ])
  assert.ok(calls.every(args => !args.includes('uninstall')))
})

test('handles --no-wait cleanly, times out deterministically, and aborts immediately on rejected catalog state', async () => {
  // 1. --no-wait returns installed, catalog, and target versions cleanly with exit code 0.
  const noWaitLogs = []
  const noWaitCode = await runCli(
    ['--environment', 'local', '--version', '0.20.0', '--no-wait', '--json'],
    {
      stdout: line => noWaitLogs.push(line),
      runOrca: async (args) => {
        assert.ok(!args.includes('uninstall'))
        if (args[1] === 'list') return { plugins: [pluginEntry('0.19.1')] }
        if (args[1] === 'update') return { updated: [] }
        throw new Error(`Unexpected command: ${args.join(' ')}`)
      },
      fetchJson: async (url) => {
        const snap = catalogFixture('0.19.1', 'listed')
        return url === CATALOG_URL ? snap.catalog : snap.status
      },
      sleep: async () => {
        throw new Error('sleep must not run with --no-wait')
      }
    }
  )

  assert.equal(noWaitCode, 0)
  const noWaitPayload = JSON.parse(noWaitLogs.join('\n'))
  assert.equal(noWaitPayload.ok, true)
  assert.equal(noWaitPayload.status, 'pending_catalog')
  assert.equal(noWaitPayload.installedVersion, '0.19.1')
  assert.equal(noWaitPayload.catalogVersion, '0.19.1')
  assert.equal(noWaitPayload.targetVersion, '0.20.0')

  // 2. Timeout handling when catalog remains at 0.19.1 past --timeout-sec.
  const timeoutSleeps = []
  const timeoutLogs = []
  const timeoutCode = await runCli(
    ['--version', '0.20.0', '--timeout-sec', '60', '--poll-sec', '30', '--json'],
    {
      stdout: line => timeoutLogs.push(line),
      runOrca: async (args) => {
        assert.ok(!args.includes('uninstall'))
        if (args[1] === 'list') return { plugins: [pluginEntry('0.19.1')] }
        if (args[1] === 'update') return { updated: [] }
        throw new Error(`Unexpected command: ${args.join(' ')}`)
      },
      fetchJson: async (url) => {
        const snap = catalogFixture('0.19.1', 'listed')
        return url === CATALOG_URL ? snap.catalog : snap.status
      },
      sleep: async (ms) => {
        timeoutSleeps.push(ms)
      }
    }
  )

  assert.equal(timeoutCode, 1)
  assert.deepEqual(timeoutSleeps, [30_000, 30_000])
  const timeoutPayload = JSON.parse(timeoutLogs.join('\n'))
  assert.equal(timeoutPayload.ok, false)
  assert.equal(timeoutPayload.error.code, 'catalog_timeout')
  assert.equal(timeoutPayload.error.polls, 3)

  // 3. Rejected catalog state aborts immediately without sleeping or uninstalling.
  const rejectedLogs = []
  const rejectedCode = await runCli(
    ['--version', '0.20.0', '--wait', '--json'],
    {
      stdout: line => rejectedLogs.push(line),
      runOrca: async (args) => {
        assert.ok(!args.includes('uninstall'))
        if (args[1] === 'list') return { plugins: [pluginEntry('0.19.1')] }
        if (args[1] === 'update') return { updated: [] }
        throw new Error(`Unexpected command: ${args.join(' ')}`)
      },
      fetchJson: async (url) => {
        const snap = catalogFixture('0.19.1', 'rejected', [
          { category: 'validation', detail: 'manifest validation failed' }
        ])
        return url === CATALOG_URL ? snap.catalog : snap.status
      },
      sleep: async () => {
        throw new Error('sleep must not run when catalog rejects listing')
      }
    }
  )

  assert.equal(rejectedCode, 1)
  const rejectedPayload = JSON.parse(rejectedLogs.join('\n'))
  assert.equal(rejectedPayload.ok, false)
  assert.equal(rejectedPayload.error.code, 'catalog_rejected')
  assert.match(rejectedPayload.error.message, /manifest validation failed/)
})

test('exports verified --backup before update, handles missing plugin non-destructively, and respects --dry-run', async t => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'pulse-upgrade-'))
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }))

  // Seed real marketplace plugin storage so exportVerifiedBackup produces and validates a real bundle.
  const marketPaths = runtimePaths(join(tempRoot, 'plugins', marketKey, 'a'.repeat(64)), {})
  const storageDir = join(tempRoot, 'plugins-data', marketKey)
  const storageFile = join(storageDir, 'storage.json')
  mkdirSync(storageDir, { recursive: true })
  writeFileSync(storageFile, JSON.stringify({}))
  const store = portableStore(
    {
      async get(key) {
        return JSON.parse(readFileSync(storageFile, 'utf8'))[key] ?? null
      },
      async set(key, value) {
        const existing = JSON.parse(readFileSync(storageFile, 'utf8'))
        writeFileSync(storageFile, JSON.stringify({ ...existing, [key]: value }))
      }
    },
    marketPaths
  )
  await store.set('board.v1', { ownerName: 'UpgradeTest', theme: 'dark' })

  const backupFile = join(tempRoot, 'backups', 'pre-upgrade.json')
  const sequence = []
  let liveVersion = '0.19.1'

  const upgraded = await upgradePlugin(
    { environment: 'local', version: '0.20.0', backup: backupFile },
    {
      backup: (target) => {
        sequence.push('backup')
        return exportVerifiedBackup(target, {
          pluginKey: marketKey,
          env: { ...process.env, ORCA_USER_DATA_PATH: tempRoot, TEAM_PULSE_CONFIG_DIR: '' }
        })
      },
      runOrca: async (args) => {
        sequence.push(args[1])
        if (args[1] === 'list') return { plugins: [pluginEntry(liveVersion, 'running')] }
        if (args[1] === 'update') {
          assert.equal(existsSync(backupFile), true, 'backup file must exist before update executes')
          liveVersion = '0.20.0'
          return { updated: [PLUGIN_KEY] }
        }
        if (args[1] === 'restart') return { restarted: true }
        throw new Error(`Unexpected command: ${args.join(' ')}`)
      }
    }
  )

  assert.equal(upgraded.ok, true)
  assert.equal(upgraded.backupPath, backupFile)
  assert.deepEqual(sequence, ['list', 'backup', 'update', 'list', 'restart', 'list'])
  assert.equal(unpack(JSON.parse(readFileSync(backupFile, 'utf8'))).board.ownerName, 'UpgradeTest')

  // Missing plugin: returns non-destructive install command without touching unrelated plugins.
  const missingCalls = []
  const missingResult = await upgradePlugin(
    { environment: 'sjk-MagicX', version: '0.20.0' },
    {
      runOrca: async (args) => {
        missingCalls.push(args)
        return {
          plugins: [{ pluginKey: 'stablyai.orca-docx', version: '2.0.1', status: 'idle' }]
        }
      }
    }
  )
  assert.equal(missingResult.ok, true)
  assert.equal(missingResult.status, 'not_installed')
  assert.equal(missingResult.installed, false)
  assert.equal(missingResult.installCommand, 'orca plugin install songcojp.pulse --environment sjk-MagicX')
  assert.deepEqual(missingCalls, [['plugin', 'list', '--environment', 'sjk-MagicX', '--json']])

  // --dry-run skips backup write, update, and restart.
  const dryBackupFile = join(tempRoot, 'backups', 'dry-run.json')
  const dryCalls = []
  const dryResult = await upgradePlugin(
    { environment: 'local', version: '0.20.0', backup: dryBackupFile, dryRun: true },
    {
      backup: () => {
        throw new Error('backup must not run during --dry-run')
      },
      runOrca: async (args) => {
        dryCalls.push(args)
        if (args[1] === 'list') return { plugins: [pluginEntry('0.19.1', 'running')] }
        throw new Error(`Mutating command must not run during --dry-run: ${args.join(' ')}`)
      }
    }
  )
  assert.equal(dryResult.ok, true)
  assert.equal(dryResult.status, 'dry_run')
  assert.equal(dryResult.dryRun, true)
  assert.equal(dryResult.upgraded, false)
  assert.equal(existsSync(dryBackupFile), false)
  assert.deepEqual(dryCalls, [['plugin', 'list', '--environment', 'local', '--json']])

  // Argument parser defaults and flags.
  const parsed = parseArgs(['--environment', 'local', '--version', 'v0.20.0', '--no-wait', '--dry-run', '--json'])
  assert.equal(parsed.version, '0.20.0')
  assert.equal(parsed.wait, false)
  assert.equal(parsed.dryRun, true)
  assert.equal(parsed.json, true)
  assert.equal(parsed.timeoutSec, DEFAULT_TIMEOUT_SEC)
  assert.equal(parsed.pollSec, DEFAULT_POLL_SEC)
})
