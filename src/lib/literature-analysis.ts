import { reportCitationStatus, validateReportSnapshot } from './report-schema';
export { reportCitationStatus, validateReportSnapshot } from './report-schema';
import type { JournalIndexEntry, JournalRankingEntry, MetadataVerification, Paper, Project, ResearchMode } from '../types';
import { createId } from '../types';
import { sha256 } from './hash';
import { isRecord, requestJson } from './llm';
import { readPaperDocument, type DocumentPageText } from './research-db';
import { normalizeEvidenceText, reviewCorpus } from './review';

export const ANALYSIS_DIMENSIONS = Object.freeze([
  Object.freeze({ key: 'research_question', label: '研究问题' }),
  Object.freeze({ key: 'method', label: '研究方法' }),
  Object.freeze({ key: 'dataset', label: '数据集' }),
  Object.freeze({ key: 'metrics', label: '评价指标' }),
  Object.freeze({ key: 'results', label: '主要结果' }),
  Object.freeze({ key: 'limitations', label: '研究局限' }),
] as const);
export type AnalysisDimension = typeof ANALYSIS_DIMENSIONS[number]['key'];
export const ANALYSIS_TOKEN_BUDGET = 14_000;
export const ANALYSIS_MISSING = '已发送片段中未定位';
export const ANALYSIS_UNAVAILABLE = '无可用材料';
const MAX_INPUT_CHARS = ANALYSIS_TOKEN_BUDGET * 3;
const MAX_SOURCES_PER_PAPER = 12;
const CHUNK_CHARS = 1800;
const MIN_QUOTE_CHARS = 32;
const MAX_QUOTE_CHARS = 1600;
const dimensionKeys = ANALYSIS_DIMENSIONS.map(({ key }) => key);

export interface AnalysisSource {
  readonly key: string;
  readonly paperId: string;
  readonly text: string;
  readonly kind: 'fulltext' | 'abstract';
  readonly page?: number;
  readonly paragraph?: number;
  readonly fileHash?: string;
  readonly textHash: string;
}

export interface AnalysisCitation {
  readonly paperId: string;
  readonly sourceKey: string;
  readonly quote: string;
}

export interface AnalysisCell {
  readonly text: string;
  readonly citations: readonly AnalysisCitation[];
  readonly semanticVerified: false;
}

export interface AnalysisMatrixRow {
  readonly paperId: string;
  readonly cells: Readonly<Record<AnalysisDimension, AnalysisCell>>;
}

export interface AnalysisInsight {
  readonly id: string;
  readonly kind: 'commonality' | 'difference' | 'check';
  readonly statement: string;
  readonly paperIds: readonly string[];
  readonly citations: readonly AnalysisCitation[];
  readonly semanticVerified: false;
}

export type AnalysisMaterialStatus = 'fulltext' | 'abstract' | 'unavailable';
export interface AnalysisMaterialSummary {
  readonly paperId: string;
  readonly materialStatus: AnalysisMaterialStatus;
  readonly materialNote: string;
}

export interface AnalysisPaperSnapshot extends AnalysisMaterialSummary {
  readonly title: string;
  readonly titleOriginal?: string;
  readonly authors: readonly string[];
  readonly year?: number;
  readonly venue?: string;
  readonly doi?: string;
  readonly source?: Paper['source'];
  readonly sourceUrl?: string;
  readonly citationCount?: number;
  readonly citationCountDate?: string;
  readonly publicationDate?: string;
  readonly workType?: Paper['workType'];
  readonly issn?: readonly string[];
  readonly issnL?: string;
  readonly metadataStatus?: Paper['metadataStatus'];
  readonly metadataCheck?: Readonly<Omit<MetadataVerification, 'checks' | 'reasons'>> & {
    readonly checks: Readonly<MetadataVerification['checks']>;
    readonly reasons: readonly string[];
  };
  readonly journalIndexes?: readonly Readonly<JournalIndexEntry>[];
  readonly journalQuartiles?: readonly Readonly<JournalRankingEntry>[];
  readonly fileHash?: string;
  readonly fullTextStatus: Paper['fullTextStatus'];
  readonly sampled: boolean;
  readonly sources: readonly AnalysisSource[];
}

export interface AnalysisReport {
  readonly version: 1;
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly focus: string;
  readonly generatedAt: string;
  readonly paperIds: readonly string[];
  readonly mode: ResearchMode;
  readonly papers: readonly AnalysisPaperSnapshot[];
  readonly dimensions: typeof ANALYSIS_DIMENSIONS;
  readonly matrix: readonly AnalysisMatrixRow[];
  readonly insights: readonly AnalysisInsight[];
  readonly comparabilityNote: string;
  readonly inputFingerprint: string;
  readonly note: string;
  readonly usedTokens: number;
  readonly truncated: boolean;
  readonly semanticVerified: false;
}

export interface BuildAnalysisReportOptions {
  local?: boolean;
  signal?: AbortSignal;
  readDocument?: typeof readPaperDocument;
}
type ReadOptions = Pick<BuildAnalysisReportOptions, 'signal' | 'readDocument'>;
type DraftSource = Omit<AnalysisSource, 'textHash'>;
type Chunk = { text: string; page?: number; paragraph: number };
type ResolvedMaterial = AnalysisMaterialSummary & { paper: Paper; chunks: Chunk[]; fileHash?: string };
type CitationScope = { readonly papers: readonly { readonly sources: readonly AnalysisSource[] }[] };

function hashText(text: string): Promise<string> {
  return sha256(new Blob([text], { type: 'text/plain;charset=utf-8' }));
}

function cleanHash(value: string | undefined): string | undefined {
  return value?.trim().toLowerCase() || undefined;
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

function chunksFromText(text: string, page?: number): Chunk[] {
  const chunks: Chunk[] = [];
  for (const [index, paragraph] of text.split(/\r?\n[\t ]*\r?\n+/).entries()) {
    const trimmed = paragraph.trim();
    for (let offset = 0; offset < trimmed.length;) {
      // Keep a short final tail with its preceding chunk so the document end is sampled.
      const end = trimmed.length - offset <= CHUNK_CHARS + 64 ? trimmed.length : offset + CHUNK_CHARS;
      const part = trimmed.slice(offset, end).trim();
      if (usableText(part)) chunks.push({ text: part, ...(page ? { page } : {}), paragraph: index + 1 });
      offset = end;
    }
  }
  return chunks;
}

function usablePages(value: unknown): DocumentPageText[] {
  if (!Array.isArray(value)) return [];
  const pages = new Map<number, string>();
  const conflicts = new Set<number>();
  for (const entry of value) {
    if (!isRecord(entry) || !Number.isSafeInteger(entry.page) || Number(entry.page) < 1 || typeof entry.text !== 'string' || !usableText(entry.text)) continue;
    const page = Number(entry.page);
    if (pages.has(page) && pages.get(page) !== entry.text) conflicts.add(page);
    else pages.set(page, entry.text);
  }
  return [...pages].filter(([page]) => !conflicts.has(page)).sort(([a], [b]) => a - b).map(([page, text]) => ({ page, text }));
}

async function resolveMaterial(paper: Paper, options: ReadOptions): Promise<ResolvedMaterial> {
  options.signal?.throwIfAborted();
  let reason = '';
  try {
    const stored = await (options.readDocument ?? readPaperDocument)(paper.id);
    options.signal?.throwIfAborted();
    if (stored) {
      const expectedHash = cleanHash(paper.fileHash);
      const storedHash = cleanHash(stored.fileHash);
      if (stored.paperId !== paper.id) reason = '本地全文的论文归属不一致，未使用该全文。';
      else if (Boolean(expectedHash) !== Boolean(storedHash) || expectedHash && storedHash !== expectedHash) reason = '本地全文与论文记录的文件指纹不一致或无法互相核对，未使用该全文。';
      else {
        const chunks = usablePages(stored.pages).flatMap(({ text, page }) => chunksFromText(text, page));
        if (chunks.length) return {
          paper, paperId: paper.id, chunks, materialStatus: 'fulltext',
          materialNote: storedHash ? '使用已保存的分页全文文本。' : '使用已保存的分页全文文本；旧记录未保存文件指纹。',
          ...(storedHash ? { fileHash: storedHash } : {}),
        };
        reason = '本地记录没有可用的分页全文文本。';
      }
    }
  } catch {
    options.signal?.throwIfAborted();
    reason = '本地分页全文当前无法读取。';
  }
  const chunks = typeof paper.abstract === 'string' && usableText(paper.abstract) ? chunksFromText(paper.abstract) : [];
  return {
    paper, paperId: paper.id, chunks,
    materialStatus: chunks.length ? 'abstract' : 'unavailable',
    materialNote: `${reason}${chunks.length ? '仅使用已保存摘要，不能代替全文。' : '无可用材料。未读取到可用的已保存分页全文或摘要。'}`,
  };
}

/** Preview availability uses the same ownership, hash and material rules as generation. */
export async function inspectAnalysisMaterials(papers: readonly Paper[], options: ReadOptions = {}): Promise<readonly AnalysisMaterialSummary[]> {
  const summaries: AnalysisMaterialSummary[] = [];
  for (const paper of papers) {
    const material = await resolveMaterial(paper, options);
    summaries.push({ paperId: material.paperId, materialStatus: material.materialStatus, materialNote: material.materialNote });
  }
  options.signal?.throwIfAborted();
  return summaries;
}

function selectedPapers(project: Project, ids: readonly string[]): Paper[] {
  const unique = [...new Set(ids)];
  if (unique.length < 2 || unique.length > 5) throw new Error('请选择 2–5 篇论文进行文献分析。');
  const papers = unique.sort().map((id) => project.papers.find((paper) => paper.id === id));
  if (papers.some((paper) => !paper)) throw new Error('选中的论文已不在当前课题中，请重新选择。');
  return papers as Paper[];
}

function evenlySample<T>(values: readonly T[], limit: number): T[] {
  if (values.length <= limit) return [...values];
  return Array.from({ length: limit }, (_, index) => values[Math.round(index * (values.length - 1) / (limit - 1))]);
}

function textWindow(text: string, limit: number, position: number): string {
  if (text.length <= limit) return text;
  const start = Math.floor((text.length - limit) * position);
  return text.slice(start, start + limit).trim();
}

function draftSources(material: ResolvedMaterial, paperIndex: number, textBudget: number): { sources: DraftSource[]; sampled: boolean } {
  if (!material.chunks.length) return { sources: [], sampled: false };
  const chunks = evenlySample(material.chunks, MAX_SOURCES_PER_PAPER);
  const limit = Math.max(64, Math.floor((textBudget - chunks.length * 30) / chunks.length));
  const windows = chunks.map((chunk, index) => ({
    page: chunk.page ?? index + 1,
    text: textWindow(chunk.text, limit, chunks.length === 1 ? 0 : index / (chunks.length - 1)),
  }));
  // reviewCorpus keeps page headers within the allocation. Every source below is a
  // contiguous fragment of one original paragraph, never a join of distant text.
  const corpus = reviewCorpus(windows, Math.max(1, Math.floor(textBudget / 3)));
  const sources = corpus.pages.map((entry, index): DraftSource => ({
    key: `p${paperIndex + 1}-s${index + 1}`, paperId: material.paperId,
    text: entry.text, kind: material.materialStatus === 'fulltext' ? 'fulltext' : 'abstract',
    ...(chunks[index].page ? { page: chunks[index].page } : {}), paragraph: chunks[index].paragraph,
    ...(material.materialStatus === 'fulltext' && material.fileHash ? { fileHash: material.fileHash } : {}),
  }));
  return { sources, sampled: sources.length !== material.chunks.length || sources.some((source, index) => source.text !== material.chunks[index]?.text) };
}

function paperSnapshot(material: ResolvedMaterial, sources: readonly AnalysisSource[], sampled: boolean): AnalysisPaperSnapshot {
  const paper = material.paper;
  return {
    paperId: paper.id, title: paper.title, authors: [...paper.authors],
    ...(paper.titleOriginal !== undefined ? { titleOriginal: paper.titleOriginal } : {}),
    ...(paper.year !== undefined ? { year: paper.year } : {}),
    ...(paper.venue !== undefined ? { venue: paper.venue } : {}), ...(paper.doi !== undefined ? { doi: paper.doi } : {}),
    ...(paper.source !== undefined ? { source: paper.source } : {}),
    ...(paper.sourceUrl !== undefined ? { sourceUrl: paper.sourceUrl } : {}),
    ...(paper.citationCount !== undefined ? { citationCount: paper.citationCount } : {}),
    ...(paper.citationCountDate !== undefined ? { citationCountDate: paper.citationCountDate } : {}),
    ...(paper.publicationDate !== undefined ? { publicationDate: paper.publicationDate } : {}),
    ...(paper.workType !== undefined ? { workType: paper.workType } : {}),
    ...(paper.issn !== undefined ? { issn: [...paper.issn] } : {}),
    ...(paper.issnL !== undefined ? { issnL: paper.issnL } : {}),
    ...(paper.metadataStatus !== undefined ? { metadataStatus: paper.metadataStatus } : {}),
    ...(paper.metadataCheck !== undefined ? { metadataCheck: { ...paper.metadataCheck, checks: { ...paper.metadataCheck.checks }, reasons: [...paper.metadataCheck.reasons] } } : {}),
    ...(paper.journalIndexes !== undefined ? { journalIndexes: paper.journalIndexes.map((entry) => ({ ...entry })) } : {}),
    ...(paper.journalQuartiles !== undefined ? { journalQuartiles: paper.journalQuartiles.map((entry) => ({ ...entry })) } : {}),
    ...(cleanHash(paper.fileHash) ? { fileHash: cleanHash(paper.fileHash) } : {}),
    fullTextStatus: paper.fullTextStatus, materialStatus: material.materialStatus,
    materialNote: material.materialNote, sampled, sources,
  };
}

function sourceHeader(source: DraftSource): string {
  return `[source ${source.key} | paper ${JSON.stringify(source.paperId)} | ${source.kind}${source.page ? ` | page ${source.page}` : ''}${source.paragraph ? ` | paragraph ${source.paragraph}` : ''}]`;
}

function modelInput(project: Pick<Project, 'id' | 'name' | 'focus'>, papers: readonly AnalysisPaperSnapshot[]) {
  return {
    projectId: project.id, projectName: project.name.slice(0, 400), focus: project.focus.slice(0, 1200),
    dimensions: dimensionKeys,
    papers: papers.map((paper) => ({
      paperId: paper.paperId, title: paper.title.slice(0, 600), authors: paper.authors.slice(0, 8).map((author) => author.slice(0, 120)),
      year: paper.year, venue: paper.venue?.slice(0, 240), doi: paper.doi?.slice(0, 240),
      materialStatus: paper.materialStatus, materialNote: paper.materialNote, sampled: paper.sampled,
      sources: paper.sources.map((source) => ({ header: sourceHeader(source), ...source })),
    })),
  };
}

function fingerprintContent(input: Pick<AnalysisReport, 'projectId' | 'projectName' | 'focus' | 'paperIds' | 'papers'>): string {
  // Serialize the detached input snapshot. Never look up current project records
  // when rendering or exporting an existing report.
  return JSON.stringify({ version: 1, projectId: input.projectId, projectName: input.projectName, focus: input.focus, paperIds: input.paperIds, papers: input.papers });
}

async function prepareInput(project: Project, ids: readonly string[], options: ReadOptions) {
  const projectMeta = { id: project.id, name: project.name, focus: project.focus };
  // Detach before the first await so editing metadata during an active run cannot
  // silently change the report's bibliography or its input fingerprint.
  const papers = selectedPapers(project, ids).map((paper) => ({
    ...paper, authors: [...paper.authors],
    ...(paper.issn !== undefined ? { issn: [...paper.issn] } : {}),
    ...(paper.metadataCheck !== undefined ? { metadataCheck: { ...paper.metadataCheck, checks: { ...paper.metadataCheck.checks }, reasons: [...paper.metadataCheck.reasons] } } : {}),
    ...(paper.journalIndexes !== undefined ? { journalIndexes: paper.journalIndexes.map((entry) => ({ ...entry })) } : {}),
    ...(paper.journalQuartiles !== undefined ? { journalQuartiles: paper.journalQuartiles.map((entry) => ({ ...entry })) } : {}),
  }));
  const materials: ResolvedMaterial[] = [];
  for (const paper of papers) materials.push(await resolveMaterial(paper, options));
  const available = materials.filter((material) => material.chunks.length).length;
  if (available < 2) throw new Error('至少两篇选中文献需要有可用的已保存全文或摘要，才能生成报告。');

  let perPaperBudget = Math.floor(MAX_INPUT_CHARS / available);
  let snapshots: AnalysisPaperSnapshot[] = [];
  let payload: ReturnType<typeof modelInput>;
  // Account for JSON escaping, bibliographic metadata, hashes and source headers,
  // in addition to the sampled text. The final serialized input is hard bounded.
  for (let attempt = 0; ; attempt += 1) {
    snapshots = materials.map((material, index) => {
      const draft = draftSources(material, index, perPaperBudget);
      return paperSnapshot(material, draft.sources.map((source) => ({ ...source, textHash: '0'.repeat(64) })), draft.sampled);
    });
    payload = modelInput(projectMeta, snapshots);
    const size = JSON.stringify(payload).length;
    if (size <= MAX_INPUT_CHARS) break;
    if (attempt >= 16 || perPaperBudget < 1200) throw new Error('论文书目信息或来源标记过长，无法在分析预算内保留可核对材料。');
    perPaperBudget = Math.floor(perPaperBudget * Math.min(0.85, MAX_INPUT_CHARS / size * 0.95));
  }
  snapshots = await Promise.all(snapshots.map(async (paper) => ({
    ...paper,
    sources: await Promise.all(paper.sources.map(async (source) => {
      options.signal?.throwIfAborted();
      const textHash = await hashText(source.text);
      options.signal?.throwIfAborted();
      return { ...source, textHash };
    })),
  })));
  options.signal?.throwIfAborted();
  const input = {
    projectId: projectMeta.id, projectName: projectMeta.name, focus: projectMeta.focus,
    paperIds: snapshots.map((paper) => paper.paperId), papers: snapshots,
  };
  const inputFingerprint = await hashText(fingerprintContent(input));
  options.signal?.throwIfAborted();
  payload = modelInput(projectMeta, snapshots);
  return { ...input, inputFingerprint, payload, usedTokens: Math.ceil(JSON.stringify(payload).length / 3), truncated: snapshots.some((paper) => paper.sampled) };
}

function findCitationSource(report: CitationScope, citation: AnalysisCitation): AnalysisSource | undefined {
  const matches = report.papers.flatMap((paper) => paper.sources).filter((source) => source.key === citation.sourceKey);
  return matches.length === 1 && matches[0].paperId === citation.paperId ? matches[0] : undefined;
}

function validCitations(raw: unknown, report: CitationScope, paperId?: string): AnalysisCitation[] {
  if (!Array.isArray(raw)) return [];
  const citations: AnalysisCitation[] = [];
  const seen = new Set<string>();
  for (const entry of raw.slice(0, 60)) {
    if (!isRecord(entry) || typeof entry.paperId !== 'string' || typeof entry.sourceKey !== 'string' || typeof entry.quote !== 'string') continue;
    const citation = { paperId: entry.paperId, sourceKey: entry.sourceKey, quote: entry.quote.trim() };
    if (paperId && citation.paperId !== paperId || reportCitationStatus(report, citation) === 'invalid') continue;
    const source = findCitationSource(report, citation)!;
    if (entry.page !== undefined && entry.page !== source.page || entry.paragraph !== undefined && entry.paragraph !== source.paragraph || entry.kind !== undefined && entry.kind !== source.kind) continue;
    const key = JSON.stringify([citation.paperId, citation.sourceKey, normalizeEvidenceText(citation.quote)]);
    if (seen.has(key)) continue;
    seen.add(key);
    citations.push(citation);
  }
  return citations;
}

function emptyCell(unavailable: boolean): AnalysisCell {
  return { text: unavailable ? ANALYSIS_UNAVAILABLE : ANALYSIS_MISSING, citations: [], semanticVerified: false };
}

const localCues: Record<AnalysisDimension, RegExp> = {
  research_question: /\b(?:we (?:address|study|investigate|aim)|research question|our goal|problem of|task of)\b|研究问题|旨在|本文研究|针对/u,
  method: /\b(?:we (?:propose|use|introduce|develop)|our (?:method|model|approach)|algorithm|architecture|framework)\b|提出|方法|算法|架构/u,
  dataset: /\b(?:datasets?|data sets?|benchmarks?|training data|corpus|participants?|samples?)\b|数据集|语料|样本|受试者/u,
  metrics: /\b(?:accuracy|precision|recall|f1|auc|bleu|map|rmse|mae|metrics?)\b|评价指标|准确率|精确率|召回率/u,
  results: /\b(?:results? (?:show|indicate|demonstrate)|we (?:find|show|achieve)|achieves?|outperforms?)\b|结果表明|结果显示|实验结果|达到/u,
  limitations: /\b(?:limitations?|future work|fails? to|limited (?:by|to)|unable to|drawbacks?)\b|局限|未来工作|不足|仍需/u,
};

function localMatrix(papers: readonly AnalysisPaperSnapshot[]): AnalysisMatrixRow[] {
  return papers.map((paper) => {
    const cells = {} as Record<AnalysisDimension, AnalysisCell>;
    for (const dimension of dimensionKeys) {
      let found: AnalysisCell | undefined;
      for (const source of paper.sources) {
        const sentences = source.text.split(/(?<=[.!?])\s+|(?<=[。！？])/u);
        const quote = sentences.map((sentence) => sentence.trim()).find((sentence) => substantialQuote(sentence) && localCues[dimension].test(normalizeEvidenceText(sentence)));
        if (!quote) continue;
        found = { text: quote, citations: [{ paperId: paper.paperId, sourceKey: source.key, quote }], semanticVerified: false };
        break;
      }
      cells[dimension] = found ?? emptyCell(paper.materialStatus === 'unavailable');
    }
    return { paperId: paper.paperId, cells };
  });
}

function parseModel(raw: unknown, papers: readonly AnalysisPaperSnapshot[]) {
  if (!isRecord(raw)) return undefined;
  const scope = { papers };
  let supported = 0;
  const rows = Array.isArray(raw.matrix) ? raw.matrix.filter(isRecord).slice(0, 30) : [];
  const matrix = papers.map((paper): AnalysisMatrixRow => {
    const row = rows.find((entry) => entry.paperId === paper.paperId);
    const cells = {} as Record<AnalysisDimension, AnalysisCell>;
    for (const dimension of dimensionKeys) {
      const candidate = isRecord(row?.cells) ? row.cells[dimension] : undefined;
      const citations = isRecord(candidate) ? validCitations(candidate.citations, scope, paper.paperId) : [];
      if (isRecord(candidate) && typeof candidate.text === 'string' && candidate.text.trim() && citations.length && ![ANALYSIS_MISSING, ANALYSIS_UNAVAILABLE, '未报告', '待补证'].includes(candidate.text.trim())) {
        cells[dimension] = { text: candidate.text.trim().slice(0, 2000), citations, semanticVerified: false };
        supported += 1;
      } else cells[dimension] = emptyCell(paper.materialStatus === 'unavailable');
    }
    return { paperId: paper.paperId, cells };
  });
  const insights: AnalysisInsight[] = [];
  if (Array.isArray(raw.insights)) for (const entry of raw.insights.slice(0, 30)) {
    if (!isRecord(entry) || !['commonality', 'difference', 'check'].includes(String(entry.kind)) || typeof entry.statement !== 'string' || !entry.statement.trim()) continue;
    const citations = validCitations(entry.citations, scope);
    const paperIds = [...new Set(citations.map((citation) => citation.paperId))].sort();
    if (paperIds.length < 2) continue;
    insights.push({ id: `insight-${insights.length + 1}`, kind: entry.kind as AnalysisInsight['kind'], statement: entry.statement.trim().slice(0, 2000), paperIds, citations, semanticVerified: false });
    if (insights.length >= 12) break;
  }
  // A response with no surviving evidence becomes an explicitly labelled local report.
  return supported || insights.length ? { matrix, insights } : undefined;
}

const COMPARABILITY_NOTE = '本报告仅比较所选论文的已发送材料。数据集、划分、评价指标、基线与实验条件可能不同，不能直接据此排列性能优劣。引文只校验来源归属与连续原文匹配，结论的语义支持及跨论文可比性仍需人工核对。';
const MODEL_INSTRUCTION = `生成可核对的文献分析报告。严格只用输入 sources 中的文本，全文和摘要必须区分。固定维度为 ${dimensionKeys.join(', ')}。输出 {"matrix":[{"paperId":"输入的 paperId","cells":{"research_question":{"text":"简洁概括","citations":[{"paperId":"同一论文 ID","sourceKey":"输入 source.key","quote":"连续原文"}]}}}}],"insights":[{"kind":"commonality|difference|check","statement":"待人工核对的跨论文分析","citations":[...]}]}。matrix 的 cells 为每个固定维度填写相同结构，缺失填「${ANALYSIS_MISSING}」且 citations 为空。每个有内容的单元格必须引用同一论文的已发送 source，quote 至少 32 字符，建议 60–240 字符，必须连续逐字复制，保留原语言，不拼接、不加省略号。引用的 paperId 和 sourceKey 必须精确对应。无可用材料的论文不得生成发现。每条 insight 至少引用两篇不同论文的有效原文；check 只能描述待核对任务。不要编造可比性、数值、摘要以外的细节或全文阅读覆盖，不下全领域原创性结论。引用匹配不代表语义核验，semanticVerified 始终为 false。`;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export async function buildAnalysisReport(project: Project, ids: readonly string[], options: BuildAnalysisReportOptions = {}): Promise<AnalysisReport> {
  options.signal?.throwIfAborted();
  const input = await prepareInput(project, ids, options);
  let mode: ResearchMode = 'local';
  let matrix = localMatrix(input.papers);
  let insights: AnalysisInsight[] = [];
  let note = '本地规则摘录。按关键词整理已发送原文，不生成跨论文发现，所有内容仍需人工核对。';
  if (!options.local) {
    try {
      const response = await requestJson(MODEL_INSTRUCTION, input.payload, options.signal);
      options.signal?.throwIfAborted();
      const parsed = response.ok ? parseModel(response.value, input.papers) : undefined;
      if (parsed) {
        mode = 'llm'; matrix = parsed.matrix; insights = parsed.insights;
        note = '模型辅助分析。已筛除无有效来源的单元格和跨论文条目；原文匹配已校验，语义支持未经核验。';
      } else note = '模型不可用或未返回可核对引文，已回退为本地规则摘录。未生成跨论文发现。';
    } catch {
      options.signal?.throwIfAborted();
      note = '模型请求失败，已回退为本地规则摘录。未生成跨论文发现。';
    }
  }
  options.signal?.throwIfAborted();
  return deepFreeze({
    version: 1, id: createId('analysis-report'), projectId: input.projectId, projectName: input.projectName, focus: input.focus,
    generatedAt: new Date().toISOString(), paperIds: input.paperIds, mode, papers: input.papers,
    dimensions: ANALYSIS_DIMENSIONS, matrix, insights, comparabilityNote: COMPARABILITY_NOTE,
    inputFingerprint: input.inputFingerprint, note, usedTokens: input.usedTokens, truncated: input.truncated, semanticVerified: false,
  });
}

export async function isAnalysisReportStale(report: AnalysisReport, project: Project, selectedIds: readonly string[] = report.paperIds, options: ReadOptions = {}): Promise<boolean> {
  options.signal?.throwIfAborted();
  if (!validateReportSnapshot(report) || report.projectId !== project.id
    || JSON.stringify([...new Set(selectedIds)].sort()) !== JSON.stringify([...report.paperIds].sort())) return true;
  try {
    const current = await prepareInput(project, selectedIds, options);
    return current.inputFingerprint !== report.inputFingerprint;
  } catch {
    options.signal?.throwIfAborted();
    return true;
  }
}
