import * as pdfjs from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

export interface ParsedPage {
  page: number;
  text: string;
}

export interface ParsedPdf {
  pages: ParsedPage[];
  metadata: { title?: string; author?: string; creationYear?: number };
}

export const MAX_PDF_BYTES = 60 * 1024 * 1024;
export const MAX_PDF_PAGES = 500;
const REMOTE_PDF_TIMEOUT = 20_000;

export async function loadPdfDocument(data: ArrayBuffer | Uint8Array): Promise<pdfjs.PDFDocumentProxy> {
  return pdfjs.getDocument({ data, isEvalSupported: false, enableXfa: false }).promise;
}

function hasPdfHeader(data: Uint8Array): boolean {
  const limit = Math.min(data.length - 5, 1024);
  for (let index = 0; index <= limit; index += 1) {
    if (data[index] === 0x25 && data[index + 1] === 0x50 && data[index + 2] === 0x44 && data[index + 3] === 0x46 && data[index + 4] === 0x2d) {
      return true;
    }
  }
  return false;
}

async function readPdfResponse(response: Response, proxy: boolean): Promise<Uint8Array> {
  if (!response.ok) {
    let status = response.status;
    if (proxy && status === 502) {
      const body = await response.json().catch(() => null);
      const match = typeof body?.error === 'string' && /^PDF 来源返回 HTTP (\d{3})。$/.exec(body.error);
      if (match) status = Number(match[1]);
    }
    if (status === 401 || status === 403) throw new Error(`自动下载被拒绝（HTTP ${status}），请前往来源网站查看，或导入已获得的 PDF。`);
    if (status === 404 || status === 410) throw new Error(`未找到 PDF（HTTP ${status}），请检查来源链接或手动导入。`);
    if (status === 429) throw new Error('全文下载受到限流，请稍后再试。');
    if (status === 415) throw new Error('来源返回的不是 PDF，请前往来源网站查看。');
    if (status === 413) throw new Error('PDF 超过大小限制，请拆分后导入。');
    if (status === 504) throw new Error('读取 PDF 来源超时，请稍后重试。');
    throw new Error(`${proxy ? '全文代理请求失败' : '公开 PDF 请求失败'}（HTTP ${status}）。`);
  }
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_PDF_BYTES) {
    throw new Error('公开 PDF 超过 60 MB，无法在浏览器中预览。');
  }

  if (!response.body) {
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.byteLength > MAX_PDF_BYTES) throw new Error('公开 PDF 超过 60 MB，无法在浏览器中预览。');
    if (!hasPdfHeader(data)) throw new Error('来源没有返回可识别的 PDF 文件。');
    return data;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > MAX_PDF_BYTES) {
        await reader.cancel();
        throw new Error('公开 PDF 超过 60 MB，无法在浏览器中预览。');
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }

  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (!hasPdfHeader(data)) throw new Error('来源没有返回可识别的 PDF 文件。');
  return data;
}

async function fetchPdfWithDeadline(url: string, signal?: AbortSignal, proxy = false): Promise<Uint8Array> {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, proxy ? 30000 : REMOTE_PDF_TIMEOUT);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      mode: 'cors',
      headers: { accept: 'application/pdf,application/octet-stream;q=0.7,*/*;q=0.1' },
    });
    return await readPdfResponse(response, proxy);
  } catch (cause) {
    if (signal?.aborted) throw new DOMException('PDF 读取已取消。', 'AbortError');
    if (timedOut) throw new Error('读取公开 PDF 超时。');
    throw cause;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromCaller);
  }
}

async function fetchThroughLocalProxy(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  if (typeof window === 'undefined') throw new Error('当前环境无法使用本地 PDF 代理。');
  const dataOrigin = typeof document === 'undefined' ? undefined : document.querySelector<HTMLMetaElement>('meta[name="researchtrace-data-origin"]')?.content;
  if (dataOrigin === '') throw new Error('托管版未配置 PDF 代理，请下载后手动导入。');
  const proxyUrl = new URL('/api/pdf', dataOrigin || window.location.origin);
  proxyUrl.searchParams.set('url', url);
  return fetchPdfWithDeadline(proxyUrl.href, signal, true);
}

export async function fetchRemotePdf(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  try {
    return await fetchPdfWithDeadline(url, signal);
  } catch (cause) {
    if (signal?.aborted) throw cause;
    if (!(cause instanceof TypeError)) throw cause;
  }
  try {
    return await fetchThroughLocalProxy(url, signal);
  } catch (cause) {
    if (signal?.aborted) throw cause;
    const message = cause instanceof Error ? cause.message : '';
    throw new Error(`公开 PDF 无法读取。${message || '来源可能禁止跨域访问或本地代理不可用。'}`);
  }
}

export async function parseLocalPdf(file: File): Promise<ParsedPdf> {
  if (file.size > MAX_PDF_BYTES) throw new Error('PDF 超过 60 MB，请拆分文件后再导入。');
  const data = await file.arrayBuffer();
  const pdf = await loadPdfDocument(data);
  return extractPages(pdf);
}

export async function extractPages(document: pdfjs.PDFDocumentProxy): Promise<ParsedPdf> {
  try {
    const metadata = await document.getMetadata().catch(() => ({ info: {} }));
    const info = metadata.info as Record<string, unknown>;
    const title = typeof info.Title === 'string' ? info.Title.trim() || undefined : undefined;
    const author = typeof info.Author === 'string' ? info.Author.trim() || undefined : undefined;
    if (document.numPages > MAX_PDF_PAGES) throw new Error('PDF 超过 500 页，请拆分后再导入。');
    const pages: ParsedPage[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      pages.push({ page: pageNumber, text });
    }
    return { pages, metadata: { title, author } };
  } finally {
    await document.destroy();
  }
}
