import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

await withModules(async ({ load }) => {
  const tools = await load('lib/reader-tools');
  const pages = [
    { page: 1, text: 'We study small objects and propose a lightweight method.\n\nExperiments on the UAV dataset improve recall by 12%. Future work will address crowded scenes.' },
    { page: 2, text: 'The method uses multiscale features and achieves 91% accuracy on the benchmark.' },
  ];

  await test('stable paragraph anchors preserve exact offsets and reject changed text or file versions', () => {
    const paragraphs = tools.buildStableParagraphs('paper-a', pages, 'hash-a');
    assert.equal(paragraphs.length, 3);
    const quote = 'propose a lightweight method';
    const anchor = tools.createReaderAnchor('paper-a', 'hash-a', pages, 1, quote);
    assert.ok(anchor);
    assert.equal(anchor.start, paragraphs[0].text.indexOf(quote));
    assert.equal(anchor.end - anchor.start, quote.length);
    assert.equal(tools.validateReaderAnchor(anchor, paragraphs, 'hash-a', 'paper-a').text, paragraphs[0].text);
    assert.equal(tools.validateReaderAnchor(anchor, paragraphs, 'hash-b', 'paper-a'), undefined);
    assert.equal(tools.validateReaderAnchor(anchor, paragraphs, 'hash-a', 'paper-b'), undefined);
    assert.equal(tools.createReaderAnchor('paper-a', 'hash-a', pages, 1, 'method.\n\nExperiments'), undefined);
  });

  await test('bounded search returns navigable exact anchors scoped to the requested paper', () => {
    const results = tools.searchCurrentPaper('paper-a', pages, 'dataset', 'hash-a');
    assert.equal(results.length, 1);
    assert.equal(results[0].anchor.paperId, 'paper-a');
    assert.equal(results[0].anchor.fileHash, 'hash-a');
    assert.equal(results[0].anchor.quote, 'dataset');
    assert.equal(results[0].anchor.page, 1);
    assert.deepEqual(tools.searchCurrentPaper('paper-a', pages, 'x'), []);
    const repeated = [{ page: 3, text: Array(20).fill('needle').join(' ') }];
    assert.ok(tools.searchCurrentPaper('paper-a', repeated, 'needle').length <= 12);
  });

  await test('local keyword suggestions carry verifiable anchors and stay within the selected paper', () => {
    const suggestions = tools.localKeywordSuggestions('paper-a', pages, 'UAV detection', 'hash-a');
    assert.ok(suggestions.length >= 2);
    for (const suggestion of suggestions) {
      assert.equal(suggestion.anchor.paperId, 'paper-a');
      assert.equal(suggestion.anchor.fileHash, 'hash-a');
      assert.ok(tools.validateReaderAnchor(suggestion.anchor, tools.buildStableParagraphs('paper-a', pages, 'hash-a'), 'hash-a', 'paper-a'));
    }
  });

  await test('AI suggestions discard quotes absent from the stated page', async () => {
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(String(options?.body));
      assert.match(body.messages[1].content, /\[page 1\]/);
      return new Response(JSON.stringify({ ok: true, mode: 'llm', content: JSON.stringify({ suggestions: [
        { page: 1, quote: 'Experiments on the UAV dataset improve recall by 12%.', category: 'results', comment: '核对实验条件。' },
        { page: 1, quote: 'This quote is fabricated and has no matching anchor.', category: 'method', comment: '不可接受。' },
        { page: 2, quote: 'Experiments on the UAV dataset improve recall by 12%.', category: 'results', comment: '错误页码。' },
      ] }) }), { status: 200 });
    };
    try {
      const suggestions = await tools.generateAiAnchorSuggestions({ id: 'paper-a', title: 'Paper A' }, pages, 'hash-a');
      assert.equal(suggestions.length, 1);
      assert.equal(suggestions[0].anchor.page, 1);
      assert.equal(suggestions[0].source, 'ai');
    } finally { globalThis.fetch = previousFetch; }
  });

  await test('reader card marks unsupported fields missing and retains only verified citations', async () => {
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, mode: 'llm', content: JSON.stringify({
      card: { method: '使用轻量方法', results: '准确率提高', limitations: '作者讨论了拥挤场景' },
      evidence: [
        { field: 'method', page: 1, quote: 'propose a lightweight method' },
        { field: 'results', page: 2, quote: 'fabricated result quote' },
        { field: 'limitations', page: 1, quote: 'Future work will address crowded scenes.' },
      ],
    }) }), { status: 200 });
    try {
      const card = await tools.generateReaderCard({ id: 'paper-a', title: 'Paper A' }, pages, 'hash-a', 'UAV detection');
      assert.equal(card.method, '使用轻量方法');
      assert.equal(card.results, '未报告');
      assert.equal(card.background, '未报告');
      assert.deepEqual(card.evidence.map(item => item.field), ['method', 'limitations']);
      assert.ok(card.evidence.every(item => item.anchor.fileHash === 'hash-a'));
    } finally { globalThis.fetch = previousFetch; }
  });

  await test('restored legacy anchors stay untrusted and version status does not equate missing hashes', () => {
    const paragraphs = tools.buildStableParagraphs('paper-a', pages, 'hash-a');
    const restored = {
      paperId: 'paper-a', page: 1, paragraphId: `restored:${paragraphs[0].paragraphId}`,
      start: 0, end: 8, quote: paragraphs[0].text.slice(0, 8),
    };
    assert.equal(tools.validateReaderAnchor(restored, paragraphs, 'hash-a', 'paper-a'), undefined);
    assert.equal(tools.readerFileVersionStatus('paper-a', 'paper-a'), 'matched');
    assert.equal(tools.readerFileVersionStatus('paper-a', undefined), 'unverified');
    assert.equal(tools.readerFileVersionStatus(undefined, 'paper-a'), 'unverified');
    assert.equal(tools.readerFileVersionStatus(undefined, undefined), 'missing');
    assert.equal(tools.readerFileVersionStatus('paper-a', 'paper-b'), 'mismatch');
  });

  await test('manual annotation append preserves stale history and rejects duplicate anchors', () => {
    const stale = { id: 'old', anchor: { paperId: 'paper-a', page: 1, paragraphId: 'restored:old', start: 0, end: 4, quote: 'old!' }, category: 'other', comment: 'keep me', source: 'manual', status: 'accepted', createdAt: 'old' };
    const anchor = tools.createReaderAnchor('paper-a', 'hash-a', pages, 1, 'propose a lightweight method');
    const manual = { id: 'new', anchor, category: 'method', comment: 'new note', source: 'manual', status: 'accepted', createdAt: 'now' };
    const next = tools.appendReaderAnnotation([stale], manual);
    assert.equal(next.length, 2);
    assert.equal(next[0], stale);
    assert.equal(tools.appendReaderAnnotation(next, { ...manual, id: 'duplicate' }), next);
  });

  await test('note merge preserves external appends and retains unsaved edits across updates', () => {
    assert.equal(tools.appendReaderNote('old note', 'new note', 'time'), 'old note\n\n【精读笔记 · time】\nnew note');
    assert.equal(tools.mergeReaderNoteDraft('base', 'base', 'base\nexternal'), 'base\nexternal');
    assert.equal(tools.mergeReaderNoteDraft('base', 'base\nedited', 'base\nexternal'), 'base\nedited\nexternal');
    assert.match(tools.mergeReaderNoteDraft('base', 'independent draft', 'external rewrite'), /independent draft/);
  });
});
