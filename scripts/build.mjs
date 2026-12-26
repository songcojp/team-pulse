import {build} from 'esbuild'
import {readFile,writeFile,mkdir,copyFile,readdir,lstat} from 'node:fs/promises'
import {join} from 'node:path'

const text = path => readFile(path,'utf8')
const client = await build({
  entryPoints:['src/client.js'], bundle:true, platform:'browser', format:'iife',
  target:'chrome120', write:false, minify:true, legalComments:'none',
})
const ui=await text('src/ui.js')
const html=await text('src/index.html')
const tag='<script src="./ui.js"></script>'
if(!html.includes(tag))throw Error('UI entry tag missing')
const bundle=client.outputFiles[0].text+'\n;\n'+ui
const page=html.replace(tag,()=>'<script>'+bundle.replace(/<\/script/gi,'<\\/script')+'</script>')
await mkdir('panel',{recursive:true})
await writeFile('panel/index.html',page)
await writeFile('panel/board.html',page.replace('<html ','<html data-surface="board" '))
const notices=[]
for (const name of ['motion','framer-motion','motion-dom','motion-utils']) {
  notices.push(name+'\n'+await text('node_modules/'+name+'/LICENSE.md'))
}
await writeFile('THIRD_PARTY_NOTICES.txt',notices.join('\n\n').replace(/\r\n/g,'\n'))
const {cover,screenshots}=JSON.parse(await text('orca-plugin.json'))
const media=new Set([cover.path,...screenshots.map(item=>item.path),'docs/collapsed.png'])
for(const path of media){
  if(!/^docs\/[a-z0-9-]+\.png$/.test(path))throw Error('Invalid preview path: '+path)
}
const dest='dist/pulse'
for (const path of ['worker','panel','docs','scripts','examples/demo']) await mkdir(join(dest,path),{recursive:true})
const manifest=['orca-plugin.json','worker/profile.mjs','scripts/profile.mjs','worker/languages.mjs','worker/index.mjs','worker/data.mjs','worker/local.mjs','worker/routes.mjs','worker/delivery.mjs','worker/command.mjs','worker/work.mjs','worker/organization.mjs','worker/organization-draft.mjs','Team.teampulse','LICENSE','README.zh-CN.md','panel/index.html','panel/board.html',...['organization','projects','routing','preferences'].map(key=>'examples/demo/'+key+'.json'),...media,'THIRD_PARTY_NOTICES.txt','README.md']
const allowed=new Set([...manifest,'worker','docs','panel','scripts','examples','examples/demo'])
for(const path of await readdir(dest,{recursive:true})){
  if(!allowed.has(path.replaceAll('\\','/')) || (await lstat(join(dest,path))).isSymbolicLink())
    throw Error('Unexpected entry in package directory: '+path)
}
for (const file of manifest) {
  await copyFile(file,join(dest,file))
}
console.log('Team Pulse • '+Buffer.byteLength(page)+' bytes • '+dest)
