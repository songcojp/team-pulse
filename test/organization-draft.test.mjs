import test from 'node:test'
import assert from 'node:assert/strict'
import {applyOrganizationDraft,changeOrganizationDraft,makeOrganizationDraft,normalizeProposal,organizationTeams} from '../worker/organization-draft.mjs'
import {reportingTree} from '../worker/organization.mjs'

const ids=['00000000-0000-4444-8888-000000000001','00000000-0000-4444-8888-000000000002','00000000-0000-4444-8888-000000000003']
const roster=[{name:'Builder',team:'other'},{name:'Coordinator',team:'delivery'},{name:'Designer',team:'other'}]
  .map((bot,i)=>({...bot,id:ids[i],agent:'codex',specialty:'Example role'}))
const groups=[{id:'delivery',name:'Delivery'},{id:'other'}]
const roles=[{id:'coordinator',name:'Coordinator',team:'delivery',reportsTo:null}]
const signals=[{sender:ids[1],recipient:ids[0],handoffs:3,collaborations:2,body:'private history'}]
const board=(prefs={})=>({prefs,bots:roster,roles,teams:organizationTeams({teams:groups},prefs),tree:reportingTree(roster,roles,prefs.reporting)})
const reply=(token,rows)=>[{kind:'message',role:'assistant',text:`\`\`\`json\n${JSON.stringify({token,rows})}\n\`\`\``}]

test('proposal uses stable aliases, existing groups and counts without leaking history',()=>{
  const b=board()
  const {draft,body}=makeOrganizationDraft(b,ids[1],signals,true,'test')
  assert.match(body,/"m2","m1",3,2/)
  assert.doesNotMatch(body,/private history|00000000-0000-4444/)
  const rows=normalizeProposal(reply('test',[
    {id:'m1',team:'d1',parent:'m2',reason:'Repeated delivery handoffs and role'},
    {id:'m3',team:'Creative',reason:'Design responsibility'}
  ]),draft,b)
  assert.deepEqual(rows[0],{id:ids[0],team:'delivery',teamLabel:'Delivery',parent:ids[1],
    signals:5,reason:'Repeated delivery handoffs and role'})
  const ready={...draft,state:'ready',rows}
  const selected=applyOrganizationDraft(ready,[ids[2]],b)
  assert.equal(selected.organizationTeams[0].name,'Creative')
  assert.equal(selected.moves[ids[2]],selected.organizationTeams[0].id)
  assert.equal(selected.organizationDraft,null)
  assert.deepEqual(selected.reporting,{})
  const both=applyOrganizationDraft(ready,[ids[0],ids[2]],b)
  assert.deepEqual(reportingTree(roster,roles,both.reporting).parents,{[ids[0]]:ids[1],[ids[1]]:null})
  assert.throws(()=>applyOrganizationDraft(ready,[ids[0]],board({reporting:{[ids[0]]:false}})))
})

test('unknown IDs, fabricated token, existing assignments and cycles cannot be applied',()=>{
  const b=board()
  const {draft}=makeOrganizationDraft(b,ids[1],signals,true,'test')
  const reason='Role evidence'
  for(const rows of [
    [{id:'m4',parent:null,reason}], [{id:'m1',parent:'m9',reason}], [{id:'m1',team:'d9',reason}],
    [{id:'m2',team:'Creative',reason}], [{id:'m2',parent:'m1',reason}],
    [{id:'m1',parent:'m3',reason},{id:'m3',parent:'m1',reason}],
    [{id:'m1',parent:'m1',reason}]
  ]) assert.throws(()=>normalizeProposal(reply('test',rows),draft,b))
  assert.throws(()=>normalizeProposal(reply('other',[]),draft,b))
  assert.deepEqual(normalizeProposal(reply('test',[]),draft,b),[])
})

test('organization setup can choose a local helper automatically or use an explicit Bot',async()=>{
  const current={...board(),planning:{coordinator:'coordinator',names:{coordinator:'Coordinator'}}}
  const sent=[]
  const read=async (...args)=>{
    switch(args.slice(0,2).join(' ')) {
      case 'bot list':return {bots:current.bots}
      case 'terminal create':return {terminal:{handle:'term_example'}}
      case 'orchestration send':sent.push(args[args.indexOf('--to')+1]);return true
      case 'terminal close':return true
      default:throw Error('Unexpected command')
    }
  }
  let saved
  const request={op:'start',description:'Review the organization-wide reporting structure.'}
  const run=(fields={})=>changeOrganizationDraft({...request,...fields},current,{},read,async prefs=>{saved=prefs})
  const automatic=await run()
  assert.equal(automatic.botId,ids[1])
  assert.equal(automatic.automatic,true)
  assert.equal(saved.organizationDraft.automatic,true)
  assert.equal(automatic.state,'pending')
  assert.equal((await run({botId:ids[2]})).automatic,undefined)
  current.bots=roster.map(bot=>({...bot,paused:bot.id===ids[1]}))
  assert.equal((await run()).botId,ids[0])
  await assert.rejects(run({botId:ids[1]}),/Bot unavailable/)
  current.bots=current.bots.map(bot=>({...bot,paused:true}))
  await assert.rejects(run(),/Bot unavailable/)
  assert.deepEqual(sent,[`bot:${ids[1]}`,`bot:${ids[2]}`,`bot:${ids[0]}`])
})

test('an unconfirmed send stays recoverable and only its dedicated Bot chat supplies a draft',async()=>{
  let prefs={},sendCount=0,chatOwner=false,answer=[]
  const calls=[]
  const chatId='00000000-0000-4444-8888-000000000004'
  const m={bindings:bots=>bots,organizationSignals:()=>signals,organizationChat:subject=>{
    assert.equal(subject,prefs.organizationDraft.subject)
    return chatId
  }}
  const read=async (...args)=>{
    calls.push(args.slice(0,2).join(' '))
    switch(calls.at(-1)) {
      case 'bot list':return {bots:roster}
      case 'terminal create':return {terminal:{handle:'term_example'}}
      case 'orchestration send':sendCount++;throw Error('Unconfirmed')
      case 'terminal close':return true
      case 'bot chats':return {bot:'Coordinator',chats:[{id:chatId,home:!chatOwner}]}
      case 'agent read':return {orcaSessionId:chatId,state:'done',entries:answer}
      default:throw Error('Unexpected command')
    }
  }
  const run=input=>changeOrganizationDraft(input,board(prefs),m,read,async next=>{prefs=next})
  const draft=await run({op:'start',botId:ids[1]})
  assert.equal(draft.state,'unknown')
  assert.equal(sendCount,1)
  assert.equal(prefs.reporting,undefined)
  await assert.rejects(run({op:'start',botId:ids[1]}))
  await assert.rejects(run({op:'refresh'}))
  assert.ok(!calls.includes('agent read'))
  chatOwner=true
  answer=reply(draft.id,[{id:'m1',team:'d1',parent:'m2',reason:'Delivery evidence'}])
  const ready=await run({op:'refresh'})
  assert.equal(ready.state,'ready')
  assert.equal(prefs.reporting,undefined)
  assert.equal(await run({op:'apply',draftId:draft.id,ids:[ids[0]]}),null)
  assert.deepEqual(prefs.reporting,{[ids[0]]:ids[1]})
  assert.equal(sendCount,1)
})

test('a project handoff cannot displace a shared role, even when its manager is absent',()=>{
  const b=board()
  b.roles=[...roles,{id:'builder',name:'Builder',reportsTo:'coordinator'}]
  const units=[{id:'pool',kind:'group',name:'Shared pool',parent:'coordinator',manager:'coordinator',members:['builder']},
    {id:'source',kind:'source',name:'Private intake',parent:'coordinator',manager:'coordinator',members:[]}]
  for(const present of [true,false]){
    if(!present)b.bots=b.bots.filter(bot=>bot.id!==ids[1])
    b.tree=reportingTree(b.bots,b.roles,{},units)
    const {draft,body}=makeOrganizationDraft(b,ids[0],[{...signals[0],sender:ids[2]}],true,'test')
    if(present)assert.match(body,/Shared pool/)
    assert.doesNotMatch(body,/Private intake/)
    assert.throws(()=>normalizeProposal(reply('test',[{id:'m1',parent:present?'m3':'m2',reason:'Frequent dispatches'}]),draft,b))
  }
})
