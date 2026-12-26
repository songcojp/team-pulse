import lang0 from './locales/en.json' with {type:'json'}
import lang1 from './locales/zh-CN.json' with {type:'json'}
import lang2 from './locales/ja.json' with {type:'json'}
import lang3 from './locales/ko.json' with {type:'json'}
import lang4 from './locales/es.json' with {type:'json'}
import lang5 from './locales/zh-TW.json' with {type:'json'}
import lang6 from './locales/fr.json' with {type:'json'}
import lang7 from './locales/de.json' with {type:'json'}
import lang8 from './locales/pt-BR.json' with {type:'json'}
export {languages,validLanguage,resolveLanguage} from '../worker/languages.mjs'
export {themes,validTheme} from '../worker/data.mjs'
export const words={
  'en':lang0,
  'zh-CN':lang1,
  'ja':lang2,
  'ko':lang3,
  'es':lang4,
  'zh-TW':lang5,
  'fr':lang6,
  'de':lang7,
  'pt-BR':lang8
}
