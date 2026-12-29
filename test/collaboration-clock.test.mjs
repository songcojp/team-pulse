import {test} from 'node:test'
import assert from 'node:assert/strict'
import {collaborationClock} from '../src/collaborations.js'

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
    if (run) for (const [fn,next] of timers) if (time>=next) {
      timers.delete(fn)
      fn()
    }
  }
  return {expect,advance,timers,dispose:clock.dispose,
    resume(){current=clock.refresh()},
    sleep(ms){wall+=ms},
    send(events=[],other={}){current=clock.update({events,eventsAvailable:true,...other})}}
}

test('start and end are half-open, even on a replay with a changed timestamp',()=>{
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

test('known deadline outlives the fallback and the first valid end wins',()=>{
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

test('independent same-pair instances and opposing direction schedule nearest expiry',()=>{
  const f=fixture()
  f.send([start('a')])
  f.advance(8000)
  f.send([start('a'),start('b',8000),start('c',8000,{from:'b',to:'a'})])
  f.expect(2)
  f.advance(15000)
  f.expect(2)
  f.advance(22999)
  f.expect(2)
  f.advance(23000)
  f.expect(0)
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
  f.send([],{activeCollaborations})
  f.expect(0)

  const g=fixture()
  const untimed=[start('u1'),start('u2')]
  g.send([],{activeCollaborations:untimed})
  g.advance(5000)
  g.send([],{activeCollaborations:[],partial:true})
  g.expect(1)
  g.send([],{activeCollaborations:[]})
  g.expect(0)
  g.send([],{activeCollaborations:untimed})
  g.expect(0)
})

test('tracked collaborations without endAt obey the 15s fallback and stale Song-JP rows never stick',()=>{
  const f=fixture()
  f.send([],{activeCollaborations:[start('q-open',0)],trackingAvailable:true})
  f.advance(14999)
  f.expect(1)
  f.advance(15000)
  f.expect(0)
  for (const t of [16800,24000,90000]) {
    f.advance(t)
    f.send([start('q-open',0,{phase:'start'})],{activeCollaborations:[start('q-open',0)],trackingAvailable:true})
    f.expect(0)
  }

  const g=fixture()
  const stale=[
    start('q-11m',-660000),
    start('h-8d',-8*86400000,{from:'c',to:'d'}),
    start('h-16d',-16*86400000,{from:'e',to:'f'})
  ]
  g.send([],{activeCollaborations:stale,trackingAvailable:true})
  g.expect(0)
  g.advance(1800)
  g.send([],{activeCollaborations:stale,trackingAvailable:true})
  g.expect(0)
  g.advance(12000)
  g.send([],{activeCollaborations:stale,trackingAvailable:true})
  g.expect(0)
})

test('loss of tracking falls back to the original start and cannot restart after reconnect',()=>{
  const f=fixture()
  const activeCollaborations=[start('a')]
  f.send([],{activeCollaborations})
  f.advance(10000)
  f.send([],{error:'offline'})
  f.advance(14999)
  f.expect(1)
  f.advance(15000,false)
  f.send([],{activeCollaborations})
  f.expect(0)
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
