import { inflateRawSync } from 'node:zlib';

// Minimal ZIP reader: enough for OOXML parts (no ZIP64, no encryption).
function entry(zip: Uint8Array, wanted: string): Uint8Array | null {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= 0 && i > zip.length - 66000; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  for (let n = 0; n < count; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) return null;
    const method = view.getUint16(offset + 10, true);
    const compressed = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(zip.subarray(offset + 46, offset + 46 + nameLength));
    if (name === wanted) {
      if (view.getUint32(local, true) !== 0x04034b50) return null;
      const localName = view.getUint16(local + 26, true);
      const localExtra = view.getUint16(local + 28, true);
      const start = local + 30 + localName + localExtra;
      const data = zip.subarray(start, start + compressed);
      return method === 0 ? data : method === 8 ? new Uint8Array(inflateRawSync(data)) : null;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

// Names in the central directory, for formats that read several parts.
function names(zip: Uint8Array): string[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= 0 && i > zip.length - 66000; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return [];
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const out: string[] = [];
  for (let n = 0; n < count; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    out.push(new TextDecoder().decode(zip.subarray(offset + 46, offset + 46 + nameLength)));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}

function xmlText(bytes: Uint8Array | null): string {
  return bytes ? new TextDecoder('utf-8', { fatal: false }).decode(bytes) : '';
}

function unescapeXml(value: string): string {
  return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

// Spreadsheet: values only. Formatting, formulas and images are out of scope, but a
// generated table reads correctly because the cached values are what the sheet shows.
export function xlsxHtml(bytes: Uint8Array): string {
  const parts = names(bytes);
  const shared = [...xmlText(entry(bytes, 'xl/sharedStrings.xml')).matchAll(/<si[^>]*>([\s\S]*?)<\/si>/g)]
    .map(match => unescapeXml([...match[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
  const sheets = parts.filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  if (sheets.length === 0) throw new Error('That XLSX has no sheets.');
  const out: string[] = [];
  for (const [index, sheet] of sheets.entries()) {
    const xml = xmlText(entry(bytes, sheet));
    const rows: string[] = [];
    for (const row of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const cell of row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cell[1];
        const type = /t="([^"]+)"/.exec(attrs)?.[1] ?? 'n';
        const raw = /<v[^>]*>([\s\S]*?)<\/v>/.exec(cell[2])?.[1] ?? '';
        const inline = [...cell[2].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('');
        const value = type === 's' ? shared[Number(raw)] ?? '' : type === 'inlineStr' ? inline : raw;
        cells.push(escapeHtml(unescapeXml(String(value))));
      }
      if (cells.length) rows.push(`<tr>${cells.map(cell => `<td>${cell}</td>`).join('')}</tr>`);
    }
    out.push(`<h3>Sheet ${index + 1}</h3><table class="gb-xlsx"><tbody>${rows.join('')}</tbody></table>`);
  }
  return out.join('\n');
}

// Slides: the text each slide carries, in order; placement and images are not rebuilt.
export function pptxHtml(bytes: Uint8Array): string {
  const slides = names(bytes).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  if (slides.length === 0) throw new Error('That PPTX has no slides.');
  return slides.map((slide, index) => {
    const xml = xmlText(entry(bytes, slide));
    const blocks: string[] = [];
    for (const para of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
      const runs = [...para[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(t => t[1]).join('');
      const text = unescapeXml(runs).trim();
      if (!text) continue;
      blocks.push(/<a:buChar\b|<a:buAutoNum\b/.test(para[1]) ? `<li>${escapeHtml(text)}</li>` : `<p>${escapeHtml(text)}</p>`);
    }
    const body = blocks.join('').replace(/(<li>[\s\S]*?<\/li>)+/g, match => `<ul>${match}</ul>`);
    return `<h3>Slide ${index + 1}</h3>${body}`;
  }).join('\n');
}

// Word keeps run text in <w:t>; paragraphs and tabs carry the structure.
export function docxText(bytes: Uint8Array): string {
  const xml = entry(bytes, 'word/document.xml');
  if (!xml) throw new Error('That DOCX has no document body.');
  const text = new TextDecoder('utf-8', { fatal: false }).decode(xml);
  const paragraphs: string[] = [];
  for (const chunk of text.split(/<w:p[ >]/)) {
    let line = '';
    for (const match of chunk.matchAll(/<w:tab\/>|<w:br\/>|<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) {
      line += match[1] !== undefined ? match[1] : match[0].startsWith('<w:tab') ? '\t' : '\n';
    }
    line = line.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
    paragraphs.push(line);
  }
  return paragraphs.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}


const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Word's own outline styles are common enough in generated documents; everything else
// falls back to a paragraph with run-level bold and italic.
export function docxHtml(bytes: Uint8Array): string {
  const xml = entry(bytes, 'word/document.xml');
  if (!xml) throw new Error('That DOCX has no document body.');
  const source = new TextDecoder('utf-8', { fatal: false }).decode(xml);
  const out: string[] = [];
  let list: string[] = [];
  const flushList = () => { if (list.length) { out.push(`<ul>${list.join('')}</ul>`); list = []; } };
  for (const chunk of source.split(/<w:p[ >]/).slice(1)) {
    const style = /<w:pStyle w:val="([^"]+)"/.exec(chunk)?.[1] ?? '';
    const isList = /<w:numPr\b/.test(chunk);
    let body = '';
    for (const run of chunk.split(/<w:r[ >]/).slice(1)) {
      const bold = /<w:b\b(?![a-z])/.test(run);
      const italic = /<w:i\b(?![a-z])/.test(run);
      let text = '';
      for (const match of run.matchAll(/<w:tab\/>|<w:br\/>|<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) {
        text += match[1] !== undefined ? match[1] : match[0].startsWith('<w:tab') ? '\t' : '\n';
      }
      if (!text) continue;
      let piece = escapeHtml(text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
      if (bold) piece = `<strong>${piece}</strong>`;
      if (italic) piece = `<em>${piece}</em>`;
      body += piece;
    }
    if (!body.trim()) continue;
    const heading = /^(?:heading|Heading|Heading)\s*([1-6])$/.exec(style) ?? /^Heading([1-6])$/.exec(style);
    // Generated documents often use a literal dash instead of a numbering definition.
    const bulletPlain = /^(?:[-•*])\s+/.test(body.replace(/<[^>]+>/g, ''));
    if (isList || bulletPlain) {
      const item = bulletPlain ? body.replace(/<strong>|<\/strong>|<em>|<\/em>/g, '').replace(/^(?:[-•*])\s+/, '') : body;
      list.push(`<li>${item}</li>`); continue;
    }
    flushList();
    if (heading) out.push(`<h${heading[1]}>${body}</h${heading[1]}>`);
    else if (/^Title$/.test(style)) out.push(`<h1>${body}</h1>`);
    else out.push(`<p>${body}</p>`);
  }
  flushList();
  return out.join('\n');
}
