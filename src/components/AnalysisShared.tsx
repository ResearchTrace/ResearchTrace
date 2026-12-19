import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  FileText,
  LoaderCircle,
  Search,
  ShieldCheck,
  SquareStack,
  X,
} from 'lucide-react';
import type { ComparisonSource, Evidence, NavId, Paper, Project, StageMode } from '../types';
import { isLocatedEvidence } from '../lib/analysis-state';

export type AnalysisActivity = {
  kind: 'comparison' | 'gaps' | 'synthesis';
  status: 'running' | 'completed' | 'cancelled' | 'failed';
  message: string;
  mode?: StageMode;
};

export interface AnalysisPageBaseProps {
  project: Project;
  selectedPaperIds: string[];
  onSelectionChange: (ids: string[]) => void;
  onGenerate: (local: boolean) => void;
  busy: boolean;
  llmReady: boolean;
  activity?: AnalysisActivity;
  onNavigate: (page: NavId) => void;
  onOpenPdf: (paper: Paper, page?: number) => void;
  updateProject: (update: (current: Project) => Project) => void;
  onExport: () => void;
  onStop: () => void;
  storageError?: string;
}

export function modeLabel(mode?: StageMode): string {
  if (mode === 'llm') return 'LLM';
  if (mode === 'mixed') return 'LLM + 本地规则';
  if (mode === 'local') return '本地规则';
  return '来源待记录';
}

export function sourceLabel(source?: ComparisonSource | string): string {
  if (source === 'LLM') return 'LLM';
  if (source === '本地规则') return '本地规则';
  if (source === '人工修订') return '人工修订';
  return '来源待记录';
}

export function paperHasFullText(paper: Paper): boolean {
  return paper.fullTextStatus === 'fulltext';
}

export function paperText(paper: Paper): string {
  return `${paper.title} ${paper.authors.join(' ')} ${paper.doi ?? ''} ${paper.venue ?? ''}`;
}

export function shortPaperTitle(paper: Paper | undefined, max = 58): string {
  if (!paper) return '论文已移除';
  return paper.title.length > max ? `${paper.title.slice(0, max - 1)}…` : paper.title;
}

export function formatDate(value?: string): string {
  if (!value) return '日期未记录';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '日期未记录';
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
}

export function activityStatusLabel(status: AnalysisActivity['status']): string {
  if (status === 'running') return '执行中';
  if (status === 'completed') return '已完成';
  if (status === 'cancelled') return '已停止';
  return '执行失败';
}

export function AnalysisFeedback({ activity, storageError, onStop, busy = false }: {
  activity?: AnalysisActivity;
  storageError?: string;
  onStop: () => void;
  busy?: boolean;
}) {
  if (!activity && !storageError && !busy) return null;
  const kindLabel = activity?.kind === 'comparison' ? '文献对比' : activity?.kind === 'gaps' ? '缺口生成' : '跨论文综合';
  return (
    <div className="analysis-feedback-stack">
      {busy && activity?.status !== 'running' && <div className="analysis-activity analysis-activity-running" role="status" aria-live="polite"><span className="analysis-activity-icon"><LoaderCircle className="analysis-spin" size={16} aria-hidden="true" /></span><span className="analysis-activity-copy"><strong>任务执行中</strong><span>当前有任务正在运行，分析生成需等待它完成。</span></span><button className="analysis-text-button" type="button" onClick={onStop}>停止任务</button></div>}
      {activity && (
        <div className={`analysis-activity analysis-activity-${activity.status}`} role={activity.status === 'failed' ? 'alert' : 'status'} aria-live="polite">
          <span className="analysis-activity-icon" aria-hidden="true">
            {activity.status === 'running' ? <LoaderCircle className="analysis-spin" size={16} /> : activity.status === 'completed' ? <CheckCircle2 size={16} /> : activity.status === 'failed' ? <CircleAlert size={16} /> : <X size={16} />}
          </span>
          <span className="analysis-activity-copy">
            <strong>{kindLabel} · {activityStatusLabel(activity.status)}</strong>
            <span>{activity.message}</span>
          </span>
          <span className="analysis-activity-mode">{modeLabel(activity.mode)}</span>
          {activity.status === 'running' && <button className="analysis-text-button" type="button" onClick={onStop}>停止任务</button>}
        </div>
      )}
      {storageError && (
        <div className="analysis-storage-warning" role="alert">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{storageError}</span>
        </div>
      )}
    </div>
  );
}

export function SelectionPanel({ papers, selectedIds, onSelectionChange, busy, onNavigate }: {
  papers: Paper[];
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  busy: boolean;
  onNavigate: (page: NavId) => void;
}) {
  const [query, setQuery] = useState('');
  const fullTextPapers = papers.filter(paperHasFullText);
  const filteredPapers = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return papers;
    return papers.filter((paper) => paperText(paper).toLocaleLowerCase().includes(needle));
  }, [papers, query]);
  const selectedFullTextCount = selectedIds.filter((id) => fullTextPapers.some((paper) => paper.id === id)).length;
  const allFullTextSelected = fullTextPapers.length > 0 && fullTextPapers.every((paper) => selectedIds.includes(paper.id));
  const toggle = (paper: Paper) => {
    if (busy || !paperHasFullText(paper)) return;
    onSelectionChange(selectedIds.includes(paper.id) ? selectedIds.filter((id) => id !== paper.id) : [...new Set([...selectedIds, paper.id])]);
  };
  const selectAll = () => onSelectionChange(fullTextPapers.map((paper) => paper.id));

  return (
    <section className="analysis-selection-panel" aria-labelledby="analysis-selection-title">
      <div className="analysis-selection-heading">
        <div>
          <span className="analysis-kicker">WORKING SET</span>
          <h2 id="analysis-selection-title">本次分析范围</h2>
          <p>只把本地全文加入分析任务。仅书目论文仍可查看，并可回到资源库补全文。</p>
        </div>
        <div className="analysis-selection-count" aria-label={`已选择 ${selectedFullTextCount} 篇全文论文`}>
          <strong>{selectedFullTextCount}</strong>
          <span>/ {fullTextPapers.length} 篇全文</span>
        </div>
      </div>
      <div className="analysis-selection-tools">
        <div className="analysis-search-field">
          <Search size={15} aria-hidden="true" />
          <label className="analysis-visually-hidden" htmlFor="analysis-paper-search">搜索论文</label>
          <input id="analysis-paper-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索标题、作者或 DOI" />
          {query && <button type="button" className="analysis-clear-button" aria-label="清除论文搜索" title="清除搜索" onClick={() => setQuery('')}><X size={14} /></button>}
        </div>
        <div className="analysis-selection-actions">
          <button className="analysis-button analysis-button-quiet" type="button" disabled={busy || !fullTextPapers.length || allFullTextSelected} onClick={selectAll} title="选择所有有本地全文的论文"><Check size={14} aria-hidden="true" />全选全文</button>
          <button className="analysis-button analysis-button-quiet" type="button" disabled={busy || !selectedIds.length} onClick={() => onSelectionChange([])} title="清空当前分析选择"><X size={14} aria-hidden="true" />清空</button>
        </div>
      </div>
      {!papers.length ? (
        <div className="analysis-selection-empty"><FileText size={19} aria-hidden="true" /><span>当前课题还没有论文，先到资源库导入或检索论文。</span><button className="analysis-text-button" type="button" onClick={() => onNavigate('library')}>打开资源库<ChevronRight size={13} /></button></div>
      ) : (
        <div className="analysis-paper-selection-list" role="group" aria-label="论文选择列表" tabIndex={0}>
          {filteredPapers.length ? filteredPapers.map((paper) => {
            const hasFullText = paperHasFullText(paper);
            const checked = selectedIds.includes(paper.id);
            return (
              <div className={`analysis-paper-selection-row ${checked ? 'is-selected' : ''} ${!hasFullText ? 'is-bibliography-only' : ''}`} key={paper.id}>
                <label className="analysis-paper-selection-label">
                  <input type="checkbox" checked={checked} disabled={busy || !hasFullText} onChange={() => toggle(paper)} aria-label={`选择论文 ${paper.title}`} />
                  <span className="analysis-paper-selection-copy">
                    <strong title={paper.title}>{paper.title}</strong>
                    <small>{paper.authors.slice(0, 3).join(' · ') || '作者信息待补'}{paper.year ? ` · ${paper.year}` : ''}{paper.venue ? ` · ${paper.venue}` : ''}</small>
                  </span>
                </label>
                {hasFullText ? <span className="analysis-paper-availability"><ShieldCheck size={12} aria-hidden="true" />本地全文</span> : <button className="analysis-paper-complete" type="button" onClick={() => onNavigate('library')} title="到资源库补充本地 PDF">仅书目 · 补全文</button>}
              </div>
            );
          }) : <p className="analysis-selection-no-match">没有匹配的论文。</p>}
        </div>
      )}
      {papers.length > 0 && !fullTextPapers.length && <p className="analysis-selection-hint"><CircleAlert size={13} aria-hidden="true" />当前只有书目记录，分析生成和综合需要先补充至少一篇本地全文。</p>}
    </section>
  );
}

export function ScopeCoverage({ selectedCount, fullTextCount, locatedCount, totalCount, note, unit = '单元' }: {
  selectedCount: number;
  fullTextCount: number;
  locatedCount: number;
  totalCount: number;
  note?: string;
  unit?: string;
}) {
  const percentage = totalCount > 0 ? Math.round((locatedCount / totalCount) * 100) : 0;
  return (
    <section className="analysis-scope-card" aria-label="当前分析范围与原文定位覆盖">
      <div className="analysis-scope-item analysis-scope-range"><span className="analysis-scope-label">实际范围</span><strong>{selectedCount} 篇论文</strong><small>{fullTextCount} 篇有本地全文</small></div>
      <div className="analysis-scope-divider" aria-hidden="true" />
      <div className="analysis-scope-item analysis-scope-coverage"><span className="analysis-scope-label">原文定位覆盖</span><strong>{locatedCount} / {totalCount} {unit} <em>{percentage}%</em></strong><small>统计有页码且可回到全文的记录</small></div>
      {note && <p className="analysis-scope-note">{note}</p>}
      <p className="analysis-scope-footnote">这是定位覆盖率，不代表内容准确率。</p>
    </section>
  );
}

export function EvidenceReference({ evidence, paper, onOpenPdf, actions, compact = false }: {
  evidence: Evidence;
  paper?: Paper;
  onOpenPdf: (paper: Paper, page?: number) => void;
  actions?: ReactNode;
  compact?: boolean;
}) {
  const located = isLocatedEvidence(evidence, paper ? [paper] : []);
  const canOpen = Boolean(located && paper && evidence.page);
  return (
    <div className={`analysis-evidence-reference ${compact ? 'is-compact' : ''}`}>
      <div className="analysis-evidence-reference-head">
        <span className={`analysis-evidence-label ${located ? '' : 'is-unlocated'}`}>{located ? <ShieldCheck size={12} aria-hidden="true" /> : <CircleAlert size={12} aria-hidden="true" />}{located ? '原文已定位' : '定位待核查'}</span>
        {paper ? <button className="analysis-evidence-location" type="button" disabled={!canOpen} onClick={() => canOpen && onOpenPdf(paper, evidence.page)} title={canOpen ? `打开 ${paper.title} 第 ${evidence.page} 页` : '该证据暂不能定位到本地全文'}>{shortPaperTitle(paper, compact ? 38 : 54)}{evidence.page ? ` · p.${evidence.page}` : ' · 页码待补'}</button> : <span className="analysis-missing-reference">论文记录已移除</span>}
      </div>
      <blockquote title={evidence.excerpt}>{evidence.excerpt || '原文摘录为空。'}</blockquote>
      {actions && <div className="analysis-evidence-actions">{actions}</div>}
    </div>
  );
}

export function Provenance({ source, reviewStatus, stale, snapshotMissing = false }: {
  source?: ComparisonSource | string;
  reviewStatus?: 'pending' | 'reviewed';
  stale?: boolean;
  snapshotMissing?: boolean;
}) {
  return (
    <div className="analysis-provenance" aria-label="内容来源与复核状态">
      <span className={`analysis-source-badge analysis-source-${source === 'LLM' ? 'llm' : source === '本地规则' ? 'local' : source === '人工修订' ? 'manual' : 'unknown'}`}>{sourceLabel(source)}</span>
      {reviewStatus === 'reviewed' ? <span className="analysis-review-badge is-reviewed"><CheckCircle2 size={11} aria-hidden="true" />人工已复核</span> : <span className="analysis-review-badge"><CircleAlert size={11} aria-hidden="true" />待人工复核</span>}
      {stale && <span className="analysis-stale-badge">输入已变化 · 建议复核</span>}
      {snapshotMissing && <span className="analysis-untracked-badge">输入未记录</span>}
    </div>
  );
}

export function EmptyAnalysisState({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <div className="analysis-empty-state"><span className="analysis-empty-mark"><SquareStack size={22} aria-hidden="true" /></span><h3>{title}</h3><p>{description}</p>{action}</div>;
}

export function InlineNotice({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' | 'success' }) {
  return <div className={`analysis-inline-notice analysis-inline-notice-${tone}`} role={tone === 'warning' ? 'alert' : undefined}><CircleAlert size={14} aria-hidden="true" /><span>{children}</span></div>;
}

export function isValidLocatedEvidence(evidence: Evidence | undefined, papers: Paper[]): boolean {
  return isLocatedEvidence(evidence, papers);
}
