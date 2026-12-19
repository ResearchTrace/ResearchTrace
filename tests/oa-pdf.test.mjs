import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

await withModules(async ({ load, types, migration }) => {
  const { isEligibleOpenAccessPdf, isOpenAccessPdfRecord } = await load('lib/oa-eligibility');
  const paper = { id: 'oa', title: 'OA paper', authors: [], source: 'OpenAlex', openAccess: true,
    openAccessPdfUrl: 'https://example.org/paper.pdf', fullTextStatus: 'abstract-only', metadataStatus: 'verified',
    readingStatus: 'to-read', addedAt: new Date().toISOString(), notes: '' };

  await test('OA fetch eligibility requires explicit OpenAlex OA flag and PDF URL', () => {
    assert.equal(isEligibleOpenAccessPdf(paper), true);
    assert.equal(isOpenAccessPdfRecord({ ...paper, openAccess: false }), false);
    assert.equal(isOpenAccessPdfRecord({ ...paper, openAccess: undefined }), false);
    assert.equal(isOpenAccessPdfRecord({ ...paper, source: '手动录入' }), false);
    assert.equal(isOpenAccessPdfRecord({ ...paper, openAccessPdfUrl: undefined }), false);
    assert.equal(isEligibleOpenAccessPdf({ ...paper, fullTextStatus: 'fulltext' }), false);
  });

  await test('fetch state and explicit OA flag migrate and recover interrupted downloads', () => {
    const source = { ...types.createProject('migration'), papers: [{ ...paper, fullTextFetchStatus: 'downloading', fullTextFetchUpdatedAt: '2026-01-01T00:00:00Z' }] };
    source.schemaVersion = 6;
    const migrated = migration.migrateProjectData(source);
    assert.equal(migrated.schemaVersion, types.CURRENT_PROJECT_SCHEMA);
    assert.equal(migrated.papers[0].openAccess, true);
    assert.equal(migrated.papers[0].fullTextFetchStatus, 'failed');
    const backup = migration.restoreProjectBackup({ format: 'researchtrace-project-v1', project: source });
    assert.equal(backup.papers[0].fullTextStatus, 'metadata-only');
    assert.equal(backup.papers[0].fullTextFetchStatus, undefined);
  });
});
