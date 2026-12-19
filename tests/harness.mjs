import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'vite';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const samples = [
  ['1506.02640', 'You Only Look Once: Unified, Real-Time Object Detection'],
  ['1706.03762', 'Attention Is All You Need'],
  ['2104.11892', 'A Survey of Modern Deep Learning based Object Detection Models'],
];

export async function withModules(run) {
  const vite = await createServer({ configFile: false, envFile: false, server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'error' });
  try {
    const load = name => vite.ssrLoadModule(`/src/${name}.ts`);
    const [types, review, migration, llm] = await Promise.all(['types', 'lib/review', 'lib/migration', 'lib/llm'].map(load));
    await run({ load, types, review, migration, llm });
  } finally {
    await vite.close();
  }
}

export async function withLoopback(run) {
  const { createProxyServer } = await import('../server/proxy.mjs');
  const server = createProxyServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const previous = globalThis.fetch;
  globalThis.fetch = (url, init) => previous(typeof url === 'string' && url.startsWith('/api/') ? new URL(url, base) : url, init);
  try { await run(); }
  finally { globalThis.fetch = previous; server.closeAllConnections(); server.close(); }
}

export async function parseSamples(files, load) {
  if (files.length !== samples.length) throw new Error('请按 1506.02640、1706.03762、2104.11892 的顺序传入三篇 PDF 路径');
  const { extractPages } = await load('lib/pdf');
  const papers = [];
  const pages = {};
  for (let i = 0; i < samples.length; i++) {
    const [id, title] = samples[i];
    const data = new Uint8Array(await readFile(files[i]));
    const fileHash = createHash('sha256').update(data).digest('hex');
    const doc = await getDocument({ data, useSystemFonts: true, isEvalSupported: false, verbosity: 0 }).promise;
    const parsed = await extractPages(doc);
    if (!parsed.pages[0].text.replace(/\s/g, '').toLowerCase().includes(title.slice(0, 16).replace(/\s/g, '').toLowerCase())) throw new Error(`论文 ${id} 的首页与预期不符。`);
    papers.push({ id, title, fileHash, authors: [], notes: '', source: 'Local import', fullTextStatus: 'fulltext', metadataStatus: 'needs-review', readingStatus: 'to-read', addedAt: new Date().toISOString(), pageCount: parsed.pages.length });
    pages[id] = parsed.pages;
  }
  return { papers, pages };
}
