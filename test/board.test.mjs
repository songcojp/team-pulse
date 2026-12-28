import {readFiles,validate} from '../worker/profile.mjs'
const demo=validate(readFiles('examples/demo'))
import { test } from 'node:test'
import assert from 'node:assert/strict'
import activate from '../worker/index.mjs'
import { reportLayout } from '../src/reporting.js'
import { teamFor,botRows,mapAgents,preferencesAfter } from '../worker/data.mjs'

const bots=[{id:'A', name:'20 Journey Design', agent:'codex', specialty:'UX',chats:{count:2,home:true}},
  {id:'B',name:'03 Growth Desk',agent:'antigravity',paused:true}]
const agents=[{orcaSessionId:'s1',worktreeId:'folder:xyz',workspace:bots[0].name,agent:'codex',
  title:bots[0].name,state:'working',updatedAt:Date.now(),lastAssistantMessage:'NEVER_EXPOSE'}]
const hostSpaces=[{id:'folder:xyz',kind:'folder',name:bots[0].name,path:'/x/.orca/bots/20-ux-designer'}]
function setup(nativeAgents,profile=demo,initial) {
  const handlers={},events={},opens=[],posts=[]
  let store=initial, broken=false
  const host={
    panels:{handle:(name,fn)=>handlers[name]=fn,post:name=>posts.push(name)},
    storage:{get:async()=>store,set:async(k,v)=>{store=v}},
    events:{on:(name,fn)=>events[name]=fn},
    host:{has:name=>name==='agents.list'&&!!nativeAgents,call:async(name,data)=>{
      if(name==='agents.list') return {agents:nativeAgents}
      if(name==='workspace.list') return {workspaces:hostSpaces}
      if(name==='workspace.open') {opens.push(data.workspaceId);return {opened:true}}
      throw Error(name)
    }}
  }
  async function read(cmd,op){
    if(broken)throw Error('NEVER_EXPOSE')
    if(cmd==='agent') return {agents}
    if(op==='chats')return {bot:bots[0].name,chats:[{id:'s1',title:"your owner's agent: session label",lastAsked:'NEVER_EXPOSE'}]}
    return {bots}
  }
  activate(host,read,undefined,()=>profile)
  return {stored:()=>store,run:(key,value)=>handlers['board.'+key](value), events, opens, posts,
    reset:()=>activate(host,read,undefined,()=>profile),fail:()=>{broken=true}}
}
test('group totals include every reporting level and exclude visual nodes',()=>{
  const parents = new Map([
    ['manager',null], ['leadA','manager'], ['member','leadA'],
    ['leadB','manager'], ['mentor','leadB'], ['trainee','mentor']
  ])
  const units = [
    {id:'delivery',parent:'manager',members:[]},
    {id:'a',parent:'delivery',members:['leadA']},
    {id:'b',parent:'delivery',members:['leadB']},
    {id:'feed',kind:'source',parent:'leadB',members:[]}
  ]
  const {positions} = reportLayout([...parents.keys()],parents,4,units)
  assert.equal(positions.get('a').count,2)
  assert.equal(positions.get('b').count,3)
  assert.equal(positions.get('delivery').count,5)
  assert.equal(positions.get('mentor').count,1)
})

test('exact roster assignment only, no prefix inference',()=>{
  for(const role of demo.roles)assert.equal(teamFor(role.name,demo.roles),role.team)
  assert.equal(teamFor('20 Example',demo.roles),'other')
  assert.equal(teamFor(bots[0].name),'other')
})
test('only local bot folders match, ambiguous names and unrelated work are excluded',()=>{
  const rows=botRows(bots,{})
  const map=items=>mapAgents(items,rows,{},Date.now(),[]).tasks
  assert.equal(map([...agents,{...agents[0],hostId:'ssh:x'},{...agents[0],worktreeId:'repo:x'}]).length,1)
  assert.equal(mapAgents(agents,[...rows,rows.find(b=>b.id==='A')],{},Date.now(),[]).tasks.length,0)
  assert.equal(rows[0].paused,true)
})
test('pinned older work stays visible and live work never ages out',()=>{
  const stale={...agents[0],updatedAt:1,state:'done'}
  const list=[stale,{...agents[0],orcaSessionId:'s2',updatedAt:1,state:'blocked'}]
  assert.equal(mapAgents(list,botRows(bots,{}),{},Date.now(),[]).tasks.length,1)
  assert.equal(mapAgents(list,botRows(bots,{}),{pins:['s1']},Date.now(),[]).tasks[0].id,'s1')
})
test('local overrides survive worker recreation, reset and do not mutate input',async()=>{
  const s=setup()
  const {revision}=(await s.run('read')).organization
  await Promise.all([s.run('pin',{id:'s1'}),s.run('organization',{revision,op:'move',id:'A',team:'ops'})])
  s.reset()
  const result=await s.run('read')
  assert.equal(result.tasks[0].pinned,true)
  assert.equal(result.organization.members.A.team,'ops')
  assert.equal(bots[0].team,undefined)
  await s.run('organization',{op:'move',revision:result.organization.revision,id:'A',team:''})
  await s.run('pin',{id:'s1'})
  const after=await s.run('read')
  assert.equal(after.organization.members.A.team,'design')
  assert.equal(after.tasks[0].pinned,false)
})
test('theme applies across restarts without overwriting other settings or a linked profile',async()=>{
  const s=setup()
  assert.equal((await s.run('read')).theme,'classic')
  const data=readFiles('examples/demo')
  data.preferences.theme='paper'
  const profile=validate(data)
  const linked=setup(undefined,profile)
  assert.equal((await linked.run('read')).theme,'paper')
  await linked.run('settings',{tasksExpanded:true,language:'ja'})
  for(const theme of ['sage','dusk','dark','light','dark-bright','light-bright','classic','paper']){
    assert.equal(validate({...data,preferences:{...data.preferences,theme}}).defaults.theme,theme)
    await linked.run('settings',{theme})
    linked.reset()
    const board=await linked.run('read')
    assert.equal(board.theme,theme)
    assert.equal(board.tasksExpanded,true)
    assert.ok(!Object.hasOwn(board,'chartView'))
    assert.equal(board.language,'ja')
    assert.equal(profile.defaults.theme,'paper')
  }
  for(const theme of ['bright','constructor',null,{},['paper'],true]){
    await assert.rejects(linked.run('settings',{language:'en',theme}))
  }
  const after=await linked.run('read')
  assert.equal(after.language,'ja')
  assert.equal(after.theme,'paper')
  data.preferences.theme='unknown'
  assert.throws(()=>validate(data))
})
test('task display defaults to collapsed and persists independently of chart and filters',async()=>{
  const s=setup()
  assert.equal((await s.run('read')).tasksExpanded,false)
  await s.run('settings',{tasksExpanded:true,chartCollapsed:false,showCompleted:false})
  await s.run('pin',{id:'s1'})
  s.reset()
  for(const tasksExpanded of ['true',null,1])await assert.rejects(s.run('settings',{tasksExpanded}))
  const board=await s.run('read')
  assert.equal(board.tasksExpanded,true)
  assert.equal(board.showCompleted,false)
  assert.equal(board.chartCollapsed,false)
  assert.equal(board.tasks[0].pinned,true)
  const defaults=setup(undefined,{...demo,defaults:{tasksExpanded:true}})
  assert.equal((await defaults.run('read')).tasksExpanded,true)
  await defaults.run('settings',{tasksExpanded:false})
  defaults.reset()
  assert.equal((await defaults.run('read')).tasksExpanded,false)
})
test('reporting edits are serialized, reject stale revisions and cycles, and survive worker recreation',async()=>{
  // This test starts from an unassigned roster, without configured managers.
  const s=setup(undefined,{...demo,roles:demo.roles.map(({reportsTo,...role})=>role)})
  let {organization}=await s.run('read')
  assert.deepEqual(organization.members,{A:{team:'design'},B:{team:'ops'}})
  await s.run('organization',{op:'initialize',revision:organization.revision})
  ;({organization}=await s.run('read'))
  assert.deepEqual(organization.members,{A:{team:'design',parent:null},B:{team:'ops',parent:null}})
  const outcomes=await Promise.allSettled([
    s.run('organization',{op:'move',revision:organization.revision,id:'A',parent:'B'}),
    s.run('organization',{op:'move',revision:organization.revision,id:'B',parent:'A'})
  ])
  assert.deepEqual(outcomes.map(x=>x.status),['fulfilled','rejected'])
  s.reset()
  ;({organization}=await s.run('read'))
  assert.deepEqual(organization.members,{A:{team:'design',parent:'B'},B:{team:'ops',parent:null}})
  for(const [id,parent] of [['B','A'],['A','A'],['A','missing'],['missing',null]]) {
    await assert.rejects(s.run('organization',{op:'move',revision:organization.revision,id,parent}))
  }
  await s.run('organization',{op:'unassign',revision:organization.revision,id:'B'})
  await assert.rejects(s.run('settings',{chartView:'reporting'}))
  const board=await s.run('read')
  assert.deepEqual(board.organization.members,{A:{team:'design',parent:'B'},B:{team:'ops'}})
  assert.ok(!Object.hasOwn(board,'chartView'))
  assert.equal(board.organization.members.A.team,'design')
  await assert.rejects(s.run('settings',{chartView:'invalid'}))
})
test('only known tasks can open a workspace and stale snapshots are marked',async()=>{
  const s=setup()
  const snapshot=await s.run('read')
  assert.equal(snapshot.tasks[0].title,'session label')
  assert.ok(!JSON.stringify(snapshot).includes('NEVER_EXPOSE'))
  await assert.rejects(s.run('focus',{id:'bogus'}))
  await s.run('focus',{id:'s1',workspaceId:'not-allowed'})
  assert.deepEqual(s.opens,['folder:xyz'])
  s.fail()
  const stale=await s.run('read')
  assert.ok(stale.error && stale.partial)
  assert.equal(stale.tasks[0].canFocus,false)
  await assert.rejects(s.run('focus',{id:'s1'}))
})
test('invalid mutations are rejected and events invalidate the board',()=>{
  for(const op of ['move','pin','shell']) assert.throws(()=>preferencesAfter(op,{id:'none'}, {},{bots,tasks:[]}))
  const s=setup()
  s.events['agent.status.changed']({state:'working'})
  assert.deepEqual(s.posts,['board.changed'])
})
test('a dispatched task title supersedes a chat label only for the matching session',async()=>{
  const s=setup([{sessionId:'foreign',task:{title:'wrong'}},{sessionId:'s1',task:{title:'Review UI'}}])
  assert.equal((await s.run('read')).tasks[0].title,'Review UI')
  const other=setup([{sessionId:'foreign',task:{title:'wrong'}}])
  assert.equal((await other.run('read')).tasks[0].title,'session label')
})

test('one revision protects paired edits, including legacy overrides and temporarily absent members',async()=>{
  const initial={chartView:'departments',pins:['s1'],reporting:{A:null,B:null,away:false},moves:{A:'ops',away:'eng'}}
  const s=setup(undefined,demo,initial)
  const {organization}=await s.run('read')
  assert.deepEqual(organization.members.A,{parent:null,team:'ops'})
  assert.equal(s.stored(),initial)
  const move={op:'move',id:'A',parent:'B',team:'eng',revision:organization.revision}
  await assert.rejects(s.run('organization',{...move,team:'bad'}))
  await assert.rejects(s.run('organization',{...move,parent:'A'}))
  assert.equal(s.stored(),initial)
  await s.run('organization',move)
  assert.deepEqual(s.stored().organization.members.away,{parent:false,team:'eng'})
  for(const key of ['moves','reporting','chartView'])assert.ok(!Object.hasOwn(s.stored(),key))
  s.reset()
  const after=await s.run('read')
  assert.equal(after.tasks[0].pinned,true)
  assert.deepEqual(after.organization.members.A,{parent:'B',team:'eng'})
  const edit={op:'move',id:'A',team:'ops',revision:after.organization.revision}
  await s.run('organization',edit)
  await assert.rejects(s.run('organization',{...edit,parent:null}))
  const latest=await s.run('read')
  assert.deepEqual(latest.organization.members.A,{parent:'B',team:'ops'})
  await s.run('organization',{op:'move',id:'A',parent:false,revision:latest.organization.revision})
  assert.deepEqual((await s.run('read')).organization.members.A,{team:'ops'})
})

test('task and traffic updates reuse the last good roster until a manual read, including an empty roster',async()=>{
  const handlers={},store={reporting:{A:'B'},moves:{B:'eng'}}
  const host={panels:{handle:(key,fn)=>handlers[key]=fn,post(){}},events:{on(){}},
    host:{call:async()=>({workspaces:[]})},storage:{get:async()=>store}}
  let listing={bots},reads=0,bindings=0,agentReads=0
  const meta={bindings:roster=>{bindings++;return roster},events(){throw Error('offline')}}
  activate(host,async cmd=>{
    if(cmd==='bot'){reads++;return listing}
    agentReads++
    return {agents:[]}
  },meta,()=>demo)
  const read=handlers['board.read'],poll=handlers['board.events']
  const background=()=>read({reuseRoster:true})
  const first=await read()
  listing={bots:[]}
  for(let i=0;i<3;i++){
    assert.deepEqual(await poll(),{eventsAvailable:false,events:[],trackingAvailable:false})
    assert.deepEqual((await background()).organization,first.organization)
  }
  assert.deepEqual({reads,bindings,agentReads},{reads:1,bindings:1,agentReads:4})
  for(listing of [{bots:[],truncated:true},{bots:[bots[0],bots[0]]},{bots:[{id:'A'}]},{}]){
    const stale=await read()
    assert.equal(stale.error,'unavailable')
    assert.deepEqual(stale.organization,first.organization)
    await assert.rejects(handlers['board.organization']({revision:first.organization.revision,op:'move',id:'A',parent:null}),/roster/i)
  }
  listing={bots:[bots[0]],unreachable:['remote']}
  const removed=await read()
  assert.equal(removed.error,null)
  assert.equal(removed.partial,false)
  assert.deepEqual(removed.organization.members,{A:{team:'design'}})
  assert.deepEqual(store,{reporting:{A:'B'},moves:{B:'eng'}})
  listing={bots:[]}
  assert.deepEqual((await read()).organization.members,{})
  listing={bots}
  const before=reads
  assert.deepEqual((await background()).organization.members,{})
  assert.equal(reads,before)
  const recovered=await read()
  assert.deepEqual(recovered.organization,first.organization)
  assert.equal(reads,before+1)
})

test('paired replicas cannot detach local roles on manual refresh or subsequent task updates',async()=>{
  const handlers={},config=demo
  const rows=config.roles.map(r=>({id:r.id,name:r.name,agent:'codex'}))
  const replicas=rows.map(r=>({...r,id:'remote-'+r.id,server:{name:'paired',on:'paired'}}))
  const host={panels:{handle:(key,fn)=>handlers[key]=fn,post(){}},events:{on(){}},
    host:{call:async()=>({workspaces:[]})},storage:{get:async()=>undefined}}
  let listing=rows
  const read=async cmd=>cmd==='bot'?{bots:listing}:{agents:[]}
  activate(host,read,{bindings:bots=>bots,events:()=>[]},()=>config)
  const refresh=handlers['board.read']
  const initial=await refresh()
  assert.equal(initial.organization.members['00'].parent,null)
  listing=[...replicas,{...rows[0],client:{name:'paired-client'}},...rows]
  for(const snapshot of [await refresh(),await refresh({reuseRoster:true})]){
    assert.equal(snapshot.error,null)
    assert.deepEqual(snapshot.bots,initial.bots)
    assert.deepEqual(snapshot.organization,initial.organization)
  }
})

test('unreachable paired servers do not mark local data partial, while genuine local gaps do',async()=>{
  const handlers={}
  let roster={bots,unreachable:[{name:'sjk-MagicX'}]}
  let sessionRes={agents,truncated:false}
  let spacesRes={workspaces:hostSpaces,truncated:false}
  let matchRows=bots
  let workloadFn=()=>({items:[],workers:[],sessions:[]})
  const host={
    panels:{handle:(key,fn)=>handlers[key]=fn,post(){}},
    storage:{get:async()=>undefined,set:async()=>{}},
    events:{on(){}},
    host:{call:async(name)=>name==='workspace.list'?spacesRes:{agents:[]}}
  }
  const read=async(cmd,op)=>{
    if(cmd==='bot' && op==='list') return roster
    if(cmd==='agent' && op==='list') return sessionRes
    if(op==='chats') return {bot:bots[0].name,chats:[{id:'s1',title:'session label'}]}
    return {}
  }
  activate(host,read,{bindings:()=>matchRows,events:()=>[],workload:()=>workloadFn()},()=>demo)
  const initial=await handlers['board.read']()
  assert.equal(initial.error,null)
  assert.equal(initial.partial,false)
  const bg=await handlers['board.read']({reuseRoster:true})
  assert.equal(bg.error,null)
  assert.equal(bg.partial,false)

  sessionRes={agents,truncated:true}
  assert.equal((await handlers['board.read']({reuseRoster:true})).partial,true)
  sessionRes={agents,truncated:false}

  spacesRes={workspaces:hostSpaces,truncated:true}
  assert.equal((await handlers['board.read']({reuseRoster:true})).partial,true)
  spacesRes={workspaces:hostSpaces,truncated:false}

  matchRows=[bots[0]]
  assert.equal((await handlers['board.read']()).partial,true)
  matchRows=bots

  workloadFn=()=>{throw Error('sqlite unavailable')}
  assert.equal((await handlers['board.read']()).partial,true)
})

test('board.changed coalesces rapid event bursts and lets explicit mutations flush immediately',async()=>{
  const handlers={},events={},posts=[]
  let store={}
  const host={
    panels:{handle:(key,fn)=>handlers[key]=fn,post:name=>posts.push(name)},
    storage:{get:async()=>store,set:async(_,v)=>{store=v}},
    events:{on:(name,fn)=>events[name]=fn},
    host:{call:async()=>({workspaces:hostSpaces})}
  }
  const read=async(cmd,op)=>{
    if(cmd==='bot' && op==='list') return {bots}
    if(cmd==='agent' && op==='list') return {agents}
    if(op==='chats') return {bot:bots[0].name,chats:[{id:'s1',title:'session label'}]}
    return {}
  }
  activate(host,read,{bindings:()=>bots,events:()=>[]},()=>demo)
  await handlers['board.read']()

  for(let i=0;i<10;i++){
    events['agent.status.changed']({state:'working'})
    events['workspace.changed']({})
  }
  assert.equal(posts.length,1)
  await new Promise(resolve=>setTimeout(resolve,320))
  assert.equal(posts.length,2)

  // Wait out the cooldown from the trailing post, then verify an isolated event posts immediately with no trailing duplicate.
  await new Promise(resolve=>setTimeout(resolve,320))
  events['agent.status.changed']({state:'done'})
  assert.equal(posts.length,3)
  await new Promise(resolve=>setTimeout(resolve,320))
  assert.equal(posts.length,3)

  // Burst followed by an explicit mutation posts immediately and cancels the trailing timer.
  events['agent.status.changed']({state:'working'})
  assert.equal(posts.length,4)
  events['workspace.changed']({})
  events['agent.status.changed']({state:'done'})
  assert.equal(posts.length,4)
  await handlers['board.settings']({showCompleted:false})
  assert.equal(posts.length,5)
  await new Promise(resolve=>setTimeout(resolve,320))
  assert.equal(posts.length,5)
})
