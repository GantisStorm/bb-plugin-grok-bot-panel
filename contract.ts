import { defineRpcContract } from '@get-bb/plugin-sdk';
import { z } from 'zod';

const botId = z.uuid();
const bot = z.object({
  id: botId, name: z.string(), kind: z.literal('bot'),
  title: z.string().max(200).optional(),
  avatarColor: z.string().max(32).optional(),
  unread: z.boolean().optional(),
  running: z.boolean().optional(),
});
const activity = z.enum(['thinking','working','typing','needs-input']).nullable();
export type Activity = z.infer<typeof activity>;
const author = z.object({ username: z.string().regex(/^[a-zA-Z0-9_]{1,15}$/), name: z.string(), avatarUrl: z.string().optional() });
const count = z.number().int().nonnegative().optional();
const mediaItem = z.object({ url: z.string(), alt: z.string().optional() });
const quoted = z.object({
  author, text: z.string(), media: z.array(mediaItem),
  createdAtMs: z.number().int().nonnegative().max(8640000000000000).optional(),
});
export type Quoted = z.infer<typeof quoted>;
const post = z.object({
  kind: z.literal('post'), id: z.string().regex(/^\d{1,22}$/), author, text: z.string(),
  createdAtMs: z.number().int().nonnegative().max(8640000000000000).optional(),
  metrics: z.object({ replies: count, reposts: count, likes: count, views: count }).optional(),
  media: z.array(mediaItem), quoted: quoted.optional(),
});
const profile = z.object({ kind: z.literal('profile'), author, bio: z.string().optional() });
export const cardSchema = z.discriminatedUnion('kind', [post, profile]);
export type Card = z.infer<typeof cardSchema>;
const approval = z.object({
  entryId: z.string().min(1).max(1024), requestId: z.string().min(1).max(1024),
  type: z.enum(['auto-review-approval', 'local-tool-permission']),
  summary: z.string().max(2000).optional(), command: z.string().max(2000).optional(), detail: z.string().max(4000).optional(),
});
const message = z.object({
  requestId: z.string().min(1).max(1024).optional(),
  id: z.string(), author: z.string(), role: z.enum(['user', 'bot', 'other']), text: z.string(),
  cards: z.array(cardSchema).optional(), cardsStart: z.number().int().nonnegative().optional(),
  image: z.object({ url: z.string(), alt: z.string() }).optional(),
  widget: z.object({ prompt: z.string().min(1).max(2000), options: z.array(z.object({ label: z.string().min(1).max(200), value: z.string().min(1).max(500) }).strict()).min(1).max(8), allowCustom: z.boolean().optional() }).strict().optional(),
  reactions: z.array(z.object({ emoji: z.string().min(1).max(16), by: z.string().max(120) }).strict()).max(20).optional(),
  attachment: z.object({ name: z.string().min(1).max(200), kind: z.enum(['image','video','audio','file']), alt: z.string().max(1000).optional(), url: z.string().max(4096).optional(), contentType: z.string().max(200).optional(), path: z.string().max(2048).optional(), expiresAtMs: z.number().int().nonnegative().optional() }).strict().optional(),
  approval: approval.optional(),
});
const delivery = z.object({ delivery: z.enum(['accepted', 'unknown']), messageId: z.string().min(1).max(1024).optional() });
const text = z.string().trim().min(1).max(16000);
const limit = z.number().int().min(1).max(200).optional();
const root = z.string().min(1).max(1024).optional();
const thread = z.object({ threadId: z.string().regex(/^thr_[a-zA-Z0-9_-]+$/).max(160) }).strict();
export type Bot = z.infer<typeof bot>;
export type Message = z.infer<typeof message>;

const usageShape = z.object({ percent: z.number(), resetsAt: z.string().optional(), plan: z.string().optional(), blocked: z.boolean().optional(), available: z.boolean().optional(), billingUrl: z.string().max(2048).optional() });
export type Usage = z.infer<typeof usageShape>;

export const hostContract = defineRpcContract({
  desktopOpen: {input:z.object({}).strict(),output:z.literal(true)},
  info: {input:z.object({}).strict(),output:z.object({platform:z.string().min(1).max(32),bbCommand:z.string().min(1).max(1024)}).strict()},
  session: {input:z.object({}).strict(),output:z.object({scope:z.string()}).strict()},
  roster: {input:z.object({}).strict(),output:z.object({scope:z.string(),bots:z.array(bot)}).strict()},
  transcript: {input:z.object({botId,name:z.string().min(1).max(200),limit,root}).strict(),output:z.object({rows:z.array(message),activity}).strict()},
  usage: {input:z.object({}).strict(),output:usageShape},
  respondWidget: {input:z.object({botId,entryId:z.string().min(1).max(1024),value:z.string().min(1).max(500)}).strict(),output:z.object({accepted:z.literal(true)}).strict()},
  respondApproval: {input:z.object({botId,entryId:z.string().min(1).max(1024),requestId:z.string().min(1).max(1024),kind:z.enum(['auto-review-approval','local-tool-permission']),decision:z.enum(['accept','decline']),expectedScope:z.string().min(1)}).strict(),output:z.object({delivered:z.literal(true)}).strict()},
  send: {input:z.object({botId,text,expectedScope:z.string().min(1),attachments:z.array(z.object({path:z.string().min(1).max(4096),name:z.string().min(1).max(200)}).strict()).max(6).optional()}).strict(),output:delivery},
  uploadBegin: {input:z.object({botId,name:z.string().min(1).max(200),sizeBytes:z.number().int().positive().max(50*1024*1024)}).strict(),output:z.object({uploadId:z.string().min(1).max(64)}).strict()},
  uploadChunk: {input:z.object({uploadId:z.string().min(1).max(64),base64:z.string().min(1).max(1400000)}).strict(),output:z.object({received:z.number().int().nonnegative()}).strict()},
  uploadFinish: {input:z.object({uploadId:z.string().min(1).max(64)}).strict(),output:z.object({alias:z.string().min(1).max(4096),name:z.string().min(1).max(200)}).strict()},
  uploadAbort: {input:z.object({uploadId:z.string().min(1).max(64)}).strict(),output:z.object({aborted:z.literal(true)}).strict()},
  readUrl: {input:z.object({url:z.string().url().max(4096),name:z.string().max(200).optional()}).strict(),output:z.object({text:z.string().max(400000),truncated:z.boolean(),format:z.enum(['text','markdown','docx','xlsx','pptx']).optional(),html:z.string().max(600000).optional()}).strict()},
});

export const rpcContract = defineRpcContract({
  binding: { input: thread, output: bot.nullable() },
  roster: { input: thread, output: z.array(bot) },
  attach: { input: thread.extend({ botId: botId.nullable() }), output: bot.nullable() },
  transcript: { input: thread.extend({ botId, limit, root }), output: z.object({rows:z.array(message),activity}) },
  usage: { input: thread, output: usageShape },
  respondWidget: { input: thread.extend({ botId, entryId: z.string().min(1).max(1024), value: z.string().min(1).max(500) }), output: z.object({ accepted: z.literal(true) }) },
  answers: { input: thread.extend({ botId }), output: z.record(z.string(), z.string()) },
  setAnswer: { input: thread.extend({ botId, entryId: z.string().min(1).max(1024), value: z.string().min(1).max(500) }), output: z.object({ saved: z.literal(true) }) },
  deleteAnswer: { input: thread.extend({ botId, entryId: z.string().min(1).max(1024) }), output: z.object({ deleted: z.literal(true) }) },
  copies: { input: thread.extend({ botId }), output: z.array(z.object({ name:z.string().max(200), direction:z.enum(['grok-to-bb','bb-to-grok']), projectPath:z.string().max(2048).optional(), sourceUrl:z.string().max(4096).optional(), atMs:z.number().int().nonnegative() }).strict()) },
  respondApproval: { input: thread.extend({ botId, entryId: z.string().min(1).max(1024), requestId: z.string().min(1).max(1024), kind: z.enum(['auto-review-approval','local-tool-permission']), decision: z.enum(['accept','decline']) }), output: z.object({ delivered: z.literal(true) }) },
  send: { input: thread.extend({ botId, text, attachments: z.array(z.object({uploadId:z.string().min(1).max(64),name:z.string().min(1).max(200)}).strict()).max(6).optional(), composerAttachments: z.array(z.object({path:z.string().min(1).max(4096),name:z.string().min(1).max(200),projectId:z.string().min(1).max(200).optional()}).strict()).max(6).optional() }), output: z.union([delivery,z.object({delivery:z.literal('cancelled')})]) },
  uploadBegin: { input: thread.extend({ botId, name:z.string().min(1).max(200), sizeBytes:z.number().int().positive().max(50*1024*1024) }), output: z.object({uploadId:z.string().min(1).max(64)}) },
  uploadChunk: { input: thread.extend({ uploadId:z.string().min(1).max(64), base64:z.string().min(1).max(1400000) }), output: z.object({received:z.number().int().nonnegative()}) },
  uploadAbort: { input: thread.extend({ uploadId:z.string().min(1).max(64) }), output: z.object({aborted:z.literal(true)}) },
  attachFile: { input: thread.extend({ url:z.string().url().max(4096), name:z.string().min(1).max(200), mimeType:z.string().max(200).optional() }), output: z.object({ path:z.string().min(1).max(4096), name:z.string().min(1).max(200), sizeBytes:z.number().int().nonnegative(), mimeType:z.string().max(200).optional(), type:z.enum(['localFile','localImage']) }) },
  readText: { input: thread.extend({ url:z.string().url().max(4096), name:z.string().max(200).optional() }), output: z.object({text:z.string(),truncated:z.boolean(),format:z.enum(['text','markdown','docx','xlsx','pptx']).optional(),html:z.string().optional()}) },
  fileBytes: { input: thread.extend({ url:z.string().url().max(4096) }), output: z.object({base64:z.string().max(34*1024*1024),contentType:z.string().max(200)}).strict() },
  officePdf: { input: thread.extend({ url:z.string().url().max(4096) }), output: z.object({base64:z.string().max(34*1024*1024),contentType:z.string().max(200)}).strict() },
});
