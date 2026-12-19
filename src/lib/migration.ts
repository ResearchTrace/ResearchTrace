import type {
  AppState,
  ComparisonFields,
  Evidence,
  GapCandidate,
  OutlineNode,
  Paper,
  Project,
  ReadingReview,
  ReviewEvidence,
  WorkflowState,
} from '../types';
import { pdfLinks } from './pdf-sources';
import { createId, createInitialState, defaultOutline, isResultSection, PLAN_CLAIM, CURRENT_PROJECT_SCHEMA, CURRENT_WORKSPACE_SCHEMA } from '../types';
import { isVerifiedPaper, normalizeDoi } from './metadata';
import { normalizeIssn, parseIndexCatalog, parseRankingCatalog } from './search-criteria';
import { migrateAnalysisMetadata, restoreAnalysisMetadata } from './analysis-migration';
import type { AnalysisReport } from './literature-analysis';
import { validateReportSnapshot } from './report-schema';
import type { ReaderAnchor, ReaderAnnotation, ReaderCard, ReaderCardEvidence } from './reader-tools';

export { CURRENT_PROJECT_SCHEMA, CURRENT_WORKSPACE_SCHEMA } from '../types';

const REVIEW_DIMENSIONS: ReviewEvidence['dimension'][] = ['research_question', 'method', 'data', 'conclusion', 'innovation', 'limitations'];
const WORKFLOW_STAGES: WorkflowState['stage'][] = ['reading', 'comparison', 'gaps', 'outline'];
const EPOCH = new Date(0).toISOString();

type RecordValue = Record<string, unknown>;
type WorkflowMode = 'llm' | 'local' | 'mixed';
type WorkflowStatus = WorkflowState['status'];
type PaperSource = Paper['source'];

function isRecord(value: unknown): value is RecordValue {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function safeMode(value: unknown): 'llm' | 'local' {
  return value === 'llm' ? 'llm' : 'local';
}

function safeWorkflowMode(value: unknown): WorkflowMode {
  if (value === 'llm' || value === 'local' || value === 'mixed') return value;
  return 'local';
}

function safeWorkflowStage(value: unknown): WorkflowState['stage'] {
  return WORKFLOW_STAGES.includes(value as WorkflowState['stage']) ? value as WorkflowState['stage'] : 'reading';
}

function safeWorkflowStatus(value: unknown): WorkflowStatus {
  return value === 'running' || value === 'paused' || value === 'completed' || value === 'failed' ? value : 'paused';
}

function safePaperSource(value: unknown): PaperSource {
  if (typeof value === 'string') return value as PaperSource;
  return '手动录入';
}

function safeMetadataStatus(value: unknown): Paper['metadataStatus'] {
  return value === 'verified' ? 'verified' : 'needs-review';
}

function safeFullTextStatus(value: unknown): Paper['fullTextStatus'] {
  return value === 'fulltext' || value === 'abstract-only' || value === 'metadata-only' ? value : 'metadata-only';
}

function safeReadingStatus(value: unknown): Paper['readingStatus'] {
  return value === 'to-read' || value === 'reading' || value === 'read' || value === 'key-reference' ? value : 'to-read';
}

const SHA256 = /^[a-f0-9]{64}$/i;
const READER_TEXT_HASH = /^[a-f0-9]{8}$/i;
const ANALYSIS_DIMENSION_KEYS = ['research_question', 'method', 'dataset', 'metrics', 'results', 'limitations'] as const;
const READER_CARD_FIELDS = ['background', 'goal', 'question', 'innovation', 'method', 'experiment', 'dataset_metrics', 'results', 'limitations', 'reproduction', 'relevance'] as const;
const READER_ANNOTATION_SOURCES = ['manual', 'local', 'ai'] as const;
const READER_ANNOTATION_STATUSES = ['accepted', 'ignored'] as const;

function safeHash(value: unknown, pattern: RegExp = SHA256): string | undefined {
  return typeof value === 'string' && pattern.test(value.trim()) ? value.trim().toLowerCase() : undefined;
}

function safeDate(value: unknown, fallback = EPOCH): string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : fallback;
}

function migrateReaderAnchor(value: unknown, ownerPaperId?: string): ReaderAnchor | undefined {
  if (!isRecord(value)) return undefined;
  const paperId = typeof value.paperId === 'string' && value.paperId.trim() ? value.paperId : ownerPaperId;
  const page = integer(value.page);
  const start = integer(value.start);
  const end = integer(value.end);
  const paragraphId = typeof value.paragraphId === 'string' && value.paragraphId.trim() ? value.paragraphId.trim() : undefined;
  const quote = typeof value.quote === 'string' && value.quote.trim() ? value.quote : undefined;
  if (!paperId || !paragraphId || !quote || page === undefined || page < 1 || start === undefined || start < 0 || end === undefined || end <= start) return undefined;
  const next: RecordValue = { paperId, page, paragraphId, start, end, quote };
  const fileHash = safeHash(value.fileHash);
  const textHash = safeHash(value.textHash, READER_TEXT_HASH);
  if (fileHash) next.fileHash = fileHash;
  if (textHash) next.textHash = textHash;
  return next as unknown as ReaderAnchor;
}

function migrateReaderAnnotation(value: unknown, ownerPaperId: string): ReaderAnnotation | undefined {
  if (!isRecord(value)) return undefined;
  const anchor = migrateReaderAnchor(value.anchor, ownerPaperId);
  if (!anchor || anchor.paperId !== ownerPaperId || typeof value.id !== 'string' || !value.id.trim() || typeof value.comment !== 'string') return undefined;
  const next: RecordValue = {
    id: value.id,
    anchor,
    category: typeof value.category === 'string' && value.category.trim() ? value.category.trim() : 'other',
    comment: value.comment,
    source: READER_ANNOTATION_SOURCES.includes(value.source as typeof READER_ANNOTATION_SOURCES[number]) ? value.source : 'manual',
    status: READER_ANNOTATION_STATUSES.includes(value.status as typeof READER_ANNOTATION_STATUSES[number]) ? value.status : 'accepted',
    createdAt: safeDate(value.createdAt),
  };
  if (typeof value.updatedAt === 'string' && Number.isFinite(Date.parse(value.updatedAt))) next.updatedAt = value.updatedAt;
  return next as unknown as ReaderAnnotation;
}

function migrateReaderCard(value: unknown, ownerPaperId: string): ReaderCard | undefined {
  if (!isRecord(value) || typeof value.paperId !== 'string' || value.paperId !== ownerPaperId) return undefined;
  const next: RecordValue = { paperId: ownerPaperId };
  const fileHash = safeHash(value.fileHash);
  if (fileHash) next.fileHash = fileHash;
  for (const field of READER_CARD_FIELDS) next[field] = stringValue(value[field], '');
  next.evidence = Array.isArray(value.evidence) ? value.evidence.flatMap((entry) => {
    if (!isRecord(entry) || !READER_CARD_FIELDS.includes(entry.field as typeof READER_CARD_FIELDS[number])) return [];
    const anchor = migrateReaderAnchor(entry.anchor, ownerPaperId);
    return anchor && anchor.paperId === ownerPaperId ? [{ field: entry.field as ReaderCardEvidence['field'], anchor }] : [];
  }) : [];
  next.updatedAt = safeDate(value.updatedAt);
  return next as unknown as ReaderCard;
}

function safeEvidenceStatus(value: unknown): Evidence['status'] {
  return value === 'fulltext' || value === 'abstract' || value === 'analysis' || value === 'insufficient' ? value : 'insufficient';
}

function safeGapStatus(value: unknown): GapCandidate['status'] {
  return value === 'reviewed' ? 'reviewed' : 'draft';
}

function safeOutlineStatus(value: unknown): OutlineNode['status'] {
  return value === 'confirmed' || value === 'needs-evidence' || value === 'planned' ? value : 'planned';
}

function emptyComparison(): ComparisonFields {
  return {
    researchQuestion: '未报告',
    method: '未报告',
    sample: '未报告',
    conclusion: '未报告',
    limitation: '未报告',
    extension: '未报告',
  };
}

function migrateReviewEvidence(value: unknown, ownerPaperId?: string): ReviewEvidence | undefined {
  if (!isRecord(value)) return undefined;
  const dimension = REVIEW_DIMENSIONS.includes(value.dimension as ReviewEvidence['dimension'])
    ? value.dimension as ReviewEvidence['dimension']
    : undefined;
  const snippet = typeof value.snippet === 'string' ? value.snippet : undefined;
  const paperId = typeof value.paperId === 'string' ? value.paperId : ownerPaperId;
  if (!dimension || !snippet || !paperId) return undefined;

  const next: RecordValue = { ...value, dimension, paperId, snippet };
  const page = integer(value.page);
  if (page !== undefined) next.page = page;
  else delete next.page;
  return next as unknown as ReviewEvidence;
}

function migrateReadingReview(value: unknown, ownerPaperId?: string): ReadingReview | undefined {
  if (!isRecord(value)) return undefined;
  const evidence = Array.isArray(value.evidence)
    ? value.evidence.flatMap((item) => {
      const migrated = migrateReviewEvidence(item, ownerPaperId);
      return migrated ? [migrated] : [];
    })
    : [];
  const pendingEvidenceDimensions = Array.isArray(value.pendingEvidenceDimensions)
    ? value.pendingEvidenceDimensions.filter((item): item is ReviewEvidence['dimension'] => REVIEW_DIMENSIONS.includes(item as ReviewEvidence['dimension']))
    : REVIEW_DIMENSIONS.filter((dimension) => !evidence.some((item) => item.dimension === dimension));

  const next: RecordValue = {
    ...value,
    research_question: stringValue(value.research_question, '未报告'),
    method: stringValue(value.method, '未报告'),
    data: stringValue(value.data, '未报告'),
    conclusion: stringValue(value.conclusion, '未报告'),
    innovation: stringValue(value.innovation, '未报告'),
    limitations: stringValue(value.limitations, '未报告'),
    evidence,
    pendingEvidenceDimensions,
    mode: safeMode(value.mode),
    truncated: typeof value.truncated === 'boolean' ? value.truncated : false,
    used_tokens: finiteNumber(value.used_tokens) ?? 0,
    updatedAt: stringValue(value.updatedAt, EPOCH),
  };
  return next as unknown as ReadingReview;
}

function migratePaper(value: unknown): Paper | undefined {
  if (!isRecord(value)) return undefined;
  const id = stringValue(value.id, createId('paper'));
  const next: RecordValue = {
    ...value,
    id,
    title: stringValue(value.title, '未命名论文'),
    authors: stringList(value.authors),
    source: safePaperSource(value.source),
    metadataStatus: safeMetadataStatus(value.metadataStatus),
    fullTextStatus: safeFullTextStatus(value.fullTextStatus),
    ...(value.fullTextFetchStatus === 'queued' || value.fullTextFetchStatus === 'downloading' || value.fullTextFetchStatus === 'ready' || value.fullTextFetchStatus === 'failed'
      ? { fullTextFetchStatus: value.fullTextStatus === 'fulltext' ? 'ready' : value.fullTextFetchStatus === 'downloading' ? 'failed' : value.fullTextFetchStatus }
      : {}),
    readingStatus: safeReadingStatus(value.readingStatus),
    addedAt: stringValue(value.addedAt, EPOCH),
    notes: stringValue(value.notes, ''),
  };
  next.doi = normalizeDoi(typeof value.doi === 'string' ? value.doi : undefined);
  if (value.openAccess === true) next.openAccess = true; else delete next.openAccess;
  if (value.fullTextFetchStatus === 'queued' || value.fullTextFetchStatus === 'downloading' || value.fullTextFetchStatus === 'ready' || value.fullTextFetchStatus === 'failed') {
    next.fullTextFetchStatus = value.fullTextStatus === 'fulltext' ? 'ready' : value.fullTextFetchStatus === 'downloading' ? 'failed' : value.fullTextFetchStatus;
  } else delete next.fullTextFetchStatus;
  if (typeof value.fullTextFetchError === 'string' && value.fullTextFetchError.trim()) next.fullTextFetchError = value.fullTextFetchError.slice(0, 500); else delete next.fullTextFetchError;
  if (typeof value.fullTextFetchUpdatedAt === 'string' && Number.isFinite(Date.parse(value.fullTextFetchUpdatedAt))) next.fullTextFetchUpdatedAt = value.fullTextFetchUpdatedAt; else delete next.fullTextFetchUpdatedAt;
  const year = integer(value.year); if (year && year >= 1500 && year <= new Date().getFullYear() + 1) next.year = year; else delete next.year;
  const date = typeof value.publicationDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.publicationDate) ? new Date(`${value.publicationDate}T00:00:00Z`) : undefined;
  if (date && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value.publicationDate) {
    next.publicationDate = value.publicationDate;
    next.publicationDatePrecision = ['day', 'month', 'year'].includes(String(value.publicationDatePrecision)) ? value.publicationDatePrecision : 'day';
  } else { delete next.publicationDate; delete next.publicationDatePrecision; }
  if (['article', 'review', 'other'].includes(String(value.workType))) next.workType = value.workType; else delete next.workType;
  next.issn = stringList(value.issn).flatMap(id => { const valid = normalizeIssn(id); return valid ? [valid] : []; });
  next.issnL = typeof value.issnL === 'string' ? normalizeIssn(value.issnL) : undefined;
  next.matchedQueries = stringList(value.matchedQueries).slice(0, 10);
  const cited = finiteNumber(value.citationCount); if (cited !== undefined && cited >= 0) next.citationCount = Math.floor(cited); else delete next.citationCount;
  const relevance = finiteNumber(value.relevanceScore); if (relevance !== undefined) next.relevanceScore = relevance; else delete next.relevanceScore;
  next.isRetracted = value.isRetracted === true; next.hasCorrection = value.hasCorrection === true;
  if (isRecord(value.metadataCheck)) {
    const check = value.metadataCheck, flags = isRecord(check.checks) ? check.checks : {};
    if (check.version === 1 && ['verified', 'unverified', 'conflict', 'retracted'].includes(String(check.status)) && typeof check.checkedAt === 'string' && Number.isFinite(Date.parse(check.checkedAt))) {
      next.metadataCheck = { version: 1, status: check.status, checkedAt: check.checkedAt,
        provider: check.provider === 'Crossref' || check.provider === 'DataCite' ? check.provider : undefined,
        doi: normalizeDoi(typeof check.doi === 'string' ? check.doi : undefined),
        recordUrl: typeof check.recordUrl === 'string' && /^https:\/\/(?:api\.crossref\.org|api\.datacite\.org)\//.test(check.recordUrl) ? check.recordUrl : undefined,
        fingerprint: typeof check.fingerprint === 'string' ? check.fingerprint : undefined,
        checks: { doi: flags.doi === true, title: flags.title === true, authors: flags.authors === true, year: flags.year === true },
        reasons: stringList(check.reasons).slice(0, 20) };
    } else delete next.metadataCheck;
  } else delete next.metadataCheck;
  if (Array.isArray(value.journalQuartiles) && value.journalQuartiles.length) {
    try { next.journalQuartiles = parseRankingCatalog(JSON.stringify(value.journalQuartiles), 'saved-rankings.json').entries; }
    catch { delete next.journalQuartiles; }
  } else delete next.journalQuartiles;
  if (Array.isArray(value.journalIndexes) && value.journalIndexes.length) {
    try { next.journalIndexes = parseIndexCatalog(JSON.stringify(value.journalIndexes), 'saved-indexes.json').entries; }
    catch { delete next.journalIndexes; }
  } else delete next.journalIndexes;
  if (typeof value.openAccessPdfUrl === 'string') {
    try { const url = new URL(value.openAccessPdfUrl); if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) next.openAccessPdfUrl = url.href; else delete next.openAccessPdfUrl; }
    catch { delete next.openAccessPdfUrl; }
  } else delete next.openAccessPdfUrl;
  if (Array.isArray(value.pdfAlternatives)) next.pdfAlternatives = pdfLinks(value.pdfAlternatives).filter(url => url !== next.openAccessPdfUrl);
  else delete next.pdfAlternatives;
  if (!isVerifiedPaper(next as unknown as Paper)) {
    next.metadataStatus = 'needs-review';
    if (value.metadataStatus === 'verified') next.verificationNote = '旧记录缺少完整审核依据或字段已修改，请重新核验。';
  }
  const review = migrateReadingReview(value.readingReview, id);
  if (review) next.readingReview = review;
  else if ('readingReview' in value) delete next.readingReview;
  if (Array.isArray(value.annotations)) {
    const annotations = value.annotations.flatMap((item) => {
      const annotation = migrateReaderAnnotation(item, id);
      return annotation ? [annotation] : [];
    });
    if (annotations.length) next.annotations = annotations;
    else delete next.annotations;
  } else if ('annotations' in value) delete next.annotations;
  if ('readingCard' in value) {
    const card = migrateReaderCard(value.readingCard, id);
    if (card) next.readingCard = card;
    else delete next.readingCard;
  }
  return next as unknown as Paper;
}

function migrateEvidence(value: unknown): Evidence | undefined {
  if (!isRecord(value)) return undefined;
  const next: RecordValue = {
    ...value,
    id: stringValue(value.id, createId('evidence')),
    paperId: stringValue(value.paperId, ''),
    excerpt: stringValue(value.excerpt, ''),
    label: stringValue(value.label, '原文摘录'),
    status: safeEvidenceStatus(value.status),
    createdAt: stringValue(value.createdAt, EPOCH),
  };
  const page = integer(value.page);
  if (page !== undefined) next.page = page;
  else if ('page' in next) delete next.page;
  if (value.mode === 'llm' || value.mode === 'local') next.mode = value.mode;
  else if ('mode' in next) delete next.mode;
  return next as unknown as Evidence;
}

function migrateComparison(value: unknown): ComparisonFields {
  const source = isRecord(value) ? value : {};
  const fallback = emptyComparison();
  return {
    ...source,
    researchQuestion: stringValue(source.researchQuestion, fallback.researchQuestion),
    method: stringValue(source.method, fallback.method),
    sample: stringValue(source.sample, fallback.sample),
    conclusion: stringValue(source.conclusion, fallback.conclusion),
    limitation: stringValue(source.limitation, fallback.limitation),
    extension: stringValue(source.extension, fallback.extension),
  } as ComparisonFields;
}

function preserveComparisonSources(value: unknown): Project['comparisonSources'] {
  if (!isRecord(value)) return undefined;
  const next: RecordValue = {};
  for (const [paperId, row] of Object.entries(value)) next[paperId] = isRecord(row) ? { ...row } : row;
  return next as Project['comparisonSources'];
}

function migrateGap(value: unknown): GapCandidate | undefined {
  if (!isRecord(value)) return undefined;
  const next: RecordValue = {
    ...value,
    id: stringValue(value.id, createId('gap')),
    statement: stringValue(value.statement, ''),
    importance: stringValue(value.importance, ''),
    feasibility: stringValue(value.feasibility, ''),
    risks: stringValue(value.risks, ''),
    evidenceIds: stringList(value.evidenceIds),
    nextStep: stringValue(value.nextStep, ''),
    counterEvidence: stringValue(value.counterEvidence, ''),
    paperIds: stringList(value.paperIds),
    status: safeGapStatus(value.status),
  };
  return next as unknown as GapCandidate;
}

function migrateOutlineNode(value: unknown): OutlineNode | undefined {
  if (!isRecord(value)) return undefined;
  const next: RecordValue = {
    ...value,
    id: stringValue(value.id, createId('outline')),
    section: stringValue(value.section, '未命名章节'),
    purpose: stringValue(value.purpose, ''),
    coreQuestion: stringValue(value.coreQuestion, ''),
    claim: stringValue(value.claim, ''),
    todo: stringValue(value.todo, ''),
    evidenceIds: stringList(value.evidenceIds),
    status: safeOutlineStatus(value.status),
  };
  return next as unknown as OutlineNode;
}

function migrateDirection(value: unknown): NonNullable<Project['directions']>[number] | undefined {
  if (!isRecord(value)) return undefined;
  const trends = ['待判断', '相对成熟', '存在争议', '新兴方向'] as const;
  const next: RecordValue = {
    ...value,
    id: stringValue(value.id, createId('direction')),
    title: stringValue(value.title, ''),
    summary: stringValue(value.summary, ''),
    question: stringValue(value.question, ''),
    methods: stringValue(value.methods, ''),
    trend: trends.includes(value.trend as typeof trends[number]) ? value.trend : '待判断',
    paperIds: stringList(value.paperIds),
  };
  return next as unknown as NonNullable<Project['directions']>[number];
}

function migrateWorkflow(value: unknown, recoverInterrupted: boolean): WorkflowState | undefined {
  if (!isRecord(value)) return undefined;
  const previousStatus = safeWorkflowStatus(value.status);
  const next: RecordValue = {
    ...value,
    id: stringValue(value.id, createId('workflow')),
    status: recoverInterrupted && previousStatus === 'running' ? 'paused' : previousStatus,
    stage: safeWorkflowStage(value.stage),
    paperIds: stringList(value.paperIds),
    completedPaperIds: stringList(value.completedPaperIds),
    mode: safeWorkflowMode(value.mode),
    message: stringValue(value.message, '已迁移旧工作流记录，可继续运行。'),
    updatedAt: stringValue(value.updatedAt, EPOCH),
  };
  if (isRecord(value.stageModes)) next.stageModes = { ...value.stageModes };
  else if ('stageModes' in next) delete next.stageModes;
  return next as unknown as WorkflowState;
}

function migrateAnalysisReport(value: unknown, ownerProjectId: string, paperMap?: Map<string, string>): AnalysisReport | undefined {
  if (!validateReportSnapshot(value)) return undefined;
  if (!paperMap) return value.projectId === ownerProjectId ? JSON.parse(JSON.stringify(value)) as AnalysisReport : undefined;
  const mappedId = (id: string): string => {
    const next = paperMap.get(id);
    if (!next) throw new Error('报告引用的论文未包含在备份中。');
    return next;
  };
  try {
    const copy = JSON.parse(JSON.stringify(value)) as AnalysisReport;
    const citation = (item: typeof copy.matrix[number]['cells']['method']['citations'][number]) => ({ ...item, paperId: mappedId(item.paperId) });
    return {
      ...copy, id: createId('analysis-report'), projectId: ownerProjectId, paperIds: copy.paperIds.map(mappedId),
      papers: copy.papers.map(paper => ({ ...paper, paperId: mappedId(paper.paperId), sources: paper.sources.map(source => ({ ...source, paperId: mappedId(source.paperId) })) })),
      matrix: copy.matrix.map(row => ({ ...row, paperId: mappedId(row.paperId), cells: Object.fromEntries(ANALYSIS_DIMENSION_KEYS.map(key => [key, { ...row.cells[key], citations: row.cells[key].citations.map(citation) }])) as unknown as typeof row.cells })),
      insights: copy.insights.map(item => ({ ...item, paperIds: item.paperIds.map(mappedId), citations: item.citations.map(citation) })),
      inputFingerprint: '0'.repeat(64),
      note: `${copy.note} 从 JSON 备份恢复，原文未随备份保存，当前文件和引用定位需重新核对。`,
    };
  } catch { return undefined; }
}

export function migrateProjectData(raw: Project, recoverInterrupted = false): Project {
  const source: RecordValue = isRecord(raw) ? raw : {};
  const papers = Array.isArray(source.papers)
    ? source.papers.flatMap((item) => {
      const paper = migratePaper(item);
      return paper ? [paper] : [];
    })
    : [];
  const evidences = Array.isArray(source.evidences)
    ? source.evidences.flatMap((item) => {
      const evidence = migrateEvidence(item);
      return evidence ? [evidence] : [];
    })
    : [];

  const comparisons: Record<string, ComparisonFields> = {};
  if (isRecord(source.comparisons)) {
    for (const [paperId, comparison] of Object.entries(source.comparisons)) comparisons[paperId] = migrateComparison(comparison);
  }
  for (const paper of papers) if (!comparisons[paper.id]) comparisons[paper.id] = emptyComparison();

  const gaps = Array.isArray(source.gaps)
    ? source.gaps.flatMap((item) => {
      const gap = migrateGap(item);
      return gap ? [gap] : [];
    })
    : [];
  const outlineSource = source.outline;
  const hasOutline = Array.isArray(outlineSource);
  const outline = hasOutline
    ? outlineSource.flatMap((item: unknown) => {
      const node = migrateOutlineNode(item);
      return node ? [node] : [];
    })
    : defaultOutline();
  const directions = Array.isArray(source.directions)
    ? source.directions.flatMap((item) => {
      const direction = migrateDirection(item);
      return direction ? [direction] : [];
    })
    : [];
  const previousOutlineSource = source.previousOutline;
  const previousOutline = Array.isArray(previousOutlineSource)
    ? previousOutlineSource.flatMap((item: unknown) => {
      const node = migrateOutlineNode(item);
      return node ? [node] : [];
    })
    : undefined;
  const workflow = migrateWorkflow(source.workflow, recoverInterrupted);
  const now = new Date().toISOString();
  const next: RecordValue = {
    ...source,
    schemaVersion: CURRENT_PROJECT_SCHEMA,
    id: stringValue(source.id, createId('project')),
    name: stringValue(source.name, '未命名课题'),
    focus: stringValue(source.focus, ''),
    description: stringValue(source.description, ''),
    keywords: stringList(source.keywords),
    createdAt: stringValue(source.createdAt, now),
    updatedAt: stringValue(source.updatedAt, now),
    papers,
    evidences,
    comparisons,
    gaps,
    outline,
    directions,
    draftText: stringValue(source.draftText, ''),
  };
  if (isRecord(source.journalRankings) && Array.isArray(source.journalRankings.entries)) {
    try {
      const catalog = parseRankingCatalog(JSON.stringify(source.journalRankings.entries), stringValue(source.journalRankings.fileName, 'imported-rankings.json'));
      next.journalRankings = { ...catalog, importedAt: typeof source.journalRankings.importedAt === 'string' && Number.isFinite(Date.parse(source.journalRankings.importedAt)) ? source.journalRankings.importedAt : catalog.importedAt };
    } catch { delete next.journalRankings; }
  } else delete next.journalRankings;
  if (isRecord(source.journalIndexes) && Array.isArray(source.journalIndexes.entries)) {
    try {
      const catalog = parseIndexCatalog(JSON.stringify(source.journalIndexes.entries), stringValue(source.journalIndexes.fileName, 'imported-indexes.json'));
      next.journalIndexes = { ...catalog, importedAt: typeof source.journalIndexes.importedAt === 'string' && Number.isFinite(Date.parse(source.journalIndexes.importedAt)) ? source.journalIndexes.importedAt : catalog.importedAt };
    } catch { delete next.journalIndexes; }
  } else delete next.journalIndexes;
  if (previousOutline) next.previousOutline = previousOutline;
  else if ('previousOutline' in next) delete next.previousOutline;
  const comparisonSources = preserveComparisonSources(source.comparisonSources);
  if (comparisonSources) next.comparisonSources = comparisonSources;
  else if ('comparisonSources' in next) delete next.comparisonSources;
  if (workflow) next.workflow = workflow;
  else if ('workflow' in next) delete next.workflow;
  if (source.lastGenerationMode === 'llm' || source.lastGenerationMode === 'local') next.lastGenerationMode = source.lastGenerationMode;
  else if ('lastGenerationMode' in next) delete next.lastGenerationMode;
  if (typeof source.checkedAt === 'string') next.checkedAt = source.checkedAt;
  else if ('checkedAt' in next) delete next.checkedAt;
  if ('analysisReportSelection' in source) next.analysisReportSelection = [...new Set(stringList(source.analysisReportSelection))].filter(id => papers.some(paper => paper.id === id)).slice(0, 5);
  if ('analysisReport' in source) {
    const report = migrateAnalysisReport(source.analysisReport, String(next.id));
    if (report) next.analysisReport = report;
    else delete next.analysisReport;
  }
  return migrateAnalysisMetadata(next as unknown as Project);
}

export function migrateWorkspaceState(value: unknown, recoverInterrupted = false): AppState {
  if (!isRecord(value) || !Array.isArray(value.projects)) return createInitialState();
  const projects = value.projects.flatMap((item) => {
    if (!isRecord(item)) return [];
    return [migrateProjectData(item as unknown as Project, recoverInterrupted)];
  });
  if (!projects.length) return createInitialState();
  const activeProjectId = projects.some((project) => project.id === value.activeProjectId)
    ? value.activeProjectId as string
    : projects[0].id;
  return { ...value, schemaVersion: CURRENT_WORKSPACE_SCHEMA, projects, activeProjectId } as AppState;
}

function remapId(value: unknown, idMap: Map<string, string>): string | undefined {
  return typeof value === 'string' ? idMap.get(value) : undefined;
}

function remapIdList(value: unknown, idMap: Map<string, string>): string[] {
  return stringList(value).flatMap((id) => {
    const mapped = idMap.get(id);
    return mapped ? [mapped] : [];
  });
}

function createIndependentId(prefix: string, previousId: unknown, used: Set<string>): string {
  const candidate = createId(prefix);
  if (candidate !== previousId && !used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  const fallback = `${candidate}_restored_${used.size + 1}`;
  used.add(fallback);
  return fallback;
}

function restoreUnverifiedReview(value: unknown, paperId: string, evidenceMap: Map<string, string>): ReadingReview | undefined {
  const review = migrateReadingReview(value, paperId);
  if (!review) return undefined;
  const unverifiedEvidence = review.evidence.map((item) => {
    const restored: RecordValue = { ...item, paperId, verificationNote: 'JSON 备份不含原 PDF；该摘录尚未核验。' };
    if (item.evidenceId) {
      const evidenceId = evidenceMap.get(item.evidenceId);
      if (evidenceId) restored.evidenceId = evidenceId;
      else delete restored.evidenceId;
    }
    delete restored.page;
    return restored;
  });
  const pending = new Set(review.pendingEvidenceDimensions);
  for (const item of unverifiedEvidence) pending.add(item.dimension as ReviewEvidence['dimension']);
  const next: RecordValue = {
    ...review,
    evidence: [],
    pendingEvidenceDimensions: REVIEW_DIMENSIONS.filter((dimension) => pending.has(dimension)),
    unverifiedEvidence,
    verificationNote: 'JSON 备份不含原 PDF；精读摘录尚未核验，无法定位回原件。',
  };
  return next as unknown as ReadingReview;
}

function restoreComparisonCell(value: unknown, paperMap: Map<string, string>, evidenceMap: Map<string, string>): unknown {
  if (!isRecord(value)) return value;
  const next: RecordValue = { ...value };
  if ('paperId' in next) {
    const paperId = remapId(next.paperId, paperMap);
    if (paperId) next.paperId = paperId;
    else delete next.paperId;
  }
  if ('evidenceId' in next) {
    const evidenceId = remapId(next.evidenceId, evidenceMap);
    if (evidenceId) next.evidenceId = evidenceId;
    else delete next.evidenceId;
  }
  delete next.page;
  if (typeof next.snippet === 'string') next.verificationNote = 'JSON 备份不含原 PDF；该摘录尚未核验。';
  return next;
}

function restoreComparisonSources(value: unknown, paperMap: Map<string, string>, evidenceMap: Map<string, string>): Project['comparisonSources'] {
  if (!isRecord(value)) return undefined;
  const next: RecordValue = {};
  for (const [oldPaperId, row] of Object.entries(value)) {
    const paperId = paperMap.get(oldPaperId);
    if (!paperId) continue;
    if (!isRecord(row)) {
      next[paperId] = row;
      continue;
    }
    const restoredRow: RecordValue = {};
    for (const [field, cell] of Object.entries(row)) restoredRow[field] = restoreComparisonCell(cell, paperMap, evidenceMap);
    next[paperId] = restoredRow;
  }
  return next as Project['comparisonSources'];
}

function restoreOutlineNodes(value: unknown, evidenceMap: Map<string, string>, used: Set<string>): OutlineNode[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const node = migrateOutlineNode(item);
    if (!node) return [];
    const oldId = node.id;
    const id = createIndependentId('outline', oldId, used);
    // An imported backup carries no PDFs, so no results section can claim executed work.
    const planned = isResultSection(node.section) ? { claim: PLAN_CLAIM, status: 'needs-evidence' as const } : {};
    return [{ ...node, ...planned, id, evidenceIds: remapIdList(node.evidenceIds, evidenceMap) }];
  });
}

function backupProject(value: unknown): RecordValue & { papers: unknown[] } {
  if (!isRecord(value) || value.format !== 'researchtrace-project-v1' || !isRecord(value.project)) {
    throw new Error('不是有效的研迹 JSON 备份。');
  }
  const project = value.project;
  if (!Array.isArray(project.papers)) throw new Error('研迹备份缺少有效的论文列表。');
  const paperIds = new Set<string>();
  for (const paper of project.papers) {
    if (!isRecord(paper) || typeof paper.id !== 'string' || !paper.id.trim()) throw new Error('研迹备份包含无效的论文记录。');
    if (paperIds.has(paper.id)) throw new Error('研迹备份包含重复的论文 ID。');
    paperIds.add(paper.id);
  }
  return project as RecordValue & { papers: unknown[] };
}

/**
 * Restore a JSON project backup as a separate project. The backup intentionally
 * contains no PDF bytes, so all restored evidence is retained as unverified text
 * without page/file locators that could imply the original is available.
 */
export function restoreProjectBackup(value: unknown): Project {
  const rawProject = backupProject(value);
  const source = migrateProjectData(rawProject as unknown as Project, true);
  const usedProjectIds = new Set<string>();
  const usedPaperIds = new Set<string>();
  const usedEvidenceIds = new Set<string>();
  const usedDirectionIds = new Set<string>();
  const usedGapIds = new Set<string>();
  const usedOutlineIds = new Set<string>();
  const usedWorkflowIds = new Set<string>();
  const projectId = createIndependentId('project', source.id, usedProjectIds);

  const paperMap = new Map<string, string>();
  const paperIds = new Set<string>();
  for (const paper of source.papers) {
    const id = createIndependentId('paper', paper.id, usedPaperIds);
    paperMap.set(paper.id, id);
    paperIds.add(id);
  }

  const evidenceMap = new Map<string, string>();
  for (const evidence of source.evidences) evidenceMap.set(evidence.id, createIndependentId('evidence', evidence.id, usedEvidenceIds));

  const restoredEvidences = source.evidences.flatMap((evidence) => {
    const paperId = paperMap.get(evidence.paperId);
    if (!paperId) return [];
    const next: RecordValue = {
      ...evidence,
      id: evidenceMap.get(evidence.id) ?? createIndependentId('evidence', evidence.id, usedEvidenceIds),
      paperId,
      status: 'insufficient',
      verificationNote: 'JSON 备份不含原 PDF；该原文摘录尚未核验，无法定位回原件。',
    };
    delete next.page;
    return [next as unknown as Evidence];
  });

  const restoredPapers = source.papers.flatMap((paper) => {
    const id = paperMap.get(paper.id);
    if (!id) return [];
    const next: RecordValue = {
      ...paper,
      id,
      fullTextStatus: 'metadata-only',
      metadataStatus: 'needs-review',
      verificationNote: `${paper.verificationNote ? `${paper.verificationNote}；` : ''}JSON 备份不含原 PDF；原文摘录待重新导入原件后核验。`,
      readingReview: restoreUnverifiedReview(paper.readingReview, id, evidenceMap),
    };
    delete next.fileName;
    delete next.fileHash;
    delete next.pageCount;
    delete next.fullTextFetchStatus;
    delete next.fullTextFetchError;
    delete next.fullTextFetchUpdatedAt;
    delete next.metadataCheck;
    const restoreAnchor = (anchor: ReaderAnchor): ReaderAnchor => {
      const { fileHash: _fileHash, textHash: _textHash, ...location } = anchor;
      return { ...location, paperId: id, paragraphId: `restored:${anchor.paragraphId}` };
    };
    if (paper.annotations) next.annotations = paper.annotations.map(annotation => ({ ...annotation, id: createId('annotation'), anchor: restoreAnchor(annotation.anchor) }));
    if (paper.readingCard) {
      const { fileHash: _fileHash, ...card } = paper.readingCard;
      next.readingCard = { ...card, paperId: id, evidence: card.evidence.map(item => ({ ...item, anchor: restoreAnchor(item.anchor) })) };
    }
    if (!next.readingReview) delete next.readingReview;
    return [next as unknown as Paper];
  });

  const restoredComparisons: Record<string, ComparisonFields> = {};
  if (isRecord(source.comparisons)) {
    for (const [oldPaperId, comparison] of Object.entries(source.comparisons)) {
      const paperId = paperMap.get(oldPaperId);
      if (!paperId) continue;
      restoredComparisons[paperId] = migrateComparison(comparison);
    }
  }
  for (const paper of restoredPapers) if (!restoredComparisons[paper.id]) restoredComparisons[paper.id] = emptyComparison();

  const restoredDirections = (source.directions ?? []).flatMap((direction) => {
    const next: RecordValue = {
      ...direction,
      id: createIndependentId('direction', direction.id, usedDirectionIds),
      paperIds: remapIdList(direction.paperIds, paperMap),
    };
    return [next as unknown as NonNullable<Project['directions']>[number]];
  });
  const restoredGaps = source.gaps.flatMap((gap) => {
    const next: RecordValue = {
      ...gap,
      id: createIndependentId('gap', gap.id, usedGapIds),
      paperIds: remapIdList(gap.paperIds, paperMap),
      evidenceIds: remapIdList(gap.evidenceIds, evidenceMap),
    };
    return [next as unknown as GapCandidate];
  });
  const restoredOutline = restoreOutlineNodes(source.outline, evidenceMap, usedOutlineIds);
  const restoredPreviousOutline = source.previousOutline
    ? restoreOutlineNodes(source.previousOutline, evidenceMap, usedOutlineIds)
    : undefined;

  let restoredWorkflow: WorkflowState | undefined;
  const workflow = migrateWorkflow(source.workflow, true);
  if (workflow) {
    const next: RecordValue = {
      ...workflow,
      id: createIndependentId('workflow', workflow.id, usedWorkflowIds),
      paperIds: remapIdList(workflow.paperIds, paperMap),
      completedPaperIds: remapIdList(workflow.completedPaperIds, paperMap),
    };
    if (isRecord(workflow.stageModes)) next.stageModes = { ...workflow.stageModes };
    restoredWorkflow = next as unknown as WorkflowState;
  }

  const restored: RecordValue = {
    ...source,
    schemaVersion: CURRENT_PROJECT_SCHEMA,
    id: projectId,
    papers: restoredPapers,
    evidences: restoredEvidences,
    comparisons: restoredComparisons,
    comparisonSources: restoreComparisonSources(source.comparisonSources, paperMap, evidenceMap),
    directions: restoredDirections,
    gaps: restoredGaps,
    outline: restoredOutline,
    draftText: source.draftText,
  };
  if (restoredPreviousOutline) restored.previousOutline = restoredPreviousOutline;
  else delete restored.previousOutline;
  if (restoredWorkflow) restored.workflow = restoredWorkflow;
  else delete restored.workflow;
  if (source.analysisReportSelection) restored.analysisReportSelection = remapIdList(source.analysisReportSelection, paperMap);
  const restoredReport = migrateAnalysisReport(source.analysisReport, projectId, paperMap);
  if (restoredReport) restored.analysisReport = restoredReport; else delete restored.analysisReport;
  void paperIds;
  return restoreAnalysisMetadata(restored as unknown as Project, paperMap, evidenceMap);
}
