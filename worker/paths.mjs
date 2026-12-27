import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {basename,dirname,isAbsolute,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

export const packageDir=fileURLToPath(new URL('../',import.meta.url))
const manifest=JSON.parse(readFileSync(join(packageDir,'orca-plugin.json'),'utf8'))
export const localKey='local.'+manifest.id
export const marketKey='songcojp.'+manifest.id

function systemData(){
  if(process.platform==='win32')return join(process.env.APPDATA||join(homedir(),'AppData','Roaming'),'Orca')
  if(process.platform==='darwin')return join(homedir(),'Library/Application Support/Orca')
  return join(process.env.XDG_CONFIG_HOME||join(homedir(),'.config'),'Orca')
}

// Orca 1.4 stores installs in plugins/<publisher.id>/<content hash>/.
// Development folders can be anywhere and always use the local publisher.
export function runtimePaths(directory=packageDir,env=process.env){
  const folder=resolve(directory), parent=dirname(folder), plugins=dirname(parent)
  const installed=basename(plugins)==='plugins' && /^[a-f0-9]{64}$/i.test(basename(folder)) &&
    /^[a-z0-9-]+\.[a-z0-9-]+$/i.test(basename(parent)) && basename(parent).endsWith('.'+manifest.id)
  const key=installed?basename(parent):localKey
  const root=env.ORCA_USER_DATA_PATH
  if(root && !isAbsolute(root))throw Error('Orca data path must be absolute')
  const data=resolve(root || (installed?dirname(plugins):systemData()))
  const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
  const config=env.TEAM_PULSE_CONFIG_DIR || (!same(data,resolve(systemData()))?join(data,'team-pulse'):
    process.platform==='win32'?join(dirname(data),'Team Pulse'):join(env.XDG_CONFIG_HOME||join(homedir(),'.config'),'team-pulse'))
  return {key,data,config:resolve(config),recovery:join(data,'team-pulse','recovery')}
}
