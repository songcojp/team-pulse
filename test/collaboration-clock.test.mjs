import {test} from 'node:test'
import assert from 'node:assert/strict'
import {collaborationClock,PULSE_MS,EXIT_FADE_MS} from '../src/collaborations.js'

const start = (id,at=0,extra={}) => ({id,at,type:'collaboration',from:'a',to:'b',...extra})
const finish = (requestId,phase='reply',generation=1) =>
  start('end-'+requestId,1000,{requestId,phase,generation,from:'b',to:'a'})

function fixture() {
  let time=0, wall=0, current
  const timers=new Map()
  const clock=collaborationClock(pairs=>{current=pairs},{
    now:()=>time,wall:()=>wall,
    cancel:id=>timers.delete(id),
    schedule(fn,ms){timers.set(fn,time+ms);return fn}
  })
  function expect(count) {
    assert.equal(current.size,count,'pair count at '+time)
    assert.ok(timers.size<=1)
  }
  function advance(at,run=true) {
    wall+=at-time
    time=at
    if (run) for (const [fn,next] of [...timers]) if (time>=next) {
      timers.delete(fn)
      fn()
    }
  }
  return {expect,advance,timers,dispose:clock.dispose,current:()=>current,
    resume(){current=clock.refresh()},
    sleep(ms){wall+=ms},
    send(events=[],other={}){current=clock.update({events,eventsAvailable:true,...other})}}
}

test('untracked start and end are half-open, even on a replay with a changed timestamp',()=>{
  const f=fixture()
  f.send([start('a',100)])
  f.expect(0)
  f.advance(100)
  f.expect(1)
  f.advance(10100)
  f.send([start('a',10100)])
  f.advance(15099)
  f.expect(1)
  f.advance(15100)
  f.expect(0)
  f.send([start('a',15100)])
  f.expect(0)
  assert.equal(f.timers.size,0)
})

test('known deadline outlives fallback and first valid end wins on legacy rows',()=>{
  const f=fixture()
  f.send([start('a',0,{endAt:22000})])
  f.advance(15000)
  f.send([start('a',0,{endAt:45000})])
  f.expect(1)
  f.advance(21999)
  f.expect(1)
  f.advance(22000)
  f.expect(0)
})

test('persistent live states stay mounted past 15s, 60s, and 30m and close cleanly without tombstoning',()=>{
  for(const state of ['needs_you','active','delegated','waiting','queued']) {
    const f=fixture()
    const row = start('live-'+state,0,{state,kind:'handoff',startedAt:0,updatedAt:0,workerCount:state==='delegated'?2:0})
    f.send([],{activeCollaborations:[row],trackingAvailable:true})
    f.expect(1)
    for(const t of [15000,60000,1800000]) {
      f.advance(t)
      f.send([],{activeCollaborations:[row],trackingAvailable:true})
      f.expect(1)
    }
    const pair = [...f.current().values()][0]
    assert.equal(pair.state,state)
    assert.equal(pair.aged,state==='waiting'||state==='needs_you')
    f.send([],{activeCollaborations:[],trackingAvailable:true})
    f.expect(0)
    // Reopening the same persistent ID must succeed (no permanent tombstone).
    f.send([],{activeCollaborations:[row],trackingAvailable:true})
    f.expect(1)
  }
})

test('aging thresholds trigger at 15m (waiting), 30m (needs_you), and stale at 24h',()=>{
  const f=fixture()
  const w = start('w',0,{state:'waiting',startedAt:0,updatedAt:0})
  const n = start('n',0,{state:'needs_you',from:'c',to:'d',startedAt:0,updatedAt:0})
  f.send([],{activeCollaborations:[w,n],trackingAvailable:true})
  f.advance(899999)
  assert.equal(f.current().get('["a","b"]').aged,false)
  f.advance(900000)
  assert.equal(f.current().get('["a","b"]').aged,true)
  assert.equal(f.current().get('["c","d"]').aged,false)
  f.advance(1800000)
  assert.equal(f.current().get('["c","d"]').aged,true)
  assert.equal(f.current().get('["a","b"]').stale,false)
  f.advance(86400000)
  assert.equal(f.current().get('["a","b"]').stale,true)
  assert.equal(f.current().get('["c","d"]').stale,true)
})

test('event-anchored pulses anchor to resolvedAt (never startedAt), fade in final 1200ms, and tombstone replays',()=>{
  for(const [state,dur] of [['replied',PULSE_MS.replied],['completed',PULSE_MS.completed],['unanswered',PULSE_MS.unanswered]]) {
    const f=fixture()
    f.advance(30*60*1000) // startedAt was 30m ago; resolvedAt is right now.
    const row = start('p-'+state,0,{
      state,direction:'return',from:'b',to:'a',startedAt:0,updatedAt:30*60*1000,resolvedAt:30*60*1000,
      expiresAt:30*60*1000+dur
    })
    f.send([],{activeCollaborations:[row],trackingAvailable:true})
    f.expect(1)
    assert.equal(f.current().get('["b","a"]').exiting,false)
    f.advance(30*60*1000+dur-EXIT_FADE_MS-1)
    assert.equal(f.current().get('["b","a"]').exiting,false)
    f.advance(30*60*1000+dur-EXIT_FADE_MS)
    assert.equal(f.current().get('["b","a"]').exiting,true)
    f.advance(30*60*1000+dur)
    f.expect(0)
    // Replay must remain suppressed.
    f.send([],{activeCollaborations:[row],trackingAvailable:true})
    f.expect(0)
  }
})

test('mid-flight replied coexists with persistent delegated edge and late reply supersedes unanswered',()=>{
  const f=fixture()
  const live = start('h1',0,{state:'delegated',kind:'handoff',from:'owner',to:'b',workerCount:1,startedAt:0,updatedAt:5000,lastRepliedAt:5000})
  const pulse = start('h1:reply:5000',0,{requestId:'h1',state:'replied',direction:'return',kind:'handoff',from:'b',to:'owner',startedAt:0,updatedAt:5000,resolvedAt:5000,expiresAt:15000})
  f.advance(5000)
  f.send([],{activeCollaborations:[live,pulse],trackingAvailable:true})
  f.expect(2)
  assert.equal(f.current().get('["owner","b"]').state,'delegated')
  assert.equal(f.current().get('["owner","b"]').lastRepliedAt,5000)
  assert.equal(f.current().get('["b","owner"]').state,'replied')
  f.advance(15000)
  f.expect(1)
  assert.equal(f.current().get('["owner","b"]').state,'delegated')

  // Unanswered pulse superseded by late replied pulse with same requestId.
  const g=fixture()
  const u = start('q1:unanswered:0',0,{requestId:'q1',state:'unanswered',direction:'return',from:'b',to:'a',resolvedAt:0,expiresAt:15000})
  g.send([],{activeCollaborations:[u],trackingAvailable:true})
  assert.equal(g.current().get('["b","a"]').state,'unanswered')
  g.advance(2000)
  const r = start('q1:replied:2000',0,{requestId:'q1',state:'replied',direction:'return',from:'b',to:'a',resolvedAt:2000,expiresAt:12000})
  g.send([],{activeCollaborations:[u,r],trackingAvailable:true})
  assert.equal(g.current().get('["b","a"]').edges.length,1)
  assert.equal(g.current().get('["b","a"]').state,'replied')
})

test('multi-edge aggregation follows deterministic precedence, tie-breakers, extraCount, and suppresses self-loops',()=>{
  const f=fixture()
  f.send([],{activeCollaborations:[
    start('self',0,{state:'active',from:'a',to:'a'}),
    start('q-wait',0,{state:'waiting',kind:'question',updatedAt:100}),
    start('h-del',0,{state:'delegated',kind:'handoff',workerCount:2,updatedAt:200}),
    start('q-act-old',0,{state:'active',kind:'question',updatedAt:10}),
    start('h-act-new',0,{state:'active',kind:'handoff',updatedAt:300}),
    start('h-act-a',0,{state:'active',kind:'handoff',updatedAt:300})
  ],trackingAvailable:true})
  f.expect(1)
  const pair = f.current().get('["a","b"]')
  assert.equal(pair.id,'h-act-a')
  assert.equal(pair.extraCount,4)
  assert.equal(pair.totalWorkerCount,2)
  assert.deepEqual(pair.edges.map(e=>e.id),['h-act-a','h-act-new','q-act-old','h-del','q-wait'])
})

test('correlated terminal phases close only their generation and tombstone late starts',()=>{
  for (const phase of ['reply','completed','cancelled','failed']) {
    const f=fixture()
    const active=start('x',0,{generation:1})
    f.send([active])
    f.advance(1000)
    f.send([finish('x','status'),finish('y'),finish('x','failed',2)])
    f.expect(1)
    f.send([finish('x',phase)])
    f.expect(0)
    f.send([active,start('x',0,{generation:2})])
    f.expect(0)
    f.send([start('x',1000,{generation:3})])
    f.expect(1)
  }
})

test('authoritative reconciliation alone closes tracked work, partial updates retain it',()=>{
  const f=fixture()
  const activeCollaborations=[start('a',0,{endAt:30000}),start('b',0,{endAt:30000})]
  f.send([start('closed')],{activeCollaborations})
  f.advance(22000)
  f.send([],{activeCollaborations:[],partial:true})
  f.expect(1)
  f.send([],{activeCollaborations:activeCollaborations.slice(1)})
  f.expect(1)
  f.send([],{activeCollaborations:[]})
  f.expect(0)

  const g=fixture()
  const untimed=[start('u1'),start('u2')]
  g.send([],{activeCollaborations:untimed})
  g.advance(5000)
  g.send([],{activeCollaborations:[],partial:true})
  g.expect(1)
  g.send([],{activeCollaborations:[]})
  g.expect(0)
})

test('loss of tracking retains live items for 15s from loss time without tombstoning',()=>{
  const f=fixture()
  const row = start('a',0,{state:'delegated',startedAt:0})
  f.advance(60000)
  f.send([],{activeCollaborations:[row],trackingAvailable:true})
  f.expect(1)
  f.send([],{error:'offline'})
  f.advance(74999)
  f.expect(1)
  f.advance(75000,false)
  f.send([],{activeCollaborations:[row],trackingAvailable:true})
  f.expect(1)
})

test('cold history, undated receipt, resume without timer delivery, and teardown',()=>{
  const f=fixture()
  f.send([start('old',-20000),start('past',null),start('notice',0,{phase:'notice'})])
  f.expect(0)
  f.send([start('past',null),start('live',null)])
  f.expect(1)
  f.advance(10000)
  f.send([start('live',null)])
  f.sleep(5000)
  f.resume()
  f.expect(0)
  f.send([start('new',15000)])
  f.expect(1)
  f.dispose()
  assert.equal(f.timers.size,0)
  f.resume()
  f.expect(0)
})
