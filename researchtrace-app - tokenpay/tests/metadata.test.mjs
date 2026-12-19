import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

const checkedAt = '2026-01-01T00:00:00.000Z';
const paper = (extra = {}) => ({
  id: 'paper-1',
  title: 'A Reliable Metadata Record',
  authors: ['Jane Smith', 'John Doe'],
  year: 2024,
  doi: '10.1234/example.1',
  source: 'OpenAlex',
  metadataStatus: 'needs-review',
  fullTextStatus: 'metadata-only',
  readingStatus: 'to-read',
  addedAt: checkedAt,
  notes: '',
  ...extra,
});

const response = (status, body, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: name => headers[name.toLowerCase()] ?? null },
  json: async () => {
    if (body instanceof Error) throw body;
    return body;
  },
});

const crossref = (extra = {}) => ({
  message: {
    DOI: '10.1234/EXAMPLE.1',
    URL: 'https://doi.org/10.1234/example.1',
    title: ['A Reliable Metadata Record'],
    author: [{ given: 'Jane', family: 'Smith' }, { given: 'John', family: 'Doe' }],
    issued: { 'date-parts': [[2023, 12, 31]] },
    'published-online': { 'date-parts': [[2023, 12, 31]] },
    'published-print': { 'date-parts': [[2024, 1, 2]] },
    ...extra,
  },
});

await withModules(async ({ load }) => {
  const [metadata, crossrefModule] = await Promise.all([load('lib/metadata'), load('lib/crossref')]);
  const originalFetch = globalThis.fetch;
  const withFetch = async (mock, run) => {
    globalThis.fetch = mock;
    try { await run(); }
    finally { globalThis.fetch = originalFetch; }
  };

  await test('normalizes bare DOI, doi prefix and DOI URLs', () => {
    for (const value of [
      '10.1234/Example.1',
      ' DOI: 10.1234/Example.1 ',
      'https://doi.org/10.1234/Example.1',
      'http://dx.doi.org/10.1234/Example.1',
      '<https://doi.org/10.1234/Example.1>',
    ]) assert.equal(metadata.normalizeDoi(value), '10.1234/example.1');
    assert.equal(metadata.normalizeDoi('https://example.com/10.1234/Example.1'), undefined);
    assert.equal(metadata.normalizeDoi('not-a-doi'), undefined);
  });

  await test('verifies all bibliographic fields and accepts online/print year set', async () => {
    await withFetch(async url => {
      assert.match(String(url), /api\.crossref\.org\/works\/10\.1234%2Fexample\.1/);
      return response(200, crossref());
    }, async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper({ doi: ' DOI: 10.1234/Example.1 ' }));
      assert.equal(result.verified, true);
      assert.equal(result.check.status, 'verified');
      assert.deepEqual(result.check.checks, { doi: true, title: true, authors: true, year: true });
      assert.equal(result.check.provider, 'Crossref');
      assert.equal(result.check.recordUrl, 'https://api.crossref.org/works/10.1234%2Fexample.1');
      const verifiedPaper = { ...paper(), metadataStatus: 'verified', metadataCheck: result.check };
      assert.equal(metadata.isVerifiedPaper(verifiedPaper), true);
      assert.equal(metadata.isVerifiedPaper({ ...verifiedPaper, title: 'Changed title' }), false);
      assert.equal(metadata.isVerifiedPaper({ ...verifiedPaper, notes: 'personal note' }), true);
      assert.equal(metadata.isVerifiedPaper({ ...verifiedPaper, metadataCheck: { ...result.check, fingerprint: undefined } }), false);
    });
  });

  await test('fails strict title, author and year conflicts with detailed reasons', async () => {
    for (const [change, expectedCheck] of [
      [() => ({ title: ['A Different Title'] }), 'title'],
      [() => ({ author: [{ given: 'Jane', family: 'Smith' }, { given: 'Alice', family: 'Jones' }] }), 'authors'],
      [() => ({ issued: { 'date-parts': [[2022]] }, 'published-online': undefined, 'published-print': undefined }), 'year'],
    ]) {
      await withFetch(async () => response(200, crossref(change())), async () => {
        const result = await crossrefModule.verifyPaperMetadata(paper());
        assert.equal(result.verified, false);
        assert.equal(result.check.status, 'conflict');
        assert.equal(result.check.checks[expectedCheck], false);
        assert.ok(result.check.reasons.length > 0);
        assert.match(result.note, /不一致/u);
      });
    }
  });

  await test('meaningful title symbols cannot be erased to validate a different technical title', async () => {
    await withFetch(async () => response(200, crossref({ title: ['A study of C programming'] })), async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper({ title: 'A study of C++ programming' }));
      assert.equal(result.verified, false); assert.equal(result.check.checks.title, false);
    });
  });

  await test('a bare surname cannot stand in for a complete author identity', async () => {
    await withFetch(async () => response(200, crossref()), async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper({ authors: ['Smith', 'Doe'] }));
      assert.equal(result.verified, false); assert.equal(result.check.checks.authors, false);
    });
  });

  await test('matches CJK display names with a Latin author alias conservatively', async () => {
    await withFetch(async () => response(200, crossref({ author: [
      { name: 'Jane Smith' },
      { name: 'Zhang San' },
    ] })), async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper({ authors: ['Jane Smith', '张三 (Zhang San)'] }));
      assert.equal(result.check.checks.authors, true);
    });
    await withFetch(async () => response(200, crossref({ author: [
      { name: 'Jane Smith' },
      { name: 'Zhang Wei' },
    ] })), async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper({ authors: ['Jane Smith', '张三 (Zhang San)'] }));
      assert.equal(result.check.checks.authors, false);
    });
  });

  await test('falls back to DataCite only after Crossref 404', async () => {
    const calls = [];
    await withFetch(async url => {
      calls.push(String(url));
      if (String(url).includes('api.crossref.org')) return response(404, {});
      return response(200, { data: {
        id: '10.1234/example.1',
        attributes: {
          doi: '10.1234/example.1',
          titles: [{ title: 'A Reliable Metadata Record' }],
          creators: [{ givenName: 'Jane', familyName: 'Smith' }, { givenName: 'John', familyName: 'Doe' }],
          publicationYear: 2024,
          relatedIdentifiers: [],
        },
        links: { self: 'https://api.datacite.org/dois/10.1234/example.1' },
      } });
    }, async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper());
      assert.equal(result.verified, true);
      assert.equal(result.check.provider, 'DataCite');
      assert.equal(calls.length, 2);
    });
  });

  await test('does not fall back on Crossref server failure and reports network/JSON errors', async () => {
    for (const mock of [
      async () => { throw new Error('offline'); },
      async () => response(200, new SyntaxError('bad json')),
      async () => response(503, {}),
    ]) {
      let calls = 0;
      await withFetch(async url => { calls++; return mock(url); }, async () => {
        const result = await crossrefModule.verifyPaperMetadata(paper());
        assert.equal(result.verified, false);
        assert.equal(result.check.status, 'unverified');
        assert.equal(calls, 1);
      });
    }
  });

  await test('retries rate limits at most once and never exposes response contents', async () => {
    let calls = 0;
    await withFetch(async () => {
      calls++;
      return calls === 1 ? response(429, { secret: 'must not leak' }) : response(200, crossref());
    }, async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper());
      assert.equal(calls, 2);
      assert.equal(result.verified, true);
      assert.equal(result.note.includes('must not leak'), false);
    });
    calls = 0;
    await withFetch(async () => { calls++; return response(429, {}); }, async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper());
      assert.equal(calls, 2);
      assert.equal(result.verified, false);
      assert.match(result.note, /限流/u);
    });
  });

  await test('detects explicit Crossref and DataCite retractions and Crossref corrections', async () => {
    await withFetch(async () => response(200, crossref({ 'update-to': [{ type: 'retraction' }] })), async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper());
      assert.equal(result.verified, false);
      assert.equal(result.check.status, 'retracted');
    });
    await withFetch(async () => response(200, crossref({ 'update-to': [{ type: 'correction' }] })), async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper());
      assert.equal(result.verified, true);
      assert.equal(result.hasCorrection, true);
    });
    await withFetch(async url => String(url).includes('api.crossref.org') ? response(404, {}) : response(200, { data: {
      id: '10.1234/example.1',
      attributes: {
        doi: '10.1234/example.1',
        titles: [{ title: 'A Reliable Metadata Record' }],
        creators: [{ givenName: 'Jane', familyName: 'Smith' }, { givenName: 'John', familyName: 'Doe' }],
        publicationYear: 2024,
        relatedIdentifiers: [{ relationType: 'IsRetractedBy', relatedIdentifier: '10.5678/retraction' }],
      },
    } }), async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper());
      assert.equal(result.check.provider, 'DataCite');
      assert.equal(result.check.status, 'retracted');
    });
  });

  await test('forces known OpenAlex retractions to fail without a request', async () => {
    await withFetch(async () => { throw new Error('should not fetch'); }, async () => {
      const result = await crossrefModule.verifyPaperMetadata(paper({ isRetracted: true }));
      assert.equal(result.verified, false);
      assert.equal(result.check.status, 'retracted');
    });
  });

  await test('throws AbortError on active cancellation and makes pending verification unusable', async () => {
    const controller = new AbortController();
    await withFetch((_url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    }), async () => {
      const pending = crossrefModule.verifyPaperMetadata(paper(), controller.signal);
      controller.abort();
      await assert.rejects(pending, error => error?.name === 'AbortError');
    });
  });

  await test('legacy checks without fingerprint and bibliographic edits fail verification', () => {
    const legacy = {
      version: 1,
      status: 'verified',
      checkedAt,
      doi: '10.1234/example.1',
      checks: { doi: true, title: true, authors: true, year: true },
      reasons: [],
    };
    assert.equal(metadata.isVerifiedPaper({ ...paper(), metadataStatus: 'verified', metadataCheck: legacy }), false);
    const fingerprint = metadata.metadataFingerprint(paper());
    assert.equal(typeof fingerprint, 'string');
    assert.notEqual(metadata.metadataFingerprint(paper({ year: 2023 })), fingerprint);
    assert.notEqual(metadata.metadataFingerprint(paper({ authors: ['Jane Smith', 'Other Person'] })), fingerprint);
  });
});
