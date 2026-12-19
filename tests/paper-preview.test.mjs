import assert from 'node:assert/strict';
import test from 'node:test';
import { withModules } from './harness.mjs';

await withModules(async ({ load }) => {
  const { getSafeHttpUrl, getTrustedOpenAccessPdfUrl } = await load('lib/paper-preview');

  await test('accepts explicit absolute HTTP and HTTPS PDF URLs without credentials', () => {
    assert.equal(getTrustedOpenAccessPdfUrl('https://publisher.example/paper.pdf'), 'https://publisher.example/paper.pdf');
    assert.equal(getTrustedOpenAccessPdfUrl('http://repository.example/view?id=42'), 'http://repository.example/view?id=42');
    assert.equal(getTrustedOpenAccessPdfUrl('  https://publisher.example/paper.pdf  '), 'https://publisher.example/paper.pdf');
  });

  await test('validates other external links with the same safe HTTP policy', () => {
    assert.equal(getSafeHttpUrl('https://publisher.example/landing'), 'https://publisher.example/landing');
    for (const value of ['/landing', 'javascript:alert(1)', 'https://user@publisher.example/landing']) {
      assert.equal(getSafeHttpUrl(value), undefined, value);
    }
  });

  await test('rejects non-web, relative, malformed and credentialed PDF URLs', () => {
    for (const value of [
      undefined,
      '',
      '   ',
      '/paper.pdf',
      'javascript:alert(1)',
      'file:///paper.pdf',
      'https://user:password@publisher.example/paper.pdf',
      'https://user@publisher.example/paper.pdf',
      'not a URL',
    ]) assert.equal(getTrustedOpenAccessPdfUrl(value), undefined, String(value));
  });
});
