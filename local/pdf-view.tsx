import { useEffect, useRef, useState } from 'react';
// The worker ships as text and becomes a blob URL: the plugin bundle has no
// stable path for a sibling .mjs asset.
// @ts-expect-error - Bun resolves the text attribute at build time
import workerCode from 'pdfjs-dist/build/pdf.worker.min.mjs' with { type: 'text' };

let workerUrl: string | null = null;
function ensureWorker() {
  if (workerUrl) return workerUrl;
  workerUrl = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
  return workerUrl;
}

export function PdfView({ bytes, name }: { bytes: Uint8Array; name: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ pages: number; error?: string }>({ pages: 0 });
  useEffect(() => {
    let live = true;
    let task: { destroy: () => Promise<void> } | undefined;
    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = ensureWorker();
        task = pdfjs.getDocument({ data: bytes.slice() });
        const doc = await (task as unknown as { promise: Promise<any> }).promise;
        if (!live || !host.current) return;
        host.current.replaceChildren();
        for (let n = 1; n <= Math.min(doc.numPages, 30); n++) {
          const page = await doc.getPage(n);
          const base = page.getViewport({ scale: 1 });
          const scale = Math.min(2.2, Math.max(1, 900 / base.width));
          const viewport = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          canvas.className = 'gb-pdf-page';
          canvas.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`);
          const context = canvas.getContext('2d');
          if (!context) continue;
          host.current.append(canvas);
          await page.render({ canvasContext: context, viewport }).promise;
          if (!live) return;
        }
        if (live) setState({ pages: doc.numPages });
      } catch (e) {
        if (live) setState({ pages: 0, error: e instanceof Error ? e.message : 'Could not read that PDF.' });
      }
    })();
    return () => { live = false; void task?.destroy?.(); };
  }, [bytes]);
  return <div className="gb-pdf" ref={host} role="document" aria-label={name}>
    {state.error && <p className="gb-viewer-note">Preview unavailable · {state.error}</p>}
  </div>;
}
