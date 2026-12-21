import assert from 'node:assert/strict'
import { it } from 'node:test'
import { chatMessageText, type ChatMessage } from '@canvyard/shared'

it('shows the original room message without changing the native prompt used for history and context',()=>{
  const message:ChatMessage={id:'message',sessionId:'session',role:'user',createdAt:0,content:'Internal shared discussion and native context\n@alice what time is it?',peer:{deliveryId:'delivery',fromBoxId:'project-chat',fromTitle:'You · Project Chat',kind:'message',projectChat:{id:'room-message',text:'@alice what time is it?'}}}
  assert.equal(chatMessageText(message),'@alice what time is it?')
  assert.match(message.content,/Internal shared discussion/)
  const {peer,...ordinary}=message
  assert.equal(chatMessageText({...ordinary,content:'Private message'}),'Private message')
  assert.equal(chatMessageText({...message,role:'agent',content:'Agent reply'}),'Agent reply')
})
