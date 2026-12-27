import {createHash} from 'node:crypto'
import {botRows} from './data.mjs'
import {organizationTeams} from './organization-text.mjs'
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
  for(const row of rows) {
    if(row.kind==='department') {
      const team=teamFor(row.id)
      if(row.target===null)delete team.parent
      else team.parent=teamFor(row.target).id
      delete prefs.organizationParents[row.id]
      continue
    }
    const role=roleFor(row.id)
    if(Object.hasOwn(row,'team')){
      role.team=teamFor(row.team).id
      delete prefs.moves[row.id]
    }
    if(Object.hasOwn(row,'parent')){
      const parent=row.parent===null?null:roleFor(row.parent).id
      // A visual reporting group cannot retain a member who changed manager.
      if(role.reportsTo!==parent)for(const unit of organization.units??[]){
        if(unit.members?.includes(role.id))unit.members=unit.members.filter(id=>id!==role.id)
      }
      role.reportsTo=parent
      parents.set(row.id,row.parent)
      delete prefs.reporting[row.id]
    }
  }
  const config=validate(profile)
  const effectiveTeams=organizationTeams(config,prefs)
  const effectiveBots=botRows(board.rows,prefs,{teams:effectiveTeams,roles:config.roles})
  const tree=reportingTree(effectiveBots,config.roles,prefs.reporting,config.units,prefs.autoOwner)
  // Canonical changes must reproduce the reviewed chart even in the presence
  // of older local overrides and unavailable managers.
  if(parents.size!==Object.keys(tree.parents).length || [...parents].some(([id,parent])=>tree.parents[id]!==parent))
    throw Error('Organization profile conflicts with local reporting')
  for(const row of rows){
    const matches=row.kind==='department'
      ? (effectiveTeams.find(team=>team.id===row.id)?.parent??null)===row.target
      : !row.team || effectiveBots.find(bot=>bot.id===row.id)?.team===row.team
    if(!matches)throw Error('Organization profile conflicts with local chart')
  }
  return {organization,prefs}
}
