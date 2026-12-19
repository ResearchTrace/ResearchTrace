import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  BookOpen, ChevronDown, CircleAlert, Clock3, Download, FileJson, FileText,
  Layers3, LoaderCircle, Search, ShieldCheck, Sparkles, Square, Waypoints,
} from 'lucide-react';
import type { Paper, Project } from '../types';
import {
  ANALYSIS_MISSING, ANALYSIS_UNAVAILABLE,
  inspectAnalysisMaterials, isAnalysisReportStale, reportCitationStatus, validateReportSnapshot,
  type AnalysisCitation, type AnalysisMaterialSummary, type AnalysisPaperSnapshot, type AnalysisReport,
} from '../lib/literature-analysis';
import './LiteratureAnalysisPage.css';

export interface LiteratureAnalysisPageProps {
  project: Project;
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  report?: AnalysisReport;
  busy: boolean;
  llmReady: boolean;
  activity?: { status: string; message: string };
  onGenerate: (local: boolean) => void;
  onStop: () => void;
  onOpenPdf: (paper: Paper, page?: number) => void;
  onExportWord: () => void;
  onExportJson: () => void;
  legacyContent?: ReactNode;
  legacyOpen?: boolean;
}

type SnapshotState = 'checking' | 'current' | 'stale';
const MATERIAL_LABELS = { fulltext: '已保存分页全文', abstract: '仅摘要', unavailable: '无可用材料' } as const;
const INSIGHT_LABELS = { commonality: '共同主题', difference: '方法差异', check: '待验证问题' } as const;

export function LiteratureAnalysisPage({
  project, selectedIds, onSelectionChange, report, busy, llmReady, activity,
  onGenerate, onStop, onOpenPdf, onExportWord, onExportJson, legacyContent, legacyOpen,
}: LiteratureAnalysisPageProps) {
  const [query, setQuery] = useState('');
  const [materials, setMaterials] = useState<readonly AnalysisMaterialSummary[]>([]);
  const [materialLoading, setMaterialLoading] = useState(true);
  const [snapshotState, setSnapshotState] = useState<SnapshotState>('checking');
  const savedReport = useMemo(() => report && validateReportSnapshot(report) ? report : undefined, [report]);
  const selected = useMemo(() => [...new Set(selectedIds)].filter((id) => project.papers.some((paper) => paper.id === id)), [selectedIds, project.papers]);
  const selectionKey = JSON.stringify([...selected].sort());
  const materialById = useMemo(() => new Map(materials.map((material) => [material.paperId, material])), [materials]);

  useEffect(() => {
    const controller = new AbortController();
    setMaterialLoading(true);
    void inspectAnalysisMaterials(project.papers, { signal: controller.signal }).then((summaries) => {
      if (controller.signal.aborted) return;
      setMaterials(summaries);
      setMaterialLoading(false);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setMaterials([]);
      setMaterialLoading(false);
    });
    return () => controller.abort();
  }, [project.papers]);

  useEffect(() => {
    if (!savedReport) return;
    const controller = new AbortController();
    setSnapshotState('checking');
    void isAnalysisReportStale(savedReport, project, JSON.parse(selectionKey) as string[], { signal: controller.signal }).then((stale) => {
      if (!controller.signal.aborted) setSnapshotState(stale ? 'stale' : 'current');
    }).catch(() => { if (!controller.signal.aborted) setSnapshotState('stale'); });
    return () => controller.abort();
  }, [savedReport, project, selectionKey]);

  const selectedMaterials = selected.map((id) => materialById.get(id));
  const materialCount = selectedMaterials.filter((material) => material && material.materialStatus !== 'unavailable').length;
  const fulltextCount = selectedMaterials.filter((material) => material?.materialStatus === 'fulltext').length;
  const abstractCount = selectedMaterials.filter((material) => material?.materialStatus === 'abstract').length;
  const validRange = selected.length >= 2 && selected.length <= 5;
  const canGenerate = validRange && materialCount >= 2 && !materialLoading;
  const needle = query.trim().toLocaleLowerCase();
  const visiblePapers = project.papers.filter((paper) => !needle || `${paper.title} ${paper.titleOriginal ?? ''} ${paper.authors.join(' ')} ${paper.year ?? ''}`.toLocaleLowerCase().includes(needle));
  const selectedChanged = Boolean(savedReport) && JSON.stringify([...savedReport!.paperIds].sort()) !== selectionKey;
  const stale = selectedChanged || snapshotState === 'stale';
  const generationHint = materialLoading ? '正在核对已保存材料' : !validRange ? '请选择 2–5 篇论文' : materialCount < 2 ? '至少两篇论文需要有可用的全文或摘要' : '按当前选集生成一份新的报告快照';

  const togglePaper = (id: string, checked: boolean) => {
    if (busy) return;
    const next = checked ? [...new Set([...selected, id])] : selected.filter((item) => item !== id);
    if (next.length <= 5) onSelectionChange(next);
  };

  return <div className="literature-analysis-page">
    <header className="lap-hero">
      <div className="lap-hero-copy">
        <span className="lap-kicker">STAGE 02 · LITERATURE ANALYSIS</span>
        <h1>文献分析报告</h1>
        <p>选取 2–5 篇论文，从六个固定维度比较研究内容。每条保留的分析都附有已发送材料中的连续原文，便于逐项核对。</p>
      </div>
      <div className="lap-hero-mark" aria-hidden="true"><Layers3 size={28} /><span>06 <small>个比较维度</small></span></div>
    </header>

    {(busy || activity) && <div className={`lap-activity ${activity?.status === 'failed' ? 'lap-warning' : ''}`} role="status" aria-live="polite">
      {busy ? <LoaderCircle size={17} className="lap-spinner" aria-hidden="true" /> : <CircleAlert size={17} aria-hidden="true" />}
      <span>{activity?.message || '正在读取材料并生成报告，已保存的报告仍可查看和导出。'}</span>
      {busy && <button className="lap-button lap-button-quiet" type="button" onClick={onStop}><Square size={12} aria-hidden="true" />停止生成</button>}
    </div>}

    <section className="lap-selection" aria-labelledby="lap-selection-title">
      <div className="lap-section-heading">
        <div><span className="lap-kicker">SELECT PAPERS</span><h2 id="lap-selection-title">本次分析范围</h2></div>
        <span className={`lap-count ${validRange ? '' : 'is-pending'}`}>{selected.length} / 5 篇 <small>至少 2 篇</small></span>
      </div>
      <div className="lap-selection-layout">
        <div className="lap-paper-picker">
          <label className="lap-search"><Search size={15} aria-hidden="true" /><span className="lap-visually-hidden">搜索课题中的论文</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索全部课题论文、作者或年份" /></label>
          <div className="lap-paper-list" role="group" aria-label="选择 2 至 5 篇分析论文">
            {visiblePapers.map((paper) => {
              const checked = selected.includes(paper.id);
              const material = materialById.get(paper.id);
              const label = materialLoading ? '材料核对中' : material ? MATERIAL_LABELS[material.materialStatus] : '无可用材料';
              return <label className={`lap-paper-option ${checked ? 'is-selected' : ''}`} key={paper.id}>
                <input type="checkbox" checked={checked} disabled={busy || !checked && selected.length >= 5} onChange={(event) => togglePaper(paper.id, event.target.checked)} />
                <span className="lap-paper-option-copy"><strong>{paper.title || '未命名论文'}</strong><small>{paper.authors.slice(0, 3).join('、') || '作者未记录'}{paper.authors.length > 3 ? ' 等' : ''}{paper.year ? ` · ${paper.year}` : ''}</small></span>
                <span className={`lap-material-chip is-${materialLoading ? 'loading' : material?.materialStatus ?? 'unavailable'}`} title={material?.materialNote}>{label}</span>
              </label>;
            })}
            {!visiblePapers.length && <p className="lap-picker-empty">{project.papers.length ? '没有匹配的论文，清除搜索后可查看全部文献。' : '当前课题尚未收录论文。导入全文或补充摘要后，即可在这里选择。'}</p>}
          </div>
          <span className="lap-picker-foot">显示 {visiblePapers.length} / {project.papers.length} 篇课题论文。达到 5 篇后，先取消一篇再调整选集。</span>
        </div>
        <aside className="lap-scope">
          <span className="lap-scope-label">材料覆盖</span>
          <div className="lap-coverage"><div><strong>{materialLoading ? '—' : fulltextCount}</strong><span>分页全文</span></div><div><strong>{materialLoading ? '—' : abstractCount}</strong><span>仅摘要</span></div><div><strong>{materialLoading ? '—' : selected.length - materialCount}</strong><span>无可用材料</span></div></div>
          <p>优先使用已保存且文件指纹一致的分页全文，其次使用明确标注的摘要。至少两篇有可用材料才能生成。</p>
          <p className="lap-budget-note">最多约 14,000 tokens，包含来源标记。长文从开头、中部和末尾抽样，未发送部分不参与引文校验。</p>
          <div className="lap-generate-actions">
            <button className="lap-button lap-button-primary" type="button" disabled={busy || !canGenerate || !llmReady} title={!llmReady ? '模型未连接，可使用本地规则摘录' : generationHint} onClick={() => onGenerate(false)}><Sparkles size={15} aria-hidden="true" />生成分析报告</button>
            <button className="lap-button lap-button-outline" type="button" disabled={busy || !canGenerate} title={generationHint} onClick={() => onGenerate(true)}><FileText size={15} aria-hidden="true" />本地规则摘录</button>
          </div>
          <span className="lap-generation-hint" role="status">{busy ? '任务进行中，停止后可重新生成。' : !canGenerate ? generationHint : !llmReady ? '模型未连接，本地规则仍可使用。' : '生成后保存为独立报告快照。'}</span>
        </aside>
      </div>
    </section>

    <div className="lap-provenance-note"><ShieldCheck size={16} aria-hidden="true" /><span>已定位引文表示原文匹配通过。分析结论、比较条件和语义支持均未经自动核验，请结合全文人工复核。</span></div>

    <section className="lap-report" aria-labelledby="lap-report-title">
      <header className="lap-report-heading">
        <div><span className="lap-kicker">SAVED REPORT</span><h2 id="lap-report-title">已保存的分析报告</h2></div>
        <div className="lap-export-actions">
          <button className="lap-button lap-button-outline" type="button" disabled={!savedReport} onClick={onExportWord} title="导出已保存报告的 Word 文件"><Download size={14} aria-hidden="true" />导出 Word</button>
          <button className="lap-button lap-button-outline" type="button" disabled={!savedReport} onClick={onExportJson} title="导出已保存报告快照，包含来源与引文"><FileJson size={14} aria-hidden="true" />导出 JSON</button>
        </div>
      </header>
      {report && !savedReport && <div className="lap-warning" role="alert"><CircleAlert size={16} aria-hidden="true" /><span>已保存报告未通过快照结构或引文检查。请重新生成，当前记录不能导出。</span></div>}
      {savedReport ? <>
        <div className="lap-report-meta">
          <span className={`lap-mode is-${savedReport.mode}`}>{savedReport.mode === 'local' ? '本地规则摘录' : '模型辅助分析'}</span>
          <span><BookOpen size={14} aria-hidden="true" />报告范围 {savedReport.paperIds.length} 篇论文</span>
          <span><Clock3 size={14} aria-hidden="true" /><time dateTime={savedReport.generatedAt}>{new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(savedReport.generatedAt))}</time></span>
          <span>输入约 {savedReport.usedTokens.toLocaleString('zh-CN')} tokens{savedReport.truncated ? ' · 含抽样片段' : ''}</span>
        </div>
        {stale ? <div className="lap-warning" role="status"><CircleAlert size={16} aria-hidden="true" /><span>当前选集、书目信息或可用材料与生成时的快照不一致。下方仍显示原报告，Word 和 JSON 导出也使用这份已保存快照。重新生成后才会更新报告。</span></div> : snapshotState === 'checking' ? <p className="lap-snapshot-status" role="status">正在将当前选集和已保存材料与报告快照比对…</p> : <p className="lap-snapshot-status">当前选集和可用材料与这份报告的输入快照一致。</p>}
        <p className="lap-report-note">{savedReport.note}</p>
        <details className="lap-bibliography" open>
          <summary>报告论文与材料范围 <ChevronDown size={14} aria-hidden="true" /></summary>
          <ol>{savedReport.papers.map((paper, index) => <li key={paper.paperId}>
            <span className="lap-paper-number">{String(index + 1).padStart(2, '0')}</span>
            <div><strong>{paper.title || '未命名论文'}</strong>{bibliographyLines(paper).map((line, lineIndex) => <p key={lineIndex}>{line}</p>)}<small>{paper.materialNote}{paper.sampled ? ' 已抽样，仅覆盖保存的发送片段。' : ''}</small></div>
            <span className={`lap-material-chip is-${paper.materialStatus}`}>{MATERIAL_LABELS[paper.materialStatus]}</span>
          </li>)}</ol>
        </details>
        <div className="lap-subheading"><div><span className="lap-kicker">COMPARISON MATRIX</span><h3>六维文献比较</h3></div><span>每个单元格可展开原文出处</span></div>
        <div className="lap-matrix-scroll" role="region" aria-label="可横向滚动的六维文献比较矩阵" tabIndex={0}>
          <table className="lap-matrix">
            <caption className="lap-visually-hidden">已保存报告中的研究问题、方法、数据集、评价指标、结果和局限比较</caption>
            <thead><tr><th scope="col">分析维度</th>{savedReport.papers.map((paper, index) => <th scope="col" key={paper.paperId}><span>论文 {String(index + 1).padStart(2, '0')}</span><strong>{paper.title || '未命名论文'}</strong><small>{MATERIAL_LABELS[paper.materialStatus]}</small></th>)}</tr></thead>
            <tbody>{savedReport.dimensions.map((dimension) => <tr key={dimension.key}><th scope="row">{dimension.label}</th>{savedReport.papers.map((paper) => {
              const cell = savedReport.matrix.find((row) => row.paperId === paper.paperId)!.cells[dimension.key];
              const missing = cell.text === ANALYSIS_MISSING || cell.text === ANALYSIS_UNAVAILABLE;
              return <td key={paper.paperId} className={missing ? 'is-missing' : ''}><p>{cell.text}</p>{cell.citations.length > 0 && <ReportCitations report={savedReport} citations={cell.citations} project={project} onOpenPdf={onOpenPdf} />}</td>;
            })}</tr>)}</tbody>
          </table>
        </div>
        <div className="lap-subheading"><div><span className="lap-kicker">CROSS-PAPER NOTES</span><h3>跨论文分析</h3></div><span>语义支持待人工核对</span></div>
        {savedReport.insights.length > 0 ? <div className="lap-insights">{savedReport.insights.map((insight) => <article key={insight.id} className="lap-insight"><header><span className={`lap-insight-kind is-${insight.kind}`}><Waypoints size={13} aria-hidden="true" />{INSIGHT_LABELS[insight.kind]}</span><small>{insight.paperIds.length} 篇论文的原文匹配通过 · 语义未核验</small></header><p>{insight.statement}</p><ReportCitations report={savedReport} citations={insight.citations} project={project} onOpenPdf={onOpenPdf} /></article>)}</div> : <div className="lap-no-insights"><Waypoints size={20} aria-hidden="true" /><p>{savedReport.mode === 'local' ? '本地规则只整理逐字摘录，不生成跨论文共同点、差异或新发现。可结合上方矩阵逐项核对。' : '没有保留满足至少两篇不同论文有效引文要求的跨论文条目。'}</p></div>}
        <section className="lap-comparability" aria-labelledby="lap-comparability-title"><ShieldCheck size={18} aria-hidden="true" /><div><h3 id="lap-comparability-title">比较边界与复核提示</h3><p>{savedReport.comparabilityNote}</p></div></section>
        <details className="lap-sources"><summary>查看完整发送片段与文件指纹 <ChevronDown size={14} aria-hidden="true" /></summary>{savedReport.papers.map((paper) => <section key={paper.paperId}><h3>{paper.title || '未命名论文'}</h3>{paper.sources.length ? paper.sources.map((source) => <details key={source.key} className="lap-source"><summary><span>{source.key} · {source.kind === 'fulltext' ? `全文第 ${source.page} 页` : '摘要'}{source.paragraph ? ` · 第 ${source.paragraph} 段` : ''}</span><ChevronDown size={13} aria-hidden="true" /></summary><p>{source.text}</p><dl><dt>文本 SHA-256</dt><dd>{source.textHash}</dd>{source.fileHash && <><dt>文件指纹</dt><dd>{source.fileHash}</dd></>}</dl></details>) : <p className="lap-missing-copy">无可用材料，未向模型发送正文或摘要。</p>}</section>)}</details>
        <footer className="lap-report-footer"><span>报告 ID {savedReport.id}</span><span title={savedReport.inputFingerprint}>输入指纹 {savedReport.inputFingerprint.slice(0, 16)}…</span></footer>
      </> : !report && <div className="lap-empty-report"><span><FileText size={27} aria-hidden="true" /></span><h3>从一组可核对的论文开始</h3><p>选择 2–5 篇文献，确保其中至少两篇有已保存的分页全文或摘要，然后生成报告。报告会保留书目信息、发送片段与原文引文。</p></div>}
    </section>
    {legacyContent !== undefined && legacyContent !== null && <details className="lap-legacy" open={legacyOpen || undefined}><summary><span>旧版分析记录 <small>展开查看与维护已有内容</small></span><ChevronDown size={15} aria-hidden="true" /></summary><div>{legacyContent}</div></details>}
  </div>;
}

function bibliographyLines(paper: AnalysisPaperSnapshot): string[] {
  const sourceNames = { OpenAlex: 'OpenAlex', 'Local import': '本地导入', '手动录入': '手动录入' };
  const reviewNames = { verified: '元数据已核验', 'needs-review': '元数据待审核' };
  const lines = [
    [paper.authors.join('、') || '作者未记录', paper.year?.toString(), paper.venue, paper.doi ? `DOI ${paper.doi}` : undefined,
      paper.source ? `来源 ${sourceNames[paper.source]}` : undefined].filter(Boolean).join(' · '),
    [paper.citationCount !== undefined ? `引用 ${paper.citationCount} 次${paper.citationCountDate ? `（${paper.citationCountDate}）` : ''}` : undefined,
      paper.publicationDate ? `发表日期 ${paper.publicationDate}` : undefined, paper.workType ? `类型 ${paper.workType}` : undefined,
      paper.issn?.length ? `ISSN ${paper.issn.join(' / ')}` : undefined, paper.issnL ? `ISSN-L ${paper.issnL}` : undefined,
      paper.metadataStatus ? reviewNames[paper.metadataStatus] : undefined].filter(Boolean).join(' · '),
  ].filter(Boolean);
  if (paper.metadataCheck) {
    const { metadataCheck } = paper;
    lines.push(`审核记录 ${metadataCheck.status} · ${metadataCheck.provider ?? '提供方未记录'} · ${metadataCheck.checkedAt} · DOI ${metadataCheck.checks.doi ? '通过' : '未通过'} · 题名 ${metadataCheck.checks.title ? '通过' : '未通过'} · 作者 ${metadataCheck.checks.authors ? '通过' : '未通过'} · 年份 ${metadataCheck.checks.year ? '通过' : '未通过'}${metadataCheck.reasons.length ? ` · ${metadataCheck.reasons.join('；')}` : ''}`);
  }
  if (paper.journalIndexes?.length) lines.push(`期刊收录 ${paper.journalIndexes.map((entry) => `${entry.index} · ${entry.year} · ISSN ${entry.issn} · ${entry.source} ${entry.version}`).join('；')}`);
  if (paper.journalQuartiles?.length) lines.push(`期刊分区 ${paper.journalQuartiles.map((entry) => `${entry.system.toUpperCase()} Q${entry.quartile} · ${entry.year} · ${entry.category} · ISSN ${entry.issn} · ${entry.source} ${entry.version}`).join('；')}`);
  return lines;
}

function ReportCitations({ report, citations, project, onOpenPdf }: {
  report: AnalysisReport;
  citations: readonly AnalysisCitation[];
  project: Project;
  onOpenPdf: (paper: Paper, page?: number) => void;
}) {
  return <details className="lap-citations"><summary><BookOpen size={12} aria-hidden="true" />查看 {citations.length} 条原文出处 <ChevronDown size={12} aria-hidden="true" /></summary><div>{citations.map((citation, index) => {
    const status = reportCitationStatus(report, citation);
    const snapshot = report.papers.find((paper) => paper.paperId === citation.paperId);
    const source = snapshot?.sources.find((entry) => entry.key === citation.sourceKey);
    const currentPaper = project.papers.find((paper) => paper.id === citation.paperId);
    const currentHash = currentPaper?.fileHash?.trim().toLowerCase() || undefined;
    const canOpen = status === 'fulltext' && currentPaper && source?.fileHash === currentHash;
    return <figure key={`${citation.sourceKey}-${index}`}><figcaption><strong>{snapshot?.title || '报告中的论文'}</strong><span>{status === 'fulltext' ? `全文 · 第 ${source?.page} 页` : status === 'abstract' ? `仅摘要 · 第 ${source?.paragraph ?? 1} 段` : '引文校验未通过'} · 语义未核验</span></figcaption><blockquote>{citation.quote}</blockquote>{canOpen ? <button className="lap-citation-link" type="button" onClick={() => onOpenPdf(currentPaper, source?.page)}><BookOpen size={12} aria-hidden="true" />打开 PDF 第 {source?.page} 页</button> : status === 'fulltext' && <small className="lap-missing-copy">{!currentPaper ? '原论文已从当前课题移除，仍可查看报告保存的引文。' : '当前文件指纹与报告不一致，保留快照引文供核对。'}</small>}</figure>;
  })}</div></details>;
}
