import {createHash,randomUUID} from 'node:crypto'
import {mkdirSync,readFileSync,readdirSync,writeFileSync,renameSync,unlinkSync,statSync,existsSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {localKey,marketKey,runtimePaths} from './paths.mjs'
import {source,readFiles,validate,fallback} from './profile.mjs'
import {readOrganizationPrefs} from './organization.mjs'
import {settings} from './data.mjs'

// One Orca write commits the whole transfer. Keep the two legacy keys intact
// for rollback, but never merge older settings on top of the new record.
export const STATE='pulse.v2'
const fields={'board.v1':'board','missions.v1':'missions'}
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const unlinkedBase=hash(null)
const object=value=>value && typeof value==='object' && !Array.isArray(value)
const check=ok=>{if(!ok)throw Error('Invalid Team Pulse backup')}
const file=(paths,kind)=>join(paths.recovery,paths.key+'.'+kind+'.json')
const emptyProfile=()=>({organization:{version:1,teams:[],roles:[]},projects:{version:1,rules:[]},
  routing:{version:1,models:[],allow:{}},preferences:{version:1}})
function read(path){
  try {
    check(statSync(path).size<=16*1024*1024)
    const value=JSON.parse(readFileSync(path,'utf8'))
    check(object(value))
    return value
  }catch(e){if(e.code==='ENOENT')return null;throw e}
}
function write(path,value,replace=false){
  mkdirSync(dirname(path),{recursive:true,mode:0o700})
  const tmp=replace?path+'.'+randomUUID():path
  writeFileSync(tmp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600})
  if(replace)renameSync(tmp,path)
}

function validateState(value){
  check(object(value) && value.version===2 && object(value.board) && Array.isArray(value.missions))
  if(value.profile!==null)validate(value.profile)
  if(value.organizationBase!==undefined)check(value.profile && /^[a-f0-9]{64}$/.test(value.organizationBase))
  if(value.board.organization){
    const org=value.board.organization
    check(org.version===1 && object(org.members) && Array.isArray(org.teams) && object(org.parents))
  }
  const prefs=readOrganizationPrefs(value.board)
  if(prefs.autoOwner!==undefined)check(typeof prefs.autoOwner==='boolean')
  if(prefs.organizationDraft!=null)check(object(prefs.organizationDraft) && typeof prefs.organizationDraft.id==='string')
  for(const k of ['language','ownerName','theme','tasksExpanded','showCompleted','chartCollapsed'])
    if(Object.hasOwn(prefs,k))settings({[k]:prefs[k]}, {})
  if(prefs.pins!==undefined)check(Array.isArray(prefs.pins) && prefs.pins.every(p=>typeof p==='string'))
  if(prefs.organizationTeams!==undefined)check(Array.isArray(prefs.organizationTeams) &&
    prefs.organizationTeams.every(t=>object(t) && typeof t.id==='string' && typeof t.name==='string'))
  for(const k of ['moves','reporting','organizationParents'])if(prefs[k]!==undefined){
    check(object(prefs[k]))
    for(const [id,parent] of Object.entries(prefs[k])){
      check(id && !Object.hasOwn(Object.prototype,id) && (typeof parent==='string'||parent===null||parent===false))
      if(k==='moves')continue
      const seen=new Set([id])
      for(let next=parent;typeof next==='string' && Object.hasOwn(prefs[k],next);next=prefs[k][next]){
        check(!seen.has(next))
        seen.add(next)
      }
    }
  }
  for(const m of value.missions){
    check(typeof m.id==='string' && typeof m.goal==='string' && /^P[0-3]$/.test(m.priority) &&
      typeof m.due==='string' && Array.isArray(m.steps) && m.steps.length>0 && m.steps.length<=12)
    for(const [i,s] of m.steps.entries())check(typeof s.botId==='string' && typeof s.tag==='string' &&
      typeof s.task==='string' && typeof s.name==='string' && typeof s.report==='string' &&
      Number.isInteger(s.after) && s.after>=(i?-1:0) && s.after<=i && Array.isArray(s.history) && s.history.every(object) &&
      ['queued','sending','sent','working','blocked','uncertain','review','accepted'].includes(s.state))
  }
  return value
}
function pack(paths,state){
  const data={format:'team-pulse',version:1,from:paths.key,created:new Date().toISOString(),state}
  return {...data,checksum:hash(data)}
}
export function unpack(bundle){
  check(object(bundle))
  const {checksum,...data}=bundle
  check(data.format==='team-pulse' && data.version===1 && checksum===hash(data))
  return validateState(data.state)
}
function legacy(board,missions){
  return {version:2,board:board??{},missions:missions??[],profile:null}
}
function linkStamp(paths){
  // A damaged legacy pointer must not block an independent restore.
  try{
    const raw=read(join(paths.config,'source.json'))
    return raw && hash(raw)
  }catch{return null}
}
function previous(paths){
  const native=read(join(paths.data,'plugins-data',paths.key,'storage.json'))
  if(native?.[STATE])return validateState(native[STATE])
  if(native && ('board.v1' in native || 'missions.v1' in native)){
    const state=legacy(native['board.v1'],native['missions.v1'])
    const dir=source(paths.config)
    if(dir)state.profile=readFiles(dir)
    return validateState({...state,link:linkStamp(paths),managed:false})
  }
  const saved=read(file(paths,'latest'))
  return saved && unpack(saved)
}
export function exportBackup(path,paths=runtimePaths()){
  const state=previous(paths)
  if(!state)throw Error('Open Team Pulse once before making a backup')
  write(path,pack(paths,state))
}
export function requestRestore(path,paths=runtimePaths(),replace=false){
  const bundle=read(path)
  unpack(bundle)
  const current=previous(paths)
  if(current && !replace)throw Error('Destination has data. Use --replace to back it up and restore.')
  write(file(paths,'pending'),{id:randomUUID(),expected:current?hash(current):null,bundle})
}
export function backupStatus(paths=runtimePaths()){
  const pending=existsSync(file(paths,'pending'))
  const latest=read(file(paths,'latest'))
  const skipped=existsSync(paths.recovery)?readdirSync(paths.recovery).filter(name=>
    name.startsWith(paths.key+'.conflict-') || name.startsWith(paths.key+'.invalid-')):[]
  return {key:paths.key,recovery:paths.recovery,pending,skipped,lastBackup:latest?.created,
    importedFrom:latest?.state.from,managed:latest?.state.managed}
}
function transferred(state,from){
  const copy=structuredClone(state)
  if(copy.organizationBase!==unlinkedBase)delete copy.organizationBase
  // Restoring history must never trigger a dispatch, even after a restart.
  for(const m of copy.missions)for(const step of m.steps){
    if(['queued','sending'].includes(step.state)){
      step.beforeTransfer=step.state
      step.state='uncertain'
    }
  }
  copy.from=from
  return copy
}

// The shared recovery folder is scoped to this Orca data root. It survives
// removing the local plugin. Nothing writes another plugin's native store.
export function portableStore(storage,paths=runtimePaths()){
  let state,tail=Promise.resolve(),mirrorFailed=false
  function serial(fn){
    const next=tail.then(fn)
    tail=next.catch(()=>{})
    return next
  }
  function mirror(){
    try{
      write(file(paths,'latest'),pack(paths,state),true)
      mirrorFailed=false
    }catch{
      mirrorFailed=true
      console.warn('Team Pulse recovery copy unavailable')
    }
  }
  async function commit(next){
    await storage.set(STATE,next)
    state=next
    mirror()
  }
  function linked(current){
    try{
      const stamp=linkStamp(paths)
      // A restored profile is self-contained until the user links a new source.
      if(current.managed && (!stamp || stamp===current.link)){
        const config=current.profile?validate(current.profile):fallback()
        if(current.organizationBase===unlinkedBase)config.state='default'
        return {config,next:current}
      }
      const directory=source(paths.config)
      if(!directory && !stamp && current.profile && (current.link || !current.organizationBase))throw Error('Missing link')
      const raw=directory?readFiles(directory):null
      const base=hash(raw?.organization??null)
      // Keep consuming linked routing and project rules. A new organization
      // from the source, or an explicit relink, supersedes the board copy.
      const saved=current.link===stamp && current.organizationBase===base
      const profile=saved?{...(raw??emptyProfile()),organization:current.profile.organization}:raw
      const config=profile?validate(profile):fallback()
      if(!raw)config.state='default'
      const next={...current,profile,link:stamp,managed:false}
      if(!saved)delete next.organizationBase
      return {config,next,base}
    }catch{
      // Preserve the last valid chart, but do not authorize model changes from a stale allowlist.
      const config=current.profile?validate(current.profile):fallback()
      return {config:{...config,state:'invalid'},next:current}
    }
  }
  function profileRevision({config,next,base}){
    return config.state==='invalid'?null:hash([next.link,next.managed,base,next.profile])
  }
  function editable(){
    const read=linked(state)
    const {config,next,base}=read
    const revision=profileRevision(read)
    return {config,next,base,revision,data:next.profile??emptyProfile()}
  }
  async function initialize(){
    if(state)return
    const stored=await storage.get(STATE)
    let current=stored && validateState(stored)
    if(!current){
      const board=await storage.get('board.v1'), missions=await storage.get('missions.v1')
      if(board!=null || missions!=null)current=linked(legacy(board,missions)).next
    }
    let pending,incoming
    try{
      pending=read(file(paths,'pending'))
      if(pending){
        check(typeof pending.id==='string' && pending.id)
        incoming=unpack(pending.bundle)
      }
    }catch(error){
      if(error.code)throw error
      renameSync(file(paths,'pending'),file(paths,'invalid-'+randomUUID()))
      console.warn('Team Pulse restore skipped: damaged file. Stage the restore again.')
      pending=null
    }
    if(pending && current?.restored!==pending.id){
      const before=current || previous(paths)
      if((before?hash(before):null)!==pending.expected){
        renameSync(file(paths,'pending'),file(paths,'conflict-'+randomUUID()))
        console.warn('Team Pulse restore skipped: destination changed. Stage the restore again.')
        pending=null
      }else{
        if(before)write(file(paths,'before-'+randomUUID()),pack(paths,before))
        current={...transferred(incoming,pending.bundle.from),managed:true,link:linkStamp(paths),restored:pending.id}
      }
    }
    if(!current){
      const own=read(file(paths,'latest'))
      const previousLocal=!own && paths.key===marketKey && previous({...paths,key:localKey})
      if(own || previousLocal){
        const incoming=own?unpack(own):previousLocal
        current={...transferred(incoming,own?paths.key:localKey),managed:true,link:linkStamp(paths)}
      }else{
        const start=linked(legacy()).next
        if(!start.profile)start.board.autoOwner=true
        current=start
      }
    }
    if(!stored || hash(stored)!==hash(current))await commit(validateState(current))
    else {state=current;mirror()}
    if(pending)unlinkSync(file(paths,'pending'))
  }
  return {
    start:()=>serial(initialize),
    profile:()=>linked(state).config,
    refresh:()=>serial(async()=>{
      await initialize()
      const read=linked(state)
      const {config,next}=read
      if(next!==state && (next.link!==state.link || next.managed!==state.managed ||
        hash(next.profile)!==hash(state.profile) || next.organizationBase!==state.organizationBase))await commit(next)
      else if(mirrorFailed)mirror()
      return {...config,schemaRevision:profileRevision(read)}
    }),
    get partial(){return mirrorFailed},
    organizationProfile:()=>serial(async()=>{
      await initialize()
      const {config,revision,data}=editable()
      return {config,revision,data:structuredClone(data)}
    }),
    saveOrganizationProfile:(revision,board,organization)=>serial(async()=>{
      await initialize()
      const current=editable()
      if(!current.revision || current.revision!==revision)throw Error('Organization profile changed')
      const profile={...current.data,organization}
      validate(profile)
      const next={...current.next,board,profile}
      if(!next.managed)next.organizationBase=current.base
      await commit(next)
    }),
    get:key=>serial(async()=>{await initialize();return structuredClone(state[fields[key]])}),
    set:(key,value)=>serial(async()=>{
      await initialize()
      check(Object.hasOwn(fields,key))
      await commit({...state,[fields[key]]:structuredClone(value)})
    })
  }
}
