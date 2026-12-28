export function commandUI({$,esc,t,pulse,act,editOwner,taskBinding,context}){
  const panel=$('commandCenter'),goal=$('goal')
  let draft=[],draftId='',saving=false,showArchive=false,origin,signature='',form=null,notice='',planKey=''
  const expanded=new Set(),collapsed=new Set()
  const states=()=>({
    queued:t('queued'),sending:t('dispatching'),sent:t('sent'),
    working:t('working'),blocked:t('followUp'),uncertain:t('deliveryCheck'),
    review:t('review'),accepted:t('approved')
  })
  const active=()=>context().data.bots.filter(b=>!b.paused)
  const action=(id,label,cls='link')=>`<button class="${cls}" data-action="${id}">${label}</button>`
  const option=(value,text,selected)=>`<option value="${esc(value)}" ${value===selected?'selected':''}>${esc(text)}</option>`
  function plan(){
    $('plan').hidden=!draft.length
    $('missionTitle').parentElement.classList.toggle('ccGap',!!draft.length)
    $('steps').innerHTML=draft.map((s,i)=>`<div class="ccBox ccStep" data-index="${i}">
      <select data-field="botId" aria-label="${t('assignee')} ${i+1}">${option('',t('chooseBot'),'')}${active().map(b=>option(b.id,b.name,s.botId)).join('')}</select>
      <select data-field="after" aria-label="${t('dependency')} ${i+1}">
        ${option(0,t('now'),s.after)}
        ${i?option(-1,t('allPrior'),s.after):''}
        ${draft.slice(0,i).map((_,n)=>option(n+1,t('afterStep',{n:n+1}),s.after)).join('')}
      </select>
      <button class="icon" data-remove="${i}" aria-label="${t('remove')} ${i+1}">×</button>
      <textarea data-field="task" aria-label="${t('task')} ${i+1}" placeholder="${t('deliverable')}" rows="2" maxlength="300">${esc(s.task)}</textarea>
    </div>`).join('')
    validate()
  }
  function validate(){
    const offline=saving || !context().data.at || context().data.error
    const invalid=!goal.value.trim() || !$('due').validity.valid
    $('suggest').disabled=!!offline || invalid || !!draft.length
    $('custom').disabled=!!offline || invalid || !!draft.length
    $('addStep').disabled=saving || draft.length>=12
    $('startMission').disabled=!!offline || invalid || draft.length>12 || !draft.length ||
      draft.some(s=>!s.task.trim() || !active().some(b=>b.id===s.botId))
    $('startMission').textContent=t('sendPlan')+' · '+draft.length
    goal.readOnly=saving || !!draft.length
    for(const el of panel.querySelectorAll('#steps :is(button,textarea,select),#cancelPlan,#priority,#due'))el.disabled=saving
    $('commandFeedback').textContent=t(notice)
  }
  function step(s,i,m,binding){
    const color=({accepted:'mint',review:'waiting',working:'message',uncertain:'blocked',blocked:'blocked'})[s.state]||'sub'
    const open=form?.id===m.id && form.tag===s.tag
    const check=s.state==='review'
    const can=['sent','blocked','working','uncertain'].includes(s.state)
    const history=s.history.map(h=>`<p class="ccNote quiet">${esc([h.tag,h.report,h.reason].filter(Boolean).join(' · '))}</p>`).join('')
    return `<div class="ccBox" data-step="${i}">
      <div class="row"><span class="ccId">${String(i+1).padStart(2,'0')}</span><strong class="flex">${esc(s.name)}</strong>
        <span class="ccStatus" style="color:var(--${color})">${states()[s.state]}</span></div>
      <p class="ccNote">${esc(s.task)}</p>
      <div class="row"><small class="flex">${esc(s.tag)} ${s.item?' · Item #'+s.item:''}
        ${s.after?' · '+(s.after===-1?t('afterAll'):t('afterStep',{n:s.after})):''}</small>
        ${binding}${action('chat',s.chatId?t('taskChat'):t('homeChat'))}</div>
      ${history?`<details><summary class="quiet">${t('revisionLog')} · ${s.history.length}</summary>${history}</details>`:''}
      ${s.report?`<p class="ccReport ccNote"><small>${s.manual?t('manualReport'):t('deliveryReport')}</small>${esc(s.report)}</p>`:''}
      ${s.state==='uncertain'?`<p class="quiet">${t('checkChat')}</p>`:''}
      ${open?`<div class="ccAction"><textarea rows="3" maxlength="${form.op==='report'?1600:400}" aria-label="${t('notes')}" placeholder="${form.op==='report'?t('evidence'):t('revisionHint')}" data-note>${esc(form.note)}</textarea><div class="row">${action('cancel',t('cancel'))}${action('confirm',form.op==='report'?t('submitReport'):t('sendRevision'),'primary')}</div></div>`:
        `<div class="row">${can?action('report',t('recordReport')):''}${check||can?action('return',t('requestRevision')):''}
        ${check?action('accept',t('accept'),'primary end'):''}</div>`}
    </div>`
  }
  function render(){
    const {data,locale}=context(),all=data.missions||[],live=all.filter(m=>!m.closed)
    const pending=live.flatMap(m=>m.steps).filter(s=>s.state==='review').length
    const count=pending || live.length
    $('commandCount').hidden=!count
    $('commandCount').textContent=count ? String(count) : ''
    $('commandToggle').title=t('command')+(pending ? ' · '+t('pendingReviews')+' '+pending : '')
    $('commandToggle').setAttribute('aria-expanded',String(!panel.hidden))
    document.querySelector('.orgOwner')?.setAttribute('aria-expanded',String(!panel.hidden))
    if(panel.hidden)return
    const optionKey=JSON.stringify([locale,active().map(b=>[b.id,b.name])])
    if(optionKey!==planKey){
      planKey=optionKey
      if(draft.length)plan()
    }
    const labels={commandTitle:t('command'),goalLabel:t('goalLabel'),priorityLabel:t('priority'),dueLabel:t('due'),
      suggest:t('buildPlan'),custom:t('manualPlan'),planningHint:t('planningHint'),
      planTitle:t('planTitle'),cancelPlan:t('editGoal'),dispatchHint:t('dispatchHint'),
      addStep:t('addStep'),missionTitle:t('deliveryReview')+' · '+live.length,
      toggleArchive:showArchive?t('hideClosed'):t('archive')+' · '+(all.length-live.length)}
    for(const [id,value] of Object.entries(labels))$(id).textContent=value
    goal.placeholder=t('goalExample')
    const bindings=new Map(all.flatMap(m=>m.steps).map(s=>{
      const task=data.tasks.find(row=>row.botId===s.botId &&
        (s.item ? row.kind==='item' && row.number===s.item : s.chatId && row.id===s.chatId))
      return [s,taskBinding(task || s)]
    }))
    const key=JSON.stringify([locale,all,[...bindings.values()],showArchive,saving,form?.tag,form?.op,data.error])
    if(signature!==key){
      signature=key
      const list=showArchive?all:live
      const was=$('missions').querySelector('textarea:focus')
      $('missions').innerHTML=list.map((m,index)=>{
        const count=m.steps.filter(s=>s.state==='accepted').length
        const review=m.steps.filter(s=>s.state==='review').length
        const progress=Math.round(100*count/m.steps.length)
        const late=!m.closed && m.due && new Date(m.due+'T23:59:59')<new Date()
        return `<details data-mission="${esc(m.id)}" class="ccBox" ${expanded.has(m.id)||(!collapsed.has(m.id) && !index)?'open':''}>
          <summary><strong class="flex">${esc(m.goal)}</strong><span class="ccId">${esc(m.priority)} · ${count}/${m.steps.length} · ${progress}%</span></summary>
          <div class="ccTrack"><div style="width:${progress}%"></div></div>
          <div class="row"><small class="flex">${m.closed?t('approved'):t('pendingReviews')+' '+review} · ${t('progress')}</small>
          <small style="color:var(--${late?'blocked':'sub'})">${late?t('overdue')+' ':''}${esc(m.due)}</small></div>
          ${m.steps.map((s,i)=>step(s,i,m,bindings.get(s))).join('')}</details>`
      }).join('')||`<div class="ccBlank"><h3>${t('emptyGoals')}</h3><p class="quiet">${t('goalsHint')}</p></div>`
      for(const b of $('missions').querySelectorAll('button'))b.disabled=saving||!!data.error
      if(was)$('missions').querySelector('textarea')?.focus({preventScroll:true})
    }
    validate()
  }
  function show(open,trigger){
    panel.hidden=!open
    if(open){
      origin=trigger
      render()
      panel.scrollIntoView({block:'start'})
      goal.focus({preventScroll:true})
    }else{
      $('ownerEditor').hidden=true
      render()
      origin?.focus()
    }
  }
  async function send(input){
    if(saving)return
    saving=true
    notice=''
    render()
    try{
      await pulse.mission(input)
      form=null
      if(input.op==='start'){
        draft=[];goal.value='';draftId='';$('due').value='';plan()
        expanded.add(input.id)
        notice='planSaved'
      }else if(input.op==='accept'){
        showArchive=true
        notice='stepAccepted'
      }else notice='updated'
    }catch{notice='updateError'}
    finally{saving=false;render()}
  }
  $('commandToggle').onclick=e=>show(panel.hidden,e.currentTarget)
  $('commandClose').onclick=()=>show(false)
  $('editName').onclick=()=>editOwner($('ownerEditor').hidden)
  goal.oninput=$('due').oninput=validate
  const blank=()=>({botId:'',task:'',after:0})
  function start(auto){
    notice=''
    draftId=Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('')
    draft=auto?pulse.suggest(goal.value.trim(),active(),t,context().data.planning):[{...blank(),task:goal.value.trim().slice(0,300)}]
    if(draft.length>12){draft=[];notice='tooMany'}
    plan()
  }
  $('suggest').onclick=()=>start(true)
  $('custom').onclick=()=>start(false)
  $('addStep').onclick=()=>{draft.push(blank());plan()}
  $('cancelPlan').onclick=()=>{draft=[];notice='';plan();goal.focus()}
  $('steps').oninput=e=>{
    const key=e.target.dataset.field
    if(!key)return
    const s=draft[e.target.closest('[data-index]').dataset.index]
    s[key]=key==='after'?Number(e.target.value):e.target.value
    validate()
  }
  $('steps').onclick=e=>{
    if(!e.target.hasAttribute('data-remove'))return
    const i=Number(e.target.dataset.remove)
    draft.splice(i,1)
    draft.forEach((s,j)=>{if(!j || s.after===i+1)s.after=0;else if(s.after>i+1)s.after--})
    plan()
  }
  $('startMission').onclick=()=>send({op:'start',id:draftId,goal:goal.value,priority:$('priority').value,due:$('due').value,steps:draft})
  $('toggleArchive').onclick=()=>{showArchive=!showArchive;render()}
  $('missions').addEventListener('toggle',e=>{
    const id=e.target.dataset.mission
    if(id && e.target.isConnected){
      ;(e.target.open?expanded:collapsed).add(id)
      ;(e.target.open?collapsed:expanded).delete(id)
    }
  },true)
  $('missions').oninput=e=>{if(form && e.target.hasAttribute('data-note'))form.note=e.target.value}
  $('missions').onclick=e=>{
    const op=e.target.dataset.action
    if(!op || saving)return
    const id=e.target.closest('[data-mission]').dataset.mission
    const index=Number(e.target.closest('[data-step]').dataset.step)
    const s=context().data.missions.find(m=>m.id===id).steps[index]
    const input={op,id,index,tag:s.tag}
    if(op==='chat')return act('chat',s.botId,s.chatId)
    if(op==='accept')return send(input)
    if(op==='confirm'){
      if(form.note.trim())return send(form)
      return $('missions').querySelector('textarea')?.focus()
    }
    form=op==='cancel'?null:{...input,note:''}
    render()
    $('missions').querySelector('textarea')?.focus()
  }
  return {show,render}
}
