import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {settings} from '../worker/data.mjs'
import {languages,resolveLanguage,words} from '../src/i18n.js'
import {suggest} from '../src/planner.js'

const tokens=v=>(v.match(/\{\w+\}/g)||[]).sort()
test('all nine locales have a complete string catalog and equivalent placeholders',()=>{
  const codes=Object.keys(languages)
  assert.equal(codes.length,9)
  assert.deepEqual(Object.keys(words).sort(),codes.sort())
  for(const [locale,strings] of Object.entries(words)){
    assert.deepEqual(Object.keys(strings).sort(),Object.keys(words.en).sort())
    for(const [key,value] of Object.entries(strings)){
      assert.ok(value.trim(),locale+' '+key)
      assert.deepEqual(tokens(value),tokens(words.en[key]),locale+' '+key)
    }
    assert.equal(settings({language:locale},{ownerName:'Ada'}).language,locale)
    assert.equal(resolveLanguage(locale,'en-US'),locale)
    const bots=['00 Briefing Desk','10 Mobile','11 Desktop'].map(name=>({name,id:name.slice(0,2)}))
    const plan=suggest('10 A\n11 B',bots,key=>strings[key],{names:Object.fromEntries(bots.map(b=>[b.id,b.name])),reporter:'00'})
    assert.equal(plan.at(-1).task,strings.planReport)
  }
  const html=readFileSync('src/index.html','utf8')
  for(const [,key] of html.matchAll(/data-(?:i18n|label)="([^"]+)"/g))assert.ok(words.en[key],key)
})
test('regional system languages, script priority, stored settings and fallback',()=>{
  for(const [locale,expected] of Object.entries({
    'zh-TW':'zh-TW','zh-HK':'zh-TW','zh-Hant-CN':'zh-TW','zh-Hans-HK':'zh-CN',
    'zh-MO':'zh-TW',zh:'zh-CN','ja-JP':'ja','ko-KR':'ko','de-AT':'de',
    'fr_CA':'fr','es-MX':'es','pt-PT':'pt-BR','en-GB':'en','xx-ZZ':'en'
  }))assert.equal(resolveLanguage('auto',locale),expected,locale)
  for(const language of ['xx','constructor','__proto__',false,null])assert.throws(()=>settings({language},{}))
})
