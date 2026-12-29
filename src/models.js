const aliases = [
  ['Astra','gpt-6.3-astra'],
  ['Sol','gpt-6.2-sol'],
  ['NEO','gemini-pro-orchestrator-neon'],
  ['Carbon','gemini-pro-orchestrator'],
  ['PiCarbon','google-ai-ultra/gemini-4-carbon','gemini-4-carbon'],
  ['PiNeon','google-ai-ultra/gemini-4-neon','gemini-4-neon'],
  ['Sonnet','claude-sonnet-5-5'],
  ['Opus','claude-opus-5-5']
]
const models = new Map(aliases.flatMap(([name,...ids],rank)=>ids.map(id=>[id,{name,rank}])))
const runtimeAgents = new Set(['codex','pi','antigravity'])
const clean = value => typeof value==='string' ? value.trim() : ''

export function resolveModel(task,noModel) {
  let agent = clean(task.agent), raw = clean(task.model)
  const slash = agent.indexOf('/')
  if (!raw && slash>0 && runtimeAgents.has(agent.slice(0,slash)) && agent.slice(slash+1).trim()) {
    raw = agent.slice(slash+1).trim()
    agent = agent.slice(0,slash)
  }
  if (!raw || raw==='noModel') return {agent,raw:'',name:noModel,rank:aliases.length+1}
  const known = models.get(raw)
  return {agent,raw,...(known || {name:raw,rank:aliases.length})}
}

export function distinctTasks(tasks) {
  const seen = new Set()
  return tasks.filter(task=>{
    const id = String(task?.id ?? '')
    if (!id || seen.has(id)) return false
    seen.add(id)
    return true
  })
}

// Input is the same deduplicated, filtered list passed to taskMarkup.
export function usage(tasks,noModel) {
  const buckets = new Map()
  for (const task of tasks) {
    const {agent,name,rank,raw} = resolveModel(task,noModel)
    const key = JSON.stringify([rank,name,agent])
    if (!buckets.has(key)) buckets.set(key,{agent,name,rank,ids:new Set(),count:0})
    const bucket = buckets.get(key)
    bucket.count++
    if (raw) bucket.ids.add(raw)
  }
  return [...buckets.values()].sort((a,b)=>
    a.rank-b.rank ||
    a.name.localeCompare(b.name,'en') ||
    (a.agent==='')-(b.agent==='') ||
    a.agent.localeCompare(b.agent,'en'))
}

export function zoomKey(board) {
  const workspace = board.workspaceId ?? board.workspace?.id ?? ''
  const profile = board.profileId ?? board.profile?.id ?? board.organization?.profileId ?? board.profile ?? ''
  return 'team-pulse:zoom:'+JSON.stringify([workspace,profile])
}

export function loadZoom(key,host=globalThis) {
  try {
    const value = JSON.parse(host.localStorage.getItem(key))
    if (value?.locked===true && Number.isFinite(value.scale) && value.scale>=.02 && value.scale<=2.5)
      return value.scale
  } catch { /* An opaque plugin origin or corrupt preferences starts unlocked. */ }
  return null
}

export function saveZoom(key,locked,scale,host=globalThis) {
  try {
    if (locked) host.localStorage.setItem(key,JSON.stringify({locked:true,scale}))
    else host.localStorage.removeItem(key)
  } catch { /* The live chart still owns its lock for this session. */ }
}
