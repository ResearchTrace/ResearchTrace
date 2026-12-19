import { useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Download,
  FileText,
  Lightbulb,
  PencilLine,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import type { Evidence, GapCandidate, Paper, Project } from '../types';
import {
  canReviewGap,
  isAnalysisSnapshotStale,
  isLocatedEvidence,
  updateGapCandidate,
} from '../lib/analysis-state';
import {
  AnalysisFeedback,
  EmptyAnalysisState,
  EvidenceReference,
  InlineNotice,
  paperHasFullText,
  ScopeCoverage,
  SelectionPanel,
  shortPaperTitle,
  sourceLabel,
  type AnalysisPageBaseProps,
} from './AnalysisShared';
import './AnalysisPages.css';

type GapPageProps = AnalysisPageBaseProps & {
  onAdd: () => void;
};

type GapEditableKey = 'statement' | 'importance' | 'feasibility' | 'risks' | 'counterEvidence' | 'nextStep';

const GAP_FIELDS: Array<{ key: GapEditableKey; label: string; hint: string }> = [
  { key: 'importance', label: '研究价值', hint: '这个候选为什么值得继续核对？' },
  { key: 'feasibility', label: '可行性', hint: '需要哪些数据、条件或资源？' },
  { key: 'risks', label: '风险与边界', hint: '哪些条件可能让候选不成立？' },
  { key: 'counterEvidence', label: '反证检索建议', hint: '寻找哪些研究可以推翻或限制这个候选？' },
  { key: 'nextStep', label: '下一步', hint: '下一次检索、阅读或实验要做什么？' },
];

function gapFieldValue(gap: GapCandidate, key: GapEditableKey): string {
  return gap[key] ?? '';
}

function validGapEvidence(project: Project, gap: GapCandidate): Evidence[] {
  return gap.evidenceIds.map((id) => project.evidences.find((evidence) => evidence.id === id))
    .filter((evidence): evidence is Evidence => isLocatedEvidence(evidence, project.papers));
}

function gapFieldMissing(gap: GapCandidate): string[] {
  const missing: string[] = [];
  if (!gap.statement.trim()) missing.push('缺口陈述');
  for (const field of GAP_FIELDS) if (!gapFieldValue(gap, field.key).trim()) missing.push(field.label);
  return missing;
}

function reviewReasons(project: Project, gap: GapCandidate, stale: boolean): string[] {
  const reasons: string[] = [];
  const missing = gapFieldMissing(gap);
  if (missing.length) reasons.push(`还需填写 ${missing.join('、')}`);
  const valid = validGapEvidence(project, gap);
  if (!valid.length) reasons.push('至少绑定一条属于课题论文、带页码且可回到本地全文的有效证据');
  const invalidBound = gap.evidenceIds.filter((id) => !project.evidences.some(item => item.id === id && isLocatedEvidence(item, project.papers)));
  if (invalidBound.length) reasons.push(`${invalidBound.length} 条已绑定证据失效或没有有效原文页码`);
  const unassociated = valid.filter((evidence) => !gap.paperIds?.includes(evidence.paperId));
  if (unassociated.length) reasons.push(`${unassociated.length} 条有效证据未关联到所属论文`);
  if (stale) reasons.push('分析输入或当前选集已经变化，请先查看最新范围与原文再复核');
  return canReviewGap(project, gap) && !stale ? [] : reasons.length ? reasons : ['当前记录尚未满足复核条件'];
}

function selectedGapEvidence(project: Project, selectedIds: string[]): { located: number; total: number } {
  const selectedEvidence = project.evidences.filter((evidence) => selectedIds.includes(evidence.paperId));
  return { located: selectedEvidence.filter((evidence) => isLocatedEvidence(evidence, project.papers)).length, total: selectedEvidence.length };
}

export function GapPage({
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
  onAdd,
}: GapPageProps) {
  const selectedIds = selectedPaperIds.filter((id) => project.papers.some((paper) => paper.id === id));
  const selectedFullText = project.papers.filter((paper) => selectedIds.includes(paper.id) && paperHasFullText(paper));
  const gapEvidenceCoverage = selectedGapEvidence(project, selectedIds);
  const canGenerate = selectedFullText.length > 0;
  const updateGap = (id: string, changes: Partial<GapCandidate>) => updateProject((current) => updateGapCandidate(current, id, changes));
  const persistSelection = (ids: string[]) => {
    onSelectionChange(ids);
    updateProject((current) => current.analysisSelection?.join('\u0000') === ids.join('\u0000') ? current : { ...current, analysisSelection: ids });
  };

  return (
    <div className="gap-page">
      <header className="gap-hero">
        <div className="gap-hero-copy">
          <span className="analysis-kicker">STAGE 03 · RESEARCH GAPS</span>
          <h1>研究缺口</h1>
          <p>把原文中的局限、冲突和未覆盖条件整理为可核对的候选。候选记录保留价值、可行性、风险、反证检索建议和下一步。</p>
        </div>
        <div className="gap-hero-actions">
          <button className="analysis-button analysis-button-outline" type="button" onClick={onExport} title="导出当前课题的研究缺口 Markdown"><Download size={14} aria-hidden="true" />导出 Markdown</button>
          <button className="analysis-button analysis-button-ai" type="button" disabled={!llmReady || busy || !canGenerate} onClick={() => onGenerate(false)} title={!canGenerate ? '先选择至少一篇本地全文论文' : !llmReady ? 'LLM 未连接，可使用本地规则' : '按当前选集生成缺口候选'}><Lightbulb size={14} aria-hidden="true" />AI 生成</button>
          <button className="analysis-button analysis-button-local" type="button" disabled={busy || !canGenerate} onClick={() => onGenerate(true)} title={!canGenerate ? '先选择至少一篇本地全文论文' : '用本地规则生成缺口候选'}><RefreshCw size={14} aria-hidden="true" />本地规则</button>
          <button className="analysis-button analysis-button-primary" type="button" onClick={onAdd} title="添加一条手动缺口记录"><Plus size={14} aria-hidden="true" />手动新增</button>
        </div>
      </header>

      <AnalysisFeedback activity={activity} storageError={storageError} onStop={onStop} busy={busy} />

      <SelectionPanel papers={project.papers} selectedIds={selectedIds} onSelectionChange={persistSelection} busy={busy} onNavigate={onNavigate} />

      <ScopeCoverage
        selectedCount={selectedIds.length}
        fullTextCount={selectedFullText.length}
        locatedCount={gapEvidenceCoverage.located}
        totalCount={gapEvidenceCoverage.total}
        note={selectedIds.length ? '生成任务只使用当前选集，已有缺口记录仍保留并可单独复核。' : '尚未选择生成范围，手动新增仍可使用。'}
      />

      {!canGenerate && <InlineNotice tone="warning">当前没有选中的本地全文，AI 生成和本地规则不会执行。手动新增仍可用，已有记录也可以查看和编辑。</InlineNotice>}
      <div className="gap-boundary-note"><ShieldCheck size={15} aria-hidden="true" /><span>缺口候选只代表当前课题资料中的待核对问题。它不等同于全领域原创性判断，反证检索完成前请保留待复核状态。</span></div>

      <section className="gap-records-section" aria-labelledby="gap-records-title">
        <div className="analysis-section-heading">
          <div>
            <span className="analysis-kicker">RESEARCH QUESTIONS TO VERIFY</span>
            <h2 id="gap-records-title">候选记录 <span>{project.gaps.length}</span></h2>
            <p>卡片先显示候选陈述和复核状态，展开后处理分层内容、证据和论文关联。</p>
          </div>
          {project.gaps.length > 0 && <button className="analysis-button analysis-button-outline" type="button" onClick={onAdd}><Plus size={14} aria-hidden="true" />新增记录</button>}
        </div>
        {project.gaps.length ? <div className="gap-record-list">{project.gaps.map((gap, index) => <GapCandidateCard key={gap.id} gap={gap} index={index} project={project} onOpenPdf={onOpenPdf} onUpdate={(changes) => updateGap(gap.id, changes)} />)}</div> : <EmptyAnalysisState title="还没有缺口候选" description="先选择有全文的论文生成候选，也可以直接手动新增一条待核对记录。" action={<button className="analysis-button analysis-button-primary" type="button" onClick={onAdd}><Plus size={14} aria-hidden="true" />手动新增</button>} />}
      </section>
    </div>
  );
}

function GapCandidateCard({ gap, index, project, onOpenPdf, onUpdate }: {
  gap: GapCandidate;
  index: number;
  project: Project;
  onOpenPdf: (paper: Paper, page?: number) => void;
  onUpdate: (changes: Partial<GapCandidate>) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const currentSelection = project.analysisSelection ?? project.papers.filter(item => paperHasFullText(item)).map(item => item.id);
  const stale = Boolean(gap.inputSnapshot) && isAnalysisSnapshotStale(gap.inputSnapshot, project.papers, project.evidences, currentSelection);
  const snapshotMissing = !gap.inputSnapshot;
  const boundEvidence = gap.evidenceIds.map((id) => project.evidences.find((evidence) => evidence.id === id)).filter((evidence): evidence is Evidence => Boolean(evidence));
  const validEvidence = validGapEvidence(project, gap);
  const reviewAllowed = canReviewGap(project, gap);
  const reasons = reviewReasons(project, gap, stale);
  const linkedPapers = gap.paperIds ?? [];
  const reviewed = gap.status === 'reviewed' && !!gap.reviewedAt && Number.isFinite(Date.parse(gap.reviewedAt));
  const generatedSource = gap.generatedSource ?? '本地规则';

  const changeContent = (changes: Partial<GapCandidate>) => onUpdate({ ...changes, generatedSource: '人工修订' });
  const togglePaper = (paperId: string, checked: boolean) => onUpdate({ paperIds: checked ? [...new Set([...linkedPapers, paperId])] : linkedPapers.filter((id) => id !== paperId), generatedSource: '人工修订' });
  const toggleEvidence = (evidenceId: string, checked: boolean) => {
    const evidence = project.evidences.find((item) => item.id === evidenceId && isLocatedEvidence(item, project.papers));
    if (checked && evidence) onUpdate({ paperIds: [...new Set([...linkedPapers, evidence.paperId])], evidenceIds: [...new Set([...gap.evidenceIds, evidenceId])], generatedSource: '人工修订' });
    else onUpdate({ evidenceIds: gap.evidenceIds.filter((id) => id !== evidenceId), generatedSource: '人工修订' });
  };
  const markReviewed = () => { if (reviewAllowed) onUpdate({ status: 'reviewed', reviewedAt: new Date().toISOString(), reviewNote: stale ? '输入范围已变化；已查看当前证据并重新确认。' : '已人工复核字段与有效原文证据。' }); };
  const revokeReview = () => onUpdate({ status: 'draft', reviewedAt: undefined, reviewNote: '人工复核已撤回，等待再次核对。' });

  return <article className={`gap-candidate-card ${reviewed ? 'is-reviewed' : ''} ${editing ? 'is-editing' : ''}`}>
    <header className="gap-candidate-header">
      <div className="gap-candidate-index"><span>GAP</span><strong>{String(index + 1).padStart(2, '0')}</strong></div>
      <div className="gap-candidate-meta">
        <div className="gap-candidate-meta-line"><span className={`gap-status-chip ${reviewed ? 'is-reviewed' : 'is-draft'}`}>{reviewed ? <CheckCircle2 size={12} aria-hidden="true" /> : <CircleAlert size={12} aria-hidden="true" />}{reviewed ? '已复核' : '待复核'}</span><span className="gap-source-chip">{sourceLabel(generatedSource)}</span>{gap.kind === 'check' && <span className="gap-kind-chip">核对任务</span>}</div>
        <div className="gap-candidate-meta-sub">{gap.generatedAt ? `生成于 ${new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }).format(new Date(gap.generatedAt))}` : '生成时间未记录'}{gap.reviewedAt ? ` · 复核于 ${new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }).format(new Date(gap.reviewedAt))}` : ''}</div>
      </div>
      <div className="gap-candidate-actions">
        <button className="analysis-text-button" type="button" onClick={() => { setExpanded((open) => !open); if (editing) setEditing(false); }} aria-expanded={expanded}>{expanded ? '收起详情' : '展开详情'}<ChevronDown size={14} aria-hidden="true" /></button>
        <button className="analysis-button analysis-button-quiet analysis-button-small" type="button" onClick={() => { setExpanded(true); setEditing(true); }} title="展开并编辑缺口记录"><PencilLine size={13} aria-hidden="true" />编辑</button>
      </div>
    </header>
    <div className="gap-statement-block">
      <span className="gap-layer-label">候选陈述</span>
      {editing ? <><label className="analysis-visually-hidden" htmlFor={`gap-statement-${gap.id}`}>缺口候选陈述</label><textarea id={`gap-statement-${gap.id}`} value={gap.statement} onChange={(event) => changeContent({ statement: event.target.value })} rows={3} placeholder="用当前文献范围描述一个待核对问题，不写成已证实的原创性结论。" /></> : <p>{gap.statement || '候选陈述待补。'}</p>}
    </div>
    {stale && <InlineNotice tone="warning">输入论文、证据或当前分析选集在生成后发生了变化。可以继续查看，重新复核时会更新快照。</InlineNotice>}
    {snapshotMissing && <InlineNotice tone="info">这条记录没有保存输入快照，复核前请查看当前论文和原文出处。</InlineNotice>}
    {expanded && <div className="gap-candidate-details">
      <div className="gap-layer-grid">{GAP_FIELDS.map((field) => <GapLayerField key={field.key} field={field} value={gapFieldValue(gap, field.key)} editing={editing} onChange={(value) => changeContent({ [field.key]: value })} id={`${gap.id}-${field.key}`} />)}</div>
      <div className="gap-evidence-and-papers">
        <GapEvidencePanel gap={gap} project={project} boundEvidence={boundEvidence} validEvidence={validEvidence} onOpenPdf={onOpenPdf} onToggleEvidence={toggleEvidence} />
        <section className="gap-paper-association" aria-labelledby={`gap-papers-${gap.id}`}>
          <div className="gap-detail-heading"><div><span className="gap-layer-label">论文关联</span><h3 id={`gap-papers-${gap.id}`}>这个候选涉及哪些论文</h3></div><span>{linkedPapers.length} 篇</span></div>
          <div className="gap-paper-association-list">{project.papers.length ? project.papers.map((paper) => <label key={paper.id} className={linkedPapers.includes(paper.id) ? 'is-linked' : ''}><input type="checkbox" checked={linkedPapers.includes(paper.id)} onChange={(event) => togglePaper(paper.id, event.target.checked)} /><span><strong title={paper.title}>{shortPaperTitle(paper, 45)}</strong><small>{paperHasFullText(paper) ? '本地全文' : '仅书目'}{paper.year ? ` · ${paper.year}` : ''}</small></span></label>) : <p>当前课题还没有论文。</p>}</div>
        </section>
      </div>
      <section className="gap-review-panel" aria-label="缺口人工复核">
        <div className="gap-review-copy"><span className="gap-layer-label">人工复核</span><strong>{reviewed ? '已确认当前字段和证据' : '复核前检查字段与有效证据'}</strong>{gap.reviewNote && <p>{gap.reviewNote}</p>}</div>
        <div className="gap-review-actions">{reviewed ? <button className="analysis-button analysis-button-outline" type="button" onClick={revokeReview}><Unlink size={13} aria-hidden="true" />撤回复核</button> : <button className="analysis-button analysis-button-primary" type="button" disabled={!reviewAllowed} onClick={markReviewed} title={!reviewAllowed ? reasons.join('；') : stale ? '输入已变化，查看当前证据后重新确认' : '确认缺口字段和有效原文证据'}><CheckCircle2 size={14} aria-hidden="true" />标记已复核</button>}</div>
        {!reviewed && <div className="gap-review-reasons">{reviewAllowed && !stale ? <span className="gap-review-ready"><Check size={13} aria-hidden="true" />字段完整且已有有效证据，可以复核。</span> : <><strong>还不能复核</strong><ul>{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></>}</div>}
      </section>
      {editing && <div className="gap-editing-note"><PencilLine size={13} aria-hidden="true" />内容变化会通过缺口更新 helper 使旧复核状态失效。</div>}
    </div>}
    {!expanded && <div className="gap-candidate-summary"><span><FileText size={13} aria-hidden="true" />{validEvidence.length} 条有效原文</span><span><BookOpen size={13} aria-hidden="true" />{linkedPapers.length} 篇关联论文</span>{gap.nextStep && <span className="gap-summary-next">下一步已记录</span>}</div>}
  </article>;
}

function GapLayerField({ field, value, editing, onChange, id }: { field: { key: GapEditableKey; label: string; hint: string }; value: string; editing: boolean; onChange: (value: string) => void; id: string }) {
  return <section className={`gap-layer gap-layer-${field.key}`}><div className="gap-layer-heading"><span className="gap-layer-label">{field.label}</span>{!value.trim() && <span className="gap-field-pending">待补</span>}</div>{editing ? <><label className="analysis-visually-hidden" htmlFor={id}>{field.label}</label><textarea id={id} value={value} onChange={(event) => onChange(event.target.value)} rows={3} placeholder={field.hint} /></> : <p>{value || field.hint}</p>}</section>;
}

function GapEvidencePanel({ gap, project, boundEvidence, validEvidence, onOpenPdf, onToggleEvidence }: { gap: GapCandidate; project: Project; boundEvidence: Evidence[]; validEvidence: Evidence[]; onOpenPdf: (paper: Paper, page?: number) => void; onToggleEvidence: (evidenceId: string, checked: boolean) => void }) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const boundIds = new Set(gap.evidenceIds);
  const available = useMemo(() => project.evidences.filter((evidence) => {
    if (!isLocatedEvidence(evidence, project.papers)) return false;
    const paper = project.papers.find((candidate) => candidate.id === evidence.paperId);
    return !needle || `${evidence.excerpt} ${evidence.label} ${paper?.title ?? ''}`.toLocaleLowerCase().includes(needle);
  }), [needle, project.evidences, project.papers]);
  return <section className="gap-evidence-panel" aria-labelledby={`gap-evidence-${gap.id}`}>
    <div className="gap-detail-heading"><div><span className="gap-layer-label">证据</span><h3 id={`gap-evidence-${gap.id}`}>原文证据绑定</h3></div><span>{validEvidence.length} 条有效</span></div>
    <div className="gap-evidence-search"><Search size={14} aria-hidden="true" /><label className="analysis-visually-hidden" htmlFor={`gap-evidence-search-${gap.id}`}>搜索可绑定证据</label><input id={`gap-evidence-search-${gap.id}`} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索摘录、标签或论文" />{query && <button type="button" className="analysis-clear-button" aria-label="清除证据搜索" title="清除搜索" onClick={() => setQuery('')}><X size={13} /></button>}</div>
    <div className="gap-bound-evidence-list">{boundEvidence.length ? boundEvidence.map((evidence) => { const paper = project.papers.find((candidate) => candidate.id === evidence.paperId); return <div className={`gap-bound-evidence ${isLocatedEvidence(evidence, project.papers) ? '' : 'is-invalid'}`} key={evidence.id}><EvidenceReference evidence={evidence} paper={paper} onOpenPdf={onOpenPdf} compact actions={<button className="analysis-mini-button analysis-mini-button-danger" type="button" onClick={() => onToggleEvidence(evidence.id, false)} title="解除这条证据与缺口的绑定"><Trash2 size={12} aria-hidden="true" />解除绑定</button>} />{!isLocatedEvidence(evidence, project.papers) && <small>这条记录不再满足有效原文定位条件，不能用于人工复核。</small>}</div>; }) : <p className="gap-evidence-empty">还没有绑定证据。</p>}</div>
    <div className="gap-available-evidence"><div className="gap-available-evidence-head"><strong>可绑定证据</strong><span>{available.filter((evidence) => !boundIds.has(evidence.id)).length} 条</span></div>{available.filter((evidence) => !boundIds.has(evidence.id)).slice(0, 18).map((evidence) => { const paper = project.papers.find((candidate) => candidate.id === evidence.paperId); return <label className="gap-available-evidence-row" key={evidence.id}><input type="checkbox" checked={false} onChange={() => onToggleEvidence(evidence.id, true)} /><span><strong>{paper ? shortPaperTitle(paper, 40) : '论文已移除'} · p.{evidence.page ?? '—'}</strong><small>{evidence.excerpt}</small></span></label>; })}{!available.filter((evidence) => !boundIds.has(evidence.id)).length && <p className="gap-evidence-empty">没有匹配的可绑定有效原文证据。</p>}</div>
  </section>;
}
