(() => {
  'use strict'

  const $ = id => document.getElementById(id)
  const all = selector => [...document.querySelectorAll(selector)]
  const pulse = window.pulse
  const {resolveModel,distinctTasks,usage,zoomKey,loadZoom,saveZoom} = pulse.models
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[c])
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
  const keyOf = value => String(value ?? '')
  const colors = Array.from({length:6},(_,i)=>`var(--team-${i+1})`)
  const eventColors = {dispatch:'var(--dispatch)',collaboration:'var(--collaboration)',message:'var(--message)',escalation:'var(--escalation)'}
  const collabStateColors = {
    queued:'var(--collab-queued)',active:'var(--collab-active)',delegated:'var(--collab-delegated)',
    waiting:'var(--collab-waiting)',needs_you:'var(--collab-needs-you)',
    replied:'var(--collab-replied)',completed:'var(--collab-completed)',unanswered:'var(--collab-unanswered)'
  }
  const collabStateKeys = {
    queued:'flowStateQueued',active:'flowStateActive',delegated:'flowStateDelegated',
    waiting:'flowStateWaiting',needs_you:'flowStateNeedsYou',
    replied:'flowStateReplied',completed:'flowStateCompleted',unanswered:'flowStateUnanswered'
  }
  const recordMeta = {
    handoff:['flowKindHandoff','var(--collab-delegated)'],
    question:['flowKindQuestion','var(--collab-active)'],
    reply:['flowTypeReply','var(--collab-replied)'],
    unanswered:['flowStateUnanswered','var(--collab-unanswered)'],
    escalation:['flowTypeEscalation','var(--collab-needs-you)'],
    message:['legendMessage','var(--message)'],
    dispatch:['flowKindHandoff','var(--collab-delegated)'],
    collaboration:['flowKindQuestion','var(--collab-active)']
  }
  const activeStates = ['working','blocked','waiting']
  const knownStates = [...activeStates,'done','closed','idle','paused']
  const isComplete = task => task.state === 'done' || task.state === 'closed'
  const isActive = task => activeStates.includes(task.state)
  const latestFirst = (a,b) => (Date.parse(b.updatedAt) || +b.updatedAt || 0) -
    (Date.parse(a.updatedAt) || +a.updatedAt || 0)
  const taskOrder = (a,b) => Number(!!b.pinned) - Number(!!a.pinned) ||
    Number(isComplete(a)) - Number(isComplete(b)) || latestFirst(a,b)

  const {words,languages,validLanguage,resolveLanguage,themes,validTheme}=pulse.i18n
  for(const value of themes){
    const entry = new Option('',value)
    entry.dataset.i18n = 'theme_'+value
    $('theme').append(entry)
  }
  for(const [value,label] of Object.entries(languages)){
    const option=document.createElement('option')
    option.value=option.lang=value
    option.textContent=label
    $('language').append(option)
  }
  let language = 'auto', locale = 'en', showCompleted = true
  let data = {teams:[],bots:[],tasks:[],events:[],eventsAvailable:false}
  let bots = new Map(), teams = new Map(), assignments = new Map(), teamColors = new Map()
  let received = false, hasSnapshot = false, failure = '', view = 'tasks', team = '', state = '', q = ''
  let selected = '', botFilter = '', returnFocus = null
  const expanded = new Set(), busy = new Set(), preferences = new Map()
  let tasksExpanded = false
  const taskExceptions = new Set()
  const t = (key, values = {}) => (words[locale][key] ?? words.en[key] ?? '')
    .replace(/\{(\w+)\}/g, (_,name) => String(values[name] ?? ''))
  const chooseLocale = () => resolveLanguage(language,navigator.language)
  let orgIds=[]
  const teamName = (id,name) => id==='other' ? t('ungrouped')
    : typeof name==='object' ? name?.[locale] || name?.en || id : name || id || t('other')
  const time = at => {
    if (!at) return ''
    const d = new Date(at)
    if (!Number.isFinite(+d)) return ''
    const today = d.toDateString() === new Date().toDateString()
    return new Intl.DateTimeFormat(locale,{
      ...(today ? {} : {month:'numeric',day:'numeric'}),
      hour:'2-digit',minute:'2-digit',hourCycle:'h23'
    }).format(d)
  }
  const paths = {
    pin:'M9 3h6l-1 7 4 4v1H6v-1l4-4-1-7ZM12 15v7',
    focus:'M9 5H4v15h15v-5M13 4h7v7M20 4 9 15'
  }
  const icon = name => `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="${paths[name]}"/></svg>`
  const workingBot = state => state==='working' && !data.error
  const blockedTask = job => job.state==='blocked' && !job.failed && job.status!=='canceled' && job.status!=='cancelled'
  const blockAlert = () => `<span class="blockAlert${data.error ? '' : ' live'}" aria-hidden="true">
    <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
      <path d="M6.8 2a1.4 1.4 0 0 1 2.4 0l6.2 11a1.3 1.3 0 0 1-1.2 2H1.8a1.3 1.3 0 0 1-1.2-2Z"/>
      <path d="M8 6v3.5M8 12v.1" stroke="var(--card,#152031)" stroke-width="1.8" stroke-linecap="round"/>
    </svg></span>`
  const status = (value,bot = false,alert = false) => {
    const s = knownStates.includes(value) ? value : 'unknown'
    const live = bot && workingBot(s) ? ' workingBot' : ''
    return `<span class="state${live}${alert ? ' blockedTask' : ''}" style="--s:var(--${s === 'unknown' ? 'idle' : s})">${alert ? blockAlert() : ''}${t(s)}</span>`
  }
  function botStatus(b) {
    const s = activity(b), blocked = jobsOf(b.id).some(blockedTask)
    return status(s,true,blocked && s==='blocked') + (blocked && s!=='blocked' ? status('blocked',false,true) : '')
  }
  const empty = (title, text = '') => `<div class="empty"><strong>${esc(title)}</strong>${esc(text)}</div>`
  const code = b => String(b.name || '').match(/^\d+/)?.[0].slice(0,3) ||
    [...String(b.name || '?')].slice(0,2).join('').toUpperCase()
  const announce = key => { $('announcement').textContent = t(key) }
  const option = (value,label,disabled = false) =>
    `<option value="${esc(value)}"${disabled ? ' disabled' : ''}>${esc(label)}</option>`
  const options = () => [...teams].map(([id,name]) => option(id,name)).join('')

  // Replacing the pressed button between pointerdown and click loses the
  // click. Defer only its container, then render the latest snapshot.
  let chatPress = null
  document.addEventListener('pointerdown',event=>{
    const button=event.target.closest('article[data-task] [data-chat]')
    if (button && event.isPrimary && event.button===0)
      chatPress={button,pointer:event.pointerId}
  })
  function releaseChatPress(event) {
    const press=chatPress
    if (!press || (event.pointerId!=null && event.pointerId!==press.pointer)) return
    setTimeout(()=>{
      if (chatPress!==press) return
      chatPress=null
      if (press.deferred) press.deferred()
    },0)
  }
  window.addEventListener('pointerup',releaseChatPress,true)
  window.addEventListener('pointercancel',releaseChatPress,true)
  window.addEventListener('blur',releaseChatPress)

  function renderInto(id, html) {
    const el = $(id)
    if (el.previousMarkup === html) return
    if (chatPress && el.contains(chatPress.button)) {
      chatPress.deferred=id==='list'?renderList:renderDetail
      return
    }
    el.previousMarkup = html
    const focusKey = el.contains(document.activeElement) ? document.activeElement.dataset.key : null
    const scroll = el.scrollTop
    el.innerHTML = html
    if (focusKey) [...el.querySelectorAll('[data-key]')]
      .find(node => node.dataset.key === focusKey)?.focus({preventScroll:true})
    el.scrollTop = scroll
  }

  function setOptions(id, html, value) {
    const el = $(id)
    renderInto(id,html)
    if (el.value !== value) el.value = value
  }

  const compactSearch = matchMedia('(max-width: 450px)')
  const searchHint = () => { $('search').placeholder = t(compactSearch.matches ? 'shortSearch' : 'search') }
  compactSearch.addEventListener('change',searchHint)

  function localize() {
    locale = chooseLocale()
    document.documentElement.lang = locale
    for (const el of all('[data-i18n]')) el.textContent = t(el.dataset.i18n)
    for (const el of all('[data-label]')) {
      const label = t(el.dataset.label)
      el.setAttribute('aria-label',label)
      el.title = label
    }
    searchHint()
    $('language').value = language
  }

  function indexData() {
    teams = new Map()
    const members = data.organization?.members
    reporting.parents = new Map(members ? [] : Object.entries(data.organization?.parents || {}))
    orgIds = data.teams.map(group=>group.id).filter(id=>id!=='other')
    teamColors = new Map()
    bots = new Map()
    assignments = new Map()
    for (const group of data.teams) {
      const id = keyOf(group.id) || 'other'
      teams.set(id,teamName(id,group.name))
    }
    for (const member of data.bots) {
      const id = keyOf(member.id), assignment = members?.[id]
      if (assignment && Object.hasOwn(assignment,'parent')) reporting.parents.set(id,assignment.parent)
      const b = {...member,id,team:keyOf(assignment?.team ?? member.team) || 'other'}
      bots.set(b.id,b)
      if (!teams.has(b.team)) teams.set(b.team,teamName(b.team))
    }
    let i = 0
    for (const id of teams.keys()) {
      teamColors.set(id,colors[i++ % colors.length])
    }
    for (const task of data.tasks) {
      if(task.fallback)task.title=t(task.fallback==='home'?'homeChat':'botChat')
      const id = keyOf(task.botId)
      if (!assignments.has(id)) assignments.set(id,[])
      assignments.get(id).push(task)
    }
    for (const jobs of assignments.values()) jobs.sort(latestFirst)
    if (reporting.revision !== data.organization?.revision) {
      if (!reporting.saving && (reporting.member || reporting.drag)) {
        resetEdits('')
        cancelReportDrag()
        reportNotice('reportChanged','error')
      }
      reporting.revision = data.organization?.revision
    }
  }

  const jobsOf = id => assignments.get(id) || []
  const activity = b => b.paused ? 'paused' :
    activeStates.find(s => jobsOf(b.id).some(job => job.state === s)) || 'idle'
  const has = (...fields) => !q || fields.some(value => String(value ?? '').toLowerCase().includes(q))
  const matchBot = b => b && has(b.name,data.organization?.titles?.[b.id],b.specialty,b.agent,b.model,teams.get(b.team))
  const visibleTask = job => showCompleted || !isComplete(job)
  const stateMatches = job => !state || (state === 'done' ? isComplete(job) : job.state === state)
  const matchTask = job => {
    const id = keyOf(job.botId)
    const b = bots.get(id)
    return visibleTask(job) && (!botFilter || botFilter === id) && (!team || team === b?.team) &&
      stateMatches(job) && (has(job.title,job.project,job.agent,job.model,resolveModel(job,t('noModel')).name) || matchBot(b))
  }
  const memberMatches = b => (!team || team === b.team) && (!botFilter || botFilter === b.id) &&
    ((!state && matchBot(b)) || jobsOf(b.id).some(matchTask))

  function warn() {
    const key = failure || (data.error ? 'offline' : data.profile==='invalid' ? 'invalidProfile' : data.partial ? 'partial' : '')
    $('warning').hidden = !key
    $('warning').firstElementChild.textContent = key ? t(key) : ''
    $('detailWarning').hidden = !key
    $('detailWarning').textContent = key ? t(key) : ''
    $('sync').classList.toggle('ok',received && !key)
    $('sync').classList.toggle('problem',!!key)
    $('sync').textContent = key ? t('syncError') : received ? time(data.at) || t('synced') : t('connecting')
    $('refresh').disabled = $('retry').disabled = busy.has('refresh')
    $('refresh').setAttribute('aria-busy',String(busy.has('refresh')))
    $('openBoard').disabled = busy.has('openBoard')
    $('language').disabled = preferences.has('language')
    $('showCompleted').disabled = !received
    $('showCompleted').setAttribute('aria-disabled',String(preferences.has('showCompleted') || !received))
  }

  function renderFilters() {
    setOptions('team',option('',t('allTeams')) + options(),team)
    $('showCompleted').checked = showCompleted
    $('language').value = language
    const states = showCompleted ? [...activeStates,'done'] : activeStates
    $('clearSearch').hidden = !$('search').value
    for (const s of states) {
      let button = $('stats').querySelector('[data-state="'+s+'"]')
      if (!button) {
        button = document.createElement('button')
        button.className = 'metric'
        button.dataset.state = s
        button.style.setProperty('--s','var(--'+s+')')
        $('stats').append(button)
      }
      const count = received && (!data.error || data.tasks.length) ? data.tasks.filter(job =>
        s === 'done' ? isComplete(job) : job.state === s).length : null
      const label = count ?? '—'
      button.setAttribute('aria-pressed',String(state===s))
      button.setAttribute('aria-label',t(s)+' '+(count ?? t('unavailable')))
      const html = `<span class="num">${label}${s==='blocked' && count ? blockAlert() : ''}</span>${status(s)}`
      if (button.previousMarkup !== html) {
        button.innerHTML = html
        button.previousMarkup = html
      }
    }
    if (!showCompleted) $('stats').querySelector('[data-state=done]')?.remove()
  }

  // The graph uses one shared coordinate system for cards, reporting lines and event paths.
  const graph = {
    x:0,y:0,scale:1,width:0,height:0,mode:'auto',signature:'',
    positions:new Map(),nodes:new Map(),rails:[],events:[],seen:new Map(),
    min:.12,max:2.5,frame:0,previewTimer:0,previewing:false,
    roster:null,reveal:'',locked:false,key:null
  }
  const viewport = $('viewport')
  const world = $('world')

  function restoreZoom(board) {
    const key = zoomKey(board)
    if (graph.key===key) return
    graph.key = key
    const scale = loadZoom(key)
    graph.locked = scale!==null
    graph.scale = scale ?? 1
    graph.mode = graph.locked ? 'manual' : 'auto'
    graph.x = graph.y = 0
    transform()
  }

  function toggleZoomLock() {
    // The world transform is synchronous. Rebase any in-flight pinch at this frame.
    graph.locked = !graph.locked
    graph.mode = 'manual'
    beginGesture()
    saveZoom(graph.key,graph.locked,graph.scale)
    transform()
    renderGraphHint()
    announce(graph.locked ? 'panLocked' : 'panFree')
  }

  function syncRoster() {
    const g = graph, prior = g.roster
    // Retain sibling order and manual pan/zoom when the host just reorders the list.
    if (prior && prior.size===bots.size && [...prior].every(id=>bots.has(id))) return
    g.roster = new Set(bots.keys())
    if (!prior) return

    if (reporting.member || reporting.drag) {
      resetEdits('')
      reportNotice('reportChanged','error')
    }
    cancelGesture()
    stopPreview()
    $('effects').replaceChildren()
    g.positions.clear()
    g.rails = []
    g.signature = ''
    // Layout may be deferred while the chart is folded or has no viewport.
    if (!g.locked && g.mode!=='fit') g.mode = 'auto'
    g.reveal = [...g.roster].find(id=>!prior.has(id)) ||
      (bots.has(g.reveal) ? g.reveal : selected)
    for (const id of prior) if (!bots.has(id)) expanded.delete('member:'+id)
  }

  function transform() {
    const g = graph
    if (hasSnapshot) world.style.transform = `translate(${g.x}px,${g.y}px) scale(${g.scale})`
    $('zoomLevel').textContent = `${Math.round(g.scale * 100)}%`
    const disabled = g.locked || !g.positions.size
    $('zoomOut').disabled = disabled || g.scale <= g.min + .001
    $('zoomIn').disabled = disabled || g.scale >= g.max - .001
    $('fit').disabled = $('zoomLevel').disabled = disabled
    viewport.style.backgroundPosition = `center,${g.x}px ${g.y}px,center`
  }

  function constrain(resizing = false) {
    const g = graph
    const w = viewport.clientWidth, h = viewport.clientHeight
    // A wrapping header can change the viewport on any poll. Preserve manual
    // offsets unless the chart would move completely outside the new bounds.
    const limit = (offset,size,space) => resizing ? clamp(offset,18-size,space-18) : size <= space
      ? (space - size) / 2 : clamp(offset,space - size - 18,18)
    g.x = limit(g.x,g.width * g.scale,w)
    g.y = limit(g.y,g.height * g.scale,h)
    transform()
  }

  function fit(mode = 'fit') {
    const g = graph
    if (g.locked) return constrain(true)
    g.mode = mode
    if (!g.width || !g.height) return transform()
    const w = viewport.clientWidth, h = viewport.clientHeight
    const fitted = Math.min(w / g.width,h / g.height)
    g.min = Math.max(.02,Math.min(.25,fitted * .65))
    const reading = Math.min(1.15,w/g.width)
    g.scale = mode==='auto' && org.mode!=='full' ? reading : Math.min(1.18,fitted)
    g.scale = clamp(g.scale,g.min,g.max)
    g.x = (w - g.width * g.scale) / 2
    g.y = Math.max(0,(h - g.height * g.scale) / 2)
    constrain()
  }

  function zoomAt(next,x = viewport.clientWidth / 2,y = viewport.clientHeight / 2) {
    if (graph.locked || !graph.positions.size) return
    const g = graph
    const scale = clamp(next,g.min,g.max)
    const ratio = scale / g.scale
    g.x = x - (x - g.x) * ratio
    g.y = y - (y - g.y) * ratio
    g.scale = scale
    g.mode = 'manual'
    constrain()
  }

  function revealNode(id) {
    const p = graph.positions.get(id)
    if (!p) return
    const g = graph, margin = 10
    const left = g.x + p.x * g.scale, top = g.y + p.y * g.scale
    const right = left + p.w*g.scale, bottom = top + p.h*g.scale
    let dx = 0, dy = 0
    if (left < margin) dx = margin - left
    else if (right > viewport.clientWidth - margin) dx = viewport.clientWidth - margin - right
    if (top < margin) dy = margin - top
    else if (bottom > viewport.clientHeight - margin) dy = viewport.clientHeight - margin - bottom
    if (dx || dy) {
      g.mode = 'manual'
      g.x += dx
      g.y += dy
      constrain()
    }
  }

  function roundedPath(points) {
    const clean = points.filter((p,i) => !i || p[0] !== points[i-1][0] || p[1] !== points[i-1][1])
    let d = `M${clean[0].join(' ')}`
    for (let i = 1; i < clean.length - 1; i++) {
      const a = clean[i-1], b = clean[i], c = clean[i+1]
      const before = Math.hypot(a[0]-b[0],a[1]-b[1])
      const after = Math.hypot(c[0]-b[0],c[1]-b[1])
      const r = Math.min(8,before/2,after/2)
      const toward = (p,len) => b.map((v,j) => +(v + (p[j]-v) * r / len).toFixed(2)).join(' ')
      d += ` L${toward(a,before)} Q${b.join(' ')} ${toward(c,after)}`
    }
    return `${d} L${clean.at(-1).join(' ')}`
  }

  const orgOwnerName = () => orgPrefs.ownerName || t('owner')
  const flowPartyName = id => id==='owner' ? orgOwnerName() : id==='subtask' ? t('flowSubtaskSender') : (bots.get(keyOf(id))?.name || id)
  const org = {
    owner:null,bridge:0,
    mode:pulse?.isBoard ? 'full' : 'auto'
  }

  $('chartMode').value = org.mode
  $('chartMode').addEventListener('change',e => {
    org.mode = e.target.value
    if (!graph.locked) graph.mode = 'auto'
    graph.signature = ''
    layout()
    if (selected) revealNode(selected)
  })

  function longestInteriorPoint(points, ratio = 0.5) {
    let best = null, bestLen = -1
    const interior = points.length >= 4 ? [1, points.length - 2] : [0, points.length - 1]
    for (let i = interior[0]; i < interior[1]; i++) {
      const a = points[i], b = points[i+1]
      const len = Math.hypot(b[0]-a[0], b[1]-a[1])
      if (len > bestLen) { bestLen = len; best = [a, b] }
    }
    if (!best) {
      const a = points[0], b = points.at(-1)
      best = [a, b]
    }
    return {
      x: +(best[0][0] + (best[1][0]-best[0][0])*ratio).toFixed(2),
      y: +(best[0][1] + (best[1][1]-best[0][1])*ratio).toFixed(2)
    }
  }

  function routeBetween(from,to,offset = 0,bridgeOffset = offset) {
    if (!from || !to || from === to) return null
    const a = graph.positions.get(from), b = graph.positions.get(to)
    if (!a || !b || a === b) return null
    const port = p => [p.x,clamp(p.y+p.h/2+offset,p.y+10,p.y+p.h-10)]
    const lane = p => p.lane+offset
    let points
    if (a.isOwner || b.isOwner) {
      const owner = a.isOwner ? a : b
      const bot = a.isOwner ? b : a
      const botLane = lane(bot)
      const [botX,botY] = port(bot)
      const ownerY = clamp(owner.y+owner.h/2+bridgeOffset,owner.y+10,owner.y+owner.h-10)
      const leftSide = botLane < owner.x + owner.w/2
      const ownerX = leftSide ? owner.x : owner.x+owner.w
      const clearsHoriz = botLane <= owner.x-10 || botLane >= owner.x+owner.w+10
      const uBox = graph.unassignedBox
      const hitsUnassigned = uBox && ownerY >= uBox.y-4 && ownerY <= uBox.y+uBox.h+4 &&
        Math.min(ownerX,botLane) <= uBox.x+uBox.w+4 && Math.max(ownerX,botLane) >= uBox.x-4
      if (clearsHoriz && !hitsUnassigned) {
        points = [[ownerX,ownerY],[botLane,ownerY],[botLane,botY],[botX,botY]]
      } else {
        const y = org.bridge+bridgeOffset
        const cornerX = leftSide ? Math.max(4,owner.x-14+offset) : owner.x+owner.w+14+offset
        points = [[ownerX,ownerY],[cornerX,ownerY],[cornerX,y],[botLane,y],[botLane,botY],[botX,botY]]
      }
      if (b.isOwner) points.reverse()
    } else {
      const [sx,sy] = port(a), [tx,ty] = port(b)
      if (a.col === b.col) {
        const x = lane(a)
        points = [[sx,sy],[x,sy],[x,ty],[tx,ty]]
      } else {
        const y = org.bridge+bridgeOffset
        points = [[sx,sy],[lane(a),sy],[lane(a),y],
          [lane(b),y],[lane(b),ty],[tx,ty]]
      }
    }
    const clean = points.filter((p,i) => !i || p[0] !== points[i-1][0] || p[1] !== points[i-1][1])
    if (clean.length < 2) return null
    const start = clean[0], nextPt = clean[1], prevPt = clean.at(-2), end = clean.at(-1)
    const startDeg = +(Math.atan2(nextPt[1]-start[1],nextPt[0]-start[0])*180/Math.PI).toFixed(2)
    const endDeg = +(Math.atan2(end[1]-prevPt[1],end[0]-prevPt[0])*180/Math.PI).toFixed(2)
    return {d:roundedPath(clean),points:clean,source:a,sx:start[0],sy:start[1],tx:end[0],ty:end[1],startDeg,endDeg,destination:b}
  }

  function orgPlace(el,p) {
    Object.assign(el.style,{
      left:`${p.x}px`,top:`${p.y}px`,width:`${p.w}px`,height:`${p.h}px`
    })
  }

  function layout() {
    const g = graph, w = viewport.clientWidth, h = viewport.clientHeight
    if (!w || !h) return
    const columns = org.mode==='compact' ? 1 : org.mode==='full' ? 6 : clamp(Math.floor(w/226),1,6)
    const ids = [...(g.roster || bots.keys())]
    const signature = JSON.stringify([locale,columns,reporting.revision,
      ids.map(id=>[id,teamColors.get(bots.get(id).team)])])
    if (g.signature === signature) {
      if (g.mode === 'manual') constrain(true)
      else fit(g.mode)
      return
    }

    const focus = document.activeElement
    const anchorId = selected || focus?.dataset?.bot
    const anchor = g.positions.get(anchorId)
    const previous = anchor && {x:g.x+anchor.x*g.scale,y:g.y+anchor.y*g.scale}
    g.signature = signature
    g.positions.clear()
    g.rails = []
    $('effects').replaceChildren()
    const map = $('map')
    const order = []
    const rail = (from,to,color,points) =>
      g.rails.push({from,to,color,d:roundedPath(points)})
    const units = bots.size && data.organization?.units || []
    const tree = pulse.reportLayout(ids,reporting.parents,columns,units)
    const gap = units.length ? 24 : 32
    graph.grouped = !!units.length
    graph.unassignedBox = tree.positions.get(undefined) || null
    viewport.classList.toggle('grouped',graph.grouped)
    const owner = tree.positions.get(null)
    org.bridge = owner.y+owner.h+gap*0.75
    if (bots.size) g.positions.set('owner',{...owner,isOwner:true})

    if (!org.owner) {
      org.owner = document.createElement('button')
      org.owner.type = 'button'
      org.owner.setAttribute('aria-controls','commandCenter')
      org.owner.onclick = () => {
        commands.show(true,org.owner)
      }
      org.owner.className = 'orgOwner'
      org.owner.innerHTML = `<svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24"
        fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 7 0 0 1 16 0v2"/></svg><strong></strong>`
    }
    org.owner.box = owner
    renderOrgControls()
    orgPlace(org.owner,owner)
    if (bots.size) order.push(org.owner)
    else org.owner.remove()

    $('unassignedRoot')?.remove()
    all('#map .reportUnit').forEach(el => el.remove())
    if (bots.size) {
      for (const [id,box] of tree.positions) {
        if (id===null) continue
        if (id===undefined) {
          const heading = document.createElement('div')
          heading.id = 'unassignedRoot'
          heading.innerHTML = `<span>${esc(t('unassigned'))}</span><span class="orgCount">${box.count}</span>`
          orgPlace(heading,box)
          order.push(heading)
          continue
        }
        if (box.unit) {
          const {kind,team} = box.unit
          const name = teams.get(team) || box.unit.name
          const heading = document.createElement('div')
          heading.dataset.unit = id
          heading.className = 'reportUnit '+kind
          heading.title = name
          heading.innerHTML = `<strong>${esc(name)}</strong>`+
            (kind==='source' ? '' : `<span class="orgCount">${box.count}</span>`)
          orgPlace(heading,box)
          order.push(heading)
          continue
        }
        const node = g.nodes.get(id)
        g.positions.set(id,box)
        orgPlace(node,box)
        order.push(node)
      }
      for (const {from,to,points} of tree.edges) {
        const color = from===undefined ? 'var(--unassigned-rail)' : teamColors.get(bots.get(from)?.team) || 'var(--report-rail)'
        rail(from===undefined ? 'unassigned' : from ?? 'owner',to,color,points)
      }
    }
    for (let i=0;i<order.length;i++) {
      if (map.children[i] !== order[i]) map.insertBefore(order[i],map.children[i] || null)
    }
    g.width = bots.size ? tree.width : 0
    g.height = bots.size ? tree.height : 0
    world.style.width = `${g.width}px`
    world.style.height = `${g.height}px`
    for (const id of ['lines','flows','effects']) {
      $(id).setAttribute('viewBox',`0 0 ${Math.max(g.width,1)} ${Math.max(g.height,1)}`)
    }
    drawLines()
    // Rebuild active paths against the new geometry after the snapshot is complete.
    if (g.events.length) queueMicrotask(playEvents)
    $('preview').disabled = !bots.size
    if (!bots.size) {
      g.x = g.y = 0
      if (!g.locked) g.scale = 1
      g.reveal = ''
      transform()
      return
    }
    if (g.mode === 'manual') {
      const next = g.positions.get(anchorId)
      if (previous && next) {
        g.x = previous.x-next.x*g.scale
        g.y = previous.y-next.y*g.scale
      }
      constrain(true)
    } else fit(g.mode)
    if (focus?.isConnected && map.contains(focus) && !focus.hidden && focus !== document.activeElement) {
      focus.focus({preventScroll:true})
    }
    if (g.reveal && g.mode==='auto' && org.mode!=='full') revealNode(g.reveal)
    g.reveal = ''
  }

  function scheduleLayout() {
    cancelAnimationFrame(graph.frame)
    graph.frame = requestAnimationFrame(layout)
  }

  function renderMap() {
    const groups = bots.size ? new Set([...orgIds,...[...bots.values()].map(b=>b.team)]).size : 0
    $('total').textContent = t('total',{teams:groups,bots:bots.size})
    $('graphEmpty').hidden = !!bots.size
    renderInto('graphEmpty',!received && !failure ? empty(t('loading')) :
      data.error || failure ? empty(t('loadError'),t('loadHelp')) : empty(t('noRoster'),t('rosterHelp')))
    for (const [id,node] of graph.nodes) {
      if (!bots.has(id)) { node.remove(); graph.nodes.delete(id) }
    }
    const counts = new Map()
    for (const id of reporting.parents.values()) counts.set(id,(counts.get(id)||0)+1)
    for (const b of bots.values()) {
      let node = graph.nodes.get(b.id)
      if (!node) {
        node = document.createElement('button')
        node.type = 'button'
        node.dataset.bot = b.id
        node.dataset.key = `bot-${b.id}`
        node.setAttribute('aria-controls','detail')
        graph.nodes.set(b.id,node)
        $('map').append(node)
      }
      const s = activity(b)
      const active = jobsOf(b.id).filter(isActive)
      const blocked = active.find(blockedTask)
      const current = active.find(job => job.kind==='worker' && job.state==='working') ||
        active.find(job => job.state === 'working') ||
        active.find(job => job.state === 'blocked') || active[0]
      const model = b.model || t('noModel')
      const task = current ? current.title || t('unnamed') : t('noCurrent')
      const parent = reporting.parents.get(b.id)
      const relationship = parent===undefined ? t('unassigned') : t('reportsTo')+' '+reportName(parent)
      const count = counts.get(b.id)
      const title = data.organization?.titles?.[b.id]
      const label = [title,b.name,b.specialty,teams.get(b.team),relationship,
        count && t('directReports',{count}),model,t(s),task,
        blocked && s!=='blocked' && t('blocked'),blocked && blocked!==current && blocked.title].filter(Boolean).join(' · ')
      node.classList.add('node')
      node.classList.toggle('dim',!memberMatches(b))
      node.classList.toggle('on',!!current)
      node.classList.toggle('paused',!!b.paused)
      node.style.setProperty('--c',teamColors.get(b.team))
      node.style.setProperty('--s',`var(--${s})`)
      node.dataset.live = String(workingBot(s))
      node.dataset.blocked = String(!!blocked)
      node.dataset.state = s
      node.setAttribute('aria-pressed',String(b.id === (reporting.editing ? reporting.member : selected)))
      node.setAttribute('aria-controls',reporting.editing ? 'reportEditor' : 'detail')
      if (reporting.editing) node.removeAttribute('aria-haspopup')
      else node.setAttribute('aria-haspopup','dialog')
      node.setAttribute('aria-label',label)
      node.title = label
      const badge = code(b)
      const name = title && title.startsWith(badge+' ') ? title.slice(badge.length+1) : title || b.name
      const html = `<span class="disc">${esc(badge)}</span>
        ${count ? `<span class="reportCount" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 2v5m-5 6V7h10v6M8 7v6"/></svg>${count}</span>` : ''}
        <span class="nodeName">${esc(name || t('unknownMember'))}</span>
        <span class="nodeMeta"><span class="cut flex role">${esc(b.specialty || teams.get(b.team))}</span>${status(s)}</span>
        <span class="nodeTask${current ? '' : ' quiet'}"><span class="cut flex">${esc(task)}</span>
        ${active.length > 1 ? `<small>+${active.length-1}</small>` : ''}${blocked ? blockAlert() : ''}</span>`
      if (node.previousMarkup !== html) {
        node.previousMarkup = html
        node.innerHTML = html
      }
    }
    layout()
  }

  const eventRoute = event => routeBetween(event.from,event.to,
    {dispatch:-4,collaboration:0,message:4,escalation:0}[event.type] ?? 0)

  // Multi-state collaboration rendering, #flowsToggle, #flowPopover & debounced #flowStatus.
  const flows = new Map()
  let lastPairs = new Map()
  const collaborations = pulse.collaborationClock(drawCollaborations)
  const hasLifecycle = () => Array.isArray(data.activeCollaborations)
  const arrow = 'M-9-6 6 0-9 6-5 0Z'
  const fineHover = matchMedia('(hover: hover) and (pointer: fine)')
  const flowPopover = $('flowPopover')
  const flowToggle = $('flowsToggle')
  const flowState = {
    open:false,pinned:false,mode:'all',pairKey:'',opener:null,
    hoverTimer:0,leaveTimer:0,legendUserToggled:false,legendOpen:false,
    statusTimer:0,statusSig:'',hadFlows:false
  }

  function compactAge(ms) {
    const m = Math.max(0,Math.floor(ms/60000))
    if (m < 1) return '<1m'
    if (m < 60) return m+'m'
    const h = Math.floor(m/60)
    if (h < 24) return h+'h'
    return Math.floor(h/24)+'d'
  }
  function formatAge(ms) {
    const m = Math.max(0,Math.floor(ms/60000))
    if (m < 1) return t('flowAgeNow')
    if (m < 60) return t('flowAgeMinutes',{n:m})
    const h = Math.floor(m/60)
    if (h < 24) return t('flowAgeHours',{n:h})
    return t('flowAgeDays',{n:Math.floor(h/24)})
  }
  const collabStatePriority = {needs_you:1,active:2,delegated:3,waiting:4,queued:5,replied:6,completed:7,unanswered:8}
  const persistentCollabStates = new Set(['needs_you','active','delegated','waiting','queued'])
  const pulseCollabStates = new Set(['replied','completed','unanswered'])
  function compareCollabOrder(a, b) {
    const pa = collabStatePriority[a.state] ?? 99
    const pb = collabStatePriority[b.state] ?? 99
    if (pa !== pb) return pa - pb
    const ka = a.kind === 'handoff' ? 0 : 1
    const kb = b.kind === 'handoff' ? 0 : 1
    if (ka !== kb) return ka - kb
    const ua = Number(a.updatedAt) || Number(a.startedAt) || 0
    const ub = Number(b.updatedAt) || Number(b.startedAt) || 0
    if (ub !== ua) return ub - ua
    return String(a.id).localeCompare(String(b.id),'en')
  }
  function livePersistentRequestIds(pairs) {
    const ids = new Set()
    for (const pair of pairs.values()) {
      for (const edge of pair.edges) {
        if (persistentCollabStates.has(edge.state)) {
          ids.add(String(edge.requestId || edge.id))
        }
      }
    }
    return ids
  }
  function isCompanionReplyPulse(edge, liveIds) {
    if (edge.state !== 'replied' || edge.direction !== 'return') return false
    const reqId = String(edge.requestId || (String(edge.id).includes(':reply') ? String(edge.id).split(':reply')[0] : ''))
    return !!(reqId && liveIds.has(reqId) && (edge.source === 'reply_pulse' || edge.requestId === reqId))
  }
  function flowDisplayEndpoints(item) {
    if (item.state === 'unanswered' && item.direction === 'return') {
      return {from:item.to,to:item.from}
    }
    return {from:item.from,to:item.to}
  }

  function agingHint(edge, wall) {
    if (pulseCollabStates.has(edge.state)) {
      const ref = edge.resolvedAt || edge.updatedAt || edge.startedAt || wall
      return formatAge(Math.max(0, wall - ref))
    }
    const ageMs = Math.max(0, wall - (edge.startedAt || edge.updatedAt || wall))
    const idleMs = Math.max(0, wall - (edge.updatedAt || edge.startedAt || wall))
    const age = formatAge(ageMs)
    if (ageMs < 3600000) return age
    if (edge.state==='waiting') return t(ageMs>=86400000 ? 'flowAgingExtendedWait' : 'flowAgingWaiting',{age})
    if (edge.state==='needs_you') return t('flowAgingNeedsYou',{age})
    if (['active','delegated','queued'].includes(edge.state) && idleMs>=86400000) return t('flowAgingQuiet',{age})
    if (edge.state==='active' || edge.state==='delegated') return t('flowAgingRunning',{age})
    return age
  }

  function canRenderEndpoint(id) {
    return id==='owner' ? bots.size>0 : bots.has(id)
  }

  function flowBadgeText(pair, wall) {
    const ageMs = Math.max(0, wall - (pair.updatedAt || pair.startedAt || wall))
    const extra = pair.extraCount > 0 ? t('flowExtraCount',{count:pair.extraCount}) : ''
    if (pair.state==='delegated' && pair.totalWorkerCount > 0) {
      return `W${pair.totalWorkerCount}${extra ? ' '+extra : ''}`
    }
    if (pair.state==='needs_you') {
      const base = pair.aged ? `! ${compactAge(ageMs)}` : '!'
      return `${base}${extra ? ' '+extra : ''}`
    }
    if (pair.state==='waiting' && pair.aged) {
      return `|| ${compactAge(ageMs)}${extra ? ' '+extra : ''}`
    }
    return extra
  }

  function flowStartPort(kind, x, y, deg) {
    const tr = `translate(${x} ${y}) rotate(${deg})`
    if (kind==='handoff') {
      return `<g class="flowPort flowStart" transform="${tr}"><path d="M-4.5-5V5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path data-fill="solid" d="M-1.5 0 2.7-4.2 6.9 0 2.7 4.2Z"/></g>`
    }
    return `<circle class="flowPort flowStart" data-fill="hollow" r="4" transform="${tr}"/>`
  }

  function flowEndPort(state, kind, x, y, deg, startPt, startDeg) {
    const tr = `translate(${x} ${y}) rotate(${deg})`
    if (state==='queued') {
      const dock = kind==='handoff' ? '<path d="M5.5-4.8V4.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' : ''
      return `<g class="flowPort flowEnd" transform="${tr}"><circle data-fill="hollow" r="3.8"/>${dock}</g>`
    }
    if (state==='unanswered') {
      return `<g class="flowPort flowEnd flowGlyph" transform="translate(${startPt[0]} ${startPt[1]}) rotate(${startDeg})"><circle r="5.5" fill="var(--card,#151e2b)" stroke="currentColor" stroke-width="1.6"/><path d="M-2.8 2.8 2.8-2.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></g>`
    }
    if (state==='replied') {
      return `<path class="flowPort flowEnd flowGlyph" transform="${tr}" d="M-8.5-4.8 3.5 0-8.5 4.8M-14-4.8-2 0-14 4.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`
    }
    const gate = state==='waiting' ? '<path class="flowGlyph" d="M-11-4.5V4.5M-7.5-4.5V4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' : ''
    const head = kind==='handoff'
      ? '<path data-fill="solid" d="M-9-5.6 4.5 0-9 5.6-3.4 0Z"/>'
      : '<path data-fill="core" d="M-8.5-5.2 4 0-8.5 5.2-5 0Z"/>'
    return `<g class="flowPort flowEnd" transform="${tr}">${gate}${head}</g>`
  }

  function buildLegendMarkup() {
    const mini = (stroke, dash, start, end, extra='') =>
      `<svg viewBox="0 0 32 14" aria-hidden="true">${extra}<line x1="5" y1="7" x2="26" y2="7" stroke="${stroke}" stroke-width="2.2" stroke-linecap="round"${dash?` stroke-dasharray="${dash}"`:''}/>${start}${end}</svg>`
    const qStart = '<circle cx="5" cy="7" r="2.8" fill="var(--card,#151e2b)" stroke="currentColor" stroke-width="1.6"/>'
    const qEnd = '<path d="M21 3.5 28 7 21 10.5 23.2 7Z" fill="var(--beam-core,#fff)" stroke="currentColor" stroke-width="1.3"/>'
    const hStart = '<path d="M3 3.5v7" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M5 7 8 4l3 3-3 3Z" fill="currentColor"/>'
    const hEnd = '<path d="M20.5 3.5 28 7 20.5 10.5 23.5 7Z" fill="currentColor"/>'
    const kinds = [
      `<span class="flowLegendItem" style="color:var(--collab-delegated)">${mini('currentColor','',hStart,hEnd)}<span>${esc(t('flowKindHandoff'))}</span></span>`,
      `<span class="flowLegendItem" style="color:var(--collab-active)">${mini('currentColor','',qStart,qEnd)}<span>${esc(t('flowKindQuestion'))}</span></span>`
    ]
    const states = [
      ['queued','2 4',qStart,'<circle cx="26" cy="7" r="2.8" fill="var(--card,#151e2b)" stroke="currentColor" stroke-width="1.5"/>'],
      ['active','',qStart,qEnd],
      ['delegated','7 3 2 3',hStart,hEnd],
      ['waiting','5 4',qStart,'<path d="M20 4v6M23 4v6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'],
      ['needs_you','',hStart,'<circle cx="16" cy="7" r="4.8" fill="var(--card,#151e2b)" stroke="currentColor" stroke-width="1.4"/><text x="16" y="7.5" font-size="7.5" font-weight="700" fill="currentColor" text-anchor="middle" dominant-baseline="central">!</text>'],
      ['replied','6 3','<path d="M9 3.5 3 7l6 3.5M14 3.5 8 7l6 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',''],
      ['completed','','<path d="M9 3.5 3 7l6 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>','<circle cx="17" cy="7" r="4.5" fill="var(--card,#151e2b)" stroke="currentColor" stroke-width="1.4"/><path d="M15 7.2 16.5 8.8 19.2 5.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'],
      ['unanswered','3 5','<circle cx="25" cy="7" r="4" fill="var(--card,#151e2b)" stroke="currentColor" stroke-width="1.4"/><path d="M23 9 27 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>','']
    ].map(([s,dash,st,en]) =>
      `<span class="flowLegendItem" style="color:${collabStateColors[s]}">${mini('currentColor',dash,st,en)}<span>${esc(t(collabStateKeys[s]))}</span></span>`)
    return `<div class="flowLegendGrid"><span class="flowLegendSub">${esc(t('flowLegendKinds'))}</span>${kinds.join('')}<span class="flowLegendSub">${esc(t('flowLegendStates'))}</span>${states.join('')}</div>`
  }

  function renderFlowPopover() {
    if (!flowState.open) return
    const wall = Date.now()
    const allPairs = [...lastPairs.values()]
    const chartW = $('chart').clientWidth || innerWidth
    const liveIds = livePersistentRequestIds(lastPairs)
    const allVisibleEdges = allPairs.flatMap(p => p.edges)
      .filter(e => !isCompanionReplyPulse(e,liveIds))
      .sort(compareCollabOrder)
    const totalEdges = allVisibleEdges.length
    const activePair = flowState.mode==='pair' ? lastPairs.get(flowState.pairKey) : null
    const showAll = flowState.mode==='all' || !activePair
    const edges = showAll
      ? allVisibleEdges
      : activePair.edges
    const pairDisplay = activePair ? flowDisplayEndpoints(activePair) : null
    const title = showAll
      ? t('flowPopoverTitle',{count:totalEdges})
      : t('flowPairTitle',{from:flowPartyName(pairDisplay.from),to:flowPartyName(pairDisplay.to)})
    if (!flowState.legendUserToggled) {
      flowState.legendOpen = totalEdges===0 || chartW<=639
    }
    const rowsHtml = edges.map(edge => {
      const k = collabStateColors[edge.state] || 'var(--collab-active)'
      const kindLabel = t(edge.kind==='handoff' ? 'flowKindHandoff' : 'flowKindQuestion')
      const stateLabel = t(collabStateKeys[edge.state] || 'flowStateActive')
      const midReply = edge.lastRepliedAt && ['needs_you','active','delegated','waiting','queued'].includes(edge.state)
        ? `<span class="flowChip" style="color:var(--collab-replied)">${esc(t('flowMidFlightReply',{age:formatAge(Math.max(0,wall-edge.lastRepliedAt))}))}</span>` : ''
      const timeText = agingHint(edge,wall)
      const chips = []
      if (edge.itemNumber!=null) chips.push(`<span class="flowChip mono">${esc(t('flowItemBadge',{number:edge.itemNumber}))}</span>`)
      if (edge.workerCount>0) chips.push(`<span class="flowChip">${esc(edge.workerCount===1 ? t('flowWorkerOne') : t('flowWorkerMany',{count:edge.workerCount}))}</span>`)
      if (edge.confidence==='chat_inferred') chips.push(`<span class="flowChip quiet" title="${esc(t('flowInferredHint'))}">${esc(t('flowInferred'))}</span>`)
      if (edge.hasSubtaskEscalation) chips.push(`<span class="flowChip warn">${esc(t('flowEscalationNote'))}</span>`)
      const targetBot = edge.direction==='return' ? (edge.fromKind==='bot' ? edge.from : '') : (edge.toKind==='bot' ? edge.to : '')
      if (targetBot && bots.has(targetBot)) {
        chips.push(`<button type="button" class="link" data-key="flow-chat-${esc(edge.id)}" data-chat="${esc(targetBot)}" data-session="${esc(edge.chatSessionId||'')}">${esc(t('chat'))}</button>`)
      }
      const routeDisplay = flowDisplayEndpoints(edge)
      return `<div class="flowEdgeRow" data-edge="${esc(edge.id)}">
        <div class="flowEdgeMeta">
          <span class="flowKindPill">${esc(kindLabel)}</span>
          <span class="flowStatePill" style="--k:${k}">${esc(stateLabel)}</span>
          ${midReply}
          <time class="mono">${esc(timeText)}</time>
        </div>
        ${showAll ? `<div class="flowRouteLine"><bdi>${esc(flowPartyName(routeDisplay.from))}</bdi> → <bdi>${esc(flowPartyName(routeDisplay.to))}</bdi></div>` : ''}
        <p class="flowSubject">${esc(edge.subject || t('noSubject'))}</p>
        ${chips.length ? `<div class="flowChipRow">${chips.join('')}</div>` : ''}
      </div>`
    }).join('')
    const viewAllBtn = !showAll && (allPairs.length>1 || totalEdges>edges.length)
      ? `<button type="button" class="link" id="flowViewAll" data-key="flow-all">${esc(t('flowViewAll',{count:totalEdges}))}</button>` : ''
    const endedNotice = flowState.mode==='pair' && !activePair
      ? `<p class="flowPopEmpty">${esc(t('flowEnded'))}</p>` : ''
    const html = `<div class="flowPopHead">
        <h3 id="flowPopoverTitle">${esc(title)}</h3>
        ${viewAllBtn}
        <button type="button" id="flowClose" class="icon" data-key="flow-close" aria-label="${esc(t('flowClose'))}" title="${esc(t('flowClose'))}">×</button>
      </div>
      ${endedNotice}
      ${rowsHtml ? `<div class="flowEdgeList">${rowsHtml}</div>` : (!endedNotice ? `<p class="flowPopEmpty">${esc(t('flowEmpty'))}</p>` : '')}
      <details class="flowLegendDetails"${flowState.legendOpen ? ' open' : ''}>
        <summary>${esc(t('flowLegend'))}</summary>
        ${buildLegendMarkup()}
      </details>`
    renderInto('flowPopover',html)
    positionFlowPopover()
  }

  function positionFlowPopover() {
    if (!flowState.open || flowPopover.hidden) return
    const chart = $('chart')
    const cr = chart.getBoundingClientRect()
    const barH = $('graphBar').getBoundingClientRect().height
    const titleEl = chart.querySelector('.title')
    const titleH = titleEl ? titleEl.getBoundingClientRect().height : 40
    const chartW = cr.width, chartH = cr.height
    const popW = flowPopover.offsetWidth || Math.min(360, chartW-16)
    const popH = flowPopover.offsetHeight || 160
    const minY = titleH + 8
    const maxY = Math.max(minY, chartH - barH - popH - 8)
    flowPopover.style.top = ''
    flowPopover.style.bottom = ''
    if (chartW <= 480 || flowState.mode==='all') {
      const btn = flowToggle.getBoundingClientRect()
      const left = clamp(btn.left - cr.left, 8, Math.max(8, chartW - popW - 8))
      flowPopover.style.left = left+'px'
      flowPopover.style.bottom = (barH + 6)+'px'
      flowPopover.style.maxBlockSize = Math.max(120, Math.min(340, chartH - barH - titleH - 18))+'px'
      return
    }
    const pair = lastPairs.get(flowState.pairKey)
    const entry = flows.get(flowState.pairKey)
    let ax = chartW/2, ay = titleH + (chartH-titleH-barH)/2
    if (entry?.mid) {
      const vr = viewport.getBoundingClientRect()
      ax = (vr.left - cr.left) + graph.x + entry.mid.x * graph.scale
      ay = (vr.top - cr.top) + graph.y + entry.mid.y * graph.scale
    }
    const avoid = []
    if (pair) {
      for (const id of [pair.from,pair.to]) {
        const p = graph.positions.get(id)
        if (!p) continue
        const vr = viewport.getBoundingClientRect()
        const x = (vr.left - cr.left) + graph.x + p.x*graph.scale
        const y = (vr.top - cr.top) + graph.y + p.y*graph.scale
        avoid.push({x,y,r:x+p.w*graph.scale,b:y+p.h*graph.scale})
      }
    }
    const candidates = [
      {x:ax - popW/2, y:ay + 14},
      {x:ax - popW/2, y:ay - popH - 14},
      {x:ax + 14, y:ay - popH/2},
      {x:ax - popW - 14, y:ay - popH/2}
    ].map(c => ({
      x:clamp(c.x, 8, Math.max(8, chartW-popW-8)),
      y:clamp(c.y, minY, maxY)
    }))
    const overlapArea = (c, box) => {
      const ox = Math.max(0, Math.min(c.x+popW, box.r) - Math.max(c.x, box.x))
      const oy = Math.max(0, Math.min(c.y+popH, box.b) - Math.max(c.y, box.y))
      return ox*oy
    }
    let best = candidates[0], bestScore = Infinity
    for (const c of candidates) {
      const score = avoid.reduce((sum,box) => sum + overlapArea(c,box), 0)
      if (score < bestScore) { bestScore = score; best = c }
    }
    flowPopover.style.left = best.x+'px'
    flowPopover.style.top = best.y+'px'
    flowPopover.style.maxBlockSize = Math.max(120, Math.min(340, chartH - barH - titleH - 18))+'px'
  }

  function syncFlowExpanded() {
    flowToggle.setAttribute('aria-expanded',String(flowState.open && flowState.mode==='all'))
    for (const [k,{group}] of flows) {
      group.setAttribute('aria-expanded',String(flowState.open && flowState.mode==='pair' && flowState.pairKey===k))
    }
  }

  function openFlowPopover({mode='all',pairKey='',pinned=true,opener=null,focus=false}) {
    clearTimeout(flowState.hoverTimer)
    clearTimeout(flowState.leaveTimer)
    const changedTarget = flowState.mode!==mode || flowState.pairKey!==pairKey
    if (changedTarget) flowState.legendUserToggled = false
    flowState.open = true
    flowState.pinned = pinned
    flowState.mode = mode
    flowState.pairKey = pairKey
    if (opener) flowState.opener = opener
    flowPopover.hidden = false
    syncFlowExpanded()
    renderFlowPopover()
    if (focus) $('flowClose')?.focus({preventScroll:true})
  }

  function closeFlowPopover(restoreFocus = false) {
    clearTimeout(flowState.hoverTimer)
    clearTimeout(flowState.leaveTimer)
    if (!flowState.open) return
    flowState.open = false
    flowState.pinned = false
    flowState.legendUserToggled = false
    flowPopover.hidden = true
    syncFlowExpanded()
    for (const {group,badge} of flows.values()) { group.classList.remove('is-hovered'); badge?.classList.remove('is-hovered') }
    if (restoreFocus) {
      const op = flowState.opener
      if (op?.isConnected && op.getClientRects?.().length) op.focus({preventScroll:true})
      else if (flowState.mode==='pair' && flows.has(flowState.pairKey)) flows.get(flowState.pairKey).group.focus({preventScroll:true})
      else if (flowToggle.getClientRects().length) flowToggle.focus({preventScroll:true})
      else viewport.focus({preventScroll:true})
    }
    flowState.opener = null
  }

  flowToggle.onclick = () => {
    if (flowState.open && flowState.pinned && flowState.mode==='all') closeFlowPopover(false)
    else openFlowPopover({mode:'all',pinned:true,opener:flowToggle,focus:true})
  }
  flowPopover.addEventListener('click',e => {
    if (e.target.closest('#flowClose')) return closeFlowPopover(true)
    if (e.target.closest('#flowViewAll')) {
      flowState.mode = 'all'
      flowState.pinned = true
      flowState.legendUserToggled = false
      syncFlowExpanded()
      renderFlowPopover()
      $('flowClose')?.focus({preventScroll:true})
    }
  })
  flowPopover.addEventListener('toggle',e => {
    if (e.target.matches('.flowLegendDetails')) {
      flowState.legendUserToggled = true
      flowState.legendOpen = e.target.open
      positionFlowPopover()
    }
  },true)
  flowPopover.addEventListener('pointerenter',() => {
    if (!flowState.pinned) clearTimeout(flowState.leaveTimer)
  })
  flowPopover.addEventListener('pointerleave',() => {
    if (flowState.open && !flowState.pinned) {
      clearTimeout(flowState.leaveTimer)
      flowState.leaveTimer = setTimeout(() => closeFlowPopover(false),180)
    }
  })
  document.addEventListener('pointerdown',e => {
    if (!flowState.open) return
    if (flowPopover.contains(e.target) || flowToggle.contains(e.target) || e.target.closest?.('.collaborationFlow,.flowBadge')) return
    closeFlowPopover(false)
  },true)
  document.addEventListener('focusin',e => {
    if (!flowState.open) return
    if (flowPopover.contains(e.target) || flowToggle.contains(e.target) || e.target.closest?.('.collaborationFlow,.flowBadge')) return
    closeFlowPopover(false)
  })
  new ResizeObserver(() => {
    if (flowState.open) {
      if (!flowState.legendUserToggled) renderFlowPopover()
      else positionFlowPopover()
    }
  }).observe($('chart'))
  new ResizeObserver(() => {
    if (flowState.open) positionFlowPopover()
  }).observe(flowPopover)

  function scheduleFlowStatus(pairs) {
    const items = [...pairs.values()].sort(compareCollabOrder)
    const sig = items.map(p => [p.from,p.to,p.kind,p.state,p.edges.length].join(':')).sort().join('|')
    if (sig === flowState.statusSig) return
    flowState.statusSig = sig
    clearTimeout(flowState.statusTimer)
    flowState.statusTimer = setTimeout(() => {
      let text = ''
      if (items.length) {
        flowState.hadFlows = true
        const shown = items.slice(0,4).map(p => {
          const display = flowDisplayEndpoints(p)
          const params = {
            from:flowPartyName(display.from),to:flowPartyName(display.to),
            kind:t(p.kind==='handoff' ? 'flowKindHandoff' : 'flowKindQuestion'),
            state:t(collabStateKeys[p.state] || 'flowStateActive'),
            extra:p.extraCount
          }
          return t(p.extraCount>0 ? 'flowStatusItemMulti' : 'flowStatusItem',params)
        })
        if (items.length>4) shown.push(t('flowStatusMore',{count:items.length-4}))
        text = t('flowStatusActive',{count:items.length,items:shown.join(', ')})
      } else if (flowState.hadFlows) {
        flowState.hadFlows = false
        text = t('flowStatusCleared')
      }
      if ($('flowStatus').textContent !== text) $('flowStatus').textContent = text
    },2500)
  }

  function updateFlowsToggle(pairs) {
    const allPairs = [...pairs.values()]
    const liveIds = livePersistentRequestIds(pairs)
    const visibleEdges = allPairs.flatMap(p => p.edges)
      .filter(e => !isCompanionReplyPulse(e,liveIds))
      .sort(compareCollabOrder)
    const totalEdges = visibleEdges.length
    const countEl = flowToggle.querySelector('.flowsCount')
    if (countEl) countEl.textContent = String(totalEdges)
    const topState = visibleEdges[0]?.state || allPairs[0]?.state
    const topColor = topState ? (collabStateColors[topState] || 'var(--collab-active)') : 'var(--idle)'
    flowToggle.dataset.active = String(totalEdges>0)
    flowToggle.style.setProperty('--flow-tone',topColor)
    const label = t('flowSummaryTrigger',{count:totalEdges})
    flowToggle.setAttribute('aria-label',label)
    flowToggle.title = t('flowSummaryAria',{count:totalEdges})
  }

  function bindFlowGroup(el, key) {
    const targets = () => {
      const f = flows.get(key)
      return f ? [f.group, f.badge].filter(Boolean) : [el]
    }
    const opener = () => flows.get(key)?.group || el
    el.addEventListener('pointerenter',() => {
      if (!fineHover.matches || viewport.classList.contains('dragging') || reporting.editing) return
      if (flowState.open && flowState.pinned) return
      clearTimeout(flowState.leaveTimer)
      clearTimeout(flowState.hoverTimer)
      if (flowState.open && !flowState.pinned && flowState.pairKey===key) {
        for (const n of targets()) n.classList.add('is-hovered')
        return
      }
      flowState.hoverTimer = setTimeout(() => {
        if (viewport.classList.contains('dragging') || reporting.editing) return
        for (const n of targets()) n.classList.add('is-hovered')
        openFlowPopover({mode:'pair',pairKey:key,pinned:false,opener:opener(),focus:false})
      },120)
    })
    el.addEventListener('pointerleave',() => {
      clearTimeout(flowState.hoverTimer)
      for (const n of targets()) n.classList.remove('is-hovered')
      if (flowState.open && !flowState.pinned && flowState.pairKey===key) {
        clearTimeout(flowState.leaveTimer)
        flowState.leaveTimer = setTimeout(() => closeFlowPopover(false),180)
      }
    })
    el.addEventListener('click',e => {
      if (suppressClick) return
      e.stopPropagation()
      openFlowPopover({mode:'pair',pairKey:key,pinned:true,opener:opener(),focus:true})
    })
    el.addEventListener('keydown',e => {
      if (e.key==='Enter') {
        e.preventDefault()
        openFlowPopover({mode:'pair',pairKey:key,pinned:true,opener:opener(),focus:true})
      } else if (e.key===' ') {
        e.preventDefault()
      }
    })
    el.addEventListener('keyup',e => {
      if (e.key===' ') {
        e.preventDefault()
        openFlowPopover({mode:'pair',pairKey:key,pinned:true,opener:opener(),focus:true})
      }
    })
  }

  function ensureFlowLayers() {
    const svg = $('flows')
    let linesLayer = svg.querySelector('.flowLinesLayer')
    let badgesLayer = svg.querySelector('.flowBadgesLayer')
    if (!linesLayer) {
      linesLayer = document.createElementNS('http://www.w3.org/2000/svg','g')
      linesLayer.setAttribute('class','flowLinesLayer')
      svg.append(linesLayer)
    }
    if (!badgesLayer) {
      badgesLayer = document.createElementNS('http://www.w3.org/2000/svg','g')
      badgesLayer.setAttribute('class','flowBadgesLayer')
      svg.append(badgesLayer)
    }
    return {linesLayer,badgesLayer}
  }

  function routeSegments(points) {
    const segs = []
    for (let i = 0; i < points.length - 1; i++) {
      const [x1,y1] = points[i], [x2,y2] = points[i+1]
      if (Math.abs(y1-y2) <= 0.5 && Math.abs(x1-x2) > 1) {
        segs.push({axis:'h',coord:(y1+y2)/2,min:Math.min(x1,x2),max:Math.max(x1,x2)})
      } else if (Math.abs(x1-x2) <= 0.5 && Math.abs(y1-y2) > 1) {
        segs.push({axis:'v',coord:(x1+x2)/2,min:Math.min(y1,y2),max:Math.max(y1,y2)})
      }
    }
    return segs
  }

  function segmentsOverlap(a, b) {
    if (a.axis !== b.axis || Math.abs(a.coord - b.coord) > 1.5) return false
    return Math.min(a.max,b.max) - Math.max(a.min,b.min) > 4
  }

  function computeFlowOffsets(priorityEntries) {
    const n = priorityEntries.length
    const twoWayOff = graph.grouped ? 4 : 5
    const maxBridge = graph.grouped ? 4 : 5
    const maxLane = graph.grouped ? 6 : 7
    const palette = graph.grouped
      ? [0,-3,3,-6,6,-1.5,1.5,-4.5,4.5]
      : [0,-3.5,3.5,-7,7,-1.75,1.75,-5.25,5.25]
    const segList = priorityEntries.map(e => {
      const base = routeBetween(e.pair.from,e.pair.to,0,0)
      return base ? routeSegments(base.points) : []
    })
    const adj = Array.from({length:n},() => new Set())
    for (let i = 0; i < n; i++) {
      const a = priorityEntries[i].pair
      for (let j = i + 1; j < n; j++) {
        const b = priorityEntries[j].pair
        const reverse = a.from === b.to && a.to === b.from
        const shared = !reverse && segList[i].some(sa => segList[j].some(sb => segmentsOverlap(sa,sb)))
        if (reverse || shared) {
          adj[i].add(j)
          adj[j].add(i)
        }
      }
    }
    const offsets = new Map()
    const seen = new Set()
    for (let i = 0; i < n; i++) {
      if (seen.has(i)) continue
      const comp = []
      const q = [i]
      seen.add(i)
      while (q.length) {
        const cur = q.pop()
        comp.push(cur)
        for (const nb of adj[cur]) {
          if (!seen.has(nb)) { seen.add(nb); q.push(nb) }
        }
      }
      if (comp.length === 1) {
        offsets.set(priorityEntries[comp[0]].key,{laneOff:0,bridgeOff:0})
        continue
      }
      if (comp.length === 2) {
        const [ia,ib] = comp
        const a = priorityEntries[ia], b = priorityEntries[ib]
        const reverse = a.pair.from === b.pair.to && a.pair.to === b.pair.from
        const aOff = reverse
          ? (a.pair.from < a.pair.to ? -twoWayOff : twoWayOff)
          : (a.key < b.key ? -twoWayOff : twoWayOff)
        offsets.set(a.key,{laneOff:aOff,bridgeOff:aOff})
        offsets.set(b.key,{laneOff:-aOff,bridgeOff:-aOff})
        continue
      }
      comp.sort((a,b) => a - b)
      const assigned = new Map()
      for (const idx of comp) {
        const used = [...adj[idx]].filter(nb => assigned.has(nb)).map(nb => assigned.get(nb))
        let chosen = palette.find(slot => !used.includes(slot))
        if (chosen === undefined) {
          let bestDist = -1
          chosen = 0
          for (const slot of palette) {
            const d = used.length ? Math.min(...used.map(u => Math.abs(slot-u))) : Infinity
            if (d > bestDist) { bestDist = d; chosen = slot }
          }
        }
        assigned.set(idx,chosen)
        const bridgeOff = +(chosen * (maxBridge / maxLane)).toFixed(2)
        offsets.set(priorityEntries[idx].key,{laneOff:chosen,bridgeOff})
      }
    }
    return offsets
  }

  function pickMarkerPoint(points, placedMarkers, preferredRatio = 0.5) {
    const startIdx = points.length >= 4 ? 1 : 0
    const endIdx = points.length >= 4 ? points.length - 2 : points.length - 1
    const segs = []
    for (let i = startIdx; i < endIdx; i++) {
      const a = points[i], b = points[i+1]
      const len = Math.hypot(b[0]-a[0],b[1]-a[1])
      if (len > 0) segs.push({a,b,len})
    }
    if (!segs.length) {
      segs.push({a:points[0],b:points.at(-1),len:Math.hypot(points.at(-1)[0]-points[0][0],points.at(-1)[1]-points[0][1])})
    }
    segs.sort((x,y) => y.len - x.len)
    const minDistance = pt => placedMarkers.length
      ? Math.min(...placedMarkers.map(m => Math.hypot(pt.x-m.x,pt.y-m.y)))
      : Infinity
    const candidates = []
    segs.forEach((seg, idx) => {
      if (idx > 0 && seg.len < 48) return
      const ratios = idx === 0 ? [preferredRatio,0.32,0.68,0.22,0.78] : [0.5,0.32,0.68]
      for (const r of ratios) {
        const pt = {
          x:+(seg.a[0]+(seg.b[0]-seg.a[0])*r).toFixed(2),
          y:+(seg.a[1]+(seg.b[1]-seg.a[1])*r).toFixed(2)
        }
        candidates.push({pt,dist:minDistance(pt)})
      }
    })
    const clear = candidates.find(c => c.dist >= 26)
    if (clear) return clear.pt
    candidates.sort((x,y) => y.dist - x.dist)
    return candidates[0].pt
  }

  function reconcileChildOrder(parent, orderedNodes) {
    for (let i = 0; i < orderedNodes.length; i++) {
      if (parent.children[i] !== orderedNodes[i]) {
        parent.insertBefore(orderedNodes[i],parent.children[i] || null)
      }
    }
  }

  function drawCollaborations(pairs = collaborations.refresh()) {
    lastPairs = pairs
    const wall = Date.now()
    const {linesLayer,badgesLayer} = ensureFlowLayers()
    const priorityEntries = []
    for (const [key,pair] of pairs) {
      const {from,to} = pair
      if (!from || !to || from===to) continue
      if (!canRenderEndpoint(from) || !canRenderEndpoint(to)) continue
      priorityEntries.push({key,pair})
    }
    priorityEntries.sort((a,b) => compareCollabOrder(a.pair,b.pair))

    const offsets = computeFlowOffsets(priorityEntries)
    const placedMarkers = []
    const mounted = new Map()
    const planned = []
    for (const {key,pair} of priorityEntries) {
      const {from,to} = pair
      const twoWay = pairs.has(JSON.stringify([to,from]))
      const off = offsets.get(key) || {laneOff:0,bridgeOff:0}
      const route = routeBetween(from,to,off.laneOff,off.bridgeOff)
      if (!route) continue
      // P1-1: worker/local.mjs and fixtures already set (from,to) = (responder,requester) on return rows.
      const activePts = route.points
      const badgeLabel = flowBadgeText(pair, wall)
      const needsMarker = !!(badgeLabel || pair.state==='completed')
      const preferredRatio = twoWay ? (from < to ? 0.38 : 0.62) : 0.5
      const mid = needsMarker
        ? pickMarkerPoint(activePts,placedMarkers,preferredRatio)
        : longestInteriorPoint(activePts,preferredRatio)
      if (needsMarker) {
        placedMarkers.push(mid)
        if (badgeLabel && pair.state==='completed') placedMarkers.push({x:mid.x,y:mid.y-15})
      }
      planned.push({key,pair,activePts,badgeLabel,mid})
      mounted.set(key,pair)
    }

    const orderedGroups = []
    const orderedBadges = []
    // Paint in reverse priority order: 8 unanswered (bottom) -> 1 needs_you (top).
    for (let i = planned.length - 1; i >= 0; i--) {
      const {key,pair,activePts,badgeLabel,mid} = planned[i]
      const {from,to} = pair
      const d = roundedPath(activePts)
      const start = activePts[0], nextPt = activePts[1], prevPt = activePts.at(-2), end = activePts.at(-1)
      const startDeg = +(Math.atan2(nextPt[1]-start[1],nextPt[0]-start[0])*180/Math.PI).toFixed(2)
      const endDeg = +(Math.atan2(end[1]-prevPt[1],end[0]-prevPt[0])*180/Math.PI).toFixed(2)
      const geomSig = [d,pair.kind,pair.state,pair.direction,badgeLabel,mid.x,mid.y,pair.aged,pair.stale,locale].join('|')
      const kindLabel = t(pair.kind==='handoff' ? 'flowKindHandoff' : 'flowKindQuestion')
      const stateLabel = t(collabStateKeys[pair.state] || 'flowStateActive')
      const display = flowDisplayEndpoints(pair)
      const ariaLabel = t(pair.extraCount>0 ? 'flowLineAriaMulti' : 'flowLineAria',{
        from:flowPartyName(display.from),to:flowPartyName(display.to),kind:kindLabel,state:stateLabel,extra:pair.extraCount
      })
      const previous = flows.get(key)
      if (previous?.geomSig === geomSig) {
        previous.group.dataset.exiting = String(!!pair.exiting)
        previous.group.dataset.aged = String(!!pair.aged)
        previous.group.dataset.stale = String(!!pair.stale)
        previous.group.setAttribute('aria-label',ariaLabel)
        if (previous.badge) previous.badge.dataset.exiting = String(!!pair.exiting)
        previous.mid = mid
        orderedGroups.push(previous.group)
        if (previous.badge) orderedBadges.push(previous.badge)
        continue
      }
      const group = document.createElementNS('http://www.w3.org/2000/svg','g')
      group.setAttribute('class','collaborationFlow')
      group.setAttribute('tabindex','0')
      group.setAttribute('role','button')
      group.setAttribute('aria-controls','flowPopover')
      group.setAttribute('aria-expanded',String(flowState.open && flowState.mode==='pair' && flowState.pairKey===key))
      group.setAttribute('aria-label',ariaLabel)
      group.dataset.from = from
      group.dataset.to = to
      group.dataset.kind = pair.kind
      group.dataset.state = pair.state
      group.dataset.pair = key
      group.dataset.exiting = String(!!pair.exiting)
      group.dataset.aged = String(!!pair.aged)
      group.dataset.stale = String(!!pair.stale)
      group.style.setProperty('--flight',`path('${d}')`)
      const headShape = pair.kind==='handoff'
        ? 'M-5.4 0 0-4.3 5.4 0 0 4.3Z'
        : 'M-6.5-4.2 4.5 0-6.5 4.2-3.8 0Z'
      const completedGlyph = pair.state==='completed'
        ? `<g class="flowGlyph flowCompletedGlyph" data-from="${esc(from)}" data-to="${esc(to)}" transform="translate(${mid.x} ${mid.y})"><circle r="6.5" fill="var(--card,#151e2b)" stroke="currentColor" stroke-width="1.6"/><path d="M-2.8 .2-.8 2.3 3.1-2.1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g>` : ''
      group.innerHTML = `<path class="route flowCasing" d="${d}"/>
        <path class="route flowTrack" d="${d}"/>
        <path class="route flowLine" d="${d}"/>
        ${pair.state==='unanswered' ? '' : flowStartPort(pair.kind,start[0],start[1],startDeg)}
        ${flowEndPort(pair.state,pair.kind,end[0],end[1],endDeg,start,startDeg)}
        ${completedGlyph}
        <path class="flowHead" data-kind="${pair.kind}" d="${headShape}"/>
        <path class="route flowHit" d="${d}"/>`
      bindFlowGroup(group,key)
      previous?.group.remove()
      previous?.badge?.remove()
      linesLayer.append(group)
      orderedGroups.push(group)
      let badge = null
      if (badgeLabel) {
        const badgeOffsetY = pair.state==='completed' ? -15 : 0
        const badgeWidth = Math.max(20,Math.ceil(badgeLabel.length*6+10))
        badge = document.createElementNS('http://www.w3.org/2000/svg','g')
        badge.setAttribute('class','flowBadge')
        badge.setAttribute('aria-hidden','true')
        badge.dataset.pair = key
        badge.dataset.from = from
        badge.dataset.to = to
        badge.dataset.state = pair.state
        badge.dataset.exiting = String(!!pair.exiting)
        badge.style.color = collabStateColors[pair.state] || 'var(--collab-active)'
        badge.setAttribute('transform',`translate(${mid.x} ${mid.y+badgeOffsetY})`)
        badge.innerHTML = `<rect x="${-badgeWidth/2}" y="-8" width="${badgeWidth}" height="16" rx="8"/><text y="0.5">${esc(badgeLabel)}</text>`
        bindFlowGroup(badge,key)
        badgesLayer.append(badge)
        orderedBadges.push(badge)
      }
      flows.set(key,{group,badge,path:d,geomSig,mid})
    }
    for (const [key,{group,badge}] of flows) {
      if (!mounted.has(key)) {
        group.remove()
        badge?.remove()
        flows.delete(key)
      }
    }
    reconcileChildOrder(linesLayer,orderedGroups)
    reconcileChildOrder(badgesLayer,orderedBadges)
    $('flows').setAttribute('aria-hidden',String(mounted.size===0))
    updateFlowsToggle(mounted)
    scheduleFlowStatus(mounted)
    if (flowState.open) renderFlowPopover()
  }

  function drawLines() {
    const markers = Object.entries(eventColors).map(([type,color]) =>
      `<marker id="arrow-${type}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse">
        <path d="M0 0L8 4L0 8L2 4Z" fill="${color}"/></marker>`).join('')
    const rails = graph.rails.map(r =>
      `<path class="route" data-from="${esc(r.from)}" data-to="${esc(r.to)}" d="${r.d}" stroke="${r.color}"/>`).join('')
    const recent = new Map()
    for (const event of graph.events) {
      if (event.from===event.to) continue
      if (event.type==='message' && lastPairs.has(JSON.stringify([event.from,event.to]))) continue
      recent.set(JSON.stringify([event.from,event.to,event.type]),event)
    }
    let paths = ''
    for (const event of recent.values()) {
      const route = eventRoute(event)
      if (!route) continue
      paths += `<path class="route eventLine" data-event-type="${event.type}" d="${route.d}"
        stroke="${eventColors[event.type]}" marker-end="url(#arrow-${event.type})"/>`
    }
    $('lines').classList.toggle('history',hasLifecycle())
    renderInto('lines',`<defs>${markers}</defs><g class="rails">${rails}</g><g class="hints">${paths}</g>`)
    drawCollaborations()
  }

  const eventBurstMs = 6200
  const liveDuration = () => reduce.matches ? 2600 : eventBurstMs
  const burstFrame = (name,p) =>
    `<rect class="${name}" x="${p.x-2}" y="${p.y-2}" width="${p.w+4}" height="${p.h+4}" rx="11"/>`

  function burst(route,type,delay = 0,event = null) {
    const group = document.createElementNS('http://www.w3.org/2000/svg','g')
    group.setAttribute('class',event ? 'burst event' : 'burst preview')
    group.dataset.eventType = type
    if (event) {
      group.dataset.eventId = event.id
      group.dataset.from = event.from
      group.dataset.to = event.to
    }
    const travel = event
      ? {dispatch:2620,collaboration:2950,message:2230,escalation:2400}
      : {dispatch:1050,collaboration:1350,message:870,escalation:1100}
    group.style.setProperty('--beam',eventColors[type])
    group.style.setProperty('--travel',travel[type]+'ms')
    group.style.setProperty('--delay',`${delay}ms`)
    group.style.setProperty('--life',eventBurstMs+'ms')
    const {d,sx,sy,tx,ty,source,destination} = route
    group.style.setProperty('--flight',`path('${d}')`)
    const ring = `cx="${tx}" cy="${ty}" r="7"`
    // All passes follow this single, locally computed route. No event text enters SVG.
    const path = name => `<path class="${name}" d="${d}" pathLength="100"/>`
    const echo = (lag,r) => `<g class="echo" style="--lag:${lag}ms">
      ${path('trail')}<circle class="spark" r="${r}"/></g>`
    const launch = !event ? '' : `${path('channel')}${burstFrame('source',source)}
      <circle class="ring departure" cx="${sx}" cy="${sy}" r="7"/>
      <circle class="emitter" cx="${sx}" cy="${sy}" r="4.5"/>`
    const lead = event
      ? `<path class="spark heading" d="${arrow}"/>`
      : '<circle class="spark" r="3"/>'
    group.innerHTML = `${launch}${path('trail')}${path('trail core')}
      <circle class="spark glow" r="6"/>${lead}
      ${event && !reduce.matches ? echo(580,3.6)+echo(1160,2.5) : ''}
      ${burstFrame('arrival',destination)}
      <circle class="ring" ${ring}/><circle class="halo" ${ring}/>
      ${event ? `<path class="receipt" d="${arrow}" transform="translate(${tx-4} ${ty})"/>` : ''}`
    $('effects').append(group)
    const lifetime = event ? delay+liveDuration() : reduce.matches ? 1100 : delay+2300
    setTimeout(() => group.remove(),Math.max(0,lifetime))
  }

  function renderGraphHint() {
    const available = data.eventsAvailable && !data.error
    const free = t('panFree'), locked = t('panLocked')
    const pan = graph.locked ? locked : free
    const node = reporting.editing ? t('editNode') : t('reportHint').split(' · ')[0]
    const activity = graph.previewing ? t(reduce.matches ? 'staticPreview' : 'previewing') :
      !available && received ? t('unavailable') : ''
    const variant = (panText,active) => `<span class="hintLine${active ? '' : ' hintReserve'}"${active ? '' : ' aria-hidden="true"'}>`+
      [activity,node,...panText.split(' · ')].filter(Boolean)
        .map((part,i)=>`<span>${i?'· ':''}${esc(part)}</span>`).join('')+'</span>'
    renderInto('hint',variant(free,!graph.locked)+variant(locked,graph.locked))
    $('zoomLock').disabled = !graph.key
    $('zoomLock').setAttribute('aria-pressed',String(graph.locked))
    $('lockTip').textContent = $('zoomLock').title = t(graph.locked ? 'unlockZoom' : 'lockCurrent')
    $('graphHelp').textContent = reporting.editing ? t('editReportHint')+' '+pan :
      graph.locked ? node+' · '+pan : t('graphHelp')
    $('preview').querySelector('span').textContent = t(graph.previewing ? 'replay' : 'preview')
  }

  function updateEvents() {
    const now = Date.now()
    const unique = new Map()
    if (data.eventsAvailable && !data.error) {
      for (const raw of data.events || []) {
        if (raw.type==='collaboration' || raw.id == null || !Object.hasOwn(eventColors,raw.type)) continue
        const at = Number(raw.at)
        if (!Number.isFinite(at) || now-at > 60000 || at-now > 60000) continue
        const event = {id:keyOf(raw.id),from:keyOf(raw.from),to:keyOf(raw.to),at,type:raw.type}
        if (event.id && event.from!==event.to && canRenderEndpoint(event.from) && canRenderEndpoint(event.to)) unique.set(event.id,event)
      }
    }
    graph.events = [...unique.values()].sort((a,b) => a.at-b.at)
    for (const [id,at] of graph.seen) {
      if (now-at > 120000) graph.seen.delete(id)
    }
    drawLines()
    renderGraphHint()
    playEvents()
  }

  function playEvents() {
    // Keep all recent records and routes, but bound the expensive SVG effects.
    const now = Date.now()
    const recent = graph.events.filter(e => now-e.at <= 60000).slice(-12)
    const active = new Set(recent.map(e => e.id))
    const running = new Set()
    for (const group of all('#effects .event')) {
      const id = group.dataset.eventId
      if (!active.has(id)) group.remove()
      else running.add(id)
    }
    if (!recent.length || document.hidden || folded() || document.querySelector('dialog:modal')) return
    const box = viewport.getBoundingClientRect()
    if (!box.width || !box.height || box.bottom <= 0 || box.top >= innerHeight) return

    let index = 0
    for (const event of recent) {
      if (running.has(event.id)) continue
      const route = eventRoute(event)
      if (!route) continue
      // Preserve the original start on relayout. Unseen events only start on a visible chart.
      const start = graph.seen.get(event.id) ?? now + index++ * 140
      if (now-start >= liveDuration()) continue
      graph.seen.set(event.id,start)
      burst(route,event.type,start-now,event)
    }
  }

  function stopPreview() {
    clearTimeout(graph.previewTimer)
    all('#effects .preview').forEach(el => el.remove())
    graph.previewing = false
    $('preview').classList.remove('playing')
  }

  function preview() {
    stopPreview()
    const ids = [...graph.positions.keys()].filter(id => id !== 'owner')
    if (!ids.length) return
    let delay = 0
    for (let i = 0; i < ids.length; i++) {
      const from = ids[i], to = ids[(i+1)%ids.length]
      const route = routeBetween(from,to)
      if (!route) continue
      delay = Math.min(3000,i*125)
      burst(route,['dispatch','collaboration','message'][i%3],delay)
    }
    graph.previewing = true
    $('preview').classList.add('playing')
    renderGraphHint()
    graph.previewTimer = setTimeout(() => {
      stopPreview()
      renderGraphHint()
    },reduce.matches ? 1200 : delay+2300)
  }

  const pointers = new Map()
  let gesture = null, suppressClick = false, suppressTimer
  const point = e => {
    const rect = viewport.getBoundingClientRect()
    return {x:e.clientX-rect.left,y:e.clientY-rect.top}
  }

  function cancelReportDrag() {
    const drag = reporting.drag
    if (!drag) return
    drag.source.classList.remove('dragSource')
    drag.target?.classList.remove('dropTarget','invalid')
    $('dragGuide').hidden = true
    reporting.drag = null
  }

  function updateReportDrag(e) {
    const drag = reporting.drag
    const target = document.elementFromPoint(e.clientX,e.clientY)?.closest('#map .node,#map .orgOwner')
    const parent = target?.dataset.bot ?? null
    const invalid = createsCycle(drag.id,parent)
    if (drag.target!==target) drag.target?.classList.remove('dropTarget','invalid')
    drag.target = target
    target?.classList.add('dropTarget')
    target?.classList.toggle('invalid',invalid)
    const guide = $('dragGuide')
    guide.textContent = invalid ? t('reportCycle') :
      reportName(drag.id)+(target ? ' → '+reportName(parent) : '')
    guide.hidden = false
    guide.classList.toggle('invalid',invalid)
    const {x,y} = point(e)
    guide.style.left = clamp(x+12,4,viewport.clientWidth-guide.offsetWidth-4)+'px'
    guide.style.top = (y<guide.offsetHeight+18 ? y+16 : y-guide.offsetHeight-14)+'px'
  }

  function beginGesture() {
    const [a,b] = [...pointers.values()]
    if (!a) { gesture = null; return }
    const x = b ? (a.x+b.x)/2 : a.x
    const y = b ? (a.y+b.y)/2 : a.y
    gesture = {
      x,y,originX:graph.x,originY:graph.y,scale:graph.scale,
      distance:b ? Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)) : 0
    }
  }

  viewport.addEventListener('pointerdown',e => {
    if (e.button !== 0 || !graph.positions.size) return
    if (!pointers.size) {
      clearTimeout(suppressTimer)
      suppressClick = false
    }
    pointers.set(e.pointerId,point(e))
    if (pointers.size > 1) {
      suppressClick = true
      cancelReportDrag()
    } else if (reporting.editing && canEdit() && !reporting.saving) {
      const source = e.target.closest('.node')
      if (source) reporting.drag = {source,id:source.dataset.bot,pointer:e.pointerId}
    }
    beginGesture()
  })

  window.addEventListener('pointermove',e => {
    if (!pointers.has(e.pointerId) || !gesture) return
    pointers.set(e.pointerId,point(e))
    const [a,b] = [...pointers.values()]
    const x = b ? (a.x+b.x)/2 : a.x
    const y = b ? (a.y+b.y)/2 : a.y
    if (!suppressClick && !b && Math.hypot(x-gesture.x,y-gesture.y) < 5) return
    suppressClick = true
    viewport.classList.add('dragging')
    if (!viewport.hasPointerCapture(e.pointerId)) {
      try { viewport.setPointerCapture(e.pointerId) } catch {}
    }
    if (reporting.drag?.pointer===e.pointerId) {
      reporting.drag.source.classList.add('dragSource')
      return updateReportDrag(e)
    }
    const scale = graph.locked ? graph.scale : b && gesture.distance
      ? clamp(gesture.scale*Math.hypot(a.x-b.x,a.y-b.y)/gesture.distance,graph.min,graph.max)
      : gesture.scale
    graph.mode = 'manual'
    graph.x = x - (gesture.x-gesture.originX)*scale/gesture.scale
    graph.y = y - (gesture.y-gesture.originY)*scale/gesture.scale
    graph.scale = scale
    constrain()
  })

  function endGesture(e) {
    if (!pointers.delete(e.pointerId)) return
    if (reporting.drag?.pointer===e.pointerId) {
      const drag = reporting.drag
      if (e.type==='pointerup' && suppressClick) {
        updateReportDrag(e)
        if (drag.target) void changeReporting('move',drag.id,{parent:drag.target.dataset.bot ?? null})
      }
      cancelReportDrag()
    }
    beginGesture()
    if (!pointers.size) {
      viewport.classList.remove('dragging')
      suppressTimer = setTimeout(() => { suppressClick = false },300)
    }
  }
  window.addEventListener('pointerup',endGesture)
  window.addEventListener('pointercancel',endGesture)
  function cancelGesture() {
    cancelReportDrag()
    for (const id of pointers.keys()) if (viewport.hasPointerCapture(id)) viewport.releasePointerCapture(id)
    pointers.clear()
    gesture = null
    viewport.classList.remove('dragging')
  }
  window.addEventListener('blur',cancelGesture)
  viewport.addEventListener('click',e => {
    if (suppressClick && e.detail !== 0) {
      e.preventDefault()
      e.stopPropagation()
      suppressClick = false
    }
  },true)
  viewport.addEventListener('wheel',e => {
    if (!graph.positions.size) return
    if (graph.locked) {
      if (e.ctrlKey || e.metaKey) return
      const unit = e.deltaMode===1 ? 16 : e.deltaMode===2 ? viewport.clientHeight : 1
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX
      const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY
      if ((dx && graph.width*graph.scale>viewport.clientWidth) ||
          (dy && graph.height*graph.scale>viewport.clientHeight)) {
        e.preventDefault()
        graph.x -= dx*unit
        graph.y -= dy*unit
        constrain()
      }
      return
    }
    if (!viewport.contains(document.activeElement) && !e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    const {x,y} = point(e)
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewport.clientHeight : 1)
    zoomAt(graph.scale * Math.exp(-clamp(delta,-200,200)*.0018),x,y)
  },{passive:false})
  viewport.addEventListener('keydown',e => {
    if (e.altKey || e.metaKey || e.ctrlKey) return
    const direction = {ArrowLeft:[45,0],ArrowRight:[-45,0],ArrowUp:[0,45],ArrowDown:[0,-45]}[e.key]
    if (direction) {
      graph.mode = 'manual'
      graph.x += direction[0]
      graph.y += direction[1]
      constrain()
    } else if (e.key === '+' || e.key === '=') zoomAt(graph.scale*1.2)
    else if (e.key === '-') zoomAt(graph.scale/1.2)
    else if (e.key === 'Home') fit()
    else if (e.key === '0') zoomAt(1)
    else return
    e.preventDefault()
  })
  viewport.addEventListener('focusin',e => {
    if (selected) return // Native dialog focus restoration should not pan the chart.
    if (e.target.matches('.orgOwner:focus-visible')) {
      const p = e.target.box
      const top = graph.y+p.y*graph.scale
      const bottom = top+p.h*graph.scale
      const left = graph.x+p.x*graph.scale
      const right = left+p.w*graph.scale
      const dx = left < 5 ? 5-left : Math.min(0,viewport.clientWidth-5-right)
      const dy = top < 5 ? 5-top : Math.min(0,viewport.clientHeight-5-bottom)
      if (dx || dy) {
        graph.mode = 'manual'
        graph.x += dx
        graph.y += dy
        constrain()
      }
    }
    if (e.target.dataset.bot && e.target.matches(':focus-visible')) revealNode(e.target.dataset.bot)
  })

  async function setTaskDisplay(value) {
    if (preferences.has('tasksExpanded')) return
    const previous = tasksExpanded, exceptions = [...taskExceptions]
    taskExceptions.clear()
    if (previous===value) return renderList()
    tasksExpanded = value
    preferences.set('tasksExpanded',value)
    failure = ''
    renderList()
    try {
      await pulse.settings({tasksExpanded:value})
    } catch {
      tasksExpanded = previous
      for (const id of exceptions) taskExceptions.add(id)
      failure = 'settingsError'
    } finally {
      preferences.delete('tasksExpanded')
      warn()
      renderList()
      if (failure) $('warning').scrollIntoView({block:'nearest'})
    }
  }

  let chatNotice, chatTimer
  async function openTaskChat(button) {
    const {chat,session,key}=button.dataset
    if (chatNotice?.pending) return
    clearTimeout(chatTimer)
    const notice=chatNotice={chat,session,key,pending:true}
    renderList()
    renderDetail()
    try {
      const result=await pulse.chat(chat,session)
      notice.destination=result.home?'home':'botChat'
    } catch {
      notice.error=true
    } finally {
      notice.pending=false
      renderList()
      renderDetail()
      chatTimer=setTimeout(()=>{
        chatNotice=null
        renderList()
        renderDetail()
      },6000)
    }
  }

  function taskBinding(job,full=false) {
    const {agent,raw,name} = resolveModel(job,t('noModel'))
    const label = [agent && t('agent')+' '+agent,t('model')+' '+name].filter(Boolean)
      .join(locale.startsWith('zh')?'，':', ')
    const composite = job.agent && job.agent.trim()!==agent
    const details = composite ? job.agent : [agent,raw || name].filter(Boolean).join(' · ')
    if (full) return `<span class="rawBinding">${esc(label)}${composite || (raw && raw!==name)?' ('+esc(composite?job.agent:raw)+')':''}</span>`
    return `<span class="binding" role="group" aria-label="${esc(label)}" aria-description="${esc(details)}" title="${esc(details)}">${agent?
      '<span class="agentName">'+esc(agent)+'</span><i aria-hidden="true">·</i>':''}<span class="modelName">${esc(name)}</span></span>`
  }

  const runtime=pulse.runtimeUI({$,esc,t,time,renderInto})
  function taskMarkup(job,container = 'list') {
    const rawId = keyOf(job.id), id = esc(rawId)
    const list = container==='list'
    const open = list ? tasksExpanded!==taskExceptions.has(rawId) : expanded.has(`task:${container}:${rawId}`)
    const by = bots.get(keyOf(job.botId))?.name || (job.botId ? t('unknownMember') : t('unassigned'))
    const pinLabel = t(job.pinned ? 'unpin' : 'pin')
    const prefix = `${container}-${id}`
    const session = job.kind==='worker' ? job.parentChatId : job.kind==='item' ? job.chatId : job.chatId || job.id
    const notice=chatNotice?.key===`chat-${container}-${rawId}` && chatNotice.session===session &&
      chatNotice.chat===job.botId ? chatNotice : null
    const feedback=!notice ? '' : notice.pending ? t('openingChat') : notice.error ? t('chatError') :
      t('chatOpened',{name:by,chat:t(notice.destination)})
    const chat = session && job.botId
      ? `<button class="${list?'primary':'link'}" data-key="chat-${prefix}"
          data-chat="${esc(job.botId)}" data-session="${esc(session)}"
          aria-busy="${!!notice?.pending}" aria-disabled="${!!chatNotice?.pending}"
          ${chatNotice?.pending && !notice?'disabled':''}>${t(job.kind==='worker'?'parentChat':'chat')}</button>
          ${notice?`<span role="status">${esc(feedback)}</span>`:''}` : ''
    const info = job.kind==='item'
      ? t('item')+' · '+esc(t(({planned:'planning',needs_you:'needsYou',in_progress:'working'})[job.status]||job.status)||job.status)
      : `${t('project')} · ${esc(job.project || t('unspecified'))}`
    const failed=job.failed || job.outcome==='failed'
    const worker=job.kind==='worker'
    const jobState=worker && data.error && isActive(job) ? 'unknown' : job.state
    return `<article data-task="${id}" class="${open ? 'open' : ''}">
      <div class="head">
        <button class="task flex" data-key="task-${prefix}" data-expand="${id}" data-container="${container}"
          aria-expanded="${open}">${esc(job.title || t('unnamed'))}</button>
        <button class="icon" title="${pinLabel}" aria-label="${pinLabel}" aria-pressed="${!!job.pinned}"
          data-key="pin-${prefix}" data-pin="${id}" ${busy.has(`pin:${rawId}`) ? 'disabled' : ''}>${icon('pin')}</button>
        ${job.canFocus ? `<button class="icon" title="${t('focus')}" aria-label="${t('focus')}"
          data-key="focus-${prefix}" data-focus="${id}" ${busy.has(`focus:${rawId}`) ? 'disabled' : ''}>${icon('focus')}</button>` : ''}
      </div>
      <div class="meta${worker?' rt':''}">${failed||job.status==='canceled'?'<span style="color:var(--blocked)">'+t(failed?'unsuccessful':'canceled')+'</span>':status(jobState,false,blockedTask(job))}
        ${job.kind?'<small>'+t(job.kind==='item'?'items':'workers')+'</small>':''}<span class="cut" title="${esc(by)}">${esc(by)}</span>
        ${taskBinding(job)}<time>${esc(time(job.updatedAt))}</time></div>
      ${runtime.worker(job)}
      ${open ? `<div class="info"><span>${list ? '' : esc(by)+'<br>'+esc(job.title)+'<br>'}${info}<br>${taskBinding(job,true)}</span>${!list && chat?'<br>':''}${chat}${runtime.control(job,container,bots.has(keyOf(job.botId)))}</div>` : ''}
    </article>`
  }

  function memberMarkup(b) {
    const id = esc(b.id)
    return `<details class="member" data-member="${id}" ${expanded.has(`member:${b.id}`) ? 'open' : ''}>
      <summary data-key="member-${id}"><span class="flex">${esc(b.name || t('unknownMember'))}</span>${botStatus(b)}</summary>
      <small>${esc(teams.get(b.team))}</small>
      <div class="info">${esc(b.specialty)}<div class="quiet">${esc([b.agent,b.model].filter(Boolean).join(' · ') || t('noModel'))}</div></div>
      <button class="link" data-bot="${id}" data-key="details-${id}" aria-haspopup="dialog" aria-controls="detail">${t('memberDetails')}</button>
      <button class="link" data-chat="${id}">${t('chat')}</button>
    </details>`
  }

  const more = $('modelMore'), popup = $('modelPopup'), heading = $('feedHeading')
  const measure = $('modelMeasure')
  let entries = []
  function closeUsage(restore=false) {
    popup.hidden = true
    more.setAttribute('aria-expanded','false')
    if (restore) more.focus({preventScroll:true})
  }

  function placeUsage() {
    if (popup.hidden) return
    const pane = heading.getBoundingClientRect(), anchor = more.getBoundingClientRect()
    popup.style.left = '8px'
    const below = innerHeight-anchor.bottom-12, above = anchor.top-12
    const flip = below<popup.scrollHeight+2 && above>below
    popup.style.maxHeight = Math.max(0,flip?above:below)+'px'
    popup.style.left = clamp(anchor.left-pane.left,8,Math.max(8,pane.width-popup.offsetWidth-8))+'px'
    popup.style.top = ((flip ? anchor.top-popup.offsetHeight-4 : anchor.bottom+4)-pane.top)+'px'
  }
  more.onclick = ()=>{
    if (!popup.hidden) return closeUsage()
    more.setAttribute('aria-expanded','true')
    popup.hidden = false
    placeUsage()
  }
  document.addEventListener('keydown',e=>{
    if (!popup.hidden && e.key==='Escape') {
      e.preventDefault()
      closeUsage(true)
    }
  })
  function dismissUsage(e) {
    if (!popup.hidden && !more.contains(e.target) && !popup.contains(e.target)) closeUsage()
  }
  document.addEventListener('pointerdown',dismissUsage,true)
  document.addEventListener('focusin',dismissUsage)
  window.addEventListener('scroll',placeUsage,{passive:true})

  function fitUsage() {
    if ($('modelUsage').hidden) return
    const focused = document.activeElement===more || popup.contains(document.activeElement)
    const width = el=>el.getBoundingClientRect().width
    const style = getComputedStyle(heading)
    const borderX = parseFloat(style.borderLeftWidth)+parseFloat(style.borderRightWidth)
    const padX = parseFloat(style.paddingLeft)+parseFloat(style.paddingRight)
    const boxWidth = heading.getBoundingClientRect().width-borderX
    const space = boxWidth-padX-width($('scope'))-width(heading.querySelector('.taskActions'))
      -2*parseFloat(style.columnGap)-1
    const n = entries.length
    const widths = [...measure.children].map(width)
    const pairWidths = widths.slice(0,n)
    const plusWidths = widths.slice(n,2*n)
    let take = n, used = pairWidths.reduce((a,b)=>a+b+4,0)-4
    const compact = boxWidth<400
    if (used>space && compact) take = 0
    else while (take) {
      const omitted = n-take
      if (used+(omitted ? plusWidths[omitted-1]+4 : 0)<=space) break
      used -= pairWidths[--take]+4
    }
    renderInto('modelPairs',entries.slice(0,take).join(''))
    if (take===n) {
      closeUsage()
      if (focused) $('scope').focus({preventScroll:true})
      more.hidden = true
    } else {
      more.hidden = false
      const label = take===0 ? `${t('models')} ${n} ▾` : `+${n-take}`
      more.textContent = label
      more.setAttribute('aria-label',`${t('viewUsage')} · ${label.replace(' ▾','')}`)
      placeUsage()
    }
  }

  function renderUsage(tasks) {
    const group = $('modelUsage')
    group.hidden = view==='members'
    if (group.hidden) return closeUsage()
    const pending = !received && !failure
    const unavailable = !hasSnapshot && !pending
    group.setAttribute('aria-busy',String(pending))
    group.setAttribute('aria-label',t('modelUsage'))
    group.toggleAttribute('data-stale',!!data.error && !unavailable)
    $('modelScope').textContent = t('modelScope')+(data.error?' · '+t('offline'):'')
    entries = usage(tasks,t('noModel')).map(({agent,name,count,ids})=>{
      const pairLabel = [agent,name].filter(Boolean).join(' · ')
      const rawList = [...ids].sort((a,b)=>a.localeCompare(b,'en'))
      const rawTitle = rawList.length
        ? rawList.map(id=>[agent,id].filter(Boolean).join(' · ')).join(', ')
        : pairLabel
      const ariaLabel = rawTitle!==pairLabel
        ? `${pairLabel} ${count} · ${rawTitle}`
        : `${pairLabel} ${count}`
      return `<span class="modelPair" role="group" title="${esc(rawTitle)}" aria-label="${esc(ariaLabel)}"><span class="pairName">${agent?'<span class="agentName">'+esc(agent)+'</span><i aria-hidden="true">·</i>':''}<span class="modelName">${esc(name)}</span></span> <b>${count}</b></span>`
    })
    if (!entries.length) {
      closeUsage()
      if (document.activeElement===more) $('scope').focus({preventScroll:true})
      more.hidden = true
      renderInto('modelPairs',esc(unavailable ? t('usageUnavailable') : t('models')+' '+(pending?'—':'0')))
      return
    }
    const html = entries.join('')
    renderInto('modelPopup','<p>'+esc($('modelScope').textContent)+'</p>'+html)
    renderInto('modelMeasure',html
      +entries.map((_,i)=>`<span class="measureMore">+${i+1}</span>`).join('')
      +`<span class="measureMore measureSummary">${esc(`${t('models')} ${entries.length} ▾`)}</span>`)
    fitUsage()
  }
  const usageResize = new ResizeObserver(()=>{if (entries.length) fitUsage()})
  for (const el of [heading,$('scope'),heading.querySelector('.taskActions')]) usageResize.observe(el)
  document.fonts.addEventListener('loadingdone',()=>{if (entries.length) fitUsage()})

  function renderList() {
    if (chatPress && $('list').contains(chatPress.button)) {
      chatPress.deferred = renderList
      return
    }
    const filtered = !!(q || state || team || botFilter)
    const tasks = data.tasks.filter(matchTask).sort(taskOrder)
    const pinned = tasks.filter(job => job.pinned)
    const members = [...bots.values()].filter(memberMatches)
    const items=tasks.filter(t=>t.kind==='item'),workers=tasks.filter(t=>t.kind==='worker')
    const counts = {tasks:tasks.length,items:items.length,workers:workers.length,pinned:pinned.length,members:members.length}
    $('scope').textContent = t(view === 'members' ? 'membersScope' : 'taskHeading')
    if (view==='members') $('scope').removeAttribute('aria-describedby')
    else $('scope').setAttribute('aria-describedby','scopeHelp')
    $('taskDisplay').hidden = view==='members'
    const rows = {pinned,items,workers,tasks}[view] || []
    renderUsage(rows)
    const saving = preferences.has('tasksExpanded')
    const applicable = view==='members' ? [] : data.tasks
    const open = applicable.reduce((n,job)=>n+Number(tasksExpanded!==taskExceptions.has(keyOf(job.id))),0)
    $('taskDisplay').setAttribute('aria-busy',String(saving))
    for (const id of ['expandTasks','collapseTasks']) {
      const button = $(id)
      const unavailable = saving || !received || !counts[view] ||
        (id==='expandTasks' ? open===applicable.length : !open)
      button.setAttribute('aria-disabled',String(unavailable))
      button.setAttribute('aria-pressed',String(!!applicable.length &&
        (id==='expandTasks' ? open===applicable.length : !open)))
    }
    $('reset').hidden = !filtered
    $('selection').hidden = !botFilter
    $('selection').querySelector('span').textContent = bots.get(botFilter)?.name || ''
    for (const button of all('[data-view]')) {
      const key = button.dataset.view
      button.setAttribute('aria-pressed',String(view === key))
      button.textContent = `${t(key)} ${hasSnapshot ? counts[key] : '—'}`
    }
    $('list').setAttribute('aria-busy',String(!received && !failure))
    if (!received && !failure) return renderInto('list',empty(t('loading')))
    let html = view === 'members' ? members.map(memberMarkup).join('') :
      rows.map(job => taskMarkup(job)).join('')
    if (!html) {
      const message = data.error || (!received && failure) ? ['loadError','loadHelp'] :
        filtered ? ['noResults','noResultsHelp'] :
        view === 'pinned' ? ['noPinned','pinHelp'] :
        view === 'members' ? ['noMembers','retryHelp'] :
        !showCompleted ? ['noOpenChats','completedHelp'] : ['noChats','chatsHelp']
      html = empty(t(message[0]),t(message[1]))
    }
    renderInto('list',html)
  }

  let draft = null, bindingResult = '', historyRequest = 0
  let history = {open:false,loading:false,error:false,items:null}
  const presetLabel = preset => [...new Set([preset.label,preset.agent,preset.model].filter(Boolean))].join(' · ')
  const presetsOf = b => Array.isArray(b.presets) ? b.presets.filter(p => p && p.id != null) : []
  const presetSignature = p => JSON.stringify([p.id,p.label,p.agent,p.model,p.effort])
  const sameBinding = (b,p) => !!b.model && b.model === p.model && (!p.agent || b.agent === p.agent)

  function renderBinding(b) {
    const presets = presetsOf(b)
    const busyBinding = busy.has(`bind:${b.id}`)
    if (draft && !busyBinding) {
      const preset = presets.find(p => keyOf(p.id) === draft.id)
      if (draft.botId !== b.id || b.model !== draft.expectedModel || b.agent !== draft.expectedAgent ||
          !preset || presetSignature(preset) !== draft.signature) {
        draft = null
        bindingResult = 'bindingChanged'
      }
    }
    $('currentBinding').textContent = [b.agent,b.model || t('noModel')].filter(Boolean).join(' · ')
    $('presetField').hidden = !presets.length
    $('readOnly').hidden = !!presets.length
    const html = option('',t('choosePreset')) + presets.map(p =>
      option(p.id,presetLabel(p) || p.id,sameBinding(b,p))).join('')
    setOptions('preset',html,draft?.id || '')
    $('preset').disabled = busyBinding || !!data.error || !presets.some(p => !sameBinding(b,p))
    $('confirmation').hidden = !draft
    $('confirmTitle').textContent = draft ? t('confirmTitle',{name:b.name,preset:draft.label}) : ''
    $('cancelBind').disabled = busyBinding
    $('confirmBind').disabled = busyBinding || !!data.error
    $('confirmBind').textContent = t(busyBinding ? 'applying' : 'confirm')
    $('bindResult').hidden = !bindingResult
    $('bindResult').classList.toggle('error',bindingResult !== 'bindSuccess')
    $('bindResult').textContent = bindingResult ? t(bindingResult) : ''
  }

  function renderHistory() {
    $('historyToggle').textContent = t(history.open ? 'hideHistory' : 'showHistory')
    $('historyToggle').setAttribute('aria-expanded',String(history.open))
    $('historyRefresh').hidden = !history.open
    $('historyRefresh').disabled = history.loading
    $('historyList').hidden = !history.open
    $('historyList').setAttribute('aria-busy',String(history.loading))
    if (!history.open) return
    let html
    if (history.loading) html = empty(t('historyLoading'))
    else if (history.error) html = `${empty(t('historyError'))}<button class="link" data-history-retry>${t('retry')}</button>`
    else html = (history.items || []).map(job =>
      `<div class="historyRow" data-history-id="${esc(job.id)}">
        <p>${esc(job.title || t('unnamed'))}</p>
        <div class="meta">${status(job.state)}${taskBinding(job)}
        <time>${esc(time(job.updatedAt))}</time>
        <button class="link" data-chat="${esc(selected)}" data-session="${esc(job.id)}">${t('chat')}</button></div></div>`).join('') || empty(t('noHistory'))
    renderInto('historyList',html)
  }

  async function loadHistory() {
    const id = selected
    if (!id) return
    const request = ++historyRequest
    history.open = true
    history.loading = true
    history.error = false
    renderHistory()
    try {
      const items = await pulse.history(id)
      if (request !== historyRequest || selected !== id) return
      if (!Array.isArray(items)) throw new Error()
      history.items = [...items].sort(latestFirst)
    } catch {
      if (request === historyRequest && selected === id) history.error = true
    } finally {
      if (request === historyRequest && selected === id) {
        history.loading = false
        renderHistory()
      }
    }
  }

  const detail = $('detail')
  function renderDetail() {
    const b = bots.get(selected)
    if (!b) return
    renderActions()
    $('detailName').title = $('detailName').textContent = b.name || t('unknownMember')
    $('detailBadge').textContent = code(b)
    $('detailBadge').style.setProperty('--c',teamColors.get(b.team))
    $('detailBadge').style.setProperty('--s',`var(--${activity(b)})`)
    renderInto('profileMeta',`${botStatus(b)}<span class="flex">${esc(teams.get(b.team))}</span>`)
    $('specialty').textContent = b.specialty || ''
    $('specialty').hidden = !b.specialty
    renderBinding(b)
    const active = jobsOf(b.id).filter(isActive).sort(taskOrder)
    $('activeTitle').textContent = t('activeTasks',{count:active.length})
    renderInto('activeTasks',active.map(job => taskMarkup(job,'detail')).join('') || empty(t('noActive')))
    runtime.modal(jobsOf(b.id))
    renderHistory()
  }

  function resetDetail() {
    runtime.select('')
    composeKind = ''
    records = null
    subjectInput.value = bodyInput.value = ''
    $('composer').hidden = $('collabPanel').hidden = true
    renderInto('collabList','')
    $('collabList').scrollTop = 0
    draft = null
    bindingResult = ''
    historyRequest++
    history = {open:false,loading:false,error:false,items:null}
    $('detail').scrollTop = 0
  }

  function openDetail(id,source) {
    if (!bots.has(id) || detail.open) return
    selected = id
    returnFocus = source
    renderDetail()
    renderMap()
    const root = document.documentElement
    root.style.setProperty('--scrollbar-gap',window.innerWidth-root.clientWidth+'px')
    detail.showModal()
    detail.scrollTop = 0
  }

  function dismissDetail() {
    detail.close()
    document.documentElement.style.removeProperty('--scrollbar-gap')
    const trigger = returnFocus?.isConnected ? returnFocus :
      all('[data-key]').find(el=>el.dataset.key===returnFocus?.dataset.key)
    if (bots.has(selected) && trigger?.getClientRects().length) trigger.focus({preventScroll:true})
    else $('chartToggle').focus({preventScroll:true})
    returnFocus = null
    selected = ''
    resetDetail()
  }

  function closeDetail() {
    dismissDetail()
    renderMap()
  }

  // Require both ends of a click on the backdrop, never a drag from inside.
  const onBackdrop = event => {
    if (event.target!==detail) return false
    const box = detail.getBoundingClientRect()
    return event.clientX<box.left || event.clientX>box.right || event.clientY<box.top || event.clientY>box.bottom
  }
  let backdrop = false
  detail.onpointerdown = event => { backdrop = onBackdrop(event) }
  detail.onclick = event => {
    if (backdrop && onBackdrop(event)) closeDetail()
    backdrop = false
  }

  async function confirmBinding() {
    const b = bots.get(selected)
    if (!b || !draft || data.error) return
    const key = `bind:${b.id}`
    if (busy.has(key)) return
    const preset = presetsOf(b).find(p => keyOf(p.id) === draft.id)
    if (!preset || presetSignature(preset) !== draft.signature ||
        b.model !== draft.expectedModel || b.agent !== draft.expectedAgent || b.id !== draft.botId) {
      draft = null
      bindingResult = 'bindingChanged'
      return renderBinding(b)
    }
    const pending = draft
    busy.add(key)
    bindingResult = ''
    renderBinding(b)
    let result = 'bindSuccess'
    try {
      await pulse.bind(b.id,preset.id,pending.expectedModel)
    } catch {
      result = 'bindError'
    } finally {
      busy.delete(key)
      if (selected === b.id && draft === pending) {
        draft = null
        bindingResult = result
        renderDetail()
        $('preset').focus({preventScroll:true})
      } else {
        announce(result)
        if (selected === b.id) renderDetail()
      }
    }
  }

  function render() {
    runtime.update(data,locale)
    commands.render()
    renderOrgControls()
    warn()
    renderFilters()
    renderDetail()
    renderMap()
    renderList()
    renderGraphHint()
  }

  function applyLanguage() {
    localize()
    indexData()
    render()
  }

  function snapshot(next) {
    const previous = new Map(data.tasks.map(job => [keyOf(job.id),`${job.state}|${job.botId}`]))
    const first = !received
    received = true
    const reliable = !next.error && Array.isArray(next.bots)
    const roster = reliable ? next : data
    data = {
      ...next,
      organization:roster.organization,
      teams:Array.isArray(roster.organization?.teams) ? roster.organization.teams : Array.isArray(roster.teams) ? roster.teams : [],
      bots:roster.bots,
      tasks:distinctTasks(next.tasks || []),
      events:Array.isArray(next.events) ? next.events : []
    }
    syncLost = !!data.error
    if (reliable) {
      hasSnapshot = true
      restoreZoom(data)
    }
    if (!preferences.has('theme')) applyTheme(validTheme(data.theme) ? data.theme : 'classic')
    if (!preferences.has('ownerName')) {
      orgPrefs.ownerName = typeof data.ownerName === 'string' ? data.ownerName.trim().slice(0,40) : ''
    }
    if (!preferences.has('chartCollapsed')) {
      orgPrefs.chartCollapsed = data.chartCollapsed === true
    }
    if (!preferences.has('language') && validLanguage(data.language)) {
      language = data.language
    }
    if (!preferences.has('showCompleted') && typeof data.showCompleted === 'boolean') {
      showCompleted = data.showCompleted
    }
    if (!preferences.has('tasksExpanded') && typeof data.tasksExpanded==='boolean' && data.tasksExpanded!==tasksExpanded) {
      tasksExpanded = data.tasksExpanded
      taskExceptions.clear()
    }
    if (taskExceptions.size && !data.error && !data.partial) {
      const ids = new Set(data.tasks.map(job=>keyOf(job.id)))
      for (const id of taskExceptions) if (!ids.has(id)) taskExceptions.delete(id)
    }
    if (!showCompleted && state === 'done') state = ''
    if (chooseLocale() !== locale) localize()
    indexData()
    if (selected && !bots.has(selected)) dismissDetail()
    collaborations.update(data)
    if (reliable) syncRoster()
    if (team && !teams.has(team)) team = ''
    if (botFilter && !bots.has(botFilter)) botFilter = ''
    if (!data.error && ['refreshError','disconnected'].includes(failure)) failure = ''
    render()
    updateEvents()
    if (!first && !reduce.matches && window.Motion?.animate) {
      const changed = new Set(data.tasks.filter(job =>
        previous.get(keyOf(job.id)) !== `${job.state}|${job.botId}`).map(job => keyOf(job.id)))
      const rows = all('[data-task]').filter(el => changed.has(el.dataset.task))
      if (rows.length) {
        const flash = getComputedStyle(document.documentElement).getPropertyValue('--task-flash').trim()
        window.Motion.animate(rows,{backgroundColor:[flash,flash+'00']},{duration:1.2})
      }
    }
  }

  function applyTheme(value) {
    const root = document.documentElement
    if (root.dataset.theme!==value) {
      // Resolve text and background together, without cancelling live animations.
      root.classList.add('changingTheme')
      root.dataset.theme = value
      void document.body.offsetWidth
      root.classList.remove('changingTheme')
    }
    $('theme').value = value
    $('theme').disabled = !received || preferences.has('theme')
  }

  $('theme').onchange = async e => {
    const theme = e.target.value
    if (!validTheme(theme) || preferences.has('theme')) return
    const previous = document.documentElement.dataset.theme
    preferences.set('theme',theme)
    failure = ''
    applyTheme(theme)
    try {
      await pulse.settings({theme})
    } catch {
      failure = 'settingsError'
      applyTheme(previous)
    } finally {
      preferences.delete('theme')
      applyTheme(document.documentElement.dataset.theme)
      warn()
    }
  }

  async function savePreference(name,value) {
    if (preferences.has(name)) return
    const previous = name === 'language' ? language : showCompleted
    const previousState = state
    preferences.set(name,value)
    failure = ''
    if (name === 'language') language = value
    else {
      showCompleted = value
      if (!value && state === 'done') state = ''
    }
    applyLanguage()
    try {
      await pulse.settings({[name]:value})
    } catch {
      if (name === 'language') language = previous
      else {
        showCompleted = previous
        if (!state && previousState === 'done') state = previousState
      }
      failure = 'settingsError'
    } finally {
      preferences.delete(name)
      applyLanguage()
      if (failure) $('warning').scrollIntoView({block:'nearest'})
    }
  }

  async function act(method,...args) {
    const key = args.length ? `${method}:${args[0]}` : method
    if (busy.has(key)) return
    busy.add(key)
    failure = ''
    render()
    try {
      if (!pulse) throw new Error()
      await pulse[method](...args)
      if (method === 'pin') announce('pinnedNotice')
    } catch {
      if (method === 'refresh' || !pulse) syncLost = true
      failure = !pulse ? 'disconnected' : ({
        refresh:'refreshError',pin:'pinError',
        focus:'focusError',chat:'chatError',openBoard:'openBoardError'
      })[method] || 'failed'
    } finally {
      busy.delete(key)
      render()
      if (failure) (detail.open ? $('detailWarning') : $('warning')).scrollIntoView({block:'nearest'})
    }
  }

  function resetFilters() {
    q = state = team = botFilter = ''
    $('search').value = ''
  }

  function showList() {
    $('feed').scrollIntoView({block:'start',behavior:reduce.matches ? 'instant' : 'smooth'})
    document.querySelector(`nav [data-view="${view}"]`)?.focus({preventScroll:true})
  }

  function revealMatch() {
    if (folded()) return
    if (!team && !state && !q && !botFilter) return fit('auto')
    const id = [...graph.positions.keys()].find(id => id !== 'owner' && memberMatches(bots.get(id)))
    if (id) revealNode(id)
  }

  $('search').closest('.search').addEventListener('click',e => {
    if (!e.target.closest('input,button')) $('search').focus({preventScroll:true})
  })
  $('clearSearch').onclick = () => {
    $('search').value = ''
    $('search').dispatchEvent(new Event('input'))
    $('search').focus({preventScroll:true})
  }
  $('showCompleted').onclick = e => {
    if (preferences.has('showCompleted')) e.preventDefault()
  }
  $('search').addEventListener('input',e => {
    $('clearSearch').hidden = !e.target.value
    q = e.target.value.trim().toLowerCase()
    renderMap()
    renderList()
    revealMatch()
  })

  document.addEventListener('change',e => {
    const el = e.target
    if (el === $('language')) return void savePreference('language',el.value)
    if (el === $('showCompleted')) return void savePreference('showCompleted',el.checked)
    if (el === $('team')) {
      team = el.value
      botFilter = ''
      render()
      revealMatch()
    } else if (el === $('preset')) {
      const b = bots.get(selected)
      if (!b || busy.has(`bind:${b.id}`)) return
      const preset = presetsOf(b).find(p => keyOf(p.id) === el.value)
      draft = preset && !sameBinding(b,preset) ? {
        botId:b.id,id:keyOf(preset.id),label:presetLabel(preset) || keyOf(preset.id),
        signature:presetSignature(preset),expectedModel:b.model,expectedAgent:b.agent
      } : null
      bindingResult = ''
      renderBinding(b)
      if (draft) $('confirmation').scrollIntoView({block:'nearest'})
    }
  })

  $('list').addEventListener('toggle',e => {
    if (!e.target.isConnected || !e.target.matches('[data-member]')) return
    const key = `member:${e.target.dataset.member}`
    if (e.target.open) expanded.add(key)
    else expanded.delete(key)
  },true)

  document.addEventListener('keydown',e => {
    if (e.defaultPrevented || e.key !== 'Escape') return
    if (e.isComposing) return
    if ($('draftDialog').open || detail.open) return
    if (flowState.open) {
      e.preventDefault()
      closeFlowPopover(true)
      return
    }
    if (!$('commandCenter').hidden && $('commandCenter').contains(e.target)) {
      if (!$('ownerEditor').hidden) editOwner(false)
      else commands.show(false)
      return
    }
    if (folded()) return
    if (reporting.editing && $('chart').contains(e.target)) {
      if (reporting.drag) {
        cancelGesture()
      } else if (!reporting.saving) {
        $('editReporting').click()
        $('editReporting').focus()
      }
      return
    }
    if (!$('ownerEditor').hidden) {
      if (!preferences.has('ownerName')) editOwner(false)
      return
    }
  })

  function showRuntimeTask(id) {
    runtime.select(id)
    runtime.modal(jobsOf(selected))
    const first=$('rtTaskDetails').firstElementChild
    first.tabIndex=-1
    first.focus({preventScroll:true})
    const header=detail.querySelector('.detailTop').getBoundingClientRect()
    detail.scrollTop+=first.getBoundingClientRect().top-header.bottom-8
  }
  $('rtTaskDetails').onchange=e=>{
    if(e.target.id==='rtTask'){
      runtime.select(e.target.value)
      runtime.modal(jobsOf(selected))
    }
  }
  detail.oncancel = e => {
    e.preventDefault()
    const focus = document.activeElement
    if (composeKind && $('botActions').contains(focus)) {
      if (!sending.has(selected)) closeComposer()
      return
    }
    if (records && (focus === $('collabToggle') || $('collabPanel').contains(focus))) {
      records = null
      renderRecords()
      $('collabToggle').focus()
      return
    }
    if (draft && !busy.has(`bind:${selected}`)) {
      draft = null
      bindingResult = ''
      renderDetail()
      $('preset').focus({preventScroll:true})
    } else closeDetail()
  }

  document.addEventListener('click',e => {
    const button = e.target.closest('button')
    if (!button || button.disabled || button.getAttribute('aria-disabled')==='true') return
    const d = button.dataset
    switch (button.id) {
      case 'refresh':
      case 'retry': return void act('refresh')
      case 'openBoard': return void act('openBoard')
      case 'expandTasks': return void setTaskDisplay(true)
      case 'collapseTasks': return void setTaskDisplay(false)
      case 'homeChat': return void act('chat',selected)
      case 'preview': return preview()
      case 'zoomLock': return toggleZoomLock()
      case 'zoomOut': return zoomAt(graph.scale/1.2)
      case 'zoomIn': return zoomAt(graph.scale*1.2)
      case 'zoomLevel': return zoomAt(1)
      case 'fit': return fit()
      case 'closeDetail': return closeDetail()
      case 'cancelBind':
        draft = null
        bindingResult = ''
        renderDetail()
        $('preset').focus({preventScroll:true})
        return
      case 'confirmBind': return void confirmBinding()
      case 'historyToggle':
        history.open = !history.open
        if (history.open && history.items === null && !history.loading) return void loadHistory()
        return renderHistory()
      case 'historyRefresh': return void loadHistory()
      case 'botChats':
        resetFilters()
        botFilter = selected
        dismissDetail()
        view = 'tasks'
        render()
        return showList()
      case 'clearBot':
        botFilter = ''
        return render()
      case 'reset':
        resetFilters()
        return render()
      case 'directory':
        resetFilters()
        view = 'members'
        render()
        return showList()
    }
    if ('historyRetry' in d) return void loadHistory()
    if ('rtCopy' in d) return void runtime.copy(button)
    if ('rtTask' in d) {
      const job=data.tasks.find(j=>j.id===d.rtTask)
      if (!job) return
      const bot=keyOf(job.botId)
      if (!bots.has(bot)) {
        runtime.toggleInline(job.id)
        return renderList()
      }
      if (!detail.open) openDetail(bot,button)
      return showRuntimeTask(job.id)
    }
    if ('chat' in d && button.closest('article[data-task]')) return void openTaskChat(button)
    if ('chat' in d) return void act('chat',d.chat,d.session||'')
    if ('pin' in d) return void act('pin',d.pin)
    if ('focus' in d) return void act('focus',d.focus)
    if ('bot' in d) {
      if (reporting.editing && button.classList.contains('node')) return chooseReport(d.bot,true)
      return openDetail(d.bot,button)
    }
    if ('expand' in d) {
      const list = d.container==='list'
      if (list && preferences.has('tasksExpanded')) return
      const set = list ? taskExceptions : expanded
      const key = list ? d.expand : `task:${d.container}:${d.expand}`
      if (set.has(key)) set.delete(key)
      else set.add(key)
      if (d.container === 'detail') renderDetail()
      else renderList()
      return
    }
    if ('state' in d) {
      state = state === d.state ? '' : d.state
      view = 'tasks'
    } else if ('view' in d) view = d.view
    else return
    render()
    revealMatch()
  })

  window.addEventListener('languagechange',() => {
    if (language === 'auto') applyLanguage()
  })
  window.addEventListener('pagehide',e => {
    if (!e.persisted) collaborations.dispose()
  })
  window.addEventListener('pageshow',()=>drawCollaborations())
  new ResizeObserver(scheduleLayout).observe(viewport)
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) playEvents()
  }).observe(viewport)
  for (const dialog of all('dialog')) dialog.addEventListener('close',playEvents)
  setInterval(() => {
    if (document.hidden || !graph.events.length) return
    if (Date.now()-graph.events[0].at > 60000) updateEvents()
  },1000)
  document.addEventListener('visibilitychange',() => {
    if (!document.hidden) {
      scheduleLayout()
      updateEvents()
    }
  })

  const drafts = new Map(), sending = new Set()
  let composeKind = '', records = null, syncLost = false
  const subjectInput = $('sendSubject'), bodyInput = $('sendBody')
  const actionButtons = all('[data-compose]')
  const draftKey = (id,kind) => JSON.stringify([id,kind])

  function currentDraft() {
    const key = draftKey(selected,composeKind)
    if (!drafts.has(key)) drafts.set(key,{subject:'',body:'',result:''})
    return drafts.get(key)
  }

  function unavailable(b) {
    if (b.paused) return 'pausedSend'
    return !received || data.error || syncLost || b.offline || b.online === false ||
      navigator.onLine === false || !pulse?.send ? 'cannotSend' : ''
  }

  function validSend(d,kind) {
    return !!d.body.trim() && d.body.length <= 4000 &&
      (kind === 'message' || (kind === 'dispatch' && !!d.subject.trim() && d.subject.length <= 100))
  }

  function renderActions() {
    const b = bots.get(selected)
    if (!b) return
    const reason = unavailable(b), pending = sending.has(selected)
    for (const el of actionButtons) {
      el.disabled = pending || !!reason
      el.setAttribute('aria-expanded',String(composeKind === el.dataset.compose))
    }
    $('sendAvailability').hidden = !reason
    $('sendAvailability').textContent = reason ? t(reason) : ''
    $('composer').hidden = !composeKind
    renderRecords()
    if (!composeKind) return
    const d = currentDraft(), dispatch = composeKind === 'dispatch'
    $('recipient').textContent = t('destination',{
      name:b.name || b.id,chat:t(dispatch ? 'newChat' : 'homeChat')
    })
    $('subjectField').hidden = !dispatch
    subjectInput.disabled = pending || !dispatch
    bodyInput.disabled = pending
    if (subjectInput.value !== d.subject) subjectInput.value = d.subject
    if (bodyInput.value !== d.body) bodyInput.value = d.body
    $('sendCount').textContent = `${d.body.length}/4000`
    $('sendBot').disabled = pending || !!reason || !validSend(d,composeKind)
    $('sendBot').textContent = t(pending ? 'sending' : 'send')
    $('cancelSend').disabled = pending
    $('sendResult').hidden = !d.result
    $('sendResult').classList.toggle('ok',d.result === 'accepted')
    $('sendResult').textContent = d.result ? t(d.result) : ''
  }

  function closeComposer() {
    const trigger = $(composeKind === 'dispatch' ? 'assignBot' : 'messageBot')
    composeKind = ''
    renderActions()
    if (!trigger.disabled) trigger.focus()
    else $('closeDetail').focus({preventScroll:true})
  }

  for (const el of actionButtons) el.onclick = () => {
    if (composeKind === el.dataset.compose) return closeComposer()
    composeKind = el.dataset.compose
    renderActions()
    ;(composeKind === 'dispatch' ? subjectInput : bodyInput).focus()
  }
  $('cancelSend').onclick = closeComposer
  $('composer').oninput = () => {
    if (!selected || !composeKind || sending.has(selected)) return
    Object.assign(currentDraft(),{
      subject:composeKind === 'dispatch' ? subjectInput.value : '',
      body:bodyInput.value,result:''
    })
    renderActions()
  }
  $('sendBot').onkeydown = e => {
    if (e.key === 'Enter') e.preventDefault()
  }
  $('sendBot').onclick = async () => {
    const id = selected, kind = composeKind, b = bots.get(id)
    if (!b || !kind || unavailable(b) || sending.has(id)) return
    const d = currentDraft()
    if (!validSend(d,kind)) return
    sending.add(id)
    d.result = ''
    renderActions()
    try {
      await pulse.send(id,kind,kind === 'dispatch' ? d.subject.trim() : '',d.body)
      Object.assign(d,{subject:'',body:'',result:'accepted'})
    } catch {
      d.result = 'sendFailed'
    } finally {
      sending.delete(id)
      if (selected === id) renderActions()
      if (selected !== id || composeKind !== kind) {
        $('announcement').textContent = [b.name,t(d.result)].join(' · ')
      }
    }
  }
  window.addEventListener('online',renderActions)
  window.addEventListener('offline',renderActions)

  function renderRecords() {
    const r = records
    $('collabToggle').setAttribute('aria-expanded',String(!!r))
    $('collabPanel').hidden = !r
    if (!r) return
    $('collabRefresh').disabled = r.loading
    $('collabRefresh').textContent = t(r.error ? 'retry' : 'refresh')
    $('collabList').setAttribute('aria-busy',String(r.loading))
    const key = r.loading ? 'recordsLoading' : r.error ? 'recordsError' :
      !r.items.length ? 'recordsEmpty' : ''
    $('collabStatus').hidden = !key
    $('collabStatus').textContent = key ? t(key) : ''
    const fmt = new Intl.DateTimeFormat(locale,{
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',
      minute:'2-digit',second:'2-digit',hourCycle:'h23'
    })
    const peer = (id, remote=false) => {
      const label = flowPartyName(id)
      return esc(remote ? t('flowRemotePeer',{name:label}) : label)
    }
    renderInto('collabList',r.items.map(item => {
      const [labelKey,color] = recordMeta[item.type] || ['legendMessage','var(--message)']
      const statePill = item.state && collabStateKeys[item.state]
        ? `<span class="flowStatePill" style="--k:${collabStateColors[item.state] || color}">${esc(t(collabStateKeys[item.state]))}${item.workerCount>0 ? ' · W'+esc(item.workerCount) : ''}</span>` : ''
      const itemChip = item.itemNumber!=null
        ? `<span class="flowChip mono">${esc(t('flowItemBadge',{number:item.itemNumber}))}</span>` : ''
      const selfNote = item.selfSession ? ` <span class="collabSelf">· ${esc(t('flowSelfSession'))}</span>` : ''
      return `<div class="collabRow" data-record="${esc(item.id)}">
        <div class="meta"><span class="row"><span class="key" style="--k:${color}">${esc(t(labelKey))}</span>${statePill}${itemChip}</span>
          <time datetime="${new Date(item.at).toISOString()}">${esc(fmt.format(item.at))}</time></div>
        <div><bdi>${peer(item.from,item.fromRemote)}</bdi> → <bdi>${peer(item.to,item.toRemote)}</bdi>${selfNote}</div>
        <p>${esc(item.subject || t('noSubject'))}</p>
      </div>`
    }).join(''))
  }

  async function loadRecords() {
    const id = selected
    if (!id) return
    const r = records = {loading:true,error:false,items:[]}
    renderRecords()
    try {
      const items = await pulse.collaborations(id)
      if (!Array.isArray(items)) throw new Error()
      r.items = items.filter(x => x && Object.hasOwn(recordMeta,x.type) &&
        keyOf(x.from) && keyOf(x.to) &&
        (keyOf(x.from) !== keyOf(x.to) || x.selfSession===true) &&
        [keyOf(x.from),keyOf(x.to)].includes(id) &&
        Number.isFinite(x.at) && Number.isFinite(+new Date(x.at)))
        .sort((a,b) => b.at-a.at).slice(0,100)
    } catch {
      r.error = true
    } finally {
      r.loading = false
      if (records === r && selected === id) renderRecords()
    }
  }
  $('collabToggle').onclick = () => {
    if (!records) return void loadRecords()
    records = null
    renderRecords()
  }
  $('collabRefresh').onclick = loadRecords

  const orgPrefs = {ownerName:'',chartCollapsed:false}
  const reporting = {parents:new Map(),revision:'',editing:false,member:'',parent:undefined,team:'',saving:false,drag:null,notice:''}
  const reportName = id => id===null ? orgOwnerName() : data.organization?.titles?.[id] || bots.get(id)?.name || id
  const canEdit = () => !!(reporting.revision && bots.size && !data.error)
  function reportNotice(key,style='') {
    reporting.notice = key
    $('reportStatus').className = style
    $('reportStatus').textContent = t(key || 'editReportHint')
  }
  function createsCycle(id,parent) {
    const visited = new Set([id])
    for (let p = parent;typeof p==='string';p=reporting.parents.get(p)) {
      if (visited.has(p)) return true
      visited.add(p)
    }
    return false
  }
  function teamOptions(member) {
    const name = teams.get(keyOf(member.defaultTeam)) || t('defaultTeam')
    return option('',t('restore',{team:name})) + options()
  }
  function resetEdits(id) {
    reporting.member = id
    reporting.parent = reporting.parents.get(id)
    reporting.team = bots.get(id)?.team || ''
  }
  function pendingChanges() {
    const {member,parent,team,parents} = reporting
    const changes = {}
    if (parent!==parents.get(member)) changes.parent = parent===undefined ? false : parent
    if (team!==bots.get(member)?.team) changes.team = team
    return changes
  }
  function renderReporting() {
    const r = reporting
    if (folded() || !bots.size && !data.organizationDraft) {
      r.editing = false
      resetEdits('')
      cancelReportDrag()
    }
    $('editReporting').classList.toggle('hasDraft',!!data.organizationDraft && !r.editing)
    $('editReporting').disabled = (!canEdit() && !r.editing && !data.organizationDraft) || r.saving
    $('editReporting').textContent = t(r.editing ? 'finishReporting' : 'editReporting')
    $('editReporting').setAttribute('aria-pressed',String(r.editing))
    $('reportEditor').hidden = !r.editing
    viewport.classList.toggle('editing',r.editing)
    renderGraphHint()
    if (!r.editing) return
    const disabled = !canEdit() || r.saving
    const count = [...bots.keys()].filter(id=>!r.parents.has(id) && !data.organization?.reserved?.includes(id)).length
    const options = [...bots.keys()].map(id => option(id,reportName(id))).join('')
    setOptions('reportMember',option('',t('chooseBot'))+options,r.member)
    const member = bots.get(r.member)
    const parent = r.parent===undefined ? 'unassigned' : r.parent ?? ''
    setOptions('reportParent',option('unassigned',t('unassigned'))+option('',orgOwnerName())+[...bots.keys()].map(id=>
      option(id,reportName(id),!!member && createsCycle(r.member,id))).join(''),parent)
    setOptions('reportTeam',member ? teamOptions(member) : option('',t('draftTeam')),member ? r.team : '')
    $('reportMember').disabled = disabled
    $('reportParent').disabled = $('reportTeam').disabled = disabled || !member
    $('applyReporting').disabled = disabled || !member || !Object.keys(pendingChanges()).length
    $('initializeReporting').textContent = t('initializeReporting',{count,owner:orgOwnerName()})
    $('initializeReporting').hidden = !count
    $('initializeReporting').disabled = disabled
    $('reportStatus').textContent = t(data.error ? 'offline' : r.saving ? 'savingReports' : r.notice || 'editReportHint')
  }
  function chooseReport(id,focus=false) {
    if (!reporting.editing || reporting.saving) return
    resetEdits(id)
    reportNotice('')
    renderReporting()
    renderMap()
    if (id && !reporting.drag) revealNode(id)
    if (focus) $('reportParent').focus()
  }
  async function changeReporting(op,id=reporting.member,changes={}) {
    const r = reporting
    if (!r.editing || r.saving || !canEdit()) return
    if (op==='move') {
      if (createsCycle(id,changes.parent)) return reportNotice('reportCycle','error')
      if (!Object.hasOwn(changes,'team') && changes.parent===r.parents.get(id)) return reportNotice('reportUnchanged')
    }
    const input = {op,revision:r.revision}
    if (op==='move') Object.assign(input,{id},changes)
    const restore = $('reportEditor').contains(document.activeElement)
    r.saving = true
    renderOrgControls()
    try {
      await pulse.organization(input)
      reportNotice('reportSaved','success')
    } catch {
      reportNotice('reportChanged','error')
    } finally {
      r.saving = false
      resetEdits(op!=='initialize' && bots.has(id) ? id : '')
      renderOrgControls()
      renderMap()
      if (r.editing && r.member) revealNode(r.member)
      if (r.editing && restore && document.activeElement===document.body) $('reportMember').focus({preventScroll:true})
    }
  }
  $('editReporting').onclick = () => {
    reporting.editing = !reporting.editing
    cancelReportDrag()
    resetEdits('')
    reportNotice('')
    renderReporting()
    renderMap()
    renderGraphHint()
    if (reporting.editing) $('reportMember').focus({preventScroll:true})
  }
  $('reportMember').onchange = e => chooseReport(e.target.value)
  $('reportParent').onchange = e => {
    reporting.parent = e.target.value==='unassigned' ? undefined : e.target.value || null
    reportNotice('')
    renderReporting()
  }
  $('reportTeam').onchange = e => {
    reporting.team = e.target.value
    reportNotice('')
    renderReporting()
  }
  $('applyReporting').onclick = () => changeReporting('move',reporting.member,pendingChanges())
  $('initializeReporting').onclick = () => changeReporting('initialize')
  const folded = () => orgPrefs.chartCollapsed
  const ownerInput = $('ownerInput')

  function renderOrgControls() {
    renderReporting()
    setup.render()
    const closed = folded(), saving = preferences.has('ownerName')
    $('workspace').classList.toggle('folded',closed)
    $('chartToggle').setAttribute('aria-expanded',String(!closed))
    $('chartToggle').title = t(closed ? 'expandChart' : 'collapseChart')
    $('chartToggle').setAttribute('aria-label',$('chartToggle').title)
    $('chartToggle').disabled = !received || reporting.saving
    $('chartToggle').setAttribute('aria-disabled',String(preferences.has('chartCollapsed') || $('chartToggle').disabled))
    ownerInput.disabled = $('ownerReset').disabled = $('ownerCancel').disabled = saving
    $('ownerSave').disabled = saving || !ownerInput.value.trim() || ownerInput.value.length > 40
    if (org.owner) {
      org.owner.querySelector('strong').textContent = orgOwnerName()
      org.owner.title = `${t('command')} · ${orgOwnerName()}`
      org.owner.setAttribute('aria-label',org.owner.title)
      org.owner.setAttribute('aria-expanded',String(!$('commandCenter').hidden))
    }
  }

  function editOwner(open) {
    $('ownerEditor').hidden = !open
    if (open) ownerInput.value = orgOwnerName()
    renderOrgControls()
    if (open) {
      ownerInput.focus()
      ownerInput.select()
    } else $('editName').focus({preventScroll:true})
  }

  async function saveOrg(name,value) {
    if (preferences.has(name)) return
    const previous = orgPrefs[name]
    preferences.set(name,value)
    orgPrefs[name] = value
    failure = ''
    render()
    try {
      await pulse.settings({[name]:value})
      if (name === 'ownerName') editOwner(false)
    } catch {
      orgPrefs[name] = previous
      failure = 'settingsError'
    } finally {
      preferences.delete(name)
      render()
      scheduleLayout()
    }
  }

  $('chartToggle').onclick = () => {
    if (preferences.has('chartCollapsed')) return
    const next = !folded()
    if (next) { $('ownerEditor').hidden = true; closeFlowPopover(false) }
    void saveOrg('chartCollapsed',next)
  }
  ownerInput.oninput = renderOrgControls
  $('ownerSave').onclick = () => {
    const value = ownerInput.value.trim()
    if (value && value.length <= 40) void saveOrg('ownerName',value)
  }
  $('ownerReset').onclick = () => void saveOrg('ownerName','')
  $('ownerCancel').onclick = () => editOwner(false)

  const commands=pulse.commandUI({$,esc,t,pulse,act,editOwner,taskBinding,context:()=>({data,locale})})
  const setup=pulse.organizationSetup({$,esc,t,pulse,option,setOptions,renderInto,reportName,
    onApplied:()=>reportNotice('draftApplied','success'),
    context:()=>({data,bots,teams,parents:reporting.parents,saving:reporting.saving})})
  document.body.classList.toggle('board',!!pulse?.isBoard)
  document.body.classList.toggle('sidebar',!pulse?.isBoard)
  $('openBoard').hidden = !!pulse?.isBoard
  localize()
  render()
  try {
    if (!pulse) throw new Error()
    pulse.subscribe(snapshot)
  } catch {
    failure = 'disconnected'
    render()
  }
})()
