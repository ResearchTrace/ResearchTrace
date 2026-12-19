import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

const at = '2026-12-19T00:00:00.000Z';
const paper = id => ({ id, title: id, authors: [], source: 'Local import', fullTextStatus: 'fulltext', metadataStatus: 'needs-review', readingStatus: 'to-read', notes: '', addedAt: at });
const gap = (id, extra = {}) => ({ id, statement: id, importance: '', feasibility: '', risks: '', paperIds: ['p'], evidenceIds: [], generatedSource: 'LLM', status: 'draft', ...extra });
const node = (id, extra = {}) => ({ id, section: id, purpose: '', claim: '', evidenceIds: [], status: 'planned', ...extra });

await withModules(async ({ load, types }) => {
  const { mergeAnalysisUpdate, analysisResultMode } = await load('lib/task-execution');
  const { runAnalysis } = await load('lib/workflow');
  const create = () => ({ ...types.createProject('任务执行'), papers: [paper('p')], outline: [] });

  await test('checkpoint merges keep notes, bibliographic edits, draft and unrelated new papers', () => {
    const before = create(), latest = structuredClone(before), next = structuredClone(before);
    latest.papers[0].notes = '并发编辑的笔记'; latest.papers[0].title = '新题名'; latest.papers[0].readingStatus = 'key-reference';
    latest.papers.push(paper('new')); latest.focus = '新方向'; latest.draftText = '新草稿';
    next.papers[0].readingReview = { mode: 'llm' }; next.papers[0].readingStatus = 'read';
    next.evidences = [{ id: 'e', paperId: 'p', page: 1, excerpt: 'quote', status: 'fulltext' }];
    const merged = mergeAnalysisUpdate(latest, before, next);
    assert.deepEqual([merged.focus, merged.draftText, merged.papers.length, merged.papers[0].title, merged.papers[0].notes, merged.papers[0].readingStatus], ['新方向', '新草稿', 2, '新题名', '并发编辑的笔记', 'key-reference']);
    assert.equal(merged.papers[0].readingReview.mode, 'llm'); assert.equal(merged.evidences.length, 1);
    assert.equal(before.papers[0].readingReview, undefined);
  });

  await test('comparison commits preserve edits made while generation was running', () => {
    const before = create(); before.comparisons.p = types.createEmptyComparison();
    const latest = structuredClone(before), next = structuredClone(before);
    latest.comparisons.p.method = '人工方法'; latest.comparisonSources = { p: { method: { source: '人工修订', paperId: 'p' } } };
    next.comparisons.p.method = '自动方法'; next.comparisons.p.sample = '自动数据';
    next.comparisonSources = { p: { method: { source: 'LLM', paperId: 'p' }, sample: { source: '本地规则', paperId: 'p' } } };
    const merged = mergeAnalysisUpdate(latest, before, next);
    assert.deepEqual([merged.comparisons.p.method, merged.comparisons.p.sample, merged.comparisonSources.p.method.source, merged.comparisonSources.p.sample.source], ['人工方法', '自动数据', '人工修订', '本地规则']);
    assert.equal(analysisResultMode(merged, 'comparison', ['p']), 'local');
  });

  await test('stage commits keep manual cards, latest outline edits and the actual pre-generation outline for undo', () => {
    const before = create(); before.gaps = [gap('old'), gap('edited')]; before.outline = [node('old-node')];
    const latest = structuredClone(before), next = structuredClone(before);
    latest.gaps[1].statement = '人工更新'; latest.gaps.push(gap('manual', { generatedSource: '人工修订' }));
    latest.outline[0].claim = '人工更新的论点'; latest.outline.push(node('manual-node'));
    next.gaps = [gap('new')]; next.outline = [node('generated-node')]; next.previousOutline = before.outline;
    const merged = mergeAnalysisUpdate(latest, before, next);
    assert.deepEqual(merged.gaps.map(item => item.id), ['edited', 'manual', 'new']);
    assert.equal(merged.gaps[0].statement, '人工更新');
    assert.deepEqual(merged.outline.map(item => item.id), ['old-node', 'manual-node', 'generated-node']);
    assert.deepEqual(merged.previousOutline, latest.outline);
  });

  await test('deleted papers are not resurrected and another project cannot receive the checkpoint', () => {
    const before = create(), latest = structuredClone(before), next = structuredClone(before);
    latest.papers = [];
    next.comparisons.p = types.createEmptyComparison(); next.evidences = [{ id: 'e', paperId: 'p' }];
    const merged = mergeAnalysisUpdate(latest, before, next);
    assert.deepEqual([merged.papers, merged.evidences, merged.comparisons], [[], [], {}]);
    assert.throws(() => mergeAnalysisUpdate({ ...latest, id: 'other-project' }, before, next), /课题/);
  });

  await test('a stopped single-stage review never commits its late model response', async () => {
    const before = create(), controller = new AbortController(); let saves = 0;
    const previous = globalThis.fetch;
    globalThis.fetch = async () => {
      controller.abort();
      return new Response(JSON.stringify({ ok: true, mode: 'llm', content: JSON.stringify({ method: 'method', evidence: [{ dimension: 'method', page: 1, snippet: 'We use a single network to detect objects.' }] }) }), { status: 200 });
    };
    try {
      await assert.rejects(runAnalysis(before, ['p'], () => { saves++; }, { task: 'reading', signal: controller.signal, readPages: async () => [{ page: 1, text: 'We use a single network to detect objects.' }] }), { name: 'AbortError' });
      assert.equal(saves, 0);
    } finally { globalThis.fetch = previous; }
  });

  await test('task mode reflects actual saved outputs including mixed comparison cells', () => {
    const project = create(); project.papers.push(paper('b'));
    project.papers[0].readingReview = { mode: 'llm' }; project.papers[1].readingReview = { mode: 'local' };
    project.comparisonSources = { p: { method: { source: 'LLM' }, sample: { source: '本地规则' }, conclusion: { source: '人工修订' } } };
    project.lastGenerationMode = 'local';
    assert.equal(analysisResultMode(project, 'reading', ['p', 'b']), 'mixed');
    assert.equal(analysisResultMode(project, 'comparison', ['p']), 'mixed');
    assert.equal(analysisResultMode(project, 'gaps', ['p']), 'local');
  });
});
