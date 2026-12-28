import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {mkdir} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {readFiles,validate} from '../worker/profile.mjs'
import {organizationModel,reportingTree} from '../worker/organization.mjs'
import {editOrganization} from '../worker/organization-text.mjs'
const demo=validate(readFiles('examples/demo'))
const {teams,planning}=demo
import {teamFor,themes} from '../worker/data.mjs'
import {createMission,decide} from '../worker/command.mjs'

import {words,languages} from '../src/i18n.js'
// Synthetic roster and content only. No host, real projects or chat data.
const roles=demo.roles.map(r=>r.name)
const bots=roles.map(name=>{
  const id=name.slice(0,2)
  const agent=['01','02','03','10','11','12','14','23','40'].includes(id)?'antigravity':'codex'
  const model=agent==='codex'?(id==='41'?'gpt-6.2-sol':'gpt-6.3-astra'):
    ['01','02','40'].includes(id)?'gemini-pro-orchestrator-neon':'gemini-pro-orchestrator'
  const specialties={
    '00':'Consolidate decisions and brief the owner', '01':'Verify market signals and sources',
    '02':'Coordinate delivery, dependencies and capacity', '03':'Plan acquisition experiments',
    '04':'Prepare channel copy and approval packages', '05':'Qualify partnership opportunities',
    '10':'Deliver Cloudleaf Mobile', '11':'Deliver Driftline Web', '12':'Run media workflows',
    '13':'Ship document and data tools', '14':'Build and release Pebble Arcade', '15':'Publish studio websites',
    '20':'Define user journeys', '21':'Implement interaction and motion', '22':'Direct visual style',
    '23':'Produce illustration assets', '30':'Own product requirements', '31':'Design and balance levels',
    '40':'Maintain shared infrastructure', '41':'Review compliance evidence'
  }
  const row={id,name,team:teamFor(name,demo.roles),defaultTeam:teamFor(name,demo.roles),specialty:specialties[id],agent,model}
  return {...row,presets:id==='10'?[{id:'astra',label:'Astra',agent:'codex',model:'gpt-6.3-astra',effort:'high'}]:[]}
})
const tasks=[
  ['21','working','Check component spacing'],
  ['10','working','Cloudleaf · Verify sync'],
  ['04','waiting','Review launch copy'],
  ['02','blocked','Resolve device conflict'],
  ['31','working','Pebble · Balance levels'],
  ['00','done','Verify briefing sources'],
  ['40','done','Check build environment']
].map(([botId,state,title],i)=>({id:'s'+i,botId,state,title,updatedAt:Date.now()-i*90000,project:'Example',agent:bots.find(b=>b.id===botId).agent,pinned:false,canFocus:true}))
const publicBots=bots.map(({team,...bot})=>bot)
const fixture={at:Date.now(),planning,bots:publicBots,tasks,events:[],eventsAvailable:true,language:'auto',showCompleted:true,partial:false,error:null,
  organization:organizationModel({bots,teams,tree:reportingTree(bots,demo.roles),prefs:{}})}
// Exercise the shipped CSS after the browser resolves the theme variables.
async function checkReadingContrast(page,theme){
  const ratios=await page.evaluate(()=>{
    const root=getComputedStyle(document.documentElement)
    const ctx=document.createElement('canvas').getContext('2d')
    function luminance(name){
      const color=root.getPropertyValue('--'+name).trim()
      if(!CSS.supports('color',color))throw Error('Missing color '+name)
      ctx.fillStyle=color
      ctx.fillRect(0,0,1,1)
      return [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(c=>c/255)
        .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
        .reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],.05)
    }
    const pairs=['bg','tile'].flatMap(bg=>['text','sub','working','waiting','blocked','done','idle','paused'].map(fg=>[fg,bg]))
    pairs.push(['text','field'],['mint','tile'],['on-accent','mint'],['sub','canvas'])
    for(let i=1;i<=6;i++)pairs.push(['team-'+i,'tile'])
    return pairs.map(([fg,bg])=>{
      const ratio=luminance(fg)/luminance(bg)
      return [fg,bg,Math.max(ratio,1/ratio)]
    })
  })
  for(const [fg,bg,ratio] of ratios)assert.ok(ratio>=4.5,[theme,fg,bg,ratio].join(' '))
}

// Compare actual animations with the roster, including paused Bots and cached offline data.
async function verifyBotMotion(page,expected=['10','21','31']){
  const result=await page.locator('#map .node').evaluateAll(nodes=>{
    const live=[],moving=[],reduce=matchMedia('(prefers-reduced-motion: reduce)').matches
    for(const node of nodes){
      if(node.dataset.live==='true')live.push(node.dataset.bot)
      const orbit=getComputedStyle(node.querySelector('.disc'),'::before').animationName
      const sweep=getComputedStyle(node,'::after').animationName
      const circuit=getComputedStyle(node.querySelector('.nodeName'),'::after').animationName
      if(orbit!=='none'||sweep!=='none'||circuit!=='none')moving.push([node.dataset.bot,orbit,sweep,circuit])
    }
    return {live:live.sort(),moving:moving.sort(),reduce}
  })
  assert.deepEqual(result.live,expected)
  assert.deepEqual(result.moving,result.reduce?[]:expected.map(id=>[id,'botOrbit','botSweep','botCircuit']))
}

async function verifyBlockedMotion(page,{id='02',online=true}={}){
  const result=await page.evaluate(()=>{
    const node=document.querySelector('#map .node[data-blocked=true]')
    const badge=node?.querySelector('.blockAlert')
    return {
      id:node?.dataset.bot,
      badge:badge && getComputedStyle(badge,'::before').animationName,
      halo:node && getComputedStyle(node.querySelector('.nodeTask'),'::after').animationName,
      list:!!document.querySelector('#list article[data-task=s3] .blockAlert'),
      count:document.querySelectorAll('#stats [data-state=blocked] .blockAlert').length,
      reduce:matchMedia('(prefers-reduced-motion: reduce)').matches
    }
  })
  const moving=online && !result.reduce
  assert.equal(result.id,id)
  assert.equal(result.badge,moving?'blockedPulse':'none')
  assert.equal(result.halo,moving?'blockedHalo':'none')
  assert.ok(result.list)
  assert.equal(result.count,1)
}

async function openFixture(browser,surface,options,board=fixture){
  const page=await browser.newPage(options)
  page.setDefaultTimeout(7000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript(board=>{
    window.board=board
    window.orca={document:{get:async()=>({})},plugin:{on(){},request:async(name,p)=>{
      if(name==='board.read')return structuredClone(board)
      if(name==='board.events')return {events:board.events,eventsAvailable:board.eventsAvailable,
        activeCollaborations:board.activeCollaborations}
      if(name==='board.settings'){Object.assign(board,p);return true}
      throw Error(name)
    }}}
  },board)
  await page.goto(pathToFileURL(resolve('panel',surface+'.html')).href)
  await page.waitForSelector('#map .node')
  return {page,errors}
}

async function verifyHitTargets(browser,surface,hasTouch){
  const {page,errors}=await openFixture(browser,surface,{
    hasTouch,locale:'zh-CN',viewport:{width:1024,height:768}
  },{...fixture,showCompleted:false})
  try{
    assert.equal(await page.evaluate(()=>matchMedia('(pointer:coarse)').matches),hasTouch)
    const activate=hasTouch?'tap':'click'
    const search=page.locator('#search')
    for(const width of hasTouch?[320,400]:[1024]){
      if(hasTouch)await page.setViewportSize({width:width+20,height:900})
      const field=page.locator('.search')
      await search.blur()
      await field.locator('svg')[activate]()
      assert.ok(await search.evaluate(el=>el===document.activeElement),'magnifier focuses search')
      await search.blur()
      await field[activate]({position:{x:3,y:12}})
      assert.ok(await search.evaluate(el=>el===document.activeElement),'padding focuses search')
      await search.fill('Cloudleaf')
      await search.evaluate(el=>{
        window.clearEvents=0
        el.oninput=()=>window.clearEvents++
      })
      await page.locator('#clearSearch')[activate]()
      assert.equal(await page.evaluate(()=>window.clearEvents),1)
      assert.equal(await search.inputValue(),'')
      assert.ok(await search.evaluate(el=>el===document.activeElement),'clear restores focus')
      if(!hasTouch)continue
      const layout=await page.evaluate(()=>{
        const nodes=[...document.querySelectorAll('.search,#graphBar button,#graphBar select,#team')]
        const boxes=nodes.map(el=>el.getBoundingClientRect())
        return {
          pane:document.querySelector('#chart').getBoundingClientRect().width,
          overflow:document.documentElement.scrollWidth-innerWidth,
          short:nodes.filter((el,i)=>boxes[i].height<44 || boxes[i].width<44).map(el=>el.id||el.className),
          clipped:nodes.some((el,i)=>boxes[i].left<0 || boxes[i].right>innerWidth ||
            el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1),
          overlap:boxes.some((a,i)=>boxes.slice(i+1).some(b=>a.left<b.right && b.left<a.right &&
            a.top<b.bottom && b.top<a.bottom))
        }
      })
      assert.deepEqual(layout,{pane:width,overflow:0,short:[],clipped:false,overlap:false})
    }
    assert.deepEqual(errors,[])
    console.log('OK',surface,hasTouch?'touch 320/400':'mouse','search focus, clear and hit targets')
  }finally{await page.close()}
}

async function verifyEventPlayback(browser){
  const {page,errors}=await openFixture(browser,'board',{viewport:{width:1440,height:900}})
  const live=page.locator('#effects .event')
  assert.equal(await page.locator('#traffic,#eventList,.tools').count(),0)
  assert.deepEqual(await page.locator('.title button,.title input').evaluateAll(els=>
    els.map(el=>el.dataset.state||el.id)),['chartToggle','working','blocked','waiting','done','search','clearSearch'])
  assert.deepEqual(await page.locator('#feedHeading input,#feedHeading button').evaluateAll(els=>
    els.map(el=>el.id)),['showCompleted','expandTasks','collapseTasks'])
  await page.locator('#showCompleted').press('Space')
  await page.waitForSelector('#stats .metric:nth-child(4)',{state:'detached'})
  await page.evaluate(()=>pulse.refresh())
  assert.equal(await page.isChecked('#showCompleted'),false)
  assert.deepEqual(await page.locator('#stats .metric').evaluateAll(els=>els.map(el=>el.ariaLabel)),['Working 3','Blocked 1','Waiting 1'])
  await page.fill('#search','Cloudleaf')
  assert.equal(await page.locator('#list article').count(),1)
  await page.click('#chartToggle')
  assert.equal(await page.inputValue('#search'),'Cloudleaf')
  await page.fill('#search','no-such-entry')
  assert.ok(await page.locator('#collapseTasks').isDisabled())
  assert.ok(await page.locator('#expandTasks').isDisabled())
  await page.locator('#clearSearch').press('Enter')
  assert.ok(await page.locator('#search:focus').count())
  assert.equal(await page.inputValue('#search'),'')
  assert.equal(await page.locator('#list article').count(),5)
  await page.click('#chartToggle')
  const update=events=>page.evaluate(events=>{
    board.events=events.map(e=>({type:'dispatch',from:'02',to:'10',at:Date.now(),...e}))
    return pulse.refresh()
  },events)
  await page.click('#chartToggle')
  await page.waitForSelector('#workspace.folded')
  await update([{id:'first'},{id:'first'},{id:'old',at:Date.now()-61000},{id:'unknown',from:'missing'}])
  assert.equal(await page.locator('.eventLine').count(),1)
  assert.equal(await live.count(),0)
  await page.click('#chartToggle')
  await live.waitFor({state:'attached'})
  assert.equal(await live.locator('.source,.arrival').count(),2)
  assert.equal(await live.locator('.echo').count(),2)
  assert.equal(await live.getAttribute('data-event-id'),'first')
  const path=()=>live.locator('path.core').getAttribute('d')
  const original=await path()
  await page.waitForTimeout(700)
  const [head,tail]=await live.evaluate(el=>[
    parseFloat(getComputedStyle(el.querySelector('.heading')).offsetDistance),
    parseFloat(getComputedStyle(el.querySelector('.trail.core')).strokeDashoffset)
  ])
  assert.ok(head>0 && head<100 && Math.abs(head+tail-8)<1,'trail should follow its moving head')
  await page.screenshot({path:'artifacts/single-dispatch.png'})
  await page.selectOption('#chartMode','compact')
  assert.notEqual(await path(),original)
  assert.ok(await live.evaluate(el=>parseFloat(el.style.getPropertyValue('--delay'))<0))
  await page.selectOption('#chartMode','full')
  assert.equal(await path(),original)
  await live.waitFor({state:'detached',timeout:8000})
  await page.evaluate(()=>pulse.refresh())
  assert.equal(await live.count(),0,'an unchanged event must not restart')
  assert.equal(await page.locator('.eventLine').count(),1)
  await page.locator('#map [data-bot="10"]').press('Enter')
  await update([{id:'during-dialog'}])
  assert.equal(await live.count(),0)
  await page.click('#closeDetail')
  await live.waitFor({state:'attached'})
  assert.equal(await live.getAttribute('data-event-id'),'during-dialog')
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true})
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await update([{id:'while-hidden'},{id:'last'}])
  assert.equal(await live.count(),0)
  await page.evaluate(()=>{
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  assert.equal(await live.count(),2)
  // An event feed correction can keep both the same length and the same last ID.
  await page.waitForTimeout(600)
  await page.evaluate(()=>{board.events[0].id='corrected'})
  await page.waitForSelector('#effects [data-event-id=corrected]',{state:'attached'})
  assert.equal(await live.count(),2)
  await update(Array.from({length:30},(_,i)=>({id:'rush'+i})))
  assert.equal(await page.locator('.eventLine').count(),1)
  assert.equal(await live.count(),12)
  await page.evaluate(()=>{board.eventsAvailable=false;return pulse.refresh()})
  assert.equal(await live.count(),0)
  assert.equal(await page.locator('.eventLine').count(),0)
  await page.evaluate(()=>{
    board.eventsAvailable=true
    board.events=[{id:'history',type:'collaboration',from:'02',to:'10',at:Date.now()}]
    board.activeCollaborations=[{id:'open',type:'collaboration',from:'02',to:'10',at:Date.now()-3600000}]
  })
  const flow=page.locator('#flows .collaborationFlow')
  await flow.waitFor({state:'attached'})
  assert.ok(await flow.locator('.flowHead').evaluate(node=>
    node.getAnimations().some(animation=>animation.effect.getTiming().iterations===Infinity)))
  assert.ok(await flow.locator('.flowLine').evaluate(node=>parseFloat(getComputedStyle(node).strokeWidth)>=3))
  await page.emulateMedia({reducedMotion:'reduce'})
  assert.equal(await flow.locator('.flowHead').evaluate(node=>node.getAnimations().length),0)
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.evaluate(()=>{board.activeCollaborations=[]})
  await flow.waitFor({state:'detached'})
  assert.equal(await page.locator('[data-event-type=collaboration]').count(),0)
  assert.deepEqual(errors,[])
  await page.close()
  console.log('OK single event, folded chart, reflow, deduplication, dialog, burst limit, unavailable feed')
}

// Check opening, task updates and manual roster refresh independently.
async function verifyRosterChanges(browser,width){
  const full=width===1440
  const page=await browser.newPage({viewport:{width,height:900},locale:'zh-CN'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(5500)
  await page.addInitScript(board=>{
    window.board=board
    window.polls=window.reads=window.updates=0
    let roster
    window.orca={document:{get:async()=>({})},plugin:{on:(_,fn)=>{window.changed=fn},request:async(name,p)=>{
      if(name==='board.read'){
        if(p.reuseRoster)window.updates++
        else {
          window.reads++
          roster=structuredClone({bots:board.bots,organization:board.organization})
        }
        return structuredClone({...board,...roster})
      }
      if(name==='board.events'){
        window.polls++
        return {events:[],eventsAvailable:true}
      }
      if(name==='board.settings'){Object.assign(board,p);return true}
      throw Error(name)
    }}}
    window.replaceBot=(prev,id)=>{
      if(prev){
        board.bots=board.bots.filter(b=>b.id!==prev)
        delete board.organization.members[prev]
      }
      if(id){
        board.bots.push({id,name:'New '+id,presets:[]})
        board.organization.members[id]={team:'other'}
      }
      board.organization.revision+='!'
    }
  },fixture)
  await page.goto(pathToFileURL(resolve(full?'panel/board.html':'panel/index.html')).href)
  await page.waitForSelector('#map .node')
  const zoomIn=async()=>{for(let i=0;i<4;i++)await page.click('#zoomIn')}
  const transform=()=>page.locator('#world').evaluate(el=>el.style.transform)
  const checkVisible=async id=>page.waitForFunction(({id,full})=>{
    const rect=document.querySelector('#viewport').getBoundingClientRect()
    const nodes=[...document.querySelectorAll('#map .node')]
    return nodes.some(n=>n.dataset.bot===id) && nodes.every(n=>{
      const r=n.getBoundingClientRect()
      return (!full && n.dataset.bot!==id) ||
        (r.left>=rect.left-1 && r.top>=rect.top-1 && r.right<=rect.right+1 && r.bottom<=rect.bottom+1)
    })
  },{id,full})
  await zoomIn()
  const manual=await transform()
  await page.evaluate(()=>{
    board.bots.reverse()
    board.tasks[0].state='done'
    replaceBot(null,'extra')
    window.changed()
  })
  await page.waitForFunction(()=>window.polls>0 && window.updates>0)
  assert.equal(await page.evaluate(()=>window.reads),1)
  assert.equal(await page.locator('#map .node').count(),20)
  assert.equal(await transform(),manual)
  await page.click('#preview')
  await page.click('#refresh')
  await checkVisible('extra')
  assert.equal(await page.locator('#map .node').count(),21)
  assert.notEqual(await transform(),manual)
  assert.equal(await page.locator('#effects .preview,#preview.playing').count(),0)
  await page.locator('#map [data-bot="extra"]').press('Enter')
  await page.waitForSelector('#detail')
  await page.evaluate(()=>{replaceBot('extra','replacement');return window.pulse.refresh()})
  await checkVisible('replacement')
  assert.equal(await page.locator('#map .node').count(),21)
  assert.equal(await page.locator('[data-bot="extra"],#lines [data-to="extra"]').count(),0)
  assert.ok(await page.locator('#detail').isHidden())
  assert.ok(await page.locator('#chartToggle:focus').count(),'focus survives removal of the open Bot')
  await page.click('#fit')
  await zoomIn()
  await page.evaluate(()=>replaceBot('replacement',null))
  await page.click('#refresh')
  await page.waitForSelector('#map [data-bot="replacement"]',{state:'detached'})
  if(full)await checkVisible('00')
  else await page.waitForFunction(()=>{
    const owner=document.querySelector('.orgOwner').getBoundingClientRect()
    const box=document.querySelector('#viewport').getBoundingClientRect()
    return owner.top>=box.top && owner.bottom<=box.bottom
  })
  assert.equal(await page.locator('#map .node').count(),20)
  assert.equal(await page.locator('#chartMode').inputValue(),full?'full':'auto')
  await page.click('#chartToggle')
  await page.waitForSelector('#workspace.folded')
  await page.evaluate(()=>replaceBot(null,'folded'))
  await page.click('#refresh')
  await page.waitForFunction(()=>window.reads===5)
  assert.ok(await page.locator('#viewport').isHidden())
  await page.click('#chartToggle')
  await checkVisible('folded')
  assert.deepEqual(errors,[])
  await page.close()
  console.log('OK',width,'opening and manual roster checks, zoom, replacement, removal and folded chart')
}

const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})
await mkdir('artifacts',{recursive:true})
try {
 const record=process.argv.includes('--record')
 if(!record)for(const surface of ['index','board']){
   for(const hasTouch of [false,true])await verifyHitTargets(browser,surface,hasTouch)
 }
 if(!record)await verifyEventPlayback(browser)
 if(!record)await Promise.all([1440,320].map(width=>verifyRosterChanges(browser,width)))
 for(const width of record?[1600]:[1440,1024,768,900,960,400,320,360]){
  const height=width===1440?900:width===1600?1000:860
  const page=await browser.newPage({locale:width===320?'en-US':'zh-CN',viewport:{width,height},recordVideo:record?{dir:'artifacts',size:{width,height}}:undefined,reducedMotion:width===320?'reduce':'no-preference'})
  const errors=[]
  const missions=[]
  await page.exposeFunction('missionRequest',input=>{
    if(input.op==='start'){
      const mission=createMission(input,bots)
      assert.deepEqual(mission.steps.map(s=>s.botId),['10','03','00'])
      mission.steps[0].state='review'
      mission.steps[0].report='双端测试通过 · 12 项已核验'
      mission.steps[1].state='working'
      missions.unshift(mission)
    }else decide(missions[0],input)
    return missions
  })
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('Network request')})
  await page.addInitScript(({board,editor})=>{
    window.board=board
    window.orca={document:editor?{get:async()=>{window.documentRead=true;return {}}}:undefined,plugin:{on:(_,callback)=>{window.changed=callback},request:async(name,p)=>{
      if(window.offline)throw Error('offline')
      if(name==='board.read')return structuredClone(board)
      if(name==='board.chat'){
        if(typeof p.chatId!=='string')throw Error('Non-JSON chat target')
        window.chatTarget=p
        if(window.holdChat)await new Promise(resolve=>window.finishChat=resolve)
        return window.rejectChat?false:{focused:true,chatId:p.chatId||'home',home:p.chatId==='entry-chat'||!p.chatId}
      }
      if(name==='board.mission'){board.missions=await window.missionRequest(p);return true}
      if(name==='board.events')return structuredClone({events:board.events,eventsAvailable:true})
      if(name==='board.settings'){
        if(window.rejectSettings)throw Error('settings not saved')
        Object.assign(board,p)
      }
      if(name==='board.collaborations'){
        if(window.noRecords)throw Error('offline')
        return [
          {id:'a',from:'02',to:p.id,type:'dispatch',subject:'Review mobile navigation',at:Date.now()-145000},
          {id:'b',from:p.id,to:'20',type:'collaboration',subject:'Confirm the new flow',at:Date.now()-120000},
          {id:'c',from:'20',to:p.id,type:'message',subject:'Feedback collected',at:Date.now()-95000},
          {id:'d',from:'00',to:'30',type:'message',subject:'unrelated',at:Date.now()-1000}
        ]
      }
      if(name==='board.send'){
        if(window.rejectSend)throw Error('delivery unconfirmed')
        ;(window.sends ||= []).push(p)
        return {accepted:true}
      }
      if(name==='board.open')window.launched=true
      if(name==='board.history'){
        if(window.noHistory)throw Error('denied')
        return [{id:'archive',title:'Release checklist',state:'closed',updatedAt:Date.now()-150000000,agent:'codex'}]
      }
      if(name==='board.bind'){
        const b=board.bots.find(b=>b.id===p.id)
        const row=b.presets.find(r=>r.id===p.preset)
        if(!row || b.model!==p.expectedModel || window.refuse)throw Error('stale')
        window.bound=p
        b.model=row.model;b.agent=row.agent
      }
      if(name==='board.focus')window.focused=p.id
      if(name==='board.pin'){const t=board.tasks.find(t=>t.id===p.id);t.pinned=!t.pinned}
    }}}
  },{board:fixture,editor:width>=900})
  await page.goto(pathToFileURL(resolve(width>=900?'panel/board.html':'panel/index.html')).href)
  page.setDefaultTimeout(15000)
  const click=selector=>page.locator(selector).first().click()
  const wait=ms=>page.waitForTimeout(ms)
  const select=(selector,value)=>page.locator(selector).selectOption(value)
  const count=async(selector,n)=>assert.equal(await page.locator(selector).count(),n,selector)
  const event=async(rows)=>page.evaluate(rows=>{
    for(const [from,to,type] of rows) window.board.events.push({id:'e'+window.board.events.length,from,to,type,at:Date.now()})
    return window.pulse.refresh()
  },rows)
  const flow=[['02','10','dispatch'],['10','21','collaboration'],['21','31','message']]
  await page.waitForSelector('.orgOwner')
  await wait(300)
  await count('#map .node',20)
  await count('#list article',7)
  await verifyBotMotion(page)
  await verifyBlockedMotion(page)
  if(width===1440 || width===320){
    await page.evaluate(()=>{board.tasks[3].botId='10';return pulse.refresh()})
    await verifyBlockedMotion(page,{id:'10'})
    await verifyBotMotion(page)
    await page.evaluate(()=>{board.tasks[3].state='done';return pulse.refresh()})
    await count('.blockAlert,[data-blocked=true]',0)
    await page.evaluate(()=>{Object.assign(board.tasks[3],{botId:'02',state:'blocked'});return pulse.refresh()})
    await verifyBlockedMotion(page)
  }
  if(width===1440){
    const disc=page.locator('#map [data-bot="10"] .disc')
    const angle=await disc.evaluate(el=>getComputedStyle(el,'::before').transform)
    await page.waitForFunction(start=>getComputedStyle(document.querySelector('#map [data-bot="10"] .disc'),'::before').transform!==start,angle)
    await page.evaluate(()=>{
      board.bots.find(b=>b.id==='21').paused=true
      board.tasks.find(t=>t.botId==='10').state='done'
      return pulse.refresh()
    })
    await verifyBotMotion(page,['31'])
    await page.evaluate(()=>{
      board.bots.find(b=>b.id==='21').paused=false
      board.tasks.find(t=>t.botId==='10').state='working'
      return pulse.refresh()
    })
    await verifyBotMotion(page)
  }
  await count('#list article.open',0)
  if(width===1440 || width===320){
    await page.locator('#expandTasks').press('Enter')
    await page.waitForSelector('#expandTasks[aria-pressed=true][aria-disabled=true]:focus')
    await page.locator('#expandTasks').press('Space')
    await count('#list article.open',7)
    await click('#list [data-task=s0] [data-chat]')
    assert.deepEqual(await page.evaluate(()=>window.chatTarget),{id:'21',chatId:'s0'})
    await page.locator('#list [data-expand=s0]').press('Space')
    await count('#list article.open',6)
    await count('#taskDisplay [aria-pressed=true]',0)
    await page.evaluate(()=>{
      const item={id:'item:single',botId:'12',kind:'item',title:'New entry',status:'planned',state:'waiting',chatId:'entry-chat'}
      board.tasks.push(item,{...item,id:'item:empty',chatId:''},
        {id:'dispatch:child',botId:'12',kind:'worker',session:'unrelated',parentChatId:item.chatId,title:'New child',state:'working'},
        {id:'dispatch:solo',botId:'12',kind:'worker',title:'Solo',state:'working',canFocus:true})
      return window.pulse.refresh()
    })
    await count('#list article.open',10)
    await count('#list [data-task=s0] [data-chat]',0)
    await click('[data-view=items]')
    await count('#list article.open',2)
    await count('#list [data-chat]',1)
    await click('#list [data-chat]')
    assert.deepEqual(await page.evaluate(()=>window.chatTarget),{id:'12',chatId:'entry-chat'})
    await page.evaluate(()=>{window.chatTarget=null})
    await click('[data-view=workers]')
    await count('#list article.open',2)
    await count('#list [data-chat]',1)
    await count('#list [data-focus="dispatch:solo"]',1)
    const parentChat=page.locator('#list [data-chat]')
    await parentChat.scrollIntoViewIfNeeded()
    await parentChat.hover()
    await page.mouse.down()
    await page.evaluate(()=>{
      window.holdChat=true
      board.tasks.find(t=>t.id==='dispatch:solo').title='Updated while pressing'
      return window.pulse.refresh()
    })
    await page.mouse.up()
    assert.deepEqual(await page.evaluate(()=>window.chatTarget),{id:'12',chatId:'entry-chat'})
    await page.waitForSelector('#list [data-chat][aria-busy=true]')
    await page.evaluate(()=>{window.holdChat=false;window.finishChat()})
    const receipt=page.locator('#list [data-task="dispatch:child"] [role=status]')
    await page.waitForSelector('#list [data-chat]:not([aria-busy=true])')
    assert.match(await receipt.innerText(),width===320?/Home chat/:/主会话/)
    assert.ok((await receipt.innerText()).includes('12'))
    assert.ok((await page.locator('#list').innerText()).includes('Updated while pressing'))
    await page.evaluate(()=>{window.rejectChat=true})
    await parentChat.press('Enter')
    await page.waitForFunction(()=>document.querySelector('#list [role=status]')?.innerText.includes(window.pulse.i18n.words[document.documentElement.lang].chatError))
    await page.evaluate(()=>{window.rejectChat=false})
    await parentChat.click()
    await page.waitForFunction(()=>/Home chat|主会话/.test(document.querySelector('#list [role=status]')?.innerText))
    await click('[data-view=members]')
    assert.ok(await page.locator('#taskDisplay').isHidden())
    await count('#list details[open]',0)
    await click('[data-view=tasks]')
    await page.fill('#search','no-such-entry')
    assert.ok(await page.locator('#expandTasks').isDisabled())
    await page.fill('#search','New child')
    await count('#list article.open',1)
    await click('#expandTasks')
    await page.fill('#search','')
    await count('#list article.open',11)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await page.locator('#feed').screenshot({path:'artifacts/tasks-expanded-'+width+'.png'})
    await click('#list [data-expand=s0]')
    await page.evaluate(()=>{window.rejectSettings=true})
    await click('#collapseTasks')
    await page.waitForSelector('#warning')
    await count('#list article.open',10)
    assert.equal(await page.evaluate(()=>window.board.tasksExpanded),true)
    await page.evaluate(()=>{window.rejectSettings=false})
    await click('#collapseTasks')
    await page.waitForSelector('#collapseTasks[aria-pressed=true][aria-disabled=true]:focus')
    await count('#list article.open',0)
    assert.equal(await page.evaluate(()=>window.board.tasksExpanded),false)
    await page.evaluate(()=>{board.tasks.splice(7);return window.pulse.refresh()})
    await page.evaluate(()=>window.scrollTo(0,0))
  }
  await count('[data-chart-view],#draftMode,#moveTeam,[data-move],.orgTeam',0)
  const verifyTree=async()=>{
    const {edges,expected}=await page.evaluate(()=>({
      edges:[...document.querySelectorAll('#lines .route:not(.eventLine)')].map(el=>[el.dataset.from,el.dataset.to]),
      expected:board.bots.map(({id})=>{
        const {parent}=board.organization.members[id]
        return [parent===undefined?'unassigned':parent??'owner',id]
      })
    }))
    await count('.orgOwner',1)
    assert.deepEqual(edges.sort(),expected.sort(),'each Bot appears under its manager across layouts')
  }
  await verifyTree()
  const command=page.locator('#commandToggle')
  assert.ok(await command.evaluate(el=>{
    const r=el.getBoundingClientRect()
    return r.width>0 && r.height>0 && r.left>=0 && r.right<=innerWidth && r.top>=0 &&
      r.bottom<=Math.min(innerHeight,document.querySelector('#workspace').getBoundingClientRect().top)
  }),'Command should be visible above the chart on load')
  const language=async code=>{
    await select('#language',code)
    await page.waitForFunction(code=>document.documentElement.lang===code && !document.querySelector('#language').disabled,code)
    assert.equal(await page.locator('#graphTitle').textContent(),words[code].graph)
    assert.equal(await page.locator('#assignBot').textContent(),words[code].assign)
  }
  if(width===1440 || width===320){
    const picker=page.locator('#theme')
    const checkTheme=async theme=>{
      await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme &&
        document.querySelector('#theme').value===theme && !document.querySelector('#theme').disabled,theme)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
    assert.deepEqual(await picker.locator('option').evaluateAll(opts=>opts.map(o=>o.value)),themes)
    await checkTheme('classic')
    const backgrounds=new Set()
    const headerColors=()=>page.locator('#commandToggle,.orgOwner,#editReporting').evaluateAll(nodes=>
      nodes.map(node=>getComputedStyle(node).color))
    for(const theme of themes){
      await select('#theme',theme)
      await checkTheme(theme)
      backgrounds.add(await page.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor))
      if(theme!=='classic'){
        assert.equal(await page.evaluate(()=>window.board.theme),theme)
        await page.evaluate(()=>window.pulse.refresh())
        await checkTheme(theme)
        const colors=await headerColors()
        await checkReadingContrast(page,theme)
        await verifyBlockedMotion(page)
        await page.screenshot({path:'artifacts/theme-'+theme+'-'+width+'.png'})
        await wait(200)
        assert.deepEqual(await headerColors(),colors,'text and backgrounds should change together')
        await verifyBotMotion(page)
      }
    }
    assert.equal(backgrounds.size,themes.length)
    await page.evaluate(()=>{window.rejectSettings=true})
    await select('#theme','paper')
    await page.waitForSelector('#warning')
    await checkTheme(themes.at(-1))
    await page.evaluate(()=>{window.rejectSettings=false;window.board.theme='sage';return window.pulse.refresh()})
    await checkTheme('sage')
    await select('#theme','classic')
    await checkTheme('classic')
    await page.waitForSelector('#warning',{state:'hidden'})
  }
  if(width===1440)await language('en')
  await page.screenshot({path:'artifacts/organization-'+width+'.png'})
  if(width===1440)await language('zh-CN')
  if(!record){
    for(const layout of ['full','compact','auto']){
      await select('#chartMode',layout)
      await count('#map .node:visible',20)
      await verifyTree()
    }
    await select('#team','platform')
    await count('#map .node:not(.dim)',2)
    await verifyTree()
    await select('#team','')
  }
  assert.equal(await page.locator('#openBoard').isVisible(),width<900)
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  assert.equal(await page.evaluate(()=>document.documentElement.lang),width===320?'en':'zh-CN')
  if(width>=900)assert.equal(await page.evaluate(()=>window.documentRead),true)
  else {
    await click('#openBoard')
    assert.ok(await page.evaluate(()=>window.launched))
  }
  await page.mouse.move(0,0)
  await page.screenshot({path:'artifacts/preview-'+width+'.png'})
  if(record){
    await wait(700)
    for(const row of flow){await event([row]);await wait(650)}
    await wait(650)
    await page.locator('#map [data-bot="10"]').press('Enter')
    await wait(450)
    await click('#assignBot')
    await page.fill('#sendSubject','Review mobile navigation')
    await page.fill('#sendBody','Check the first-run flow on mobile. Attach screenshots and list the remaining issues.')
    await wait(1200)
    await click('#cancelSend')
    await click('#collabToggle')
    await wait(1500)
    await click('#collabToggle')
    await click('#messageBot')
    await page.fill('#sendBody','当前有需要我确认的事项吗？')
    await wait(1100)
    await click('#cancelSend')
    await click('#closeDetail')
    await wait(450)
    await click('#chartToggle')
    await wait(1500)
    await click('#chartToggle')
    await click('.orgOwner')
    await click('#editName')
    await page.fill('#ownerInput','Cloudleaf')
    await wait(650)
    await click('#ownerSave')
    await wait(400)
    await click('.switch')
    await wait(600)
    await select('#language','en')
    await wait(900)
    await event([['10','31','dispatch'],['31','21','collaboration'],['21','04','message']])
    await wait(2350)
    const video=page.video()
    await page.close()
    await video.saveAs('artifacts/demo.webm')
    await video.delete()
    continue
  }
  await click('.orgOwner')
  await click('#editName')
  await page.fill('#ownerInput','A&B <Ops>')
  await click('#ownerSave')
  await page.waitForSelector('#ownerEditor',{state:'hidden'})
  await page.evaluate(()=>window.pulse.refresh())
  assert.equal(await page.locator('.orgOwner strong').textContent(),'A&B <Ops>')
  await count('.orgOwner ops',0)
  await click('#commandClose')
  await command.click()
  await page.waitForSelector('#commandToggle[aria-expanded=true]')
  await page.waitForSelector('#goal:focus')
  await click('#editName')
  await click('#ownerReset')
  await page.waitForSelector('#ownerEditor',{state:'hidden'})
  await page.fill('#goal','10 Cloudleaf 发布准备，同时启动海外推广')
  await click('#suggest')
  await count('#steps .ccStep',3)
  assert.equal(missions.length,0)
  await page.evaluate(()=>window.pulse.refresh())
  if(width===1440 || width===320){
    for(const code of Object.keys(languages)){
      await language(code)
      assert.equal(await page.locator('#commandTitle').textContent(),words[code].command)
      assert.equal(await command.locator('#commandLabel').textContent(),words[code].commandShort)
      assert.deepEqual(await page.locator('#theme option').allTextContents(),themes.map(key=>words[code]['theme_'+key]))
      assert.equal(await page.locator('#steps [data-field=botId]').first().inputValue(),'10')
      assert.equal(await page.locator('#steps [data-field=task]').first().inputValue(),'10 Cloudleaf 发布准备')
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,code+' layout at '+width)
    }
    await language(width===1440?'zh-CN':'en')
  }
  await click('#startMission')
  await page.waitForSelector('[data-action=accept]')
  assert.equal(missions.length,1)
  assert.equal(await command.locator('#commandCount:visible').textContent(),'1')
  await page.locator('#commandCenter').evaluate(el=>el.scrollIntoView())
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  if([1440,320,400].includes(width))await page.screenshot({path:'artifacts/command-'+width+'.png'})
  await click('[data-step="1"] [data-action=report]')
  await page.fill('[data-note]','<img src=x> 渠道准备完成')
  await click('[data-action=confirm]')
  await page.waitForSelector('[data-step="1"] [data-action=accept]')
  await count('#missions img',0)
  await click('[data-step="1"] [data-action=return]')
  await page.fill('[data-note]','补充渠道比较')
  await click('[data-action=confirm]')
  await page.waitForFunction(()=>board.missions[0].steps[1].history.length===1)
  await click('[data-step="0"] [data-action=accept]')
  await page.waitForFunction(()=>board.missions[0].steps[0].state==='accepted')
  await click('#commandClose')
  await page.waitForSelector('#commandToggle[aria-expanded=false]:focus')
  await select('#language','en')
  await page.waitForFunction(()=>document.documentElement.lang==='en')
  assert.equal(await page.locator('#graphTitle').textContent(),'Organization chart')
  await select('#language','zh-CN')
  await page.waitForFunction(()=>document.documentElement.lang==='zh-CN')
  await click('.switch')
  await count('#list article',5)
  await count('#stats [data-state=done]',0)
  await click('.switch')
  await count('#list article',7)
  if(width===1440)await language('ja')
  const zoom=()=>page.locator('#zoomLevel').textContent()
  const old=await zoom()
  await click('#zoomIn')
  assert.notEqual(await zoom(),old)
  await click('#zoomIn')
  const box=await page.locator('#viewport').boundingBox()
  const transform=()=>page.locator('#world').evaluate(el=>el.style.transform)
  const before=await transform()
  await page.mouse.move(box.x+box.width*.55,box.y+box.height*.66)
  await page.mouse.down()
  await page.mouse.move(box.x+box.width*.36,box.y+box.height*.28,{steps:6})
  await page.mouse.up()
  assert.notEqual(await transform(),before)
  await page.locator('#viewport').press('Home')
  await event(flow)
  await page.waitForSelector('#effects .event[data-from="02"][data-to="10"]',{state:'attached'})
  await count('#effects .event',2)
  const spark=page.locator('#effects .event .spark').first()
  const position=()=>spark.evaluate(el=>getComputedStyle(el).offsetDistance)
  const start=await position()
  if(width!==320){
    await page.waitForFunction(start=>{
      const el=document.querySelector('#effects .event .spark')
      return el && getComputedStyle(el).offsetDistance!==start
    },start,{timeout:1500})
  }else{
    await wait(120)
    assert.equal(await position(),start)
  }
  await count('#flows .collaborationFlow',1)
  assert.equal(await page.locator('.eventLine').first().evaluate(el=>getComputedStyle(el).animationName),
    width===320?'none':'recentTraffic')
  await count('#effects .event .echo',width===320?0:4)
  await page.evaluate(()=>window.pulse.refresh())
  await count('#effects .event',2)
  if(width===1440){
    await wait(1360)
    await page.screenshot({path:'artifacts/flow.png'})
  }
  if(width===1440)await language('en')
  await click('#preview')
  await count('#effects .preview',20)
  await click('#fit')
  await page.locator('#map [data-bot="10"]').press('Enter')
  await page.waitForSelector('dialog#detail:modal #closeDetail:focus')
  assert.match(await page.locator('#detailName').textContent(),/10 Cloudleaf/)
  assert.ok(await page.locator('#detail').evaluate(el=>{
    const r=el.getBoundingClientRect()
    return r.top>=0 && r.bottom<=innerHeight && r.left>=0 && r.right<=innerWidth && el.scrollWidth<=el.clientWidth
  }),'Bot dialog should fit without horizontal scrolling')
  await command.focus()
  assert.ok(await page.locator('#detail:focus-within').count(),'background must remain inert')
  await click('#homeChat')
  assert.equal(await page.evaluate(()=>window.chatTarget.id),'10')
  await count('#activeTasks article',1)
  if(width===1024 || width===1440)await page.screenshot({path:'artifacts/inspection-'+width+'.png'})
  await page.evaluate(()=>{window.noHistory=true})
  await click('#assignBot')
  assert.ok(await page.locator('#sendBot').isDisabled())
  await page.fill('#sendSubject','Review mobile navigation')
  await page.fill('#sendBody','Check the first-run flow on mobile. Attach screenshots and list the remaining issues.')
  await page.press('#sendBody','Enter')
  await page.evaluate(()=>window.pulse.refresh())
  assert.ok(!await page.evaluate(()=>window.sends))
  assert.match(await page.locator('#recipient').textContent(),/10 Cloudleaf/)
  if(width===1440 || width===400)await page.screenshot({path:'artifacts/assign-'+width+'.png'})
  await page.evaluate(()=>{window.rejectSend=true})
  await click('#sendBot')
  await page.waitForSelector('#sendResult')
  assert.ok((await page.inputValue('#sendBody')).startsWith('Check'))
  await page.evaluate(()=>{window.rejectSend=false})
  await click('#sendBot')
  await page.waitForSelector('#sendResult.ok')
  assert.equal(await page.inputValue('#sendBody'),'')
  await click('#messageBot')
  await page.fill('#sendBody','项目进展如何？')
  await click('#sendBot')
  await page.waitForSelector('#sendResult.ok')
  assert.deepEqual(await page.evaluate(()=>window.sends.map(m=>[m.kind,m.id,m.subject])),[
    ['dispatch','10','Review mobile navigation'],['message','10','']])
  await page.fill('#sendBody','draft for 10 only')
  await click('#cancelSend')
  await page.evaluate(()=>{window.noRecords=true})
  await click('#collabToggle')
  await page.waitForSelector('#collabStatus')
  await page.evaluate(()=>{window.noRecords=false})
  await click('#collabRefresh')
  await page.waitForSelector('[data-record="a"]')
  await count('#collabList .collabRow',3)
  assert.deepEqual(await page.locator('.collabRow').evaluateAll(es=>es.map(el=>el.dataset.record)),['c','b','a'])
  if(width===1440 || width===320)await page.screenshot({path:'artifacts/records-'+width+'.png'})
  await page.locator('#collabToggle').press('Escape')
  assert.ok(await page.locator('#collabPanel').isHidden())
  assert.ok(await page.locator('#detail').isVisible())
  await page.keyboard.press('Escape')
  await page.waitForSelector('#map [data-bot="10"]:focus')
  await count('#detail:modal',0)
  const feedTop=()=>page.locator('#feed').evaluate(el=>el.getBoundingClientRect().top+window.scrollY)
  const expandedTop=await feedTop()
  await click('#chartToggle')
  await page.waitForSelector('#workspace.folded')
  await page.evaluate(()=>window.pulse.refresh())
  assert.ok(await page.locator('#detail').isHidden())
  assert.ok(await page.locator('#viewport').isHidden())
  assert.ok(expandedTop-await feedTop()>300)
  if(width===1440){await language('fr');await page.screenshot({path:'artifacts/collapsed.png'});await language('en')}
  await click('#chartToggle')
  await page.locator('#map [data-bot="10"]').press('Enter')
  await page.waitForSelector('#detail:modal')
  await click('#messageBot')
  assert.equal(await page.inputValue('#sendBody'),'draft for 10 only')
  await click('#cancelSend')
  await click('#historyToggle')
  await page.waitForSelector('[data-history-retry]')
  await page.evaluate(()=>{window.noHistory=false})
  await click('[data-history-retry]')
  await page.waitForSelector('[data-history-id="archive"]')
  await click('[data-history-id="archive"] [data-chat]')
  assert.equal(await page.evaluate(()=>window.chatTarget.chatId),'archive')
  await select('#preset','astra')
  assert.ok(await page.locator('#confirmation').isVisible())
  if(width===1440)await page.screenshot({path:'artifacts/selected.png'})
  await click('#cancelBind')
  assert.ok(!await page.evaluate(()=>window.bound))
  await select('#preset','astra')
  await click('#confirmBind')
  await page.waitForFunction(()=>window.bound?.preset==='astra')
  assert.deepEqual(await page.evaluate(()=>window.bound),{id:'10',preset:'astra',expectedModel:'gemini-pro-orchestrator'})
  await verifyTree()
  await click('#closeDetail')
  await click('#fit')
  await page.locator('#map [data-bot="21"]').press('Enter')
  await page.waitForSelector('#readOnly')
  await click('#messageBot')
  assert.equal(await page.inputValue('#sendBody'),'')
  await click('#cancelSend')
  assert.ok(!await page.locator('#preset').isVisible())
  await page.keyboard.press('Escape')
  await page.waitForSelector('#detail',{state:'hidden'})
  await click('#stats [data-state=working]')
  await count('#list article',3)
  await click('#reset')
  await page.fill('#search','Cloudleaf')
  await count('#list article',1)
  await page.fill('#search','')
  await click('#list [data-expand=s0]')
  await click('#list [data-focus=s0]')
  assert.equal(await page.evaluate(()=>window.focused),'s0')
  await click('#list [data-pin=s0]')
  await click('[data-view=pinned]')
  await count('#list article',1)
  await click('#chartToggle')
  await page.waitForSelector('#workspace.folded')
  await click('[data-view=members]')
  await count('#list details',20)
  await click('#list [data-member="10"] summary')
  await click('#list [data-key="details-10"]')
  await page.waitForSelector('#detail:modal')
  await click('#botChats')
  await page.waitForSelector('#detail',{state:'hidden'})
  await page.waitForSelector('#clearBot')
  assert.match(await page.locator('#selection span').textContent(),/10 Cloudleaf/)
  await count('#list article',1)
  await count('#workspace.folded',1)
  await click('#chartToggle')
  await click('#directory')
  const dots=page.locator('#list summary .state.workingBot')
  assert.equal(await dots.count(),3)
  assert.equal(await dots.first().evaluate(el=>getComputedStyle(el,'::before').animationName),width===320?'none':'botPulse')
  await click('[data-view=tasks]')
  await page.evaluate(()=>{
    const make=(kind,id)=>({kind,id,botId:'12',state:'working',title:'#123 · '+kind,updatedAt:Date.now()})
    board.tasks.push(make('item','i1'),make('worker','w1'),make('worker','w2'))
    return window.pulse.refresh()
  })
  await click('[data-view=workers]')
  await count('#list article',2)
  await click('[data-view=items]')
  await count('#list article',1)
  await click('[data-view=tasks]')
  await page.evaluate(()=>{window.offline=true})
  await click('#refresh')
  await page.waitForSelector('#warning')
  await verifyBotMotion(page,[])
  await verifyBlockedMotion(page,{online:false})
  await page.evaluate(()=>{window.offline=false;window.board.tasks[0].title='<img src=x onerror=alert(1)>'})
  await click('#retry')
  await page.waitForSelector('#warning',{state:'hidden'})
  await verifyBotMotion(page,['10','12','21','31'])
  await count('article img,#map img',0)
  await page.evaluate(()=>{
    window.board.bots.push({id:'new',name:'New member',team:'other',model:'',agent:'',presets:[]})
    board.organization.members.new={team:'other'}
    return window.pulse.refresh()
  })
  await verifyTree()
  await count('#map .node',21)
  await page.evaluate(()=>{
    board.organization.teams=[{id:'alpha',name:'North'},{id:'bravo',name:'Lab',parent:'alpha',depth:1}]
    for(const [id,m] of Object.entries(board.organization.members))m.team=id==='10'?'bravo':'alpha'
    return window.pulse.refresh()
  })
  await select('#team','bravo')
  await count('#map .node:not(.dim)',1)
  await select('#team','')
  await verifyTree()
  await page.evaluate(()=>{window.board.tasks=[];window.board.bots=[];return window.pulse.refresh()})
  await count('.orgOwner,.orgTeam,#map .node,#lines .route:not(.eventLine)',0)
  await page.waitForSelector('#graphEmpty')
  assert.deepEqual(errors,[])
  console.log('OK',width,'themes, command center, chat, items, workers, composer, records, owner, collapse, graph, localization, filters, events, history, switch, focus, pin, teams, recovery, escaping')
  await page.close()
 }
 if(!record) for(const width of [1440,400,320]){
  const page=await browser.newPage({locale:width===1440?'en-US':'zh-CN',viewport:{width,height:900},
    reducedMotion:width===320?'reduce':'no-preference'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('Network request')})
  let prefs={}, rejectNext=false, draft=null, starts=0, applied, readsAfterSave=[]
  const useDemo=width===1440
  let reportingRoles=useDemo?demo.roles:[], units=[]
  const board={...fixture,events:[]}
  await page.exposeFunction('organizationHost',(name,input)=>{
    const roster=bots.map(bot=>({...bot,team:prefs.moves?.[bot.id]??bot.team}))
    const state={bots:roster,teams,prefs,roles:reportingRoles,units,tree:reportingTree(roster,reportingRoles,prefs.reporting,units)}
    if(name==='board.read'){
      if(applied?.includes('dept1'))readsAfterSave.push(input)
      return {...board,organization:organizationModel(state),organizationDraft:draft}
    }
    if(name==='board.organizationDraft') {
      if(input.op==='start') {
        const automatic=input.mode==='organization'
        if(automatic)assert.equal(Object.hasOwn(input,'botId'),false)
        else assert.equal(input.botId,'02')
        starts++
        draft={id:'draft'+starts,state:'pending',botId:input.botId ?? '02',automatic,mode:input.mode,description:input.description,
          profileEdit:input.mode==='organization'}
      } else if(input.op==='discard') {
        assert.equal(input.draftId,draft.id)
        draft=null
      } else if(input.op==='refresh' && draft.mode==='organization' && draft.description.includes('Mobile')) {
        draft={...draft,state:'ready',rows:[
          {kind:'department',id:'dept1',name:'Mobile <Lab>',created:true,fromParent:null,toParent:'Engineering',reason:'A new team'},
          {id:'10',team:'new',teamLabel:'Mobile <Lab>',parent:'02',title:'Lead',reason:'Mobile project'},
          {id:'unit:lab',kind:'unit',type:'group',created:true,name:'QA <Studio>',toParent:'02',members:['10'],before:[],after:['10 Mobile'],reason:'Organize work'},
          {id:'unit:feed',kind:'unit',type:'source',created:true,name:'Feed',toParent:'QA <Studio>',reason:'Reference'}
        ],preview:[
          {kind:'owner',name:'',depth:0},
          {kind:'bot',name:'02 Portfolio Desk',depth:1},
          {kind:'group',name:'QA <Studio>',depth:2,changed:true},
          {kind:'source',name:'Feed',depth:3,changed:true},
          {kind:'bot',name:'10 Cloudleaf Mobile · Engineering / Mobile <Lab>',depth:3,changed:true},
          {kind:'unassigned',name:'',depth:0}
        ]}
      } else if(input.op==='refresh' && draft.mode==='organization') {
        draft={...draft,state:'ready',rows:[{id:'10',parent:'02',reason:'Delivery planning'}],preview:[
          {kind:'owner',name:'',depth:0},{kind:'bot',name:'02 Portfolio Desk',depth:1},
          {kind:'bot',name:'10 Cloudleaf Mobile',depth:2,changed:true}
        ]}
      } else if(input.op==='refresh') draft={...draft,state:'ready',rows:[
        {id:'41',parent:'02',signals:4,reason:'Reporting correspondence'},
        {id:'40',parent:'02',signals:0,reason:'Coordination role'}
      ]}
      else if(input.op==='apply') {
        assert.equal(input.draftId,draft.id)
        applied=input.ids
        draft=null
      } else throw Error('Unexpected draft operation')
      return draft
    }
    if(name==='board.settings') {prefs={...prefs,...input};return true}
    if(name==='board.organization') {
      if(rejectNext) {rejectNext=false;throw Error('Write failed')}
      prefs=editOrganization(input,state)
      return true
    }
    if(name==='board.events') return {events:board.events,eventsAvailable:true}
    throw Error('Unexpected request '+name)
  })
  await page.addInitScript(()=>{
    window.orca={document:{get:async()=>({})},plugin:{on(){},request:(name,input)=>window.organizationHost(name,input)}}
  })
  await page.goto(pathToFileURL(resolve(width===1440?'panel/board.html':'panel/index.html')).href)
  const click=selector=>page.locator(selector).click()
  const edge=(from,to)=>page.locator(`#lines .route:not(.eventLine)[data-from="${from}"][data-to="${to}"]`)
  const waitEdge=(from,to)=>edge(from,to).waitFor({state:'attached'})
  const bot=id=>page.locator(`#map [data-bot="${id}"]`)
  const select=(selector,value)=>page.locator(selector).selectOption(value)
  await bot('10').waitFor()
  assert.ok(await page.locator('#organizationSetup').isHidden())
  assert.equal(await page.locator('[data-chart-view],#draftMode').count(),0)
  await verifyBotMotion(page)
  if(useDemo){
    await waitEdge('owner','00')
    await waitEdge('owner','02')
    await waitEdge('02','10')
    await waitEdge('00','01')
    await waitEdge('unassigned','41')
    assert.match(await bot('00').getAttribute('aria-label'),/brief the owner/)
    assert.match(await bot('02').getAttribute('aria-label'),/dependencies and capacity/)
    await page.screenshot({path:'artifacts/reporting.png'})
    const chartPosition=()=>page.locator('#world').evaluate(el=>el.style.transform)
    const original=await chartPosition()
    await bot('10').click()
    await page.locator('#detail:modal #detailName').waitFor()
    assert.equal(await chartPosition(),original)
    await page.mouse.click(2,2)
    await page.waitForSelector('#detail',{state:'hidden'})
    assert.ok(await bot('10').evaluate(el=>el===document.activeElement))
    assert.equal(await chartPosition(),original)
    const flow=[['02','10','dispatch'],['10','21','collaboration'],['21','31','message']]
    board.events=flow.map(([from,to,type],i)=>({id:'r'+i,from,to,type,at:Date.now()}))
    await page.evaluate(()=>window.pulse.refresh())
    const spark=page.locator('#effects .event .spark').first()
    await spark.waitFor({state:'attached'})
    const position=()=>spark.evaluate(el=>getComputedStyle(el).offsetDistance)
    const start=await position()
    await page.waitForFunction(start=>getComputedStyle(document.querySelector('#effects .event .spark')).offsetDistance!==start,start)
    assert.equal(await page.locator('#flows .collaborationFlow').count(),1)
    board.events=[]
    await page.evaluate(()=>window.pulse.refresh())
  }else await waitEdge('unassigned','10')

  await click('#editReporting')
  if(useDemo){
    await select('#reportMember','10')
    await select('#reportParent','00')
    await page.screenshot({path:'artifacts/reporting-edit.png'})
  }
  await click('#initializeReporting')
  await waitEdge('owner',useDemo?'41':'10')
  if(useDemo) await waitEdge('02','10')
  await select('#reportMember','10')
  assert.ok(!await page.locator('#reportParent option[value="10"]').count() ||
    await page.locator('#reportParent option[value="10"]').isDisabled())
  if(useDemo){
    assert.ok(!await page.locator('#reportParent option[value="20"]').count() ||
      await page.locator('#reportParent option[value="20"]').isDisabled())
    await select('#reportParent','00')
    rejectNext=true
    await click('#applyReporting')
    await waitEdge('02','10')
    await page.locator('#reportStatus.error').waitFor()
    await bot('10').dragTo(bot('00'))
  }else{
    await select('#reportParent','00')
    await click('#applyReporting')
  }
  await waitEdge('00','10')
  await page.reload()
  await waitEdge('00','10')
  await click('#editReporting')
  await select('#reportMember','10')
  await select('#reportTeam','platform')
  await select('#reportParent','02')
  await click('#applyReporting')
  await waitEdge('02','10')
  assert.equal(prefs.moves['10'],'platform')
  await select('#reportTeam','')
  await select('#reportParent','unassigned')
  await click('#applyReporting')
  await waitEdge('unassigned','10')
  assert.equal(prefs.moves['10'],undefined)
  if(width!==400){
    await click('#organizationSetup')
    await select('#draftBot','02')
    await click('#draftStart')
    await click('#draftRefresh')
    await page.locator('#draftRows input').first().waitFor()
    assert.equal(applied,undefined)
    assert.ok(await page.locator('#draftApply').isDisabled())
    await page.locator('#draftRows input[value="41"]').check()
    await click('#draftApply')
    await page.locator('#draftStart').waitFor()
    assert.deepEqual(applied,['41'])
    assert.equal(starts,1)
    await page.locator('#draftClose').press('Escape')
    assert.ok(await page.locator('#draftDialog').isHidden())
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.deepEqual(errors,[])
  const beforeAutomatic=starts
  await click('#organizationSetup')
  assert.equal(await page.inputValue('#draftBot'),'')
  assert.equal(starts,beforeAutomatic)
  if(width===400) {
    await select('#draftBot','02')
    board.bots=publicBots.map(bot=>bot.id==='02'?{...bot,paused:true}:bot)
    await page.evaluate(()=>pulse.refresh())
    assert.equal(await page.inputValue('#draftBot'),'02')
    assert.ok(await page.locator('#draftStart').isDisabled())
    assert.equal(starts,beforeAutomatic)
    await select('#draftBot','')
    assert.ok(await page.locator('#draftStart').isEnabled())
    board.bots=publicBots
    await page.evaluate(()=>pulse.refresh())
  }
  await page.fill('#draftDescription','   ')
  assert.ok(await page.locator('#draftStart').isEnabled())
  await page.fill('#draftDescription','  10 reports to 02.  ')
  await page.locator('#draftDialog').screenshot({path:'artifacts/text-input-'+width+'.png'})
  await click('#draftStart')
  await click('#draftRefresh')
  await page.locator('#draftTree').waitFor()
  assert.equal(draft.description,'10 reports to 02.')
  assert.equal(draft.mode,'organization')
  assert.equal(draft.automatic,true)
  assert.ok(await page.locator('#draftApply').isDisabled())
  await click('#draftRevise')
  await page.locator('#draftDescription').waitFor()
  assert.equal(await page.inputValue('#draftDescription'),'10 reports to 02.')
  assert.equal(await page.inputValue('#draftBot'),'')
  assert.equal(draft,null)
  await page.fill('#draftDescription','Create Mobile <Lab> under Engineering, move 10 there and have 10 report to 02.')
  await click('#draftStart')
  await click('#draftRefresh')
  await page.locator('#draftTree li.changed').first().waitFor()
  assert.equal(await page.locator('#draftTree li.changed').count(),3)
  assert.equal(await page.locator('#draftTree lab').count(),0)
  assert.ok(await page.locator('#draftApply').isDisabled())
  await page.locator('#draftDialog').screenshot({path:'artifacts/text-preview-'+width+'.png'})
  await click('#draftSeeChanges')
  assert.equal(await page.locator('#draftRows input').count(),0)
  assert.match(await page.locator('#draftRows').textContent(),/Mobile <Lab>/)
  assert.match(await page.locator('#draftRows').textContent(),/QA <Studio>/)
  assert.equal(await page.locator('#draftRows studio').count(),0)
  assert.ok(await page.locator('#draftDialog').evaluate(el=>el.scrollWidth<=el.clientWidth))
  assert.equal(await page.locator('#draftApply').textContent(),words[width===1440?'en':'zh-CN'].save)
  await page.locator('#draftAll').check()
  await click('#draftApply')
  await page.locator('#draftDialog').waitFor({state:'hidden'})
  assert.deepEqual(applied,['dept1','10','unit:lab','unit:feed'])
  assert.ok(readsAfterSave.some(read=>read.reuseRoster===false))
  // Synthetic reporting groups never add people, change managers or receive events.
  const profile=readFiles('examples/demo')
  const parents={'00':null,'01':'00','02':'00','03':'00','04':'03','05':'00'}
  for(const role of profile.organization.roles) {
    role.reportsTo=Object.hasOwn(parents,role.id)?parents[role.id]:'02'
    if(role.id==='02')role.title='02 Delivery Office'
  }
  profile.organization.units=[
    {id:'inputs',parent:'01',kind:'source',name:'Mail / Market feed / <Archive>'},
    {id:'studio',parent:'02',name:'Studio'},
    {id:'projects',parent:'studio',name:'Projects',members:['10','11','12','13','14','15']},
    {id:'creative',parent:'studio',name:'Creative',members:['20','21','22','23']},
    {id:'shared',parent:'studio',name:'Shared services',members:['30','31','40','41']}
  ]
  const grouped=validate(profile)
  reportingRoles=grouped.roles
  units=grouped.units
  prefs.reporting={}
  await page.evaluate(()=>window.pulse.refresh())
  if(await page.locator('#reportEditor').isVisible())await click('#editReporting')
  await waitEdge('01','unit:inputs')
  await waitEdge('02','unit:studio')
  await waitEdge('unit:studio','unit:shared')
  await waitEdge('department:unit:shared:product','31')
  assert.equal(await page.locator('#map .node').count(),bots.length)
  assert.equal(await page.locator('#map .reportUnit').count(),7)
  assert.equal(await page.locator('[data-unit="unit:studio"] .orgCount').textContent(),'14')
  assert.equal(await page.locator('.reportUnit.source').textContent(),'Mail / Market feed / <Archive>')
  assert.equal(await page.locator('.reportUnit.source archive').count(),0)
  assert.equal(await page.locator('.reportUnit.source').evaluate(el=>getComputedStyle(el).opacity),'1')
  assert.match(await bot('02').textContent(),/Delivery Office/)
  assert.match(await bot('02').getAttribute('aria-label'),/Portfolio Desk/)
  assert.ok(await page.evaluate(()=>{
    const boxes=[...document.querySelectorAll('#map>*')].map(el=>el.getBoundingClientRect())
    return !boxes.some((a,i)=>boxes.slice(i+1).some(b=>a.x<b.right && b.x<a.right && a.y<b.bottom && b.y<a.bottom))
  }))
  await page.locator('#viewport').screenshot({path:'artifacts/units-'+width+'.png'})
  if(useDemo){
    board.events=[{id:'across',from:'14',to:'31',type:'collaboration',at:Date.now()}]
    await page.evaluate(()=>window.pulse.refresh())
    await page.locator('#flows .collaborationFlow[data-from="14"][data-to="31"] .flowHead').first().waitFor({state:'attached'})
    await click('#editReporting')
    assert.equal(await page.locator('#reportParent option').count(),bots.length+2)
    assert.ok(await page.locator('#initializeReporting').isHidden())
    await bot('31').dragTo(bot('14'))
    await waitEdge('14','31')
    assert.equal(await edge('department:unit:shared:product','31').count(),0)
    assert.equal(await page.locator('[data-unit="unit:shared"] .orgCount').textContent(),'3')
    assert.equal(await page.locator('[data-unit="unit:projects"] .orgCount').textContent(),'7')
    assert.equal(await page.locator('[data-unit="unit:studio"] .orgCount').textContent(),'14')
    await select('#reportMember','31')
    await select('#reportParent','02')
    await click('#applyReporting')
    await waitEdge('department:unit:shared:product','31')
  }
  await waitEdge('unit:shared','department:unit:shared:platform')
  await waitEdge('department:unit:shared:platform','40')
  assert.deepEqual(errors,[])
  console.log('OK',width,'single chart, combined member edits, Agent setup, persistence, mixed groups')
  await page.close()
 }
}finally{ await browser.close() }
