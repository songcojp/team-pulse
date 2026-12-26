(() => {
  'use strict'

  const $ = id => document.getElementById(id)
  const all = selector => [...document.querySelectorAll(selector)]
  const pulse = window.pulse
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const wide = matchMedia('(min-width: 900px)')
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[c])
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
  const keyOf = value => String(value ?? '')
  const colors = Array.from({length:6},(_,i)=>`var(--team-${i+1})`)
  const eventColors = {dispatch:'var(--dispatch)',collaboration:'var(--collaboration)',message:'var(--message)'}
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
  let received = false, failure = '', view = 'tasks', team = '', state = '', q = ''
  let selected = '', botFilter = '', returnFocus = null
  const expanded = new Set(), busy = new Set(), preferences = new Map()
  let tasksExpanded = false
  const taskExceptions = new Set()
  const t = (key, values = {}) => (words[locale][key] ?? words.en[key] ?? '')
    .replace(/\{(\w+)\}/g, (_,name) => String(values[name] ?? ''))
  const chooseLocale = () => resolveLanguage(language,navigator.language)
  let orgIds=[], departments=new Map()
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
  const status = (value,bot = false) => {
    const s = knownStates.includes(value) ? value : 'unknown'
    const live = bot && workingBot(s) ? ' workingBot' : ''
    return `<span class="state${live}" style="--s:var(--${s === 'unknown' ? 'idle' : s})">${t(s)}</span>`
  }
  const empty = (title, text = '') => `<div class="empty"><strong>${esc(title)}</strong>${esc(text)}</div>`
  const code = b => String(b.name || '').match(/^\d+/)?.[0].slice(0,3) ||
    [...String(b.name || '?')].slice(0,2).join('').toUpperCase()
  const announce = key => { $('announcement').textContent = t(key) }
  const option = (value,label,disabled = false) =>
    `<option value="${esc(value)}"${disabled ? ' disabled' : ''}>${esc(label)}</option>`
  const options = () => [...teams].map(([id,name]) => option(id,name)).join('')

  function renderInto(id, html) {
    const el = $(id)
    if (el.previousMarkup === html) return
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
    departments = new Map(data.teams.map(group=>[group.id,group]))
    orgIds = [...departments.keys()].filter(id=>id!=='other')
    teamColors = new Map()
    bots = new Map()
    assignments = new Map()
    for (const group of data.teams) {
      const id = keyOf(group.id) || 'other'
      teams.set(id,teamName(id,group.name))
    }
    for (const member of data.bots) {
      const b = {...member,id:keyOf(member.id),team:keyOf(member.team) || 'other'}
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
    reporting.parents = new Map(Object.entries(data.organization?.parents || {}))
    if (reporting.revision !== data.organization?.revision) {
      if (!reporting.saving && (reporting.member || reporting.drag)) {
        reporting.member = ''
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
      stateMatches(job) && (has(job.title,job.project,job.agent) || matchBot(b))
  }
  const memberMatches = b => (!team || team === b.team) && (!botFilter || botFilter === b.id) &&
    ((!state && matchBot(b)) || jobsOf(b.id).some(matchTask))

  function warn() {
    const key = failure || (data.error ? 'offline' : data.profile==='invalid' ? 'invalidProfile' : data.partial ? 'partial' : '')
    $('warning').hidden = !key
    $('warning').firstElementChild.textContent = key ? t(key) : ''
    $('sync').classList.toggle('ok',received && !key)
    $('sync').classList.toggle('problem',!!key)
    $('sync').textContent = key ? t('syncError') : received ? time(data.at) || t('synced') : t('connecting')
    $('refresh').disabled = $('retry').disabled = busy.has('refresh')
    $('refresh').setAttribute('aria-busy',String(busy.has('refresh')))
    $('openBoard').disabled = busy.has('openBoard')
    $('language').disabled = preferences.has('language')
    $('showCompleted').disabled = preferences.has('showCompleted') || !received
  }

  function renderFilters() {
    setOptions('team',option('',t('allTeams')) + options(),team)
    $('showCompleted').checked = showCompleted
    $('language').value = language
    const states = showCompleted ? [...activeStates,'done'] : activeStates
    $('stats').style.setProperty('--count',states.length)
    renderInto('stats',states.map(s => {
      const count = data.tasks.filter(job => s === 'done' ? isComplete(job) : job.state === s).length
      return `<button class="metric" data-state="${s}" data-key="state-${s}" style="--s:var(--${s})" aria-pressed="${state === s}">
        <span class="num">${count}</span>${status(s)}</button>`
    }).join(''))
  }

  // The graph uses one shared coordinate system for cards, team rails and event paths.
  const graph = {
    x:0,y:0,scale:1,width:0,height:0,mode:'auto',signature:'',
    positions:new Map(),nodes:new Map(),rails:[],events:[],seen:new Map(),
    min:.12,max:2.5,frame:0,previewTimer:0,previewing:false
  }
  const viewport = $('viewport')
  const world = $('world')


  function transform() {
    const g = graph
    world.style.transform = `translate(${g.x}px,${g.y}px) scale(${g.scale})`
    $('zoomLevel').textContent = `${Math.round(g.scale * 100)}%`
    $('zoomOut').disabled = !g.positions.size || g.scale <= g.min + .001
    $('zoomIn').disabled = !g.positions.size || g.scale >= g.max - .001
    $('fit').disabled = $('zoomLevel').disabled = !g.positions.size
    viewport.style.backgroundPosition = `center,${g.x}px ${g.y}px,center`
  }

  function constrain() {
    const g = graph
    const w = viewport.clientWidth, h = viewport.clientHeight
    const limit = (offset,size,space) => size <= space
      ? (space - size) / 2 : clamp(offset,space - size - 18,18)
    g.x = limit(g.x,g.width * g.scale,w)
    g.y = limit(g.y,g.height * g.scale,h)
    transform()
  }

  function fit(mode = 'fit') {
    const g = graph
    if (mode === 'fit' && org.narrow && org.open) {
      org.open = ''
      g.mode = 'fit'
      layout()
      return
    }
    g.mode = mode
    if (!g.width || !g.height) return transform()
    const w = viewport.clientWidth, h = viewport.clientHeight
    const fitted = Math.min(w / g.width,h / g.height)
    g.min = Math.max(.02,Math.min(.25,fitted * .65))
    const reading = Math.min(1.15,w/g.width)
    g.scale = mode === 'auto' && org.narrow && org.open ? reading : Math.min(1.18,fitted)
    if (mode==='auto' && isReporting() && org.mode!=='full') g.scale = reading
    g.scale = clamp(g.scale,g.min,g.max)
    g.x = (w - g.width * g.scale) / 2
    g.y = Math.max(0,(h - g.height * g.scale) / 2)
    constrain()
  }

  function zoomAt(next,x = viewport.clientWidth / 2,y = viewport.clientHeight / 2) {
    if (!graph.positions.size) return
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
    const department = bots.get(id)?.team
    if (org.narrow && department && org.open !== department) {
      org.open = department
      graph.mode = 'auto'
      layout()
      orgFocus(department)
    }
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

  const orgName = id => teams.get(id) || t('other')
  const orgOwnerName = () => orgPrefs.ownerName || t('owner')
  const org = {
    narrow:false,open:'',headers:new Map(),owner:null,bridge:0,
    mode:pulse?.isBoard ? 'full' : 'auto'
  }

  $('chartMode').value = org.mode
  $('chartMode').addEventListener('change',e => {
    org.mode = e.target.value
    org.open = ''
    graph.mode = 'auto'
    graph.signature = ''
    layout()
    if (selected) revealNode(selected)
  })

  function routeBetween(from,to,offset = 0) {
    const a = graph.positions.get(from), b = graph.positions.get(to)
    if (!a || !b) return null
    const side = org.narrow ? 1 : -1
    const port = p => [p.x + (side > 0 ? p.w : 0),p.y+p.h/2+offset]
    const [sx,sy] = port(a), [tx,ty] = port(b)
    const lane = (x,p) => isReporting() ? p.lane+offset : x + side*(12+offset)
    let points
    if (a === b || (sx === tx && sy === ty)) {
      points = [[sx,sy-9],[lane(sx,a),sy-9],[lane(sx,a),sy+9],[sx,sy+9]]
    } else if (org.narrow || a.col === b.col) {
      const x = org.narrow ? graph.width-10+offset : lane(sx,a)
      points = [[sx,sy],[x,sy],[x,ty],[tx,ty]]
    } else {
      const y = org.bridge+offset
      points = [[sx,sy],[lane(sx,a),sy],[lane(sx,a),y],
        [lane(tx,b),y],[lane(tx,b),ty],[tx,ty]]
    }
    const end = points.at(-1)
    return {d:roundedPath(points),tx:end[0],ty:end[1],destination:b}
  }

  function orgPlace(el,p) {
    Object.assign(el.style,{
      left:`${p.x}px`,top:`${p.y}px`,width:`${p.w}px`,height:`${p.h}px`
    })
  }

  function orgFocus(id) {
    const p = org.headers.get(id)?.box
    if (!p) return
    const g = graph
    g.mode = 'manual'
    g.scale = Math.min(1.15,viewport.clientWidth/g.width)
    g.x = (viewport.clientWidth-g.width*g.scale)/2
    g.y = 12-p.y*g.scale
    constrain()
  }

  function orgDrill(id) {
    org.open = org.open === id ? '' : id
    graph.mode = 'auto'
    layout()
    if (org.open) orgFocus(id)
    else fit('auto')
    org.headers.get(id)?.focus({preventScroll:true})
  }

  viewport.addEventListener('click',e => {
    const el = e.target.closest('.orgTeam')
    if (!el || !org.narrow) return
    e.stopPropagation()
    orgDrill(el.dataset.department)
  })

  viewport.addEventListener('keydown',e => {
    if (e.key === 'Escape' && org.narrow && org.open && !selected) {
      e.preventDefault()
      e.stopPropagation()
      orgDrill(org.open)
    }
  })

  function layout() {
    const g = graph, w = viewport.clientWidth, h = viewport.clientHeight
    if (!w || !h) return
    const reports = isReporting()
    const columns = org.mode==='compact' ? 1 : org.mode==='full' ? 6 : clamp(Math.floor(w/226),1,6)
    const narrow = !reports && (org.mode === 'compact' ||
      (org.mode === 'auto' && w < 1012))
    const groups = new Map(orgIds.map(id => [id,[]]))
    for (const id of teams.keys()) {
      if (!groups.has(id)) groups.set(id,[])
    }
    for (const b of bots.values()) {
      if (!groups.has(b.team)) groups.set(b.team,[])
      groups.get(b.team).push(b)
    }
    for (const [id,list] of groups) {
      if (!list.length && !orgIds.includes(id)) groups.delete(id)
    }
    if (reports) groups.clear()
    const changedMode = org.narrow !== narrow || reports !== viewport.classList.contains('reporting')
    org.narrow = narrow
    if (!narrow || !groups.has(org.open) || !bots.size) org.open = ''
    if (changedMode) {
      g.mode = 'auto'
      if (narrow && selected) org.open = bots.get(selected)?.team || ''
    }
    const signature = JSON.stringify([locale,narrow,org.open,reports && [columns,reporting.revision,[...bots.keys()]],
      [...groups].map(([id,list]) => [id,orgName(id),departments.get(id)?.parent,teamColors.get(id),list.map(b => b.id)])])
    for (const [id,el] of org.headers) {
      el.setAttribute('aria-pressed',String(narrow ? org.open === id : team === id))
    }
    if (g.signature === signature) {
      if (g.mode === 'manual') constrain()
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
    viewport.classList.toggle('orgCompact',narrow)
    viewport.classList.toggle('reporting',reports)
    const map = $('map')
    const order = []
    const rail = (from,to,color,points) =>
      g.rails.push({from,to,color,d:roundedPath(points)})
    const pitch = 248, pad = 12, gap = 10
    const count = groups.size
    const rows = Math.max(0,...[...groups.values()].map(list => list.length))
    const levels = Math.max(0,...data.teams.map(t=>t.depth || 0))
    const units = reports && data.organization?.units || []
    const tree = reports && bots.size ? pulse.reportLayout([...bots.keys()],reporting.parents,columns,units) : null
    viewport.classList.toggle('grouped',!!units.length)
    const width = tree ? tree.width : narrow ? 312+levels*16 : count*pitch+pad*2
    const owner = tree ? tree.positions.get(null) : {x:width/2-92,y:12,w:184,h:48}
    const center = width/2
    const rootY = owner.y+owner.h
    const teamY = 96, teamH = 54, firstY = 176+levels*82
    org.bridge = tree ? rootY+16 : firstY-13
    let cursor = 80, col = 0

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

    for (const [id,el] of org.headers) {
      if (!groups.has(id) || !bots.size) {
        el.remove()
        org.headers.delete(id)
      }
    }

    $('unassignedRoot')?.remove()
    all('#map .reportUnit').forEach(el => el.remove())
    if (tree) {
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
          const {name,kind} = box.unit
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
        node.hidden = false
        g.positions.set(id,box)
        orgPlace(node,box)
        order.push(node)
      }
      for (const {from,to,points} of tree.edges) {
        const color = from===undefined ? 'var(--unassigned-rail)' : teamColors.get(bots.get(from)?.team) || 'var(--report-rail)'
        rail(from===undefined ? 'unassigned' : from ?? 'owner',to,color,points)
      }
    }
    if (bots.size) for (const [id,list] of groups) {
      const color = teamColors.get(id) || colors[col%colors.length]
      const left = pad+col*pitch
      const {parent,depth=0} = departments.get(id)||{}
      const ancestor = parent && org.headers.get(parent)?.box
      const indent=depth*16
      const box = narrow
        ? {x:30+indent,y:cursor,w:260,h:52,col}
        : {x:left+4,y:teamY+depth*82,w:236,h:teamH,col}
      const cx = box.x+box.w/2, cy = box.y+box.h/2
      let el = org.headers.get(id)
      if (!el) {
        el = document.createElement('button')
        el.type = 'button'
        el.className = 'orgTeam'
        el.dataset.department = id
        el.dataset.key = `department-${id}`
        org.headers.set(id,el)
      }
      el.box = box
      el.style.setProperty('--c',color)
      el.setAttribute('aria-pressed',String(narrow ? org.open === id : team === id))
      if (narrow) {
        delete el.dataset.team
        el.setAttribute('aria-expanded',String(org.open === id))
      } else {
        el.dataset.team = id
        el.removeAttribute('aria-expanded')
      }
      el.innerHTML = `<strong>${esc(orgName(id))}</strong><span class="orgCount">${list.length}</span>`
      el.title = `${orgName(id)} · ${list.length}`
      orgPlace(el,box)
      order.push(el)
      if(ancestor){
        const x=ancestor.x+ancestor.w/2, bottom=ancestor.y+ancestor.h
        const elbow=box.y-14
        rail('team:'+parent,'team:'+id,color,narrow
          ? [[ancestor.x,ancestor.y+ancestor.h/2],[box.x-22,ancestor.y+ancestor.h/2],[box.x-22,cy],[box.x,cy]]
          : [[x,bottom],[x,elbow],[cx,elbow],[cx,box.y]])
      }else rail('owner',`team:${id}`,'var(--team-rail)',narrow
        ? [[center,rootY],[center,69],[14,69],[14,cy],[box.x,cy]]
        : [[center,rootY],[center,78],[cx,78],[cx,box.y]])
      if (narrow) cursor += box.h+gap

      for (const [row,b] of list.entries()) {
        const node = g.nodes.get(b.id)
        const folded = narrow && org.open !== id
        node.hidden = folded
        order.push(node)
        if (folded) {
          g.positions.set(b.id,box)
          continue
        }
        const p = narrow
          ? {x:52+indent,y:cursor,w:238,h:86,row,col}
          : {x:left+22,y:firstY+row*96,w:218,h:86,row,col}
        g.positions.set(b.id,p)
        orgPlace(node,p)
        const spine = p.x-14, mid = p.y+p.h/2
        const start = box.y+box.h
        rail(`team:${id}`,b.id,color,[
          [spine,start],[spine,mid],[p.x,mid]
        ])
        if (narrow) cursor += p.h+gap
      }
      col++
    }

    for (let i=0;i<order.length;i++) {
      if (map.children[i] !== order[i]) map.insertBefore(order[i],map.children[i] || null)
    }
    g.width = bots.size ? width : 0
    g.height = !bots.size ? 0 : tree ? tree.height : narrow ? cursor+4 : firstY+rows*96+4
    world.style.width = `${g.width}px`
    world.style.height = `${g.height}px`
    for (const id of ['lines','effects']) {
      $(id).setAttribute('viewBox',`0 0 ${Math.max(g.width,1)} ${Math.max(g.height,1)}`)
    }
    drawLines()
    $('preview').disabled = !bots.size
    if (!bots.size) {
      g.mode = 'auto'
      transform()
      return
    }
    if (g.mode === 'manual') {
      const next = g.positions.get(anchorId)
      if (previous && next) {
        g.x = previous.x-next.x*g.scale
        g.y = previous.y-next.y*g.scale
      }
      constrain()
    } else fit(g.mode)
    if (focus?.isConnected && map.contains(focus) && !focus.hidden && focus !== document.activeElement) {
      focus.focus({preventScroll:true})
    }
    if (changedMode && selected) revealNode(selected)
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
    const reports = isReporting(), counts = new Map()
    if (reports) for (const id of reporting.parents.values()) counts.set(id,(counts.get(id)||0)+1)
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
      const current = active.find(job => job.kind==='worker' && job.state==='working') ||
        active.find(job => job.state === 'working') ||
        active.find(job => job.state === 'blocked') || active[0]
      const model = b.model || t('noModel')
      const task = current ? current.title || t('unnamed') : t('noCurrent')
      const parent = reporting.parents.get(b.id)
      const relationship = parent===undefined ? t('unassigned') : t('reportsTo')+' '+reportName(parent)
      const count = counts.get(b.id)
      const title = reports && data.organization?.titles?.[b.id]
      const label = [title,b.name,b.specialty,teams.get(b.team),reports && relationship,
        count && t('directReports',{count}),model,t(s),task].filter(Boolean).join(' · ')
      node.classList.add('node')
      node.classList.toggle('dim',!memberMatches(b))
      node.classList.toggle('on',!!current)
      node.classList.toggle('paused',!!b.paused)
      node.style.setProperty('--c',teamColors.get(b.team))
      node.style.setProperty('--s',`var(--${s})`)
      node.dataset.live = String(workingBot(s))
      node.dataset.state = s
      node.setAttribute('aria-pressed',String(b.id === (reporting.editing ? reporting.member : selected)))
      node.setAttribute('aria-controls',reporting.editing ? 'reportEditor' : 'detail')
      if (reporting.editing) node.removeAttribute('aria-expanded')
      else node.setAttribute('aria-expanded',String(b.id === selected))
      node.setAttribute('aria-label',label)
      node.title = label
      const badge = code(b)
      const name = title && title.startsWith(badge+' ') ? title.slice(badge.length+1) : title || b.name
      const html = `<span class="disc">${esc(badge)}</span>
        ${count ? `<span class="reportCount" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 2v5m-5 6V7h10v6M8 7v6"/></svg>${count}</span>` : ''}
        <span class="nodeName">${esc(name || t('unknownMember'))}</span>
        <span class="nodeMeta"><span class="cut flex ${reports ? 'role' : 'mono'}">${esc(reports ? b.specialty || teams.get(b.team) : model)}</span>${status(s)}</span>
        <span class="nodeTask${current ? '' : ' quiet'}"><span class="cut flex">${esc(task)}</span>
        ${active.length > 1 ? `<small>+${active.length-1}</small>` : ''}</span>`
      if (node.previousMarkup !== html) {
        node.previousMarkup = html
        node.innerHTML = html
      }
    }
    layout()
  }

  function drawLines() {
    const markers = Object.entries(eventColors).map(([type,color]) =>
      `<marker id="arrow-${type}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse">
        <path d="M0 0L8 4L0 8L2 4Z" fill="${color}"/></marker>`).join('')
    const rails = graph.rails.map(r =>
      `<path class="route" data-from="${esc(r.from)}" data-to="${esc(r.to)}" d="${r.d}" stroke="${r.color}" stroke-width="1.5" opacity=".42"/>`).join('')
    const recent = new Map()
    for (const event of graph.events) recent.set(JSON.stringify([event.from,event.to,event.type]),event)
    let paths = ''
    for (const event of recent.values()) {
      const offset = {dispatch:-4,collaboration:0,message:4}[event.type]
      const route = routeBetween(event.from,event.to,offset)
      if (!route) continue
      paths += `<path class="route eventLine" data-event-type="${event.type}" d="${route.d}"
        stroke="${eventColors[event.type]}" marker-end="url(#arrow-${event.type})"/>`
    }
    renderInto('lines',`<defs>${markers}</defs><g>${rails}</g><g>${paths}</g>`)
  }

  function burst(route,type,delay = 0,event = null) {
    const group = document.createElementNS('http://www.w3.org/2000/svg','g')
    group.setAttribute('class',event ? 'burst event' : 'burst preview')
    group.dataset.eventType = type
    if (event) {
      group.dataset.eventId = event.id
      group.dataset.from = event.from
      group.dataset.to = event.to
    }
    group.style.setProperty('--beam',eventColors[type])
    group.style.setProperty('--travel',({dispatch:1050,collaboration:1350,message:870})[type]+'ms')
    group.style.setProperty('--delay',`${delay}ms`)
    const {d,tx,ty,destination:p} = route
    const ring = `cx="${tx}" cy="${ty}" r="7"`
    // Geometry is computed locally. Event text never enters SVG markup.
    group.innerHTML = `<path class="trail" d="${d}" pathLength="1"/>
      <path class="trail core" d="${d}" pathLength="1"/>
      <circle class="spark glow" r="6" style="offset-path:path('${d}')"/>
      <circle class="spark" r="3" style="offset-path:path('${d}')"/>
      <rect class="arrival" x="${p.x-2}" y="${p.y-2}" width="${p.w+4}" height="${p.h+4}" rx="11"/>
      <circle class="ring" ${ring}/><circle class="halo" ${ring}/>`
    $('effects').append(group)
    setTimeout(() => group.remove(),reduce.matches ? 1100 : delay+2300)
  }

  function renderTraffic() {
    const available = data.eventsAvailable && !data.error
    $('trafficTitle').textContent = available ? t('traffic',{count:graph.events.length}) : t('unavailable')
    $('hint').textContent = graph.previewing ? t(reduce.matches ? 'staticPreview' : 'previewing') :
      !available && received ? t('unavailable') : t(isReporting() ? 'reportHint' : 'graphHint')
    $('preview').querySelector('span').textContent = t(graph.previewing ? 'replay' : 'preview')
    const html = [...graph.events].reverse().map(event => {
      const from = bots.get(event.from)?.name || t('unknownMember')
      const to = bots.get(event.to)?.name || t('unknownMember')
      return `<div class="eventRow" data-event-id="${esc(event.id)}" style="--k:${eventColors[event.type]}">
        <span class="key">${t(event.type)}</span>
        <span class="flex">${esc(from)} <b aria-hidden="true">→</b> ${esc(to)}</span>
        <time>${esc(time(event.at))}</time></div>`
    }).join('')
    renderInto('eventList',html || empty(t(available ? 'noEvents' : 'unavailable')))
  }

  function updateEvents() {
    const now = Date.now()
    const unique = new Map()
    if (data.eventsAvailable && !data.error) {
      for (const raw of data.events || []) {
        if (raw.id == null || !Object.hasOwn(eventColors,raw.type)) continue
        const at = Number(raw.at)
        if (!Number.isFinite(at) || now-at > 60000 || at-now > 60000) continue
        const event = {id:keyOf(raw.id),from:keyOf(raw.from),to:keyOf(raw.to),at,type:raw.type}
        if (event.id && event.from && event.to) unique.set(event.id,event)
      }
    }
    graph.events = [...unique.values()].sort((a,b) => a.at-b.at)
    for (const [id,at] of graph.seen) {
      if (now-at > 120000) graph.seen.delete(id)
    }
    drawLines()
    renderTraffic()
    let index = 0
    for (const event of graph.events) {
      if (graph.seen.has(event.id)) continue
      const route = routeBetween(event.from,event.to,{dispatch:-4,collaboration:0,message:4}[event.type])
      if (!route) continue
      graph.seen.set(event.id,now)
      if (!document.hidden) burst(route,event.type,Math.min(1200,index++*90),event)
    }
  }

  function preview() {
    clearTimeout(graph.previewTimer)
    all('#effects .preview').forEach(el => el.remove())
    const ids = [...graph.positions.keys()]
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
    renderTraffic()
    graph.previewTimer = setTimeout(() => {
      graph.previewing = false
      $('preview').classList.remove('playing')
      renderTraffic()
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
    const scale = b && gesture.distance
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
        if (drag.target) void changeReporting('move',drag.id,drag.target.dataset.bot ?? null)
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
  window.addEventListener('blur',() => {
    cancelReportDrag()
    pointers.clear()
    gesture = null
    suppressClick = false
    viewport.classList.remove('dragging')
  })
  viewport.addEventListener('click',e => {
    if (suppressClick && e.detail !== 0) {
      e.preventDefault()
      e.stopPropagation()
      suppressClick = false
    }
  },true)
  viewport.addEventListener('wheel',e => {
    if (!graph.positions.size) return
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
    if (e.target.matches('.orgTeam:focus-visible,.orgOwner:focus-visible')) {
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

  function taskMarkup(job,container = 'list') {
    const rawId = keyOf(job.id), id = esc(rawId)
    const list = container==='list'
    const open = list ? tasksExpanded!==taskExceptions.has(rawId) : expanded.has(`task:${container}:${rawId}`)
    const by = bots.get(keyOf(job.botId))?.name || (job.botId ? t('unknownMember') : t('unassigned'))
    const pinLabel = t(job.pinned ? 'unpin' : 'pin')
    const prefix = `${container}-${id}`
    const session = job.kind==='worker' ? job.parentChatId : job.kind==='item' ? job.chatId : job.chatId || job.id
    const chat = session && job.botId
      ? `<button class="${list?'primary':'link'}" data-key="chat-${prefix}" data-chat="${esc(job.botId)}" data-session="${esc(session)}">${t(job.kind==='worker'?'parentChat':'chat')}</button>` : ''
    const info = job.kind==='item'
      ? t('item')+' · '+esc(t(({planned:'planning',needs_you:'needsYou',in_progress:'working'})[job.status]||job.status)||job.status)
      : `${t('project')} · ${esc(job.project || t('unspecified'))}<br>${t('agent')} · ${esc(job.agent || t('unspecified'))}`
    return `<article data-task="${id}" class="${open ? 'open' : ''}">
      <div class="head">
        <button class="task flex" data-key="task-${prefix}" data-expand="${id}" data-container="${container}"
          aria-expanded="${open}">${esc(job.title || t('unnamed'))}</button>
        <button class="icon" title="${pinLabel}" aria-label="${pinLabel}" aria-pressed="${!!job.pinned}"
          data-key="pin-${prefix}" data-pin="${id}" ${busy.has(`pin:${rawId}`) ? 'disabled' : ''}>${icon('pin')}</button>
        ${job.canFocus ? `<button class="icon" title="${t('focus')}" aria-label="${t('focus')}"
          data-key="focus-${prefix}" data-focus="${id}" ${busy.has(`focus:${rawId}`) ? 'disabled' : ''}>${icon('focus')}</button>` : ''}
      </div>
      <div class="meta">${job.failed||job.status==='canceled'?'<span style="color:var(--blocked)">'+t(job.failed?'unsuccessful':'canceled')+'</span>':status(job.state)}
        ${job.kind?'<small>'+t(job.kind==='item'?'items':'workers')+'</small>':''}<span class="cut" title="${esc(by)}">${esc(by)}</span>
        <time>${esc(time(job.updatedAt))}</time></div>
      ${open ? `<div class="info"><span>${list ? '' : esc(by)+'<br>'+esc(job.title)+'<br>'}${info}</span>${!list && chat?'<br>':''}${chat}</div>` : ''}
    </article>`
  }

  function moveOptions(b) {
    const defaultName = teams.get(keyOf(b.defaultTeam)) || t('defaultTeam')
    return option('',t('restore',{team:defaultName})) + options()
  }

  function memberMarkup(b) {
    const id = esc(b.id)
    return `<details class="member" data-member="${id}" ${expanded.has(`member:${b.id}`) ? 'open' : ''}>
      <summary data-key="member-${id}"><span class="flex">${esc(b.name || t('unknownMember'))}</span>${status(activity(b),true)}</summary>
      <small>${esc(teams.get(b.team))}</small>
      <div class="info">${esc(b.specialty)}<div class="quiet">${esc([b.agent,b.model].filter(Boolean).join(' · ') || t('noModel'))}</div></div>
      <label class="field">${t('move')}<select data-key="move-${id}" data-move="${id}"
        ${busy.has(`move:${b.id}`) ? 'disabled' : ''}>${moveOptions(b)}</select></label>
      <button class="link" data-bot="${id}" data-key="details-${id}">${t('memberDetails')}</button>
      <button class="link" data-chat="${id}">${t('chat')}</button>
    </details>`
  }

  function renderList() {
    const filtered = !!(q || state || team || botFilter)
    const tasks = data.tasks.filter(matchTask).sort(taskOrder)
    const pinned = tasks.filter(job => job.pinned)
    const members = [...bots.values()].filter(memberMatches)
    const items=tasks.filter(t=>t.kind==='item'),workers=tasks.filter(t=>t.kind==='worker')
    const counts = {tasks:tasks.length,items:items.length,workers:workers.length,pinned:pinned.length,members:members.length}
    $('scope').textContent = t(view === 'members' ? 'membersScope' : 'chatsScope')
    $('taskDisplay').hidden = view==='members'
    const saving = preferences.has('tasksExpanded')
    $('taskDisplay').setAttribute('aria-busy',String(saving))
    for (const id of ['expandTasks','collapseTasks']) {
      const button = $(id)
      button.disabled = !received || !counts[view]
      button.setAttribute('aria-disabled',String(saving || button.disabled))
      button.setAttribute('aria-pressed',String(!taskExceptions.size && tasksExpanded===(id==='expandTasks')))
    }
    $('reset').hidden = !filtered
    $('selection').hidden = !botFilter
    $('selection').querySelector('span').textContent = bots.get(botFilter)?.name || ''
    for (const button of all('[data-view]')) {
      const key = button.dataset.view
      button.setAttribute('aria-pressed',String(view === key))
      button.textContent = `${t(key)} ${counts[key]}`
    }
    $('list').setAttribute('aria-busy',String(!received && !failure))
    if (!received && !failure) return renderInto('list',empty(t('loading')))
    let html = view === 'members' ? members.map(memberMarkup).join('') :
      ({pinned,items,workers,tasks}[view]||tasks).map(job => taskMarkup(job)).join('')
    if (!html) {
      const message = data.error || (!received && failure) ? ['loadError','loadHelp'] :
        filtered ? ['noResults','noResultsHelp'] :
        view === 'pinned' ? ['noPinned','pinHelp'] :
        view === 'members' ? ['noMembers','retryHelp'] :
        !showCompleted ? ['noOpenChats','completedHelp'] : ['noChats','chatsHelp']
      html = empty(t(message[0]),t(message[1]))
    }
    renderInto('list',html)
    if (view === 'members') {
      for (const select of all('#list [data-move]')) {
        const b = bots.get(select.dataset.move)
        if (b && !busy.has(`move:${b.id}`)) select.value = b.team
      }
    }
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
        <div class="meta">${status(job.state)}<span class="cut">${esc(job.agent || t('unspecified'))}</span>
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

  function renderDetail() {
    const b = bots.get(selected)
    $('detail').hidden = !b
    $('workspace').classList.toggle('inspecting',!!b)
    if (!b) return
    renderActions()
    $('detailName').textContent = b.name || t('unknownMember')
    renderInto('profileMeta',`${status(activity(b),true)}<span class="flex">${esc(teams.get(b.team))}</span>`)
    $('specialty').textContent = b.specialty || ''
    $('specialty').hidden = !b.specialty
    $('moveTeam').dataset.move = b.id
    $('moveTeam').disabled = busy.has(`move:${b.id}`)
    setOptions('moveTeam',moveOptions(b),b.team)
    renderBinding(b)
    const active = jobsOf(b.id).filter(isActive).sort(taskOrder)
    $('activeTitle').textContent = t('activeTasks',{count:active.length})
    renderInto('activeTasks',active.map(job => taskMarkup(job,'detail')).join('') || empty(t('noActive')))
    renderHistory()
  }

  function resetDetail() {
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
    if (!bots.has(id)) return
    if (folded()) {
      peekChart = true
      renderOrgControls()
    }
    if (selected === id && source.classList.contains('node')) return closeDetail()
    if (selected !== id) resetDetail()
    selected = id
    returnFocus = source
    renderDetail()
    renderMap()
    scheduleLayout()
    requestAnimationFrame(() => {
      if (selected !== id || folded()) return
      revealNode(id)
      $('detail').focus({preventScroll:true})
      if (!wide.matches || source.closest('#list')) {
        $('detail').scrollIntoView({block:'start',behavior:reduce.matches ? 'instant' : 'smooth'})
      }
    })
  }

  function closeDetail(restore = true) {
    const id = selected
    selected = ''
    resetDetail()
    renderDetail()
    renderMap()
    scheduleLayout()
    if (restore) {
      const target = returnFocus?.isConnected ? returnFocus : graph.nodes.get(id)
      target?.focus({preventScroll:true})
      if (target?.classList.contains('node')) revealNode(id)
      target?.scrollIntoView({block:'nearest',behavior:reduce.matches ? 'instant' : 'smooth'})
    }
    returnFocus = null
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
    commands.render()
    renderOrgControls()
    warn()
    renderFilters()
    renderDetail()
    renderMap()
    renderList()
    renderTraffic()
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
    data = {
      ...next,
      teams:Array.isArray(next.teams) ? next.teams : [],
      bots:Array.isArray(next.bots) ? next.bots : [],
      tasks:Array.isArray(next.tasks) ? next.tasks : [],
      events:Array.isArray(next.events) ? next.events : []
    }
    syncLost = !!data.error
    if (!preferences.has('theme')) applyTheme(validTheme(data.theme) ? data.theme : 'classic')
    if (!preferences.has('ownerName')) {
      orgPrefs.ownerName = typeof data.ownerName === 'string' ? data.ownerName.trim().slice(0,40) : ''
    }
    if (!preferences.has('chartView')) orgPrefs.chartView = data.chartView==='reporting' ? 'reporting' : 'departments'
    if (!preferences.has('chartCollapsed')) {
      const nextClosed = data.chartCollapsed === true
      if (nextClosed !== orgPrefs.chartCollapsed) peekChart = false
      orgPrefs.chartCollapsed = nextClosed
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
    if (selected && !bots.has(selected)) {
      selected = ''
      resetDetail()
    }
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
      if (method === 'move') {
        if (team && !botFilter) team = ''
        announce('movedNotice')
      }
      if (method === 'pin') announce('pinnedNotice')
    } catch {
      if (method === 'refresh' || !pulse) syncLost = true
      failure = !pulse ? 'disconnected' : ({
        refresh:'refreshError',move:'moveError',pin:'pinError',
        focus:'focusError',chat:'chatError',openBoard:'openBoardError'
      })[method] || 'failed'
    } finally {
      busy.delete(key)
      render()
      if (failure) $('warning').scrollIntoView({block:'nearest'})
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
    if (!org.narrow && !isReporting()) return
    if (!team && !state && !q && !botFilter) return fit(isReporting() ? 'auto' : 'fit')
    const id = [...graph.positions.keys()].find(id => memberMatches(bots.get(id)))
    if (id) revealNode(id)
    else if (team && org.headers.has(team) && org.open !== team) orgDrill(team)
  }

  $('search').addEventListener('input',e => {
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
    } else if ('move' in el.dataset) {
      void act('move',el.dataset.move,el.value)
    }
  })

  $('list').addEventListener('toggle',e => {
    if (!e.target.isConnected || !e.target.matches('[data-member]')) return
    const key = `member:${e.target.dataset.member}`
    if (e.target.open) expanded.add(key)
    else expanded.delete(key)
  },true)

  document.addEventListener('keydown',e => {
    if (e.key !== 'Escape') return
    if (e.isComposing) return
    if ($('draftDialog').open) return
    if (!$('commandCenter').hidden && $('commandCenter').contains(e.target)) {
      if (!$('ownerEditor').hidden) editOwner(false)
      else commands.show(false)
      return
    }
    if (folded()) return
    if (reporting.editing && $('chart').contains(e.target)) {
      if (reporting.drag) {
        cancelReportDrag()
        pointers.clear()
        gesture = null
        viewport.classList.remove('dragging')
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
    if (composeKind && $('botActions').contains(e.target)) {
      if (!sending.has(selected)) closeComposer()
      return
    }
    if (records && (e.target === $('collabToggle') || $('collabPanel').contains(e.target))) {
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
    } else if (selected && e.target !== $('search')) closeDetail()
  })

  document.addEventListener('click',e => {
    const button = e.target.closest('button')
    if (!button || button.disabled) return
    const d = button.dataset
    switch (button.id) {
      case 'refresh':
      case 'retry': return void act('refresh')
      case 'openBoard': return void act('openBoard')
      case 'expandTasks': return void setTaskDisplay(true)
      case 'collapseTasks': return void setTaskDisplay(false)
      case 'homeChat': return void act('chat',selected)
      case 'preview': return preview()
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
    } else if ('team' in d) {
      team = team === d.team ? '' : d.team
      botFilter = ''
    } else if ('view' in d) view = d.view
    else return
    render()
    revealMatch()
  })

  window.addEventListener('languagechange',() => {
    if (language === 'auto') applyLanguage()
  })
  new ResizeObserver(scheduleLayout).observe(viewport)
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
    else $('detail').focus({preventScroll:true})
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
      if (selected !== id || composeKind !== kind || folded()) {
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
    const peer = id => esc(bots.get(keyOf(id))?.name || id)
    renderInto('collabList',r.items.map(item => `
      <div class="collabRow" data-record="${esc(item.id)}">
        <div class="meta"><span class="key" style="--k:${eventColors[item.type]}">${t(item.type)}</span>
          <time datetime="${new Date(item.at).toISOString()}">${esc(fmt.format(item.at))}</time></div>
        <div><bdi>${peer(item.from)}</bdi> → <bdi>${peer(item.to)}</bdi></div>
        <p>${esc(item.subject || t('noSubject'))}</p>
      </div>`).join(''))
  }

  async function loadRecords() {
    const id = selected
    if (!id) return
    const r = records = {loading:true,error:false,items:[]}
    renderRecords()
    try {
      const items = await pulse.collaborations(id)
      if (!Array.isArray(items)) throw new Error()
      r.items = items.filter(x => x && Object.hasOwn(eventColors,x.type) &&
        keyOf(x.from) && keyOf(x.to) && keyOf(x.from) !== keyOf(x.to) &&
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

  const orgPrefs = {ownerName:'',chartCollapsed:false,chartView:'departments'}
  const reporting = {parents:new Map(),revision:'',editing:false,member:'',parent:null,saving:false,drag:null,notice:''}
  const isReporting = () => orgPrefs.chartView==='reporting'
  const reportName = id => id===null ? orgOwnerName() : data.organization?.titles?.[id] || bots.get(id)?.name || id
  const canEdit = () => !!(reporting.revision && bots.size && !data.error && !preferences.has('chartView'))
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
  function renderReporting() {
    const r = reporting
    if (!isReporting() || folded() || !bots.size) {
      r.editing = false
      r.member = ''
      cancelReportDrag()
    }
    for (const button of all('[data-chart-view]')) {
      button.setAttribute('aria-pressed',String(button.dataset.chartView===orgPrefs.chartView))
      button.disabled = !received || preferences.has('chartView') || r.saving
    }
    $('editReporting').hidden = !isReporting()
    $('editReporting').disabled = (!canEdit() && !r.editing) || r.saving
    $('editReporting').textContent = t(r.editing ? 'finishReporting' : 'editReporting')
    $('editReporting').setAttribute('aria-pressed',String(r.editing))
    $('reportEditor').hidden = !r.editing
    viewport.classList.toggle('editing',r.editing)
    $('graphHelp').textContent = t(!isReporting() ? 'graphHelp' : r.editing ? 'editReportHint' : 'reportHint')
    if (!r.editing) return
    const disabled = !canEdit() || r.saving
    const count = [...bots.keys()].filter(id=>!r.parents.has(id) && !data.organization?.reserved?.includes(id)).length
    const options = [...bots.keys()].map(id => option(id,reportName(id))).join('')
    setOptions('reportMember',option('',t('chooseBot'))+options,r.member)
    setOptions('reportParent',option('',orgOwnerName())+[...bots.keys()].map(id=>
      option(id,reportName(id),!!r.member && createsCycle(r.member,id))).join(''),r.parent ?? '')
    $('reportMember').disabled = disabled
    $('reportParent').disabled = disabled || !r.member
    $('applyReporting').disabled = disabled || !r.member || r.parents.get(r.member)===r.parent
    $('unassignReporting').disabled = disabled || !r.parents.has(r.member)
    $('initializeReporting').textContent = t('initializeReporting',{count,owner:orgOwnerName()})
    $('initializeReporting').hidden = !count
    $('initializeReporting').disabled = disabled
    $('reportStatus').textContent = t(data.error ? 'offline' : r.saving ? 'savingReports' : r.notice || 'editReportHint')
  }
  function chooseReport(id,focus=false) {
    if (!reporting.editing || reporting.saving) return
    reporting.member = id
    reporting.parent = reporting.parents.get(id) ?? null
    reportNotice('')
    renderReporting()
    renderMap()
    if (id && !reporting.drag) revealNode(id)
    if (focus) $('reportParent').focus()
  }
  async function changeReporting(op,id=reporting.member,parent=reporting.parent) {
    const r = reporting
    if (!r.editing || r.saving || !canEdit()) return
    if (op==='move') {
      if (createsCycle(id,parent)) return reportNotice('reportCycle','error')
      if (parent===r.parents.get(id)) return reportNotice('reportUnchanged')
    }
    const input = {op,revision:r.revision}
    if (op!=='initialize') input.id = id
    if (op==='move') input.parent = parent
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
      r.member = op!=='initialize' && bots.has(id) ? id : ''
      r.parent = r.parents.get(r.member) ?? null
      renderOrgControls()
      renderMap()
      if (r.editing && r.member) revealNode(r.member)
      if (r.editing && restore && document.activeElement===document.body) $('reportMember').focus({preventScroll:true})
    }
  }
  for (const button of all('[data-chart-view]')) button.onclick = () => {
    if (button.dataset.chartView!==orgPrefs.chartView) void saveOrg('chartView',button.dataset.chartView)
  }
  $('editReporting').onclick = () => {
    reporting.editing = !reporting.editing
    cancelReportDrag()
    reporting.member = ''
    reportNotice('')
    renderReporting()
    renderMap()
    if (reporting.editing) $('reportMember').focus({preventScroll:true})
  }
  $('reportMember').onchange = e => chooseReport(e.target.value)
  $('reportParent').onchange = e => {
    reporting.parent = e.target.value || null
    reportNotice('')
    renderReporting()
  }
  $('applyReporting').onclick = () => changeReporting('move')
  $('unassignReporting').onclick = () => changeReporting('unassign')
  $('initializeReporting').onclick = () => changeReporting('initialize')
  let peekChart = false
  const folded = () => orgPrefs.chartCollapsed && !peekChart
  const ownerInput = $('ownerInput')

  function renderOrgControls() {
    renderReporting()
    setup.render()
    const closed = folded(), saving = preferences.has('ownerName')
    $('workspace').classList.toggle('folded',closed)
    $('chartToggle').setAttribute('aria-expanded',String(!closed))
    $('chartToggle').textContent = t(closed ? 'expandChart' : 'collapseChart')
    $('chartToggle').disabled = !received || preferences.has('chartCollapsed') || reporting.saving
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
    const next = !folded()
    peekChart = false
    if (next) $('ownerEditor').hidden = true
    void saveOrg('chartCollapsed',next)
  }
  ownerInput.oninput = renderOrgControls
  $('ownerSave').onclick = () => {
    const value = ownerInput.value.trim()
    if (value && value.length <= 40) void saveOrg('ownerName',value)
  }
  $('ownerReset').onclick = () => void saveOrg('ownerName','')
  $('ownerCancel').onclick = () => editOwner(false)

  const commands=pulse.commandUI({$,esc,t,pulse,act,editOwner,context:()=>({data,locale})})
  const setup=pulse.organizationSetup({$,esc,t,pulse,option,setOptions,renderInto,reportName,
    context:()=>({data,bots,teams,parents:reporting.parents})})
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
