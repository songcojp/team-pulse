import {validLanguage} from './languages.mjs'
export const themes=['classic','paper','sage','dusk','dark','light','dark-bright','light-bright']
export const validTheme=value=>themes.includes(value)
export function teamFor(name,roles=[]) {
  return roles.find(role=>role.name===name)?.team || 'other'
}
export const clean = (s,n=128) => typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,n) : ''
export function modelOf(value, agent='') {
  const text=clean(value)
  if(!text) return ''
  const prefix=clean(agent)
  if(prefix && text.startsWith(prefix+'/')) return clean(text.slice(prefix.length+1))
  return text
}
// Even with --environment local, bot list includes paired machines. Their
// rows can carry a server/client address instead of a hostId.
export const local = x => (!x.hostId || x.hostId==='local') && !x.server && !x.client
export function localRoster(roster) {
  if(!Array.isArray(roster?.bots) || roster.truncated) throw Error('Roster unavailable')
  const rows=roster.bots.filter(local)
  const ids=new Set()
  for(const b of rows){
    if(typeof b.id!=='string' || !b.id.trim() || ids.has(b.id) ||
      typeof b.name!=='string' || !b.name.trim()) throw Error('Invalid local roster')
    ids.add(b.id)
  }
  return rows
}
export function botRows(rows, preferences, {teams=[],roles=[]}={}) {
  return rows.filter(b=>local(b) && b.id && b.name).map(b=>{
    const defaultTeam = teamFor(b.name,roles)
    const next = preferences.moves?.[b.id]
    return {id:b.id, name:clean(b.name), specialty:clean(b.specialty,320),
      agent:clean(b.agent), model:clean(b.model || b.launch?.model),
      paused:!!b.paused, defaultTeam, team:teams.some(t=>t.id===next)?next:defaultTeam}
  }).sort((a,b)=>a.name.localeCompare(b.name,'en'))
}
export function mapAgents(agents,bots,preferences,now,workspaces) {
  const byName = new Map(), byWork = new Map()
  for (const b of bots) byName.set(b.name,byName.has(b.name)?null:b)
  for (const ws of workspaces) if (local(ws) && ws.kind==='folder' && /[\\/]\.orca[\\/]bots[\\/][^\\/]+[\\/]?$/i.test(ws.path || '')) {
    const bot=byName.get(ws.name)
    if (bot) byWork.set(ws.id,bot)
  }
  const tasks=[], targets=new Map(), pins=new Set(preferences.pins || [])
  const allowed=new Set(['working','blocked','waiting','done'])
  for(const a of agents) {
    if (!local(a) || !allowed.has(a.state) || !a.orcaSessionId || !a.worktreeId) continue
    const bot=byWork.get(a.worktreeId) || (a.worktreeId.startsWith('folder:') && byName.get(a.workspace))
    if(!bot) continue
    const updatedAt=Number(a.updatedAt)||0
    if(a.state==='done' && now-updatedAt>86400000 && !pins.has(a.orcaSessionId)) continue
    const id=a.orcaSessionId
    const ws=workspaces.find(w=>local(w) && w.id===a.worktreeId)
    if(ws || a.worktreeId.startsWith('folder:')) targets.set(id,a.worktreeId)
    const agent=clean(a.agent)
    tasks.push({id, botId:bot.id, title:clean(a.title)||bot.name, project:clean(ws?.project||a.workspace),
      state:a.state, updatedAt, agent, model:modelOf(a.model||a.launch?.model,agent), pinned:pins.has(id), canFocus:targets.has(id)})
  }
  const rank={blocked:0,waiting:1,working:2,done:3}
  tasks.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||rank[a.state]-rank[b.state]||b.updatedAt-a.updatedAt)
  return {tasks,targets}
}
export function preferencesAfter(op,input,old,board) {
  const pins=new Set(old.pins || [])
  if(op==='pin') {
    if(!board.tasks.some(t=>t.id===input.id)) throw Error('Task not found')
    if(pins.has(input.id)) pins.delete(input.id)
    else pins.add(input.id)
  } else throw Error('Invalid action')
  return {...old,pins:[...pins].slice(-300)}
}

export function settings(input,old) {
  const updated={...old}
  if(!input || typeof input!=='object' || !Object.keys(input).length) throw Error('No settings')
  for(const [key,value] of Object.entries(input)) {
    if(key==='language' && validLanguage(value)) updated.language=value
    else if(['showCompleted','tasksExpanded','chartCollapsed'].includes(key) && typeof value==='boolean') updated[key]=value
    else if(key==='theme' && validTheme(value)) updated.theme=value
    else if(key==='ownerName' && typeof value==='string' && value.length<=40 && !/[\u0000-\u001f\u007f]/.test(value)) updated.ownerName=value.trim()
    else throw Error('Invalid setting')
  }
  return updated
}

export function historyRows(bot,chats,tasks,info=[]) {
  const meta=new Map(info.map(s=>[s.id,s]))
  const live=new Map(tasks.filter(t=>t.botId===bot.id).map(t=>[t.id,t]))
  return chats.filter(c=>typeof c.id==='string').map(c=>{
    const task=live.get(c.id), session=meta.get(c.id)
    const agent=task?.agent || clean(session?.agent || c.agent)
    return {id:c.id,title:task?.title || clean(c.title,150).replace(/^your owner's agent: /i,'') || bot.name,
      state:c.closed?'closed':task?.state || (session?.turn==='settled'?'done':'idle'),
      agent, model:task?.model || modelOf(session?.model || c.model,agent),
      updatedAt:Number(c.lastActivityAt)||task?.updatedAt||0}
  }).sort((a,b)=>b.updatedAt-a.updatedAt)
}
