import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

await withModules(async ({ load, types, migration }) => {
  const { metadataFingerprint, isVerifiedPaper } = await load('lib/metadata');
  const entry = { system: 'jcr', issn: '0028-0836', year: 2025, category: 'Multidisciplinary Sciences', quartile: 1, source: 'User-provided authorized table', version: '2025' };
  const paper = { id: 'p', title: 'A real indexed paper', authors: ['Ada Lovelace'], year: 2024, doi: '10.1234/real', source: 'OpenAlex',
    fullTextStatus: 'fulltext', metadataStatus: 'verified', readingStatus: 'read', addedAt: '2026-01-01T00:00:00Z', notes: '保留笔记',
    publicationDate: '2024-06-01', publicationDatePrecision: 'day', workType: 'article', language: 'en', issn: ['0028-0836'], issnL: '0028-0836',
    journalQuartiles: [entry], fileName: 'paper.pdf', fileHash: 'local-file-hash' };
  const check = p => ({ version: 1, status: 'verified', checkedAt: '2026-12-19T00:00:00Z', provider: 'Crossref', doi: p.doi,
    recordUrl: `https://api.crossref.org/works/${encodeURIComponent(p.doi)}`, fingerprint: metadataFingerprint(p),
    checks: { doi: true, title: true, authors: true, year: true }, reasons: [] });
  const project = p => ({ ...types.createProject('迁移测试'), papers: p,
    journalRankings: { importedAt: '2026-12-19T00:00:00Z', fileName: 'rankings.csv', entries: [entry] } });

  await test('new verification and ranking fields round trip without losing PDFs or notes', () => {
    const input = { ...paper, metadataCheck: check(paper) };
    const result = migration.migrateProjectData(project([input]));
    assert.equal(result.schemaVersion, types.CURRENT_PROJECT_SCHEMA);
    assert.equal(isVerifiedPaper(result.papers[0]), true);
    assert.equal(result.papers[0].notes, '保留笔记'); assert.equal(result.papers[0].fileHash, paper.fileHash);
    assert.deepEqual(result.papers[0].journalQuartiles, [entry]);
    assert.deepEqual(result.journalRankings.entries, [entry]);
  });

  await test('legacy and modified verified labels revert to needs-review without deleting original data', () => {
    const old = { ...paper }; delete old.metadataCheck;
    const altered = { ...paper, metadataCheck: check(paper), id: 'altered', title: 'Modified after check' };
    const result = migration.migrateProjectData(project([old, altered]));
    assert.ok(result.papers.every(p => p.metadataStatus === 'needs-review' && !isVerifiedPaper(p)));
    assert.ok(result.papers.every(p => p.fullTextStatus === 'fulltext' && p.notes === '保留笔记'));
  });

  await test('backup restores discard verification even when incoming checks and fingerprints appear valid', () => {
    const source = project([{ ...paper, metadataCheck: check(paper) }]);
    const restored = migration.restoreProjectBackup({ format: 'researchtrace-project-v1', project: source });
    assert.equal(restored.papers[0].metadataStatus, 'needs-review');
    assert.equal(restored.papers[0].metadataCheck, undefined); assert.equal(isVerifiedPaper(restored.papers[0]), false);
    assert.equal(restored.papers[0].notes, '保留笔记'); assert.deepEqual(restored.journalRankings.entries, [entry]);
  });

  await test('journal indexes and explicit PDF links survive migration and backup restoration', () => {
    const indexes = [
      { index: 'SCIE', issn: '0028-0836', year: 2025, source: 'Validation catalog', version: 'test-only' },
      { index: 'SSCI', issn: '0028-0836', year: 2025, source: 'Validation catalog', version: 'test-only' },
    ];
    const source = project([{ ...paper, journalIndexes: indexes, openAccessPdfUrl: 'https://example.org/public-paper.pdf' }]);
    source.schemaVersion = 5;
    source.journalIndexes = { importedAt: '2026-12-19T00:00:00Z', fileName: 'indexes.csv', entries: indexes };
    const migrated = migration.migrateProjectData(source);
    assert.equal(migrated.schemaVersion, types.CURRENT_PROJECT_SCHEMA);
    assert.deepEqual(migrated.journalIndexes, source.journalIndexes);
    assert.deepEqual(migrated.papers[0].journalIndexes, indexes);
    assert.equal(migrated.papers[0].openAccessPdfUrl, 'https://example.org/public-paper.pdf');
    const restored = migration.restoreProjectBackup({ format: 'researchtrace-project-v1', project: migrated });
    assert.deepEqual(restored.journalIndexes.entries, indexes);
    assert.deepEqual(restored.papers[0].journalIndexes, indexes);
    assert.equal(restored.papers[0].notes, '保留笔记');
  });

  await test('damaged index data and credentialed preview URLs are removed during migration', () => {
    const source = project([{ ...paper, journalIndexes: [{ index: 'SCI', issn: 'bad' }], openAccessPdfUrl: 'https://user:password@example.org/paper.pdf' }]);
    source.journalIndexes = { importedAt: 'invalid-date', fileName: 'bad.csv', entries: [{ index: 'SCIE', issn: 'bad' }] };
    const result = migration.migrateProjectData(source);
    assert.equal(result.journalIndexes, undefined);
    assert.equal(result.papers[0].journalIndexes, undefined);
    assert.equal(result.papers[0].openAccessPdfUrl, undefined);
    assert.equal(result.papers[0].fileHash, paper.fileHash);
  });

  await test('malformed ranking and metadata objects are normalized without crashing migration', () => {
    const source = project([{ ...paper, publicationDate: 'bad-date', citationCount: -10, issn: ['not-an-issn'],
      metadataCheck: { status: 'verified', checks: null }, journalQuartiles: [{ quartile: 9 }] }]);
    source.journalRankings.entries = [{ ...entry, issn: 'bad' }];
    const result = migration.migrateProjectData(source);
    assert.equal(result.journalRankings, undefined); assert.equal(result.papers[0].metadataCheck, undefined);
    assert.deepEqual(result.papers[0].issn, []); assert.equal(result.papers[0].publicationDate, undefined);
    assert.equal(result.papers[0].citationCount, undefined); assert.equal(result.papers[0].metadataStatus, 'needs-review');
  });
});
