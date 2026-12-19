import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Download,
  ExternalLink,
  FileCheck2,
  FileText,
  Layers3,
  PencilLine,
  RefreshCw,
  SearchCheck,
  Table2,
  Unlink,
} from 'lucide-react';
import type { ComparisonCellSource, ComparisonFields, Evidence, Paper, Project } from '../types';
import {
  COMPARISON_DIMENSIONS,
  bindComparisonEvidence,
  comparisonEvidence,
  comparisonSource,
  editComparisonCell,
  isAnalysisSnapshotStale,
  isLocatedEvidence,
  reviewComparisonCell,
} from '../lib/analysis-state';
import {
  AnalysisFeedback,
  EmptyAnalysisState,
  EvidenceReference,
  formatDate,
  InlineNotice,
  modeLabel,
  paperHasFullText,
  Provenance,
  ScopeCoverage,
  SelectionPanel,
  shortPaperTitle,
  sourceLabel,
  type AnalysisPageBaseProps,
} from './AnalysisShared';
import './AnalysisPages.css';

type ComparisonKey = keyof ComparisonFields;
type DimensionFilter = 'all' | ComparisonKey;

export type AnalysisPageProps = AnalysisPageBaseProps & {
  onSynthesize: (local: boolean) => void;
};

const SYNTHESIS_KIND_LABELS: Record<'commonality' | 'difference' | 'conflict' | 'comparability' | 'check', string> = {
  commonality: '共同点',
  difference: '差异',
  conflict: '冲突',
  comparability: '可比性边界',
  check: '待核对',
};

function dimensionKey(value: string): ComparisonKey {
  return value as ComparisonKey;
}

function cellValue(project: Project, paperId: string, key: ComparisonKey): string {
  return project.comparisons[paperId]?.[key] ?? '';
}

function validEvidenceForPaper(project: Project, paperId: string): Evidence[] {
  return project.evidences.filter((evidence) => evidence.paperId === paperId && isLocatedEvidence(evidence, project.papers));
}

function cellNeedsEvidence(project: Project, paper: Paper, key: ComparisonKey): boolean {
  const source = comparisonSource(project, paper.id, key);
  const evidence = comparisonEvidence(project, paper.id, key);
  const currentSelection = project.analysisSelection ?? project.papers.filter(item => paperHasFullText(item)).map(item => item.id);
  return !cellValue(project, paper.id, key).trim() || !source || !evidence || source.reviewStatus !== 'reviewed'
    || isAnalysisSnapshotStale(source.inputSnapshot, project.papers, project.evidences, currentSelection);
}

function selectedFullTextIds(project: Project, ids: string[]): string[] {
  return project.papers.filter((paper) => ids.includes(paper.id) && paperHasFullText(paper)).map((paper) => paper.id);
}

function locatedComparisonCellCount(project: Project, paperIds: string[]): number {
  return project.papers.filter((paper) => paperIds.includes(paper.id)).reduce((total, paper) => total + COMPARISON_DIMENSIONS.reduce((count, dimension) => {
    const evidence = comparisonEvidence(project, paper.id, dimensionKey(dimension.key));
    return count + (isLocatedEvidence(evidence, project.papers) ? 1 : 0);
  }, 0), 0);
}

function comparisonCellTotal(project: Project, paperIds: string[]): number {
  return project.papers.filter((paper) => paperIds.includes(paper.id)).length * COMPARISON_DIMENSIONS.length;
}

function paperMatchesPending(project: Project, paper: Paper, dimensions: Array<{ key: string; label: string }>): boolean {
  return dimensions.some((dimension) => cellNeedsEvidence(project, paper, dimensionKey(dimension.key)));
}

function formatSourceNote(source: ComparisonCellSource | undefined): string | undefined {
  if (!source?.originSource || source.originSource === source.source) return undefined;
  return `原始来源 ${sourceLabel(source.originSource)}`;
}

export function AnalysisPage({
  project,
  selectedPaperIds,
  onSelectionChange,
  onGenerate,
  busy,
  llmReady,
  activity,
  onNavigate,
  onOpenPdf,
  updateProject,
  onExport,
  onStop,
  storageError,
  onSynthesize,
}: AnalysisPageProps) {
  const [layout, setLayout] = useState<'matrix' | 'cards'>('matrix');
  const [dimensionFilter, setDimensionFilter] = useState<DimensionFilter>('all');
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [synthesisOpen, setSynthesisOpen] = useState(true);
  const selectedIds = selectedPaperIds.filter((id) => project.papers.some((paper) => paper.id === id));
  const selectedFullText = selectedFullTextIds(project, selectedIds);
  const dimensions = dimensionFilter === 'all' ? COMPARISON_DIMENSIONS : COMPARISON_DIMENSIONS.filter((dimension) => dimension.key === dimensionFilter);
  const visiblePapers = useMemo(() => project.papers.filter((paper) => {
    if (selectedOnly && !selectedIds.includes(paper.id)) return false;
    if (pendingOnly && !paperMatchesPending(project, paper, dimensions)) return false;
    return true;
  }), [dimensions, pendingOnly, project, selectedIds, selectedOnly]);
  const locatedCount = locatedComparisonCellCount(project, selectedIds);
  const totalCount = comparisonCellTotal(project, selectedIds);
  const selectedWithEvidence = project.papers.filter((paper) => selectedIds.includes(paper.id) && paperHasFullText(paper) && validEvidenceForPaper(project, paper.id).length > 0);
  const synthesis = project.comparisonSynthesis;
  const synthesisStale = Boolean(synthesis?.inputSnapshot) && isAnalysisSnapshotStale(synthesis?.inputSnapshot, project.papers, project.evidences, selectedIds);
  const synthesisSnapshotMissing = Boolean(synthesis && !synthesis.inputSnapshot);
  const canSynthesize = selectedWithEvidence.length >= 2;

  const persistSelection = (ids: string[]) => {
    onSelectionChange(ids);
    updateProject((current) => current.analysisSelection?.join('\u0000') === ids.join('\u0000') ? current : { ...current, analysisSelection: ids });
  };
  const updateCell = (paperId: string, key: ComparisonKey, value: string) => {
    updateProject((current) => editComparisonCell(current, paperId, key, value));
  };
  const bindCell = (paperId: string, key: ComparisonKey, evidenceId?: string) => {
    updateProject((current) => bindComparisonEvidence(current, paperId, key, evidenceId, selectedIds));
  };
  const reviewCell = (paperId: string, key: ComparisonKey, reviewed: boolean) => {
    updateProject((current) => reviewComparisonCell(current, paperId, key, reviewed, selectedIds));
  };

  return (
    <div className={`analysis-page analysis-layout-${layout}`}>
      <header className="analysis-hero">
        <div className="analysis-hero-copy">
          <span className="analysis-kicker">STAGE 02 · LITERATURE COMPARISON</span>
          <h1>文献对比</h1>
          <p>逐篇保留研究问题、方法、数据、结论、局限和延伸方向。每个原文引用都能回到 PDF 页面，人工复核状态单独记录。</p>
        </div>
        <div className="analysis-hero-actions">
          <button className="analysis-button analysis-button-outline" type="button" disabled={!project.papers.length} onClick={onExport} title="导出当前课题的文献与对比记录为 CSV"><Download size={14} aria-hidden="true" />导出 CSV</button>
          <button className="analysis-button analysis-button-ai" type="button" disabled={!llmReady || busy || !selectedFullText.length} onClick={() => onGenerate(false)} title={!llmReady ? 'LLM 未连接，可使用本地规则' : !selectedFullText.length ? '先选择至少一篇本地全文论文' : '按当前选集生成有证据边界的对比'}><Layers3 size={14} aria-hidden="true" />AI 对比</button>
          <button className="analysis-button analysis-button-local" type="button" disabled={busy || !selectedFullText.length} onClick={() => onGenerate(true)} title={!selectedFullText.length ? '先选择至少一篇本地全文论文' : '用本地规则生成对比'}><SearchCheck size={14} aria-hidden="true" />本地规则</button>
        </div>
      </header>

      <AnalysisFeedback activity={activity} storageError={storageError} onStop={onStop} busy={busy} />

      <SelectionPanel papers={project.papers} selectedIds={selectedIds} onSelectionChange={persistSelection} busy={busy} onNavigate={onNavigate} />

      <ScopeCoverage
        selectedCount={selectedIds.length}
        fullTextCount={selectedFullText.length}
        locatedCount={locatedCount}
        totalCount={totalCount}
        note={selectedIds.length ? '覆盖范围按当前所选论文和六个对比维度计算。' : '尚未选择分析论文。'}
      />

      <section className="analysis-matrix-section" aria-labelledby="analysis-matrix-title">
        <div className="analysis-section-heading">
          <div>
            <span className="analysis-kicker">EVIDENCE MATRIX</span>
            <h2 id="analysis-matrix-title">六维对比矩阵</h2>
            <p>默认是阅读模式。点开单元后可查看原文、重新绑定证据或进入人工编辑。</p>
          </div>
          <div className="analysis-view-controls" role="group" aria-label="对比视图">
            <button className={`analysis-view-button ${layout === 'matrix' ? 'is-active' : ''}`} type="button" onClick={() => setLayout('matrix')} title="矩阵视图"><Table2 size={14} aria-hidden="true" />矩阵</button>
            <button className={`analysis-view-button ${layout === 'cards' ? 'is-active' : ''}`} type="button" onClick={() => setLayout('cards')} title="按论文卡片视图"><FileText size={14} aria-hidden="true" />按篇</button>
          </div>
        </div>

        <div className="analysis-filter-bar">
          <label className="analysis-filter-field">维度<select aria-label="筛选对比维度" value={dimensionFilter} onChange={(event) => setDimensionFilter(event.target.value as DimensionFilter)}><option value="all">全部六维</option>{COMPARISON_DIMENSIONS.map((dimension) => <option key={dimension.key} value={dimension.key}>{dimension.label}</option>)}</select></label>
          <label className="analysis-filter-check"><input type="checkbox" checked={selectedOnly} onChange={(event) => setSelectedOnly(event.target.checked)} />仅看所选论文</label>
          <label className="analysis-filter-check"><input type="checkbox" checked={pendingOnly} onChange={(event) => setPendingOnly(event.target.checked)} />仅看待补证 / 待复核</label>
          <span className="analysis-filter-result">显示 {visiblePapers.length} / {project.papers.length} 篇</span>
        </div>

        {!project.papers.length ? (
          <EmptyAnalysisState title="先加入论文" description="从资源库导入本地 PDF，或从方向调研加入书目后再开始对比。" action={<button className="analysis-button analysis-button-primary" type="button" onClick={() => onNavigate('library')}><BookOpen size={14} aria-hidden="true" />打开资源库</button>} />
        ) : !visiblePapers.length ? (
          <EmptyAnalysisState title="没有符合筛选条件的论文" description="可以取消“仅看所选论文”或“仅看待补证 / 待复核”，也可以调整分析范围。" />
        ) : (
          <>
            <div className="analysis-matrix-view">
              <div className="analysis-table-scroll" tabIndex={0} aria-label="文献六维对比矩阵，可横向滚动">
                <table className="analysis-table">
                  <caption className="analysis-visually-hidden">文献六维对比矩阵</caption>
                  <thead><tr><th scope="col">论文</th>{dimensions.map((dimension) => <th scope="col" key={dimension.key}>{dimension.label}</th>)}</tr></thead>
                  <tbody>{visiblePapers.map((paper, index) => <tr key={paper.id}><th scope="row"><PaperMatrixLead paper={paper} index={index} selected={selectedIds.includes(paper.id)} onToggle={() => persistSelection(selectedIds.includes(paper.id) ? selectedIds.filter((id) => id !== paper.id) : [...selectedIds, paper.id])} disabled={busy || !paperHasFullText(paper)} /></th>{dimensions.map((dimension) => { const key = dimensionKey(dimension.key); return <td key={dimension.key}><ComparisonCellView paper={paper} dimensionKey={key} dimensionLabel={dimension.label} value={cellValue(project, paper.id, key)} source={comparisonSource(project, paper.id, key)} evidence={comparisonEvidence(project, paper.id, key)} availableEvidence={validEvidenceForPaper(project, paper.id)} project={project} onOpenPdf={onOpenPdf} onEdit={(value) => updateCell(paper.id, key, value)} onBind={(evidenceId) => bindCell(paper.id, key, evidenceId)} onReview={(reviewed) => reviewCell(paper.id, key, reviewed)} /></td>; })}</tr>)}</tbody>
                </table>
              </div>
            </div>
            <div className="analysis-paper-cards">{visiblePapers.map((paper, index) => <PaperComparisonCard key={paper.id} paper={paper} index={index} selected={selectedIds.includes(paper.id)} disabled={busy || !paperHasFullText(paper)} onToggle={() => persistSelection(selectedIds.includes(paper.id) ? selectedIds.filter((id) => id !== paper.id) : [...selectedIds, paper.id])} dimensions={dimensions} project={project} onOpenPdf={onOpenPdf} onEdit={updateCell} onBind={bindCell} onReview={reviewCell} />)}</div>
          </>
        )}
      </section>

      <section className="analysis-synthesis-section" aria-labelledby="analysis-synthesis-title">
        <div className="analysis-section-heading">
          <div>
            <span className="analysis-kicker">CROSS-PAPER CHECK</span>
            <h2 id="analysis-synthesis-title">跨论文综合</h2>
            <p>综合只处理当前选集中的有效全文证据，输出共同点、差异、冲突和可比性边界。</p>
          </div>
          <button className="analysis-collapse-button" type="button" aria-expanded={synthesisOpen} onClick={() => setSynthesisOpen((open) => !open)}>{synthesisOpen ? '收起' : '展开'}<ChevronDown size={15} aria-hidden="true" /></button>
        </div>
        {synthesisOpen && <>
          <div className="analysis-synthesis-toolbar">
            <div className="analysis-synthesis-scope"><strong>{selectedWithEvidence.length} 篇</strong><span>具备全文和有效原文证据</span></div>
            <div className="analysis-synthesis-actions">
              <button className="analysis-button analysis-button-ai" type="button" disabled={!llmReady || busy || !canSynthesize} onClick={() => onSynthesize(false)} title={!canSynthesize ? '至少需要两篇有全文且有有效原文证据的论文' : !llmReady ? 'LLM 未连接，可使用本地核对' : '生成跨论文综合'}><Layers3 size={14} aria-hidden="true" />AI 综合</button>
              <button className="analysis-button analysis-button-local" type="button" disabled={busy || !canSynthesize} onClick={() => onSynthesize(true)} title={!canSynthesize ? '至少需要两篇有全文且有有效原文证据的论文' : '用本地规则进行跨论文核对'}><SearchCheck size={14} aria-hidden="true" />本地核对</button>
            </div>
          </div>
          {!canSynthesize && <InlineNotice tone="warning">当前有效范围只有 {selectedWithEvidence.length} 篇。至少需要两篇有本地全文且各自有有效原文定位的论文，综合任务不会执行。</InlineNotice>}
          {synthesisStale && <InlineNotice tone="warning">综合输入在生成后发生了变化。已有结果仍可查看，建议重新核对后再写入论文。</InlineNotice>}
          {synthesisSnapshotMissing && <InlineNotice tone="info">这条综合记录没有保存输入快照，建议查看出处后重新核对。</InlineNotice>}
          {synthesis ? <SynthesisResult synthesis={synthesis} stale={synthesisStale} project={project} onOpenPdf={onOpenPdf} /> : <div className="analysis-synthesis-empty"><FileCheck2 size={20} aria-hidden="true" /><span>还没有跨论文综合。先完成逐篇对比，再选择 AI 综合或本地核对。</span></div>}
        </>}
      </section>
    </div>
  );
}

function PaperMatrixLead({ paper, index, selected, onToggle, disabled }: { paper: Paper; index: number; selected: boolean; onToggle: () => void; disabled: boolean }) {
  return <div className="analysis-matrix-paper"><label><input type="checkbox" checked={selected} disabled={disabled} onChange={onToggle} aria-label={`选择论文 ${paper.title}`} /><span className="analysis-paper-number">{String(index + 1).padStart(2, '0')}</span></label><span className="analysis-matrix-paper-copy"><strong title={paper.title}>{shortPaperTitle(paper, 72)}</strong><small>{paper.year ?? '年份待核'} · {paperHasFullText(paper) ? '全文' : '仅书目'}</small></span></div>;
}

function PaperComparisonCard({ paper, index, selected, disabled, onToggle, dimensions, project, onOpenPdf, onEdit, onBind, onReview }: {
  paper: Paper;
  index: number;
  selected: boolean;
  disabled: boolean;
  onToggle: () => void;
  dimensions: Array<{ key: string; label: string }>;
  project: Project;
  onOpenPdf: (paper: Paper, page?: number) => void;
  onEdit: (paperId: string, key: ComparisonKey, value: string) => void;
  onBind: (paperId: string, key: ComparisonKey, evidenceId?: string) => void;
  onReview: (paperId: string, key: ComparisonKey, reviewed: boolean) => void;
}) {
  return <article className="analysis-paper-comparison-card"><header className="analysis-paper-card-header"><div className="analysis-paper-card-order">{String(index + 1).padStart(2, '0')}</div><div className="analysis-paper-card-title"><div><span>{paper.year ?? '年份待核'} · {paper.source}</span><h3 title={paper.title}>{paper.title}</h3><p>{paper.authors.slice(0, 5).join(' · ') || '作者信息待补'}</p></div><label className="analysis-card-selection"><input type="checkbox" checked={selected} disabled={disabled} onChange={onToggle} aria-label={`选择论文 ${paper.title}`} />加入选集</label></div></header><div className="analysis-card-dimensions">{dimensions.map((dimension) => { const key = dimensionKey(dimension.key); return <ComparisonCellView key={dimension.key} paper={paper} dimensionKey={key} dimensionLabel={dimension.label} value={cellValue(project, paper.id, key)} source={comparisonSource(project, paper.id, key)} evidence={comparisonEvidence(project, paper.id, key)} availableEvidence={validEvidenceForPaper(project, paper.id)} project={project} onOpenPdf={onOpenPdf} onEdit={(value) => onEdit(paper.id, key, value)} onBind={(evidenceId) => onBind(paper.id, key, evidenceId)} onReview={(reviewed) => onReview(paper.id, key, reviewed)} />; })}</div></article>;
}

function ComparisonCellView({ paper, dimensionKey: key, dimensionLabel, value, source, evidence, availableEvidence, project, onOpenPdf, onEdit, onBind, onReview }: {
  paper: Paper;
  dimensionKey: ComparisonKey;
  dimensionLabel: string;
  value: string;
  source?: ComparisonCellSource;
  evidence?: Evidence;
  availableEvidence: Evidence[];
  project: Project;
  onOpenPdf: (paper: Paper, page?: number) => void;
  onEdit: (value: string) => void;
  onBind: (evidenceId?: string) => void;
  onReview: (reviewed: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [binding, setBinding] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => { if (!editing) setDraft(value); }, [editing, value]);
  const stale = Boolean(source?.inputSnapshot) && isAnalysisSnapshotStale(source?.inputSnapshot, project.papers, project.evidences, project.analysisSelection ?? project.papers.filter(item => paperHasFullText(item)).map(item => item.id));
  const snapshotMissing = Boolean(source && !source.inputSnapshot);
  const sourceNote = formatSourceNote(source);
  const hasLongValue = value.length > 190;
  const reviewed = source?.reviewStatus === 'reviewed' && !!source.reviewedAt && Number.isFinite(Date.parse(source.reviewedAt));
  const hasLocatedEvidence = isLocatedEvidence(evidence, project.papers);
  const canReview = hasLocatedEvidence && Boolean(value.trim()) && !['未报告', '待补证'].includes(value.trim());
  const commitEdit = () => { if (draft !== value) onEdit(draft); setEditing(false); };
  const discardEdit = () => { setDraft(value); setEditing(false); };

  return <div className={`analysis-comparison-cell ${editing ? 'is-editing' : ''} ${expanded ? 'is-expanded' : ''}`}>
    <div className="analysis-cell-heading"><span className="analysis-cell-dimension">{dimensionLabel}</span><Provenance source={source?.source} reviewStatus={source?.reviewStatus} stale={stale} snapshotMissing={snapshotMissing} /></div>
    {sourceNote && <span className="analysis-cell-origin">{sourceNote}</span>}
    {editing ? <div className="analysis-cell-editor"><label className="analysis-visually-hidden" htmlFor={`comparison-${paper.id}-${key}`}>{dimensionLabel}人工修订</label><textarea id={`comparison-${paper.id}-${key}`} value={draft} rows={4} onChange={(event) => setDraft(event.target.value)} placeholder="填写原文支持的内容，或标注未报告与待验证边界。" /><div className="analysis-cell-editor-actions"><button className="analysis-button analysis-button-primary analysis-button-small" type="button" onClick={commitEdit}><Check size={13} aria-hidden="true" />保存修订</button><button className="analysis-text-button" type="button" onClick={discardEdit}>取消</button></div><small className="analysis-editor-hint">保存后会标记为人工修订，并撤回旧复核状态。</small></div> : <div className="analysis-cell-reading"><p className={hasLongValue && !expanded ? 'is-clamped' : ''}>{value || '未形成对比记录。'}</p><div className="analysis-cell-reading-actions"><button className="analysis-text-button" type="button" onClick={() => { setDraft(value); setEditing(true); }} title="人工编辑此对比单元"><PencilLine size={12} aria-hidden="true" />编辑</button><button className="analysis-text-button" type="button" onClick={() => setExpanded((open) => !open)} aria-expanded={expanded} title={expanded ? '收起内容与证据' : '展开内容、原文证据与复核操作'}><ChevronDown size={13} aria-hidden="true" />{expanded ? '收起' : evidence ? '内容与证据' : '展开补证'}</button></div></div>}
    {!expanded && <div className={`analysis-cell-location-status ${hasLocatedEvidence ? 'is-located' : ''}`}>{hasLocatedEvidence ? <><FileCheck2 size={12} aria-hidden="true" />原文已定位 · p.{evidence?.page}</> : <><CircleAlert size={12} aria-hidden="true" />待补原文定位</>}</div>}
    {expanded && <div className="analysis-cell-evidence-area">
      {evidence ? <EvidenceReference evidence={evidence} paper={paper} onOpenPdf={onOpenPdf} compact actions={<>
        <button className="analysis-mini-button" type="button" onClick={() => setBinding((open) => !open)} title="重新绑定本论文中的有效原文证据"><RefreshCw size={12} aria-hidden="true" />重新绑定</button>
        <button className="analysis-mini-button analysis-mini-button-danger" type="button" onClick={() => onBind(undefined)} title="移除当前单元的证据绑定"><Unlink size={12} aria-hidden="true" />移除</button>
        <button className={`analysis-mini-button ${reviewed ? 'is-reviewed' : ''}`} type="button" disabled={!canReview && !reviewed} onClick={() => onReview(reviewed && !stale ? false : true)} title={!canReview && !reviewed ? '需填写有效内容并绑定本论文的原文证据' : stale ? '输入已变化，查看原文后重新确认' : reviewed ? '撤回人工复核' : '确认当前概括与原文定位'}>{reviewed ? <CheckCircle2 size={12} aria-hidden="true" /> : <Check size={12} aria-hidden="true" />}{reviewed && stale ? '重新确认复核' : reviewed ? '撤回复核' : '标记已复核'}</button>
        {reviewed && stale && <button className="analysis-mini-button" type="button" onClick={() => onReview(false)}>撤回复核</button>}
      </>} /> : <div className="analysis-cell-no-evidence"><CircleAlert size={14} aria-hidden="true" /><span>尚无有效原文定位，当前内容不能作为已核查引用。</span><button className="analysis-mini-button" type="button" onClick={() => setBinding((open) => !open)}><RefreshCw size={12} aria-hidden="true" />绑定证据</button></div>}
      {evidence && !canReview && !reviewed && <p className="analysis-cell-review-help">先填写原文支持的内容，空值、“未报告”和“待补证”暂不能标记为已复核。</p>}
      {(source?.reviewedAt || source?.editedAt || source?.generatedAt) && <small className="analysis-cell-date">{source.reviewedAt ? `复核于 ${formatDate(source.reviewedAt)}` : source.editedAt ? `修订于 ${formatDate(source.editedAt)}` : `生成于 ${formatDate(source.generatedAt)}`}</small>}
      {source?.verificationNote && <p className="analysis-cell-review-help">{source.verificationNote}</p>}
      {evidence && binding && <EvidenceBindingList paper={paper} currentId={evidence.id} evidence={availableEvidence} onBind={(evidenceId) => { onBind(evidenceId); setBinding(false); }} onOpenPdf={onOpenPdf} />}
      {!evidence && binding && <EvidenceBindingList paper={paper} evidence={availableEvidence} onBind={(evidenceId) => { onBind(evidenceId); setBinding(false); }} onOpenPdf={onOpenPdf} />}
    </div>}
  </div>;
}

function EvidenceBindingList({ paper, currentId, evidence, onBind, onOpenPdf }: { paper: Paper; currentId?: string; evidence: Evidence[]; onBind: (evidenceId: string) => void; onOpenPdf: (paper: Paper, page?: number) => void }) {
  return <div className="analysis-evidence-binding"><div className="analysis-evidence-binding-head"><strong>选择 {shortPaperTitle(paper, 42)} 的有效原文</strong><span>{evidence.length} 条</span></div>{evidence.length ? <div className="analysis-evidence-binding-list">{evidence.map((item) => <div className={`analysis-evidence-binding-row ${item.id === currentId ? 'is-current' : ''}`} key={item.id}><button type="button" className="analysis-evidence-binding-select" onClick={() => onBind(item.id)} title="绑定此条原文证据"><span>{item.id === currentId ? <Check size={12} aria-hidden="true" /> : <span className="analysis-empty-dot" />}</span><span><strong>p.{item.page ?? '—'}</strong><small>{item.excerpt}</small></span></button>{item.page && <button className="analysis-icon-button" type="button" onClick={() => onOpenPdf(paper, item.page)} title={`打开第 ${item.page} 页`}><ExternalLink size={13} aria-hidden="true" /></button>}</div>)}</div> : <p className="analysis-evidence-list-empty">这篇论文还没有可绑定的有效原文证据。可先到资源库或 PDF 阅读器保存逐页摘录。</p>}</div>;
}

function SynthesisResult({ synthesis, stale, project, onOpenPdf }: { synthesis: NonNullable<Project['comparisonSynthesis']>; stale: boolean; project: Project; onOpenPdf: (paper: Paper, page?: number) => void }) {
  return <div className="analysis-synthesis-result"><header className="analysis-synthesis-result-head"><div><span className={`analysis-source-badge ${synthesis.mode === 'llm' ? 'analysis-source-llm' : 'analysis-source-local'}`}>{modeLabel(synthesis.mode)}</span><span className="analysis-result-date">生成于 {formatDate(synthesis.generatedAt)}</span></div>{stale && <span className="analysis-stale-badge"><RefreshCw size={11} aria-hidden="true" />建议复核</span>}</header>{synthesis.note && <p className="analysis-synthesis-note">{synthesis.note}</p>}{synthesis.items.length ? <div className="analysis-synthesis-items">{synthesis.items.map((item) => <article className="analysis-synthesis-item" key={item.id}><div className="analysis-synthesis-item-heading"><span className={`analysis-finding-kind analysis-finding-${item.kind}`}>{SYNTHESIS_KIND_LABELS[item.kind]}</span><span>{item.paperIds.length} 篇论文 · {item.evidenceIds.length} 条出处</span></div><h3>{item.statement || '综合陈述待补'}</h3>{item.conditions && <div className="analysis-finding-condition"><strong>条件与边界</strong><p>{item.conditions}</p></div>}<div className="analysis-finding-papers"><strong>涉及论文</strong><div>{item.paperIds.map((paperId) => { const paper = project.papers.find((candidate) => candidate.id === paperId); return paper ? <span key={paperId} title={paper.title}>{shortPaperTitle(paper, 45)}</span> : <span key={paperId}>论文记录已移除</span>; })}</div></div>{item.evidenceIds.length > 0 && <div className="analysis-finding-evidence"><strong>出处</strong>{item.evidenceIds.map((evidenceId) => { const evidence = project.evidences.find((candidate) => candidate.id === evidenceId); const paper = project.papers.find((candidate) => candidate.id === evidence?.paperId); return evidence ? <EvidenceReference key={evidenceId} evidence={evidence} paper={paper} onOpenPdf={onOpenPdf} compact /> : <span className="analysis-missing-reference" key={evidenceId}>证据记录已移除 · {evidenceId}</span>; })}</div>}</article>)}</div> : <div className="analysis-synthesis-empty"><FileCheck2 size={20} aria-hidden="true" /><span>综合记录为空，建议重新执行跨论文综合。</span></div>}</div>;
}
