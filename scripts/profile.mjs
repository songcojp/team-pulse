import {mkdirSync,writeFileSync,renameSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {readOrca} from '../worker/index.mjs'
import {configRoot,loadProfile,readFiles,source,validate} from '../worker/profile.mjs'

const root=configRoot()
const [op,arg]=process.argv.slice(2)
const pointer=join(root,'source.json')
function link(directory){
  validate(readFiles(directory))
  mkdirSync(root,{recursive:true,mode:0o700})
  const tmp=pointer+'.'+randomUUID()
  writeFileSync(tmp,JSON.stringify({directory})+'\n',{flag:'wx',mode:0o600})
  renameSync(tmp,pointer)
}
function copy(data,dir){
  validate(data)
  mkdirSync(dir,{mode:0o700})
  for(const [key,value] of Object.entries(data)){
    writeFileSync(join(dir,key+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600})
  }
}
try{
  if(op==='unlink')rmSync(pointer,{force:true})
  else if(op==='status'){ /* report below */ }
  else if(arg && op==='init'){
    const {bots}=await readOrca('bot','list')
    const roles=bots.filter(b=>!b.hostId || b.hostId==='local')
      .map(({name},i)=>({id:'member-'+(i+1),name,team:'team'}))
    copy({
      organization:{version:1,teams:[{id:'team',name:'Team'}],roles},
      projects:{version:1,rules:[]},
      routing:{version:1,models:[],allow:{}},
      preferences:{version:1}
    },resolve(arg))
    console.log('Saved local roster to',resolve(arg))
  }
  else if(arg && ['import','export','validate','link'].includes(op)){
    const dir=resolve(arg)
    if(op==='export'){
      const current=source(root)
      if(!current)throw Error('No profile linked')
      copy(readFiles(current),dir)
    }else if(op==='link')link(dir)
    else if(op==='import'){
      const dest=join(root,'profiles',randomUUID())
      mkdirSync(join(root,'profiles'),{recursive:true,mode:0o700})
      copy(readFiles(dir),dest)
      link(dest)
    }else {
      const result=validate(readFiles(dir))
      console.log('Valid profile:',result.roles.length,'roles')
      process.exit(0)
    }
  }else throw Error('Usage: node scripts/profile.mjs status | unlink | <init|validate|link|import|export> <directory>')
  const p=loadProfile(root)
  console.log(p.state,p.roles.length,'roles',source(root)||'')
  if(p.state==='invalid')process.exitCode=1
}catch(error){console.error(error.message);process.exitCode=1}
