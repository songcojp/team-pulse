import {join} from 'node:path'
import {existsSync,readdirSync} from 'node:fs'
import {runtimePaths} from './paths.mjs'

// Orca CLI does not expose configured model IDs or a metadata-only event feed.
// Project only the necessary columns. A missing profile/schema disables the feature.
export function localMetadata(root=runtimePaths().data) {
  function query(path,sql,...args) {
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(join(root,path),{readOnly:true,allowExtension:false})
    try {
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=100')
      return db.prepare(sql).all(...args)
    } finally { db.close() }
  }
  function bindings(roster) {
    // Some Orca hosts use a single named profile or a flat data root.
    // Never pick an arbitrary account when several profiles exist.
    let path='profiles/local-default/profile-state.db'
    if(!existsSync(join(root,path))){
      if(existsSync(join(root,'profile-state.db')))path='profile-state.db'
      else{
        const options=readdirSync(join(root,'profiles'),{withFileTypes:true})
          .filter(d=>d.isDirectory() && existsSync(join(root,'profiles',d.name,'profile-state.db')))
        if(options.length!==1)throw Error('No unique Orca profile')
        path=join('profiles',options[0].name,'profile-state.db')
      }
    }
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
  function events(rows,now=Date.now()) {
    if(!rows.length) throw Error('No matching profile')
    const [{seq}]=query('orchestration.db','SELECT max(sequence) AS seq FROM messages')
    if(previous && previous.rows===rows && previous.seq===seq && now>=previous.at && now-previous.at<10000) {
      return previous.events.filter(e=>e.at>=now-60000)
    }
    const messages=query('orchestration.db',`
      SELECT id,substr(from_handle,17) AS sender,substr(to_handle,17) AS recipient,
        type,unixepoch(created_at)*1000 AS at FROM messages
      WHERE created_at>=datetime(?,'unixepoch') AND created_at<=datetime(?,'unixepoch')
        AND substr(from_handle,1,16)='orca_session_id:' AND substr(to_handle,1,16)='orca_session_id:'
      ORDER BY sequence DESC LIMIT 100`,Math.floor((now-60000)/1000),Math.floor(now/1000))
    if(!messages.length) {
      previous={rows,seq,at:now,events:[]}
      return []
    }
    const ids=[...new Set(messages.flatMap(m=>[m.sender,m.recipient]))]
    const sessions=query('agent-session-domain.db',`
      SELECT session_id,record_json ->> '$.location.workspaceId' AS workspace
      FROM agent_session_records WHERE session_id IN (SELECT value FROM json_each(?))`,JSON.stringify(ids))
    const events=correlate(rows,sessions,messages.reverse())
    previous={rows,seq,at:now,events}
    return events
  }
  function activeCollaborations(botIds) {
    if(!botIds.length)return []
    // An acknowledged handoff can still be working. Older answered rows often
    // have no end stamp, so require live work linked to the same handoff.
    return query('orchestration.db',`
      WITH roster AS MATERIALIZED (SELECT value AS id FROM json_each(?)),
      open AS MATERIALIZED (SELECT DISTINCT message_id FROM open_bot_requests)
      SELECT r.message_id AS id,r.from_bot_id AS "from",r.to_bot_id AS "to",unixepoch(r.created_at)*1000 AS at
      FROM bot_requests r
      JOIN roster a ON a.id=r.from_bot_id JOIN roster b ON b.id=r.to_bot_id
      LEFT JOIN bot_request_outcomes o ON o.message_id=r.message_id
      WHERE a.id<>b.id AND r.purpose IN ('handoff','question') AND (
        (o.message_id IS NULL AND r.message_id IN (SELECT message_id FROM open)) OR
        (r.purpose='handoff' AND o.outcome IN ('answered','posted') AND o.ended_at IS NULL AND (
          EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id=r.message_id) OR
          EXISTS (SELECT 1 FROM open p JOIN bot_requests child ON child.message_id=p.message_id
                  WHERE child.from_bot_id=r.to_bot_id AND child.record->>'$.answersRequest'=r.message_id) OR
          EXISTS (SELECT 1 FROM worker_dock_delegations relation JOIN dispatch_contexts d
                    ON d.creator_orca_session_id=relation.target
                  WHERE relation.message_id=r.message_id AND d.status IN ('pending','dispatched')
                    AND d.created_at>=r.created_at AND coalesce(d.host_scope->>'$.hostId','local')='local')
        ))
      )
      ORDER BY r.from_bot_id,r.to_bot_id,r.message_id`,JSON.stringify(botIds))
      .map(row=>({...row,type:'collaboration'}))
  }
  function sessionInfo(folder,ids) {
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
    if(!unique.length)return []
    return query('agent-session-domain.db',`
      SELECT session_id AS id,
        record_json ->> '$.provider' AS agent,
        record_json ->> '$.options.model' AS model
      FROM agent_session_records
      WHERE session_id IN (SELECT value FROM json_each(?))`,JSON.stringify(unique))
  }
  function contacts(rows,id) {
    const members=new Map()
    for(const row of rows) if(row.folder) {
      const key='folder:'+row.folder
      members.set(key,members.has(key)?null:row.id)
    }
    const folders=Object.fromEntries([...members].filter(([,owner])=>owner))
    if(id && !Object.values(folders).includes(id)) throw Error('No matching Bot')
    const sessions=query('agent-session-domain.db',`
      SELECT 'orca_session_id:' || s.session_id AS handle, f.value AS owner
      FROM agent_session_records s JOIN json_each(?) f
        ON (s.record_json ->> '$.location.workspaceId')=f.key`,JSON.stringify(folders))
    return JSON.stringify(Object.fromEntries(sessions.map(s=>[s.handle,s.owner])))
  }
  // Filter before limiting so unrelated traffic cannot displace this Bot's rows.
  function collaborations(rows,id) {
    return query('orchestration.db',`
      WITH contacts AS MATERIALIZED (SELECT key AS handle, value AS owner FROM json_each(?))
      SELECT m.id, a.owner AS sender, b.owner AS recipient, m.type,
             substr(m.subject,1,240) AS subject, unixepoch(m.created_at)*1000 AS at
      FROM messages m
      JOIN contacts a ON m.from_handle=a.handle
      JOIN contacts b ON m.to_handle=b.handle
      WHERE (a.owner=? OR b.owner=?) AND a.owner<>b.owner
      ORDER BY m.sequence DESC LIMIT 100`,contacts(rows,id),id,id)
      .map(m=>({id:m.id,from:m.sender,to:m.recipient,type:eventType(m.type),
        subject:(m.subject||'').replace(/[\u0000-\u001f\u007f]/g,' ').trim(),at:m.at}))
  }
  function organizationSignals(rows,now=Date.now()) {
    return query('orchestration.db',`
      WITH contacts AS MATERIALIZED (SELECT key AS handle,value AS owner FROM json_each(?))
      SELECT a.owner AS sender,b.owner AS recipient,
        sum(m.type IN ('handoff','dispatch')) AS handoffs,
        sum(m.type IN ('question','escalation','collaboration')) AS collaborations
      FROM messages m JOIN contacts a ON a.handle=m.from_handle
      JOIN contacts b ON b.handle=m.to_handle
      WHERE a.owner<>b.owner AND m.created_at>=datetime(?,'unixepoch')
        AND m.created_at<=datetime(?,'unixepoch')
        AND m.type IN ('handoff','dispatch','question','escalation','collaboration')
      GROUP BY a.owner,b.owner ORDER BY handoffs DESC,collaborations DESC,sender,recipient LIMIT 40`,
    contacts(rows),Math.floor((now-30*86400000)/1000),Math.floor(now/1000))
  }
  function organizationChat(subject) {
    const chats=query('orchestration.db',`
      SELECT DISTINCT substr(to_handle,17) AS id FROM messages
      WHERE type='handoff' AND subject=? AND substr(to_handle,1,16)='orca_session_id:' LIMIT 2`,subject)
    return chats.length===1 ? chats[0].id : null
  }
  function workload(bots,now=Date.now()){
    const since=now-86400000
    const items=query('bot-items.sqlite',`
      SELECT i.uid,i.number,i.owner_bot_id botId,i.chat_id chatId,i.status,
        substr(i.title,1,180) title,i.last_activity_at updatedAt,
        group_concat(l.ref) links
      FROM items i LEFT JOIN item_links l ON l.item_uid=i.uid AND l.kind='dispatch'
      WHERE i.owner_bot_id IN (SELECT value FROM json_each(?))
        AND (i.closed_at IS NULL OR i.closed_at>=?)
      GROUP BY i.uid ORDER BY i.number DESC`,JSON.stringify(bots.map(b=>b.id)),since)
    const workers=query('orchestration.db',`
      SELECT d.id,d.creator_orca_session_id creator,d.assignee_orca_session_id session,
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
        AND coalesce(d.host_scope->>'$.hostId','local')='local'`,Math.floor(since/1000))
    const sessionIds=[...new Set([
      ...workers.map(w=>w.creator),
      ...workers.map(w=>w.session),
      ...items.map(i=>i.chatId)
    ].filter(Boolean))]
    const sessions=sessionIds.length?query('agent-session-domain.db',`
      SELECT session_id,
        record_json ->> '$.location.workspaceId' AS workspace,
        record_json ->> '$.provider' AS agent,
        record_json ->> '$.options.model' AS model
      FROM agent_session_records WHERE session_id IN (SELECT value FROM json_each(?))`,JSON.stringify(sessionIds)):[]
    return {items,workers,sessions}
  }
  function reports(steps){
    // Project only delivery metadata and the close note of a tagged item.
    const tags=JSON.stringify(steps.map(s=>s.tag))
    const inbox=query('orchestration.db',`
      SELECT substr(subject,1,17) tag,substr(to_handle,17) chatId FROM messages
      WHERE type='handoff' AND substr(to_handle,1,16)='orca_session_id:'
      AND substr(subject,1,17) IN (SELECT value FROM json_each(?))`,tags)
    const results=query('bot-items.sqlite',`
      SELECT substr(title,1,17) tag,owner_bot_id botId,chat_id chatId,number,status,
        CASE WHEN status='done' THEN substr(close_note,1,1600) END note
      FROM items WHERE substr(title,1,17) IN (SELECT value FROM json_each(?))`,tags)
    return steps.flatMap(s=>{
      const items=results.filter(r=>r.tag===s.tag && r.botId===s.botId)
      const chats=[...new Set(inbox.filter(r=>r.tag===s.tag).map(r=>r.chatId))]
      if(chats.length>1 || items.length>1 || (items.length && chats.length && items[0].chatId!==chats[0]))return []
      return items.length?items:chats.length?[{tag:s.tag,chatId:chats[0],botId:s.botId}]:[]
    })
  }
  return {bindings,events,activeCollaborations,sessionInfo,sessionModels,collaborations,organizationSignals,organizationChat,workload,reports}
}
function eventType(type) {
  if(['handoff','dispatch'].includes(type)) return 'dispatch'
  if(['question','escalation','collaboration'].includes(type)) return 'collaboration'
  return 'message'
}
export function correlate(rows,sessions,messages) {
  const owners=new Map()
  for(const row of rows) if(row.folder) {
    const key='folder:'+row.folder
    owners.set(key,owners.has(key)?null:row.id)
  }
  const byId=new Map(sessions.map(s=>[s.session_id,owners.get(s.workspace)]))
  const result=[]
  for(const {id,sender,recipient,type,at} of messages) {
    const from=byId.get(sender),to=byId.get(recipient)
    if(!from || !to || from===to) continue
    const event={id,from,to,at,type:eventType(type)}
    // Only a collaboration message is an untracked start. A question is
    // represented by the request table when that source is available.
    if(type==='collaboration')event.phase='start'
    if(type==='escalation')event.phase='notice'
    result.push(event)
  }
  return result
}
