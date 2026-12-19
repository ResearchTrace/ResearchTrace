import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

await withModules(async ({ load }) => {
  const { fetchRemotePdf, MAX_PDF_BYTES } = await load('lib/pdf');
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const requests = [];
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const response = body => new Response(body, { status: 200, headers: { 'content-type': 'application/pdf' } });

  await test('remote PDF fetch omits credentials and referrer and accepts PDF bytes', async () => {
    globalThis.window = { location: { origin: 'http://127.0.0.1:8787' } };
    globalThis.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      return response(pdf);
    };
    try {
      const result = await fetchRemotePdf('https://public.example/paper.pdf');
      assert.deepEqual([...result], [...pdf]);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].options.credentials, 'omit');
      assert.equal(requests[0].options.referrerPolicy, 'no-referrer');
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.window = originalWindow;
    }
  });

  await test('remote PDF CORS failure falls back to the same-origin bounded proxy', async () => {
    globalThis.window = { location: { origin: 'http://127.0.0.1:8787' } };
    globalThis.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).startsWith('https://')) throw new TypeError('CORS blocked');
      return response(pdf);
    };
    try {
      requests.length = 0;
      const result = await fetchRemotePdf('https://public.example/paper.pdf');
      assert.deepEqual([...result], [...pdf]);
      assert.equal(requests.length, 2);
      const proxy = new URL(requests[1].url);
      assert.equal(proxy.origin, 'http://127.0.0.1:8787');
      assert.equal(proxy.pathname, '/api/pdf');
      assert.equal(proxy.searchParams.get('url'), 'https://public.example/paper.pdf');
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.window = originalWindow;
    }
  });

  await test('remote PDF rejects non-PDF bodies and oversized streaming responses', async () => {
    globalThis.window = { location: { origin: 'http://127.0.0.1:8787' } };
    let content = new Response('<html>download page</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    globalThis.fetch = async url => {
      if (String(url).startsWith('http://')) return content;
      return content;
    };
    try {
      await assert.rejects(fetchRemotePdf('https://public.example/not-pdf'), /application\/pdf|PDF/);
      content = new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(MAX_PDF_BYTES));
          controller.enqueue(new Uint8Array(1));
          controller.close();
        },
      }), { status: 200, headers: { 'content-type': 'application/pdf' } });
      await assert.rejects(fetchRemotePdf('https://public.example/large'), /超过 60 MB/);
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.window = originalWindow;
    }
  });
});
