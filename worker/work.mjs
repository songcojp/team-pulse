import {clean,local} from './data.mjs'

// An item, its dispatches and the parent Home chat have independent lifetimes.
// Never infer ownership from a matching repository, branch or display title.
export function mergeWork({items,workers,sessions},bindings,agents,prefs,tasks,targets){
  const folders=new Map(bindings.map(b=>['folder:'+b.folder,b.id]))
  const owners=new Map(sessions.map(s=>[s.session_id,folders.get(s.workspace)]))
  const links=new Map(), pins=new Set(prefs.pins)
  for(const item of items){
    for(const ref of item.links?.split(',')||[])links.set(ref,links.has(ref)?null:item)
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
      ['succeeded','stopped','failed'].includes(w.state)
    const state=finished?'done':(['working','blocked','waiting'].includes(agent?.state)
      ?agent.state:w.status==='blocked'?'blocked':w.status==='dispatched'?'working':'waiting')
    const id='dispatch:'+w.id
    const workspace=w.workspace || agent?.worktreeId
    if(workspace)targets.set(id,workspace)
    const same=chats.get(w.session)
    if(same && same.botId===botId)chats.delete(w.session)
    children.push({id,botId,kind:'worker',number:item?.number??null,session:w.session??null,
      // An assignee session may live in another worktree. Only link the owning item's Bot chat.
      parentChatId:item?.chatId||'',
      title:(item?'#'+item.number+' · ':'')+clean(w.title||agent?.title||w.id,180),
      project:clean(agent?.workspace||w.workspace?.split(/[\\/]/).pop()),agent:clean(agent?.agent),
      updatedAt:Math.max(w.updatedAt||0,finished?0:Number(agent?.updatedAt)||0),
      state,failed:finished&&w.status!=='completed'&&w.state!=='succeeded',
      pinned:pins.has(id),canFocus:!!workspace})
  }
  const parents=items.map(i=>{
    const id='item:'+i.uid
    const state=['done','canceled','cancelled'].includes(i.status)?'done':
      ['working','in_progress'].includes(i.status)?'working':
      ['needs_you','blocked'].includes(i.status)?'blocked':'waiting'
    return {id,botId:i.botId,kind:'item',number:i.number,chatId:i.chatId||'',
      title:'#'+i.number+' · '+clean(i.title,180),updatedAt:Number(i.updatedAt)||0,state,
      status:i.status,pinned:pins.has(id),canFocus:false}
  })
  return [...chats.values(),...parents,...children]
}
