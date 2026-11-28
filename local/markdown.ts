// Small, dependency-free renderer for Bot output: paragraphs, headings, lists (incl. tasks),
// tables, fences, quotes, links, autolinks, strikethrough and inline emphasis. Not a spec impl.
import { parseDelimited } from './csv.ts';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const PLACEHOLDER = '\u0000';

function inline(source: string): string {
  const tokens: string[] = [];
  const keep = (html: string) => { tokens.push(html); return `${PLACEHOLDER}${tokens.length - 1}${PLACEHOLDER}`; };
  let text = source;
  text = text.replace(/`([^`\n]+)`/g, (_, code: string) => keep(`<code>${escape(code)}</code>`));
  text = text.replace(/\[([^\]\n]+)\]\((https:\/\/[^)\s]+)\)/g, (_, label: string, href: string) => keep(`<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>`));
  text = escape(text);
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  // Bare URLs become links; tokens are skipped by the placeholder guard.
  text = text.replace(/(https?:\/\/[^\s<>\u0000)]+)/g, url => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
  return text.replace(new RegExp(`${PLACEHOLDER}(\\d+)${PLACEHOLDER}`, 'g'), (_, i: string) => tokens[Number(i)] ?? '');
}

// Grok posts CSV as plain lines; a run of same-width comma or tab records is a table.
function csvBlock(lines: string[], start: number): { html: string; next: number } | null {
  const first = lines[start];
  const delimiter: ',' | '\t' = first.includes('\t') && !first.includes(',') ? '\t' : ',';
  if (!first.includes(delimiter)) return null;
  const block: string[] = [];
  let index = start;
  while (index < lines.length && lines[index].trim() && !/^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>)|```/.test(lines[index])) {
    block.push(lines[index]); index++;
  }
  if (block.length < 3) return null;
  if (/[:.?!]\s*$/.test(block[0])) return null; // a sentence intro is not a header
  const rows = parseDelimited(block.join('\n'), delimiter);
  const width = rows[0]?.length ?? 0;
  if (width < 2 || width > 8 || rows.length < 3 || rows.some(row => row.length !== width)) return null;
  const head = rows[0], body = rows.slice(1);
  return {
    html: `<table class="gb-md-table"><thead><tr>${head.map(cell => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${body.map(row => `<tr>${row.map(cell => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
    next: index,
  };
}

const splitRow = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
const isTableRow = (line: string) => line.includes('|') && line.trim().startsWith('|');
const isTableSep = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

export function markdownHtml(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const html: string[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flushParagraph = () => {
    if (paragraph.length) { html.push(`<p>${inline(paragraph.join(' '))}</p>`); paragraph = []; }
  };
  const flushList = () => {
    if (!list) return;
    const tag = list.ordered ? 'ol' : 'ul';
    html.push(`<${tag}>${list.items.map(item => `<li>${item}</li>`).join('')}</${tag}>`);
    list = null;
  };
  const pushListItem = (ordered: boolean, item: string) => {
    if (!list || list.ordered !== ordered) { flushList(); list = { ordered, items: [] }; }
    list.items.push(inline(item));
  };
  let fence: string[] | null = null;
  let fenceLang = '';
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (fence) {
      if (/^```/.test(line)) {
        if (fenceLang === 'csv' || fenceLang === 'tsv') {
          const delimiter: ',' | '\t' = fenceLang === 'tsv' ? '\t' : ',';
          const rows = parseDelimited(fence.join('\n'), delimiter);
          const width = rows[0]?.length ?? 0;
          if (width >= 2 && rows.every(row => row.length === width)) {
            const [head, ...body] = rows;
            html.push(`<table class="gb-md-table"><thead><tr>${head.map(cell => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${body.map(row => `<tr>${row.map(cell => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
          } else html.push(`<pre class="gb-md-code"><code>${escape(fence.join('\n'))}</code></pre>`);
        } else html.push(`<pre class="gb-md-code"><code>${escape(fence.join('\n'))}</code></pre>`);
        fence = null; fenceLang = '';
      }
      else fence.push(line);
      continue;
    }
    if (/^```/.test(line)) { flushParagraph(); flushList(); fence = []; fenceLang = /^```\s*(\w+)/.exec(line)?.[1]?.toLowerCase() ?? ''; continue; }
    if (isTableRow(line) && index + 1 < lines.length && isTableSep(lines[index + 1])) {
      flushParagraph(); flushList();
      const head = splitRow(line);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && isTableRow(lines[index])) rows.push(splitRow(lines[index++]));
      index--;
      html.push(`<table class="gb-md-table"><thead><tr>${head.map(cell => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    const csv = csvBlock(lines, index);
    if (csv) { flushParagraph(); flushList(); html.push(csv.html); index = csv.next - 1; continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { flushParagraph(); flushList(); const n = heading[1].length; html.push(`<h${n}>${inline(heading[2])}</h${n}>`); continue; }
    if (/^\s*([-*_])\s*\1\s*\1[\s\S]*$/.test(line) && line.trim().length >= 3) { flushParagraph(); flushList(); html.push('<hr/>'); continue; }
    if (/^\s*>\s?/.test(line)) { flushParagraph(); flushList(); html.push(`<blockquote>${inline(line.replace(/^\s*>\s?/, ''))}</blockquote>`); continue; }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    const numbered = /^(\s*)\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushParagraph();
      const match = (bullet ?? numbered)!;
      const task = /^\[([ xX])\]\s+(.*)$/.exec(match[2]);
      const body = task ? `${task[1].toLowerCase() === 'x' ? '☑' : '☐'} ${task[2]}` : match[2];
      pushListItem(Boolean(numbered), `${match[1].length >= 2 ? '&#8195;' : ''}${body}`);
      continue;
    }
    if (!line.trim()) { flushParagraph(); flushList(); continue; }
    flushList();
    paragraph.push(line.trim());
  }
  if (fence) html.push(`<pre class="gb-md-code"><code>${escape(fence.join('\n'))}</code></pre>`);
  flushParagraph(); flushList();
  return html.join('\n');
}
