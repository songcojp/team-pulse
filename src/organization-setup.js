export function organizationSetup({$,esc,t,pulse,option,setOptions,renderInto,reportName,context}) {
  const dialog = $('draftDialog'), picker = $('draftBot'), rows = $('draftRows')
  const all = $('draftAll'), selected = new Set()
  let busy = '', failed = false, currentId, chosen, notice = ''

  function render() {
    const {data,bots,teams,parents} = context()
    const draft = data.organizationDraft
    const entry = $('organizationSetup')
    entry.disabled = !bots.size && !draft
    entry.classList.toggle('hasDraft',!!draft)
    entry.textContent = t(draft ? 'draftResume' : 'draftTitle')
    if (draft?.id !== currentId) {
      currentId = draft?.id
      selected.clear()
      rows.scrollTop = 0
      notice = ''
    }
    // Only recommend once. Losing a recipient must never redirect a request.
    if (chosen && (!bots.has(chosen) || bots.get(chosen).paused)) chosen = ''
    if (!dialog.open) return

    const active = [...bots.values()].filter(b=>!b.paused)
    const choose = !draft && !failed
    if (choose && chosen===undefined) {
      const name = data.planning?.names?.[data.planning.coordinator]
      const matches = active.filter(b=>b.name===name)
      chosen = matches.length===1 ? matches[0].id : active.length===1 ? active[0].id : ''
    }
    const ready = draft?.state==='ready' && Array.isArray(draft.rows)
    const changes = ready ? draft.rows : []
    const stale = draft && (draft.state==='invalid' || draft.state==='ready' && (!ready ||
      changes.some(row=>!bots.has(row.id) || row.parent!=null && !bots.has(row.parent))))
    const blocked = !!(busy || data.error || failed)
    $('draftChoose').hidden = $('draftStart').hidden = !choose
    if (choose) setOptions('draftBot',option('',t('chooseBot'))+active.map(b=>option(b.id,b.name)).join(''),chosen)
    picker.disabled = blocked || !active.length
    $('draftStart').disabled = blocked || !chosen
    $('draftDiscard').hidden = !draft
    $('draftDiscard').disabled = !!busy || !!data.error
    $('draftRefresh').hidden = !failed && (!draft || ready || stale)
    $('draftRefresh').disabled = !!busy

    const status = $('draftStatus')
    const key = busy ? 'draftBusy' : data.error ? 'offline' : failed ? 'draftFailed' :
      stale ? 'draftInvalid' : ready ? changes.length ? 'draftReady' : 'draftEmpty' : draft?.state==='unknown' ? 'draftUnknown' :
      draft ? 'draftPending' : !active.length ? 'draftUnavailable' : 'draftIntro'
    status.classList.toggle('error',!!(data.error || failed || stale || draft?.state==='unknown'))
    const message = (notice && key==='draftIntro' ? t(notice)+' ' : '')+t(key,{name:reportName(draft?.botId)})
    if (status.textContent!==message) status.textContent = message

    rows.hidden = $('draftSelection').hidden = $('draftApply').hidden = !changes.length || stale
    if (rows.hidden) return
    renderInto('draftRows',changes.map(row=>{
      const from = teams.get(bots.get(row.id).team)
      const to = teams.get(row.team) || row.teamLabel || row.team
      const manager = parents.has(row.id) ? reportName(parents.get(row.id)) : t('unassigned')
      const change = (label,a,b) => `<span class="change">${esc(t(label))} · ${esc(a)} → ${esc(b)}</span>`
      return `<label><input type="checkbox" value="${esc(row.id)}" data-key="${esc(row.id)}">
        <span class="flex"><strong>${esc(reportName(row.id))}</strong>
        ${row.team ? change('draftTeam',from,to) : ''}
        ${Object.hasOwn(row,'parent') ? change('reportsTo',manager,reportName(row.parent)) : ''}
        <small>${esc(row.reason)} · ${esc(t('draftSignals',{count:row.signals}))}</small></span></label>`
    }).join(''))
    for (const box of rows.querySelectorAll('input')) {
      box.disabled = blocked
      box.checked = selected.has(box.value)
    }
    all.disabled = blocked
    all.checked = selected.size===changes.length
    all.indeterminate = !!selected.size && !all.checked
    $('draftApply').textContent = t('draftApply',{count:selected.size})
    $('draftApply').disabled = blocked || !selected.size
  }

  async function run(op) {
    if (busy) return
    const input = {op}
    if (op==='start') input.botId = chosen
    if (op==='apply' || op==='discard') input.draftId = currentId
    if (op==='apply') input.ids = [...selected]
    busy = op
    notice = ''
    render()
    try {
      const result = await pulse.organizationDraft(input)
      failed = op==='start' && !result
      if (op==='apply' && !result) notice = 'draftApplied'
      if (op==='discard' && !result) dialog.close()
    } catch {
      // The chat may already exist. Offer a read, never retry a send.
      failed = true
    } finally {
      busy = ''
      render()
      if (dialog.open && !dialog.contains(document.activeElement)) $('draftStatus').focus()
    }
  }

  $('organizationSetup').onclick = () => {
    notice = ''
    dialog.showModal()
    render()
    if (!$('draftChoose').hidden && !picker.disabled) picker.focus()
  }
  $('draftClose').onclick = () => dialog.close()
  picker.onchange = () => { chosen = picker.value; render() }
  rows.onchange = ({target}) => {
    if (target.checked) selected.add(target.value)
    else selected.delete(target.value)
    render()
  }
  all.onchange = () => {
    selected.clear()
    if (all.checked) for (const box of rows.querySelectorAll('input')) selected.add(box.value)
    render()
  }
  $('draftStart').onclick = () => run('start')
  $('draftRefresh').onclick = () => run('refresh')
  $('draftDiscard').onclick = () => run('discard')
  $('draftApply').onclick = () => run('apply')
  return {render}
}
