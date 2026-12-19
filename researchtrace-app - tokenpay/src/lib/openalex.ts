import { openAlexLinks } from './pdf-sources';
import type { Paper } from '../types';
import { normalizeDoi } from './metadata';
import type { SearchSort } from './search-criteria';

const OPENALEX_API = 'https://api.openalex.org/works';
const OPENALEX_PROXY = '/api/openalex/works';
let openalexProxyState: boolean | null = null;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const publicLink = (value: unknown): string | undefined => {
  try { const url = new URL(text(value)); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined; } catch { return undefined; }
};

export interface SearchResult {
  papers: Paper[];
  totalCount: number;
  nextCursor?: string;
}

export interface OpenAlexSearchOptions {
  fromYear?: number;
  toYear?: number;
  fromDate?: string;
  toDate?: string;
  workTypes?: Array<'article' | 'review'>;
  sort?: SearchSort;
  openAccessOnly?: boolean;
  hasDoiOnly?: boolean;
  cursor?: string;
  perPage?: number;
  signal?: AbortSignal;
}

function abstractFromIndex(value: unknown): string {
  if (!record(value)) return '';
  const words: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(value).slice(0, 20_000)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions.slice(0, 1000)) if (Number.isInteger(position) && position >= 0 && position < 30_000) words.push([position, word]);
  }
  return words.sort((a, b) => a[0] - b[0]).map(item => item[1]).join(' ').slice(0, 80_000);
}

export function mapOpenAlexWork(value: unknown): Paper | undefined {
  if (!record(value)) return;
  const canonical = text(value.id);
  if (!/^https:\/\/openalex\.org\/W\d+$/i.test(canonical) || !text(value.title)) return;
  const location = record(value.primary_location) ? value.primary_location : {};
  const source = record(location.source) ? location.source : {};
  const [primaryPdf, ...alternatives] = openAlexLinks(value);
  const best = record(value.best_oa_location) ? value.best_oa_location : {};
  const authors = Array.isArray(value.authorships) ? value.authorships.flatMap(item => record(item) && record(item.author) && text(item.author.display_name) ? [text(item.author.display_name)] : []) : [];
  const rawDate = text(value.publication_date);
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? new Date(`${rawDate}T00:00:00Z`) : undefined;
  const date = parsedDate && Number.isFinite(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === rawDate ? rawDate : undefined;
  const year = count(value.publication_year);
  const abstract = abstractFromIndex(value.abstract_inverted_index);
  const now = new Date().toISOString();
  return {
    id: `openalex_${canonical.replace(/[^a-z0-9]/gi, '_')}`, title: text(value.title), authors,
    year: year && year >= 1500 && year <= new Date().getFullYear() + 1 ? year : undefined,
    venue: text(source.display_name) || undefined, doi: normalizeDoi(text(value.doi)), abstract,
    openAlexId: canonical, source: 'OpenAlex', sourceId: publicLink(source.id),
    openAccess: record(value.open_access) && value.open_access.is_oa === true,
    sourceUrl: publicLink(location.landing_page_url) || canonical,
    openAccessUrl: publicLink(best.pdf_url) || publicLink(best.landing_page_url),
    openAccessPdfUrl: primaryPdf, pdfAlternatives: alternatives,
    citationCount: count(value.cited_by_count), citationCountDate: now,
    publicationDate: date, publicationDatePrecision: date ? 'day' : undefined,
    workType: value.type === 'article' || value.type === 'review' ? value.type : 'other',
    language: text(value.language) || undefined,
    issn: Array.isArray(source.issn) ? source.issn.filter((id): id is string => typeof id === 'string') : [],
    issnL: text(source.issn_l) || undefined, isRetracted: value.is_retracted === true,
    retrievedAt: now, relevanceScore: typeof value.relevance_score === 'number' && Number.isFinite(value.relevance_score) ? value.relevance_score : undefined,
    metadataStatus: 'needs-review', verificationNote: '来源为 OpenAlex，尚待 DOI 注册机构交叉核验。',
    fullTextStatus: abstract ? 'abstract-only' : 'metadata-only', readingStatus: 'to-read', addedAt: now, notes: '',
  };
}

async function waitRetry(milliseconds: number, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const aborted = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', aborted); resolve(); }, milliseconds);
    signal.addEventListener('abort', aborted, { once: true });
  });
}

export async function searchOpenAlex(query: string, options: OpenAlexSearchOptions = {}): Promise<SearchResult> {
  const cleanQuery = query.trim();
  if (!cleanQuery || cleanQuery.length > 1000) throw new Error('请输入不超过 1000 字的研究主题。');
  options.signal?.throwIfAborted();
  const url = new URL(OPENALEX_API);
  const doi = normalizeDoi(cleanQuery);
  url.searchParams.set('per-page', String(Math.min(50, Math.max(1, Math.floor(options.perPage ?? 25)))));
  url.searchParams.set('cursor', options.cursor ?? '*');
  url.searchParams.set('select', 'id,doi,title,publication_year,publication_date,type,language,is_retracted,authorships,primary_location,cited_by_count,open_access,best_oa_location,locations,abstract_inverted_index,relevance_score');
  const filters = ['is_retracted:false'];
  if (doi) filters.push(`doi:${doi}`);
  else {
    // Citation sorting must not broaden a topic to incidental mentions in full text.
    const terms = cleanQuery.match(/\.?[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+|[+#]+)*/gu) ?? [];
    if (!terms.length) throw new Error('请输入有效的学术检索词。');
    filters.push(`title_and_abstract.search:${terms.map(term => `"${term}"`).join(' AND ')}`);
  }
  const from = options.fromDate ?? (options.fromYear ? `${options.fromYear}-01-01` : undefined);
  const to = options.toDate ?? (options.toYear ? `${options.toYear}-12-31` : new Date().toISOString().slice(0, 10));
  if (from) filters.push(`from_publication_date:${from}`);
  if (to) filters.push(`to_publication_date:${to}`);
  if (options.workTypes?.length) filters.push(`type:${[...new Set(options.workTypes)].join('|')}`);
  if (options.openAccessOnly) filters.push('is_oa:true');
  if (options.hasDoiOnly) filters.push('has_doi:true');
  url.searchParams.set('filter', filters.join(','));
  const sorts: Record<SearchSort, string | undefined> = { relevance: doi ? undefined : 'relevance_score:desc', newest: 'publication_date:desc', oldest: 'publication_date:asc', 'citations-desc': 'cited_by_count:desc', 'citations-asc': 'cited_by_count:asc' };
  const sort = sorts[options.sort ?? 'relevance'];
  if (sort) url.searchParams.set('sort', sort);
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const dataOrigin = typeof document === 'undefined' ? undefined : document.querySelector<HTMLMetaElement>('meta[name="researchtrace-data-origin"]')?.content;
      const useProxy = openalexProxyState !== false && typeof window !== 'undefined' && dataOrigin !== '';
      const target = useProxy ? new URL(`${OPENALEX_PROXY}${url.search}`, dataOrigin || window.location.origin) : url;
      const response = await fetch(target, { signal, headers: { Accept: 'application/json' } });
      if (useProxy && [404, 405].includes(response.status)) { openalexProxyState = false; continue; }
      if (response.ok) openalexProxyState = true;
      if ((response.status === 429 || response.status >= 500) && attempt === 0) {
        const retry = Math.min(2000, Math.max(300, Number(response.headers.get('retry-after') ?? 1) * 1000 || 1000));
        await waitRetry(retry, signal); continue;
      }
      if (!response.ok) {
        if ([401, 403].includes(response.status)) throw new Error('OpenAlex 当前需要访问授权。可先导入本地 PDF 或手动录入书目。');
        throw new Error(response.status === 429 ? 'OpenAlex 已限流，请稍后再试。' : `OpenAlex 检索失败（${response.status}）。`);
      }
      const data: unknown = await response.json();
      signal.throwIfAborted();
      if (!record(data) || !Array.isArray(data.results)) throw new Error('OpenAlex 响应缺少有效论文记录。');
      const meta = record(data.meta) ? data.meta : {};
      return {
        papers: data.results.flatMap(item => { const paper = mapOpenAlexWork(item); return paper ? [{ ...paper, matchedQueries: [cleanQuery] }] : []; }),
        totalCount: count(meta.count) ?? 0,
        nextCursor: data.results.length && typeof meta.next_cursor === 'string' ? meta.next_cursor : undefined,
      };
    } catch (error) {
      options.signal?.throwIfAborted();
      if (signal.aborted) throw new Error('文献检索超时，请重试或缩小范围。');
      if (attempt === 0 && error instanceof TypeError) { await waitRetry(400, signal); continue; }
      throw error;
    }
  }
  throw new Error('文献检索未完成。');
}
