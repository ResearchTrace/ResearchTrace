import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

const at = '2026-01-01T00:00:00.000Z';
const papers = ['p1', 'p2'].map(id => ({ id, title: `Paper ${id}`, authors: [], source: 'Local import', metadataStatus: 'needs-review', fullTextStatus: 'fulltext', readingStatus: 'read', addedAt: at, notes: '' }));
const evidence = papers.map((paper, index) => ({ id: `ev-${paper.id}`, paperId: paper.id, page: index + 1, excerpt: `Original supporting sentence ${paper.id}.`, label: '精读', status: 'fulltext', createdAt: at }));
const reviews = Object.fromEntries(papers.map((paper, index) => [paper.id, {
  research_question: 'question', method: `method ${paper.id}`, data: 'data', conclusion: 'conclusion', innovation: 'innovation', limitations: 'limitations',
  evidence: [{ dimension: 'method', paperId: paper.id, page: index + 1, snippet: `Original supporting sentence ${paper.id}.`, evidenceId: `ev-${paper.id}` }],
  pendingEvidenceDimensions: [], mode: 'local', truncated: false, used_tokens: 1, updatedAt: at,
}]));

await withModules(async ({ load }) => {
  const { generateCrossPaperSynthesis, generateResearchGaps } = await load('lib/synthesis');
  const originalFetch = globalThis.fetch;
  async function withReply(reply, run) {
    let calls = 0;
    globalThis.fetch = async (_url, init) => {
      calls++;
      const body = JSON.parse(init.body);
      const submitted = JSON.parse(body.messages[1].content);
      assert.deepEqual(submitted.evidence.map(item => item.id), ['ev-p1', 'ev-p2']);
      return new Response(JSON.stringify({ ok: true, mode: 'llm', content: JSON.stringify(reply) }), { status: 200 });
    };
    try { const result = await run(); return { result, calls }; }
    finally { globalThis.fetch = originalFetch; }
  }
  try {
    await test('cross-paper synthesis accepts a supported two-paper finding with exact sent evidence IDs', async () => {
      const { result, calls } = await withReply({ items: [{ kind: 'difference', statement: 'The stated methods differ.', conditions: 'Compare only the supplied method excerpts.', paper_ids: ['p1', 'p2'], evidence_ids: ['ev-p1', 'ev-p2'] }] },
        () => generateCrossPaperSynthesis(papers, reviews, evidence));
      assert.equal(calls, 1);
      assert.deepEqual([result.mode, result.items.length, result.items[0].kind], ['llm', 1, 'difference']);
      assert.deepEqual(result.items[0].paperIds, ['p1', 'p2']);
      assert.deepEqual(result.items[0].evidenceIds, ['ev-p1', 'ev-p2']);
      assert.equal(result.generatedAt.length > 0, true);
      assert.deepEqual(result.inputSnapshot.paperIds, ['p1', 'p2']);
      assert.deepEqual(result.inputSnapshot.evidenceIds, ['ev-p1', 'ev-p2']);
    });

    await test('missing and mismatched review citations are excluded before model input', async () => {
      const damagedReviews = structuredClone(reviews);
      for (const paper of papers) {
        const citation = reviews[paper.id].evidence[0];
        damagedReviews[paper.id].evidence.push(
          { ...citation, evidenceId: `missing-${paper.id}` },
          { ...citation, paperId: 'another-paper' },
          { ...citation, page: citation.page + 10 },
          { ...citation, snippet: 'Text that does not match the saved evidence.' },
          { ...citation, evidenceId: `missing-excerpt-${paper.id}` },
        );
      }
      const malformedSaved = [...evidence, null, ...papers.map(paper => ({ id: `missing-excerpt-${paper.id}`, paperId: paper.id,
        page: 1, status: 'fulltext', excerpt: undefined }))];
      const { result, calls } = await withReply({ items: [{ kind: 'difference', statement: 'Only valid excerpts were considered.',
        conditions: 'The submitted evidence IDs were checked against their papers.', paper_ids: ['p1', 'p2'], evidence_ids: ['ev-p1', 'ev-p2'] }] },
      () => generateCrossPaperSynthesis(papers, damagedReviews, malformedSaved));
      assert.equal(calls, 1);
      assert.deepEqual(result.items[0].evidenceIds, ['ev-p1', 'ev-p2']);
      assert.deepEqual(result.inputSnapshot.evidenceIds, ['ev-p1', 'ev-p2']);
    });

    await test('cross-paper synthesis rejects invented evidence references and falls back to a check item', async () => {
      const { result, calls } = await withReply({ items: [{ kind: 'commonality', statement: 'A common result.', conditions: 'Compare the supplied text.', paper_ids: ['p1', 'p2'], evidence_ids: ['ev-p1', 'invented'] }] },
        () => generateCrossPaperSynthesis(papers, reviews, evidence));
      assert.equal(calls, 1);
      assert.deepEqual([result.mode, result.items.length, result.items[0].kind], ['local', 1, 'check']);
      assert.deepEqual(result.items[0].evidenceIds, ['ev-p1', 'ev-p2']);
      assert.equal(result.note.includes('未生成共识'), true);
    });

    await test('force-local and cancellation avoid model requests', async () => {
      let calls = 0;
      globalThis.fetch = async () => { calls++; throw new Error('unexpected network request'); };
      const local = await generateCrossPaperSynthesis(papers, reviews, evidence, undefined, true);
      assert.deepEqual([local.mode, local.items[0].kind, calls], ['local', 'check', 0]);
      const controller = new AbortController();
      controller.abort();
      await assert.rejects(() => generateResearchGaps(papers, reviews, evidence, controller.signal), { name: 'AbortError' });
      await assert.rejects(() => generateCrossPaperSynthesis(papers, reviews, evidence, controller.signal), { name: 'AbortError' });
      assert.equal(calls, 0);
    });

    await test('insufficient valid full-text evidence returns a local check without a request', async () => {
      let calls = 0;
      globalThis.fetch = async () => { calls++; throw new Error('unexpected network request'); };
      const onePaper = papers.map((paper, index) => index ? { ...paper, fullTextStatus: 'abstract-only' } : paper);
      const local = await generateCrossPaperSynthesis(onePaper, reviews, evidence);
      assert.deepEqual([local.mode, local.items[0].kind, local.inputSnapshot.paperIds], ['local', 'check', ['p1']]);
      assert.equal(calls, 0);
    });
  } finally { globalThis.fetch = originalFetch; }
});
