// Multi-state Orca collaboration clock.
// Live persistent states (needs_you, active, delegated, waiting, queued) stay mounted
// indefinitely until authoritative tracking stops reporting them — zero 15s cutoff.
// Event-anchored pulses (replied 10s, completed 12s, unanswered 15s) anchor strictly to
// resolvedAt (never startedAt), fade during their final 1200ms, and tombstone on expiry.

export const COLLAB_STATES = ['needs_you','active','delegated','waiting','queued','replied','completed','unanswered']
export const PULSE_MS = {replied:10000,completed:12000,unanswered:15000}
export const EXIT_FADE_MS = 1200

const PERSISTENT_STATES = new Set(['needs_you','active','delegated','waiting','queued'])
const PULSE_STATES = new Set(['replied','completed','unanswered'])
const STATE_PRIORITY = {
  needs_you:1,active:2,delegated:3,waiting:4,queued:5,replied:6,completed:7,unanswered:8
}
const AGING_MS = {waiting:900000,needs_you:1800000}
const STALE_MS = 86400000
const FALLBACK_MS = 15000
const REPLAY_TOMBSTONE_MS = 60000

const stamp = n => typeof n === 'number' && Number.isFinite(n)
const isPulseState = s => PULSE_STATES.has(s)
const identity = row => row.phase==='start' && row.requestId==null && !row.state
  ? JSON.stringify([String(row.id),String(row.from),String(row.to)])
  : JSON.stringify([String(row.id),row.generation ?? ''])
const requestKeyOf = row => String(row.requestId ?? row.id ?? '')

function compareEdges(a, b) {
  const pa = STATE_PRIORITY[a.state] ?? 99
  const pb = STATE_PRIORITY[b.state] ?? 99
  if(pa !== pb) return pa - pb
  const ka = a.kind === 'handoff' ? 0 : 1
  const kb = b.kind === 'handoff' ? 0 : 1
  if(ka !== kb) return ka - kb
  const ua = Number(a.updatedAt) || Number(a.startedAt) || 0
  const ub = Number(b.updatedAt) || Number(b.startedAt) || 0
  if(ub !== ua) return ub - ua
  return String(a.id).localeCompare(String(b.id),'en')
}

// Chromium can service a paint just before a due timeout. Arm a short
// pre-paint check only at the nearest boundary. Hidden panes use the timeout
// and reconcile again on visibilitychange, with no continuous frame watcher.
function scheduleBoundary(callback, ms) {
  const deadline = performance.now()+ms
  let frame
  const check = () => {
    if (performance.now()>=deadline) callback()
    else frame = requestAnimationFrame(check)
  }
  const timer = setTimeout(callback,ms)
  const guard = setTimeout(()=>{frame=requestAnimationFrame(check)},Math.max(0,ms-64))
  return () => {
    clearTimeout(timer)
    clearTimeout(guard)
    cancelAnimationFrame(frame)
  }
}

export function collaborationClock(onChange, clock = {
  wall:Date.now, now:()=>performance.now(), schedule:scheduleBoundary, cancel:cancel=>cancel?.()
}) {
  const instances = new Map()
  const closed = new Map()
  let timer, initialized = false, disposed = false

  function closePulse(id, tombstone = true) {
    instances.delete(id)
    if(tombstone && !closed.has(id)) closed.set(id, clock.now()+REPLAY_TOMBSTONE_MS)
  }

  function supersedeUnanswered(reqId) {
    if(!reqId) return
    for(const [id, item] of instances) {
      if(item.state==='unanswered' && item.requestId===reqId) {
        closePulse(id, true)
      }
    }
  }

  function computeAging(item, wall) {
    const ref = stamp(item.updatedAt) ? item.updatedAt : (stamp(item.startedAt) ? item.startedAt : wall)
    const ageMs = Math.max(0, wall - ref)
    const agedThreshold = AGING_MS[item.state] ?? Infinity
    const aged = Number.isFinite(agedThreshold) && ageMs >= agedThreshold
    const stale = PERSISTENT_STATES.has(item.state) && ageMs >= STALE_MS
    let nextBoundary = Infinity
    if(Number.isFinite(agedThreshold) && ageMs < agedThreshold) {
      nextBoundary = Math.min(nextBoundary, agedThreshold - ageMs)
    }
    if(PERSISTENT_STATES.has(item.state) && ageMs < STALE_MS) {
      nextBoundary = Math.min(nextBoundary, STALE_MS - ageMs)
    }
    return {aged, stale, nextBoundary}
  }

  function refresh(schedule = true) {
    clock.cancel(timer)
    const wall = clock.wall(), now = clock.now(), buckets = new Map()
    let next = Infinity

    for(const [id, item] of instances) {
      let exiting = false
      if(item.expiresAt != null) {
        const remaining = Math.min(item.expiresAt - wall, item.expiryMono - now)
        if(remaining <= 0) {
          closePulse(id, item.tombstoneOnExpire)
          continue
        }
        next = Math.min(next, remaining)
        if(item.fadeWindowMs > 0) {
          if(remaining <= item.fadeWindowMs) {
            exiting = true
          } else {
            next = Math.min(next, remaining - item.fadeWindowMs)
          }
        }
      } else if(item.lostMono != null) {
        const remaining = item.lostMono - now
        if(remaining <= 0) {
          // Downgrade expiry after tracking loss never tombstones live persistent IDs.
          instances.delete(id)
          continue
        }
        next = Math.min(next, remaining)
      }

      const startPending = Math.min(item.startedAt - wall, item.startMono - now)
      if(startPending > 0 && !isPulseState(item.state)) {
        next = Math.min(next, startPending)
        continue
      }

      const {aged, stale, nextBoundary} = computeAging(item, wall)
      if(Number.isFinite(nextBoundary) && nextBoundary > 0) {
        next = Math.min(next, nextBoundary)
      }

      const view = {
        id:item.rawId,
        requestId:item.requestId,
        kind:item.kind,
        state:item.state,
        direction:item.direction,
        from:item.from,
        to:item.to,
        fromKind:item.fromKind,
        toKind:item.toKind,
        startedAt:item.startedAt,
        updatedAt:item.updatedAt,
        resolvedAt:item.resolvedAt,
        expiresAt:item.expiresAt,
        lastRepliedAt:item.lastRepliedAt,
        subject:item.subject,
        itemId:item.itemId,
        itemNumber:item.itemNumber,
        itemStatus:item.itemStatus,
        workerCount:item.workerCount,
        recipientTurnState:item.recipientTurnState,
        chatSessionId:item.chatSessionId,
        hasSubtaskEscalation:item.hasSubtaskEscalation,
        source:item.source,
        confidence:item.confidence,
        exiting,
        aged,
        stale
      }
      const pairKey = JSON.stringify([item.from, item.to])
      if(!buckets.has(pairKey)) buckets.set(pairKey, [])
      buckets.get(pairKey).push(view)
    }

    const pairs = new Map()
    for(const [pairKey, edges] of buckets) {
      edges.sort(compareEdges)
      const primary = edges[0]
      const totalWorkerCount = edges.reduce((sum, e) => sum + (Number(e.workerCount) || 0), 0)
      pairs.set(pairKey, {
        ...primary,
        edges,
        extraCount:edges.length - 1,
        totalWorkerCount
      })
    }

    if(schedule && !disposed && Number.isFinite(next)) {
      timer = clock.schedule(() => onChange(refresh()), Math.min(2147483647, Math.max(1, Math.ceil(next))))
    }
    return pairs
  }

  function upsert(row, tracked, wall, now) {
    const id = identity(row)
    const from = String(row.from ?? ''), to = String(row.to ?? '')
    if(row.id==='' || row.id==null || !from || !to || from===to) return null

    const existing = instances.get(id)
    const rawState = COLLAB_STATES.includes(row.state) ? row.state : 'active'
    const isPulse = isPulseState(rawState)
    if((isPulse || !tracked) && closed.has(id)) return null

    const reqId = requestKeyOf(row)
    const hasStart = stamp(row.startedAt) || stamp(row.at)
    const startedAt = existing && !isPulse && !tracked
      ? existing.startedAt
      : (stamp(row.startedAt) ? row.startedAt : (stamp(row.at) ? row.at : (existing ? existing.startedAt : wall)))
    const resolvedAt = stamp(row.resolvedAt) ? row.resolvedAt : (isPulse ? (stamp(row.updatedAt) ? row.updatedAt : (stamp(row.at) ? row.at : wall)) : null)
    const updatedAt = stamp(row.updatedAt) ? row.updatedAt : (resolvedAt ?? startedAt)

    let expiresAt = null
    let fadeWindowMs = 0
    let tombstoneOnExpire = false
    if(isPulse) {
      const pulseMs = PULSE_MS[rawState]
      expiresAt = stamp(row.expiresAt) ? row.expiresAt : resolvedAt + pulseMs
      fadeWindowMs = EXIT_FADE_MS
      tombstoneOnExpire = true
    } else if(stamp(row.expiresAt)) {
      expiresAt = row.expiresAt
      tombstoneOnExpire = !tracked
    } else if(stamp(row.endAt) && row.endAt >= startedAt) {
      expiresAt = row.endAt
      tombstoneOnExpire = !tracked
    } else if(!tracked) {
      // Untracked legacy feed fallback (only when tracking source is unavailable).
      if(!hasStart && !initialized && !existing) {
        closePulse(id, true)
        return null
      }
      expiresAt = existing && existing.expiresAt != null ? existing.expiresAt : startedAt + FALLBACK_MS
      tombstoneOnExpire = true
    }

    // Drop already-expired pulses immediately so cold histories never flash.
    if(expiresAt != null && expiresAt <= wall) {
      if(tombstoneOnExpire) closed.set(id, now + REPLAY_TOMBSTONE_MS)
      instances.delete(id)
      return null
    }

    // Late replied / completed / live persistent state supersedes any unanswered pulse for the same requestId.
    if(rawState !== 'unanswered' && reqId) {
      supersedeUnanswered(reqId)
    }

    const nextItem = {
      rawId:String(row.id),
      requestId:reqId,
      kind:row.kind==='handoff' ? 'handoff' : 'question',
      state:rawState,
      direction:row.direction==='return' || isPulse ? 'return' : 'outbound',
      from,
      to,
      fromKind:row.fromKind==='owner' || from==='owner' ? 'owner' : 'bot',
      toKind:row.toKind==='owner' || to==='owner' ? 'owner' : 'bot',
      startedAt,
      startMono:existing ? existing.startMono : now + (startedAt - wall),
      updatedAt,
      resolvedAt,
      expiresAt,
      expiryMono:expiresAt != null
        ? (existing && existing.expiresAt === expiresAt ? existing.expiryMono : now + (expiresAt - wall))
        : Infinity,
      fadeWindowMs,
      tombstoneOnExpire,
      lastRepliedAt:stamp(row.lastRepliedAt) ? row.lastRepliedAt : null,
      subject:typeof row.subject === 'string' ? row.subject : '',
      itemId:row.itemId || null,
      itemNumber:typeof row.itemNumber === 'number' ? row.itemNumber : null,
      itemStatus:row.itemStatus || null,
      workerCount:typeof row.workerCount === 'number' && row.workerCount > 0 ? row.workerCount : 0,
      recipientTurnState:row.recipientTurnState || null,
      chatSessionId:row.chatSessionId || null,
      hasSubtaskEscalation:!!row.hasSubtaskEscalation,
      source:row.source || (tracked ? 'open_bot_requests' : 'event'),
      confidence:row.confidence==='chat_inferred' ? 'chat_inferred' : 'exact',
      tracked:!!tracked,
      lostMono:null
    }
    if(existing && existing.expiresAt != null && !isPulse && (expiresAt == null || (stamp(row.endAt) && existing.expiresAt < row.endAt))) {
      if(!tracked || stamp(row.endAt)) {
        nextItem.expiresAt = existing.expiresAt
        nextItem.expiryMono = existing.expiryMono
      }
    }
    instances.set(id, nextItem)
    return id
  }

  function update({events=[], activeCollaborations:active, partial, error, eventsAvailable, trackingAvailable}) {
    if(disposed) return new Map()
    const now = clock.now(), wall = clock.wall()
    const authoritative = !error && trackingAvailable!==false && Array.isArray(active)
    const seen = new Set()

    const feed = !error && eventsAvailable ? events.filter(e => e && e.type==='collaboration' && e.id!=null) : []
    const starts = authoritative ? active.filter(e => e && e.type==='collaboration' && e.id!=null) : []

    const present = new Set([...feed,...starts].map(identity))
    for(const [id, until] of closed) {
      if(now >= until && !present.has(id)) closed.delete(id)
    }

    // Expire due pulses before reconciling incoming state.
    refresh(false)

    // Honor explicit correlated terminal phases from legacy event feeds.
    const terminal = new Set(['reply','completed','cancelled','failed'])
    for(const event of feed) {
      if(event.requestId==null || !terminal.has(event.phase)) continue
      const targetId = JSON.stringify([String(event.requestId), event.generation ?? ''])
      const item = instances.get(targetId)
      if(!item || !stamp(event.at) || event.at >= item.startedAt) closePulse(targetId, true)
    }

    // Reconcile authoritative tracked collaborations (live persistent + event-anchored pulses).
    for(const row of starts) {
      if(row.phase && row.phase!=='start') continue
      const id = upsert(row, true, wall, now)
      if(id) seen.add(id)
    }

    // Untracked legacy event feed fallback (only when authoritative tracking is absent or phase==='start').
    for(const row of feed) {
      if(row.phase && row.phase!=='start') continue
      if(!authoritative || row.phase==='start') upsert(row, false, wall, now)
    }

    // Reconcile tracked items missing from the current snapshot.
    for(const [id, item] of instances) {
      if(!item.tracked || seen.has(id)) continue
      if(!authoritative) {
        // Tracking temporarily lost: retain briefly from NOW (never startedAt) without tombstoning.
        if(item.expiresAt == null && item.lostMono == null) {
          item.lostMono = now + FALLBACK_MS
        }
      } else if(!partial || trackingAvailable===true) {
        // Authoritative backend dropped this row: remove persistent rows cleanly (no permanent tombstone).
        // Already-running pulses continue cleanly until expiresAt unless superseded.
        if(isPulseState(item.state)) {
          if(item.expiresAt == null || item.expiresAt <= wall) closePulse(id, true)
        } else {
          instances.delete(id)
        }
      }
    }

    if(eventsAvailable && !error) initialized = true
    return refresh()
  }

  return {
    update,
    refresh,
    dispose() {
      disposed = true
      clock.cancel(timer)
      instances.clear()
      closed.clear()
    }
  }
}
