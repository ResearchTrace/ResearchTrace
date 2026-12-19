import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

const at = '2026-01-01T00:00:00.000Z';

await withModules(async ({ load, types, migration }) => {
  const state = await load('lib/analysis-state');
  const exports = await load('lib/exports');
  const makeProject = () => {
    const project = types.createProject('分析回归');
    project.papers = ['a', 'b'].map(id => ({ id, title: `Paper ${id}`, authors: [], source: 'Local import',
      metadataStatus: 'needs-review', fullTextStatus: 'fulltext', readingStatus: 'read', addedAt: at, notes: '', fileHash: `hash-${id}` }));
    project.evidences = ['a', 'b'].map(id => ({ id: `e-${id}`, paperId: id, page: 2, excerpt: `Quoted material ${id}`, label: '原文', status: 'fulltext', createdAt: at }));
    project.comparisons = { a: { ...types.createEmptyComparison(), method: 'Original method' } };
    project.comparisonSources = { a: { method: { source: 'LLM', paperId: 'a', evidenceId: 'e-a', page: 2, snippet: 'Quoted material a' } } };
    project.gaps = [{ id: 'g', statement: '候选问题', importance: '价值', feasibility: '条件', risks: '风险', counterEvidence: '尚未完成补检',
      nextStep: '核对相邻研究', paperIds: ['a', 'b'], evidenceIds: ['e-a', 'e-b'], generatedSource: 'LLM', status: 'draft' }];
    return project;
  };

  await test('analysis selection is isolated, persistent and keeps an explicit empty selection', () => {
    const project = makeProject();
    project.workflow = { paperIds: ['b'] };
    assert.deepEqual(state.analysisSelection(project), ['a', 'b']);
    project.analysisSelection = [];
    assert.deepEqual(state.analysisSelection(project), []);
    const restored = migration.migrateWorkspaceState({ projects: [project], activeProjectId: project.id }).projects[0];
    assert.deepEqual(restored.analysisSelection, []);
    assert.deepEqual(restored.workflow.paperIds, ['b']);
    project.analysisSelection = ['a', 'a', 'missing'];
    assert.deepEqual(state.analysisSelection(project), ['a']);
  });

  await test('editing a comparison keeps its citation and invalidates only the previous review', () => {
    const project = makeProject();
    const reviewed = state.reviewComparisonCell(project, 'a', 'method', true);
    assert.equal(reviewed.comparisonSources.a.method.reviewStatus, 'reviewed');
    const edited = state.editComparisonCell(reviewed, 'a', 'method', 'Edited method');
    assert.deepEqual([edited.comparisons.a.method, edited.comparisonSources.a.method.source, edited.comparisonSources.a.method.originSource], ['Edited method', '人工修订', 'LLM']);
    assert.deepEqual([edited.comparisonSources.a.method.evidenceId, edited.comparisonSources.a.method.page, edited.comparisonSources.a.method.snippet], ['e-a', 2, 'Quoted material a']);
    assert.equal(edited.comparisonSources.a.method.reviewStatus, 'pending');
    assert.equal(edited.comparisonSources.a.method.reviewedAt, undefined);
    assert.equal(state.comparisonEvidence(edited, 'a', 'method').id, 'e-a');
    const removed = state.bindComparisonEvidence(edited, 'a', 'method');
    assert.equal(state.comparisonEvidence(removed, 'a', 'method'), undefined);
    assert.equal(state.reviewComparisonCell(removed, 'a', 'method', true), removed);
    assert.equal(state.bindComparisonEvidence(edited, 'a', 'method', 'e-b'), edited);
  });

  await test('input snapshots detect evidence edits, removed papers and changed full text', () => {
    const project = makeProject();
    const snapshot = state.createAnalysisSnapshot(project.papers, project.evidences);
    assert.equal(state.isAnalysisSnapshotStale(snapshot, [...project.papers].reverse(), [...project.evidences].reverse()), false);
    assert.equal(state.isAnalysisSnapshotStale(snapshot, project.papers, project.evidences.map(item => ({ ...item, excerpt: 'edited' }))), true);
    assert.equal(state.isAnalysisSnapshotStale(snapshot, [project.papers[0]], project.evidences), true);
    assert.equal(state.isAnalysisSnapshotStale(snapshot, project.papers.map(item => ({ ...item, fileHash: 'changed' })), project.evidences), true);
    const selectedSnapshot = state.createAnalysisSnapshot(project.papers, project.evidences, ['a', 'b']);
    assert.equal(state.isAnalysisSnapshotStale(selectedSnapshot, project.papers, project.evidences, ['a', 'b']), false);
    assert.equal(state.isAnalysisSnapshotStale(selectedSnapshot, project.papers, project.evidences, ['a']), true);
    assert.equal(state.isAnalysisSnapshotStale(undefined, project.papers, project.evidences), false);
  });

  await test('gap evidence changes reset review, remove mismatched links and permit an explicit new review', () => {
    const project = makeProject();
    let next = state.updateGapCandidate(project, 'g', { status: 'reviewed' });
    assert.equal(next.gaps[0].status, 'reviewed');
    assert.ok(next.gaps[0].reviewedAt);
    next = state.updateGapCandidate(next, 'g', { statement: '人工修改的问题' });
    assert.equal(next.gaps[0].status, 'draft');
    assert.deepEqual(next.gaps[0].evidenceIds, ['e-a', 'e-b']);
    next = state.updateGapCandidate(next, 'g', { paperIds: ['a'] });
    assert.deepEqual(next.gaps[0].evidenceIds, ['e-a']);
    next = state.updateGapCandidate(next, 'g', { evidenceIds: ['e-b', 'invented'] });
    assert.deepEqual(next.gaps[0].evidenceIds, []);
    assert.equal(state.canReviewGap(next, next.gaps[0]), false);
    next = state.updateGapCandidate(next, 'g', { evidenceIds: ['e-a'] });
    assert.deepEqual(next.gaps[0].evidenceIds, ['e-a']);
    next = state.updateGapCandidate(next, 'g', { status: 'reviewed' });
    assert.equal(next.gaps[0].status, 'reviewed');
    assert.equal(state.isAnalysisSnapshotStale(next.gaps[0].inputSnapshot, next.papers, next.evidences), false);
  });

  await test('analysis migration tolerates malformed optional data and preserves unknown fields', () => {
    const project = makeProject();
    project.analysisSelection = 'invalid';
    project.comparisonSynthesis = { items: 'invalid' };
    project.gaps[0].inputSnapshot = { paperIds: 'invalid' };
    project.gaps[0].customFutureValue = 'keep';
    const migrated = migration.migrateWorkspaceState({ projects: [project] }).projects[0];
    assert.equal(migrated.analysisSelection, undefined);
    assert.equal(migrated.comparisonSynthesis, undefined);
    assert.equal(migrated.gaps[0].inputSnapshot, undefined);
    assert.equal(migrated.gaps[0].customFutureValue, 'keep');
  });

  await test('backup restoration remaps analysis references and invalidates all manual confirmations', () => {
    let project = makeProject();
    project.analysisSelection = ['a'];
    project = state.reviewComparisonCell(project, 'a', 'method', true);
    project = state.updateGapCandidate(project, 'g', { status: 'reviewed' });
    const snapshot = state.createAnalysisSnapshot(project.papers, project.evidences);
    project.comparisonSynthesis = { items: [{ id: 'finding', kind: 'difference', statement: '不同条件', conditions: '条件待核对', paperIds: ['a', 'b'], evidenceIds: ['e-a', 'e-b'] }],
      mode: 'llm', note: '待复核', generatedAt: at, inputSnapshot: snapshot };
    const restored = migration.restoreProjectBackup(JSON.parse(JSON.stringify({ format: 'researchtrace-project-v1', project })));
    const firstId = restored.papers[0].id;
    assert.deepEqual(restored.analysisSelection, [firstId]);
    assert.equal(restored.gaps[0].status, 'draft');
    assert.equal(restored.gaps[0].reviewedAt, undefined);
    assert.equal(restored.comparisonSources[firstId].method.reviewStatus, 'pending');
    assert.equal(restored.comparisonSources[firstId].method.reviewedAt, undefined);
    assert.equal(restored.comparisonSources[firstId].method.page, undefined);
    assert.equal(restored.comparisonSynthesis.items[0].evidenceIds[0], restored.evidences[0].id);
    assert.equal(state.isAnalysisSnapshotStale(restored.comparisonSynthesis.inputSnapshot, restored.papers, restored.evidences), true);
    for (const id of ['a', 'b', 'e-a', 'e-b', 'finding']) assert.equal(JSON.stringify(restored).includes(`"${id}"`), false, id);
  });

  await test('late synthesis cannot commit after cancellation, input edits or a change of project', () => {
    const project = makeProject();
    const result = { items: [], mode: 'local', note: '核对', generatedAt: at, inputSnapshot: state.createAnalysisSnapshot(project.papers, project.evidences) };
    assert.equal(state.commitComparisonSynthesis(project, project, result).comparisonSynthesis, result);
    const controller = new AbortController();
    controller.abort();
    assert.throws(() => state.commitComparisonSynthesis(project, project, result, controller.signal), { name: 'AbortError' });
    assert.throws(() => state.commitComparisonSynthesis({ ...project, id: 'another' }, project, result), /课题/);
    assert.throws(() => state.commitComparisonSynthesis({ ...project, papers: [project.papers[0]] }, project, result), /输入已变化/);
    assert.throws(() => state.commitComparisonSynthesis({ ...project, comparisonSynthesis: result }, project, result), /已被修改/);
  });

  await test('analysis exports include citations, review status and CSV formula escaping', () => {
    let project = makeProject();
    project.papers[0].title = '=HYPERLINK("bad")';
    project = state.editComparisonCell(project, 'a', 'method', '+formula');
    const csv = exports.comparisonCsv(project, ['a']);
    assert.ok(csv.includes("'=HYPERLINK"));
    assert.ok(csv.includes("'+formula"));
    assert.ok(csv.includes('e-a'));
    assert.ok(csv.includes('待复核'));
    const markdown = exports.gapsMarkdown(project);
    assert.ok(markdown.includes('第 2 页'));
    assert.ok(markdown.includes('Quoted material a'));
    assert.ok(markdown.includes('历史记录未保存生成输入'));
  });
});
