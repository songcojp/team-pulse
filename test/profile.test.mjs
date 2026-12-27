import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {initialProfile,loadProfile,source,readFiles,validate,fallback} from '../worker/profile.mjs'
import activate from '../worker/index.mjs'
import {reportingAfter,reportingTree} from '../worker/organization.mjs'
import {bind,presets} from '../worker/routes.mjs'
import {suggest} from '../src/planner.js'

const roster=[
  {id:'1',name:'Quill',agent:'local',model:'tiny',specialty:'Translation'},
  {id:'2',name:'North Star',agent:'studio',model:'large',specialty:'Research'}
]
test('profile initialization uses only the complete local roster even with paired namesakes',()=>{
  const bots=[{...roster[0],server:'paired'},...roster,{...roster[1],client:'paired'},
    {id:'remote',name:'Remote',hostId:'elsewhere'}]
  const profile=initialProfile({bots})
  assert.deepEqual(validate(profile).roles.map(r=>r.name),['Quill','North Star'])
  assert.throws(()=>initialProfile({bots,truncated:true}),/Roster unavailable/)
  assert.throws(()=>validate(initialProfile({bots:[...roster,{...roster[0],id:'3'}]})),/duplicate bot name/)
})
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
  assert.ok(clean.bots.every(b=>clean.organization.members[b.id].team==='other' && b.presets.length===2))
  assert.equal(suggest('Translate',roster)[0].botId,'')
  assert.equal(suggest('Translation of the notes',roster)[0].botId,'1')
  assert.equal(suggest('North Star: pick this up',roster)[0].botId,'2')
  assert.equal(suggest('Translation',roster.concat({...roster[0],id:'3'}))[0].botId,'')
  p=validate(config())
  const custom=await read()
  assert.equal(custom.language,'de')
  assert.equal(custom.ownerName,'Sam')
  assert.equal(custom.showCompleted,false)
  assert.deepEqual(custom.organization.teams.map(t=>t.depth),[0,1,0])
  assert.equal(custom.organization.members['1'].team,'words')
  assert.equal(custom.bots.find(b=>b.id==='2').presets.length,0)
  assert.deepEqual(suggest('Harbor;copy: more',roster,false,custom.planning).map(s=>s.botId),['1','1','2'])
  p=fallback('invalid')
  const invalid=await read()
  assert.ok(invalid.bots.every(b=>!b.presets.length && invalid.organization.members[b.id].team==='other'))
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

function withUnits(){
  const p=config()
  Object.assign(p.organization.roles[0],{title:'Editor',reportsTo:'lead'})
  p.organization.roles[1].reportsTo=null
  p.organization.units=[
    {id:'studio',name:'Studio',parent:'lead'},
    {id:'copydesk',name:'Copy desk',parent:'studio',members:['copy']},
    {id:'feed',kind:'source',name:'Incoming sources',parent:'lead'}
  ]
  return p
}
test('group and source nodes display only resolved lines without adding Bots or changing departments',async()=>{
  const profile=validate(withUnits())
  const live=await board(()=>profile)()
  const tree=reportingTree(roster,profile.roles,{},profile.units)
  assert.deepEqual(live.organization.units,tree.units)
  assert.deepEqual(tree.parents,{'1':'2','2':null})
  assert.deepEqual(tree.titles,{'1':'Editor'})
  assert.deepEqual(tree.units.map(u=>[u.id,u.parent,u.members,u.kind]),[
    ['unit:studio','2',[],'group'],['unit:copydesk','unit:studio',['1'],'group'],['unit:feed','2',[],'source']])
  assert.equal(live.bots.length,2)
  assert.equal(live.organization.members['1'].team,'words')
  const change={op:'move',id:'1',revision:tree.revision}
  assert.throws(()=>reportingAfter({...change,parent:'unit:studio'},tree,roster))
  const moved=reportingAfter({...change,parent:null},tree,roster)
  const after=reportingTree(roster,profile.roles,moved,profile.units)
  assert.deepEqual(after.units.map(u=>u.name),['Incoming sources'])
  const reset=reportingAfter({op:'reset',id:'1',revision:after.revision},after,roster,moved)
  assert.deepEqual(reportingTree(roster,profile.roles,reset,profile.units),tree)
  profile.units[0].name='New studio'
  assert.notEqual(reportingTree(roster,profile.roles,{},profile.units).revision,tree.revision)
})
test('unit validation rejects ambiguous parents, duplicates, cycles and conflicting managers',()=>{
  for(const mutate of [
    u=>u[0].parent='copydesk',u=>u[0].parent='feed',u=>u[0].parent='absent',
    u=>u[0].members=['copy'],u=>u[1].members=['lead'],u=>u[1].members=['absent'],
    u=>u[1].id='copy',u=>u[1].id='studio',u=>u[2].kind='manager',
    u=>u[2].members=['copy'],u=>u[2].name='',u=>u[2].url='example'
  ]){
    const p=withUnits()
    mutate(p.organization.units)
    assert.throws(()=>validate(p))
  }
})
test('an unavailable or ambiguous manager cannot be replaced by bulk initialization',()=>{
  const {roles,units}=validate(withUnits())
  for(const bots of [roster.slice(0,1),[...roster,{...roster[1],id:'3'}]]){
    const tree=reportingTree(bots,roles,{},units)
    assert.equal(tree.units,undefined)
    assert.deepEqual(reportingAfter({op:'initialize',revision:tree.revision},tree,bots),{})
  }
})
