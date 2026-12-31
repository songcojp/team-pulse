import {clean,local,modelOf} from './data.mjs'
import {buildSanitizedLinks,normalizeTerminalState,normalizeWorkerOutcome} from './runtime-states.mjs'

const ALLOWED_LIVENESS=new Set(['live','exited','unverifiable'])

// An item, its dispatches and the parent Home chat have independent lifetimes.
// Never infer ownership from a matching repository, branch or display title.
export function mergeWork({items,workers,sessions,itemLinks=[],prStatus={}},bindings,agents,prefs,tasks,targets,runtime={}){
  const folders=new Map(bindings.map(b=>['folder:'+b.folder,b.id]))
  const owners=new Map(sessions.map(s=>[s.session_id,folders.get(s.workspace)]))
  const sessionById=new Map(sessions.map(s=>[s.session_id,s]))
  const links=new Map(), pins=new Set(prefs.pins)
  const rawLinksByItem=new Map()
  for(const row of itemLinks){
    if(!row || !row.itemUid)continue
    if(!rawLinksByItem.has(row.itemUid))rawLinksByItem.set(row.itemUid,[])
    rawLinksByItem.get(row.itemUid).push(row)
  }
  for(const item of items){
    const refs=item.links
      ? item.links.split(',')
      : (rawLinksByItem.get(item.uid)||[]).filter(r=>r.kind==='dispatch').map(r=>r.ref)
    for(const ref of refs)if(ref)links.set(ref,links.has(ref)?null:item)
    if(!rawLinksByItem.has(item.uid) && item.links){
      rawLinksByItem.set(item.uid,item.links.split(',').filter(Boolean).map(ref=>({itemUid:item.uid,kind:'dispatch',ref})))
    }
  }
  const sanitizedByItem=new Map()
  for(const item of items){
    const rawList=rawLinksByItem.get(item.uid)
    sanitizedByItem.set(item.uid,rawList?.length?buildSanitizedLinks(rawList,prStatus,12):[])
  }
  const workerLookup=runtime?.workerLookup||null
  const worktreeById=runtime?.worktreeById||null
  const resolveWorktreeMeta=workspaceId=>{
    if(!workspaceId || !worktreeById)return null
    const wt=worktreeById.get(workspaceId)
    if(!wt)return null
    return {
      repo:wt.repo||'',
      branch:wt.branch||'',
      liveTerminalCount:Number.isFinite(wt.liveTerminalCount)?wt.liveTerminalCount:0,
      isMainWorktree:Boolean(wt.isMainWorktree)
    }
  }
  const byId=new Map(workers.map(w=>[w.id,w]))
  const live=new Map(agents.filter(local).map(a=>[a.orcaSessionId,a]))
  const chats=new Map(tasks.map(t=>[t.id,t]))
  const children=[]
  for(const w of workers){
    let origin=w
    const seen=new Set()
    while(origin.parent && !links.has(origin.id) && byId.has(origin.parent) && !seen.has(origin.id)){
      seen.add(origin.id)
      origin=byId.get(origin.parent)
    }
    const item=links.get(origin.id)
    if(item===null)continue
    const botId=item?.botId || owners.get(origin.creator)
    if(!botId)continue
    const agent=w.session && live.get(w.session)
    const finished=['completed','failed','cancelled','canceled'].includes(w.status) ||
      ['succeeded','stopped','failed','abandoned'].includes(w.state)
    const state=finished?'done':(['working','blocked','waiting'].includes(agent?.state)
      ?agent.state:w.status==='blocked'?'blocked':w.status==='dispatched'?'working':'waiting')
    const id='dispatch:'+w.id
    const workspace=w.workspace || agent?.worktreeId
    if(workspace)targets.set(id,workspace)
    const sessionMeta=w.session?sessionById.get(w.session):null
    const same=chats.get(w.session)
    const resolvedAgent=clean(agent?.agent||w.agent||sessionMeta?.agent||same?.agent)
    const resolvedModel=modelOf(w.model||sessionMeta?.model||same?.model||agent?.model||agent?.launch?.model||w.requestedModel,resolvedAgent)
    if(same && same.botId===botId)chats.delete(w.session)
    const liveW=workerLookup?.get(w.id)||null
    const rawDispatchState=clean(liveW?.state||w.state)||null
    const outcome=normalizeWorkerOutcome(liveW?.outcome,liveW?.state||w.state,w.status)
    const liveness=(liveW?.liveness && ALLOWED_LIVENESS.has(liveW.liveness))
      ? liveW.liveness
      : (agent && agent.state!=='done' ? 'live' : finished ? 'exited' : 'unverifiable')
    const terminalState=normalizeTerminalState(liveW?.terminalState) ?? (w.dbReleaseState==='released'?'released':null)
    children.push({id,botId,kind:'worker',number:item?.number??null,session:w.session??null,
      // An assignee session may live in another worktree. Only link the owning item's Bot chat.
      parentChatId:item?.chatId||'',
      title:(item?'#'+item.number+' · ':'')+clean(w.title||agent?.title||w.id,180),
      project:clean(agent?.workspace||w.workspace?.split(/[\\/]/).pop()),agent:resolvedAgent,model:resolvedModel,
      updatedAt:Math.max(w.updatedAt||0,finished?0:Number(agent?.updatedAt)||0),
      state,failed:finished&&w.status!=='completed'&&w.state!=='succeeded',
      pinned:pins.has(id),canFocus:!!workspace,
      dispatchId:w.id,
      taskId:liveW?.taskId||w.taskId||null,
      rawDispatchState,
      outcome,
      liveness,
      terminalState,
      links:item?(sanitizedByItem.get(item.uid)||[]):[],
      worktreeMeta:resolveWorktreeMeta(workspace)})
  }
  const parents=items.map(i=>{
    const id='item:'+i.uid
    const sessionMeta=i.chatId?sessionById.get(i.chatId):null
    const liveChat=i.chatId?(chats.get(i.chatId)||live.get(i.chatId)):null
    const resolvedAgent=clean(sessionMeta?.agent||liveChat?.agent||i.agent)
    const resolvedModel=modelOf(sessionMeta?.model||liveChat?.model||liveChat?.launch?.model||i.model,resolvedAgent)
    const state=['done','canceled','cancelled'].includes(i.status)?'done':
      ['working','in_progress'].includes(i.status)?'working':
      ['needs_you','blocked'].includes(i.status)?'blocked':'waiting'
    return {id,botId:i.botId,kind:'item',number:i.number,chatId:i.chatId||'',
      title:'#'+i.number+' · '+clean(i.title,180),updatedAt:Number(i.updatedAt)||0,state,
      status:i.status,agent:resolvedAgent,model:resolvedModel,pinned:pins.has(id),canFocus:false,
      links:sanitizedByItem.get(i.uid)||[],
      worktreeMeta:resolveWorktreeMeta(i.chatId?targets.get(i.chatId):null)}
  })
  const remainingChats=[...chats.values()].map(t=>({...t,worktreeMeta:resolveWorktreeMeta(targets.get(t.id))}))
  return [...remainingChats,...parents,...children]
}
