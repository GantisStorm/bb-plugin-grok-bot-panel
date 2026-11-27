import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { platform } from 'node:os';
import { experimental_defineHostEntry } from '@get-bb/plugin-sdk';
import { hostContract, type Bot } from './contract';
import { connect, scopeOf, bots, entries, send, usage, respondApproval, type Session } from './local/client';
import { messages } from './messages';
import { grokBotActiveAccountKey, grokBotGatewayDescriptorPath } from './local/donor/app-session.js';

function run(bin: string, args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { signal, timeout: 4000, maxBuffer: 8192, encoding: 'utf8' },
      (err, stdout) => err ? reject(err) : resolve(String(stdout)));
  });
}

// Desktop presence differs per OS: Launch Services on macOS, tasklist on Windows, pgrep on Linux.
async function requireDesktop(signal: AbortSignal): Promise<void> {
  const os = platform();
  let running = false;
  try {
    if (os === 'darwin') {
      const out = await run('/usr/bin/lsappinfo', ['find', 'bundleid=com.anysphere.sand'], signal);
      running = /^ASN:0x[\da-f]+-0x[\da-f]+/im.test(out);
    } else if (os === 'win32') {
      for (const name of ['Grok Bot.exe', 'GrokBot.exe']) {
        const out = await run('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'], signal).catch(() => '');
        if (new RegExp(`"?${name.replace('.', '\\.')}"?`, 'i').test(out) && !/no tasks are running/i.test(out)) { running = true; break; }
      }
    } else {
      const out = await run('pgrep', ['-fl', 'Grok Bot'], signal).catch(() => '');
      running = Boolean(out.trim());
    }
  } catch {
    if (signal.aborted) throw signal.reason;
  }
  if (signal.aborted) throw signal.reason;
  if (!running) throw new Error('Open the Grok Bot desktop app on the configured machine, then retry.');
}

let cachedBb: string | null = null;
async function bbCommand(): Promise<string> {
  if (cachedBb) return cachedBb;
  const env = (process.env.BB_CLI || '').trim();
  if (env) return (cachedBb = env);
  const finder = platform() === 'win32' ? 'where' : 'which';
  const out = await run(finder, ['bb'], AbortSignal.timeout(3000)).catch(() => '');
  const first = out.split(/\r?\n/).map(line => line.trim()).find(Boolean);
  return (cachedBb = first || 'bb');
}

// Cheap local fingerprint of the desktop session. A changed account or a rewritten
// descriptor drops the cached route instead of reusing stale credentials.
function fingerprint(): string {
  let account = '';
  try { account = grokBotActiveAccountKey() ?? ''; } catch { account = '!'; }
  let descriptor = '';
  try { const s = statSync(grokBotGatewayDescriptorPath()); descriptor = `${s.mtimeMs}:${s.size}`; } catch { /* no descriptor */ }
  return account + '\0' + descriptor;
}

let cache: { key: string; scope: string; session: Session } | null = null;
let rosterCache: { key: string; scope: string; bots: Bot[]; at: number } | null = null;

async function current(signal: AbortSignal) {
  const key = fingerprint();
  if (cache?.key === key) return cache;
  const session = await connect({ signal });
  cache = { key, scope: scopeOf(session), session };
  return cache;
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    async desktopOpen(_, { signal }) { await requireDesktop(signal); return true as const; },
    // Deep link registered by the app (Info.plist: grokbot, sand); its router uses /agents/<id>.
    async openAgent({ botId }, { signal }) {
      const url = `grokbot://app/v1/agents/${encodeURIComponent(botId)}`;
      const os = platform();
      const [bin, ...args] = os === 'darwin' ? ['/usr/bin/open', url]
        : os === 'win32' ? ['cmd.exe', '/c', 'start', '', url]
        : ['xdg-open', url];
      await run(bin, args, signal);
      return true as const;
    },
    async info() { return { platform: platform(), bbCommand: await bbCommand() }; },
    async session(_, { signal }) { return { scope: (await current(signal)).scope }; },
    async roster(_, { signal }) {
      const { key, scope, session } = await current(signal);
      if (rosterCache?.key === key && Date.now() - rosterCache.at < 10000) return { scope: rosterCache.scope, bots: rosterCache.bots };
      const list = await bots(session, signal);
      rosterCache = { key, scope, bots: list, at: Date.now() };
      return { scope, bots: list };
    },
    async transcript({ botId, name, limit, root }, { signal }) {
      const { session } = await current(signal);
      const { entries: raw, activity } = await entries(session, botId, limit ?? 200, root, signal);
      return { rows: messages({ target: { name }, transcript: { entries: raw } }), activity };
    },
    async usage(_, { signal }) {
      const { session } = await current(signal);
      return usage(session);
    },
    async respondApproval({ botId, entryId, requestId, kind, decision, expectedScope }, { signal }) {
      const { session, scope } = await current(signal);
      if (scope !== expectedScope) throw Error('The Grok Bot session changed. Nothing was sent.');
      return respondApproval(session, botId, { entryId, requestId, kind, decision }, signal);
    },
    async send({ botId, text, expectedScope }, { signal }) {
      const { session,scope } = await current(signal);
      if(scope!==expectedScope)throw Error('The Grok Bot session changed. Nothing was sent.');
      return send(session, botId, text, signal);
    },
  },
});
