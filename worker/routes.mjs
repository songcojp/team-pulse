import {localRoster} from './data.mjs'
import {loadProfile,token} from './profile.mjs'

export function presets(bot,profile,bindings=[]) {
  if(!bot.model || bot.paused || profile.state==='invalid')return []
  if(profile.state==='default'){
    // Observed local bindings are candidates only. Never assume a provider entitlement.
    const seen=new Map()
    for(const {agent,model,effort} of bindings){
      if(!token(agent) || !token(model) || (effort && !token(effort)))continue
      const id=JSON.stringify([agent,model,effort||''])
      seen.set(id,{id,label:model,agent,model,...(effort?{effort}:{})})
    }
    return [...seen.values()]
  }
  const role=profile.roles.find(r=>r.name===bot.name)
  const ids=role && profile.routing.allow[role.id]
  return ids ? profile.routing.models.filter(r=>ids.includes(r.id)) : []
}
export async function bind(input,board,read,metadata,profile=loadProfile) {
  const previous=board?.bots.find(b=>b.id===input?.id)
  if(!previous || !previous.model || previous.model!==input.expectedModel) throw Error('Refresh required')
  const route=previous.presets.find(r=>r.id===input.preset)
  if(!route || (previous.model===route.model && previous.agent===route.agent)) throw Error('Invalid route')
  async function load() {
    const bots=localRoster(await read('bot','list'))
    const matches=bots.filter(b=>b.name===previous.name)
    if(matches.length!==1 || matches[0].id!==previous.id || matches[0].paused) throw Error('Bot unavailable')
    const bindings=metadata.bindings(bots)
    const rows=bindings.filter(b=>b.id===previous.id)
    if(rows.length!==1 || rows[0].id!==previous.id) throw Error('Binding unavailable')
    return {row:rows[0],bindings}
  }
  const {row:current,bindings}=await load()
  const fresh=profile()
  if(current.model!==previous.model || current.agent!==previous.agent ||
     fresh.state!==board.profile || !presets(current,fresh,bindings).some(r=>r.id===route.id &&
       r.agent===route.agent && r.model===route.model && r.effort===route.effort)) throw Error('Binding changed')
  const args=['bot','set','--bot',current.name,'--agent',route.agent,'--model',route.model]
  if(route.effort) args.push('--effort',route.effort)
  await read(...args)
  const {row:saved}=await load()
  if(saved.model!==route.model || saved.agent!==route.agent || (saved.effort||'')!==(route.effort||'')) {
    throw Error('Unable to verify binding')
  }
  return true
}
