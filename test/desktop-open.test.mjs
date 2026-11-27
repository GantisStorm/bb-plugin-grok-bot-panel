import assert from 'node:assert/strict';
import test from 'node:test';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {experimental_createHostEntryHarness} from '@get-bb/plugin-sdk/testing/host';
import host from '../dist/host.js';

test('desktop gate checks the running app without launching it or invoking a CLI', async t => {
  let open = false;
  const mock = t.mock.method(childProcess, 'execFile', (bin, args, options, cb) => {
    assert.equal(bin,'/usr/bin/lsappinfo');
    assert.deepEqual(args, ['find','bundleid=com.anysphere.sand']);
    cb(null,open ? 'ASN:0x0-0x100-"Grok_Bot":\n' : '\n','');
  });
  syncBuiltinESMExports();
  const harness = experimental_createHostEntryHarness(host);
  t.after(async () => {mock.mock.restore(); syncBuiltinESMExports(); await harness.experimental_dispose();});
  await assert.rejects(harness.experimental_call('desktopOpen',{}), /Open the Grok Bot desktop app/);
  open = true;
  assert.equal(await harness.experimental_call('desktopOpen',{}),true);
});

test('openAgent deep-links the Bot conversation in Grok Bot', async t => {
  const calls = [];
  const mock = t.mock.method(childProcess, 'execFile', (bin, args, options, cb) => {
    calls.push([bin, args]);
    cb(null, '', '');
  });
  syncBuiltinESMExports();
  const harness = experimental_createHostEntryHarness(host);
  t.after(async () => {mock.mock.restore(); syncBuiltinESMExports(); await harness.experimental_dispose();});
  const botId = 'cf9be42b-ba76-4313-9d7d-ef1780924f55';
  assert.equal(await harness.experimental_call('openAgent', {botId}), true);
  assert.deepEqual(calls.at(-1), ['/usr/bin/open', [`grokbot://app/v1/agents/${botId}`]]);
});
