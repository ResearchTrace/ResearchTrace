import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import test, { mock } from 'node:test';

// Never read the project's .env or inherit model settings, even at module initialization.
const key = randomUUID();
const model = randomUUID();
const env = { LLM_API_KEY: key, LLM_MODEL: model, LLM_BASE_URL: 'http://127.0.0.1:0', LLM_TIMEOUT: '3', PORT: '0', OPENALEX_API_KEY: '', OPENALEX_EMAIL: 'test@example.invalid', PROXY_DEV_ORIGINS: '' };
Object.assign(process.env, env);
const envGuard = process.loadEnvFile && mock.method(process, 'loadEnvFile', () => assert.fail('Unexpected .env access'));
const { createProxyServer } = await import('../server/proxy.mjs');
envGuard?.mock.restore();

const messages = [{ role: 'system', content: randomUUID() }, { role: 'user', content: randomUUID() }];
const completion = content => ({ choices: [{ message: { content } }] });

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    if (!server.listening) return;
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function fixture(t, respond, { endpoint = '/v1/', overrides, dist, pdfLookup, pdfRequest, pdfTimeout } = {}) {
  const calls = [];
  const upstream = http.createServer(async (req, res) => {
    const raw = await text(req);
    const call = {
      path: req.url, method: req.method, body: raw ? JSON.parse(raw) : undefined,
      authorized: req.headers.authorization === `Bearer ${key}`,
      bearer: req.headers.authorization, sessionKey: req.headers['x-researchtrace-llm-key'],
    };
    calls.push(call);
    respond(call, res);
  });
  const origin = await listen(t, upstream);
  Object.assign(process.env, env, { LLM_BASE_URL: origin + endpoint }, overrides);
  const url = await listen(t, createProxyServer({ legacy: true, ...(dist ? { dist } : {}), pdfLookup, pdfRequest, pdfTimeout }));
  return {
    url, calls, upstream, origin,
    health: () => fetch(`${url}/api/llm/health`),
    sessionHealth: (options = {}) => fetch(`${url}/api/llm/session/health`, options),
    pdf: (target, options) => fetch(`${url}/api/pdf?url=${encodeURIComponent(target)}`, options),
    chat: (body = { messages }, options) => fetch(`${url}/api/llm/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...options,
    }),
    sessionChat: (body = { messages }, options = {}) => fetch(`${url}/api/llm/session/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...options.headers }, body: JSON.stringify(body), ...options,
    }),
  };
}

async function local(response, status, ...privateValues) {
  assert.equal(response.status, status);
  const raw = await response.text();
  for (const value of [key, ...privateValues]) assert.ok(!raw.includes(value));
  const data = JSON.parse(raw);
  assert.equal(data.ok, false);
  assert.equal(data.mode, 'local');
  assert.ok(typeof data.error === 'string' && data.error.length);
  assert.equal(data.content, undefined);
  return data;
}

test('health validates the model list; chat forwards only the selected model, messages and temperature', async t => {
  const api = await fixture(t, ({ method }, res) => {
    const result = method === 'GET' ? { data: [{ id: model }], debug: key }
      : { ...completion([{ text: 'real' }, { text: ' answer' }]), usage: { total_tokens: 42 }, debug: key };
    res.end(JSON.stringify(result));
  });
  assert.deepEqual(await (await api.health()).json(), { ok: true, mode: 'llm', ready: true, model, error: null, credentialSource: 'server' });
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].path, '/v1/models');
  const response = await api.chat({ messages, model: randomUUID(), temperature: 1.4, stream: true });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, mode: 'llm', content: 'real answer', usedTokens: 42 });
  assert.deepEqual(api.calls[1], {
    path: '/v1/chat/completions', method: 'POST', authorized: true, bearer: `Bearer ${key}`, sessionKey: undefined, body: { messages, model, temperature: 1.4 },
  });
  assert.ok(api.calls.every(call => call.authorized));
});

test('missing or non-API /models requires a real chat response, not just a key or a 404', async t => {
  let status = 404;
  let content = 'OK';
  const api = await fixture(t, ({ method }, res) => {
    if (method === 'GET') res.writeHead(status).end('<html>not a model list</html>');
    else res.end(JSON.stringify(completion(content)));
  }, { endpoint: '/v1/chat/completions/' });
  assert.equal((await (await api.health()).json()).ready, true);
  assert.equal(api.calls[1].path, '/v1/chat/completions');
  assert.equal(api.calls[1].body.model, model);
  assert.equal(api.calls[1].body.messages.length, 1);
  content = '  ';
  for (status of [404, 405, 200]) {
    const health = await local(await api.health(), 200);
    assert.equal(health.ready, false);
    assert.equal(health.model, null);
  }
  content = 'recovered';
  assert.equal((await (await api.health()).json()).ready, true);
});

test('unconfigured service stays local without a request to the upstream', async t => {
  const api = await fixture(t, (_, res) => res.end(), { overrides: { LLM_API_KEY: '' } });
  await local(await api.health(), 200);
  await local(await api.chat(), 503);
  assert.equal(api.calls.length, 0);
});

test('session credentials take precedence for session routes and never enter public health or chat output', async t => {
  const sessionKey = randomUUID();
  const secret = randomUUID();
  const api = await fixture(t, (call, res) => {
    if (call.method === 'GET') res.end(JSON.stringify({ data: [{ id: model }], debug: sessionKey }));
    else res.end(JSON.stringify({ ...completion('session reply'), debug: `${sessionKey} ${secret}` }));
  });
  const headers = { 'x-researchtrace-llm-key': `  ${sessionKey}  ` };
  const healthResponse = await api.sessionHealth({ headers });
  const healthRaw = await healthResponse.text();
  assert.equal(healthResponse.status, 200);
  assert.ok(!healthRaw.includes(sessionKey));
  assert.equal(JSON.parse(healthRaw).credentialSource, 'session');
  const chatResponse = await api.sessionChat(undefined, { headers });
  const chatRaw = await chatResponse.text();
  assert.equal(chatResponse.status, 200);
  assert.ok(!chatRaw.includes(sessionKey));
  assert.ok(!chatRaw.includes(secret));
  assert.deepEqual(JSON.parse(chatRaw), { ok: true, mode: 'llm', content: 'session reply' });
  assert.equal(api.calls[0].bearer, `Bearer ${sessionKey}`);
  assert.equal(api.calls[0].authorized, false);
  assert.equal(api.calls[1].bearer, `Bearer ${sessionKey}`);
  assert.equal(api.calls[1].sessionKey, undefined);
});

test('missing session credentials are rejected without default-key fallback; ordinary routes retain default fallback', async t => {
  const api = await fixture(t, (call, res) => {
    if (call.method === 'GET') res.end(JSON.stringify({ data: [{ id: model }] }));
    else res.end(JSON.stringify(completion('default reply')));
  });
  await local(await api.sessionHealth(), 400);
  await local(await api.sessionChat(), 400);
  assert.equal(api.calls.length, 0);
  const fallback = await api.chat();
  assert.equal(fallback.status, 200);
  assert.equal((await fallback.json()).content, 'default reply');
  assert.equal(api.calls[0].authorized, true);
  assert.equal(api.calls[0].sessionKey, undefined);
});

test('a session key works with an empty server key and is required on the dedicated routes', async t => {
  const sessionKey = randomUUID();
  const api = await fixture(t, (call, res) => res.end(JSON.stringify(call.method === 'GET' ? { data: [{ id: model }] } : completion('session only'))), { overrides: { LLM_API_KEY: '' } });
  await local(await api.health(), 200);
  await local(await api.chat(), 503);
  await local(await api.sessionChat(), 400);
  const headers = { 'x-researchtrace-llm-key': sessionKey };
  const health = await (await api.sessionHealth({ headers })).json();
  assert.equal(health.ready, true);
  assert.equal(health.credentialSource, 'session');
  const response = await api.sessionChat(undefined, { headers });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).content, 'session only');
  assert.equal(api.calls.length, 2);
  assert.ok(api.calls.every(call => call.bearer === `Bearer ${sessionKey}`));
});

test('invalid session credential headers are rejected without echoing or contacting upstream', async t => {
  const api = await fixture(t, (_, res) => res.end(JSON.stringify(completion('unexpected'))));
  for (const value of ['x'.repeat(4097), '', 'bad\tkey', 'bad\u0085key']) {
    await local(await api.sessionChat(undefined, { headers: { 'x-researchtrace-llm-key': value } }), 400, ...(value ? [value] : []));
  }
  assert.equal(api.calls.length, 0);
});

test('session upstream failures retain session source and never retry with the default key', async t => {
  const sessionKey = randomUUID();
  let status = 401;
  const api = await fixture(t, (_, res) => res.writeHead(status).end(JSON.stringify({ error: `${sessionKey} ${key}` })));
  const headers = { 'x-researchtrace-llm-key': sessionKey, origin: 'http://127.0.0.1:5184' };
  for (status of [401, 429, 500]) {
    const before = api.calls.length;
    const failure = await local(await api.sessionChat(undefined, { headers }), 502, sessionKey);
    assert.equal(failure.credentialSource, 'session');
    assert.match(failure.error, status === 401 ? /鉴权/ : status === 429 ? /限流/ : /HTTP 500/);
    assert.equal(api.calls.length, before + 1);
    const health = await local(await api.sessionHealth({ headers }), 200, sessionKey);
    assert.equal(health.credentialSource, 'session');
    assert.equal(health.ready, false);
  }
  assert.ok(api.calls.every(call => call.bearer === `Bearer ${sessionKey}` && !call.authorized));
  assert.equal(process.env.LLM_API_KEY, key);
});

test('HTTP errors, redirects, invalid responses and sensitive fields never pass through', async t => {
  const secret = randomUUID();
  let status = 200;
  let payload;
  const api = await fixture(t, (_, res) => {
    if (status === 302) res.setHeader('location', '/ignored');
    res.writeHead(status).end(payload);
  });
  payload = JSON.stringify({ error: { message: `${key} ${secret} ${api.origin}` } });
  for (status of [401, 403, 429, 500, 302]) await local(await api.chat(), 502, secret, api.origin);
  assert.equal(api.calls.length, 5);
  status = 200;
  for (payload of [
    `<html>${secret}</html>`, '{}', JSON.stringify({ choices: { 0: { message: { content: secret } } } }),
    JSON.stringify(completion('\n ')), JSON.stringify(completion(key)),
    JSON.stringify(completion(api.origin)), JSON.stringify({ ...completion(secret), error: { message: secret } }),
  ]) await local(await api.chat(), 502, secret, api.origin);
  payload = JSON.stringify({ ...completion('reply'), usage: { total_tokens: key } });
  const valid = await api.chat({ messages, temperature: 0 });
  assert.deepEqual(await valid.json(), { ok: true, mode: 'llm', content: 'reply' });
  assert.equal(api.calls.at(-1).body.temperature, 0);
});

test('invalid requests never reach the model; Vite preflight and the actual request agree', async t => {
  const api = await fixture(t, (_, res) => res.end(JSON.stringify(completion('OK'))));
  await local(await api.chat(null, { body: '{' }), 400);
  for (const invalid of [null, [], [null], [{ role: 'admin', content: 'x' }], Array(81).fill(messages[0])]) {
    await local(await api.chat({ messages: invalid }), 400);
  }
  await local(await api.chat({ messages, extra: 'a'.repeat(2 * 1024 * 1024) }), 413);
  const evil = await fetch(`${api.url}/api/llm/chat`, {
    method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: JSON.stringify({ messages }),
  });
  await local(evil, 403);
  assert.equal(api.calls.length, 0);
  for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://127.0.0.1:5184', api.url]) {
    const headers = { origin, 'content-type': 'application/json' };
    const preflight = await fetch(`${api.url}/api/llm/chat`, { method: 'OPTIONS', headers });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    assert.match(preflight.headers.get('access-control-allow-headers'), /content-type/i);
    assert.match(preflight.headers.get('access-control-allow-headers'), /x-researchtrace-llm-key/i);
    const actual = await api.chat(undefined, { headers });
    assert.equal(actual.status, 200);
    assert.equal(actual.headers.get('access-control-allow-origin'), origin);
    await actual.text();
  }
});

test('the timeout in seconds cancels a stalled header or a partial response body', { timeout: 5000 }, async t => {
  const closed = [];
  const api = await fixture(t, (_, res) => {
    closed.push(once(res, 'close'));
    if (closed.length === 2) res.write('{"choices":');
  }, { overrides: { LLM_TIMEOUT: '0.15' } });
  for (let i = 0; i < 2; i++) {
    const error = await local(await api.chat(), 504);
    assert.match(error.error, /超时/);
    assert.equal(closed.length, i + 1);
    await closed[i];
  }
});

for (const route of ['health', 'chat']) {
  test(`disconnecting the client aborts the in-flight ${route} request`, { timeout: 4000 }, async t => {
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const api = await fixture(t, (_, res) => {
      res.write('{');
      started({ closed: once(res, 'close') });
    }, { overrides: { LLM_TIMEOUT: '30' } });
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const pending = route === 'chat' ? api.chat(undefined, options) : fetch(`${api.url}/api/llm/health`, options);
    const { closed } = await ready;
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await closed;
    assert.equal(api.calls.length, 1);
  });
}

test('loss of the upstream after a successful call returns local mode', async t => {
  const api = await fixture(t, (_, res) => res.end(JSON.stringify(completion('OK'))));
  assert.equal((await (await api.chat()).json()).mode, 'llm');
  const closed = once(api.upstream, 'close');
  api.upstream.close();
  api.upstream.closeAllConnections();
  await closed;
  await local(await api.chat(), 502, api.origin);
  await local(await api.health(), 200, api.origin);
});

test('dist serves SPA routes and HEAD, not missing assets, unknown APIs or out-of-root files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'proxy-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dist = join(root, 'dist');
  const api = await fixture(t, (_, res) => res.end(), { dist });
  const get = (path, method = 'GET') => fetch(api.url + path, { method });
  await local(await get('/'), 503);
  await mkdir(join(dist, 'assets'), { recursive: true });
  await mkdir(join(root, 'outside'));
  await writeFile(join(root, 'outside', 'value.txt'), randomUUID());
  await symlink(join(root, 'outside'), join(dist, 'linked'), 'junction');
  await writeFile(join(dist, 'index.html'), '<html>SPA</html>');
  await writeFile(join(dist, 'assets', 'app-1ab2cdef.js'), 'script');
  assert.equal(await (await get('/')).text(), '<html>SPA</html>');
  assert.equal(await (await get('/docs/project?tab=2')).text(), '<html>SPA</html>');
  const head = await get('/assets/app-1ab2cdef.js', 'HEAD');
  assert.equal(head.status, 200);
  assert.match(head.headers.get('content-type'), /javascript/);
  assert.match(head.headers.get('cache-control'), /immutable/);
  assert.equal(head.headers.get('content-length'), '6');
  assert.equal(await head.text(), '');
  for (const path of ['/assets/missing.js', '/assets/missing', '/missing.css', '/api/other']) {
    await local(await get(path), 404);
  }
  await local(await get('/api/llm/chat'), 405);
  await local(await get('/%zz'), 400);
  await local(await get('/%2e%2e%2Foutside/value.txt'), 403);
  await local(await get('/linked/value.txt'), 403);
  assert.equal(api.calls.length, 0);
});

test('OpenAlex keeps its fixed upstream, removes caller credentials, sanitizes JSON, and preserves status and Retry-After', async t => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let status = 429;
  let redirectFailure = false;
  const apiKey = randomUUID();
  const serverKey = `oa-${randomUUID()}/+?=`;
  const urlSecret = randomUUID();
  let payload = JSON.stringify({
    api_key: apiKey,
    error: { message: `limited ${serverKey} ${encodeURIComponent(serverKey)}`, code: 'rate_limit', authorization: serverKey },
    nested: [{ access_token: serverKey, detail: `https://api.openalex.org/works?api_key=${urlSecret}&search=climate` }],
  });
  globalThis.fetch = async (input, options) => {
    const target = new URL(input);
    assert.equal(target.origin, 'https://api.openalex.org');
    calls.push({ target: target.href, headers: options.headers, redirect: options.redirect });
    if (redirectFailure) throw new TypeError(`redirect blocked ${serverKey}`);
    return new Response(payload, { status, headers: { 'content-type': 'application/json', 'retry-after': '7' } });
  };
  t.after(() => { globalThis.fetch = originalFetch; Object.assign(process.env, env); });
  Object.assign(process.env, env, { OPENALEX_API_KEY: serverKey });
  const api = await listen(t, createProxyServer());
  const path = `${api}/api/openalex/works?search=climate&api_key=${encodeURIComponent(apiKey)}&select=id`;
  for (status of [200, 429]) {
    const response = await originalFetch(path, { headers: { origin: 'http://127.0.0.1:5184' } });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('retry-after'), '7');
    assert.equal(response.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5184');
    const raw = await response.text();
    for (const secret of [apiKey, serverKey, encodeURIComponent(serverKey), urlSecret]) assert.ok(!raw.includes(secret));
    const data = JSON.parse(raw);
    assert.equal(data.api_key, undefined);
    assert.equal(data.error.authorization, undefined);
    assert.equal(data.nested[0].access_token, undefined);
    assert.equal(data.error.code, 'rate_limit');
  }
  assert.equal(calls.length, 2);
  for (const call of calls) {
    const target = new URL(call.target);
    assert.equal(target.pathname, '/works');
    assert.equal(target.searchParams.get('api_key'), serverKey);
    assert.equal(target.searchParams.getAll('api_key').length, 1);
    assert.equal(target.searchParams.get('search'), 'climate');
    assert.equal(call.headers.accept, 'application/json');
    assert.equal(call.redirect, 'error');
  }
  process.env.OPENALEX_API_KEY = '';
  await (await originalFetch(path)).text();
  const withoutKey = new URL(calls.at(-1).target);
  assert.equal(withoutKey.searchParams.has('api_key'), false);
  assert.equal(withoutKey.searchParams.get('mailto'), env.OPENALEX_EMAIL);
  status = 503;
  payload = `<html>${serverKey}</html>`;
  const nonJson = await originalFetch(path);
  assert.equal(nonJson.status, 503);
  assert.deepEqual(await nonJson.json(), { error: 'OpenAlex 返回了非 JSON 响应。' });
  redirectFailure = true;
  await local(await originalFetch(path), 502, serverKey);
  const beforeInvalid = calls.length;
  await local(await originalFetch(`${api}/api/openalex/%2F%2Fevil.example`), 400);
  await local(await originalFetch(path, { headers: { origin: 'https://evil.example' } }), 403);
  assert.equal(calls.length, beforeInvalid);
});

test('PDF proxy validates public sources, follows safe redirects, checks PDF bytes and enforces limits', async t => {
  const payload = Buffer.from('%PDF-1.7\\n1 0 obj\\n%%EOF');
  const invalidPayload = Buffer.from('<html>not a PDF</html>');
  const calls = [];
  const api = await fixture(t, (_, res) => res.end(), {
    pdfLookup: async hostname => [{ address: hostname === 'private.example' ? '10.0.0.7' : '93.184.216.34', family: 4 }],
    pdfRequest: async target => {
      calls.push(target.href);
      if (target.pathname === '/redirect-private') return {
        statusCode: 302, headers: { location: 'https://private.example/private.pdf' },
        async *[Symbol.asyncIterator]() {}, resume() {}, destroy() {},
      };
      if (target.pathname === '/redirect-public') return {
        statusCode: 302, headers: { location: '/final.pdf' },
        async *[Symbol.asyncIterator]() {}, resume() {}, destroy() {},
      };
      const html = target.pathname === '/bad-signature';
      const tooLarge = target.pathname === '/large';
      return {
        statusCode: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': 'attachment; filename="source.pdf"',
          'content-length': tooLarge ? String(60 * 1024 * 1024 + 1) : String((html ? invalidPayload : payload).length),
        },
        async *[Symbol.asyncIterator]() { yield html ? invalidPayload : payload; },
        resume() {},
        destroy() {},
      };
    },
  });
  const valid = await api.pdf('https://public.example/paper.pdf', { headers: { authorization: `Bearer ${key}`, cookie: randomUUID() } });
  assert.equal(valid.status, 200);
  assert.equal(valid.headers.get('content-type'), 'application/pdf');
  assert.equal(valid.headers.get('content-disposition'), 'inline');
  assert.deepEqual(Buffer.from(await valid.arrayBuffer()), payload);
  assert.deepEqual(calls, ['https://public.example/paper.pdf']);

  calls.length = 0;
  const redirected = await api.pdf('https://public.example/redirect-public');
  assert.equal(redirected.status, 200);
  assert.deepEqual(calls, ['https://public.example/redirect-public', 'https://public.example/final.pdf']);

  calls.length = 0;
  await local(await api.pdf('https://public.example/redirect-private'), 403);
  assert.deepEqual(calls, ['https://public.example/redirect-private']);
  await local(await api.pdf('https://public.example/bad-signature'), 415);
  await local(await api.pdf('https://public.example/large'), 413);
  await local(await api.pdf('http://127.0.0.1/paper.pdf'), 403);
  await local(await api.pdf('https://public.example:8443/paper.pdf'), 400);
});

test('PDF proxy cancels the upstream when the viewer disconnects', { timeout: 3000 }, async t => {
  let started;
  let cancelled = false;
  const ready = new Promise(resolve => { started = resolve; });
  const api = await fixture(t, (_, res) => res.end(), {
    pdfLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    pdfRequest: async (_target, _resolved, signal) => await new Promise((resolve, reject) => {
      started();
      signal.addEventListener('abort', () => { cancelled = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
    }),
  });
  const controller = new AbortController();
  const pending = api.pdf('https://public.example/stalled', { signal: controller.signal });
  await ready;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(cancelled, true);
});

test('PDF proxy aborts a stalled request at its configured deadline', { timeout: 3000 }, async t => {
  const api = await fixture(t, (_, res) => res.end(), {
    pdfLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    pdfTimeout: 30,
    pdfRequest: async (_target, _resolved, signal) => await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }),
  });
  await local(await api.pdf('https://public.example/stalled'), 504);
});


test('PDF lookup returns only the prevalidated address for both Node callback signatures', async t => {
  const { requestPublicPdf } = await import('../server/proxy.mjs');
  let lookup;
  t.mock.method(http, 'request', options => {
    lookup = options.lookup;
    return { once() {}, end() {} };
  });
  const address = {address: '192.0.2.2', family: 4};
  void requestPublicPdf(new URL('http://publisher.example/test.pdf'), address, new AbortController().signal);
  lookup('publisher.example', {all:true}, (err, values) => assert.deepEqual(values, [address]));
  lookup('publisher.example', {}, (err, ip, family) => assert.deepEqual({address: ip, family}, address));
});
