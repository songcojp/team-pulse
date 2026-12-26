import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

test('plugin preview includes a cover and screenshots for both themes within Orca image limits',()=>{
  const {cover,screenshots}=JSON.parse(readFileSync('orca-plugin.json','utf8'))
  assert.ok(screenshots.length>0 && screenshots.length<=6)
  assert.ok(screenshots.some(item=>!item.theme))
  let total=0
  for(const item of [cover,...screenshots]){
    const isCover=item===cover
    assert.ok(item.alt.trim())
    const png=readFileSync(item.path)
    assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a')
    const width=png.readUInt32BE(16),height=png.readUInt32BE(20)
    assert.ok(width>=(isCover?800:1280) && height>=(isCover?500:800),item.path)
    assert.ok(png.length<=(isCover?1024:1536)*1024,item.path)
    total+=png.length
  }
  assert.ok(total<=8*1024*1024)
})
