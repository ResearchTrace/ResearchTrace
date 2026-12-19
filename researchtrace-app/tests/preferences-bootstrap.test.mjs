import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const bootstrap = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];

function initializedTheme(raw, getItem = () => raw) {
  const document = { documentElement: { dataset: {} } };
  const calls = [];
  runInNewContext(bootstrap, {
    document,
    localStorage: { getItem: key => { calls.push(key); return getItem(key); } },
  });
  assert.deepEqual(calls, ['researchtrace.preferences.v1']);
  return document.documentElement.dataset.theme;
}

test('theme bootstrap runs in the head before the application module', () => {
  assert.ok(bootstrap, 'the first paint needs an inline theme initializer');
  assert.ok(html.indexOf(bootstrap) < html.indexOf('</head>'));
  assert.ok(html.indexOf(bootstrap) < html.indexOf('type="module"'));
  assert.match(html, /html\[data-theme="blue-gray"\]\s*\{\s*background:\s*#f3f6f9/i);
  assert.doesNotMatch(bootstrap, /sessionStorage|indexedDB|fetch\s*\(/);
});

test('first paint restores only supported browser theme preferences', () => {
  assert.equal(initializedTheme('{"version":1,"theme":"blue-gray"}'), 'blue-gray');
  assert.equal(initializedTheme('{"theme":"pine"}'), 'pine');
  for (const raw of [null, '', 'null', '{}', '[]', 'false', '7', '"blue-gray"', '{', '{"theme":"unknown"}', '{"theme":null}']) {
    assert.equal(initializedTheme(raw), 'pine');
  }
});

test('blocked browser storage keeps the default first-paint theme usable', () => {
  assert.equal(initializedTheme(null, () => { throw new Error('Storage access denied'); }), 'pine');
  const document = { documentElement: { dataset: {} } };
  runInNewContext(bootstrap, { document });
  assert.equal(document.documentElement.dataset.theme, 'pine');
});
