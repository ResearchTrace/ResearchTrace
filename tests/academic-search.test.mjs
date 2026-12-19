import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

const source = { id: 'https://openalex.org/S1', display_name: 'Test Journal', issn: ['0028-0836'], issn_l: '0028-0836' };
const work = (id, extra = {}) => ({ id: `https://openalex.org/W${id}`, title: `Paper ${id}`, doi: `https://doi.org/10.1234/p${id}`,
  publication_year: 2024, publication_date: '2024-06-01', type: 'article', language: 'en', is_retracted: false, open_access: { is_oa: true }, cited_by_count: id,
  authorships: [{ author: { display_name: 'Ada Lovelace' } }], primary_location: { source, landing_page_url: `https://doi.org/10.1234/p${id}` }, ...extra });
const registered = value => ({ message: { DOI: value.doi.replace('https://doi.org/', ''), title: [value.title], author: [{ given: 'Ada', family: 'Lovelace' }], published: { 'date-parts': [[2024, 6, 1]] } } });
const json = value => new Response(JSON.stringify(value), { status: 200 });

await withModules(async ({ load }) => {
  const { searchOpenAlex, mapOpenAlexWork } = await load('lib/openalex');
  const { searchAcademic, mergeSearchPapers } = await load('lib/academic-search');
  const { createSearchCriteria } = await load('lib/search-criteria');
  const { isVerifiedPaper } = await load('lib/metadata');
  const original = globalThis.fetch;
  const mock = async (fn, run) => { globalThis.fetch = fn; try { return await run(); } finally { globalThis.fetch = original; } };

  await test('OpenAlex maps source metadata and refuses records without real source identifiers', () => {
    const paper = mapOpenAlexWork(work(1));
    assert.equal(paper.publicationDate, '2024-06-01'); assert.equal(paper.workType, 'article');
    assert.deepEqual(paper.issn, ['0028-0836']); assert.equal(paper.issnL, '0028-0836');
    assert.equal(paper.metadataStatus, 'needs-review');
    assert.equal(mapOpenAlexWork({ title: 'Invented paper', doi: '10.1/no' }), undefined);
    assert.equal(mapOpenAlexWork(work(1, { id: 'https://fake.test/W1' })), undefined);
    assert.equal(mapOpenAlexWork(work(1, { publication_date: '2024-99-99' })).publicationDate, undefined);
    const withPdf = mapOpenAlexWork(work(1, { best_oa_location: { pdf_url: 'https://example.org/paper.pdf', landing_page_url: 'https://example.org/paper' } }));
    assert.equal(withPdf.openAccessPdfUrl, 'https://example.org/paper.pdf');
    const landingOnly = mapOpenAlexWork(work(1, { best_oa_location: { landing_page_url: 'https://example.org/paper' } }));
    assert.equal(landingOnly.openAccessUrl, 'https://example.org/paper');
    assert.equal(landingOnly.openAccessPdfUrl, undefined);
  });

  await test('filters, sorting and cursor are sent upstream and missing count is not fabricated', async () => {
    await mock(async (url, options) => {
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get('sort'), 'cited_by_count:desc');
      assert.equal(parsed.searchParams.get('cursor'), 'next-page');
      assert.equal(parsed.searchParams.get('per-page'), '8');
      assert.match(parsed.searchParams.get('filter'), /from_publication_date:2023-01-01/);
      assert.match(parsed.searchParams.get('filter'), /to_publication_date:2024-12-31/);
      assert.match(parsed.searchParams.get('filter'), /type:article\|review/);
      assert.match(parsed.searchParams.get('filter'), /is_retracted:false/);
      assert.match(parsed.searchParams.get('filter'), /is_oa:true/);
      assert.match(parsed.searchParams.get('filter'), /title_and_abstract\.search:"object" AND "detection"/);
      assert.equal(parsed.searchParams.has('search'), false);
      assert.ok(options.signal);
      return json({ results: [work(1)], meta: { next_cursor: 'last' } });
    }, async () => {
      const result = await searchOpenAlex('object detection', { fromDate: '2023-01-01', toDate: '2024-12-31', workTypes: ['article', 'review'], openAccessOnly: true, sort: 'citations-desc', cursor: 'next-page', perPage: 8 });
      assert.equal(result.totalCount, 0); assert.equal(result.nextCursor, 'last');
    });
  });

  await test('technical query terms retain meaningful symbols instead of widening to one letter', async () => {
    await mock(async url => {
      const filter = new URL(url).searchParams.get('filter');
      assert.match(filter, /title_and_abstract\.search:"C\+\+" AND "C#" AND "\.NET"/);
      return json({ results: [], meta: { count: 0 } });
    }, () => searchOpenAlex('C++ C# .NET'));
  });

  await test('bilingual search deduplicates queries, verifies real records and isolates forged bibliographic fields', async () => {
    const works = [work(1), work(2, { title: 'Forged title for registered DOI' }), work(3, { doi: null })];
    const requests = [];
    await mock(async url => {
      const parsed = new URL(url); requests.push(parsed.href);
      if (parsed.hostname === 'api.openalex.org') return json({ results: works, meta: { count: 100, next_cursor: null } });
      if (parsed.hostname === 'api.crossref.org') {
        const id = Number(decodeURIComponent(parsed.pathname).match(/p(\d+)$/)[1]);
        return json(registered(work(id)));
      }
      throw new Error(`Unexpected external request ${parsed.hostname}`);
    }, async () => {
      const criteria = createSearchCriteria(); criteria.englishQuery = 'object detection';
      const result = await searchAcademic('目标检测', criteria, { allowLlm: false });
      assert.equal(requests.filter(url => url.startsWith('https://api.openalex.org')).length, 2);
      assert.deepEqual(result.session.queries, ['目标检测', 'object detection']);
      assert.equal(result.session.papers.length, 3); assert.equal(result.papers.length, 1);
      assert.ok(isVerifiedPaper(result.papers[0])); assert.equal(result.pending.length, 2);
      assert.equal(result.pending.find(paper => paper.doi?.endsWith('p2')).metadataCheck.status, 'conflict');
      assert.equal(result.hasMore, false); assert.equal(result.upstreamTotal, 100);
      assert.ok(result.session.papers.every(paper => paper.matchedQueries.length === 2));
    });
  });

  await test('index filtering uses the imported ISSN catalog without labelling unmatched papers', async () => {
    const catalog = { importedAt: '2026-12-19T00:00:00Z', fileName: 'test-indexes.json', entries: [
      { index: 'SCIE', issn: '0028-0836', year: 2025, source: 'Validation only', version: 'test' },
    ] };
    await mock(async url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.openalex.org') return json({ results: [work(1), work(2, {
        primary_location: { source: { ...source, issn: ['0378-5955'], issn_l: '0378-5955' } },
      })], meta: { count: 2 } });
      const id = Number(decodeURIComponent(parsed.pathname).match(/p(\d+)$/)[1]);
      return json(registered(work(id)));
    }, async () => {
      const result = await searchAcademic('detection', { ...createSearchCriteria(), wosIndexes: ['SCIE'], indexYear: 2025 }, { allowLlm: false, indexCatalog: catalog });
      assert.equal(result.papers.length, 1); assert.equal(result.papers[0].doi, '10.1234/p1');
      assert.equal(result.papers[0].journalIndexes[0].index, 'SCIE');
      assert.deepEqual(result.session.papers.find(p => p.doi === '10.1234/p2').journalIndexes, []);
    });
  });

  await test('continuing uses cursors, keeps checked records and sorts loaded candidates together', async () => {
    const fetchedCursors = []; let verifications = 0;
    await mock(async url => {
      const parsed = new URL(url);
      if (parsed.hostname === 'api.openalex.org') {
        const cursor = parsed.searchParams.get('cursor'); fetchedCursors.push(cursor);
        return json({ results: [work(cursor === '*' ? 1 : 4)], meta: { count: 4, next_cursor: cursor === '*' ? 'next' : null } });
      }
      verifications++;
      const id = Number(decodeURIComponent(parsed.pathname).match(/p(\d+)$/)[1]); return json(registered(work(id)));
    }, async () => {
      const criteria = { ...createSearchCriteria(), sort: 'citations-desc' };
      const first = await searchAcademic('detection', criteria, { allowLlm: false });
      const second = await searchAcademic('detection', criteria, { allowLlm: false, session: first.session });
      assert.deepEqual(fetchedCursors, ['*', 'next']); assert.equal(verifications, 2);
      assert.deepEqual(second.papers.map(paper => paper.citationCount), [4, 1]); assert.equal(second.hasMore, false);
      await assert.rejects(searchAcademic('other', criteria, { allowLlm: false, session: second.session }), /条件已变化/);
    });
  });

  await test('same identifier with different titles becomes a conflict instead of silently overwriting a record', () => {
    const first = mapOpenAlexWork(work(1));
    const second = mapOpenAlexWork(work(1, { title: 'Another title' }));
    const merged = mergeSearchPapers([first], [second]);
    assert.equal(merged.length, 1); assert.equal(merged[0].metadataCheck.status, 'conflict'); assert.equal(isVerifiedPaper(merged[0]), false);
  });

  await test('the first multi-period batch includes English expansion before loading more pages', async () => {
    const searches = [];
    await mock(async url => {
      const parsed = new URL(url); searches.push(parsed.searchParams.get('filter'));
      return json({ results: [], meta: { count: 0 } });
    }, async () => {
      await searchAcademic('目标检测', { ...createSearchCriteria(), timeBands: ['last-year', 'one-three', 'three-five', 'older-five'] }, { allowLlm: false });
      assert.equal(searches.length, 3);
      assert.ok(searches.some(filter => filter.includes('"object" AND "detection"')));
      assert.ok(searches.some(filter => filter.includes('"目标检测"')));
    });
  });

  await test('cancelled search throws and never continues into metadata verification', async () => {
    const controller = new AbortController(); let requests = 0;
    await mock(async () => { requests++; controller.abort(); return json({ results: [work(1)] }); }, async () => {
      await assert.rejects(searchAcademic('detection', createSearchCriteria(), { allowLlm: false, signal: controller.signal }), { name: 'AbortError' });
      assert.equal(requests, 1);
    });
  });
});
