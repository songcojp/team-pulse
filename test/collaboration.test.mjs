import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { localMetadata, PULSE_MS } from '../worker/local.mjs'

test('active collaboration follows Orca outcomes, independently of recent messages', t => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-collaboration-'))
  const db = new DatabaseSync(join(root, 'orchestration.db'))
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })
  db.exec(`
    CREATE TABLE bot_requests (message_id TEXT, from_bot_id TEXT, to_bot_id TEXT, purpose TEXT, created_at TEXT, record TEXT);
    CREATE TABLE bot_request_outcomes (message_id TEXT, outcome TEXT, ended_at TEXT);
    CREATE TABLE open_bot_requests (message_id TEXT);
    CREATE TABLE structured_mail_sends (message_id TEXT);
    CREATE TABLE worker_dock_delegations (target TEXT, message_id TEXT);
    CREATE TABLE dispatch_contexts (creator_orca_session_id TEXT, status TEXT, created_at TEXT, host_scope TEXT);
    INSERT INTO bot_requests VALUES
      ('ask','a','b','question','2026-01-01 00:00:00','{}'),
      ('handoff','a','b','handoff','2026-01-02 00:00:00','{}'),
      ('legacy','b','a','handoff','2025-01-01 00:00:00','{}'),
      ('remote','a','x','handoff','2026-01-02 00:00:00','{}'),
      ('self','a','a','question','2026-01-02 00:00:00','{}'),
      ('nested','b','c','question','2026-01-03 00:00:00','{"answersRequest":"handoff"}');
    INSERT INTO open_bot_requests VALUES ('ask'),('handoff'),('remote'),('self'),('nested');
    INSERT INTO bot_request_outcomes VALUES ('legacy','answered',NULL);
  `)
  const local = localMetadata(root)
  const pairs = (at = Date.parse('2026-01-04T00:00:00Z')) => local.activeCollaborations(['a', 'b', 'c'], at).map(({ from, to }) => [from, to])
  assert.deepEqual(local.activeCollaborations(['a','b','c'], Date.parse('2026-01-04T00:00:00Z')).map(r=>r.id).sort(),['ask','handoff','nested'])

  db.exec(`
    DELETE FROM open_bot_requests WHERE message_id IN ('ask','handoff');
    INSERT INTO bot_request_outcomes VALUES ('ask','answered',NULL),('handoff','answered',NULL);
  `)
  assert.deepEqual(pairs().sort(), [['a', 'b'], ['b', 'c']])

  db.exec(`
    DELETE FROM open_bot_requests WHERE message_id='nested';
    INSERT INTO bot_request_outcomes VALUES ('nested','dropped',NULL);
    INSERT INTO worker_dock_delegations VALUES ('chat-b','handoff');
    INSERT INTO dispatch_contexts VALUES ('chat-b','dispatched','2026-01-04 00:00:00','{}');
  `)
  assert.deepEqual(pairs(), [['a', 'b']])

  db.exec(`UPDATE bot_request_outcomes SET ended_at='2026-01-05 00:00:00' WHERE message_id='handoff'`)
  // At +5s, emits event-anchored return completed pulse; at +13s (> 12s), empty.
  assert.deepEqual(pairs(Date.parse('2026-01-05T00:00:05Z')), [['b', 'a']])
  assert.deepEqual(pairs(Date.parse('2026-01-05T00:00:13Z')), [])
})

test('3-DB tracker: owner handoffs, run: recovery, strict explicit item guard, queue cards, mid-flight replies, pulses & escalations', t => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-3db-'))
  const now = Date.parse('2026-12-29T12:00:00Z')
  const ts = offsetSec => new Date(now + offsetSec*1000).toISOString().slice(0,19).replace('T',' ')

  const orch = new DatabaseSync(join(root, 'orchestration.db'))
  const sess = new DatabaseSync(join(root, 'agent-session-domain.db'))
  const items = new DatabaseSync(join(root, 'bot-items.sqlite'))
  t.after(() => { orch.close(); sess.close(); items.close(); rmSync(root, { recursive: true, force: true }) })

  orch.exec(`
    CREATE TABLE messages (id TEXT, sequence INTEGER PRIMARY KEY AUTOINCREMENT, from_handle TEXT, to_handle TEXT, subject TEXT, type TEXT, reply_to TEXT, payload TEXT, delivered_at TEXT, read INTEGER, created_at TEXT);
    CREATE TABLE bot_requests (message_id TEXT PRIMARY KEY, from_bot_id TEXT, to_bot_id TEXT, purpose TEXT, taken_by TEXT, record TEXT, created_at TEXT);
    CREATE TABLE bot_request_outcomes (message_id TEXT PRIMARY KEY, outcome TEXT, recorded_at TEXT, ended_at TEXT);
    CREATE TABLE open_bot_requests (message_id TEXT PRIMARY KEY);
    CREATE TABLE structured_mail_sends (message_id TEXT PRIMARY KEY);
    CREATE TABLE worker_dock_delegations (target TEXT, message_id TEXT);
    CREATE TABLE dispatch_contexts (id TEXT PRIMARY KEY, creator_orca_session_id TEXT, for_message_id TEXT, origin_ref TEXT, status TEXT, host_scope TEXT, created_at TEXT, progress_updated_at TEXT, completed_at TEXT);
    CREATE TABLE message_dispatch_provenance (message_id TEXT PRIMARY KEY, dispatch_id TEXT);
    CREATE TABLE runs (id TEXT PRIMARY KEY, coordinator_orca_session_id TEXT, coordinator_handle TEXT);
    CREATE TABLE run_coordinator_handles (run_id TEXT, terminal_handle TEXT);
    CREATE TABLE orchestration_cache_revisions (id INTEGER PRIMARY KEY, projection_facts INTEGER, linked_worker_states INTEGER);
    INSERT INTO orchestration_cache_revisions VALUES (1,1,1);
    INSERT INTO runs VALUES ('run_12','sess-12',NULL),('run_15','sess-15',NULL);
    INSERT INTO run_coordinator_handles VALUES ('run_12','orca_session_id:sess-12');
  `)
  sess.exec(`
    CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT);
    CREATE TABLE journal_queue_cards (session_id TEXT, state TEXT);
    INSERT INTO agent_session_records VALUES
      ('sess-12', '{"location":{"workspaceId":"folder:f12"},"lastTurn":{"state":"settled"}}'),
      ('sess-15', '{"location":{"workspaceId":"folder:f15"},"lastTurn":{"state":"settled"}}'),
      ('sess-40', '{"location":{"workspaceId":"folder:f40"},"lastTurn":{"state":"settled"}}'),
      ('sess-q',  '{"location":{"workspaceId":"folder:f20"},"lastTurn":{"state":"settled"}}'),
      ('sess-ret','{"location":{"workspaceId":"folder:f21"},"lastTurn":{"state":"settled"}}');
    INSERT INTO journal_queue_cards VALUES ('sess-q','waiting'),('sess-ret','returned');
  `)
  items.exec(`
    CREATE TABLE items (uid TEXT PRIMARY KEY, number INTEGER, owner_bot_id TEXT, chat_id TEXT, status TEXT, created_at INTEGER, updated_at INTEGER, last_activity_at INTEGER, closed_at INTEGER);
    CREATE TABLE open_chat_items (owner_bot_id TEXT, chat_id TEXT, last_activity_at INTEGER, number INTEGER, uid TEXT);
    CREATE TABLE item_events (id INTEGER PRIMARY KEY);
    INSERT INTO item_events VALUES (1);
  `)
  const insItem = items.prepare('INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?)')
  const insOpenItem = items.prepare('INSERT INTO open_chat_items VALUES (?,?,?,?,?)')
  // #629 closed on reused chat sess-12; #827 open working on same sess-12!
  insItem.run('uid-629',629,'b12','sess-12','done',now-86400000,now-80000000,now-80000000,now-80000000)
  insItem.run('uid-827',827,'b12','sess-12','working',now-3600000,now-60000,now-60000,null)
  insOpenItem.run('b12','sess-12',now-60000,827,'uid-827')
  // #828 open working on sess-15 (owner handoff with 1 active worker)
  insItem.run('uid-828',828,'b15','sess-15','working',now-600000,now-30000,now-30000,null)
  insOpenItem.run('b15','sess-15',now-30000,828,'uid-828')

  const insMsg = orch.prepare('INSERT INTO messages (id,from_handle,to_handle,subject,type,reply_to,payload,delivered_at,read,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
  const insReq = orch.prepare('INSERT INTO bot_requests VALUES (?,?,?,?,?,?,?)')
  const insOpen = orch.prepare('INSERT INTO open_bot_requests VALUES (?)')
  const insOut = orch.prepare('INSERT INTO bot_request_outcomes VALUES (?,?,?,?)')

  // 1. Live owner (term_) handoff to b15 -> delegated with W1 + mid-flight reply pulse + subtask escalation.
  insMsg.run('m-owner','term_123','orca_session_id:sess-15','Item 828','handoff',null,null,ts(-600),1,ts(-600))
  insReq.run('m-owner',null,'b15','handoff',null,'{}',ts(-600))
  insOpen.run('m-owner')
  orch.prepare('INSERT INTO dispatch_contexts VALUES (?,?,?,?,?,?,?,?,?)')
    .run('ctx-828','sess-15',null,'bot-item:uid-828','dispatched','{"hostId":"local"}',ts(-300),ts(-10),null)
  // Mid-flight reply 3s ago routed via run:run_15 (Wait: owner replied back to term_123)
  insMsg.run('m-owner-rep','orca_session_id:sess-15','term_123','Progress update','status','m-owner',JSON.stringify({requestId:'m-owner',botAnswer:{from:'b15'}}),ts(-3),1,ts(-3))
  // Subtask escalation for ctx-828
  insMsg.run('m-esc','structworker_1','run:run_15','Subtask failed','escalation',null,null,ts(-60),1,ts(-60))
  orch.prepare('INSERT INTO message_dispatch_provenance VALUES (?,?)').run('m-esc','ctx-828')

  // 2. Ghost msg_43eb1b317865: explicit item uid-629 (done) on reused sess-12 (which now owns live #827!)
  insMsg.run('msg_43eb1b317865','orca_session_id:sess-40','run:run_12','Old 629','handoff',null,null,ts(-86400),1,ts(-86400))
  insReq.run('msg_43eb1b317865','b40','b12','handoff',null,JSON.stringify({item:'uid-629'}),ts(-86400))
  insOpen.run('msg_43eb1b317865')
  orch.prepare('INSERT INTO dispatch_contexts VALUES (?,?,?,?,?,?,?,?,?)')
    .run('ctx-827','sess-12',null,'bot-item:uid-827','dispatched','{"hostId":"local"}',ts(-300),ts(-10),null)

  // 3. journal_queue_cards.state='waiting' -> queued; 'returned' -> NOT queued!
  insMsg.run('m-wait','orca_session_id:sess-40','orca_session_id:sess-q','Queued handoff','handoff',null,null,ts(-30),1,ts(-30))
  insReq.run('m-wait','b40','b20','handoff',null,'{}',ts(-30))
  insOpen.run('m-wait')
  insMsg.run('m-ret','orca_session_id:sess-40','orca_session_id:sess-ret','Returned card','handoff',null,null,ts(-30),1,ts(-30))
  insReq.run('m-ret','b40','b21','handoff',null,'{}',ts(-30))
  insOpen.run('m-ret')

  // 4. Question answered with correction superseding earlier unanswered notice (event-anchored 10s pulse).
  insMsg.run('m-corr','orca_session_id:sess-40','run:run_12','Question corrected','question',null,null,ts(-1800),1,ts(-1800))
  insReq.run('m-corr','b40','b12','question','session:sess-12','{}',ts(-1800))
  insOut.run('m-corr','answered',ts(-4),null)
  insMsg.run('m-corr-notice','orca_session_id:sess-12','run:run_15','Unanswered notice','status','m-corr',JSON.stringify({botRequestNotice:'m-corr'}),ts(-600),1,ts(-600))
  insMsg.run('m-corr-ans','orca_session_id:sess-12','orca_session_id:sess-40','Late answer','status','m-corr',JSON.stringify({requestId:'m-corr',botAnswer:{from:'b12',correction:'fixed'}}),ts(-4),1,ts(-4))

  // 5. Completed handoff pulse (ended_at 5s ago -> 12s window).
  insMsg.run('m-comp','orca_session_id:sess-40','orca_session_id:sess-15','Done handoff','handoff',null,null,ts(-1200),1,ts(-1200))
  insReq.run('m-comp','b40','b15','handoff',null,'{}',ts(-1200))
  insOut.run('m-comp','answered',ts(-8),ts(-5))

  // 6. Unanswered notice pulse (recorded 5s ago -> 15s window).
  insMsg.run('m-un','orca_session_id:sess-40','orca_session_id:sess-15','No reply','question',null,null,ts(-120),1,ts(-120))
  insReq.run('m-un','b40','b15','question','session:sess-15','{}',ts(-120))
  insOut.run('m-un','unanswered',ts(-5),null)
  insMsg.run('m-un-notice','orca_session_id:sess-15','orca_session_id:sess-40','Notice','status','m-un',JSON.stringify({botRequestNotice:'m-un'}),ts(-5),1,ts(-5))

  // 7. Cross-session self-handoff (different handles -> suppressed on #flows, kept in collaborations with selfSession:true).
  insMsg.run('m-self','orca_session_id:sess-15','run:run_15','Self handoff','handoff',null,null,ts(-20),1,ts(-20))
  insReq.run('m-self','b15','b15','handoff',null,'{}',ts(-20))
  insOpen.run('m-self')

  // 8. Untracked plain status message to run:run_12 -> recovered in events() as type:'message'.
  insMsg.run('m-plain','orca_session_id:sess-40','run:run_12','FYI','status',null,null,ts(-10),1,ts(-10))

  const rows = [
    {id:'b12',name:'12 VT',agent:'antigravity',folder:'f12'},
    {id:'b15',name:'15 Web',agent:'antigravity',folder:'f15'},
    {id:'b40',name:'40 Plat',agent:'antigravity',folder:'f40'},
    {id:'b20',name:'20 UX',agent:'antigravity',folder:'f20'},
    {id:'b21',name:'21 UI',agent:'antigravity',folder:'f21'}
  ]
  const local = localMetadata(root)
  const edges = local.activeCollaborations(rows.map(r=>r.id), now)
  const byId = new Map(edges.map(e=>[e.id,e]))

  // Ghost #629 and returned queue card and self-loop MUST be absent.
  assert.equal(byId.has('msg_43eb1b317865'),false,'closed explicit #629 must never match #827')
  assert.equal(byId.has('m-ret'),false,'returned queue card must not trigger queued')
  assert.equal(byId.has('m-self'),false,'self-loop suppressed on #flows')

  // Owner handoff delegated + W1 + mid-flight replied coexistence + escalation flag.
  const ownerEdge = byId.get('m-owner')
  assert.equal(ownerEdge.from,'owner')
  assert.equal(ownerEdge.to,'b15')
  assert.equal(ownerEdge.state,'delegated')
  assert.equal(ownerEdge.itemNumber,828)
  assert.equal(ownerEdge.workerCount,1)
  assert.equal(ownerEdge.confidence,'chat_inferred')
  assert.equal(ownerEdge.hasSubtaskEscalation,true)
  assert.equal(ownerEdge.lastRepliedAt,now-3000)
  const ownerReply = edges.find(e=>e.requestId==='m-owner' && e.state==='replied')
  assert.equal(ownerReply.direction,'return')
  assert.equal(ownerReply.expiresAt,now-3000+PULSE_MS.replied)

  // Waiting queue card -> queued.
  assert.equal(byId.get('m-wait').state,'queued')

  // Correction supersedes unanswered notice -> replied pulse anchored to -4s.
  const corr = edges.find(e=>e.requestId==='m-corr')
  assert.equal(corr.state,'replied')
  assert.equal(corr.expiresAt,now-4000+PULSE_MS.replied)

  // Completed pulse anchored to ended_at (-5s -> +12s).
  const comp = edges.find(e=>e.requestId==='m-comp')
  assert.equal(comp.state,'completed')
  assert.equal(comp.expiresAt,now-5000+PULSE_MS.completed)

  // Unanswered pulse anchored to recorded_at (-5s -> +15s).
  const un = edges.find(e=>e.requestId==='m-un')
  assert.equal(un.state,'unanswered')
  assert.equal(un.expiresAt,now-5000+PULSE_MS.unanswered)

  // Watermark cache hit returns identical slice without throwing.
  assert.equal(local.activeCollaborations(rows.map(r=>r.id), now+500).length, edges.length)

  // events(): handoff & botAnswer & botRequestNotice omitted; run:12 plain status recovered!
  const evts = local.events(rows, now)
  assert.deepEqual(evts.map(e=>[e.id,e.from,e.to,e.type]),[['m-plain','b40','b12','message']])

  // collaborations() for b15 recovers owner handoff, owner reply, subtask escalation, and selfSession handoff.
  const b15Recs = local.collaborations(rows,'b15')
  assert.ok(b15Recs.some(r=>r.id==='m-owner' && r.from==='owner' && r.type==='handoff' && r.state==='delegated' && r.itemNumber===828))
  assert.ok(b15Recs.some(r=>r.id==='m-owner-rep' && r.to==='owner' && r.type==='reply'))
  assert.ok(b15Recs.some(r=>r.id==='m-esc' && r.from==='subtask' && r.type==='escalation' && r.itemNumber===828))
  assert.ok(b15Recs.some(r=>r.id==='m-self' && r.selfSession===true && r.type==='handoff'))
  assert.ok(b15Recs.some(r=>r.id==='m-un-notice' && r.type==='unanswered'))

  // organizationSignals() recovers run:12 handoff while excluding owner and self.
  const sigs = local.organizationSignals(rows, now)
  assert.ok(sigs.some(s=>s.sender==='b40' && s.recipient==='b12' && s.handoffs>=1))
  assert.ok(sigs.every(s=>s.sender!=='owner' && s.recipient!=='owner' && s.sender!==s.recipient))
})
