import type { Paper } from '../types';
import { tryPdfSources } from './pdf-sources';
import { sha256 } from './hash';
import { fetchRemotePdf, parseLocalPdf, MAX_PDF_BYTES, MAX_PDF_PAGES } from './pdf';

export interface OpenAccessPdfImport {
  sourceUrl: string;
  blob: Blob;
  fileName: string;
  fileHash: string;
  pages: Array<{ page: number; text: string }>;
  pageCount: number;
}

import { isEligibleOpenAccessPdf } from './oa-eligibility';
export { isEligibleOpenAccessPdf, isOpenAccessPdfRecord } from './oa-eligibility';
export async function importOpenAccessPdf(paper: Paper, signal?: AbortSignal): Promise<OpenAccessPdfImport> {
  if (!isEligibleOpenAccessPdf(paper)) {
    throw new Error('这条记录没有 OpenAlex 明确标记的开放获取 PDF。');
  }
  signal?.throwIfAborted();
  const { result, url } = await tryPdfSources(paper, url => parseCandidate(paper, url, signal), signal);
  return { ...result, sourceUrl: url };
}

async function parseCandidate(paper: Paper, url: string, signal?: AbortSignal) {
  const data = await fetchRemotePdf(url, signal);
  signal?.throwIfAborted();
  if (data.byteLength > MAX_PDF_BYTES) throw new Error('PDF 超过 60 MB，无法保存。');
  const fileName = `${paper.title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 120) || 'open-access-paper'}.pdf`;
  const blob = new Blob([data], { type: 'application/pdf' });
  const parsed = await parseLocalPdf(new File([blob], fileName, { type: 'application/pdf' }));
  signal?.throwIfAborted();
  if (parsed.pages.length > MAX_PDF_PAGES) throw new Error('PDF 超过 500 页，无法保存。');
  if (!parsed.pages.length) throw new Error('PDF 中没有可读取的页面，未保存为全文。');
  if (!parsed.pages.some(page => page.text.trim())) throw new Error('PDF 页面没有可提取文字，可能是扫描件。请先进行 OCR，再加入全文分析。');
  const fileHash = await sha256(blob);
  signal?.throwIfAborted();
  return { blob, fileName, fileHash, pages: parsed.pages, pageCount: parsed.pages.length };
}
