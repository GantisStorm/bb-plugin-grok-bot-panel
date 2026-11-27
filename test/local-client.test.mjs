import assert from 'node:assert/strict';
import test from 'node:test';
import { createCipheriv, pbkdf2Sync } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// The donor reads the real HOME, so the fixture app-data directory replaces it
// before the client module is loaded.
const home = mkdtempSync(join(tmpdir(), 'grok-panel-home-'));
process.env.HOME = home;
process.env.GROK_BOT_TEST = '1';
process.env.CURSOR_API_BASE_URL = 'http://127.0.0.1:9';
delete process.env.GROK_BOT_GATEWAY_URL;
delete process.env.GROK_BOT_GATEWAY_TOKEN;
delete process.env.CURSOR_ACCESS_TOKEN;
assert.equal(homedir(), home);

const appData = join(home, 'Library/Application Support/Grok Bot');
mkdirSync(appData, { recursive: true });

const password = 'fixture-keychain-password';
const key = pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
function encrypt(text) {
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 32));
  return Buffer.concat([Buffer.from('v10'), cipher.update(text), cipher.final()]).toString('base64');
}
function writeSession(activeKey = 'acct-one') {
  writeFileSync(join(appData, 'sand-secrets.json'), JSON.stringify({
    version: 1,
    'cursor-accounts': JSON.stringify({
      active: activeKey,
      accounts: { 'acct-one': { 'cursor-access-token': encrypt('access-fixture') }, 'acct-two': { 'cursor-access-token': encrypt('other-fixture') } },
    }),
  }));
  writeFileSync(join(appData, 'gateway-descriptor.json'), JSON.stringify({
    version: 1,
    encrypted: encrypt(JSON.stringify({ baseUrl: 'http://127.0.0.1:9', token: 'gateway-fixture', headers: {} })),
  }));
}
writeSession();

const a = 'ec0b307b-ba88-4bac-81f4-cfc4d7258810';
const group = '3a6f2a55-1111-4111-8111-111111111111';
let nonce = null;
let delivery = 'ACCEPTED_BOX';
const seen = [];
let presence = {};
let approvalBody = null;

globalThis.fetch = async (url, options = {}) => {
  const path = new URL(url).pathname;
  const body = JSON.parse(options.body ?? '{}');
  seen.push(path);
  const json = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  switch (path) {
    case '/api/listAgents':
      return json({ agents: [{ id: a, name: 'Research', ...presence }, { id: group, name: 'Team', memberIds: ['m'] }] });
    case '/aiserver.v1.GrokBotService/ListGrokBotAgents':
      return json({ agents: [{ agentId: a, name: 'Research · Papers', kind: 1 }] });
    case '/aiserver.v1.GrokBotService/ListDeletedGrokBotAgentIds':
      return json({ agentIds: [] });
    case '/aiserver.v1.GrokBotService/SendGrokBotUserMessage':
      nonce = body.messageId;
      assert.equal(body.text, 'hello');
      return json({ delivery });
    case '/aiserver.v1.GrokBotService/ResolveGrokBotAutoReviewApproval':
      approvalBody = body;
      return json({});
    case '/aiserver.v1.DashboardService/GetSandUsageStatus':
      return json({ usagePercent: 5.655471289274106, nextResetTimestampUtc: '2026-12-03T00:56:43.021Z', grokPlanLabel: 'Ultra', hasAvailableUsage: true, unifiedBillingUrl: { url: 'https://cursor.com/dashboard/billing' } });
    case '/aiserver.v1.GrokBotService/ListGrokBotTranscriptEntries': {
      const entry = { id: 'entry-1', clientNonce: nonce, role: 'user', text: 'hello' };
      return json({ entries: [{ seq: '1', body: Buffer.from(JSON.stringify(entry)).toString('base64') }] });
    }
    default:
      throw new Error('unexpected route ' + path);
  }
};

const { connect, bots, entries, send, usage, respondApproval } = await import('../local/client.ts');
// Inject the fixture keychain password; the real lookup would hit macOS Keychain.
const connectFixture = () => connect({ appSessionOptions: { getKeychainPassword: () => password } });

test('the desktop session is decrypted without EnsureSandBox and the backend roster splits a title', async () => {
  const session = await connectFixture();
  assert.equal(session.gatewayToken, 'gateway-fixture');
  assert.equal(seen.includes('/aiserver.v1.GrokBotService/EnsureSandBox'), false);
  assert.deepEqual(await bots(session), [{ id: a, name: 'Research', kind: 'bot', title: 'Papers' }]);
});

test('a positive acknowledgement completes a send without reading the transcript', async () => {
  const session = await connectFixture();
  const receipt = await send(session, a, 'hello');
  assert.deepEqual(receipt, { delivery: 'accepted' });
  assert.equal(seen.includes('/aiserver.v1.GrokBotService/ListGrokBotTranscriptEntries'),false);
  assert.ok(seen.includes('/aiserver.v1.GrokBotService/SendGrokBotUserMessage'));
});

test('a refused delivery is an error, never a silent accept', async () => {
  delivery = 'REFUSED';
  const session = await connectFixture();
  await assert.rejects(send(session, a, 'hello'), /refused/i);
  delivery = 'ACCEPTED_BOX';
});

test('usage reports the account weekly percent, plan and reset',async()=>{
  const session=await connectFixture();
  assert.deepEqual(await usage(session),{percent:5.655471289274106,resetsAt:'2026-12-03T00:56:43.021Z',plan:'Ultra',billingUrl:'https://cursor.com/dashboard/billing'});
});

test('an approval answer carries the desktop resolution and platform',async()=>{
  const session=await connectFixture();
  assert.deepEqual(await respondApproval(session,a,{entryId:'e1',requestId:'r1',kind:'auto-review-approval',decision:'accept'}),{delivered:true});
  assert.deepEqual({agentId:approvalBody.agentId,requestId:approvalBody.requestId,resolution:approvalBody.resolution,platform:approvalBody.approvalPlatform},{agentId:a,requestId:'r1',resolution:1,platform:'desktop'});
  await respondApproval(session,a,{entryId:'e1',requestId:'r1',kind:'auto-review-approval',decision:'decline'});
  assert.equal(approvalBody.resolution,2);
});

test('an account switch refuses reads instead of reusing the old credentials',async()=>{
  const session = await connectFixture();
  const before = await bots(session);
  assert.equal(before.length, 1);
  writeSession('acct-two');
  await assert.rejects(entries(session, a, 10), /active account changed|No matching active account/);
  writeSession();
});

test('transcript reports only explicit Bot activity, not private thinking content or a guess from the last message',async()=>{
  const session=await connectFixture();
  try {
    for(const [fields,expected] of [
      [{currentActivity:{kind:'thinking',detail:'private'}},'thinking'],
      [{isRunning:true},'working'],[{isComposingMessage:true},'typing'],
      [{isRunning:true,awaitingUserResponse:{kind:'approval'}},'needs-input'],
      [{isRunning:false},null],[{},null],
    ]){
      presence=fields;
      const snapshot=await entries(session,a,10);
      assert.equal(snapshot.activity,expected);
      assert.equal(JSON.stringify(snapshot).includes('private'),false);
    }
  } finally {presence={};}
});
