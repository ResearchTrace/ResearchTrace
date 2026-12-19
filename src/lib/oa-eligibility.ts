import type { Paper } from '../types';

export function isOpenAccessPdfRecord(paper: Paper): boolean {
  return paper.source === 'OpenAlex' && paper.openAccess === true && Boolean(paper.openAccessPdfUrl || paper.pdfAlternatives?.length || paper.doi || paper.openAlexId);
}

export function isEligibleOpenAccessPdf(paper: Paper): boolean {
  return isOpenAccessPdfRecord(paper) && paper.fullTextStatus !== 'fulltext';
}
