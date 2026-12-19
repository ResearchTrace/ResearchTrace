import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { withModules } from './harness.mjs';

await withModules(async ({ load, types }) => {
  const preferences = await load('lib/preferences');
  const { applyTheme, initializePreferences, loadPreferences, PREFERENCES_KEY, savePreferences } = preferences;

  await test('malformed, unavailable, throwing and unknown preference storage safely uses the default', () => {
    assert.deepEqual(loadPreferences({ getItem: () => '{broken' }), { theme: 'pine' });
    assert.deepEqual(loadPreferences({ getItem: () => JSON.stringify({ theme: 'violet' }) }), { theme: 'pine' });
    assert.deepEqual(loadPreferences({ getItem: () => { throw new Error('storage denied'); } }), { theme: 'pine' });
    assert.deepEqual(loadPreferences(null), { theme: 'pine' });
    assert.equal(savePreferences({ theme: 'blue-gray' }, null), false);
  });

  await test('preference persistence serializes only the version and allowed theme', () => {
    const writes = [];
    const storage = { setItem: (...args) => writes.push(args) };
    assert.equal(savePreferences({ theme: 'blue-gray', sessionKey: 'must-not-persist', extra: true }, storage), true);
    assert.deepEqual(writes, [[PREFERENCES_KEY, JSON.stringify({ version: 1, theme: 'blue-gray' })]]);
    assert.equal(savePreferences({ theme: 'unknown' }, storage), false);
    assert.equal(savePreferences({ theme: 'pine' }, { setItem: () => { throw new Error('quota'); } }), false);
  });

  await test('theme application writes the validated theme to the supplied root', () => {
    const root = { dataset: {} };
    applyTheme('blue-gray', root);
    assert.equal(root.dataset.theme, 'blue-gray');
    applyTheme('unknown', root);
    assert.equal(root.dataset.theme, 'pine');
    applyTheme('pine', undefined);
  });

  await test('preference initialization applies the stored theme to the application root', () => {
    const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const root = { dataset: {} };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: key => key === PREFERENCES_KEY ? '{"theme":"blue-gray"}' : null } });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: root } });
    try {
      assert.deepEqual(initializePreferences(), { theme: 'blue-gray' });
      assert.equal(root.dataset.theme, 'blue-gray');
    } finally {
      if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage);
      else delete globalThis.localStorage;
      if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
      else delete globalThis.document;
    }
  });

  await test('theme and session credentials are not added to project records', () => {
    const project = types.createProject('Preference boundary');
    assert.equal(Object.hasOwn(project, 'theme'), false);
    assert.equal(Object.hasOwn(project, 'preferences'), false);
    assert.equal(Object.hasOwn(project, 'sessionKey'), false);
  });
});

await test('SettingsPage server rendering exposes accessible session-key guidance and locking', async () => {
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
    assert.doesNotMatch(markup, /value="[^\"]+"/);
    assert.doesNotMatch(markup, /data-theme=/);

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
