import { z } from 'zod';
import type { Message } from './contract';
import { richContent } from './rich-content';
import { entryText } from './third-party/grok-bot-cli/entry-text';

const name = z.object({ name: z.string().optional() }).nullish();
const entry = z.object({ id: z.string(), kind: z.string().optional(), role: z.string().optional(), author: name, fromAgent: name, fromUser: name,
  reactions: z.array(z.object({ emoji: z.string(), by: z.string() })).optional(),
  file_path: z.string().optional(), file_name: z.string().optional(), width: z.number().optional(), height: z.number().optional(),
  requestId: z.string().min(1).max(1024).nullish(), content: z.unknown().optional(), text: z.unknown().optional(), prompt: z.unknown().optional(), message: z.unknown().optional(), preview: z.string().optional() });
const payload = z.object({ target: z.object({ name: z.string() }), transcript: z.object({ entries: z.array(z.unknown()) }) });
const str = (v: unknown, max: number) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
// Grok attachments point at the agent's own sandbox (file:///home/box/...), so the panel can
// name and describe them but cannot fetch the bytes; images still come through richContent.
function attachmentOf(m: Record<string, unknown> | null) {
  if (!m || (m.type !== 'attachment' && m.type !== 'video' && m.type !== 'audio' && m.type !== 'document')) return undefined;
  const name = str(m.file_name ?? m.filename ?? m.name, 200) ?? 'Attachment';
  const alt = str(m.alt ?? m.description, 1000);
  const path = str(m.url ?? m.content, 2048);
  const kind = m.type === 'video' || /\.(mp4|mov|webm|m4v)$/i.test(name) ? 'video'
    : m.type === 'audio' || /\.(mp3|wav|m4a|ogg|flac)$/i.test(name) ? 'audio'
    : /\.(png|jpe?g|gif|webp|avif)$/i.test(name) ? 'image' : 'file';
  return { name, kind, ...(alt ? { alt } : {}), ...(path ? { path } : {}) } as const;
}

export function messages(value: unknown): Message[] {
  const parsed = payload.safeParse(value);
  if (!parsed.success) throw Error('Unexpected Grok transcript format.');
  const botName = parsed.data.target.name;
  const out: Message[] = [];
  for (const raw of parsed.data.transcript.entries) {
    const result = entry.safeParse(raw);
    if (!result.success) continue;
    const e = result.data;
    // User uploads arrive as their own entry, batched with the prompt by clientNonce.
    if (e.kind === 'user-attachment') {
      const path = str(e.file_path, 2048), fileName = str(e.file_name, 200);
      if (!path) continue;
      const label = fileName ?? (path.split('/').pop() ?? 'Attachment');
      const kind = /\.(mp4|mov|webm|m4v)$/i.test(label) ? 'video'
        : /\.(mp3|wav|m4a|ogg|flac)$/i.test(label) ? 'audio'
        : /\.(png|jpe?g|gif|webp|avif)$/i.test(label) ? 'image' : 'file';
      out.push({ id: e.id, role: 'user', author: 'You', text: '', attachment: { name: label, kind, path } });
      continue;
    }
    if (e.kind && e.kind !== 'message' && e.kind !== 'send-message') continue;
    const role = e.kind === 'send-message' || e.fromAgent || e.role === 'assistant' ? 'bot' : e.role === 'user' ? 'user' : null;
    if (!role) continue;
    const nested = e.message && typeof e.message === 'object' ? e.message as Record<string, unknown> : null;

    // Approval cards stay actionable until the Bot settles them.
    const cardType = nested?.type;
    if (cardType === 'auto-review-approval' || cardType === 'local-tool-permission') {
      const card = (cardType === 'auto-review-approval' ? nested?.approval : nested?.ask) as Record<string, unknown> | undefined;
      const requestId = str(card?.requestId, 1024);
      if (card?.status === 'pending' && requestId) {
        const summary = str(card.summary ?? card.action ?? card.reason, 2000);
        const command = str(card.command, 2000);
        const detail = str(card.description ?? card.target, 4000);
        out.push({ id: e.id, role: 'other', author: 'Approval needed', text: '', approval: {
          entryId: e.id, requestId, type: cardType,
          ...(summary ? { summary } : {}), ...(command ? { command } : {}), ...(detail ? { detail } : {}),
        } });
      }
      continue;
    }

    if (cardType === 'widget') {
      const payload = nested?.widget as Record<string, unknown> | undefined;
      const prompt = str(payload?.prompt, 2000);
      const options = Array.isArray(payload?.options)
        ? payload.options.map(o => o as Record<string, unknown>).map(o => ({ label: str(o?.label, 200) ?? '', value: str(o?.value, 500) ?? '' })).filter(o => o.label && o.value).slice(0, 8)
        : [];
      if (prompt && options.length) {
        out.push({ id: e.id, role: 'other', author: e.fromAgent?.name || botName, text: '', widget: { prompt, options, allowCustom: payload?.allowCustom === true } });
      }
      continue;
    }
    const body = entryText(e);
    // The BB reply instruction is appended on send; keep the visible bubble to the user's own words.
    const cut = role === 'user' ? body.indexOf('\n\nReturn your reply once') : -1;
    const text = cut > 0 ? body.slice(0, cut).trimEnd() : body;
    const rich = richContent(nested, text);
    const attachment = rich.image ? undefined : attachmentOf(nested);
    if (!text.trim() && !rich.cards?.length && !rich.image && !attachment) continue;
    const reactions = (e.reactions ?? [])
      .filter(r => typeof r.emoji === 'string' && r.emoji.trim().length > 0 && r.emoji.length <= 16)
      .slice(0, 20)
      .map(r => ({ emoji: r.emoji, by: String(r.by ?? '').slice(0, 120) }));
    out.push({ id: e.id, role, ...(e.requestId ? {requestId:e.requestId} : {}), ...(reactions.length ? { reactions } : {}), author: e.fromAgent?.name || e.fromUser?.name || e.author?.name || (role === 'bot' ? botName : 'You'), text, ...rich, ...(attachment ? {attachment} : {}) });
  }
  return out;
}
