import Ajv from 'ajv/dist/2020.js'
import standalone from 'ajv/dist/standalone/index.js'
import {build} from 'esbuild'
import {readFile,writeFile,mkdir,copyFile,readdir,lstat} from 'node:fs/promises'
import {join} from 'node:path'

const text = path => readFile(path,'utf8')
const instructions=await text('.agents/skills/team-pulse-schema/references/agent-setup.md')
await writeFile('worker/agent-setup-instructions.mjs',
  '// Generated from the team-pulse-schema skill by scripts/build.mjs.\n'+
  'export const setupInstructions='+JSON.stringify(instructions.trim())+'\n')
// Ship static validators so the worker needs neither npm nor runtime code generation.
const schemas=['organization','organization-proposal'].map(name=>'schemas/'+name+'.schema.json')
const ajv=new Ajv({code:{source:true,esm:true},ownProperties:true})
const [profileId,proposalId]=(await Promise.all(schemas.map(text))).map(data=>{
  const schema=JSON.parse(data)
  ajv.addSchema(schema)
  return schema.$id
})
await build({
  stdin:{contents:standalone(ajv,{validOrganization:profileId,validProposal:proposalId}),resolveDir:process.cwd()},
  bundle:true,format:'esm',platform:'node',minify:true,outfile:'worker/validators.mjs',
  banner:{js:'// Generated from schemas/ by scripts/build.mjs.'}
})
const client = await build({
  entryPoints:['src/client.js'], bundle:true, platform:'browser', format:'iife',
  target:'chrome120', write:false, minify:true, legalComments:'none',
})
const ui=await text('src/ui.js')
const [template,themes]=await Promise.all([text('src/index.html'),text('src/themes.css')])
if(!template.includes('</style>'))throw Error('Panel styles missing')
const {version,cover,screenshots}=JSON.parse(await text('orca-plugin.json'))
const html=template.replace('{{version}}',version).replace('</style>',()=>themes+'\n</style>')
const tag='<script src="./ui.js"></script>'
if(!html.includes(tag))throw Error('UI entry tag missing')
const bundle=client.outputFiles[0].text+'\n;\n'+ui
const page=html.replace(tag,()=>'<script>'+bundle.replace(/<\/script/gi,'<\\/script')+'</script>')
await mkdir('panel',{recursive:true})
await writeFile('panel/index.html',page)
await writeFile('panel/board.html',page.replace('<html ','<html data-surface="board" '))
const notices=[]
for (const name of ['motion','framer-motion','motion-dom','motion-utils','ajv']) {
  notices.push(name+'\n'+await text('node_modules/'+name+(name==='ajv'?'/LICENSE':'/LICENSE.md')))
}
await writeFile('THIRD_PARTY_NOTICES.txt',notices.join('\n\n').replace(/\r\n/g,'\n').trimEnd()+'\n')
const media=new Set([cover.path,...screenshots.map(item=>item.path),'docs/collapsed.png','docs/describe-en.png','docs/preview-en.png','docs/describe-zh-CN.png','docs/preview-zh-CN.png'])
for(const path of media){
  if(!/^docs\/[a-z0-9-]+(?:zh-CN)?\.png$/.test(path))throw Error('Invalid preview path: '+path)
}
const dest='dist/pulse'
for (const path of ['schemas','worker','panel','docs','scripts','examples/demo']) await mkdir(join(dest,path),{recursive:true})
const manifest=[...schemas,'worker/runtime-states.mjs','worker/agent-setup-instructions.mjs','worker/paths.mjs','worker/portable.mjs','worker/validators.mjs','worker/organization-text.mjs','worker/organization-profile.mjs','orca-plugin.json','worker/profile.mjs','scripts/profile.mjs','worker/languages.mjs','worker/index.mjs','worker/data.mjs','worker/local.mjs','worker/routes.mjs','worker/delivery.mjs','worker/command.mjs','worker/work.mjs','worker/organization.mjs','worker/organization-draft.mjs','Team.teampulse','LICENSE','README.zh-CN.md','panel/index.html','panel/board.html',...['organization','projects','routing','preferences'].map(key=>'examples/demo/'+key+'.json'),...media,'THIRD_PARTY_NOTICES.txt','README.md']
const allowed=new Set([...manifest,'schemas','worker','docs','panel','scripts','examples','examples/demo'])
for(const path of await readdir(dest,{recursive:true})){
  if(!allowed.has(path.replaceAll('\\','/')) || (await lstat(join(dest,path))).isSymbolicLink())
    throw Error('Unexpected entry in package directory: '+path)
}
for (const file of manifest) {
  await copyFile(file,join(dest,file))
}
console.log('Team Pulse • '+Buffer.byteLength(page)+' bytes • '+dest)
