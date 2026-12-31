import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { promisify } from 'node:util'
import {packageDir,runtimePaths} from './paths.mjs'
import {portableStore} from './portable.mjs'
import {organizationModel,readOrganizationPrefs,storeOrganizationPrefs,reportingTree} from './organization.mjs'
import {editOrganization} from './organization-text.mjs'
import {changeOrganizationDraft,organizationTeams,publicOrganizationDraft} from './organization-draft.mjs'
import { botRows,mapAgents,preferencesAfter,local,localRoster,settings,validTheme,historyRows,clean,modelOf } from './data.mjs'

import {fileURLToPath} from 'node:url'
import {localMetadata} from './local.mjs'
import {mergeWork} from './work.mjs'
import {commandCenter} from './command.mjs'
import {sendToBot,openChat} from './delivery.mjs'
import {presets,bind} from './routes.mjs'
import {createRuntimeCollector} from './runtime-states.mjs'

const exec=promisify(execFile)
function executable() {
  // The Linux package uses orca-ide; orca is also the GNOME screen reader.
  const name={win32:'orca.exe',linux:'orca-ide'}[process.platform] ?? 'orca'
  const options=[
    process.env.ORCA_CLI_COMMAND,
    join(dirname(process.execPath),'resources','bin',name),
    process.platform==='linux' && join(dirname(process.execPath),'resources','bin','orca'),
    join(dirname(process.execPath),'../Resources/bin',name),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA,'Programs','Orca','resources','bin',name),
    '/Applications/Orca.app/Contents/Resources/bin/orca'
  ]
  return options.find(p=>p && existsSync(p)) || name
}

// No shell or arbitrary commands from the frame. Discard CLI message fields at the boundary.
export async function readOrca(...args) {
  const options=typeof args.at(-1)==='object'?args.pop():{}
  const child=exec(executable(),[...args,'--environment','local','--json'],{
    encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:12*1024*1024
  })
  if(options.stdin){
    child.child.stdin.on('error',()=>{})
    child.child.stdin.end(options.stdin,'utf8')
  }
  let stdout
  try {({stdout}=await child)}
  catch(error){
    let code
    try {code=JSON.parse(error.stdout).error?.code}catch{}
    throw Object.assign(Error('Orca CLI failed'),{code})
  }
  const r=JSON.parse(stdout)
  if(!r.ok) throw Error('Orca CLI failed')
  return r.result
}
const KEY='board.v1'
export default function activate(orca, read=readOrca, metadata, profile, paths=runtimePaths(), telemetry) {
  metadata??=localMetadata(paths.data)
  const cli=read
  const openBoard=()=>cli('plugin','open',paths.key,'--editor',fileURLToPath(new URL('../Team.teampulse',import.meta.url)))
  // Opening an editor does not register its directory as an Orca workspace.
  // Reuse a dedicated empty folder across package updates on this host.
  const sender=join(paths.data,'team-pulse','Team Pulse Dispatch')
  let registration
  read=async(...args)=>{
    const creating=args[0]==='terminal' && args[1]==='create' &&
      args[2]==='--worktree' && args[3]==='path:'+packageDir
    if(creating && existsSync(sender))args[3]='path:'+sender
    try{return await cli(...args)}
    catch(error){
      if(!creating || error?.code!=='selector_not_found')throw error
      mkdirSync(sender,{recursive:true,mode:0o700})
      registration??=cli('repo','add','--path',sender,'--kind','folder').finally(()=>{registration=null})
      await registration
      args[3]='path:'+sender
      return cli(...args)
    }
  }
  const portable=profile?null:portableStore(orca.storage,paths)
  const storage=portable||orca.storage
  if(portable){
    profile=portable.profile
    void portable.start().catch(()=>console.warn('Team Pulse could not load saved data. Check the backup and restore status.'))
  }
  let matches=[],activeBotIds=[],cachedRoster,rosterAttempted=false
  function activity() {
    let events=[],eventsAvailable=false,activeCollaborations
    try {
      events=metadata.events(matches)
      eventsAvailable=true
    } catch { /* The activity history is optional. */ }
    try {activeCollaborations=metadata.activeCollaborations?.(activeBotIds)}
    catch { /* An unavailable lifecycle source is distinct from an empty set. */ }
    // The request query is complete for the local roster even when task
    // metadata in the same board snapshot is partial.
    return {events,eventsAvailable,trackingAvailable:Array.isArray(activeCollaborations),
      ...(activeCollaborations && {activeCollaborations})}
  }
  const BOARD_CHANGED_COALESCE_MS=250
  let lastBoardPost=0,boardPostTimer=null,boardPostPending=false
  function postBoardChanged(immediate=false) {
    if(immediate){
      if(boardPostTimer){clearTimeout(boardPostTimer);boardPostTimer=null}
      boardPostPending=false
      lastBoardPost=Date.now()
      orca.panels.post('board.changed',{})
      return
    }
    const now=Date.now()
    const elapsed=now-lastBoardPost
    if(!boardPostTimer && elapsed>=BOARD_CHANGED_COALESCE_MS){
      lastBoardPost=now
      boardPostPending=false
      orca.panels.post('board.changed',{})
      return
    }
    boardPostPending=true
    if(boardPostTimer)return
    boardPostTimer=setTimeout(()=>{
      boardPostTimer=null
      if(!boardPostPending)return
      boardPostPending=false
      lastBoardPost=Date.now()
      orca.panels.post('board.changed',{})
    },Math.max(1,BOARD_CHANGED_COALESCE_MS-elapsed))
    boardPostTimer.unref?.()
  }
  const cache=new Map()
  let last, targets=new Map(), tail=Promise.resolve()
  const center=commandCenter({storage,panels:{...orca.panels,post:(name,payload)=>name==='board.changed'?postBoardChanged(true):orca.panels.post(name,payload)}},metadata,read,()=>last)
  const runtime=telemetry??createRuntimeCollector({
    cliDisabled:read!==readOrca,
    onBackgroundUpdate:()=>postBoardChanged(false)
  })
  function serial(fn) {
    const next=tail.then(fn)
    tail=next.catch(()=>{})
    return next
  }
  const call=(name,params)=>orca.host.call(name,params)
  function organizationState(roster,config,prefs) {
    const rows=localRoster(roster)
    prefs=readOrganizationPrefs(prefs)
    const teams=organizationTeams(config,prefs)
    const bots=botRows(rows,prefs,{teams,roles:config.roles})
    return {prefs,teams,bots,rows,roles:config.roles,units:config.units,planning:config.planning,schemaRevision:config.schemaRevision,
      tree:reportingTree(bots,config.roles,prefs.reporting,config.units,prefs.autoOwner)}
  }
  async function currentOrganization(withSchema=false) {
    const [roster,prefs,schemaProfile]=await Promise.all([read('bot','list'),storage.get(KEY),
      withSchema?portable?.organizationProfile():null])
    const config=schemaProfile?{...schemaProfile.config,schemaRevision:schemaProfile.revision}:profile()
    return {...organizationState(roster,config,prefs||{}),schemaProfile}
  }
  async function saveOrganization(prefs) {
    await storage.set(KEY,storeOrganizationPrefs(prefs))
    postBoardChanged(true)
  }
  async function source(reuseRoster=false) {
    // Task and workspace updates use the last validated local roster. A failed
    // initial load waits for an explicit retry instead of polling the Bot list.
    // An already-open panel may outlive the worker and ask to reuse its roster
    // on the first read after restart. Bootstrap exactly once in that case.
    if(!rosterAttempted)reuseRoster=false
    rosterAttempted=true
    if(reuseRoster && !cachedRoster) throw Error('Refresh roster')
    const [roster,sessions,spaces] = await Promise.all([
      reuseRoster ? cachedRoster : read('bot','list'),read('agent','list'),
      call('workspace.list',{}).catch(()=>null)
    ])
    if(!Array.isArray(sessions.agents)) throw Error('Missing sessions')
    const config=portable?await portable.refresh():profile()
    const prefs={...config.defaults,...await storage.get(KEY)}
    const organization=organizationState(roster,config,prefs)
    const {bots}=organization
    if(reuseRoster) matches=cachedRoster.matches
    else {
      try {matches=metadata.bindings(bots)} catch {matches=[]}
    }
    for(const b of bots) {
      const match=matches.find(r=>r.id===b.id)
      if(match) b.model=match.model || ''
      b.presets=match && bots.filter(row=>row.name===b.name).length===1 ? presets(b,config,matches) : []
    }
    const language=prefs.language || 'auto'
    const ws=spaces?.workspaces || []
    const at=Date.now()
    const {tasks,targets:next}=mapAgents(sessions.agents,bots,prefs,at,ws)
    if(tasks.length && metadata.sessionModels){
      try {
        const bySession=new Map(metadata.sessionModels(tasks.map(t=>t.id)).map(s=>[s.id,s]))
        for(const t of tasks){
          const info=bySession.get(t.id)
          if(!info)continue
          if(!t.agent && info.agent)t.agent=clean(info.agent)
          if(!t.model && info.model)t.model=modelOf(info.model,t.agent)
        }
      } catch { /* Optional SQLite session model lookup; workload handles DB availability. */ }
    }
    const flags={partial:!!(portable?.partial || matches.length!==bots.length || sessions.truncated || spaces?.truncated)}
    // Prefer an actual dispatched task title. Never attribute a different session's task.
    const activeSpaces=new Set(tasks.filter(t=>t.state!=='done').map(t=>next.get(t.id)).filter(Boolean))
    await Promise.all([...activeSpaces].map(async workspaceId=>{
      if(!orca.host.has?.('agents.list')) return
      try {
        const live=await call('agents.list',{workspaceId})
        for (const a of live.agents) {
          const task=tasks.find(t=>next.get(t.id)===workspaceId && a.sessionId===t.id)
          if(task && typeof a.task?.title==='string' && a.task.title.trim()) task.title=a.task.title.slice(0,150)
        }
      } catch { /* A workspace may have closed. Session metadata still identifies the activity. */ }
    }))
    // Fall back to a chat title if the runtime only returned the bot's name.
    const groups=bots.filter(b=>tasks.some(t=>t.botId===b.id && t.title===b.name))
    const started=Date.now()
    const pending=[...groups]
    async function titles() {
      while(pending.length) {
        if(Date.now()-started>10000) {flags.partial=true;break}
        const bot=pending.shift()
        const current=tasks.filter(t=>t.botId===bot.id)
        const meta=organization.rows.find(x=>x.id===bot.id)
        if(meta.chats?.home && meta.chats.count===1 && current.length===1) {
          cache.set(current[0].id,{time:at,title:'',home:true})
          continue
        }
        if(current.every(t=>at-(cache.get(t.id)?.time || 0)<(t.state==='done'?600000:60000))) continue
        try {
          const r=await read('bot','chats','--bot',bot.name)
          if(r.bot!==bot.name) continue
          for(const c of r.chats) if(current.some(t=>t.id===c.id) && typeof c.title==='string') {
            cache.set(c.id,{time:at,home:c.home,title:c.title.replace(/^your owner's agent: /i,'').slice(0,150)})
          }
        } catch {flags.partial=true}
      }
    }
    await Promise.all(Array.from({length:Math.min(4,pending.length)},titles))
    for(const id of cache.keys()) if(!tasks.some(t=>t.id===id)) cache.delete(id)
    for(const t of tasks) {
      const entry=cache.get(t.id)
      if(t.title===bots.find(b=>b.id===t.botId)?.name) {
        if(entry?.home || !entry?.title) t.fallback=entry?.home?'home':'chat'
        t.title=entry?.title || t.title
      }
      const id=next.get(t.id)
      if(id && ws.length && !ws.some(w=>w.id===id && local(w))) {
        const matches=ws.filter(w=>local(w) && w.kind==='folder' && w.name===t.project)
        if(matches.length===1) next.set(t.id,matches[0].id)
        else {next.delete(t.id);t.canFocus=false}
      }
    }
    let runtimeSnap=null
    try {runtimeSnap=await runtime.collect({bots,agents:sessions.agents,workspaces:ws,now:at})}
    catch { /* Runtime telemetry is strictly additive and fail-open. */ }
    let work=tasks,missions=last?.missions||[],merged=false
    if(bots.length && metadata.workload){
      try {
        work=mergeWork(metadata.workload(bots,at),matches,sessions.agents,prefs,tasks,next,{
          workerLookup:runtimeSnap?.workerLookup||null,
          worktreeById:runtimeSnap?.worktreeById||null
        })
        merged=true
      } catch {flags.partial=true}
    }
    if(!merged){
      const byId=runtimeSnap?.worktreeById||null
      work=tasks.map(t=>{
        const wt=byId?.get(next.get(t.id))
        return {...t,worktreeMeta:wt?{repo:wt.repo||'',branch:wt.branch||'',
          liveTerminalCount:Number.isFinite(wt.liveTerminalCount)?wt.liveTerminalCount:0,
          isMainWorktree:Boolean(wt.isMainWorktree)}:null}
      })
    }
    try {missions=await center.snapshot(work)}
    catch {flags.partial=true}
    targets=next
    if(!reuseRoster) cachedRoster={bots,matches}
    activeBotIds=bots.map(b=>b.id)
    last={at,planning:config.planning,profile:config.state,bots:bots.map(({team,...bot})=>bot),tasks:work,missions,error:null,...flags,language,
      theme:validTheme(prefs.theme)?prefs.theme:'classic',
      ownerName:prefs.ownerName||'',chartCollapsed:prefs.chartCollapsed??false,
      organization:organizationModel(organization),organizationDraft:publicOrganizationDraft(prefs.organizationDraft,organization),
      showCompleted:prefs.showCompleted??true,tasksExpanded:prefs.tasksExpanded===true,...activity(),
      hosts:runtimeSnap?.hosts||[],worktrees:runtimeSnap?.worktrees||[],quotas:runtimeSnap?.quotas||null}
    return last
  }
  async function snapshot(reuseRoster){
    try { return await source(reuseRoster) }
    catch {
      targets.clear()
      matches=[]
      return {...(last || {at:0,bots:[],tasks:[]}),partial:true,
        error:'unavailable',events:[],eventsAvailable:false,activeCollaborations:[],
        hosts:last?.hosts||[],worktrees:last?.worktrees||[],quotas:last?.quotas||null,
        tasks:(last?.tasks || []).map(t=>({...t,canFocus:false}))}
    }
  }
  orca.panels.handle('board.read',input=>serial(()=>snapshot(input?.reuseRoster===true)))
  orca.panels.handle('board.events',activity)
  orca.panels.handle('board.organization',input=>serial(async()=>{
    await saveOrganization(editOrganization(input,await currentOrganization()))
    return true
  }))
  orca.panels.handle('board.organizationDraft',(input,context)=>serial(async()=>{
    try {
      const board=await currentOrganization(true)
      const save=async(prefs,organization)=>{
        if(!organization)return saveOrganization(prefs)
        await portable.saveOrganizationProfile(board.schemaRevision,storeOrganizationPrefs(prefs),organization)
        postBoardChanged(true)
      }
      return await changeOrganizationDraft(input,board,metadata,read,save,context?.signal)
    }
    catch {throw Error('Organization draft update unavailable')}
  }))
  orca.panels.handle('board.open',async()=>{
    await openBoard()
    return true
  })
  orca.panels.handle('board.chat',async input=>{
    try{return await openChat(input,last,read)}
    catch{throw Error('Unable to open chat')}
  })
  orca.panels.handle('board.mission',input=>center.change(input))
  orca.panels.handle('board.history',async input=>{
    const bot=last?.bots.find(b=>b.id===input?.id)
    if(!bot || last.bots.filter(b=>b.name===bot.name).length!==1) throw Error('Unknown bot')
    const data=await read('bot','chats','--bot',bot.name,'--all')
    if(data.bot!==bot.name || !Array.isArray(data.chats)) throw Error('History unavailable')
    let info=[]
    const match=matches.find(r=>r.id===bot.id)
    if(match?.folder && metadata.sessionInfo) {
      try {info=metadata.sessionInfo(match.folder,data.chats.map(c=>c.id))}
      catch { /* CLI chat list remains usable without archived provider metadata. */ }
    }
    return historyRows(bot,data.chats,last.tasks,info)
  })
  orca.panels.handle('board.collaborations',input=>{
    if(!last?.bots.some(b=>b.id===input?.id)) throw Error('Bot unavailable')
    return metadata.collaborations(matches,input.id)
  })
  const pending=new Set()
  orca.panels.handle('board.send',async (input,context)=>{
    const id=input?.id
    if(!id || pending.has(id)) throw Error('Send in progress')
    pending.add(id)
    try {
      const result=await sendToBot(input,last,read,context?.signal)
      postBoardChanged(true)
      return result
    } catch {
      // Never forward a child_process exception containing user text.
      throw Error('Delivery unconfirmed')
    } finally {pending.delete(id)}
  })
  orca.panels.handle('board.bind',input=>serial(async()=>{
    if(!matches.length) throw Error('Profile unavailable')
    try {return await bind(input,last,read,metadata,profile)}
    finally {postBoardChanged(true)}
  }))
  for (const op of ['pin','settings']) orca.panels.handle('board.'+op,input=>serial(async()=>{
    if(!last) await source()
    const old=await storage.get(KEY)||{}
    const prefs=op==='settings'?settings(input,old):preferencesAfter(op,input,old,last)
    await storage.set(KEY,prefs)
    postBoardChanged(true)
    return true
  }))
  orca.panels.handle('board.focus',input=>serial(async()=>{
    const workspaceId=targets.get(input?.id)
    if(!workspaceId) throw Error('Task is unavailable')
    return call('workspace.open',{workspaceId})
  }))
  for(const name of ['agent.status.changed','workspace.changed']) {
    orca.events.on(name,()=>postBoardChanged(false))
  }
}
