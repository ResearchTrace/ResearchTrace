import { createEmptyComparison } from '../types';
import type { AnalysisInputSnapshot, ComparisonCellSource, ComparisonFields, ComparisonSynthesis, Evidence, GapCandidate, Paper, Project } from '../types';

export const COMPARISON_DIMENSIONS: Array<{ key: keyof ComparisonFields; label: string }> = [
  { key: 'researchQuestion', label: '研究问题' },
  { key: 'method', label: '方法' },
  { key: 'sample', label: '样本 / 数据' },
  { key: 'conclusion', label: '主要结论' },
  { key: 'limitation', label: '局限' },
  { key: 'extension', label: '可延伸方向' },
];

const normalize = (text: string) => text.trim().replace(/\s+/g, ' ');
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

export function isLocatedEvidence(evidence: Evidence | undefined, papers: Paper[]): boolean {
  return !!evidence && evidence.status === 'fulltext' && Number.isInteger(evidence.page) && Number(evidence.page) > 0
    && !!evidence.excerpt.trim() && papers.some(paper => paper.id === evidence.paperId && paper.fullTextStatus === 'fulltext');
}

export function createAnalysisSnapshot(papers: Paper[], evidences: Evidence[], selectionIds?: string[]): AnalysisInputSnapshot {
  const paperIds = [...new Set(papers.map(paper => paper.id))].sort();
  const evidenceIds = [...new Set(evidences.filter(item => paperIds.includes(item.paperId)).map(item => item.id))].sort();
  const selectedIds = selectionIds === undefined ? undefined : [...new Set(selectionIds)].sort();
  const input = [
    selectedIds ?? null,
    paperIds.map(id => {
      const paper = papers.find(item => item.id === id)!;
      const review = paper.readingReview;
      return [id, paper.fileHash, paper.fullTextStatus, review ? [review.updatedAt, review.research_question, review.method,
        review.data, review.conclusion, review.innovation, review.limitations,
        review.evidence.map(item => [item.evidenceId, item.paperId, item.page, item.dimension, normalize(item.snippet)])] : null];
    }),
    evidenceIds.map(id => {
      const item = evidences.find(evidence => evidence.id === id)!;
      return [id, item.paperId, item.page, item.status, normalize(item.excerpt)];
    }),
  ];
  let hash = 2166136261;
  for (const character of JSON.stringify(input)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return { paperIds, evidenceIds, ...(selectedIds ? { selectionIds: selectedIds } : {}), fingerprint: (hash >>> 0).toString(16).padStart(8, '0') };
}

export function isAnalysisSnapshotStale(snapshot: AnalysisInputSnapshot | undefined, papers: Paper[], evidences: Evidence[], selectedPaperIds?: string[]): boolean {
  if (!snapshot) return false;
  if (snapshot.selectionIds && selectedPaperIds !== undefined) {
    const currentSelection = [...new Set(selectedPaperIds)].sort();
    if (currentSelection.length !== snapshot.selectionIds.length || currentSelection.some((id, index) => id !== snapshot.selectionIds?.[index])) return true;
  }
  const selected = papers.filter(paper => snapshot.paperIds.includes(paper.id));
  if (selected.length !== snapshot.paperIds.length) return true;
  const referenced = snapshot.evidenceIds.map(id => evidences.find(item => item.id === id));
  if (referenced.some(item => !item)) return true;
  const current = createAnalysisSnapshot(selected, referenced as Evidence[], snapshot.selectionIds);
  return !same(current, snapshot);
}

export function analysisSelection(project: Project): string[] {
  const ids = project.analysisSelection ?? project.papers.filter(paper => paper.fullTextStatus === 'fulltext').map(paper => paper.id);
  return [...new Set(ids)].filter(id => project.papers.some(paper => paper.id === id && paper.fullTextStatus === 'fulltext'));
}

export function comparisonSource(project: Project, paperId: string, key: keyof ComparisonFields): ComparisonCellSource | undefined {
  const value = project.comparisonSources?.[paperId]?.[key];
  if (!value) return undefined;
  if (typeof value === 'string') return { source: value === 'LLM' || value === '人工修订' ? value : '本地规则', paperId };
  if (value.reviewStatus === 'reviewed' && (!value.reviewedAt || !Number.isFinite(Date.parse(value.reviewedAt)))) {
    return { ...value, reviewStatus: 'pending', reviewedAt: undefined };
  }
  return value;
}

export function comparisonEvidence(project: Project, paperId: string, key: keyof ComparisonFields): Evidence | undefined {
  const source = comparisonSource(project, paperId, key);
  if (!source || source.paperId !== paperId || !source.evidenceId) return undefined;
  const evidence = project.evidences.find(item => item.id === source.evidenceId && item.paperId === paperId);
  if (!evidence || !isLocatedEvidence(evidence, project.papers) || evidence.page !== source.page
    || normalize(evidence.excerpt) !== normalize(source.snippet ?? '')) return undefined;
  return evidence;
}

function replaceSource(project: Project, paperId: string, key: keyof ComparisonFields, source: ComparisonCellSource): Project {
  return { ...project, comparisonSources: { ...project.comparisonSources,
    [paperId]: { ...project.comparisonSources?.[paperId], [key]: source } } };
}

export function editComparisonCell(project: Project, paperId: string, key: keyof ComparisonFields, value: string): Project {
  if (!project.papers.some(paper => paper.id === paperId)) return project;
  if (project.comparisons[paperId]?.[key] === value) return project;
  const previous = comparisonSource(project, paperId, key);
  const next = replaceSource(project, paperId, key, { ...previous, source: '人工修订', originSource: previous?.originSource ?? previous?.source,
    paperId, reviewStatus: 'pending', reviewedAt: undefined, editedAt: new Date().toISOString() });
  return { ...next, comparisons: { ...next.comparisons,
    [paperId]: { ...(next.comparisons[paperId] ?? createEmptyComparison()), [key]: value } } };
}

export function bindComparisonEvidence(project: Project, paperId: string, key: keyof ComparisonFields, evidenceId?: string, selectedPaperIds?: string[]): Project {
  const evidence = evidenceId ? project.evidences.find(item => item.id === evidenceId && item.paperId === paperId) : undefined;
  if (evidenceId && !isLocatedEvidence(evidence, project.papers)) return project;
  const previous = comparisonSource(project, paperId, key);
  return replaceSource(project, paperId, key, { ...previous, source: '人工修订', originSource: previous?.originSource ?? previous?.source, paperId,
    evidenceId: evidence?.id, page: evidence?.page, snippet: evidence?.excerpt, verificationNote: undefined,
    inputSnapshot: createAnalysisSnapshot(project.papers.filter(paper => paper.id === paperId), evidence ? [evidence] : [], selectedPaperIds),
    reviewStatus: 'pending', reviewedAt: undefined, editedAt: new Date().toISOString() });
}

export function reviewComparisonCell(project: Project, paperId: string, key: keyof ComparisonFields, reviewed: boolean, selectedPaperIds?: string[]): Project {
  const source = comparisonSource(project, paperId, key);
  const text = project.comparisons[paperId]?.[key]?.trim();
  const evidence = comparisonEvidence(project, paperId, key);
  if (!source || (reviewed && (!text || ['未报告', '待补证'].includes(text) || !evidence))) return project;
  return replaceSource(project, paperId, key, { ...source, reviewStatus: reviewed ? 'reviewed' : 'pending',
    ...(reviewed ? { inputSnapshot: createAnalysisSnapshot(project.papers.filter(paper => paper.id === paperId), evidence ? [evidence] : [], selectedPaperIds) } : {}),
    reviewedAt: reviewed ? new Date().toISOString() : undefined });
}

export function commitComparisonSynthesis(latest: Project, before: Project, result: ComparisonSynthesis, signal?: AbortSignal): Project {
  signal?.throwIfAborted();
  if (latest.id !== before.id) throw new Error('综合结果与当前课题不一致。');
  if (!same(latest.comparisonSynthesis, before.comparisonSynthesis)) throw new Error('综合结果已被修改，本次生成未覆盖较新的内容。');
  const currentSelection = latest.analysisSelection ?? latest.papers.filter(paper => paper.fullTextStatus === 'fulltext').map(paper => paper.id);
  if (isAnalysisSnapshotStale(result.inputSnapshot, latest.papers, latest.evidences, currentSelection)) throw new Error('分析期间输入已变化，请重新综合当前材料。');
  return { ...latest, comparisonSynthesis: result };
}

export function canReviewGap(project: Project, gap: GapCandidate): boolean {
  return [gap.statement, gap.importance, gap.feasibility, gap.risks, gap.counterEvidence, gap.nextStep].every(value => !!value?.trim())
    && gap.evidenceIds.length > 0 && gap.evidenceIds.every(id => {
      const item = project.evidences.find(evidence => evidence.id === id);
      return isLocatedEvidence(item, project.papers) && !!item && !!gap.paperIds?.includes(item.paperId);
    });
}

export function updateGapCandidate(project: Project, id: string, changes: Partial<GapCandidate>): Project {
  return { ...project, gaps: project.gaps.map(gap => {
    if (gap.id !== id) return gap;
    const next = { ...gap, ...changes, id: gap.id };
    if (changes.paperIds) {
      next.paperIds = [...new Set(changes.paperIds)].filter(paperId => project.papers.some(paper => paper.id === paperId));
      next.evidenceIds = next.evidenceIds.filter(evidenceId => project.evidences.some(item => item.id === evidenceId && next.paperIds?.includes(item.paperId)));
    }
    if (changes.evidenceIds) {
      next.evidenceIds = [...new Set(changes.evidenceIds)].filter(evidenceId => project.evidences.some(item => item.id === evidenceId && next.paperIds?.includes(item.paperId) && isLocatedEvidence(item, project.papers)));
    }
    const edited = (['statement', 'importance', 'feasibility', 'risks', 'counterEvidence', 'nextStep', 'paperIds', 'evidenceIds'] as const)
      .some(key => !same(gap[key], next[key]));
    if (edited) {
      next.status = 'draft';
      next.reviewedAt = undefined;
      next.generatedSource = '人工修订';
      if (changes.evidenceIds || changes.paperIds) {
        const currentSelection = project.analysisSelection ?? project.papers.filter(paper => paper.fullTextStatus === 'fulltext').map(paper => paper.id);
        next.inputSnapshot = createAnalysisSnapshot(project.papers.filter(paper => next.paperIds?.includes(paper.id)),
          project.evidences.filter(item => next.evidenceIds.includes(item.id)), currentSelection);
      }
    } else if (changes.status === 'reviewed') {
      if (!canReviewGap(project, next)) return gap;
      next.reviewedAt = new Date().toISOString();
      const currentSelection = project.analysisSelection ?? project.papers.filter(paper => paper.fullTextStatus === 'fulltext').map(paper => paper.id);
      next.inputSnapshot = createAnalysisSnapshot(project.papers.filter(paper => next.paperIds?.includes(paper.id)),
        project.evidences.filter(item => next.evidenceIds.includes(item.id)), currentSelection);
    } else if (changes.status === 'draft') next.reviewedAt = undefined;
    return next;
  }) };
}
