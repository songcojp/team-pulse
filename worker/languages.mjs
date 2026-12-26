export const languages={
  'en':'English','zh-CN':'简体中文','zh-TW':'繁體中文','ja':'日本語',
  'ko':'한국어','es':'Español','fr':'Français','de':'Deutsch','pt-BR':'Português (Brasil)'
}
export const validLanguage=value=>typeof value==='string' && (value==='auto'||Object.hasOwn(languages,value))
export function resolveLanguage(setting,system){
  if(setting!=='auto' && validLanguage(setting))return setting
  const tag=String(system||'').replaceAll('_','-').toLowerCase()
  const base=tag.split('-')[0]
  if(base==='zh'){
    if(tag.includes('-hans'))return 'zh-CN'
    return /-(hant|tw|hk|mo)(-|$)/.test(tag)?'zh-TW':'zh-CN'
  }
  if(base==='pt')return 'pt-BR'
  return Object.hasOwn(languages,base)?base:'en'
}
