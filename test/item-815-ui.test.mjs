import test from 'node:test'
import assert from 'node:assert/strict'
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

test('unknown IDs retain raw descriptions and sort between aliases and unbound',()=>{
  const tasks=[null,' google-ai-ultra/Z ','X','claude-opus-5-5','alpha'].map((model,id)=>({id,model}))
  assert.equal(resolve(tasks[1]).raw,'google-ai-ultra/Z')
  assert.deepEqual(counts(tasks),['Opus 1','alpha 1','X 1','Z 1','No model 1'])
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
