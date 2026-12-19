import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { withModules } from './harness.mjs';

const themeNames = {
  pine: '松林',
  'blue-gray': '蓝灰',
  'gray-white': '灰白',
  'dark-blue-gray': '深色蓝灰',
};
const themeColors = {
  pine: '#17231f',
  'blue-gray': '#f3f6f9',
  'gray-white': '#f4f5f7',
  'dark-blue-gray': '#111923',
};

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

function withBrowserGlobals(descriptors, run) {
  const previous = new Map(Object.keys(descriptors).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, descriptor] of Object.entries(descriptors)) {
    Object.defineProperty(globalThis, key, { configurable: true, ...descriptor });
  }
  try { return run(); }
  finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

await withModules(async ({ load, types }) => {
  const { applyTheme, DEFAULT_THEME, initializePreferences, isTheme, loadPreferences, PREFERENCES_KEY, savePreferences } = await load('lib/preferences');

  await test('all four themes remain compatible with the existing preference key and default', () => {
    assert.equal(PREFERENCES_KEY, 'researchtrace.preferences.v1');
    assert.equal(DEFAULT_THEME, 'pine');
    for (const theme of Object.keys(themeNames)) {
      assert.equal(isTheme(theme), true);
      for (const value of [{ theme }, { version: 1, theme }, { theme, extra: 'ignored' }]) {
        const reads = [];
        assert.deepEqual(loadPreferences({ getItem: key => { reads.push(key); return JSON.stringify(value); } }), { theme });
        assert.deepEqual(reads, [PREFERENCES_KEY]);
      }
    }
    for (const value of [undefined, null, false, 0, {}, [], 'unknown', 'PINE', 'gray_white', 'dark-blue-gray ']) {
      assert.equal(isTheme(value), false);
    }
  });

  await test('malformed, unavailable, throwing and unknown preference storage safely uses the default', () => {
    for (const raw of [null, '', 'null', '{}', '[]', 'false', '7', '"blue-gray"', '{broken', '{"theme":"violet"}', '{"theme":null}', '{"theme":false}', '{"theme":[]}', '[{"theme":"dark-blue-gray"}]']) {
      assert.deepEqual(loadPreferences({ getItem: () => raw }), { theme: 'pine' });
    }
    assert.deepEqual(loadPreferences({ getItem: () => { throw new Error('storage denied'); } }), { theme: 'pine' });
    assert.deepEqual(loadPreferences(null), { theme: 'pine' });
    assert.equal(savePreferences({ theme: 'blue-gray' }, null), false);
  });

  await test('preference persistence serializes only the version and each allowed theme', () => {
    for (const theme of Object.keys(themeNames)) {
      const writes = [];
      const storage = { setItem: (...args) => writes.push(args) };
      assert.equal(savePreferences({ theme, sessionKey: 'must-not-persist', extra: true }, storage), true);
      assert.deepEqual(writes, [[PREFERENCES_KEY, JSON.stringify({ version: 1, theme })]]);
      assert.equal(savePreferences({ theme }, { setItem: () => { throw new Error('quota'); } }), false);
    }
    const writes = [];
    for (const theme of ['unknown', null, false, [], {}]) {
      assert.equal(savePreferences({ theme }, { setItem: (...args) => writes.push(args) }), false);
    }
    assert.deepEqual(writes, []);
  });

  await test('theme application updates the root, native controls and browser chrome for all four themes', () => {
    const { root, attributes } = themeDocument();
    for (const theme of Object.keys(themeNames)) {
      applyTheme(theme, root);
      assert.equal(root.dataset.theme, theme);
      assert.equal(root.style.colorScheme, theme === 'dark-blue-gray' ? 'dark' : 'light');
      assert.equal(attributes.content, themeColors[theme]);
    }
    for (const theme of ['pine', 'blue-gray', 'gray-white', 'unknown']) {
      applyTheme('dark-blue-gray', root);
      applyTheme(theme, root);
      assert.equal(root.dataset.theme, theme === 'unknown' ? 'pine' : theme);
      assert.equal(root.style.colorScheme, 'light');
      assert.equal(attributes.content, themeColors[theme === 'unknown' ? 'pine' : theme]);
    }
    const withoutMeta = themeDocument(false);
    applyTheme('dark-blue-gray', withoutMeta.root);
    assert.equal(withoutMeta.root.style.colorScheme, 'dark');
    assert.doesNotThrow(() => applyTheme('pine', undefined));
  });

  await test('preference initialization restores each stored theme on the application document', () => {
    for (const theme of Object.keys(themeNames)) {
      const { document, root, attributes } = themeDocument();
      withBrowserGlobals({
        localStorage: { value: { getItem: key => key === PREFERENCES_KEY ? JSON.stringify({ theme }) : null } },
        document: { value: document },
      }, () => {
        assert.deepEqual(initializePreferences(), { theme });
        assert.equal(root.dataset.theme, theme);
        assert.equal(root.style.colorScheme, theme === 'dark-blue-gray' ? 'dark' : 'light');
        assert.equal(attributes.content, themeColors[theme]);
      });
    }
  });

  await test('blocked global storage still initializes a usable theme and permits in-memory switching', () => {
    const { document, root, attributes } = themeDocument();
    withBrowserGlobals({
      localStorage: { get: () => { throw new Error('Storage access denied'); } },
      document: { value: document },
    }, () => {
      assert.deepEqual(loadPreferences(), { theme: 'pine' });
      assert.deepEqual(initializePreferences(), { theme: 'pine' });
      for (const theme of Object.keys(themeNames)) {
        assert.equal(savePreferences({ theme }), false);
        applyTheme(theme);
        assert.equal(root.dataset.theme, theme);
        assert.equal(root.style.colorScheme, theme === 'dark-blue-gray' ? 'dark' : 'light');
        assert.equal(attributes.content, themeColors[theme]);
      }
    });
  });

  await test('preferences remain safe when browser globals are absent', () => {
    withBrowserGlobals({ localStorage: { value: undefined }, document: { value: undefined } }, () => {
      assert.deepEqual(initializePreferences(), { theme: 'pine' });
      assert.equal(savePreferences({ theme: 'dark-blue-gray' }), false);
      assert.doesNotThrow(() => applyTheme('dark-blue-gray'));
    });
  });

  await test('theme and session credentials are not added to project records', () => {
    const project = types.createProject('Preference boundary');
    assert.equal(Object.hasOwn(project, 'theme'), false);
    assert.equal(Object.hasOwn(project, 'preferences'), false);
    assert.equal(Object.hasOwn(project, 'sessionKey'), false);
  });
});

await test('SettingsPage server rendering preserves session-key guidance and exposes four accessible theme options', async () => {
  const vite = await createServer({
    configFile: false,
    envFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: 'custom',
    logLevel: 'error',
  });
  try {
    const { SettingsPage } = await vite.ssrLoadModule('/src/components/SettingsPage.tsx');
    const props = {
      theme: 'pine',
      onThemeChange: () => {},
      llm: { ok: false, ready: false, mode: 'local', model: null, error: '代理未就绪' },
      hasSessionKey: true,
      onSaveSessionKey: () => {},
      onClearSessionKey: () => {},
      credentialsLocked: true,
    };
    const markup = renderToStaticMarkup(React.createElement(SettingsPage, props));
    assert.match(markup, /当前标签页临时密钥（未就绪）/);
    assert.match(markup, /autoComplete="new-password"/);
    assert.match(markup, /仅保存在当前标签页会话中，刷新可恢复。浏览器恢复会话时可能保留，请在用完后主动移除。/);
    assert.match(markup, /保存后会检查连接；连接验证可能发送最小模型请求并产生用量。/);
    assert.match(markup, /当前任务进行中，结束后可更换密钥。/);
    assert.match(markup, /id="settings-session-key"[^>]*disabled/);
    assert.match(markup, /class="settings-save-key"[^>]*disabled/);
    assert.match(markup, /class="settings-remove-key"[^>]*disabled/);
    assert.doesNotMatch(markup, /value="[^"]+"/);
    assert.doesNotMatch(markup, /data-theme=/);

    for (const theme of Object.keys(themeNames)) {
      const themedMarkup = renderToStaticMarkup(React.createElement(SettingsPage, { ...props, theme }));
      assert.match(themedMarkup, new RegExp(`settings-page settings-theme-${theme}`));
      assert.match(themedMarkup, /role="group" aria-labelledby="settings-theme-label"/);
      const buttons = [...themedMarkup.matchAll(/<button\b([^>]*\bclass="settings-theme-choice[^>]+)>([\s\S]*?)<\/button>/g)];
      assert.equal(buttons.length, 4);
      assert.equal(buttons.filter(([, attributes]) => attributes.includes('aria-pressed="true"')).length, 1);
      for (const [index, value] of Object.keys(themeNames).entries()) {
        const [, attributes, content] = buttons[index];
        assert.match(attributes, /type="button"/);
        assert.doesNotMatch(attributes, /disabled|tabindex="-1"/i);
        assert.match(attributes, new RegExp(`aria-pressed="${theme === value}"`));
        assert.match(attributes, new RegExp(`aria-labelledby="settings-theme-${value}-name"`));
        assert.match(attributes, new RegExp(`aria-describedby="settings-theme-${value}-description"`));
        assert.match(content, new RegExp(`settings-swatch-${value}" aria-hidden="true"`));
        assert.match(content, new RegExp(`<strong id="settings-theme-${value}-name">${themeNames[value]}<\\/strong>`));
        assert.match(content, new RegExp(`<small id="settings-theme-${value}-description">[^<]+<\\/small>`));
      }
    }

    const serverConfigured = renderToStaticMarkup(React.createElement(SettingsPage, {
      ...props,
      hasSessionKey: false,
      credentialsLocked: false,
      llm: { ok: true, ready: true, mode: 'llm', model: 'configured-model' },
    }));
    assert.match(serverConfigured, /服务端默认配置/);
    assert.match(serverConfigured, /configured-model/);

    const storageBlocked = renderToStaticMarkup(React.createElement(SettingsPage, {
      ...props,
      llm: { ok: false, ready: false, mode: 'local', model: null, error: '无法读取模型密钥，请检查浏览器存储权限。' },
    }));
    assert.match(storageBlocked, /当前标签页临时密钥（未就绪）/);
    assert.doesNotMatch(storageBlocked, /临时密钥（验证中）/);
    assert.match(storageBlocked, /无法读取模型密钥，请检查浏览器存储权限。/);
  } finally {
    await vite.close();
  }
});
