import type { AnalysisReport, AnalysisPaperSnapshot, AnalysisSource, AnalysisCitation } from './literature-analysis';
const ANALYSIS_DIMENSIONS = [
  { key: 'research_question', label: '研究问题' }, { key: 'method', label: '研究方法' },
  { key: 'dataset', label: '数据集' }, { key: 'metrics', label: '评价指标' },
  { key: 'results', label: '主要结果' }, { key: 'limitations', label: '研究局限' },
] as const;
const dimensionKeys = ANALYSIS_DIMENSIONS.map(item => item.key);
const ANALYSIS_TOKEN_BUDGET = 14_000;
const ANALYSIS_MISSING = '已发送片段中未定位';
const ANALYSIS_UNAVAILABLE = '无可用材料';
const MAX_SOURCES_PER_PAPER = 12;
const MIN_QUOTE_CHARS = 32;
const MAX_QUOTE_CHARS = 1600;
const SHA256 = /^[a-f0-9]{64}$/;
type CitationScope = { readonly papers: readonly { readonly sources: readonly AnalysisSource[] }[] };
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
function normalizeEvidenceText(value: string): string {
  return value.toLowerCase().replace(/ﬁ/g, 'fi').replace(/ﬂ/g, 'fl')
    .replace(/[‐-―]/g, '-').replace(/-\s+/g, '').replace(/\s+/g, ' ').trim();
}
function usableText(value: string): boolean {
  const text = normalizeEvidenceText(value);
  if (/^(?:no (?:abstract|full ?text|text)(?: is)? (?:available|provided)|(?:abstract|full ?text) (?:unavailable|not available)|n\/?a|none|无摘要|暂无摘要|未提供摘要|摘要缺失|摘要不可用|暂无全文|无可用材料)[.!。\s]*$/i.test(text)) return false;
  return text.replace(/\s/g, '').length >= 32 && (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 24;
}

function substantialQuote(value: string): boolean {
  const text = normalizeEvidenceText(value);
  return value.length <= MAX_QUOTE_CHARS && text.length >= MIN_QUOTE_CHARS
    && (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 24;
}

function findCitationSource(report: CitationScope, citation: AnalysisCitation): AnalysisSource | undefined {
  const matches = report.papers.flatMap((paper) => paper.sources).filter((source) => source.key === citation.sourceKey);
  return matches.length === 1 && matches[0].paperId === citation.paperId ? matches[0] : undefined;
}

/** This verifies quote provenance in the saved snapshot, never semantic support. */
export function reportCitationStatus(report: CitationScope, citation: unknown): 'fulltext' | 'abstract' | 'invalid' {
  if (!isRecord(citation) || typeof citation.paperId !== 'string' || typeof citation.sourceKey !== 'string' || typeof citation.quote !== 'string' || !substantialQuote(citation.quote)) return 'invalid';
  const source = findCitationSource(report, citation as unknown as AnalysisCitation);
  if (!source || !SHA256.test(source.textHash) || !normalizeEvidenceText(source.text).includes(normalizeEvidenceText(citation.quote))) return 'invalid';
  return source.kind;
}

function nonemptyString(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim());
}
function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}
function positiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}
function uniqueStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(nonemptyString) && new Set(value).size === value.length;
}
function validMetadataCheck(value: unknown): boolean {
  if (!isRecord(value) || value.version !== 1 || !['verified', 'unverified', 'conflict', 'retracted'].includes(String(value.status))
    || !nonemptyString(value.checkedAt) || !Number.isFinite(Date.parse(value.checkedAt))
    || value.provider !== undefined && !['Crossref', 'DataCite'].includes(String(value.provider))
    || ![value.recordUrl, value.doi, value.fingerprint].every(optionalString)
    || !isRecord(value.checks) || !Array.isArray(value.reasons) || !value.reasons.every((reason) => typeof reason === 'string')) return false;
  const checks = value.checks;
  return ['doi', 'title', 'authors', 'year'].every((key) => typeof checks[key] === 'boolean');
}
function validJournalIndex(value: unknown): boolean {
  return isRecord(value) && ['SCIE', 'SSCI', 'AHCI', 'ESCI'].includes(String(value.index))
    && nonemptyString(value.issn) && positiveInteger(value.year) && nonemptyString(value.source) && nonemptyString(value.version);
}
function validJournalQuartile(value: unknown): boolean {
  return isRecord(value) && ['cas', 'jcr'].includes(String(value.system))
    && nonemptyString(value.issn) && positiveInteger(value.year) && nonemptyString(value.category)
    && typeof value.quartile === 'number' && [1, 2, 3, 4].includes(value.quartile) && nonemptyString(value.source) && nonemptyString(value.version);
}
function validOptionalStringArray(value: unknown): boolean {
  return value === undefined || Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/**
 * Synchronous persistence guard for structure, ownership and quote provenance.
 * SHA-256 is created asynchronously by the builder. Current-input comparison is
 * asynchronous too, and is exposed separately by isAnalysisReportStale.
 */
export function validateReportSnapshot(value: unknown): value is AnalysisReport {
  if (!isRecord(value) || value.version !== 1 || !nonemptyString(value.id) || !nonemptyString(value.projectId)
    || typeof value.projectName !== 'string' || typeof value.focus !== 'string'
    || !nonemptyString(value.generatedAt) || !Number.isFinite(Date.parse(value.generatedAt))
    || !uniqueStrings(value.paperIds) || value.paperIds.length < 2 || value.paperIds.length > 5
    || !['local', 'llm'].includes(String(value.mode)) || value.semanticVerified !== false
    || !nonemptyString(value.inputFingerprint) || !SHA256.test(value.inputFingerprint)
    || !nonemptyString(value.note) || !nonemptyString(value.comparabilityNote)
    || !positiveInteger(value.usedTokens) || value.usedTokens > ANALYSIS_TOKEN_BUDGET || typeof value.truncated !== 'boolean'
    || !Array.isArray(value.dimensions) || value.dimensions.length !== ANALYSIS_DIMENSIONS.length
    || !value.dimensions.every((entry, index) => isRecord(entry) && entry.key === ANALYSIS_DIMENSIONS[index].key && entry.label === ANALYSIS_DIMENSIONS[index].label)
    || !Array.isArray(value.papers) || value.papers.length !== value.paperIds.length) return false;
  const sourceKeys = new Set<string>();
  const papers: AnalysisPaperSnapshot[] = [];
  let available = 0;
  for (const [index, paper] of value.papers.entries()) {
    if (!isRecord(paper) || paper.paperId !== value.paperIds[index] || typeof paper.title !== 'string'
      || !Array.isArray(paper.authors) || !paper.authors.every((author) => typeof author === 'string')
      || !['fulltext', 'abstract-only', 'metadata-only'].includes(String(paper.fullTextStatus))
      || !['fulltext', 'abstract', 'unavailable'].includes(String(paper.materialStatus))
      || !nonemptyString(paper.materialNote) || typeof paper.sampled !== 'boolean'
      || ![paper.titleOriginal, paper.venue, paper.doi, paper.sourceUrl, paper.citationCountDate, paper.publicationDate, paper.issnL, paper.fileHash].every(optionalString)
      || paper.source !== undefined && !['OpenAlex', 'Local import', '手动录入'].includes(String(paper.source))
      || paper.metadataStatus !== undefined && !['verified', 'needs-review'].includes(String(paper.metadataStatus))
      || paper.metadataCheck !== undefined && !validMetadataCheck(paper.metadataCheck)
      || paper.workType !== undefined && !['article', 'review', 'other'].includes(String(paper.workType))
      || paper.citationCount !== undefined && (!Number.isSafeInteger(paper.citationCount) || Number(paper.citationCount) < 0)
      || !validOptionalStringArray(paper.issn)
      || paper.journalIndexes !== undefined && (!Array.isArray(paper.journalIndexes) || !paper.journalIndexes.every(validJournalIndex))
      || paper.journalQuartiles !== undefined && (!Array.isArray(paper.journalQuartiles) || !paper.journalQuartiles.every(validJournalQuartile))
      || paper.year !== undefined && (!positiveInteger(paper.year) || Number(paper.year) > 9999)
      || !Array.isArray(paper.sources) || paper.sources.length > MAX_SOURCES_PER_PAPER) return false;
    if (paper.materialStatus === 'unavailable' ? paper.sources.length !== 0 : paper.sources.length === 0) return false;
    if (paper.sources.length) available += 1;
    for (const source of paper.sources) {
      if (!isRecord(source) || !nonemptyString(source.key) || sourceKeys.has(source.key) || source.paperId !== paper.paperId
        || source.kind !== paper.materialStatus || typeof source.text !== 'string' || !usableText(source.text)
        || !nonemptyString(source.textHash) || !SHA256.test(source.textHash) || !optionalString(source.fileHash)
        || source.page !== undefined && !positiveInteger(source.page) || source.paragraph !== undefined && !positiveInteger(source.paragraph)
        || source.kind === 'fulltext' && !positiveInteger(source.page)
        || source.kind === 'abstract' && (source.page !== undefined || source.fileHash !== undefined || !positiveInteger(source.paragraph))
        || source.kind === 'fulltext' && paper.fileHash !== undefined && source.fileHash?.toLowerCase() !== String(paper.fileHash).toLowerCase()) return false;
      sourceKeys.add(source.key);
    }
    papers.push(paper as unknown as AnalysisPaperSnapshot);
  }
  if (available < 2 || !Array.isArray(value.matrix) || value.matrix.length !== papers.length || !Array.isArray(value.insights) || value.insights.length > 12) return false;
  const scope = { papers };
  for (const [index, row] of value.matrix.entries()) {
    if (!isRecord(row) || row.paperId !== value.paperIds[index] || !isRecord(row.cells) || Object.keys(row.cells).length !== dimensionKeys.length) return false;
    for (const dimension of dimensionKeys) {
      const cell = row.cells[dimension];
      if (!isRecord(cell) || !nonemptyString(cell.text) || cell.semanticVerified !== false || !Array.isArray(cell.citations)
        || cell.citations.some((citation) => !isRecord(citation) || citation.paperId !== row.paperId || reportCitationStatus(scope, citation) === 'invalid')) return false;
      if (!cell.citations.length && cell.text !== (papers[index].materialStatus === 'unavailable' ? ANALYSIS_UNAVAILABLE : ANALYSIS_MISSING)) return false;
      if (cell.citations.length && [ANALYSIS_UNAVAILABLE, ANALYSIS_MISSING].includes(cell.text)) return false;
    }
  }
  const insightIds = new Set<string>();
  for (const insight of value.insights) {
    if (!isRecord(insight) || !nonemptyString(insight.id) || insightIds.has(insight.id) || !['commonality', 'difference', 'check'].includes(String(insight.kind))
      || !nonemptyString(insight.statement) || insight.semanticVerified !== false || !uniqueStrings(insight.paperIds) || insight.paperIds.length < 2
      || !Array.isArray(insight.citations) || insight.citations.some((citation) => reportCitationStatus(scope, citation) === 'invalid')) return false;
    const citedIds = [...new Set(insight.citations.map((citation) => (citation as AnalysisCitation).paperId))].sort();
    if (JSON.stringify([...insight.paperIds].sort()) !== JSON.stringify(citedIds)) return false;
    insightIds.add(insight.id);
  }
  if (value.mode === 'local' && value.insights.length) return false;
  return true;
}

