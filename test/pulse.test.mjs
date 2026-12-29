import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {historyRows,settings,preferencesAfter} from '../worker/data.mjs'
import {readFiles,validate} from '../worker/profile.mjs'
const data=readFiles('examples/demo')
data.routing.models=[
  {id:'astra',label:'One',agent:'codex',model:'gpt-6.3-astra',effort:'high'},
  {id:'neo',label:'Two',agent:'antigravity',model:'gemini-pro-orchestrator-neon'},
  {id:'carbon',label:'Three',agent:'antigravity',model:'gemini-pro-orchestrator'}
]
data.routing.allow={'10':['astra','neo','carbon']}
const profile=validate(data)
const presets=bot=>options(bot,profile)
const bind=(p,board,read,meta)=>applyRoute(p,{...board,profile:'linked'},read,meta,()=>profile)
import {bind as applyRoute,presets as options} from '../worker/routes.mjs'
import {correlate,localMetadata} from '../worker/local.mjs'
import activate from '../worker/index.mjs'

const a={id:'a',name:'10 Cloudleaf Mobile',agent:'antigravity',model:'gemini-pro-orchestrator',folder:'one'}
const b={id:'b',name:'21 Interface Design',agent:'codex',model:'gpt-6.3-astra',effort:'high',folder:'two'}
const bots=[a,b].map(bot=>({...bot,presets:presets(bot)}))
test('settings persist through moves and pins, unknown settings are rejected',()=>{
  const prefs=settings({language:'en'},settings({showCompleted:false},{pins:['x']}))
  const moved={...prefs,organization:{members:{a:{team:'design'}}}}
  assert.deepEqual(preferencesAfter('pin',{id:'x'},moved,{tasks:[{id:'x'}]}),
    {language:'en',showCompleted:false,pins:[],organization:moved.organization})
  for(const v of [null,{language:'xx'},{showCompleted:'true'},{command:'x'},{}]) assert.throws(()=>settings(v,{}))
})
test('history retains closed chats, correct order and task titles without prompt fields',()=>{
  const result=historyRows(a,[{id:'s1',title:'one',lastActivityAt:1,lastAsked:'secret'},
    {id:'s2',title:'two',lastActivityAt:2,closed:true,lastSaid:'secret'}],
    [{botId:'a',id:'s1',state:'working',title:'current'}])
  assert.deepEqual(result.map(t=>[t.state,t.title]),[['closed','two'],['working','current']])
  assert.ok(!JSON.stringify(result).includes('secret'))
})
test('only real directional pairs, no accidental self, unassigned or ambiguous links, and handoff/question retired from events',()=>{
  const rows=[{session_id:'1',workspace:'folder:one'},{session_id:'2',workspace:'folder:two'}]
  const msg={id:'M',sender:'1',recipient:'2',type:'handoff',at:500,body:'secret'}
  const events=correlate(bots,rows,[msg,{...msg,recipient:'1'},{...msg,sender:'x'},
    {...msg,sender:'2',recipient:'1',type:'question'},
    {...msg,id:'S',type:'status'},
    {...msg,id:'A',type:'status',payload:{botAnswer:{from:'a'}}},
    {...msg,id:'N',type:'status',payload:{botRequestNotice:'q1'}},
    {...msg,id:'E',type:'escalation'},
    {...msg,id:'O',sender:'term_1',type:'status'}])
  assert.deepEqual(events.map(e=>[e.id,e.from,e.to,e.type]),[
    ['S','a','b','message'],
    ['E','a','b','escalation'],
    ['O','owner','b','message']
  ])
  assert.ok(!JSON.stringify(events).includes('secret'))
  assert.deepEqual(correlate([...bots,a],rows,[{...msg,type:'status'}]),[])
})
test('SQLite bridge scopes to known local identities and one minute, tolerates missing message body',t=>{
  const root=mkdtempSync(join(tmpdir(),'pulse-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'profiles/local-default'),{recursive:true})
  function db(path,sql,...ops) {
    const d=new DatabaseSync(join(root,path))
    try {d.exec(sql);for(const [cmd,...args] of ops) d.prepare(cmd).run(...args)}
    finally {d.close()}
  }
  db('profiles/local-default/profile-state.db','create table profile_state_documents(domain,payload)',
    ['insert into profile_state_documents values(?,?)','bots',JSON.stringify(bots.map(x=>({...x,hostId:'local',
      folderWorkspaceId:x.folder,launch:{model:x.model}})))])
  db('agent-session-domain.db','create table agent_session_records(session_id,record_json)',
    ...bots.map(x=>['insert into agent_session_records values(?,?)',x.id,JSON.stringify({location:{workspaceId:'folder:'+x.folder}})]))
  db('orchestration.db','create table messages(id,sequence integer primary key,from_handle,to_handle,type,created_at)',
    ...[0,59,61,-5].map(n=>['insert into messages(id,from_handle,to_handle,type,created_at) values(?,?,?,?,datetime(?,\'unixepoch\'))',
      String(n),'orca_session_id:a','orca_session_id:b','handoff',10000-n]))
  const local=localMetadata(root)
  assert.equal(local.bindings([{...a,name:'renamed'}]).length,0)
  const rows=local.bindings(bots)
  assert.equal(rows.length,2)
  // handoff rows are retired from events(); untracked status messages emit cleanly.
  assert.deepEqual(local.events(rows,10000000),[])
  db('orchestration.db',`ALTER TABLE messages ADD COLUMN subject;
    UPDATE messages SET subject='Example';
    INSERT INTO messages(id,from_handle,to_handle,type,created_at,subject)
    VALUES ('self','orca_session_id:a','orca_session_id:a','question',datetime(),'exclude'),
           ('unknown','orca_session_id:a','orca_session_id:x','status',datetime(),'exclude'),
           ('reply','orca_session_id:b','orca_session_id:a','status',datetime(),'Result')`)
  const history=local.collaborations(rows,'a')
  assert.equal(history.length,5)
  assert.deepEqual(history.map(x=>x.subject),['Result','Example','Example','Example','Example'])
  assert.equal(history[0].from,'b')
  assert.equal(history[0].to,'a')
  assert.equal(history[0].type,'message')
  assert.equal(history[1].type,'handoff')
  assert.throws(()=>local.collaborations(rows,'x'))
})
test('Switching follows the profile, independent of display team',()=>{
  assert.deepEqual(presets({...a,team:'design'}).map(x=>x.id),['astra','neo','carbon'])
  for(const name of ['21 Interface Design','23 Illustration','10 Arbitrary Bot']) assert.deepEqual(presets({...a,name}),[])
  assert.deepEqual(presets({...a,paused:true}),[])
  assert.deepEqual(presets({...a,model:''}),[])
})
test('bind uses a fixed argv, reads back and refuses stale bindings, bad names and invalid routes',async()=>{
  const calls=[]
  let live={...a},listing=[a],mutate=true
  const meta={bindings:()=>[live]}
  const read=async(...args)=>{
    if(args[1]==='list') return {bots:listing}
    calls.push(args)
    if(mutate) live={...live,agent:args[5],model:args[7],effort:args[9]}
  }
  const req={id:'a',expectedModel:a.model,preset:'astra',agent:'untrusted',name:'--bot'}
  const change=(p=req)=>bind(p,{bots},read,meta)
  for(const p of [{id:'b',expectedModel:b.model,preset:'neo'},{...req,preset:'evil'},{...req,expectedModel:'old'}]) await assert.rejects(change(p))
  for(listing of [[a,a],[{...a,paused:true}],[{...a,id:'other'}]]) await assert.rejects(change())
  listing=[a]
  live.model='changed'
  await assert.rejects(change())
  assert.equal(calls.length,0)
  live={...a}
  listing=[{...a,id:'paired-copy',server:{name:'other'}},a]
  await change()
  assert.deepEqual(calls[0],['bot','set','--bot',a.name,'--agent','codex','--model',b.model,'--effort','high'])
  await assert.rejects(change())
  const reverse={...live,presets:presets(live)}
  await bind({id:'a',expectedModel:b.model,preset:'neo'},{bots:[reverse]},read,meta)
  assert.deepEqual(calls[1],['bot','set','--bot',a.name,'--agent','antigravity','--model','gemini-pro-orchestrator-neon'])
  live={...a};mutate=false
  await assert.rejects(change(),/verify/)
})
test('native launch only opens the packaged marker and history checks membership',async()=>{
  const handlers={},calls=[]
  const host={panels:{handle:(name,fn)=>handlers[name]=fn,post(){}},events:{on(){}},
    host:{call:async()=>({workspaces:[]})},storage:{get:async()=>({})}}
  activate(host,async(...args)=>{
    calls.push(args)
    if(args[1]==='list')return {bots,agents:[]}
    if(args[1]==='chats')return {bot:a.name,chats:[]}
  },{bindings:()=>bots,events:()=>[]},()=>validate(data))
  await handlers['board.read']()
  await assert.rejects(handlers['board.history']({id:'invented'}))
  await handlers['board.history']({id:'a'})
  assert.deepEqual(calls.at(-1),['bot','chats','--bot',a.name,'--all'])
  await handlers['board.open']({path:'untrusted'})
  assert.deepEqual(calls.at(-1).slice(0,4),['plugin','open','local.pulse','--editor'])
  assert.ok(calls.at(-1)[4].endsWith('Team.teampulse'))
})

test('demo routing exposes Sol and Pi only on eligible non-design roles and bind passes fixed argv',async()=>{
  const demoProfile=validate(readFiles('examples/demo'))
  const solModel=demoProfile.routing.models.find(m=>m.id==='sol')
  assert.deepEqual(solModel,{id:'sol',label:'Sol',agent:'codex',model:'gpt-6.2-sol',effort:'high'})
  assert.deepEqual(demoProfile.routing.models.find(m=>m.id==='picarbon'),
    {id:'picarbon',label:'PiCarbon',agent:'pi',model:'google-ai-ultra/gemini-4-carbon',effort:'high'})
  assert.deepEqual(demoProfile.routing.models.find(m=>m.id==='pineon'),
    {id:'pineon',label:'PiNeon',agent:'pi',model:'google-ai-ultra/gemini-4-neon',effort:'high'})

  for(const role of demoProfile.roles){
    const bot={id:role.id,name:role.name,agent:'antigravity',model:'gemini-pro-orchestrator',folder:'f-'+role.id}
    const ids=options(bot,demoProfile).map(r=>r.id)
    if(['10','11','12','13','14','15','40','41'].includes(role.id)){
      assert.ok(ids.includes('sol'),role.id+' should allow sol')
      assert.ok(ids.includes('picarbon'),role.id+' should allow picarbon')
      assert.ok(ids.includes('pineon'),role.id+' should allow pineon')
    }
    if(['04','20','21','22','23','31'].includes(role.id)){
      assert.deepEqual(ids,[],role.id+' must exclude sol and non-design presets')
    }
  }

  const eng={id:'eng10',name:'10 Cloudleaf Mobile',agent:'antigravity',model:'gemini-pro-orchestrator',folder:'one'}
  const engWithPresets={...eng,presets:options(eng,demoProfile)}
  const calls=[]
  let live={...eng}
  const meta={bindings:()=>[live]}
  const read=async(...args)=>{
    if(args[1]==='list') return {bots:[eng]}
    calls.push(args)
    live={...live,agent:args[5],model:args[7],effort:args[9]}
  }
  await applyRoute({id:eng.id,expectedModel:eng.model,preset:'sol'},{bots:[engWithPresets],profile:'linked'},read,meta,()=>demoProfile)
  assert.deepEqual(calls[0],['bot','set','--bot',eng.name,'--agent','codex','--model','gpt-6.2-sol','--effort','high'])
  const engSol={...live,presets:options(live,demoProfile)}
  await applyRoute({id:eng.id,expectedModel:live.model,preset:'picarbon'},{bots:[engSol],profile:'linked'},read,meta,()=>demoProfile)
  assert.deepEqual(calls[1],['bot','set','--bot',eng.name,'--agent','pi','--model','google-ai-ultra/gemini-4-carbon','--effort','high'])
})

test('SQLite sessionModels, sessionInfo, omitted hostId bindings, historyRows and board.read enrich task models without guessing',async t=>{
  const root=mkdtempSync(join(tmpdir(),'pulse-models-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'profiles/local-default'),{recursive:true})
  function db(path,sql,...ops) {
    const d=new DatabaseSync(join(root,path))
    try {d.exec(sql);for(const [cmd,...args] of ops) d.prepare(cmd).run(...args)}
    finally {d.close()}
  }
  const botCodex={id:'bc',name:'10 Cloudleaf Mobile',agent:'codex',folder:'f-codex'}
  const botPi={id:'bp',name:'11 Driftline Web',agent:'pi',folder:'f-pi'}
  db('profiles/local-default/profile-state.db','create table profile_state_documents(domain,payload)',
    ['insert into profile_state_documents values(?,?)','bots',JSON.stringify([
      {id:botCodex.id,name:botCodex.name,agent:botCodex.agent,folderWorkspaceId:botCodex.folder,launch:{model:'gpt-6.3-astra'}},
      {id:botPi.id,name:botPi.name,agent:botPi.agent,hostId:'local',folderWorkspaceId:botPi.folder,launch:{model:'google-ai-ultra/gemini-4-carbon'}}
    ])])
  db('agent-session-domain.db','create table agent_session_records(session_id,record_json)',
    ['insert into agent_session_records values(?,?)','s-known',JSON.stringify({provider:'codex',location:{workspaceId:'folder:f-codex'},options:{model:'gpt-6.2-sol'},lastTurn:{state:'settled'}})],
    ['insert into agent_session_records values(?,?)','s-unknown',JSON.stringify({provider:'codex',location:{workspaceId:'folder:f-codex'},options:{},lastTurn:{state:'open'}})],
    ['insert into agent_session_records values(?,?)','s-pi',JSON.stringify({provider:'pi',location:{workspaceId:'folder:f-pi'},options:{model:'pi/google-ai-ultra/gemini-4-neon'},lastTurn:{state:'settled'}})])
  const local=localMetadata(root)
  const matched=local.bindings([botCodex,botPi])
  assert.equal(matched.length,2)
  assert.deepEqual(local.sessionInfo('f-codex',['s-known','s-unknown']).map(r=>({...r})),[
    {id:'s-known',agent:'codex',model:'gpt-6.2-sol',turn:'settled'},
    {id:'s-unknown',agent:'codex',model:null,turn:'open'}
  ])
  assert.deepEqual(local.sessionModels(['s-known','s-pi','s-known']).map(r=>({...r})),[
    {id:'s-known',agent:'codex',model:'gpt-6.2-sol'},
    {id:'s-pi',agent:'pi',model:'pi/google-ai-ultra/gemini-4-neon'}
  ])
  const hist=historyRows(botCodex,[
    {id:'s-known',title:'Sol run',lastActivityAt:3},
    {id:'s-unknown',title:'Unknown codex run',lastActivityAt:2},
    {id:'s-unlisted',title:'No metadata',lastActivityAt:1,agent:'codex'}
  ],[],local.sessionInfo('f-codex',['s-known','s-unknown']))
  assert.deepEqual(hist.map(r=>[r.id,r.agent,r.model]),[
    ['s-known','codex','gpt-6.2-sol'],
    ['s-unknown','codex',''],
    ['s-unlisted','codex','']
  ])

  const handlers={}
  const host={panels:{handle:(name,fn)=>handlers[name]=fn,post(){}},events:{on(){}},
    host:{call:async()=>({workspaces:[]})},storage:{get:async()=>({})}}
  activate(host,async(cmd,op)=>{
    if(cmd==='bot' && op==='list') return {bots:[botCodex,botPi]}
    if(cmd==='agent' && op==='list') return {agents:[
      {orcaSessionId:'s-known',worktreeId:'folder:f-codex',workspace:botCodex.name,agent:'codex',title:'Known Sol',state:'working',updatedAt:Date.now()},
      {orcaSessionId:'s-unknown',worktreeId:'folder:f-codex',workspace:botCodex.name,agent:'codex',title:'Unknown Codex',state:'working',updatedAt:Date.now()},
      {orcaSessionId:'s-pi',worktreeId:'folder:f-pi',workspace:botPi.name,agent:'pi',title:'Pi Neon',state:'working',updatedAt:Date.now()}
    ]}
    return {}
  },{bindings:local.bindings,events:()=>[],sessionModels:local.sessionModels},()=>validate(readFiles('examples/demo')))
  const board=await handlers['board.read']()
  assert.equal(board.partial,false)
  assert.deepEqual(
    board.tasks.map(t=>[t.id,t.agent,t.model]).sort(),
    [
      ['s-known','codex','gpt-6.2-sol'],
      ['s-pi','pi','google-ai-ultra/gemini-4-neon'],
      ['s-unknown','codex','']
    ]
  )
})
