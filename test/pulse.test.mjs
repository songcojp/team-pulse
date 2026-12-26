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
test('only real directional pairs, no accidental self, unassigned or ambiguous links',()=>{
  const rows=[{session_id:'1',workspace:'folder:one'},{session_id:'2',workspace:'folder:two'}]
  const msg={id:'M',sender:'1',recipient:'2',type:'handoff',at:500,body:'secret'}
  const events=correlate(bots,rows,[msg,{...msg,recipient:'1'},{...msg,sender:'x'},
    {...msg,sender:'2',recipient:'1',type:'question'},{...msg,type:'status'}])
  assert.deepEqual(events.map(e=>[e.from,e.to,e.type]),[['a','b','dispatch'],['b','a','collaboration'],['a','b','message']])
  assert.ok(!JSON.stringify(events).includes('secret'))
  assert.deepEqual(correlate([...bots,a],rows,[msg]),[])
})
test('local roster signal detects additions, removals, same-size replacements and renames only',t=>{
  const root=mkdtempSync(join(tmpdir(),'pulse-roster-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'profiles/local-default'),{recursive:true})
  const db=new DatabaseSync(join(root,'profiles/local-default/profile-state.db'))
  try {
    db.exec("CREATE TABLE profile_state_documents(domain,payload); INSERT INTO profile_state_documents VALUES ('bots','[]')")
    const set=db.prepare("UPDATE profile_state_documents SET payload=?")
    const metadata=localMetadata(root)
    const version=(...members)=>{
      set.run(JSON.stringify(members.map(b=>({hostId:'local',...b}))))
      return metadata.rosterVersion()
    }
    const empty=version(),first=version(a),pair=version(a,b)
    assert.notEqual(empty,first)
    assert.notEqual(first,pair)
    assert.equal(version(b,{...a,paused:true,model:'new'},{...b,id:'remote',hostId:'ssh:x'}),pair)
    assert.notEqual(version(a,{...b,id:'other'}),pair)
    assert.notEqual(version({...a,name:'Renamed'},b),pair)
    assert.equal(version(a),first)
    assert.equal(version(),empty)
  } finally {db.close()}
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
  assert.deepEqual(local.events(rows,10000000).map(x=>x.id),['0','59'])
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
  assert.equal(history[1].type,'dispatch')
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
  },{bindings:()=>bots,events:()=>[]})
  await handlers['board.read']()
  await assert.rejects(handlers['board.history']({id:'invented'}))
  await handlers['board.history']({id:'a'})
  assert.deepEqual(calls.at(-1),['bot','chats','--bot',a.name,'--all'])
  await handlers['board.open']({path:'untrusted'})
  assert.deepEqual(calls.at(-1).slice(0,4),['plugin','open','local.pulse','--editor'])
  assert.ok(calls.at(-1)[4].endsWith('Team.teampulse'))
})
