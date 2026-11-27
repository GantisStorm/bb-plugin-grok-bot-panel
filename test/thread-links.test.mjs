import assert from 'node:assert/strict';
import test from 'node:test';
import { createFakePluginHost, makeThreadResponse } from '@get-bb/plugin-sdk/testing';
import plugin from '../dist/server.js';

const a = { id: 'ec0b307b-ba88-4bac-81f4-cfc4d7258810', kind: 'bot', name: 'Research' };
const b = { id: 'db6279c2-8b4b-4a5d-b070-48cbb111728d', kind: 'bot', name: 'Editor' };
const defaultRows = [{ id: 'entry-1', role: 'bot', author: 'Research', text: 'sample reply' }];

async function setup(t, scenario = {}) {
  const state = {
    scope: 'scope-one',
    rows: scenario.rows ?? defaultRows,
    receipt: scenario.receipt,
    sends: [],
    hostCalls: [],
  };
  let { bb, harness } = createFakePluginHost({
    pluginId: 'grok-bot-panel', settings: { hostId: 'bot-mac' },
    sdk: { threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) } },
    experimental_callHostRpc: async ({ method, input, hostId }) => {
      assert.equal(hostId, 'bot-mac');
      state.hostCalls.push(method);
      switch (method) {
        case 'desktopOpen': return true;
        case 'info': return { platform: 'darwin', bbCommand: 'bb' };
        case 'session': return { scope: state.scope };
        case 'roster': return { scope: state.scope, bots: [a, b] };
        case 'transcript': return { rows: state.rows,activity:null };
        case 'send':
          state.sends.push({ botId: input.botId, text: input.text });
          return state.receipt ?? { delivery: 'unknown' };
        default: throw new Error('unexpected host call ' + method);
      }
    },
  });
  await plugin(bb);
  t.after(() => harness.lifecycle.dispose());
  return {
    harness, state, sends: state.sends,
    rpc: (method, input) => harness.behavior.callRpc(method, input),
    reload: async () => { ({ harness } = await harness.lifecycle.reload(plugin)); },
  };
}

test('each thread retains its own attachment across reload; a stale tab cannot send after switch or detach', async t => {
  const { rpc, sends, reload, harness } = await setup(t);
  await harness.behavior.setSettings({sendPermission:'always',returnReplies:'never'});
  const one = { threadId: 'thr_one' }, two = { threadId: 'thr_two' };
  await rpc('attach', { ...one, botId: a.id });
  await rpc('attach', { ...two, botId: a.id });
  await reload();
  assert.deepEqual(await rpc('binding', one), a);
  await rpc('attach', { ...one, botId: b.id });
  await assert.rejects(rpc('send', { ...one, botId: a.id, text: 'For Research only' }));
  await assert.rejects(rpc('transcript', { ...one, botId: a.id }));
  assert.deepEqual(await rpc('binding', two), a);
  assert.deepEqual(await rpc('send', { ...two, botId: a.id, text: 'For Research only' }), { delivery: 'unknown' });
  await rpc('attach', { ...two, botId: null });
  assert.equal(await rpc('binding', two), null);
  await assert.rejects(rpc('send', { ...two, botId: a.id, text: 'Not attached' }));
  assert.deepEqual(sends, [{ botId: a.id, text: 'For Research only' }]);
});

test('an unrecognized bot does not replace the link; changing machines invalidates the old destination', async t => {
  const { rpc, sends, harness } = await setup(t);
  const thread = { threadId: 'thr_link' };
  await rpc('attach', { ...thread, botId: b.id });
  await assert.rejects(rpc('attach', { ...thread, botId: '2f9374bd-450f-4714-99e9-3924408bf11d' }), /not in the current Grok Bot account/);
  assert.deepEqual(await rpc('binding', thread), b);
  await harness.behavior.setSettings({ hostId: 'another-machine' });
  assert.equal(await rpc('binding', thread), null);
  await assert.rejects(rpc('send', { ...thread, botId: b.id, text: 'Wrong machine' }));
  assert.deepEqual(sends, []);
});

test('agent reads are confined to the calling thread and reject a stale Bot ID', async t => {
  const { rpc, harness, sends, state } = await setup(t);
  const ctx = { threadId: 'thr_origin' };
  const invoke = (name, input, context = ctx) => harness.behavior.callAgentTool(name, input, context);
  await rpc('attach', { ...ctx, botId: a.id });
  assert.equal(JSON.parse(await invoke('grok_linked_bot', {})).id, a.id);
  const read = () => invoke('grok_read_linked_messages', { botId: a.id, limit: 2 });
  const before = state.hostCalls.length;
  assert.deepEqual(JSON.parse(await read()), [{ id: 'entry-1', role: 'bot', author: 'Research', text: 'sample reply', truncated: false }]);
  assert.equal(state.hostCalls.slice(before).includes('desktopOpen'),false,'reads must not spawn the app check');
  await assert.rejects(invoke('grok_read_linked_messages', { botId: a.id }, { threadId: 'thr_other' }));
  await rpc('attach', { ...ctx, botId: b.id });
  await assert.rejects(read());
  assert.deepEqual(sends, []);
});

for (const choice of ['cancel', 'switch', 'send-once', 'invalid']) {
  test(`reviewed thread send: ${choice}`, async t => {
    const { rpc, harness, sends } = await setup(t);
    const ctx = { threadId: 'thr_review' };
    const text = 'Synthetic review only.';
    await rpc('attach', { ...ctx, botId: a.id });
    const result = harness.behavior.callAgentTool('grok_request_linked_send', { botId: a.id, text }, ctx);
    await new Promise(resolve => setImmediate(resolve));
    const [form] = harness.pendingInteractions;
    assert.equal(form.threadId, ctx.threadId);
    assert.deepEqual([form.payload.botId,form.payload.name,form.payload.text,form.payload.askReply],[a.id,a.name,text,true]);
    assert.deepEqual(sends, []);
    if (choice === 'switch') await rpc('attach', { ...ctx, botId: b.id });
    if (choice === 'cancel') harness.cancelInteraction(form.id);
    else harness.submitInteraction(form.id, choice === 'invalid' ? true : 'send-once');
    if (choice === 'switch') await assert.rejects(result, /linked Bot or machine changed/i);
    else if (choice === 'send-once') assert.match(await result, /delivery unknown/i);
    else assert.equal(await result, 'Not sent.');
    assert.deepEqual(sends, choice === 'send-once' ? [{ botId: a.id, text }] : []);
  });
}

test('opt-in sends a push instruction to the originating thread with no transcript polling', async t => {
  const {rpc,harness,sends,state}=await setup(t,{receipt:{delivery:'accepted'}});
  const ctx={threadId:'thr_receipt'};
  await rpc('attach', { ...ctx, botId: a.id });
  const result = harness.behavior.callAgentTool('grok_request_linked_send', { botId: a.id, text: 'hello' }, ctx);
  await new Promise(resolve => setImmediate(resolve));
  harness.submitInteraction(harness.pendingInteractions[0].id, 'send-and-read');
  assert.match(await result,/asked to post reply/);
  assert.equal(sends.length,1);
  assert.match(sends[0].text,/^hello\n\n/);
  assert.match(sends[0].text,/^bb thread tell thr_receipt --mode queue --message-file -$/m);
  assert.equal(state.hostCalls.includes('transcript'),false);
});

test('an agent attaches the only Bot, or asks which one when several exist',async t=>{
  const {rpc,harness}=await setup(t);
  const ctx={threadId:'thr_auto'};
  const attach=(input)=>harness.behavior.callAgentTool('grok_attach_bot',input,ctx);
  assert.deepEqual(JSON.parse(await attach({})),{attached:false,needsName:true,available:['Research','Editor']});
  assert.equal(JSON.parse(await attach({name:'Editor'})).attached.id,b.id);
  assert.deepEqual(await rpc('binding',ctx),b);
  assert.equal(JSON.parse(await attach({})).attached.id,b.id);
});

test('legacy group attachments are inactive; reading or sending cannot silently target a different Bot', async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: 'grok-bot-panel', settings: { hostId: 'bot-mac' } });
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const thread = { threadId: 'thr_legacy' };
  await bb.storage.kv.set(`thread:${thread.threadId}`, { hostId: 'bot-mac', scope: 'scope-one', bot: { ...b, kind: 'group' } });
  assert.equal(await harness.behavior.callRpc('binding', thread), null);
  await assert.rejects(harness.behavior.callRpc('transcript', { ...thread, botId: b.id }), /linked Bot or machine changed/i);
  await assert.rejects(harness.behavior.callRpc('send', { ...thread, botId: b.id, text: 'wrong target' }), /linked Bot or machine changed/i);
  assert.equal(harness.experimental_hostRpcCalls.length, 0);
});

test('a changed account session blocks reads and sends until the thread is reattached', async t => {
  const { rpc, sends, state, harness } = await setup(t);
  const linked = { threadId: 'thr_rotated', botId: a.id };
  await rpc('attach', linked);
  state.scope = 'scope-rotated';
  await assert.rejects(rpc('send', { ...linked, text: 'wrong account' }), /account or session changed/);
  await assert.rejects(rpc('transcript', linked), /account or session changed/);
  assert.deepEqual(sends, []);
  await rpc('attach', linked);
  await harness.behavior.setSettings({sendPermission:'always',returnReplies:'never'});
  assert.deepEqual(await rpc('send', { ...linked, text: 'now attached' }), { delivery: 'unknown' });
  assert.equal(sends.length, 1);
});

test('panel review defaults to ask: cancel sends nothing; approval delivers exactly once', async t => {
  const {rpc,harness,sends}=await setup(t);
  const linked={threadId:'thr_manual',botId:a.id};
  await rpc('attach',linked);
  for(const approve of [false,true]){
    const pending=rpc('send',{...linked,text:'panel draft'});
    await new Promise(resolve=>setImmediate(resolve));
    const [form]=harness.pendingInteractions;
    assert.equal(form.payload.askReply,true);
    assert.deepEqual(sends,[]);
    if(approve)harness.submitInteraction(form.id,'send-once');else harness.cancelInteraction(form.id);
    assert.equal((await pending).delivery,approve?'unknown':'cancelled');
  }
  assert.deepEqual(sends,[{botId:a.id,text:'panel draft'}]);
});

test('Always send skips agent review but not target checks; switching back takes effect immediately', async t=>{
  const {rpc,harness,sends}=await setup(t);
  const ctx={threadId:'thr_mode'};
  await rpc('attach',{...ctx,botId:a.id});
  const request=(botId)=>harness.behavior.callAgentTool('grok_request_linked_send',{botId,text:'one request'},ctx);
  await harness.behavior.setSettings({sendPermission:'always',returnReplies:'never'});
  await assert.rejects(request(b.id));
  assert.match(await request(a.id),/Delivery unknown/i);
  assert.equal(harness.pendingInteractions.length,0);
  await harness.behavior.setSettings({sendPermission:'ask'});
  const pending=request(a.id);
  await new Promise(resolve=>setImmediate(resolve));
  harness.cancelInteraction(harness.pendingInteractions[0].id);
  assert.equal(await pending,'Not sent.');
  assert.deepEqual(sends,[{botId:a.id,text:'one request'}]);
});

test('reply mode steer sends an interrupt instruction with an auto fallback', async t=>{
  const {rpc,harness,sends}=await setup(t,{receipt:{delivery:'accepted'}});
  await harness.behavior.setSettings({sendPermission:'always',returnReplies:'always',replyMode:'steer'});
  const linked={threadId:'thr_steer',botId:a.id};
  await rpc('attach',linked);
  await rpc('send',{...linked,text:'go'});
  assert.equal(sends.length,1);
  assert.match(sends[0].text,/--mode steer --message-file -/);
  assert.match(sends[0].text,/--mode auto/);
  assert.doesNotMatch(sends[0].text,/--mode queue/);
});

test('always return addresses each panel or agent request to its own thread with a distinct reply reference',async t=>{
  const {rpc,harness,sends,state}=await setup(t,{receipt:{delivery:'accepted'}});
  await harness.behavior.setSettings({sendPermission:'always',returnReplies:'always'});
  for(const threadId of ['thr_panel','thr_agent'])await rpc('attach',{threadId,botId:a.id});
  await rpc('send',{threadId:'thr_panel',botId:a.id,text:'Panel'});
  await harness.behavior.callAgentTool('grok_request_linked_send',{botId:a.id,text:'Agent'},{threadId:'thr_agent'});
  assert.match(sends[0].text,/^bb thread tell thr_panel --mode queue --message-file -$/m);
  assert.match(sends[1].text,/^bb thread tell thr_agent --mode queue --message-file -$/m);
  const refs=sends.map(m=>m.text.match(/Grok Bot reply ([\da-f-]{36}):/)[1]);
  assert.notEqual(refs[0],refs[1]);
  assert.equal(state.hostCalls.includes('transcript'),false);
  assert.equal(harness.pendingInteractions.length,0);
});
