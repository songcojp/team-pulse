import {createHash} from 'node:crypto'
import {botRows} from './data.mjs'
import {organizationTeams,previewTree} from './organization-text.mjs'
import {reportingTree} from './organization.mjs'
import {validate} from './profile.mjs'

export function projectOrganizationProfile(board,rows) {
  const profile=structuredClone(board.schemaProfile.data)
  const {organization}=profile
  const teams=new Map(organization.teams.map(team=>[team.id,team]))
  const visibleTeams=new Map(board.teams.map(team=>[team.id,team]))
  const roles=new Map(organization.roles.map(role=>[role.name,role]))
  const bots=new Map(board.rows.map(bot=>[bot.id,bot]))
  const parents=new Map(Object.entries(board.tree.parents))
  const prefs={...board.prefs,organizationDraft:null,organizationParents:{...board.prefs.organizationParents},
    moves:{...board.prefs.moves},reporting:{...board.prefs.reporting}}

  function addTeam(id,name) {
    const team={id,name}
    teams.set(id,team)
    organization.teams.push(team)
    return team
  }
  function teamFor(id) {
    if(teams.has(id))return teams.get(id)
    const visible=visibleTeams.get(id)
    if(!visible?.name)throw Error('Unknown organization department')
    const team=addTeam(id,visible.name)
    if(visible.parent)team.parent=teamFor(visible.parent).id
    return team
  }
  function roleFor(id) {
    const bot=bots.get(id)
    if(!bot || board.rows.filter(row=>row.name===bot.name).length!==1)throw Error('Ambiguous organization member')
    if(roles.has(bot.name))return roles.get(bot.name)
    const role={id:'bot-'+createHash('sha256').update(bot.name).digest('hex').slice(0,32),name:bot.name}
    roles.set(bot.name,role)
    organization.roles.push(role)
    return role
  }

  for(const row of rows)if(row.kind==='department' && row.created)addTeam(row.id,row.name)
  const removedTeams=new Set()
  const reassigned=new Map()
  for(const row of rows.filter(r=>r.kind!=='unit')) {
    if(row.kind==='department') {
      if(row.remove){
        removedTeams.add(row.id)
        delete prefs.organizationParents[row.id]
        continue
      }
      const team=teamFor(row.id)
      if(row.previous){
        const locale=prefs.language
        if(typeof team.name==='string')team.name=row.name
        else team.name[Object.hasOwn(team.name,locale)?locale:'en']=row.name
      }
      if(row.target===null)delete team.parent
      else team.parent=teamFor(row.target).id
      delete prefs.organizationParents[row.id]
      continue
    }
    if(row.remove && !roles.has(bots.get(row.id)?.name))throw Error('No role to remove')
    const role=roleFor(row.id)
    if(row.remove){
      organization.roles=organization.roles.filter(r=>r!==role)
      delete prefs.moves[row.id]
      prefs.reporting[row.id]=false
      parents.delete(row.id)
      continue
    }
    if(Object.hasOwn(row,'title')){
      if(row.title===null)delete role.title
      else role.title=row.title
    }
    if(Object.hasOwn(row,'team')){
      if(row.team==='other')delete role.team
      else role.team=teamFor(row.team).id
      delete prefs.moves[row.id]
    }
    if(Object.hasOwn(row,'parent')){
      const parent=typeof row.parent==='string'?roleFor(row.parent).id:row.parent
      if(role.reportsTo!==parent)reassigned.set(role.id,parent)
      if(parent===false){
        delete role.reportsTo
        parents.delete(row.id)
        prefs.reporting[row.id]=false
      }else{
        role.reportsTo=parent
        parents.set(row.id,row.parent)
        delete prefs.reporting[row.id]
      }
    }
  }
  if(removedTeams.size){
    organization.teams=organization.teams.filter(t=>!removedTeams.has(t.id))
    prefs.organizationTeams=(prefs.organizationTeams||[]).filter(t=>!removedTeams.has(t.id))
    if([...Object.values(prefs.moves),...Object.values(prefs.organizationParents),
      ...prefs.organizationTeams.map(t=>t.parent)].some(id=>removedTeams.has(id)))throw Error('Department still in use')
  }

  // Resolve group references independently of row order. Never overwrite
  // membership hidden by unavailable Bots or by a local reporting override.
  const units=new Map((organization.units||[]).map(u=>['unit:'+u.id,u]))
  const edits=rows.filter(r=>r.kind==='unit')
  for(const row of edits){
    if(row.created){
      if(units.has(row.id))throw Error('Duplicate unit')
      units.set(row.id,{id:row.id.slice(5),kind:row.type,name:row.name})
    }else if(!units.has(row.id))throw Error('Missing unit')
  }
  for(const row of edits){
    const unit=units.get(row.id)
    if(!row.created && (row.members||row.remove)){
      const visible=board.tree.units.find(u=>u.id===row.id)
      if(visible.members.length!==(unit.members||[]).length)throw Error('Incomplete unit membership')
    }
    if(row.remove){units.delete(row.id);continue}
    unit.name=row.name
    unit.parent=row.target.startsWith('unit:')?row.target.slice(5):roleFor(row.target).id
    if(row.members)unit.members=row.members.map(id=>roleFor(id).id)
  }
  // A whole branch may move together. Detach individual members only after
  // resolving the final unit hierarchy, without rewriting explicit rosters.
  const explicit=new Set(edits.filter(r=>r.members).map(r=>r.id))
  for(const [key,unit] of units){
    if(!unit.members?.length || explicit.has(key) || !reassigned.size)continue
    let manager=unit.parent
    const seen=new Set()
    while(units.has('unit:'+manager)){
      if(seen.has(manager))throw Error('Cyclic group')
      seen.add(manager)
      manager=units.get('unit:'+manager).parent
    }
    unit.members=unit.members.filter(id=>!reassigned.has(id)||reassigned.get(id)===manager)
  }
  for(const row of edits){
    const unit=units.get(row.id)
    if(unit && [...units.values()].some(other=>other!==unit && other.parent===unit.parent &&
      other.name.normalize('NFKC').toLowerCase()===unit.name.normalize('NFKC').toLowerCase()))
      throw Error('Duplicate group or source name')
  }
  if(edits.length)organization.units=[...units.values()]
  const config=validate(profile)
  const effectiveTeams=organizationTeams(config,prefs)
  const effectiveBots=botRows(board.rows,prefs,{teams:effectiveTeams,roles:config.roles})
  const tree=reportingTree(effectiveBots,config.roles,prefs.reporting,config.units,prefs.autoOwner)
  // Canonical changes must reproduce the reviewed chart even in the presence
  // of older local overrides and unavailable managers.
  if(parents.size!==Object.keys(tree.parents).length || [...parents].some(([id,parent])=>tree.parents[id]!==parent))
    throw Error('Organization profile conflicts with local reporting')
  for(const row of rows){
    if(row.remove)continue
    if(row.kind==='unit'){
      const actual=tree.units?.find(u=>u.id===row.id)
      if(!actual || actual.parent!==row.target || row.members &&
        (actual.members.length!==row.members.length || row.members.some(id=>!actual.members.includes(id))))
        throw Error('Unit conflicts with reporting')
      continue
    }
    const matches=row.kind==='department'
      ? (effectiveTeams.find(team=>team.id===row.id)?.parent??null)===row.target
      : !row.team || effectiveBots.find(bot=>bot.id===row.id)?.team===row.team
    if(!matches)throw Error('Organization profile conflicts with local chart')
  }
  const preview=previewTree({bots:effectiveBots,teams:effectiveTeams,tree,prefs},rows)
  return {organization,prefs,preview}
}
