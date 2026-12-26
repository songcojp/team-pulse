import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {loadProfile,source,readFiles,validate,fallback} from '../worker/profile.mjs'
import activate from '../worker/index.mjs'
import {reportingAfter,reportingTree} from '../worker/organization.mjs'
import {bind,presets} from '../worker/routes.mjs'
import {suggest} from '../src/planner.js'

const roster=[
  {id:'1',name:'Quill',agent:'local',model:'tiny',specialty:'Translation'},
  {id:'2',name:'North Star',agent:'studio',model:'large',specialty:'Research'}
]
function config(){
  return {
    organization:{version:1,teams:[{id:'words',parent:'lab',name:'Writers'},{id:'lab',name:'Lab'}],
      roles:[{id:'copy',team:'words',name:'Quill'},{id:'lead',team:'lab',name:'North Star'}]},
    routing:{version:1,models:[{id:'big',label:'Big',agent:'studio',model:'large'}],allow:{copy:['big']}},
    projects:{version:1,rules:[{kind:'project',keywords:['Harbor'],role:'copy'}],reporter:'lead'},
    preferences:{version:1,ownerName:'Sam',language:'fr',showCompleted:false}
  }
}
function board(profile){
  const callbacks={}
  const host={storage:{get:async()=>({language:'de'})},panels:{handle:(k,f)=>callbacks[k]=f},
    events:{on(){}},host:{call:async()=>({workspaces:[]})}}
  activate(host,async cmd=>cmd==='bot'?{bots:roster}:{agents:[]},
    {bindings:b=>b,events:()=>[]},profile)
  return callbacks['board.read']
}
test('clean install, external profile reload and safe fallback use the same running worker',async()=>{
  let p=fallback()
  const read=board(()=>p)
  const clean=await read()
  assert.equal(clean.profile,'default')
  assert.ok(clean.bots.every(b=>b.team==='other' && b.presets.length===2))
  assert.equal(suggest('Translate',roster)[0].botId,'')
  assert.equal(suggest('Translation of the notes',roster)[0].botId,'1')
  assert.equal(suggest('North Star: pick this up',roster)[0].botId,'2')
  assert.equal(suggest('Translation',roster.concat({...roster[0],id:'3'}))[0].botId,'')
  p=validate(config())
  const custom=await read()
  assert.equal(custom.language,'de')
  assert.equal(custom.ownerName,'Sam')
  assert.equal(custom.showCompleted,false)
  assert.deepEqual(custom.teams.map(t=>t.depth),[0,1,0])
  assert.equal(custom.bots.find(b=>b.id==='1').team,'words')
  assert.equal(custom.bots.find(b=>b.id==='2').presets.length,0)
  assert.deepEqual(suggest('Harbor;copy: more',roster,false,custom.planning).map(s=>s.botId),['1','1','2'])
  p=fallback('invalid')
  assert.ok((await read()).bots.every(b=>!b.presets.length && b.team==='other'))
})
test('profile validation rejects cycles, untrusted settings, invalid model options and dangling references',()=>{
  for(const change of [
    p=>p.organization.teams[1].parent='words',p=>p.organization.roles[1].name='Quill',
    p=>p.organization.roles[0].reportsTo='missing',p=>p.organization.roles[0].reportsTo='copy',
    p=>{p.organization.roles[0].reportsTo='lead';p.organization.roles[1].reportsTo='copy'},
    p=>p.projects.reporter='missing',p=>p.routing.allow.copy=['missing'],
    p=>p.routing.models[0].model='--help',p=>p.projects.rules[0].role='missing',
    p=>p.preferences.pins=[],p=>p.routing.version=2,p=>p.projects.coordinator='constructor'
  ]){
    const data=config()
    change(data)
    assert.throws(()=>validate(data))
  }
})
test('profile relationships resolve exact unique names and local edits take precedence',()=>{
  const p=config()
  p.organization.roles[0].reportsTo='lead'
  p.organization.roles[1].reportsTo=null
  const {roles}=validate(p)
  const tree=reportingTree(roster,roles)
  assert.deepEqual(tree.parents,{'1':'2','2':null})
  assert.deepEqual(reportingTree(roster.slice(0,1),roles).parents,{})
  assert.deepEqual(reportingTree([...roster,{...roster[1],id:'3'}],roles).parents,{})
  assert.deepEqual(reportingAfter({op:'initialize',revision:tree.revision},tree,roster),{})
  assert.deepEqual(reportingTree(roster,roles,{'2':'1'}).parents,{'2':'1'})
  assert.deepEqual(reportingTree(roster,roles,{'1':false}).parents,{'2':null})
})
test('revalidate an edited allowlist and changed model at the point of switching',async()=>{
  const snapshot=await board(()=>validate(config()))()
  const request={id:'1',expectedModel:'tiny',preset:'big'}
  const calls=[]
  for(const change of [p=>p.routing.allow.copy=[],p=>p.routing.models[0].model='renamed',p=>p.routing.models[0].effort='high']){
    const data=config()
    change(data)
    await assert.rejects(bind(request,snapshot,async(...args)=>{
      calls.push(args[1]);return {bots:roster}
    },{bindings:b=>b},()=>validate(data)),/Binding changed/)
  }
  assert.deepEqual(calls,['list','list','list'])
  assert.deepEqual(presets(roster[0],fallback('invalid'),roster),[])
})
test('local CLI validates, links, exports, imports an independent copy and unlinks safely',t=>{
  const dir=mkdtempSync(join(tmpdir(),'pulse-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const cli=(...args)=>execFileSync(process.execPath,['scripts/profile.mjs',...args],{
    env:{...process.env,TEAM_PULSE_CONFIG_DIR:dir},stdio:'pipe'
  })
  assert.equal(loadProfile(dir).state,'default')
  cli('validate','examples/demo')
  cli('link','examples/demo')
  const exportDir=join(dir,'exported')
  cli('export',exportDir)
  assert.throws(()=>cli('export',exportDir))
  assert.deepEqual(readFiles(exportDir),readFiles('examples/demo'))
  cli('import',exportDir)
  writeFileSync(join(exportDir,'routing.json'),'{')
  assert.throws(()=>cli('link',exportDir))
  assert.equal(loadProfile(dir).state,'linked')
  writeFileSync(join(source(dir),'organization.json'),'{')
  assert.equal(loadProfile(dir).state,'invalid')
  cli('unlink')
  assert.equal(loadProfile(dir).state,'default')
})
