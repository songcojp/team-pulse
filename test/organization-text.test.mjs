import test from 'node:test'
import assert from 'node:assert/strict'
import {readFiles,validate} from '../worker/profile.mjs'
import {botRows} from '../worker/data.mjs'
import {reportingTree} from '../worker/organization.mjs'
import {makeOrganizationDraft,normalizeProposal,applyOrganizationDraft,organizationTeams,
  changeOrganizationDraft,publicOrganizationDraft} from '../worker/organization-draft.mjs'
import {projectText} from '../worker/organization-text.mjs'

const profile=validate(readFiles('examples/demo'))
const roster=profile.roles.map((role,i)=>({id:'bot-'+(i+1),name:role.name,specialty:'PRIVATE'}))
function state(prefs={language:'zh-CN'}){
  const teams=organizationTeams(profile,prefs)
  const bots=botRows(roster,prefs,{...profile,teams})
  const tree=reportingTree(bots,profile.roles,prefs.reporting,profile.units)
  return {bots,teams,roles:profile.roles,units:profile.units,prefs,tree}
}
function request(board,mode,description='指定调整') {
  return makeOrganizationDraft(board,board.bots[0].id,[],false,'draft',{mode,description})
}
function proposal(board,mode,rows,extra={}) {
  const {draft}=request(board,mode)
  const entries=[{kind:'message',role:'assistant',text:JSON.stringify({version:1,token:draft.id,mode,
    rows:rows.map(row=>({reason:'explicit instruction',...row})),...extra})}]
  return {...draft,state:'ready',rows:normalizeProposal(entries,draft,board)}
}
const apply=(draft,b)=>applyOrganizationDraft(draft,draft.rows.map(row=>row.id),b)
test('text modes use a narrow roster and reject malformed requests before sending',async()=>{
  const b=state()
  const {body}=request(b,'reporting','用数字识别岗位')
  assert.match(body,/用数字识别岗位/)
  const context=JSON.parse(body.split('\n\n').at(-1))
  assert.equal(context.members.find(m=>m.name.startsWith('00 ')).manager,'owner')
  assert.equal(context.members.find(m=>m.name.startsWith('41 ')).manager,'unassigned')
  assert.doesNotMatch(body,/PRIVATE|bot-1|handoffs|collaborations/)
  let calls=0
  for(const [mode,description] of [['other','x'],['reporting',' '],['departments','a'.repeat(4001)],['auto','text']]){
    await assert.rejects(changeOrganizationDraft({op:'start',botId:b.bots[0].id,mode,description},b,{},
      async()=>calls++,async()=>calls++))
  }
  assert.equal(calls,0)
})
test('reporting can replace existing lines as a single reviewed edit without changing departments',()=>{
  const b=state({moves:{'bot-1':'eng'},reporting:{'bot-2':'bot-1'},pins:['task']})
  const d=proposal(b,'reporting',[{id:'m1',parent:'m2'},{id:'m2',parent:null}])
  const {preview}=projectText(d,b)
  assert.equal(preview.filter(n=>n.changed).length,2)
  assert.equal(preview.filter(n=>n.kind==='bot').length,b.bots.length)
  assert.throws(()=>applyOrganizationDraft(d,[d.rows[0].id],b))
  const next=apply(d,b)
  assert.equal(next.chartView,'reporting')
  assert.deepEqual(next.moves,b.prefs.moves)
  assert.deepEqual(next.pins,b.prefs.pins)
  assert.equal(state(next).tree.parents['bot-1'],'bot-2')
  assert.equal(state(next).tree.parents['bot-2'],null)
  assert.equal(b.tree.parents['bot-2'],'bot-1')
  assert.equal(publicOrganizationDraft(d,state(next)).state,'invalid')
  assert.throws(()=>apply(d,state(next)))
})
test('nested departments, forward references, moving an existing branch, and persistence preserve reporting',()=>{
  const b=state({reporting:{'bot-2':null}})
  const d=proposal(b,'departments',[
    {id:'m1',team:'n2'},{id:'n2',name:'Editors',parent:'n1'},
    {id:'d2',parent:'n1'},{id:'n1',name:'Studio',parent:'d1'}])
  assert.equal(d.rows[2].toParent,'Studio')
  const {preview}=projectText(d,b)
  assert.equal(preview.find(n=>n.name==='Editors').depth,3)
  assert.equal(preview.find(n=>n.name===b.bots[0].name).depth,4)
  assert.equal(preview.filter(n=>n.changed).length,4)
  assert.throws(()=>applyOrganizationDraft(d,[d.rows[0].id],b))
  const updated=state(JSON.parse(JSON.stringify(apply(d,b))))
  assert.deepEqual(updated.tree,b.tree)
  assert.equal(updated.prefs.chartView,'departments')
  assert.equal(updated.teams.find(t=>t.id==='eng').depth,2)
  assert.equal(updated.teams.find(t=>t.id===updated.bots[0].team).name,'Editors')
  assert.equal(b.teams.find(t=>t.id==='eng').depth,0)
  const unnest=proposal(updated,'departments',[{id:'d2',parent:null}])
  assert.equal(state(apply(unnest,updated)).teams.find(t=>t.name==='Studio').depth,0)
})
test('schema and graph checks reject cross-mode edits, unknown IDs, duplicates, cycles and excessive depth',()=>{
  const b=state()
  for(const rows of [
    [{id:'m1',parent:'m2'}],[{id:'m1',parent:'m99'}],[{id:'m1',team:'d1'}],
    [{id:'m1',parent:null,team:'d1'}],[{id:'m1',parent:null},{id:'m1',parent:'m2'}],
    [{id:'m1',parent:'m1'}],[{id:'m1',parent:null,reason:''}]
  ])assert.throws(()=>proposal(b,'reporting',rows))
  for(const rows of [
    [{id:'m1',parent:null}],[{id:'m1',team:'n1'}],[{id:'n1',name:'New',parent:'n1'}],
    [{id:'d1',parent:'d2'},{id:'d2',parent:'d1'}],[{id:'d1',parent:null,name:'Wrong'}],
    [{id:'n1',parent:null,name:'New'},{id:'n2',parent:null,name:'NEW'}],
    Array.from({length:10},(_,i)=>({id:'n'+(i+1),parent:i?'n'+i:null,name:'Layer '+i}))
  ])assert.throws(()=>proposal(b,'departments',rows))
  for(const bad of [{version:2},{token:'fake'},{mode:'departments'},{extra:true}])
    assert.throws(()=>proposal(b,'reporting',[],bad))
})
test('text setup skips signal queries, persists a reviewable preview, and requires an exact confirmation',async()=>{
  let prefs={},entries=[],reads=0
  const botId='00000000-0000-4444-8888-000000000001'
  const bot={id:botId,name:'Editor',team:'other'}
  const getBoard=()=>({prefs,roles:[],teams:[{id:'other'}],bots:[bot],tree:reportingTree([bot],[],prefs.reporting)})
  const metadata={bindings(){reads++},organizationChat:()=> 'review'}
  const read=async (...args)=>{
    switch(args.slice(0,2).join(' ')){
      case 'bot list':return {bots:[bot]}
      case 'terminal create':return {terminal:{handle:'term_test'}}
      case 'terminal close':return {}
      case 'orchestration send':return {}
      case 'bot chats':return {bot:bot.name,chats:[{id:'review'}]}
      case 'agent read':return {orcaSessionId:'review',state:'done',entries}
      default:throw Error('Unexpected call')
    }
  }
  const run=input=>changeOrganizationDraft(input,getBoard(),metadata,read,async p=>{prefs=structuredClone(p)})
  const mode='departments',description='成立内容组，编辑加入该组。'
  const d=await run({op:'start',botId,mode,description})
  assert.equal(d.state,'pending')
  assert.equal(reads,0)
  entries=[{kind:'message',role:'assistant',text:JSON.stringify({version:1,token:d.id,mode,
    rows:[{id:'n1',name:'内容组',parent:null,reason:'成立内容组'},{id:'m1',team:'n1',reason:'加入'}]})}]
  const ready=await run({op:'refresh'})
  assert.deepEqual(ready.preview.map(n=>n.name),['','内容组','Editor'])
  assert.deepEqual(ready,publicOrganizationDraft(prefs.organizationDraft,getBoard()))
  assert.equal(ready.description,description)
  assert.equal(prefs.moves,undefined)
  const confirm={op:'apply',draftId:d.id,ids:ready.rows.map(r=>r.id)}
  await assert.rejects(run({...confirm,ids:[botId]}))
  await assert.rejects(run({...confirm,draftId:'other'}))
  assert.equal(await run(confirm),null)
  assert.equal(prefs.organizationTeams[0].id,prefs.moves[botId])
  assert.equal(prefs.organizationDraft,null)
})

test('root teams remain valid Orca JSON after promotion or a missing parent',()=>{
  for(const prefs of [{},{organizationParents:{eng:null}},{organizationParents:{eng:'missing'}}]){
    const {teams}=state(prefs)
    assert.deepEqual(teams,JSON.parse(JSON.stringify(teams)))
    assert.ok(!Object.hasOwn(teams.find(t=>t.id==='eng'),'parent'))
  }
})
