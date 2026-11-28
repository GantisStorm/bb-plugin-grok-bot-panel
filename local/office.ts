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
