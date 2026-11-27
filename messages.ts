import { z } from 'zod';
import type { Message } from './contract';
import { richContent } from './rich-content';
import { entryText } from './third-party/grok-bot-cli/entry-text';

const name = z.object({ name: z.string().optional() }).nullish();
const entry = z.object({ id: z.string(), kind: z.string().optional(), role: z.string().optional(), author: name, fromAgent: name, fromUser: name,
  requestId: z.string().min(1).max(1024).nullish(), content: z.unknown().optional(), text: z.unknown().optional(), prompt: z.unknown().optional(), message: z.unknown().optional(), preview: z.string().optional() });
const payload = z.object({ target: z.object({ name: z.string() }), transcript: z.object({ entries: z.array(z.unknown()) }) });
const str = (v: unknown, max: number) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

export function messages(value: unknown): Message[] {
  const parsed = payload.safeParse(value);
  if (!parsed.success) throw Error('Unexpected Grok transcript format.');
  const botName = parsed.data.target.name;
  const out: Message[] = [];
  for (const raw of parsed.data.transcript.entries) {
    const result = entry.safeParse(raw);
    if (!result.success) continue;
    const e = result.data;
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

    const body = entryText(e) || (nested?.type === 'attachment' ? 'Attachment — open in Grok Bot' : '');
    // The BB reply instruction is appended on send; keep the visible bubble to the user's own words.
    const cut = role === 'user' ? body.indexOf('\n\nReturn your reply once') : -1;
    const text = cut > 0 ? body.slice(0, cut).trimEnd() : body;
    const rich = richContent(nested, text);
    if (!text.trim() && !rich.cards?.length && !rich.image) continue;
    out.push({ id: e.id, role, ...(e.requestId ? {requestId:e.requestId} : {}), author: e.fromAgent?.name || e.fromUser?.name || e.author?.name || (role === 'bot' ? botName : 'You'), text, ...rich });
  }
  return out;
}
