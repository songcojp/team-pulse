export function organizationSetup({$,esc,t,pulse,option,setOptions,renderInto,reportName,onApplied,context}) {
  const dialog = $('draftDialog'), picker = $('draftBot'), rows = $('draftRows')
  const all = $('draftAll'), selected = new Set()
  const description = $('draftDescription'), tree = $('draftTree')
  const request = $('draftRequest')
  let showTree = true
  let busy = '', failed = false, currentId, chosen = '', notice = ''
  const guided = value => ['organization','reporting','departments'].includes(value)

  function preview(items) {
    renderInto('draftTree',items.map(({kind,name,depth,changed})=>{
      const title = kind==='owner' ? reportName(null) : kind==='unassigned' ? t('unassigned') : name
      const classes = [kind!=='bot' && 'branch',changed && 'changed',!depth && 'root'].filter(Boolean).join(' ')
      return `<li class="${classes}" style="--depth:${Number(depth)}">${esc(title)}</li>`
    }).join(''))
  }

  function render() {
    const {data,bots,teams,parents,saving} = context()
    const draft = data.organizationDraft
    const entry = $('organizationSetup')
    entry.disabled = saving || !bots.size && !draft
    entry.classList.toggle('hasDraft',!!draft)
    entry.textContent = t(draft ? 'draftResume' : 'draftTitle')
    if (draft?.id !== currentId) {
      currentId = draft?.id
      selected.clear()
      rows.scrollTop = tree.scrollTop = 0
      request.open = false
      showTree = true
      notice = ''
    }
    if (!dialog.open) return

    const names = new Map()
    for (const {name} of bots.values()) names.set(name,(names.get(name)||0)+1)
    const active = [...bots.values()].filter(b=>!b.paused && names.get(b.name)===1)
    const choose = !draft && !failed
    const text = draft ? guided(draft.mode) : !!description.value.trim()
    // Keep a lost recipient distinct from automatic routing.
    const unavailable = chosen && !active.some(b=>b.id===chosen)
    const ready = draft?.state==='ready' && Array.isArray(draft.rows)
    const changes = ready ? draft.rows : []
    const stale = draft && (draft.state==='invalid' || draft.state==='ready' && (!ready ||
      text && changes.length && !draft.preview?.length ||
      changes.some(row=>!['department','unit'].includes(row.kind) &&
        (!bots.has(row.id) || typeof row.parent==='string' && !bots.has(row.parent)))))
    const blocked = !!(busy || data.error || failed)
    $('draftChoose').hidden = $('draftStart').hidden = !choose
    if (choose) {
      const missing = unavailable ? option(chosen,t('draftHelperUnavailable',{name:reportName(chosen)}),true) : ''
      setOptions('draftBot',option('',t('draftAutomatic'))+missing+active.map(b=>option(b.id,b.name)).join(''),chosen)
    }
    picker.disabled = blocked || !active.length
    description.disabled = blocked
    description.placeholder = t('draftExample')
    $('draftCount').textContent = description.value.length+' / 4000'
    $('draftStart').disabled = blocked || !active.length || unavailable || description.value.length>4000
    request.hidden = !draft || !text
    if (!request.hidden) {
      request.querySelector('summary').textContent = t('draftRequest')
      if (request.querySelector('p').textContent!==draft.description) request.querySelector('p').textContent = draft.description
    }
    $('draftRevise').hidden = !text || !(ready || stale)
    $('draftRevise').disabled = blocked
    $('draftDiscard').hidden = !draft
    $('draftDiscard').disabled = !!busy || !!data.error
    $('draftRefresh').hidden = !failed && (!draft || ready || stale)
    $('draftRefresh').disabled = !!busy

    const status = $('draftStatus')
    const batchStatus = draft?.profileEdit ? 'draftProfileReady' : 'draftBatchReady'
    const key = busy ? 'draftBusy' : data.error ? 'offline' : failed ? 'draftFailed' :
      stale ? 'draftInvalid' : ready ? changes.length ? (text?batchStatus:'draftReady') : 'draftEmpty' : draft?.state==='unknown' ? 'draftUnknown' :
      draft ? 'draftPending' : !active.length ? 'draftUnavailable' : text ? 'draftPrivacy' : 'draftIntro'
    status.classList.toggle('error',!!(data.error || failed || stale || draft?.state==='unknown'))
    const message = (notice && key==='draftIntro' ? t(notice)+' ' : '')+t(key,{name:reportName(draft?.botId)})
    if (status.textContent!==message) status.textContent = message

    const review = changes.length && !stale
    $('draftSelection').hidden = $('draftApply').hidden = !review
    $('draftTabs').hidden = !review || !text
    tree.hidden = !review || !text || !showTree
    rows.hidden = !review || !tree.hidden
    if (!review) return
    if (text) {
      $('draftSeeTree').setAttribute('aria-pressed',String(showTree))
      $('draftSeeChanges').setAttribute('aria-pressed',String(!showTree))
      $('draftSeeChanges').textContent = t('draftChanges',{count:changes.length})
      preview(draft.preview)
    }
    $('draftSelection').querySelector('span').textContent = t(text ? 'draftConfirmAll' : 'draftAll')
    const change = (label,a,b) => `<span class="change">${esc(t(label))} · ${esc(a)} → ${esc(b)}</span>`
    renderInto('draftRows',changes.map(row=>{
      const node=row.kind==='unit' ? (row.type==='source'?'draftSource':'draftGroup') :
        row.kind==='department'?'draftTeam':'draftRole'
      if(row.remove)return `<div class="flex"><strong>${esc(row.name||reportName(row.id))}</strong>
        ${change(node,row.name||reportName(row.id),t('remove'))}<small>${esc(row.reason)}</small></div>`
      const rename=row.previous && row.previous!==row.name ? change(node,row.previous,row.name) : ''
      if(row.kind==='unit')return `<div class="flex"><strong>${esc(row.name)}</strong>${rename}
        ${row.created||row.fromParent!==row.toParent?change(node,row.created?t('draftNew'):row.fromParent,row.toParent):''}
        ${row.members?change('membersScope',row.before.join(', ')||'—',row.after.join(', ')||'—'):''}
        <small>${esc(row.reason)}</small></div>`
      if (row.kind==='department') {
        const from = row.created ? t('draftNew') : row.fromParent || t('draftRoot')
        return `<div class="flex"><strong>${esc(row.name)}</strong>${rename}
          ${row.created||row.fromParent!==row.toParent?change('draftParent',from,row.toParent || t('draftRoot')):''}<small>${esc(row.reason)}</small></div>`
      }
      const from = teams.get(bots.get(row.id).team)
      const to = teams.get(row.team) || row.teamLabel || row.team
      const manager = parents.has(row.id) ? reportName(parents.get(row.id)) : t('unassigned')
      const details = `
        <span class="flex"><strong>${esc(reportName(row.id))}</strong>
        ${row.team ? change('draftTeam',from,to) : ''}
        ${Object.hasOwn(row,'title') ? change('draftRole',row.oldTitle||'—',row.title||'—') : ''}
        ${Object.hasOwn(row,'parent') ? change('reportsTo',manager,row.parent===false?t('unassigned'):reportName(row.parent)) : ''}
        <small>${esc(row.reason)}${text ? '' : ' · '+esc(t('draftSignals',{count:row.signals}))}</small></span>`
      return text ? `<div>${details}</div>` :
        `<label><input type="checkbox" value="${esc(row.id)}" data-key="${esc(row.id)}">${details}</label>`
    }).join(''))
    for (const box of rows.querySelectorAll('input')) {
      box.disabled = blocked
      box.checked = selected.has(box.value)
    }
    all.disabled = blocked
    all.checked = selected.size===changes.length
    all.indeterminate = !!selected.size && !all.checked
    $('draftApply').textContent = draft.profileEdit ? t('save') :
      text ? t('draftApplyAll',{count:changes.length}) : t('draftApply',{count:selected.size})
    $('draftApply').disabled = blocked || !selected.size || text && !all.checked
  }

  async function run(op,revise=false) {
    if (busy) return
    const input = {op}
    const draft = context().data.organizationDraft
    if (op==='start') {
      if ($('draftStart').disabled) return
      if (chosen) input.botId = chosen
      if (description.value.trim()) Object.assign(input,{mode:'organization',description:description.value.trim()})
    }
    if (op==='apply' || op==='discard') input.draftId = currentId
    if (op==='apply') {
      if ($('draftApply').disabled) return
      input.ids = [...selected]
    }
    busy = op
    notice = ''
    render()
    try {
      const result = await pulse.organizationDraft(input)
      failed = op==='start' && !result
      if (op==='apply' && !result) {
        notice = 'draftApplied'
        onApplied()
      }
      if ((op==='apply' || op==='discard') && !result) {
        description.value = revise ? draft.description : ''
        if (revise) chosen = draft.automatic ? '' : draft.botId
        else if (op==='discard' || guided(draft.mode)) dialog.close()
      }
    } catch {
      // The chat may already exist. Offer a read, never retry a send.
      failed = true
    } finally {
      busy = ''
      render()
      if (revise && dialog.open && !failed) description.focus()
      if (dialog.open && !dialog.contains(document.activeElement)) $('draftStatus').focus()
    }
  }

  $('organizationSetup').onclick = () => {
    notice = ''
    if (!context().data.organizationDraft) chosen = ''
    selected.clear()
    dialog.showModal()
    render()
    if (!$('draftChoose').hidden && !picker.disabled) description.focus()
  }
  $('draftClose').onclick = () => dialog.close()
  picker.onchange = () => { chosen = picker.value; render() }
  description.oninput = render
  $('draftSeeTree').onclick = () => { showTree = true; render() }
  $('draftSeeChanges').onclick = () => { showTree = false; render() }
  rows.onchange = ({target}) => {
    if (target.checked) selected.add(target.value)
    else selected.delete(target.value)
    render()
  }
  all.onchange = () => {
    selected.clear()
    if (all.checked) for (const row of context().data.organizationDraft.rows) selected.add(row.id)
    render()
  }
  $('draftStart').onclick = () => run('start')
  $('draftRefresh').onclick = () => run('refresh')
  $('draftDiscard').onclick = () => run('discard')
  $('draftRevise').onclick = () => run('discard',true)
  $('draftApply').onclick = () => run('apply')
  return {render}
}
