import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import activate from '../worker/index.mjs'
import { localMetadata } from '../worker/local.mjs'
import { mergeWork } from '../worker/work.mjs'
import { readFiles, validate } from '../worker/profile.mjs'
import {
  LOW_MEMORY_THRESHOLD_MB,
  ORCA_BINDING_ENV_VARS,
  RECLAIMABLE_WORKERS_CAP,
  buildQuotasSnapshot,
  buildSanitizedLinks,
  buildWorktreesSnapshot,
  classifyWorkerPool,
  createRuntimeCollector,
  effectivePoolCap,
  parseAgyUsage,
  parsePrRef,
  quotaBand,
  readCodexQuota,
  readCreditFlags,
  readLocalHostMemory,
  readLocalLocks,
  redactText,
  sanitizeFileLabel,
  sanitizeItemLink,
  sanitizeUrl,
  shortenHomePath,
  stripOrcaBindingEnv,
  summarizeWorkers
} from '../worker/runtime-states.mjs'

const demo = validate(readFiles('examples/demo'))

test('paired probes return immediately on cold and expired reads, cache results and notify once per flight', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let clock = 1_000_000
  let updates = 0
  const calls = []
  let remoteOnline = false
  let failRemoteAgentList = false

  const execOrca = async (args, opts = {}) => {
    calls.push({ args, environment: opts.environment, timeoutMs: opts.timeoutMs, stripBindingEnv: Boolean(opts.stripBindingEnv) })
    if (args[0] === 'environment' && args[1] === 'list') {
      assert.equal(opts.environment, null, 'environment list must omit --environment local')
      return {
        environments: [
          { id: 'env-magicx', name: 'sjk-MagicX', hostPlatform: 'linux', lastUsedAt: 900_000 }
        ]
      }
    }
    if (args[0] === 'orchestration' && args[1] === 'worker-list') {
      assert.equal(opts.stripBindingEnv, true)
      return { workers: [], scope: { source: 'all' } }
    }
    if (args[0] === 'worktree' && args[1] === 'ps') {
      return { worktrees: [] }
    }
    if (args[0] === 'status' && opts.environment === 'env-magicx') {
      await new Promise(resolve => setTimeout(resolve, 2500))
      if (!remoteOnline) throw Object.assign(Error('offline'), { code: 'remote_runtime_unavailable' })
      return { runtime: { state: 'ready' } }
    }
    if (args[0] === 'bot' && opts.environment === 'env-magicx') {
      return { bots: [{ id: 'rb1', name: 'Remote Bot' }, { id: 'rb2', name: 'Remote Bot 2' }], truncated: false }
    }
    if (args[0] === 'agent' && opts.environment === 'env-magicx') {
      if (failRemoteAgentList) throw Object.assign(Error('timeout'), { code: 'timeout' })
      return { agents: [{ state: 'working' }, { state: 'done' }, { state: 'blocked' }], truncated: false }
    }
    throw Error(`Unexpected call: ${JSON.stringify(args)}`)
  }

  const collector = createRuntimeCollector({
    execOrca,
    execAgy: () => new Promise(() => {}), // Isolate host notifications.
    onBackgroundUpdate: () => { updates++ },
    codexHome: '',
    geminiHome: '',
    tmpDirs: [],
    now: () => clock,
    os: {
      hostname: () => 'Song-JP',
      freemem: () => 4096 * 1048576,
      totalmem: () => 16384 * 1048576,
      homedir: () => 'C:\\Users\\tester',
      tmpdir: () => tmpdir()
    }
  })

  const read = () => collector.collect({ bots: [{ id: 'b1' }] })
  async function refresh(previous) {
    const before = updates
    const start = performance.now()
    const first = await read()
    const second = await read()
    const elapsed = performance.now() - start
    assert.ok(elapsed < 250, `two reads took ${elapsed} ms`)
    assert.equal(first.hosts[0].botCount, 1)
    assert.deepEqual(first.hosts[1], previous)
    assert.deepEqual(second.hosts[1], previous)
    assert.equal(calls.filter(c => c.args[0] === 'status').length, before + 1)
    assert.equal(updates, before)
    clock += 2500
    t.mock.timers.tick(2500)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(updates, before + 1)
    return read()
  }

  const snap1 = await refresh({
    hostId: 'env-magicx', name: 'sjk-MagicX', kind: 'paired', platform: 'linux',
    status: 'unknown', errorCode: 'probing', lastSeenAt: 900_000,
    botCount: 0, activeCount: 0, memory: null, locks: [{ resource: 'host', state: 'unknown' }]
  })
  assert.equal(snap1.hosts.length, 2)
  assert.equal(snap1.hosts[0].hostId, 'local')
  assert.equal(snap1.hosts[0].name, 'Song-JP')
  assert.equal(snap1.hosts[0].status, 'online')
  assert.equal(snap1.hosts[0].memory.lowMemory, false)
  assert.deepEqual(snap1.hosts[1], {
    hostId: 'env-magicx',
    name: 'sjk-MagicX',
    kind: 'paired',
    platform: 'linux',
    status: 'offline',
    lastSeenAt: 900_000,
    errorCode: 'remote_runtime_unavailable',
    botCount: 0,
    activeCount: 0,
    memory: null,
    locks: [{ resource: 'host', state: 'unknown' }]
  })
  assert.equal(calls.filter(c => c.args[0] === 'status').length, 1)
  assert.equal(calls.find(c => c.args[0] === 'status').timeoutMs, 2500)
  assert.equal(calls.find(c => c.args[0] === 'environment').environment, null)

  // 2. Within 45s circuit window -> 0 additional status probes!
  clock += 44_999
  const snap2 = await read()
  assert.equal(snap2.hosts[0].status, 'online')
  assert.equal(snap2.hosts[1].status, 'offline')
  assert.equal(calls.filter(c => c.args[0] === 'status').length, 1)

  // 3. After 45s expires -> re-probes and comes online.
  remoteOnline = true
  clock++
  const snap3 = await refresh(snap2.hosts[1])
  assert.equal(calls.filter(c => c.args[0] === 'status').length, 2)
  assert.equal(snap3.hosts[1].status, 'online')
  assert.equal(snap3.hosts[1].botCount, 2)
  assert.equal(snap3.hosts[1].activeCount, 2)
  assert.equal(snap3.hosts[1].lastSeenAt, clock)
  assert.deepEqual(snap3.hosts[1].locks, [{ resource: 'host', state: 'unknown' }])

  // 4. Online cache expires after 15s; partial remote failure marks degraded while preserving lastSeenAt.
  clock += 14_999
  assert.deepEqual((await read()).hosts[1], snap3.hosts[1])
  assert.equal(calls.filter(c => c.args[0] === 'status').length, 2)
  clock++
  failRemoteAgentList = true
  const snap4 = await refresh(snap3.hosts[1])
  assert.equal(snap4.hosts[1].status, 'degraded')
  assert.equal(snap4.hosts[1].botCount, 2)
  assert.equal(snap4.hosts[1].activeCount, 0)
  assert.equal(snap4.hosts[1].errorCode, 'timeout')

  // 5. Going offline again keeps lastKnownOnline timestamp.
  const onlineTs = snap4.hosts[1].lastSeenAt
  clock += 15_000
  remoteOnline = false
  const snap5 = await refresh(snap4.hosts[1])
  assert.equal(snap5.hosts[1].status, 'offline')
  assert.equal(snap5.hosts[1].lastSeenAt, onlineTs)
})

test('slow local CLI refresh preserves rows when local and peer caches expire together', async () => {
  let clock = 1000
  let workerCalls = 0
  let updates = 0
  const workers = Promise.withResolvers()
  const peer = Promise.withResolvers()
  const collector = createRuntimeCollector({
    now: () => clock, codexHome: '', geminiHome: '', tmpDirs: [],
    onBackgroundUpdate: () => { updates++ },
    execAgy: () => new Promise(() => {}),
    execOrca: async args => {
      if (args[0] === 'environment') return { environments: [{ id: 'peer' }] }
      if (args[0] === 'status') {
        if (clock > 1000) return peer.promise
        throw Error('offline')
      }
      if (args[0] === 'orchestration') {
        if (++workerCalls > 1) return workers.promise
        return { workers: [{ dispatchId: 'cached', state: 'ready', liveness: 'live', outcome: 'in_progress' }] }
      }
      return { worktrees: [], bots: [], agents: [] }
    }
  })
  const read = () => collector.collect({ bots: [{ id: 'local' }] })
  await read()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(updates, 1)
  clock += 45_000
  for (const snap of [await read(), await read()]) {
    assert.equal(snap.hosts[0].botCount, 1)
    assert.equal(snap.hosts[1].status, 'offline')
    assert.ok(snap.workerLookup.has('cached'))
  }
  assert.equal(workerCalls, 2)
  workers.resolve({ workers: [] })
  peer.resolve({})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(updates, 3)
  const refreshed = await read()
  assert.equal(refreshed.hosts[1].status, 'online')
  assert.equal(refreshed.workerLookup.size, 0)
})

test('stripOrcaBindingEnv, bounded worker-list pagination, liveness/outcome enrichment, and reclaimable cap', async () => {
  const dirtyEnv = {
    PATH: '/bin',
    ORCA_CLI_COMMAND: '/custom/orca',
    ORCA_USER_DATA_PATH: '/data',
    ...Object.fromEntries(ORCA_BINDING_ENV_VARS.map(k => [k, 'bound-val']))
  }
  const cleanEnv = stripOrcaBindingEnv(dirtyEnv)
  assert.equal(cleanEnv.PATH, '/bin')
  assert.equal(cleanEnv.ORCA_CLI_COMMAND, '/custom/orca')
  assert.equal(cleanEnv.ORCA_USER_DATA_PATH, '/data')
  for (const k of ORCA_BINDING_ENV_VARS) assert.equal(Object.hasOwn(cleanEnv, k), false)

  const pageCalls = []
  const reclaimableBatch = Array.from({ length: 24 }, (_, i) => ({
    dispatchId: `ctx_rec_${i}`,
    taskId: `task_rec_${i}`,
    state: 'succeeded',
    liveness: 'exited',
    agent: i % 2 === 0 ? 'antigravity/gemini-pro-orchestrator-neon' : 'codex/gpt-6.3-astra',
    terminalState: 'reclaimable',
    workspace: `C:\\Users\\songc\\orca\\workspaces\\repo\\wt-${i}`,
    host: 'local'
  }))

  const collector = createRuntimeCollector({
    execOrca: async (args, opts = {}) => {
      if (args[0] === 'environment') return { environments: [] }
      if (args[0] === 'worktree') return { worktrees: [] }
      if (args[0] === 'orchestration' && args[1] === 'worker-list') {
        pageCalls.push({ args, stripBindingEnv: opts.stripBindingEnv })
        if (!args.includes('--cursor')) {
          return {
            scope: { source: 'all' },
            nextCursor: 'cursor-page-2',
            workers: [
              {
                dispatchId: 'w-live',
                taskId: 't-live',
                state: 'ready',
                outcome: 'in_progress',
                liveness: 'live',
                agent: 'antigravity/gemini-pro-orchestrator-neon',
                terminalState: 'active',
                workspace: 'repo:w1',
                host: 'local'
              },
              {
                dispatchId: 'w-claude',
                taskId: 't-claude',
                state: 'ready',
                outcome: 'in_progress',
                liveness: 'live',
                agent: 'antigravity/claude-sonnet-5-5',
                terminalState: 'active',
                workspace: 'repo:w1',
                host: 'local'
              },
              {
                dispatchId: 'w-codex',
                taskId: 't-codex',
                state: 'ready',
                outcome: 'in_progress',
                liveness: 'live',
                agent: 'codex/gpt-6.3-astra',
                terminalState: 'active',
                workspace: 'repo:w2',
                host: 'local'
              },
              {
                dispatchId: 'w-pi',
                taskId: 't-pi',
                state: 'ready',
                outcome: 'in_progress',
                liveness: 'live',
                agent: 'pi/google-ai-ultra/gemini-4-neon',
                terminalState: 'active',
                workspace: 'repo:w3',
                host: 'local'
              }
            ]
          }
        }
        return {
          scope: { source: 'all' },
          nextCursor: 'cursor-page-3-must-not-follow',
          workers: [
            ...reclaimableBatch,
            {
              dispatchId: 'w-retained',
              taskId: 't-retained',
              state: 'stopped',
              liveness: 'exited',
              agent: 'codex/gpt-6.2-sol',
              terminalState: 'retained',
              workspace: 'repo:w4',
              host: 'local'
            }
          ]
        }
      }
      throw Error('unexpected')
    },
    execAgy: async () => ({ command: { data: { groups: [] } } }),
    codexHome: '',
    geminiHome: '',
    tmpDirs: []
  })

  const snap = await collector.collect({ bots: [{ id: 'b1' }], agents: [], workspaces: [] })
  assert.equal(pageCalls.length, 2, 'must stop at 2 pages even when nextCursor remains')
  assert.ok(pageCalls.every(c => c.stripBindingEnv === true))
  assert.equal(snap.quotas.activeTotal, 4)
  assert.deepEqual(snap.quotas.pools.G.active, 1)
  assert.deepEqual(snap.quotas.pools.T.active, 1)
  assert.deepEqual(snap.quotas.pools.O.active, 1)
  assert.deepEqual(snap.quotas.pools.P.active, 1)
  assert.equal(snap.quotas.reclaimableCount, 24)
  assert.equal(snap.quotas.reclaimableWorkers.length, RECLAIMABLE_WORKERS_CAP)
  assert.ok(!snap.quotas.reclaimableWorkers[0].workspace.includes('C:\\Users\\songc'))
  assert.equal(snap.hosts[0].reclaimableCount, 24)
  assert.deepEqual(snap.hosts[0].locks.find(l => l.resource === 'terminals'), {
    resource: 'terminals',
    state: 'held',
    activeCount: 4,
    reclaimableCount: 24
  })
  assert.equal(snap.workerLookup.get('w-retained').terminalState, null)
  assert.equal(snap.workerLookup.get('w-retained').outcome, 'stopped')
  assert.equal(snap.workerLookup.get('ctx_rec_0').terminalState, 'reclaimable')
  assert.equal(snap.workerLookup.get('ctx_rec_0').outcome, 'succeeded')

  const merged = mergeWork(
    {
      items: [],
      workers: [
        { id: 'w-live', taskId: 't-db', creator: 's-home', session: 's-live', status: 'dispatched', state: 'ready', workspace: 'repo:w1', title: 'Live', updatedAt: 10 },
        { id: 'ctx_rec_0', taskId: 't-db2', creator: 's-home', session: 's-rec', status: 'completed', state: 'succeeded', workspace: 'repo:w2', title: 'Rec', updatedAt: 20 },
        { id: 'w-abn', taskId: 't-abn', creator: 's-home', session: 's-abn', status: 'failed', state: 'abandoned', workspace: 'repo:w3', title: 'Abn', updatedAt: 30, dbReleaseState: 'released' }
      ],
      sessions: [{ session_id: 's-home', workspace: 'folder:f1' }]
    },
    [{ id: 'b1', folder: 'f1' }],
    [],
    {},
    [],
    new Map(),
    { workerLookup: snap.workerLookup, worktreeById: new Map([['repo:w1', { repo: 'pulse', branch: 'main', liveTerminalCount: 2, isMainWorktree: true }]]) }
  )
  const byId = new Map(merged.map(r => [r.id, r]))
  assert.equal(byId.get('dispatch:w-live').dispatchId, 'w-live')
  assert.equal(byId.get('dispatch:w-live').taskId, 't-live')
  assert.equal(byId.get('dispatch:w-live').rawDispatchState, 'ready')
  assert.equal(byId.get('dispatch:w-live').outcome, 'in_progress')
  assert.equal(byId.get('dispatch:w-live').liveness, 'live')
  assert.equal(byId.get('dispatch:w-live').terminalState, 'active')
  assert.deepEqual(byId.get('dispatch:w-live').worktreeMeta, { repo: 'pulse', branch: 'main', liveTerminalCount: 2, isMainWorktree: true })
  assert.equal(byId.get('dispatch:ctx_rec_0').terminalState, 'reclaimable')
  assert.equal(byId.get('dispatch:ctx_rec_0').outcome, 'succeeded')
  assert.equal(byId.get('dispatch:ctx_rec_0').state, 'done')
  assert.equal(byId.get('dispatch:ctx_rec_0').failed, false)
  assert.equal(byId.get('dispatch:w-abn').state, 'done')
  assert.equal(byId.get('dispatch:w-abn').failed, true)
  assert.equal(byId.get('dispatch:w-abn').outcome, 'failed')
  assert.equal(byId.get('dispatch:w-abn').terminalState, 'released')
  assert.deepEqual(JSON.parse(JSON.stringify(merged)), merged)
})

test('secret redaction, URL sanitization, unsafe scheme blocking, sensitive file masking, and PR parsing', () => {
  // Credentials and sensitive query params
  const u1 = sanitizeUrl('https://alice:hunter2@example.com/hook?token=abc123&page=2&api_key=xyz&signature=s1&code=c1&session=ses_secret_99')
  assert.equal(u1.redacted, true)
  assert.equal(u1.url.includes('alice'), false)
  assert.equal(u1.url.includes('hunter2'), false)
  assert.equal(u1.url.includes('abc123'), false)
  assert.equal(u1.url.includes('xyz'), false)
  assert.equal(u1.url.includes('s1'), false)
  assert.equal(u1.url.includes('c1'), false)
  assert.equal(u1.url.includes('ses_secret_99'), false)
  assert.ok(u1.url.includes('token=[redacted]'))
  assert.ok(u1.url.includes('page=2'))
  assert.ok(u1.url.includes('api_key=[redacted]'))
  assert.ok(u1.url.includes('session=[redacted]'))

  // Inline token patterns
  const inline = redactText('sk-proj12345678 ghp_1234567890abcdef github_pat_1234567890abcdef eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.sig123456 Bearer mySecretToken99 orca://pair?code=pair123')
  assert.equal(inline.redacted, true)
  for (const leaked of ['sk-proj12345678', 'ghp_1234567890abcdef', 'github_pat_1234567890abcdef', 'eyJhbGciOiJIUzI1NiJ9', 'mySecretToken99', 'pair123']) {
    assert.equal(inline.text.includes(leaked), false, `leaked: ${leaked}`)
  }

  // Unsafe schemes
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'orca://pair?code=secret999',
    'file:///C:/Users/songc/secret.txt'
  ]) {
    const res = sanitizeUrl(bad)
    assert.equal(res.url, null, bad)
    assert.equal(res.redacted, true, bad)
  }

  // Sensitive file masking (never touches disk)
  for (const sensitive of [
    'C:\\Projects\\skill2app-next\\.security-key',
    '/home/sjk/app/.env.production',
    '~/.ssh/id_rsa',
    '/home/john/.ssh/id_ed25519',
    'C:\\cfg\\credentials.json',
    '/tmp/secret.yaml',
    '/tmp/token.txt'
  ]) {
    const f = sanitizeFileLabel(sensitive)
    assert.deepEqual(f, { label: '[sensitive file]', ref: '[sensitive file]', url: null, redacted: true })
  }

  const safeFile = sanitizeFileLabel('C:\\Users\\songc\\AppData\\Roaming\\Orca\\scratch\\report.md', 'C:\\Users\\songc')
  assert.equal(safeFile.url, null)
  assert.equal(safeFile.redacted, false)
  assert.ok(safeFile.label.endsWith('scratch/report.md'))

  assert.deepEqual(parsePrRef('songcojp/team-pulse#17'), {
    repo: 'songcojp/team-pulse',
    prNumber: 17,
    prKey: 'github.com/songcojp/team-pulse#17',
    url: 'https://github.com/songcojp/team-pulse/pull/17'
  })
  assert.equal(parsePrRef('https://github.com/songcojp/chaos-cat/pull/9').prKey, 'github.com/songcojp/chaos-cat#9')

  // Ordering & 12-link cap & dedup
  const many = [
    { kind: 'dispatch', ref: 'd1' },
    { kind: 'file', ref: 'C:\\a\\b\\c\\doc.md' },
    { kind: 'automation', ref: 'auto-1' },
    { kind: 'url', ref: 'https://example.com/1' },
    { kind: 'pr', ref: 'songcojp/team-pulse#17' },
    { kind: 'pr', ref: 'https://github.com/songcojp/team-pulse/pull/17' },
    ...Array.from({ length: 12 }, (_, i) => ({ kind: 'url', ref: `https://example.com/extra/${i}` }))
  ]
  const links = buildSanitizedLinks(many, { 'github.com/songcojp/team-pulse#17': { checkState: 'success', url: 'https://github.com/songcojp/team-pulse/pull/17' } })
  assert.equal(links.length, 12)
  assert.equal(links[0].kind, 'pr')
  assert.equal(links[0].checkState, 'success')
  assert.equal(links[1].kind, 'url')
  assert.ok(links.every((l, i) => !(i > 0 && l.kind === 'pr')))
})

test('full item_links SQLite enrichment preserves dispatch ownership and merges PR watch/check tables', t => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-links-'))
  mkdirSync(join(root, 'profiles/local-default'), { recursive: true })

  const itemsDb = new DatabaseSync(join(root, 'bot-items.sqlite'))
  const orchDb = new DatabaseSync(join(root, 'orchestration.db'))
  const sessDb = new DatabaseSync(join(root, 'agent-session-domain.db'))
  const ghDb = new DatabaseSync(join(root, 'profiles/local-default/orca-github-cache.db'))
  t.after(() => {
    itemsDb.close()
    orchDb.close()
    sessDb.close()
    ghDb.close()
    rmSync(root, { recursive: true, force: true })
  })

  const now = Date.now()
  itemsDb.exec(`
    CREATE TABLE items(uid TEXT, number INTEGER, owner_bot_id TEXT, chat_id TEXT, status TEXT, title TEXT, last_activity_at INTEGER, closed_at INTEGER);
    CREATE TABLE item_links(item_uid TEXT, kind TEXT, ref TEXT, added_event INTEGER);
    CREATE TABLE bot_pr_watches(bot_id TEXT, pr_subject TEXT, item_uid TEXT, data TEXT);
  `)
  itemsDb.prepare('INSERT INTO items VALUES(?,?,?,?,?,?,?,?)').run('u1', 897, 'b1', 's-home', 'working', 'Five states', now, null)
  const insLink = itemsDb.prepare('INSERT INTO item_links VALUES(?,?,?,?)')
  insLink.run('u1', 'dispatch', 'w1', 1)
  insLink.run('u1', 'file', 'C:\\Projects\\skill2app-next\\.security-key', 2)
  insLink.run('u1', 'automation', 'auto-uuid-1', 3)
  insLink.run('u1', 'url', 'https://example.com/doc?token=secret123&ok=1', 4)
  insLink.run('u1', 'pr', 'songcojp/team-pulse#17', 5)
  insLink.run('u1', 'pr', 'songcojp/chaos-cat#9', 6)
  insLink.run('u1', 'pr', 'songcojp/other#3', 7)
  insLink.run('u1', 'pr', 'songcojp/watch#5', 8)
  itemsDb.prepare('INSERT INTO bot_pr_watches VALUES(?,?,?,?)').run(
    'b1',
    'songcojp/watch#5',
    'u1',
    JSON.stringify({ state: 'open', checksStatus: 'failed', url: 'https://github.com/songcojp/watch/pull/5' })
  )

  orchDb.exec(`
    CREATE TABLE tasks(id TEXT, task_title TEXT, display_name TEXT);
    CREATE TABLE dispatch_contexts(id TEXT, task_id TEXT, creator_orca_session_id TEXT, assignee_orca_session_id TEXT, creator_dispatch_id TEXT, status TEXT, completed_at TEXT, progress_updated_at TEXT, created_at TEXT, host_scope TEXT);
    CREATE TABLE worker_dispatches(dispatch_id TEXT, worktree_id TEXT, state TEXT, updated_at TEXT, start_options TEXT);
    CREATE TABLE worker_terminal_resources(owner_dispatch_id TEXT, release_state TEXT);
  `)
  orchDb.prepare('INSERT INTO tasks VALUES(?,?,?)').run('t1', 'Build collectors', 't1')
  orchDb.prepare('INSERT INTO dispatch_contexts VALUES(?,?,?,?,?,?,?,?,?,?)').run('w1', 't1', 's-home', 's-w1', null, 'dispatched', null, null, new Date(now).toISOString(), '{}')
  orchDb.prepare('INSERT INTO worker_dispatches VALUES(?,?,?,?,?)').run('w1', 'repo:pulse', 'ready', new Date(now).toISOString(), '{"agent":"antigravity"}')

  sessDb.exec(`
    CREATE TABLE agent_session_records(session_id TEXT, record_json TEXT);
    CREATE TABLE pr_check_events(id INTEGER PRIMARY KEY, pr_key TEXT, verdict TEXT, is_current_head INTEGER, observed_at INTEGER);
    CREATE TABLE pr_pending_heads(pr_key TEXT, first_seen_at INTEGER, moved_at INTEGER, expires_at INTEGER);
    CREATE TABLE pr_check_contexts(pr_key TEXT, last_state TEXT);
  `)
  sessDb.prepare('INSERT INTO agent_session_records VALUES(?,?)').run('s-home', JSON.stringify({ location: { workspaceId: 'folder:f1' }, provider: 'antigravity' }))
  sessDb.prepare('INSERT INTO pr_check_events VALUES(?,?,?,?,?)').run(1, 'github.com/songcojp/team-pulse#17', 'success', 1, now - 1000)
  sessDb.prepare('INSERT INTO pr_pending_heads VALUES(?,?,?,?)').run('github.com/songcojp/chaos-cat#9', now - 500, null, now + 60_000)

  ghDb.exec('CREATE TABLE rows(key TEXT, seq INTEGER, value TEXT)')
  ghDb.prepare('INSERT INTO rows VALUES(?,?,?)').run(
    'pr\0x::branch',
    1,
    JSON.stringify({ data: { number: 3, state: 'open', url: 'https://github.com/songcojp/other/pull/3', checksSummary: { state: 'passed' } } })
  )

  const wl = localMetadata(root).workload([{ id: 'b1' }], now)
  assert.equal(wl.itemLinks.length, 8)
  assert.equal(wl.prStatus['github.com/songcojp/team-pulse#17'].checkState, 'success')
  assert.equal(wl.prStatus['github.com/songcojp/chaos-cat#9'].checkState, 'pending')
  assert.equal(wl.prStatus['github.com/songcojp/other#3'].checkState, 'success')
  assert.equal(wl.prStatus['github.com/songcojp/watch#5'].checkState, 'failure')

  const merged = mergeWork(wl, [{ id: 'b1', folder: 'f1' }], [], {}, [], new Map())
  const itemRow = merged.find(r => r.id === 'item:u1')
  const workerRow = merged.find(r => r.id === 'dispatch:w1')
  assert.equal(workerRow.botId, 'b1')
  assert.equal(workerRow.number, 897)
  assert.equal(itemRow.links.length, 8)
  assert.equal(workerRow.links.length, 8)
  assert.deepEqual(itemRow.links.map(l => l.kind), ['pr', 'pr', 'pr', 'pr', 'url', 'automation', 'file', 'dispatch'])
  const fileLink = itemRow.links.find(l => l.kind === 'file')
  assert.equal(fileLink.label, '[sensitive file]')
  assert.equal(fileLink.redacted, true)
  const urlLink = itemRow.links.find(l => l.kind === 'url')
  assert.equal(urlLink.url.includes('secret123'), false)
  assert.equal(urlLink.redacted, true)
})

test('worktrees snapshot merges workspace.list and worktree ps, drops prompts, checks RAM threshold and read-only locks', t => {
  const lockDir = mkdtempSync(join(tmpdir(), 'pulse-lock-'))
  t.after(() => rmSync(lockDir, { recursive: true, force: true }))

  // Missing lock file must remain missing (never created).
  const freeLocks = readLocalLocks({ tmpDirs: [lockDir], activeCount: 2, reclaimableCount: 0 })
  assert.equal(existsSync(join(lockDir, 'heavy-test.lock')), false)
  assert.deepEqual(freeLocks, [
    { resource: 'heavy-test.lock', state: 'free', updatedAt: null },
    { resource: 'terminals', state: 'free', activeCount: 2, reclaimableCount: 0 }
  ])

  const lockFile = join(lockDir, 'heavy-test.lock')
  writeFileSync(lockFile, '')
  const heldLocks = readLocalLocks({ tmpDirs: [lockDir], activeCount: 2, reclaimableCount: 1 })
  assert.equal(heldLocks[0].state, 'held')
  assert.equal(typeof heldLocks[0].updatedAt, 'number')
  assert.equal(heldLocks[1].state, 'held')

  const lowMem = readLocalHostMemory({
    freemem: () => (LOW_MEMORY_THRESHOLD_MB - 1) * 1048576,
    totalmem: () => 16384 * 1048576
  })
  assert.equal(lowMem.lowMemory, true)
  assert.equal(lowMem.thresholdMb, 1536)

  const okMem = readLocalHostMemory({
    freemem: () => LOW_MEMORY_THRESHOLD_MB * 1048576,
    totalmem: () => 16384 * 1048576
  })
  assert.equal(okMem.lowMemory, false)

  const { worktrees, worktreeById } = buildWorktreesSnapshot({
    workspaces: [
      { id: 'repo:main', project: 'team-pulse', path: 'C:\\Users\\songc\\orca\\pulse', branch: 'main', isMainWorktree: true, kind: 'git' },
      { id: 'ssh:remote', project: 'remote', hostId: 'sjk-MagicX' }
    ],
    psWorktrees: [
      { worktreeId: 'repo:main', repo: 'team-pulse', path: 'C:\\Users\\songc\\orca\\pulse', branch: 'main', isMainWorktree: true, liveTerminalCount: 3, status: 'active', agents: [{ prompt: 'SECRET_PROMPT' }] },
      { worktreeId: 'repo:child', repo: 'team-pulse', path: 'C:\\Users\\songc\\orca\\workspaces\\pulse-897', branch: 'songcojp/pulse-897-states', isMainWorktree: false, liveTerminalCount: 1, status: 'active' }
    ],
    activeByWorktree: new Map([['repo:child', 2]]),
    homeDir: 'C:\\Users\\songc'
  })
  assert.equal(worktrees.length, 2)
  assert.equal(worktrees[0].worktreeId, 'repo:child')
  assert.equal(worktrees[0].activeDispatchCount, 2)
  assert.equal(worktrees[0].pathLabel, '~/orca/workspaces/pulse-897')
  assert.equal(JSON.stringify(worktrees).includes('SECRET_PROMPT'), false)
  assert.equal(worktreeById.get('repo:main').liveTerminalCount, 3)
  assert.equal(shortenHomePath('/home/sjk/Projects/app'), '~/Projects/app')
})

test('G/O/T/P quotas: bands, caps, disabled P, Codex 64KiB tail reader, boolean-only credit flags, non-blocking agy', async t => {
  // Band & cap thresholds
  const checks = [
    ['G', 0, 'empty', 0],
    ['G', 14.9, 'critical', 1],
    ['G', 15, 'low', 4],
    ['G', 39.9, 'low', 4],
    ['G', 40, 'ok', 18],
    ['G', null, 'unknown', 0],
    ['T', 0, 'empty', 0],
    ['T', 14.9, 'critical', 1],
    ['T', 15, 'low', 2],
    ['T', 39.9, 'low', 2],
    ['T', 40, 'ok', 6],
    ['T', null, 'unknown', 0],
    ['O', 0, 'empty', 0],
    ['O', 1, 'critical', 30],
    ['O', 47, 'ok', 30],
    ['O', null, 'unknown', 0],
    ['P', 100, 'disabled', 0]
  ]
  for (const [pool, pct, band, cap] of checks) {
    assert.equal(quotaBand(pool, pct), band, `${pool} ${pct} band`)
    assert.equal(effectivePoolCap(pool, pct), cap, `${pool} ${pct} cap`)
  }

  // Real agy usage --json schema with disabled bucket ignored
  const agyParsed = parseAgyUsage({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', remaining_fraction: 0.824, reset_time: '2027-01-07T06:22:03Z' },
              { id: 'gemini-5h', remaining_fraction: 0.399, reset_time: '2026-12-31T14:41:17Z' },
              { id: 'gemini-disabled', disabled: true, remaining_fraction: 0.01, reset_time: '2026-12-31T14:00:00Z' }
            ]
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', remaining_fraction: 0.998, reset_time: '2027-01-07T11:46:05Z' },
              { id: '3p-5h', remaining_fraction: 0.149, reset_time: '2026-12-31T16:46:05Z' }
            ]
          }
        ]
      }
    }
  })
  assert.deepEqual(agyParsed, {
    G: { remainingPct: 39.9, resetsAt: '2026-12-31T14:41:17.000Z' },
    T: { remainingPct: 14.9, resetsAt: '2026-12-31T16:46:05.000Z' }
  })

  // Codex tail-only JSONL reader (>128 KiB file + newest-20 limit)
  const tempRoot = mkdtempSync(join(tmpdir(), 'pulse-quota-'))
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }))
  const codexDir = join(tempRoot, 'codex', 'sessions', '2026', '12', '31')
  mkdirSync(codexDir, { recursive: true })
  const bigFile = join(codexDir, 'rollout-big.jsonl')
  const headLine = JSON.stringify({ timestamp: '2026-12-31T10:00:00Z', payload: { rate_limits: { limit_id: 'codex', primary: { used_percent: 99, resets_at: 1799200708 } } } })
  const filler = 'x'.repeat(140 * 1024)
  const nonCodexLine = JSON.stringify({ timestamp: '2026-12-31T13:28:00Z', payload: { rate_limits: { limit_id: 'other', primary: { used_percent: 95, resets_at: 1799200708 } } } })
  const tailLine = JSON.stringify({ timestamp: '2026-12-31T13:27:22Z', payload: { rate_limits: { limit_id: 'codex', primary: { used_percent: 53, resets_at: 1799200708 } } } })
  writeFileSync(bigFile, [headLine, filler, tailLine, nonCodexLine].join('\n'))
  // Put an old entry well beyond tail window in an even newer file to confirm 64KiB tail boundary works.
  const newerNoTail = join(codexDir, 'rollout-newer.jsonl')
  writeFileSync(newerNoTail, [headLine, filler].join('\n'))
  const tNow = new Date()
  utimesSync(bigFile, tNow, new Date(tNow.getTime() - 1000))
  utimesSync(newerNoTail, tNow, tNow)

  const codexInfo = await readCodexQuota(join(tempRoot, 'codex'))
  assert.equal(codexInfo.remainingPct, 47)
  assert.equal(codexInfo.resetsAt, new Date(1799200708 * 1000).toISOString())

  // Boolean-only credit flags (never exposes tokens or emails)
  const gemDir = join(tempRoot, 'gemini')
  mkdirSync(join(gemDir, 'config'), { recursive: true })
  mkdirSync(join(gemDir, 'antigravity-cli'), { recursive: true })
  writeFileSync(join(gemDir, 'config', 'config.json'), JSON.stringify({ apiKey: 'sk-never-leak', userSettings: { useAiCredits: true } }))
  writeFileSync(join(gemDir, 'antigravity-cli', 'settings.json'), '\uFEFF' + JSON.stringify({ email: 'never@leak', useG1Credits: false }))
  const flags = readCreditFlags(gemDir)
  assert.deepEqual(flags, { useAiCredits: true, useG1Credits: false })
  assert.deepEqual(readCreditFlags(join(tempRoot, 'missing')), { useAiCredits: null, useG1Credits: null })

  // Pool P always disabled
  const snapshot = buildQuotasSnapshot({
    agyParsed,
    codexInfo,
    creditFlags: flags,
    workerSummary: summarizeWorkers([]),
    now: 1234
  })
  assert.deepEqual(snapshot.pools.P, {
    id: 'P',
    enabled: false,
    status: 'disabled',
    remainingPct: null,
    active: 0,
    cap: 0,
    resetsAt: null,
    band: 'disabled',
    eligibility: 'disabled',
    source: 'policy'
  })
  assert.equal(snapshot.pools.G.cap, 4)
  assert.equal(snapshot.pools.T.cap, 1)
  assert.equal(snapshot.pools.O.cap, 30)

  // Pool classification check
  assert.equal(classifyWorkerPool('antigravity/gemini-pro-orchestrator-neon'), 'G')
  assert.equal(classifyWorkerPool('antigravity/claude-sonnet-5-5'), 'T')
  assert.equal(classifyWorkerPool('codex/gpt-6.3-astra'), 'O')
  assert.equal(classifyWorkerPool('pi/google-ai-ultra/gemini-4-neon'), 'P')

  // Non-blocking stale-while-revalidate agy cold start
  let bgNotified = 0
  let agyCalls = 0
  const pending = Promise.withResolvers()
  const updated = Promise.withResolvers()
  const slowCollector = createRuntimeCollector({
    execOrca: async args => (args[0] === 'environment' ? { environments: [] } : args[0] === 'worktree' ? { worktrees: [] } : { workers: [] }),
    execAgy: async () => {
      agyCalls += 1
      await pending.promise
      return {
        command: {
          data: {
            groups: [
              { name: 'Gemini Models', buckets: [{ remaining_fraction: 0.75, reset_time: '2027-01-01T00:00:00Z' }] }
            ]
          }
        }
      }
    },
    codexHome: '',
    geminiHome: '',
    tmpDirs: [],
    onBackgroundUpdate: () => { bgNotified += 1; updated.resolve() }
  })

  const t0 = Date.now()
  const cold = await slowCollector.collect({ bots: [], agents: [], workspaces: [] })
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 100, `cold call should return before slow agy finishes (got ${elapsed}ms)`)
  assert.equal(cold.quotas.pools.G.band, 'unknown')
  assert.equal((await slowCollector.collect()).quotas.pools.G.band, 'unknown')
  assert.equal(agyCalls, 1)
  assert.equal(bgNotified, 0)
  pending.resolve()
  await updated.promise
  assert.equal(bgNotified, 1)
  const warm = await slowCollector.collect({ bots: [], agents: [], workspaces: [] })
  assert.equal(warm.quotas.pools.G.remainingPct, 75)
  assert.equal(warm.quotas.pools.G.cap, 18)
  assert.equal(agyCalls, 1)
})

test('activate() keeps all 20 existing board.read keys, adds hosts/worktrees/quotas, and fails open on telemetry errors', async () => {
  const bots = [{ id: 'A', name: '20 Journey Design', agent: 'codex', specialty: 'UX' }]
  const agents = [{ orcaSessionId: 's1', worktreeId: 'folder:xyz', workspace: bots[0].name, agent: 'codex', title: bots[0].name, state: 'working', updatedAt: Date.now() }]
  const hostSpaces = [{ id: 'folder:xyz', kind: 'folder', name: bots[0].name, path: '/x/.orca/bots/20-ux-designer' }]
  const handlers = {}
  const host = {
    panels: { handle: (name, fn) => { handlers[name] = fn }, post() {} },
    storage: { get: async () => undefined, set: async () => {} },
    events: { on() {} },
    host: { call: async name => (name === 'workspace.list' ? { workspaces: hostSpaces } : { agents: [] }) }
  }
  const read = async (cmd, op) => {
    if (cmd === 'bot' && op === 'list') return { bots }
    if (cmd === 'agent' && op === 'list') return { agents }
    if (op === 'chats') return { bot: bots[0].name, chats: [{ id: 's1', title: 'chat' }] }
    return {}
  }

  activate(host, read, { bindings: () => bots, events: () => [], activeCollaborations: () => [] }, () => demo)
  const board = await handlers['board.read']()
  assert.equal(board.error, null)
  assert.equal(board.partial, false)
  for (const key of [
    'at', 'planning', 'profile', 'bots', 'tasks', 'missions', 'error', 'partial',
    'language', 'theme', 'ownerName', 'chartCollapsed', 'organization',
    'organizationDraft', 'showCompleted', 'tasksExpanded', 'events',
    'eventsAvailable', 'trackingAvailable', 'activeCollaborations',
    'hosts', 'worktrees', 'quotas'
  ]) {
    assert.ok(Object.hasOwn(board, key), `missing board.read key: ${key}`)
  }
  assert.equal(Object.keys(handlers).length, 14, 'must keep exact 14 existing board.* RPC handlers')
  assert.equal(board.hosts[0].hostId, 'local')
  assert.equal(board.quotas.pools.P.status, 'disabled')
  assert.deepEqual(JSON.parse(JSON.stringify(board)), board)

  // Fail-open when injected telemetry throws
  const handlers2 = {}
  activate(
    { ...host, panels: { handle: (n, fn) => { handlers2[n] = fn }, post() {} } },
    read,
    { bindings: () => bots, events: () => [], activeCollaborations: () => [] },
    () => demo,
    undefined,
    { collect: async () => { throw Error('telemetry exploded') } }
  )
  const safe = await handlers2['board.read']()
  assert.equal(safe.error, null)
  assert.equal(safe.partial, false)
  assert.deepEqual(safe.hosts, [])
  assert.deepEqual(safe.worktrees, [])
  assert.equal(safe.quotas, null)
})
