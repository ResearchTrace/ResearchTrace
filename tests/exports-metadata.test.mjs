import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

await withModules(async ({ load, types }) => {
  const { metadataFingerprint } = await load('lib/metadata');
  const { exportBibtex, exportPaperCsv } = await load('lib/exports');
  const paper = { id: 'p', title: 'Verified paper', authors: ['Ada Lovelace'], year: 2024, doi: '10.1234/verified', source: 'OpenAlex',
    fullTextStatus: 'metadata-only', metadataStatus: 'verified', readingStatus: 'to-read', addedAt: '2026-01-01T00:00:00Z', notes: '' };
  paper.metadataCheck = { version: 1, status: 'verified', provider: 'Crossref', checkedAt: '2026-12-19T00:00:00Z', doi: paper.doi,
    fingerprint: metadataFingerprint(paper), checks: { doi: true, title: true, authors: true, year: true }, reasons: [] };
  async function capture(run) {
    const previous = { document: globalThis.document, window: globalThis.window, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    const blobs = [];
    const anchor = { href: '', download: '', click() {}, remove() {} };
    globalThis.document = { createElement: () => anchor, body: { append() {} } };
    globalThis.window = { setTimeout: callback => callback() };
    URL.createObjectURL = blob => { blobs.push(blob); return 'blob:test'; };
    URL.revokeObjectURL = () => {};
    try { run(); return Promise.all(blobs.map(blob => blob.text())); }
    finally {
      if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
      if (previous.window === undefined) delete globalThis.window; else globalThis.window = previous.window;
      URL.createObjectURL = previous.create; URL.revokeObjectURL = previous.revoke;
    }
  }
  await test('BibTeX export excludes unverified, retracted and modified records', async () => {
    const texts = await capture(() => exportBibtex([paper, { ...paper, id: 'unverified', title: 'Unverified paper', metadataStatus: 'needs-review' },
      { ...paper, id: 'modified', title: 'Edited after verification' }, { ...paper, id: 'retracted', isRetracted: true }], 'project'));
    assert.equal(texts.length, 1); assert.equal((texts[0].match(/^@/gm) ?? []).length, 1);
    assert.match(texts[0], /Verified paper/); assert.doesNotMatch(texts[0], /Unverified paper|Edited after verification/);
    assert.equal((await capture(() => exportBibtex([{ ...paper, metadataStatus: 'needs-review' }], 'project'))).length, 0);
  });
  await test('CSV retains all records with their verification states and provenance', async () => {
    const project = { ...types.createProject('CSV'), papers: [paper, { ...paper, id: 'pending', title: 'Pending paper', metadataStatus: 'needs-review', metadataCheck: undefined },
      { ...paper, id: 'stale', title: 'Modified CSV paper' }] };
    const texts = await capture(() => exportPaperCsv(project));
    assert.equal(texts.length, 1); assert.match(texts[0], /Verified paper/); assert.match(texts[0], /Pending paper/);
    assert.match(texts[0], /verified/); assert.match(texts[0], /needs-review/); assert.match(texts[0], /Crossref/);
    const staleRow = texts[0].split('\n').find(line => line.includes('Modified CSV paper'));
    assert.match(staleRow, /"needs-review"/);
  });
});
