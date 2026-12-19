import type { MetadataVerification, Paper } from '../types';
import { metadataFingerprint, normalizeDoi } from './metadata';

const CROSSREF_API = 'https://api.crossref.org/works/';
const DATACITE_API = 'https://api.datacite.org/dois/';
const VERIFICATION_DEADLINE_MS = 20_000;

interface ProviderRecord {
  provider: 'Crossref' | 'DataCite';
  doi?: string;
  title?: string;
  authors: string[];
  years: number[];
  recordUrl: string;
  retracted: boolean;
  correction: boolean;
}

interface Comparison {
  checks: MetadataVerification['checks'];
  reasons: string[];
  conflict: boolean;
  incomplete: boolean;
}

interface RequestContext {
  deadline: number;
  retried: boolean;
}

type RequestResult =
  | { kind: 'ok'; data: unknown }
  | { kind: 'not-found' }
  | { kind: 'failed'; reason: 'network' | 'deadline' | 'rate-limit' | 'server' | 'http' | 'invalid-json' };

interface ResponseResult {
  kind: 'response';
  response: Response;
  data?: unknown;
  invalidJson?: boolean;
}

const REQUEST_TIMEOUT = Symbol('metadata request timeout');

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function normalizeTitle(value: string | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\s\p{P}]/gu, character => character === '#' ? character : '');
}

function normalizeName(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function nameAliases(value: string): string[] {
  const source = value.normalize('NFKC');
  const values = [source];
  const aliasPattern = /[([{（【]([^\])}）】]+)[\])}）】]/gu;
  for (const match of source.matchAll(aliasPattern)) if (match[1]) values.push(match[1]);
  const latin = source.match(/[A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*)+/gu);
  if (latin) values.push(...latin);
  return [...new Set(values.filter(value => normalizeName(value)))];
}

function firstInitial(value: string): string {
  return value.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1);
}

function nameVariantMatches(leftValue: string, rightValue: string): boolean {
  const left = normalizeName(leftValue);
  const right = normalizeName(rightValue);
  if (left === right) return true;
  const leftTokens = left.split(' ').filter(Boolean);
  const rightTokens = right.split(' ').filter(Boolean);
  if (!leftTokens.length || !rightTokens.length) return false;
  if (leftTokens.length > 1 && rightTokens.length > 1
      && leftTokens.length === rightTokens.length
      && [...leftTokens].sort().join(' ') === [...rightTokens].sort().join(' ')) return true;

  const leftFamily = leftValue.includes(',') ? leftTokens[0] : leftTokens[leftTokens.length - 1];
  const rightFamily = rightValue.includes(',') ? rightTokens[0] : rightTokens[rightTokens.length - 1];
  if (leftFamily !== rightFamily) return false;
  const leftGiven = leftValue.includes(',') ? leftTokens.slice(1) : leftTokens.slice(0, -1);
  const rightGiven = rightValue.includes(',') ? rightTokens.slice(1) : rightTokens.slice(0, -1);
  if (!leftGiven.length || !rightGiven.length) return false;
  const leftFirst = firstInitial(leftGiven[0]);
  const rightFirst = firstInitial(rightGiven[0]);
  const leftGivenLength = leftGiven[0].replace(/[^\p{L}\p{N}]/gu, '').length;
  const rightGivenLength = rightGiven[0].replace(/[^\p{L}\p{N}]/gu, '').length;
  return Boolean(leftFirst && rightFirst && leftFirst === rightFirst && (leftGivenLength === 1 || rightGivenLength === 1));
}

function namesMatch(left: string, right: string): boolean {
  const leftAliases = nameAliases(left);
  const rightAliases = nameAliases(right);
  return leftAliases.some(leftAlias => rightAliases.some(rightAlias => nameVariantMatches(leftAlias, rightAlias)));
}

function authorsMatch(local: string[], remote: string[]): boolean {
  if (!local.length || !remote.length) return false;
  const usedLocal = new Set<number>();
  for (const remoteAuthor of remote) {
    const available = local.findIndex((localAuthor, index) => !usedLocal.has(index) && namesMatch(localAuthor, remoteAuthor));
    if (available >= 0) {
      usedLocal.add(available);
      continue;
    }
    // A local record can contain both a CJK display name and its Latin alias.
    // Treat a repeated match as that same author, while unrelated extras fail.
    if (!local.some(localAuthor => namesMatch(localAuthor, remoteAuthor))) return false;
  }
  return local.every((localAuthor, index) => usedLocal.has(index) || remote.some(remoteAuthor => namesMatch(localAuthor, remoteAuthor)));
}

function firstString(values: unknown): string | undefined {
  if (!Array.isArray(values)) return undefined;
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (isRecord(value)) {
      const title = stringValue(value.title);
      if (title) return title;
    }
  }
  return undefined;
}

function authorName(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const direct = stringValue(value.name);
  if (direct) return direct;
  const given = stringValue(value.given);
  const family = stringValue(value.family);
  if (given && family) return `${given} ${family}`;
  return given ?? family;
}

function authorNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    const name = authorName(item);
    return name ? [name] : [];
  });
}

function yearParts(value: unknown): number[] {
  if (!isRecord(value) || !Array.isArray(value['date-parts'])) return [];
  return value['date-parts'].flatMap(parts => {
    if (!Array.isArray(parts)) return [];
    const year = parts[0];
    return typeof year === 'number' && Number.isInteger(year) ? [year] : [];
  });
}

function crossrefYears(message: Record<string, unknown>): number[] {
  const years = [
    ...yearParts(message.issued),
    ...yearParts(message.published),
    ...yearParts(message['published-online']),
    ...yearParts(message['published-print']),
  ];
  return [...new Set(years)];
}

function hasTerm(value: string | undefined, pattern: RegExp): boolean {
  return Boolean(value && pattern.test(value));
}

function crossrefFlags(message: Record<string, unknown>): { retracted: boolean; correction: boolean } {
  let retracted = false;
  let correction = false;
  const relation = message.relation;
  if (isRecord(relation)) {
    for (const key of Object.keys(relation)) {
      retracted ||= hasTerm(key, /\b(?:retract(?:ed|ion)?|withdraw(?:n|al)?)\b/iu);
      correction ||= hasTerm(key, /\b(?:correct(?:ed|ion)?|corrigendum|erratum|errata)\b/iu);
    }
  }
  const updates = Array.isArray(message['update-to']) ? message['update-to'] : isRecord(message['update-to']) ? [message['update-to']] : [];
  for (const update of updates) {
    if (!isRecord(update)) continue;
    const terms = [update.type, update.label, update.description, update.updateType].map(stringValue);
    retracted ||= terms.some(term => hasTerm(term, /\b(?:retract(?:ed|ion)?|withdraw(?:n|al)?)\b/iu));
    correction ||= terms.some(term => hasTerm(term, /\b(?:correct(?:ed|ion)?|corrigendum|erratum|errata)\b/iu));
  }
  return { retracted, correction };
}

function validHttpUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

function parseCrossref(data: unknown, requestUrl: string): ProviderRecord | undefined {
  if (!isRecord(data) || !isRecord(data.message)) return undefined;
  const message = data.message;
  const flags = crossrefFlags(message);
  return {
    provider: 'Crossref',
    doi: normalizeDoi(stringValue(message.DOI)),
    title: firstString(message.title),
    authors: authorNames(message.author),
    years: crossrefYears(message),
    recordUrl: requestUrl,
    ...flags,
  };
}

function dataciteCreators(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!isRecord(item)) return [];
    const direct = stringValue(item.name);
    if (direct) return [direct];
    const given = stringValue(item.givenName);
    const family = stringValue(item.familyName);
    const name = given && family ? `${given} ${family}` : given ?? family;
    return name ? [name] : [];
  });
}

function dataciteRetraction(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.some(item => isRecord(item) && hasTerm(stringValue(item.relationType), /retract/iu));
}

function parseDataCite(data: unknown, requestUrl: string): ProviderRecord | undefined {
  if (!isRecord(data)) return undefined;
  const record = isRecord(data.data) ? data.data : undefined;
  const attributes = record && isRecord(record.attributes) ? record.attributes : undefined;
  if (!attributes || !record) return undefined;
  const identifier = normalizeDoi(stringValue(attributes.doi) ?? stringValue(record.id));
  const publicationYear = attributes.publicationYear;
  const years = typeof publicationYear === 'number' && Number.isInteger(publicationYear) ? [publicationYear] : [];
  const links = record && isRecord(record.links) ? record.links : undefined;
  const recordUrl = validHttpUrl(stringValue(links?.self) ?? stringValue(attributes.url)) ?? requestUrl;
  return {
    provider: 'DataCite',
    doi: identifier,
    title: firstString(attributes.titles),
    authors: dataciteCreators(attributes.creators),
    years,
    recordUrl,
    retracted: dataciteRetraction(attributes.relatedIdentifiers),
    correction: false,
  };
}

function abortError(): Error {
  if (typeof DOMException === 'function') return new DOMException('元数据核对已取消。', 'AbortError');
  const error = new Error('元数据核对已取消。');
  error.name = 'AbortError';
  return error;
}

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

async function waitForRetry(delayMs: number, signal: AbortSignal | undefined, deadline: number): Promise<boolean> {
  ensureNotAborted(signal);
  const remaining = deadline - Date.now();
  if (remaining <= 0) return false;
  const wait = Math.min(Math.max(0, delayMs), remaining);
  if (!wait) return true;
  return new Promise<boolean>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      if (timer) clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort as EventListener);
      resolve(true);
    }, wait);
  });
}

function retryDelay(response: Response, remaining: number): number {
  let header: string | null = null;
  try { header = response.headers?.get('retry-after') ?? null; } catch { header = null; }
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, Math.min(remaining, seconds * 1000));
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, Math.min(remaining, date - Date.now()));
  }
  return Math.min(250, Math.max(0, remaining));
}

async function fetchWithDeadline(url: string, signal: AbortSignal | undefined, deadline: number): Promise<ResponseResult | { kind: 'failed'; reason: 'network' | 'deadline' }> {
  ensureNotAborted(signal);
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { kind: 'failed', reason: 'deadline' };
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let onSignalAbort: (() => void) | undefined;
  let fetchPromise: Promise<Response>;
  try {
    onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    fetchPromise = globalThis.fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
  } catch {
    if (signal?.aborted) throw abortError();
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    return { kind: 'failed', reason: 'network' };
  }
  const responsePromise: Promise<ResponseResult> = fetchPromise.then(async response => {
    if (!response.ok) return { kind: 'response', response };
    try {
      const data: unknown = await response.json();
      return { kind: 'response', response, data };
    } catch {
      if (signal?.aborted) throw abortError();
      if (timedOut) throw REQUEST_TIMEOUT;
      return { kind: 'response', response, invalidJson: true };
    }
  });
  const timeoutPromise = new Promise<ResponseResult>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(REQUEST_TIMEOUT);
    }, remaining);
  });
  const abortPromise = signal
    ? new Promise<ResponseResult>((_, reject) => {
      onSignalAbort = () => reject(abortError());
      if (signal.aborted) onSignalAbort();
      else signal.addEventListener('abort', onSignalAbort, { once: true });
    })
    : new Promise<ResponseResult>(() => undefined);
  try {
    return await Promise.race([responsePromise, timeoutPromise, abortPromise]);
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (timedOut || error === REQUEST_TIMEOUT) return { kind: 'failed', reason: 'deadline' };
    return { kind: 'failed', reason: 'network' };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort as EventListener);
    if (signal && onSignalAbort) signal.removeEventListener('abort', onSignalAbort);
    controller.abort();
  }
}

async function requestJson(url: string, signal: AbortSignal | undefined, context: RequestContext): Promise<RequestResult> {
  for (;;) {
    ensureNotAborted(signal);
    const responseResult = await fetchWithDeadline(url, signal, context.deadline);
    if (responseResult.kind === 'failed') return responseResult;
    const response = responseResult.response;
    const status = Number.isInteger(response.status) ? response.status : response.ok === false ? 500 : 200;
    if (status === 404) return { kind: 'not-found' };
    if (status === 429) {
      if (context.retried) return { kind: 'failed', reason: 'rate-limit' };
      context.retried = true;
      const remaining = context.deadline - Date.now();
      const delay = retryDelay(response, remaining);
      if (!await waitForRetry(delay, signal, context.deadline)) return { kind: 'failed', reason: 'deadline' };
      continue;
    }
    if (status >= 500 && status <= 599) return { kind: 'failed', reason: 'server' };
    if (!response.ok && status >= 400) return { kind: 'failed', reason: 'http' };
    if (responseResult.invalidJson) return { kind: 'failed', reason: 'invalid-json' };
    return { kind: 'ok', data: responseResult.data };
  }
}

function compareMetadata(paper: Paper, record: ProviderRecord): Comparison {
  const checks: MetadataVerification['checks'] = { doi: false, title: false, authors: false, year: false };
  const reasons: string[] = [];
  let conflict = false;
  let incomplete = false;

  const expectedDoi = normalizeDoi(paper.doi);
  if (!expectedDoi) {
    reasons.push('本地 DOI 缺失或格式无效。');
    incomplete = true;
  } else if (!record.doi) {
    reasons.push(`${record.provider} 记录缺少 DOI。`);
    incomplete = true;
  } else if (expectedDoi !== record.doi) {
    reasons.push(`DOI 不一致，来源记录为 ${record.doi}。`);
    conflict = true;
  } else checks.doi = true;

  const expectedTitle = normalizeTitle(paper.title);
  const actualTitle = normalizeTitle(record.title);
  if (!expectedTitle) {
    reasons.push('本地标题缺失。');
    incomplete = true;
  } else if (!record.title) {
    reasons.push(`${record.provider} 记录缺少标题。`);
    incomplete = true;
  } else if (expectedTitle !== actualTitle) {
    reasons.push(`标题不一致，来源记录为「${record.title}」。`);
    conflict = true;
  } else checks.title = true;

  const localAuthors = Array.isArray(paper.authors) ? paper.authors.filter(value => typeof value === 'string' && value.trim()) : [];
  if (!localAuthors.length) {
    reasons.push('本地作者字段缺失。');
    incomplete = true;
  } else if (!record.authors.length) {
    reasons.push(`${record.provider} 记录缺少作者字段。`);
    incomplete = true;
  } else if (!authorsMatch(localAuthors, record.authors)) {
    reasons.push('作者不一致，无法按姓氏和首字母建立一一对应。');
    conflict = true;
  } else checks.authors = true;

  if (!Number.isInteger(paper.year)) {
    reasons.push('本地年份缺失。');
    incomplete = true;
  } else if (!record.years.length) {
    reasons.push(`${record.provider} 记录缺少可用出版年份。`);
    incomplete = true;
  } else if (!record.years.includes(paper.year as number)) {
    reasons.push(`年份不一致，本地为 ${paper.year}，来源记录为 ${record.years.join('、')}。`);
    conflict = true;
  } else checks.year = true;

  return { checks, reasons, conflict, incomplete };
}

function checkWithFingerprint(paper: Paper, checkedAt: string): MetadataVerification {
  return {
    version: 1,
    status: 'unverified',
    checkedAt,
    doi: normalizeDoi(paper.doi),
    checks: { doi: false, title: false, authors: false, year: false },
    reasons: [],
    fingerprint: metadataFingerprint(paper),
  };
}

function failureReason(provider: string, result: Exclude<RequestResult, { kind: 'ok' } | { kind: 'not-found' }>): string {
  switch (result.reason) {
    case 'deadline': return `${provider} 请求超过 20 秒期限，未完成核验。`;
    case 'rate-limit': return `${provider} 请求受到限流，未完成核验。`;
    case 'server': return `${provider} 服务暂时不可用，未完成核验。`;
    case 'invalid-json': return `${provider} 返回了无效 JSON，未完成核验。`;
    case 'http': return `${provider} 返回错误，未完成核验。`;
    case 'network': return `${provider} 网络请求失败，未完成核验。`;
  }
}

function resultNote(check: MetadataVerification, provider?: string, recordUrl?: string): string {
  const source = provider ? `来源为 ${provider}${recordUrl ? `（${recordUrl}）` : ''}` : '没有可用来源记录';
  if (check.status === 'verified') return `DOI、标题、作者与年份已核验通过，${source}。${check.reasons.length ? ` ${check.reasons.join(' ')}` : ''}`.trim();
  return `${source}。${check.reasons.join(' ') || '元数据未完成核验。'}`;
}

export interface MetadataCheck {
  verified: boolean;
  note: string;
  check: MetadataVerification;
  hasCorrection?: boolean;
}

export async function verifyPaperMetadata(paper: Paper, signal?: AbortSignal): Promise<MetadataCheck> {
  ensureNotAborted(signal);
  const checkedAt = new Date().toISOString();
  const check = checkWithFingerprint(paper, checkedAt);
  const localDoi = normalizeDoi(paper.doi);

  if (paper.isRetracted === true) {
    check.status = 'retracted';
    check.reasons.push('OpenAlex 已标记该论文为撤稿，拒绝核验。');
    return { verified: false, note: resultNote(check), check };
  }
  if (!localDoi) {
    check.reasons.push('没有有效 DOI，无法进行 Crossref 或 DataCite 核验。');
    return { verified: false, note: resultNote(check), check };
  }

  const context: RequestContext = { deadline: Date.now() + VERIFICATION_DEADLINE_MS, retried: false };
  const crossrefUrl = `${CROSSREF_API}${encodeURIComponent(localDoi)}`;
  const crossrefResult = await requestJson(crossrefUrl, signal, context);
  ensureNotAborted(signal);

  let record: ProviderRecord | undefined;
  if (crossrefResult.kind === 'ok') {
    record = parseCrossref(crossrefResult.data, crossrefUrl);
    if (!record) {
      check.reasons.push('Crossref 返回的记录结构无效，未完成核验。');
      return { verified: false, note: resultNote(check), check };
    }
  } else if (crossrefResult.kind === 'not-found') {
    const dataciteUrl = `${DATACITE_API}${encodeURIComponent(localDoi)}`;
    const dataciteResult = await requestJson(dataciteUrl, signal, context);
    ensureNotAborted(signal);
    if (dataciteResult.kind === 'ok') {
      record = parseDataCite(dataciteResult.data, dataciteUrl);
      if (!record) {
        check.reasons.push('DataCite 返回的记录结构无效，未完成核验。');
        return { verified: false, note: resultNote(check), check };
      }
    } else if (dataciteResult.kind === 'not-found') {
      check.reasons.push('Crossref 与 DataCite 均未找到该 DOI。');
      return { verified: false, note: resultNote(check), check };
    } else {
      check.reasons.push(failureReason('DataCite', dataciteResult));
      return { verified: false, note: resultNote(check), check };
    }
  } else {
    check.reasons.push(failureReason('Crossref', crossrefResult));
    return { verified: false, note: resultNote(check), check };
  }

  check.provider = record.provider;
  check.recordUrl = record.recordUrl;
  check.doi = record.doi;
  const comparison = compareMetadata(paper, record);
  check.checks = comparison.checks;
  check.reasons.push(...comparison.reasons);
  if (record.correction) check.reasons.push('来源记录包含明确的更正关系，请人工阅读更正内容。');
  if (record.retracted) {
    check.status = 'retracted';
    check.reasons.unshift(`${record.provider} 记录包含明确的撤稿或撤回关系。`);
  } else if (comparison.conflict) {
    check.status = 'conflict';
  } else if (comparison.incomplete || Object.values(comparison.checks).some(value => !value)) {
    check.status = 'unverified';
  } else {
    check.status = 'verified';
  }

  const result: MetadataCheck = {
    verified: check.status === 'verified',
    note: resultNote(check, record.provider, record.recordUrl),
    check,
  };
  if (record.correction) result.hasCorrection = true;
  return result;
}
