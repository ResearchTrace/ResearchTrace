import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

const pages = [
  { page: 1, text: 'Abstract. We propose YOLO, a unified network for object detection. Our system processes images in real time at 45 frames per second.' },
  { page: 2, text: 'We evaluate on the PASCAL VOC dataset. YOLO makes more localization errors but is less likely to predict false positives on background.' },
  { page: 3, text: 'YOLO struggles to localize small objects. Fast R-CNN reduces background errors. We plan to improve the feature layer for small objects.' },
];
const quote = (dimension, page, snippet) => ({ dimension, page, snippet });
const fiveDimensions = {
  research_question: '实时目标检测', method: '单一网络直接回归边界框', data: 'PASCAL VOC', conclusion: '定位误差较多', innovation: '统一网络', limitations: '小目标定位困难',
  evidence: [
    quote('research_question', 1, 'a unified network for object detection'),
    quote('data', 2, 'We evaluate on the PASCAL VOC dataset'),
    quote('conclusion', 2, 'YOLO makes more localization errors'),
    quote('innovation', 1, 'We propose YOLO'),
    quote('limitations', 3, 'YOLO struggles to localize small objects'),
  ],
};
const methodQuote = { evidence: [quote('method', 1, 'Our system processes images in real time at 45 frames per second')] };

await withModules(async ({ review }) => {
  // Each stubbed reply stands in for one model answer; nothing here reaches a real service.
  async function run(replies, { failAt, abortAt } = {}) {
    const previous = globalThis.fetch;
    const controller = new AbortController();
    const requests = [];
    let count = 0;
    globalThis.fetch = async (url, init) => {
      const index = count++;
      requests.push(JSON.parse(init.body).messages[0].content);
      if (abortAt === index) controller.abort();
      if (failAt === index) return new Response(JSON.stringify({ ok: false, mode: 'local', error: '模型超时' }), { status: 200 });
      return new Response(JSON.stringify({ ok: true, mode: 'llm', content: JSON.stringify(replies[index]) }), { status: 200 });
    };
    try { return { result: await review.createPaperReview({ id: 'p', title: 'T', fullTextStatus: 'fulltext' }, pages, 16_000, controller.signal), requests }; }
    finally { globalThis.fetch = previous; }
  }
  const verbatim = result => result.evidence.every(item => pages.find(p => p.page === item.page)?.text.includes(item.snippet));

  await test('a dimension left without a usable quote triggers exactly one follow-up, and its quote is verified', async () => {
    const { result, requests } = await run([fiveDimensions, methodQuote]);
    assert.equal(requests.length, 2);
    assert.match(requests[1], /缺少这些维度[^。]*method/);
    assert.deepEqual([result.mode, result.pendingEvidenceDimensions.length, new Set(result.evidence.map(item => item.dimension)).size, verbatim(result)], ['llm', 0, 6, true]);
    assert.equal(result.method, '单一网络直接回归边界框');
  });

  await test('a complete first answer is not asked again', async () => {
    const { result, requests } = await run([{ ...fiveDimensions, evidence: [...fiveDimensions.evidence, ...methodQuote.evidence] }]);
    assert.equal(requests.length, 1);
    assert.deepEqual([result.pendingEvidenceDimensions, result.method], [[], '单一网络直接回归边界框']);
  });

  await test('an invented follow-up quote is discarded and the dimension stays pending instead of being backed', async () => {
    const { result, requests } = await run([fiveDimensions, { evidence: [quote('method', 2, 'YOLO uses a ResNet-50 backbone with FPN')] }]);
    assert.equal(requests.length, 2);
    assert.deepEqual([result.mode, result.method, result.pendingEvidenceDimensions, result.evidence.length, verbatim(result)], ['llm', '待补证', ['method'], 5, true]);
  });

  await test('a follow-up may not overwrite dimensions that were already backed', async () => {
    const { result } = await run([fiveDimensions, { evidence: [quote('data', 1, 'We propose YOLO'), ...methodQuote.evidence] }]);
    assert.deepEqual([new Set(result.evidence.map(item => item.dimension)).size, result.evidence.find(item => item.dimension === 'data').page], [6, 2]);
  });

  await test('a failed follow-up keeps the first answer and its source, with the gap marked', async () => {
    const { result } = await run([fiveDimensions, methodQuote], { failAt: 1 });
    assert.deepEqual([result.mode, result.method, result.pendingEvidenceDimensions, result.evidence.length], ['llm', '待补证', ['method'], 5]);
  });

  await test('pausing during the follow-up rejects instead of saving a half-checked review', async () => {
    await assert.rejects(run([fiveDimensions, methodQuote], { abortAt: 1 }), { name: 'AbortError' });
  });

  await test('a dimension the model reported as missing is neither re-asked nor marked pending', async () => {
    const { result, requests } = await run([{ ...fiveDimensions, method: '未报告' }]);
    assert.equal(requests.length, 1);
    assert.deepEqual([result.method, result.pendingEvidenceDimensions], ['未报告', []]);
  });
});
