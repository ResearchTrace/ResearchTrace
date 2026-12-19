import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

const at = '2026-01-01T00:00:00.000Z';
// Five papers: the comparison sends four per request, so the fifth is a second batch.
const ids = ['a', 'b', 'c', 'd', 'e'];
const pages = { 1: 'We propose YOLO, a unified network for object detection.', 2: 'YOLO struggles to localize small objects. We evaluate on the PASCAL VOC dataset.' };
const quotes = [
  ['research_question', 1, 'a unified network for object detection'],
  ['data', 2, 'We evaluate on the PASCAL VOC dataset'],
  ['limitations', 2, 'YOLO struggles to localize small objects'],
];
const papers = ids.map(id => ({ id, title: `Title ${id}`, fullTextStatus: 'fulltext' }));
const reviews = Object.fromEntries(ids.map(id => [id, {
  research_question: 'q', method: 'm', data: 'd', conclusion: 'c', innovation: 'i', limitations: 'l',
  evidence: quotes.map(([dimension, page, snippet]) => ({ dimension, page, snippet, paperId: id, evidenceId: `ev-${id}-${dimension}` })),
  pendingEvidenceDimensions: [], mode: 'llm', truncated: false, used_tokens: 10, updatedAt: at,
}]));
const evidences = ids.flatMap(id => quotes.map(([dimension, page, snippet]) => ({ id: `ev-${id}-${dimension}`, paperId: id, page, excerpt: snippet, label: '精读', mode: 'llm', status: 'fulltext', createdAt: at })));
const pageMap = Object.fromEntries(ids.map(id => [id, Object.entries(pages).map(([page, text]) => ({ page: Number(page), text }))]));

await withModules(async ({ load, types }) => {
  const { generateComparison, applyComparison, generateResearchGaps, generateResearchOutline, applyGaps, generateCrossPaperSynthesis, combinedMode, sourceName, BOUNDARY_PHRASE, PLAN_CLAIM } = await load('lib/synthesis');

  // Each stubbed reply stands in for one model answer, in call order; "fail" is a lost connection.
  async function withReplies(replies, run) {
    const previous = globalThis.fetch;
    const state = { calls: 0 };
    globalThis.fetch = async () => {
      const reply = replies[state.calls++];
      if (reply === 'fail') return new Response(JSON.stringify({ ok: false, mode: 'local', error: '模型超时' }), { status: 200 });
      return new Response(JSON.stringify({ ok: true, mode: 'llm', content: JSON.stringify(reply) }), { status: 200 });
    };
    try { return await run(state); } finally { globalThis.fetch = previous; }
  }
  const cell = (paper, field, page, snippet, value = 'v') => ({ value, paper_id: paper, page, snippet });
  const firstBatch = { papers: [
    { paper_id: 'a', research_question: cell('a', 'research_question', 1, 'a unified network for object detection', 'QA'), data: cell('a', 'data', 2, 'We evaluate on the PASCAL VOC dataset', 'DA'), limitations: '未报告' },
    { paper_id: 'b', research_question: cell('b', 'research_question', 1, 'a unified network for object detection', 'QB'), data: cell('b', 'data', 1, 'We evaluate on the PASCAL VOC dataset', 'DB') },
  ] };
  const LOCAL_ROW = Array(6).fill('本地规则');

  await test('a lost connection in a later batch yields mixed sources that match each cell, never a blanket label', async () => {
    const { result, state } = await withReplies([firstBatch, 'fail'], async state => ({ result: await generateComparison(ids, papers, reviews, pageMap, evidences), state }));
    assert.equal(state.calls, 2);
    assert.equal(result.mode, 'mixed');
    assert.deepEqual([sourceName(result.mode), combinedMode(['llm', 'llm']), combinedMode(['local', 'local']), combinedMode([])], ['LLM + 本地规则', 'llm', 'local', 'local']);
    assert.equal(result.values.a.researchQuestion, 'QA');
    assert.equal(result.sources.a.researchQuestion.source, 'LLM');
    assert.deepEqual([result.sources.a.researchQuestion.paperId, result.sources.a.researchQuestion.page, result.sources.a.researchQuestion.snippet, result.sources.a.researchQuestion.evidenceId], ['a', 1, 'a unified network for object detection', 'ev-a-research_question']);
    assert.equal(typeof result.sources.a.researchQuestion.generatedAt, 'string');
    assert.deepEqual(result.sources.a.researchQuestion.inputSnapshot.paperIds, ['a', 'b', 'c', 'd']);
    assert.deepEqual([result.sources.a.researchQuestion.reviewStatus, result.sources.a.researchQuestion.verificationNote.includes('尚未核验')], ['pending', true]);
    // "未报告" from the model is kept as such and is not dressed up with a local quote.
    assert.deepEqual([result.values.a.limitation, result.sources.a.limitation.source, result.sources.a.limitation.paperId], ['未报告', 'LLM', 'a']);
    // A copied quote that is not on the claimed page falls back to the local rule and says so.
    assert.deepEqual([result.values.b.sample, result.sources.b.sample.source, result.sources.b.sample.page, result.sources.b.sample.evidenceId], ['We evaluate on the PASCAL VOC dataset', '本地规则', 2, 'ev-b-data']);
    assert.equal(result.values.a.extension.startsWith('待验证建议：'), true);
    // Papers the model did not answer for, and the paper from the lost batch, are local in every cell.
    for (const id of ['c', 'd', 'e']) {
      assert.deepEqual(Object.values(result.sources[id]).map(ref => ref.source), LOCAL_ROW);
      assert.deepEqual([result.values[id].researchQuestion, result.sources[id].researchQuestion.evidenceId], ['a unified network for object detection', `ev-${id}-research_question`]);
    }
    assert.equal(result.evidences.length, evidences.length);
  });

  await test('saving a comparison keeps manually revised cells and replaces generated ones', async () => {
    const project = types.createProject('对比', '');
    project.comparisons = { a: { ...types.createEmptyComparison(), method: '人工写的方法' }, b: { ...types.createEmptyComparison(), conclusion: '旧版人工结论' }, c: types.createEmptyComparison(), d: types.createEmptyComparison(), e: types.createEmptyComparison() };
    project.comparisonSources = { a: { method: { source: '人工修订', originSource: 'LLM', paperId: 'a', evidenceId: 'ev-a-method', page: 2, snippet: '人工核对原句', reviewStatus: 'reviewed', reviewedAt: at, editedAt: at, generatedAt: at, inputSnapshot: { paperIds: ['a'], evidenceIds: ['ev-a-method'], fingerprint: 'manual-snapshot' }, verificationNote: '人工复核记录' } } };
    project.evidences = [{ ...evidences[0], label: 'project 最新标签' }];
    const result = await withReplies([firstBatch, 'fail'], () => generateComparison(ids, papers, reviews, pageMap, [...evidences]));
    const saved = applyComparison(project, result);
    assert.deepEqual([saved.comparisons.a.method, saved.comparisonSources.a.method], ['人工写的方法', project.comparisonSources.a.method]);
    assert.deepEqual([saved.comparisons.a.researchQuestion, saved.comparisonSources.a.researchQuestion.source], ['QA', 'LLM']);
    assert.deepEqual([saved.comparisons.b.conclusion, saved.comparisonSources.b.conclusion.source], ['旧版人工结论', '人工修订']);
    assert.deepEqual([saved.comparisons.c.method, saved.comparisonSources.c.method.source, saved.comparisons.e.method], ['未报告', '本地规则', '未报告']);
    assert.deepEqual(saved.comparisonSources.a.method, project.comparisonSources.a.method);
    assert.equal(saved.evidences.find(item => item.id === evidences[0].id).label, 'project 最新标签');
    assert.deepEqual([saved.evidences.length, project.evidences.length], [evidences.length, 1]);
  });

  await test('gap cards with a missing field or an unknown paper are not accepted; the fallback is labelled local', async () => {
    const fields = { importance: 'i', feasibility: 'f', risk: 'r', counter_evidence: 'c', next_step: 'n' };
    const rejected = await withReplies([{ gaps: [
      { gap: '小目标定位', ...fields, paper_ids: ['a'], evidence_ids: ['ev-a-limitations'] },
      { gap: '引用了不存在的论文', ...fields, paper_ids: ['a', 'not-a-paper'], evidence_ids: ['ev-a-limitations', 'fake-id'] },
    ] }], () => generateResearchGaps(papers, reviews, evidences));
    assert.deepEqual([rejected.mode, rejected.cards.length >= 2, rejected.cards.every(card => card.generatedSource === '本地规则')], ['local', true, true]);
    assert.equal(rejected.cards[0].kind, 'candidate');
    assert.equal(rejected.cards[0].paperIds.length, ids.length);
    assert.equal(rejected.cards[0].evidenceIds.length, ids.length);
    assert.equal(rejected.note.includes('5/5 篇论文'), true);
    assert.equal(rejected.cards.some(card => card.kind === 'check'), true);

    const accepted = await withReplies([{ gaps: [
      { gap: '小目标定位', ...fields, paper_ids: ['a'], evidence_ids: ['ev-a-limitations'] },
      { gap: '尚无研究涉及视频帧间关系', ...fields, paper_ids: ['c', 'd'], evidence_ids: ['ev-c-limitations', 'ev-d-limitations'] },
    ] }], () => generateResearchGaps(papers, reviews, evidences));
    assert.deepEqual([accepted.mode, accepted.cards.length, accepted.cards.every(card => card.generatedSource === 'LLM')], ['llm', 2, true]);
    assert.equal(accepted.cards.every(card => card.statement.startsWith(BOUNDARY_PHRASE) && card.kind === 'candidate'), true);
    assert.equal(accepted.cards.every(card => card.generatedAt && card.inputSnapshot.fingerprint), true);
    assert.equal(JSON.stringify(accepted.cards).includes('尚无研究'), false);
    assert.equal(accepted.note.includes('语义对应关系'), true);
    assert.deepEqual(accepted.cards[1].paperIds, ['c', 'd']);
    assert.deepEqual(accepted.cards[1].evidenceIds.sort(), ['ev-c-limitations', 'ev-d-limitations']);
    assert.deepEqual([accepted.cards[0].risks, accepted.cards[0].counterEvidence, accepted.cards[0].nextStep], ['r', 'c', 'n']);

    const missingId = await withReplies([{ gaps: [
      { gap: '问题一', ...fields, paper_ids: ['a'] },
      { gap: '问题二', ...fields, paper_ids: ['b'], evidence_ids: ['ev-b-limitations'] },
    ] }], () => generateResearchGaps(papers, reviews, evidences));
    assert.equal(missingId.mode, 'local');
    const wrongOwner = await withReplies([{ gaps: [
      { gap: '问题一', ...fields, paper_ids: ['a'], evidence_ids: ['ev-b-limitations'] },
      { gap: '问题二', ...fields, paper_ids: ['b'], evidence_ids: ['ev-b-limitations'] },
    ] }], () => generateResearchGaps(papers, reviews, evidences));
    const wrongType = await withReplies([{ gaps: [
      { gap: '问题一', ...fields, paper_ids: 'a', evidence_ids: ['ev-a-limitations'] },
      { gap: '问题二', ...fields, paper_ids: ['b'], evidence_ids: ['ev-b-limitations'] },
    ] }], () => generateResearchGaps(papers, reviews, evidences));
    assert.equal(wrongType.mode, 'local');
  });

  await test('force-local, missing material and cancellation do not request a model', async () => {
    let calls = 0;
    const previous = globalThis.fetch;
    globalThis.fetch = async () => { calls++; throw new Error('unexpected request'); };
    try {
      const forced = await generateComparison(ids, papers, reviews, pageMap, evidences, undefined, true);
      const noEvidenceReviews = Object.fromEntries(ids.map(id => [id, { ...reviews[id], evidence: [] }]));
      const empty = await generateComparison(ids, papers, noEvidenceReviews, pageMap, [], undefined, false);
      const gaps = await generateResearchGaps(papers, reviews, [], undefined, false);
      assert.deepEqual([forced.mode, empty.mode, gaps.mode, calls], ['local', 'local', 'local', 0]);
      const noLimitations = Object.fromEntries(ids.map(id => [id, { ...reviews[id], evidence: reviews[id].evidence.filter(item => item.dimension !== 'limitations') }]));
      const localOnlyGaps = await generateResearchGaps(papers, noLimitations, evidences, undefined, false);
      assert.deepEqual([localOnlyGaps.mode, localOnlyGaps.cards.length, calls], ['local', 2, 0]);
      const controller = new AbortController();
      controller.abort();
      await assert.rejects(() => generateComparison(ids, papers, reviews, pageMap, evidences, controller.signal), { name: 'AbortError' });
      await assert.rejects(() => generateResearchGaps(papers, reviews, evidences, controller.signal), { name: 'AbortError' });
      assert.equal(calls, 0);
    } finally { globalThis.fetch = previous; }
  });

  await test('gap requests send at most three limitations per paper', async () => {
    const manyReviews = {};
    const manyEvidence = [];
    for (const id of ids) {
      manyReviews[id] = { ...reviews[id], evidence: [] };
      for (let index = 0; index < 4; index++) {
        const evidenceId = `multi-${id}-${index}`;
        const snippet = `Limitations quote ${id} number ${index}.`;
        manyReviews[id].evidence.push({ dimension: 'limitations', paperId: id, page: index + 1, snippet, evidenceId });
        manyEvidence.push({ id: evidenceId, paperId: id, page: index + 1, excerpt: snippet, label: '精读', status: 'fulltext', createdAt: at });
      }
    }
    const previous = globalThis.fetch;
    let sent;
    globalThis.fetch = async (_url, init) => {
      sent = JSON.parse(JSON.parse(init.body).messages[1].content);
      return new Response(JSON.stringify({ ok: true, mode: 'llm', content: JSON.stringify({ gaps: [] }) }), { status: 200 });
    };
    try {
      await generateResearchGaps(papers, manyReviews, manyEvidence);
      assert.equal(sent.papers.length, ids.length);
      assert.equal(sent.papers.every(paper => paper.limitations.length === 3), true);
      assert.deepEqual(sent.papers.flatMap(paper => paper.limitations.map(item => item.id)).sort(),
        ids.flatMap(id => Array.from({ length: 3 }, (_, index) => `multi-${id}-${index}`)).sort());
    } finally { globalThis.fetch = previous; }
  });

  await test('a lost connection during gaps and outline produces usable local output instead of an error', async () => {
    const gaps = await withReplies(['fail'], () => generateResearchGaps(papers, reviews, evidences));
    const outline = await withReplies(['fail'], () => generateResearchOutline(papers, reviews, evidences, '注意力机制'));
    assert.deepEqual([gaps.mode, gaps.cards.length, gaps.cards.every(card => card.generatedSource === '本地规则' && card.statement.startsWith(BOUNDARY_PHRASE))], ['local', 3, true]);
    assert.deepEqual([outline.mode, outline.nodes.length, outline.nodes.every(node => node.generatedSource === '本地规则'), outline.nodes.filter(node => node.claim === PLAN_CLAIM).length], ['local', 12, true, 1]);
  });

  await test('an outline is only accepted with ten or more nodes; result claims and evidence ids are enforced', async () => {
    const nodes = extra => Array.from({ length: 9 }, (_, index) => ({ title: `综述 ${index}`, purpose: 'p', core_question: 'q', claim: `拟论点 ${index}`, evidence_ids: index % 2 ? ['ev-a-research_question'] : ['ev-a-research_question', 'made-up', 'a'], status: 'planned', todo: 't' })).concat(extra);
    const tooShort = await withReplies([{ nodes: nodes([]) }], () => generateResearchOutline(papers, reviews, evidences, ''));
    assert.deepEqual([tooShort.mode, tooShort.nodes.length], ['local', 12]);

    const full = await withReplies([{ nodes: nodes([{ title: '实验结果：准确率已达 95%', purpose: 'p', core_question: 'q', claim: '已完成实验，准确率 95%', evidence_ids: ['ev-b-data'], status: 'planned', todo: 't' }, { title: '结论', purpose: '', core_question: '', claim: '', evidence_ids: [], status: 'planned', todo: '' }]) }],
      () => generateResearchOutline(papers, reviews, evidences, ''));
    const results = full.nodes.find(node => node.section.startsWith('实验结果'));
    assert.deepEqual([full.mode, full.nodes.length, results.claim, results.status, results.evidenceIds], ['llm', 11, PLAN_CLAIM, 'needs-evidence', ['ev-b-data']]);
    assert.deepEqual(full.nodes[0].evidenceIds, ['ev-a-research_question']);
    const last = full.nodes.at(-1);
    assert.deepEqual([last.purpose, last.coreQuestion, last.claim, last.generatedSource], ['未报告', '未报告', '待补证', 'LLM']);
  });

  await test('regenerating gaps replaces generated cards but keeps reviewed, manual and unrelated ones', () => {
    const project = types.createProject('缺口', '');
    const card = extra => ({ id: 'x', statement: 's', importance: '', feasibility: '', risks: '', evidenceIds: [], status: 'draft', paperIds: ['a'], generatedSource: 'LLM', ...extra });
    project.gaps = [card({ id: 'old-generated' }), card({ id: 'reviewed', status: 'reviewed' }), card({ id: 'manual', generatedSource: '人工修订' }), card({ id: 'other-papers', paperIds: ['z'] }), card({ id: 'legacy', paperIds: undefined, generatedSource: undefined })];
    const next = applyGaps(project, [card({ id: 'new' })], 'local', ['a', 'b']);
    assert.deepEqual(next.gaps.map(gap => gap.id), ['reviewed', 'manual', 'other-papers', 'legacy', 'new']);
    assert.equal(next.lastGenerationMode, 'local');
    assert.equal(project.gaps.length, 5);
  });
});
