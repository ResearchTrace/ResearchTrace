import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

const referenceDate = new Date('2024-02-29T23:59:59.000Z');
const makePaper = (id, extra = {}) => ({
  id, title: `Paper ${id}`, authors: [], source: 'Local import', metadataStatus: 'needs-review',
  fullTextStatus: 'metadata-only', readingStatus: 'to-read', addedAt: '2024-01-01T00:00:00.000Z', notes: '', ...extra,
});

await withModules(async ({ load }) => {
  const search = await load('lib/search-criteria');

  await test('criteria defaults and empty time selection cover only dates through today', () => {
    assert.deepEqual(search.createSearchCriteria(), {
      timeBands: [], workTypes: [], casQuartiles: [], jcrQuartiles: [], wosIndexes: [],
      sort: 'relevance', openAccessOnly: false, bilingual: true, strictReview: true, englishQuery: '',
    });
    assert.deepEqual(search.timeRanges([], referenceDate), [{ to: '2024-02-29' }]);
  });

  await test('rolling time bands are leap-year aware, non-overlapping, and exclude future days', () => {
    const ranges = search.timeRanges(['last-year', 'one-three', 'three-five', 'older-five'], referenceDate);
    assert.deepEqual(ranges, [
      { from: '2023-02-28', to: '2024-02-29' },
      { from: '2021-02-28', to: '2023-02-27' },
      { from: '2019-02-28', to: '2021-02-27' },
      { to: '2019-02-27' },
    ]);
    for (let index = 1; index < ranges.length; index += 1) {
      assert.ok(ranges[index].to < ranges[index - 1].from);
    }
    assert.equal(search.matchesCriteria(makePaper('edge-a', { publicationDate: '2023-02-28', publicationDatePrecision: 'day' }), {
      ...search.createSearchCriteria(), timeBands: ['last-year'],
    }, referenceDate), true);
    assert.equal(search.matchesCriteria(makePaper('edge-b', { publicationDate: '2023-02-27', publicationDatePrecision: 'day' }), {
      ...search.createSearchCriteria(), timeBands: ['last-year', 'one-three'],
    }, referenceDate), true);
    assert.equal(search.matchesCriteria(makePaper('future', { publicationDate: '2024-03-01', publicationDatePrecision: 'day' }), {
      ...search.createSearchCriteria(), timeBands: ['last-year'],
    }, referenceDate), false);
  });

  await test('time bands use OR, empty date metadata is tolerated only when time is unfiltered', () => {
    const criteria = { ...search.createSearchCriteria(), timeBands: ['last-year', 'three-five'] };
    assert.equal(search.matchesCriteria(makePaper('recent', { publicationDate: '2024-01-12', publicationDatePrecision: 'day' }), criteria, referenceDate), true);
    assert.equal(search.matchesCriteria(makePaper('middle', { publicationDate: '2020-05-04', publicationDatePrecision: 'day' }), criteria, referenceDate), true);
    assert.equal(search.matchesCriteria(makePaper('gap', { publicationDate: '2022-02-01', publicationDatePrecision: 'day' }), criteria, referenceDate), false);
    assert.equal(search.matchesCriteria(makePaper('unknown'), criteria, referenceDate), false);
    assert.equal(search.matchesCriteria(makePaper('unknown'), search.createSearchCriteria(), referenceDate), true);
    assert.equal(search.matchesCriteria(makePaper('year-only', { year: 2024 }), { ...search.createSearchCriteria(), timeBands: ['last-year'] }, referenceDate), false);
  });

  await test('type filters use OR within the group and reject unknown types', () => {
    const criteria = { ...search.createSearchCriteria(), workTypes: ['article', 'review'] };
    assert.equal(search.matchesCriteria(makePaper('article', { workType: 'article' }), criteria), true);
    assert.equal(search.matchesCriteria(makePaper('review', { workType: 'review' }), criteria), true);
    assert.equal(search.matchesCriteria(makePaper('other', { workType: 'other' }), criteria), false);
    assert.equal(search.matchesCriteria(makePaper('unknown'), criteria), false);
  });

  await test('sorts date and citation values in requested order with stable unknowns last', () => {
    const papers = [
      makePaper('missing-a'),
      makePaper('2022', { year: 2022 }),
      makePaper('cites-8', { citationCount: 8 }),
      makePaper('2024', { year: 2024 }),
      makePaper('cites-30', { citationCount: 30 }),
      makePaper('missing-b'),
      makePaper('cites-unknown', { citationCount: -1 }),
    ];
    assert.deepEqual(search.sortPapers(papers, 'newest').map(item => item.id), ['2024', '2022', 'missing-a', 'cites-8', 'cites-30', 'missing-b', 'cites-unknown']);
    assert.deepEqual(search.sortPapers(papers, 'oldest').map(item => item.id), ['2022', '2024', 'missing-a', 'cites-8', 'cites-30', 'missing-b', 'cites-unknown']);
    assert.deepEqual(search.sortPapers(papers, 'citations-desc').map(item => item.id), ['cites-30', 'cites-8', 'missing-a', '2022', '2024', 'missing-b', 'cites-unknown']);
    assert.deepEqual(search.sortPapers(papers, 'citations-asc').map(item => item.id), ['cites-8', 'cites-30', 'missing-a', '2022', '2024', 'missing-b', 'cites-unknown']);
  });

  await test('validates ISSN check digits and normalizes canonical form', () => {
    assert.equal(search.normalizeIssn('0378-5955'), '0378-5955');
    assert.equal(search.normalizeIssn('03785955'), '0378-5955');
    assert.equal(search.normalizeIssn('2434-561x'), '2434-561X');
    for (const invalid of ['0378-5956', '1234-5678', '1234567A', '123-4567', '']) assert.equal(search.normalizeIssn(invalid), undefined, invalid);
  });

  await test('parses BOM and quoted multiline CSV, preserving safe category text', () => {
    const csv = '\uFEFFsystem,issn,year,category,quartile,source,version\r\ncas,0378-5955,2024,"Materials,\r\nmultidisciplinary",Q1,"Index, source",2024 edition\r\njcr,0378-5955,2023,Metallurgy,2,"=HYPERLINK(""x"")",v1';
    const catalog = search.parseRankingCatalog(csv, 'rankings.csv');
    assert.equal(catalog.fileName, 'rankings.csv');
    assert.equal(Number.isNaN(Date.parse(catalog.importedAt)), false);
    assert.deepEqual(catalog.entries.map(entry => [entry.system, entry.issn, entry.year, entry.category, entry.quartile]), [
      ['cas', '0378-5955', 2024, 'Materials,\nmultidisciplinary', 1],
      ['jcr', '0378-5955', 2023, 'Metallurgy', 2],
    ]);
    assert.ok(catalog.entries[1].source.startsWith("'"));
  });

  await test('accepts JSON aliases and rejects malformed or conflicting ranking rows', () => {
    const catalog = search.parseRankingCatalog(JSON.stringify({ entries: [
      { system: '中科院', issn: '0378-5955', year: 2024, category: '大类', quartile: '1区', source: 'official', version: '2024' },
    ] }), 'ranks.json');
    assert.equal(catalog.entries[0].system, 'cas');
    assert.equal(catalog.entries[0].quartile, 1);
    const header = 'system,issn,year,category,quartile,source,version\n';
    assert.throws(() => search.parseRankingCatalog(`${header}jcr,0378-5955,2024,,Q1,source,v1`, 'missing-category.csv'), /category 不能为空/);
    assert.throws(() => search.parseRankingCatalog(`${header}cas,0378-5955,2024,大类,Q1,,v1`, 'missing-source.csv'), /source 不能为空/);
    assert.throws(() => search.parseRankingCatalog(`${header}cas,0378-5955,0,大类,Q1,source,v1`, 'bad-year.csv'), /year 无效/);
    assert.throws(() => search.parseRankingCatalog(`${header}cas,0378-5955,2024,大类,Q1,source,v1\ncas,0378-5955,2024,大类,Q2,source,v1`, 'conflict.csv'), /冲突/);
    assert.throws(() => search.parseRankingCatalog('system,issn,year,category,quartile,source\n', 'bad-header.csv'), /CSV 表头/);
  });

  await test('keeps every matching year/category and filters by system, year, and quartile', () => {
    const catalog = search.parseRankingCatalog(JSON.stringify([
      { system: 'cas', issn: '0378-5955', year: 2024, category: '大类', quartile: 1, source: 'cas-a', version: 'v1' },
      { system: 'cas', issn: '0378-5955', year: 2024, category: '小类 A', quartile: 2, source: 'cas-b', version: 'v1' },
      { system: 'jcr', issn: '0378-5955', year: 2024, category: 'Materials', quartile: 3, source: 'jcr-a', version: 'v2' },
      { system: 'jcr', issn: '0378-5955', year: 2023, category: 'Materials', quartile: 1, source: 'jcr-a', version: 'v1' },
      { system: 'cas', issn: '0378-5955', year: 2024, category: '大类', quartile: 1, source: 'cas-a', version: 'v1' },
    ]), 'all-years.json');
    assert.equal(catalog.entries.length, 4, 'identical duplicates are ignored');
    const paper = search.attachJournalRankings(makePaper('ranked', { issn: ['0378-5955'] }), catalog);
    assert.equal(paper.journalQuartiles.length, 4);
    const base = search.createSearchCriteria();
    assert.equal(search.matchesCriteria(paper, { ...base, casQuartiles: [1, 2], rankingYear: 2024 }), true);
    assert.equal(search.matchesCriteria(paper, { ...base, jcrQuartiles: [3], rankingYear: 2024 }), true);
    assert.equal(search.matchesCriteria(paper, { ...base, jcrQuartiles: [1], rankingYear: 2024 }), false);
    assert.equal(search.matchesCriteria(paper, { ...base, casQuartiles: [2], rankingYear: 2023 }), false);
    assert.equal(search.matchesCriteria(paper, { ...base, casQuartiles: [2], jcrQuartiles: [3], rankingYear: 2024 }), true);
    assert.equal(search.matchesCriteria(paper, { ...base, casQuartiles: [1], jcrQuartiles: [1], rankingYear: 2024 }), false, 'the two systems are ANDed');
    assert.equal(search.matchesCriteria(makePaper('unknown-ranking'), { ...base, casQuartiles: [1] }), false);
  });

  await test('attaches only exact ISSN and ISSN-L matches without guessing a journal name', () => {
    const catalog = search.parseRankingCatalog(JSON.stringify([
      { system: 'cas', issn: '0378-5955', year: 2024, category: '大类', quartile: 1, source: 's', version: 'v' },
      { system: 'jcr', issn: '0028-0836', year: 2024, category: 'Science', quartile: 1, source: 's', version: 'v' },
    ]), 'ranks.json');
    const withL = search.attachJournalRankings(makePaper('p', { venue: 'Nature', issnL: '0028-0836' }), catalog);
    assert.deepEqual(withL.journalQuartiles.map(item => item.issn), ['0028-0836']);
    const noMatch = search.attachJournalRankings(makePaper('other', { venue: 'Nature' }), catalog);
    assert.deepEqual(noMatch.journalQuartiles, []);
    const updatedCatalog = search.parseRankingCatalog(JSON.stringify([
      { system: 'jcr', issn: '0028-0836', year: 2024, category: 'Science', quartile: 3, source: 'updated-source', version: 'v2' },
    ]), 'updated.json');
    const replaced = search.attachJournalRankings(withL, updatedCatalog);
    assert.deepEqual(replaced.journalQuartiles.map(item => [item.quartile, item.version]), [[3, 'v2']]);
    assert.equal(search.matchesCriteria(replaced, { ...search.createSearchCriteria(), jcrQuartiles: [1], rankingYear: 2024 }), false);
    assert.equal(search.attachJournalRankings(makePaper('same'), undefined).id, 'same');
  });

  await test('parses WoS index CSV and JSON catalogs with aliases, quoted fields, and multiple years', () => {
    const csv = '\uFEFFindex,issn,year,source,version\r\nSCIE,0378-5955,2024,"Web of Science, Core Collection","2024 ""edition"""\r\nA&HCI,03785955,2023,official,v1\r\nSSCI,0378-5955,2024,official,v1';
    const catalog = search.parseIndexCatalog(csv, 'indexes.csv');
    assert.equal(catalog.fileName, 'indexes.csv');
    assert.equal(Number.isNaN(Date.parse(catalog.importedAt)), false);
    assert.deepEqual(catalog.entries.map(entry => [entry.index, entry.issn, entry.year, entry.source, entry.version]), [
      ['SCIE', '0378-5955', 2024, 'Web of Science, Core Collection', '2024 "edition"'],
      ['AHCI', '0378-5955', 2023, 'official', 'v1'],
      ['SSCI', '0378-5955', 2024, 'official', 'v1'],
    ]);

    const json = search.parseIndexCatalog(JSON.stringify({ entries: [
      { index: 'A&HCI', issn: '0028-0836', year: 2024, source: 'official', version: 'v2' },
      { index: 'ESCI', issn: '0028-0836', year: 2024, source: 'official', version: 'v2' },
    ] }), 'indexes.json');
    assert.deepEqual(json.entries.map(entry => entry.index), ['AHCI', 'ESCI']);
  });

  await test('rejects invalid, empty, and conflicting WoS index records', () => {
    const header = 'index,issn,year,source,version\n';
    assert.throws(() => search.parseIndexCatalog(`${header}Q1,0378-5955,2024,s,v1`, 'bad-index.csv'), /index 不支持/);
    assert.throws(() => search.parseIndexCatalog(`${header}SCIE,0378-5956,2024,s,v1`, 'bad-issn.csv'), /issn 校验失败/);
    assert.throws(() => search.parseIndexCatalog(`${header}SCIE,0378-5955,0,s,v1`, 'bad-year.csv'), /year 无效/);
    assert.throws(() => search.parseIndexCatalog(`${header}SCIE,0378-5955,2024,,v1`, 'missing-source.csv'), /source 不能为空/);
    assert.throws(() => search.parseIndexCatalog(`${header}SCIE,0378-5955,2024,s,`, 'missing-version.csv'), /version 不能为空/);
    assert.throws(() => search.parseIndexCatalog(`${header}SCIE,0378-5955,2024,s,v1\nSCIE,0378-5955,2024,other,v2`, 'conflict.csv'), /冲突/);
    assert.throws(() => search.parseIndexCatalog('index,issn,year,source\n', 'bad-header.csv'), /CSV 表头/);
    assert.throws(() => search.parseIndexCatalog(JSON.stringify([{ index: 'SCIE', issn: '0378-5955', year: 2024, source: 's', version: 'v1' }, { index: 'SCIE', issn: '0378-5955', year: 2024, source: 's', version: 'v2' }]), 'conflict.json'), /冲突/);
  });

  await test('attaches WoS indexes by exact ISSN or ISSN-L and replaces catalog data', () => {
    const catalog = search.parseIndexCatalog(JSON.stringify([
      { index: 'SCIE', issn: '0378-5955', year: 2024, source: 'official', version: 'v2' },
      { index: 'SSCI', issn: '0378-5955', year: 2023, source: 'official', version: 'v1' },
      { index: 'AHCI', issn: '0028-0836', year: 2024, source: 'official', version: 'v1' },
    ]), 'indexes.json');
    const old = { index: 'SCIE', issn: '0378-5955', year: 2022, source: 'old', version: 'v0' };
    const withIssn = search.attachJournalIndexes(makePaper('issn', { issn: ['0378-5955'], journalIndexes: [old] }), catalog);
    assert.deepEqual(withIssn.journalIndexes.map(entry => [entry.index, entry.year, entry.version]), [['SCIE', 2024, 'v2'], ['SSCI', 2023, 'v1']]);

    const withIssnL = search.attachJournalIndexes(makePaper('issn-l', { venue: 'Nature', issnL: '0028-0836' }), catalog);
    assert.deepEqual(withIssnL.journalIndexes.map(entry => entry.index), ['AHCI']);
    assert.deepEqual(search.attachJournalIndexes(makePaper('name-only', { venue: 'Nature' }), catalog).journalIndexes, []);

    const preserved = search.attachJournalIndexes(makePaper('preserved', { journalIndexes: [old] }), undefined);
    assert.deepEqual(preserved.journalIndexes, [old]);
  });

  await test('WoS filters use OR within the group, require matching data and year, and AND with ranking groups', () => {
    const indexes = search.parseIndexCatalog(JSON.stringify([
      { index: 'SCIE', issn: '0378-5955', year: 2024, source: 'official', version: 'v1' },
      { index: 'SSCI', issn: '0378-5955', year: 2023, source: 'official', version: 'v1' },
      { index: 'AHCI', issn: '0378-5955', year: 2024, source: 'official', version: 'v1' },
    ]), 'indexes.json');
    const paper = search.attachJournalIndexes(makePaper('indexed', { issn: ['0378-5955'] }), indexes);
    const base = search.createSearchCriteria();
    assert.equal(search.matchesCriteria(paper, { ...base, wosIndexes: ['SCIE', 'ESCI'] }), true);
    assert.equal(search.matchesCriteria(paper, { ...base, wosIndexes: ['ESCI'] }), false);
    assert.equal(search.matchesCriteria(paper, { ...base, wosIndexes: ['SCIE'], indexYear: 2023 }), false);
    assert.equal(search.matchesCriteria(paper, { ...base, wosIndexes: ['SSCI'], indexYear: 2023 }), true);
    assert.equal(search.matchesCriteria(makePaper('missing'), { ...base, wosIndexes: ['SCIE'] }), false);

    const ranked = { ...paper, journalQuartiles: [{ system: 'cas', issn: '0378-5955', year: 2024, category: '大类', quartile: 1, source: 'cas', version: 'v1' }] };
    assert.equal(search.matchesCriteria(ranked, { ...base, wosIndexes: ['SCIE'], casQuartiles: [1], indexYear: 2024 }), true);
    assert.equal(search.matchesCriteria(ranked, { ...base, wosIndexes: ['SCIE'], casQuartiles: [2], indexYear: 2024 }), false);
    assert.equal(search.matchesCriteria(ranked, { ...base, wosIndexes: ['SCIE'], jcrQuartiles: [1], indexYear: 2024 }), false);
  });

  await test('counts only selected filter groups and makes no network requests', () => {
    const criteria = search.createSearchCriteria();
    assert.equal(search.countActiveFilters(criteria), 0);
    criteria.timeBands = ['last-year'];
    criteria.workTypes = ['article', 'review'];
    criteria.casQuartiles = [1];
    criteria.wosIndexes = ['SCIE'];
    criteria.openAccessOnly = true;
    assert.equal(search.countActiveFilters(criteria), 5);
    const previousFetch = globalThis.fetch;
    globalThis.fetch = () => { throw new Error('unexpected network request'); };
    try {
      search.timeRanges([], referenceDate);
      search.parseRankingCatalog('system,issn,year,category,quartile,source,version\ncas,0378-5955,2024,大类,Q1,s,v', 'local.csv');
      assert.equal(search.matchesCriteria(makePaper('local', { workType: 'article' }), { ...search.createSearchCriteria(), workTypes: ['article'] }), true);
    } finally { globalThis.fetch = previousFetch; }
  });
});
