import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

const enabled = { enabled: true, allowLlm: true };
const local = { enabled: true, allowLlm: false };
const original = '无人机小目标检测';
const dictionaryQuery = 'UAV small object detection';

function reply(content, extra = {}) {
  return new Response(JSON.stringify({ ok: true, mode: 'llm', content, ...extra }));
}

async function withFetch(stub, run) {
  const previous = globalThis.fetch;
  globalThis.fetch = stub;
  try { return await run(); } finally { globalThis.fetch = previous; }
}

await withModules(async ({ load }) => {
  const previousFetch = globalThis.fetch;
  let unexpectedRequests = 0;
  globalThis.fetch = async () => {
    unexpectedRequests++;
    assert.fail('Every model request must use an explicit mock.');
  };
  try {
    const { expandSearchQuery, expandQueryWithDictionary } = await load('lib/query-expansion');

    await test('the dictionary composes covered domain keywords without network access', async () => {
      for (const [query, expected] of [
        [original, dictionaryQuery],
        ['无人机小目标', 'UAV small object'],
        ['轻量化目标检测', 'lightweight object detection'],
        ['轻量级目标跟踪', 'lightweight object tracking'],
        ['计算机视觉 深度学习', 'computer vision deep learning'],
        ['视觉 机器学习', 'vision machine learning'],
        ['卷积神经网络 图像处理', 'convolutional neural network image processing'],
        ['注意力机制 Transformer', 'attention mechanism Transformer'],
        ['自注意力与深度学习', 'self-attention and deep learning'],
        ['无人机的目标检测', 'UAV object detection'],
        ['光伏功率预测', 'photovoltaic power forecasting'],
        ['光伏发电功率预测', 'photovoltaic power forecasting'],
        ['光伏的短期功率预测', 'photovoltaic short-term power forecasting'],
        ['光伏 功率 预测', 'photovoltaic power prediction'],
        ['时间序列预测', 'time series forecasting'],
        ['遥感 多尺度 特征融合', 'remote sensing multi-scale feature fusion'],
        ['UAV 小目标检测 Transformer', 'UAV small object detection Transformer'],
        ['YOLOv8无人机小目标检测', 'YOLOv8 UAV small object detection'],
        ['无人机/YOLOv8，小目标检测', 'UAV YOLOv8 small object detection'],
      ]) {
        assert.deepEqual(expandQueryWithDictionary(query), [expected], query);
        const result = await expandSearchQuery(query, local);
        assert.deepEqual(result.queries, [query, expected], query);
        assert.equal(result.source, 'dictionary');
        assert.match(result.note, /字典/);
      }
    });

    await test('unknown Chinese content prevents partial dictionary translations', async () => {
      for (const query of [
        '未知领域', '无人机量子叙事小目标检测', '小目标检测未收录概念',
        'Transformer 未知主题', '基于蜃景理论的无人机小目标检测',
        '无人机目标检测方法研究', '的 Transformer',
      ]) {
        assert.deepEqual(expandQueryWithDictionary(query), [], query);
        const result = await expandSearchQuery(query, local);
        assert.deepEqual(result.queries, [query], query);
        assert.equal(result.source, 'original');
        assert.match(result.note, /无法完整覆盖/);
        assert.match(result.note, /请补充英文/);
      }
      assert.deepEqual(expandQueryWithDictionary('UAV object detection'), []);
    });

    await test('disabled automatic expansion and English inputs do not call the model', async () => {
      for (const query of [original, '未知领域']) {
        const result = await expandSearchQuery(query, { enabled: false, allowLlm: true });
        assert.deepEqual(result.queries, [query]);
        assert.equal(result.source, 'original');
        assert.match(result.note, /关闭/);
      }
      for (const query of ['Transformer', 'lightweight UAV object detection', '  attention  mechanism  ']) {
        const result = await expandSearchQuery(query, enabled);
        assert.deepEqual(result.queries, [query]);
        assert.equal(result.source, 'original');
      }
    });

    await test('manual English queries take precedence even when automatic expansion is disabled', async () => {
      for (const options of [enabled, local, { enabled: false, allowLlm: true }]) {
        const result = await expandSearchQuery('未知领域', { ...options, englishQuery: '  supplied academic query  ' });
        assert.deepEqual(result.queries, ['未知领域', 'supplied academic query']);
        assert.equal(result.source, 'manual');
        assert.match(result.note, /手动/);
      }
      const english = await expandSearchQuery('UAV detection', { ...enabled, englishQuery: 'aerial object detection' });
      assert.deepEqual(english.queries, ['UAV detection', 'aerial object detection']);
      assert.equal(english.source, 'manual');
      const blank = await expandSearchQuery(original, { ...local, englishQuery: '   ' });
      assert.equal(blank.source, 'dictionary');
    });

    await test('manual deduplication folds case, width, and whitespace while preserving the original query', async () => {
      for (const [query, manual] of [
        ['  Transformer  OBJECT detection  ', 'transformer object detection'],
        ['ＵＡＶ small object detection', 'uav small object detection'],
      ]) {
        const result = await expandSearchQuery(query, { ...enabled, englishQuery: manual });
        assert.deepEqual(result.queries, [query]);
        assert.equal(result.source, 'manual');
      }
    });

    await test('one mocked request asks only for one or two academic search phrases', async () => {
      let calls = 0;
      const query = '  YOLOv8 无人机小目标检测  ';
      const terms = ['YOLOv8 UAV small object detection', 'YOLOv8 aerial small object detection'];
      const result = await withFetch(async (url, init) => {
        calls++;
        assert.equal(url, '/api/llm/chat');
        assert.equal(init.method, 'POST');
        assert.equal(init.signal.aborted, false);
        const payload = JSON.parse(init.body);
        assert.equal(payload.temperature, 0);
        assert.equal(payload.messages.length, 2);
        assert.match(payload.messages[0].content, /1–2/);
        assert.match(payload.messages[0].content, /terms/);
        assert.match(payload.messages[0].content, /160/);
        assert.match(payload.messages[0].content, /绝不生成书目.*作者.*DOI/);
        assert.deepEqual(JSON.parse(payload.messages[1].content), { query });
        return reply(JSON.stringify({ terms }));
      }, () => expandSearchQuery(query, enabled));
      assert.equal(calls, 1);
      assert.deepEqual(result.queries, [query, ...terms]);
      assert.equal(result.source, 'llm');
      assert.deepEqual(Object.keys(result).sort(), ['note', 'queries', 'source']);
      assert.match(result.note, /仅用于检索扩展/);
    });

    await test('one valid model term and case-insensitive duplicate terms are accepted', async () => {
      for (const [terms, expected] of [
        [['Transformer-based object detection'], ['Transformer-based object detection']],
        [[' UAV small object detection ', 'uav  SMALL object detection'], [dictionaryQuery]],
      ]) {
        const result = await withFetch(async () => reply(JSON.stringify({ terms })),
          () => expandSearchQuery(original, enabled));
        assert.equal(result.source, 'llm');
        assert.deepEqual(result.queries, [original, ...expected]);
      }
      const term = `${'deep '.repeat(28)}self-attention model`;
      assert.equal(term.length, 160);
      const boundary = await withFetch(async () => reply(JSON.stringify({ terms: [term] })),
        () => expandSearchQuery(original, enabled));
      assert.equal(boundary.source, 'llm');
    });

    await test('valid model expansion is available for topics outside the dictionary', async () => {
      const result = await withFetch(async () => reply(JSON.stringify({ terms: ['quantum narratives'] })),
        () => expandSearchQuery('量子叙事', enabled));
      assert.deepEqual(result.queries, ['量子叙事', 'quantum narratives']);
      assert.equal(result.source, 'llm');
    });

    await test('invalid JSON and strict schema violations fall back as a whole', async () => {
      const invalid = [
        'not JSON', '{"terms":[', '{"terms":[NaN]}', '{"terms":["UAV",]}',
        '{"terms":["UAV"],"__proto__":{"polluted":true}}',
        ...[
          null, [], 'UAV detection', 123, true,
          { terms: 'UAV detection' }, { Terms: ['UAV detection'] },
          { terms: [] }, { terms: ['one', 'two', 'three'] },
          { terms: [null] }, { terms: [5] }, { terms: [true] }, { terms: [{}] }, { terms: [['UAV']] },
          { terms: [dictionaryQuery], authors: ['Invented Author'] },
          { terms: [dictionaryQuery], doi: '10.1234/invented' },
          { terms: [dictionaryQuery], bibliography: [] },
          { terms: [dictionaryQuery], query: 'other topic' },
          { terms: [dictionaryQuery], __proto__: null, extra: true },
        ].map(value => JSON.stringify(value)),
      ];
      for (const content of invalid) {
        let calls = 0;
        const result = await withFetch(async () => { calls++; return reply(content); },
          () => expandSearchQuery(original, enabled));
        assert.equal(calls, 1, content);
        assert.equal(result.source, 'dictionary', content);
        assert.deepEqual(result.queries, [original, dictionaryQuery], content);
      }
    });

    await test('unsafe, non-English, oversized, and invalid tokens reject the entire model expansion', async () => {
      for (const term of [
        '', '   ', 'a'.repeat(161), `${' '.repeat(150)}object detection`, '12345',
        '无人机 detection', 'https://example.org/paper', 'www.example.org', 'example.org',
        'doi:10.1234/invented', '10.1234/invented', 'fetch("url")', 'process.exit()',
        'fetch ()', '```json', '<script>alert(1)</script>', '{"terms":[]}', 'DROP TABLE papers',
        '[DONE]', '<|im_start|>', 'object detection; execute code',
        'UAV\u0000detection', 'UAV\tdetection', 'UAV\ndetection', 'UAV\rdetection',
        'UAV\u007fdetection', 'UAV\u0085detection', 'UAV\u200bdetection',
        'UAV\u202edetection', 'UAV\u2028detection',
      ]) {
        const result = await withFetch(async () => reply(JSON.stringify({ terms: [dictionaryQuery, term] })),
          () => expandSearchQuery(original, enabled));
        assert.equal(result.source, 'dictionary', JSON.stringify(term));
        assert.deepEqual(result.queries, [original, dictionaryQuery], JSON.stringify(term));
      }
    });

    await test('proxy, transport, and parsing failures use the dictionary without retries', async () => {
      for (const stub of [
        async () => { throw new Error('mock network failure'); },
        async () => { throw new DOMException('mock upstream abort', 'AbortError'); },
        async () => new Response('unavailable', { status: 503 }),
        async () => new Response('<html>not JSON</html>'),
        async () => reply(JSON.stringify({ terms: [dictionaryQuery] }), { ok: false }),
        async () => reply(JSON.stringify({ terms: [dictionaryQuery] }), { mode: 'local' }),
        async () => reply(''),
      ]) {
        let calls = 0;
        const result = await withFetch(async (...args) => { calls++; return stub(...args); },
          () => expandSearchQuery(original, enabled));
        assert.equal(calls, 1);
        assert.equal(result.source, 'dictionary');
        assert.deepEqual(result.queries, [original, dictionaryQuery]);
        assert.match(result.note, /不可用/);
      }
    });

    await test('model failure with incomplete dictionary coverage requests manual English', async () => {
      const query = '无人机未收录主题';
      const result = await withFetch(async () => reply('{"terms":["https://example.org"]}'),
        () => expandSearchQuery(query, enabled));
      assert.equal(result.source, 'original');
      assert.deepEqual(result.queries, [query]);
      assert.match(result.note, /请补充英文/);
    });

    await test('input validation rejects blanks, nonstrings, excessive lengths, and control characters before any request', async () => {
      for (const query of ['', '   ', '\u3000', null, undefined, 42, {}, [], 'a'.repeat(601), '检索\n词', 'UAV\u0000', '检索\u200b词', '检索\u202e词']) {
        await assert.rejects(expandSearchQuery(query, enabled), /字符串|不能为空|600|控制字符/);
        assert.throws(() => expandQueryWithDictionary(query), /字符串|不能为空|600|控制字符/);
      }
      for (const englishQuery of [null, 42, {}, [], 'a'.repeat(601), 'term\nquery', 'term\u0085query', 'term\u200bquery']) {
        await assert.rejects(expandSearchQuery(original, { ...enabled, englishQuery }), /字符串|600|控制字符/);
      }
      const boundary = 'a'.repeat(600);
      assert.deepEqual((await expandSearchQuery(boundary, enabled)).queries, [boundary]);
      assert.deepEqual((await expandSearchQuery(original, { ...enabled, englishQuery: boundary })).queries, [original, boundary]);
    });

    await test('pre-existing caller cancellation always throws AbortError on every path', async () => {
      for (const [query, options] of [
        [original, enabled], [original, local], [original, { ...enabled, enabled: false }],
        ['Transformer', enabled], [original, { ...enabled, englishQuery: dictionaryQuery }],
      ]) {
        const controller = new AbortController();
        controller.abort(new Error('custom cancellation reason'));
        await assert.rejects(expandSearchQuery(query, { ...options, signal: controller.signal }), { name: 'AbortError' });
      }
    });

    await test('active caller cancellation rejects even when the mocked request ignores its signal', async () => {
      const controller = new AbortController();
      let requestSignal;
      await withFetch(async (_, init) => {
        requestSignal = init.signal;
        queueMicrotask(() => controller.abort('user stopped'));
        return new Promise(() => {});
      }, async () => {
        await assert.rejects(expandSearchQuery(original, { ...enabled, signal: controller.signal }), { name: 'AbortError' });
      });
      assert.equal(requestSignal.aborted, true);
    });

    await test('caller cancellation wins over a simultaneously returned valid model response', async () => {
      const controller = new AbortController();
      await withFetch(async () => {
        controller.abort();
        return reply(JSON.stringify({ terms: [dictionaryQuery] }));
      }, async () => {
        await assert.rejects(expandSearchQuery(original, { ...enabled, signal: controller.signal }), { name: 'AbortError' });
      });
    });

    await test('the model deadline is eight seconds and falls back even when the request ignores abort', async () => {
      const previousSetTimeout = globalThis.setTimeout;
      const previousClearTimeout = globalThis.clearTimeout;
      const durations = [];
      const cleared = [];
      globalThis.setTimeout = (callback, milliseconds) => {
        durations.push(milliseconds);
        queueMicrotask(callback);
        return previousSetTimeout(() => {}, 0);
      };
      globalThis.clearTimeout = handle => { cleared.push(handle); return previousClearTimeout(handle); };
      try {
        for (const query of [original, '无人机未收录主题']) {
          let requestSignal;
          let complete;
          const result = await withFetch(async (_, init) => {
            requestSignal = init.signal;
            return new Promise(resolve => { complete = resolve; });
          }, () => expandSearchQuery(query, enabled));
          assert.equal(requestSignal.aborted, true);
          assert.equal(requestSignal.reason.name, 'TimeoutError');
          assert.match(result.note, /超时/);
          if (query === original) {
            assert.equal(result.source, 'dictionary');
            assert.deepEqual(result.queries, [query, dictionaryQuery]);
          } else {
            assert.equal(result.source, 'original');
            assert.deepEqual(result.queries, [query]);
            assert.match(result.note, /请补充英文/);
          }
          complete(reply(JSON.stringify({ terms: ['late model result'] })));
          await new Promise(resolve => setImmediate(resolve));
          assert.ok(!result.queries.includes('late model result'));
        }
        assert.deepEqual(durations, [8_000, 8_000]);
        assert.equal(cleared.length, 2);
      } finally {
        globalThis.setTimeout = previousSetTimeout;
        globalThis.clearTimeout = previousClearTimeout;
      }
    });

    await test('completed, invalid, and cancelled model requests clear their deadline timer', async () => {
      const previousSetTimeout = globalThis.setTimeout;
      const previousClearTimeout = globalThis.clearTimeout;
      const timers = [];
      const cleared = [];
      globalThis.setTimeout = (callback, milliseconds, ...args) => {
        const handle = previousSetTimeout(callback, milliseconds, ...args);
        timers.push(handle);
        return handle;
      };
      globalThis.clearTimeout = handle => { cleared.push(handle); return previousClearTimeout(handle); };
      try {
        await withFetch(async () => reply(JSON.stringify({ terms: [dictionaryQuery] })),
          () => expandSearchQuery(original, enabled));
        await withFetch(async () => reply('invalid'), () => expandSearchQuery(original, enabled));
        const controller = new AbortController();
        await withFetch(async () => { controller.abort(); return new Promise(() => {}); }, async () => {
          await assert.rejects(expandSearchQuery(original, { ...enabled, signal: controller.signal }), { name: 'AbortError' });
        });
        assert.equal(timers.length, 3);
        assert.deepEqual(cleared, timers);
      } finally {
        globalThis.setTimeout = previousSetTimeout;
        globalThis.clearTimeout = previousClearTimeout;
      }
    });
  } finally {
    globalThis.fetch = previousFetch;
    assert.equal(unexpectedRequests, 0, 'Local, manual, disabled, English, and invalid-input paths must not call the model.');
  }
});
