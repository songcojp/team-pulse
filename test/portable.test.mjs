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
function worker(storage,paths,read){
  const handlers={},calls=[]
  const orca={panels:{handle:(key,fn)=>handlers[key]=fn,post(){}},storage,
    host:{call:async()=>({workspaces:[]})},events:{on(){}}}
  activate(orca,async(...a)=>{
    calls.push(a)
    if(a[0]==='bot' && a[1]==='list')return {bots}
    if(a[0]==='agent' && a[1]==='list')return {agents:[]}
    if(a[0]==='plugin')return {}
    if(read)return read(...a)
    throw Error('unexpected side effect')
  },{bindings:()=>bots,events:()=>[]},undefined,paths)
  return {calls,run:(name,input)=>handlers['board.'+name](input)}
}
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
test('first handoff opens the packaged dashboard only on missing workspace, never retries delivery',async t=>{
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
    if(args[0]==='plugin'){ready=true;return {}}
    if(args[0]==='terminal'&&args[1]==='create'&&ready)return {terminal:{handle:'term_test'}}
    if(args[1]==='close')return {}
    throw Object.assign(Error('absent'),{code:'selector_not_found'})
  },{bindings:()=>[],events:()=>[]},undefined,market)
  await handlers['board.read']()
  await assert.rejects(handlers['board.send']({kind:'dispatch',subject:'Sample',body:'Review',id:member.id},{}))
  assert.equal(calls.filter(c=>c[1]==='send').length,1)
  assert.equal(calls.filter(c=>c[0]==='plugin'&&c[2]===marketKey).length,1)
  assert.equal(calls.at(-1)[1],'close')
})
