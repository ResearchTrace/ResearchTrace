import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

await withModules(async ({ load, types, migration }) => {
  const { buildAnalysisReport, isAnalysisReportStale, validateReportSnapshot } = await load('lib/literature-analysis');
  const { reportJson } = await load('lib/report-exports');
  const integration = await load('lib/app-integration');
  const { classifyLocalTask, resolveTaskPapers } = await load('lib/task-router');
  const { createReaderAnchor, buildStableParagraphs, validateReaderAnchor } = await load('lib/reader-tools');
  const { metadataFingerprint } = await load('lib/metadata');
  const clone = value => JSON.parse(JSON.stringify(value));
  const originalFetch = globalThis.fetch;
  const date = '2026-12-19T00:00:00.000Z';
  const pages = [{ page: 1, text: 'We address the problem of reliable document comparison. We propose a compact framework using source ownership and contiguous quotations. The dataset contains synthetic examples. Evaluation metrics include precision and recall. Results show improved recall under fixed conditions. Limitations include restricted evaluation conditions.' }];
  const quote = 'We propose a compact framework using source ownership and contiguous quotations.';
  const paper = id => ({ id, title: `Integration paper ${id}`, authors: ['Synthetic Author'], year: 2026,
    source: 'OpenAlex', sourceUrl: 'https://example.invalid/record', venue: 'Synthetic Journal', doi: `10.1234/${id}`,
    metadataStatus: 'verified', fullTextStatus: 'fulltext', fileHash: id === 'a' ? 'a'.repeat(64) : 'b'.repeat(64),
    readingStatus: 'to-read', addedAt: date, notes: '已有笔记必须保留。',
    citationCount: 0, citationCountDate: date, publicationDate: '2026-01-01', workType: 'article',
    issn: ['0028-0836'], issnL: '0028-0836',
    journalIndexes: [{ index: 'SCIE', issn: '0028-0836', year: 2026, source: 'Synthetic validation only', version: 'test' }],
    journalQuartiles: [{ system: 'jcr', issn: '0028-0836', year: 2026, category: 'Synthetic', quartile: 2, source: 'Synthetic validation only', version: 'test' }],
  });
  const project = types.createProject('Integration validation', 'Source-backed analysis');
  project.papers = [paper('a'), paper('b')];
  for (const item of project.papers) item.metadataCheck = {
    version: 1, status: 'verified', checkedAt: date, provider: 'Crossref', doi: item.doi,
    recordUrl: `https://api.crossref.org/works/${encodeURIComponent(item.doi)}`, fingerprint: metadataFingerprint(item),
    checks: { doi: true, title: true, authors: true, year: true }, reasons: ['Synthetic validation only'],
  };
  project.analysisReportSelection = ['a', 'b'];
  const readDocument = async id => {
    const owner = project.papers.find(item => item.id === id);
    return owner ? { paperId: id, fileName: `${id}.pdf`, fileHash: owner.fileHash, pages, savedAt: date } : undefined;
  };
  globalThis.fetch = async () => { throw new Error('Unexpected network access in integration regression'); };
  try {
    project.analysisReport = await buildAnalysisReport(project, ['a', 'b'], { local: true, readDocument });
    const anchor = createReaderAnchor('a', project.papers[0].fileHash, pages, 1, quote);
    assert.ok(anchor);
    project.papers[0].annotations = [{ id: 'annotation-a', anchor, category: 'method', comment: 'Keep this comment.', source: 'manual', status: 'accepted', createdAt: date }];
    project.papers[0].readingCard = {
      paperId: 'a', fileHash: project.papers[0].fileHash, background: '未报告', goal: '未报告', question: '未报告',
      innovation: '未报告', method: 'A source-backed method.', experiment: '未报告', dataset_metrics: '未报告',
      results: '未报告', limitations: '未报告', reproduction: '未报告', relevance: '未报告',
      evidence: [{ field: 'method', anchor }], updatedAt: date,
    };

    await test('unified navigation exposes the requested labels and retains old route aliases', () => {
      const labels = types.NAV_ITEMS.map(item => item.label);
      assert.ok(labels.includes('文献搜索'));
      assert.ok(labels.includes('文献资源库'));
      assert.equal(labels.filter(label => label === '文献分析').length, 1);
      for (const old of ['方向调研', '文献与资源库', '文献对比', '研究缺口']) assert.equal(labels.includes(old), false);
      assert.deepEqual(integration.navigationTarget('gaps'), { page: 'analysis', legacy: 'gaps' });
      for (const name of ['文献搜索', '方向调研']) assert.equal(classifyLocalTask(`打开${name}`).page, 'discover');
      for (const name of ['文献资源库', '文献与资源库']) assert.equal(classifyLocalTask(`打开${name}`).page, 'library');
      assert.equal(classifyLocalTask('生成文献分析报告').task, 'analysis');
      assert.equal(classifyLocalTask('比较我选中的论文').task, 'comparison');
      assert.equal(classifyLocalTask('生成研究缺口').task, 'gaps');
    });

    await test('report selections allow abstracts, deduplicate ownership and preserve an explicit empty set', () => {
      const mixed = { ...project, papers: [...project.papers, { ...paper('c'), fullTextStatus: 'abstract-only', abstract: quote }] };
      assert.deepEqual(integration.reportSelection(mixed, ['c', 'a', 'a', 'other']), ['c', 'a']);
      assert.deepEqual(integration.reportSelection(mixed, []), []);
      assert.equal(integration.samePaperSelection(['a', 'b'], ['b', 'a']), true);
      const intent = { v: 1, action: 'run_stage', task: 'analysis', selection: 'selected' };
      assert.deepEqual(resolveTaskPapers(mixed, intent, ['a', 'c']), { ok: true, paperIds: ['a', 'c'] });
      assert.equal(resolveTaskPapers(mixed, intent, ['a']).ok, false);
      assert.equal(resolveTaskPapers(mixed, { ...intent, selection: 'all' }, []).ok, true);
    });

    await test('schema-8 migration preserves complete saved report metadata and source hashes', async () => {
      const input = clone(project);
      input.schemaVersion = 7;
      const before = clone(input);
      const result = migration.migrateProjectData(input);
      assert.equal(result.schemaVersion, types.CURRENT_PROJECT_SCHEMA);
      assert.equal(validateReportSnapshot(result.analysisReport), true);
      assert.deepEqual(result.analysisReport, project.analysisReport);
      assert.deepEqual(result.analysisReport.papers[0].metadataCheck, project.analysisReport.papers[0].metadataCheck);
      assert.deepEqual(result.analysisReport.papers[0].journalIndexes, project.analysisReport.papers[0].journalIndexes);
      assert.deepEqual(result.analysisReport.papers[0].journalQuartiles, project.analysisReport.papers[0].journalQuartiles);
      assert.equal(result.papers[0].notes, project.papers[0].notes);
      assert.deepEqual(result.papers[0].annotations, project.papers[0].annotations);
      assert.deepEqual(input, before);
      const exported = JSON.parse(await reportJson(result.analysisReport));
      assert.equal(exported.validation.snapshotStatus, 'valid');
    });

    await test('backup restoration remaps every report reference and withdraws live material trust', async () => {
      const restored = migration.restoreProjectBackup({ format: 'researchtrace-project-v1', project: clone(project) });
      assert.notEqual(restored.id, project.id);
      const ids = new Set(restored.papers.map(item => item.id));
      assert.equal(validateReportSnapshot(restored.analysisReport), true);
      assert.equal(restored.analysisReport.projectId, restored.id);
      assert.notEqual(restored.analysisReport.id, project.analysisReport.id);
      assert.ok(restored.analysisReportSelection.every(id => ids.has(id)));
      assert.ok(restored.analysisReport.paperIds.every(id => ids.has(id)));
      for (const snapshot of restored.analysisReport.papers) {
        assert.ok(ids.has(snapshot.paperId));
        for (const source of snapshot.sources) assert.equal(source.paperId, snapshot.paperId);
      }
      for (const row of restored.analysisReport.matrix) {
        assert.ok(ids.has(row.paperId));
        for (const cell of Object.values(row.cells)) for (const citation of cell.citations) assert.equal(citation.paperId, row.paperId);
      }
      assert.equal(await isAnalysisReportStale(restored.analysisReport, restored, restored.analysisReportSelection, { readDocument: async () => undefined }), true);
      const exported = JSON.parse(await reportJson(restored.analysisReport));
      assert.equal(exported.validation.snapshotStatus, 'pending-verification');
      assert.match(restored.analysisReport.note, /备份恢复/);
    });

    await test('restored reading cards and annotations keep content with remapped untrusted anchors', () => {
      const restored = migration.restoreProjectBackup({ format: 'researchtrace-project-v1', project: clone(project) });
      const owner = restored.papers.find(item => item.title === project.papers[0].title);
      assert.equal(owner.notes, project.papers[0].notes);
      assert.equal(owner.fileHash, undefined);
      const annotation = owner.annotations[0];
      assert.notEqual(annotation.id, project.papers[0].annotations[0].id);
      assert.equal(annotation.anchor.paperId, owner.id);
      assert.equal(annotation.comment, 'Keep this comment.');
      assert.equal(annotation.anchor.quote, quote);
      assert.match(annotation.anchor.paragraphId, /^restored:/);
      assert.equal(annotation.anchor.fileHash, undefined);
      assert.equal(annotation.anchor.textHash, undefined);
      assert.equal(owner.readingCard.paperId, owner.id);
      assert.equal(owner.readingCard.fileHash, undefined);
      assert.equal(owner.readingCard.evidence[0].anchor.paperId, owner.id);
      assert.match(owner.readingCard.evidence[0].anchor.paragraphId, /^restored:/);
      assert.equal(validateReaderAnchor(annotation.anchor, buildStableParagraphs(owner.id, pages), undefined, owner.id), undefined);
    });

    await test('malformed report and reading extensions cannot crash migration or acquire ownership', () => {
      const input = clone(project);
      input.analysisReport.matrix[0].cells.method.citations[0].paperId = 'foreign-paper';
      input.papers[0].annotations.push({ id: 'wrong-owner', anchor: { ...anchor, paperId: 'foreign-paper' }, comment: 'Wrong owner' });
      input.papers[0].readingCard.evidence.push({ field: 'method', anchor: { ...anchor, paperId: 'foreign-paper' } });
      input.analysisReportSelection = ['a', 'a', 'missing', 12];
      const result = migration.migrateProjectData(input);
      assert.equal(result.analysisReport, undefined);
      assert.deepEqual(result.analysisReportSelection, ['a']);
      assert.equal(result.papers[0].annotations.length, 1);
      assert.equal(result.papers[0].readingCard.evidence.length, 1);
      assert.equal(result.papers[0].notes, project.papers[0].notes);
    });

    await test('report commit guards reject changed selection, project and cancellation', () => {
      const signal = new AbortController();
      assert.equal(integration.canCommitReport(project.analysisReport, project, project.id, ['a', 'b'], signal.signal), true);
      assert.equal(integration.canCommitReport(project.analysisReport, project, 'another-project', ['a', 'b'], signal.signal), false);
      assert.equal(integration.canCommitReport(project.analysisReport, project, project.id, ['a'], signal.signal), false);
      signal.abort();
      assert.equal(integration.canCommitReport(project.analysisReport, project, project.id, ['a', 'b'], signal.signal), false);
      const signature = integration.reportInputSignature(project, ['a', 'b']);
      const notesOnly = clone(project);
      notesOnly.papers[0].notes += '\nUpdated personal notes';
      assert.equal(integration.reportInputSignature(notesOnly, ['a', 'b']), signature);
      notesOnly.papers[0].title = 'Updated bibliography';
      assert.notEqual(integration.reportInputSignature(notesOnly, ['a', 'b']), signature);
    });

    await test('reader writes are limited to notes and project-owned reading records', () => {
      const changes = integration.readerPaperChanges({ notes: 'Updated notes', title: 'Forbidden title', fileHash: 'foreign', fullTextStatus: 'metadata-only' }, 'a');
      assert.deepEqual(changes, { notes: 'Updated notes' });
      assert.throws(() => integration.readerPaperChanges({ notes: 42 }, 'a'), /笔记格式/);
      assert.throws(() => integration.readerPaperChanges({ annotations: [{ ...project.papers[0].annotations[0], anchor: { ...anchor, paperId: 'b' } }] }, 'a'), /当前论文/);
      assert.throws(() => integration.readerPaperChanges({ readingCard: { ...project.papers[0].readingCard, paperId: 'b' } }, 'a'), /当前论文/);
      assert.deepEqual(integration.readerPaperChanges({ readingCard: undefined }, 'a'), { readingCard: undefined });
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
