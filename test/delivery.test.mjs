import test from 'node:test'
import assert from 'node:assert/strict'
import {sendToBot,openChat} from '../worker/delivery.mjs'
import {settings} from '../worker/data.mjs'
import activate from '../worker/index.mjs'
import {fallback} from '../worker/profile.mjs'

const bot={id:'dc820162-7e52-4639-867d-754ebfee22a1',agent:'codex',name:'10 Cloudleaf Mobile'}
const home={home:true,id:'d5f62576-3768-492c-a8f7-2f07b666906d'}
const board={bots:[bot]}
const body='第一行\n--now "x" $env:TEST \u0060cmd\u0060'
const task={id:bot.id,kind:'dispatch',subject:'--chat new',body}
const message={...task,kind:'message',subject:''}
function fixture({bots=[bot],chats=[home],send}={}) {
  const calls=[]
  async function read(...args){
    calls.push(args)
    const method=args.slice(0,2).join(' ')
    if(method==='bot list')return {bots}
    if(method==='bot chats'&&args[2]==='open')return {bot:bot.name,chatId:args[3],focused:true}
    if(method==='bot chats')return {bot:bot.name,chats}
    if(method==='terminal create')return {terminal:{handle:'term_pulse'}}
    if(method==='terminal close')return {}
    return send?.()
  }
  return {calls,read}
}
test('dispatch has a fresh isolated sender, new chat, exact ID and a literal stdin body',async()=>{
  const {read,calls}=fixture()
  const receipt=await sendToBot({...task,from:'other',to:'other',command:'untrusted'},board,read)
  assert.deepEqual(receipt,{accepted:true})
  assert.equal(calls[1][1],'create')
  assert.ok(!calls[1].includes('--command'))
  assert.deepEqual(calls[2],['orchestration','send','--from','term_pulse','--to','bot:'+bot.id,
    '--type','handoff','--chat','new','--subject=--chat new','--body-file','-',{stdin:body}])
  assert.deepEqual(calls[3],['terminal','close','--terminal','term_pulse'])
})
test('home delivery queues without steering, chat ID and text cannot inject more flags',async()=>{
  const {read,calls}=fixture({chats:[{...home,home:false,id:'wrong'},home]})
  await sendToBot({...message,session:'untrusted'},board,read)
  assert.deepEqual(calls.at(-1),['agent','send','--id','orca_session_id:'+home.id,'--text='+body])
  for(const chats of [[],[home,home],[{...home,closed:true}],[{...home,id:'--now'}]]){
    const f=fixture({chats})
    await assert.rejects(sendToBot(message,board,f.read))
    assert.equal(f.calls.length,2)
  }
})
test('reject invalid or stale recipients, payloads and aborted requests before side effects',async()=>{
  for(const bots of [[],[bot,bot],[{...bot,paused:true}],[{...bot,hostId:'remote'}],[{...bot,name:'changed'}]]){
    const f=fixture({bots})
    await assert.rejects(sendToBot(task,board,f.read))
    assert.equal(f.calls.length,1)
  }
  const {read,calls}=fixture()
  for(const bad of [{kind:'shell'},{body:'  '},{subject:'\n'},{body:'x'.repeat(4001)},{subject:'x'.repeat(101)},{id:'foreign'}]){
    await assert.rejects(sendToBot({...task,...bad},board,read))
  }
  await assert.rejects(sendToBot(task,board,read,AbortSignal.abort()))
  assert.equal(calls.length,0)
})
test('failure closes only the created sender, with no automatic second attempt',async()=>{
  const {read,calls}=fixture({send:()=>{throw Error('delivery unknown')}})
  await assert.rejects(sendToBot(task,board,read))
  assert.deepEqual(calls.at(-1),['terminal','close','--terminal','term_pulse'])
  assert.equal(calls.filter(c=>c[1]==='send').length,1)
})
test('one in-flight delivery per Bot and sanitized error response',async()=>{
  const handlers={}
  const host={panels:{handle:(name,fn)=>handlers[name]=fn,post(){}},events:{on(){}},
    host:{call:async()=>({workspaces:[]})},storage:{get:async()=>({})}}
  let rejectSend
  const gate=new Promise((_,reject)=>{rejectSend=reject})
  const {read,calls}=fixture({send:()=>gate})
  activate(host,(...args)=>args[0]==='agent'&&args[1]==='list'?{agents:[]}:read(...args),
    {bindings:()=>[],events:()=>[]},fallback)
  await handlers['board.read']()
  const first=handlers['board.send'](message)
  await assert.rejects(handlers['board.send'](message),/in progress/)
  rejectSend(Error('PRIVATE CLI ARGS'))
  await assert.rejects(first,/^Error: Delivery unconfirmed$/)
  assert.equal(calls.filter(c=>c[1]==='send').length,1)
})
test('owner display name and chart preference validate, persist and reset independently',()=>{
  const prefs=settings({ownerName:'  Owner Test  ',chartCollapsed:true},{pins:['p'],language:'en'})
  assert.deepEqual(prefs,{ownerName:'Owner Test',chartCollapsed:true,pins:['p'],language:'en'})
  assert.equal(settings({ownerName:''},prefs).ownerName,'')
  for(const bad of [{ownerName:'\n'},{ownerName:'x'.repeat(41)},{ownerName:5},{chartCollapsed:'false'}]){
    assert.throws(()=>settings(bad,prefs))
  }
})

test('parent chat navigation requires confirmation of the exact focused tab',async()=>{
  const request={id:bot.id,chatId:home.id}
  const ack={bot:bot.name,chatId:home.id,focused:true}
  const {read}=fixture()
  for(const reply of [null,true,{...ack,focused:false},{...ack,chatId:bot.id},{...ack,bot:'Other'}]){
    await assert.rejects(openChat(request,board,(...a)=>a[2]==='open'?reply:read(...a)))
  }
  assert.deepEqual(await openChat(request,board,read),{focused:true,chatId:home.id,home:true})
})

test('task links use the verified local chat even if the paired server duplicates a Bot name',async()=>{
  const remote={...bot,id:'042deaac-7573-4524-a991-22193a921b07',server:{name:'paired',on:'paired'}}
  const archived={home:false,closed:true,id:'3dcf2e06-d933-4587-b04a-9cf308967d57'}
  const f=fixture({bots:[remote,bot],chats:[home,archived]})
  for(const c of [archived,home]){
    await openChat({id:bot.id,chatId:c.id},board,f.read)
    assert.deepEqual(f.calls.at(-1),['bot','chats','open',c.id,'--bot',bot.name,'--focus'])
  }
  await assert.rejects(openChat({id:bot.id,chatId:remote.id},board,f.read))
  assert.equal(f.calls.filter(args=>args[2]==='open').length,2)
  for(const bots of [[remote],[bot,{...remote,server:undefined}],[{...bot,server:remote.server}]]){
    const rejected=fixture({bots})
    await assert.rejects(openChat({id:bot.id,chatId:home.id},board,rejected.read))
    await assert.rejects(sendToBot(message,board,rejected.read))
    assert.ok(rejected.calls.every(args=>args[1]==='list'))
  }
})
