import type { Paper } from '../types';
import { normalizeDoi } from './metadata';
import { getTrustedOpenAccessPdfUrl } from './paper-preview';

const record = (x: unknown): x is Record<string,unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
export function pdfLinks(values: unknown[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string' || value.length > 4096) continue;
    const safe = getTrustedOpenAccessPdfUrl(value);
    if (!safe) continue;
    const url = new URL(safe);
    url.hash = '';
    if (url.port || /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(url.hostname) || /\.(local|localhost)$/.test(url.hostname)) continue;
    seen.add(url.href);
    if (seen.size >= 10) break;
  }
  return [...seen];
}

function arxiv(value: unknown) {
  if (typeof value !== 'string') return;
  const match = /^(?:https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/|10\.48550\/arxiv\.)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z.-]+\/\d{7}(?:v\d+)?)(?:\.pdf)?$/i.exec(value);
  return match && `https://arxiv.org/pdf/${match[1]}`;
}

export function openAlexLinks(work: Record<string,unknown>) {
  const best = record(work.best_oa_location) ? work.best_oa_location : {};
  const locations = [work.primary_location, ...(Array.isArray(work.locations) ? work.locations : [])]
    .filter(record).filter(loc => loc.is_oa === true);
  return pdfLinks([best.is_oa !== false && best.pdf_url, ...locations.map(loc => loc.pdf_url),
    ...[best, ...locations].map(loc => arxiv(loc.landing_page_url)), arxiv(normalizeDoi(typeof work.doi === 'string' ? work.doi : undefined))]);
}

async function metadata(url: string, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(8000);
  try {
    const res = await fetch(url, { credentials:'omit', referrerPolicy:'no-referrer', signal: signal ? AbortSignal.any([signal,deadline]) : deadline });
    const data: unknown = res.ok ? await res.json() : null;
    return record(data) ? data : undefined;
  } catch { signal?.throwIfAborted(); return; }
}

async function refreshLocations(paper: Paper, signal?: AbortSignal) {
  const id = paper.openAlexId?.match(/^https:\/\/openalex\.org\/(W\d+)$/i)?.[1];
  if (!id || typeof window === 'undefined') return [];
  const origin = document.querySelector<HTMLMetaElement>('meta[name="researchtrace-data-origin"]')?.content;
  const base = origin === '' ? 'https://api.openalex.org' : `${origin || window.location.origin}/api/openalex`;
  const work = await metadata(`${base}/works/${id}?select=id,doi,best_oa_location,locations,open_access`,signal);
  if (!work || work.id !== paper.openAlexId || !record(work.open_access) || work.open_access.is_oa !== true) return [];
  if (paper.doi && typeof work.doi === 'string' && normalizeDoi(work.doi) !== normalizeDoi(paper.doi)) return [];
  return openAlexLinks(work);
}

// The ModelScope service supplies its own contact. Send only the normalized DOI.
export async function unpaywallLinks(doi: string, signal?: AbortSignal) {
  const key = normalizeDoi(doi);
  if (!key) return [];
  const endpoint = new URL('https://kazuha2336-researchtrace-ai.ms.show/api/unpaywall');
  endpoint.searchParams.set('doi', key);
  const data = await metadata(endpoint.href, signal);
  if (!data || data.ok !== true || data.is_oa !== true || typeof data.doi !== 'string' || normalizeDoi(data.doi) !== key) return [];
  const locations = [data.best_oa_location,...(Array.isArray(data.oa_locations) ? data.oa_locations : [])].filter(record);
  return pdfLinks([...locations.map(loc => loc.url_for_pdf), ...locations.map(loc => arxiv(loc.url_for_landing_page))]);
}

export async function tryPdfSources<T>(paper: Paper, read: (url: string) => Promise<T>, signal?: AbortSignal) {
  const seen = new Set<string>();
  let reason = '';
  const steps = [
    async () => pdfLinks([paper.openAccessPdfUrl,...(paper.pdfAlternatives ?? [])]),
    async () => paper.pdfAlternatives === undefined || paper.fullTextFetchError || !paper.openAccessPdfUrl ? refreshLocations(paper,signal) : [],
    async () => paper.doi ? unpaywallLinks(paper.doi, signal) : [],
    async () => pdfLinks([arxiv(normalizeDoi(paper.doi)),arxiv(paper.sourceUrl),arxiv(paper.openAccessUrl)]),
  ];
  for (const step of steps) {
    signal?.throwIfAborted();
    if (seen.size >= 5) break;
    for (const url of await step()) {
      signal?.throwIfAborted();
      if (seen.has(url) || seen.size >= 5) continue;
      seen.add(url);
      try {
        const result = await read(url);
        signal?.throwIfAborted();
        return { result, url };
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof Error && error.name === 'AbortError') throw error;
        reason = error instanceof Error ? error.message.slice(0,180) : '读取失败。';
      }
    }
  }
  throw new Error(seen.size ? `已尝试 ${seen.size} 个公开地址，未获得可解析全文。${reason}` : '未找到可用的公开 PDF 地址，请手动导入。');
}
