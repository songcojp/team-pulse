// Orca request IDs are immutable message IDs. A scoped generation is optional
// for producers that recycle request IDs. Rendering alone groups directed pairs.
const fallback = 15000, replay = 60000
const identity = row => row.phase==='start' && row.requestId==null
  ? JSON.stringify([String(row.id),String(row.from),String(row.to)])
  : JSON.stringify([String(row.requestId ?? row.id),row.generation ?? ''])
const terminal = new Set(['reply','completed','cancelled','failed'])
const stamp = n => typeof n === 'number' && Number.isFinite(n)

// Chromium can service a paint just before a due timeout. Arm a short
// pre-paint check only at the nearest boundary. Hidden panes use the timeout
// and reconcile again on visibilitychange, with no continuous frame watcher.
function scheduleBoundary(callback,ms) {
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
  const instances = new Map(), closed = new Map()
  let timer, initialized = false, disposed = false

  function close(id) {
    instances.delete(id)
    if (!closed.has(id)) closed.set(id,clock.now()+replay)
  }

  function refresh(schedule = true) {
    clock.cancel(timer)
    const wall = clock.wall(), now = clock.now(), pairs = new Map()
    let next = Infinity
    for (const [id,item] of instances) {
      // Tracked requests without an explicit endAt still obey the 15s fallback so
      // orphaned open_bot_requests, unanswered questions, or long-lived handoffs
      // cannot keep purple collaboration lines permanently connected.
      const until = item.end ?? item.at+fallback
      const remaining = Math.min(until-wall,item.origin+until-item.at-now)
      if (remaining <= 0) {
        close(id)
        continue
      }
      const pending = Math.min(item.at-wall,item.origin-now)
      next = Math.min(next,remaining)
      if (pending>0) next = Math.min(next,pending)
      else pairs.set(JSON.stringify([item.from,item.to]),item)
    }
    if (schedule && !disposed && Number.isFinite(next)) {
      timer = clock.schedule(()=>onChange(refresh()),Math.min(2147483647,next))
    }
    return pairs
  }

  function update({events=[],activeCollaborations:active,partial,error,eventsAvailable,trackingAvailable}) {
    if (disposed) return new Map()
    const now = clock.now(), wall = clock.wall()
    const authoritative = !error && trackingAvailable!==false && Array.isArray(active)
    const seen = new Set()
    // Keep tombstones while the same record is still being replayed.
    const feed = !error && eventsAvailable ? events.filter(e=>e.type==='collaboration' && e.id!=null) : []
    const starts = authoritative ? active.filter(e=>e.type==='collaboration' && e.id!=null) : []
    const present = new Set([...feed,...starts].map(identity))
    for (const [id,until] of closed) if (now>=until && !present.has(id)) closed.delete(id)
    refresh(false) // Expire before accepting a reconnect, even after a suspended timer.

    function start(row,tracked) {
      const id = identity(row)
      const from = String(row.from ?? ''), to = String(row.to ?? '')
      if (row.id==='' || !from || !to || from===to || closed.has(id)) return
      if (!stamp(row.at) && !tracked && !initialized && !instances.has(id)) return close(id)
      let item = instances.get(id)
      if (!item) {
        const at = stamp(row.at) ? row.at : wall
        item = {from,to,at,origin:now+(at-wall),tracked}
        instances.set(id,item)
      }
      if (tracked) {
        seen.add(id)
        item.tracked = true
      }
      if (item.end==null && stamp(row.endAt) && row.endAt>=item.at) item.end = row.endAt
    }

    for (const event of feed) {
      // A generic status or reply without an explicit terminal correlation
      // has no authority over a collaboration.
      if (event.requestId==null || !terminal.has(event.phase)) continue
      const id = identity(event), item = instances.get(id)
      if (!item || !stamp(event.at) || event.at>=item.at) close(id)
    }
    for (const row of starts) if (!row.phase || row.phase==='start') start(row,true)
    for (const row of feed) {
      if (row.phase && row.phase!=='start') continue
      // Full lifecycle hosts may include completed requests in recent history.
      if (!authoritative || row.phase==='start') start(row,false)
    }
    for (const [id,item] of instances) {
      if (!item.tracked || seen.has(id)) continue
      if (!authoritative) {
        if (error || !partial || trackingAvailable===false) item.tracked = false
      } else if (!partial || trackingAvailable===true) close(id)
    }
    if (eventsAvailable && !error) initialized = true
    return refresh()
  }

  return {update,refresh,dispose(){disposed=true;clock.cancel(timer);instances.clear();closed.clear()}}
}
