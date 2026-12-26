import {createHash} from 'node:crypto'

function createsCycle(parents,id,parent) {
  for(let ancestor=parent; typeof ancestor==='string'; ancestor=parents.get(ancestor)) {
    if(ancestor===id) return true
  }
  return false
}

export function reportingTree(bots,roles,overrides={}) {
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
  const revision=createHash('sha256').update(JSON.stringify([...ids].sort().map(id=>[
    id,parents.has(id),parents.get(id)
  ]))).digest('base64url')
  return {revision,parents:Object.fromEntries(parents)}
}

export function reportingAfter(input,tree,bots,overrides={}) {
  if(input?.revision!==tree.revision || !bots.length) throw Error('Refresh organization')
  const ids=new Set(bots.map(b=>b.id))
  const parents=new Map(Object.entries(tree.parents))
  const next=new Map(Object.entries(overrides))
  const {op,id,parent}=input
  if(op==='initialize') {
    for(const id of ids) if(!parents.has(id)) next.set(id,null)
  } else if(ids.has(id) && op==='unassign') {
    // Keep an override so a linked profile does not reattach this member.
    next.set(id,false)
  } else if(ids.has(id) && op==='move' && (parent===null || ids.has(parent))) {
    if(createsCycle(parents,id,parent)) throw Error('Reporting cycle')
    next.set(id,parent)
  } else throw Error('Invalid reporting change')
  return Object.fromEntries(next)
}
