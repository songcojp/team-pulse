import { execFile } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { clean, local } from './data.mjs'

const execFileAsync = promisify(execFile)

export const V52_GLOBAL_CAP = 30
export const LOW_MEMORY_THRESHOLD_MB = 1536
export const DEFAULT_LINK_CAP = 12
export const DEFAULT_WORKTREE_CAP = 200
export const RECLAIMABLE_WORKERS_CAP = 20
const MAX_WORKER_LIST_PAGES = 2
const MAX_PAIRED_HOSTS = 50
const CODEX_SCAN_MAX_FILES = 20
const CODEX_TAIL_BYTES = 65536
const CODEX_MAX_DEPTH = 5

export const ORCA_BINDING_ENV_VARS = [
  'ORCA_RUN_ID',
  'ORCA_TASK_ID',
  'ORCA_DISPATCH_ID',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_AGENT_SESSION_ID',
  'ORCA_SESSION_ID',
  'ORCA_PANE_KEY',
  'ORCA_AGENT_PANE',
  'ORCA_ENVIRONMENT',
  'ORCA_PAIRING_CODE'
]

const SENSITIVE_QUERY_KEY_RE = /token|key|secret|pass|pwd|auth|sig|signature|code|pair|credential|bearer|cookie|session/i
const SENSITIVE_FILE_RE = /\.security-key|\.env|id_rsa|id_ed25519|credentials|secret|token/i
const LINK_KIND_PRIORITY = { pr: 0, url: 1, automation: 2, file: 3, dispatch: 4 }
const ALLOWED_OUTCOMES = new Set(['in_progress', 'succeeded', 'failed', 'stopped'])
const ALLOWED_TERMINAL_STATES = new Set(['active', 'reclaimable', 'released'])
const ALLOWED_LIVENESS = new Set(['live', 'exited', 'unverifiable'])

const DEFAULT_TTLS = {
  envList: 30000,
  pairedOffline: 45000,
  pairedOnline: 15000,
  workerList: 10000,
  worktreePs: 15000,
  quotas: 30000
}

const DEFAULT_TIMEOUTS = {
  envList: 2500,
  pairedStatus: 2500,
  pairedRemote: 3000,
  workerList: 3000,
  worktreePs: 3000,
  agyWait: 3500,
  agyExec: 10000
}

export function stripOrcaBindingEnv(env = process.env) {
  const next = { ...env }
  for (const key of ORCA_BINDING_ENV_VARS) delete next[key]
  return next
}

export function resolveOrcaExecutable(env = process.env, platform = process.platform, fsApi = fs) {
  if (env.ORCA_CLI_COMMAND) return env.ORCA_CLI_COMMAND
  // The Linux package uses orca-ide; orca is also the GNOME screen reader.
  const name = { win32: 'orca.exe', linux: 'orca-ide' }[platform] ?? 'orca'
  const options = [
    join(dirname(process.execPath), 'resources', 'bin', name),
    platform === 'linux' && join(dirname(process.execPath), 'resources', 'bin', 'orca'),
    join(dirname(process.execPath), '../Resources/bin', name),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Orca', 'resources', 'bin', name),
    '/Applications/Orca.app/Contents/Resources/bin/orca'
  ]
  return options.find(candidate => candidate && fsApi.existsSync(candidate)) || name
}

export function resolveAgyExecutable(env = process.env, platform = process.platform, fsApi = fs) {
  if (env.AGY_CLI_COMMAND) return env.AGY_CLI_COMMAND
  if (platform === 'win32') {
    const candidates = [
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'),
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'agy', 'agy.exe')
    ]
    return candidates.find(candidate => candidate && fsApi.existsSync(candidate)) || 'agy.exe'
  }
  const home = env.HOME || os.homedir()
  const candidates = [
    home && join(home, '.local', 'bin', 'agy'),
    '/usr/local/bin/agy'
  ]
  return candidates.find(candidate => candidate && fsApi.existsSync(candidate)) || 'agy'
}

export async function defaultExecOrca(
  args,
  {
    environment = 'local',
    timeoutMs = 3000,
    stripBindingEnv = false,
    maxBuffer = 16 * 1024 * 1024,
    env = process.env,
    platform = process.platform
  } = {}
) {
  const argv = environment === null
    ? [...args, '--json']
    : [...args, '--environment', environment, '--json']
  const childEnv = stripBindingEnv ? stripOrcaBindingEnv(env) : env
  let stdout = ''
  try {
    ;({ stdout } = await execFileAsync(resolveOrcaExecutable(env, platform), argv, {
      encoding: 'utf8',
      env: childEnv,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer
    }))
  } catch (error) {
    let code = null
    try {
      const parsed = JSON.parse(error?.stdout || '')
      if (typeof parsed?.error?.code === 'string' && parsed.error.code) code = parsed.error.code
    } catch { /* Non-JSON stderr or timeout. */ }
    if (!code) {
      code = (error?.killed || error?.code === 'ETIMEDOUT')
        ? 'timeout'
        : (typeof error?.code === 'string' && error.code ? error.code : 'cli_failed')
    }
    throw Object.assign(Error('Orca CLI failed'), { code })
  }
  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw Object.assign(Error('Orca CLI returned invalid JSON'), { code: 'invalid_json' })
  }
  if (!parsed || parsed.ok !== true) {
    const code = typeof parsed?.error?.code === 'string' && parsed.error.code ? parsed.error.code : 'cli_failed'
    throw Object.assign(Error('Orca CLI failed'), { code })
  }
  return parsed.result
}

export async function defaultExecAgy(
  args,
  { timeoutMs = DEFAULT_TIMEOUTS.agyExec, env = process.env, platform = process.platform } = {}
) {
  const { stdout } = await execFileAsync(resolveAgyExecutable(env, platform), args, {
    encoding: 'utf8',
    env,
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024
  })
  return JSON.parse(stdout)
}

function stripCtrl(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
}

export function redactText(value, maxLen = 200) {
  let out = stripCtrl(value)
  let redacted = false
  const patterns = [
    [/orca:\/\/pair\?[^\s"'<>]+/gi, 'orca://pair?[redacted]'],
    [/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [redacted]'],
    [/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]'],
    [/\bgh[pousr]_[A-Za-z0-9_]{8,}\b/g, '[redacted]'],
    [/\bgithub_pat_[A-Za-z0-9_]{8,}\b/g, '[redacted]'],
    [/\beyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, '[redacted]']
  ]
  for (const [re, replacement] of patterns) {
    out = out.replace(re, () => {
      redacted = true
      return replacement
    })
  }
  return { text: out.slice(0, maxLen), redacted }
}

function encodeQueryComponent(value) {
  return value === '[redacted]' ? '[redacted]' : encodeURIComponent(value)
}

export function sanitizeUrl(rawUrl) {
  const trimmed = stripCtrl(rawUrl)
  if (!trimmed) {
    return { url: null, label: '', ref: '', redacted: false }
  }
  if (/^orca:\/\/pair\b/i.test(trimmed)) {
    return {
      url: null,
      label: 'orca://pair?[redacted]',
      ref: 'orca://pair?[redacted]',
      redacted: true
    }
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed)
  if (!schemeMatch) {
    const r = redactText(trimmed, 200)
    return { url: null, label: r.text, ref: r.text, redacted: r.redacted }
  }
  const scheme = schemeMatch[1].toLowerCase()
  if (scheme !== 'http' && scheme !== 'https') {
    const r = redactText(trimmed, 160)
    return { url: null, label: r.text, ref: r.text, redacted: true }
  }
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    const r = redactText(trimmed, 160)
    return { url: null, label: r.text, ref: r.text, redacted: true }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    const r = redactText(trimmed, 160)
    return { url: null, label: r.text, ref: r.text, redacted: true }
  }

  let redacted = false
  if (parsed.username || parsed.password) {
    parsed.username = ''
    parsed.password = ''
    redacted = true
  }

  const pathRedacted = redactText(parsed.pathname, 512)
  if (pathRedacted.redacted) redacted = true

  const queryParts = []
  for (const [key, val] of parsed.searchParams.entries()) {
    const cleanKey = redactText(key, 128)
    if (cleanKey.redacted) redacted = true
    if (SENSITIVE_QUERY_KEY_RE.test(key)) {
      redacted = true
      queryParts.push(`${encodeURIComponent(cleanKey.text)}=[redacted]`)
    } else {
      const cleanVal = redactText(val, 256)
      if (cleanVal.redacted) redacted = true
      queryParts.push(`${encodeURIComponent(cleanKey.text)}=${encodeQueryComponent(cleanVal.text)}`)
    }
  }

  const rawHash = parsed.hash ? parsed.hash.slice(1) : ''
  const hashRedacted = rawHash ? redactText(rawHash, 256) : { text: '', redacted: false }
  if (hashRedacted.redacted) redacted = true

  const base = `${parsed.protocol}//${parsed.host}${pathRedacted.text}`
  const queryStr = queryParts.length ? `?${queryParts.join('&')}` : ''
  const hashStr = hashRedacted.text ? `#${hashRedacted.text}` : ''
  const finalUrl = `${base}${queryStr}${hashStr}`

  const labelBase = `${parsed.host}${pathRedacted.text === '/' ? '' : pathRedacted.text}`
  const label = (labelBase.length > 96 ? labelBase.slice(0, 93) + '...' : labelBase) || parsed.host
  return { url: finalUrl, label, ref: finalUrl, redacted }
}

export function shortenHomePath(rawPath, homeDir = os.homedir()) {
  const input = stripCtrl(rawPath)
  if (!input) return ''
  let normalized = input.replaceAll('\\', '/')
  if (homeDir) {
    const normHome = homeDir.replaceAll('\\', '/').replace(/\/+$/, '')
    if (normHome) {
      const lowerHome = normHome.toLowerCase()
      let idx = normalized.toLowerCase().indexOf(lowerHome)
      while (idx !== -1) {
        const beforeOk = idx === 0 || normalized.slice(idx - 2, idx) === '::'
        const afterCh = normalized[idx + normHome.length]
        const afterOk = afterCh === undefined || afterCh === '/'
        if (beforeOk && afterOk) {
          normalized = normalized.slice(0, idx) + '~' + normalized.slice(idx + normHome.length)
          idx = normalized.toLowerCase().indexOf(lowerHome, idx + 1)
        } else {
          idx = normalized.toLowerCase().indexOf(lowerHome, idx + 1)
        }
      }
    }
  }
  normalized = normalized
    .replace(/(^|::)[A-Za-z]:\/Users\/[^/]+(?=\/|$)/g, '$1~')
    .replace(/(^|::)\/(?:home|Users)\/[^/]+(?=\/|$)/g, '$1~')
  return redactText(normalized, 240).text
}

export function sanitizeFileLabel(rawPath, homeDir = os.homedir()) {
  const input = stripCtrl(rawPath)
  if (!input) {
    return { label: '', ref: '', url: null, redacted: false }
  }
  if (SENSITIVE_FILE_RE.test(input)) {
    return { label: '[sensitive file]', ref: '[sensitive file]', url: null, redacted: true }
  }
  const shortened = shortenHomePath(input, homeDir).replace(/\/+$/, '')
  const parts = shortened.split('/').filter(Boolean)
  let display = parts.length > 3 ? parts.slice(-3).join('/') : shortened
  if (display.length > 96) {
    const base = basename(shortened)
    display = base.length > 96 ? base.slice(0, 93) + '...' : base
  }
  const r = redactText(display, 96)
  return { label: r.text, ref: r.text, url: null, redacted: r.redacted }
}

export function normalizeCheckState(raw) {
  if (raw == null) return null
  const val = String(raw).trim().toLowerCase()
  if (!val || val === 'none' || val === 'unknown') return null
  if (val === 'success' || val === 'passed' || val === 'pass' || val === 'green') return 'success'
  if (val === 'failure' || val === 'failed' || val === 'error' || val === 'red' || val === 'timed_out') return 'failure'
  if (val === 'pending' || val === 'queued' || val === 'in_progress' || val === 'running' || val === 'expected') return 'pending'
  if (val === 'cancelled' || val === 'canceled' || val === 'skipped') return 'cancelled'
  if (val === 'neutral') return 'neutral'
  return null
}

export function parsePrRef(rawRef) {
  const s = stripCtrl(rawRef)
  if (!s) return null
  let match = /^(?:github\.com\/)?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/i.exec(s)
  if (match) {
    const repo = match[1]
    const prNumber = Number(match[2])
    if (Number.isInteger(prNumber) && prNumber > 0) {
      return {
        repo,
        prNumber,
        prKey: `github.com/${repo}#${prNumber}`,
        url: `https://github.com/${repo}/pull/${prNumber}`
      }
    }
  }
  match = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(s)
  if (match) {
    const repo = match[1]
    const prNumber = Number(match[2])
    if (Number.isInteger(prNumber) && prNumber > 0) {
      return {
        repo,
        prNumber,
        prKey: `github.com/${repo}#${prNumber}`,
        url: `https://github.com/${repo}/pull/${prNumber}`
      }
    }
  }
  return null
}

function lookupPrStatus(prStatus, prKey) {
  if (!prStatus || !prKey) return null
  if (prStatus instanceof Map) return prStatus.get(prKey) || prStatus.get(prKey.toLowerCase()) || null
  return prStatus[prKey] || prStatus[prKey.toLowerCase()] || null
}

export function sanitizeItemLink(rawLink, prStatus = {}, homeDir = os.homedir()) {
  if (!rawLink || typeof rawLink !== 'object') return null
  const kind = String(rawLink.kind || '').trim().toLowerCase()
  const rawRef = stripCtrl(rawLink.ref)
  if (!rawRef || !Object.hasOwn(LINK_KIND_PRIORITY, kind)) return null

  if (kind === 'pr') {
    const parsed = parsePrRef(rawRef)
    if (parsed) {
      const status = lookupPrStatus(prStatus, parsed.prKey)
      const rawTarget = status?.url || parsed.url
      const sanitized = sanitizeUrl(rawTarget)
      const rawRefCheck = redactText(rawRef, 160)
      const checkState = normalizeCheckState(status?.checkState)
      return {
        kind: 'pr',
        label: `${parsed.repo}#${parsed.prNumber}`,
        url: sanitized.url,
        ref: `${parsed.repo}#${parsed.prNumber}`,
        prNumber: parsed.prNumber,
        repo: parsed.repo,
        checkState,
        redacted: sanitized.redacted || rawRefCheck.redacted
      }
    }
    const sanitized = sanitizeUrl(rawRef)
    return {
      kind: 'pr',
      label: sanitized.label || redactText(rawRef, 120).text,
      url: sanitized.url,
      ref: sanitized.ref,
      prNumber: null,
      repo: null,
      checkState: null,
      redacted: sanitized.redacted
    }
  }

  if (kind === 'url') {
    const sanitized = sanitizeUrl(rawRef)
    return {
      kind: 'url',
      label: sanitized.label,
      url: sanitized.url,
      ref: sanitized.ref,
      redacted: sanitized.redacted
    }
  }

  if (kind === 'file') {
    const sanitized = sanitizeFileLabel(rawRef, homeDir)
    return {
      kind: 'file',
      label: sanitized.label,
      url: null,
      ref: sanitized.ref,
      redacted: sanitized.redacted
    }
  }

  const r = redactText(rawRef, 120)
  return {
    kind,
    label: r.text,
    url: null,
    ref: r.text,
    redacted: r.redacted
  }
}

export function buildSanitizedLinks(rawLinks = [], prStatus = {}, cap = DEFAULT_LINK_CAP, homeDir = os.homedir()) {
  const seen = new Set()
  const entries = []
  for (let i = 0; i < rawLinks.length; i += 1) {
    const sanitized = sanitizeItemLink(rawLinks[i], prStatus, homeDir)
    if (!sanitized) continue
    const dedupKey = sanitized.kind === 'pr' && sanitized.repo && sanitized.prNumber
      ? `pr:github.com/${sanitized.repo.toLowerCase()}#${sanitized.prNumber}`
      : `${sanitized.kind}:${sanitized.ref}`
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    entries.push({ sanitized, idx: i })
  }
  entries.sort((a, b) => {
    const pa = LINK_KIND_PRIORITY[a.sanitized.kind] ?? 99
    const pb = LINK_KIND_PRIORITY[b.sanitized.kind] ?? 99
    return pa - pb || a.idx - b.idx
  })
  return entries.slice(0, cap).map(entry => entry.sanitized)
}

export function classifyWorkerPool(agentName) {
  const low = String(agentName ?? '').trim().toLowerCase()
  if (!low) return null
  if (/^pi(\/|$)/.test(low) || low.includes('google-ai-ultra') || low.includes('picarbon') || low.includes('pineon')) {
    return 'P'
  }
  if (low.includes('claude') || low.includes('sonnet') || low.includes('opus')) {
    return 'T'
  }
  if (low.includes('codex') || low.includes('astra') || low.includes('sol') || low.includes('gpt-')) {
    return 'O'
  }
  if (low.includes('antigravity') || low.includes('gemini') || low.includes('neo') || low.includes('carbon')) {
    return 'G'
  }
  return null
}

export function normalizeTerminalState(raw) {
  const val = String(raw ?? '').trim().toLowerCase()
  return ALLOWED_TERMINAL_STATES.has(val) ? val : null
}

export function normalizeWorkerOutcome(liveOutcome, rawState, dispatchStatus) {
  const live = String(liveOutcome ?? '').trim().toLowerCase()
  if (ALLOWED_OUTCOMES.has(live)) return live
  const candidates = [rawState, dispatchStatus]
  for (const candidate of candidates) {
    const val = String(candidate ?? '').trim().toLowerCase()
    if (!val) continue
    if (val === 'succeeded' || val === 'completed') return 'succeeded'
    if (val === 'failed' || val === 'abandoned' || val === 'circuit_broken') return 'failed'
    if (val === 'stopped' || val === 'cancelled' || val === 'canceled') return 'stopped'
    if (val === 'ready' || val === 'working' || val === 'dispatched' || val === 'pending') return 'in_progress'
  }
  return null
}

export function summarizeWorkers(workers = [], homeDir = os.homedir()) {
  const byDispatchId = new Map()
  const activeByPool = { G: 0, O: 0, T: 0, P: 0 }
  const activeByWorktree = new Map()
  const reclaimableWorkers = []
  let activeTotal = 0
  let reclaimableCount = 0

  for (const w of workers) {
    if (!w || typeof w !== 'object' || !w.dispatchId) continue
    const dispatchId = String(w.dispatchId)
    const rawTermState = String(w.terminalState ?? '').trim().toLowerCase()
    const terminalState = normalizeTerminalState(rawTermState)
    const state = String(w.state ?? '').trim().toLowerCase() || null
    const livenessRaw = String(w.liveness ?? '').trim().toLowerCase()
    const liveness = ALLOWED_LIVENESS.has(livenessRaw) ? livenessRaw : null
    const workspace = typeof w.workspace === 'string' ? w.workspace : ''
    const agent = clean(w.agent)

    byDispatchId.set(dispatchId, {
      dispatchId,
      taskId: typeof w.taskId === 'string' && w.taskId ? w.taskId : null,
      state,
      outcome: normalizeWorkerOutcome(w.outcome, state, null),
      liveness,
      terminalState,
      agent,
      workspace
    })

    const isActive = terminalState === 'active' || ((state === 'ready' || state === 'working') && liveness === 'live')
    if (isActive) {
      activeTotal += 1
      const pool = classifyWorkerPool(agent)
      if (pool && Object.hasOwn(activeByPool, pool)) activeByPool[pool] += 1
      if (workspace) activeByWorktree.set(workspace, (activeByWorktree.get(workspace) || 0) + 1)
    }
    if (terminalState === 'reclaimable') {
      reclaimableCount += 1
      if (reclaimableWorkers.length < RECLAIMABLE_WORKERS_CAP) {
        reclaimableWorkers.push({
          dispatchId,
          agent,
          workspace: shortenHomePath(workspace, homeDir)
        })
      }
    }
  }

  return {
    byDispatchId,
    activeByPool,
    activeTotal,
    activeByWorktree,
    reclaimableCount,
    reclaimableWorkers
  }
}

export function effectivePoolCap(poolId, remainingPct) {
  if (poolId === 'P') return 0
  if (remainingPct == null || !Number.isFinite(remainingPct) || remainingPct <= 0) return 0
  if (poolId === 'O') return V52_GLOBAL_CAP
  if (poolId === 'G') {
    if (remainingPct >= 40) return 18
    if (remainingPct >= 15) return 4
    return 1
  }
  if (poolId === 'T') {
    if (remainingPct >= 40) return 6
    if (remainingPct >= 15) return 2
    return 1
  }
  return 0
}

export function quotaBand(poolId, remainingPct) {
  if (poolId === 'P') return 'disabled'
  if (remainingPct == null || !Number.isFinite(remainingPct)) return 'unknown'
  if (remainingPct <= 0) return 'empty'
  if (remainingPct < 15) return 'critical'
  if (remainingPct < 40) return 'low'
  return 'ok'
}

function toIsoReset(raw) {
  if (raw == null) return null
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  const s = String(raw).trim()
  if (!s) return null
  const ms = Date.parse(s)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

export function parseAgyUsage(payload) {
  const groups = payload?.command?.data?.groups
  const out = { G: null, T: null }
  if (!Array.isArray(groups)) return out
  for (const grp of groups) {
    if (!grp || typeof grp !== 'object') continue
    const name = String(grp.name ?? '').toLowerCase()
    let pool = null
    if (name.includes('gemini')) pool = 'G'
    else if (name.includes('claude') || name.includes('gpt')) pool = 'T'
    if (!pool) continue
    const buckets = Array.isArray(grp.buckets) ? grp.buckets : []
    const fracs = []
    let earliestResetMs = null
    for (const bucket of buckets) {
      if (!bucket || bucket.disabled === true) continue
      const frac = bucket.remaining_fraction
      if (typeof frac !== 'number' || !Number.isFinite(frac)) continue
      fracs.push(Math.max(0, Math.min(1, frac)))
      const iso = toIsoReset(bucket.reset_time)
      if (iso) {
        const ms = Date.parse(iso)
        if (earliestResetMs === null || ms < earliestResetMs) earliestResetMs = ms
      }
    }
    if (fracs.length) {
      const remainingPct = Math.round(Math.min(...fracs) * 1000) / 10
      out[pool] = {
        remainingPct,
        resetsAt: earliestResetMs !== null ? new Date(earliestResetMs).toISOString() : null
      }
    }
  }
  return out
}

async function collectCodexJsonlFiles(dir, fspApi, depth = 0, acc = []) {
  if (depth > CODEX_MAX_DEPTH) return acc
  let entries
  try {
    entries = await fspApi.readdir(dir, { withFileTypes: true })
  } catch {
    return acc
  }
  entries.sort((a, b) => b.name.localeCompare(a.name))
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await collectCodexJsonlFiles(full, fspApi, depth + 1, acc)
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      try {
        const st = await fspApi.stat(full)
        acc.push({ full, mtimeMs: st.mtimeMs })
      } catch { /* File may vanish mid-scan. */ }
    }
  }
  return acc
}

export async function readCodexQuota(
  codexHome,
  { maxFiles = CODEX_SCAN_MAX_FILES, tailBytes = CODEX_TAIL_BYTES, fspApi = fsp } = {}
) {
  const empty = { remainingPct: null, resetsAt: null, timestamp: null }
  if (!codexHome) return empty
  const sessionsDir = join(codexHome, 'sessions')
  const files = await collectCodexJsonlFiles(sessionsDir, fspApi)
  if (!files.length) return empty
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)

  let best = null
  for (const file of files.slice(0, maxFiles)) {
    let handle
    try {
      handle = await fspApi.open(file.full, 'r')
      const st = await handle.stat()
      if (!st.size) continue
      const readLen = Math.min(st.size, tailBytes)
      const buf = Buffer.alloc(readLen)
      await handle.read(buf, 0, readLen, st.size - readLen)
      const lines = buf.toString('utf8').split(/\r?\n/)
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i]
        if (!line || !line.includes('"rate_limits"')) continue
        let obj
        try {
          obj = JSON.parse(line)
        } catch {
          continue
        }
        const rl = obj?.payload?.rate_limits ?? obj?.rate_limits
        if (!rl || typeof rl !== 'object' || rl.limit_id !== 'codex') continue
        const used = rl.primary?.used_percent
        if (typeof used !== 'number' || !Number.isFinite(used)) continue
        const timestamp = typeof obj?.timestamp === 'string' ? obj.timestamp : null
        const candidate = {
          remainingPct: Math.round(Math.max(0, Math.min(100, 100 - used)) * 10) / 10,
          resetsAt: toIsoReset(rl.primary?.resets_at),
          timestamp
        }
        if (!best || String(candidate.timestamp || '') > String(best.timestamp || '')) {
          best = candidate
        }
        break
      }
    } catch {
      continue
    } finally {
      if (handle) await handle.close().catch(() => {})
    }
  }
  return best || empty
}

function readJsonObject(filePath, fsApi) {
  try {
    if (!fsApi.existsSync(filePath)) return null
    const raw = fsApi.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function readCreditFlags(geminiHome, fsApi = fs) {
  if (!geminiHome) return { useAiCredits: null, useG1Credits: null }
  const cfg = readJsonObject(join(geminiHome, 'config', 'config.json'), fsApi)
  const cliCfg = readJsonObject(join(geminiHome, 'antigravity-cli', 'settings.json'), fsApi)
  return {
    useAiCredits: cfg ? Boolean(cfg?.userSettings?.useAiCredits) : null,
    useG1Credits: cliCfg ? Boolean(cliCfg?.useG1Credits) : null
  }
}

export function buildQuotasSnapshot({ agyParsed, codexInfo, creditFlags, workerSummary, now = Date.now() }) {
  const activeByPool = workerSummary?.activeByPool || { G: 0, O: 0, T: 0, P: 0 }
  const gInfo = agyParsed?.G || null
  const tInfo = agyParsed?.T || null
  const oRem = codexInfo?.remainingPct ?? null

  const poolG = {
    id: 'G',
    enabled: true,
    status: gInfo ? 'ok' : 'unknown',
    remainingPct: gInfo ? gInfo.remainingPct : null,
    active: activeByPool.G || 0,
    cap: effectivePoolCap('G', gInfo ? gInfo.remainingPct : null),
    resetsAt: gInfo ? gInfo.resetsAt : null,
    band: quotaBand('G', gInfo ? gInfo.remainingPct : null),
    eligibility: gInfo ? (gInfo.remainingPct > 0 ? 'eligible' : 'depleted') : 'unknown',
    source: gInfo ? 'agy' : 'unavailable'
  }
  const poolO = {
    id: 'O',
    enabled: true,
    status: oRem != null ? 'ok' : 'unknown',
    remainingPct: oRem,
    active: activeByPool.O || 0,
    cap: effectivePoolCap('O', oRem),
    resetsAt: codexInfo?.resetsAt ?? null,
    band: quotaBand('O', oRem),
    eligibility: oRem != null ? (oRem > 0 ? 'eligible' : 'depleted') : 'unknown',
    source: oRem != null ? 'codex_sessions' : 'unavailable'
  }
  const poolT = {
    id: 'T',
    enabled: true,
    status: tInfo ? 'ok' : 'unknown',
    remainingPct: tInfo ? tInfo.remainingPct : null,
    active: activeByPool.T || 0,
    cap: effectivePoolCap('T', tInfo ? tInfo.remainingPct : null),
    resetsAt: tInfo ? tInfo.resetsAt : null,
    band: quotaBand('T', tInfo ? tInfo.remainingPct : null),
    eligibility: tInfo ? (tInfo.remainingPct > 0 ? 'eligible' : 'depleted') : 'unknown',
    source: tInfo ? 'agy' : 'unavailable'
  }
  const poolP = {
    id: 'P',
    enabled: false,
    status: 'disabled',
    remainingPct: null,
    active: activeByPool.P || 0,
    cap: 0,
    resetsAt: null,
    band: 'disabled',
    eligibility: 'disabled',
    source: 'policy'
  }

  return {
    updatedAt: now,
    globalCap: V52_GLOBAL_CAP,
    activeTotal: workerSummary?.activeTotal || 0,
    reclaimableCount: workerSummary?.reclaimableCount || 0,
    reclaimableWorkers: workerSummary?.reclaimableWorkers || [],
    creditFlags: {
      useAiCredits: creditFlags?.useAiCredits ?? null,
      useG1Credits: creditFlags?.useG1Credits ?? null
    },
    pools: { G: poolG, O: poolO, T: poolT, P: poolP }
  }
}

export function readLocalHostMemory(osApi = os) {
  try {
    const freeBytes = osApi.freemem()
    const totalBytes = osApi.totalmem()
    const freeMb = Number.isFinite(freeBytes) ? Math.round((freeBytes / 1048576) * 10) / 10 : null
    const totalMb = Number.isFinite(totalBytes) ? Math.round((totalBytes / 1048576) * 10) / 10 : null
    return {
      freeMb,
      totalMb,
      thresholdMb: LOW_MEMORY_THRESHOLD_MB,
      lowMemory: freeMb != null && freeMb < LOW_MEMORY_THRESHOLD_MB
    }
  } catch {
    return {
      freeMb: null,
      totalMb: null,
      thresholdMb: LOW_MEMORY_THRESHOLD_MB,
      lowMemory: false
    }
  }
}

export function readLocalLocks({
  tmpDirs,
  activeCount = 0,
  reclaimableCount = 0,
  fsApi = fs,
  osApi = os,
  platform = process.platform
} = {}) {
  const candidates = []
  if (Array.isArray(tmpDirs)) {
    for (const dir of tmpDirs) {
      if (dir) candidates.push(join(dir, 'heavy-test.lock'))
    }
  } else if (platform === 'win32') {
    candidates.push(join(osApi.tmpdir(), 'heavy-test.lock'))
    candidates.push('C:\\tmp\\heavy-test.lock')
  } else {
    const uid = typeof process.getuid === 'function' ? process.getuid() : null
    if (uid !== null) candidates.push(`/tmp/claude-${uid}/heavy-test.lock`)
    candidates.push(join(osApi.tmpdir(), 'heavy-test.lock'))
  }

  let held = false
  let updatedAt = null
  for (const lockPath of new Set(candidates)) {
    try {
      const st = fsApi.statSync(lockPath)
      held = true
      if (Number.isFinite(st.mtimeMs) && (updatedAt === null || st.mtimeMs > updatedAt)) {
        updatedAt = Math.round(st.mtimeMs)
      }
    } catch { /* Absent or inaccessible lock file is non-fatal and strictly read-only. */ }
  }

  return [
    { resource: 'heavy-test.lock', state: held ? 'held' : 'free', updatedAt },
    {
      resource: 'terminals',
      state: reclaimableCount > 0 ? 'held' : 'free',
      activeCount,
      reclaimableCount
    }
  ]
}

export function buildWorktreesSnapshot({
  workspaces = [],
  psWorktrees = [],
  activeByWorktree = new Map(),
  cap = DEFAULT_WORKTREE_CAP,
  homeDir = os.homedir()
} = {}) {
  const merged = new Map()

  for (const ws of workspaces) {
    if (!ws || typeof ws !== 'object' || !local(ws) || !ws.id) continue
    const worktreeId = String(ws.id)
    const rawPath = typeof ws.path === 'string' ? ws.path : ''
    merged.set(worktreeId, {
      hostId: 'local',
      worktreeId,
      repo: clean(ws.project || ws.repo || ws.name, 128),
      pathLabel: shortenHomePath(rawPath, homeDir),
      branch: clean(ws.branch, 128),
      isMainWorktree: Boolean(ws.isMainWorktree),
      liveTerminalCount: Number.isFinite(ws.liveTerminalCount) ? ws.liveTerminalCount : 0,
      status: clean(ws.status || ws.workspaceStatus, 40) || 'unknown',
      activeDispatchCount: activeByWorktree.get(worktreeId) || 0,
      _isGit: ws.kind !== 'folder' && !worktreeId.startsWith('folder:')
    })
  }

  for (const ps of psWorktrees) {
    if (!ps || typeof ps !== 'object') continue
    if (ps.hostId && ps.hostId !== 'local') continue
    const worktreeId = typeof ps.worktreeId === 'string' ? ps.worktreeId : ''
    if (!worktreeId) continue
    const existing = merged.get(worktreeId)
    const rawPath = typeof ps.path === 'string' ? ps.path : ''
    const pathLabel = rawPath ? shortenHomePath(rawPath, homeDir) : (existing?.pathLabel || '')
    const repo = clean(ps.repo || existing?.repo || ps.displayName, 128)
    const branch = clean(ps.branch ?? existing?.branch, 128)
    const isMainWorktree = Boolean(ps.isMainWorktree ?? existing?.isMainWorktree)
    const liveTerminalCount = Number.isFinite(ps.liveTerminalCount)
      ? ps.liveTerminalCount
      : (existing?.liveTerminalCount || 0)
    const status = clean(ps.status || existing?.status, 40) || 'unknown'
    merged.set(worktreeId, {
      hostId: 'local',
      worktreeId,
      repo,
      pathLabel,
      branch,
      isMainWorktree,
      liveTerminalCount,
      status,
      activeDispatchCount: activeByWorktree.get(worktreeId) || 0,
      _isGit: ps.workspaceKind !== 'folder-workspace' && !worktreeId.startsWith('folder:')
    })
  }

  const ranked = [...merged.values()].sort((a, b) =>
    (b.activeDispatchCount - a.activeDispatchCount) ||
    (b.liveTerminalCount - a.liveTerminalCount) ||
    (Number(b.status === 'active') - Number(a.status === 'active')) ||
    (Number(b._isGit) - Number(a._isGit)) ||
    a.repo.localeCompare(b.repo, 'en') ||
    a.pathLabel.localeCompare(b.pathLabel, 'en') ||
    a.worktreeId.localeCompare(b.worktreeId, 'en')
  )

  const worktrees = ranked.slice(0, cap).map(({ _isGit, ...row }) => row)
  const worktreeById = new Map(worktrees.map(row => [row.worktreeId, row]))
  return { worktrees, worktreeById }
}

function projectPsWorktree(raw) {
  if (!raw || typeof raw !== 'object' || !raw.worktreeId) return null
  return {
    hostId: raw.hostId || 'local',
    worktreeId: String(raw.worktreeId),
    workspaceKind: typeof raw.workspaceKind === 'string' ? raw.workspaceKind : '',
    repo: typeof raw.repo === 'string' ? raw.repo : '',
    displayName: typeof raw.displayName === 'string' ? raw.displayName : '',
    path: typeof raw.path === 'string' ? raw.path : '',
    branch: typeof raw.branch === 'string' ? raw.branch : '',
    isMainWorktree: Boolean(raw.isMainWorktree),
    liveTerminalCount: Number.isFinite(raw.liveTerminalCount) ? raw.liveTerminalCount : 0,
    status: typeof raw.status === 'string' ? raw.status : ''
  }
}

export function createRuntimeCollector(options = {}) {
  const execOrca = options.execOrca ?? defaultExecOrca
  const execAgy = options.execAgy ?? defaultExecAgy
  const fsApi = options.fs ?? fs
  const fspApi = options.fsp ?? fsp
  const osApi = options.os ?? os
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const clock = options.now ?? (() => Date.now())
  const homeDir = env.HOME || env.USERPROFILE || osApi.homedir()
  const codexHome = options.codexHome ?? env.CODEX_HOME ?? join(homeDir, '.codex')
  const geminiHome = options.geminiHome ?? env.ANTIGRAVITY_HOME ?? env.GEMINI_HOME ?? join(homeDir, '.gemini')
  const tmpDirs = options.tmpDirs
  const cliDisabled = Boolean(options.cliDisabled)
  const onBackgroundUpdate = typeof options.onBackgroundUpdate === 'function' ? options.onBackgroundUpdate : null
  const ttls = { ...DEFAULT_TTLS, ...(options.ttls || {}) }
  const timeouts = { ...DEFAULT_TIMEOUTS, ...(options.timeouts || {}) }

  let envCache = null
  let workerCache = null
  let worktreePsCache = null
  let agyCache = null
  let agyInFlight = null
  let codexCache = null
  let creditCache = null
  const pairedCircuit = new Map()
  const lastKnownOnline = new Map()

  function trimPairedCaches(activeIds) {
    for (const key of pairedCircuit.keys()) {
      if (!activeIds.has(key)) pairedCircuit.delete(key)
    }
    for (const key of lastKnownOnline.keys()) {
      if (!activeIds.has(key)) lastKnownOnline.delete(key)
    }
    while (pairedCircuit.size > MAX_PAIRED_HOSTS) {
      const oldest = pairedCircuit.keys().next().value
      if (oldest === undefined) break
      pairedCircuit.delete(oldest)
    }
  }

  async function fetchEnvironments(t) {
    if (cliDisabled) return []
    if (envCache && t >= envCache.at && t - envCache.at < ttls.envList) return envCache.list
    try {
      // `orca environment list` rejects `--environment local`; omit the flag.
      const res = await execOrca(['environment', 'list'], {
        environment: null,
        timeoutMs: timeouts.envList,
        env,
        platform
      })
      const list = Array.isArray(res?.environments)
        ? res.environments.slice(0, MAX_PAIRED_HOSTS).map(e => ({
            id: typeof e?.id === 'string' && e.id ? e.id : (typeof e?.name === 'string' ? e.name : ''),
            name: clean(e?.name || e?.id, 120),
            hostPlatform: clean(e?.hostPlatform, 40) || 'unknown',
            lastUsedAt: Number.isFinite(e?.lastUsedAt) ? e.lastUsedAt : null
          })).filter(e => e.id && e.id !== 'local')
        : []
      envCache = { at: t, list }
      trimPairedCaches(new Set(list.map(e => e.id)))
      return list
    } catch {
      envCache = { at: t, list: envCache?.list || [] }
      return envCache.list
    }
  }

  async function probePairedHost(entry, t) {
    const key = entry.id
    const cached = pairedCircuit.get(key)
    if (cached) {
      const ttl = cached.value.status === 'offline' ? ttls.pairedOffline : ttls.pairedOnline
      if (t >= cached.at && t - cached.at < ttl) return cached.value
    }

    const selector = entry.id || entry.name
    try {
      await execOrca(['status'], {
        environment: selector,
        timeoutMs: timeouts.pairedStatus,
        env,
        platform
      })
    } catch (error) {
      const errorCode = typeof error?.code === 'string' && error.code ? error.code : 'remote_runtime_unavailable'
      const value = {
        hostId: entry.id,
        name: entry.name,
        kind: 'paired',
        platform: entry.hostPlatform || 'unknown',
        status: 'offline',
        lastSeenAt: lastKnownOnline.get(key) ?? entry.lastUsedAt ?? null,
        errorCode,
        botCount: 0,
        activeCount: 0,
        memory: null,
        locks: [{ resource: 'host', state: 'unknown' }]
      }
      pairedCircuit.set(key, { at: t, value })
      return value
    }

    lastKnownOnline.set(key, t)
    const [botRes, agentRes] = await Promise.allSettled([
      execOrca(['bot', 'list'], {
        environment: selector,
        timeoutMs: timeouts.pairedRemote,
        env,
        platform
      }),
      execOrca(['agent', 'list'], {
        environment: selector,
        timeoutMs: timeouts.pairedRemote,
        env,
        platform
      })
    ])

    let degraded = false
    let errorCode = null
    let botCount = 0
    let activeCount = 0

    if (botRes.status === 'fulfilled' && Array.isArray(botRes.value?.bots)) {
      botCount = botRes.value.bots.length
      if (botRes.value.truncated) degraded = true
    } else {
      degraded = true
      errorCode = botRes.reason?.code || 'remote_bot_list_failed'
    }

    if (agentRes.status === 'fulfilled' && Array.isArray(agentRes.value?.agents)) {
      activeCount = agentRes.value.agents.filter(a => a && (a.state === 'working' || a.state === 'blocked' || a.state === 'waiting')).length
      if (agentRes.value.truncated) degraded = true
    } else {
      degraded = true
      errorCode = errorCode || agentRes.reason?.code || 'remote_agent_list_failed'
    }

    const value = {
      hostId: entry.id,
      name: entry.name,
      kind: 'paired',
      platform: entry.hostPlatform || 'unknown',
      status: degraded ? 'degraded' : 'online',
      lastSeenAt: t,
      errorCode,
      botCount,
      activeCount,
      memory: null,
      locks: [{ resource: 'host', state: 'unknown' }]
    }
    pairedCircuit.set(key, { at: t, value })
    return value
  }

  async function fetchWorkerList(t) {
    if (cliDisabled) return []
    if (workerCache && t >= workerCache.at && t - workerCache.at < ttls.workerList) return workerCache.list
    try {
      const collected = []
      const seen = new Set()
      let cursor = null
      for (let page = 0; page < MAX_WORKER_LIST_PAGES; page += 1) {
        const args = ['orchestration', 'worker-list', '--limit', '100']
        if (cursor) args.push('--cursor', String(cursor))
        const res = await execOrca(args, {
          environment: 'local',
          timeoutMs: timeouts.workerList,
          stripBindingEnv: true,
          env,
          platform
        })
        const rows = Array.isArray(res?.workers) ? res.workers : []
        for (const w of rows) {
          if (!w || typeof w !== 'object' || !w.dispatchId || seen.has(w.dispatchId)) continue
          seen.add(w.dispatchId)
          collected.push({
            dispatchId: String(w.dispatchId),
            taskId: typeof w.taskId === 'string' && w.taskId ? w.taskId : null,
            state: typeof w.state === 'string' ? w.state : null,
            outcome: typeof w.outcome === 'string' ? w.outcome : null,
            liveness: typeof w.liveness === 'string' ? w.liveness : null,
            agent: typeof w.agent === 'string' ? w.agent : '',
            terminalState: typeof w.terminalState === 'string' ? w.terminalState : null,
            workspace: typeof w.workspace === 'string' ? w.workspace : '',
            host: typeof w.host === 'string' ? w.host : 'local'
          })
        }
        cursor = typeof res?.nextCursor === 'string' && res.nextCursor ? res.nextCursor : null
        if (!cursor) break
      }
      workerCache = { at: t, list: collected }
      return collected
    } catch {
      workerCache = { at: t, list: workerCache?.list || [] }
      return workerCache.list
    }
  }

  async function fetchWorktreePs(t) {
    if (cliDisabled) return []
    if (worktreePsCache && t >= worktreePsCache.at && t - worktreePsCache.at < ttls.worktreePs) {
      return worktreePsCache.list
    }
    try {
      const res = await execOrca(['worktree', 'ps', '--limit', String(DEFAULT_WORKTREE_CAP)], {
        environment: 'local',
        timeoutMs: timeouts.worktreePs,
        maxBuffer: 24 * 1024 * 1024,
        env,
        platform
      })
      const rows = Array.isArray(res?.worktrees) ? res.worktrees : []
      const projected = rows.slice(0, DEFAULT_WORKTREE_CAP).map(projectPsWorktree).filter(Boolean)
      worktreePsCache = { at: t, list: projected }
      return projected
    } catch {
      worktreePsCache = { at: t, list: worktreePsCache?.list || [] }
      return worktreePsCache.list
    }
  }

  function startAgyRefresh(notifyOnComplete) {
    if (agyInFlight) return agyInFlight
    let timedOutOrReturned = false
    const promise = (async () => {
      try {
        const payload = await execAgy(['usage', '--json'], {
          timeoutMs: timeouts.agyExec,
          env,
          platform
        })
        agyCache = { at: clock(), value: parseAgyUsage(payload) }
      } catch {
        agyCache = { at: clock(), value: agyCache?.value || { G: null, T: null } }
      } finally {
        agyInFlight = null
        if (timedOutOrReturned && onBackgroundUpdate) onBackgroundUpdate()
      }
    })()
    promise.markDetached = () => {
      timedOutOrReturned = true
    }
    if (notifyOnComplete) timedOutOrReturned = true
    agyInFlight = promise
    return promise
  }

  async function fetchAgyQuotas(t) {
    if (cliDisabled) return { G: null, T: null }
    if (agyCache && t >= agyCache.at && t - agyCache.at < ttls.quotas) return agyCache.value
    if (agyCache) {
      startAgyRefresh(true)
      return agyCache.value
    }
    const flight = startAgyRefresh(false)
    let timer = null
    const waitPromise = new Promise(resolveWait => {
      timer = setTimeout(() => {
        flight.markDetached?.()
        resolveWait('timeout')
      }, timeouts.agyWait)
      timer.unref?.()
    })
    try {
      await Promise.race([flight, waitPromise])
    } finally {
      if (timer) clearTimeout(timer)
    }
    return agyCache?.value || { G: null, T: null }
  }

  async function fetchCodexQuota(t) {
    if (cliDisabled) return { remainingPct: null, resetsAt: null, timestamp: null }
    if (codexCache && t >= codexCache.at && t - codexCache.at < ttls.quotas) return codexCache.value
    try {
      const value = await readCodexQuota(codexHome, { fspApi })
      codexCache = { at: t, value }
      return value
    } catch {
      codexCache = { at: t, value: codexCache?.value || { remainingPct: null, resetsAt: null, timestamp: null } }
      return codexCache.value
    }
  }

  function fetchCreditFlags(t) {
    if (cliDisabled) return { useAiCredits: null, useG1Credits: null }
    if (creditCache && t >= creditCache.at && t - creditCache.at < ttls.quotas) return creditCache.value
    const value = readCreditFlags(geminiHome, fsApi)
    creditCache = { at: t, value }
    return value
  }

  async function collect({ bots = [], agents = [], workspaces = [], now } = {}) {
    const t = typeof now === 'number' && Number.isFinite(now) ? now : clock()

    const [envList, workerList, psWorktrees, agyParsed, codexInfo] = await Promise.all([
      fetchEnvironments(t).catch(() => []),
      fetchWorkerList(t).catch(() => []),
      fetchWorktreePs(t).catch(() => []),
      fetchAgyQuotas(t).catch(() => ({ G: null, T: null })),
      fetchCodexQuota(t).catch(() => ({ remainingPct: null, resetsAt: null, timestamp: null }))
    ])

    const pairedHosts = envList.length
      ? await Promise.all(envList.map(entry => probePairedHost(entry, t).catch(() => ({
          hostId: entry.id,
          name: entry.name,
          kind: 'paired',
          platform: entry.hostPlatform || 'unknown',
          status: 'offline',
          lastSeenAt: lastKnownOnline.get(entry.id) ?? entry.lastUsedAt ?? null,
          errorCode: 'probe_failed',
          botCount: 0,
          activeCount: 0,
          memory: null,
          locks: [{ resource: 'host', state: 'unknown' }]
        }))))
      : []

    const workerSummary = summarizeWorkers(workerList, homeDir)
    const creditFlags = fetchCreditFlags(t)
    const localActiveFromAgents = Array.isArray(agents)
      ? agents.filter(a => a && local(a) && (a.state === 'working' || a.state === 'blocked' || a.state === 'waiting')).length
      : 0

    const localHost = {
      hostId: 'local',
      name: osApi.hostname(),
      kind: 'local',
      platform,
      status: 'online',
      lastSeenAt: t,
      errorCode: null,
      botCount: Array.isArray(bots) ? bots.length : 0,
      activeCount: Math.max(localActiveFromAgents, workerSummary.activeTotal),
      reclaimableCount: workerSummary.reclaimableCount,
      memory: readLocalHostMemory(osApi),
      locks: readLocalLocks({
        tmpDirs,
        activeCount: workerSummary.activeTotal,
        reclaimableCount: workerSummary.reclaimableCount,
        fsApi,
        osApi,
        platform
      })
    }

    const { worktrees, worktreeById } = buildWorktreesSnapshot({
      workspaces,
      psWorktrees,
      activeByWorktree: workerSummary.activeByWorktree,
      cap: DEFAULT_WORKTREE_CAP,
      homeDir
    })

    const quotas = buildQuotasSnapshot({
      agyParsed,
      codexInfo,
      creditFlags,
      workerSummary,
      now: t
    })

    return {
      hosts: [localHost, ...pairedHosts],
      worktrees,
      worktreeById,
      quotas,
      workerLookup: workerSummary.byDispatchId
    }
  }

  return { collect }
}
