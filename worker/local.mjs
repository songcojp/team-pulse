import {join} from 'node:path'
import {existsSync,readdirSync} from 'node:fs'
import {runtimePaths} from './paths.mjs'
import {normalizeCheckState,parsePrRef} from './runtime-states.mjs'

export const PULSE_MS = {replied:10000,completed:12000,unanswered:15000}
const ESCALATION_WINDOW_MS = 900000
const HANDOFF_LOOKBACK_DAYS = 7
const OUTCOME_PULSE_WINDOW_MS = 60000
const RECENT_MSG_LIMIT = 200
const CACHE_TTL_MS = 10000

const sanitizeText = (value, max = 180) =>
  String(value ?? '').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max)

const isSystemHandle = handle => {
  if(!handle) return true
  return handle.startsWith('orca:') || handle.startsWith('structworker_') || handle.startsWith('dispatch:')
}

function ownerFolders(rows) {
  const members = new Map()
  for(const row of rows) if(row.folder) {
    const key = 'folder:'+row.folder
    members.set(key, members.has(key) ? null : row.id)
  }
  return Object.fromEntries([...members].filter(([,owner]) => owner))
}

function parseJson(raw) {
  if(!raw || typeof raw !== 'string') return null
  try { return JSON.parse(raw) } catch { return null }
}

function toMs(val) {
  if(val == null) return null
  if(typeof val === 'number') return Number.isFinite(val) ? val : null
  const s = String(val).trim()
  if(!s) return null
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s) ? s.replace(' ','T')+'Z' : s
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

function parsePayloadFlags(raw) {
  const obj = parseJson(raw)
  if(!obj || typeof obj !== 'object') return {hasAnswer:false,hasCorrection:false,noticeId:null}
  const hasAnswer = obj.botAnswer != null && typeof obj.botAnswer === 'object'
  const hasCorrection = !!(hasAnswer && obj.botAnswer.correction != null && String(obj.botAnswer.correction).trim() !== '')
  const noticeId = typeof obj.botRequestNotice === 'string' && obj.botRequestNotice ? obj.botRequestNotice : null
  return {hasAnswer,hasCorrection,noticeId}
}

// Orca CLI does not expose configured model IDs, bot_requests, or reply_to threading.
// All SQLite connections are strictly read-only with defensive PRAGMAs.
export function localMetadata(root=runtimePaths().data) {
  const hasFile = path => existsSync(join(root,path))

  function withDb(path, fn) {
    const full = join(root,path)
    if(!existsSync(full)) throw Error('Missing database: '+path)
    const {DatabaseSync} = process.getBuiltinModule('node:sqlite')
    const db = new DatabaseSync(full,{readOnly:true,allowExtension:false})
    try {
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=100')
      return fn(db)
    } finally { db.close() }
  }

  function query(path, sql, ...args) {
    return withDb(path, db => db.prepare(sql).all(...args))
  }

  function tableSet(db) {
    return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all().map(r => r.name))
  }

  function colSet(db, table) {
    return new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map(r => r.name))
  }

  // Resolve local bot session handles + run:<run_id> coordinator rewrites + term_... owner handles.
  function resolveHandles(rows, orchDb) {
    const folders = ownerFolders(rows)
    const handleMap = new Map()
    const sessionToBot = new Map()
    if(Object.keys(folders).length && hasFile('agent-session-domain.db')) {
      const sessions = query('agent-session-domain.db',`
        SELECT s.session_id, f.value AS owner
        FROM agent_session_records s JOIN json_each(?) f
          ON (s.record_json ->> '$.location.workspaceId')=f.key`,JSON.stringify(folders))
      for(const s of sessions) {
        sessionToBot.set(s.session_id, s.owner)
        handleMap.set('orca_session_id:'+s.session_id, s.owner)
      }
    }
    const orchTables = tableSet(orchDb)
    const runSessionMap = new Map()
    if(orchTables.has('runs')) {
      const runCols = colSet(orchDb,'runs')
      const coordSidExpr = runCols.has('coordinator_orca_session_id') ? 'coordinator_orca_session_id' : 'NULL'
      const coordHandleExpr = runCols.has('coordinator_handle') ? 'coordinator_handle' : 'NULL'
      const runs = orchDb.prepare(`SELECT id, ${coordSidExpr} AS coord_sid, ${coordHandleExpr} AS coord_handle FROM runs`).all()
      const aliasMap = new Map()
      if(orchTables.has('run_coordinator_handles')) {
        const aliases = orchDb.prepare('SELECT run_id, terminal_handle FROM run_coordinator_handles').all()
        for(const a of aliases) {
          if(!aliasMap.has(a.run_id)) aliasMap.set(a.run_id,[])
          aliasMap.get(a.run_id).push(a.terminal_handle)
        }
      }
      for(const r of runs) {
        const key = 'run:'+r.id
        if(r.coord_sid && sessionToBot.has(r.coord_sid)) {
          handleMap.set(key, sessionToBot.get(r.coord_sid))
          runSessionMap.set(r.id, r.coord_sid)
          continue
        }
        if(typeof r.coord_handle === 'string') {
          if(r.coord_handle.startsWith('orca_session_id:')) {
            const sid = r.coord_handle.slice(16)
            if(sessionToBot.has(sid)) {
              handleMap.set(key, sessionToBot.get(sid))
              runSessionMap.set(r.id, sid)
              continue
            }
          } else if(r.coord_handle.startsWith('term_')) {
            handleMap.set(key, 'owner')
            continue
          }
        }
        const aliases = aliasMap.get(r.id) || []
        const botAlias = aliases.find(h => typeof h === 'string' && h.startsWith('orca_session_id:') && sessionToBot.has(h.slice(16)))
        if(botAlias) {
          const sid = botAlias.slice(16)
          handleMap.set(key, sessionToBot.get(sid))
          runSessionMap.set(r.id, sid)
        } else if(aliases.some(h => typeof h === 'string' && h.startsWith('term_'))) {
          handleMap.set(key, 'owner')
        }
      }
    }
    const resolve = handle => {
      if(!handle || typeof handle !== 'string') return null
      if(handle.startsWith('term_')) return 'owner'
      return handleMap.get(handle) || null
    }
    return {handleMap, sessionToBot, runSessionMap, resolve}
  }

  function profileDirPath() {
    if(hasFile('profiles/local-default/profile-state.db')) return 'profiles/local-default'
    if(hasFile('profile-state.db')) return ''
    if(!hasFile('profiles')) return null
    const options=readdirSync(join(root,'profiles'),{withFileTypes:true})
      .filter(d=>d.isDirectory() && existsSync(join(root,'profiles',d.name,'profile-state.db')))
    if(options.length!==1) return null
    return join('profiles',options[0].name)
  }

  function bindings(roster) {
    // Some Orca hosts use a single named profile or a flat data root.
    // Never pick an arbitrary account when several profiles exist.
    const dir=profileDirPath()
    if(dir===null) throw Error('No unique Orca profile')
    const path=dir?join(dir,'profile-state.db'):'profile-state.db'
    const rows=query(path,`
      SELECT value ->> '$.id' AS id, value ->> '$.name' AS name,
        value ->> '$.agent' AS agent, value ->> '$.launch.model' AS model,
        value ->> '$.launch.options.effort' AS effort,
        value ->> '$.folderWorkspaceId' AS folder
      FROM profile_state_documents, json_each(payload)
      WHERE domain='bots' AND coalesce(value ->> '$.hostId','local')='local'`)
    return rows.filter(r=>roster.some(b=>b.id===r.id && b.name===r.name && b.agent===r.agent))
  }

  let previous
  function events(rows, now=Date.now()) {
    if(!rows.length) throw Error('No matching profile')
    return withDb('orchestration.db', db => {
      const [{seq}] = db.prepare('SELECT max(sequence) AS seq FROM messages').all()
      if(previous && previous.rows===rows && previous.seq===seq && now>=previous.at && now-previous.at<CACHE_TTL_MS) {
        return previous.events.filter(e=>e.at>=now-60000)
      }
      const msgCols = colSet(db,'messages')
      const payloadExpr = msgCols.has('payload') ? 'payload' : 'NULL'
      const messages = db.prepare(`
        SELECT id, from_handle, to_handle, type, ${payloadExpr} AS payload,
          unixepoch(created_at)*1000 AS at
        FROM messages
        WHERE created_at>=datetime(?,'unixepoch') AND created_at<=datetime(?,'unixepoch')
        ORDER BY sequence DESC LIMIT 100`).all(Math.floor((now-60000)/1000),Math.floor(now/1000))
      if(!messages.length) {
        previous={rows,seq,at:now,events:[]}
        return []
      }
      const {resolve} = resolveHandles(rows,db)
      const out = []
      for(const m of messages.reverse()) {
        if(isSystemHandle(m.from_handle) || isSystemHandle(m.to_handle)) continue
        // Tracked bot_requests (handoff/question) and their botAnswer/botRequestNotice
        // replies belong exclusively to activeCollaborations() / #flows.
        if(m.type==='handoff' || m.type==='question') continue
        if(m.type==='status') {
          const flags = parsePayloadFlags(m.payload)
          if(flags.hasAnswer || flags.noticeId) continue
        }
        const from = resolve(m.from_handle), to = resolve(m.to_handle)
        if(!from || !to || from===to) continue
        const mapped = eventTypeForFeed(m.type)
        if(!mapped) continue
        const ev = {id:m.id,from,to,at:m.at,type:mapped}
        if(m.type==='collaboration') ev.phase='start'
        if(m.type==='escalation' || m.type==='decision_gate') ev.phase='notice'
        out.push(ev)
      }
      previous={rows,seq,at:now,events:out}
      return out
    })
  }

  let collabCache = null
  const lastLiveById = new Map()

  function readWatermark(orchDb, orchTables) {
    const parts = []
    if(orchTables.has('messages')) {
      const r = orchDb.prepare('SELECT max(sequence) AS seq FROM messages').get()
      parts.push(r?.seq ?? '')
    } else parts.push('nm')
    if(orchTables.has('open_bot_requests')) {
      const r = orchDb.prepare('SELECT count(*) AS cnt FROM open_bot_requests').get()
      parts.push(r?.cnt ?? 0)
    } else parts.push('no')
    if(orchTables.has('bot_request_outcomes')) {
      const oc = colSet(orchDb,'bot_request_outcomes')
      const endedExpr = oc.has('ended_at') ? 'coalesce(sum(CASE WHEN ended_at IS NOT NULL THEN 1 ELSE 0 END),0)' : '0'
      const ansExpr = oc.has('outcome') ? "coalesce(sum(CASE WHEN outcome='answered' THEN 1 ELSE 0 END),0)" : '0'
      const recMaxExpr = oc.has('recorded_at') ? "coalesce(max(recorded_at),'')" : "''"
      const r = orchDb.prepare(`SELECT count(*) AS cnt, max(rowid) AS mr, ${endedExpr} AS ec, ${ansExpr} AS ac, ${recMaxExpr} AS rm FROM bot_request_outcomes`).get()
      parts.push(`${r?.cnt ?? 0}:${r?.mr ?? 0}:${r?.ec ?? 0}:${r?.ac ?? 0}:${r?.rm ?? ''}`)
    } else parts.push('nout')
    if(orchTables.has('dispatch_contexts')) {
      const r = orchDb.prepare("SELECT count(*) AS cnt FROM dispatch_contexts WHERE status IN ('pending','dispatched')").get()
      parts.push(r?.cnt ?? 0)
    } else parts.push('nd')
    if(orchTables.has('orchestration_cache_revisions')) {
      const r = orchDb.prepare('SELECT projection_facts AS pf, linked_worker_states AS lw FROM orchestration_cache_revisions WHERE id=1').get()
      parts.push(`${r?.pf ?? 0}:${r?.lw ?? 0}`)
    } else parts.push('ncr')
    if(hasFile('bot-items.sqlite')) {
      try {
        const bm = withDb('bot-items.sqlite', idb => {
          const it = tableSet(idb)
          const evt = it.has('item_events') ? (idb.prepare('SELECT max(id) AS mx FROM item_events').get()?.mx ?? 0) : 'ne'
          const oci = it.has('open_chat_items') ? (idb.prepare('SELECT count(*) AS cnt FROM open_chat_items').get()?.cnt ?? 0) : 'no'
          return `${evt}:${oci}`
        })
        parts.push(bm)
      } catch { parts.push('bi-err') }
    } else parts.push('nbi')
    return parts.join('|')
  }

  function activeCollaborations(botIds, now=Date.now()) {
    if(!botIds.length) return []
    const botKey = JSON.stringify([...botIds].sort())
    return withDb('orchestration.db', orchDb => {
      const orchTables = tableSet(orchDb)
      if(!orchTables.has('bot_requests')) return []
      const watermark = readWatermark(orchDb, orchTables)
      if(collabCache && collabCache.botKey===botKey && collabCache.watermark===watermark &&
          now>=collabCache.at && now-collabCache.at<CACHE_TTL_MS) {
        return collabCache.edges.filter(e => e.expiresAt==null || now<e.expiresAt)
      }

      const rosterSet = new Set(botIds)
      const hasMessages = orchTables.has('messages')
      const hasOpen = orchTables.has('open_bot_requests')
      const hasOutcomes = orchTables.has('bot_request_outcomes')
      const hasRuns = orchTables.has('runs')
      const hasRunAliases = orchTables.has('run_coordinator_handles')
      const hasWdd = orchTables.has('worker_dock_delegations')
      const hasSms = orchTables.has('structured_mail_sends')
      const hasDispatch = orchTables.has('dispatch_contexts')
      const hasProv = orchTables.has('message_dispatch_provenance')

      const reqCols = colSet(orchDb,'bot_requests')
      const msgCols = hasMessages ? colSet(orchDb,'messages') : new Set()
      const outCols = hasOutcomes ? colSet(orchDb,'bot_request_outcomes') : new Set()
      const dispCols = hasDispatch ? colSet(orchDb,'dispatch_contexts') : new Set()
      const runCols = hasRuns ? colSet(orchDb,'runs') : new Set()

      // Build reply/notice aggregation from top-200 messages (avoids unindexed messages.reply_to scan).
      const replyAgg = new Map()
      const escalatedDispatches = new Set()
      const recentMsgsById = new Map()
      if(hasMessages) {
        const hasSeq = msgCols.has('sequence')
        const hasReplyTo = msgCols.has('reply_to')
        const hasPayload = msgCols.has('payload')
        const hasSubject = msgCols.has('subject')
        const hasDelivered = msgCols.has('delivered_at')
        const hasRead = msgCols.has('read')
        const recent = orchDb.prepare(`
          SELECT id, from_handle, to_handle, type,
            ${hasReplyTo ? 'reply_to' : 'NULL'} AS reply_to,
            ${hasPayload ? 'payload' : 'NULL'} AS payload,
            ${hasSubject ? 'substr(subject,1,240)' : "''"} AS subject,
            ${hasDelivered ? 'delivered_at' : 'NULL'} AS delivered_at,
            ${hasRead ? 'read' : '1'} AS read,
            unixepoch(created_at)*1000 AS at
          FROM messages
          ORDER BY ${hasSeq ? 'sequence DESC' : 'created_at DESC'}
          LIMIT ?`).all(RECENT_MSG_LIMIT)
        for(const m of recent) {
          recentMsgsById.set(m.id, m)
          const flags = parsePayloadFlags(m.payload)
          const targetId = m.reply_to || flags.noticeId
          if(!targetId) continue
          let agg = replyAgg.get(targetId)
          if(!agg) {
            agg = {lastBotAnswerAt:null,hasCorrection:false,lastNoticeAt:null,lastReplyAt:null}
            replyAgg.set(targetId, agg)
          }
          if(m.at!=null) {
            if(agg.lastReplyAt==null || m.at>agg.lastReplyAt) agg.lastReplyAt = m.at
            if(flags.hasAnswer) {
              if(agg.lastBotAnswerAt==null || m.at>agg.lastBotAnswerAt) agg.lastBotAnswerAt = m.at
              if(flags.hasCorrection) agg.hasCorrection = true
            }
            if(flags.noticeId) {
              if(agg.lastNoticeAt==null || m.at>agg.lastNoticeAt) agg.lastNoticeAt = m.at
            }
          }
        }
        if(hasProv && hasDispatch) {
          const escIds = recent.filter(m => m.type==='escalation' && m.at!=null && now-m.at<=ESCALATION_WINDOW_MS).map(m => m.id)
          if(escIds.length) {
            const rows = orchDb.prepare(`
              SELECT DISTINCT dispatch_id FROM message_dispatch_provenance
              WHERE message_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(escIds))
            for(const r of rows) if(r.dispatch_id) escalatedDispatches.add(r.dispatch_id)
          }
        }
      }

      // Build run -> coordinator_orca_session_id map (with run_coordinator_handles fallback).
      const runCoordSession = new Map()
      if(hasRuns) {
        const sidExpr = runCols.has('coordinator_orca_session_id') ? 'coordinator_orca_session_id' : 'NULL'
        for(const r of orchDb.prepare(`SELECT id, ${sidExpr} AS sid FROM runs`).all()) {
          if(r.sid) runCoordSession.set(r.id, r.sid)
        }
      }
      if(hasRunAliases) {
        for(const a of orchDb.prepare("SELECT run_id, terminal_handle FROM run_coordinator_handles WHERE terminal_handle LIKE 'orca_session_id:%'").all()) {
          if(!runCoordSession.has(a.run_id)) runCoordSession.set(a.run_id, a.terminal_handle.slice(16))
        }
      }

      // Candidate message IDs: open_bot_requests UNION recent outcomes UNION 7d answered/no-endedAt handoffs UNION recent reply targets.
      const candSqlParts = []
      const candArgs = []
      if(hasOpen) candSqlParts.push('SELECT DISTINCT message_id FROM open_bot_requests')
      if(hasOutcomes) {
        const hasRecAt = outCols.has('recorded_at')
        const hasEndedAt = outCols.has('ended_at')
        const recentEpoch = Math.floor((now - OUTCOME_PULSE_WINDOW_MS)/1000)
        const handoffEpoch = Math.floor((now - HANDOFF_LOOKBACK_DAYS*86400000)/1000)
        if(hasRecAt || hasEndedAt) {
          const conds = []
          if(hasRecAt) { conds.push("unixepoch(recorded_at) >= ?"); candArgs.push(recentEpoch) }
          if(hasEndedAt) { conds.push("(ended_at IS NOT NULL AND unixepoch(ended_at) >= ?)"); candArgs.push(recentEpoch) }
          candSqlParts.push(`SELECT message_id FROM bot_request_outcomes WHERE ${conds.join(' OR ')}`)
        }
        if(hasOpen) {
          candSqlParts.push(`
            SELECT r.message_id FROM open_bot_requests op
            JOIN bot_requests child ON child.message_id = op.message_id
            JOIN bot_requests r ON r.message_id = child.record ->> '$.answersRequest'`)
        }
        candSqlParts.push(`
          SELECT r.message_id FROM bot_requests r
          JOIN bot_request_outcomes o ON o.message_id = r.message_id
          WHERE r.purpose='handoff' AND o.outcome IN ('answered','posted')
            AND ${hasEndedAt ? 'o.ended_at IS NULL' : '1=1'}
            AND unixepoch(r.created_at) >= ?`)
        candArgs.push(handoffEpoch)
      }
      const replyTargetIds = [...replyAgg.keys()]
      if(replyTargetIds.length) {
        candSqlParts.push('SELECT value AS message_id FROM json_each(?)')
        candArgs.push(JSON.stringify(replyTargetIds))
      }
      if(!candSqlParts.length) {
        collabCache = {botKey,watermark,at:now,edges:[]}
        lastLiveById.clear()
        return []
      }

      const takenExpr = reqCols.has('taken_by') ? 'r.taken_by' : 'NULL'
      const recExpr = reqCols.has('record') ? 'r.record' : "'{}'"
      const hasMsgDelivered = msgCols.has('delivered_at')
      const hasMsgRead = msgCols.has('read')
      const hasMsgSubject = msgCols.has('subject')
      const hasOutRec = outCols.has('recorded_at')
      const hasOutEnded = outCols.has('ended_at')

      const rawCandidates = orchDb.prepare(`
        WITH candidates AS MATERIALIZED (${candSqlParts.join(' UNION ')})
        SELECT
          r.message_id AS id,
          r.purpose AS kind,
          r.from_bot_id AS from_bot_id,
          r.to_bot_id AS to_bot_id,
          ${takenExpr} AS taken_by,
          ${recExpr} AS record_json,
          unixepoch(r.created_at)*1000 AS started_at,
          ${hasMessages ? 'm.from_handle' : 'NULL'} AS from_handle,
          ${hasMessages ? 'm.to_handle' : 'NULL'} AS to_handle,
          ${hasMsgDelivered ? 'm.delivered_at' : 'NULL'} AS delivered_at,
          ${hasMsgRead ? 'm.read' : '1'} AS read,
          ${hasMsgSubject ? 'substr(m.subject,1,240)' : "''"} AS subject,
          ${hasOutcomes ? 'o.outcome' : 'NULL'} AS outcome,
          ${hasOutRec ? 'unixepoch(o.recorded_at)*1000' : 'NULL'} AS recorded_at,
          ${hasOutEnded ? 'unixepoch(o.ended_at)*1000' : 'NULL'} AS ended_at,
          ${hasOpen ? 'EXISTS (SELECT 1 FROM open_bot_requests op WHERE op.message_id=r.message_id)' : '0'} AS is_open,
          ${hasSms ? 'EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id=r.message_id)' : '0'} AS has_structured_send,
          ${hasWdd ? '(SELECT target FROM worker_dock_delegations w WHERE w.message_id=r.message_id LIMIT 1)' : 'NULL'} AS wdd_target,
          ${hasOpen ? `EXISTS (
            SELECT 1 FROM open_bot_requests op
            JOIN bot_requests child ON child.message_id=op.message_id
            WHERE child.from_bot_id=r.to_bot_id
              AND child.record ->> '$.answersRequest'=r.message_id
          )` : '0'} AS has_open_child_req
        FROM candidates c
        CROSS JOIN bot_requests r ON r.message_id=c.message_id
        ${hasMessages ? 'LEFT JOIN messages m ON m.id=r.message_id' : ''}
        ${hasOutcomes ? 'LEFT JOIN bot_request_outcomes o ON o.message_id=r.message_id' : ''}
        WHERE r.purpose IN ('question','handoff')`).all(...candArgs)

      const candidates = []
      const targetSessionIds = new Set()
      const explicitItemIds = new Set()
      for(const row of rawCandidates) {
        if(!rosterSet.has(row.to_bot_id)) continue
        const fromBotId = row.from_bot_id
        const fromRaw = row.from_handle || ''
        const toRaw = row.to_handle || ''
        const isOwnerSender = fromBotId == null && fromRaw.startsWith('term_')
        if(!isOwnerSender) {
          if(!fromBotId || !rosterSet.has(fromBotId) || fromBotId===row.to_bot_id) continue
        }
        const rec = parseJson(row.record_json)
        const explicitItemId = rec && typeof rec.item === 'string' && rec.item ? rec.item : null
        if(explicitItemId) explicitItemIds.add(explicitItemId)
        let targetSessionId = null
        if(typeof row.taken_by === 'string' && row.taken_by.startsWith('session:')) {
          targetSessionId = row.taken_by.slice(8)
        } else if(toRaw.startsWith('orca_session_id:')) {
          targetSessionId = toRaw.slice(16)
        } else if(toRaw.startsWith('run:')) {
          targetSessionId = runCoordSession.get(toRaw.slice(4)) || null
        }
        if(!targetSessionId && row.wdd_target) targetSessionId = row.wdd_target
        if(targetSessionId) targetSessionIds.add(targetSessionId)

        const agg = replyAgg.get(row.id) || {lastBotAnswerAt:null,hasCorrection:false,lastNoticeAt:null,lastReplyAt:null}
        candidates.push({
          id:row.id,
          kind:row.kind==='handoff'?'handoff':'question',
          fromBotId:isOwnerSender?null:fromBotId,
          toBotId:row.to_bot_id,
          fromKind:isOwnerSender?'owner':'bot',
          toKind:'bot',
          fromRaw,
          toRaw,
          startedAt:Number(row.started_at)||0,
          deliveredAt:toMs(row.delivered_at),
          read:row.read==null?1:Number(row.read),
          subject:sanitizeText(row.subject,180),
          outcome:row.outcome || null,
          recordedAt:row.recorded_at!=null?Number(row.recorded_at):null,
          endedAt:row.ended_at!=null?Number(row.ended_at):null,
          isOpen:!!row.is_open,
          hasStructuredSend:!!row.has_structured_send,
          hasOpenChildReq:!!row.has_open_child_req,
          explicitItemId,
          targetSessionId,
          lastBotAnswerAt:agg.lastBotAnswerAt,
          hasCorrection:agg.hasCorrection,
          lastNoticeAt:agg.lastNoticeAt,
          lastReplyAt:agg.lastReplyAt
        })
      }

      if(!candidates.length) {
        collabCache = {botKey,watermark,at:now,edges:[]}
        lastLiveById.clear()
        return []
      }

      // Active & recent failed local dispatch_contexts.
      const activeDispatches = []
      const recentFailedDispatches = []
      if(hasDispatch) {
        const hasId = dispCols.has('id')
        const hasFor = dispCols.has('for_message_id')
        const hasOrigin = dispCols.has('origin_ref')
        const hasCreator = dispCols.has('creator_orca_session_id')
        const hasHostScope = dispCols.has('host_scope')
        const hasProgUpd = dispCols.has('progress_updated_at')
        const hasComp = dispCols.has('completed_at')
        const dRows = orchDb.prepare(`
          SELECT
            ${hasId ? 'id' : 'rowid'} AS id,
            status,
            ${hasCreator ? 'creator_orca_session_id' : 'NULL'} AS creator,
            ${hasFor ? 'for_message_id' : 'NULL'} AS for_message_id,
            ${hasOrigin ? 'origin_ref' : 'NULL'} AS origin_ref,
            unixepoch(created_at)*1000 AS created_at,
            ${hasProgUpd ? 'unixepoch(progress_updated_at)*1000' : 'NULL'} AS progress_at,
            ${hasComp ? 'unixepoch(completed_at)*1000' : 'NULL'} AS completed_at
          FROM dispatch_contexts
          WHERE ${hasHostScope ? "coalesce(host_scope ->> '$.hostId','local')='local'" : '1=1'}
            AND (status IN ('pending','dispatched')
              ${hasComp ? "OR (status IN ('failed','circuit_broken') AND unixepoch(completed_at) >= ?)" : ''})`)
          .all(...(hasComp ? [Math.floor((now-ESCALATION_WINDOW_MS)/1000)] : []))
        for(const d of dRows) {
          const item = {
            id:String(d.id),
            status:d.status,
            creator:d.creator || null,
            forMessageId:d.for_message_id || null,
            originRef:d.origin_ref || null,
            createdAt:Number(d.created_at)||0,
            updatedAt:Math.max(Number(d.created_at)||0, Number(d.progress_at)||0, Number(d.completed_at)||0),
            completedAt:d.completed_at!=null?Number(d.completed_at):null
          }
          if(d.status==='pending' || d.status==='dispatched') activeDispatches.push(item)
          else recentFailedDispatches.push(item)
        }
      }

      // Query 2 (agent-session-domain.db): PK lookups for lastTurn.state & strictly state='waiting' queue cards.
      const sessionTurn = new Map()
      const queuedSessions = new Set()
      if(targetSessionIds.size && hasFile('agent-session-domain.db')) {
        try {
          withDb('agent-session-domain.db', sdb => {
            const sTables = tableSet(sdb)
            const sList = JSON.stringify([...targetSessionIds])
            if(sTables.has('agent_session_records')) {
              const sRows = sdb.prepare(`
                SELECT session_id, record_json ->> '$.lastTurn.state' AS turn
                FROM agent_session_records
                WHERE session_id IN (SELECT value FROM json_each(?))`).all(sList)
              for(const sr of sRows) sessionTurn.set(sr.session_id, sr.turn || null)
            }
            if(sTables.has('journal_queue_cards')) {
              // Strictly state = 'waiting' (never 'returned' or 'withdrawn').
              const qRows = sdb.prepare(`
                SELECT DISTINCT session_id FROM journal_queue_cards
                WHERE state='waiting' AND session_id IN (SELECT value FROM json_each(?))`).all(sList)
              for(const qr of qRows) queuedSessions.add(qr.session_id)
            }
          })
        } catch { /* Optional session domain DB. */ }
      }

      // Query 3 (bot-items.sqlite): explicit item UIDs + open_chat_items covering lookup.
      const explicitItems = new Map()
      const openChatItems = new Map()
      if((explicitItemIds.size || targetSessionIds.size) && hasFile('bot-items.sqlite')) {
        try {
          withDb('bot-items.sqlite', idb => {
            const iTables = tableSet(idb)
            if(!iTables.has('items')) return
            if(explicitItemIds.size) {
              const eRows = idb.prepare(`
                SELECT uid, number, owner_bot_id, chat_id, status,
                  created_at, updated_at, last_activity_at, closed_at
                FROM items
                WHERE uid IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...explicitItemIds]))
              for(const it of eRows) {
                explicitItems.set(it.uid,{
                  uid:it.uid,number:it.number,botId:it.owner_bot_id,chatId:it.chat_id,
                  status:it.status,createdAt:Number(it.created_at)||0,
                  updatedAt:Math.max(Number(it.updated_at)||0,Number(it.last_activity_at)||0),
                  closedAt:it.closed_at!=null?Number(it.closed_at):null
                })
              }
            }
            if(targetSessionIds.size && iTables.has('open_chat_items')) {
              const oRows = idb.prepare(`
                SELECT i.uid, i.number, i.owner_bot_id, i.chat_id, i.status,
                  i.created_at, i.updated_at, i.last_activity_at, i.closed_at
                FROM open_chat_items o
                JOIN items i ON i.uid=o.uid
                WHERE o.chat_id IN (SELECT value FROM json_each(?))
                ORDER BY o.last_activity_at DESC, o.number DESC`).all(JSON.stringify([...targetSessionIds]))
              for(const it of oRows) {
                const key = it.owner_bot_id+'|'+it.chat_id
                if(!openChatItems.has(key)) openChatItems.set(key,[])
                openChatItems.get(key).push({
                  uid:it.uid,number:it.number,botId:it.owner_bot_id,chatId:it.chat_id,
                  status:it.status,createdAt:Number(it.created_at)||0,
                  updatedAt:Math.max(Number(it.updated_at)||0,Number(it.last_activity_at)||0),
                  closedAt:it.closed_at!=null?Number(it.closed_at):null
                })
              }
            }
          })
        } catch { /* Optional bot-items DB. */ }
      }

      // Deterministic 10-step evaluation per candidate.
      const edges = []
      const liveSnapshot = new Map()
      for(const c of candidates) {
        let linkedItem = null
        let matchedByChatItem = false
        let matchedByExplicitMsg = false
        if(c.explicitItemId) {
          // Strict explicit-item precedence: never fall back to chat-level items!
          linkedItem = explicitItems.get(c.explicitItemId) || null
        } else if(c.targetSessionId) {
          const list = openChatItems.get(c.toBotId+'|'+c.targetSessionId) || []
          linkedItem = list.find(it => it.createdAt >= c.startedAt - 60000) || null
          if(linkedItem) matchedByChatItem = true
        }

        const isClosedExplicit = !!(c.explicitItemId && linkedItem && (linkedItem.status==='done' || linkedItem.status==='canceled'))
        const isEndedAnsweredHandoff = c.kind==='handoff' && c.outcome==='answered' && c.endedAt!=null

        const matchDispatch = d => {
          if(d.forMessageId && d.forMessageId===c.id) { matchedByExplicitMsg = true; return true }
          if(isEndedAnsweredHandoff || isClosedExplicit) return false
          if(c.explicitItemId) {
            return d.originRef === 'bot-item:'+c.explicitItemId
          }
          if(linkedItem && d.originRef === 'bot-item:'+linkedItem.uid) return true
          return !!(c.targetSessionId && d.creator===c.targetSessionId && d.createdAt >= c.startedAt - 5000)
        }
        const matchedActive = activeDispatches.filter(matchDispatch)
        const matchedFailed = recentFailedDispatches.filter(d => {
          if(d.forMessageId && d.forMessageId===c.id) return true
          if(c.explicitItemId) return d.originRef === 'bot-item:'+c.explicitItemId
          if(linkedItem && d.originRef === 'bot-item:'+linkedItem.uid) return true
          return !!(c.targetSessionId && d.creator===c.targetSessionId && d.createdAt >= c.startedAt - 5000)
        })
        const activeWorkerCount = matchedActive.length
        const hasSubtaskEscalation = matchedActive.some(d => escalatedDispatches.has(d.id)) ||
          matchedFailed.some(d => escalatedDispatches.has(d.id)) ||
          (activeWorkerCount===0 && matchedFailed.length>0)

        const rawTurn = c.targetSessionId ? (sessionTurn.get(c.targetSessionId) || null) : null
        const turnState = rawTurn==='open' ? 'open' : rawTurn==='settled' ? 'settled' : null
        const hasQueuedCard = !!(c.targetSessionId && queuedSessions.has(c.targetSessionId))

        const isResolvedQuestion = c.kind==='question' && c.outcome!=null && activeWorkerCount===0
        const isClosedHandoff = c.kind==='handoff' &&
          (c.outcome==='unanswered' || c.outcome==='dropped' || isEndedAnsweredHandoff) &&
          activeWorkerCount===0
        const isAnsweredOpenHandoff = c.kind==='handoff' && c.outcome==='answered' && c.endedAt==null
        const allowTurnCheck = !isAnsweredOpenHandoff && !isClosedExplicit && !isResolvedQuestion && !isClosedHandoff
        const allowLive = !(isClosedExplicit && activeWorkerCount===0) && !isResolvedQuestion && !isClosedHandoff &&
          (!isAnsweredOpenHandoff || linkedItem!=null || activeWorkerCount>0 || c.hasOpenChildReq || c.hasStructuredSend || hasQueuedCard)

        let state = null
        let source = c.isOpen ? 'open_bot_requests' : 'handoff_item'
        if(allowLive) {
          if(linkedItem?.status==='needs_you') state = 'needs_you'
          else if(allowTurnCheck && turnState==='open') state = 'active'
          else if(activeWorkerCount>0) state = 'delegated'
          else if(linkedItem?.status==='working') state = 'active'
          else if(c.hasOpenChildReq || linkedItem?.status==='waiting' || linkedItem?.status==='planned') state = 'waiting'
          else if((c.isOpen || c.hasStructuredSend) &&
            (c.deliveredAt==null || c.read===0 || c.hasStructuredSend || hasQueuedCard)) {
            state = 'queued'
          } else if(c.kind==='question' && c.isOpen && c.outcome==null) state = 'active'
        }

        const confidence = (matchedByExplicitMsg || c.explicitItemId || c.hasStructuredSend || c.hasOpenChildReq || (c.isOpen && c.kind==='question'))
          ? 'exact'
          : matchedByChatItem || (!c.explicitItemId && activeWorkerCount>0 && !matchedByExplicitMsg)
            ? 'chat_inferred'
            : 'exact'

        const latestWorkerAt = matchedActive.reduce((max,d) => Math.max(max,d.updatedAt),0)
        const updatedAt = Math.max(c.startedAt, c.deliveredAt||0, c.lastReplyAt||0, linkedItem?.updatedAt||0, latestWorkerAt)
        const fromId = c.fromBotId || 'owner'

        if(state) {
          const edge = {
            id:c.id,
            type:'collaboration',
            kind:c.kind,
            state,
            direction:'outbound',
            from:fromId,
            to:c.toBotId,
            fromKind:c.fromKind,
            toKind:c.toKind,
            fromRaw:c.fromRaw,
            toRaw:c.toRaw,
            startedAt:c.startedAt,
            updatedAt,
            resolvedAt:null,
            expiresAt:null,
            ...(c.lastBotAnswerAt!=null && c.lastBotAnswerAt>=c.startedAt ? {lastRepliedAt:c.lastBotAnswerAt} : {}),
            subject:c.subject,
            itemId:linkedItem?.uid || null,
            itemNumber:linkedItem?.number ?? null,
            itemStatus:linkedItem?.status || null,
            workerCount:activeWorkerCount,
            recipientTurnState:turnState,
            chatSessionId:c.targetSessionId || null,
            hasSubtaskEscalation,
            source,
            confidence
          }
          edges.push(edge)
          liveSnapshot.set(c.id,{state,itemNumber:edge.itemNumber,workerCount:activeWorkerCount})

          // Mid-flight replied coexistence: emit a companion 10s return pulse without preempting the live edge.
          if(c.lastBotAnswerAt!=null && c.lastBotAnswerAt>=c.startedAt && now < c.lastBotAnswerAt + PULSE_MS.replied) {
            edges.push({
              id:c.id+':reply:'+c.lastBotAnswerAt,
              requestId:c.id,
              type:'collaboration',
              kind:c.kind,
              state:'replied',
              direction:'return',
              from:c.toBotId,
              to:fromId,
              fromKind:'bot',
              toKind:c.fromKind,
              fromRaw:c.toRaw,
              toRaw:c.fromRaw,
              startedAt:c.startedAt,
              updatedAt:c.lastBotAnswerAt,
              resolvedAt:c.lastBotAnswerAt,
              expiresAt:c.lastBotAnswerAt + PULSE_MS.replied,
              subject:c.subject,
              itemId:linkedItem?.uid || null,
              itemNumber:linkedItem?.number ?? null,
              itemStatus:linkedItem?.status || null,
              workerCount:0,
              recipientTurnState:turnState,
              chatSessionId:c.targetSessionId || null,
              hasSubtaskEscalation:false,
              source:'reply_pulse',
              confidence
            })
          }
          continue
        }

        // Step 9: Event-anchored terminal/progress pulse (strictly anchored to resolvedAt, NEVER startedAt).
        let pulseState = null, resolvedAt = null, pulseSource = 'outcome_pulse'
        if((c.outcome==='answered' && c.endedAt!=null) ||
           (c.explicitItemId && linkedItem?.status==='done' && linkedItem?.closedAt!=null)) {
          pulseState = 'completed'
          resolvedAt = (c.outcome==='answered' && c.endedAt!=null) ? c.endedAt : linkedItem.closedAt
        } else if((c.lastBotAnswerAt!=null && (c.lastNoticeAt==null || c.lastBotAnswerAt>=c.lastNoticeAt || c.hasCorrection)) ||
                  (c.outcome==='answered' && c.endedAt==null && c.recordedAt!=null)) {
          pulseState = 'replied'
          resolvedAt = c.lastBotAnswerAt ?? c.recordedAt
          if(c.lastBotAnswerAt!=null) pulseSource = 'reply_pulse'
        } else if(c.outcome==='unanswered' || c.outcome==='dropped' || c.lastNoticeAt!=null) {
          pulseState = 'unanswered'
          resolvedAt = c.recordedAt ?? c.lastNoticeAt ?? c.lastReplyAt
        }

        if(pulseState && resolvedAt!=null) {
          const expiresAt = resolvedAt + PULSE_MS[pulseState]
          liveSnapshot.set(c.id,{state:pulseState,itemNumber:linkedItem?.number ?? null,workerCount:0})
          if(now < expiresAt) {
            edges.push({
              id:c.id+':'+pulseState+':'+resolvedAt,
              requestId:c.id,
              type:'collaboration',
              kind:c.kind,
              state:pulseState,
              direction:'return',
              from:c.toBotId,
              to:fromId,
              fromKind:'bot',
              toKind:c.fromKind,
              fromRaw:c.toRaw,
              toRaw:c.fromRaw,
              startedAt:c.startedAt,
              updatedAt:resolvedAt,
              resolvedAt,
              expiresAt,
              subject:c.subject,
              itemId:linkedItem?.uid || null,
              itemNumber:linkedItem?.number ?? null,
              itemStatus:linkedItem?.status || null,
              workerCount:0,
              recipientTurnState:turnState,
              chatSessionId:c.targetSessionId || null,
              hasSubtaskEscalation:false,
              source:pulseSource,
              confidence
            })
          }
        }
      }

      edges.sort((a,b) =>
        a.from.localeCompare(b.from,'en') ||
        a.to.localeCompare(b.to,'en') ||
        a.id.localeCompare(b.id,'en'))
      lastLiveById.clear()
      for(const [k,v] of liveSnapshot) lastLiveById.set(k,v)
      collabCache = {botKey,watermark,at:now,edges}
      return edges.filter(e => e.expiresAt==null || now<e.expiresAt)
    })
  }

  function sessionInfo(folder, ids) {
    return query('agent-session-domain.db',`
      SELECT session_id AS id, record_json ->> '$.provider' AS agent,
        record_json ->> '$.options.model' AS model,
        record_json ->> '$.lastTurn.state' AS turn
      FROM agent_session_records
      WHERE session_id IN (SELECT value FROM json_each(?))
        AND record_json ->> '$.location.workspaceId'=?`,JSON.stringify(ids),'folder:'+folder)
  }

  function sessionModels(ids) {
    const unique=[...new Set((ids||[]).filter(Boolean))]
    if(!unique.length) return []
    return query('agent-session-domain.db',`
      SELECT session_id AS id,
        record_json ->> '$.provider' AS agent,
        record_json ->> '$.options.model' AS model
      FROM agent_session_records
      WHERE session_id IN (SELECT value FROM json_each(?))`,JSON.stringify(unique))
  }

  // Bot Detail -> Activity: includes recovered run: replies, owner (term_...) entries,
  // subtask escalation notices, botAnswer/botRequestNotice classification, linked items,
  // and cross-session self-handoff/question rows flagged selfSession: true.
  function collaborations(rows, id) {
    const folders = ownerFolders(rows)
    if(id && !Object.values(folders).includes(id)) throw Error('No matching Bot')
    return withDb('orchestration.db', orchDb => {
      const {handleMap, sessionToBot, runSessionMap, resolve} = resolveHandles(rows, orchDb)
      const botHandles = [...handleMap].filter(([,owner]) => owner===id).map(([handle]) => handle)
      if(!botHandles.length) return []
      const orchTables = tableSet(orchDb)
      const msgCols = colSet(orchDb,'messages')
      const hasPayload = msgCols.has('payload')
      const hasSubject = msgCols.has('subject')
      const hasSeq = msgCols.has('sequence')
      const hasReq = orchTables.has('bot_requests')
      const hasOut = orchTables.has('bot_request_outcomes')
      const hasProv = orchTables.has('message_dispatch_provenance')
      const hasDisp = orchTables.has('dispatch_contexts')

      const reqCols = hasReq ? colSet(orchDb,'bot_requests') : new Set()
      const outCols = hasOut ? colSet(orchDb,'bot_request_outcomes') : new Set()
      const raw = orchDb.prepare(`
        SELECT m.id, m.from_handle, m.to_handle, m.type,
          ${hasPayload ? 'm.payload' : 'NULL'} AS payload,
          ${hasSubject ? 'substr(m.subject,1,240)' : "''"} AS subject,
          unixepoch(m.created_at)*1000 AS at,
          ${hasReq && reqCols.has('record') ? "r.record ->> '$.item'" : 'NULL'} AS rec_item,
          ${hasOut ? 'o.outcome' : 'NULL'} AS outcome,
          ${hasOut && outCols.has('ended_at') ? 'o.ended_at' : 'NULL'} AS ended_at,
          ${hasProv && hasDisp ? 'd.creator_orca_session_id' : 'NULL'} AS prov_creator,
          ${hasProv && hasDisp ? 'd.origin_ref' : 'NULL'} AS prov_origin
        FROM messages m
        ${hasReq ? 'LEFT JOIN bot_requests r ON r.message_id=m.id' : ''}
        ${hasOut ? 'LEFT JOIN bot_request_outcomes o ON o.message_id=m.id' : ''}
        ${hasProv ? 'LEFT JOIN message_dispatch_provenance p ON p.message_id=m.id' : ''}
        ${hasProv && hasDisp ? 'LEFT JOIN dispatch_contexts d ON d.id=p.dispatch_id' : ''}
        WHERE (m.from_handle IN (SELECT value FROM json_each(?))
            OR m.to_handle IN (SELECT value FROM json_each(?)))
          AND m.type NOT IN ('worker_done','heartbeat')
          AND m.from_handle NOT LIKE 'orca:%'
        ORDER BY ${hasSeq ? 'm.sequence DESC' : 'm.created_at DESC'}
        LIMIT 250`).all(JSON.stringify(botHandles),JSON.stringify(botHandles))

      const explicitUids = [...new Set(raw.map(m => {
        if(m.rec_item) return m.rec_item
        if(typeof m.prov_origin === 'string' && m.prov_origin.startsWith('bot-item:')) return m.prov_origin.slice(9)
        return null
      }).filter(Boolean))]
      const itemNumbers = new Map()
      if(explicitUids.length && hasFile('bot-items.sqlite')) {
        try {
          const iRows = query('bot-items.sqlite',`
            SELECT uid, number, status FROM items
            WHERE uid IN (SELECT value FROM json_each(?))`,JSON.stringify(explicitUids))
          for(const ir of iRows) itemNumbers.set(ir.uid, {number:ir.number, status:ir.status})
        } catch { /* Optional bot-items DB. */ }
      }

      const results = []
      for(const m of raw) {
        if(results.length >= 100) break
        const isSubtaskEsc = m.from_handle?.startsWith('structworker_') && m.type==='escalation'
        let sender = isSubtaskEsc ? 'subtask' : resolve(m.from_handle)
        let recipient = resolve(m.to_handle)
        if(isSubtaskEsc) {
          if(!recipient && m.prov_creator) recipient = sessionToBot.get(m.prov_creator) || null
          if(recipient !== id && m.to_handle?.startsWith('run:')) {
            const sid = runSessionMap.get(m.to_handle.slice(4))
            if(sid) recipient = sessionToBot.get(sid) || null
          }
          if(recipient !== id) continue
        } else {
          if(!sender || !recipient) continue
          if(sender !== id && recipient !== id) continue
        }
        const selfSession = sender === recipient
        if(selfSession) {
          if(m.from_handle === m.to_handle || (m.type !== 'handoff' && m.type !== 'question')) continue
        }
        if(m.from_handle?.startsWith('structworker_') && !isSubtaskEsc) continue
        if(m.to_handle?.startsWith('structworker_') || m.to_handle?.startsWith('dispatch:')) continue

        const flags = parsePayloadFlags(m.payload)
        let type = 'message'
        if(m.type==='handoff') type = 'handoff'
        else if(m.type==='question') type = 'question'
        else if(m.type==='escalation' || m.type==='decision_gate') type = 'escalation'
        else if(m.type==='dispatch') type = 'handoff'
        else if(m.type==='collaboration') type = 'question'
        else if(flags.hasAnswer) type = 'reply'
        else if(flags.noticeId) type = 'unanswered'

        const live = lastLiveById.get(m.id)
        const itemUid = m.rec_item || (typeof m.prov_origin === 'string' && m.prov_origin.startsWith('bot-item:') ? m.prov_origin.slice(9) : null)
        const itemInfo = itemUid ? itemNumbers.get(itemUid) : null
        let state = live?.state || null
        if(!state && (type==='handoff' || type==='question')) {
          if(m.outcome==='answered' && m.ended_at!=null) state = 'completed'
          else if(m.outcome==='answered' || m.outcome==='posted') state = 'replied'
          else if(m.outcome==='unanswered' || m.outcome==='dropped') state = 'unanswered'
          else if(itemInfo?.status==='done') state = 'completed'
        }
        const entry = {
          id:m.id,
          from:sender,
          to:recipient,
          type,
          subject:sanitizeText(m.subject,240),
          at:Number(m.at)||0
        }
        if(selfSession) entry.selfSession = true
        if(state) entry.state = state
        if(live?.workerCount > 0) entry.workerCount = live.workerCount
        const itemNumber = live?.itemNumber ?? itemInfo?.number ?? null
        if(itemNumber != null) entry.itemNumber = itemNumber
        results.push(entry)
      }
      return results
    })
  }

  function organizationSignals(rows, now=Date.now()) {
    return withDb('orchestration.db', orchDb => {
      const {handleMap} = resolveHandles(rows, orchDb)
      const pairs = JSON.stringify(Object.fromEntries(handleMap))
      return orchDb.prepare(`
        WITH contacts AS MATERIALIZED (SELECT key AS handle, value AS owner FROM json_each(?))
        SELECT a.owner AS sender, b.owner AS recipient,
          sum(m.type IN ('handoff','dispatch')) AS handoffs,
          sum(m.type IN ('question','escalation','collaboration')) AS collaborations
        FROM messages m
        JOIN contacts a ON a.handle=m.from_handle
        JOIN contacts b ON b.handle=m.to_handle
        WHERE a.owner<>b.owner AND a.owner<>'owner' AND b.owner<>'owner'
          AND m.created_at>=datetime(?,'unixepoch')
          AND m.created_at<=datetime(?,'unixepoch')
          AND m.type IN ('handoff','dispatch','question','escalation','collaboration')
        GROUP BY a.owner, b.owner
        ORDER BY handoffs DESC, collaborations DESC, sender, recipient LIMIT 40`)
        .all(pairs,Math.floor((now-30*86400000)/1000),Math.floor(now/1000))
    })
  }

  function organizationChat(subject) {
    const chats = query('orchestration.db',`
      SELECT DISTINCT substr(to_handle,17) AS id FROM messages
      WHERE type='handoff' AND subject=? AND substr(to_handle,1,16)='orca_session_id:' LIMIT 2`,subject)
    return chats.length===1 ? chats[0].id : null
  }

  function readPrStatus(prRefs, botPrWatches=[], now=Date.now()) {
    const parsedList = []
    const seenKeys = new Set()
    for(const raw of prRefs) {
      const parsed = parsePrRef(raw)
      if(!parsed || seenKeys.has(parsed.prKey)) continue
      seenKeys.add(parsed.prKey)
      parsedList.push(parsed)
    }
    if(!parsedList.length) return {}

    const prMap = new Map()
    const keyByLower = new Map()
    const keyByUrl = new Map()
    for(const p of parsedList) {
      prMap.set(p.prKey,{url:p.url,checkState:null,prState:null,observedAt:0})
      keyByLower.set(p.prKey.toLowerCase(),p.prKey)
      keyByUrl.set(p.url.toLowerCase(),p.prKey)
    }
    const prKeys = parsedList.map(p => p.prKey)
    const prUrls = parsedList.map(p => p.url)

    if(hasFile('agent-session-domain.db')) {
      try {
        withDb('agent-session-domain.db', sdb => {
          const sTables = tableSet(sdb)
          const keyList = JSON.stringify(prKeys)
          if(sTables.has('pr_check_events')) {
            const evCols = colSet(sdb,'pr_check_events')
            const curExpr = evCols.has('is_current_head') ? 'is_current_head' : '0'
            const obsExpr = evCols.has('observed_at') ? 'observed_at' : '0'
            const idExpr = evCols.has('id') ? 'id' : 'rowid'
            const rows = sdb.prepare(`
              SELECT pr_key, verdict, ${curExpr} AS is_current_head, ${obsExpr} AS observed_at, ${idExpr} AS sort_id
              FROM pr_check_events
              WHERE pr_key IN (SELECT value FROM json_each(?))
              ORDER BY ${curExpr} DESC, ${obsExpr} DESC, ${idExpr} DESC`).all(keyList)
            const chosen = new Set()
            for(const r of rows) {
              const canon = keyByLower.get(String(r.pr_key || '').toLowerCase())
              if(!canon || chosen.has(canon)) continue
              const norm = normalizeCheckState(r.verdict)
              if(!norm) continue
              const entry = prMap.get(canon)
              entry.checkState = norm
              entry.observedAt = Number(r.observed_at) || 0
              chosen.add(canon)
            }
          }
          if(sTables.has('pr_pending_heads')) {
            const phCols = colSet(sdb,'pr_pending_heads')
            const movedCond = phCols.has('moved_at') ? 'moved_at IS NULL' : '1=1'
            const expCond = phCols.has('expires_at') ? '(expires_at IS NULL OR expires_at > ?)' : '1=1'
            const firstExpr = phCols.has('first_seen_at') ? 'first_seen_at' : '0'
            const args = phCols.has('expires_at') ? [keyList, now] : [keyList]
            const rows = sdb.prepare(`
              SELECT pr_key, ${firstExpr} AS first_seen_at
              FROM pr_pending_heads
              WHERE pr_key IN (SELECT value FROM json_each(?)) AND ${movedCond} AND ${expCond}`).all(...args)
            for(const r of rows) {
              const canon = keyByLower.get(String(r.pr_key || '').toLowerCase())
              if(!canon) continue
              const entry = prMap.get(canon)
              const seenAt = Number(r.first_seen_at) || 0
              if(!entry.checkState || seenAt > entry.observedAt) {
                entry.checkState = 'pending'
                entry.observedAt = seenAt
              }
            }
          }
          if(sTables.has('pr_check_contexts')) {
            const rows = sdb.prepare(`
              SELECT pr_key, last_state
              FROM pr_check_contexts
              WHERE pr_key IN (SELECT value FROM json_each(?))`).all(keyList)
            const rank = {failure:4,pending:3,success:2,cancelled:1,neutral:0}
            const bestCtx = new Map()
            for(const r of rows) {
              const canon = keyByLower.get(String(r.pr_key || '').toLowerCase())
              if(!canon) continue
              const norm = normalizeCheckState(r.last_state)
              if(!norm) continue
              const prev = bestCtx.get(canon)
              if(!prev || (rank[norm] ?? -1) > (rank[prev] ?? -1)) bestCtx.set(canon, norm)
            }
            for(const [canon, state] of bestCtx) {
              const entry = prMap.get(canon)
              if(!entry.checkState) entry.checkState = state
            }
          }
        })
      } catch { /* Optional PR check enrichment. */ }
    }

    try {
      const dir = profileDirPath()
      const ghRel = dir !== null
        ? (dir ? join(dir,'orca-github-cache.db') : 'orca-github-cache.db')
        : (hasFile('profiles/local-default/orca-github-cache.db') ? 'profiles/local-default/orca-github-cache.db' : null)
      if(ghRel && hasFile(ghRel)) {
        withDb(ghRel, gdb => {
          const gTables = tableSet(gdb)
          if(!gTables.has('rows')) return
          const rows = gdb.prepare(`
            SELECT value FROM rows
            WHERE key LIKE 'pr%'
              AND json_extract(value,'$.data.url') IN (SELECT value FROM json_each(?))`)
            .all(JSON.stringify(prUrls))
          for(const r of rows) {
            const obj = parseJson(r.value)
            const data = obj?.data
            if(!data || typeof data !== 'object') continue
            const canon = keyByUrl.get(String(data.url || '').toLowerCase())
            if(!canon) continue
            const entry = prMap.get(canon)
            if(typeof data.url === 'string' && data.url) entry.url = data.url
            if(typeof data.state === 'string' && !entry.prState) entry.prState = data.state.toLowerCase()
            if(!entry.checkState) {
              const state = normalizeCheckState(data.checksSummary?.state) || normalizeCheckState(data.checksStatus)
              if(state) entry.checkState = state
            }
          }
        })
      }
    } catch { /* Optional GitHub cache enrichment. */ }

    for(const w of botPrWatches) {
      const parsed = parsePrRef(w?.pr_subject)
      if(!parsed) continue
      const canon = keyByLower.get(parsed.prKey.toLowerCase())
      if(!canon) continue
      const entry = prMap.get(canon)
      const data = parseJson(w.data)
      if(data && typeof data === 'object') {
        if(!entry.checkState) {
          const state = normalizeCheckState(data.checksStatus || data.checkState || data.verdict || data.checksSummary?.state)
          if(state) entry.checkState = state
        }
        if(typeof data.url === 'string' && data.url) entry.url = data.url
        if(typeof data.state === 'string' && !entry.prState) entry.prState = data.state.toLowerCase()
      }
    }

    const out = {}
    for(const [canon, info] of prMap) {
      out[canon] = {
        url: info.url,
        checkState: info.checkState,
        prState: info.prState
      }
    }
    return out
  }

  function workload(bots, now=Date.now()) {
    const since = now-86400000
    const botIdsJson = JSON.stringify(bots.map(b=>b.id))
    let items = [], itemLinks = [], botPrWatches = []
    withDb('bot-items.sqlite', idb => {
      items = idb.prepare(`
        SELECT i.uid,i.number,i.owner_bot_id botId,i.chat_id chatId,i.status,
          substr(i.title,1,180) title,i.last_activity_at updatedAt,
          group_concat(l.ref) links
        FROM items i LEFT JOIN item_links l ON l.item_uid=i.uid AND l.kind='dispatch'
        WHERE i.owner_bot_id IN (SELECT value FROM json_each(?))
          AND (i.closed_at IS NULL OR i.closed_at>=?)
        GROUP BY i.uid ORDER BY i.number DESC`).all(botIdsJson,since)
      if(!items.length) return
      const itemUidsJson = JSON.stringify(items.map(i=>i.uid))
      const iTables = tableSet(idb)
      if(iTables.has('item_links')) {
        try {
          const linkCols = colSet(idb,'item_links')
          const orderCol = linkCols.has('added_event') ? 'added_event DESC' : 'rowid DESC'
          itemLinks = idb.prepare(`
            SELECT item_uid AS itemUid, kind, ref
            FROM item_links
            WHERE item_uid IN (SELECT value FROM json_each(?))
            ORDER BY ${orderCol}`).all(itemUidsJson)
        } catch { /* Optional enriched links. */ }
      }
      if(iTables.has('bot_pr_watches')) {
        try {
          const watchCols = colSet(idb,'bot_pr_watches')
          const prRefList = itemLinks.filter(l=>l.kind==='pr').map(l=>l.ref)
          if(watchCols.has('pr_subject') && prRefList.length) {
            botPrWatches = idb.prepare(`
              SELECT bot_id, pr_subject, item_uid, data
              FROM bot_pr_watches
              WHERE item_uid IN (SELECT value FROM json_each(?))
                 OR pr_subject IN (SELECT value FROM json_each(?))`).all(itemUidsJson, JSON.stringify(prRefList))
          } else {
            botPrWatches = idb.prepare(`
              SELECT bot_id, pr_subject, item_uid, data
              FROM bot_pr_watches
              WHERE item_uid IN (SELECT value FROM json_each(?))`).all(itemUidsJson)
          }
        } catch { /* Optional PR watch metadata. */ }
      }
    })
    let workers = []
    withDb('orchestration.db', orchDb => {
      workers = orchDb.prepare(`
        SELECT d.id,d.task_id taskId,d.creator_orca_session_id creator,d.assignee_orca_session_id session,
          d.creator_dispatch_id parent,d.status,w.worktree_id workspace,w.state,
          coalesce(nullif(w.start_options ->> '$.runtime.model',''),
            nullif(w.start_options ->> '$.launch.effective.model','')) model,
          nullif(w.start_options ->> '$.launch.requested.model','') requestedModel,
          coalesce(nullif(w.start_options ->> '$.launch.effective.agent',''),
            nullif(w.start_options ->> '$.agent',''),
            nullif(w.start_options ->> '$.launch.requested.agent','')) agent,
          substr(coalesce(t.task_title,t.display_name),1,180) title,
          unixepoch(coalesce(d.completed_at,d.progress_updated_at,w.updated_at,d.created_at))*1000 updatedAt
        FROM dispatch_contexts d JOIN tasks t ON t.id=d.task_id
        LEFT JOIN worker_dispatches w ON w.dispatch_id=d.id
        WHERE (d.completed_at IS NULL OR unixepoch(d.completed_at)>=?)
          AND coalesce(d.host_scope->>'$.hostId','local')='local'`).all(Math.floor(since/1000))
      if(workers.length && tableSet(orchDb).has('worker_terminal_resources')) {
        try {
          const wtrCols = colSet(orchDb,'worker_terminal_resources')
          if(wtrCols.has('owner_dispatch_id') && wtrCols.has('release_state')) {
            const idsJson = JSON.stringify(workers.map(w=>w.id))
            const resRows = orchDb.prepare(`
              SELECT owner_dispatch_id AS dispatchId, release_state AS releaseState
              FROM worker_terminal_resources
              WHERE owner_dispatch_id IN (SELECT value FROM json_each(?))`).all(idsJson)
            const byDispatch = new Map(resRows.map(r=>[r.dispatchId,r.releaseState]))
            for(const w of workers) {
              const rs = byDispatch.get(w.id)
              if(rs) w.dbReleaseState = rs
            }
          }
        } catch { /* Optional terminal resource state. */ }
      }
    })
    const prRefs = itemLinks.filter(l => l.kind==='pr').map(l => l.ref)
    const prStatus = prRefs.length ? readPrStatus(prRefs, botPrWatches, now) : {}
    const sessionIds = [...new Set([
      ...workers.map(w=>w.creator),
      ...workers.map(w=>w.session),
      ...items.map(i=>i.chatId)
    ].filter(Boolean))]
    const sessions = sessionIds.length ? query('agent-session-domain.db',`
      SELECT session_id,
        record_json ->> '$.location.workspaceId' AS workspace,
        record_json ->> '$.provider' AS agent,
        record_json ->> '$.options.model' AS model
      FROM agent_session_records WHERE session_id IN (SELECT value FROM json_each(?))`,JSON.stringify(sessionIds)) : []
    return {items,workers,sessions,itemLinks,prStatus}
  }

  function reports(steps) {
    // Project only delivery metadata and the close note of a tagged item.
    const tags = JSON.stringify(steps.map(s=>s.tag))
    const inbox = query('orchestration.db',`
      SELECT substr(subject,1,17) tag,substr(to_handle,17) chatId FROM messages
      WHERE type='handoff' AND substr(to_handle,1,16)='orca_session_id:'
      AND substr(subject,1,17) IN (SELECT value FROM json_each(?))`,tags)
    const results = query('bot-items.sqlite',`
      SELECT substr(title,1,17) tag,owner_bot_id botId,chat_id chatId,number,status,
        CASE WHEN status='done' THEN substr(close_note,1,1600) END note
      FROM items WHERE substr(title,1,17) IN (SELECT value FROM json_each(?))`,tags)
    return steps.flatMap(s=>{
      const items = results.filter(r=>r.tag===s.tag && r.botId===s.botId)
      const chats = [...new Set(inbox.filter(r=>r.tag===s.tag).map(r=>r.chatId))]
      if(chats.length>1 || items.length>1 || (items.length && chats.length && items[0].chatId!==chats[0])) return []
      return items.length ? items : chats.length ? [{tag:s.tag,chatId:chats[0],botId:s.botId}] : []
    })
  }

  return {bindings,events,activeCollaborations,sessionInfo,sessionModels,collaborations,organizationSignals,organizationChat,workload,reports}
}

function eventTypeForFeed(type) {
  if(type==='dispatch') return 'dispatch'
  if(type==='collaboration') return 'collaboration'
  if(type==='escalation' || type==='decision_gate') return 'escalation'
  if(type==='handoff' || type==='question') return null
  return 'message'
}

export function correlate(rows, sessions, messages) {
  const owners = new Map()
  for(const row of rows) if(row.folder) {
    const key = 'folder:'+row.folder
    owners.set(key, owners.has(key) ? null : row.id)
  }
  const byId = new Map(sessions.map(s => [s.session_id, owners.get(s.workspace)]))
  const result = []
  for(const {id,sender,recipient,type,at,payload} of messages) {
    if(type==='handoff' || type==='question') continue
    if(type==='status' && payload) {
      const flags = parsePayloadFlags(typeof payload === 'string' ? payload : JSON.stringify(payload))
      if(flags.hasAnswer || flags.noticeId) continue
    }
    const from = sender?.startsWith?.('term_') ? 'owner' : byId.get(sender)
    const to = recipient?.startsWith?.('term_') ? 'owner' : byId.get(recipient)
    if(!from || !to || from===to) continue
    const mapped = eventTypeForFeed(type)
    if(!mapped) continue
    const event = {id,from,to,at,type:mapped}
    if(type==='collaboration') event.phase='start'
    if(type==='escalation' || type==='decision_gate') event.phase='notice'
    result.push(event)
  }
  return result
}
