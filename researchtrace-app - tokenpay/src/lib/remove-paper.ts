import type { Project, OutlineNode, AnalysisInputSnapshot } from '../types';

export function removePaper(project: Project, id: string): Project {
  if (!project.papers.some(p => p.id === id)) throw new Error('文献已不在当前课题中。');
  const removed = new Set(project.evidences.filter(e => e.paperId === id).map(e => e.id));
  const papers = (ids: readonly string[]) => ids.filter(item => item !== id);
  const evidence = (ids: readonly string[]) => ids.filter(item => !removed.has(item));
  const affected = (snapshot?: AnalysisInputSnapshot) => snapshot &&
    (snapshot.paperIds.includes(id) || snapshot.selectionIds?.includes(id) || snapshot.evidenceIds.some(item => removed.has(item)));
  const cleanOutline = (nodes: OutlineNode[]): OutlineNode[] => nodes.map(node => {
    const evidenceIds = evidence(node.evidenceIds);
    return evidenceIds.length === node.evidenceIds.length ? node : { ...node, evidenceIds, status: 'needs-evidence' };
  });
  const comparisons = { ...project.comparisons };
  delete comparisons[id];
  const sources = { ...project.comparisonSources };
  delete sources[id];
  for (const [key, row] of Object.entries(sources)) {
    const copy = { ...row };
    for (const field of Object.keys(copy) as (keyof typeof copy)[]) {
      const cell = copy[field];
      if (!cell || typeof cell === 'string') continue;
      if (cell.paperId === id || (cell.evidenceId && removed.has(cell.evidenceId))) delete copy[field];
      else if (affected(cell.inputSnapshot)) copy[field] = { ...cell, inputSnapshot: undefined, reviewStatus: 'pending' };
    }
    sources[key] = copy;
  }
  const synthesis = project.comparisonSynthesis;
  return {
    ...project, updatedAt: new Date().toISOString(),
    papers: project.papers.filter(p => p.id !== id), evidences: project.evidences.filter(e => e.paperId !== id),
    comparisons, comparisonSources: sources,
    directions: project.directions?.map(d => ({ ...d, paperIds: papers(d.paperIds) })),
    analysisSelection: project.analysisSelection && papers(project.analysisSelection),
    analysisReportSelection: papers(project.analysisReportSelection ?? project.analysisReport?.paperIds ?? []),
    analysisReport: project.analysisReport?.paperIds.includes(id) ? undefined : project.analysisReport,
    comparisonSynthesis: affected(synthesis?.inputSnapshot) || synthesis?.items.some(i => i.paperIds.includes(id) || i.evidenceIds.some(e => removed.has(e))) ? undefined : synthesis,
    workflow: project.workflow?.paperIds.includes(id) ? undefined : project.workflow,
    gaps: project.gaps.map(g => g.paperIds?.includes(id) || g.evidenceIds.some(e => removed.has(e)) || affected(g.inputSnapshot)
      ? { ...g, paperIds: g.paperIds && papers(g.paperIds), evidenceIds: evidence(g.evidenceIds), status: 'draft', reviewedAt: undefined, inputSnapshot: undefined } : g),
    outline: cleanOutline(project.outline), previousOutline: project.previousOutline && cleanOutline(project.previousOutline),
  };
}
