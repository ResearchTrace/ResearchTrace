import type {
  JournalIndexCatalog,
  JournalIndexEntry,
  JournalRankingCatalog,
  JournalRankingEntry,
  Paper,
  WoSIndex,
} from '../types';

export type SearchSort = 'relevance' | 'newest' | 'oldest' | 'citations-desc' | 'citations-asc';
export type TimeBand = 'last-year' | 'one-three' | 'three-five' | 'older-five';

export interface SearchCriteria {
  timeBands: TimeBand[];
  workTypes: Array<'article' | 'review'>;
  casQuartiles: number[];
  jcrQuartiles: number[];
  wosIndexes: WoSIndex[];
  rankingYear?: number;
  indexYear?: number;
  sort: SearchSort;
  openAccessOnly: boolean;
  bilingual: boolean;
  strictReview: boolean;
  englishQuery: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CATALOG_TEXT_LENGTH = 5 * 1024 * 1024;
const MAX_CATALOG_ROWS = 50_000;
const CATALOG_HEADERS = ['system', 'issn', 'year', 'category', 'quartile', 'source', 'version'] as const;
const VALID_BANDS: TimeBand[] = ['last-year', 'one-three', 'three-five', 'older-five'];

export function createSearchCriteria(): SearchCriteria {
  return {
    timeBands: [],
    workTypes: [],
    casQuartiles: [],
    jcrQuartiles: [],
    wosIndexes: [],
    sort: 'relevance',
    openAccessOnly: false,
    bilingual: true,
    strictReview: true,
    englishQuery: '',
  };
}

function formatDay(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function shiftYears(day: string, years: number): string {
  const [year, month, date] = day.split('-').map(Number);
  const targetYear = year - years;
  if (targetYear < 1) return '0001-01-01';
  return formatDay(targetYear, month, Math.min(date, daysInMonth(targetYear, month)));
}

function previousDay(day: string): string | undefined {
  let [year, month, date] = day.split('-').map(Number);
  if (date > 1) return formatDay(year, month, date - 1);
  if (month > 1) month -= 1;
  else {
    if (year <= 1) return undefined;
    year -= 1;
    month = 12;
  }
  return formatDay(year, month, daysInMonth(year, month));
}

export function timeRanges(bands: TimeBand[], now = new Date()): Array<{ from?: string; to?: string }> {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return [];
  const today = formatDay(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate());
  const oneYearAgo = shiftYears(today, 1);
  const threeYearsAgo = shiftYears(today, 3);
  const fiveYearsAgo = shiftYears(today, 5);
  const ranges: Record<TimeBand, { from?: string; to?: string }> = {
    'last-year': { from: oneYearAgo, to: today },
    'one-three': { from: threeYearsAgo, to: previousDay(oneYearAgo) },
    'three-five': { from: fiveYearsAgo, to: previousDay(threeYearsAgo) },
    'older-five': { to: previousDay(fiveYearsAgo) },
  };
  const validBands = bands.filter((band): band is TimeBand => VALID_BANDS.includes(band));
  if (validBands.length === 0) return [{ to: today }];
  const seen = new Set<TimeBand>();
  const result: Array<{ from?: string; to?: string }> = [];
  for (const band of validBands) {
    if (!VALID_BANDS.includes(band) || seen.has(band)) continue;
    seen.add(band);
    const range = ranges[band];
    if (range.from && range.to && range.from > range.to) continue;
    if (range.to === undefined) continue;
    result.push({ ...(range.from ? { from: range.from } : {}), to: range.to });
  }
  return result;
}

interface DateInterval {
  from: string;
  to: string;
}

function validDay(year: number, month: number, day: number): boolean {
  return Number.isInteger(year) && year >= 1 && year <= 9999 && Number.isInteger(month) && month >= 1 && month <= 12
    && Number.isInteger(day) && day >= 1 && day <= daysInMonth(year, month);
}

function publicationInterval(paper: Paper): DateInterval | undefined {
  if (typeof paper.publicationDate === 'string' && paper.publicationDate.trim()) {
    const value = paper.publicationDate.trim();
    const precision = paper.publicationDatePrecision
      ?? (/^\d{4}$/.test(value) ? 'year' : /^\d{4}-\d{2}$/.test(value) ? 'month' : /^\d{4}-\d{2}-\d{2}$/.test(value) ? 'day' : undefined);
    if (!precision) return undefined;
    if (precision === 'year' && /^\d{4}$/.test(value)) {
      const year = Number(value);
      if (year < 1) return undefined;
      return { from: `${value}-01-01`, to: `${value}-12-31` };
    }
    if (precision === 'month' && /^\d{4}-\d{2}$/.test(value)) {
      const [year, month] = value.split('-').map(Number);
      if (!validDay(year, month, 1)) return undefined;
      return { from: `${value}-01`, to: `${value}-${String(daysInMonth(year, month)).padStart(2, '0')}` };
    }
    if (precision === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const [year, month, day] = value.split('-').map(Number);
      if (!validDay(year, month, day)) return undefined;
      return { from: value, to: value };
    }
    return undefined;
  }
  if (Number.isInteger(paper.year) && (paper.year as number) >= 1 && (paper.year as number) <= 9999) {
    const year = String(paper.year).padStart(4, '0');
    return { from: `${year}-01-01`, to: `${year}-12-31` };
  }
  return undefined;
}

function validScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function dateSortKey(paper: Paper): string | undefined {
  return publicationInterval(paper)?.from;
}

export function sortPapers(papers: Paper[], sort: SearchSort): Paper[] {
  const direction = sort === 'oldest' || sort === 'citations-asc' ? 1 : -1;
  const keyFor = (paper: Paper): number | string | undefined => {
    if (sort === 'newest' || sort === 'oldest') return dateSortKey(paper);
    if (sort === 'citations-desc' || sort === 'citations-asc') {
      return validScore(paper.citationCount) && paper.citationCount >= 0 ? paper.citationCount : undefined;
    }
    return validScore(paper.relevanceScore) ? paper.relevanceScore : undefined;
  };
  return papers.map((paper, index) => ({ paper, index, key: keyFor(paper) })).sort((a, b) => {
    if (a.key === undefined && b.key !== undefined) return 1;
    if (a.key !== undefined && b.key === undefined) return -1;
    if (a.key === undefined && b.key === undefined) return a.index - b.index;
    if (a.key! < b.key!) return -direction;
    if (a.key! > b.key!) return direction;
    return a.index - b.index;
  }).map(item => item.paper);
}

function mergeRanges(ranges: Array<{ from?: string; to?: string }>): DateInterval[] {
  const sorted = ranges.map(range => ({ from: range.from ?? '0001-01-01', to: range.to ?? '9999-12-31' }))
    .sort((a, b) => a.from.localeCompare(b.from));
  const merged: DateInterval[] = [];
  for (const range of sorted) {
    const previous = merged[merged.length - 1];
    const nextDay = previous ? new Date(`${previous.to}T00:00:00.000Z`).getTime() + DAY_MS : 0;
    const adjacent = previous && Number.isFinite(nextDay) && new Date(`${range.from}T00:00:00.000Z`).getTime() <= nextDay;
    if (previous && (range.from <= previous.to || adjacent)) {
      if (range.to > previous.to) previous.to = range.to;
    } else merged.push({ ...range });
  }
  return merged;
}

function normalizeWoSIndex(value: unknown): WoSIndex | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toUpperCase();
  if (normalized === 'SCIE' || normalized === 'SSCI' || normalized === 'AHCI' || normalized === 'ESCI') return normalized;
  if (normalized === 'A&HCI') return 'AHCI';
  return undefined;
}

function hasIndex(paper: Paper, indexes: WoSIndex[] | undefined, year?: number): boolean {
  if (!indexes?.length) return true;
  const selected = new Set(indexes.map(normalizeWoSIndex).filter((value): value is WoSIndex => value !== undefined));
  if (selected.size === 0) return false;
  return (paper.journalIndexes ?? []).some(entry => {
    const index = normalizeWoSIndex(entry?.index);
    return index !== undefined && selected.has(index) && (year === undefined || entry.year === year);
  });
}

function hasRanking(paper: Paper, system: JournalRankingEntry['system'], quartiles: number[], year?: number): boolean {
  if (quartiles.length === 0) return true;
  const selected = new Set(quartiles.filter(value => Number.isInteger(value) && value >= 1 && value <= 4));
  if (selected.size === 0) return false;
  return (paper.journalQuartiles ?? []).some(entry => entry?.system === system
    && selected.has(entry.quartile)
    && (year === undefined || entry.year === year));
}

export function matchesCriteria(paper: Paper, criteria: SearchCriteria, now = new Date()): boolean {
  if (criteria.timeBands.length) {
    const interval = publicationInterval(paper);
    if (!interval) return false;
    const selectedRanges = mergeRanges(timeRanges(criteria.timeBands, now));
    if (!selectedRanges.some(range => interval.from >= range.from && interval.to <= range.to)) return false;
  }
  if (criteria.workTypes.length && !criteria.workTypes.includes(paper.workType as 'article' | 'review')) return false;
  if (!hasRanking(paper, 'cas', criteria.casQuartiles, criteria.rankingYear)) return false;
  if (!hasRanking(paper, 'jcr', criteria.jcrQuartiles, criteria.rankingYear)) return false;
  if (!hasIndex(paper, criteria.wosIndexes, criteria.indexYear)) return false;
  if (criteria.openAccessOnly && !paper.openAccessUrl?.trim()) return false;
  return true;
}

export function normalizeIssn(value: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  const compact = value.trim().replace(/[\s-]/g, '').toUpperCase();
  if (!/^[0-9]{7}[0-9X]$/.test(compact)) return undefined;
  const sum = compact.slice(0, 7).split('').reduce((total, digit, index) => total + Number(digit) * (8 - index), 0);
  const remainder = (11 - (sum % 11)) % 11;
  const checkDigit = remainder === 10 ? 'X' : String(remainder);
  if (compact[7] !== checkDigit) return undefined;
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

function catalogError(message: string): Error {
  return new Error(`分区目录无效：${message}`);
}

function indexCatalogError(message: string): Error {
  return new Error(`索引目录无效：${message}`);
}

function parseCsvRows(text: string, makeError: (message: string) => Error = catalogError): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let afterQuote = false;
  const finishField = () => { row.push(field); field = ''; afterQuote = false; };
  const finishRow = () => {
    finishField();
    rows.push(row);
    row = [];
    if (rows.length > MAX_CATALOG_ROWS + 1) throw makeError(`行数超过 ${MAX_CATALOG_ROWS} 条限制`);
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') { field += '"'; index += 1; }
        else { quoted = false; afterQuote = true; }
      } else if (character === '\r' && text[index + 1] === '\n') {
        field += '\n'; index += 1;
      } else field += character;
      continue;
    }

    if (afterQuote) {
      if (character === ',') finishField();
      else if (character === '\n' || character === '\r') {
        if (character === '\r' && text[index + 1] === '\n') index += 1;
        finishRow();
      } else if (character === ' ' || character === '\t') {
        // Whitespace after a closing quote is harmless and is not part of the value.
      } else throw makeError('CSV 引号后出现了额外字符');
      continue;
    }

    if (character === '"') {
      if (field.length !== 0) throw makeError('CSV 引号必须从字段开头开始');
      quoted = true;
    } else if (character === ',') finishField();
    else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      finishRow();
    } else field += character;
  }
  if (quoted) throw makeError('CSV 引号未闭合');
  if (row.length || field.length || afterQuote) finishRow();
  return rows;
}

function normalizeSystem(value: unknown): JournalRankingEntry['system'] | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'cas' || normalized === '中科院') return 'cas';
  if (normalized === 'jcr') return 'jcr';
  return undefined;
}

function normalizeQuartile(value: unknown): JournalRankingEntry['quartile'] | undefined {
  let match: RegExpMatchArray | null = null;
  if (typeof value === 'number' && Number.isInteger(value)) match = String(value).match(/^[1-4]$/);
  else if (typeof value === 'string') match = value.trim().match(/^(?:Q([1-4])|([1-4])区?|([1-4]))$/i);
  if (!match) return undefined;
  const numeric = Number(match[1] ?? match[2] ?? match[3] ?? value);
  return numeric >= 1 && numeric <= 4 ? numeric as JournalRankingEntry['quartile'] : undefined;
}

function safeImportedText(value: unknown, field: string, required: boolean, makeError: (message: string) => Error = catalogError): string {
  if (typeof value !== 'string') throw makeError(`${field} 必须是文本`);
  let normalized = value.trim();
  if (required && !normalized) throw makeError(`${field} 不能为空`);
  // Keep imported free text inert if it is later shown in a spreadsheet or CSV export.
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(normalized)) normalized = `'${normalized}`;
  return normalized;
}

function normalizeEntry(row: Record<string, unknown>, index: number): JournalRankingEntry {
  const system = normalizeSystem(row.system);
  if (!system) throw catalogError(`第 ${index} 条记录的 system 不支持`);
  if (typeof row.issn !== 'string') throw catalogError(`第 ${index} 条记录缺少 issn`);
  const issn = normalizeIssn(row.issn);
  if (!issn) throw catalogError(`第 ${index} 条记录的 issn 校验失败`);

  const rawYear = row.year;
  const yearText = typeof rawYear === 'number' && Number.isInteger(rawYear) ? String(rawYear)
    : typeof rawYear === 'string' ? rawYear.trim() : '';
  if (!/^\d{1,4}$/.test(yearText) || Number(yearText) < 1 || Number(yearText) > 9999) {
    throw catalogError(`第 ${index} 条记录的 year 无效`);
  }
  const quartile = normalizeQuartile(row.quartile);
  if (!quartile) throw catalogError(`第 ${index} 条记录的 quartile 必须是 1 至 4`);

  const category = safeImportedText(row.category, 'category', true);
  const source = safeImportedText(row.source, 'source', true);
  const version = safeImportedText(row.version, 'version', true);
  return { system, issn, year: Number(yearText), category, quartile, source, version };
}

function parseJsonRows(text: string, makeError: (message: string) => Error = catalogError): unknown[] {
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw makeError('JSON 格式无效'); }
  const rows = Array.isArray(parsed) ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown }).entries)
      ? (parsed as { entries: unknown[] }).entries : undefined;
  if (!rows) throw makeError('JSON 须为记录数组或包含 entries 数组的对象');
  if (rows.length > MAX_CATALOG_ROWS) throw makeError(`行数超过 ${MAX_CATALOG_ROWS} 条限制`);
  return rows;
}

function rowsToEntries(rows: unknown[][] | unknown[]): JournalRankingEntry[] {
  const entries: JournalRankingEntry[] = [];
  const seen = new Map<string, JournalRankingEntry>();
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw catalogError(`第 ${index + 1} 条记录格式无效`);
    const entry = normalizeEntry(row as Record<string, unknown>, index + 1);
    const key = `${entry.system}\u0000${entry.issn}\u0000${entry.year}\u0000${entry.category.toLocaleLowerCase()}`;
    const previous = seen.get(key);
    if (previous) {
      if (previous.quartile !== entry.quartile || previous.source !== entry.source || previous.version !== entry.version) {
        throw catalogError(`第 ${index + 1} 条记录与相同刊号、年份和类别的记录冲突`);
      }
      continue;
    }
    seen.set(key, entry);
    entries.push(entry);
  }
  return entries;
}

function parseCsvEntries(text: string): JournalRankingEntry[] {
  const rows = parseCsvRows(text);
  if (!rows.length) throw catalogError('缺少 CSV 表头');
  const headers = rows[0].map(value => value.trim().toLowerCase());
  if (headers.length !== CATALOG_HEADERS.length || new Set(headers).size !== headers.length
    || CATALOG_HEADERS.some(header => !headers.includes(header))) {
    throw catalogError(`CSV 表头必须包含 ${CATALOG_HEADERS.join(',')}`);
  }
  const indices = CATALOG_HEADERS.map(header => headers.indexOf(header));
  const records: Record<string, unknown>[] = [];
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const values = rows[rowIndex];
    if (values.every(value => !value.trim())) continue;
    if (values.length !== headers.length) throw catalogError(`第 ${rowIndex} 行列数与表头不符`);
    const record: Record<string, unknown> = {};
    CATALOG_HEADERS.forEach((header, column) => { record[header] = values[indices[column]]; });
    records.push(record);
  }
  if (records.length > MAX_CATALOG_ROWS) throw catalogError(`行数超过 ${MAX_CATALOG_ROWS} 条限制`);
  return rowsToEntries(records);
}

export function parseRankingCatalog(text: string, fileName: string): JournalRankingCatalog {
  if (typeof text !== 'string') throw catalogError('文件内容必须是文本');
  if (text.length > MAX_CATALOG_TEXT_LENGTH) throw catalogError(`文件超过 ${MAX_CATALOG_TEXT_LENGTH} 字符限制`);
  const content = text.replace(/^\uFEFF/, '').trim();
  if (!content) throw catalogError('文件内容为空');
  const entries = /^[\[{]/.test(content) ? rowsToEntries(parseJsonRows(content)) : parseCsvEntries(content);
  const safeFileName = typeof fileName === 'string'
    ? safeImportedText(fileName.replace(/[\u0000-\u001f]/g, '').slice(0, 255), 'fileName', false)
    : '';
  return { importedAt: new Date().toISOString(), fileName: safeFileName, entries };
}

const INDEX_CSV_HEADERS = ['index', 'issn', 'year', 'source', 'version'] as const;

function normalizeIndexEntry(row: Record<string, unknown>, index: number, makeError: (message: string) => Error = indexCatalogError): JournalIndexEntry {
  const indexName = normalizeWoSIndex(row.index);
  if (!indexName) throw makeError(`第 ${index} 条记录的 index 不支持`);
  if (typeof row.issn !== 'string') throw makeError(`第 ${index} 条记录缺少 issn`);
  const issn = normalizeIssn(row.issn);
  if (!issn) throw makeError(`第 ${index} 条记录的 issn 校验失败`);

  const rawYear = row.year;
  const yearText = typeof rawYear === 'number' && Number.isInteger(rawYear) ? String(rawYear)
    : typeof rawYear === 'string' ? rawYear.trim() : '';
  if (!/^\d{1,4}$/.test(yearText) || Number(yearText) < 1 || Number(yearText) > 9999) {
    throw makeError(`第 ${index} 条记录的 year 无效`);
  }
  const source = safeImportedText(row.source, 'source', true, makeError);
  const version = safeImportedText(row.version, 'version', true, makeError);
  return { index: indexName, issn, year: Number(yearText), source, version };
}

function indexRowsToEntries(rows: unknown[], makeError: (message: string) => Error = indexCatalogError): JournalIndexEntry[] {
  const entries: JournalIndexEntry[] = [];
  const seen = new Map<string, JournalIndexEntry>();
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw makeError(`第 ${index + 1} 条记录格式无效`);
    const entry = normalizeIndexEntry(row as Record<string, unknown>, index + 1, makeError);
    const key = `${entry.index}\u0000${entry.issn}\u0000${entry.year}`;
    const previous = seen.get(key);
    if (previous) {
      if (previous.source !== entry.source || previous.version !== entry.version) {
        throw makeError(`第 ${index + 1} 条记录与相同索引、刊号和年份的记录冲突`);
      }
      continue;
    }
    seen.set(key, entry);
    entries.push(entry);
  }
  return entries;
}

function parseIndexCsvEntries(text: string): JournalIndexEntry[] {
  const rows = parseCsvRows(text, indexCatalogError);
  if (!rows.length) throw indexCatalogError('缺少 CSV 表头');
  const headers = rows[0].map(value => value.trim().toLowerCase());
  if (headers.length !== INDEX_CSV_HEADERS.length || new Set(headers).size !== headers.length
    || INDEX_CSV_HEADERS.some(header => !headers.includes(header))) {
    throw indexCatalogError(`CSV 表头必须包含 ${INDEX_CSV_HEADERS.join(',')}`);
  }
  const indices = INDEX_CSV_HEADERS.map(header => headers.indexOf(header));
  const records: Record<string, unknown>[] = [];
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const values = rows[rowIndex];
    if (values.every(value => !value.trim())) continue;
    if (values.length !== headers.length) throw indexCatalogError(`第 ${rowIndex} 行列数与表头不符`);
    const record: Record<string, unknown> = {};
    INDEX_CSV_HEADERS.forEach((header, column) => { record[header] = values[indices[column]]; });
    records.push(record);
  }
  if (records.length > MAX_CATALOG_ROWS) throw indexCatalogError(`行数超过 ${MAX_CATALOG_ROWS} 条限制`);
  return indexRowsToEntries(records);
}

export function parseIndexCatalog(text: string, fileName: string): JournalIndexCatalog {
  if (typeof text !== 'string') throw indexCatalogError('文件内容必须是文本');
  if (text.length > MAX_CATALOG_TEXT_LENGTH) throw indexCatalogError(`文件超过 ${MAX_CATALOG_TEXT_LENGTH} 字符限制`);
  const content = text.replace(/^\uFEFF/, '').trim();
  if (!content) throw indexCatalogError('文件内容为空');
  const entries = /^[\[{]/.test(content)
    ? indexRowsToEntries(parseJsonRows(content, indexCatalogError))
    : parseIndexCsvEntries(content);
  const safeFileName = typeof fileName === 'string'
    ? safeImportedText(fileName.replace(/[\u0000-\u001f]/g, '').slice(0, 255), 'fileName', false, indexCatalogError)
    : '';
  return { importedAt: new Date().toISOString(), fileName: safeFileName, entries };
}

function normalizeStoredIndex(entry: unknown, position: number): JournalIndexEntry | undefined {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
  try {
    return normalizeIndexEntry(entry as Record<string, unknown>, position, indexCatalogError);
  } catch {
    return undefined;
  }
}

function normalizeStoredIndexes(entries: unknown): JournalIndexEntry[] {
  if (!Array.isArray(entries)) return [];
  const unique = new Map<string, JournalIndexEntry>();
  entries.forEach((entry, index) => {
    const normalized = normalizeStoredIndex(entry, index + 1);
    if (!normalized) return;
    const key = `${normalized.index}\u0000${normalized.issn}\u0000${normalized.year}\u0000${normalized.source}\u0000${normalized.version}`;
    if (!unique.has(key)) unique.set(key, normalized);
  });
  return [...unique.values()];
}

export function attachJournalIndexes(paper: Paper, catalog?: JournalIndexCatalog): Paper {
  if (!catalog) {
    if (!paper.journalIndexes) return paper;
    return { ...paper, journalIndexes: normalizeStoredIndexes(paper.journalIndexes) };
  }
  const identifiers = new Set<string>();
  for (const value of [...(paper.issn ?? []), paper.issnL ?? '']) {
    const normalized = normalizeIssn(value);
    if (normalized) identifiers.add(normalized);
  }
  const unique = new Map<string, JournalIndexEntry>();
  for (const entry of normalizeStoredIndexes(catalog.entries)) {
    if (!identifiers.has(entry.issn)) continue;
    const key = `${entry.index}\u0000${entry.issn}\u0000${entry.year}\u0000${entry.source}\u0000${entry.version}`;
    if (!unique.has(key)) unique.set(key, entry);
  }
  return { ...paper, journalIndexes: [...unique.values()] };
}

function entryIdentity(entry: JournalRankingEntry): string {
  return [entry.system, normalizeIssn(entry.issn) ?? entry.issn, entry.year, entry.category, entry.quartile, entry.source, entry.version].join('\u0000');
}

export function attachJournalRankings(paper: Paper, catalog?: JournalRankingCatalog): Paper {
  if (!catalog) return paper;
  const identifiers = new Set<string>();
  for (const value of [...(paper.issn ?? []), paper.issnL ?? '']) {
    const normalized = normalizeIssn(value);
    if (normalized) identifiers.add(normalized);
  }
  const unique = new Map<string, JournalRankingEntry>();
  for (const entry of catalog.entries) {
    const normalized = normalizeIssn(entry.issn);
    if (normalized && identifiers.has(normalized)) unique.set(entryIdentity(entry), entry);
  }
  return { ...paper, journalQuartiles: [...unique.values()] };
}

export function countActiveFilters(criteria: SearchCriteria): number {
  return (criteria.timeBands.length > 0 ? 1 : 0)
    + (criteria.workTypes.length > 0 ? 1 : 0)
    + (criteria.casQuartiles.length > 0 ? 1 : 0)
    + (criteria.jcrQuartiles.length > 0 ? 1 : 0)
    + ((criteria.wosIndexes?.length ?? 0) > 0 ? 1 : 0)
    + (criteria.openAccessOnly ? 1 : 0);
}
