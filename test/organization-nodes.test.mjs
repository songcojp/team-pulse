import test from 'node:test'
import assert from 'node:assert/strict'
import {validate} from '../worker/profile.mjs'
import {botRows} from '../worker/data.mjs'
import {reportingTree} from '../worker/organization.mjs'
import {makeOrganizationDraft,normalizeProposal} from '../worker/organization-draft.mjs'
import {projectOrganizationProfile} from '../worker/organization-profile.mjs'

const names=['A','B','C']
function scenario(){
  const data={
    organization:{version:1,teams:[{id:'one',name:{en:'Studio','zh-CN':'工作室'}}],
      roles:names.map(name=>({id:name,name,team:'one',reportsTo:name==='A'?null:'A'}))},
    preferences:{version:1},routing:{version:1,models:[],allow:{}},projects:{version:1,rules:[]}
  }
  let prefs={language:'zh-CN'}
  function edit(...rows){
    const config=validate(data)
    const roster=names.map(name=>({id:'bot-'+name,name}))
    const bots=botRows(roster,prefs,config)
    const tree=reportingTree(bots,config.roles,prefs.reporting,config.units)
    const board={...config,bots,prefs,tree,rows:roster,schemaRevision:'rev',schemaProfile:{data}}
    const {draft,body}=makeOrganizationDraft(board,bots[0].id,[],false,undefined,{description:'Organize'})
    const reply={version:1,mode:'organization',token:draft.id,rows:rows.map(row=>({...row,reason:'Requested'}))}
    const changes=normalizeProposal([{kind:'message',role:'assistant',text:JSON.stringify(reply)}],draft,board)
    const result=projectOrganizationProfile(board,changes)
    data.organization=result.organization
    prefs=result.prefs
    return {...result,changes,context:JSON.parse(body.split('\n').at(-1))}
  }
  return {data,edit}
}

test('groups, empty leaves and sources support forward references and edit together',()=>{
  const {edit}=scenario()
  const first=edit({id:'g1',kind:'source',name:'Library',parent:'g2'},
    {id:'g2',kind:'group',name:'Design',parent:'m1',members:['m2']},
    {id:'g3',kind:'group',name:'Planning',parent:'m1'})
  assert.ok(first.preview.some(n=>n.kind==='group' && n.name==='Planning'))
  assert.ok(first.preview.some(n=>n.kind==='source' && n.name==='Library' && n.depth===3))
  const next=edit({id:'u2',rename:'Art',members:[]},{id:'u3',parent:'u2',members:['m2','m3']},
    {id:'u1',rename:'Files',parent:'u3'})
  assert.deepEqual(next.context.units.map(u=>u.key),['u1','u2','u3'])
  assert.equal(next.changes[1].toParent,'Art')
  assert.deepEqual(next.organization.units[2].members,['B','C'])
  const moved=edit({id:'u3',members:['m3']},{id:'u2',parent:'m2'},{id:'m3',parent:'m2'})
  assert.equal(moved.organization.units[1].parent,'B')
  assert.deepEqual(moved.organization.units[2].members,['C'])
  const deleted=edit({id:'u1',remove:true},{id:'u3',remove:true},{id:'u2',remove:true})
  assert.equal(deleted.organization.units.length,0)
  assert.equal(deleted.organization.roles[2].reportsTo,'B')
})

test('whole group moves preserve membership and individual reporting changes detach members',()=>{
  const {edit}=scenario()
  edit({id:'g1',kind:'group',name:'Delivery',parent:'m1',members:['m3']})
  const moved=edit({id:'u1',parent:'m2'},{id:'m3',parent:'m2'})
  assert.deepEqual(moved.organization.units[0].members,['C'])
  assert.deepEqual(edit({id:'m3',parent:false}).organization.units[0].members,[])
})

test('department rename preserves translations, optional fields clear, and removals respect dependencies',()=>{
  const {edit,data}=scenario()
  const renamed=edit({id:'d1',rename:'研发'},{id:'m3',title:'Designer'})
  assert.deepEqual(renamed.organization.teams[0].name,{en:'Studio','zh-CN':'研发'})
  assert.throws(()=>edit({id:'d1',remove:true}))
  assert.throws(()=>edit({id:'m1',remove:true}))
  data.projects.reporter='C'
  assert.throws(()=>edit({id:'m3',remove:true}))
  delete data.projects.reporter
  const cleared=edit({id:'m3',title:null,parent:false,team:null},{id:'m1',team:null},
    {id:'m2',team:null},{id:'d1',remove:true})
  assert.deepEqual(cleared.organization.roles[2],{id:'C',name:'C'})
  assert.equal(cleared.organization.teams.length,0)
  assert.equal(cleared.prefs.reporting['bot-C'],false)
  assert.equal(edit({id:'m3',remove:true}).organization.roles.length,2)
})

test('reject malformed or unsafe unit edits without mutating the original profile',()=>{
  const {edit,data}=scenario()
  edit({id:'g1',kind:'group',name:'Lab',parent:'m1',members:['m2']},
    {id:'g2',kind:'source',name:'Feed',parent:'g1'})
  const before=structuredClone(data)
  for(const row of [
    {id:'u1',remove:true},{id:'u1',parent:'u1'},{id:'u1',parent:'u2'},
    {id:'u2',members:['m3']},{id:'u1',members:['m2','m2']},{id:'u1',members:['m1']},
    {id:'u9',remove:true},{id:'m3',parent:'u1'},{id:'m2',remove:true,title:'Hidden'},
    {id:'g1',name:'lab',kind:'group',parent:'m1'},
    {id:'g1',name:'Test',kind:'group',parent:'m1',members:['m2']},
    {id:'g1',name:'Test',kind:'group',parent:'g2'}
  ])assert.throws(()=>edit(row),JSON.stringify(row))
  assert.deepEqual(data,before)
})
