import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {mkdir,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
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
    const pairs=['bg','tile','field','card'].flatMap(bg=>['text','sub','mint','working','waiting','blocked','done','idle','paused'].map(fg=>[fg,bg]))
    pairs.push(['text','field'],['mint','tile'],['on-accent','mint'],['sub','canvas'])
    for(let i=1;i<=6;i++)pairs.push(['team-'+i,'tile'])
    const collabs=['collab-queued','collab-active','collab-delegated','collab-waiting','collab-needs-you','collab-replied','collab-completed','collab-unanswered']
    for(const bg of ['bg','tile','canvas','field'])for(const fg of collabs)pairs.push([fg,bg])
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

async function openFixture(browser,surface,options,board=fixture,dir='panel'){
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
  await page.goto(pathToFileURL(resolve(dir,surface+'.html')).href)
  await page.waitForSelector('#map .node')
  return {page,errors}
}

async function verifyRuntime(browser,surface){
  const now=Date.now(),reset=new Date(now+3600000).toISOString()
  const pool=(id,remainingPct,band,active,cap)=>({id,remainingPct,band,active,cap,
    status:id==='P'?'disabled':'ok',enabled:id!=='P',resetsAt:id==='G'?reset:null})
  const quotas={updatedAt:now,activeTotal:7,globalCap:30,reclaimableCount:1,
    reclaimableWorkers:[{dispatchId:'d1',agent:'codex',workspace:'Interface'}],
    creditFlags:{useAiCredits:false,useG1Credits:true},
    pools:{G:pool('G',72.9,'ok',3,18),O:pool('O',39.9,'low',2,4),T:pool('T',0.1,'critical',1,1),P:pool('P',null,'disabled',0,0)}}
  const hosts=[{hostId:'local',kind:'local',name:'Song-JP',status:'online',lastSeenAt:now,
    memory:{freeMb:1280,totalMb:16384,lowMemory:true},locks:[{resource:'build',state:'held'}]},
    {hostId:'peer',kind:'paired',name:'sjk-MagicX',status:'offline',lastSeenAt:now-60000}]
  const links=[
    {kind:'file',ref:'src/example.js'},
    {kind:'dispatch',ref:'d2'},{kind:'dispatch',ref:'d3'},
    {kind:'automation',ref:'daily <review>'},
    {kind:'url',label:'Project overview',url:'http://example.test/overview'},
    ...['success','pending','failure','cancelled','neutral',null].map((checkState,i)=>({
      kind:'pr',label:'example/ui#'+(20+i),url:'https://example.test/pull/'+(20+i),checkState})),
    ...['file','url','dispatch'].map(kind=>({kind,label:'PRIVATE_MARKER',ref:'PRIVATE_MARKER',redacted:true,url:null})),
    ...['javascript:','data:','blob:','file:','orca://pair','https://name:pass@host/','//example.test/'].map(url=>({
      kind:'url',url:url+'PRIVATE_MARKER',label:'PRIVATE_MARKER'}))
  ]
  const job={...tasks[0],kind:'worker',id:'dispatch:d1',dispatchId:'d1',taskId:'task-1',session:'PRIVATE_SESSION',
    state:'done',outcome:'failed',liveness:'exited',terminalState:'reclaimable',canFocus:false,links,
    worktreeMeta:{repo:'example/interface',branch:'feature/'+('wide-'.repeat(16)),isMainWorktree:true,liveTerminalCount:3}}
  const active={...job,id:'dispatch:d2',dispatchId:'d2',taskId:null,state:'working',outcome:'in_progress',
    liveness:'live',terminalState:'active',canFocus:true,links:[],worktreeMeta:null}
  const item={...tasks[1],kind:'item',status:'in_progress',links,botId:null}
  const board={...fixture,language:'en',hosts,quotas,worktrees:[{hostId:'local'}],tasks:[active,item,job]}
  const {page,errors}=await openFixture(browser,surface,{viewport:{width:1440,height:900},locale:'en',hasTouch:surface==='board'},board)
  const el=s=>page.locator(s),text=s=>el(s).innerText()
  const card='#list [data-task="dispatch:d1"]',live='#list [data-task="dispatch:d2"]'
  const trigger=card+' [data-rt-task]',modal='#rtTaskDetails'
  const photo=name=>page.screenshot({path:'artifacts/runtime-'+surface+'-'+name+'.png'})
  const noLeaks=async()=>assert.doesNotMatch(await page.content(),/PRIVATE_MARKER|PRIVATE_SESSION/)
  try{
    page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('Network request')})
    await page.evaluate(()=>{
      window.copied=[]
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{
        if(window.deny)throw Error('denied')
        copied.push(s)
      }}})
      const request=orca.plugin.request
      orca.plugin.request=async(name,p)=>{
        if(name==='board.focus'){window.focused=p.id;return true}
        return request(name,p)
      }
    })
    assert.equal(await el('#feedHeading + #rtStrip + #rtDetails + nav').count(),1)
    assert.match(await text('#rtPeer'),/sjk-MagicX × Offline · last seen/)
    assert.ok(await el('#warning').isHidden())
    assert.match(await text('#rtLocal'),/Song-JP ● Online · 1.3\/16.0 GiB free △ Low RAM · ● 1 lock/)
    assert.match(await text('#rtTotals'),/Active 7\/30.*1 reclaimable.*Credits on/s)
    assert.equal(await el('#rtPools s').textContent(),'P')
    assert.equal(await el('#rtPools [aria-label="P disabled"]').innerText(),'⊘ P: OFF')
    assert.match(await text(live),/Live.*In progress.*Active/s)
    assert.equal(await el(live+' .rtTree').count(),0)
    assert.match(await text(card),/Exited.*Failed.*Reclaimable.*3 term.*Main/s)
    assert.doesNotMatch(await text(card),/Done|Completed/)
    await el('#rtToggle').click()
    assert.equal(await el('#rtToggle').getAttribute('aria-expanded'),'true')
    assert.match(await text('#rtDetails'),/Resets .*Reset unknown.*useAiCredits.*No.*useG1Credits.*Yes.*d1.*1280\/16384 MiB.*build ● Held/s)
    await page.keyboard.press('Escape')
    assert.ok(await el('#rtDetails').isHidden())
    assert.equal(await el('#rtToggle:focus').count(),1)
    await el('[data-view=members]').click()
    assert.ok(await el('#rtStrip').isVisible())
    await el('[data-view=workers]').click()
    assert.match(await text('#rtTotals'),/Active 7\/30/)
    await el(card+' .task').click()
    await el(trigger).click()
    assert.ok(await el('#detail').isVisible())
    assert.equal(await el('#activeTasks [data-task="dispatch:d1"]').count(),0)
    assert.match(await text(modal),/Item Links.*Passed.*Pending.*Failed.*Failed.*Unknown.*Unknown.*\[redacted\].*\[sensitive file\].*task-1.*d1.*Terminal can be reclaimed in Orca/s)
    assert.equal(await el(modal+' a[target=_blank][rel="noopener noreferrer"]').count(),7)
    assert.equal(await el(modal+' [data-rt-copy]').count(),3)
    assert.equal(await el('#rtModalHosts').innerHTML(),await el('#rtDetails').innerHTML())
    await noLeaks()
    await photo('detail')
    await el(modal+' [data-focus]').click()
    assert.equal(await page.evaluate(()=>window.focused),'dispatch:d2')
    await el(modal+' [data-rt-copy]').first().click()
    assert.deepEqual(await page.evaluate(()=>copied),['d3'])
    await page.evaluate(()=>window.deny=true)
    await el(modal+' [data-rt-copy]').nth(1).click()
    assert.match(await text(modal),/Copy unavailable · select text/)
    assert.equal(await el(modal+' .rtValue').nth(2).innerText(),'src/example.js')
    await page.evaluate(async()=>{
      board.tasks.reverse()
      board.tasks[0].taskId='updated-1'
      await pulse.refresh()
    })
    assert.equal(await el('#rtTask').inputValue(),'dispatch:d1')
    assert.match(await text(modal),/updated-1/)
    await el('#rtTask').selectOption('dispatch:d2')
    assert.match(await text(modal),/No links/)
    await page.evaluate(async()=>{
      board.tasks.find(j=>j.dispatchId==='d2').links=null
      await pulse.refresh()
    })
    assert.match(await text(modal),/Unavailable/)
    await el('#rtTask').selectOption('dispatch:d1')
    await page.setViewportSize({width:320,height:900})
    await photo('detail-320')
    assert.ok(await el('#detail').evaluate(n=>n.scrollWidth<=n.clientWidth))
    for(const language of Object.keys(languages)){
      await page.evaluate(async language=>{board.language=language;await pulse.refresh()},language)
      assert.equal(await el('#rtToggle').textContent(),words[language].rtDetails)
      const valid=await page.evaluate(()=>{
        const target=matchMedia('(pointer: coarse)').matches?44:32
        return document.documentElement.scrollWidth<=innerWidth &&
          [...document.querySelectorAll('#detail,.rt,.rtTree')].every(n=>n.scrollWidth<=n.clientWidth) &&
          [...document.querySelectorAll('.rt .rtControl,.rt a[href],.rt select')].filter(n=>n.offsetHeight)
            .every(n=>n.offsetHeight>=target && n.offsetWidth>=target)
      })
      assert.ok(valid,surface+' '+language+' runtime layout')
    }
    await page.evaluate(async()=>{board.language='en';await pulse.refresh()})
    await page.keyboard.press('Escape')
    assert.equal(await el(trigger+':focus').count(),1)
    await page.setViewportSize({width:160,height:370})
    await el(trigger).click()
    const reflow=await page.evaluate(()=>{
      const dialog=document.querySelector('#detail')
      return {
        page:document.documentElement.scrollWidth-innerWidth,
        dialog:dialog.scrollWidth-dialog.clientWidth,
        clearance:Math.round(document.querySelector('#rtTaskDetails .detailSection').getBoundingClientRect().top-
          dialog.querySelector('.detailTop').getBoundingClientRect().bottom)
      }
    })
    assert.deepEqual(reflow,{page:0,dialog:0,clearance:8})
    await page.keyboard.press('Escape')
    await page.setViewportSize({width:320,height:900})
    await el('[data-view=items]').click()
    await el('#list .task').click()
    await el('#list [data-rt-task]').click()
    assert.equal(await el('.rtInline a').count(),7)
    await noLeaks()
    await el('[data-view=workers]').click()
    await el('#rtToggle').click()
    for(const width of [1440,900,600,320]){
      await page.setViewportSize({width,height:900})
      for(const forced of [false,true]){
        await page.emulateMedia({forcedColors:forced?'active':'none',reducedMotion:forced?'reduce':'no-preference'})
        for(const theme of themes){
          const overflow=await page.evaluate(async theme=>{
            board.theme=theme
            await pulse.refresh()
            await new Promise(requestAnimationFrame)
            if(document.documentElement.dataset.theme!==theme)throw Error('theme')
            return Math.max(document.documentElement.scrollWidth-innerWidth,...Array.from(
              document.querySelectorAll('#feedHeading,#rtStrip,#rtDetails,.rtWorker,#list article'),
              n=>n.scrollWidth-n.clientWidth))
          },theme)
          assert.ok(overflow<=0,[surface,width,theme,forced,overflow].join(' '))
          if(width===1440 && !forced)await checkReadingContrast(page,theme)
          if(theme==='classic' && (!forced || width===320)){
            await el('#feed').evaluate(n=>n.scrollIntoView({block:'start'}))
            await photo(width+(forced?'-forced':''))
          }
        }
      }
    }
    await page.emulateMedia({forcedColors:'none',reducedMotion:'reduce'})
    for(const [pct,band,expected] of [[0,'empty','■ G 0% 3/18 Empty'],[.1,'critical','◆ G <1% 3/18 Critical'],
      [14.9,'critical','◆ G 14.9% 3/18 Critical'],[15,'low','△ G 15% 3/18 Low'],[39.9,'low','△ G 39.9% 3/18 Low'],
      [40,'ok','● G 40% 3/18 OK'],[null,'unknown','? G — 3/18 Unknown'],[39.99,'ok','? G — 3/18 Unknown']]){
      await page.evaluate(async ([remainingPct,band])=>{
        Object.assign(board.quotas.pools.G,{remainingPct,band})
        await pulse.refresh()
      },[pct,band])
      assert.equal(await el('#rtPools .rtPill').first().textContent(),expected)
    }
    await page.evaluate(async()=>{
      board.hosts[0].locks=[]
      board.hosts[0].memory.freeMb=900
      board.hosts[1].status='degraded'
      board.quotas.creditFlags.useG1Credits=false
      board.quotas.reclaimableCount=0
      Object.assign(board.tasks.find(j=>j.dispatchId==='d2'),{outcome:'succeeded',liveness:'unverifiable',terminalState:'released'})
      await pulse.refresh()
    })
    assert.match(await text('#rtLocal'),/900\/16384 MiB.*○ 0 locks/)
    assert.match(await text('#rtPeer'),/△ Degraded/)
    assert.match(await text('#rtTotals'),/0 reclaimable.*Credits off/s)
    assert.match(await text(live),/Unverifiable.*Succeeded/s)
    assert.doesNotMatch(await text(live),/Released/)
    await page.evaluate(async()=>{
      board.hosts[0].locks=[{state:'unknown'}]
      board.hosts[1].status='unknown'
      board.quotas.creditFlags.useAiCredits=null
      board.tasks.find(j=>j.dispatchId==='d2').outcome='stopped'
      await pulse.refresh()
    })
    assert.match(await text('#rtLocal'),/\? — locks/)
    assert.match(await text('#rtPeer'),/sjk-MagicX \? Unknown/)
    assert.ok(await el('#warning').isHidden())
    assert.match(await text('#rtTotals'),/Credits unknown/)
    assert.match(await text(live),/Stopped/)
    await page.evaluate(async()=>{
      Object.assign(board.tasks.find(j=>j.dispatchId==='d2'),{liveness:'live',outcome:'in_progress',terminalState:'active'})
      await pulse.refresh()
      board.error='offline'
      await pulse.refresh()
    })
    assert.match(await text('#rtStrip'),/Last known/)
    assert.doesNotMatch(await text('#rtStrip'),/● Online/)
    assert.doesNotMatch(await text(live),/Working|Live|In progress|Active/)
    await page.evaluate(async()=>{board.error=null;board.quotas=null;board.hosts=null;await pulse.refresh()})
    assert.match(await text('#rtTotals'),/Active —\/—/)
    assert.deepEqual(errors,[])
    console.log('OK runtime',surface,'quotas, hosts, worker diagnostics, safe links, focus, 8 themes × 4 widths × normal/forced reduced')
  }finally{await page.close()}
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
        const nodes=[...document.querySelectorAll('.search,#graphBar button,#graphBar select,#feedHeading :is(button,select,.switch),#team')]
          .filter(el=>el.offsetWidth>0)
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
  assert.deepEqual(await page.locator('.taskActions input,.taskActions button').evaluateAll(els=>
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
    board.trackingAvailable=true
    const now=Date.now()
    board.activeCollaborations=[
      {id:'long-live',type:'collaboration',kind:'handoff',state:'delegated',direction:'outbound',
        from:'owner',to:'10',fromKind:'owner',toKind:'bot',startedAt:now-3600000,updatedAt:now-60000,
        lastRepliedAt:now-500,itemNumber:828,workerCount:1,confidence:'chat_inferred',
        subject:'Live delegated owner handoff',chatSessionId:'s1',hasSubtaskEscalation:true},
      {id:'long-live:reply:'+(now-500),requestId:'long-live',type:'collaboration',kind:'handoff',
        state:'replied',direction:'return',from:'10',to:'owner',fromKind:'bot',toKind:'owner',
        source:'reply_pulse',
        startedAt:now-3600000,updatedAt:now-500,resolvedAt:now-500,expiresAt:now+9500,
        itemNumber:828,workerCount:0,subject:'Live delegated owner handoff',chatSessionId:'s1'}
    ]
    return pulse.refresh()
  })
  const flow=page.locator('#flows .collaborationFlow')
  await page.waitForFunction(()=>document.querySelectorAll('#flows .collaborationFlow').length===2)
  const delegated=page.locator('#flows .collaborationFlow[data-from="owner"][data-to="10"][data-state="delegated"]')
  await delegated.waitFor({state:'attached'})
  assert.ok((await page.locator('#flows .flowBadge[data-from="owner"][data-to="10"]').textContent()).includes('W1'))
  assert.ok(await delegated.locator('.flowHead').evaluate(node=>
    node.getAnimations().some(animation=>animation.effect.getTiming().iterations===Infinity)))
  assert.ok(await delegated.locator('.flowLine').evaluate(node=>parseFloat(getComputedStyle(node).strokeWidth)>=3))

  // #flowStatus emits 0 duplicate mutations across 3 consecutive unchanged polls.
  await page.waitForTimeout(2700)
  await page.evaluate(()=>{
    window.statusMutations=0
    window.statusObs=new MutationObserver(()=>{window.statusMutations++})
    window.statusObs.observe(document.querySelector('#flowStatus'),{childList:true,characterData:true,subtree:true})
  })
  for(let i=0;i<3;i++){await page.evaluate(()=>pulse.refresh());await page.waitForTimeout(250)}
  assert.equal(await page.evaluate(()=>{window.statusObs.disconnect();return window.statusMutations}),0,'#flowStatus must not spam unchanged polls')

  // #flowsToggle click opens #flowPopover, Escape closes and restores focus.
  await page.click('#flowsToggle')
  await page.waitForSelector('#flowPopover:not([hidden])')
  assert.equal(await page.locator('#flowsToggle').getAttribute('aria-expanded'),'true')
  const popText=await page.locator('#flowPopover').textContent()
  assert.ok(popText.includes('Item #828') && popText.includes('Inferred from chat') && popText.includes('Subtask issue reported') && popText.includes('Replied ·'))
  await page.keyboard.press('Escape')
  await page.waitForSelector('#flowPopover',{state:'hidden'})
  assert.ok(await page.locator('#flowsToggle').evaluate(el=>el===document.activeElement))

  // Fine-pointer hover preview (120ms) opens unpinned popover without stealing focus.
  await page.click('#fit')
  const strokePt=()=>delegated.locator('.flowHit').evaluate(path=>{
    const pt=path.getPointAtLength(path.getTotalLength()*0.5)
    const m=path.getScreenCTM()
    return {x:pt.x*m.a+pt.y*m.c+m.e,y:pt.x*m.b+pt.y*m.d+m.f}
  })
  const sp=await strokePt()
  await page.mouse.move(sp.x,sp.y)
  await page.waitForSelector('#flowPopover:not([hidden])')
  assert.notEqual(await page.evaluate(()=>document.activeElement?.id),'flowClose')
  await page.mouse.move(10,10)
  await page.waitForSelector('#flowPopover',{state:'hidden'})

  // Drag >= 5px starting on a .collaborationFlow pans #viewport without opening #flowPopover.
  await page.click('#zoomIn')
  await page.click('#zoomIn')
  const worldBefore=await page.locator('#world').evaluate(el=>el.style.transform)
  const sp2=await strokePt()
  await page.mouse.move(sp2.x,sp2.y)
  await page.mouse.down()
  await page.mouse.move(sp2.x+40,sp2.y+25,{steps:5})
  await page.mouse.up()
  assert.notEqual(await page.locator('#world').evaluate(el=>el.style.transform),worldBefore,'drag on flow must pan viewport')
  assert.ok(await page.locator('#flowPopover').isHidden(),'drag on flow must not open popover')

  // reducedMotion & forced-colors checks.
  await page.emulateMedia({reducedMotion:'reduce'})
  assert.equal(await delegated.locator('.flowHead').evaluate(node=>node.getAnimations().length),0)
  await page.emulateMedia({forcedColors:'active'})
  assert.equal(await delegated.locator('.flowTrack').evaluate(node=>getComputedStyle(node).display),'none')
  await page.emulateMedia({reducedMotion:'no-preference',forcedColors:'none'})

  // Clear live persistent edge and verify event-anchored completed pulse (12s) exits cleanly and stays tombstoned.
  await page.evaluate(()=>{
    const now=Date.now()
    board.activeCollaborations=[{
      id:'done-req:completed:'+(now-10600),requestId:'done-req',type:'collaboration',kind:'handoff',
      state:'completed',direction:'return',from:'10',to:'02',startedAt:now-3600000,
      updatedAt:now-10600,resolvedAt:now-10600,expiresAt:now+1400,subject:'Completed pulse'
    }]
    return pulse.refresh()
  })
  const compFlow=page.locator('#flows .collaborationFlow[data-state="completed"]')
  await compFlow.waitFor({state:'attached'})
  await compFlow.waitFor({state:'detached',timeout:4000})
  for (let i=0;i<3;i++) {
    await page.evaluate(()=>pulse.refresh())
    assert.equal(await compFlow.count(),0,'expired pulse must stay tombstoned across repeated polls')
  }
  assert.equal(await page.locator('[data-event-type=collaboration]').count(),0)

  // Stage C Round 1 regressions (P1-1, P1-2, P2-1, P4-1).
  await page.evaluate(()=>{
    const now=Date.now()
    board.activeCollaborations=[
      {id:'sc-owner',type:'collaboration',kind:'handoff',state:'delegated',direction:'outbound',
        from:'owner',to:'15',fromKind:'owner',toKind:'bot',startedAt:now-540000,updatedAt:now-30000,
        lastRepliedAt:now-2000,itemNumber:828,workerCount:1,confidence:'chat_inferred',
        subject:'Owner handoff',chatSessionId:'s-owner'},
      {id:'sc-owner:reply',requestId:'sc-owner',type:'collaboration',kind:'handoff',state:'replied',direction:'return',
        from:'15',to:'owner',fromKind:'bot',toKind:'owner',source:'reply_pulse',
        startedAt:now-540000,updatedAt:now-2000,resolvedAt:now-2000,expiresAt:now+180000,
        itemNumber:828,workerCount:0,subject:'Stage B reply',chatSessionId:'s-owner'},
      {id:'sc-needs',type:'collaboration',kind:'handoff',state:'needs_you',direction:'outbound',
        from:'02',to:'10',fromKind:'bot',toKind:'bot',startedAt:now-23*3600000,updatedAt:now-23*3600000,
        itemNumber:807,workerCount:0,confidence:'exact',subject:'Awaiting approval',chatSessionId:'s1'},
      {id:'sc-act-extra',type:'collaboration',kind:'question',state:'active',direction:'outbound',
        from:'02',to:'10',fromKind:'bot',toKind:'bot',startedAt:now-120000,updatedAt:now-30000,
        itemNumber:829,workerCount:0,confidence:'exact',subject:'Confirm order',chatSessionId:'s1'},
      {id:'sc-del-extra',type:'collaboration',kind:'handoff',state:'delegated',direction:'outbound',
        from:'02',to:'10',fromKind:'bot',toKind:'bot',startedAt:now-300000,updatedAt:now-60000,
        itemNumber:830,workerCount:2,confidence:'exact',subject:'Run build',chatSessionId:'s1'},
      {id:'sc-wait',type:'collaboration',kind:'question',state:'waiting',direction:'outbound',
        from:'14',to:'23',fromKind:'bot',toKind:'bot',startedAt:now-42*60000,updatedAt:now-42*60000,
        itemNumber:824,workerCount:0,confidence:'exact',subject:'Waiting export',chatSessionId:'s2'},
      {id:'sc-act-back',type:'collaboration',kind:'question',state:'active',direction:'outbound',
        from:'23',to:'14',fromKind:'bot',toKind:'bot',startedAt:now-180000,updatedAt:now-10000,
        itemNumber:825,workerCount:0,confidence:'exact',subject:'Clarify padding',chatSessionId:'s2'},
      {id:'sc-queued',type:'collaboration',kind:'handoff',state:'queued',direction:'outbound',
        from:'00',to:'04',fromKind:'bot',toKind:'bot',startedAt:now-90000,updatedAt:now-90000,
        itemNumber:831,workerCount:0,confidence:'exact',subject:'Draft changelog',chatSessionId:'s3'},
      {id:'sc-completed',requestId:'sc-comp-req',type:'collaboration',kind:'handoff',state:'completed',direction:'return',
        from:'20',to:'15',fromKind:'bot',toKind:'bot',startedAt:now-1800000,updatedAt:now-2000,
        resolvedAt:now-2000,expiresAt:now+180000,itemNumber:822,workerCount:0,confidence:'exact',
        subject:'UX contract delivered',chatSessionId:'s4'},
      {id:'sc-unanswered',requestId:'sc-un-req',type:'collaboration',kind:'question',state:'unanswered',direction:'return',
        from:'21',to:'15',fromKind:'bot',toKind:'bot',startedAt:now-900000,updatedAt:now-2000,
        resolvedAt:now-2000,expiresAt:now+180000,itemNumber:822,workerCount:0,confidence:'exact',
        subject:'Secondary review turn settled without reply',chatSessionId:'s4'}
    ]
    return pulse.refresh()
  })
  await page.waitForFunction(()=>document.querySelectorAll('#flows .collaborationFlow').length===8)
  const scCheck=await page.evaluate(()=>{
    const parseTr=el=>{
      const m=(el?.getAttribute('transform')||'').match(/translate\(([-0-9.]+)[ ,]+([-0-9.]+)\)/)
      return m?{x:parseFloat(m[1]),y:parseFloat(m[2])}:null
    }
    const cardBox=id=>{
      const el=id==='owner'?document.querySelector('#map .orgOwner'):document.querySelector(`#map [data-bot="${id}"]`)
      return {x:el.offsetLeft,y:el.offsetTop,r:el.offsetLeft+el.offsetWidth,b:el.offsetTop+el.offsetHeight}
    }
    const distToBox=(pt,box)=>Math.hypot(Math.max(box.x-pt.x,0,pt.x-box.r),Math.max(box.y-pt.y,0,pt.y-box.b))
    const flowOf=(from,to)=>document.querySelector(`#flows .collaborationFlow[data-from="${from}"][data-to="${to}"]`)
    const rep=flowOf('15','owner'), comp=flowOf('20','15'), un=flowOf('21','15')
    const p1_1={
      repliedStartDist:distToBox(parseTr(rep.querySelector('.flowStart')),cardBox('15')),
      repliedEndDist:distToBox(parseTr(rep.querySelector('.flowEnd')),cardBox('owner')),
      completedStartDist:distToBox(parseTr(comp.querySelector('.flowStart')),cardBox('20')),
      completedEndDist:distToBox(parseTr(comp.querySelector('.flowEnd')),cardBox('15')),
      unansweredStartCount:un.querySelectorAll('.flowStart').length,
      unansweredEndToResponder:distToBox(parseTr(un.querySelector('.flowEnd')),cardBox('21')),
      unansweredEndToRequester:distToBox(parseTr(un.querySelector('.flowEnd')),cardBox('15'))
    }
    const states=[...document.querySelectorAll('#flows .flowLinesLayer > .collaborationFlow')].map(el=>el.dataset.state)
    const bridgeY=el=>{
      const p=el.querySelector('.flowLine')
      const len=p.getTotalLength()
      const hits=[]
      for(let i=1;i<200;i++){
        const d0=len*(i/200),d1=len*((i+1)/200)
        const a=p.getPointAtLength(d0),b=p.getPointAtLength(d1)
        if(Math.abs(a.y-b.y)<0.1 && Math.abs(a.x-b.x)>1 && a.y>=72 && a.y<=95) hits.push(+a.y.toFixed(2))
      }
      return hits.length?hits[Math.floor(hits.length/2)]:null
    }
    const bridges={
      needs:bridgeY(flowOf('02','10')),
      completed:bridgeY(comp),
      unanswered:bridgeY(un)
    }
    const markers=[
      ...document.querySelectorAll('#flows .flowBadgesLayer > .flowBadge'),
      ...document.querySelectorAll('#flows .flowCompletedGlyph')
    ].map(el=>({cls:el.getAttribute('class'),from:el.dataset.from,to:el.dataset.to,...parseTr(el)}))
    let minMarkerDist=Infinity
    for(let i=0;i<markers.length;i++) for(let j=i+1;j<markers.length;j++){
      minMarkerDist=Math.min(minMarkerDist,Math.hypot(markers[i].x-markers[j].x,markers[i].y-markers[j].y))
    }
    const waitBadge=document.querySelector('#flows .flowBadge[data-state="waiting"]')?.textContent||''
    const unAria=un.getAttribute('aria-label')||''
    const toggleCount=document.querySelector('#flowsToggle .flowsCount')?.textContent
    return {p1_1,states,bridges,minMarkerDist:+minMarkerDist.toFixed(2),waitBadge,unAria,toggleCount}
  })
  assert.ok(scCheck.p1_1.repliedStartDist<6 && scCheck.p1_1.repliedEndDist<6,'P1-1: replied must start on 15 and end on owner')
  assert.ok(scCheck.p1_1.completedStartDist<6 && scCheck.p1_1.completedEndDist<6,'P1-1: completed must start on 20 and end on 15')
  assert.equal(scCheck.p1_1.unansweredStartCount,0,'P1-1: unanswered must omit flowStartPort')
  assert.ok(scCheck.p1_1.unansweredEndToResponder<6 && scCheck.p1_1.unansweredEndToRequester>50,'P1-1: unanswered slash-disc must sit on responder 21')
  const stateRank={unanswered:0,completed:1,replied:2,queued:3,waiting:4,delegated:5,active:6,needs_you:7}
  for(let i=1;i<scCheck.states.length;i++){
    assert.ok(stateRank[scCheck.states[i-1]]<=stateRank[scCheck.states[i]],`P1-2: .flowLinesLayer order must be unanswered->needs_you, got ${scCheck.states.join(',')}`)
  }
  const bys=Object.values(scCheck.bridges)
  assert.equal(new Set(bys).size,3,`P1-2: shared org.bridge flows must use distinct lanes, got ${JSON.stringify(scCheck.bridges)}`)
  assert.ok(bys.every(y=>y!==null && y>=78 && y<=90),`P1-2: org.bridge Y must stay in [78,90], got ${JSON.stringify(scCheck.bridges)}`)
  assert.ok(scCheck.minMarkerDist>=26,`P1-2: markers must be >= 26px apart, got ${scCheck.minMarkerDist}`)
  assert.equal(scCheck.toggleCount,'9','P2-1: #flowsToggle must exclude companion reply_pulse (9 unique requests)')
  assert.ok(scCheck.unAria.includes('15 Web Studio to 21 Interface Design'),`P2-1: unanswered aria-label must show requester -> responder, got ${scCheck.unAria}`)
  assert.ok(scCheck.waitBadge.includes('|| ') && !scCheck.waitBadge.includes('\u2016'),`P4-1: waiting badge must use ASCII ||, got ${scCheck.waitBadge}`)

  // P2-1: Verify All popover deduplicates reply_pulse, shows Just now on pulses, and requester->responder on unanswered.
  await page.click('#flowsToggle')
  await page.waitForSelector('#flowPopover:not([hidden])')
  const allPop=await page.evaluate(()=>({
    count:document.querySelectorAll('#flowPopover .flowEdgeRow').length,
    hasReplyPulse:!!document.querySelector('#flowPopover [data-edge="sc-owner:reply"]'),
    compTime:document.querySelector('#flowPopover [data-edge="sc-completed"] time')?.textContent,
    unTime:document.querySelector('#flowPopover [data-edge="sc-unanswered"] time')?.textContent,
    unRoute:document.querySelector('#flowPopover [data-edge="sc-unanswered"] .flowRouteLine')?.textContent?.trim()
  }))
  assert.equal(allPop.count,9)
  assert.equal(allPop.hasReplyPulse,false,'P2-1: All popover must deduplicate live companion reply_pulse')
  assert.equal(allPop.compTime,'Just now','P2-1: completed pulse must anchor age to resolvedAt')
  assert.equal(allPop.unTime,'Just now','P2-1: unanswered pulse must anchor age to resolvedAt')
  assert.equal(allPop.unRoute,'15 Web Studio → 21 Interface Design','P2-1: unanswered route label must read requester -> responder')
  await page.keyboard.press('Escape')

  // P2-1: Pair inspection on unanswered shows requester -> responder title, and on replied return line still inspects companion pulse.
  await page.locator('#flows .collaborationFlow[data-from="21"][data-to="15"]').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('#flowPopover:not([hidden])')
  assert.ok((await page.locator('#flowPopoverTitle').textContent()).includes('15 Web Studio → 21 Interface Design'))
  await page.keyboard.press('Escape')
  await page.locator('#flows .collaborationFlow[data-from="15"][data-to="owner"]').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('#flowPopover:not([hidden])')
  assert.equal(await page.locator('#flowPopover [data-edge="sc-owner:reply"]').count(),1,'pair inspection on return line must still show reply_pulse')
  await page.keyboard.press('Escape')

  // P2-1: Debounced #flowStatus announces unanswered as requester -> responder.
  await page.waitForTimeout(2700)
  const unStatus=await page.locator('#flowStatus').textContent()
  assert.ok(!unStatus.includes('21 Interface Design → 15 Web Studio'),`#flowStatus must not reverse unanswered route: ${unStatus}`)

  assert.deepEqual(errors,[])
  await page.close()
  console.log('OK single event, multi-state flows, coexistence, popover, drag-pan, status debounce, reduced motion, forced colors, pulse exit, Stage C R1 regressions')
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

const evidence=resolve(tmpdir(),'team-pulse-item-815-stage-b')
const ids=['gpt-6.3-astra','gpt-6.2-sol','gemini-pro-orchestrator-neon','gemini-pro-orchestrator',
  'google-ai-ultra/gemini-4-carbon','gemini-4-neon','claude-sonnet-5-5','claude-opus-5-5','X',null]
const names=['Astra','Sol','NEO','Carbon','PiCarbon','PiNeon','Sonnet','Opus','X','No model']
const matrixTasks=ids.map((model,i)=>({...tasks[0],id:'m'+i,model,agent:i===0?'long-agent-'.repeat(15):'pi'}))
const matrixPairs=matrixTasks.map((t,i)=>`${t.agent}·${names[i]} 1`)

async function geometry(page,width){
  await page.setViewportSize({width,height:width===1024?768:900})
  return page.evaluate(async()=>{
    await document.fonts.ready
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    const rect=el=>{
      const {x,y,width,height,right,bottom}=el.getBoundingClientRect()
      return {x,y,width,height,right,bottom}
    }
    const get=s=>document.querySelector(s)
    const all=s=>[...document.querySelectorAll(s)]
    const selectors=['#feedHeading','#scope','.taskActions','#modelMore','#viewport','#graphBar','.barStart','.barEnd',
      '#zoomLock','#list article','.agentName','.binding','.modelName','#expandTasks','#collapseTasks']
    const targets=all('#graphBar :is(button,select),#modelMore,.switch,#taskDisplay button').filter(el=>el.offsetWidth)
    const boxes=targets.map(rect)
    return {
      ...Object.fromEntries(selectors.map(s=>[s,get(s)&&rect(get(s))])),
      targets:targets.map((el,i)=>({id:el.id||el.className,...boxes[i]})),
      overlap:boxes.some((a,i)=>boxes.slice(i+1).some(b=>a.x<b.right && b.x<a.right && a.y<b.bottom && b.y<a.bottom)),
      overflow:Math.max(document.documentElement.scrollWidth-innerWidth,
        ...all('#graphBar,#feedHeading,article .meta').map(el=>el.scrollWidth-el.clientWidth)),
      pairs:all('#modelPairs .modelPair').map(el=>el.textContent.trim()),
      trigger:get('#modelMore')?.innerText,
      agentClipped:get('#list .agentName')?.scrollWidth>get('#list .agentName')?.clientWidth,
      botWidth:get('#list .meta .cut')?.offsetWidth,
      modelClipped:all('#list .modelName').some(el=>el.scrollWidth>el.clientWidth),
      dangling:all('#list .binding i').some(el=>!el.previousElementSibling.offsetWidth ||
        rect(el).y!==rect(el.nextElementSibling).y),
      bindingStyle:(()=>{
        const cs=get('#list .binding')&&getComputedStyle(get('#list .binding'))
        return cs&&{fontSize:cs.fontSize,lineHeight:cs.lineHeight,fontWeight:cs.fontWeight,numeric:cs.fontVariantNumeric}
      })(),
      dpr:devicePixelRatio,coarse:matchMedia('(pointer:coarse)').matches
    }
  })
}

async function verifyMatrix(browser,surface,hasTouch,scale){
  const options={hasTouch,deviceScaleFactor:scale,locale:'en',reducedMotion:'reduce'}
  const board={...fixture,tasks:matrixTasks}
  const {page,errors}=await openFixture(browser,surface,options,board)
  const baseline=process.env.PULSE_BASE_PANEL && await openFixture(browser,surface,options,board,process.env.PULSE_BASE_PANEL)
  const log=[]
  const tag=[surface,hasTouch?'touch':'mouse',scale].join('-')
  try{
    for(const theme of ['classic','paper']){
      for(const p of [page,baseline?.page].filter(Boolean)){
        await p.evaluate(async theme=>{
          board.theme=theme
          await pulse.refresh()
          // Isolate pane width from the outer host's page gutters.
          document.body.style.paddingInline='0'
        },theme)
      }
      for(const width of [1440,1024,640,400,360,320]){
        const [r,base]=await Promise.all([geometry(page,width),baseline&&geometry(baseline.page,width)])
        const id=tag+'-'+theme+'-'+width
        log.push({id,current:r,baseline:base})
        const start=r['.barStart'],end=r['.barEnd'],bar=r['#graphBar']
        assert.equal(r.dpr,scale,id)
        assert.equal(r.coarse,hasTouch,id)
        assert.ok(Math.abs(start.x-bar.x-10)<=1 && Math.abs(end.right-bar.right+10)<=1,id+' alignment')
        assert.ok(r.overflow<=1 && !r.overlap,id+' overflow or overlapping controls')
        assert.equal(r['#expandTasks'].y,r['#collapseTasks'].y,id)
        assert.ok(r.botWidth>0 && !r.dangling && !r.modelClipped,id+' binding')
        assert.deepEqual(r.bindingStyle,{fontSize:'12px',lineHeight:'16px',fontWeight:'500',numeric:'tabular-nums'},id+' binding typography')
        if(width>=640)assert.equal(r['#list article'].height,79,id+' row height')
        if(width===1440)assert.ok(Math.abs(r['#viewport'].height-(hasTouch?734:754))<=1,id+' single-line chart height')
        if(width<=400)assert.ok(r.agentClipped,id)
        const target=hasTouch?44:32
        for(const el of (hasTouch?r.targets:[r['#zoomLock'],r['#modelMore']]).filter(el=>el.width))
          assert.ok(el.width>=target && el.height>=target,id+' target '+(el.id||''))
        assert.deepEqual(r.pairs,matrixPairs.slice(0,r.pairs.length),id)
        if(r.pairs.length<10)assert.equal(r.trigger,r.pairs.length===0?'Models 10 ▾':'+'+(10-r.pairs.length),id)
        if(base && width>=640){
          assert.ok(r['#feedHeading'].height<=base['#feedHeading'].height+1,id+' header')
          assert.equal(r['#list article'].height,base['#list article'].height,id+' row')
          if(end.y<start.bottom)assert.ok(r['#viewport'].height>=base['#viewport'].height-1,id+' chart')
        }
        if(scale===1 || width===320 || width===1440){
          await page.locator('#graphBar').evaluate(el=>el.scrollIntoView({block:'start'}))
          await page.screenshot({path:resolve(evidence,id+'.png'),scale:'css'})
        }
      }
    }
    assert.deepEqual(errors,[])
    console.log('OK matrix',tag,log.length)
  }finally{
    await writeFile(resolve(evidence,tag+'.json'),JSON.stringify(log,null,2))
    await page.close()
    await baseline?.page.close()
  }
}

async function verifyStates(browser,surface){
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:360,height:900}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  try{
    await page.addInitScript(fixture=>{
      Object.defineProperty(window,'localStorage',{get(){throw Error('denied')}})
      window.board={...fixture,tasks:[]}
      window.orca={document:{get:async()=>({})},plugin:{on(){},request:async name=>{
        if(name!=='board.read')return {}
        if(!window.ready)return new Promise((_,reject)=>{window.fail=()=>reject(Error('offline'))})
        return structuredClone(board)
      }}}
    },fixture)
    await page.goto(pathToFileURL(resolve('panel',surface+'.html')).href)
    const text=()=>page.locator('#modelPairs').textContent()
    assert.equal(await text(),'模型 —')
    assert.equal(await page.locator('#modelUsage').getAttribute('aria-busy'),'true')
    await page.evaluate(()=>{window.ready=true;window.fail()})
    await page.waitForSelector('#retry')
    assert.equal(await text(),words['zh-CN'].usageUnavailable)
    await page.locator('#retry').click()
    await page.waitForSelector('#map .node')
    assert.equal(await text(),'模型 0')
    await page.locator('#zoomLock').click()
    const before=await page.locator('#world').evaluate(n=>n.style.transform.match(/scale.*$/)[0])
    await page.evaluate(async fixture=>{
      board.bots=[]
      await pulse.refresh()
      board.bots=fixture.bots
      board.tasks=fixture.tasks
      await pulse.refresh()
    },fixture)
    assert.equal(await page.locator('#zoomLock').getAttribute('aria-pressed'),'true')
    assert.equal(await page.locator('#world').evaluate(n=>n.style.transform.match(/scale.*$/)[0]),before)
    await page.locator('#zoomLock').click()
    assert.equal(await page.locator('#zoomLock').getAttribute('aria-pressed'),'false')
    await page.locator('#feed').scrollIntoViewIfNeeded()
    await page.screenshot({path:resolve(evidence,surface+'-recovery-zh.png')})
    assert.deepEqual(errors,[])
    console.log('OK states',surface,'pending, retry, empty, storage denied, roster recovery')
  }finally{await page.close()}
}

async function verifyItem(browser,surface){
  const {page,errors}=await openFixture(browser,surface,{
    viewport:{width:640,height:900},locale:'en',hasTouch:true,reducedMotion:'reduce'
  },{...fixture,tasks:matrixTasks})
  const log=[]
  const el=s=>page.locator(s)
  const capture=async name=>{
    log.push({name,transform:await el('#world').evaluate(n=>n.style.transform),
      models:await el('#modelPairs').textContent(),time:Date.now()})
    await page.screenshot({path:resolve(evidence,surface+'-'+name+'.png')})
  }
  const resize=async width=>{await page.setViewportSize({width,height:900});await settle()}
  const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
  try{
    const more=el('#modelMore')
    for(const width of [640,320]){
      await resize(width)
      await more.press('Enter')
      assert.equal(await more.getAttribute('aria-expanded'),'true')
      assert.deepEqual(await el('#modelPopup .modelPair').allTextContents(),matrixPairs)
      const box=await el('#modelPopup').boundingBox()
      assert.ok(box.x>=8 && box.x+box.width<=width-8 && box.y>=0 && box.y+box.height<=900)
      await capture('disclosure-'+width)
      await page.keyboard.press('Escape')
      assert.ok(await more.evaluate(n=>document.activeElement===n && n.getAttribute('aria-expanded')==='false'))
      await more.press('Space')
      await page.keyboard.press('Tab')
      assert.ok(await el('#showCompleted').evaluate(n=>n===document.activeElement))
      assert.ok(await el('#modelPopup').isHidden())
      await more.tap()
      await el('#scope').tap()
      assert.ok(await el('#modelPopup').isHidden())
    }
    await page.evaluate(async()=>{board.tasks=board.tasks.slice(1,6);await pulse.refresh()})
    await more.focus()
    await resize(1440)
    assert.ok(await el('#scope').evaluate(n=>n===document.activeElement))
    await page.evaluate(async()=>{
      const bot=board.organization.members
      const red=bot['21'].team,blue=Object.values(bot).find(b=>b.team!==red).team
      const other=Object.keys(bot).find(id=>bot[id].team===blue)
      const make=(id,model,extra={})=>({...board.tasks[0],agent:'codex',title:'Task '+id,id,model,...extra})
      const child=make('B','',{kind:'worker',agent:'pi/google-ai-ultra/gemini-4-carbon',title:'unique-child'})
      board.tasks=[make('A','gpt-6.3-astra',{kind:'item',number:7}),child,make('C',null),
        make('D','gpt-6.3-astra',{state:'done'}),make('E',' X ',{botId:other,agent:''}),child]
      board.missions=[{id:'test',goal:'Goal',steps:[{item:7,botId:'21',tag:'t',state:'working',history:[],name:'Member',task:'Parent'}]}]
      board.showCompleted=false
      window.red=red
      await pulse.refresh()
    })
    const reconcile=async expected=>{
      const expanded=expected.flatMap(entry=>{
        const idx=entry.lastIndexOf(' ')
        return Array.from({length:Number(entry.slice(idx+1))},()=>entry.slice(0,idx))
      })
      const rows=await el('#list article .binding').allTextContents()
      assert.deepEqual(rows.sort(),expanded.sort())
      assert.deepEqual(await el('#modelPairs .modelPair').allTextContents(),expected)
    }
    await reconcile(['codex·Astra 1','pi·PiCarbon 1','X 1','codex·No model 1'])
    assert.equal(await el('[data-task=E] .binding i').count(),0)
    assert.equal(await el('[data-task=E] .binding').getAttribute('title'),'X')
    assert.equal(await el('[data-task=B] .binding').getAttribute('aria-label'),'Agent pi, Model PiCarbon')
    await el('#commandToggle').click()
    assert.equal(await el('#missions .modelName').textContent(),'Astra')
    await el('#commandToggle').click()
    await el('#team').selectOption(await page.evaluate(()=>red))
    await reconcile(['codex·Astra 1','pi·PiCarbon 1','codex·No model 1'])
    await el('#showCompleted').check()
    await reconcile(['codex·Astra 2','pi·PiCarbon 1','codex·No model 1'])
    await el('#search').fill('unique-child')
    await reconcile(['pi·PiCarbon 1'])
    await page.evaluate(async()=>{
      board.tasks[1].model='gpt-6.2-sol'
      board.tasks[1].agent='codex'
      await pulse.refresh()
      const newest=board.at
      board.at--
      board.tasks[1].model='stale'
      await pulse.refresh()
      board.at=newest
      board.tasks[1].model='gpt-6.2-sol'
      board.error='offline'
      await pulse.refresh()
    })
    await reconcile(['codex·Sol 1'])
    assert.ok(await el('#modelUsage[data-stale]').count())
    await capture('stale')
    await page.evaluate(()=>{board.error=null;return pulse.refresh()})
    await el('#search').fill('no-such-match')
    assert.equal(await el('#modelPairs').textContent(),'Models 0')
    await el('#reset').click()
    await reconcile(['codex·Astra 2','codex·Sol 1','X 1','codex·No model 1'])
    await capture('reconciled')
    await page.evaluate(async()=>{
      window.savedTasks=board.tasks
      const base=board.tasks[0]
      board.tasks=[' X ',' google-ai-ultra/X ',' google-ai-ultra/Y '].map((model,i)=>({
        ...base,id:'u'+i,title:'Unmapped '+i,state:'working',agent:'pi',model
      }))
      await pulse.refresh()
    })
    assert.deepEqual(await el('#list article .modelName').allTextContents(),['X','google-ai-ultra/X','google-ai-ultra/Y'])
    assert.deepEqual(await el('#modelPairs .modelPair').allTextContents(),['pi·google-ai-ultra/X 1','pi·google-ai-ultra/Y 1','pi·X 1'])
    // Item 822: multi-agent same-model header disambiguation
    await page.evaluate(async()=>{
      const base=board.tasks[0]
      board.tasks=[
        {...base,id:'ma1',title:'MA 1',state:'working',agent:'antigravity',model:'gemini-pro-orchestrator'},
        {...base,id:'ma2',title:'MA 2',state:'working',agent:'pi',model:'gemini-pro-orchestrator'},
        {...base,id:'ma3',title:'MA 3',state:'working',agent:'',model:'gemini-pro-orchestrator'},
        {...base,id:'ma4',title:'MA 4',state:'working',agent:'antigravity',model:''},
        {...base,id:'ma5',title:'MA 5',state:'working',agent:'codex',model:''},
        {...base,id:'ma6',title:'MA 6',state:'working',agent:'',model:''}
      ]
      await pulse.refresh()
    })
    assert.deepEqual(await el('#modelPairs .modelPair').allTextContents(),[
      'antigravity·Carbon 1','pi·Carbon 1','Carbon 1',
      'antigravity·No model 1','codex·No model 1','No model 1'
    ])
    assert.equal(await el('#modelPairs .modelPair').nth(0).getAttribute('title'),'antigravity · gemini-pro-orchestrator')
    assert.equal(await el('#modelPairs .modelPair').nth(0).getAttribute('aria-label'),'antigravity · Carbon 1 · antigravity · gemini-pro-orchestrator')
    assert.equal(await el('#modelPairs .modelPair').nth(5).getAttribute('title'),'No model')
    assert.equal(await el('#modelPairs .modelPair').nth(5).getAttribute('aria-label'),'No model 1')
    // Item 822: zero-fit overflow trigger shows Models N ▾ even when width >= 400
    await resize(640)
    await page.evaluate(async()=>{
      const base=board.tasks[0]
      board.tasks=[
        {...base,id:'zf1',title:'ZF 1',state:'working',agent:'very-long-custom-runtime-agent-name',model:'provider/extremely-long-unmapped-model-identifier-001'},
        {...base,id:'zf2',title:'ZF 2',state:'working',agent:'pi',model:'provider/extremely-long-unmapped-model-identifier-002'}
      ]
      await pulse.refresh()
    })
    assert.equal(await el('#modelPairs .modelPair').count(),0)
    assert.ok(await more.isVisible())
    assert.equal(await more.textContent(),'Models 2 ▾')
    // Item 822: open popup clamping, untruncated agent/model strings, 1024 -> 320 resize survival, Escape focus return
    await page.evaluate(async()=>{
      const base=board.tasks[0]
      board.tasks=[
        ...board.tasks,
        ...['gpt-6.3-astra','gpt-6.2-sol','gemini-pro-orchestrator-neon','gemini-pro-orchestrator','claude-sonnet-5-5','claude-opus-5-5']
          .map((model,i)=>({...base,id:'px'+i,title:'PX '+i,state:'working',agent:'antigravity',model}))
      ]
      await pulse.refresh()
    })
    await resize(1024)
    await more.press('Enter')
    assert.equal(await more.getAttribute('aria-expanded'),'true')
    const popup1024=await el('#modelPopup').evaluate(node=>{
      const r=node.getBoundingClientRect()
      const agentNode=node.querySelector('.pairName .agentName')
      return {
        x:r.x,right:r.right,scrollWidth:node.scrollWidth,clientWidth:node.clientWidth,
        text:node.textContent,agentMaxInline:agentNode&&getComputedStyle(agentNode).maxInlineSize
      }
    })
    assert.ok(popup1024.x>=8 && popup1024.right<=1024-8,JSON.stringify(popup1024))
    assert.ok(popup1024.scrollWidth<=popup1024.clientWidth,JSON.stringify(popup1024))
    assert.ok(popup1024.text.includes('very-long-custom-runtime-agent-name'))
    assert.ok(popup1024.text.includes('provider/extremely-long-unmapped-model-identifier-001'))
    assert.equal(popup1024.agentMaxInline,'none')
    await resize(320)
    assert.ok(await el('#modelPopup').isVisible())
    const popup320=await el('#modelPopup').evaluate(node=>{
      const r=node.getBoundingClientRect()
      return {x:r.x,right:r.right,scrollWidth:node.scrollWidth,clientWidth:node.clientWidth}
    })
    assert.ok(popup320.x>=8 && popup320.right<=320-8,JSON.stringify(popup320))
    assert.ok(popup320.scrollWidth<=popup320.clientWidth,JSON.stringify(popup320))
    await page.keyboard.press('Escape')
    assert.ok(await el('#modelPopup').isHidden())
    assert.ok(await more.evaluate(n=>document.activeElement===n && n.getAttribute('aria-expanded')==='false'))
    await page.evaluate(()=>{board.tasks=window.savedTasks;return pulse.refresh()})
    await resize(640)
    const viewport=el('#viewport'),lock=el('#zoomLock')
    const read=()=>el('#world').evaluate(n=>n.style.transform)
    const scale=async()=>(await read()).match(/scale\(([^)]+)\)/)[1]
    await el('#zoomLevel').click()
    await el('#zoomIn').click()
    await lock.click()
    const frozen=await scale()
    const fixed=async label=>{
      await settle()
      log.push({name:label,transform:await read()})
      assert.equal(await scale(),frozen,label)
    }
    assert.equal(await lock.getAttribute('aria-pressed'),'true')
    assert.equal(await el('.controls button:disabled').count(),4)
    const start=await read()
    await viewport.dispatchEvent('wheel',{deltaY:70,deltaX:90})
    assert.notEqual(await read(),start)
    await viewport.dispatchEvent('wheel',{deltaY:-100,ctrlKey:true})
    await fixed('wheel')
    const before=await read()
    for(const key of ['ArrowDown','+','=','-','Home','0'])await viewport.press(key)
    assert.notEqual(await read(),before)
    await fixed('keyboard')
    await viewport.scrollIntoViewIfNeeded()
    const v=await viewport.boundingBox()
    const touch=await page.context().newCDPSession(page)
    const points=(...xs)=>xs.map((x,id)=>({id,x:v.x+x,y:v.y+35}))
    async function gesture(first,next){
      for(const [type,touchPoints] of [['touchStart',first],['touchMove',next],['touchEnd',[]]])
        await touch.send('Input.dispatchTouchEvent',{type,touchPoints})
    }
    const pan=await read()
    await gesture(points(180),points(280))
    assert.notEqual(await read(),pan)
    await gesture(points(130,230),points(80,280))
    await viewport.dispatchEvent('dblclick')
    await fixed('touch and double click')
    await page.evaluate(()=>pulse.refresh())
    await resize(400)
    await el('#chartMode').selectOption('compact')
    await el('#search').fill('no-match')
    assert.ok(await lock.isEnabled())
    await el('#search').fill('')
    await fixed('poll resize layout filter')
    await el('#editReporting').click()
    await el('#reportMember').selectOption('21')
    await lock.click()
    await lock.click()
    assert.equal(await el('#reportMember').inputValue(),'21')
    await el('#reportParent').selectOption('02')
    if(await el('#applyReporting').isEnabled()){
      await el('#applyReporting').click()
      await page.waitForFunction(()=>!document.querySelector('#editReporting').disabled)
      await fixed('failed reporting save')
    }
    await el('#editReporting').click()
    await fixed('edit cancel')
    const node=el('#map [data-bot="21"]')
    await node.press('Enter')
    assert.ok(await el('#detail').isVisible())
    assert.deepEqual((await el('#activeTasks .modelName').allTextContents()).sort(),['Astra','No model','Sol'])
    await el('#assignBot').click()
    assert.ok(await el('#composer').isVisible())
    await el('#closeDetail').click()
    await fixed('selection')
    await lock.scrollIntoViewIfNeeded()
    await capture('locked')
    await page.addInitScript(()=>{
      window.framesSeen=[]
      new MutationObserver(records=>{
        for(const rec of records)if(rec.target.id==='world' && rec.target.style.transform)
          framesSeen.push(rec.target.style.transform)
      }).observe(document,{attributes:true,subtree:true,attributeFilter:['style']})
    })
    await page.reload()
    await page.waitForSelector('#map .node')
    await fixed('reload')
    const frames=await page.evaluate(()=>framesSeen)
    assert.ok(frames.length>0 && frames.every(s=>s.includes('scale('+frozen+')')),JSON.stringify(frames))
    await lock.click()
    await fixed('unlock in place')
    await el('#zoomOut').click()
    assert.notEqual(await scale(),frozen)
    await page.reload()
    await page.waitForSelector('#map .node')
    assert.equal(await lock.getAttribute('aria-pressed'),'false')
    assert.deepEqual(errors,[])
    console.log('OK interactions',surface,log.length)
  }finally{
    await writeFile(resolve(evidence,surface+'-interactions.json'),JSON.stringify(log,null,2))
    await page.close()
  }
}

async function verifyStageCRegressions(browser,surface){
  const stageTasks=[' X ',' google-ai-ultra/X ',' google-ai-ultra/Y '].map((model,i)=>({
    ...tasks[0],id:'sc'+i,title:'StageC '+i,state:'working',agent:i===1?'':'pi',model
  }))
  // 1. Fine pointer en: 1440 baseline height + unclipped focus pixels, 1280 pointer-stationary lock toggle, width sweep, disabled contrast & .binding typography
  {
    const {page,errors}=await openFixture(browser,surface,{
      hasTouch:false,locale:'en',viewport:{width:1440,height:900},reducedMotion:'reduce'
    },{...fixture,tasks:stageTasks})
    try{
      await page.evaluate(()=>document.fonts.ready)
      assert.deepEqual(await page.locator('#list article .modelName').allTextContents(),['X','google-ai-ultra/X','google-ai-ultra/Y'])
      assert.deepEqual(await page.locator('#modelPairs .modelPair').allTextContents(),['google-ai-ultra/X 1','pi·google-ai-ultra/Y 1','pi·X 1'])
      assert.equal(await page.locator('#list article .modelName').evaluateAll(els=>els.some(el=>el.scrollWidth>el.clientWidth)),false)

      const typo=await page.evaluate(()=>{
        const cs=getComputedStyle(document.querySelector('#list article .binding'))
        return {
          fontSize:cs.fontSize,lineHeight:cs.lineHeight,fontWeight:cs.fontWeight,numeric:cs.fontVariantNumeric,
          rowHeight:document.querySelector('#list article').getBoundingClientRect().height,
          vpHeight:document.querySelector('#viewport').getBoundingClientRect().height
        }
      })
      assert.deepEqual(typo,{fontSize:'12px',lineHeight:'16px',fontWeight:'500',numeric:'tabular-nums',rowHeight:79,vpHeight:typo.vpHeight})
      assert.ok(Math.abs(typo.vpHeight-754)<=1,surface+' fine 1440 vpHeight '+typo.vpHeight)

      // Focus ring geometry + rendered bottom pixel verification in light theme at 1440x900
      await page.evaluate(async()=>{board.theme='light';await pulse.refresh()})
      for(const sel of ['#zoomOut','#zoomLevel','#zoomIn','#fit','#zoomLock','#preview','#chartMode','#editReporting','#directory','#flowsToggle']){
        await page.locator(sel).focus()
        const ring=await page.evaluate(s=>{
          const el=document.querySelector(s),chart=document.querySelector('#chart')
          const er=el.getBoundingClientRect(),cr=chart.getBoundingClientRect(),cs=getComputedStyle(el)
          const ow=parseFloat(cs.outlineWidth),oo=parseFloat(cs.outlineOffset)
          return {ow,oo,bottomGap:(cr.bottom-1)-(er.bottom+ow+oo),topGap:(er.top-ow-oo)-(cr.top+1),
            leftGap:(er.left-ow-oo)-(cr.left+1),rightGap:(cr.right-1)-(er.right+ow+oo)}
        },sel)
        assert.equal(ring.ow,2,surface+' '+sel)
        assert.equal(ring.oo,2,surface+' '+sel)
        assert.ok(ring.bottomGap>=3 && ring.topGap>=3 && ring.leftGap>=3 && ring.rightGap>=3,
          surface+' fine focus ring clearance '+sel+' '+JSON.stringify(ring))
      }

      // Disabled zoom controls composited sRGB contrast across light & dark themes
      await page.click('#zoomLock')
      for(const theme of ['light','dark','classic','paper','sage','dusk','dark-bright','light-bright']){
        await page.evaluate(async t=>{board.theme=t;await pulse.refresh()},theme)
        await page.locator('#zoomLevel').hover({force:true})
        const checks=await page.evaluate(()=>{
          const ctx=document.createElement('canvas').getContext('2d')
          const parse=c=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=c;ctx.fillRect(0,0,1,1);const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;return [r,g,b,a/255]}
          const blend=(fg,bg)=>fg.slice(0,3).map((c,i)=>c*fg[3]+bg[i]*(1-fg[3])).concat(1)
          const bgOf=el=>{
            const stack=[]
            for(let n=el;n;n=n.parentElement)stack.push(parse(getComputedStyle(n).backgroundColor))
            let acc=[12,16,24,1]
            for(const bg of stack.reverse())if(bg[3]>0)acc=blend(bg,acc)
            return acc
          }
          const lum=rgb=>rgb.slice(0,3).map(v=>v/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((s,c,i)=>s+c*[.2126,.7152,.0722][i],0)
          const ratio=(a,b)=>{const la=lum(a)+.05,lb=lum(b)+.05;return Math.max(la,lb)/Math.min(la,lb)}
          return ['#zoomLevel','#fit','#zoomOut','#zoomIn'].map(s=>{
            const el=document.querySelector(s),cs=getComputedStyle(el),bg=bgOf(el),fg0=parse(cs.color)
            const fg=blend([fg0[0],fg0[1],fg0[2],fg0[3]*parseFloat(cs.opacity)],bg)
            return {s,disabled:el.disabled,opacity:cs.opacity,cursor:cs.cursor,ratio:+ratio(fg,bg).toFixed(2)}
          })
        })
        for(const c of checks){
          assert.equal(c.disabled,true)
          assert.equal(c.opacity,'1')
          assert.equal(c.cursor,'not-allowed')
          assert.ok(c.ratio>=((c.s==='#zoomLevel'||c.s==='#fit')?4.5:3.5),[surface,theme,c.s,c.ratio].join(' '))
        }
      }
      await page.click('#zoomLock')
      assert.equal(await page.locator('#zoomLock').getAttribute('aria-pressed'),'false')

      // 1280x900 en fine stationary pointer click + width sweep 0.0 px delta + single-variant AX status
      const snap=()=>page.evaluate(()=>{
        const box=s=>{const {x,y,width,height}=document.querySelector(s).getBoundingClientRect();return {x,y,width,height}}
        return {bar:box('#graphBar'),lock:box('#zoomLock'),vp:box('#viewport')}
      })
      await page.setViewportSize({width:1280,height:900})
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
      await page.locator('#zoomLock').scrollIntoViewIfNeeded()
      const before1280=await snap()
      const axFree=await page.locator('#hint').ariaSnapshot()
      assert.ok(axFree.includes(words.en.panFree) && !axFree.includes('Zoom locked'),axFree)
      const cx=before1280.lock.x+before1280.lock.width/2,cy=before1280.lock.y+before1280.lock.height/2
      await page.mouse.click(cx,cy)
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
      assert.equal(await page.locator('#zoomLock').getAttribute('aria-pressed'),'true')
      assert.deepEqual(await snap(),before1280,surface+' 1280 en fine lock delta')
      const axLocked=await page.locator('#hint').ariaSnapshot()
      assert.ok(axLocked.includes(words.en.panLocked) && !axLocked.includes('Scroll to zoom'),axLocked)
      // Clicking again without moving pointer must hit #zoomLock and unlock with 0.0 px delta
      await page.mouse.click(cx,cy)
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
      assert.equal(await page.locator('#zoomLock').getAttribute('aria-pressed'),'false')
      assert.deepEqual(await snap(),before1280,surface+' 1280 en fine unlock delta')

      for(const w of [1440,1320,1295,1280,1249,1200,1094,1024,900,768,640,540,501,480,429,420,418,400,399,397,360,350,320]){
        await page.setViewportSize({width:w,height:900})
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
        const b=await snap()
        await page.click('#zoomLock')
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
        assert.deepEqual(await snap(),b,surface+' en fine width '+w)
        await page.click('#zoomLock')
        assert.deepEqual(await snap(),b,surface+' en fine restore '+w)
      }
      assert.deepEqual(errors,[])
    }finally{await page.close()}
  }

  // 2. Coarse pointer: 1440 baseline height (734 px) + unclipped focus rings, en 320-399 #fit >= 44x44, zh-CN 400x900 0.0 px lock delta
  {
    const {page,errors}=await openFixture(browser,surface,{
      hasTouch:true,locale:'en',viewport:{width:1440,height:900},reducedMotion:'reduce'
    },{...fixture,tasks:stageTasks})
    try{
      await page.evaluate(()=>document.fonts.ready)
      const vpCoarse=await page.evaluate(()=>document.querySelector('#viewport').getBoundingClientRect().height)
      assert.ok(Math.abs(vpCoarse-734)<=1,surface+' coarse 1440 vpHeight '+vpCoarse)

      for(const sel of ['#zoomOut','#zoomLevel','#zoomIn','#fit','#zoomLock','#preview','#chartMode','#editReporting','#directory','#flowsToggle']){
        await page.locator(sel).focus()
        const ring=await page.evaluate(s=>{
          const el=document.querySelector(s),chart=document.querySelector('#chart')
          const er=el.getBoundingClientRect(),cr=chart.getBoundingClientRect(),cs=getComputedStyle(el)
          const ow=parseFloat(cs.outlineWidth),oo=parseFloat(cs.outlineOffset)
          return {ow,oo,bottomGap:(cr.bottom-1)-(er.bottom+ow+oo)}
        },sel)
        assert.equal(ring.ow,2)
        assert.equal(ring.oo,2)
        assert.ok(ring.bottomGap>=3,surface+' coarse focus ring '+sel+' '+JSON.stringify(ring))
      }

      for(const w of [320,340,360,380,399,400]){
        await page.setViewportSize({width:w,height:900})
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
        const check=await page.evaluate(()=>{
          const nodes=[...document.querySelectorAll('#graphBar :is(button,select),#feedHeading :is(button,select,.switch)')]
            .filter(el=>el.offsetWidth>0)
          const boxes=nodes.map(el=>el.getBoundingClientRect())
          const fit=document.querySelector('#fit').getBoundingClientRect()
          return {
            fitW:fit.width,fitH:fit.height,
            short:nodes.filter((_,i)=>boxes[i].width<44 || boxes[i].height<44).map(el=>el.id||el.className),
            overflow:document.documentElement.scrollWidth-innerWidth,
            overlap:boxes.some((a,i)=>boxes.slice(i+1).some(b=>a.left<b.right && b.left<a.right && a.top<b.bottom && b.top<a.bottom))
          }
        })
        assert.ok(check.fitW>=44 && check.fitH>=44,[surface,'en coarse',w,check.fitW,check.fitH].join(' '))
        assert.deepEqual({short:check.short,overflow:check.overflow,overlap:check.overlap},{short:[],overflow:0,overlap:false})
      }

      // Switch to zh-CN and verify 400x900 coarse + sweep 0.0 px lock delta
      await page.selectOption('#language','zh-CN')
      await page.waitForFunction(()=>document.documentElement.lang==='zh-CN')
      const snap=()=>page.evaluate(()=>{
        const box=s=>{const {x,y,width,height}=document.querySelector(s).getBoundingClientRect();return {x,y,width,height}}
        return {bar:box('#graphBar'),lock:box('#zoomLock'),vp:box('#viewport')}
      })
      for(const w of [1440,1094,640,420,418,400,399,360,320]){
        await page.setViewportSize({width:w,height:900})
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
        await page.locator('#zoomLock').scrollIntoViewIfNeeded()
        const b=await snap()
        if(w===400){
          const ax0=await page.locator('#hint').ariaSnapshot()
          assert.ok(ax0.includes(words['zh-CN'].panFree) && !ax0.includes('已锁定缩放'),ax0)
        }
        await page.locator('#zoomLock').tap()
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
        assert.deepEqual(await snap(),b,surface+' zh-CN coarse lock '+w)
        if(w===400){
          const ax1=await page.locator('#hint').ariaSnapshot()
          assert.ok(ax1.includes(words['zh-CN'].panLocked) && !ax1.includes('滚轮缩放'),ax1)
        }
        await page.locator('#zoomLock').tap()
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
        assert.deepEqual(await snap(),b,surface+' zh-CN coarse unlock '+w)
      }
      assert.deepEqual(errors,[])
      console.log('OK Stage C regressions',surface)
    }finally{await page.close()}
  }
}

const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})
await mkdir('artifacts',{recursive:true})
try {
 const record=process.argv.includes('--record')
 if(!record){
   await mkdir(evidence,{recursive:true})
   for(const surface of ['index','board']){
     await verifyRuntime(browser,surface)
     await verifyStates(browser,surface)
     await verifyItem(browser,surface)
     await verifyStageCRegressions(browser,surface)
     for(const scale of [1,1.25,2])for(const touch of [false,true])
       await verifyMatrix(browser,surface,touch,scale)
   }
 }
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
    await page.waitForSelector('#list [data-task=s0]:not(.open)')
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
      } else {
        await checkReadingContrast(page,theme)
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
    },start,{timeout:5000})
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
  await page.evaluate(()=>{
    // Keep the fixture offline until the retry itself, even if a poll intervenes.
    document.querySelector('#retry').addEventListener('click',()=>{window.offline=false},{once:true})
    window.board.tasks[0].title='<img src=x onerror=alert(1)>'
  })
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
