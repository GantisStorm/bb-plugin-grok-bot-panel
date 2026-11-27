import { cardSchema, type Card, type Message } from './contract';

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

// Embed only public image CDN paths, never an arbitrary URL from Bot text or a local/private attachment.
export function publicImage(v: unknown): string | undefined {
  if (typeof v !== 'string') return;
  try {
    const u = new URL(v);
    if (u.origin === 'https://pbs.twimg.com' && !u.username && !u.password && /^\/(media|profile_images|profile_banners|tweet_video_thumb|ext_tw_video_thumb|amplify_video_thumb)\//.test(u.pathname)) return u.href;
  } catch { /* Malformed URLs are not images. */ }
}
function mediaOf(list: unknown): { url: string; alt?: string }[] {
  return Array.isArray(list) ? list.flatMap(m => {
    const obj = record(m), url = publicImage(obj.url);
    return url ? [{ url, ...(typeof obj.alt === 'string' ? { alt: obj.alt } : {}) }] : [];
  }) : [];
}
function quotedOf(p: Record<string, unknown>) {
  const q = record(p.quoted ?? p.quote ?? p.quotedPost ?? p.quoted_post ?? p.retweetedStatus ?? p.retweeted_status);
  const user = record(q.author ?? q.user);
  if (typeof q.text !== 'string' || typeof user.username !== 'string') return undefined;
  const avatarUrl = publicImage(user.avatarUrl);
  return {
    author: { username: user.username, name: typeof user.name === 'string' ? user.name : user.username, ...(avatarUrl ? { avatarUrl } : {}) },
    text: q.text, media: mediaOf(q.media),
    ...(typeof q.createdAtMs === 'number' ? { createdAtMs: q.createdAtMs } : {}),
  };
}
function cardFromItem(item: unknown): Card | undefined {
  const card = record(record(item).card), x = record(card.x);
  if (card.kind !== 'x' || (x.view !== 'profile' && x.view !== 'post')) return;
  const p = record(x.post), user = x.view === 'profile' ? record(x.user) : record(p.author);
  const avatarUrl = publicImage(user.avatarUrl);
  const author = { username: user.username, name: user.name, ...(avatarUrl ? { avatarUrl } : {}) };
  const media = mediaOf(p.media);
  const quoted = x.view === 'post' ? quotedOf(p) : undefined;
  const parsed = cardSchema.safeParse(x.view === 'profile' ? {
    kind: 'profile', author, ...(user.bio !== undefined ? { bio: user.bio } : {}),
  } : {
    kind: 'post', id: p.id, author, text: p.text, media,
    ...(quoted ? { quoted } : {}),
    ...(p.createdAtMs !== undefined ? { createdAtMs: p.createdAtMs } : {}),
    ...(p.metrics !== undefined ? { metrics: p.metrics } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}
export function richContent(message: unknown, text: string): Pick<Message, 'cards'|'cardsStart'|'image'> {
  const m = record(message), block = record(m.cards);
  const items = Array.isArray(block.items) ? block.items : [];
  const cards = items.map(cardFromItem).filter((c): c is Card => !!c);
  const start = block.start;
  const result: Pick<Message, 'cards'|'cardsStart'|'image'> = {};
  if (cards.length) {
    result.cards = cards;
    if (cards.length === items.length && typeof start === 'number' && Number.isInteger(start) && start >= 0 && start <= text.length) result.cardsStart = start;
  }
  if (m.type === 'attachment' || m.type === 'image') {
    const url = publicImage(m.url ?? m.content);
    if (url) result.image = { url, alt: typeof m.file_name === 'string' ? m.file_name : 'Image attachment' };
  }
  return result;
}
