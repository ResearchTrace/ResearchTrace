import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const bootstrap = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
const preferenceSource = await readFile(new URL('../src/lib/preferences.ts', import.meta.url), 'utf8');
const preferenceCode = ts.transpileModule(preferenceSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const themes = {
  pine: { canvas: '#f4f3ee', scheme: 'light', chrome: '#17231f' },
  'blue-gray': { canvas: '#f3f6f9', scheme: 'light', chrome: '#f3f6f9' },
  'gray-white': { canvas: '#f5f5f5', scheme: 'light', chrome: '#f5f5f5' },
  'dark-blue-gray': { canvas: '#111820', scheme: 'dark', chrome: '#111820' },
};
const invalidRecords = [null, '', 'null', '{}', '[]', 'false', '7', '"blue-gray"', '{', '{"theme":"unknown"}', '{"theme":null}', '{"theme":false}', '{"theme":[]}', '{"theme":{}}', '[{"theme":"dark-blue-gray"}]', '{"theme":"dark-blue-gray "}'];

function themeDocument(withMeta = true) {
  const attributes = { content: '#17231f' };
  const meta = { setAttribute: (name, value) => { attributes[name] = value; } };
  const document = {
    querySelector: selector => {
      assert.equal(selector, 'meta[name="theme-color"]');
      return withMeta ? meta : null;
    },
  };
  const root = { dataset: {}, style: {}, ownerDocument: document };
  document.documentElement = root;
  return { document, root, attributes };
}

function initializedState(raw, getItem = () => raw, options = {}) {
  const fixture = themeDocument(options.withMeta ?? true);
  const calls = [];
  const context = { document: fixture.document };
  if (options.storage === 'denied') {
    Object.defineProperty(context, 'localStorage', { get: () => { throw new Error('Storage access denied'); } });
  } else if (options.storage !== 'missing') {
    context.localStorage = { getItem: key => { calls.push(key); return getItem(key); } };
  }
  if (options.initialTheme) {
    fixture.root.dataset.theme = options.initialTheme;
    fixture.root.style.colorScheme = options.initialTheme === 'dark-blue-gray' ? 'dark' : 'light';
  }
  runInNewContext(bootstrap, context);
  assert.deepEqual(calls, options.storage ? [] : ['researchtrace.preferences.v1']);
  return {
    theme: fixture.root.dataset.theme,
    scheme: fixture.root.style.colorScheme,
    chrome: fixture.attributes.content,
  };
}

function expectedState(theme) {
  return { theme, scheme: themes[theme].scheme, chrome: themes[theme].chrome };
}

test('theme bootstrap runs in the head with all four first-paint canvases before the application module', () => {
  assert.ok(bootstrap, 'the first paint needs an inline theme initializer');
  assert.ok(html.indexOf(bootstrap) < html.indexOf('</head>'));
  assert.ok(html.indexOf(bootstrap) < html.indexOf('type="module"'));
  assert.match(html, /html\s*\{\s*background:\s*#f3f6f9;\s*color-scheme:\s*light;/i);
  for (const [theme, { canvas }] of Object.entries(themes).filter(([theme]) => theme !== 'blue-gray')) {
    assert.match(html, new RegExp(`html\\[data-theme="${theme}"\\]\\s*\\{\\s*background:\\s*${canvas}`, 'i'));
  }
  assert.match(html, /html\[data-theme="dark-blue-gray"\][^}]*color-scheme:\s*dark/i);
  assert.doesNotMatch(bootstrap, /sessionStorage|indexedDB|fetch\s*\(/);
});

test('first paint restores every supported theme from existing versioned and unversioned preferences', () => {
  for (const theme of Object.keys(themes)) {
    for (const record of [{ theme }, { version: 1, theme }, { theme, extra: true }]) {
      assert.deepEqual(initializedState(JSON.stringify(record)), expectedState(theme));
    }
  }
});

test('malformed JSON and unsupported first-paint preferences fall back to blue-gray', () => {
  for (const raw of invalidRecords) assert.deepEqual(initializedState(raw), expectedState('blue-gray'));
});

test('blocked or absent browser storage leaves the default first-paint theme usable', () => {
  assert.deepEqual(initializedState(null, () => { throw new Error('Storage access denied'); }), expectedState('blue-gray'));
  assert.deepEqual(initializedState(null, undefined, { storage: 'missing' }), expectedState('blue-gray'));
  assert.deepEqual(initializedState(null, undefined, { storage: 'denied' }), expectedState('blue-gray'));
});

test('first-paint initialization restores light controls after a dark theme and tolerates missing metadata', () => {
  for (const theme of ['pine', 'blue-gray', 'gray-white']) {
    assert.deepEqual(initializedState(JSON.stringify({ theme }), undefined, { initialTheme: 'dark-blue-gray' }), expectedState(theme));
  }
  assert.deepEqual(initializedState('{', undefined, { initialTheme: 'dark-blue-gray' }), expectedState('blue-gray'));
  const withoutMeta = initializedState('{"theme":"dark-blue-gray"}', undefined, { withMeta: false });
  assert.equal(withoutMeta.theme, 'dark-blue-gray');
  assert.equal(withoutMeta.scheme, 'dark');
});

test('first-paint and formal preference initialization agree on attributes, color scheme and browser chrome', () => {
  const records = [...invalidRecords, ...Object.keys(themes).map(theme => JSON.stringify({ version: 1, theme }))];
  for (const raw of records) {
    const fixture = themeDocument();
    const runtime = { exports: {}, document: fixture.document, localStorage: { getItem: () => raw } };
    runInNewContext(preferenceCode, runtime);
    runtime.exports.initializePreferences();
    assert.deepEqual({
      theme: fixture.root.dataset.theme,
      scheme: fixture.root.style.colorScheme,
      chrome: fixture.attributes.content,
    }, initializedState(raw));
  }
});
