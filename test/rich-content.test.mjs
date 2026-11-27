import test from 'node:test';
import assert from 'node:assert/strict';
import { messages } from '../dist/server.js';

const author = { name: 'Example', username: 'example' };
const photo = 'https://pbs.twimg.com/media/example.jpg';
const post = { id: '12345', author, text: 'Sample', media: [{ url: photo }, {url:'https://pbs.twimg.com.example.org/media/track'}], metrics:{ likes:0 } };
const item = {card:{kind:'x', x:{ view:'post', post }}};
function row(items) {
  const content = 'Summary\n\n- link fallback';
  return messages({target:{name:'Bot'},transcript:{entries:[{id:'reply',kind:'send-message',message:{type:'text',content,cards:{start:7,items}}}]}})[0];
}
test('X post preserves original photo, zero likes and copy text while suppressing duplicate fallback in display',()=>{
  const r = row([item]);
  assert.equal(r.text.slice(0,r.cardsStart),'Summary');
  assert.match(r.text,/link fallback/);
  assert.equal(r.cards[0].metrics.likes,0);
  assert.deepEqual(r.cards[0].media.map(m=>m.url),[photo]);
});
test('a transcript with missing optional card fields survives a lossless JSON round trip', () => {
  const profile = {card:{kind:'x', x:{view:'profile', user:author}}};
  const r = row([profile, item]);
  assert.deepEqual(r.cards[1].media, [{url:photo}]);
  assert.deepEqual(r, JSON.parse(JSON.stringify(r)));
});
test('unknown mixed card keeps the complete text fallback without dropping supported cards',()=>{
  const r=row([item,{card:{kind:'unknown'}}]);
  assert.equal(r.cardsStart,undefined);
  assert.equal(r.cards[0].id,post.id);
});

test('structured text precedes previews and opaque payloads stay private',()=>{
  const entry = (id, fields) => ({id,role:'user',kind:'message',...fields});
  const transcript = {entries:[
    entry('1',{content:[{content:'first'}, {text:'second'}],preview:'short'}),
    entry('2',{message:{content:{text:'nested reply'}}}),
    entry('3',{content:{opaque:'private metadata'},preview:'visible preview'}),
    entry('4',{kind:'tool-call',preview:'do not display'}),
    entry('5',{text:'broken \uD800 character'}),
  ]};
  assert.deepEqual(messages({target:{name:'Bot'},transcript}).map(m=>m.text),
    ['first\nsecond','nested reply','visible preview','broken \uFFFD character']);
});

test('a quoted post renders as a nested card and keeps only its own CDN photo',()=>{
  const quoted={author:{name:'yeet',username:'Awk20000'},text:'Sneako says he is being followed.',media:[{url:photo},{url:'https://evil.example/track.jpg'}]};
  const r=row([{card:{kind:'x',x:{view:'post',post:{...post,quoted}}}}]);
  assert.equal(r.cards[0].quoted.author.username,'Awk20000');
  assert.deepEqual(r.cards[0].quoted.media.map(m=>m.url),[photo]);
});

test('the appended BB reply instruction is not shown in the bubble',()=>{
  const entries=[{id:'u1',kind:'message',role:'user',text:'Research the news\n\nReturn your reply once from the connected Mac running BB. Use Grok Bot Desktop’s local command execution.'}];
  assert.equal(messages({target:{name:'Bot'},transcript:{entries}})[0].text,'Research the news');
});

test('a pending approval becomes an actionable row and a settled one does not',()=>{
  const base={target:{name:'Bot'}};
  const approval=messages({...base,transcript:{entries:[{id:'a1',kind:'send-message',message:{type:'auto-review-approval',approval:{status:'pending',requestId:'r1',summary:'Run a command',command:'ls -la'}}}]}})[0];
  assert.equal(approval.approval.requestId,'r1');
  assert.equal(approval.approval.command,'ls -la');
  assert.equal(approval.approval.entryId,'a1');
  assert.equal(messages({...base,transcript:{entries:[{id:'a2',kind:'send-message',message:{type:'auto-review-approval',approval:{status:'approved',requestId:'r2'}}}]}}).length,0);
});
