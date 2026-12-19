import type { Paper } from '../types';

function normalizeText(value: string | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}

function normalizeAuthor(value: string): string {
  return normalizeText(value).replace(/[\p{P}\p{S}]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

function normalizeList(values: string[] | undefined): string[] {
  return (values ?? []).map(normalizeAuthor);
}

/**
 * Return the canonical DOI form used for lookups and comparisons.
 * DOI names are case-insensitive, while their suffix may contain punctuation.
 */
export function normalizeDoi(value?: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  let candidate = value.normalize('NFKC').trim();
  if (!candidate) return undefined;

  candidate = candidate.replace(/^<+|>+$/gu, '').trim();
  candidate = candidate.replace(/^doi\s*:\s*/iu, '').trim();

  if (/^https?:\/\//iu.test(candidate)) {
    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.toLocaleLowerCase();
      if (!['doi.org', 'dx.doi.org', 'www.doi.org'].includes(host)) return undefined;
      candidate = `${parsed.pathname}${parsed.search}${parsed.hash}`.replace(/^\/+/u, '');
    } catch {
      return undefined;
    }
  } else {
    candidate = candidate.replace(/^(?:https?:\/\/)?(?:dx\.)?doi\.org\//iu, '');
  }

  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // Keep the original value if it contains a literal percent sequence.
  }
  candidate = candidate.replace(/\s+/gu, '').replace(/[.,;:!?]+$/gu, '').toLocaleLowerCase();
  if (!/^10\.\d{4,9}\/\S+$/iu.test(candidate)) return undefined;
  return candidate;
}

/**
 * Fingerprint the bibliographic fields that a metadata verification covers.
 * User notes, reading state, local files and citation counters are deliberately
 * excluded because changing them does not change the cited work.
 */
export function metadataFingerprint(paper: Paper): string {
  const issn = (paper.issn ?? []).map(value => normalizeText(value)).filter(Boolean).sort();
  const stable = {
    doi: normalizeDoi(paper.doi) ?? '',
    title: normalizeText(paper.title),
    titleOriginal: normalizeText(paper.titleOriginal),
    authors: normalizeList(paper.authors),
    year: Number.isInteger(paper.year) ? paper.year : null,
    venue: normalizeText(paper.venue),
    publicationDate: normalizeText(paper.publicationDate),
    publicationDatePrecision: paper.publicationDatePrecision ?? '',
    workType: paper.workType ?? '',
    language: normalizeText(paper.language),
    issn,
    issnL: normalizeText(paper.issnL),
  };
  return JSON.stringify(stable);
}

export function isVerifiedPaper(paper: Paper): boolean {
  if (paper.metadataStatus !== 'verified' || paper.isRetracted === true) return false;
  const check = paper.metadataCheck;
  if (!check || check.version !== 1 || check.status !== 'verified' || check.fingerprint !== metadataFingerprint(paper)) return false;
  if (!check.checks || check.checks.doi !== true || check.checks.title !== true || check.checks.authors !== true || check.checks.year !== true) return false;

  const paperDoi = normalizeDoi(paper.doi);
  const checkedDoi = normalizeDoi(check.doi);
  return Boolean(paperDoi && checkedDoi && paperDoi === checkedDoi);
}
