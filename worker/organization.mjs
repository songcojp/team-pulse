import {createHash} from 'node:crypto'

function createsCycle(parents,id,parent) {
  for(let ancestor=parent; typeof ancestor==='string'; ancestor=parents.get(ancestor)) {
    if(ancestor===id) return true
  }
  return false
}

export function reportingTree(bots,roles,overrides={},groups=[]) {
  const ids=new Set(bots.map(b=>b.id))
  const byName=new Map()
  for(const bot of bots) byName.set(bot.name,byName.has(bot.name)?undefined:bot.id)
  const roleIds=new Map(roles.map(role=>[role.id,byName.get(role.name)]))
  const parents=new Map()
  const attach=(id,parent)=>{
    if((parent===null || ids.has(parent)) && !createsCycle(parents,id,parent)) parents.set(id,parent)
  }
  // Local edges take precedence when a linked profile changes independently.
  for(const id of ids) {
    if(Object.hasOwn(overrides,id)) attach(id,overrides[id])
  }
  for(const role of roles) {
    const id=roleIds.get(role.id)
    if(id && !Object.hasOwn(overrides,id) && Object.hasOwn(role,'reportsTo')) {
      attach(id,role.reportsTo===null?null:roleIds.get(role.reportsTo))
    }
  }
  // An unresolved configured manager is still an assignment. A roster
  // outage or ambiguous name must not turn it into an initialization slot.
  const configured=new Set(roles.filter(r=>Object.hasOwn(r,'reportsTo')).map(r=>r.name))
  const reserved=bots.filter(b=>configured.has(b.name) && !parents.has(b.id) && !Object.hasOwn(overrides,b.id)).map(b=>b.id)
  const titles=Object.fromEntries(roles.filter(r=>r.title && roleIds.get(r.id)).map(r=>[roleIds.get(r.id),r.title]))
  const units=[]
  for(const {id,name,parent,kind,manager,members} of groups) {
    const boss=roleIds.get(manager)
    if(!boss) continue
    units.push({id:'unit:'+id,name,kind,parent:parent===manager?boss:'unit:'+parent,
      members:members.map(key=>roleIds.get(key)).filter(bot=>bot && parents.get(bot)===boss)})
  }
  // Prune empty branches when a Bot is unavailable or was moved locally.
  const visible=new Set(units.filter(u=>u.kind==='source'||u.members.length).map(u=>u.id))
  const byId=new Map(units.map(u=>[u.id,u]))
  for(const id of visible) {
    const {parent}=byId.get(id)
    if(byId.has(parent))visible.add(parent)
  }
  const display={}
  if(reserved.length) display.reserved=reserved
  if(Object.keys(titles).length) display.titles=titles
  if(visible.size) display.units=units.filter(u=>visible.has(u.id))
  const edges=[...ids].sort().map(id=>[id,parents.has(id),parents.get(id)])
  const revision=createHash('sha256').update(JSON.stringify(Object.keys(display).length?[edges,display]:edges)).digest('base64url')
  return {revision,parents:Object.fromEntries(parents),...display}
}

export function reportingAfter(input,tree,bots,overrides={}) {
  if(input?.revision!==tree.revision || !bots.length) throw Error('Refresh organization')
  const ids=new Set(bots.map(b=>b.id))
  const parents=new Map(Object.entries(tree.parents))
  const next=new Map(Object.entries(overrides))
  const {op,id,parent}=input
  if(op==='initialize') {
    for(const id of ids) if(!parents.has(id) && !tree.reserved?.includes(id)) next.set(id,null)
  } else if(ids.has(id) && op==='reset') {
    next.delete(id)
  } else if(ids.has(id) && op==='unassign') {
    // Keep an override so a linked profile does not reattach this member.
    next.set(id,false)
  } else if(ids.has(id) && op==='move' && (parent===null || ids.has(parent))) {
    if(createsCycle(parents,id,parent)) throw Error('Reporting cycle')
    next.set(id,parent)
  } else throw Error('Invalid reporting change')
  return Object.fromEntries(next)
}
