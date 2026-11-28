import type { Message } from '../contract';

// A choice answered in Grok's own client never reaches BB, so recover it from
// the confirmation Grok writes after the card: the last later message that
// names exactly one option is that answer.
export function deriveAnswers(rows: Message[] | null, answers: Record<string, string>): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [index, row] of (rows ?? []).entries()) {
    if (!row.widget || answers[row.id]) continue;
    for (let i = index + 1; i < (rows ?? []).length; i++) {
      const text = rows![i].text;
      if (!text) continue;
      const hits = row.widget.options.filter(option =>
        new RegExp(`(^|[^A-Za-z0-9])${option.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9]|$)`).test(text));
      if (hits.length === 1) found[row.id] = hits[0].value;
    }
  }
  return found;
}
