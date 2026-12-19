import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

await withModules(async ({ load }) => {
  const { askPaperQuestion } = await load('lib/reader-qa');
  const originalFetch = globalThis.fetch;
  const paper = {
    id: 'paper-qa', title: 'A verified paper', authors: ['Author'], source: 'Local import',
    fullTextStatus: 'fulltext', metadataStatus: 'needs-review', readingStatus: 'to-read',
    addedAt: new Date().toISOString(), notes: '',
  };
  const pages = [
    { page: 1, text: 'We propose a lightweight detector for small objects. The method uses multiscale features.' },
    { page: 2, text: 'Experiments on the benchmark show improved recall. Future work will address crowded scenes.' },
  ];

  await test('reader QA keeps only quotes that match the claimed PDF page', async () => {
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(String(options?.body));
      assert.match(body.messages[1].content, /\[page 1\]/);
      assert.match(body.messages[1].content, /\[page 2\]/);
      return new Response(JSON.stringify({ ok: true, mode: 'llm', content: JSON.stringify({
        answer: '论文提出轻量化检测器，并使用多尺度特征。',
        citations: [
          { page: 1, quote: 'We propose a lightweight detector for small objects.' },
          { page: 2, quote: 'This sentence was invented by the model.' },
        ],
      }) }), { status: 200 });
    };
    try {
      const result = await askPaperQuestion(paper, pages, '论文提出了什么方法？');
      assert.equal(result.answer, '论文提出轻量化检测器，并使用多尺度特征。');
      assert.deepEqual(result.citations, [{ page: 1, quote: 'We propose a lightweight detector for small objects.' }]);
      assert.equal(result.question, '论文提出了什么方法？');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  await test('reader QA rejects invalid questions and non-fulltext papers before calling the model', async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls += 1; return new Response('{}'); };
    try {
      await assert.rejects(askPaperQuestion(paper, pages, '   '), /问题不能为空/);
      await assert.rejects(askPaperQuestion({ ...paper, fullTextStatus: 'abstract-only' }, pages, '问题'), /没有本地 PDF 全文/);
      await assert.rejects(askPaperQuestion(paper, pages, 'x'.repeat(1201)), /问题不能为空/);
      assert.equal(calls, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  await test('reader QA propagates cancellation without creating a fallback answer', async () => {
    const controller = new AbortController();
    controller.abort();
    globalThis.fetch = async () => { throw new Error('request should not start'); };
    try {
      await assert.rejects(askPaperQuestion(paper, pages, '问题', controller.signal), { name: 'AbortError' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
