// Ported from the locally patched grok-bot-cli 0.12.5 (MIT, ScriptedAlchemy/grok-bot-cli).
// Source: src/core/gateway.js, app-session.js, headers.js, url-policy.js.
// Behaviour matches the CLI: app session descriptor, then desktop credentials via
// EnsureSandBox, then the app's own backend for send/roster/transcript.
import { createHash, randomUUID } from 'node:crypto';
import {
  ensureSandboxHeaders, headersFromEnsureSandbox, headersFromEnv,
  mergeGatewayHeaders, normalizeHeaderMap, requestHeaders,
} from './donor/headers.js';
import {
  grokBotActiveAccountKey, hasGrokBotAppCredentials, hasGrokBotGatewaySession,
  loadGrokBotAppCredentials, loadGrokBotGatewaySession,
} from './donor/app-session.js';
import { assertAllowedCredentialUrl, redactSecrets } from './donor/url-policy.js';
import type { Activity, Bot, Usage } from '../contract';

export class GatewayError extends Error {
  status?: number;
  method?: string;
  delivery?: string;
  notFound?: boolean;
  constructor(message: string, { status, method }: { status?: number; method?: string } = {}) {
    super(message);
    this.name = 'GatewayError';
    this.status = status;
    this.method = method;
  }
}

export type Session = {
  gatewayUrl: string;
  gatewayToken: string;
  gatewayHeaders: Record<string, string>;
};
type State = {
  accountKey: string | null;
  accessToken?: string;
  options?: Record<string, unknown>;
  generation: number;
  pending: Promise<void> | null;
};

const TIMEOUT_MS = 30000;
const MAX_BYTES = 2 * 1024 * 1024;
const READ_ONLY = new Set(['listAgents', 'getAgentWorkflows', 'getAgentTranscriptTail', 'getAgentThread']);
const states = new WeakMap<Session, State>();

const noSession = 'Grok Bot Desktop has no usable session on this Mac. Open Grok Bot, sign in, then retry.';

type Credentials = { accessToken: string; accountKey: string; teamId?: string };
// The donor is untyped JS; keep one cast point per call.
const loadCredentials = (options?: unknown) => loadGrokBotAppCredentials(options as never) as Credentials | null;
const activeKey = (options?: unknown) => grokBotActiveAccountKey(options as never) as string | null;

export function hasSession(): boolean {
  return Boolean(hasGrokBotGatewaySession() || hasGrokBotAppCredentials());
}

export function scopeOf(session: Session): string {
  return createHash('sha256').update(session.gatewayUrl + '\0' + session.gatewayToken).digest('hex');
}

export function invalidate(session: Session): void {
  states.delete(session);
}

function assertGatewayActive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new GatewayError('Gateway submission cancelled before transmission');
    error.delivery = 'rejected';
    throw error;
  }
}

function deadline(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function backendBase(): string {
  return (process.env.CURSOR_API_BASE_URL || 'https://api2.cursor.sh').replace(/\/$/, '');
}

function gatewayOverride(): Session | null {
  const token = (process.env.GROK_BOT_GATEWAY_TOKEN || '').trim();
  const url = (process.env.GROK_BOT_GATEWAY_URL || '').trim();
  if (!url || !token) return null;
  return {
    gatewayUrl: assertAllowedCredentialUrl(url.replace(/\/$/, ''), { kind: 'gateway' }),
    gatewayToken: token,
    gatewayHeaders: mergeGatewayHeaders({}, headersFromEnv()),
  };
}

function sessionFromApp(options?: Record<string, unknown>): Session | null {
  let loaded;
  try {
    loaded = loadGrokBotGatewaySession(options);
  } catch (error) {
    if ((process.env.CURSOR_ACCESS_TOKEN || '').trim()) return null;
    throw new GatewayError(error instanceof Error ? error.message : String(error));
  }
  if (!loaded) return null;
  return {
    gatewayUrl: assertAllowedCredentialUrl(loaded.gatewayUrl, { kind: 'gateway' }),
    gatewayToken: loaded.gatewayToken,
    gatewayHeaders: mergeGatewayHeaders(normalizeHeaderMap(loaded.headers), headersFromEnv()),
  };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const reader = res.body?.getReader();
  if (!reader) return {};
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel();
        throw new GatewayError('Gateway response too large');
      }
      chunks.push(Buffer.from(part.value.buffer, part.value.byteOffset, part.value.byteLength));
    }
  } finally {
    reader.releaseLock();
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text };
  }
}

function pick(obj: Record<string, unknown> | null | undefined, ...keys: string[]): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const key of keys) {
    if (obj[key] != null && obj[key] !== '') return obj[key];
  }
  return undefined;
}

function rec(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {};
}

async function ensureSandbox(accessToken: string, { signal, teamId }: { signal?: AbortSignal; teamId?: string } = {}): Promise<Session> {
  assertGatewayActive(signal);
  const url = assertAllowedCredentialUrl(backendBase(), { kind: 'backend' }) + '/aiserver.v1.GrokBotService/EnsureSandBox';
  let res: Response;
  let body: Record<string, any>;
  try {
    res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: deadline(signal),
      headers: { ...ensureSandboxHeaders(accessToken), ...(teamId === undefined ? {} : { 'x-cursor-team-id': teamId }) },
      body: '{}',
    });
    body = await readJson(res);
  } catch (error) {
    assertGatewayActive(signal);
    throw error;
  }
  assertGatewayActive(signal);
  if (!res.ok) {
    const detail = body.message || body.error || body.raw || res.statusText;
    throw new GatewayError('EnsureSandBox failed: ' + res.status + ' ' + redactSecrets(String(detail).slice(0, 300)), { status: res.status, method: 'EnsureSandBox' });
  }
  const gatewayUrl = pick(body, 'gatewayUrl', 'gateway_url');
  const gatewayToken = pick(body, 'gatewayToken', 'gateway_token');
  if (!gatewayUrl || !gatewayToken) {
    throw new GatewayError('EnsureSandBox returned no gateway route. A dashboard API key does not work here.');
  }
  return {
    gatewayUrl: assertAllowedCredentialUrl(String(gatewayUrl).replace(/\/$/, ''), { kind: 'gateway' }),
    gatewayToken: String(gatewayToken),
    gatewayHeaders: mergeGatewayHeaders(headersFromEnsureSandbox(body), headersFromEnv()),
  };
}

export async function connect({ signal, appSessionOptions }: { signal?: AbortSignal; appSessionOptions?: Record<string, unknown> } = {}): Promise<Session> {
  assertGatewayActive(signal);
  const override = gatewayOverride();
  if (override) return override;
  const fromApp = sessionFromApp(appSessionOptions);
  if (fromApp) {
    let accountKey: string | null = null;
    try { accountKey = activeKey(appSessionOptions); } catch { /* no safe reconnect identity */ }
    if (accountKey) states.set(fromApp, { accountKey, options: appSessionOptions, generation: 0, pending: null });
    return fromApp;
  }
  const token = (process.env.CURSOR_ACCESS_TOKEN || '').trim();
  if (!token) {
    const credentials = loadCredentials(appSessionOptions);
    if (!credentials) throw new GatewayError(noSession);
    const session = await ensureSandbox(credentials.accessToken, { signal, teamId: credentials.teamId });
    if (activeKey(appSessionOptions) !== credentials.accountKey) {
      throw new GatewayError('Grok Bot active account changed during reconnect; refreshed route discarded.');
    }
    assertGatewayActive(signal);
    states.set(session, { accountKey: credentials.accountKey, options: appSessionOptions, generation: 0, pending: null });
    return session;
  }
  const session = await ensureSandbox(token, { signal });
  states.set(session, { accountKey: null, accessToken: token, generation: 0, pending: null });
  return session;
}

async function refresh(session: Session, state: State, failedGeneration: number | undefined, signal?: AbortSignal): Promise<void> {
  assertGatewayActive(signal);
  if (state.generation !== failedGeneration) return;
  if (!state.pending) {
    const run = async () => {
      const credentials: Partial<Credentials> = state.accountKey
        ? loadCredentials({ ...state.options, expectedAccountKey: state.accountKey }) ?? {}
        : { accessToken: state.accessToken };
      if (!credentials.accessToken) throw new GatewayError('No matching credentials available to reconnect the hibernated gateway.');
      const fresh = await ensureSandbox(credentials.accessToken, { signal, teamId: credentials.teamId });
      if (state.accountKey && activeKey(state.options) !== state.accountKey) {
        throw new GatewayError('Grok Bot active account changed during reconnect; refreshed route discarded.');
      }
      assertGatewayActive(signal);
      Object.assign(session, fresh);
      state.generation++;
    };
    state.pending = run().finally(() => { state.pending = null; });
  }
  await state.pending;
  assertGatewayActive(signal);
}

async function gatewayCall(session: Session, method: string, body: object = {}, { signal, reconnected = false }: { signal?: AbortSignal; reconnected?: boolean } = {}): Promise<Record<string, any>> {
  assertGatewayActive(signal);
  const base = assertAllowedCredentialUrl(session.gatewayUrl, { kind: 'gateway' });
  const url = base + '/api/' + method;
  const prompt = method === 'sendPrompt';
  const state = states.get(session);
  const generation = state?.generation;
  assertGatewayActive(signal);
  let res: Response;
  let data: Record<string, any>;
  try {
    res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: deadline(prompt ? undefined : signal),
      headers: requestHeaders(session),
      body: JSON.stringify(body),
    });
    data = await readJson(res);
  } catch (error) {
    if (!prompt) assertGatewayActive(signal);
    throw error;
  }
  if (!prompt) assertGatewayActive(signal);
  if (!res.ok) {
    if (!reconnected && READ_ONLY.has(method) && state && res.status === 417
      && res.headers.get('x-anyrun-error-source') === 'anyrun-proxy'
      && res.headers.get('x-anyrun-failure-reason') === 'pod_hibernated') {
      await refresh(session, state, generation, signal);
      return gatewayCall(session, method, body, { signal, reconnected: true });
    }
    const detail = data.message || data.error || data.raw || res.statusText;
    throw new GatewayError(method + ' failed: ' + res.status + ' ' + redactSecrets(String(detail).slice(0, 300)), { status: res.status, method });
  }
  return data;
}

type Record_ = {
  id: string; name: string; title: string; isGroup: boolean; activity: Activity;
  avatarColor?: string;
  unread?: boolean;
  running?: boolean;
};


function asRecord(agent: Record<string, any> | null | undefined): Record_ | null {
  if (!agent) return null;
  const id = agent.id || agent.agentId;
  const memberIds = agent.memberIds || agent.memberAgentIds || [];
  return {
    id,
    name: agent.name || '',
    title: agent.title || '',
    activity: agent.awaitingUserResponse ? 'needs-input'
      : agent.isComposingMessage === true ? 'typing'
      : agent.currentActivity?.kind === 'thinking' ? 'thinking'
      : (agent.isRunningTurn ?? agent.isRunning) === true ? 'working' : null,
    isGroup: agent.isGroup === true || (agent.isGroup == null && Array.isArray(memberIds) && memberIds.length > 0),
    ...(typeof agent.avatarColor === 'string' && agent.avatarColor ? { avatarColor: agent.avatarColor.slice(0, 32) } : {}),
    ...(agent.hasUnread === true || Number(agent.unreadCount ?? 0) > 0 ? { unread: true } : {}),
    ...(agent.isRunning === true || agent.isRunningTurn === true ? { running: true } : {}),
  };
}

function unwrapList(data: Record<string, any>): Record<string, any>[] {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.agents)) return data.agents;
  if (data.agent) return [data.agent];
  return [];
}

async function listAgents(session: Session, { signal }: { signal?: AbortSignal } = {}): Promise<Record_[]> {
  const data = await gatewayCall(session, 'listAgents', {}, { signal });
  return unwrapList(data).map(asRecord).filter((r): r is Record_ => Boolean(r && r.id));
}

function resolveFromList(records: Record_[], ref: string): Record_ {
  const needle = String(ref).trim().toLowerCase();
  const byId = records.find((r) => r.id.toLowerCase() === needle);
  if (byId) return byId;
  const names = (r: Record_) => [r.name, r.title, ...(r.title ? [`${r.name} · ${r.title}`] : [])];
  const matches = records.filter((r) => names(r).some((name) => name.toLowerCase() === needle));
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) throw Object.assign(new GatewayError('No bot or group named "' + ref + '"'), { notFound: true });
  throw new GatewayError('Ambiguous name "' + ref + '"');
}

async function backendCall(state: State, method: string, body: object, { signal, observe = false, service = 'GrokBotService' }: { signal?: AbortSignal; observe?: boolean; service?: string } = {}): Promise<Record<string, any>> {
  const credentials: Partial<Credentials> = state.accountKey
    ? loadCredentials({ ...state.options, expectedAccountKey: state.accountKey }) ?? {}
    : { accessToken: state.accessToken };
  if (!credentials.accessToken || (state.accountKey && activeKey(state.options) !== state.accountKey)) {
    throw new GatewayError(`No matching active account for ${method}.`, { status: 403, method });
  }
  const url = assertAllowedCredentialUrl(backendBase(), { kind: 'backend' }) + '/aiserver.v1.' + service + '/' + method;
  assertGatewayActive(signal);
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: deadline(observe ? undefined : signal),
    headers: {
      ...ensureSandboxHeaders(credentials.accessToken),
      ...(credentials.teamId === undefined ? {} : { 'x-cursor-team-id': credentials.teamId }),
    },
    body: JSON.stringify(body),
  });
  const data = await readJson(response);
  if (!response.ok) {
    const detail = data?.message || data?.error || response.statusText;
    throw new GatewayError(`${method} failed: ${response.status} ${redactSecrets(String(detail).slice(0, 300))}`, { status: response.status, method });
  }
  return data;
}

async function serverAgents(state: State, signal?: AbortSignal): Promise<Record<string, any>[]> {
  const data = await backendCall(state, 'ListGrokBotAgents', {}, { signal });
  return (Array.isArray(data?.agents) ? data.agents : []).filter((agent: any) => agent?.agentId);
}

// The backend's `id` is its own key; `agentId` is the id the box uses. A titled bot
// arrives as one name "name · title", split here at the last separator.
function serverRecord(agent: Record<string, any>): Record_ | null {
  const folded = agent.title ? null : /^(.+) · (.+)$/s.exec(agent.name || '');
  return asRecord({
    ...agent,
    ...(folded ? { name: folded[1], title: folded[2] } : {}),
    id: agent.agentId,
    isGroup: agent.kind === 'GROK_BOT_AGENT_KIND_ROOM' || agent.kind === 2,
  });
}

function mergeRoster(box: Record_[], server: Record<string, any>[], deleted = new Set<string>()): Record_[] {
  const known = new Set(server.map((agent) => agent.agentId));
  const boxById = new Map(box.map((r) => [r.id, r]));
  return [
    // The gateway record carries live unread/running state the backend list does not.
    ...server.map(serverRecord).filter((r): r is Record_ => Boolean(r && r.id)).map((r) => {
      const live = boxById.get(r.id);
      return live ? { ...r, ...(live.unread ? { unread: true } : {}), ...(live.running ? { running: true } : {}) } : r;
    }),
    ...box.filter((r) => !known.has(r.id) && !deleted.has(r.id)),
  ];
}

async function roster(session: Session, { signal }: { signal?: AbortSignal } = {}): Promise<Record_[]> {
  const box = await listAgents(session, { signal });
  const state = states.get(session);
  if (!state) return box;
  const server = await serverAgents(state, signal);
  const known = new Set(server.map((agent) => agent.agentId));
  const agentIds = box.map((r) => r.id).filter((id) => !known.has(id));
  const deleted = agentIds.length
    ? ((await backendCall(state, 'ListDeletedGrokBotAgentIds', { agentIds }, { signal })).agentIds ?? [])
    : [];
  return mergeRoster(box, server, new Set<string>(deleted as string[]));
}

export async function bots(session: Session, signal?: AbortSignal): Promise<Bot[]> {
  const out: Bot[] = [];
  const seen = new Set<string>();
  for (const record of await roster(session, { signal })) {
    if (record.isGroup) continue;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(record.id)) continue;
    if (seen.has(record.id) || !record.name.trim()) continue;
    seen.add(record.id);
    out.push({
      id: record.id, name: record.name, kind: 'bot',
      ...(record.title ? { title: record.title } : {}),
      ...(record.avatarColor ? { avatarColor: record.avatarColor } : {}),
      ...(record.unread ? { unread: true } : {}),
      ...(record.running ? { running: true } : {}),
    });
  }
  return out;
}

async function resolveRef(session: Session, ref: string, signal?: AbortSignal): Promise<Record_> {
  const box = await listAgents(session, { signal });
  try {
    return resolveFromList(box, ref);
  } catch (error) {
    const state = states.get(session);
    if (!state || !(error as GatewayError).notFound) throw error;
    return resolveFromList(mergeRoster(box, await serverAgents(state, signal)), ref);
  }
}

async function transcriptTail(session: Session, id: string, limit: number, signal?: AbortSignal): Promise<{ entries: unknown[] }> {
  const state = states.get(session);
  if (!state) return gatewayCall(session, 'getAgentTranscriptTail', { id, limit }, { signal }) as Promise<{ entries: unknown[] }>;
  const data = await backendCall(state, 'ListGrokBotTranscriptEntries', { agentId: id, limit }, { signal });
  const entries = (Array.isArray(data?.entries) ? data.entries : [])
    .map((entry: any) => ({ ...JSON.parse(Buffer.from(entry.body, 'base64').toString('utf8')), seq: Number(entry.seq) }))
    .reverse();
  return { entries };
}


export async function usage(session: Session): Promise<Usage> {
  const state = states.get(session);
  if (!state) throw new GatewayError('Usage needs the desktop account session.');
  const data = await backendCall(state, 'GetSandUsageStatus', {}, { service: 'DashboardService' });
  const percent = Number(data?.usagePercent);
  if (!Number.isFinite(percent)) throw new GatewayError('Unexpected usage response.');
  const raw = typeof data.unifiedBillingUrl === 'object' && data.unifiedBillingUrl !== null ? data.unifiedBillingUrl.url
    : typeof data.unifiedBillingUrl === 'string' ? data.unifiedBillingUrl : undefined;
  let billingUrl: string | undefined;
  if (typeof raw === 'string') {
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && /(^|\.)cursor\.(com|sh)$/.test(u.hostname) && !u.username && !u.password) billingUrl = u.href.slice(0, 2048);
    } catch { /* not a usable link */ }
  }
  return {
    percent: Math.max(0, Math.min(100, percent)),
    ...(typeof data.nextResetTimestampUtc === 'string' ? { resetsAt: data.nextResetTimestampUtc } : {}),
    ...(typeof data.grokPlanLabel === 'string' && data.grokPlanLabel ? { plan: data.grokPlanLabel } : {}),
    ...(data.wouldRefuseSend === true ? { blocked: true } : {}),
    ...(data.hasAvailableUsage === false ? { available: false } : {}),
    ...(billingUrl ? { billingUrl } : {}),
  };
}

export async function entries(session: Session, botId: string, limit: number, root?: string, signal?: AbortSignal): Promise<{entries:unknown[];activity:Activity}> {
  const target = await resolveRef(session, botId, signal);
  if (target.id !== botId) throw new GatewayError('The attached Bot is no longer in this connection\'s roster. Reattach before continuing.');
  const data: Record<string, any> = root
    ? await gatewayCall(session, 'getAgentThread', { id: target.id, rootId: root }, { signal })
    : await transcriptTail(session, target.id, limit, signal);
  if (data?.agentId != null && data.agentId !== target.id) throw new GatewayError('Unexpected conversation returned by Grok gateway.');
  const list = Array.isArray(data?.entries) ? data.entries : [];
  return {entries:list,activity:target.activity};
}

async function sendThroughBackend(state: State, body: Record<string, any>, signal?: AbortSignal): Promise<{ accepted: boolean }> {
  const method = 'SendGrokBotUserMessage';
  const paths: string[] = Array.isArray(body.attachmentPaths) ? body.attachmentPaths : [];
  const names: string[] = Array.isArray(body.attachmentNames) ? body.attachmentNames : [];
  const data = await backendCall(state, method, {
    agentId: body.agentId,
    messageId: body.clientNonce,
    text: body.prompt,
    sentAtMs: String(Date.now()),
    ...(body.replyToId === undefined ? {} : { replyToId: body.replyToId }),
    ...(paths.length === 0 ? {} : { attachmentPaths: paths, attachmentNames: names.length === paths.length ? names : paths.map(p => p.split('/').pop() ?? 'attachment') }),
  }, { signal, observe: true });
  const delivery = typeof data?.delivery === 'string'
    ? data.delivery.replace(/^GROK_BOT_USER_MESSAGE_DELIVERY_/, '')
    : data?.delivery;
  if (delivery === 'REFUSED' || delivery === 4 || data?.refusal) {
    const detail = redactSecrets(String(data?.refusal?.message || 'refused').slice(0, 300));
    throw new GatewayError(`${method} refused: ${detail}`, { status: 403, method });
  }
  return { accepted: ['ACCEPTED_BOX', 'ACCEPTED_TEMPORAL', 'DUPLICATE', 1, 2, 3].includes(delivery) };
}

export type Delivery = { delivery: 'accepted' | 'unknown'; messageId?: string };

export type AttachmentRef = { path: string; name: string };


// Attachments: the desktop app uploads chunks to storage through the backend, then the
// prompt references the returned sandbox alias. Reading works the other way: the backend
// returns short-lived signed URLs for aliases the Bot wrote.
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

function storageTarget(target: unknown): { url: string; headers: Record<string, string> } {
  const t = target as { url?: unknown; headers?: unknown } | null;
  if (!t || typeof t.url !== 'string') throw new GatewayError('Grok Bot returned no upload target.');
  let url: URL;
  try { url = new URL(t.url); } catch { throw new GatewayError('Grok Bot returned an unusable upload target.'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new GatewayError('Grok Bot returned an unusable upload target.');
  const headers: Record<string, string> = {};
  if (t.headers && typeof t.headers === 'object') {
    for (const [k, v] of Object.entries(t.headers as Record<string, unknown>)) {
      if (typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(k)) headers[k] = v;
    }
  }
  return { url: url.href, headers };
}

async function putBytes(target: { url: string; headers: Record<string, string> }, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
  const res = await fetch(target.url, { method: 'PUT', headers: target.headers, body: bytes as unknown as BodyInit, redirect: 'error', signal: deadline(signal) });
  if (!res.ok) throw new GatewayError(`Attachment upload failed: ${res.status}. Nothing was sent.`, { status: res.status });
}

export async function uploadAttachment(session: Session, botId: string, file: { name: string; bytes: Uint8Array }, signal?: AbortSignal): Promise<string> {
  const state = states.get(session);
  if (!state) throw new GatewayError('Attachments need the desktop account session.');
  if (file.bytes.length === 0) throw new GatewayError('That file is empty.');
  if (file.bytes.length > MAX_ATTACHMENT_BYTES) throw new GatewayError('That file is larger than 50 MB.');
  const target = await resolveRef(session, botId, signal);
  if (target.id !== botId) throw new GatewayError('The attached Bot is no longer in this connection\'s roster. Reattach before continuing.');
  const sha256Hex = createHash('sha256').update(file.bytes).digest('hex');
  const begin = await backendCall(state, 'BeginGrokBotAttachmentUpload', {
    agentId: target.id, fileName: file.name, sizeBytes: String(file.bytes.length),
    supportsStoreAttachmentRefs: true, supportsMultipart: true, sha256Hex,
  }, { signal });
  if (begin?.refusal && !String(begin.refusal).endsWith('UNSPECIFIED')) throw new GatewayError('Grok Bot refused the attachment.');
  const token: string = begin?.uploadToken;
  if (!token) throw new GatewayError('Grok Bot returned no upload token.');
  const abort = () => { void backendCall(state, 'AbortGrokBotAttachmentUpload', { uploadToken: token }, {}).catch(() => undefined); };
  try {
    const mode = String(begin.mode ?? '');
    if (mode.endsWith('MULTIPART')) {
      const sizeBytes = Number(begin.sizeBytes ?? file.bytes.length);
      const partSize = Number(begin.partSizeBytes);
      const partCount = Number(begin.partCount);
      if (!Number.isSafeInteger(partSize) || partSize <= 0 || !Number.isSafeInteger(partCount) || partCount < 1) throw new GatewayError('Grok Bot returned an unusable upload layout.');
      const numbers = Array.from({ length: partCount }, (_, i) => i + 1);
      const presign = await backendCall(state, 'PresignGrokBotAttachmentUploadParts', {
        uploadToken: token,
        parts: numbers.map(partNumber => {
          const offset = (partNumber - 1) * partSize;
          const slice = file.bytes.subarray(offset, Math.min(offset + partSize, file.bytes.length));
          return { partNumber, checksumSha256: createHash('sha256').update(slice).digest('base64') };
        }),
      }, { signal });
      if (presign?.refusal && !String(presign.refusal).endsWith('UNSPECIFIED')) throw new GatewayError('Grok Bot refused the attachment parts.');
      const targets = new Map<number, { url: string; headers: Record<string, string> }>();
      for (const part of Array.isArray(presign?.parts) ? presign.parts : []) {
        targets.set(Number(part?.partNumber), storageTarget(part?.target));
      }
      for (const partNumber of numbers) {
        const partTarget = targets.get(partNumber);
        if (!partTarget) throw new GatewayError('Grok Bot returned no target for an upload part.');
        const offset = (partNumber - 1) * partSize;
        await putBytes(partTarget, file.bytes.subarray(offset, Math.min(offset + partSize, sizeBytes)), signal);
      }
    } else {
      await putBytes(storageTarget(begin.put), file.bytes, signal);
    }
    const done = await backendCall(state, 'CompleteGrokBotAttachmentUpload', { uploadToken: token }, { signal });
    if (done?.refusal && !String(done.refusal).endsWith('UNSPECIFIED')) throw new GatewayError('Grok Bot refused the completed attachment.');
    if (typeof done?.alias !== 'string' || !done.alias) throw new GatewayError('Grok Bot returned no attachment reference.');
    return done.alias;
  } catch (error) {
    abort();
    throw error;
  }
}

export type AttachmentMedia = { url: string; contentType?: string; expiresAtMs?: number };

export async function attachmentReads(session: Session, botId: string, paths: string[], signal?: AbortSignal): Promise<Map<string, AttachmentMedia>> {
  const out = new Map<string, AttachmentMedia>();
  const state = states.get(session);
  if (!state || paths.length === 0) return out;
  const target = await resolveRef(session, botId, signal);
  if (target.id !== botId) return out;
  const data = await backendCall(state, 'ResolveGrokBotAttachmentReads', { agentId: target.id, paths }, { signal });
  for (const read of Array.isArray(data?.reads) ? data.reads : []) {
    if (typeof read?.path !== 'string' || typeof read?.url !== 'string') continue;
    let u: URL;
    try { u = new URL(read.url); } catch { continue; }
    if (u.protocol !== 'https:' || u.username || u.password) continue;
    if (!/^GROK_BOT_ATTACHMENT_READ_OUTCOME_STORE/.test(String(read.outcome ?? ''))) continue;
    const expiresAtMs = Number(read.expiresAtMs);
    out.set(read.path, { url: u.href, ...(typeof read.contentType === 'string' ? { contentType: read.contentType } : {}), ...(Number.isFinite(expiresAtMs) && expiresAtMs > 0 ? { expiresAtMs } : {}) });
  }
  return out;
}

export async function send(session: Session, botId: string, prompt: string, signal?: AbortSignal, attachments: AttachmentRef[] = []): Promise<Delivery> {
  assertGatewayActive(signal);
  const target = await resolveRef(session, botId, signal);
  if (target.id !== botId) throw new GatewayError('The attached Bot is no longer in this connection\'s roster. Reattach before continuing.');
  const clientNonce = randomUUID();
  const state = states.get(session);
  let data: Record<string, any>;
  try {
    data = state
      ? await sendThroughBackend(state, { agentId: target.id, prompt, clientNonce, attachmentPaths: attachments.map(a => a.path), attachmentNames: attachments.map(a => a.name) }, signal)
      : await gatewayCall(session, 'sendPrompt', { agentId: target.id, prompt, clientNonce }, { signal });
  } catch (error) {
    const status = (error as GatewayError).status;
    if (typeof status === 'number' && [400, 401, 403, 404, 409, 422].includes(status)) {
      throw new GatewayError(`Grok Bot rejected the message: ${(error as Error).message}. No retry was attempted.`, { status });
    }
    return { delivery: 'unknown' };
  }
  if((data?.agentId!=null && data.agentId!==target.id) || data?.accepted===false)return {delivery:'unknown'};
  // Ask the app's own acceptance endpoint; a refusal must not surface as accepted.
  try {
    const acceptance = await gatewayCall(session, 'promptAcceptanceStatus', { accountSlot: '', agentId: target.id, clientNonce }, { signal });
    if (typeof acceptance?.outcome === 'string' && /refus|reject|block/i.test(acceptance.outcome)) return { delivery: 'unknown' };
  } catch { /* the send succeeded; acceptance stays best-effort */ }
  if(typeof data?.messageId==='string' && data.messageId.length>0 && data.messageId.length<=1024)return {delivery:'accepted',messageId:data.messageId};
  return {delivery:data?.accepted===true?'accepted':'unknown'};
}

export async function respondWidget(session: Session, botId: string, entryId: string, value: string, signal?: AbortSignal): Promise<{ accepted: true }> {
  const target = await resolveRef(session, botId, signal);
  if (target.id !== botId) throw new GatewayError('The attached Bot is no longer in this connection\'s roster. Reattach before continuing.');
  const data = await gatewayCall(session, 'respondToWidget', { entryId, agentId: target.id, value }, { signal });
  if (data?.accepted !== true) throw new GatewayError('Grok Bot did not accept that answer.');
  return { accepted: true };
}

export type ApprovalAnswer = { entryId: string; requestId: string; kind: 'auto-review-approval' | 'local-tool-permission'; decision: 'accept' | 'decline' };

export async function respondApproval(session: Session, botId: string, input: ApprovalAnswer, signal?: AbortSignal): Promise<{ delivered: true }> {
  const state = states.get(session);
  if (!state) throw new GatewayError('Approvals need the desktop account session.');
  const target = await resolveRef(session, botId, signal);
  if (target.id !== botId) throw new GatewayError('The attached Bot is no longer in this connection\'s roster. Reattach before continuing.');
  const resolution = input.decision === 'accept' ? 1 : 2;
  const data = input.kind === 'local-tool-permission'
    ? await backendCall(state, 'ResolveGrokBotLocalToolPermission', { agentId: target.id, entryId: input.entryId, requestId: input.requestId, resolution }, { signal })
    : await backendCall(state, 'ResolveGrokBotAutoReviewApproval', { agentId: target.id, requestId: input.requestId, resolution, approvalPlatform: 'desktop' }, { signal });
  if (data?.refusal) throw new GatewayError('Grok Bot refused the answer: ' + redactSecrets(String(data.refusal.message ?? 'refused')).slice(0, 300));
  return { delivered: true };
}
