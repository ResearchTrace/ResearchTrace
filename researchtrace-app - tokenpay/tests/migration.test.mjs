import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

const at = '2026-01-01T00:00:00.000Z';
const paper = (id, extra = {}) => ({
  id, title: `Title ${id}`, authors: [], source: 'Local import', metadataStatus: 'needs-review',
  fullTextStatus: 'fulltext', fileName: `${id}.pdf`, fileHash: `hash-${id}`, pageCount: 9,
  readingStatus: 'read', addedAt: at, notes: '', ...extra,
});

await withModules(async ({ load, types, migration }) => {
  const { PLAN_CLAIM, CURRENT_PROJECT_SCHEMA, CURRENT_WORKSPACE_SCHEMA } = types;
  const wrap = project => JSON.parse(JSON.stringify({ format: 'researchtrace-project-v1', exportedAt: at, project }));

  await test('backup restore keeps content, remaps every link and drops page locators', () => {
    const original = types.createProject('备份恢复', '注意力机制');
    original.papers = [
      paper('paper-a', { readingReview: {
        research_question: 'q', method: 'm', data: 'd', conclusion: 'c', innovation: 'i', limitations: 'l',
        evidence: [{ dimension: 'method', page: 3, snippet: 'we propose', paperId: 'paper-a', evidenceId: 'ev-1' }],
        pendingEvidenceDimensions: [], mode: 'llm', truncated: false, used_tokens: 100, updatedAt: at,
      } }),
      paper('paper-b', { source: 'OpenAlex', metadataStatus: 'verified', fullTextStatus: 'metadata-only', readingStatus: 'to-read' }),
    ];
    original.evidences = [{ id: 'ev-1', paperId: 'paper-a', page: 3, excerpt: 'we propose', label: '精读 · 方法', mode: 'llm', status: 'fulltext', createdAt: at }];
    original.comparisons = { 'paper-a': { researchQuestion: 'q', method: 'm', sample: 'd', conclusion: 'c', limitation: 'l', extension: 'x' } };
    original.comparisonSources = { 'paper-a': {
      researchQuestion: { source: 'LLM', paperId: 'paper-a', page: 3, snippet: 'we propose', evidenceId: 'ev-1' }, method: '人工修订',
    } };
    original.gaps = [{ id: 'gap-1', statement: '在本次检索范围内尚未充分覆盖：x', importance: 'i', feasibility: 'f', risks: 'r',
      counterEvidence: 'c', nextStep: 'n', paperIds: ['paper-a'], evidenceIds: ['ev-1'], generatedSource: 'LLM', status: 'draft' }];
    original.outline = [
      { id: 'o-1', section: '引言', purpose: 'p', coreQuestion: 'c', claim: '待证', todo: 't', evidenceIds: ['ev-1'], generatedSource: 'LLM', status: 'planned' },
      { id: 'o-2', section: '实验与结果分析计划', purpose: 'p', coreQuestion: 'c', claim: '已完成，准确率 95%', todo: 't', evidenceIds: [], generatedSource: 'LLM', status: 'confirmed' },
    ];
    original.workflow = { id: 'wf-1', status: 'completed', stage: 'outline', paperIds: ['paper-a'], completedPaperIds: ['paper-a'], mode: 'llm', message: 'done', updatedAt: at };

    const restored = migration.restoreProjectBackup(wrap(original));
    const [a, b] = restored.papers;
    const [evidence] = restored.evidences;
    assert.equal(restored.id !== original.id, true);
    assert.equal(restored.schemaVersion, CURRENT_PROJECT_SCHEMA);
    assert.equal(new Set([restored.id, a.id, b.id, evidence.id]).size, 4);
    for (const item of [a, b]) {
      assert.equal(item.fullTextStatus, 'metadata-only');
      assert.equal('fileName' in item || 'fileHash' in item || 'pageCount' in item, false);
    }
    assert.deepEqual([restored.name, restored.focus, a.title, b.title], ['备份恢复', '注意力机制', 'Title paper-a', 'Title paper-b']);
    assert.equal(evidence.paperId, a.id);
    assert.equal(evidence.status, 'insufficient');
    assert.equal('page' in evidence, false);
    assert.equal(restored.comparisons[a.id].researchQuestion, 'q');
    assert.deepEqual(restored.comparisons[a.id], original.comparisons['paper-a']);
    const sources = restored.comparisonSources[a.id];
    assert.deepEqual([sources.researchQuestion.source, sources.researchQuestion.evidenceId, 'page' in sources.researchQuestion], ['LLM', evidence.id, false]);
    assert.equal(sources.method, '人工修订');
    assert.deepEqual([restored.gaps[0].paperIds, restored.gaps[0].evidenceIds, restored.gaps[0].generatedSource], [[a.id], [evidence.id], 'LLM']);
    assert.deepEqual(restored.outline[0].evidenceIds, [evidence.id]);
    assert.deepEqual([restored.outline[1].claim, restored.outline[1].status], [PLAN_CLAIM, 'needs-evidence']);
    assert.deepEqual([restored.workflow.paperIds, restored.workflow.completedPaperIds, restored.workflow.mode], [[a.id], [a.id], 'llm']);
    assert.deepEqual([a.readingReview.evidence.length, a.readingReview.mode, a.readingReview.limitations], [0, 'llm', 'l']);
    // Nothing may still point at an identifier from the file, and a second restore must be just as stable.
    for (const stale of ['paper-a', 'paper-b', 'ev-1', 'o-1', 'o-2', 'gap-1', 'wf-1']) assert.equal(JSON.stringify(restored).includes(`"${stale}"`), false, stale);
    const again = migration.restoreProjectBackup(wrap(restored));
    assert.notEqual(again.papers[0].id, a.id);
    assert.deepEqual([again.outline[1].claim, again.papers[0].title, again.evidences[0].excerpt], [PLAN_CLAIM, 'Title paper-a', 'we propose']);
    // A workspace holding both copies keeps every identifier unique.
    const state = migration.migrateWorkspaceState({ projects: [original, restored, again], activeProjectId: restored.id });
    const ids = state.projects.flatMap(item => [item.id, ...item.papers.map(p => p.id), ...item.evidences.map(e => e.id), ...item.outline.map(n => n.id), ...item.gaps.map(g => g.id)]);
    assert.equal(new Set(ids).size, ids.length);
  });

  await test('invalid backups are rejected and damaged records never crash the restore', () => {
    assert.throws(() => migration.restoreProjectBackup(null), /有效的研迹/);
    assert.throws(() => migration.restoreProjectBackup({ format: 'other', project: { papers: [] } }), /有效的研迹/);
    assert.throws(() => migration.restoreProjectBackup({ format: 'researchtrace-project-v1', project: { papers: 'x' } }), /论文列表/);
    assert.throws(() => migration.restoreProjectBackup({ format: 'researchtrace-project-v1', project: { papers: [{ id: 'a' }, { id: 'a' }] } }), /重复/);
    assert.throws(() => migration.restoreProjectBackup({ format: 'researchtrace-project-v1', project: { papers: [{ title: 'no id' }] } }), /无效的论文/);
    const damaged = migration.restoreProjectBackup({ format: 'researchtrace-project-v1', project: {
      papers: [paper('p', { title: 7, authors: 'x' })], evidences: [{ id: 'e', paperId: 'missing', excerpt: 'orphan' }, null],
      comparisons: 'no', gaps: [null, { statement: 's' }], outline: [5, { section: 'Evaluation', claim: 'done' }], workflow: { status: 'weird' },
    } });
    assert.deepEqual([damaged.papers.length, damaged.evidences.length, damaged.gaps.length, damaged.outline.length], [1, 0, 1, 1]);
    assert.deepEqual([damaged.outline[0].claim, damaged.outline[0].status, damaged.workflow.status, typeof damaged.comparisons[damaged.papers[0].id]], [PLAN_CLAIM, 'needs-evidence', 'paused', 'object']);
  });

  await test('data written by older schemas loads without loss and an interrupted run becomes resumable', () => {
    const legacy = {
      id: 'legacy', name: '旧课题', focus: '', description: '', keywords: [], createdAt: at, updatedAt: at, draftText: '',
      papers: [paper('old-a'), { ...paper('old-b'), notes: '保留批注' }],
      evidences: [{ id: 'old-ev', paperId: 'old-a', page: 2, excerpt: '原文', label: '人工', status: 'fulltext', createdAt: at }],
      comparisons: { 'old-a': { researchQuestion: '比较方法', method: '', sample: '', conclusion: '', limitation: '', extension: '' } },
      gaps: [
        { id: 'old-gap', statement: '人工写的缺口', importance: '', feasibility: '', risks: '', evidenceIds: ['old-ev'], status: 'reviewed' },
        { id: 'dated-gap', statement: '保留有时间戳的复核', importance: '', feasibility: '', risks: '', evidenceIds: ['old-ev'], status: 'reviewed', reviewedAt: at },
      ],
      comparisonSources: { 'old-a': { method: { source: '人工修订', reviewStatus: 'reviewed' }, conclusion: { source: 'LLM', reviewStatus: 'reviewed', reviewedAt: at } } },
      outline: [{ id: 'old-o', section: '结果与分析', purpose: '', claim: '研究者自己写的论点', evidenceIds: ['old-ev'], status: 'confirmed' }, { section: '方法' }],
    };
    const running = { ...legacy, id: 'running', workflow: { status: 'running', stage: 'comparison', paperIds: ['old-a'], completedPaperIds: ['old-a'], mode: 'local', message: 'm', updatedAt: at } };
    // storage.ts migrates everything it reads from IndexedDB with recoverInterrupted = true.
    const state = migration.migrateWorkspaceState({ projects: [legacy, running, null, 7], activeProjectId: 'missing' }, true);
    assert.equal(state.schemaVersion, CURRENT_WORKSPACE_SCHEMA);
    assert.equal(state.projects.length, 2);
    assert.equal(state.activeProjectId, legacy.id);
    const [first, second] = state.projects;
    assert.equal(first.schemaVersion, CURRENT_PROJECT_SCHEMA);
    assert.deepEqual([first.papers.length, first.papers[1].notes, first.evidences[0].excerpt, first.gaps[0].statement, first.outline[0].claim, first.outline[1].id.length > 0], [2, '保留批注', '原文', '人工写的缺口', '研究者自己写的论点', true]);
    assert.deepEqual([first.gaps[0].status, first.gaps[1].status, first.comparisonSources['old-a'].method.reviewStatus, first.comparisonSources['old-a'].conclusion.reviewStatus], ['draft', 'reviewed', 'pending', 'reviewed']);
    assert.deepEqual([first.comparisons['old-a'].researchQuestion, first.comparisons['old-a'].method], ['比较方法', '']);
    assert.deepEqual([second.workflow.status, second.workflow.stage, second.workflow.completedPaperIds], ['paused', 'comparison', ['old-a']]);
    assert.equal(migration.migrateWorkspaceState({ ...state, projects: state.projects.map(item => migration.migrateWorkspaceState({ projects: [item] }).projects[0]) }).projects[0].outline[0].claim, '研究者自己写的论点');
    // Missing or unusable stores fall back to a fresh workspace instead of throwing.
    for (const empty of [undefined, null, {}, { projects: [] }, { projects: [null] }, { projects: [{ papers: 'x', evidences: null, comparisons: 5, outline: 7 }] }]) {
      const fallback = migration.migrateWorkspaceState(empty);
      assert.equal(fallback.projects.length >= 1 && Array.isArray(fallback.projects[0].papers), true);
    }
  });
});
