'use client';

// 교안 PDF 한 쪽을 캔버스에 그린다(pdf.js). 쪽 틀(.page)·확대 계산은 SlidesPane 의 원본 식을 그대로 쓰고,
// 가로세로 비율만 PDF 쪽 크기에서 가져온다. 워커·글꼴·CMap 은 같은 서버의 /pdfjs/ (scripts/copy-pdfjs.mjs) — CDN 을 쓰지 않는다.
import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

type PdfJs = typeof import('pdfjs-dist');
let _pdfjs: Promise<PdfJs> | null = null;
function loadPdfJs(): Promise<PdfJs> {
  if (!_pdfjs) {
    _pdfjs = import('pdfjs-dist').then((m) => {
      m.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
      return m;
    });
  }
  return _pdfjs;
}

export interface PdfPageProps {
  url: string;
  page: number;
  zoom: number;
  /** PDF 쪽 크기를 알기 전 비율 (원본 data-props pdfRatio) */
  fallbackRatio: [number, number];
  label: string;
  onPages(n: number): void;
  onFail(): void;
  /** PDF 쪽 크기를 쟀다(가로, 세로) — 판서 층 aspect */
  onRatio?(r: [number, number]): void;
  /** 쪽 위에 겹쳐 그릴 것(판서) */
  children?: ReactNode;
}

// SlidesPane 원본 pageStyle 식 (비율만 바뀐다) — HTML 교안 틀(HtmlDeck)도 같은 식
export function frameStyle(r: [number, number], zoom: number): CSSProperties {
  const fit = 'min(calc(100cqw - 32px), calc((100cqh - 104px) * ' + (r[0] / r[1]).toFixed(4) + '))';
  const w = zoom === 1 ? fit : 'calc(' + fit + ' * ' + zoom + ')';
  // position: 판서 층(src/components/course/learn/ink/InkLayer.tsx)이 쪽 틀 안에 겹친다
  return { position: 'relative', width: w, aspectRatio: r[0] + ' / ' + r[1] };
}

export default function PdfPage({ url, page, zoom, fallbackRatio, label, onPages, onFail, onRatio, children }: PdfPageProps) {
  const frameRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 읽은 문서·잰 쪽 비율은 그 url 의 것만 쓴다 — url 이 바뀌면 다음 문서를 읽을 때까지 없음(effect 안에서 비우지 않는다)
  const [loaded, setLoaded] = useState<{ url: string; doc: PDFDocumentProxy } | null>(null);
  const doc = loaded?.url === url ? loaded.doc : null;
  const [measured, setMeasured] = useState<{ url: string; r: [number, number] } | null>(null);
  const ratio = measured?.url === url ? measured.r : null;
  const reportPages = useEffectEvent((n: number) => onPages(n));
  const reportFail = useEffectEvent(() => onFail());
  const reportRatio = useEffectEvent((r: [number, number]) => onRatio?.(r));
  useEffect(() => { if (ratio) reportRatio(ratio); }, [ratio]);

  // 문서 읽기 (url 이 바뀌면 다시)
  useEffect(() => {
    let alive = true;
    const task = loadPdfJs().then((pdfjs) =>
      pdfjs.getDocument({
        url,
        cMapUrl: '/pdfjs/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: '/pdfjs/standard_fonts/',
        wasmUrl: '/pdfjs/wasm/',
        iccUrl: '/pdfjs/iccs/',
      }),
    );
    task
      .then((t) => t.promise)
      .then((d) => {
        if (!alive) return;
        setLoaded({ url, doc: d });
        reportPages(d.numPages);
      })
      .catch(() => { if (alive) reportFail(); });
    // 문서 정리는 읽기 작업(loading task)을 끝내는 것 하나 — 다 읽은 문서도 함께 닫힌다(pdf.js 6 에서 PDFDocumentProxy.destroy 제거)
    return () => {
      alive = false;
      void task.then((t) => t.destroy()).catch(() => {});
    };
  }, [url]);

  // 현재 쪽 그리기 — 쪽·확대·틀 크기가 바뀌면 다시
  useEffect(() => {
    if (!doc) return;
    const frame = frameRef.current;
    const canvas = canvasRef.current;
    if (!frame || !canvas) return;
    const n = Math.min(Math.max(page, 1), doc.numPages);
    let alive = true;
    let task: RenderTask | null = null;
    let raf = 0;
    const draw = async () => {
      const p = await doc.getPage(n);
      if (!alive) return;
      const base = p.getViewport({ scale: 1 });
      setMeasured((m) => (m && m.url === url && m.r[0] === base.width && m.r[1] === base.height ? m : { url, r: [base.width, base.height] }));
      const cssW = frame.clientWidth;
      if (!cssW) return;
      const dpr = window.devicePixelRatio || 1;
      const vp = p.getViewport({ scale: (cssW * dpr) / base.width });
      if (task) task.cancel();
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      task = p.render({ canvas, viewport: vp });
      await task.promise.catch(() => {});
    };
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => { void draw().catch(() => {}); });
    };
    schedule();
    const ro = new ResizeObserver(schedule);
    ro.observe(frame);
    return () => {
      alive = false;
      ro.disconnect();
      cancelAnimationFrame(raf);
      if (task) task.cancel();
    };
  }, [doc, url, page, zoom]);

  return (
    <article className="page" ref={frameRef} style={frameStyle(ratio ?? fallbackRatio, zoom)} aria-label={label}>
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%' }} />
      {children}
    </article>
  );
}
