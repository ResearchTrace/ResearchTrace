import { createId } from '../types';
import type { AnalysisInputSnapshot, ComparisonCellSource, ComparisonSynthesis, Project } from '../types';

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === 'string' && !!item.trim()))] : [];
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined;

function snapshot(value: unknown): AnalysisInputSnapshot | undefined {
  if (!record(value) || !Array.isArray(value.paperIds) || !Array.isArray(value.evidenceIds)
    || typeof value.fingerprint !== 'string' || !value.fingerprint) return undefined;
  return { paperIds: strings(value.paperIds).sort(), evidenceIds: strings(value.evidenceIds).sort(),
    ...(Array.isArray(value.selectionIds) ? { selectionIds: strings(value.selectionIds).sort() } : {}), fingerprint: value.fingerprint };
}

function metadata(value: Record<string, unknown>): Record<string, unknown> {
  const next = { ...value };
  for (const key of ['generatedAt', 'editedAt', 'reviewedAt']) {
    if (!(key in next)) continue;
    const checked = date(next[key]);
    if (checked) next[key] = checked;
    else delete next[key];
  }
  if ('inputSnapshot' in next) {
    const checked = snapshot(next.inputSnapshot);
    if (checked) next.inputSnapshot = checked;
    else delete next.inputSnapshot;
  }
  return next;
}

function synthesis(value: unknown): ComparisonSynthesis | undefined {
  if (!record(value) || !Array.isArray(value.items)) return undefined;
  const inputSnapshot = snapshot(value.inputSnapshot), generatedAt = date(value.generatedAt);
  if (!inputSnapshot || !generatedAt) return undefined;
  const kinds = ['commonality', 'difference', 'conflict', 'comparability', 'check'];
  const items = value.items.flatMap(item => {
    if (!record(item) || !kinds.includes(String(item.kind)) || typeof item.statement !== 'string' || !item.statement.trim()) return [];
    return [{ ...item, id: typeof item.id === 'string' ? item.id : createId('synthesis'), kind: item.kind,
      statement: item.statement, conditions: typeof item.conditions === 'string' ? item.conditions : '',
      paperIds: strings(item.paperIds), evidenceIds: strings(item.evidenceIds) }];
  });
  return { ...value, items, mode: value.mode === 'llm' ? 'llm' : 'local', note: typeof value.note === 'string' ? value.note : '',
    inputSnapshot, generatedAt } as ComparisonSynthesis;
}

export function migrateAnalysisMetadata(project: Project): Project {
  const next = { ...project };
  if ('analysisSelection' in next) {
    if (Array.isArray(next.analysisSelection)) next.analysisSelection = strings(next.analysisSelection).filter(id => project.papers.some(paper => paper.id === id));
    else delete next.analysisSelection;
  }
  if (next.comparisonSources) {
    next.comparisonSources = Object.fromEntries(Object.entries(next.comparisonSources).map(([paperId, row]) => {
      if (!record(row)) return [paperId, row];
      return [paperId, Object.fromEntries(Object.entries(row).map(([key, value]) => {
        if (!record(value)) return [key, value];
        const cell = metadata(value);
        if ('reviewStatus' in cell && cell.reviewStatus !== 'pending' && cell.reviewStatus !== 'reviewed') delete cell.reviewStatus;
        if (cell.reviewStatus === 'reviewed' && !date(cell.reviewedAt)) cell.reviewStatus = 'pending';
        return [key, cell];
      }))];
    })) as Project['comparisonSources'];
  }
  next.gaps = next.gaps.map(gap => {
    const candidate = metadata(gap as unknown as Record<string, unknown>);
    if (candidate.status === 'reviewed' && !date(candidate.reviewedAt)) candidate.status = 'draft';
    if ('kind' in candidate && candidate.kind !== 'candidate' && candidate.kind !== 'check') delete candidate.kind;
    if ('reviewNote' in candidate && typeof candidate.reviewNote !== 'string') delete candidate.reviewNote;
    return candidate as unknown as typeof gap;
  });
  if ('comparisonSynthesis' in next) {
    const checked = synthesis(next.comparisonSynthesis);
    if (checked) next.comparisonSynthesis = checked;
    else delete next.comparisonSynthesis;
  }
  return next;
}

export function restoreAnalysisMetadata(project: Project, paperMap: Map<string, string>, evidenceMap: Map<string, string>): Project {
  const remap = (ids: string[], map: Map<string, string>) => ids.flatMap(id => map.has(id) ? [map.get(id)!] : []);
  const restoreSnapshot = (value?: AnalysisInputSnapshot): AnalysisInputSnapshot | undefined => value ? {
    paperIds: remap(value.paperIds, paperMap).sort(), evidenceIds: remap(value.evidenceIds, evidenceMap).sort(),
    ...(value.selectionIds ? { selectionIds: remap(value.selectionIds, paperMap).sort() } : {}), fingerprint: 'restored-unverified',
  } : undefined;
  const next = { ...project };
  if (next.analysisSelection) next.analysisSelection = remap(next.analysisSelection, paperMap);
  next.gaps = next.gaps.map(gap => {
    const restored = { ...gap, status: 'draft' as const, inputSnapshot: restoreSnapshot(gap.inputSnapshot) };
    delete restored.reviewedAt;
    return restored;
  });
  if (next.comparisonSources) next.comparisonSources = Object.fromEntries(Object.entries(next.comparisonSources).map(([paperId, row]) => {
    if (!record(row)) return [paperId, row];
    return [paperId, Object.fromEntries(Object.entries(row).map(([key, value]) => {
      if (!record(value)) return [key, value];
      const restored = { ...(value as Record<string, unknown>), reviewStatus: 'pending', inputSnapshot: restoreSnapshot((value as unknown as ComparisonCellSource).inputSnapshot) };
      delete (restored as Record<string, unknown>).reviewedAt;
      return [key, restored];
    }))];
  })) as Project['comparisonSources'];
  if (next.comparisonSynthesis) next.comparisonSynthesis = { ...next.comparisonSynthesis,
    note: `${next.comparisonSynthesis.note} 备份不含原 PDF，综合引用待重新核验。`,
    inputSnapshot: restoreSnapshot(next.comparisonSynthesis.inputSnapshot)!,
    items: next.comparisonSynthesis.items.map(item => ({ ...item, id: createId('synthesis'),
      paperIds: remap(item.paperIds, paperMap), evidenceIds: remap(item.evidenceIds, evidenceMap) })),
  };
  return next;
}
