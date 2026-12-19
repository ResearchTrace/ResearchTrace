import { pdfLinks } from './pdf-sources';
import type { JournalIndexCatalog, JournalRankingCatalog, Paper } from '../types';
import { searchOpenAlex } from './openalex';
import { expandSearchQuery } from './query-expansion';
import { verifyPaperMetadata } from './crossref';
import { isVerifiedPaper, normalizeDoi } from './metadata';
import { attachJournalIndexes, attachJournalRankings, matchesCriteria, sortPapers, timeRanges, type SearchCriteria } from './search-criteria';

type Lane = { query: string; from?: string; to?: string; cursor?: string; done: boolean; total?: number };
export interface SearchSession {
  query: string;
  queries: string[];
  expansionSource: 'llm' | 'dictionary' | 'original' | 'manual';
  expansionNote: string;
  criteria: SearchCriteria;
  lanes: Lane[];
  offset: number;
  papers: Paper[];
  fetched: number;
  searchedAt: string;
  warnings: string[];
}
export interface AcademicSearchResult {
  session: SearchSession;
  papers: Paper[];
  pending: Paper[];
  upstreamTotal: number;
  fetched: number;
  filtered: number;
  hasMore: boolean;
}
interface SearchOptions {
  allowLlm: boolean;
  signal?: AbortSignal;
  catalog?: JournalRankingCatalog;
  indexCatalog?: JournalIndexCatalog;
  session?: SearchSession;
  onProgress?: (message: string) => void;
}

const titleKey = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, character => character === '#' ? character : '');
export function mergeSearchPapers(previous: Paper[], incoming: Paper[]): Paper[] {
  const merged = previous.map(paper => ({ ...paper }));
  for (const candidate of incoming) {
    const doi = normalizeDoi(candidate.doi);
    const index = merged.findIndex(paper => (doi && normalizeDoi(paper.doi) === doi) || paper.openAlexId === candidate.openAlexId && !!paper.openAlexId);
    if (index < 0) { merged.push(candidate); continue; }
    const saved = merged[index];
    const matchedQueries = [...new Set([...(saved.matchedQueries ?? []), ...(candidate.matchedQueries ?? [])])];
    if (titleKey(saved.title) !== titleKey(candidate.title)) {
      merged[index] = { ...saved, matchedQueries, metadataStatus: 'needs-review',
        metadataCheck: { version: 1, status: 'conflict', checkedAt: new Date().toISOString(), doi,
          checks: { doi: !!doi, title: false, authors: false, year: false }, reasons: ['相同 DOI 或 OpenAlex ID 对应不同标题，需人工复核。'] },
        verificationNote: '多次检索返回同一标识的不同标题，已隔离该记录。' };
    } else {
      const [first, ...other] = pdfLinks([saved.openAccessPdfUrl, candidate.openAccessPdfUrl,
        ...(saved.pdfAlternatives ?? []), ...(candidate.pdfAlternatives ?? [])]);
      merged[index] = { ...saved, matchedQueries, ...(first ? { openAccessPdfUrl: first, pdfAlternatives: other } : {}), isRetracted: saved.isRetracted || candidate.isRetracted,
        relevanceScore: Math.max(saved.relevanceScore ?? 0, candidate.relevanceScore ?? 0) };
    }
  }
  return merged;
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const values: R[] = new Array(items.length); let offset = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (offset < items.length) { const index = offset++; values[index] = await fn(items[index]); }
  }));
  return values;
}

export async function searchAcademic(query: string, criteria: SearchCriteria, options: SearchOptions): Promise<AcademicSearchResult> {
  const { signal, onProgress } = options;
  signal?.throwIfAborted();
  let session: SearchSession;
  if (options.session) {
    if (options.session.query !== query || JSON.stringify(options.session.criteria) !== JSON.stringify(criteria)) throw new Error('检索条件已变化，请重新检索。');
    session = structuredClone(options.session);
  } else {
    onProgress?.('正在准备中英文检索词…');
    const expansion = await expandSearchQuery(query, { allowLlm: options.allowLlm, enabled: criteria.bilingual, englishQuery: criteria.englishQuery, signal });
    signal?.throwIfAborted();
    const ranges = timeRanges(criteria.timeBands);
    session = { query, queries: expansion.queries, expansionSource: expansion.source, expansionNote: expansion.note,
      criteria: structuredClone(criteria), lanes: ranges.flatMap(range => expansion.queries.map(term => ({ query: term, ...range, done: false }))),
      offset: 0, papers: [], fetched: 0, searchedAt: new Date().toISOString(), warnings: [] };
  }
  const lanes: Lane[] = [];
  let scanned = 0;
  while (lanes.length < 3 && scanned < session.lanes.length) {
    const lane = session.lanes[session.offset % session.lanes.length];
    session.offset = (session.offset + 1) % session.lanes.length; scanned++;
    if (!lane.done) lanes.push(lane);
  }
  onProgress?.('正在检索公开学术记录…');
  const failures: string[] = [];
  let succeeded = 0;
  const fetched = await mapLimited(lanes, 3, async lane => {
    signal?.throwIfAborted();
    try {
      const response = await searchOpenAlex(lane.query, { fromDate: lane.from, toDate: lane.to,
        workTypes: criteria.workTypes, sort: criteria.sort, openAccessOnly: criteria.openAccessOnly, cursor: lane.cursor, perPage: 8, signal });
      succeeded++; session.fetched += response.papers.length;
      lane.total = response.totalCount;
      lane.done = !response.nextCursor || response.nextCursor === lane.cursor;
      lane.cursor = response.nextCursor;
      return response.papers;
    } catch (error) {
      signal?.throwIfAborted();
      failures.push(error instanceof Error ? error.message : '部分检索请求失败。');
      return [];
    }
  });
  signal?.throwIfAborted();
  if (lanes.length && !succeeded) throw new Error(failures[0] ?? '学术检索未完成。');
  session.warnings = [...new Set([...session.warnings, ...failures])];
  const merged = mergeSearchPapers(session.papers, fetched.flat());
  const toVerify = merged.filter(paper => !paper.metadataCheck);
  let completed = 0;
  onProgress?.(`正在交叉核验书目 0/${toVerify.length}…`);
  const verified = await mapLimited(toVerify, 3, async paper => {
    signal?.throwIfAborted();
    const result = await verifyPaperMetadata(paper, signal);
    signal?.throwIfAborted(); completed++;
    onProgress?.(`正在交叉核验书目 ${completed}/${toVerify.length}…`);
    return { ...paper, metadataStatus: result.verified ? 'verified' as const : 'needs-review' as const,
      metadataCheck: result.check, verificationNote: result.note, hasCorrection: result.hasCorrection ?? paper.hasCorrection };
  });
  const checked = new Map(verified.map(paper => [paper.id, paper]));
  session.papers = merged.map(paper => attachJournalIndexes(attachJournalRankings(checked.get(paper.id) ?? paper, options.catalog), options.indexCatalog));
  const matched = session.papers.filter(paper => matchesCriteria(paper, criteria));
  const accepted = matched.filter(isVerifiedPaper);
  const pending = matched.filter(paper => !isVerifiedPaper(paper));
  return { session, papers: sortPapers(criteria.strictReview ? accepted : matched.filter(paper => !paper.isRetracted && paper.metadataCheck?.status !== 'retracted'), criteria.sort),
    pending: sortPapers(pending, criteria.sort), fetched: session.fetched, filtered: session.papers.length - matched.length,
    upstreamTotal: Math.max(0, ...session.lanes.map(lane => lane.total ?? 0)), hasMore: session.lanes.some(lane => !lane.done) };
}
