import type { NavId, Paper, Project } from '../types';
import type { AnalysisReport } from './literature-analysis';

export function navigationTarget(page: NavId): { page: NavId; legacy?: 'gaps' } {
  return page === 'gaps' ? { page: 'analysis', legacy: 'gaps' } : { page };
}

export function reportSelection(project: Project, selection: readonly string[] | undefined = project.analysisReportSelection): string[] {
  const ids = selection ?? project.analysisReport?.paperIds ?? [];
  return [...new Set(ids)].filter(id => project.papers.some(paper => paper.id === id));
}

export function samePaperSelection(left: readonly string[], right: readonly string[]): boolean {
  return JSON.stringify([...new Set(left)].sort()) === JSON.stringify([...new Set(right)].sort());
}

export function reportInputSignature(project: Project, ids: readonly string[]): string {
  const keys = ['title', 'titleOriginal', 'authors', 'year', 'venue', 'doi', 'source', 'sourceUrl', 'abstract', 'citationCount', 'citationCountDate', 'publicationDate', 'workType', 'issn', 'issnL', 'metadataStatus', 'metadataCheck', 'journalIndexes', 'journalQuartiles', 'fileHash', 'fullTextStatus'] as const;
  const papers = [...new Set(ids)].sort().map(id => {
    const paper = project.papers.find(item => item.id === id);
    return paper ? { id, ...Object.fromEntries(keys.map(key => [key, paper[key]])) } : { id, missing: true };
  });
  return JSON.stringify({ id: project.id, name: project.name, focus: project.focus, papers });
}

export function canCommitReport(report: AnalysisReport, project: Project | undefined, activeProjectId: string, selectedIds: readonly string[], signal: AbortSignal): project is Project {
  return !signal.aborted && !!project && project.id === activeProjectId && report.projectId === project.id
    && samePaperSelection(report.paperIds, selectedIds) && samePaperSelection(reportSelection(project), selectedIds);
}

export function readerPaperChanges(changes: Partial<Paper>, paperId: string): Partial<Paper> {
  const next: Partial<Paper> = {};
  if (Object.prototype.hasOwnProperty.call(changes, 'notes')) {
    if (typeof changes.notes !== 'string') throw new Error('个人笔记格式无效。');
    next.notes = changes.notes;
  }
  if (Object.prototype.hasOwnProperty.call(changes, 'annotations')) {
    if (!Array.isArray(changes.annotations) || changes.annotations.some(item => !item || item.anchor?.paperId !== paperId)) throw new Error('批注不属于当前论文。');
    next.annotations = changes.annotations;
  }
  if (Object.prototype.hasOwnProperty.call(changes, 'readingCard')) {
    const card = changes.readingCard;
    if (card && (card.paperId !== paperId || !Array.isArray(card.evidence) || card.evidence.some(item => item.anchor?.paperId !== paperId))) throw new Error('精读卡不属于当前论文。');
    next.readingCard = card;
  }
  return next;
}
