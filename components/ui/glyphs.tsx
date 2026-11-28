// Inline glyphs for actions the host icon registry may not carry; a missing name
// falls back to the host Zap icon, which is worse than a local path.
import type { SVGProps } from 'react';

const base = (props: SVGProps<SVGSVGElement>) => ({
  viewBox: '0 0 24 24', width: 15, height: 15, fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
  'aria-hidden': true, ...props,
});

export const SendGlyph = (p: SVGProps<SVGSVGElement>) => <svg {...base({ ...p, width: 17, height: 17, stroke: 'none', fill: 'currentColor' })}><path d="M3.3 20.5 21.4 12 3.3 3.5l.1 6.7L15.6 12 3.4 13.8Z"/></svg>;
export const SearchGlyph = (p: SVGProps<SVGSVGElement>) => <svg {...base(p)}><circle cx="11" cy="11" r="6"/><path d="M20 20l-4-4"/></svg>;
export const RefreshGlyph = (p: SVGProps<SVGSVGElement>) => <svg {...base(p)}><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg>;
export const PlusGlyph = (p: SVGProps<SVGSVGElement>) => <svg {...base(p)}><path d="M12 5v14M5 12h14"/></svg>;
export const CopyGlyph = (p: SVGProps<SVGSVGElement>) => <svg {...base(p)}><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6.5A1.5 1.5 0 0 1 6.5 5H15"/></svg>;
export const ExternalGlyph = (p: SVGProps<SVGSVGElement>) => <svg {...base(p)}><path d="M14 4h6v6"/><path d="M20 4l-8 8"/><path d="M19 14v4.5A1.5 1.5 0 0 1 17.5 20h-11A1.5 1.5 0 0 1 5 18.5v-11A1.5 1.5 0 0 1 6.5 6H11"/></svg>;

export const DraftGlyph = (p: SVGProps<SVGSVGElement>) => <svg {...base(p)}><path d="M12 3v9"/><path d="m8.5 8.5 3.5 3.5 3.5-3.5"/><path d="M5 14v4.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14"/></svg>;

export const ZapGlyph = (p: SVGProps<SVGSVGElement>) => <svg {...base(p)}><path d="M13 2 4.5 13.5H11l-1 8.5L18.5 10.5H12Z"/></svg>;
