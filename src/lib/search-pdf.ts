import type { Paper } from '../types';
import { pdfLinks } from './pdf-sources';

export type SearchPdfStatus = 'local' | 'remote' | 'failed' | 'none';

export function searchPdfStatus(paper: Paper, library: Paper[]) {
  const saved = library.find(item => item.id === paper.id) ?? library.find(item =>
    (paper.openAlexId && paper.openAlexId === item.openAlexId) ||
    (paper.doi && item.doi?.toLowerCase() === paper.doi.toLowerCase()));
  const base = saved ?? paper;
  const [url, ...pdfAlternatives] = pdfLinks([base.openAccessPdfUrl, paper.openAccessPdfUrl, ...(base.pdfAlternatives ?? []), ...(paper.pdfAlternatives ?? [])]);
  const status: SearchPdfStatus = base.fullTextStatus === 'fulltext' ? 'local' : url ? (base.fullTextFetchStatus === 'failed' ? 'failed' : 'remote') : 'none';
  const preview = url ? { ...base, openAccessPdfUrl: url, pdfAlternatives } : base;
  return { added: Boolean(saved), preview, status };
}
