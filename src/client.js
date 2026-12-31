import {collaborationClock} from './collaborations.js'
import * as i18n from './i18n.js'
import * as models from './models.js'
import {suggest} from './planner.js'
import {commandUI} from './command-ui.js'
import {runtimeUI} from './runtime-ui.js'
import {organizationSetup} from './organization-setup.js'
import {reportLayout} from './reporting.js'
import { animate, stagger } from 'motion'
window.Motion={animate,stagger}
const watchers=new Set()
let latest,running,queued=false,rosterPending=false,timer
const request=(action,data={})=>window.orca.plugin.request('board.'+action,data)
function notify(value) {
  latest=value
  for(const callback of watchers) callback(value)
  readyEditor()
}
async function update(reloadRoster){
  let snapshot
  try { snapshot=await request('read',{reuseRoster:!reloadRoster}) }
  catch { snapshot={error:'offline'} }
  if (!snapshot?.error && (!Array.isArray(snapshot?.tasks) || !Array.isArray(snapshot?.bots)))
    snapshot={error:'unavailable'}
  if (snapshot.error) snapshot={...latest,error:snapshot.error,partial:true,bots:latest?.bots || [],
    tasks:(latest?.tasks || []).map(task=>({...task,canFocus:false})),events:[],eventsAvailable:false,activeCollaborations:[]}
  if (!snapshot.error && latest?.at && snapshot.at && snapshot.at<latest.at) return
  notify(snapshot)
}
function refresh(reloadRoster=false) {
  rosterPending ||= reloadRoster
  if(running){queued=true;return running}
  clearTimeout(timer)
  timer=null
  running=(async()=>{
    do {
      queued=false
      const reload=rosterPending
      rosterPending=false
      await update(reload)
    } while(queued && (rosterPending || !document.hidden))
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
  isBoard,collaborationClock,suggest,commandUI,runtimeUI,i18n,models,reportLayout,organizationSetup,
  async chat(id,chatId=''){
    const result=await request('chat',{id,chatId})
    if(result?.focused!==true || !result.chatId || (chatId ? result.chatId!==chatId : !result.home))
      throw Error('Chat focus unconfirmed')
    return result
  },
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
    if(input.op==='apply') await refresh(true)
    else if(running) await refresh()
    return draft
  },
  async organization(input){
    try {
      if(await request('organization',input)!==true) throw Error('Unconfirmed organization update')
    } finally { await refresh() }
  },
  async bind(id,preset,expectedModel){
    try {await request('bind',{id,preset,expectedModel})}
    finally {await refresh(true)}
  },
  subscribe(callback){watchers.add(callback);if(latest) callback(latest);else refresh(true)
    return ()=>watchers.delete(callback)},
  refresh:()=>refresh(true),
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
    const active=delta.activeCollaborations
    if(delta.eventsAvailable!==latest.eventsAvailable || delta.trackingAvailable!==latest.trackingAvailable ||
        JSON.stringify(delta.events)!==JSON.stringify(latest.events) ||
        JSON.stringify(active)!==JSON.stringify(latest.activeCollaborations)) {
      notify({...latest,events:delta.events,eventsAvailable:delta.eventsAvailable,
        trackingAvailable:delta.trackingAvailable,activeCollaborations:active})
    }
  } catch { /* The next full snapshot retries automatically. */ }
  finally {polling=false}
},1800)
