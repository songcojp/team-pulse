import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,renameSync,readdirSync,existsSync,cpSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import activate from '../worker/index.mjs'
import {runtimePaths,marketKey,localKey} from '../worker/paths.mjs'
import {STATE,portableStore,exportBackup,requestRestore,unpack} from '../worker/portable.mjs'
import {createMission} from '../worker/command.mjs'
import {readFiles} from '../worker/profile.mjs'

const bots=[{id:'a',name:'One',agent:'codex'},{id:'b',name:'Two',agent:'codex'}]
const json=file=>JSON.parse(readFileSync(file,'utf8'))
function fixture(t){
  const data=mkdtempSync(join(tmpdir(),'Team Pulse 空间 '))
  t.after(()=>rmSync(data,{recursive:true,force:true}))
  const local=runtimePaths(join(data,'odd folder'),{ORCA_USER_DATA_PATH:data})
  const market=runtimePaths(join(data,'plugins',marketKey,'a'.repeat(64)),{})
  const cli=(...args)=>execFileSync(process.execPath,['scripts/profile.mjs',...args],{
    env:{...process.env,ORCA_USER_DATA_PATH:data,TEAM_PULSE_CONFIG_DIR:''},stdio:'pipe'
  }).toString()
  function host(paths,seed={}){
    const folder=join(data,'plugins-data',paths.key)
    const file=join(folder,'storage.json')
    mkdirSync(folder,{recursive:true})
    if(!existsSync(file))writeFileSync(file,JSON.stringify(seed))
    return {file,async get(k){return json(file)[k]??null},
      async set(k,v){writeFileSync(file,JSON.stringify({...json(file),[k]:v}))}}
  }
  return {local,market,host,cli,data}
}
function worker(storage,paths,read,{roster=bots,metadata={}}={}){
  const handlers={},calls=[],events=[]
  const orca={panels:{handle:(key,fn)=>handlers[key]=fn,post:key=>events.push(key)},storage,
    host:{call:async()=>({workspaces:[]})},events:{on(){}}}
  activate(orca,async(...a)=>{
    calls.push(a)
    if(a[0]==='bot' && a[1]==='list')return {bots:roster}
    if(a[0]==='agent' && a[1]==='list')return {agents:[]}
    if(a[0]==='plugin')return {}
    if(read)return read(...a)
    throw Error('unexpected side effect')
  },{bindings:()=>roster,events:()=>[],...metadata},undefined,paths)
  return {calls,events,run:(name,input)=>handlers['board.'+name](input)}
}
test('a panel surviving worker restart bootstraps the roster on its first background read only',async t=>{
  const {local,host}=fixture(t)
  const storage=host(local)
  const initial=await worker(storage,local).run('read')
  const resumed=worker(storage,local)
  for(let i=0;i<3;i++){
    const board=await resumed.run('read',{reuseRoster:true})
    assert.equal(board.error,null)
    assert.deepEqual(board.organization,initial.organization)
  }
  assert.equal(resumed.calls.filter(([cmd])=>cmd==='bot').length,1)
})
test('zero configuration initializes local Bots, preserves reparenting and explicit unassignment',async t=>{
  const {local,market,host,data}=fixture(t)
  assert.equal(local.key,localKey)
  assert.equal(market.key,marketKey)
  assert.equal(market.data,data)
  assert.equal(local.recovery,market.recovery)
  const storage=host(market)
  const {run,calls}=worker(storage,market)
  const first=await run('read')
  assert.equal(first.error,null)
  assert.deepEqual(first.organization.members,{a:{parent:null,team:'other'},b:{parent:null,team:'other'}})
  await run('organization',{op:'move',id:'b',parent:'a',revision:first.organization.revision})
  const second=await run('read')
  assert.equal(second.organization.members.b.parent,'a')
  await run('organization',{op:'move',id:'a',parent:false,revision:second.organization.revision})
  await run('open',{path:'outside'})
  assert.deepEqual(calls.at(-1).slice(0,4),['plugin','open',marketKey,'--editor'])
  const final=await worker(storage,market).run('read')
  assert.deepEqual(final.organization.members,{a:{team:'other'},b:{parent:'a',team:'other'}})
})
test('v1 local data migrates once to an empty marketplace store with no dispatch replay',async t=>{
  const {market,local,host}=fixture(t)
  const mission=createMission({id:'transfer-12345',priority:'P1',due:'',goal:'Release',
    steps:[{botId:'a',task:'Approved',after:0},{botId:'b',task:'Queued',after:1},{botId:'b',task:'Active',after:0}]},bots)
  Object.assign(mission.steps[0],{state:'accepted',report:'release notes',history:[{reason:'previous'}]})
  mission.steps[2].state='sending'
  const initial={'board.v1':{reporting:{a:null,b:'a'},theme:'dark',pins:['task:1'],tasksExpanded:true},'missions.v1':[mission]}
  const original=host(local,initial), target=host(market)
  const {run,calls}=worker(target,market)
  const snapshot=await run('read')
  assert.equal(snapshot.organization.members.b.parent,'a')
  assert.equal(snapshot.theme,'dark')
  assert.equal(snapshot.missions[0].steps[0].report,'release notes')
  assert.equal(snapshot.missions[0].steps[0].history[0].reason,'previous')
  assert.deepEqual(snapshot.missions[0].steps.map(s=>s.state),['accepted','uncertain','uncertain'])
  assert.equal(snapshot.missions[0].steps[1].beforeTransfer,'queued')
  assert.ok(calls.every(c=>c[1]==='list'))
  await run('settings',{theme:'light'})
  assert.equal((await worker(target,market).run('read')).theme,'light')
  assert.deepEqual(json(original.file),initial)
  assert.deepEqual(json(target.file)[STATE].board.pins,['task:1'])
})
test('linked profile is cached, portable after local uninstall and protected against broken links',async t=>{
  const {market,local,host,data,cli}=fixture(t)
  const external=join(data,'external')
  cpSync('examples/demo',external,{recursive:true})
  const profile=readFiles(external)
  cli('link',external)
  const original=host(local,{'board.v1':{ownerName:'Owner',language:'ja'}})
  const source=portableStore(original,local)
  assert.equal((await source.refresh()).roles.length,profile.organization.roles.length)
  renameSync(external,external+'-moved')
  const recovered=await source.refresh()
  assert.equal(recovered.state,'invalid')
  assert.equal(recovered.roles.length,profile.organization.roles.length)
  rmSync(original.file)
  const target=host(market)
  const destination=portableStore(target,market)
  const config=await destination.refresh()
  assert.equal(config.state,'linked')
  assert.deepEqual(config.roles,profile.organization.roles)
  assert.equal((await destination.get('board.v1')).ownerName,'Owner')
  assert.deepEqual(json(target.file)[STATE].profile,profile)
  cli('unlink')
  assert.equal((await destination.refresh()).state,'default')
})
test('Agent Setup validates and saves the organization schema through the running worker',async t=>{
  const {local,host,data,cli}=fixture(t)
  const external=join(data,'external')
  mkdirSync(external)
  const original={
    organization:{version:1,teams:[{id:'team',name:'Team'}],roles:[
      {id:'one',name:'One',team:'team',reportsTo:'away'},
      {id:'two',name:'Two',team:'team'},
      {id:'away',name:'Unavailable',team:'team',reportsTo:'two'}
    ]},
    projects:{version:1,rules:[],coordinator:'one'},routing:{version:1,models:[],allow:{}},preferences:{version:1}
  }
  for(const [key,value] of Object.entries(original))writeFileSync(join(external,key+'.json'),JSON.stringify(value))
  cli('link',external)
  const roster=[{...bots[0],id:'a1349ede-332a-456a-a142-b871101643cd'},bots[1]]
  const storage=host(local)
  const chatId='00000000-0000-4444-8888-000000000004'
  let reply
  const {run,events}=worker(storage,local,async(...args)=>{
    switch(args.slice(0,2).join(' ')){
      case 'terminal create':return {terminal:{handle:'term_test'}}
      case 'terminal close':return {}
      case 'orchestration send':
        assert.equal(args[args.indexOf('--to')+1],`bot:${roster[0].id}`)
        assert.match(args.at(-1).stdin,/Use the team-pulse-schema skill instructions/)
        return {}
      case 'bot chats':return {bot:roster[0].name,chats:[{id:chatId}]}
      case 'agent read':return {orcaSessionId:chatId,state:'done',
        entries:[{kind:'message',role:'assistant',text:JSON.stringify(reply)}]}
      default:throw Error('Unexpected request')
    }
  },{roster,metadata:{organizationChat:()=>chatId}})
  await run('read')
  const draft=async rows=>{
    const pending=await run('organizationDraft',{op:'start',description:'Change the organization'})
    assert.equal(pending.state,'pending')
    assert.equal(pending.automatic,true)
    assert.equal(pending.botId,roster[0].id)
    reply={version:1,mode:'organization',token:pending.id,rows:rows.map(row=>({...row,reason:'Requested change'}))}
    return run('organizationDraft',{op:'refresh'})
  }
  const invalid=await draft([{id:'m2',parent:'m1'}])
  assert.equal(invalid.state,'invalid')
  assert.deepEqual(json(storage.file)[STATE].profile,original)
  await run('organizationDraft',{op:'discard',draftId:invalid.id})

  const changes=[{id:'n1',name:'Studio',parent:'d1'},{id:'m2',team:'n1',parent:null}]
  let ready=await draft(changes)
  assert.equal(ready.state,'ready')
  assert.equal(ready.profileEdit,true)
  const save=()=>run('organizationDraft',{op:'apply',draftId:ready.id,ids:ready.rows.map(row=>row.id)})
  const prefsPath=join(external,'preferences.json')
  writeFileSync(prefsPath,JSON.stringify({version:1,theme:'paper'}))
  await assert.rejects(save())
  assert.deepEqual(json(storage.file)[STATE].profile.organization,original.organization)
  await run('organizationDraft',{op:'discard',draftId:ready.id})
  ready=await draft(changes)
  const count=events.length
  assert.equal(await save(),null)
  assert.deepEqual(events.slice(count),['board.changed'])
  const fresh=await run('read',{reuseRoster:true})
  const studio=fresh.organization.teams.find(team=>team.name==='Studio')
  assert.deepEqual(fresh.organization.members.b,{team:studio.id,parent:null})
  assert.equal(fresh.organizationDraft,null)
  const saved=json(storage.file)[STATE]
  assert.equal(saved.profile.organization.roles.find(role=>role.id==='two').team,studio.id)
  assert.deepEqual(saved.board.organization.members,{})
  assert.deepEqual(json(join(external,'organization.json')),original.organization)
  assert.equal((await worker(storage,local,undefined,{roster}).run('read')).organization.members.b.team,studio.id)
  writeFileSync(prefsPath,JSON.stringify({version:1,theme:'dusk'}))
  assert.equal((await run('read')).theme,'dusk')
  assert.equal((await run('read')).organization.members.b.team,studio.id)
  original.organization.teams[0].name='Renamed externally'
  writeFileSync(join(external,'organization.json'),JSON.stringify(original.organization))
  assert.equal((await run('read')).organization.members.b.team,'team')
})
test('CLI backup and staged restore survive restart, refuse overwrites and back up the previous target',async t=>{
  const {market,local,host,cli,data}=fixture(t)
  const path=join(data,'saved.json')
  const source=portableStore(host(local),local)
  await source.set('board.v1',{ownerName:'Portable',theme:'dusk'})
  cli('backup',path,'--local')
  assert.throws(()=>cli('backup',path,'--local'))
  assert.equal(unpack(json(path)).board.ownerName,'Portable')
  const target=host(market,{'board.v1':{ownerName:'Keep'}})
  assert.throws(()=>cli('restore',path,'--marketplace'))
  cli('restore',path,'--marketplace','--replace')
  assert.equal(JSON.parse(cli('backup-status','--marketplace')).pending,true)
  const restored=portableStore(target,market)
  assert.equal((await restored.get('board.v1')).ownerName,'Portable')
  const copy=readdirSync(market.recovery).find(n=>n.startsWith(marketKey+'.before-'))
  assert.equal(unpack(json(join(market.recovery,copy))).board.ownerName,'Keep')
  assert.equal(JSON.parse(cli('backup-status','--marketplace')).pending,false)
  const damaged=json(path)
  damaged.state.board.theme='paper'
  writeFileSync(path,JSON.stringify(damaged))
  assert.throws(()=>cli('restore',path,'--marketplace','--replace'))
  assert.equal((await portableStore(target,market).get('board.v1')).theme,'dusk')
})
test('an unlinked organization can save reporting without requiring departments or losing default routing',async t=>{
  const {market,local,host,data}=fixture(t)
  const storage=host(local)
  const store=portableStore(storage,local)
  const draft=await store.organizationProfile()
  const organization={version:1,teams:[],roles:[{id:'one',name:'One',reportsTo:null}]}
  await store.saveOrganizationProfile(draft.revision,{autoOwner:true},organization)
  const live=await worker(storage,local).run('read')
  assert.equal(live.profile,'default')
  assert.deepEqual(live.organization.members.a,{parent:null,team:'other'})
  const backup=join(data,'unlinked.json')
  exportBackup(backup,local)
  requestRestore(backup,market)
  const restored=await portableStore(host(market),market).organizationProfile()
  assert.deepEqual(restored.data.organization,organization)
  assert.equal(restored.config.state,'default')
})
test('a damaged staged file does not block startup or prevent a second restore',async t=>{
  const {market,local,host,data,cli}=fixture(t)
  const path=join(data,'saved.json')
  await portableStore(host(local),local).set('board.v1',{theme:'light'})
  exportBackup(path,local)
  const storage=host(market)
  await portableStore(storage,market).set('board.v1',{theme:'dusk'})
  requestRestore(path,market,true)
  writeFileSync(join(market.recovery,marketKey+'.pending.json'),'{')
  assert.equal((await portableStore(storage,market).get('board.v1')).theme,'dusk')
  const status=JSON.parse(cli('backup-status','--marketplace'))
  assert.equal(status.pending,false)
  assert.equal(status.skipped.length,1)
  mkdirSync(market.config,{recursive:true})
  writeFileSync(join(market.config,'source.json'),'{')
  requestRestore(path,market,true)
  assert.equal((await portableStore(storage,market).get('board.v1')).theme,'light')
})
test('target changes and failed native writes cannot destroy settings or apply a partial restore',async t=>{
  const {market,local,host,data}=fixture(t)
  const path=join(data,'saved.json')
  await portableStore(host(local),local).set('board.v1',{theme:'light'})
  exportBackup(path,local)
  const storage=host(market)
  const live=portableStore(storage,market)
  await live.set('board.v1',{theme:'classic'})
  requestRestore(path,market,true)
  await live.set('board.v1',{theme:'dusk'})
  assert.equal((await portableStore(storage,market).get('board.v1')).theme,'dusk')
  requestRestore(path,market,true)
  await assert.rejects(portableStore({...storage,set:async()=>{throw Error('quota')}},market).start())
  assert.equal(json(storage.file)[STATE].board.theme,'dusk')
  assert.equal((await portableStore(storage,market).get('board.v1')).theme,'light')
})
test('concurrent board and command updates survive in native storage and automatic backup',async t=>{
  const {local,host}=fixture(t)
  const storage=host(local)
  const store=portableStore(storage,local)
  const m=createMission({id:'parallel-12345',priority:'P3',due:'',goal:'Test',steps:[{botId:'a',task:'Work',after:0}]},bots)
  await Promise.all([store.set('board.v1',{theme:'paper'}),store.set('missions.v1',[m])])
  const state=json(storage.file)[STATE]
  assert.deepEqual(state.missions,[m])
  assert.equal(state.board.theme,'paper')
  assert.deepEqual(unpack(json(join(local.recovery,localKey+'.latest.json'))),state)
})
test('first handoff registers a dedicated sender only on missing workspace, never retries delivery',async t=>{
  const {market,host}=fixture(t)
  const handlers={},calls=[]
  const member={...bots[0],id:'a1349ede-332a-456a-a142-b871101643cd'}
  const orca={panels:{handle:(k,f)=>handlers[k]=f,post(){}},storage:host(market),
    host:{call:async()=>({workspaces:[]})},events:{on(){}}}
  let ready=false
  activate(orca,async(...args)=>{
    calls.push(args)
    if(args[0]==='bot')return {bots:[member]}
    if(args[0]==='agent')return {agents:[]}
    if(args[0]==='repo'){ready=true;return {}}
    if(args[0]==='terminal'&&args[1]==='create'&&ready)return {terminal:{handle:'term_test'}}
    if(args[1]==='close')return {}
    throw Object.assign(Error('absent'),{code:'selector_not_found'})
  },{bindings:()=>[],events:()=>[]},undefined,market)
  await handlers['board.read']()
  await assert.rejects(handlers['board.send']({kind:'dispatch',subject:'Sample',body:'Review',id:member.id},{}))
  assert.equal(calls.filter(c=>c[1]==='send').length,1)
  const sender=join(market.data,'team-pulse','Team Pulse Dispatch')
  assert.deepEqual(calls.filter(c=>c[0]==='repo'),[['repo','add','--path',sender,'--kind','folder']])
  assert.equal(calls.filter(c=>c[0]==='terminal'&&c[1]==='create').at(-1)[3],'path:'+sender)
  assert.equal(calls.at(-1)[1],'close')
})
