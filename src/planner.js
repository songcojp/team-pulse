// Deterministic, local suggestions. No Agent call or writes until the owner sends.
const normalize=value=>value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ')
function contains(text,keyword){
  const k=normalize(keyword)
  if(!k)return false
  if(!/^[a-z0-9]+$/.test(k) || k.length>3)return text.includes(k)
  return text.split(/[^a-z0-9]+/).includes(k)
}
export function suggest(goal,bots,translate,planning={}){
  const {names={},rules=[],coordinator,reporter,redesign}=planning
  const available=bots.filter(b=>!b.paused)
  const resolve=name=>{
    const found=available.filter(b=>b.name===name)
    return found.length===1?found[0].id:''
  }
  const localized=(key,zh,en)=>typeof translate==='function'?translate(key):translate?zh:en
  const steps=[]
  const append=(role,task,name=names[role])=>{
    steps.push({botId:resolve(name),task:task.slice(0,300),after:0})
  }
  const explicit=part=>{
    const text=normalize(part.replace(/^(?:给|让|交给|bot[: ]+)/i,''))
    const candidates=[...Object.entries(names),...available.map(b=>[b.name,b.name])]
      .filter(([k])=>text.startsWith(normalize(k)) && /^(?:$|[\s号:：])/.test(text.slice(normalize(k).length)))
      .sort(([a],[b])=>b.length-a.length)
    if(!candidates.length)return null
    const best=new Set(candidates.filter(([k])=>k.length===candidates[0][0].length).map(([,name])=>name))
    return best.size===1?candidates[0][1]:''
  }
  const parts=explicit(goal)!==null && !/[\n;；。]/.test(goal) && available.some(b=>normalize(goal).startsWith(normalize(b.name)) && / and /i.test(b.name))
    ? [goal] : goal.replace(/[,，]?\s*(然后|接着|随后|再由|\bthen\b)\s*/gi,'\n→').split(/[\n;；。]+|(?:[,，]\s*)?(?:同時に|同時|、|동시에|및 | y | et | und | e |同时|并且|以及|并启动|[,，]\s*并|[,，]\s*确保|,?\s+and\s+)/i)
    .map(p=>p.trim()).filter(Boolean)
  for(const segment of parts){
    const sequential=segment.startsWith('→')
    const part=sequential?segment.slice(1):segment
    const before=steps.length
    if(/^(不要|不得|禁止|暂不|先不|do not|don't|no )/i.test(part))continue
    const text=normalize(part)
    const target=explicit(part)
    const matched=rules.filter(r=>r.keywords.some(k=>contains(text,k)))
    const projects=new Set(matched.filter(r=>r.kind==='project').map(r=>r.role))
    const service=matched.find(r=>r.kind==='service')?.role
    const natural=available.filter(b=>contains(text,b.name) || (b.specialty && contains(text,b.specialty)))
    if(target!==null)append(null,part,target)
    else if(service && !/开发|改版|修复|实现|上线|上架|build|fix|launch/i.test(part)){
      append(service,part)
      if(service===reporter && steps.length>1 && /汇报|汇总|简报|summary|briefing/i.test(part))steps.at(-1).after=-1
    }else if(projects.size)for(const role of projects)append(role,part)
    else if(matched.length)append(matched[0].role,part)
    else if(natural.length)append(null,part,natural.length===1?natural[0].name:'')
    else if(steps.length && !sequential)steps.at(-1).task=(steps.at(-1).task+' · '+part).slice(0,300)
    else append(coordinator,part)
    if(sequential && before)for(const step of steps.slice(before))step.after=before
  }
  if(!steps.length)append(null,goal,'')
  const lead=available.find(b=>b.id===steps[0]?.botId)
  if(steps.length===1 && lead && redesign && rules.some(r=>r.kind==='project' && names[r.role]===lead.name) &&
    /改版|重做|重新设计|redesign/i.test(goal) && /首页|页面|界面|交互|\bui\b|screen|page/i.test(goal) &&
    !/只需|仅需|只做|只要|仅做|only/i.test(goal)){
    const delivery=steps.pop()
    append(redesign[0],localized('planUX','梳理关键流程、异常恢复和可验证的交互标准。','Define user journeys, recovery and acceptance checks.'))
    append(redesign[1],localized('planUI','依据已验收流程设计并实现视觉、组件状态和布局，提交截图。','Implement the approved flow, layout and component states with screenshots.'))
    steps[1].after=1
    steps.push({...delivery,after:-1})
  }
  if(reporter && steps.length>1 && !steps.some(s=>s.botId && s.botId===resolve(names[reporter]))){
    append(reporter,localized('planReport','汇总前序交付证据、风险及待决策事项，向 Owner 提交中文简报。','Summarize verified deliverables, risks and decisions for the owner.'))
    steps.at(-1).after=-1
  }
  return steps
}
