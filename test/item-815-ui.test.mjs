import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {distinctTasks,resolveModel,usage,loadZoom,saveZoom,zoomKey} from '../src/models.js'
import {words} from '../src/i18n.js'

const canonical = {
  'gpt-6.3-astra':'Astra','gpt-6.2-sol':'Sol','gemini-pro-orchestrator-neon':'NEO',
  'gemini-pro-orchestrator':'Carbon','google-ai-ultra/gemini-4-carbon':'PiCarbon',
  'google-ai-ultra/gemini-4-neon':'PiNeon','claude-sonnet-5-5':'Sonnet','claude-opus-5-5':'Opus'
}
const resolve = task=>resolveModel(task,words.en.noModel)
function counts(tasks) {
  const rows = distinctTasks(tasks)
  const buckets = usage(rows,words.en.noModel)
  assert.equal(buckets.reduce((total,b)=>total+b.count,0),rows.length)
  return buckets.map(b=>b.name+' '+b.count)
}

test('exact V5.2 aliases in display order across ten distinct tasks',()=>{
  const tasks = [null,' X ',...Object.keys(canonical)].reverse().map((model,id)=>({model,id}))
  assert.deepEqual(counts(tasks),[...Object.values(canonical),'X','No model'].map(name=>name+' 1'))
  for (const [model,name] of Object.entries(canonical)) assert.equal(resolve({model}).name,name)
  assert.equal(resolve({model:'gemini-4-carbon'}).name,'PiCarbon')
  assert.equal(resolve({model:'gemini-4-neon'}).name,'PiNeon')
  assert.equal(resolve({model:'gemini-pro-orchestrator-neon-extra'}).name,'gemini-pro-orchestrator-neon-extra')
  assert.equal(resolve({model:'GPT-6.3-ASTRA'}).name,'GPT-6.3-ASTRA')
})

test('composite fallback is explicit and takes no binding from bare agents or bot defaults',()=>{
  const agent='pi/google-ai-ultra/gemini-4-carbon'
  assert.deepEqual(resolve({agent,model:'  '}),{agent:'pi',name:'PiCarbon',raw:agent.slice(3),rank:4})
  assert.equal(resolve({agent,model:'gpt-6.2-sol'}).name,'Sol')
  assert.equal(resolve({agent,model:'noModel'}).name,'No model')
  for(const agent of ['pi','codex','antigravity','gpt-6.3-astra'])
    for(const model of [undefined,null,'','  ','noModel'])
      assert.equal(resolve({agent,model,bot:{model:'gpt-6.3-astra'}}).name,'No model')
  assert.equal(resolveModel({},words['zh-CN'].noModel).name,'未绑定模型')
})

test('unknown IDs retain verbatim trimmed names and sort between aliases and unbound',()=>{
  const tasks=[null,' google-ai-ultra/Z ','X','claude-opus-5-5','alpha'].map((model,id)=>({id,model}))
  assert.deepEqual(resolve(tasks[1]),{agent:'',raw:'google-ai-ultra/Z',name:'google-ai-ultra/Z',rank:8})
  assert.deepEqual(counts(tasks),['Opus 1','alpha 1','google-ai-ultra/Z 1','X 1','No model 1'])
})

test('distinct unmapped provider-prefixed IDs never collide and only runtime agents split',()=>{
  const three=[' X ',' google-ai-ultra/X ',' google-ai-ultra/Y '].map((model,id)=>({id:'u'+id,model}))
  assert.deepEqual(three.map(t=>resolve(t).name),['X','google-ai-ultra/X','google-ai-ultra/Y'])
  assert.deepEqual(counts(three),['google-ai-ultra/X 1','google-ai-ultra/Y 1','X 1'])
  assert.deepEqual(resolve({agent:'pi/google-ai-ultra/X',model:' '}),
    {agent:'pi',raw:'google-ai-ultra/X',name:'google-ai-ultra/X',rank:8})
  assert.deepEqual(resolve({agent:'codex/openai/custom-1',model:''}),
    {agent:'codex',raw:'openai/custom-1',name:'openai/custom-1',rank:8})
  assert.deepEqual(resolve({agent:'antigravity/claude-sonnet-5-5'}),
    {agent:'antigravity',raw:'claude-sonnet-5-5',name:'Sonnet',rank:6})
  assert.deepEqual(resolve({agent:'pi/noModel',model:''}),
    {agent:'pi',raw:'',name:'No model',rank:9})
  for(const agent of ['google-ai-ultra/X','google-ai-ultra/gemini-4-carbon','other/gpt-6.3-astra'])
    assert.deepEqual(resolve({agent,model:'  '}),{agent,raw:'',name:'No model',rank:9})
  assert.deepEqual(resolve({agent:'pi/google-ai-ultra/gemini-4-carbon',model:' google-ai-ultra/X '}),
    {agent:'pi/google-ai-ultra/gemini-4-carbon',raw:'google-ai-ultra/X',name:'google-ai-ultra/X',rank:8})
})

test('Red and Blue reconcile child matches, completion, mirrors and updates',()=>{
  const a={id:'A',team:'Red',model:'gpt-6.3-astra'}
  const b={id:'B',team:'Red',parent:'A',model:'gemini-4-carbon'}
  const rows=[a,b,{id:'C',team:'Red'},{...a,id:'D',done:true},{id:'E',team:'Blue',model:'X'},{...b}]
  const open=rows.filter(row=>!row.done)
  assert.deepEqual(counts(open),['Astra 1','PiCarbon 1','X 1','No model 1'])
  assert.deepEqual(counts(open.filter(r=>r.team==='Red')),['Astra 1','PiCarbon 1','No model 1'])
  assert.deepEqual(counts(rows.filter(r=>r.team==='Red')),['Astra 2','PiCarbon 1','No model 1'])
  assert.deepEqual(counts(rows.filter(r=>r.id==='B')),['PiCarbon 1'])
  b.model='gpt-6.2-sol'
  assert.deepEqual(counts(open),['Astra 1','Sol 1','X 1','No model 1'])
})

test('workspace and profile preferences restore the exact scale and clear on unlock',()=>{
  const db=new Map()
  const host={localStorage:{setItem:(k,v)=>db.set(k,v),getItem:k=>db.get(k),removeItem:k=>db.delete(k)}}
  const key=zoomKey({workspaceId:'one',profileId:'red'})
  const scale=1.234567890123
  saveZoom(key,true,scale,host)
  assert.equal(loadZoom(key,host),scale)
  assert.equal(loadZoom(zoomKey({workspaceId:'two',profileId:'red'}),host),null)
  assert.equal(loadZoom(zoomKey({workspaceId:'one',profileId:'blue'}),host),null)
  saveZoom(key,false,scale,host)
  assert.equal(db.size,0)
  for(const value of ['{','null','{}',...[0,-1,.001,3,'1',true].map(scale=>JSON.stringify({locked:true,scale}))]){
    db.set(key,value)
    assert.equal(loadZoom(key,host),null)
  }
})

test('opaque origin and quota failures leave lock controls usable',()=>{
  const denied=()=>{throw Error('denied')}
  for(const host of [{get localStorage(){return denied()}},{localStorage:{getItem:denied,setItem:denied,removeItem:denied}}]){
    assert.equal(loadZoom('key',host),null)
    saveZoom('key',true,1,host)
    saveZoom('key',false,1,host)
  }
})

test('Stage C CSS and hint sizing stack contracts hold in source templates',()=>{
  const html=readFileSync('src/index.html','utf8')
  const ui=readFileSync('src/ui.js','utf8')
  assert.match(html,/<span id="hint" role="status"><\/span>/)
  assert.match(html,/#hint\{[^}]*display:inline-grid/)
  assert.match(html,/#hint>\.hintLine\{grid-area:1\/1\}/)
  assert.match(html,/#hint>\.hintReserve\{visibility:hidden;pointer-events:none/)
  assert.match(ui,/hintReserve[\s\S]*?aria-hidden="true"/)
  assert.match(html,/#graphBar\{padding:8px 10px\}/)
  assert.match(html,/:is\(\.title,#graphBar,#feedHeading\) :focus-visible,[^{]*\{[^}]*outline:2px solid var\(--mint\);outline-offset:2px/)
  assert.match(html,/@media\(pointer:coarse\)\{[\s\S]*?#graphBar :is\(button,select\),#feedHeading :is\(button,select,\.switch\),#team\{\s*min-width:44px;min-height:44px/)
  assert.match(html,/:is\(#zoomOut,#zoomLevel,#zoomIn,#fit,#zoomLock\):disabled[\s\S]*?opacity:1;cursor:not-allowed/)
  assert.match(html,/\.binding\{[^}]*font-size:12px;line-height:16px;font-weight:500;font-variant-numeric:tabular-nums/)
})

function pairCounts(tasks,noModel=words.en.noModel) {
  const rows = distinctTasks(tasks)
  const buckets = usage(rows,noModel)
  assert.equal(buckets.reduce((total,b)=>total+b.count,0),rows.length)
  return buckets.map(b=>[b.agent,b.name].filter(Boolean).join(' · ')+' '+b.count)
}

test('Item 822: multi-agent same-model disambiguation orders named agents before unbound agent',()=>{
  const carbon = [
    {id:'c1',agent:'',model:'gemini-pro-orchestrator'},
    {id:'c2',agent:'pi',model:'gemini-pro-orchestrator'},
    {id:'c3',agent:'antigravity',model:'gemini-pro-orchestrator'}
  ]
  assert.deepEqual(pairCounts(carbon),['antigravity · Carbon 1','pi · Carbon 1','Carbon 1'])
  const sonnet = [
    {id:'s1',agent:'claude',model:'claude-sonnet-5-5'},
    {id:'s2',agent:'antigravity',model:'claude-sonnet-5-5'}
  ]
  assert.deepEqual(pairCounts(sonnet),['antigravity · Sonnet 1','claude · Sonnet 1'])
})

test('Item 822: multiple raw IDs merge under the same agent and canonical model',()=>{
  const rows = [
    {id:'p1',agent:'pi',model:'google-ai-ultra/gemini-4-carbon'},
    {id:'p2',agent:'pi',model:'gemini-4-carbon'},
    {id:'a1',agent:'antigravity',model:'gemini-4-carbon'}
  ]
  const buckets = usage(distinctTasks(rows),words.en.noModel)
  assert.deepEqual(
    buckets.map(b=>[b.agent,b.name].filter(Boolean).join(' · ')+' '+b.count),
    ['antigravity · PiCarbon 1','pi · PiCarbon 2']
  )
  assert.deepEqual([...buckets[0].ids].sort((a,b)=>a.localeCompare(b,'en')),['gemini-4-carbon'])
  assert.deepEqual([...buckets[1].ids].sort((a,b)=>a.localeCompare(b,'en')),['gemini-4-carbon','google-ai-ultra/gemini-4-carbon'])
})

test('Item 822: unbound models stay distinct per agent in en and zh-CN',()=>{
  const rows = [
    {id:'u1',agent:'',model:''},
    {id:'u2',agent:'codex',model:null},
    {id:'u3',agent:'antigravity',model:'noModel'}
  ]
  assert.deepEqual(pairCounts(rows,words.en.noModel),['antigravity · No model 1','codex · No model 1','No model 1'])
  assert.deepEqual(pairCounts(rows,words['zh-CN'].noModel),['antigravity · 未绑定模型 1','codex · 未绑定模型 1','未绑定模型 1'])
})

test('Item 822: Song-JP 210-task and 13-open-task ordering and sum invariance',()=>{
  let nextId = 0
  const make = (count,openCount,agent,model)=>Array.from({length:count},(_,i)=>({
    id:'t'+(++nextId),agent,model,state:i<openCount?'working':'done'
  }))
  const all210 = [
    ...make(39,0,'pi','google-ai-ultra/gemini-4-carbon'),
    ...make(55,8,'antigravity','gemini-pro-orchestrator'),
    ...make(40,3,'antigravity','gemini-pro-orchestrator-neon'),
    ...make(1,0,'codex','gpt-6.2-sol'),
    ...make(75,2,'codex','gpt-6.3-astra')
  ]
  assert.equal(all210.length,210)
  assert.deepEqual(pairCounts(all210),[
    'codex · Astra 75',
    'codex · Sol 1',
    'antigravity · NEO 40',
    'antigravity · Carbon 55',
    'pi · PiCarbon 39'
  ])
  const open13 = all210.filter(t=>t.state!=='done')
  assert.equal(open13.length,13)
  assert.deepEqual(pairCounts(open13),[
    'codex · Astra 2',
    'antigravity · NEO 3',
    'antigravity · Carbon 8'
  ])
})

test('Item 822: source templates include pair truncation, popup wrapping, zero-fit summary, and forced-colors rules',()=>{
  const html=readFileSync('src/index.html','utf8')
  const ui=readFileSync('src/ui.js','utf8')
  assert.match(html,/\.pairName\{display:inline-flex;align-items:center;min-inline-size:0\}/)
  assert.match(html,/\.pairName \.agentName\{max-inline-size:16ch;overflow:hidden;text-overflow:ellipsis\}/)
  assert.match(html,/#modelPopup \.pairName\{display:block;flex:1 1 auto;min-inline-size:0;overflow-wrap:anywhere\}/)
  assert.match(html,/#modelPopup \.pairName \.agentName\{max-inline-size:none;overflow:visible;text-overflow:clip\}/)
  assert.match(html,/@media\(forced-colors:active\)\{[\s\S]*?#modelPopup\{border:1px solid CanvasText\}[\s\S]*?#modelMore\[aria-expanded=true\]\{outline:2px solid Highlight\}/)
  assert.match(ui,/measureSummary/)
  assert.match(ui,/take===0/)
  assert.match(ui,/class="pairName"/)
  assert.match(ui,/class="agentName"/)
  assert.match(ui,/class="modelName"/)
})
