import {validOrganization} from './validators.mjs'
import {readFileSync,statSync} from 'node:fs'
import {runtimePaths} from './paths.mjs'
import {isAbsolute,join} from 'node:path'
import {localRoster,settings} from './data.mjs'

export const files=['organization','projects','routing','preferences']
export function initialProfile(roster){
  const roles=localRoster(roster).map(({name},i)=>({id:'member-'+(i+1),name,team:'team'}))
  return {
    organization:{version:1,teams:[{id:'team',name:'Team'}],roles},
    projects:{version:1,rules:[]},
    routing:{version:1,models:[],allow:{}},
    preferences:{version:1}
  }
}
export function configRoot(){
  return runtimePaths().config
}
function check(ok,what){if(!ok) throw Error('Invalid '+what)}
function shape(data,keys){
  check(data && typeof data==='object' && !Array.isArray(data) &&
    Object.keys(data).every(k=>keys.includes(k)),keys.join('/'))
}
const validId=id=>typeof id==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id) && !Object.hasOwn(Object.prototype,id)
const label=(s,n=128)=>typeof s==='string' && !!s && s===s.trim() && s.length<=n && !/[\u0000-\u001f\u007f]/.test(s)
const list=(v,n=512)=>Array.isArray(v) && v.length<=n
const unique=v=>new Set(v).size===v.length
export const token=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9:._+/-]{0,159}$/.test(s)
export function sortDepartments(teams){
  const sorted=[]
  function visit(parent,depth){
    for(const t of teams.filter(t=>t.parent===parent)){
      check(depth<=8,'team depth')
      sorted.push({...t,depth})
      visit(t.id,depth+1)
    }
  }
  visit(undefined,0)
  check(sorted.length===teams.length,'team parent or cycle')
  return sorted
}
export function validate(profile){
  shape(profile,files)
  for(const key of files)check(profile[key]?.version===1,key+' version')
  const {organization,projects,routing,preferences}=profile
  check(validOrganization(organization),'organization schema')
  shape(projects,['version','rules','reporter','coordinator','redesign'])
  shape(routing,['version','models','allow'])
  const {teams,roles}=organization
  const ids=new Set(teams.map(t=>t.id))
  check(ids.size===teams.length,'duplicate team ID')
  const sorted=sortDepartments(teams)
  const names=new Map()
  for(const role of roles){
    check(!names.has(role.id) && (role.team===undefined || ids.has(role.team)),'role')
    names.set(role.id,role.name)
  }
  check(unique([...names.values()]),'duplicate bot name')
  const reporting=new Map(roles.map(role=>[role.id,role.reportsTo]))
  for(const [id,parent] of reporting) {
    check(parent===undefined || parent===null || reporting.has(parent),'reporting manager')
    const visited=new Set([id])
    for(let manager=parent; manager!=null; manager=reporting.get(manager)) {
      check(!visited.has(manager),'reporting cycle')
      visited.add(manager)
    }
  }
  const units=reportingUnits(organization.units,reporting)
  const {rules,reporter,coordinator,redesign}=projects
  check(list(rules),'rules')
  for(const rule of rules){
    shape(rule,['role','kind','keywords'])
    check(names.has(rule.role) && ['project','service','specialty'].includes(rule.kind) &&
      list(rule.keywords,64) && rule.keywords.length && rule.keywords.every(k=>label(k,80)),'assignment rule')
  }
  for(const role of [reporter,coordinator])check(role===undefined || names.has(role),'reporting role')
  check(redesign===undefined || (list(redesign,2) && redesign.length===2 && unique(redesign) && redesign.every(id=>names.has(id))),'redesign')
  check(list(routing.models,128),'models')
  const models=new Set()
  for(const model of routing.models){
    shape(model,['id','agent','model','label','effort'])
    check(validId(model.id) && !models.has(model.id) && label(model.label) &&
      token(model.agent) && token(model.model) && (model.effort===undefined || token(model.effort)),'model')
    models.add(model.id)
  }
  shape(routing.allow,[...names.keys()])
  for(const options of Object.values(routing.allow))
    check(list(options,128) && unique(options) && options.every(id=>models.has(id)),'model references')
  // Ignore the retired chart selector in existing linked profiles.
  const {version,chartView,...defaults}=preferences
  if(Object.keys(defaults).length)settings(defaults,{})
  return {state:'linked',teams:[...sorted,{id:'other',depth:0}],roles,units,routing,defaults,
    planning:{...projects,names:Object.fromEntries(names)}}
}
// Units annotate a manager's branch. They never become dispatch targets.
function reportingUnits(input=[],reporting) {
  const byId=new Map(), assigned=new Set()
  for(const unit of input) {
    const {id,name,parent,kind='group',members=[]}=unit
    check(!reporting.has(id) && !byId.has(id),'reporting unit')
    byId.set(id,{id,name,parent,kind,members})
  }
  return [...byId.values()].map(unit=>{
    let manager=unit.parent
    for(let depth=1;byId.has(manager);depth++) {
      const parent=byId.get(manager)
      check(parent.kind==='group' && depth<8,'reporting unit parent or cycle')
      manager=parent.parent
    }
    check(reporting.has(manager),'reporting unit manager')
    for(const id of unit.members) {
      check(reporting.get(id)===manager && !assigned.has(id),'reporting unit membership')
      assigned.add(id)
    }
    return {...unit,manager}
  })
}
function json(path){
  check(statSync(path).size<=262144,'profile size')
  return JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''))
}
export function readFiles(dir){
  return Object.fromEntries(files.map(key=>[key,json(join(dir,key+'.json'))]))
}
export function fallback(state='default'){
  return {state,teams:[{id:'other',depth:0}],roles:[],planning:{},defaults:{},routing:{models:[],allow:{}}}
}
export function source(root=configRoot()){
  let pointer
  try{pointer=json(join(root,'source.json'))}
  catch(e){if(e.code==='ENOENT')return null;throw e}
  shape(pointer,['directory','revision'])
  if(pointer.directory===null && typeof pointer.revision==='string')return null
  check(typeof pointer.directory==='string' && isAbsolute(pointer.directory),'source directory')
  return pointer.directory
}
export function loadProfile(root=configRoot()){
  try{
    const directory=source(root)
    return directory ? validate(readFiles(directory)) : fallback()
  }catch{return fallback('invalid')}
}
