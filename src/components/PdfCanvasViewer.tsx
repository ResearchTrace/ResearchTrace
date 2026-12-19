import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileText, LoaderCircle } from 'lucide-react';
import type * as pdfjs from 'pdfjs-dist';
import './PdfCanvasViewer.css';

interface PdfCanvasViewerProps {
  data?: ArrayBuffer | Uint8Array;
  url?: string;
  page?: number;
  title: string;
  showControls?: boolean;
  onPageChange?: (page: number) => void;
}

export function PdfCanvasViewer({
  data,
  url,
  page,
  title,
  showControls = true,
  onPageChange,
}: PdfCanvasViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [documentProxy, setDocumentProxy] = useState<pdfjs.PDFDocumentProxy>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [internalPage, setInternalPage] = useState(1);
  const [loadedPageCount, setLoadedPageCount] = useState(0);
  const renderTaskRef = useRef<{ cancel: () => void }>();
  const documentRef = useRef<pdfjs.PDFDocumentProxy>();
  const activePage = Math.min(Math.max(page ?? internalPage, 1), Math.max(loadedPageCount, 1));
  const sourceKey = url || (data ? 'bytes' : 'empty');

  const selectPage = useCallback((next: number) => {
    const bounded = Math.min(Math.max(next, 1), Math.max(loadedPageCount, 1));
    setInternalPage(bounded);
    onPageChange?.(bounded);
  }, [loadedPageCount, onPageChange]);

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setDocumentProxy(undefined);
    setLoadedPageCount(0);
    setInternalPage(page ?? 1);

    const load = async () => {
      try {
        const { fetchRemotePdf, loadPdfDocument, MAX_PDF_PAGES } = await import('../lib/pdf');
        const bytes = data ?? (url ? await fetchRemotePdf(url, controller.signal) : undefined);
        if (!bytes) throw new Error('没有可读取的 PDF 文件。');
        const nextDocument = await loadPdfDocument(bytes);
        if (!live) {
          await nextDocument.destroy();
          return;
        }
        if (!nextDocument.numPages) {
          await nextDocument.destroy();
          throw new Error('PDF 没有可显示的页面。');
        }
        if (nextDocument.numPages > MAX_PDF_PAGES) {
          await nextDocument.destroy();
          throw new Error('PDF 超过 500 页，无法在预览中打开。');
        }
        documentRef.current = nextDocument;
        setDocumentProxy(nextDocument);
        setLoadedPageCount(nextDocument.numPages);
        setInternalPage(current => Math.min(Math.max(page ?? current, 1), nextDocument.numPages));
      } catch (cause) {
        if (!live || (cause instanceof DOMException && cause.name === 'AbortError')) return;
        setError(cause instanceof Error ? cause.message : 'PDF 读取失败。');
      } finally {
        if (live) setLoading(false);
      }
    };
    void load();
    return () => {
      live = false;
      controller.abort();
      renderTaskRef.current?.cancel();
      const current = documentRef.current;
      documentRef.current = undefined;
      if (current) void current.destroy();
    };
  }, [data, sourceKey, url]);

  const renderPage = useCallback(async () => {
    const document = documentProxy;
    const canvas = canvasRef.current;
    const container = viewportRef.current;
    if (!document || !canvas || !container || !loadedPageCount) return;
    renderTaskRef.current?.cancel();
    const pdfPage = await document.getPage(activePage);
    const baseViewport = pdfPage.getViewport({ scale: 1 });
    const availableWidth = Math.max(container.clientWidth - 24, 220);
    const scale = Math.min(2, Math.max(.35, availableWidth / baseViewport.width));
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const cssViewport = pdfPage.getViewport({ scale });
    const renderViewport = pdfPage.getViewport({ scale: scale * pixelRatio });
    canvas.width = Math.ceil(renderViewport.width);
    canvas.height = Math.ceil(renderViewport.height);
    canvas.style.width = `${Math.ceil(cssViewport.width)}px`;
    canvas.style.height = `${Math.ceil(cssViewport.height)}px`;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('浏览器无法创建 PDF 画布。');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const task = pdfPage.render({ canvasContext: context, viewport: renderViewport });
    renderTaskRef.current = task;
    try {
      await task.promise;
    } catch (cause) {
      if (!(cause instanceof Error) || !/cancel/i.test(cause.name + cause.message)) throw cause;
    } finally {
      if (renderTaskRef.current === task) renderTaskRef.current = undefined;
      pdfPage.cleanup();
    }
  }, [activePage, documentProxy, loadedPageCount]);

  useEffect(() => {
    if (!documentProxy) return undefined;
    let live = true;
    const draw = () => { void renderPage().catch(cause => { if (live) setError(cause instanceof Error ? cause.message : 'PDF 页面渲染失败。'); }); };
    draw();
    const container = viewportRef.current;
    const observer = typeof ResizeObserver === 'undefined' || !container ? undefined : new ResizeObserver(draw);
    if (observer && container) observer.observe(container);
    return () => {
      live = false;
      observer?.disconnect();
      renderTaskRef.current?.cancel();
    };
  }, [documentProxy, renderPage]);

  return (
    <div className="pdf-canvas-viewer" aria-label={title}>
      <div className="pdf-canvas-toolbar">
        <span className="pdf-canvas-title"><FileText size={13} />{title}</span>
        {showControls && loadedPageCount > 0 && (
          <div className="pdf-canvas-page-controls">
            <button type="button" aria-label="上一页" disabled={activePage <= 1} onClick={() => selectPage(activePage - 1)}><ChevronLeft size={14} /></button>
            <span>第 {activePage} / {loadedPageCount} 页</span>
            <button type="button" aria-label="下一页" disabled={activePage >= loadedPageCount} onClick={() => selectPage(activePage + 1)}><ChevronRight size={14} /></button>
          </div>
        )}
      </div>
      <div className="pdf-canvas-viewport" ref={viewportRef}>
        <canvas ref={canvasRef} aria-label={`${title} 第 ${activePage} 页`} />
        {loading ? <div className="pdf-canvas-state"><LoaderCircle className="spin" size={20} />正在读取 PDF…</div>
          : error ? <div className="pdf-canvas-state pdf-canvas-error"><FileText size={21} /><strong>PDF 无法显示</strong><span>{error}</span></div>
            : null}
      </div>
    </div>
  );
}
