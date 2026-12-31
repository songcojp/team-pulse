// Snapshot-only presentation. Counts here are global, independent of the task filters.
const pools=['G','O','T','P']
const bands={
  ok:['●','working','rtOk'],low:['△','waiting','rtLow'],critical:['◆','blocked','rtCritical'],
  empty:['■','blocked','rtEmpty'],unknown:['?','idle','unknown']
}
const states={
  unknown:bands.unknown,
  online:['●','working','rtOnline'],degraded:['△','waiting','rtDegraded'],offline:['×','sub','rtOffline'],
  live:['●','working','rtLive'],exited:['○','sub','rtExited'],unverifiable:['?','idle','rtUnverifiable'],
  in_progress:['●','working','rtInProgress'],succeeded:['✓','working','rtSucceeded'],
  failed:['×','blocked','rtFailed'],stopped:['‖','paused','rtStopped'],
  reclaimable:['△','waiting','rtReclaimable'],active:['◇','done','flowStateActive'],released:['○','sub','rtReleased'],
  success:['✓','working','rtPassed'],failure:['×','blocked','rtFailed'],cancelled:['×','blocked','rtFailed'],
  pending:['△','waiting','rtPending'],held:['●','waiting','rtHeld'],free:['○','sub','rtFree']
}
const icons={
  pr:'M6 8v8m12 0v-5a6 6 0 0 0-6-6m3-3-3 3 3 3M6 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 14a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm12 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  url:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2m3 6a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  dispatch:'M3 11 21 3l-8 18-2-8-8-2Zm8 2 10-10',
  file:'M5 2h9l5 5v15H5ZM14 2v6h5M8 12h8m-8 4h6',
  automation:'M13 2 4 14h7l-1 8 10-12h-8Z'
}
const linkOrder=Object.keys(icons)
const count=value=>Number.isFinite(value) && value>=0 ? value : '—'
const list=value=>Array.isArray(value) ? value.filter(Boolean) : []
const eligible=job=>job.kind==='worker' || job.kind==='item'

function quotaBand(pool){
  const pct=pool?.remainingPct
  if(!Number.isFinite(pct) || pct<0 || pct>100 || pool.status!=='ok' || pool.enabled!==true)return 'unknown'
  const expected=pct>=40?'ok':pct>=15?'low':pct>0?'critical':'empty'
  return pool.band===expected ? expected : 'unknown'
}

function externalUrl(raw){
  if(typeof raw!=='string' || !/^https?:\/\//i.test(raw) || /[\s\\]/.test(raw))return null
  try{
    const url=new URL(raw)
    if(['https:','http:'].includes(url.protocol) && !url.username && !url.password)return url.href
  }catch{}
  return null
}

export function runtimeUI({$,esc,t,time,renderInto}){
  let data={},locale,hostDetails='',selectedTask='',inlineTask=''
  const label=(key,args)=>esc(t(key,args))
  const value=text=>esc(text || '—')
  const bool=flag=>label(flag===true?'rtYes':flag===false?'rtNo':'unknown')
  const field=(name,html)=>`<dt>${name}</dt><dd>${html}</dd>`
  const pill=(tone,html)=>`<span class="rtPill" style="color:var(--${tone})">${html}</span>`
  const colored=(tone,html)=>`<span style="color:var(--${tone})">${html}</span>`
  function state(name,badge=false){
    const stale=data.error && ['online','live','active','in_progress'].includes(name)
    const [glyph,tone,key]=!stale && Object.hasOwn(states,name) ? states[name] : bands.unknown
    return (badge?pill:colored)(tone,glyph+' '+label(key))
  }
  function date(raw){
    if(raw==null || !Number.isFinite(+new Date(raw)))return ''
    return new Date(raw).toLocaleString(locale,{year:'numeric',month:'short',day:'numeric',
      hour:'2-digit',minute:'2-digit',timeZoneName:'short'})
  }
  function poolMarkup(id,full=false){
    const pool=data.quotas?.pools?.[id]
    const ratio=`${count(pool?.active)}/${count(pool?.cap)}`
    if(pool?.enabled===false && pool.band==='disabled' && pool.status==='disabled'){
      return `<span class="rtPill quiet" role="img" aria-label="${label('rtDisabled',{id})}">⊘ <s>${id}</s>: ${label('rtOff')}</span>`+
        (full?' <span>'+ratio+'</span>':'')
    }
    const band=quotaBand(pool)
    const [glyph,tone,key]=bands[band]
    const pct=pool?.remainingPct
    const remaining=band==='unknown'?'—':pct>0 && pct<1 && !full?'&lt;1%':pct+'%'
    return pill(tone,`${glyph} ${id} ${remaining} ${ratio} ${label(key)}`)
  }
  function totals(){
    const {activeTotal,globalCap,reclaimableCount:n,creditFlags}=data.quotas || {}
    const flags=[creditFlags?.useAiCredits,creditFlags?.useG1Credits]
    const credits=flags.includes(true)?'rtCreditsOn':flags.every(v=>v===false)?'rtCreditsOff':'rtCreditsUnknown'
    const args={count:count(n)}
    return `<span>${label('rtActive',{active:count(activeTotal),cap:count(globalCap)})}</span>`+
      colored(n>0?'waiting':'sub',`${n>0?'△ ':''}<span class="rtLong">${label('rtReclaim',args)}</span><span class="rtShort">${label('rtShortReclaim',args)}</span>`)+
      pill(credits==='rtCreditsOn'?'done':'sub',(credits==='rtCreditsOn'?'ⓘ ':'')+label(credits))
  }
  function memory(m,full){
    if(!m)return label('rtUnavailable')
    const {freeMb:f,totalMb:n}=m
    const gib=!full && f>=1024 && n>=1024
    const qty=v=>gib?(v/1024).toFixed(1):count(v)
    const size=label('rtRam',{free:qty(f),total:qty(n),unit:gib?'GiB':'MiB'})
    return size+(m.lowMemory===true?' '+colored('waiting','△ '+label('rtLowRam')):'')
  }
  function locks(host,full){
    const rows=list(host.locks)
    if(full && rows.length)return rows.map(l=>value(l.resource)+' '+state(l.state)).join('<br>')
    const held=rows.filter(l=>l.state==='held').length
    const unknown=!Array.isArray(host.locks) || rows.some(l=>!['held','free'].includes(l.state))
    return (held?'● ':unknown?'? ':'○ ')+label(held===1?'rtLock':'rtLocks',{count:held || (unknown?'—':0)})
  }
  function hostMarkup(host,full=false){
    if(!host)return label('rtUnavailable')
    const local=host.kind==='local'
    const parts=[value(host.name)+' '+state(host.status)]
    if(local)parts.push(memory(host.memory,full),`<span class="rtUnit">${locks(host,full)}</span>`)
    if(full || !local && host.status==='offline'){
      const seen=full?date(host.lastSeenAt):time(host.lastSeenAt)
      parts.push(label('rtLastSeen',{time:seen||'—'}))
    }
    return `<span>${parts.join(' · ')}</span>`
  }
  function details(local,peers,stale){
    const q=data.quotas
    const poolRows=pools.map(id=>{
      const reset=date(q?.pools?.[id]?.resetsAt)
      return `<div class="rtLine"><span>${poolMarkup(id,true)}</span><span>${reset?label('rtReset',{time:reset}):label('rtResetUnknown')}</span></div>`
    }).join('')
    const workers=list(q?.reclaimableWorkers).map(w=>[w.dispatchId,w.agent,w.workspace].map(value).join(' · '))
    const trees=Array.isArray(data.worktrees)?list(data.worktrees).filter(w=>w.hostId==='local').length:'—'
    return `<h3>${label('rtHostsTitle')}</h3>${stale}<div class="rtColumns"><div>${poolRows}
      <div class="rtLine">${totals()}</div></div><div>
      <dl>${['useAiCredits','useG1Credits'].map(key=>field(key,bool(q?.creditFlags?.[key]))).join('')}
      ${field(label('rtReclaimable'),workers.join('<br>') || (q?.reclaimableCount===0?'0':label('rtUnavailable')))}
      ${field(label('rtTrees'),trees)}</dl>
      ${[local,...peers].map(host=>`<div class="rtLine">${hostMarkup(host,true)}</div>`).join('')}</div></div>`
  }
  function update(snapshot,language){
    if(snapshot===data && language===locale)return
    data=snapshot
    locale=language
    const hosts=list(data.hosts)
    const local=hosts.find(h=>h.kind==='local'), peers=hosts.filter(h=>h.kind==='paired')
    const stale=data.error?label('rtStale',{time:date(data.at ?? data.quotas?.updatedAt)||'—'}):''
    $('rtStale').hidden=!stale
    renderInto('rtStale',stale)
    renderInto('rtPools',pools.map(id=>poolMarkup(id)).join(''))
    renderInto('rtTotals',totals())
    renderInto('rtLocal',hostMarkup(local))
    renderInto('rtPeer',peers.map(h=>hostMarkup(h)).join(''))
    hostDetails=details(local,peers,stale)
    renderInto('rtDetails',hostDetails)
  }
  const toggle=$('rtToggle'),panel=$('rtDetails')
  toggle.onclick=()=>{
    panel.hidden=!panel.hidden
    toggle.setAttribute('aria-expanded',String(!panel.hidden))
    ;(panel.hidden?toggle:panel).focus({preventScroll:true})
  }
  panel.onkeydown=e=>{
    if(e.key==='Escape' && !e.isComposing){e.preventDefault();toggle.click()}
  }

  function worker(job){
    if(job.kind!=='worker')return ''
    const tree=job.worktreeMeta
    return `<div class="rt rtWorker"><div class="rtBadges">
      ${state(job.liveness || 'unverifiable',true)}${job.outcome?state(job.outcome,true):''}
      ${['active','reclaimable'].includes(job.terminalState)?state(job.terminalState,true):''}</div>
      ${tree?`<div class="rtTree"><span class="cut">${value(tree.repo)}</span> · <span class="cut">${value(tree.branch)}</span>
        <span>· ${label('rtTerm',{count:count(tree.liveTerminalCount)})}</span>
        ${tree.isMainWorktree===true?pill('sub',label('rtMain')):''}</div>`:''}</div>`
  }
  function linkMarkup(link,index){
    const {kind,ref,redacted}=link
    const icon=`<svg width="14" height="14" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[kind]}"/></svg>`
    const key=`rt-link-${index}`
    const href=externalUrl(link.url)
    // Never copy a raw ref to an attribute. Redacted non-links have no interactive descendants.
    if(redacted && (!href || !['pr','url'].includes(kind)))return `<div class="rtLine rtLink quiet">${icon} ${kind==='file'?'[sensitive file]':'[redacted]'}</div>`
    if(kind==='pr' || kind==='url'){
      const anchor=href?`<a data-key="${key}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${value(link.label || href)}</a>`:label('rtUnavailable')
      const check=kind==='pr' && Object.hasOwn(link,'checkState')?state(link.checkState,true):''
      return `<div class="rtLine rtLink">${icon}<span>${anchor}</span>${check}</div>`
    }
    const safe=typeof ref==='string'?ref.replace(/[\u0000-\u001f\u007f]/g,'').trim():''
    const dispatch=kind==='dispatch' && data.tasks.find(task=>task.kind==='worker' &&
      task.id==='dispatch:'+safe && task.canFocus===true)
    const action=dispatch?`data-focus="${esc(dispatch.id)}"`:'data-rt-copy'
    return `<div class="rtLine rtLink">${icon}<span class="rtValue">${value(safe)}</span>
      ${safe?`<button class="rtControl" data-key="${key}" ${action}>${label(dispatch?'rtFocus':'rtCopy')}</button>`:''}
      <span role="status"></span></div>`
  }
  async function copy(button){
    const row=button.closest('.rtLink')
    try{
      await navigator.clipboard.writeText(row.querySelector('.rtValue').textContent)
      row.querySelector('[role=status]').textContent=t('rtCopied')
    }catch{
      row.querySelector('[role=status]').textContent=t('rtCopyUnavailable')
    }
  }
  function taskDetails(job,selector=''){
    const links=job?.links,tree=job?.worktreeMeta
    const sorted=list(links).filter(l=>Object.hasOwn(icons,l.kind))
      .sort((a,b)=>linkOrder.indexOf(a.kind)-linkOrder.indexOf(b.kind))
    const content=sorted.map(linkMarkup).join('') || label(Array.isArray(links) && !links.length?'rtNoLinks':'rtUnavailable')
    const rows=job?.kind==='worker'?[
      ['rtTaskId',value(job.taskId)],['rtDispatchId',value(job.dispatchId)],['rtLiveness',state(job.liveness)],
      ['rtOutcome',job.outcome?state(job.outcome):'—'],['rtTerminal',job.terminalState?state(job.terminalState):'—']
    ]:[]
    if(tree)rows.push(['rtRepository',value(tree.repo)],['rtBranch',value(tree.branch)],
      ['rtMainTree',bool(tree.isMainWorktree)],['rtTerminals',count(tree.liveTerminalCount)])
    return `<section class="detailSection rt"><h3>${label('rtLinks')}</h3>${selector}${content}</section>
      <section class="detailSection rt"><h3>${label('rtDiagnostics')}</h3>
      ${rows.length?`<dl>${rows.map(([key,html])=>field(label(key),html)).join('')}</dl>`:label('rtUnavailable')}
      ${job?.terminalState==='reclaimable'?`<p>${label('rtNote')}</p>`:''}</section>`
  }
  function control(job,container,hasBot){
    if(!eligible(job))return ''
    const open=!hasBot && job.id===inlineTask
    const aria=hasBot && container==='list'?'aria-haspopup="dialog" aria-controls="detail"':
      hasBot?'aria-controls="rtTaskDetails"':`aria-expanded="${open}"`
    return `<div class="rt rtAction"><button class="rtControl" data-key="rt-${container}-${esc(job.id)}"
      data-rt-task="${esc(job.id)}" ${aria}>${label('rtDetails')}</button></div>`+
      (open?`<div class="rt rtInline">${taskDetails(job)}</div>`:'')
  }
  function modal(jobs){
    const choices=jobs.filter(eligible)
    const job=choices.find(j=>j.id===selectedTask) || choices[0]
    selectedTask=job?.id
    const selector=choices.length>1?`<select aria-label="${label('rtTask')}" data-key="rtTask" id="rtTask">
      ${choices.map(j=>`<option value="${esc(j.id)}" ${j===job?'selected':''}>${label(j.kind==='item'?'item':'workers')} · ${value(j.title)} · ${value(j.dispatchId || j.id)}</option>`).join('')}</select>`:''
    renderInto('rtTaskDetails',taskDetails(job,selector))
    renderInto('rtModalHosts',hostDetails)
  }
  function select(id){selectedTask=id}
  function toggleInline(id){inlineTask=inlineTask===id?'':id}
  return {update,worker,modal,select,control,toggleInline,copy}
}
