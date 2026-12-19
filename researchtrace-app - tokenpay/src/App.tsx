import { CreditRecovery } from './components/CreditRecovery';
import { DraftReview } from './components/DraftReview';
import { searchPdfStatus, type SearchPdfStatus } from './lib/search-pdf';
import { FileDown, FileX2, FileCheck } from 'lucide-react';
import { RemovePaper } from './components/RemovePaper';
import { removePaper } from './lib/remove-paper';
import { changeProject, type ProjectAction } from './lib/project-actions';
import { ProjectActions } from './components/ProjectActions';
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, ReactNode } from 'react';
import {
  AlertCircle, ArrowDown, ArrowRight, ArrowUp, ArrowUpRight,
  BookMarked, BookOpen, BrainCircuit, Check, CheckCircle2, ChevronDown,
  ChevronRight, CircleHelp, Compass, Download, ExternalLink,
  FileCheck2, FileCode2, FileSearch, FileSpreadsheet, Folder,
  FolderOpen, Gauge, Info, Library, Lightbulb, LoaderCircle, LockKeyhole,
  Menu, NotebookPen, PanelLeftClose, Pause, PencilLine, Play, Plus,
  Search, Settings, ShieldCheck, SlidersHorizontal, Table2, Upload, X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Direction, NavId, OutlineNode, Paper, Project, ReadingReview, StageMode, WorkflowState } from './types';
import { NAV_ITEMS, createEmptyComparison, createId } from './types';
import { PDFReaderDialog } from './components/PDFReaderDialog';
import { PaperPreviewDialog } from './components/PaperPreviewDialog';
import { appendPaperNote } from './lib/notes';
import { HomePage, type HomeMessage } from './components/HomePage';
import { AnalysisPage } from './components/AnalysisPage';
import { LiteratureAnalysisPage } from './components/LiteratureAnalysisPage';
import { buildAnalysisReport, isAnalysisReportStale, type AnalysisReport } from './lib/literature-analysis';
import { exportReportJson, exportReportWord } from './lib/report-exports';
import { canCommitReport, navigationTarget, readerPaperChanges, reportSelection, reportInputSignature, samePaperSelection } from './lib/app-integration';
import { GapPage } from './components/GapPage';
import { SettingsPage } from './components/SettingsPage';
import { analysisSelection, commitComparisonSynthesis } from './lib/analysis-state';
import { TOPIC_PROMPT, resolveTaskIntent, resolveTaskPapers } from './lib/task-router';
import { analysisResultMode, mergeAnalysisUpdate } from './lib/task-execution';
import { getLLMHealth, hosted, offerHualong, type SwitchRequest, type LLMHealth } from './lib/llm';
import { applyTheme, loadPreferences, PREFERENCES_KEY, savePreferences, type Theme } from './lib/preferences';
import { verifyPaperMetadata } from './lib/crossref';
import { isVerifiedPaper, metadataFingerprint } from './lib/metadata';
import { searchAcademic, type AcademicSearchResult, type SearchSession } from './lib/academic-search';
import { attachJournalIndexes, attachJournalRankings, countActiveFilters, createSearchCriteria, parseIndexCatalog, parseRankingCatalog, type SearchCriteria, type SearchSort } from './lib/search-criteria';
import { SearchFilters } from './components/SearchFilters';
import { sha256 } from './lib/hash';
import { readLocalPdfPages } from './lib/review';
import { generateCrossPaperSynthesis, isResultSection, PLAN_CLAIM, sourceName } from './lib/synthesis';
import { progressPercent, runAnalysis, stageLabels, type Task } from './lib/workflow';
import { restoreProjectBackup } from './lib/migration';
import { importOpenAccessPdf } from './lib/oa-pdf';
import { isEligibleOpenAccessPdf, isOpenAccessPdfRecord } from './lib/oa-eligibility';
import { createBoundedQueue } from './lib/bounded-queue';
import { loadPersistedState, loadState, queueSave, saveStoredPdf, getStoredPdf, deleteStoredPdf } from './lib/storage';
import { analyzeDraft, type ComplianceIssue } from './lib/compliance';
import { exportBibtex, exportComparisonCsv, exportGapsMarkdown, exportOutlineMarkdown, exportPaperCsv } from './lib/exports';
import './styles.css';
import './components/Discovery.css';

const ICONS: Record<NavId, LucideIcon> = {
  workbench: Gauge, discover: Compass, library: Library, analysis: Table2,
  gaps: Lightbulb, outline: NotebookPen, compliance: ShieldCheck, outputs: FolderOpen, settings: Settings,
};
const STATUS: Record<Paper['readingStatus'], string> = { 'to-read': '待读', reading: '正在阅读', read: '已精读', 'key-reference': '重点参考' };
const YEARS = new Date().getFullYear();
type Feedback = { text: string; tone: 'success' | 'warning' | 'error' };
type AnalysisActivity = { kind: 'comparison' | 'gaps' | 'synthesis'; status: 'running' | 'completed' | 'cancelled' | 'failed'; message: string; mode?: StageMode };
type ManualInput = { title: string; doi: string; authors: string; year: string; venue: string };
type ActiveOperation = { id: string; projectId: string; controller: AbortController; kind: Task | 'route' | 'search' | 'import' | 'backup' | 'report' };
type PdfQueueState = { projectId: string; total: number; finished: number; active: boolean; message?: string };
type PdfQueueItem = { projectId: string; paperId: string };
const TASK_PAGES: Record<Task | 'analysis' | 'compliance', NavId> = { reading: 'library', comparison: 'analysis', gaps: 'gaps', outline: 'outline', all: 'analysis', analysis: 'analysis', compliance: 'compliance' };

function dateLabel(value?: string): string {
  return value ? new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' }).format(new Date(value)) : '日期未记录';
}
function exportText(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; document.body.append(anchor); anchor.click(); anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function safeName(value: string): string { return value.replace(/[\\/:*?"<>|]/g, '-').slice(0, 80) || 'researchtrace'; }
// Every source label comes from the mode the proxy reported for that result, never from whether a key is configured.
function currentSource(source: StageMode | undefined): string { return sourceName(source ?? 'local'); }
// Before the first stage commits there is no source yet; say so instead of guessing.
function workflowSource(flow: WorkflowState): string { return Object.keys(flow.stageModes ?? {}).length ? currentSource(flow.mode) : '首个阶段完成后标记'; }

export default function App() {
  const [state, setState] = useState(() => loadState());
  const stateRef = useRef(state); stateRef.current = state;
  const projectSaving = useRef(false);
  const paperRemoval = useRef<Promise<void>>();
  const [hydrated, setHydrated] = useState(false);
  const [page, setPage] = useState<NavId>('workbench');
  const [legacyAnalysisTab, setLegacyAnalysisTab] = useState<'comparison' | 'gaps'>('comparison');
  const [legacyAnalysisOpen, setLegacyAnalysisOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [reader, setReader] = useState<{ projectId: string; paperId: string; page?: number }>();
  const [previewPaper, setPreviewPaper] = useState<Paper>();
  const [offer, setOffer] = useState<SwitchRequest>();
  const [recovery, setRecovery] = useState('');
  const [notice, setNotice] = useState<Feedback>();
  const [storageError, setStorageError] = useState('');
  const [theme, setTheme] = useState<Theme>(() => loadPreferences().theme);
  const [llm, setLlm] = useState<LLMHealth>({ ok: false, ready: false, mode: 'local', model: null, error: '正在检查模型代理。' });
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [operationBusy, setOperationBusy] = useState(false);
  const [messagesByProject, setMessagesByProject] = useState<Record<string, HomeMessage[]>>({});
  const [task, setTask] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Paper[]>([]);
  const [resultCount, setResultCount] = useState(0);
  const [searchError, setSearchError] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [criteria, setCriteria] = useState<SearchCriteria>(() => createSearchCriteria());
  const [searchData, setSearchData] = useState<AcademicSearchResult>();
  const [searchProgress, setSearchProgress] = useState('');
  const [lastSearchQuery, setLastSearchQuery] = useState('');
  const [queryFilters, setQueryFilters] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState('');
  const [notesOpen, setNotesOpen] = useState<string>();
  const [metadataOpen, setMetadataOpen] = useState<string>();
  const [busyPdf, setBusyPdf] = useState(false);
  const [pdfQueue, setPdfQueue] = useState<PdfQueueState>();
  const pdfQueueViewRef = useRef<PdfQueueState>();
  const pdfQueueRuns = useRef(new Set<string>());
  const pdfQueueRef = useRef(createBoundedQueue<PdfQueueItem>(2, async ({ projectId, paperId }) => {
    const queueKey = `${projectId}:${paperId}`;
    const current = stateRef.current.projects.find(item => item.id === projectId);
    const livePaper = current?.papers.find(item => item.id === paperId);
    if (!current || !livePaper || !isEligibleOpenAccessPdf(livePaper)) {
      pdfQueueRuns.current.delete(queueKey);
      return;
    }
    let stored = false;
    try {
      await commitProjectById(projectId, project => ({ ...project, papers: project.papers.map(item => item.id === paperId ? { ...item, fullTextFetchStatus: 'downloading', fullTextFetchUpdatedAt: new Date().toISOString() } : item) }));
      const imported = await importOpenAccessPdf(livePaper);
      const latest = stateRef.current.projects.find(item => item.id === projectId);
      if (!latest?.papers.some(item => item.id === paperId)) return;
      const duplicate = latest.papers.find(item => item.id !== paperId && item.fileHash && item.fileHash === imported.fileHash);
      if (duplicate) throw new Error(`全文与「${duplicate.title.slice(0, 70)}」相同，未重复保存。`);
      await saveStoredPdf({ paperId, fileName: imported.fileName, blob: imported.blob, fileHash: imported.fileHash, pages: imported.pages, savedAt: new Date().toISOString() });
      stored = true;
      await commitProjectById(projectId, project => ({ ...project, papers: project.papers.map(item => item.id === paperId ? { ...item, fullTextStatus: 'fulltext', openAccessPdfUrl: imported.sourceUrl, pdfAlternatives: [...new Set([item.openAccessPdfUrl, ...(item.pdfAlternatives ?? [])].filter((url): url is string => !!url && url !== imported.sourceUrl))], fullTextFetchStatus: 'ready', fullTextFetchError: undefined, fullTextFetchUpdatedAt: new Date().toISOString(), fileName: imported.fileName, fileHash: imported.fileHash, pageCount: imported.pageCount } : item) }));
    } catch (cause) {
      if (stored) await deleteStoredPdf(paperId).catch(() => undefined);
      const message = cause instanceof Error ? cause.message.slice(0, 500) : '开放获取全文下载失败。';
      const latest = stateRef.current.projects.find(item => item.id === projectId);
      if (latest?.papers.some(item => item.id === paperId)) await commitProjectById(projectId, project => ({ ...project, papers: project.papers.map(item => item.id === paperId ? { ...item, fullTextFetchStatus: 'failed', fullTextFetchError: message, fullTextFetchUpdatedAt: new Date().toISOString() } : item) })).catch(() => undefined);
    } finally {
      pdfQueueRuns.current.delete(queueKey);
      const progress = pdfQueueRef.current.status();
      const latest = stateRef.current.projects.find(item => item.id === projectId);
      const eligible = latest?.papers.filter(isOpenAccessPdfRecord) ?? [];
      const finished = eligible.filter(item => item.fullTextFetchStatus === 'ready' || item.fullTextFetchStatus === 'failed').length;
      updatePdfQueueView(projectId, eligible.length, finished, progress.active + progress.pending > 0, progress.active + progress.pending ? `获取全文 ${finished}/${eligible.length}` : '开放获取全文队列已完成');
    }
  }, () => undefined));
  const [busyReviewId, setBusyReviewId] = useState<string>();
  const [compareBusy, setCompareBusy] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportActivities, setReportActivities] = useState<Record<string, { status: string; message: string }>>({});
  const [generationBusy, setGenerationBusy] = useState<'gaps' | 'outline' | undefined>();
  const [analysisActivities, setAnalysisActivities] = useState<Record<string, AnalysisActivity>>({});
  const [workflowSelection, setWorkflowSelection] = useState<string[]>([]);
  const [issues, setIssues] = useState<ComplianceIssue[]>([]);
  const [checkedDraft, setCheckedDraft] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const backupInput = useRef<HTMLInputElement>(null);
  const rankingInput = useRef<HTMLInputElement>(null);
  const indexInput = useRef<HTMLInputElement>(null);
  const searchController = useRef<AbortController>();
  const operationRef = useRef<ActiveOperation>();
  const failedHydration = useRef(false);
  const project = state.projects.find((item) => item.id === state.activeProjectId) ?? state.projects[0];

  const inform = (text: string, tone: Feedback['tone'] = 'success') => setNotice({ text, tone });
  const changeTheme = (next: Theme) => {
    applyTheme(next); setTheme(next);
    if (!savePreferences({ theme: next })) inform('主题已应用，浏览器存储受限，刷新后可能无法保留。', 'warning');
  };
  const writeProject = (projectId: string, update: (current: Project) => Project) => {
    const latest = stateRef.current.projects.find((item) => item.id === projectId);
    if (!latest) return undefined;
    const next = { ...update(latest), updatedAt: new Date().toISOString() };
    const snapshot = { ...stateRef.current, projects: stateRef.current.projects.map((item) => item.id === projectId ? next : item) };
    stateRef.current = snapshot; setState(snapshot); return next;
  };
  const updateProject = (update: (current: Project) => Project) => writeProject(stateRef.current.activeProjectId, update);
  const commitProjectById = async (projectId: string, update: (current: Project) => Project) => {
    if (paperRemoval.current) await paperRemoval.current.catch(() => undefined);
    const next = writeProject(projectId, update);
    if (!next) throw new Error('当前课题已不存在。');
    await queueSave(stateRef.current);
    return next;
  };
  const navigate = (next: NavId) => {
    const target = navigationTarget(next);
    if (target.legacy) { setLegacyAnalysisTab(target.legacy); setLegacyAnalysisOpen(true); }
    setPage(target.page); setMenuOpen(false);
  };
  const openReader = (paper: Paper, pageNumber?: number) => {
    const owner = stateRef.current.projects.find(item => item.id === stateRef.current.activeProjectId && item.papers.some(candidate => candidate.id === paper.id));
    if (!owner) { inform('当前课题中找不到这篇论文。', 'warning'); return; }
    setPreviewPaper(undefined); setReader({ projectId: owner.id, paperId: paper.id, page: pageNumber });
  };
  const openPaperPreview = (paper: Paper) => { setReader(undefined); setPreviewPaper(paper); };
  const beginOperation = (kind: ActiveOperation['kind']): ActiveOperation | undefined => {
    if (operationRef.current) { inform('当前任务仍在执行，请先等待完成或停止。', 'warning'); return; }
    const operation = { id: createId('task'), projectId: stateRef.current.activeProjectId, controller: new AbortController(), kind };
    operationRef.current = operation; setOperationBusy(true); return operation;
  };
  const finishOperation = (operation: ActiveOperation) => {
    if (operationRef.current !== operation) return;
    operationRef.current = undefined; setOperationBusy(false);
  };
  const activeOperation = (operation: ActiveOperation) => operationRef.current === operation && stateRef.current.activeProjectId === operation.projectId && !operation.controller.signal.aborted;
  const updateHomeMessage = (projectId: string, id: string, update: Partial<HomeMessage>) => {
    setMessagesByProject(all => ({ ...all, [projectId]: (all[projectId] ?? []).map(message => message.id === id ? { ...message, ...update } : message) }));
  };
  const stopTask = () => operationRef.current?.controller.abort();
  const updatePdfQueueView = (projectId: string, total: number, finished: number, active: boolean, message?: string) => {
    if (stateRef.current.activeProjectId === projectId) {
      const next = { projectId, total, finished, active, message };
      pdfQueueViewRef.current = next;
      setPdfQueue(next);
    }
  };
  const enqueueOpenAccessBatch = (projectId: string, paperIds: string[]) => {
    const current = stateRef.current.projects.find(item => item.id === projectId);
    const papers = current?.papers.filter(item => paperIds.includes(item.id) && isEligibleOpenAccessPdf(item)) ?? [];
    if (!papers.length) return;
    const total = papers.length;
    for (const paper of papers) {
      const key = `${projectId}:${paper.id}`;
      if (pdfQueueRuns.current.has(key)) continue;
      pdfQueueRuns.current.add(key);
      writeProject(projectId, project => ({ ...project, papers: project.papers.map(item => item.id === paper.id ? { ...item, fullTextFetchStatus: 'queued', fullTextFetchUpdatedAt: new Date().toISOString() } : item) }));
      pdfQueueRef.current.enqueue({ projectId, paperId: paper.id }, key);
    }
    const progress = pdfQueueRef.current.status();
    const finished = papers.filter(item => item.fullTextFetchStatus === 'ready' || item.fullTextFetchStatus === 'failed').length;
    updatePdfQueueView(projectId, total, finished, progress.active + progress.pending > 0, `获取全文 ${finished}/${total}`);
  };
  const retryOpenAccessPdf = (projectId: string, paperId: string) => enqueueOpenAccessBatch(projectId, [paperId]);
  useEffect(() => {
    let live = true;
    loadPersistedState().then((saved) => { if (live) { setState(saved); setHydrated(true); } }).catch(() => {
      if (live) { failedHydration.current = true; setStorageError('IndexedDB 课题库读取失败；已暂停自动写入以避免覆盖旧数据。'); setHydrated(true); }
    });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!hydrated || failedHydration.current || stateRef.current !== state) return;
    const handle = window.setTimeout(() => { if (projectSaving.current || stateRef.current !== state) return; void queueSave(state).then(() => setStorageError('')).catch(() => setStorageError('本地 IndexedDB 写入失败；请导出 JSON 备份，并检查浏览器存储空间。')); }, 300);
    return () => window.clearTimeout(handle);
  }, [state, hydrated]);
  useEffect(() => { applyTheme(theme); }, [theme]);
  useEffect(() => {
    const syncPreferences = (event: StorageEvent) => {
      if (event.key !== PREFERENCES_KEY) return;
      const next = loadPreferences().theme;
      applyTheme(next); setTheme(next);
    };
    window.addEventListener('storage', syncPreferences);
    return () => window.removeEventListener('storage', syncPreferences);
  }, []);
  useEffect(() => {
    let live = true, generation = 0;
    let controller: AbortController | undefined;
    let timer: number | undefined;
    const refreshCredentials = (changed = false) => {
      const current = ++generation;
      controller?.abort();
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
      if (changed && operationRef.current) {
        operationRef.current.controller.abort();
        inform('模型凭据已变化，当前任务已停止，请重新发起。', 'warning');
      }
      let refreshing = false;
      const refresh = async () => {
        if (!live || current !== generation || refreshing) return;
        refreshing = true;
        const request = new AbortController(); controller = request;
        try {
          const health = await getLLMHealth(request.signal);
          if (live && current === generation && !request.signal.aborted) setLlm(health);
        } finally { refreshing = false; }
      };
      void refresh();
      if (!hosted) timer = window.setInterval(() => void refresh(), 10_000);
    };
    const recover = (event: Event) => {
      refreshCredentials(true);
      setRecovery((event as CustomEvent<string>).detail);
    };
    window.addEventListener('researchtrace:recovery', recover);
    const ask = (event: Event) => {
      event.preventDefault();
      const request = (event as CustomEvent<SwitchRequest>).detail;
      setOffer(request);
      request.signal?.addEventListener('abort', () => setOffer(old => old === request ? undefined : old), { once: true });
    };
    const provider = () => { setRecovery(''); refreshCredentials(); };
    window.addEventListener('researchtrace:provider', provider);
    window.addEventListener('researchtrace:offer-hualong', ask);
    const result = new URLSearchParams(location.search).get('td');
    if (result) {
      history.replaceState(null, '', location.pathname);
      setPage('settings');
      if (!hosted && result === 'denied') void offerHualong();
      inform(result === 'connected' ? 'TokenDance 已授权。' : result === 'denied' ? '已取消授权。' : '授权失效，请重新连接。', result === 'connected' ? 'success' : 'warning');
    }
    const initial = window.setTimeout(() => refreshCredentials(), 0);
    const changed = () => { setRecovery(''); window.clearTimeout(initial); refreshCredentials(true); };
    window.addEventListener('researchtrace:llm-credentials-change', changed);
    return () => {
      live = false; generation += 1; controller?.abort();
      window.clearTimeout(initial);
      if (timer !== undefined) window.clearInterval(timer);
      window.removeEventListener('researchtrace:provider', provider);
      window.removeEventListener('researchtrace:offer-hualong', ask);
      window.removeEventListener('researchtrace:recovery', recover);
      window.removeEventListener('researchtrace:llm-credentials-change', changed);
      searchController.current?.abort(); operationRef.current?.controller.abort();
    };
  }, []);
  useEffect(() => {
    if (operationRef.current && operationRef.current.projectId !== project.id) operationRef.current.controller.abort();
    searchController.current?.abort(); setSearchBusy(false);
    setTask(''); setQuery(project.focus); setLibraryFilter(''); setReader(undefined); setPreviewPaper(undefined); setNotesOpen(undefined); setMetadataOpen(undefined);
    setResults([]); setResultCount(0); setSearchData(undefined); setLastSearchQuery(''); setSearchProgress('');
    setCriteria(createSearchCriteria()); setSearchError(''); setCheckedDraft(false); setIssues([]);
    setWorkflowSelection(project.workflow?.paperIds ?? []);
  }, [project.id]);
  useEffect(() => {
    if (hydrated && project) {
      const pending = project.papers.filter(item => isEligibleOpenAccessPdf(item) && item.fullTextFetchStatus !== 'failed');
      if (pending.length) enqueueOpenAccessBatch(project.id, pending.map(item => item.id));
    }
  }, [hydrated, project.id]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(undefined), 4200); return () => window.clearTimeout(timer); }, [notice]);

  const addPaper = (paper: Paper): boolean => {
    if (paper.source === 'OpenAlex' && (criteria.strictReview || paper.isRetracted || ['conflict', 'retracted'].includes(paper.metadataCheck?.status ?? '')) && !isVerifiedPaper(paper)) {
      inform('该候选尚未通过书目审核，暂不能加入正式课题。可先查看来源并重新核验。', 'warning'); return false;
    }
    const latest = stateRef.current.projects.find((item) => item.id === stateRef.current.activeProjectId);
    if (!latest) return false;
    const duplicate = latest.papers.some((item) => (paper.doi && item.doi?.toLowerCase() === paper.doi.toLowerCase()) || (paper.openAlexId && item.openAlexId === paper.openAlexId) || (paper.title.trim().toLowerCase() === item.title.trim().toLowerCase() && Boolean(paper.year) && item.year === paper.year));
    if (duplicate) { inform('这篇论文已加入当前课题。', 'warning'); return false; }
    const added = { ...paper, ...(isEligibleOpenAccessPdf(paper) ? { fullTextFetchStatus: 'queued' as const, fullTextFetchUpdatedAt: new Date().toISOString() } : {}) };
    writeProject(latest.id, current => ({ ...current, papers: [...current.papers, added], comparisons: { ...current.comparisons, [paper.id]: createEmptyComparison() } }));
    if (isEligibleOpenAccessPdf(paper)) enqueueOpenAccessBatch(latest.id, [paper.id]);
    return true;
  };

  const search = async (event?: FormEvent, explicit?: string, owner?: ActiveOperation, continuation?: SearchSession, requestedCriteria = criteria) => {
    event?.preventDefault();
    const term = explicit?.trim() || query.trim() || project.focus.trim();
    if (!term) { setSearchError('请输入研究方向或关键词。'); return { ok: false as const, error: '请输入研究方向或关键词。' }; }
    const operation = owner ?? beginOperation('search');
    if (!operation) return { ok: false as const, error: '已有任务正在执行。' };
    operation.kind = 'search';
    searchController.current?.abort(); const controller = new AbortController(); searchController.current = controller;
    const signal = AbortSignal.any([controller.signal, operation.controller.signal]);
    const snapshot = structuredClone(requestedCriteria);
    setSearchBusy(true); setSearchError(''); setLastSearchQuery(term);
    if (!continuation) { setResults([]); setResultCount(0); setSearchData(undefined); }
    try {
      signal.throwIfAborted();
      const current = stateRef.current.projects.find(item => item.id === operation.projectId)!;
      const response = await searchAcademic(term, snapshot, { allowLlm: llm.ready, signal, catalog: current.journalRankings, indexCatalog: current.journalIndexes, session: continuation,
        onProgress: message => { if (activeOperation(operation)) setSearchProgress(message); } });
      signal.throwIfAborted();
      if (!activeOperation(operation) || searchController.current !== controller) throw new DOMException('任务已取消', 'AbortError');
      setResults(response.papers); setResultCount(response.session.papers.length); setSearchData(response);
      writeProject(operation.projectId, item => ({ ...item, focus: item.focus || term, keywords: [...new Set([...item.keywords, term])] }));
      return { ok: true as const, count: response.session.papers.length, shown: response.papers.length, pending: response.pending.length };
    } catch (error) {
      const message = signal.aborted ? '已停止检索，已展示的记录保留。' : error instanceof Error ? error.message : '学术检索失败。';
      if (stateRef.current.activeProjectId === operation.projectId) setSearchError(message);
      return { ok: false as const, error: message, cancelled: signal.aborted };
    } finally {
      if (searchController.current === controller) { searchController.current = undefined; setSearchBusy(false); setSearchProgress(''); }
      if (!owner) finishOperation(operation);
    }
  };
  const updateCriteria = (next: SearchCriteria) => setCriteria(next);
  const changeSort = (sort: SearchSort) => {
    const next = { ...criteria, sort }; setCriteria(next);
    if (lastSearchQuery && !operationRef.current) void search(undefined, lastSearchQuery, undefined, undefined, next);
  };
  const importRankings = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
    if (!file) return;
    const operation = beginOperation('import'); if (!operation) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('分区表请控制在 5 MB 以内。');
      const catalog = parseRankingCatalog(await file.text(), file.name);
      if (!catalog.entries.length) throw new Error('分区表只有表头或没有有效记录，请填写真实分区数据后导入。');
      if (!activeOperation(operation)) return;
      await commitProjectById(operation.projectId, current => ({ ...current, journalRankings: catalog,
        papers: current.papers.map(paper => attachJournalRankings(paper, catalog)) }));
      const rankingYear = Math.max(...catalog.entries.map(entry => entry.year));
      setCriteria(current => ({ ...current, rankingYear, casQuartiles: [], jcrQuartiles: [] }));
      inform(`已导入 ${catalog.entries.length} 条分区记录，请按体系和年份选择。`);
    } catch (error) { inform(error instanceof Error ? error.message : '分区表导入失败。', 'error'); }
    finally { finishOperation(operation); }
  };
  const rankingTemplate = () => exportText('journal-rankings-template.csv', '\ufeffsystem,issn,year,category,quartile,source,version\r\n', 'text/csv;charset=utf-8');
  const importIndexes = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
    if (!file) return;
    const operation = beginOperation('import'); if (!operation) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('收录目录请控制在 5 MB 以内。');
      const catalog = parseIndexCatalog(await file.text(), file.name);
      if (!catalog.entries.length) throw new Error('收录目录没有有效记录，请填写真实来源数据。');
      if (!activeOperation(operation)) return;
      await commitProjectById(operation.projectId, current => ({ ...current, journalIndexes: catalog,
        papers: current.papers.map(paper => attachJournalIndexes(paper, catalog)) }));
      setCriteria(current => ({ ...current, indexYear: Math.max(...catalog.entries.map(entry => entry.year)), wosIndexes: [] }));
      inform(`已导入 ${catalog.entries.length} 条收录记录。`);
    } catch (error) { inform(error instanceof Error ? error.message : '收录目录导入失败。', 'error'); }
    finally { finishOperation(operation); }
  };
  const indexTemplate = () => exportText('journal-indexes-template.csv', '\ufeffindex,issn,year,source,version\r\n', 'text/csv;charset=utf-8');

  const startTask = async (event: FormEvent) => {
    event.preventDefault(); const text = task.trim();
    if (!text) { inform('先输入研究任务。', 'warning'); return; }
    const operation = beginOperation('route'); if (!operation) return;
    const projectId = operation.projectId, responseId = createId('message');
    setMessagesByProject(all => ({ ...all, [projectId]: [...(all[projectId] ?? []).slice(-38),
      { id: createId('message'), role: 'user', text },
      { id: responseId, role: 'assistant', text: '正在识别任务，准备调用对应功能。', status: 'working' }] }));
    setTask('');
    const reply = (update: Partial<HomeMessage>) => updateHomeMessage(projectId, responseId, update);
    try {
      const previous = messagesByProject[projectId]?.at(-1);
      const awaitingTopic = previous?.role === 'assistant' && previous.text === TOPIC_PROMPT;
      const resolved = await resolveTaskIntent(text, { awaitingTopic, allowLlm: llm.ready, signal: operation.controller.signal });
      if (!activeOperation(operation)) throw new DOMException('任务已取消', 'AbortError');
      const { intent, source } = resolved;
      reply({ source });
      if (intent.action === 'clarify') { reply({ text: intent.message, status: 'needs-input', target: intent.page, targetLabel: intent.page ? '前往选择或补充材料' : undefined }); return; }
      if (intent.action === 'navigate') {
        navigate(intent.page);
        reply({ text: `已打开${NAV_ITEMS.find(item => item.id === intent.page)?.label ?? '对应页面'}。`, status: 'completed', target: intent.page }); return;
      }
      if (intent.action === 'search') {
        if (intent.scope === 'library') {
          const current = stateRef.current.projects.find(item => item.id === projectId)!;
          const count = current.papers.filter(paper => `${paper.title} ${paper.authors.join(' ')} ${paper.doi ?? ''}`.toLowerCase().includes(intent.query.toLowerCase())).length;
          setLibraryFilter(intent.query); navigate('library');
          reply({ text: `已在当前课题文献库中筛选“${intent.query}”，找到 ${count} 篇。`, status: 'completed', target: 'library' }); return;
        }
        setQuery(intent.query); navigate('discover');
        reply({ text: `文献检索正在搜索“${intent.query}”。`, target: 'discover' });
        const result = await search(undefined, intent.query, operation);
        if (operation.controller.signal.aborted) throw new DOMException('任务已取消', 'AbortError');
        if (!activeOperation(operation)) return;
        reply(result.ok ? { text: `检索完成，已获取 ${result.count} 篇去重候选，当前展示 ${result.shown} 篇，${result.pending} 篇待核验。可继续加载更多记录，或打开来源复查。`, status: 'completed' } : { text: result.error, status: 'failed' }); return;
      }
      const current = stateRef.current.projects.find(item => item.id === projectId)!;
      const target = TASK_PAGES[intent.task];
      if (intent.task === 'compliance') {
        if (!current.draftText.trim()) { reply({ text: '当前课题还没有草稿。请先在规范检查页粘贴文本。', status: 'needs-input', target }); navigate(target); return; }
        const found = runCompliance(current); navigate(target);
        reply({ text: `规范检查已完成，共 ${found.length} 项辅助提示。检查使用本地规则，请结合原文复核。`, status: 'completed', target }); return;
      }
      if (intent.task === 'analysis') {
        const selection = resolveTaskPapers(current, intent, reportSelection(current));
        if (!selection.ok) { reply({ text: selection.error, status: 'needs-input', target: 'analysis' }); navigate('analysis'); return; }
        setLegacyAnalysisOpen(false); navigate('analysis');
        const result = await generateLiteratureReport(false, selection.paperIds, operation);
        reply(result.ok ? { text: `文献分析报告已保存，来源为${currentSource(result.mode)}。可下载 Word 和 JSON。`, status: 'completed', target: 'analysis' } : { text: result.error, status: operation.controller.signal.aborted ? 'cancelled' : 'failed', target: 'analysis' });
        return;
      }
      const selection = resolveTaskPapers(current, intent, workflowSelection);
      if (!selection.ok) { reply({ text: selection.error, status: 'needs-input', target: 'library', targetLabel: '选择论文或导入 PDF' }); return; }
      const ids = selection.paperIds;
      const label = intent.task === 'all' ? '全流程分析' : stageLabels[intent.task];
      setWorkflowSelection(ids);
      if (intent.task === 'comparison' || intent.task === 'gaps') { setLegacyAnalysisTab(intent.task); setLegacyAnalysisOpen(true); }
      navigate(intent.task === 'all' ? 'library' : target);
      reply({ text: `正在对 ${ids.length} 篇论文执行${label}，完成的结果会保存到当前课题。`, target: intent.task === 'all' ? 'library' : target });
      const result = await executeStage(intent.task, ids, false, operation);
      if (!result.ok) { reply({ text: result.error, status: result.cancelled ? 'cancelled' : 'failed' }); return; }
      if (!activeOperation(operation)) throw new DOMException('任务已取消', 'AbortError');
      navigate(target);
      reply({ text: `${label}已完成，结果已保存。分析来源为${currentSource(result.mode)}。`, status: 'completed', target });
    } catch (error) {
      reply({ text: operation.controller.signal.aborted ? '任务已停止，已完成并保存的结果保留。' : error instanceof Error ? error.message : '任务处理失败，请重试。', status: operation.controller.signal.aborted ? 'cancelled' : 'failed' });
    } finally { finishOperation(operation); }
  };

  const verifyPaper = async (paper: Paper) => {
    const id = stateRef.current.activeProjectId;
    const fingerprint = metadataFingerprint(paper);
    writeProject(id, current => ({ ...current, papers: current.papers.map(item => item.id === paper.id ? { ...item, metadataStatus: 'needs-review', verificationNote: '正在核对 DOI、题名、作者和年份。' } : item) }));
    try {
      const result = await verifyPaperMetadata(paper);
      await commitProjectById(id, current => ({ ...current, papers: current.papers.map(item => item.id === paper.id && metadataFingerprint(item) === fingerprint
        ? { ...item, metadataStatus: result.verified ? 'verified' : 'needs-review', metadataCheck: result.check, verificationNote: result.note, hasCorrection: result.hasCorrection ?? item.hasCorrection } : item) }));
      inform(result.note, result.verified ? 'success' : 'warning');
    } catch (error) {
      const note = error instanceof Error ? error.message : '书目核对失败，请重试。';
      writeProject(id, current => ({ ...current, papers: current.papers.map(item => item.id === paper.id && metadataFingerprint(item) === fingerprint ? { ...item, metadataStatus: 'needs-review', metadataCheck: undefined, verificationNote: note } : item) }));
      inform(note, 'warning');
    }
  };

  const inspectPdf = async (projectId: string, file: File) => {
    const hash = await sha256(file), target = stateRef.current.projects.find((item) => item.id === projectId);
    if (!target) throw new Error('课题已不存在。');
    for (const paper of target.papers) {
      if (paper.fileHash && paper.fileHash === hash) return paper;
      if (paper.fileName && paper.fullTextStatus === 'fulltext' && !paper.fileHash) {
        const stored = await getStoredPdf(paper.id); if (stored && (stored.fileHash ?? await sha256(stored.blob)) === hash) return paper;
      }
    }
    return undefined;
  };

  const importPdf = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = ''; if (!files.length) return;
    const operation = beginOperation('import'); if (!operation) return;
    const projectId = operation.projectId;
    setBusyPdf(true); let added = 0, failed = 0; const hashes = new Set<string>();
    try {
      const { parseLocalPdf } = await import('./lib/pdf');
      for (const file of files) {
        if (operation.controller.signal.aborted) break;
        try {
          if (file.size > 60 * 1024 * 1024 || (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf'))) throw new Error('请选择不超过 60 MB 的 PDF 文件。');
          const hash = await sha256(file); if (hashes.has(hash) || await inspectPdf(projectId, file)) continue; hashes.add(hash);
          const parsed = await parseLocalPdf(file);
          if (operation.controller.signal.aborted) break;
          const paper: Paper = {
            id: createId('paper'), title: parsed.metadata.title || file.name.replace(/\.pdf$/i, ''),
            authors: parsed.metadata.author ? parsed.metadata.author.split(/[;|]/).map((author) => author.trim()).filter(Boolean) : [], year: parsed.metadata.creationYear,
            source: 'Local import', metadataStatus: 'needs-review', verificationNote: 'PDF 书目信息待人工核对。', fullTextStatus: 'fulltext',
            fileName: file.name, fileHash: hash, pageCount: parsed.pages.length, readingStatus: 'to-read', addedAt: new Date().toISOString(), notes: '',
          };
          await saveStoredPdf({ paperId: paper.id, fileName: file.name, blob: file, fileHash: hash, pages: parsed.pages, savedAt: new Date().toISOString() });
          const previous = stateRef.current.projects.find((item) => item.id === projectId);
          if (!previous) { await deleteStoredPdf(paper.id); throw new Error('课题已切换，取消本文件导入。'); }
          await commitProjectById(projectId, current => ({ ...current, papers: [...current.papers, paper], comparisons: { ...current.comparisons, [paper.id]: createEmptyComparison() } }));
          setWorkflowSelection(current => [...new Set([...current, paper.id])]);
          added++;
        } catch (error) { failed++; inform(`${file.name}：${error instanceof Error ? error.message : '导入失败。'}`, 'error'); }
      }
      if (added && stateRef.current.activeProjectId === projectId) navigate('library');
      if (added) inform(`已导入 ${added} 篇 PDF；${failed ? `${failed} 篇未导入。` : '全部文件已保存在本机。'}`, failed ? 'warning' : 'success');
    } finally { setBusyPdf(false); finishOperation(operation); }
  };

  const addNote = async (projectId: string, paperId: string, pageNumber: number, excerpt: string) => {
    if (stateRef.current.activeProjectId !== projectId) throw new Error('课题已切换，摘录未写入其他课题。');
    await commitProjectById(projectId, current => appendPaperNote(current, paperId, pageNumber, excerpt));
    inform(`已将第 ${pageNumber} 页摘录加入个人笔记。`);
  };
  const updateReaderPaper = async (projectId: string, paperId: string, fileHash: string | undefined, changes: Partial<Paper>) => {
    const allowed = readerPaperChanges(changes, paperId);
    if (stateRef.current.activeProjectId !== projectId) throw new Error('课题已切换，阅读记录未写入其他课题。');
    await commitProjectById(projectId, current => {
      const paper = current.papers.find(item => item.id === paperId);
      if (!paper || paper.fileHash !== fileHash) throw new Error('原文已移除或版本已变化，请重新核对后保存。');
      return { ...current, papers: current.papers.map(item => item.id === paperId ? { ...item, ...allowed } : item) };
    });
  };
  const searchFromReader = (queryText: string) => {
    if (operationRef.current) { inform('当前任务仍在执行，请先完成或停止。', 'warning'); return; }
    const term = queryText.trim().slice(0, 500);
    if (!term) return;
    setReader(undefined); setQuery(term); navigate('discover'); void search(undefined, term);
  };

  const changeReportSelection = (ids: string[]) => {
    if (operationRef.current) return;
    const current = stateRef.current.projects.find(item => item.id === stateRef.current.activeProjectId);
    if (!current) return;
    const next = reportSelection(current, ids);
    if (next.length > 5) { inform('单次文献分析请选择 2–5 篇论文。', 'warning'); return; }
    if (!samePaperSelection(current.analysisReportSelection ?? [], next)) writeProject(current.id, item => ({ ...item, analysisReportSelection: next }));
  };
  const addToReport = (paperId: string) => {
    const current = stateRef.current.projects.find(item => item.id === stateRef.current.activeProjectId);
    if (!current || operationRef.current) return;
    const ids = reportSelection(current);
    if (!ids.includes(paperId) && ids.length >= 5) { inform('分析选集已有 5 篇，请先取消一篇再添加。', 'warning'); return; }
    changeReportSelection([...ids, paperId]); setLegacyAnalysisOpen(false); navigate('analysis');
  };
  const generateLiteratureReport = async (forceLocal = false, explicitIds?: string[], owner?: ActiveOperation) => {
    const operation = owner ?? beginOperation('report');
    if (!operation) return { ok: false as const, error: '已有任务正在执行。' };
    const projectId = operation.projectId;
    const notify = (status: string, message: string) => setReportActivities(all => ({ ...all, [projectId]: { status, message } }));
    setReportBusy(true);
    try {
      if (!activeOperation(operation)) throw new DOMException('任务已取消', 'AbortError');
      let before = stateRef.current.projects.find(item => item.id === projectId)!;
      const selected = explicitIds ? reportSelection(before, explicitIds) : reportSelection(before);
      if (selected.length < 2 || selected.length > 5) throw new Error('请选择 2–5 篇论文生成文献分析报告。');
      if (explicitIds) before = writeProject(projectId, current => ({ ...current, analysisReportSelection: selected }))!;
      const previousReport = before.analysisReport;
      notify('running', `正在核对 ${selected.length} 篇论文的全文或摘要，并生成分析报告。`);
      const report: AnalysisReport = await buildAnalysisReport(before, selected, { local: forceLocal || !llm.ready, signal: operation.controller.signal });
      operation.controller.signal.throwIfAborted();
      const checked = stateRef.current.projects.find(item => item.id === projectId);
      if (!canCommitReport(report, checked, stateRef.current.activeProjectId, selected, operation.controller.signal) || checked.analysisReport !== previousReport) throw new Error('分析范围或已保存报告发生变化，本次结果没有覆盖较新的内容。');
      const signature = reportInputSignature(checked, selected);
      if (await isAnalysisReportStale(report, checked, selected, { signal: operation.controller.signal })) throw new Error('分析期间书目或原文材料发生变化，请重新生成。');
      if (!activeOperation(operation)) throw new DOMException('任务已取消', 'AbortError');
      await commitProjectById(projectId, current => {
        if (!canCommitReport(report, current, stateRef.current.activeProjectId, selected, operation.controller.signal)
          || current.analysisReport !== previousReport || reportInputSignature(current, selected) !== signature) throw new Error('分析输入发生变化，原报告保留，请重新生成。');
        return { ...current, analysisReport: report, analysisReportSelection: selected };
      });
      notify('completed', `文献分析报告已保存，来源为${currentSource(report.mode)}。可下载 Word 或 JSON，引用语义仍需人工复核。`);
      return { ok: true as const, mode: report.mode };
    } catch (cause) {
      const message = operation.controller.signal.aborted ? '报告生成已停止，原报告保留。' : cause instanceof Error ? cause.message : '报告生成失败，原报告保留。';
      notify(operation.controller.signal.aborted ? 'cancelled' : 'failed', message);
      if (!owner) inform(message, 'warning');
      return { ok: false as const, error: message };
    } finally {
      setReportBusy(false); if (!owner) finishOperation(operation);
    }
  };
  const downloadAnalysisReport = async (format: 'word' | 'json') => {
    const snapshot = stateRef.current.projects.find(item => item.id === stateRef.current.activeProjectId)?.analysisReport;
    if (!snapshot) { inform('请先生成并保存文献分析报告。', 'warning'); return; }
    try { await (format === 'word' ? exportReportWord(snapshot) : exportReportJson(snapshot)); }
    catch (cause) { inform(cause instanceof Error ? cause.message : '报告下载失败。', 'error'); }
  };

  const executeStage = async (task: Task, ids: string[], forceLocal = false, owner?: ActiveOperation, onProgress?: (partial: Project) => void) => {
    const operation = owner ?? beginOperation(task);
    if (!operation) return { ok: false as const, error: '已有任务正在执行。', cancelled: false };
    operation.kind = task;
    const current = stateRef.current.projects.find(item => item.id === operation.projectId);
    if (!current || !activeOperation(operation)) {
      if (!owner) finishOperation(operation);
      return { ok: false as const, error: '当前任务已取消或课题已切换。', cancelled: true };
    }
    const selected = [...new Set(ids)];
    if (task === 'all') setWorkflowBusy(true);
    if (task === 'reading') setBusyReviewId(selected[0]);
    if (task === 'comparison') setCompareBusy(true);
    if (task === 'gaps' || task === 'outline') setGenerationBusy(task);
    let checkpoint = current;
    try {
      operation.controller.signal.throwIfAborted();
      const resume = task === 'all' && !!current.workflow && ['paused', 'failed'].includes(current.workflow.status)
        && current.workflow.paperIds.length === selected.length && current.workflow.paperIds.every(id => selected.includes(id));
      const result = await runAnalysis(current, selected, async partial => {
        if (operationRef.current !== operation) throw new DOMException('任务已取消', 'AbortError');
        await commitProjectById(operation.projectId, latest => mergeAnalysisUpdate(latest, checkpoint, partial));
        checkpoint = partial;
        onProgress?.(partial);
      }, { task, local: forceLocal || !llm.ready, signal: operation.controller.signal, resume });
      operation.controller.signal.throwIfAborted();
      if (task === 'all') {
        if (selected.length >= 2 && selected.length <= 5) await generateLiteratureReport(forceLocal, selected, operation);
        else setReportActivities(all => ({ ...all, [operation.projectId]: { status: 'completed', message: '精读至大纲流程已保存。报告单次支持 2–5 篇，请在文献分析页选择后生成。' } }));
      }
      operation.controller.signal.throwIfAborted();
      const saved = stateRef.current.projects.find(item => item.id === operation.projectId) ?? result;
      return { ok: true as const, project: saved, mode: analysisResultMode(saved, task, selected) };
    } catch (error) {
      return { ok: false as const, cancelled: operation.controller.signal.aborted,
        error: operation.controller.signal.aborted ? '任务已停止，已完成的结果已保留。' : error instanceof Error ? error.message : '分析生成失败。' };
    } finally {
      if (task === 'all') setWorkflowBusy(false);
      if (task === 'reading') setBusyReviewId(undefined);
      if (task === 'comparison') setCompareBusy(false);
      if (task === 'gaps' || task === 'outline') setGenerationBusy(undefined);
      if (!owner) finishOperation(operation);
    }
  };

  const runReview = async (paperId: string, forceLocal = false): Promise<ReadingReview | undefined> => {
    const projectId = stateRef.current.activeProjectId;
    const result = await executeStage('reading', [paperId], forceLocal);
    if (!result.ok) { inform(result.error, result.cancelled ? 'warning' : 'error'); return; }
    const review = result.project.papers.find(paper => paper.id === paperId)?.readingReview;
    if (review && stateRef.current.activeProjectId === projectId) {
      const hits = new Set(review.evidence.map(evidence => evidence.dimension)).size;
      inform(`${currentSource(review.mode)}精读已保存，证据命中 ${hits}/6 维。`, review.mode === 'llm' ? 'success' : 'warning');
    }
    return review;
  };

  const startWorkflow = async (ids?: string[], forceLocal = false) => {
    const projectId = stateRef.current.activeProjectId;
    const selected = [...new Set(ids ?? workflowSelection)];
    const result = await executeStage('all', selected, forceLocal);
    if (stateRef.current.activeProjectId !== projectId) return;
    if (!result.ok) { inform(result.error, result.cancelled ? 'warning' : 'error'); return; }
    setWorkflowSelection(selected); setLegacyAnalysisOpen(false); navigate('analysis');
    inform(`全流程已完成，来源为${currentSource(result.mode)}。`, result.mode === 'llm' ? 'success' : 'warning');
  };

  const pauseWorkflow = () => stopTask();

  const changeAnalysisSelection = (ids: string[]) => {
    if (operationRef.current) return;
    const current = stateRef.current.projects.find(item => item.id === stateRef.current.activeProjectId);
    if (!current) return;
    const next = analysisSelection({ ...current, analysisSelection: ids });
    updateProject(item => item.analysisSelection?.join('\u0000') === next.join('\u0000') ? item : { ...item, analysisSelection: next });
  };
  const toggleWorkflowSelection = (id: string) => {
    if (operationRef.current) return;
    setWorkflowSelection(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  };
  const runAnalysisPage = async (kind: 'comparison' | 'gaps' | 'synthesis', forceLocal = false) => {
    const current = stateRef.current.projects.find(item => item.id === stateRef.current.activeProjectId);
    if (!current || operationRef.current) return;
    const ids = analysisSelection(current);
    const report = (activity: AnalysisActivity) => setAnalysisActivities(all => ({ ...all, [current.id]: activity }));
    if (!ids.length) { report({ kind, status: 'failed', message: '请先选择有本地全文的论文。' }); return; }
    report({ kind, status: 'running', message: kind === 'synthesis' ? '正在综合所选论文的已定位证据。' : `正在核对 ${ids.length} 篇全文，必要时先完成精读。` });
    if (kind !== 'synthesis') {
      const result = await executeStage(kind, ids, forceLocal, undefined, partial => {
        const reviewed = partial.papers.filter(paper => ids.includes(paper.id) && paper.readingReview).length;
        report({ kind, status: 'running', message: `已有 ${reviewed}/${ids.length} 篇精读材料，正在整理并保存${kind === 'comparison' ? '对比' : '缺口'}结果。` });
      });
      if (!result.ok) {
        report({ kind, status: result.cancelled ? 'cancelled' : 'failed', message: result.error });
        inform(result.error, result.cancelled ? 'warning' : 'error');
        return;
      }
      const message = `${kind === 'comparison' ? '文献对比' : '缺口候选'}已保存，来源为${currentSource(result.mode)}。原文定位与结论复核分别记录。`;
      report({ kind, status: 'completed', message, mode: result.mode });
      inform(message, result.mode === 'llm' ? 'success' : 'warning');
      return;
    }
    const operation = beginOperation('comparison');
    if (!operation) return;
    try {
      const papers = current.papers.filter(paper => ids.includes(paper.id));
      const reviews = Object.fromEntries(papers.flatMap(paper => paper.readingReview ? [[paper.id, paper.readingReview]] : []));
      const result = await generateCrossPaperSynthesis(papers, reviews, current.evidences, operation.controller.signal, forceLocal || !llm.ready);
      if (!activeOperation(operation)) throw new DOMException('任务已取消', 'AbortError');
      await commitProjectById(operation.projectId, latest => commitComparisonSynthesis(latest, current, result, operation.controller.signal));
      report({ kind, status: 'completed', message: result.note, mode: result.mode });
      inform('跨论文综合已保存。', result.mode === 'llm' ? 'success' : 'warning');
    } catch (error) {
      const cancelled = operation.controller.signal.aborted;
      const message = cancelled ? '综合已停止，原有结果保留。' : error instanceof Error ? error.message : '综合未完成，请检查输入后重试。';
      report({ kind, status: cancelled ? 'cancelled' : 'failed', message });
      inform(message, cancelled ? 'warning' : 'error');
    } finally { finishOperation(operation); }
  };

  const runGeneration = async (task: 'gaps' | 'outline', forceLocal = false) => {
    const projectId = stateRef.current.activeProjectId;
    const current = stateRef.current.projects.find(item => item.id === projectId);
    const ids = workflowSelection.length ? workflowSelection : current?.papers.filter(paper => paper.readingReview).map(paper => paper.id) ?? [];
    const result = await executeStage(task, ids, forceLocal);
    if (stateRef.current.activeProjectId !== projectId) return;
    if (!result.ok) { inform(result.error, result.cancelled ? 'warning' : 'error'); return; }
    navigate(TASK_PAGES[task]); inform(`${stageLabels[task]}已保存，来源为${currentSource(result.mode)}。`, result.mode === 'llm' ? 'success' : 'warning');
  };
  const runOutlineAction = (forceLocal = false) => runGeneration('outline', forceLocal);

  const restoreOutlineDraft = async () => {
    const latest = stateRef.current.projects.find((item) => item.id === stateRef.current.activeProjectId);
    if (!latest?.previousOutline?.length) return;
    await commitProjectById(latest.id, (item) => ({ ...item, outline: latest.previousOutline ?? item.outline }));
    inform('已恢复生成前的大纲草稿。', 'success');
  };

  const removeLibraryPaper = async (paperId: string) => {
    const state = stateRef.current;
    const owner = state.projects.find(item => item.id === project.id);
    if (!owner || state.activeProjectId !== project.id || failedHydration.current) throw new Error('课题不可用，请刷新后重试。');
    if (projectSaving.current || operationRef.current || busyPdf || pdfQueueRuns.current.has(`${owner.id}:${paperId}`)) {
      throw new Error('请等待当前任务或这篇文献的全文下载结束后重试。');
    }
    const next = removePaper(owner, paperId);
    const snapshot = { ...state, projects: state.projects.map(p => p.id === owner.id ? next : p) };
    projectSaving.current = true;
    try {
      paperRemoval.current = queueSave(snapshot, { ...owner, papers: owner.papers.filter(p => p.id === paperId) });
      await paperRemoval.current;
      const latest = stateRef.current;
      const saved = latest === state ? snapshot : { ...latest, projects: latest.projects.map(p => p.id === owner.id ? removePaper(p, paperId) : p) };
      stateRef.current = saved; setState(saved);
    } catch {
      throw new Error('无法保存删除操作，请检查本地存储后重试。');
    } finally { projectSaving.current = false; paperRemoval.current = undefined; }
    setWorkflowSelection(ids => ids.filter(id => id !== paperId));
    if (notesOpen === paperId) setNotesOpen(undefined);
    if (metadataOpen === paperId) setMetadataOpen(undefined);
    setCheckedDraft(false); setIssues([]);
    inform('已从当前课题删除文献。');
  };

  const manageProject = async (action: ProjectAction, name: string, id: string) => {
    const current = stateRef.current;
    const selected = current.projects.find(item => item.id === id);
    if (!selected || current.activeProjectId !== id || failedHydration.current) throw new Error('课题不可用，请刷新后重试。');
    if (operationRef.current || projectSaving.current || pdfQueueRuns.current.size || busyPdf) throw new Error('请等待当前任务或全文下载结束后再试。');
    const snapshot = changeProject(current, action, name, id);
    projectSaving.current = true;
    try {
      await queueSave(snapshot, action === 'delete' ? selected : undefined);
    } catch { throw new Error('保存失败，课题未更改。请检查浏览器存储空间。'); }
    finally { projectSaving.current = false; }
    stateRef.current = snapshot; setState(snapshot);
    if (action === 'delete') {
      const omit = <T,>(items: Record<string, T>) => { const copy = { ...items }; delete copy[id]; return copy; };
      setMessagesByProject(omit); setReportActivities(omit); setAnalysisActivities(omit);
    }
    if (action !== 'rename') navigate('workbench');
    inform(action === 'create' ? '新课题已创建。' : action === 'rename' ? '课题已重命名。' : '课题已删除。');
  };

  const addManualPaper = (input: { title: string; doi: string; authors: string; year: string; venue: string }): boolean => {
    const title = input.title.trim();
    if (!title) { inform('论文标题不能为空。', 'warning'); return false; }
    const doiText = input.doi.trim().replace(/^doi:\s*/i, '');
    let doi = doiText || undefined;
    if (doi?.startsWith('http')) { try { doi = new URL(doi).pathname.replace(/^\/+/, ''); } catch { inform('DOI URL 无效。', 'warning'); return false; } }
    if (doi && !/^10\.\d{4,9}\/.+$/i.test(doi)) { inform('DOI 格式无效。', 'warning'); return false; }
    const year = input.year.trim() ? Number(input.year) : undefined;
    if (year && (!Number.isInteger(year) || year < 1500 || year > YEARS + 1)) { inform('年份无效。', 'warning'); return false; }
    const paper: Paper = { id: createId('paper'), title: title.slice(0, 1000), authors: input.authors.split(/[;,，；]/).map((item) => item.trim()).filter(Boolean).slice(0, 100), year, doi, venue: input.venue.trim().slice(0, 500) || undefined, source: '手动录入', metadataStatus: 'needs-review', verificationNote: '手动录入；真实性待核对。', fullTextStatus: 'metadata-only', readingStatus: 'to-read', addedAt: new Date().toISOString(), notes: '' };
    if (!addPaper(paper)) return false;
    if (paper.doi) void verifyPaper(paper);
    navigate('library');
    return true;
  };

  const savePaperMeta = (paperId: string, changes: Partial<Paper>) => updateProject((current) => ({ ...current, papers: current.papers.map((paper) => paper.id === paperId ? { ...paper, ...changes, metadataStatus: 'needs-review', metadataCheck: undefined, verificationNote: '书目信息已修改，请重新核对 DOI、题名、作者和年份。' } : paper) }));
  const addDirection = () => updateProject((current) => ({ ...current, directions: [...(current.directions ?? []), { id: createId('direction'), title: '', summary: '', question: '', methods: '', trend: '待判断', paperIds: [] }] }));
  const updateDirection = (id: string, update: Partial<Direction>) => updateProject((current) => ({ ...current, directions: (current.directions ?? []).map((item) => item.id === id ? { ...item, ...update } : item) }));
  const addGap = () => updateProject((current) => ({ ...current, gaps: [...current.gaps, { id: createId('gap'), statement: '', importance: '', feasibility: '', risks: '', counterEvidence: '', nextStep: '', evidenceIds: [], paperIds: [], generatedSource: '人工修订', status: 'draft' }] }));
  const addOutline = () => updateProject((current) => ({ ...current, outline: [...current.outline, { id: createId('outline'), section: '新章节', purpose: '', coreQuestion: '', claim: '', todo: '', evidenceIds: [], generatedSource: '人工修订', status: 'planned' }] }));
  const updateOutline = (id: string, update: Partial<OutlineNode>) => updateProject((current) => ({ ...current, outline: current.outline.map((node) => {
    if (node.id !== id) return node;
    const next = { ...node, ...update };
    if (isResultSection(next.section)) { next.claim = PLAN_CLAIM; if (next.status === 'confirmed') next.status = 'needs-evidence'; }
    return next;
  }) }));
  const moveOutline = (id: string, delta: -1 | 1) => updateProject((current) => { const index = current.outline.findIndex((item) => item.id === id), target = index + delta; if (index < 0 || target < 0 || target >= current.outline.length) return current; const outline = [...current.outline]; [outline[index], outline[target]] = [outline[target], outline[index]]; return { ...current, outline }; });
  const runCompliance = (current = project) => {
    const found = analyzeDraft(current.draftText, current); setIssues(found); setCheckedDraft(true); return found;
  };
  const exportBackup = () => exportText(`${safeName(project.name)}-researchtrace-backup.json`, JSON.stringify({ format: 'researchtrace-project-v1', exportedAt: new Date().toISOString(), project }, null, 2), 'application/json;charset=utf-8');
  const importBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) { inform('JSON 备份超过 15 MB。', 'error'); return; }
    const operation = beginOperation('backup'); if (!operation) return;
    try {
      const text = await file.text();
      if (!activeOperation(operation)) return;
      const next = restoreProjectBackup(JSON.parse(text));
      const snapshot = { ...stateRef.current, projects: [...stateRef.current.projects, next], activeProjectId: next.id };
      stateRef.current = snapshot; setState(snapshot); navigate('workbench');
      await queueSave(snapshot);
      inform(`备份已导入为独立课题「${next.name}」；原 PDF 不在 JSON 内，${next.evidences.length} 条摘录需重新导入原件后核验。`, 'warning');
    } catch (error) { inform(error instanceof Error ? error.message : '备份读取失败。', 'error'); }
    finally { finishOperation(operation); }
  };

  const readerProject = reader ? state.projects.find(item => item.id === reader.projectId) : undefined;
  const readerPaper = readerProject?.papers.find(item => item.id === reader?.paperId);
  const openHomePaper = (paper: Paper) => openPaperPreview(paper);
  const renderPage = () => {
    if (page === 'workbench') return <HomePage project={project} task={task} setTask={setTask} messages={messagesByProject[project.id] ?? []} busy={operationBusy} canImport={!operationBusy} llmReady={llm.ready} onStart={startTask} onStop={stopTask} onNavigate={navigate} onImport={() => fileInput.current?.click()} onOpenPaper={openHomePaper} onOpenEvidence={() => setEvidenceOpen(true)} />;
    if (page === 'discover') return <DiscoverPage project={project} query={query} setQuery={setQuery} results={results} count={resultCount} error={searchError} busy={searchBusy} blocked={operationBusy} criteria={criteria} onCriteria={updateCriteria} data={searchData} progress={searchProgress} searchedQuery={lastSearchQuery} onSort={changeSort} onLoadMore={() => searchData && void search(undefined, lastSearchQuery, undefined, searchData.session)} onImportRankings={() => rankingInput.current?.click()} onTemplate={rankingTemplate} showFilters={queryFilters} setShowFilters={setQueryFilters} onSearch={search} onAdd={addPaper} onNavigate={navigate} onManual={addManualPaper} onAddDirection={addDirection} onUpdateDirection={updateDirection} onPreview={openPaperPreview} onImportIndexes={() => indexInput.current?.click()} onIndexTemplate={indexTemplate} />;
    if (page === 'library') return <LibraryPage onRemove={removeLibraryPaper} project={project} query={libraryFilter} setQuery={setLibraryFilter} busyPdf={busyPdf || operationBusy} blocked={operationBusy} onImport={() => fileInput.current?.click()} onVerify={verifyPaper} onReview={runReview} llm={llm} reviewBusyId={busyReviewId} notesOpen={notesOpen} setNotesOpen={setNotesOpen} metadataOpen={metadataOpen} setMetadataOpen={setMetadataOpen} onSaveMetadata={savePaperMeta} updateProject={updateProject} selected={workflowSelection} onToggle={toggleWorkflowSelection} workflow={project.workflow} workflowBusy={workflowBusy || operationBusy} onWorkflow={() => void startWorkflow()} onResume={() => void startWorkflow(project.workflow?.paperIds)} onPause={() => void pauseWorkflow()} onOpenPdf={openReader} onPreview={openPaperPreview} pdfQueue={pdfQueue} onRetryPdf={paperId => retryOpenAccessPdf(project.id, paperId)} onFetchAllPdf={() => enqueueOpenAccessBatch(project.id, project.papers.map(paper => paper.id))} onAnalyze={addToReport} />;
    if (page === 'analysis' || page === 'gaps') return <LiteratureAnalysisPage project={project} selectedIds={reportSelection(project)} onSelectionChange={changeReportSelection}
      report={project.analysisReport} busy={operationBusy || reportBusy} llmReady={llm.ready} activity={reportActivities[project.id]}
      onGenerate={local => void generateLiteratureReport(local)} onStop={stopTask} onOpenPdf={openReader}
      onExportWord={() => void downloadAnalysisReport('word')} onExportJson={() => void downloadAnalysisReport('json')}
      legacyOpen={legacyAnalysisOpen} legacyContent={<div className="legacy-analysis-records"><div className="page-action-group" role="group" aria-label="历史分析记录">
        <button className="button button-outline button-small" type="button" onClick={() => setLegacyAnalysisTab('comparison')}>原对比记录</button>
        <button className="button button-outline button-small" type="button" onClick={() => setLegacyAnalysisTab('gaps')}>原候选问题记录</button>
      </div>{legacyAnalysisTab === 'comparison' ? <AnalysisPage project={project} selectedPaperIds={analysisSelection(project)} onSelectionChange={changeAnalysisSelection} onGenerate={local => void runAnalysisPage('comparison', local)} onSynthesize={local => void runAnalysisPage('synthesis', local)} busy={compareBusy || operationBusy} llmReady={llm.ready} activity={analysisActivities[project.id]} onNavigate={navigate} onOpenPdf={openReader} updateProject={updateProject} onExport={() => exportComparisonCsv(project, analysisSelection(project))} onStop={stopTask} storageError={storageError} /> : <GapPage project={project} selectedPaperIds={analysisSelection(project)} onSelectionChange={changeAnalysisSelection} busy={operationBusy || generationBusy === 'gaps'} llmReady={llm.ready} activity={analysisActivities[project.id]} onGenerate={local => void runAnalysisPage('gaps', local)} onAdd={addGap} onNavigate={navigate} onOpenPdf={openReader} updateProject={updateProject} onExport={() => exportGapsMarkdown(project)} onStop={stopTask} storageError={storageError} />}</div>} />;
    if (page === 'outline') return <OutlinePage project={project} busy={operationBusy || generationBusy === 'outline'} llmReady={llm.ready} onGenerate={(local) => void runOutlineAction(Boolean(local))} onRestore={() => void restoreOutlineDraft()} onOpenPage={openReader} onAdd={addOutline} onUpdate={updateOutline} onMove={moveOutline} />;
    if (page === 'compliance') return <CompliancePage project={project} issues={issues} checked={checkedDraft} onRun={() => runCompliance()} updateDraft={(text) => { updateProject((current) => ({ ...current, draftText: text })); setCheckedDraft(false); }} />;
    if (page === 'settings') return <SettingsPage theme={theme} onThemeChange={changeTheme} llm={llm} credentialsLocked={operationBusy} />;
    return <OutputsPage project={project} onCsv={() => exportPaperCsv(project)} onBib={() => exportBibtex(project.papers, project.name)} onOutline={() => exportOutlineMarkdown(project)} onBackup={exportBackup} onImport={() => backupInput.current?.click()} llmReady={llm.ready} />;
  };

  if (!hydrated) return <main className="hydration-screen" data-theme={theme}><span className="brand-symbol">研</span><strong>研迹</strong><p>读取此设备上的课题与文献…</p></main>;
  if (!project) return <main className="fatal-state">当前没有可用课题。</main>;
  return <div className="app-shell" data-theme={theme}>{menuOpen && <button className="mobile-scrim" aria-label="关闭导航" onClick={() => setMenuOpen(false)} />}<aside className={`sidebar ${menuOpen ? 'sidebar-open' : ''}`}>
    <div className="brand-lockup"><div className="brand-identity"><img className="brand-logo" src={`${import.meta.env.BASE_URL}researchtrace-mark.png`} alt="" width={34} height={30}/><span className="brand-wordmark"><strong>研迹</strong><span>ResearchTrace</span></span></div><button className="sidebar-close icon-button" aria-label="收起侧栏" onClick={() => setMenuOpen(false)}><PanelLeftClose size={16}/></button></div>
    <div className="workspace-select-wrap"><ProjectActions key={project.id} project={project} last={state.projects.length === 1} disabled={operationBusy || busyPdf || failedHydration.current} onCommit={manageProject}/><div className="workspace-select-card"><span className="workspace-icon"><Folder size={16}/></span><select aria-label="选择科研课题" value={project.id} onChange={(event) => { const snapshot = { ...stateRef.current, activeProjectId: event.target.value }; stateRef.current = snapshot; setState(snapshot); navigate('workbench'); }} disabled={operationBusy}>{state.projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><ChevronDown className="select-chevron" size={13}/></div></div>
    {['研究空间','研究分析','写作与汇报'].map((group) => <nav className="nav-group" key={group} aria-label={group}><div className="nav-group-title">{group}</div>{NAV_ITEMS.filter((item) => item.group === group).map((item) => { const Icon=ICONS[item.id]; return <button className={`nav-item ${page===item.id?'active':''}`} key={item.id} onClick={() => navigate(item.id)}><Icon size={16}/><span>{item.label}</span>{item.id==='library'&&project.papers.length>0&&<em>{project.papers.length}</em>}{item.id==='gaps'&&project.gaps.length>0&&<em>{project.gaps.length}</em>}</button>; })}</nav>)}
    <div className="sidebar-bottom"><nav aria-label="应用"><button className={`nav-item ${page === 'settings' ? 'active' : ''}`} aria-current={page === 'settings' ? 'page' : undefined} onClick={() => navigate('settings')}><Settings size={16}/><span>设置</span></button></nav><button className="sidebar-help" onClick={() => inform(llm.ready?'LLM 启用时，本地 PDF 提取文本与研究方向会发送给模型服务；模型输出会按后端返回模式标记。':'本地规则模式：论文 PDF、摘要和草稿保存在浏览器；OpenAlex 检索只发送关键词。','warning')}><CircleHelp size={14}/>数据与隐私说明</button></div>
  </aside><main className="main-shell" data-theme={theme}><header className="topbar"><div className="topbar-left"><button className="mobile-menu icon-button" aria-label="打开导航" onClick={() => setMenuOpen(true)}><Menu size={18}/></button><span className="breadcrumb-root">{page === 'settings' ? '应用' : '研究空间'}</span><ChevronRight size={13}/><span className="breadcrumb-current">{NAV_ITEMS.find((item)=>item.id===page)?.label}</span></div><div className="topbar-actions">{operationBusy && <button className="button button-outline button-small" onClick={stopTask} aria-label="停止当前任务">停止任务</button>}<button className={`ai-mode-pill ${llm.ready?'ai-mode-live':'ai-mode-local'}`} title={llm.error??(llm.ready?`后端模式：LLM · ${llm.model??''}`:'AI 按钮禁用；使用本地规则模式。')} onClick={()=>navigate('settings')}><span/>{llm.ready?(llm.hualong?'华龙 AI':hosted?'按需授权':'TokenDance 已授权'):'本地规则模式'}</button><button className="evidence-top-button" onClick={()=>setEvidenceOpen(true)}><BookMarked size={15}/><span>证据</span><b>{project.evidences.length}</b></button><button className="avatar-button" title="账户与设置" aria-label="打开账户与设置" onClick={() => navigate('settings')}>R</button></div></header>
   {storageError&&<div className="storage-warning"><AlertCircle size={14}/>{storageError}</div>}<div className="page-scroll" key={project.id}><div className="page-content">{renderPage()}</div><footer className="app-footer"><span>RESEARCHTRACE</span><span>结论可追溯 · 来源按执行返回值标记</span></footer></div></main>
   {evidenceOpen&&<EvidencePanel project={project} onClose={()=>setEvidenceOpen(false)} onOpenPdf={openReader}/>} {reader&&readerProject&&readerPaper&&reader.projectId===project.id&&<PDFReaderDialog key={`${reader.projectId}:${reader.paperId}`} paper={readerPaper} projectFocus={readerProject.focus} initialPage={reader.page} onClose={()=>setReader(undefined)} onAddNote={(pageNumber,snippet) => addNote(reader.projectId,reader.paperId,pageNumber,snippet)} onUpdatePaper={changes=>updateReaderPaper(reader.projectId,reader.paperId,readerPaper.fileHash,changes)} onSearchLiterature={searchFromReader}/>}
   {previewPaper && <PaperPreviewDialog paper={searchPdfStatus(previewPaper, project.papers.filter(item => item.id === previewPaper.id)).preview} onClose={() => setPreviewPaper(undefined)} onReadLocal={openReader}/>}
   <CreditRecovery/>
   {offer && <dialog className="hualong-consent" aria-labelledby="hl-title" ref={node => { if (node && !node.open) node.showModal(); }} onCancel={() => { offer.decide(false); setOffer(undefined); }}>
     <h2 id="hl-title">改用华龙 AI？</h2>
     <p>TokenDance 操作已取消。继续后，当前及本页后续 AI 任务所需的论文文本和问题将通过魔搭发送给华龙，由研迹承担调用费用。</p>
     <p>刷新页面或在设置中切回 TokenDance 即可结束。选择取消不会把材料发送给华龙。</p>
     <div><button className="button button-outline" onClick={() => { offer.decide(false); setOffer(undefined); }}>取消</button>
     <button className="button button-primary" onClick={() => { offer.decide(true); setOffer(undefined); }}>使用华龙继续</button></div>
   </dialog>}
   {recovery && <div className="toast toast-warning" role="alert"><span>{recovery}</span><button className="button button-small" onClick={() => { setRecovery(''); navigate('settings'); }}>账户设置</button><button aria-label="关闭提示" onClick={() => setRecovery('')}>×</button></div>}
   {!recovery&&notice&&<div className={`toast toast-${notice.tone}`} role="status"><span className="toast-icon">{notice.tone==='error'?<AlertCircle size={16}/>:notice.tone==='warning'?<Info size={16}/>:<CheckCircle2 size={16}/>}</span>{notice.text}<button aria-label="关闭提示" onClick={()=>setNotice(undefined)}><X size={14}/></button></div>}
   <input ref={indexInput} className="visually-hidden" type="file" accept=".csv,.json,text/csv,application/json" onChange={event => void importIndexes(event)}/>
   <input ref={rankingInput} className="visually-hidden" type="file" accept=".csv,.json,text/csv,application/json" onChange={event => void importRankings(event)}/>
   <input ref={fileInput} className="visually-hidden" type="file" accept="application/pdf,.pdf" multiple onChange={(event)=>void importPdf(event)}/><input ref={backupInput} className="visually-hidden" type="file" accept="application/json,.json" onChange={(event)=>void importBackup(event)}/>
  </div>;
}

interface DiscoverProps {
  project: Project; query: string; setQuery: (value: string) => void; results: Paper[]; count: number;
  error: string; busy: boolean; blocked: boolean; criteria: SearchCriteria; onCriteria: (criteria: SearchCriteria) => void;
  data?: AcademicSearchResult; progress: string; searchedQuery: string; onSort: (sort: SearchSort) => void;
  onLoadMore: () => void; onImportRankings: () => void; onTemplate: () => void;
  showFilters: boolean; setShowFilters: (value: boolean) => void; onSearch: (event?: FormEvent, query?: string) => void;
  onAdd: (paper: Paper) => boolean; onNavigate: (page: NavId) => void;
  onManual: (input: ManualInput) => boolean; onAddDirection: () => void; onUpdateDirection: (id: string, update: Partial<Direction>) => void;
  onPreview: (paper: Paper) => void; onImportIndexes: () => void; onIndexTemplate: () => void;
}
function DiscoverPage({ project, query, setQuery, results, count, error, busy, blocked, criteria, onCriteria, data, progress, searchedQuery,
  onSort, onLoadMore, onImportRankings, onTemplate, showFilters, setShowFilters, onSearch, onAdd, onNavigate, onManual, onAddDirection, onUpdateDirection, onPreview, onImportIndexes, onIndexTemplate }: DiscoverProps) {
 const [manual, setManual] = useState(false);
 const [form, setForm] = useState<ManualInput>({ title: '', doi: '', authors: '', year: '', venue: '' });
 const applied = data?.session.criteria ?? criteria;
 const dirty = !!data && JSON.stringify(criteria) !== JSON.stringify(data.session.criteria);
 const pending = data?.pending ?? [];
 const filtersCount = countActiveFilters(criteria);
 const submit = (event?: FormEvent) => onSearch(event);
 const renderCard = (paper: Paper, index: number) => {
   const { added, preview, status } = searchPdfStatus(paper, project.papers);
   return <SearchCard key={paper.id} paper={paper} index={index} added={added} blocked={blocked} pdfStatus={status}
     allowUnverified={!applied.strictReview} rankingYear={applied.rankingYear} indexYear={applied.indexYear} onAdd={() => onAdd(paper)} onPreview={() => onPreview(preview)}/>;
 };
 return <><PageHeading eyebrow="STAGE 01 · RESEARCH SCOUTING" title="文献搜索" description="从研究问题出发，检索真实论文并整理可核查的细分方向。" action={<div className="discover-actions"><span className="source-note"><span className="source-live-dot"/>OpenAlex 元数据</span><button className="button button-outline button-small" onClick={()=>setManual(true)}><Plus size={13}/>手动录入文献</button></div>}/>
 {manual&&<div className="dialog-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setManual(false)}}><section className="manual-paper-dialog" role="dialog" aria-modal="true"><header><div><span className="eyebrow muted">BIBLIOGRAPHIC RECORD</span><h2>手动录入文献</h2><p>书目信息会标为待核验；不会生成不存在的引用。</p></div><button className="icon-button" aria-label="关闭" onClick={()=>setManual(false)}><X size={15}/></button></header><form onSubmit={event=>{event.preventDefault();if(onManual(form)){setForm({title:'',doi:'',authors:'',year:'',venue:''});setManual(false)}}}><label>论文标题<input required value={form.title} onChange={e=>setForm({...form,title:e.target.value})}/></label><div className="manual-paper-grid"><label>DOI<input value={form.doi} onChange={e=>setForm({...form,doi:e.target.value})}/></label><label>年份<input value={form.year} onChange={e=>setForm({...form,year:e.target.value.replace(/\D/g,'').slice(0,4)})}/></label></div><label>作者（分号分隔）<input value={form.authors} onChange={e=>setForm({...form,authors:e.target.value})}/></label><label>期刊或会议<input value={form.venue} onChange={e=>setForm({...form,venue:e.target.value})}/></label><div className="manual-paper-footer"><span>保存在当前课题</span><button className="button button-primary" type="submit"><Check size={13}/>保存书目</button></div></form></section></div>}
 <div className="research-search-card">
   <form className="research-search-form" onSubmit={submit}>
     <Search size={18}/><input aria-label="研究方向或检索关键词" value={query} onChange={event => setQuery(event.target.value)} placeholder="输入研究主题、中文关键词或 DOI"/>
     {query && <button type="button" className="query-clear" aria-label="清除检索词" onClick={() => setQuery('')}><X size={14}/></button>}
     <button className="button button-primary search-submit" disabled={blocked}><Search size={14}/>{busy ? '检索审核中…' : '检索文献'}</button>
   </form>
   <div className="search-card-footer">
     <span className="search-hints">{criteria.bilingual ? '中英双语检索' : '原词检索'} · {criteria.strictReview ? '严格书目审核' : '包含待核验候选'}</span>
     <button className={`filter-toggle filter-toggle-prominent ${showFilters ? 'active' : ''}`} aria-expanded={showFilters} aria-controls="discovery-filter-panel" onClick={() => setShowFilters(!showFilters)}>
       <SlidersHorizontal size={15}/>筛选范围{filtersCount > 0 && <b>{filtersCount}</b>}<ChevronDown size={13}/>
     </button>
   </div>
 </div>
 <div className={`discovery-layout ${showFilters ? 'discovery-with-filters' : ''}`}>
   {showFilters && <div id="discovery-filter-panel" className="discovery-filter-column"><SearchFilters criteria={criteria} onChange={onCriteria} catalog={project.journalRankings} indexCatalog={project.journalIndexes} disabled={blocked} onImport={onImportRankings} onTemplate={onTemplate} onImportIndexes={onImportIndexes} onIndexTemplate={onIndexTemplate} onApply={() => submit()}/></div>}
   <div className="discovery-results-column">
 <div className="research-summary-strip"><div><span className="summary-ornament">A</span><p><strong>{project.focus||'未设置研究方向'}</strong><small>当前课题</small></p></div><div className="summary-divider"/><div><strong>{project.papers.length}</strong><small>已加入</small></div><button className="summary-action" onClick={()=>onNavigate('library')}>资源库<ArrowUpRight size={12}/></button></div>
 <div className="direction-add-row"><div><span className="eyebrow muted">RESEARCH MAP</span><span>人工整理细分方向并关联代表论文。</span></div><button className="button button-outline button-small" onClick={onAddDirection}><Plus size={12}/>新增方向</button></div>{(project.directions??[]).map((d,i)=><DirectionEditor key={d.id} direction={d} index={i} papers={project.papers} onChange={v=>onUpdateDirection(d.id,v)}/>)}
 <div className="results-toolbar discovery-results-toolbar">
   <div><h2>{data ? '检索结果' : '发现文献'}</h2><span>{data ? `已加载 ${count} 篇去重候选 · 展示 ${results.length} 篇 · 待核验 ${pending.length} 篇` : '从真实学术数据库检索，逐条交叉审核'}</span></div>
   <label className="results-sort">排序<select aria-label="结果排序" value={criteria.sort} disabled={blocked} onChange={event => onSort(event.target.value as SearchSort)}>
     <option value="relevance">相关度</option><option value="newest">最新发表优先</option><option value="oldest">最早发表优先</option><option value="citations-desc">引用最多优先</option><option value="citations-asc">引用最少优先</option>
   </select></label>
 </div>
 {dirty && <div className="inline-message message-info">筛选条件已调整，点击「应用筛选」或「检索文献」更新结果。</div>}
 {data && <div className="discovery-query-info"><span>本次检索词</span>{data.session.queries.map(term => <span className="discovery-term" key={term}>{term}</span>)}<small>{data.session.expansionNote}</small></div>}
 {error && <div className="inline-message message-warning" role="alert"><Info size={14}/>{error}</div>}
 {data?.session.warnings.map(message => <div key={message} className="inline-message message-warning">{message}</div>)}
 {busy && <div className="loading-results" role="status"><LoaderCircle className="spin"/>{progress || '正在检索与审核…'}</div>}
 {!busy && !results.length && <div className="discover-empty"><div className="empty-compass"><Compass size={27}/></div><h3>{searchedQuery ? '当前批次没有符合条件的已核验记录' : '输入一个研究主题'}</h3><p>{searchedQuery ? '可继续加载，或展开待核验候选查看原因。没有通过审核的书目不会补造。' : '支持中文与英文检索，可勾选时间、类型和分区。'}</p></div>}
 <div className="search-results-list">{results.map(renderCard)}</div>
 {applied.strictReview && pending.length > 0 && <details className="discovery-pending"><summary>待核验或存在冲突的候选 <b>{pending.length}</b></summary><p>这些记录未通过当前审核，默认不进入正式结果。请核对来源和具体原因。</p><div className="search-results-list">{pending.map(renderCard)}</div></details>}
 {data && <div className="discovery-load-more"><button className="button button-outline" disabled={blocked || !data.hasMore || dirty} onClick={onLoadMore}>{busy ? '加载审核中…' : data.hasMore ? '继续加载并审核' : '已加载完毕'}</button><small>已加载结果统一排序，上游查询同步使用所选排序。多路查询总量不直接相加。</small></div>}
 <div className="privacy-strip"><ShieldCheck size={13}/>核验通过代表书目与注册机构记录一致，研究内容仍需人工复核。收录索引仅使用已导入的来源数据。</div>
 </div></div></>;
}
function DirectionEditor({direction,index,papers,onChange}:{direction:Direction;index:number;papers:Paper[];onChange:(update:Partial<Direction>)=>void}){return <article className="direction-card"><span className="direction-card-mark">{String(index+1).padStart(2,'0')}</span><div className="direction-card-content"><div className="direction-card-title"><input aria-label="细分方向" value={direction.title} placeholder="细分方向名称" onChange={e=>onChange({title:e.target.value})}/><select value={direction.trend} onChange={e=>onChange({trend:e.target.value as Direction['trend']})}><option>待判断</option><option>相对成熟</option><option>存在争议</option><option>新兴方向</option></select></div><div className="direction-card-fields">{(['summary','question','methods'] as const).map(key=><label key={key}>{({summary:'一句话说明',question:'研究问题',methods:'常见方法'})[key]}<input value={direction[key]} onChange={e=>onChange({[key]:e.target.value})}/></label>)}</div><div className="direction-evidence-pick"><span>代表论文</span>{papers.map(p=><label key={p.id}><input type="checkbox" checked={direction.paperIds.includes(p.id)} onChange={e=>onChange({paperIds:e.target.checked?[...new Set([...direction.paperIds,p.id])]:direction.paperIds.filter(id=>id!==p.id)})}/><span>{p.title}</span></label>)}</div></div></article>}
function SearchCard({ paper, pdfStatus, index, added, blocked, allowUnverified, rankingYear, indexYear, onAdd, onPreview }: {
  paper: Paper; pdfStatus: SearchPdfStatus; index: number; added: boolean; blocked: boolean; allowUnverified: boolean; rankingYear?: number; indexYear?: number; onAdd: () => boolean; onPreview: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const verified = isVerifiedPaper(paper);
  const status = paper.metadataCheck?.status;
  const unsafe = paper.isRetracted || status === 'retracted' || status === 'conflict';
  const rankings = (paper.journalQuartiles ?? []).filter(entry => rankingYear === undefined || entry.year === rankingYear);
  const indexes = (paper.journalIndexes ?? []).filter(entry => indexYear === undefined || entry.year === indexYear);
  return <article className={`search-result-card ${verified ? 'search-result-verified' : 'search-result-unverified'}`}>
    <span className="result-index">{String(index + 1).padStart(2, '0')}</span>
    <div className="result-content">
      <div className="result-meta"><span className="result-source"><i/>OPENALEX</span>
        <span>{paper.publicationDate ?? paper.year ?? '日期未提供'}</span>
        <span>{paper.workType === 'review' ? '综述' : paper.workType === 'article' ? '研究论文' : '类型未确认'}</span>
        {paper.language && <span>{paper.language.toUpperCase()}</span>}
        {pdfStatus === 'none' ? <span className="search-pdf-badge pdf-none" title="未找到可直接预览的 PDF，仍可查看论文详情或前往来源网站。"><FileX2 size={13}/>未找到 PDF</span> :
          <button type="button" onClick={onPreview} className={`search-pdf-badge pdf-${pdfStatus}`}
            title={pdfStatus === 'local' ? '本课题已保存 PDF，可本地阅读；不代表论文内容经过核验' : pdfStatus === 'failed' ? '上次获取失败，可查看其他来源' : '来源提供 PDF 链接，点击预览。实际可读性取决于来源网站。'}>
            {pdfStatus === 'local' ? <><FileCheck size={13}/>本地 PDF · 可读</> : <><FileDown size={13}/>{pdfStatus === 'failed' ? 'PDF 获取失败' : '有 PDF 链接'}</>}
          </button>}
      </div>
      <h3><button className="paper-title-preview" onClick={onPreview}>{paper.title}</button></h3>
      <p className="result-source-detail">期刊 / 会议 {paper.venue || '未提供'} · 数据来源 {paper.source}</p>
      <p className="result-authors">{paper.authors.slice(0, 5).join(' · ') || '作者信息未提供'}</p>
      <div className="result-facts">
        {paper.doi && <span className="doi-fact">DOI {paper.doi}</span>}
        {paper.citationCount !== undefined && <span>引用 {paper.citationCount.toLocaleString()} · {dateLabel(paper.citationCountDate)}记录</span>}
        {paper.openAccessUrl && <a href={paper.openAccessUrl} target="_blank" rel="noreferrer"><ExternalLink size={12}/>开放链接</a>}
      </div>
      <div className="result-ranking-tags">
        {indexes.length ? indexes.map(entry => <span key={`${entry.index}-${entry.year}`} title={`来源 ${entry.source} · 版本 ${entry.version}`}>
          {entry.index} · {entry.year}
        </span>) : <span className="ranking-unknown">收录未核验</span>}
        {rankings.map(entry => <span key={`${entry.system}-${entry.year}-${entry.category}`} title={`来源 ${entry.source} · 版本 ${entry.version} · ${entry.category}`}>
          {entry.system === 'cas' ? `中科院 ${entry.quartile}区` : `JCR Q${entry.quartile}`} · {entry.year}
        </span>)}
      </div>
      <div className={`result-verification ${verified ? 'result-verification-passed' : ''}`}>
        <ShieldCheck size={13}/><span>{verified ? '书目已核验' : unsafe ? '存在冲突或撤稿风险' : '待核验'}{paper.metadataCheck?.provider ? ` · ${paper.metadataCheck.provider}` : ''}</span>
        {paper.metadataCheck?.recordUrl && <a href={paper.metadataCheck.recordUrl} target="_blank" rel="noreferrer">核验记录<ExternalLink size={10}/></a>}
      </div>
      {paper.verificationNote && <p className="result-verification-note">{paper.verificationNote}</p>}
      {paper.hasCorrection && <p className="result-verification-note">存在更正或更新，请查看原始记录。</p>}
      {paper.abstract && <button className="abstract-toggle" onClick={() => setExpanded(!expanded)}>{expanded ? '收起摘要' : '查看摘要'}<ChevronDown size={12}/></button>}
      {expanded && <p className="result-abstract">{paper.abstract}</p>}
    </div>
    <div className="result-actions">
      <button className="button button-outline" onClick={onPreview}>预览</button>
      <button className={`button ${added ? 'button-added' : 'button-outline'}`} disabled={added || blocked || !!unsafe || !verified && !allowUnverified} onClick={onAdd}>
        {added ? '已加入' : unsafe ? '不可加入' : verified ? '加入课题' : allowUnverified ? '待核验入库' : '待核验'}
      </button>
      {paper.sourceUrl && <a className="result-source-link" href={paper.sourceUrl} target="_blank" rel="noreferrer">查看来源<ArrowUpRight size={12}/></a>}
    </div>
  </article>;
}

interface LibraryProps { onRemove:(id:string)=>Promise<void>;project:Project;query:string;setQuery:(value:string)=>void;busyPdf:boolean;blocked:boolean;onImport:()=>void;onVerify:(paper:Paper)=>void;onReview:(paperId:string,local?:boolean)=>Promise<ReadingReview|undefined>;llm:LLMHealth;reviewBusyId?:string;notesOpen?:string;setNotesOpen:(id?:string)=>void;metadataOpen?:string;setMetadataOpen:(id?:string)=>void;onSaveMetadata:(paperId:string,changes:Partial<Paper>)=>void;updateProject:(update:(project:Project)=>Project)=>void;selected:string[];onToggle:(paperId:string)=>void;workflow?:WorkflowState;workflowBusy:boolean;onWorkflow:()=>void;onResume:()=>void;onPause:()=>void;onOpenPdf:(paper:Paper,page?:number)=>void;onPreview:(paper:Paper)=>void;pdfQueue?:PdfQueueState;onRetryPdf:(paperId:string)=>void;onFetchAllPdf:()=>void;onAnalyze:(paperId:string)=>void}
function LibraryPage({onRemove,project,query,setQuery,busyPdf,blocked,onImport,onVerify,onReview,llm,reviewBusyId,notesOpen,setNotesOpen,metadataOpen,setMetadataOpen,onSaveMetadata,updateProject,selected,onToggle,workflow,workflowBusy,onWorkflow,onResume,onPause,onOpenPdf,onPreview,pdfQueue,onRetryPdf,onFetchAllPdf,onAnalyze}:LibraryProps){const[expandedEvidence,setExpandedEvidence]=useState<string[]>([]);const filtered=project.papers.filter(p=>`${p.title} ${p.authors.join(' ')} ${p.doi??''}`.toLowerCase().includes(query.toLowerCase()));const full=project.papers.filter(p=>p.fullTextStatus==='fulltext').length;const progress=workflow?progressPercent(workflow):0;const queueView=pdfQueue?.projectId===project.id?pdfQueue:undefined;return <><PageHeading eyebrow="YOUR RESEARCH LIBRARY" title="文献资源库" description="课题资料保存在浏览器 IndexedDB；LLM 启用时所选原文文本会发送到配置的模型服务。" action={<div className="library-header-actions"><button className="button button-outline button-small" disabled={blocked||!project.papers.some(p=>p.fullTextStatus==='fulltext'&&!selected.includes(p.id))} onClick={()=>project.papers.filter(p=>p.fullTextStatus==='fulltext'&&!selected.includes(p.id)).forEach(p=>onToggle(p.id))}>选择全部全文</button>        <button className="button button-primary" disabled={busyPdf} onClick={onImport}><Upload size={13}/>导入 PDF</button><button className="button button-outline button-small" disabled={blocked||!project.papers.some(isEligibleOpenAccessPdf)} onClick={onFetchAllPdf}><Download size={12}/>获取 OA 全文</button></div>}/>
 <div className="library-stats"><div><span>文献</span><strong>{project.papers.length}</strong></div><i/><div><span>全文</span><strong>{full}</strong></div><i/><div><span>证据</span><strong>{project.evidences.length}</strong></div><div className="library-export-actions"><button className="button button-quiet button-small" onClick={()=>exportPaperCsv(project)}>CSV</button><button className="button button-quiet button-small" onClick={()=>exportBibtex(project.papers,project.name)} disabled={!project.papers.some(isVerifiedPaper)} title="只导出审核通过的书目">BibTeX</button></div></div>
 <section className="workflow-run-panel"><div className="workflow-run-copy"><span className="eyebrow muted">精读 → 对比 → 缺口 → 开题大纲</span><strong>{workflow?.status==='running'?`阶段执行中 · ${stageLabels[workflow.stage]}`:workflow?.status==='paused'||workflow?.status==='failed'?'上次阶段进度已保存':selected.length?`已选择 ${selected.length} 篇全文`:'勾选论文开始一键全流程'}</strong><span>{workflow?`${workflow.message} · 来源：${workflowSource(workflow)}`:llm.ready?'模型分析会将所选论文原文发送至配置的模型服务。':'本地规则模式；没有论文文本外发请求。'}</span></div>{workflow&&<div className="workflow-progress-track" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><span style={{width:`${Math.min(100,progress)}%`}}/></div>}<div className="workflow-run-actions">{workflow?.status==='running'?<button className="button button-outline button-small" onClick={onPause}><Pause size={12}/>暂停并保存</button>:workflow&&(workflow.status==='paused'||workflow.status==='failed')?<button className="button button-primary button-small" disabled={workflowBusy} onClick={onResume}><Play size={12}/>继续已保存阶段</button>:<button className="button button-primary button-small" disabled={workflowBusy||!selected.length} onClick={onWorkflow}><Play size={12}/>{workflowBusy?'执行中…':'一键全流程'}</button>}</div></section>
 <div className="library-toolbar"><div className="mini-search"><Search size={14}/><input aria-label="筛选资源库文献" value={query} onChange={e=>setQuery(e.target.value)} placeholder="筛选标题、作者或 DOI"/></div>{queueView&&<span role="status">{queueView.message||`获取全文 ${queueView.finished}/${queueView.total}`}</span>}<button className="button button-quiet button-small" disabled={blocked||!project.papers.some(isEligibleOpenAccessPdf)} onClick={onFetchAllPdf}>获取 OA 全文</button></div>
 {filtered.length?<div className="library-list">{filtered.map((paper,index)=><LibraryRow onRemove={()=>onRemove(paper.id)} key={paper.id} project={project} paper={paper} index={index} llm={llm} busy={reviewBusyId===paper.id} blocked={blocked} selected={selected.includes(paper.id)} onToggle={()=>onToggle(paper.id)} onReview={local=>void onReview(paper.id,local)} onVerify={()=>onVerify(paper)} onOpenPdf={page=>onOpenPdf(paper,page)} onPreview={()=>onPreview(paper)} onRetryPdf={onRetryPdf} onAnalyze={()=>onAnalyze(paper.id)} notesOpen={notesOpen===paper.id} toggleNotes={()=>setNotesOpen(notesOpen===paper.id?undefined:paper.id)} saveNote={value=>updateProject(current=>({...current,papers:current.papers.map(item=>item.id===paper.id?{...item,notes:value}:item)}))} metadataOpen={metadataOpen===paper.id} toggleMetadata={()=>setMetadataOpen(metadataOpen===paper.id?undefined:paper.id)} saveMetadata={changes=>{onSaveMetadata(paper.id,changes);setMetadataOpen(undefined)}} evidenceOpen={expandedEvidence.includes(paper.id)} toggleEvidence={()=>setExpandedEvidence(old=>old.includes(paper.id)?old.filter(id=>id!==paper.id):[...old,paper.id])}/>)}</div>:<Blank icon={Library} title={project.papers.length?'没有匹配论文':'导入第一篇论文'} description="选择多篇本地 PDF 可批量导入；扫描版 PDF 当前不做 OCR。" action={<button className="button button-outline" disabled={busyPdf} onClick={onImport}>导入本地 PDF</button>}/>}
 <div className="library-privacy"><LockKeyhole size={13}/><div><strong>数据边界</strong><span>AI 启用时，只把所选论文原文发送至配置的模型服务。</span></div></div></>}
function LibraryRow({onRemove,project,paper,index,llm,busy,blocked,selected,onToggle,onReview,onVerify,onOpenPdf,onPreview,notesOpen,toggleNotes,saveNote,metadataOpen,toggleMetadata,saveMetadata,evidenceOpen,toggleEvidence,onRetryPdf,onAnalyze}:{onRemove:()=>Promise<void>;project:Project;paper:Paper;index:number;llm:LLMHealth;busy:boolean;blocked:boolean;selected:boolean;onToggle:()=>void;onReview:(local?:boolean)=>void;onVerify:()=>void;onOpenPdf:(page?:number)=>void;onPreview:()=>void;notesOpen:boolean;toggleNotes:()=>void;saveNote:(value:string)=>void;metadataOpen:boolean;toggleMetadata:()=>void;saveMetadata:(value:Partial<Paper>)=>void;evidenceOpen:boolean;toggleEvidence:()=>void;onRetryPdf:(paperId:string)=>void;onAnalyze:()=>void}){const[pages,setPages]=useState<Array<{page:number;text:string}>>([]);useEffect(()=>{if(!evidenceOpen)return;let live=true;void readLocalPdfPages(paper.id).then(value=>{if(live)setPages(value)}).catch(()=>{if(live)setPages([])});return()=>{live=false}},[evidenceOpen,paper.id]);const review=paper.readingReview;return <article className="library-paper-card"><div className="library-paper-main"><label className="workflow-select-check"><input type="checkbox" disabled={blocked||paper.fullTextStatus!=='fulltext'} checked={selected&&paper.fullTextStatus==='fulltext'} onChange={onToggle}/></label><span className="paper-list-index">{String(index+1).padStart(2,'0')}</span><div className="library-paper-info"><div className="library-paper-title-row"><h3><button className="paper-title-preview" onClick={onPreview}>{paper.title}</button></h3><span className={`status-chip ${isVerifiedPaper(paper)?'status-green':'status-amber'}`}>{isVerifiedPaper(paper)?'书目已核验':'待核验'}</span></div><p className="library-paper-meta">{paper.authors.join(' · ')||'作者待补充'}{paper.year?` · ${paper.year}`:''}{paper.venue?` · ${paper.venue}`:''}{paper.openAccess===true?' · OpenAlex 标记 OA':''}</p><div className="library-paper-tags"><span className="fulltext-tag">{paper.fullTextStatus==='fulltext'?`${paper.pageCount??0} 页本地全文`:paper.fullTextStatus==='abstract-only'?'仅摘要':'仅元数据'}</span>{paper.fullTextFetchStatus==='queued'||paper.fullTextFetchStatus==='downloading'?<span className="oa-fetch-status">{paper.fullTextFetchStatus==='downloading'?'获取 OA 全文中…':'排队获取 OA 全文'}</span>:paper.fullTextFetchStatus==='failed'?<span className="oa-fetch-status oa-fetch-failed">OA 全文失败</span>:null}<span>{STATUS[paper.readingStatus]}</span><span>证据 {project.evidences.filter(e=>e.paperId===paper.id).length} 条</span>{paper.doi&&<span className="doi-tag">DOI {paper.doi}</span>}</div>{paper.fullTextFetchStatus==='failed'&&<><p className="verification-note oa-fetch-failure-detail">{paper.fullTextFetchError||'开放获取全文未能下载，请检查来源或手动导入 PDF。'}</p><div className="oa-recovery-actions"><button className="button button-outline button-small" type="button" onClick={onPreview}>查看来源</button><button className="button button-outline button-small oa-fetch-retry" type="button" disabled={blocked} onClick={()=>onRetryPdf(paper.id)}>重新查找全文</button></div></>}{paper.verificationNote&&<p className="verification-note">{paper.verificationNote}</p>}</div></div><div className="library-paper-actions"><button className="button button-outline button-small" type="button" disabled={blocked} onClick={onAnalyze}><Table2 size={12}/>加入分析</button><button className="icon-action" title="预览论文" aria-label="预览论文" onClick={onPreview}><BookOpen size={14}/></button><button className="icon-action" title="逐页 PDF 文本" onClick={toggleEvidence}><FileSearch size={14}/></button><button className="icon-action" title="编辑阅读笔记" onClick={toggleNotes}><NotebookPen size={14}/></button><button className="icon-action" title="编辑书目信息" onClick={toggleMetadata}><PencilLine size={14}/></button><button className="button button-ai button-small" title={llm.error??'来源模式根据代理的真实返回值确定'} disabled={!llm.ready||blocked||paper.fullTextStatus!=='fulltext'} onClick={()=>onReview(false)}>{busy?<LoaderCircle className="spin" size={12}/>:<BrainCircuit size={12}/>}AI 精读</button><button className="button button-local button-small" disabled={blocked||paper.fullTextStatus!=='fulltext'} onClick={()=>onReview(true)}><BookOpen size={12}/>本地规则</button><button className="button button-verify button-small" disabled={!paper.doi} onClick={onVerify}>核对 DOI</button><RemovePaper paper={paper} blocked={blocked} onRemove={onRemove}/></div>{notesOpen&&<label className="paper-notes-editor">个人笔记<textarea value={paper.notes} onChange={e=>saveNote(e.target.value)} rows={3}/></label>}{metadataOpen&&<MetadataForm paper={paper} onSave={saveMetadata}/ >}{review&&<ReviewPanel review={review} onOpenPage={onOpenPdf}/ >}{evidenceOpen&&<div className="paper-evidence-view">{pages.filter(x=>x.text).slice(0,12).map(item=><div className="page-evidence-row" key={item.page}><span>p.{item.page}</span><p>{item.text.slice(0,200)}</p><button onClick={()=>onOpenPdf(item.page)}>打开</button></div>)}</div>}</article>}
function MetadataForm({paper,onSave}:{paper:Paper;onSave:(value:Partial<Paper>)=>void}){const[title,setTitle]=useState(paper.title);const[authors,setAuthors]=useState(paper.authors.join('; '));const[year,setYear]=useState(paper.year?.toString()??'');const[venue,setVenue]=useState(paper.venue??'');const[doi,setDoi]=useState(paper.doi??'');return <form className="paper-metadata-editor" onSubmit={event=>{event.preventDefault();onSave({title,authors:authors.split(/[;,，；]/).map(x=>x.trim()).filter(Boolean),year:year?Number(year):undefined,venue:venue||undefined,doi:doi||undefined})}}><label>书目信息<input value={title} onChange={e=>setTitle(e.target.value)} required/></label><div className="paper-metadata-grid"><input aria-label="作者" value={authors} onChange={e=>setAuthors(e.target.value)} placeholder="作者甲；作者乙"/><input aria-label="发表年份" value={year} onChange={e=>setYear(e.target.value.replace(/\D/g,'').slice(0,4))} placeholder="年份"/></div><div className="paper-metadata-grid"><input aria-label="期刊或会议" value={venue} onChange={e=>setVenue(e.target.value)} placeholder="期刊 / 会议"/><input aria-label="DOI" value={doi} onChange={e=>setDoi(e.target.value)} placeholder="DOI"/></div><button className="button button-outline button-small">保存并重置核验</button></form>}
function ReviewPanel({review,onOpenPage}:{review:ReadingReview;onOpenPage:(page:number)=>void}){const fields=[['研究问题',review.research_question,'research_question'],['方法',review.method,'method'],['数据与实验',review.data,'data'],['主要结论',review.conclusion,'conclusion'],['创新',review.innovation,'innovation'],['局限',review.limitations,'limitations']] as const;return <section className="paper-review-panel"><header><strong>精读结果 · 来源：{currentSource(review.mode)}</strong><span>{review.truncated?'按 Token 上限截断':'全文已处理'} · {review.used_tokens} tokens</span></header><div className="review-dimension-grid">{fields.map(([label,value,dimension])=>{const refs=review.evidence.filter(item=>item.dimension===dimension);const pending=review.pendingEvidenceDimensions.includes(dimension);return <article key={dimension} className={pending?'review-needs-proof':''}><span>{label}</span><p>{value}</p><footer>{refs.length?refs.map(item=><button key={item.page} onClick={()=>onOpenPage(item.page)}>原文 p.{item.page}</button>):<small>{pending?'待补证':'未报告'}</small>}</footer></article>})}</div></section>}

function OutlinePage({project,busy,llmReady,onGenerate,onRestore,onOpenPage,onAdd,onUpdate,onMove}:{project:Project;busy:boolean;llmReady:boolean;onGenerate:(local:boolean)=>void;onRestore:()=>void;onOpenPage:(paper:Paper,page:number)=>void;onAdd:()=>void;onUpdate:(id:string,update:Partial<OutlineNode>)=>void;onMove:(id:string,delta:-1|1)=>void}){return <><PageHeading eyebrow="STAGE 04 · PAPER OUTLINE" title="开题大纲" description="大纲至少十节，所有结果/实验章节都明确保留未执行状态。" action={<div className="page-action-group"><button className="button button-ai button-small" disabled={!llmReady||busy} onClick={()=>onGenerate(false)}>LLM 生成</button><button className="button button-local button-small" disabled={busy} onClick={()=>onGenerate(true)}>本地规则</button><button className="button button-outline button-small" onClick={onAdd}>添加章节</button>{project.previousOutline?.length&&<button className="button button-quiet button-small" onClick={onRestore}>撤销上次生成</button>}</div>}/><div className="outline-top-note">实验数据未采集之前只建立分析计划；节点可以点回原文。</div><div className="outline-list">{project.outline.map((node,index)=>{const results=isResultSection(node.section);return <article className="outline-node" key={node.id}><div className="outline-node-order"><span>{index+1}</span><div><button aria-label="上移" disabled={!index} onClick={()=>onMove(node.id,-1)}><ArrowUp size={12}/></button><button aria-label="下移" disabled={index===project.outline.length-1} onClick={()=>onMove(node.id,1)}><ArrowDown size={12}/></button></div></div><div className="outline-node-content"><div className="outline-node-heading"><input value={node.section} onChange={e=>onUpdate(node.id,{section:e.target.value,generatedSource:'人工修订'})}/><span>来源：{node.generatedSource??'本地规则'}</span></div><div className="outline-node-fields"><label>章节目的<input value={node.purpose} onChange={e=>onUpdate(node.id,{purpose:e.target.value,generatedSource:'人工修订'})}/></label><label>核心问题<input value={node.coreQuestion??''} onChange={e=>onUpdate(node.id,{coreQuestion:e.target.value,generatedSource:'人工修订'})}/></label><label className="outline-claim-label">论点/计划主张<textarea readOnly={results} value={results?PLAN_CLAIM:node.claim} onChange={e=>onUpdate(node.id,{claim:e.target.value,generatedSource:'人工修订'})}/></label><label>下一步<input value={node.todo??''} onChange={e=>onUpdate(node.id,{todo:e.target.value,generatedSource:'人工修订'})}/></label></div><div className="outline-evidence-select">{node.evidenceIds.map(id=>{const evidence=project.evidences.find(e=>e.id===id),paper=project.papers.find(p=>p.id===evidence?.paperId);return paper&&evidence?.page?<button className="outline-evidence-link" key={id} onClick={()=>onOpenPage(paper,evidence.page!)}>{paper.title} p.{evidence.page}</button>:null})}</div><div className="outline-evidence-attach">{project.evidences.filter(e=>!node.evidenceIds.includes(e.id)).slice(0,15).map(e=>{const paper=project.papers.find(p=>p.id===e.paperId);return <label key={e.id}><input type="checkbox" onChange={event=>onUpdate(node.id,{evidenceIds:event.target.checked?[...node.evidenceIds,e.id]:node.evidenceIds,generatedSource:'人工修订'})}/>{paper?.title} p.{e.page}</label>})}</div></div></article>})}</div></>}

function CompliancePage({project,issues,checked,onRun,updateDraft}:{project:Project;issues:ComplianceIssue[];checked:boolean;onRun:()=>void;updateDraft:(value:string)=>void}) {
  return <><PageHeading eyebrow="STAGE 05 · ACADEMIC INTEGRITY" title="规范检查" description="核对引用、查看 AIGC 写作特征，并与当前课题材料做文本比对。" action={<button className="button button-primary" onClick={onRun}><ShieldCheck size={14}/>运行本地检查</button>}/>
    <DraftReview project={project} issues={issues} checked={checked} updateDraft={updateDraft}/></>;
}

function OutputsPage({project,onCsv,onBib,onOutline,onBackup,onImport,llmReady}:{project:Project;onCsv:()=>void;onBib:()=>void;onOutline:()=>void;onBackup:()=>void;onImport:()=>void;llmReady:boolean}){return <><PageHeading eyebrow="PROJECT OUTPUTS" title="成果与导出" description="将本地课题资料导出，并复核最近一次 AI 来源模式。"/><div className="output-summary"><h2>{project.name}</h2><p>{project.papers.length} 篇论文 · {project.evidences.length} 条原文证据</p>{project.workflow&&<span className={`generation-source-tag ${project.workflow.mode==='llm'?'source-llm':'source-local'}`}>本次来源：{currentSource(project.workflow.mode)}</span>}</div><div className="output-grid"><OutputCard icon={FileCheck2} label="JSON" title="导入项目备份" description="书目状态会重置待核验；PDF 文件需重新导入。" action="导入" onClick={onImport} disabled={false}/><OutputCard icon={FileSpreadsheet} label="CSV" title="文献清单" description="标题、作者、DOI 与来源状态。" action="导出 CSV" onClick={onCsv} disabled={!project.papers.length}/><OutputCard icon={FileCode2} label="BIBTEX" title="参考文献" description="导出核验后的书目信息。" action="导出 BibTeX" onClick={onBib} disabled={!project.papers.some(isVerifiedPaper)}/><OutputCard icon={NotebookPen} label="MARKDOWN" title="论文大纲" description="章节、论点、待办、模式来源和证据位置。" action="导出 Markdown" onClick={onOutline} disabled={!project.outline.length}/><OutputCard icon={Download} label="BACKUP" title="项目 JSON 备份" description="备份当前课题；数据库已落地阶段进度。" action="下载备份" onClick={onBackup} disabled={false}/></div><div className="export-note">{llmReady?'LLM 代理可用；来源标签仍按各结果的实际执行模式记录。':'LLM 未连接。可先使用本地规则完成各阶段。'} PPT / 图表生成尚未实现。</div></>}
function OutputCard({icon:Icon,label,title,description,action,onClick,disabled}:{icon:LucideIcon;label:string;title:string;description:string;action:string;onClick:()=>void;disabled:boolean}){return <article className="output-card"><div className="output-card-top"><span className="output-icon"><Icon size={16}/></span>{label}</div><h3>{title}</h3><p>{description}</p><button className="output-action" disabled={disabled} onClick={onClick}>{action}<ArrowRight size={14}/></button></article>}

function EvidencePanel({project,onClose,onOpenPdf}:{project:Project;onClose:()=>void;onOpenPdf:(paper:Paper,page?:number)=>void}){return <div className="drawer-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}><aside className="evidence-drawer"><header><h2>课题原文证据</h2><button className="icon-button" onClick={onClose}><X size={15}/></button></header>{project.evidences.length?project.evidences.map(item=>{const paper=project.papers.find(p=>p.id===item.paperId);return <article key={item.id}><span>{item.mode==='llm'?'来源：LLM':'来源：本地规则'} · {paper?.title} · p.{item.page}</span><blockquote>{item.excerpt}</blockquote>{paper&&item.page&&<button onClick={()=>onOpenPdf(paper,item.page)}>回到原文</button>}</article>}):<Blank icon={BookMarked} title="还没有保存证据" description="在 PDF 阅读器中选出逐页原文片段。"/>}</aside></div>}

function PageHeading({eyebrow,title,description,action}:{eyebrow:string;title:string;description:string;action?:ReactNode}){return <div className="page-heading"><div><span className="eyebrow muted">{eyebrow}</span><h1>{title}</h1><p>{description}</p></div>{action&&<div className="page-heading-action">{action}</div>}</div>}
function Blank({icon:Icon,title,description,action}:{icon:LucideIcon;title:string;description:string;action?:ReactNode}){return <div className="generic-empty"><span className="generic-empty-icon"><Icon size={22}/></span><h3>{title}</h3><p>{description}</p>{action}</div>}
