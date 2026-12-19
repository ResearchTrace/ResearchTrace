import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { createServer } from 'vite';

// Synthetic fixtures only. This suite does not load Vite config/.env, open an
// IndexedDB database, make a network request, or read real research documents.
const root = fileURLToPath(new URL('../', import.meta.url));
const vite = await createServer({ root, configFile: false, envFile: false, publicDir: false, server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'error' });
const previousFetch = globalThis.fetch;
const previousSessionStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: () => null } });
globalThis.fetch = async () => { throw new Error('Unexpected network access in literature analysis test'); };
const hashA = 'a'.repeat(64);
const hashB = 'b'.repeat(64);
const abstract = 'We study reliable document comparison using a compact model. The dataset contains synthetic research examples. Future work will address broader evaluation conditions.';
const pages = [
  { page: 1, text: 'We address the problem of reliable scientific document comparison.\n\nWe propose a compact framework using source ownership and contiguous quotations.\n\nThe dataset contains synthetic research examples with fixed training and test splits.' },
  { page: 3, text: 'The evaluation metrics include precision and recall on the fixed test split. Results show improved recall under the stated experimental conditions.' },
  { page: 9, text: 'The limitations include a small synthetic dataset and restricted evaluation conditions. Future work will investigate multilingual scientific articles.' },
];
function paper(id, changes = {}) {
  return { id, title: `Synthetic paper ${id}`, authors: ['Synthetic Author'], year: 2026, venue: 'Synthetic Journal', source: 'Local import', fullTextStatus: 'fulltext', fileHash: hashA, metadataStatus: 'needs-review', readingStatus: 'to-read', addedAt: '2026-01-01T00:00:00.000Z', notes: '', ...changes };
}
function project(papers = [paper('a'), paper('b', { abstract })]) {
  return { id: 'synthetic-project', name: 'Synthetic literature comparison', focus: 'Synthetic source-backed comparison', description: '', keywords: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', papers, evidences: [], comparisons: {}, gaps: [], outline: [], draftText: '' };
}
function document(paperId, changes = {}) {
  return { paperId, fileName: `${paperId}.pdf`, blob: new Blob(['synthetic PDF fixture']), fileHash: hashA, pages: pages.map((page) => ({ ...page })), savedAt: '2026-01-01T00:00:00.000Z', ...changes };
}
const readDocument = async (id) => id === 'a' ? document(id) : undefined;
const clone = (value) => JSON.parse(JSON.stringify(value));
function provenance() {
  return {
    source: 'OpenAlex', sourceUrl: 'https://example.invalid/synthetic-record', metadataStatus: 'verified',
    citationCount: 0, citationCountDate: '2026-12-01', publicationDate: '2026-02-01', workType: 'article',
    issn: ['1234-5678', '2345-6789'], issnL: '1234-5678',
    metadataCheck: {
      version: 1, status: 'verified', checkedAt: '2026-12-01T12:00:00.000Z', provider: 'Crossref',
      recordUrl: 'https://example.invalid/doi-record', doi: '10.0000/synthetic', fingerprint: 'synthetic-metadata-fingerprint',
      checks: { doi: true, title: true, authors: true, year: true }, reasons: ['Synthetic verification fixture'],
    },
    journalIndexes: [{ index: 'SCIE', issn: '1234-5678', year: 2026, source: 'Synthetic index table', version: 'fixture-v1' }],
    journalQuartiles: [{ system: 'jcr', issn: '1234-5678', year: 2026, category: 'Synthetic category', quartile: 2, source: 'Synthetic ranking table', version: 'fixture-v1' }],
  };
}
const firstQuote = (source) => source.text.split(/(?<=[.!?])\s+|(?<=[。！？])/u).find((sentence) => sentence.trim().length >= 40).trim();
function citation(paper) {
  return { paperId: paper.paperId, sourceKey: paper.sources[0].key, quote: firstQuote(paper.sources[0]) };
}
function modelReply(input) {
  const available = input.papers.filter((paper) => paper.sources.length);
  return {
    matrix: available.map((paper) => ({ paperId: paper.paperId, cells: { method: { text: `Model summary for ${paper.paperId}`, citations: [citation(paper)], semanticVerified: true } } })),
    insights: [{ kind: 'check', statement: 'Check whether the study conditions support a comparison.', citations: available.slice(0, 2).map(citation), semanticVerified: true }],
  };
}
async function withModel(reply, run) {
  const fetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/llm/chat');
    const body = JSON.parse(options.body);
    const input = JSON.parse(body.messages[1].content);
    requests.push({ input, body });
    const value = await reply(input, requests.length);
    return new Response(JSON.stringify({ ok: true, mode: 'llm', content: JSON.stringify(value) }), { status: 200 });
  };
  try { return await run(requests); } finally { globalThis.fetch = fetch; }
}

try {
  const analysis = await vite.ssrLoadModule('/src/lib/literature-analysis.ts');
  const { LiteratureAnalysisPage } = await vite.ssrLoadModule('/src/components/LiteratureAnalysisPage.tsx');
  const { buildAnalysisReport, validateReportSnapshot, reportCitationStatus, inspectAnalysisMaterials, isAnalysisReportStale, ANALYSIS_MISSING, ANALYSIS_UNAVAILABLE } = analysis;

  await test('assigned TypeScript modules pass strict semantic checks without emitting files', () => {
    const configuration = ts.readConfigFile(`${root}/tsconfig.json`, ts.sys.readFile);
    assert.equal(configuration.error, undefined);
    const parsed = ts.parseJsonConfigFileContent(configuration.config, ts.sys, root);
    const filenames = [`${root}/src/lib/literature-analysis.ts`, `${root}/src/components/LiteratureAnalysisPage.tsx`];
    const program = ts.createProgram(filenames, { ...parsed.options, noEmit: true, incremental: false });
    const owned = new Set(filenames.map((name) => ts.sys.resolvePath(name).replaceAll('\\', '/')));
    const diagnostics = ts.getPreEmitDiagnostics(program).filter((diagnostic) => !diagnostic.file || owned.has(ts.sys.resolvePath(diagnostic.file.fileName).replaceAll('\\', '/')));
    assert.deepEqual(diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')), []);
  });

  await test('local reports prefer saved fulltext, label abstracts, snapshot bibliography and freeze nested data', async () => {
    const input = project();
    const report = await buildAnalysisReport(input, ['b', 'a'], { local: true, readDocument });
    assert.equal(validateReportSnapshot(report), true);
    assert.deepEqual(report.paperIds, ['a', 'b']);
    assert.deepEqual(report.papers.map((paper) => paper.materialStatus), ['fulltext', 'abstract']);
    assert.equal(report.mode, 'local');
    assert.equal(report.semanticVerified, false);
    assert.match(report.note, /本地规则摘录/);
    assert.deepEqual(report.insights, []);
    assert.deepEqual(report.dimensions.map((dimension) => dimension.key), ['research_question', 'method', 'dataset', 'metrics', 'results', 'limitations']);
    assert.match(report.matrix[0].cells.limitations.text, /limitations|Future work/);
    for (const snapshot of report.papers) {
      for (const source of snapshot.sources) {
        assert.equal(source.textHash, createHash('sha256').update(source.text).digest('hex'));
        assert.equal(source.paperId, snapshot.paperId);
        assert.equal(source.kind, snapshot.materialStatus);
        if (source.kind === 'abstract') assert.deepEqual([source.page, source.fileHash], [undefined, undefined]);
      }
      for (const cell of Object.values(report.matrix.find((row) => row.paperId === snapshot.paperId).cells)) {
        assert.equal(cell.semanticVerified, false);
        assert.ok(cell.citations.every((entry) => reportCitationStatus(report, entry) === snapshot.materialStatus));
        if (cell.citations.length) assert.equal(cell.text, cell.citations[0].quote);
      }
    }
    assert.equal(Object.isFrozen(report), true);
    assert.equal(Object.isFrozen(report.papers[0].sources[0]), true);
    assert.equal(Object.isFrozen(report.matrix[0].cells.method.citations), true);
    input.papers[0].title = 'Edited after generation';
    input.papers[0].authors.push('Later Author');
    assert.equal(report.papers[0].title, 'Synthetic paper a');
    assert.deepEqual(report.papers[0].authors, ['Synthetic Author']);
    assert.equal(validateReportSnapshot(clone(report)), true);
  });

  await test('bibliography is detached before asynchronous document reads start', async () => {
    const input = project();
    const report = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument: async (id) => {
      input.name = 'Changed during run';
      input.papers[0].title = 'Changed during run';
      input.papers[1].abstract = 'Removed';
      return id === 'a' ? document(id) : undefined;
    } });
    assert.equal(report.projectName, 'Synthetic literature comparison');
    assert.equal(report.papers[0].title, 'Synthetic paper a');
    assert.equal(report.papers[1].materialStatus, 'abstract');
  });

  await test('provenance snapshots copy complete existing review records and detach nested index records before awaiting', async () => {
    const expected = provenance();
    const input = project([paper('a', provenance()), paper('b', { abstract })]);
    const report = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument: async (id) => {
      input.papers[0].metadataCheck.reasons.push('Changed during generation');
      input.papers[0].metadataCheck.checks.doi = false;
      input.papers[0].journalIndexes[0].source = 'Changed during generation';
      input.papers[0].journalQuartiles[0].quartile = 4;
      input.papers[0].issn.push('9999-9999');
      return readDocument(id);
    } });
    const snapshot = report.papers[0];
    for (const key of Object.keys(expected)) assert.deepEqual(snapshot[key], expected[key], key);
    assert.equal(validateReportSnapshot(report), true);
    assert.equal(Object.isFrozen(snapshot.metadataCheck), true);
    assert.equal(Object.isFrozen(snapshot.metadataCheck.checks), true);
    assert.equal(Object.isFrozen(snapshot.metadataCheck.reasons), true);
    assert.equal(Object.isFrozen(snapshot.journalIndexes[0]), true);
    assert.equal(Object.isFrozen(snapshot.journalQuartiles[0]), true);
    assert.equal(Object.isFrozen(snapshot.issn), true);
    assert.equal(Object.isFrozen(input.papers[0].metadataCheck.reasons), false);
  });

  await test('absent bibliographic review and index fields stay absent with no catalog lookup or metadata synthesis', async () => {
    const sparse = paper('a');
    delete sparse.source;
    delete sparse.metadataStatus;
    const input = project([sparse, paper('b', { abstract })]);
    input.journalIndexes = { importedAt: '2026-01-01T00:00:00.000Z', fileName: 'synthetic-index.csv', entries: provenance().journalIndexes };
    input.journalRankings = { importedAt: '2026-01-01T00:00:00.000Z', fileName: 'synthetic-rankings.csv', entries: provenance().journalQuartiles };
    const report = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument });
    for (const key of ['source', 'sourceUrl', 'metadataStatus', 'metadataCheck', 'journalIndexes', 'journalQuartiles', 'citationCount', 'citationCountDate', 'publicationDate', 'workType', 'issn', 'issnL']) {
      assert.equal(Object.hasOwn(report.papers[0], key), false, key);
    }
    assert.equal(validateReportSnapshot(report), true);
  });

  await test('all optional provenance fields participate in input fingerprints and stale comparison', async () => {
    const input = project([paper('a', provenance()), paper('b', { abstract })]);
    const report = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument });
    assert.equal(await isAnalysisReportStale(report, input, ['a', 'b'], { readDocument }), false);
    const changes = [
      (paper) => { paper.source = '手动录入'; },
      (paper) => { paper.metadataStatus = 'needs-review'; },
      (paper) => { paper.metadataCheck.reasons.push('New review result'); },
      (paper) => { paper.metadataCheck.checks.title = false; },
      (paper) => { paper.journalIndexes[0].version = 'fixture-v2'; },
      (paper) => { paper.journalQuartiles[0].quartile = 3; },
      (paper) => { paper.citationCount = 1; },
      (paper) => { paper.citationCountDate = '2026-12-02'; },
      (paper) => { paper.publicationDate = '2026-03-01'; },
      (paper) => { paper.workType = 'review'; },
      (paper) => { paper.issn.push('3456-7890'); },
      (paper) => { paper.issnL = '2345-6789'; },
    ];
    for (const change of changes) {
      const changed = clone(input);
      change(changed.papers[0]);
      assert.equal(await isAnalysisReportStale(report, changed, ['a', 'b'], { readDocument }), true, change.toString());
    }
  });

  await test('snapshot validation conservatively checks optional source, review, index and bibliography shapes', async () => {
    const report = await buildAnalysisReport(project([paper('a', provenance()), paper('b', { abstract })]), ['a', 'b'], { local: true, readDocument });
    for (const mutate of [
      (paper) => { paper.source = 'Unrecognized provider'; },
      (paper) => { paper.metadataStatus = 'unverified'; },
      (paper) => { paper.metadataCheck.status = 'made-up'; },
      (paper) => { delete paper.metadataCheck.checks.year; },
      (paper) => { paper.metadataCheck.checks.doi = 'yes'; },
      (paper) => { paper.metadataCheck.reasons = 'not an array'; },
      (paper) => { paper.journalIndexes[0].index = 'invented'; },
      (paper) => { paper.journalIndexes[0].year = '2026'; },
      (paper) => { paper.journalQuartiles[0].quartile = 5; },
      (paper) => { paper.journalQuartiles[0].quartile = '2'; },
      (paper) => { paper.citationCount = -1; },
      (paper) => { paper.citationCountDate = 2026; },
      (paper) => { paper.publicationDate = {}; },
      (paper) => { paper.workType = 'dataset'; },
      (paper) => { paper.issn = '1234-5678'; },
      (paper) => { paper.issnL = 12345678; },
    ]) {
      const invalid = clone(report);
      mutate(invalid.papers[0]);
      assert.equal(validateReportSnapshot(invalid), false, mutate.toString());
    }
    const withoutOptional = clone(report);
    for (const paper of withoutOptional.papers) for (const key of Object.keys(provenance())) delete paper[key];
    assert.equal(validateReportSnapshot(withoutOptional), true);
  });

  await test('selection enforces two to five distinct existing project papers before reading materials', async () => {
    let reads = 0;
    const options = { local: true, readDocument: async () => { reads += 1; return undefined; } };
    const input = project(Array.from({ length: 6 }, (_, index) => paper(String(index))));
    await assert.rejects(buildAnalysisReport(input, ['0'], options), /2–5/);
    await assert.rejects(buildAnalysisReport(input, ['0', '0'], options), /2–5/);
    await assert.rejects(buildAnalysisReport(input, input.papers.map((paper) => paper.id), options), /2–5/);
    await assert.rejects(buildAnalysisReport(input, ['0', 'absent'], options), /不在当前课题/);
    assert.equal(reads, 0);
  });

  await test('at least two papers must have usable material, regardless of fullTextStatus flags', async () => {
    const input = project([paper('a'), paper('b', { fullTextStatus: 'fulltext' })]);
    await assert.rejects(buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument }), /至少两篇/);
    const summaries = await inspectAnalysisMaterials(input.papers, { readDocument });
    assert.deepEqual(summaries.map((entry) => entry.materialStatus), ['fulltext', 'unavailable']);
  });

  await test('stored hash mismatch or missing declared hash falls back to a labelled abstract', async () => {
    for (const storedHash of [hashB, undefined]) {
      const input = project([paper('a', { abstract }), paper('b', { abstract })]);
      const report = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument: async (id) => id === 'a' ? document(id, { fileHash: storedHash }) : undefined });
      assert.equal(report.papers[0].materialStatus, 'abstract');
      assert.match(report.papers[0].materialNote, /指纹不一致/);
      assert.ok(report.papers[0].sources.every((source) => source.kind === 'abstract' && !source.page && !source.fileHash));
    }
  });

  await test('stored-only file hashes also require fallback because they cannot be matched to the paper record', async () => {
    const input = project([paper('a', { fileHash: undefined, abstract }), paper('b', { abstract })]);
    const report = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument });
    assert.equal(report.papers[0].materialStatus, 'abstract');
    assert.match(report.papers[0].materialNote, /无法互相核对/);
  });

  await test('saved usable pages take precedence over stale fullTextStatus and support legacy records without hashes', async () => {
    const input = project([paper('a', { fullTextStatus: 'metadata-only', fileHash: undefined, abstract }), paper('b', { abstract })]);
    const report = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument: async (id) => id === 'a' ? document(id, { fileHash: undefined, blob: undefined }) : undefined });
    assert.equal(report.papers[0].materialStatus, 'fulltext');
    assert.match(report.papers[0].materialNote, /未保存文件指纹/);
    assert.equal(validateReportSnapshot(report), true);
  });

  await test('wrong document ownership, unreadable pages, duplicate conflicting pages and abstract placeholders are unavailable', async () => {
    const input = project([paper('a'), paper('b', { abstract: 'No abstract available.' }), paper('c', { abstract: '暂无摘要' }), paper('d', { abstract })]);
    const summaries = await inspectAnalysisMaterials(input.papers, { readDocument: async (id) => {
      if (id === 'a') return document('other-paper');
      if (id === 'b') return document(id, { pages: [{ page: 0, text: abstract }, { page: 1, text: 'page 1' }, { page: 1.5, text: abstract }] });
      if (id === 'c') return document(id, { pages: [{ page: 1, text: abstract }, { page: 1, text: pages[0].text }] });
      throw new Error('Synthetic storage failure');
    } });
    assert.deepEqual(summaries.map((entry) => entry.materialStatus), ['unavailable', 'unavailable', 'unavailable', 'abstract']);
    assert.match(summaries[0].materialNote, /归属不一致/);
  });

  await test('unavailable selected papers remain explicit and contribute no sources or findings', async () => {
    const input = project([paper('a'), paper('b', { abstract }), paper('c')]);
    const report = await buildAnalysisReport(input, ['a', 'b', 'c'], { local: true, readDocument });
    assert.equal(report.papers[2].materialStatus, 'unavailable');
    assert.deepEqual(report.papers[2].sources, []);
    assert.ok(Object.values(report.matrix[2].cells).every((cell) => cell.text === ANALYSIS_UNAVAILABLE && cell.citations.length === 0));
    assert.equal(validateReportSnapshot(report), true);
  });

  await test('fulltext sampling includes the beginning, middle and document end within the complete 14,000-token input budget', async () => {
    const manyPages = Array.from({ length: 80 }, (_, index) => ({
      page: index + 1,
      text: `BEGIN PAGE ${index + 1}. ${'This synthetic paragraph describes evaluation conditions and limitations in sufficient detail. '.repeat(85)} END PAGE ${index + 1}.`,
    }));
    const input = project(Array.from({ length: 5 }, (_, index) => paper(String(index))));
    await withModel((payload) => {
      assert.ok(JSON.stringify(payload).length <= 42_000);
      for (const item of payload.papers) {
        assert.match(item.sources[0].text, /BEGIN PAGE 1/);
        assert.match(item.sources.at(-1).text, /END PAGE 80\.$/);
        assert.ok(item.sources.some((source) => source.page > 1 && source.page < 80));
        assert.ok(item.sources.every((source) => source.header.includes(`[source ${source.key}`) && source.header.includes(`page ${source.page}`)));
      }
      return modelReply(payload);
    }, async (requests) => {
      const report = await buildAnalysisReport(input, input.papers.map((paper) => paper.id), { readDocument: async (id) => document(id, { pages: manyPages }) });
      assert.equal(report.mode, 'llm');
      assert.equal(report.truncated, true);
      assert.ok(report.usedTokens <= 14_000);
      assert.equal(report.usedTokens, Math.ceil(JSON.stringify(requests[0].input).length / 3));
      const sources = report.papers.flatMap((paper) => paper.sources);
      assert.equal(new Set(sources.map((source) => source.key)).size, sources.length);
      assert.equal(validateReportSnapshot(report), true);
    });
  });

  await test('long abstracts sample the final paragraph and never acquire PDF page claims', async () => {
    const longAbstract = `ABSTRACT BEGIN. ${'The synthetic dataset supports a carefully bounded analysis of document comparison. '.repeat(400)} ABSTRACT END.`;
    const input = project([paper('a', { abstract: longAbstract }), paper('b', { abstract: longAbstract })]);
    const report = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument: async () => undefined });
    for (const item of report.papers) {
      assert.match(item.sources[0].text, /ABSTRACT BEGIN/);
      assert.match(item.sources.at(-1).text, /ABSTRACT END\.$/);
      assert.ok(item.sources.every((source) => source.paragraph === 1 && source.page === undefined));
    }
    assert.equal(report.truncated, true);
  });

  await test('model output is tied to exact paper/source ownership and cross-paper items require two distinct valid papers', async () => {
    await withModel((input) => {
      const [a, b] = input.papers;
      const goodA = citation(a);
      const goodB = citation(b);
      return {
        matrix: [
          { paperId: 'a', cells: { method: { text: 'An evidence-linked model summary.', semanticVerified: true, citations: [goodA,
            { ...goodA, paperId: 'b' }, { ...goodA, sourceKey: 'invented-source' }, { ...goodA, quote: 'We address' },
            { ...goodA, page: 900 }, { ...goodA, paragraph: 900 }, { ...goodA, kind: 'abstract' },
            { ...goodA, quote: 'This contiguous quotation was completely invented by the model.' },
          ] } } },
          { paperId: 'b', cells: { results: { text: 'An unsupported result must disappear.', citations: [{ ...goodA, paperId: 'b' }] } } },
        ],
        insights: [
          { kind: 'commonality', statement: 'One-paper item must disappear.', citations: [goodA, goodA], paperIds: ['a', 'b'] },
          { kind: 'difference', statement: 'One valid paper is insufficient.', citations: [goodA, { ...goodB, sourceKey: 'missing' }] },
          { kind: 'check', statement: 'A bounded two-paper question.', citations: [goodA, goodB], paperIds: ['invented'], semanticVerified: true },
          { kind: 'conflict', statement: 'Unsupported kind.', citations: [goodA, goodB] },
        ],
      };
    }, async () => {
      const report = await buildAnalysisReport(project(), ['a', 'b'], { readDocument });
      assert.equal(report.mode, 'llm');
      assert.equal(report.matrix[0].cells.method.citations.length, 1);
      assert.equal(report.matrix[0].cells.method.semanticVerified, false);
      assert.equal(report.matrix[1].cells.results.text, ANALYSIS_MISSING);
      assert.equal(report.insights.length, 1);
      assert.deepEqual(report.insights[0].paperIds, ['a', 'b']);
      assert.equal(report.insights[0].kind, 'check');
      assert.equal(report.insights[0].semanticVerified, false);
      assert.equal(validateReportSnapshot(report), true);
    });
  });

  await test('normalized contiguous quotes accept case, ligatures and PDF line hyphenation while rejecting stitched text', async () => {
    const sourceText = 'We propose a trans-\nformer architecture with efﬁcient features for document comparison. Another sentence describes unrelated experimental details.';
    await withModel((input) => ({ matrix: [{ paperId: 'a', cells: { method: { text: 'Normalized provenance only.', citations: [
      { paperId: 'a', sourceKey: input.papers[0].sources[0].key, quote: 'we propose a transformer architecture with efficient features for document comparison.' },
      { paperId: 'a', sourceKey: input.papers[0].sources[0].key, quote: 'We propose a transformer architecture ... unrelated experimental details.' },
    ] } } }], insights: [] }), async () => {
      const report = await buildAnalysisReport(project(), ['a', 'b'], { readDocument: async (id) => id === 'a' ? document(id, { pages: [{ page: 1, text: sourceText }] }) : undefined });
      assert.equal(report.matrix[0].cells.method.citations.length, 1);
      assert.equal(reportCitationStatus(report, report.matrix[0].cells.method.citations[0]), 'fulltext');
    });
  });

  await test('a genuine quote from an unsent document page cannot validate against a sent fragment', async () => {
    const hidden = 'This hidden unsent sentence must never support the generated scientific claim.';
    let wasHidden = false;
    await withModel((input) => {
      const sent = input.papers[0].sources;
      wasHidden = sent.every((source) => !source.text.includes(hidden));
      assert.equal(wasHidden, true);
      return { matrix: [{ paperId: 'a', cells: { results: { text: 'Invented use of unsent material.', citations: [{ paperId: 'a', sourceKey: sent[0].key, quote: hidden }] } } }], insights: [] };
    }, async () => {
      const largePages = Array.from({ length: 60 }, (_, index) => ({ page: index + 1, text: index === 2 ? hidden : `${'This synthetic paragraph provides substantial material for sampling. '.repeat(90)} Page ${index + 1} end.` }));
      const report = await buildAnalysisReport(project(), ['a', 'b'], { readDocument: async (id) => id === 'a' ? document(id, { pages: largePages }) : undefined });
      assert.equal(wasHidden, true);
      assert.equal(report.mode, 'local');
      assert.doesNotMatch(JSON.stringify(report.matrix), /Invented use/);
      assert.match(report.note, /回退/);
    });
  });

  await test('model unavailable, invalid JSON and evidence-free answers yield labelled deterministic local fallback', async () => {
    const input = project();
    const expected = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument });
    for (const response of [
      () => { throw new Error('Synthetic offline failure'); },
      () => new Response(JSON.stringify({ ok: false, mode: 'local', error: 'Synthetic unavailable' })),
      () => new Response(JSON.stringify({ ok: true, mode: 'llm', content: 'invalid JSON' })),
      () => new Response(JSON.stringify({ ok: true, mode: 'llm', content: JSON.stringify({ matrix: [{ paperId: 'a', cells: { results: { text: 'Invented finding.', citations: [] } } }], insights: [] }) })),
    ]) {
      const fetch = globalThis.fetch;
      globalThis.fetch = async () => response();
      try {
        const report = await buildAnalysisReport(input, ['a', 'b'], { readDocument });
        assert.equal(report.mode, 'local');
        assert.match(report.note, /回退/);
        assert.deepEqual(report.matrix, expected.matrix);
        assert.deepEqual(report.insights, []);
        assert.equal(report.inputFingerprint, expected.inputFingerprint);
      } finally { globalThis.fetch = fetch; }
    }
  });

  await test('cancellation before reads, during material reads and during the model never creates a fallback report', async () => {
    const before = new AbortController();
    before.abort();
    let reads = 0;
    await assert.rejects(buildAnalysisReport(project(), ['a', 'b'], { signal: before.signal, readDocument: async () => { reads += 1; } }), { name: 'AbortError' });
    assert.equal(reads, 0);
    const duringRead = new AbortController();
    await assert.rejects(buildAnalysisReport(project(), ['a', 'b'], { signal: duringRead.signal, readDocument: async (id) => { duringRead.abort(); return document(id); } }), { name: 'AbortError' });
    const duringModel = new AbortController();
    await withModel((input) => { duringModel.abort(); return modelReply(input); }, async () => {
      await assert.rejects(buildAnalysisReport(project(), ['a', 'b'], { signal: duringModel.signal, readDocument }), { name: 'AbortError' });
    });
  });

  await test('citation status rejects short quotes, forged owners, wrong source fragments and ambiguous source keys', async () => {
    const report = await buildAnalysisReport(project(), ['a', 'b'], { local: true, readDocument });
    const good = report.matrix[0].cells.method.citations[0];
    assert.equal(reportCitationStatus(report, good), 'fulltext');
    assert.equal(reportCitationStatus(report, { ...good, paperId: 'b' }), 'invalid');
    assert.equal(reportCitationStatus(report, { ...good, quote: 'We propose' }), 'invalid');
    assert.equal(reportCitationStatus(report, { ...good, sourceKey: report.papers[0].sources.at(-1).key }), 'invalid');
    const ambiguous = clone(report);
    ambiguous.papers[1].sources[0].key = good.sourceKey;
    assert.equal(reportCitationStatus(ambiguous, good), 'invalid');
    assert.equal(validateReportSnapshot(ambiguous), false);
  });

  await test('snapshot validation rejects inconsistent dimensions, provenance, unsupported cells and semantic verification claims', async () => {
    const report = await buildAnalysisReport(project(), ['a', 'b'], { local: true, readDocument });
    const mutations = [
      (value) => { value.version = 2; },
      (value) => { value.dimensions.pop(); },
      (value) => { value.paperIds = ['a', 'a']; },
      (value) => { value.papers[0].sources[0].paperId = 'b'; },
      (value) => { value.papers[0].sources[0].fileHash = hashB; },
      (value) => { value.papers[1].sources[0].page = 1; },
      (value) => { value.papers[0].sources[0].textHash = 'not-sha256'; },
      (value) => { value.usedTokens = 14_001; },
      (value) => { value.matrix[0].cells.method.citations = []; },
      (value) => { value.matrix[0].cells.extra = value.matrix[0].cells.method; },
      (value) => { value.matrix[0].cells.method.citations[0].quote = 'An invented quotation without provenance in the source.'; },
      (value) => { value.semanticVerified = true; },
      (value) => { value.matrix[0].cells.method.semanticVerified = true; },
      (value) => { value.generatedAt = 'not a date'; },
      (value) => { value.matrix[1].paperId = 'a'; },
    ];
    for (const mutate of mutations) {
      const invalid = clone(report);
      mutate(invalid);
      assert.equal(validateReportSnapshot(invalid), false, mutate.toString());
    }
    assert.equal(validateReportSnapshot(null), false);
    assert.equal(validateReportSnapshot({}), false);
  });

  await test('cross-paper snapshot validation requires distinct valid papers and always-false semantic flags', async () => {
    await withModel(modelReply, async () => {
      const report = await buildAnalysisReport(project(), ['a', 'b'], { readDocument });
      for (const mutate of [
        (value) => { value.insights[0].semanticVerified = true; },
        (value) => { value.insights[0].citations = [value.insights[0].citations[0]]; },
        (value) => { value.insights[0].paperIds = ['a', 'invented']; },
        (value) => { value.mode = 'local'; },
      ]) {
        const invalid = clone(report);
        mutate(invalid);
        assert.equal(validateReportSnapshot(invalid), false);
      }
    });
  });

  await test('snapshot comparison tracks selection, bibliography, source text and file changes while ignoring unrelated notes', async () => {
    const input = project();
    const report = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument });
    assert.equal(await isAnalysisReportStale(report, input, ['b', 'a'], { readDocument }), false);
    assert.equal(await isAnalysisReportStale(report, input, ['a'], { readDocument }), true);
    assert.equal(await isAnalysisReportStale(report, { ...input, id: 'another-project' }, ['a', 'b'], { readDocument }), true);
    const changed = clone(input);
    changed.papers[0].title = 'Changed title';
    assert.equal(await isAnalysisReportStale(report, changed, ['a', 'b'], { readDocument }), true);
    assert.equal(await isAnalysisReportStale(report, input, ['a', 'b'], { readDocument: async (id) => id === 'a' ? document(id, { pages: [{ page: 1, text: `${pages[0].text} Changed input sentence.` }] }) : undefined }), true);
    const newFile = clone(input);
    newFile.papers[0].fileHash = hashB;
    assert.equal(await isAnalysisReportStale(report, newFile, ['a', 'b'], { readDocument: async (id) => id === 'a' ? document(id, { fileHash: hashB }) : undefined }), true);
    const unrelated = clone(input);
    unrelated.papers[0].notes = 'An unrelated reading note';
    unrelated.updatedAt = '2026-12-19T00:00:00.000Z';
    assert.equal(await isAnalysisReportStale(report, unrelated, ['a', 'b'], { readDocument }), false);
    const second = await buildAnalysisReport(input, ['b', 'a'], { local: true, readDocument });
    assert.equal(second.inputFingerprint, report.inputFingerprint);
  });

  await test('page preserves a saved report after selection changes, exports its snapshot and collapses legacy content', async () => {
    const input = project([paper('a', provenance()), paper('b', { abstract }), paper('c')]);
    const report = await buildAnalysisReport(input, ['a', 'b'], { local: true, readDocument });
    input.papers[0].title = 'Current changed title';
    const markup = renderToStaticMarkup(createElement(LiteratureAnalysisPage, {
      project: input, selectedIds: ['b', 'c'], report, busy: false, llmReady: false,
      onSelectionChange() {}, onGenerate() {}, onStop() {}, onOpenPdf() {}, onExportWord() {}, onExportJson() {},
      legacyContent: createElement('p', null, 'Synthetic legacy analysis'),
    }));
    assert.match(markup, /当前选集、书目信息或可用材料与生成时的快照不一致/);
    assert.match(markup, /Synthetic paper a/);
    assert.match(markup, /Current changed title/);
    assert.match(markup, /报告范围 2 篇论文/);
    assert.match(markup, /期刊收录 SCIE/);
    assert.match(markup, /JCR Q2/);
    assert.match(markup, /审核记录 verified/);
    assert.match(markup, /引用 0 次/);
    assert.match(markup, /<time dateTime="[^"]+"/);
    assert.doesNotMatch(markup.match(/<button[^>]*title="导出已保存报告的 Word 文件"[^>]*>/)[0], /disabled/);
    assert.doesNotMatch(markup.match(/<button[^>]*title="导出已保存报告快照，包含来源与引文"[^>]*>/)[0], /disabled/);
    assert.match(markup, /<details class="lap-legacy"><summary>/);
    assert.match(markup, /Synthetic legacy analysis/);
  });

  await test('page maximum selection disables all additional paper checkboxes and invalid reports cannot export', () => {
    const input = project(Array.from({ length: 6 }, (_, index) => paper(String(index))));
    const markup = renderToStaticMarkup(createElement(LiteratureAnalysisPage, {
      project: input, selectedIds: ['0', '1', '2', '3', '4'], report: { version: 1 }, busy: false, llmReady: true,
      onSelectionChange() {}, onGenerate() {}, onStop() {}, onOpenPdf() {}, onExportWord() {}, onExportJson() {},
    }));
    const checkboxes = markup.match(/<input type="checkbox"[^>]*>/g);
    assert.equal(checkboxes.length, 6);
    assert.equal(checkboxes.filter((checkbox) => /disabled/.test(checkbox)).length, 1);
    assert.match(checkboxes[5], /disabled/);
    assert.match(markup, /未通过快照结构或引文检查/);
    assert.match(markup.match(/<button[^>]*title="导出已保存报告的 Word 文件"[^>]*>/)[0], /disabled/);
  });
} finally {
  globalThis.fetch = previousFetch;
  if (previousSessionStorage) Object.defineProperty(globalThis, 'sessionStorage', previousSessionStorage);
  else delete globalThis.sessionStorage;
  await vite.close();
}
