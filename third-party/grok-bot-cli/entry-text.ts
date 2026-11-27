// Adapted from ScriptedAlchemy/grok-bot-cli 0.12.5, src/core/transcript.js. See LICENSE.
// Only visible text leaves the host; unknown payloads must not be serialized as chat.
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(part => {
    if (typeof part === 'string') return part;
    if (!part || typeof part !== 'object') return '';
    return typeof part.text === 'string' ? part.text : typeof part.content === 'string' ? part.content : '';
  }).filter(Boolean).join('\n');
  if (content && typeof content === 'object' && 'text' in content && typeof content.text === 'string') return content.text;
  return '';
}

export function entryText(entry: { text?: unknown; prompt?: unknown; message?: unknown; content?: unknown; preview?: unknown }): string {
  const m = entry.message;
  const nested = m && typeof m === 'object' && 'content' in m ? m.content : undefined;
  const text = contentText(entry.text) || contentText(entry.prompt) || (typeof m === 'string' ? m : '') || contentText(entry.content) || contentText(nested) || (typeof entry.preview === 'string' ? entry.preview : '');
  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}
