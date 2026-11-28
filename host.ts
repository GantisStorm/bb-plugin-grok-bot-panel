import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, statSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { experimental_defineHostEntry } from '@get-bb/plugin-sdk';
import { hostContract, type Bot } from './contract';
import { connect, scopeOf, bots, entries, send, usage, respondApproval, respondWidget, uploadAttachment, attachmentReads, type Session } from './local/client';
import { docxHtml, docxText, pptxHtml, xlsxHtml } from './local/office';
import { markdownHtml } from './local/markdown';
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

// Files staged from the panel live in the host temp dir until they finish uploading.
const uploads = new Map<string, { botId: string; name: string; file: string; sizeBytes: number; received: number }>();
// Signed asset URLs last 15 minutes. Reuse one until it is nearly stale; otherwise every
// transcript poll would swap the src and restart whatever the user is watching.
const mediaCache = new Map<string, { url: string; contentType?: string; expiresAtMs: number }>();
const stagedFile = (id: string) => join(tmpdir(), `grok-bot-panel-${id}`);

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    async desktopOpen(_, { signal }) { await requireDesktop(signal); return true as const; },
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
      const rows = messages({ target: { name }, transcript: { entries: raw } }) as (ReturnType<typeof messages>[number] & { attachment?: { path?: string } })[];
      const paths = [...new Set(rows.flatMap(row => row.attachment?.path ? [row.attachment.path] : []))];
      const now = Date.now();
      const fresh = paths.filter(path => {
        const hit = mediaCache.get(botId + '\0' + path);
        return !hit || (hit.expiresAtMs && hit.expiresAtMs - now < 60000);
      });
      if (fresh.length) {
        const resolved = await attachmentReads(session, botId, fresh, signal).catch(() => new Map());
        for (const [path, media] of resolved) {
          mediaCache.set(botId + '\0' + path, { url: media.url, ...(media.contentType ? { contentType: media.contentType } : {}), expiresAtMs: media.expiresAtMs ?? now + 10 * 60_000 });
        }
      }
      const media = new Map<string, { url: string; contentType?: string; expiresAtMs: number }>();
      for (const path of paths) {
        const hit = mediaCache.get(botId + '\0' + path);
        if (hit) media.set(path, { url: hit.url, ...(hit.contentType ? { contentType: hit.contentType } : {}), expiresAtMs: hit.expiresAtMs });
      }
      return {
        rows: rows.map(row => {
          if (!row.attachment?.path) return row;
          const { path, ...rest } = row.attachment;
          const hit = media.get(path);
          return { ...row, attachment: { ...rest, ...(hit ? { url: hit.url, expiresAtMs: hit.expiresAtMs, ...(hit.contentType ? { contentType: hit.contentType } : {}) } : {}) } };
        }),
        activity,
      };
    },
    async usage(_, { signal }) {
      const { session } = await current(signal);
      return usage(session);
    },
    async respondWidget({ botId, entryId, value }, { signal }) {
      const { session } = await current(signal);
      return respondWidget(session, botId, entryId, value, signal);
    },
    async respondApproval({ botId, entryId, requestId, kind, decision, expectedScope }, { signal }) {
      const { session, scope } = await current(signal);
      if (scope !== expectedScope) throw Error('The Grok Bot session changed. Nothing was sent.');
      return respondApproval(session, botId, { entryId, requestId, kind, decision }, signal);
    },
    async send({ botId, text, expectedScope, attachments }, { signal }) {
      const { session,scope } = await current(signal);
      if(scope!==expectedScope)throw Error('The Grok Bot session changed. Nothing was sent.');
      return send(session, botId, text, signal, attachments ?? []);
    },
    async uploadBegin({ botId, name, sizeBytes }) {
      const id = randomUUID().replaceAll('-', '');
      writeFileSync(stagedFile(id), new Uint8Array());
      uploads.set(id, { botId, name, file: stagedFile(id), sizeBytes, received: 0 });
      return { uploadId: id };
    },
    async uploadChunk({ uploadId, base64 }) {
      const staged = uploads.get(uploadId);
      if (!staged) throw new Error('That upload expired. Attach the file again.');
      const bytes = Buffer.from(base64, 'base64');
      if (bytes.length === 0 || staged.received + bytes.length > staged.sizeBytes) throw new Error('That upload is larger than declared.');
      appendFileSync(staged.file, bytes);
      staged.received += bytes.length;
      return { received: staged.received };
    },
    async uploadFinish({ uploadId }, { signal }) {
      const staged = uploads.get(uploadId);
      if (!staged) throw new Error('That upload expired. Attach the file again.');
      try {
        if (staged.received !== staged.sizeBytes) throw new Error('That upload did not finish. Attach the file again.');
        const { session } = await current(signal);
        const alias = await uploadAttachment(session, staged.botId, { name: staged.name, bytes: new Uint8Array(readFileSync(staged.file)) }, signal);
        return { alias, name: staged.name };
      } finally {
        uploads.delete(uploadId);
        rmSync(staged.file, { force: true });
      }
    },
    // The viewer needs text bodies without a browser CORS dance; only the asset store is allowed.
    async readUrl({ url, name }, { signal }) {
      let parsed: URL;
      try { parsed = new URL(url); } catch { throw new Error('That link is not readable.'); }
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('That link is not readable.');
      if (!/^agent-stores\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(parsed.hostname)) throw new Error('That link is not readable.');
      const limit = 200_000;
      const res = await fetch(parsed.href, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), headers: { Range: `bytes=0-${limit}` } });
      if (!res.ok) throw new Error(`Could not read that file (${res.status}).`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (/\.(xlsx|xlsm)$/i.test(name ?? url)) {
        try { return { text: '', truncated: false, format: 'xlsx' as const, html: xlsxHtml(bytes).slice(0, 600000) }; }
        catch (error) { throw new Error(error instanceof Error ? error.message : 'That XLSX could not be read.'); }
      }
      if (/\.pptx$/i.test(name ?? url)) {
        try { return { text: '', truncated: false, format: 'pptx' as const, html: pptxHtml(bytes).slice(0, 600000) }; }
        catch (error) { throw new Error(error instanceof Error ? error.message : 'That PPTX could not be read.'); }
      }
      if (/\.docx$/i.test(name ?? url)) {
        try { return { text: docxText(bytes).slice(0, 400000), truncated: false, format: 'docx' as const, html: docxHtml(bytes).slice(0, 600000) }; }
        catch (error) { throw new Error(error instanceof Error ? error.message : 'That DOCX could not be read.'); }
      }
      const slice = bytes.subarray(0, limit);
      const text = new TextDecoder('utf-8', { fatal: false }).decode(slice).replace(/\u0000/g, '');
      if (/\.(md|markdown)$/i.test(name ?? url)) return { text, truncated: bytes.length > limit, format: 'markdown' as const, html: markdownHtml(text).slice(0, 600000) };
      return { text, truncated: bytes.length > limit, format: 'text' as const };
    },
    async uploadAbort({ uploadId }) {
      const staged = uploads.get(uploadId);
      if (staged) { uploads.delete(uploadId); rmSync(staged.file, { force: true }); }
      return { aborted: true as const };
    },
  },
});
