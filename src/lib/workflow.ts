import { createId, type Project, type ResearchMode, type WorkflowState } from '../types';
import { applyReview, buildLocalReview, createPaperReview, readLocalPdfPages, REVIEW_BUDGET } from './review';
import { applyComparison, applyGaps, combinedMode, generateComparison, generateResearchGaps, generateResearchOutline, type PageMap, type Reviews } from './synthesis';

export { generateComparison, generateResearchGaps, generateResearchOutline } from './synthesis';
export const stageLabels = { reading: '精读', comparison: '对比', gaps: '缺口', outline: '大纲' };
export type Stage = WorkflowState['stage'];
export type Task = Stage | 'all';

export function progressPercent(flow: WorkflowState) {
  if (flow.status === 'completed') return 100;
  if (flow.stage === 'reading') return Math.floor(25 * flow.completedPaperIds.length / Math.max(1, flow.paperIds.length));
  return { comparison: 25, gaps: 50, outline: 75 }[flow.stage];
}

function sameSelection(a: string[], b: string[]) {
  return a.length === b.length && a.every(id => b.includes(id));
}

export interface RunOptions {
  task?: Task;
  local?: boolean;
  signal?: AbortSignal;
  resume?: boolean;
  readPages?: typeof readLocalPdfPages;
}

// A checkpoint's stage is always the NEXT operation, unless status is completed.
// Only committed stage outputs affect provenance. Connectivity is never an output source.
export async function runAnalysis(project: Project, ids: string[], save: (next: Project) => Promise<void> | void, options: RunOptions = {}) {
  const { task = 'all', signal, local = false, readPages = readLocalPdfPages } = options;
  const selectedIds = [...new Set(ids)];
  const papers = selectedIds.map(id => project.papers.find(p => p.id === id));
  if (!papers.length || papers.some(p => p?.fullTextStatus !== 'fulltext')) throw new Error('请先选择有本地 PDF 的论文。');
  const previous = options.resume ? project.workflow : undefined;
  if (previous && (!sameSelection(previous.paperIds, selectedIds) || previous.status === 'completed')) throw new Error('断点与所选论文不一致。');
  const all = task === 'all';
  const completed = new Set(previous?.completedPaperIds.filter(id => papers.some(p => p?.id === id && p.readingReview)));
  const modes = { ...previous?.stageModes };
  let stage: Stage = previous && completed.size === selectedIds.length ? previous.stage : 'reading';
  let current = project;
  const flowId = previous?.id ?? createId('workflow');
  const pages: PageMap = {};
  const reviews: Reviews = {};
  const checkpoint = async (message: string, status: WorkflowState['status'] = 'running') => {
    const updatedAt = new Date().toISOString();
    const workflow: WorkflowState = { id: flowId, status, stage, paperIds: selectedIds,
      completedPaperIds: [...completed], mode: combinedMode(Object.values(modes)),
      stageModes: { ...modes }, message, updatedAt };
    current = { ...current, updatedAt, ...(all ? { workflow } : {}) };
    await save(current);
  };
  try {
    if (all) await checkpoint(previous ? `继续${stageLabels[stage]}` : '逐篇核对 PDF 原文');
    for (const id of selectedIds) {
      signal?.throwIfAborted();
      const paper = current.papers.find(p => p.id === id)!;
      const pageList = await readPages(id, signal);
      signal?.throwIfAborted();
      if (!pageList.some(p => p.text?.trim())) throw new Error(`「${paper.title}」未提取到文字，请先做 OCR。`);
      pages[id] = pageList;
      // Explicit single-paper review always recomputes. A resumed run never repeats a completed paper.
      const reuse = paper.readingReview && (completed.has(id) || (!all && task !== 'reading' && (local || paper.readingReview.mode === 'llm')));
      if (reuse && paper.readingReview) {
        reviews[id] = paper.readingReview;
        continue;
      }
      const review = local ? buildLocalReview(paper, pageList) : await createPaperReview(paper, pageList, REVIEW_BUDGET, signal);
      signal?.throwIfAborted();
      current = applyReview(current, paper, review, pageList);
      reviews[id] = current.papers.find(item => item.id === id)!.readingReview!;
      completed.add(id);
      modes.reading = combinedMode(current.papers.flatMap(p => completed.has(p.id) && p.readingReview ? [p.readingReview.mode] : []));
      await checkpoint(`精读 ${completed.size}/${selectedIds.length} · ${paper.title.slice(0, 75)}`);
    }
    const selected = current.papers.filter(paper => selectedIds.includes(paper.id));
    if (task === 'reading') return current;
    if (all && stage === 'reading') {
      stage = 'comparison';
      await checkpoint('正在核对六维对比表');
    }
    if (task === 'comparison' || (all && stage === 'comparison')) {
      signal?.throwIfAborted();
      const result = await generateComparison(selectedIds, selected, reviews, pages, current.evidences, signal, local);
      signal?.throwIfAborted();
      current = applyComparison(current, result);
      modes.comparison = result.mode;
      stage = 'gaps';
      await checkpoint('对比完成，正在核对研究局限');
    }
    if (task === 'gaps' || (all && stage === 'gaps')) {
      signal?.throwIfAborted();
      const result = await generateResearchGaps(selected, reviews, current.evidences, signal, local);
      signal?.throwIfAborted();
      current = applyGaps(current, result.cards, result.mode, selectedIds);
      modes.gaps = result.mode;
      stage = 'outline';
      await checkpoint('缺口候选已保存，正在整理开题大纲');
    }
    if (task === 'outline' || (all && stage === 'outline')) {
      signal?.throwIfAborted();
      const result = await generateResearchOutline(selected, reviews, current.evidences, current.focus, signal, local, current.gaps);
      signal?.throwIfAborted();
      current = { ...current, previousOutline: current.outline, outline: result.nodes, lastGenerationMode: result.mode };
      modes.outline = result.mode;
      await checkpoint('精读、对比、缺口与开题大纲已保存。', 'completed');
    }
    return current;
  } catch (error) {
    if (all) await checkpoint(signal?.aborted ? '已暂停，可从上次完成的位置继续。' : '任务未完成，请检查全文或本地存储后继续。', signal?.aborted ? 'paused' : 'failed');
    throw error;
  }
}

// Keep the public entry point used by the workbench and the acceptance runner.
export function runProjectWorkflow(project: Project, ids: string[], onStage: (state: WorkflowState, project: Project) => Promise<void> | void,
  signal?: AbortSignal, initialMode: ResearchMode = 'local', forceLocal = false, readPages = readLocalPdfPages) {
  const resume = !!project.workflow && ['paused', 'failed'].includes(project.workflow.status) && sameSelection(ids, project.workflow.paperIds);
  return runAnalysis(project, ids, next => onStage(next.workflow!, next), { signal, local: forceLocal || initialMode === 'local', readPages, resume });
}
