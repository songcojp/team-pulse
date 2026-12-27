import {mkdirSync,writeFileSync,renameSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {readOrca} from '../worker/index.mjs'
import {configRoot,loadProfile,readFiles,source,validate} from '../worker/profile.mjs'
import {exportBackup,requestRestore,backupStatus} from '../worker/portable.mjs'
import {runtimePaths,marketKey,localKey} from '../worker/paths.mjs'

const root=configRoot()
const [op,arg]=process.argv.slice(2)
const pointer=join(root,'source.json')
function link(directory){
  if(directory)validate(readFiles(directory))
  mkdirSync(root,{recursive:true,mode:0o700})
  const tmp=pointer+'.'+randomUUID()
  writeFileSync(tmp,JSON.stringify({directory,revision:randomUUID()})+'\n',{flag:'wx',mode:0o600})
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
  if(op==='backup'||op==='restore'||op==='backup-status'){
    const flags=process.argv.slice(op==='backup-status'?3:4)
    const paths=runtimePaths()
    if((op!=='backup-status' && (!arg||arg.startsWith('--')))||flags.some(k=>!['--marketplace','--local',...(op==='restore'?['--replace']:[])].includes(k))||
       (flags.includes('--marketplace')&&flags.includes('--local')))throw Error('Specify a file and one target')
    if(flags.includes('--marketplace'))paths.key=marketKey
    if(flags.includes('--local'))paths.key=localKey
    if(op==='backup-status')console.log(JSON.stringify(backupStatus(paths),null,2))
    else if(op==='backup'){
      exportBackup(resolve(arg),paths)
      console.log('Saved private backup for',paths.key,resolve(arg))
    }else{
      requestRestore(resolve(arg),paths,flags.includes('--replace'))
      console.log('Restore staged. Restart the plugin with: orca plugin restart',paths.key)
    }
    process.exit(0)
  }
  if(op==='unlink')link(null)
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
  }else throw Error('Usage: node scripts/profile.mjs status | unlink | <init|validate|link|import|export> <directory> | <backup|restore> <file> [--local|--marketplace] [--replace]')
  const p=loadProfile(root)
  console.log(p.state,p.roles.length,'roles',source(root)||'')
  if(p.state==='invalid')process.exitCode=1
}catch(error){console.error(error.message);process.exitCode=1}
