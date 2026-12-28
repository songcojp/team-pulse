import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {localMetadata} from '../worker/local.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {readFiles,validate} from '../worker/profile.mjs'
const demo=validate(readFiles('examples/demo'))
const suggest=(goal,bots,t)=>makePlan(goal,bots,t,demo.planning)
import {suggest as makePlan} from '../src/planner.js'
import {commandCenter,createMission,decide,reconcile,envelope} from '../worker/command.mjs'
import {openChat} from '../worker/delivery.mjs'
import {mergeWork} from '../worker/work.mjs'

const bots=['00 Briefing Desk','02 Portfolio Desk','03 Growth Desk','10 Cloudleaf Mobile','12 Lantern Media'].map(name=>({name,id:randomUUID(),agent:'codex'}))
const vt=bots.at(-1)
const goal='本周完成 Cloudleaf 上架准备，同时启动海外推广，确保其他项目正常推进。'
function start(){
  return {op:'start',id:randomUUID(),goal,priority:'P1',due:'2027-01-15',steps:suggest(goal,bots,true)}
}
test('breaking a goal down preserves a single lead per step and a dependent executive report',()=>{
  const m=createMission(start(),bots)
  assert.deepEqual(m.steps.map(s=>s.name.slice(0,2)),['10','03','02','00'])
  assert.deepEqual(m.steps.map(s=>s.after),[0,0,0,-1])
  assert.equal(suggest('12 Lantern',bots,true)[0].botId,vt.id)
  assert.equal(suggest('Lantern',bots.filter(b=>b!==vt),true)[0].botId,'')
  assert.equal(suggest('Lantern',[...bots,vt],true)[0].botId,'')
  assert.equal(suggest('尚未匹配的工作',bots,true)[0].botId,bots[1].id)
  for(const patch of [{botId:'other'},{after:1},{after:-1},{task:'  '}])
    assert.throws(()=>createMission({...start(),steps:[{...start().steps[0],...patch}]},bots))
})
test('reports are bound to the current attempt, Bot and chat. Idle or unfinished work is never approval',()=>{
  const m=createMission(start(),bots),s=m.steps[0]
  s.state='sent'
  const record={tag:s.tag,botId:s.botId,chatId:randomUUID(),number:5,status:'done',note:'evidence'}
  for(const patch of [{tag:'stale'},{botId:'stale'}])assert.equal(reconcile([m],[{...record,...patch}],[]),false)
  reconcile([m],[record],[{kind:'worker',botId:s.botId,number:5,state:'working'}])
  assert.notEqual(s.state,'review')
  reconcile([m],[{...record,chatId:randomUUID()}],[])
  assert.notEqual(s.state,'review')
  reconcile([m],[record],[])
  assert.equal(s.state,'review')
  assert.equal(s.report,'evidence')
  const tag=s.tag
  decide(m,{op:'return',tag,index:0,note:'check again'})
  assert.notEqual(s.tag,tag)
  assert.equal(s.state,'queued')
  assert.equal(s.history[0].report,'evidence')
  assert.match(envelope(m,s).body,/check again/)
  assert.throws(()=>decide(m,{op:'accept',tag,index:0}))
})
function fake(){
  let saved
  const sent=[], records=[]
  const storage={get:async()=>structuredClone(saved),set:async(_,v)=>{saved=structuredClone(v)}}
  const service=()=>commandCenter({storage,panels:{post(){}}},{reports:()=>records},async(...args)=>{
    if(args[0]==='bot')return {bots}
    if(args[1]==='create')return {terminal:{handle:'term_mock'}}
    if(args[1]==='send'){
      sent.push(args.at(-1).stdin)
      if(sent.length===2)throw Error('Timeout')
    }
  },()=>({bots}))
  return {sent,service,records,get:()=>saved[0]}
}
async function until(cond){
  for(let i=0;i<100;i++){if(cond())return;await wait(5)}
  assert.fail('Queue failed to settle')
}
test('durable sends, duplicate submit, failed receipt, restart, rework, gated summary and final acceptance',async()=>{
  const f=fake(),c=f.service(),input=start()
  await Promise.all([c.change(input),c.change(input)])
  await until(()=>f.get().steps[2].state==='sent')
  assert.equal(f.sent.length,3)
  assert.equal(f.get().steps[1].state,'uncertain')
  const c2=f.service()
  await c2.snapshot([])
  assert.equal(f.sent.length,3)
  const change=(op,index,note)=>c2.change({op,index,note,id:input.id,tag:f.get().steps[index].tag})
  await assert.rejects(change('accept',1))
  await change('return',1,'verify changes')
  await until(()=>f.get().steps[1].state==='sent')
  for(const i of [0,1,2,3]){
    if(i===3){
      await until(()=>f.get().steps[3].state==='sent')
      assert.match(f.sent.at(-1),/evidence2/)
    }
    if(i===0){
      const s=f.get().steps[0]
      f.records.push({...s,chatId:'verified',number:3,status:'done',note:'evidence0'})
      await c2.snapshot([])
    }else await change('report',i,'evidence'+i)
    await change('accept',i)
    if(i<2)assert.equal(f.sent.length,4)
  }
  assert.ok(f.get().closed)
  assert.equal(f.sent.length,5)
  await assert.rejects(change('return',0,'again'))
})
test('Home and archived chat focus use exact verified Bot/session with no send',async()=>{
  const id=randomUUID(),arch=randomUUID(),calls=[]
  const read=async(...a)=>{
    calls.push(a)
    if(a[1]==='list')return {bots}
    if(a[2]==='open')return {bot:vt.name,chatId:a[3],focused:true}
    return {bot:vt.name,chats:[{id,home:true},{id:arch,closed:true}]}
  }
  for(const chatId of ['',arch]){
    await openChat({id:vt.id,chatId},{bots},read)
    assert.deepEqual(calls.at(-1),['bot','chats','open',chatId||id,'--bot',vt.name,'--focus'])
  }
  await assert.rejects(openChat({id:vt.id,chatId:randomUUID()},{bots},read))
  assert.equal(calls.filter(a=>a[2]==='open').length,2)
})
test('a settled Home chat does not mask two media workers in their own worktrees',()=>{
  const sessions=[{session_id:'home',workspace:'folder:vt'}]
  const items=[{uid:'abc',number:706,botId:vt.id,links:'a,b',status:'working',title:'M21',chatId:'home'}]
  const workers=['a','b','c','unrelated'].map(id=>({id,session:'session-'+id,title:id,creator:id==='c'?'home':'other',workspace:'work-'+id,status:'dispatched'}))
  const agents=workers.map(w=>({orcaSessionId:w.session,state:'working',workspace:'Lantern',worktreeId:w.workspace}))
  const targets=new Map()
  const read=()=>mergeWork({items,workers,sessions},[{folder:'vt',id:vt.id}],agents,{},[{botId:vt.id,id:'home',state:'done'}],targets)
  const tasks=read()
  assert.deepEqual(JSON.parse(JSON.stringify(tasks)),tasks,'panel responses must survive strict JSON transport')
  assert.equal(tasks.filter(t=>t.number===706 && t.kind==='worker' && t.state==='working').length,2)
  assert.equal(tasks.filter(t=>t.kind==='item').length,1)
  assert.equal(tasks.filter(t=>t.kind==='worker').length,3)
  assert.equal(targets.get('dispatch:a'),'work-a')
  assert.equal(tasks.find(t=>t.id==='dispatch:a').parentChatId,'home')
  assert.equal(tasks.find(t=>t.id==='dispatch:c').parentChatId,'')
  workers[2].parent='a'
  assert.equal(read().find(t=>t.id==='dispatch:c').parentChatId,'home')
  items[0].chatId=''
  assert.equal(read().find(t=>t.id==='dispatch:c').parentChatId,'')
  workers[0].status='completed'
  assert.equal(read().find(t=>t.id==='dispatch:a').state,'done')
  assert.equal(read().find(t=>t.id==='dispatch:b').state,'working')
})

test('local SQLite report is matched by exact dispatch tag, bot and receiving chat only',t=>{
  const root=mkdtempSync(join(tmpdir(),'pulse-mission-'))
  const mail=new DatabaseSync(join(root,'orchestration.db'))
  const items=new DatabaseSync(join(root,'bot-items.sqlite'))
  t.after(()=>{mail.close();items.close();rmSync(root,{recursive:true,force:true})})
  const s=createMission(start(),bots).steps[0]
  const chat=randomUUID()
  mail.exec('CREATE TABLE messages(subject,to_handle,type)')
  items.exec('CREATE TABLE items(title,owner_bot_id,chat_id,number,status,close_note)')
  mail.prepare('INSERT INTO messages VALUES(?,?,?)').run(s.tag+' title','orca_session_id:'+chat,'handoff')
  const metadata=localMetadata(root)
  assert.equal(metadata.reports([s])[0].chatId,chat)
  const add=items.prepare('INSERT INTO items VALUES(?,?,?,?,?,?)')
  add.run(s.tag+' title',vt.id,chat,12,'done','wrong bot')
  assert.equal(metadata.reports([s])[0].note,undefined)
  add.run(s.tag+' title',s.botId,chat,14,'done','right evidence')
  assert.equal(metadata.reports([s])[0].note,'right evidence')
  add.run(s.tag+' title',s.botId,randomUUID(),15,'done','ambiguous')
  assert.deepEqual(metadata.reports([s]),[])
})
test('multi-stage redesign, explicit sequential steps and bounded evidence forwarding',()=>{
  const roster=bots.concat(['20 Journey Design','21 Interface Design'].map(name=>({name,id:randomUUID(),agent:'codex'})))
  const steps=suggest('Cloudleaf 首页改版',roster,true)
  assert.deepEqual(steps.map(s=>roster.find(b=>b.id===s.botId).name.slice(0,2)),['20','21','10','00'])
  assert.deepEqual(steps.map(s=>s.after),[0,1,-1,-1])
  assert.equal(suggest('开发 Cloudleaf，然后海外推广',bots,true)[1].after,1)
  const mission=createMission({...start(),goal:'g'.repeat(1000),steps:Array.from({length:12},(_,i)=>({
    task:'t'.repeat(300),botId:vt.id,after:i===11?-1:0
  }))},bots)
  mission.steps.forEach((s,i)=>{s.report='R'+i+' '+'x'.repeat(1200)})
  const last=mission.steps.at(-1)
  last.history.push({reason:'r'.repeat(400),report:'p'.repeat(1000)})
  const {body,subject}=envelope(mission,last)
  assert.ok(body.length<=4000 && subject.length<=100)
  for(let i=0;i<11;i++)assert.ok(body.includes('R'+i+' '))
})

test('workload and mergeWork resolve deterministic task models across workers and items without guessing',t=>{
  const root=mkdtempSync(join(tmpdir(),'pulse-work-models-'))
  const orch=new DatabaseSync(join(root,'orchestration.db'))
  const itemsDb=new DatabaseSync(join(root,'bot-items.sqlite'))
  const sessDb=new DatabaseSync(join(root,'agent-session-domain.db'))
  t.after(()=>{orch.close();itemsDb.close();sessDb.close();rmSync(root,{recursive:true,force:true})})

  const bot=bots[0]
  const now=Date.now()
  orch.exec(`
    CREATE TABLE tasks(id TEXT,task_title TEXT,display_name TEXT);
    CREATE TABLE dispatch_contexts(id TEXT,task_id TEXT,creator_orca_session_id TEXT,assignee_orca_session_id TEXT,creator_dispatch_id TEXT,status TEXT,completed_at TEXT,progress_updated_at TEXT,created_at TEXT,host_scope TEXT);
    CREATE TABLE worker_dispatches(dispatch_id TEXT,worktree_id TEXT,state TEXT,updated_at TEXT,start_options TEXT);
  `)
  itemsDb.exec(`
    CREATE TABLE items(uid TEXT,number INTEGER,owner_bot_id TEXT,chat_id TEXT,status TEXT,title TEXT,last_activity_at INTEGER,closed_at INTEGER);
    CREATE TABLE item_links(item_uid TEXT,kind TEXT,ref TEXT);
  `)
  sessDb.exec('CREATE TABLE agent_session_records(session_id TEXT,record_json TEXT)')

  const addSess=(id,record)=>sessDb.prepare('INSERT INTO agent_session_records VALUES(?,?)').run(id,JSON.stringify(record))
  addSess('home',{location:{workspaceId:'folder:f0'},provider:'codex',options:{model:'gpt-6.3-astra'}})
  addSess('item-unknown-chat',{location:{workspaceId:'folder:f0'},provider:'codex',options:{}})
  addSess('sess-fallback',{location:{workspaceId:'repo:w2'},provider:'pi',options:{model:'pi/google-ai-ultra/gemini-4-carbon'}})
  addSess('sess-unknown',{location:{workspaceId:'repo:w4'},provider:'codex',options:{}})

  const addItem=(uid,num,chatId,title)=>itemsDb.prepare('INSERT INTO items VALUES(?,?,?,?,?,?,?,?)').run(uid,num,bot.id,chatId,'working',title,now,null)
  addItem('i1',101,'home','Item with Astra chat')
  addItem('i2',102,'item-unknown-chat','Item with unknown Codex model')
  itemsDb.prepare('INSERT INTO item_links VALUES(?,?,?)').run('i1','dispatch','w1')

  const addWorker=(id,sess,opts)=>{
    orch.prepare('INSERT INTO tasks VALUES(?,?,?)').run('t-'+id,'Task '+id,id)
    orch.prepare('INSERT INTO dispatch_contexts VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,'t-'+id,'home',sess,null,'dispatched',null,null,new Date(now).toISOString(),'{}')
    orch.prepare('INSERT INTO worker_dispatches VALUES(?,?,?,?,?)').run(id,'repo:'+id,'ready',new Date(now).toISOString(),JSON.stringify(opts))
  }
  // runtime.model takes precedence over launch.effective.model and launch.requested.model
  addWorker('w1','sess-rt',{agent:'codex',runtime:{model:'codex/gpt-6.2-sol'},launch:{effective:{agent:'codex',model:'gpt-6.3-astra'},requested:{model:'gpt-6-luna'}}})
  // session options.model is used when runtime/effective are absent; strips redundant pi/ prefix
  addWorker('w2','sess-fallback',{agent:'pi',launch:{requested:{model:'google-ai-ultra/gemini-4-neon'}}})
  // launch.requested.model used when runtime, effective, and session options are absent
  addWorker('w3','sess-req',{agent:'codex',launch:{requested:{model:'gpt-6.2-sol'}}})
  // genuinely unknown codex worker remains empty string (never guessed)
  addWorker('w4','sess-unknown',{agent:'codex'})

  const metadata=localMetadata(root)
  const wl=metadata.workload([bot],now)
  const targets=new Map()
  const merged=mergeWork(wl,[{id:bot.id,folder:'f0'}],[],{},[],targets)
  const byId=new Map(merged.map(r=>[r.id,r]))

  assert.equal(byId.get('dispatch:w1').agent,'codex')
  assert.equal(byId.get('dispatch:w1').model,'gpt-6.2-sol')
  assert.equal(byId.get('dispatch:w2').agent,'pi')
  assert.equal(byId.get('dispatch:w2').model,'google-ai-ultra/gemini-4-carbon')
  assert.equal(byId.get('dispatch:w3').agent,'codex')
  assert.equal(byId.get('dispatch:w3').model,'gpt-6.2-sol')
  assert.equal(byId.get('dispatch:w4').agent,'codex')
  assert.equal(byId.get('dispatch:w4').model,'')
  assert.equal(byId.get('item:i1').agent,'codex')
  assert.equal(byId.get('item:i1').model,'gpt-6.3-astra')
  assert.equal(byId.get('item:i2').agent,'codex')
  assert.equal(byId.get('item:i2').model,'')
  assert.deepEqual(JSON.parse(JSON.stringify(merged)),merged)
})
