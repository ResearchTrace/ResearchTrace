import type { ComparisonCellSource, ComparisonFields, GapCandidate, OutlineNode, Paper, Project, StageMode } from '../types';
import { combinedMode } from './synthesis';
import type { Task } from './workflow';

const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

function mergeItems<T extends { id: string }>(latest: T[], before: T[], next: T[]): T[] {
  const previous = new Map(before.map(item => [item.id, item]));
  const generated = new Map(next.map(item => [item.id, item]));
  const merged = latest.flatMap(item => {
    const old = previous.get(item.id);
    if (!old || !equal(item, old)) return [item];
    const replacement = generated.get(item.id);
    return replacement ? [replacement] : [];
  });
  const ids = new Set(merged.map(item => item.id));
  return [...merged, ...next.filter(item => !previous.has(item.id) && !ids.has(item.id))];
}

// Apply a checkpoint's changes without replacing edits made since the previous checkpoint.
export function mergeAnalysisUpdate(latest: Project, before: Project, next: Project): Project {
  if (latest.id !== before.id || before.id !== next.id) throw new Error('分析结果与课题不一致。');
  const updatedPapers = new Map(next.papers.map(paper => [paper.id, paper]));
  const oldPapers = new Map(before.papers.map(paper => [paper.id, paper]));
  const papers: Paper[] = latest.papers.map(paper => {
    const previous = oldPapers.get(paper.id), generated = updatedPapers.get(paper.id);
    if (!previous || !generated || equal(previous.readingReview, generated.readingReview)) return paper;
    if (!equal(paper.readingReview, previous.readingReview)) return paper;
    return { ...paper, readingReview: generated.readingReview,
      readingStatus: paper.readingStatus === previous.readingStatus ? generated.readingStatus : paper.readingStatus };
  });
  const comparisons = { ...latest.comparisons };
  const comparisonSources = { ...latest.comparisonSources };
  for (const [id, fields] of Object.entries(next.comparisons)) {
    if (!papers.some(paper => paper.id === id)) continue;
    const values = { ...comparisons[id] };
    const sources = { ...comparisonSources[id] };
    for (const key of Object.keys(fields) as Array<keyof ComparisonFields>) {
      const previous = before.comparisons[id]?.[key], generated = fields[key];
      const previousSource = before.comparisonSources?.[id]?.[key], generatedSource = next.comparisonSources?.[id]?.[key];
      if (equal(previous, generated) && equal(previousSource, generatedSource)) continue;
      if (!equal(latest.comparisons[id]?.[key], previous) || !equal(latest.comparisonSources?.[id]?.[key], previousSource)) continue;
      values[key] = generated;
      if (generatedSource !== undefined) sources[key] = generatedSource;
    }
    comparisons[id] = values;
    comparisonSources[id] = sources;
  }
  const knownPapers = new Set(papers.map(paper => paper.id));
  const evidenceIds = new Set(latest.evidences.map(item => item.id));
  const evidences = [...latest.evidences, ...next.evidences.filter(item => knownPapers.has(item.paperId) && !evidenceIds.has(item.id))];
  const outlineChanged = !equal(before.outline, next.outline);
  return {
    ...latest, papers, evidences, comparisons, comparisonSources,
    gaps: mergeItems<GapCandidate>(latest.gaps, before.gaps, next.gaps),
    outline: mergeItems<OutlineNode>(latest.outline, before.outline, next.outline),
    ...(outlineChanged ? { previousOutline: latest.outline } : {}),
    ...(!equal(before.workflow, next.workflow) ? { workflow: next.workflow } : {}),
    ...(!equal(before.lastGenerationMode, next.lastGenerationMode) ? { lastGenerationMode: next.lastGenerationMode } : {}),
  };
}

export function analysisResultMode(project: Project, task: Task, ids: string[]): StageMode {
  if (task === 'all') return project.workflow?.mode ?? 'local';
  if (task === 'reading') return combinedMode(project.papers.flatMap(paper => ids.includes(paper.id) && paper.readingReview ? [paper.readingReview.mode] : []));
  if (task !== 'comparison') return project.lastGenerationMode ?? 'local';
  const modes = ids.flatMap(id => Object.values(project.comparisonSources?.[id] ?? {}).flatMap((value: ComparisonCellSource | string | undefined) => {
    const source = typeof value === 'string' ? value : value?.source;
    return source === 'LLM' ? ['llm' as const] : source === '本地规则' ? ['local' as const] : [];
  }));
  return combinedMode(modes);
}
