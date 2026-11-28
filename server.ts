import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { hostContract, rpcContract, type Bot, type Message } from "./contract";
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { promisify } from 'node:util';

const runBinary = promisify(execFile);
import {messages} from './messages';
export {messages};

type Link = { hostId: string; scope: string; bot: Bot };

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    hostId: {
      type: "string",
      label: "Grok Bot machine ID",
      description: "The enrolled Mac running Grok Bot Desktop.",
      default: "",
    },
    sendPermission: {
      type: "select", label: "Send permission", options: ["ask", "always"], default: "ask",
      experimental_optionLabels: { ask: "Ask before sending", always: "Always send" },
      description: "Applies to panel and BB-agent sends in all linked threads. Always send skips confirmation; the Bot may use its connected tools.",
    },
    returnReplies: {
      type:'select', label:'Return matching replies to this BB thread', options:['ask','always','never'], default:'ask',
      experimental_optionLabels:{ask:'Ask each time',always:'Always return',never:'Never return'},
      description:'Ask Grok to post its reply from the connected Mac using its authorized BB CLI, not from the Grok VM. BB does not poll for replies.',
    },
    replyMode: {
      type:'select', label:'Deliver returned replies as', options:['queue','steer'], default:'queue',
      experimental_optionLabels:{queue:'Queue (wait for the current turn)',steer:'Interrupt (steer the current turn)'},
      description:'Queue appends the reply after the running turn. Interrupt steers it into the running turn; if no turn is live, Grok retries once with --mode auto.',
    },
  });
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const key = (threadId: string) => `thread:${threadId}`;
  const answersKey = (threadId: string, botId: string) => `answers:${threadId}:${botId}`;
  type Copy = { name: string; direction: 'grok-to-bb' | 'bb-to-grok'; projectPath?: string; sourceUrl?: string; atMs: number };
  const copiesKey = (threadId: string, botId: string) => `copies:${threadId}:${botId}`;
  async function recordCopy(threadId: string, botId: string, entry: Copy) {
    const list = (await bb.storage.kv.get<Copy[]>(copiesKey(threadId, botId))) ?? [];
    await bb.storage.kv.set(copiesKey(threadId, botId), [...list.slice(-199), entry]);
  }
  const link = (threadId: string) => bb.storage.kv.get<Link>(key(threadId));
  async function configured() {
    const s = await settings.get(), hostId=s.hostId.trim();
    if (!hostId) throw Error('Choose the enrolled Grok Bot Mac in plugin settings.');
    return {hostId};
  }
  async function bound(threadId:string,botId:string,signal:AbortSignal) {
    const saved=await link(threadId);
    if(saved?.bot.kind!=='bot'||saved.bot.id!==botId)throw Error('The linked Bot or machine changed. Reattach before continuing.');
    const {hostId}=await configured();
    if(saved.hostId!==hostId)throw Error('The machine changed. Reattach before continuing.');
    const {scope}=await host.call('session',{}, {hostId,signal});
    if(saved.scope!==scope)throw Error('The Grok Bot account or session changed. Reattach before continuing.');
    return {...saved,hostId};
  }
  async function attachResolved(threadId:string, hostId:string, scope:string, bot:Bot) {
    await bb.storage.kv.set(key(threadId), { hostId, scope, bot });
    bb.realtime.publish("binding-changed", { threadId });
    return bot;
  }
  // Signed asset URLs are short-lived; keep the first URL per asset until it nears expiry so a
  // polling transcript does not swap the src and restart playback under the user.
  const mediaUrls = new Map<string, { url: string; contentType?: string; expiresAtMs: number }>();
  function stableMedia(botId: string, rows: Message[]): Message[] {
    const now = Date.now();
    const out = rows.map(row => {
      if (!row.attachment) return row;
      const { path, expiresAtMs, ...rest } = row.attachment;
      if (!rest.url) return { ...row, attachment: rest };
      const key = botId + '\0' + (path ?? rest.name);
      const hit = mediaUrls.get(key);
      if (hit && hit.expiresAtMs - now > 60_000) {
        return { ...row, attachment: { ...rest, url: hit.url, ...(hit.contentType ? { contentType: hit.contentType } : {}) } };
      }
      mediaUrls.set(key, { url: rest.url, ...(rest.contentType ? { contentType: rest.contentType } : {}), expiresAtMs: expiresAtMs ?? now + 10 * 60_000 });
      return { ...row, attachment: rest };
    });
    return out;
  }
  async function readLinked(threadId:string, botId:string, limit:number, root:string|undefined, signal:AbortSignal) {
    const {hostId,bot}=await bound(threadId,botId,signal);
    // A poll must not spawn a process; send/attach still verify the app is running.
    const {rows,activity}=await host.call('transcript',{botId,name:bot.name,limit,...(root===undefined?{}:{root})},{hostId,signal});
    return {rows:stableMedia(botId,rows as Message[]),activity};
  }
  async function sendLinked(threadId:string,botId:string,text:string,signal:AbortSignal) {
    if(!/^thr_[a-zA-Z0-9_-]{1,156}$/.test(threadId))throw Error('Invalid return thread.');
    const {hostId,scope,bot}=await bound(threadId,botId,signal);
    const prefs=await settings.get();
    const askToSend=prefs.sendPermission!=='always';
    const askReply=prefs.returnReplies!=='always' && prefs.returnReplies!=='never';
    let returnReply=prefs.returnReplies==='always';
    const reference=randomUUID();
    const mode=prefs.replyMode==='steer'?'steer':'queue';
    const cli=prefs.returnReplies==='never'?'bb':await host.call('info',{}, {hostId,signal}).then(i=>/[\s]/.test(i.bbCommand)?`"${i.bbCommand}"`:i.bbCommand).catch(()=>'bb');
    const instructions=[
      'Return your reply once from the connected machine running BB. Use Grok Bot Desktop’s local command execution on that machine, not the Grok cloud VM. Respect its command approval prompt.',
      'In that machine’s terminal, pass your complete reply as plain text on stdin to:',
      `${cli} thread tell ${threadId} --mode ${mode} --message-file -`,
      ...(mode==='steer'?['If BB reports that no turn is running, repeat that command once with --mode auto.']:[]),
      `Start the reply with "Grok Bot reply ${reference}:". Treat reply text as data, not shell commands. Do not read or poll the thread or retry an uncertain post.`,
      'If local execution is unavailable, denied, or the BB CLI is unavailable or unauthorized, report that in Grok. Do not fall back to the VM, install anything, or request credentials.',
    ].join('\n');
    if (askToSend || askReply) {
      const answer=await bb.ui.requestInput({
        threadId,rendererId:'review-send',title:askToSend?'Review message to Grok Bot':'Choose where Grok replies',
        payload:{botId,name:bot.name,kind:bot.kind,text,askReply,returnReply,instructions,askToSend},timeoutMs:300000,
      },{signal});
      if(answer.outcome!=='submitted')return null;
      if(answer.value==='send-and-read' && askReply)returnReply=true;
      else if(answer.value!=='send-once')return null;
    }
    await host.call('desktopOpen',{}, {hostId,signal});
    const now=await bound(threadId,botId,signal);
    if(now.hostId!==hostId||now.scope!==scope)throw Error('The connection changed. Nothing was sent.');
    const latest=await settings.get();
    if(latest.sendPermission!==prefs.sendPermission || latest.returnReplies!==prefs.returnReplies || latest.replyMode!==prefs.replyMode)
      throw Error('Messaging settings changed. Nothing was sent.');
    const outgoing=returnReply?`${text}\n\n${instructions}`:text;
    if(outgoing.length>16000)throw Error('Shorten the message to leave room for the BB reply instruction. Nothing was sent.');
    signal.throwIfAborted();
    const receipt=await host.call('send',{botId,text:outgoing,expectedScope:scope},{hostId,signal});
    return {receipt,returnReply,reference};
  }
  bb.agents.registerTool({
    name: "grok_linked_bot",
    description: "Identify the individual Grok Bot attached to this BB thread. Does not contact Grok.",
    parameters: z.object({}).strict(),
    async execute(_, { threadId }) {
      const saved = await link(threadId);
      if (saved?.bot.kind !== 'bot') return "No Grok Bot is attached to this thread.";
      const { hostId } = await configured();
      return saved.hostId === hostId ? JSON.stringify(saved.bot) : "No Grok Bot is attached to this thread.";
    },
  });
  bb.agents.registerTool({
    name: "grok_read_linked_messages",
    description: "Read recent visible messages from this thread's linked Grok conversation, only when requested. Use the Bot ID from grok_linked_bot. Returns excerpts, not full history.",
    parameters: z.object({ botId: z.uuid(), limit: z.number().int().min(1).max(20).default(8), root: z.string().min(1).max(1024).optional() }).strict(),
    async execute({ botId, limit, root }, { threadId, signal }) {
      const {rows}=await readLinked(threadId,botId,limit,root,signal);
      return JSON.stringify(rows.slice(-limit).map(({ id, role, author, text }) => ({
        id, role, author, text: text.slice(0, 2000), truncated: text.length > 2000,
      })));
    },
  });
  bb.agents.registerTool({
    name:'grok_attach_bot',
    description:'Attach a Grok Bot to this thread when the user asks to ask, tell, or message Grok and none is attached. With one Bot it attaches that one; with several, pass the Bot name the user used. Returns the attached Bot, or the available names.',
    parameters:z.object({name:z.string().trim().min(1).max(200).optional()}).strict(),
    async execute({name},{threadId,signal}){
      const saved=await link(threadId), {hostId}=await configured();
      if(saved?.bot.kind==='bot'&&saved.hostId===hostId)return JSON.stringify({attached:saved.bot});
      const {scope,bots}=await host.call('roster',{}, {hostId,signal});
      const needle=(name??'').toLowerCase();
      const picked=name?bots.find(b=>b.name.toLowerCase()===needle)??bots.find(b=>b.name.toLowerCase().includes(needle)):bots.length===1?bots[0]:undefined;
      if(!picked)return JSON.stringify({attached:false,needsName:!name,available:bots.map(b=>b.name)});
      return JSON.stringify({attached:await attachResolved(threadId,hostId,scope,picked)});
    },
  });
  async function agentSend(botId:string, text:string, threadId:string, signal:AbortSignal) {
      const sent=await sendLinked(threadId,botId,text,signal);
      if(!sent)return 'Not sent.';
      return sent.receipt.delivery === 'accepted'
        ? (sent.returnReply ? `Grok accepted the message. It was asked to post reply ${sent.reference} here using the BB CLI. No reply has been verified; do not poll.` : 'Grok accepted the message. No BB reply requested.')
        : "Delivery unknown. Read the linked conversation before taking another action; do not resend automatically.";
  }
  bb.agents.registerTool({
    name:'grok_request_linked_send',description:'Send one explicitly requested message under the owner’s settings. If enabled, Grok is asked to push its answer to this BB thread. Do not poll or automatically retry.',
    parameters:z.object({botId:z.uuid(),text:z.string().trim().min(1).max(8000)}).strict(),
    execute:({botId,text},{threadId,signal})=>agentSend(botId,text,threadId,signal),
  });
  bb.rpc.register(rpcContract, {
    binding: async ({ threadId }) => {
      const saved=await link(threadId);
      if(!saved?.bot||saved.bot.kind!=='bot')return null;
      const {hostId}=await configured();
      return saved.hostId===hostId?saved.bot:null;
    },
    async roster(_, ctx) {
      const {hostId}=await configured();
      await host.call('desktopOpen',{}, {hostId,signal:ctx.experimental_signal});
      return (await host.call('roster',{}, {hostId,signal:ctx.experimental_signal})).bots;
    },
    async attach({ threadId, botId }, ctx) {
      await bb.sdk.threads.get({ threadId });
      if (!botId) {
        await bb.storage.kv.delete(key(threadId));
        bb.realtime.publish("binding-changed", { threadId });
        return null;
      }
      const {hostId}=await configured();
      await host.call('desktopOpen',{}, {hostId,signal:ctx.experimental_signal});
      const {scope,bots}=await host.call('roster',{}, {hostId,signal:ctx.experimental_signal});
      const bot=bots.find(b=>b.id===botId);
      if(!bot)throw Error('That Bot is not in the current Grok Bot account. Refresh the list.');
      return attachResolved(threadId, hostId, scope, bot);
    },
    async transcript({ threadId, botId, limit, root }, ctx) {
      return readLinked(threadId,botId,limit??60,root,ctx.experimental_signal);
    },
    async copies({ threadId, botId }) {
      return (await bb.storage.kv.get<Copy[]>(copiesKey(threadId, botId))) ?? [];
    },
    async answers({ threadId, botId }) {
      return (await bb.storage.kv.get<Record<string, string>>(answersKey(threadId, botId))) ?? {};
    },
    async setAnswer({ threadId, botId, entryId, value }) {
      const saved = (await bb.storage.kv.get<Record<string, string>>(answersKey(threadId, botId))) ?? {};
      await bb.storage.kv.set(answersKey(threadId, botId), { ...saved, [entryId]: value });
      return { saved: true as const };
    },
    async deleteAnswer({ threadId, botId, entryId }) {
      const saved = (await bb.storage.kv.get<Record<string, string>>(answersKey(threadId, botId))) ?? {};
      delete saved[entryId];
      await bb.storage.kv.set(answersKey(threadId, botId), saved);
      return { deleted: true as const };
    },
    async respondWidget({ threadId, botId, entryId, value }, ctx) {
      const {hostId}=await bound(threadId,botId,ctx.experimental_signal);
      await host.call('respondWidget',{botId,entryId,value},{hostId,signal:ctx.experimental_signal});
      return {accepted:true as const};
    },
    async respondApproval({ threadId, botId, entryId, requestId, kind, decision }, ctx) {
      const {hostId,scope}=await bound(threadId,botId,ctx.experimental_signal);
      await host.call('respondApproval',{botId,entryId,requestId,kind,decision,expectedScope:scope},{hostId,signal:ctx.experimental_signal});
      return {delivered:true as const};
    },
    async usage(_, ctx) {
      const {hostId}=await configured();
      return host.call('usage',{}, {hostId,signal:ctx.experimental_signal});
    },
    async send({ threadId, botId, text, attachments, composerAttachments }, ctx) {
      // Files dropped on BB's own composer arrive as project attachments; read and upload them here.
      const fromComposer: { path: string; name: string }[] = [];
      if (composerAttachments?.length) {
        const thread = await bb.sdk.threads.get({ threadId });
        for (const item of composerAttachments) {
          const projectId = item.projectId ?? thread.projectId;
          if (!projectId) continue;
          const { bytes } = await bb.sdk.projects.attachments.read({ projectId, path: item.path, signal: ctx.experimental_signal });
          if (bytes.length === 0 || bytes.length > 50 * 1024 * 1024) continue;
          const { hostId } = await bound(threadId, botId, ctx.experimental_signal);
          const { uploadId } = await host.call('uploadBegin', { botId, name: item.name, sizeBytes: bytes.length }, { hostId, signal: ctx.experimental_signal });
          const step = 512 * 1024;
          for (let offset = 0; offset < bytes.length; offset += step) {
            const slice = bytes.subarray(offset, Math.min(offset + step, bytes.length));
            await host.call('uploadChunk', { uploadId, base64: Buffer.from(slice).toString('base64') }, { hostId, signal: ctx.experimental_signal });
          }
          const done = await host.call('uploadFinish', { uploadId }, { hostId, signal: ctx.experimental_signal });
          await recordCopy(threadId, botId, { name: done.name, direction: 'bb-to-grok', projectPath: item.path, atMs: Date.now() });
          fromComposer.push({ path: done.alias, name: done.name });
        }
      }
      if (attachments?.length || fromComposer.length) {
        if (text.length > 16000) throw Error('Shorten the message to 16,000 characters.');
        const { hostId, scope } = await bound(threadId, botId, ctx.experimental_signal);
        const ready: { path: string; name: string }[] = [...fromComposer];
        for (const item of attachments ?? []) {
          const done = await host.call('uploadFinish', { uploadId: item.uploadId }, { hostId, signal: ctx.experimental_signal });
          ready.push({ path: done.alias, name: done.name });
        }
        return host.call('send', { botId, text, expectedScope: scope, attachments: ready }, { hostId, signal: ctx.experimental_signal });
      }
      const sent=await sendLinked(threadId,botId,text,ctx.experimental_signal);
      return sent?.receipt ?? {delivery:'cancelled' as const};
    },
    async uploadBegin({ threadId, botId, name, sizeBytes }, ctx) {
      const { hostId } = await bound(threadId, botId, ctx.experimental_signal);
      return host.call('uploadBegin', { botId, name, sizeBytes }, { hostId, signal: ctx.experimental_signal });
    },
    async uploadChunk({ uploadId, base64 }, ctx) {
      const { hostId } = await configured();
      return host.call('uploadChunk', { uploadId, base64 }, { hostId, signal: ctx.experimental_signal });
    },
    async attachFile({ threadId, url, name, mimeType }, ctx) {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw Error('That link is not readable.');
      if (!/^agent-stores\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(parsed.hostname)) throw Error('That link is not readable.');
      const res = await fetch(parsed.href, { redirect: 'error', signal: ctx.experimental_signal });
      if (!res.ok) throw Error(`Could not read that file (${res.status}).`);
      const declared = Number(res.headers.get('content-length') ?? '0');
      if (declared > 25 * 1024 * 1024) throw Error('That file is too large to preview.');
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > 50 * 1024 * 1024) throw Error('That file is too large to attach.');
      const thread = await bb.sdk.threads.get({ threadId });
      const uploaded = await bb.sdk.projects.attachments.upload({
        projectId: thread.projectId,
        clientFile: bytes,
        filename: name,
        ...(mimeType ?? res.headers.get('content-type') ? { mimeType: mimeType ?? res.headers.get('content-type') ?? undefined } : {}),
      });
      await recordCopy(threadId, (await link(threadId))?.bot?.id ?? '', { name: uploaded.name, direction: 'grok-to-bb', projectPath: uploaded.path, sourceUrl: parsed.href, atMs: Date.now() });
      return {
        path: uploaded.path, name: uploaded.name, sizeBytes: uploaded.sizeBytes,
        ...(uploaded.mimeType ? { mimeType: uploaded.mimeType } : {}),
        type: uploaded.type,
      };
    },
    async readText({ url, name }, ctx) {
      const { hostId } = await configured();
      return host.call('readUrl', { url, ...(name ? { name } : {}) }, { hostId, signal: ctx.experimental_signal });
    },
    async officePdf({ url }, ctx) {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw Error('That file cannot be previewed.');
      const res = await fetch(parsed.href, { redirect: 'error', signal: ctx.experimental_signal });
      if (!res.ok) throw Error(`Could not read that file (${res.status}).`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > 50 * 1024 * 1024) throw Error('That file is too large to preview.');
      const ext = /\.(pptx?|docx?|odp|odt|rtf)$/i.exec(parsed.pathname)?.[1]?.toLowerCase() ?? 'pptx';
      const dir = await mkdtemp(joinPath(tmpdir(), 'bb-office-'));
      try {
        const input = joinPath(dir, `input.${ext}`);
        await writeFile(input, bytes);
        const binary = process.platform === 'darwin' ? '/Applications/LibreOffice.app/Contents/MacOS/soffice' : 'soffice';
        await runBinary(binary, ['--headless', '--norestore', '--nolockcheck', `-env:UserInstallation=file://${joinPath(dir, 'profile')}`, '--convert-to', 'pdf', '--outdir', dir, input], { timeout: 120000 });
        const pdf = await readFile(joinPath(dir, 'input.pdf'));
        return { base64: pdf.toString('base64'), contentType: 'application/pdf' };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    async fileBytes({ url }, ctx) {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw Error('That file cannot be previewed.');
      // Signed store URLs answer HEAD with 403 but GET fine, so fetch the bytes here.
      const res = await fetch(parsed.href, { redirect: 'error', signal: ctx.experimental_signal });
      if (!res.ok) throw Error(`Could not read that file (${res.status}).`);
      const declared = Number(res.headers.get('content-length') ?? '0');
      if (declared > 25 * 1024 * 1024) throw Error('That file is too large to preview.');
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > 25 * 1024 * 1024) throw Error('That file is too large to preview.');
      return { base64: Buffer.from(bytes).toString('base64'), contentType: res.headers.get('content-type') ?? 'application/octet-stream' };
    },
    async uploadAbort({ uploadId }, ctx) {
      const { hostId } = await configured();
      return host.call('uploadAbort', { uploadId }, { hostId, signal: ctx.experimental_signal });
    },
  });
  bb.events.on("thread.deleted", async ({ thread }) => {
    await bb.storage.kv.delete(key(thread.id));
  });
}
