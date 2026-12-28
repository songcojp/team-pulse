import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { localMetadata } from '../worker/local.mjs'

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
  const pairs = () => local.activeCollaborations(['a', 'b', 'c']).map(({ from, to }) => [from, to])
  assert.deepEqual(local.activeCollaborations(['a','b','c']).map(r=>r.id),['ask','handoff','nested'])

  db.exec(`
    DELETE FROM open_bot_requests WHERE message_id IN ('ask','handoff');
    INSERT INTO bot_request_outcomes VALUES ('ask','answered',NULL),('handoff','answered',NULL);
  `)
  assert.deepEqual(pairs(), [['a', 'b'], ['b', 'c']])

  db.exec(`
    DELETE FROM open_bot_requests WHERE message_id='nested';
    INSERT INTO bot_request_outcomes VALUES ('nested','dropped',NULL);
    INSERT INTO worker_dock_delegations VALUES ('chat-b','handoff');
    INSERT INTO dispatch_contexts VALUES ('chat-b','dispatched','2026-01-04 00:00:00','{}');
  `)
  assert.deepEqual(pairs(), [['a', 'b']])

  db.exec(`UPDATE bot_request_outcomes SET ended_at='2026-01-05 00:00:00' WHERE message_id='handoff'`)
  assert.deepEqual(pairs(), [])
})
