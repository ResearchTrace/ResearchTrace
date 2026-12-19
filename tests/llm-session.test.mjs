import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/llm.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const llm = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

function storageFixture(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map();
  let failRead = false;
  let failWrite = false;
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() {
      if (failRead) throw new Error('storage access denied');
      return {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => { if (failWrite) throw new Error('storage write denied'); values.set(key, value); },
        removeItem: key => { if (failWrite) throw new Error('storage write denied'); values.delete(key); },
      };
    },
  });
  llm.readSessionLLMKey();
  const events = [];
  const previousDispatch = globalThis.dispatchEvent;
  globalThis.dispatchEvent = event => { events.push(event.type); return true; };
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
    if (previousDispatch) globalThis.dispatchEvent = previousDispatch;
    else delete globalThis.dispatchEvent;
  });
  return {
    values, events,
    denyReads() { failRead = true; },
    allowReads() { failRead = false; },
    denyWrites() { failWrite = true; },
    allowWrites() { failWrite = false; },
  };
}

const messages = [{ role: 'user', content: 'hello' }];

test('session credential helpers validate, trim, notify and clear only after storage succeeds', async t => {
  const storage = storageFixture(t);
  const storageKey = 'researchtrace.session-llm-key.v1';
  llm.saveSessionLLMKey('  personal-secret  ');
  assert.equal(storage.values.get(storageKey), 'personal-secret');
  assert.equal(llm.readSessionLLMKey(), 'personal-secret');
  assert.deepEqual(storage.events, ['researchtrace:llm-credentials-change']);
  assert.throws(() => llm.saveSessionLLMKey('x'.repeat(4097)), /密钥无效/);
  assert.throws(() => llm.saveSessionLLMKey('bad\nkey'), /密钥无效/);
  assert.equal(storage.events.length, 1);
  storage.denyWrites();
  assert.throws(() => llm.clearSessionLLMKey(), /无法清除/);
  assert.equal(llm.readSessionLLMKey(), 'personal-secret');
  storage.allowWrites();
  llm.clearSessionLLMKey();
  assert.equal(llm.readSessionLLMKey(), '');
  assert.deepEqual(storage.events, [
    'researchtrace:llm-credentials-change', 'researchtrace:llm-credentials-change',
  ]);
});

test('storage read permission changes use the in-memory key and never select server credentials', async t => {
  const storage = storageFixture(t);
  llm.saveSessionLLMKey('memory-backup-secret');
  storage.denyReads();
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return new Response(JSON.stringify({ ok: true, mode: 'llm', content: 'response' }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  assert.equal(llm.readSessionLLMKey(), 'memory-backup-secret');
  const result = await llm.chat(messages);
  assert.deepEqual(result, { ok: true, mode: 'llm', content: 'response' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/llm/session/chat');
  assert.equal(new Headers(requests[0].options.headers).get('x-researchtrace-llm-key'), 'memory-backup-secret');
});

test('personal health preserves genuine authorization errors and requires session source for readiness', async t => {
  const storage = storageFixture(t);
  llm.saveSessionLLMKey('health-secret');
  const originalFetch = globalThis.fetch;
  const requests = [];
  let payload = { ok: false, mode: 'local', ready: false, error: '模型服务鉴权失败。', credentialSource: 'session' };
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const failed = await llm.getLLMHealth();
  assert.equal(failed.ready, false);
  assert.equal(failed.credentialSource, 'session');
  assert.equal(failed.error, '模型服务鉴权失败。');
  payload = { ok: true, mode: 'llm', ready: true, model: 'test-model', credentialSource: 'server' };
  const wrongSource = await llm.getLLMHealth();
  assert.equal(wrongSource.ready, false);
  assert.match(wrongSource.error, /代理需重启/);
  payload = { ok: true, mode: 'llm', ready: true, model: 'test-model', credentialSource: 'session' };
  const ready = await llm.getLLMHealth();
  assert.equal(ready.ready, true);
  assert.equal(ready.credentialSource, 'session');
  assert.ok(requests.every(item => item.url === '/api/llm/session/health'));
});

test('session chat treats legacy proxy 404 as an error without calling the default endpoint; clearing returns to default mode', async t => {
  const storage = storageFixture(t);
  llm.saveSessionLLMKey('route-secret');
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url === '/api/llm/session/chat') return new Response('not found', { status: 404 });
    return new Response(JSON.stringify({ ok: true, mode: 'llm', content: 'server response' }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const oldProxy = await llm.chat(messages);
  assert.equal(oldProxy.ok, false);
  assert.match(oldProxy.error, /代理需重启/);
  assert.deepEqual(requests.map(item => item.url), ['/api/llm/session/chat']);
  requests.length = 0;
  llm.clearSessionLLMKey();
  const serverResult = await llm.chat(messages);
  assert.deepEqual(serverResult, { ok: true, mode: 'llm', content: 'server response' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/llm/chat');
  assert.equal(new Headers(requests[0].options.headers).has('x-researchtrace-llm-key'), false);
});

test('storage errors with no known in-memory credential fail locally instead of using server credentials', async t => {
  const storage = storageFixture(t);
  storage.denyReads();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response('{}'); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const result = await llm.chat(messages);
  assert.equal(result.ok, false);
  assert.match(result.error, /无法读取模型密钥/);
  assert.equal(calls, 0);
});
