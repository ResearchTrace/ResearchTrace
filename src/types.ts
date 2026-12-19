import type { AnalysisReport } from './lib/literature-analysis';
import type { ReaderAnnotation, ReaderCard } from './lib/reader-tools';

export type NavId =
  | 'workbench'
  | 'discover'
  | 'library'
  | 'analysis'
  | 'gaps'
  | 'outline'
  | 'compliance'
  | 'outputs'
  | 'settings';

export type EvidenceStatus = 'fulltext' | 'abstract' | 'analysis' | 'insufficient';
export type ReadingStatus = 'to-read' | 'reading' | 'read' | 'key-reference';
export type ResearchMode = 'llm' | 'local';
export type StageMode = ResearchMode | 'mixed';
export type ComparisonSource = 'LLM' | '本地规则' | '人工修订';

export interface EvidenceCitation {
  paperId: string;
  page: number;
  snippet: string;
  evidenceId?: string;
}

export interface ReviewEvidence extends EvidenceCitation {
  dimension: 'research_question' | 'method' | 'data' | 'conclusion' | 'innovation' | 'limitations';
}

export interface ReadingReview {
  research_question: string;
  method: string;
  data: string;
  conclusion: string;
  innovation: string;
  limitations: string;
  evidence: ReviewEvidence[];
  pendingEvidenceDimensions: Array<ReviewEvidence['dimension']>;
  mode: ResearchMode;
  truncated: boolean;
  used_tokens: number;
  updatedAt: string;
}

export interface AnalysisInputSnapshot {
  paperIds: string[];
  evidenceIds: string[];
  selectionIds?: string[];
  fingerprint: string;
}

export interface ComparisonCellSource {
  source: ComparisonSource;
  originSource?: ComparisonSource;
  paperId?: string;
  evidenceId?: string;
  page?: number;
  snippet?: string;
  reviewStatus?: 'pending' | 'reviewed';
  reviewedAt?: string;
  editedAt?: string;
  generatedAt?: string;
  inputSnapshot?: AnalysisInputSnapshot;
  verificationNote?: string;
}

export interface CrossPaperFinding {
  id: string;
  kind: 'commonality' | 'difference' | 'conflict' | 'comparability' | 'check';
  statement: string;
  conditions: string;
  paperIds: string[];
  evidenceIds: string[];
}

export interface ComparisonSynthesis {
  items: CrossPaperFinding[];
  mode: ResearchMode;
  note: string;
  generatedAt: string;
  inputSnapshot: AnalysisInputSnapshot;
}

export interface WorkflowState {
  id: string;
  status: 'running' | 'paused' | 'completed' | 'failed';
  stage: 'reading' | 'comparison' | 'gaps' | 'outline';
  stageModes?: Partial<Record<'reading' | 'comparison' | 'gaps' | 'outline', ResearchMode | 'mixed'>>;
  paperIds: string[];
  completedPaperIds: string[];
  mode: ResearchMode | 'mixed';
  message: string;
  updatedAt: string;
}

export interface MetadataVerification {
  version: 1;
  status: 'verified' | 'unverified' | 'conflict' | 'retracted';
  checkedAt: string;
  provider?: 'Crossref' | 'DataCite';
  recordUrl?: string;
  doi?: string;
  fingerprint?: string;
  checks: { doi: boolean; title: boolean; authors: boolean; year: boolean };
  reasons: string[];
}

export interface JournalRankingEntry {
  system: 'cas' | 'jcr';
  issn: string;
  year: number;
  category: string;
  quartile: 1 | 2 | 3 | 4;
  source: string;
  version: string;
}

export interface JournalRankingCatalog {
  importedAt: string;
  fileName: string;
  entries: JournalRankingEntry[];
}

export type WoSIndex = 'SCIE' | 'SSCI' | 'AHCI' | 'ESCI';

export interface JournalIndexEntry {
  index: WoSIndex;
  issn: string;
  year: number;
  source: string;
  version: string;
}

export interface JournalIndexCatalog {
  importedAt: string;
  fileName: string;
  entries: JournalIndexEntry[];
}

export interface Paper {
  id: string;
  title: string;
  titleOriginal?: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  abstract?: string;
  openAlexId?: string;
  source: 'OpenAlex' | 'Local import' | '手动录入';
  sourceUrl?: string;
  openAccessUrl?: string;
  openAccessPdfUrl?: string;
  pdfAlternatives?: string[];
  openAccess?: boolean;
  citationCount?: number;
  citationCountDate?: string;
  publicationDate?: string;
  publicationDatePrecision?: 'day' | 'month' | 'year';
  workType?: 'article' | 'review' | 'other';
  language?: string;
  issn?: string[];
  issnL?: string;
  sourceId?: string;
  isRetracted?: boolean;
  hasCorrection?: boolean;
  retrievedAt?: string;
  matchedQueries?: string[];
  relevanceScore?: number;
  metadataCheck?: MetadataVerification;
  journalQuartiles?: JournalRankingEntry[];
  journalIndexes?: JournalIndexEntry[];
  metadataStatus: 'verified' | 'needs-review';
  verificationNote?: string;
  fullTextStatus: 'fulltext' | 'abstract-only' | 'metadata-only';
  fullTextFetchStatus?: 'queued' | 'downloading' | 'ready' | 'failed';
  fullTextFetchError?: string;
  fullTextFetchUpdatedAt?: string;
  fileName?: string;
  fileHash?: string;
  pageCount?: number;
  readingStatus: ReadingStatus;
  addedAt: string;
  notes: string;
  readingReview?: ReadingReview;
  annotations?: ReaderAnnotation[];
  readingCard?: ReaderCard;
}

export interface Evidence {
  id: string;
  paperId: string;
  page?: number;
  excerpt: string;
  label: string;
  mode?: ResearchMode;
  status: EvidenceStatus;
  createdAt: string;
}

export interface ComparisonFields {
  researchQuestion: string;
  method: string;
  sample: string;
  conclusion: string;
  limitation: string;
  extension: string;
}

export interface GapCandidate {
  id: string;
  statement: string;
  importance: string;
  feasibility: string;
  risks: string;
  evidenceIds: string[];
  nextStep?: string;
  counterEvidence?: string;
  paperIds?: string[];
  generatedSource?: ComparisonSource;
  status: 'draft' | 'reviewed';
  kind?: 'candidate' | 'check';
  generatedAt?: string;
  reviewedAt?: string;
  reviewNote?: string;
  inputSnapshot?: AnalysisInputSnapshot;
}

export interface OutlineNode {
  id: string;
  section: string;
  purpose: string;
  coreQuestion?: string;
  claim: string;
  todo?: string;
  evidenceIds: string[];
  generatedSource?: ComparisonSource;
  status: 'planned' | 'needs-evidence' | 'confirmed';
}

export interface Direction {
  id: string;
  title: string;
  summary: string;
  question: string;
  methods: string;
  trend: '待判断' | '相对成熟' | '存在争议' | '新兴方向';
  paperIds: string[];
}

export interface Project {
  schemaVersion?: number;
  id: string;
  name: string;
  focus: string;
  description: string;
  keywords: string[];
  createdAt: string;
  updatedAt: string;
  papers: Paper[];
  evidences: Evidence[];
  comparisons: Record<string, ComparisonFields>;
  gaps: GapCandidate[];
  outline: OutlineNode[];
  draftText: string;
  checkedAt?: string;
  directions?: Direction[];
  comparisonSources?: Record<string, Partial<Record<keyof ComparisonFields, ComparisonCellSource | ComparisonSource | string>>>;
  analysisSelection?: string[];
  comparisonSynthesis?: ComparisonSynthesis;
  analysisReport?: AnalysisReport;
  analysisReportSelection?: string[];
  previousOutline?: OutlineNode[];
  workflow?: WorkflowState;
  lastGenerationMode?: ResearchMode;
  journalRankings?: JournalRankingCatalog;
  journalIndexes?: JournalIndexCatalog;
}

export interface AppState {
  schemaVersion?: number;
  projects: Project[];
  activeProjectId: string;
}

export const NAV_ITEMS: Array<{ id: NavId; label: string; group: string }> = [
  { id: 'workbench', label: '首页', group: '研究空间' },
  { id: 'discover', label: '文献搜索', group: '研究空间' },
  { id: 'library', label: '文献资源库', group: '研究空间' },
  { id: 'analysis', label: '文献分析', group: '研究分析' },
  { id: 'outline', label: '论文大纲', group: '写作与汇报' },
  { id: 'compliance', label: '规范检查', group: '写作与汇报' },
  { id: 'outputs', label: '成果与导出', group: '写作与汇报' },
  { id: 'settings', label: '设置', group: '应用' },
];

export const STAGE_ITEMS: Array<{ id: NavId; number: string; label: string }> = [
  { id: 'discover', number: '01', label: '文献搜索' },
  { id: 'analysis', number: '02', label: '文献分析' },
  { id: 'outline', number: '03', label: '论文大纲' },
  { id: 'compliance', number: '04', label: '规范检查' },
];

export const CURRENT_PROJECT_SCHEMA = 9;
export const CURRENT_WORKSPACE_SCHEMA = 3;

// Results and experiment sections can only carry a plan until data actually exists.
export const PLAN_CLAIM = '计划阶段 · 未执行';
export const isResultSection = (title: string) => /结果|实验|评估|测试|实验性|\b(?:experiments?|experimental|results?|evaluation|testing|findings)\b/i.test(title);

export function createId(prefix = 'rt'): string {
  return `${prefix}_${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(16).slice(2)}`}`;
}

export function createProject(name: string, focus = ''): Project {
  const now = new Date().toISOString();
  return {
    id: createId('project'), schemaVersion: CURRENT_PROJECT_SCHEMA, name: name.trim() || '未命名课题', focus, description: '',
    keywords: focus ? [focus] : [], createdAt: now, updatedAt: now,
    papers: [], evidences: [], comparisons: {}, gaps: [], outline: defaultOutline(), draftText: '', directions: [],
  };
}

export function defaultOutline(): OutlineNode[] {
  const sections = [
    ['引言', '交代研究背景、问题、目标与预期贡献。'],
    ['文献综述', '按主题、方法或争议组织相关研究。'],
    ['研究方法', '说明研究对象、方法、数据来源与实施步骤。'],
    ['结果与分析', '规划要回答的问题；未完成的结果保持待填写。'],
    ['讨论', '联系研究问题与已有证据，说明局限和解释边界。'],
    ['结论', '回应研究问题，并总结限制与后续工作。'],
  ];
  return sections.map(([section, purpose], index) => ({
    id: createId('outline'), section, purpose, coreQuestion: '', claim: index === 3 ? PLAN_CLAIM : '', todo: '', evidenceIds: [], status: index === 3 ? 'needs-evidence' : 'planned',
  }));
}

export function createInitialState(): AppState {
  const project = createProject('无人机小目标检测', '无人机视觉中的小目标检测与轻量化部署');
  project.description = '从方向调研开始，逐步沉淀论文证据、方法比较与研究计划。';
  project.keywords = ['UAV object detection', 'small object detection', '轻量化部署'];
  return { projects: [project], activeProjectId: project.id };
}

export function createEmptyComparison(): ComparisonFields {
  return { researchQuestion: '', method: '', sample: '', conclusion: '', limitation: '', extension: '' };
}

export function evidenceLabel(status: EvidenceStatus): string {
  switch (status) {
    case 'fulltext': return '原文已定位';
    case 'abstract': return '仅摘要支持';
    case 'analysis': return '分析建议';
    case 'insufficient': return '证据不足';
  }
}
