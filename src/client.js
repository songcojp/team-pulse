import * as i18n from './i18n.js'
import {suggest} from './planner.js'
import {commandUI} from './command-ui.js'
import {organizationSetup} from './organization-setup.js'
import {reportLayout} from './reporting.js'
import { animate, stagger } from 'motion'
window.Motion={animate,stagger}
const watchers=new Set()
let latest,running,queued=false,timer
const request=(action,data={})=>window.orca.plugin.request('board.'+action,data)
function notify(value) {
  latest=value
  for(const callback of watchers) callback(value)
  readyEditor()
}
async function update(){
  let snapshot
  try { snapshot=await request('read') }
  catch { snapshot={...latest,at:latest?.at||0,teams:latest?.teams||[],bots:latest?.bots||[],
    tasks:(latest?.tasks||[]).map(t=>({...t,canFocus:false})),error:'offline',events:[],eventsAvailable:false,partial:true} }
  notify(snapshot)
}
function refresh() {
  if(running){queued=true;return running}
  clearTimeout(timer)
  timer=null
  running=(async()=>{
    do {queued=false;await update()} while(queued && !document.hidden)
  })().finally(()=>{running=null})
  return running
}
function schedule(){
  if(document.hidden || timer) return
  timer=setTimeout(()=>{timer=null;refresh()},380)
}
const isBoard=document.documentElement.dataset.surface==='board'
// This read-only view never uses document data. Signal readiness once the
// first snapshot has rendered, even when the host is offline.
let ready=false
function readyEditor(){
  if(!isBoard || ready) return
  ready=true
  window.orca?.document?.get().catch(()=>{})
}
if(isBoard) setTimeout(readyEditor,3200)
window.pulse={
  isBoard,suggest,commandUI,i18n,reportLayout,organizationSetup,
  chat:(id,chatId='')=>request('chat',{id,chatId}),
  async mission(input){
    if(await request('mission',input)!==true)throw Error('Unconfirmed update')
    await refresh()
  },
  openBoard:()=>request('open'),
  collaborations:id=>request('collaborations',{id}),
  async send(id,kind,subject,body){
    const receipt=await request('send',{id,kind,subject,body})
    if(receipt?.accepted!==true) throw Error('Delivery unconfirmed')
    schedule()
    return receipt
  },
  history:id=>request('history',{id}),
  async settings(input){await request('settings',input);await refresh()},
  async organizationDraft(input){
    const draft=await request('organizationDraft',input)
    if(draft!==null && !draft?.id) throw Error('Unconfirmed draft')
    notify({...latest,organizationDraft:draft})
    if(input.op==='apply' || running) await refresh()
    return draft
  },
  async organization(input){
    try {
      if(await request('organization',input)!==true) throw Error('Unconfirmed organization update')
    } finally { await refresh() }
  },
  async bind(id,preset,expectedModel){
    try {await request('bind',{id,preset,expectedModel})}
    finally {await refresh()}
  },
  subscribe(callback){watchers.add(callback);if(latest) callback(latest);else refresh()
    return ()=>watchers.delete(callback)},
  refresh,
  async pin(id){await request('pin',{id});await refresh()},
  focus(id){return request('focus',{id})}
}
window.orca?.plugin?.on('board.changed',schedule)
document.addEventListener('visibilitychange',schedule)
setInterval(()=>{if(!document.hidden && watchers.size)refresh()},12000)

// Avoid spawning CLI processes for live traffic. Only repaint for a change.
let polling=false
setInterval(async()=>{
  if(document.hidden || !watchers.size || running || polling || !latest || latest.error) return
  polling=true
  const snapshot=latest
  try {
    const delta=await request('events')
    if(snapshot!==latest || !delta || running || document.hidden) return
    // A profile change is only a hint. Reconcile with a full, serialized CLI read
    // even when the event list is empty or the last Bot has disappeared.
    if(delta.rosterVersion!=null && delta.rosterVersion!==snapshot.rosterVersion) {
      await refresh()
      return
    }
    if(delta.eventsAvailable!==latest.eventsAvailable ||
        delta.events.length!==latest.events?.length || delta.events.at(-1)?.id!==latest.events?.at(-1)?.id) {
      notify({...latest,events:delta.events,eventsAvailable:delta.eventsAvailable})
    }
  } catch { /* The next full snapshot retries automatically. */ }
  finally {polling=false}
},1800)
