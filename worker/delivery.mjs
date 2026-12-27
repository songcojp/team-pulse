import {fileURLToPath} from 'node:url'
import {localRoster} from './data.mjs'

const directory=fileURLToPath(new URL('../',import.meta.url))
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

// This is the only outgoing path. The UI supplies content and an ID, never a
// terminal handle, CLI command, model, workspace or destination chat.
export async function sendToBot(input,board,read,signal,maxLength=4000) {
  const {id,kind,subject,body}=input || {}
  const expected=board?.bots.find(b=>b.id===id)
  if(!expected || expected.paused || !uuid.test(id) ||
    !['message','dispatch'].includes(kind) || typeof body!=='string' ||
    !body.trim() || body.length>maxLength || body.includes('\0') ||
    (kind==='message' ? subject!=='' :
      typeof subject!=='string' || !subject.trim() || subject.length>100 || /[\x00-\x1f\x7f]/.test(subject))) {
    throw Error('Invalid delivery')
  }
  signal?.throwIfAborted()
  const bots=localRoster(await read('bot','list'))
  const matches=bots.filter(b=>b.id===id || b.name===expected.name)
  if(matches.length!==1 || matches[0].id!==id || matches[0].name!==expected.name ||
     matches[0].paused || matches[0].agent!==expected.agent) throw Error('Recipient changed')
  signal?.throwIfAborted()
  if(kind==='message') {
    const data=await read('bot','chats','--bot',expected.name)
    const home=data.chats.filter(c=>c.home && !c.closed)
    if(data.bot!==expected.name || home.length!==1 || !uuid.test(home[0].id)) throw Error('No Home chat')
    signal?.throwIfAborted()
    await read('agent','send','--id','orca_session_id:'+home[0].id,'--text='+body)
  } else {
    // Native handoffs require a sender terminal. Allocate our own empty pane
    // beside Pulse, never borrow the active terminal or type commands into it.
    const sender=await read('terminal','create','--worktree','path:'+directory,'--title','Team Pulse · Dispatch')
    const handle=sender?.terminal?.handle
    if(typeof handle!=='string' || !handle.startsWith('term_')) throw Error('No sender')
    try {
      signal?.throwIfAborted()
      await read('orchestration','send','--from',handle,'--to','bot:'+id,
        '--type','handoff','--chat','new','--subject='+subject.trim(),'--body-file','-',{stdin:body})
    } finally {
      // A cleanup error cannot undo a successful delivery. Never retry a send.
      try {await read('terminal','close','--terminal',handle)}
      catch {console.warn('Pulse could not close its temporary dispatch terminal.')}
    }
  }
  return {accepted:true}
}

export async function openChat(input,board,read){
  const bot=board?.bots.find(b=>b.id===input?.id)
  if(!bot || !uuid.test(bot.id))throw Error('Unknown Bot')
  const bots=localRoster(await read('bot','list'))
  const matches=bots.filter(b=>b.id===bot.id || b.name===bot.name)
  if(matches.length!==1 || matches[0].id!==bot.id || matches[0].name!==bot.name)throw Error('Bot changed')
  const data=await read('bot','chats','--bot',bot.name,'--all')
  const chats=data.chats.filter(c=>input.chatId?c.id===input.chatId:c.home && !c.closed)
  if(data.bot!==bot.name || chats.length!==1 || !uuid.test(chats[0].id))throw Error('No verified chat')
  const chat=chats[0]
  const result=await read('bot','chats','open',chat.id,'--bot',bot.name,'--focus')
  if(result?.focused!==true || result.bot!==bot.name || result.chatId!==chat.id)
    throw Error('Chat focus not confirmed')
  return {focused:true,chatId:chat.id,home:chat.home===true}
}
