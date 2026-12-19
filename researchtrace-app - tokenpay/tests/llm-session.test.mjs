import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/llm.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const llm = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
Object.assign(process.env, { LLM_BASE_URL: '', LLM_API_KEY: 'old-secret', LLM_MODEL: '', LLM_TIMEOUT: '', PORT: '0', TOKENDANCE_ORIGIN: '' });
const { createProxyServer } = await import('../server/proxy.mjs');
const app = 'https://tokendance.space/apps/01MA653XB0YENBSK18VSJPH1PY';
const messages = [{ role: 'user', content: 'test' }];
async function fixture(t) {
  const calls = [], key = randomUUID();
  let action;
  const server = createProxyServer({ transport: async (url, opts) => {
    calls.push({ url, ...opts });
    if (url.endsWith('/user/balance')) return Response.json({ balance:{balance:1250000}, secret:key });
    if (url.endsWith('/redemption/redeem')) return Response.json({credits:2000000,secret:key});
    if (url.endsWith('/auth/keys')) return Response.json({ key });
    if (action) return new Response('private', { status: 403, headers: { 'TokenDance-Recovery-Action': action } });
    return Response.json({ choices: [{ message: { content: 'yes' } }], usage: { total_tokens: 42 } });
  }});
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  function request(path, cookie = '', post = false, from = origin) {
    return fetch(origin + path, { redirect: 'manual', method: post ? 'POST' : 'GET',
      headers: { cookie, origin: from, 'X-ResearchTrace': 'td', 'Content-Type': 'application/json' },
      body: post ? JSON.stringify({ messages, model: 'untrusted' }) : undefined });
  }
  const begin = await request('/api/td/connect', '', true);
  const pending = begin.headers.get('set-cookie').split(';')[0];
  const params = new URL((await begin.json()).url).searchParams;
  const callback = params.get('callback_url').slice(origin.length) + '&code=mock';
  async function login() {
    const done = await request(callback, pending);
    assert.equal(done.headers.get('location'), '/?td=connected');
    assert.match(done.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
    return done.headers.get('set-cookie').split(';')[0];
  }
  return { origin, calls, key, request, params, callback, pending, login, fail: a => { action = a; } };
}

test('OAuth binds browser and state, PKCE verifier, one-use callback and app URL', async t => {
  const f = await fixture(t);
  assert.equal(f.params.get('app_url'), app);
  assert.equal(f.params.get('code_challenge_method'), 'S256');
  assert.equal(f.params.has('code_verifier'), false);
  assert.equal((await f.request(f.callback)).headers.get('location'), '/?td=expired');
  assert.equal((await f.request(f.callback.replace('state=', 'state=x'), f.pending)).headers.get('location'), '/?td=expired');
  await f.login();
  await f.request(f.callback, f.pending);
  assert.equal(f.calls.length, 1);
  assert.equal(createHash('sha256').update(JSON.parse(f.calls[0].body).code_verifier).digest('base64url'), f.params.get('code_challenge'));
});

test('health never calls upstream, no inherited key, cross-origin, cancellation or logout bypass', async t => {
  const f = await fixture(t);
  const cookie = await f.login();
  assert.equal((await (await f.request('/api/llm/health', cookie)).json()).ready, true);
  assert.equal((await f.request('/api/llm/chat', '', true)).status, 401);
  assert.equal((await f.request('/api/llm/chat', cookie, true, 'https://example.org')).status, 403);
  await f.request('/api/td/disconnect', cookie, true);
  assert.equal((await f.request('/api/llm/chat', cookie, true)).status, 401);
  assert.equal(f.calls.length, 1);
});

test('correct gateway, user credential, attribution without pricing; recovery never retries', async t => {
  const f = await fixture(t), cookie = await f.login();
  const send = async () => (await f.request('/api/llm/chat', cookie, true)).json();
  assert.deepEqual(await send(), { ok: true, mode: 'llm', content: 'yes', usedTokens: 42 });
  const call = f.calls[1];
  assert.equal(call.url, 'https://tokendance.space/gateway/v1/chat/completions');
  assert.equal(call.headers.Authorization, `Bearer ${f.key}`);
  assert.equal(call.headers['X-App-URL'], app);
  assert.equal(new Headers(call.headers).has('X-App-Pricing'), false);
  for (const action of ['top_up_balance', 'api_key_quota', 'reauthorize_api_key']) {
    f.fail(action); const result = await send();
    assert.equal(result.recovery, action);
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
  assert.equal(f.calls.length, 5);
});

test('client never reads legacy keys and rejects old proxy readiness', async t => {
  assert.doesNotMatch(source, /sessionStorage|localStorage|x-researchtrace-llm-key/i);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, ready: true, mode: 'llm' }));
  assert.equal((await llm.getLLMHealth()).ready, false);
});

test('hosted SDK owns authorization, no pricing opt-in or fallback', async t => {
  globalThis.document = { querySelector: () => true };
  t.after(() => { delete globalThis.document; delete globalThis.tokendance; });
  const hosted = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}#hosted`);
  const native = t.mock.method(globalThis, 'fetch', () => assert.fail('no native fallback'));
  assert.equal((await hosted.getLLMHealth()).ready, false);
  let seen;
  globalThis.tokendance = { fetch: async (url, init) => { seen = { url, init }; return Response.json({ choices: [{ message: { content: 'yes' } }] }); } };
  assert.equal((await hosted.chat(messages)).content, 'yes');
  assert.equal(seen.url, '/v1/chat/completions');
  assert.equal(seen.init.appPricing, undefined);
  assert.equal(seen.init.headers.Authorization, undefined);
  globalThis.tokendance.fetch = async () => { throw { code: 'cancelled' }; };
  assert.match((await hosted.chat(messages)).error, /取消/);
  assert.equal(native.mock.callCount(), 0);
});

test('explicit cancellation and consent continue the same task via Hualong, reset restores SDK', async t => {
  const bus = new EventTarget();
  globalThis.document = { querySelector: () => true };
  globalThis.dispatchEvent = bus.dispatchEvent.bind(bus);
  t.after(() => { delete globalThis.document; delete globalThis.dispatchEvent; delete globalThis.tokendance; });
  const client = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}#switch`);
  let error = 'authorization_failed', prompts = 0, allow = false, sdkCalls = 0;
  globalThis.tokendance = { fetch: async () => { sdkCalls++; if (error) throw { code: error }; return Response.json({}, { status: 402 }); } };
  bus.addEventListener('researchtrace:offer-hualong', e => { e.preventDefault(); prompts++; e.detail.decide(allow); });
  const api = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, mode: 'llm', content: 'answer' }));
  await client.chat(messages); error = ''; await client.chat(messages);
  assert.equal(prompts, 0);
  error = 'cancelled'; await client.chat(messages);
  assert.equal(api.mock.callCount(), 0);
  allow = true;
  await client.chat(messages, { signal: AbortSignal.abort() });
  assert.equal(prompts, 1);
  assert.equal((await client.chat(messages)).content, 'answer');
  const [url, opts] = api.mock.calls[0].arguments;
  assert.equal(url, 'https://kazuha2336-researchtrace-ai.ms.show/api/llm/chat');
  assert.equal(opts.credentials, 'omit'); assert.deepEqual(JSON.parse(opts.body).messages, messages);
  assert.equal(new Headers(opts.headers).has('Authorization'), false);
  const before = sdkCalls; await client.chat(messages); assert.equal(sdkCalls, before);
  assert.equal((await client.getLLMHealth()).hualong, true);
  client.resetHualong(); allow = false; await client.chat(messages); assert.equal(sdkCalls, before + 1);
  assert.equal(api.mock.callCount(), 2);
});

test('account endpoints require the session and expose only micro-unit values',async t=>{
  const f=await fixture(t),cookie=await f.login();
  assert.equal((await f.request('/api/td/balance','',true)).status,401);
  assert.deepEqual(await (await f.request('/api/td/balance',cookie,true)).json(),{ok:true,amount:1250000});
  const r=await fetch(f.origin+'/api/td/redeem',{method:'POST',headers:{cookie,origin:f.origin,'X-ResearchTrace':'td','Content-Type':'application/json'},body:JSON.stringify({code:'mock-only'})});
  assert.deepEqual(await r.json(),{ok:true,amount:2000000});
  assert.equal(f.calls.at(-1).url,'https://tokendance.space/portal/api/v1/redemption/redeem');
});

test('hosted topup: retain payload, do not retry before confirmation, count once and never charge twice',async t=>{
  const bus=new EventTarget();globalThis.document={querySelector:()=>true};globalThis.dispatchEvent=bus.dispatchEvent.bind(bus);
  t.after(()=>{delete globalThis.document;delete globalThis.dispatchEvent;delete globalThis.tokendance;});
  const client=await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}#credit`);
  const calls=[];let decide;let alwaysFail=false;
  bus.addEventListener('researchtrace:credit',e=>{e.preventDefault();decide=e.detail.decide});
  globalThis.tokendance={fetch:async (_,init)=>{
    calls.push(init);
    if(calls.length===1||alwaysFail)return new Response('',{status:402,headers:{'TokenDance-Recovery-Action':'top_up_balance'}});
    return Response.json({choices:[{message:{content:'ok'}}],usage:{total_tokens:123}});
  }};
  const request=client.chat(messages);await new Promise(r=>setImmediate(r));assert.equal(calls.length,1);
  decide(true);decide(true);assert.equal((await request).ok,true);assert.equal(calls.length,2);
  assert.equal(calls[0].body,calls[1].body);assert.equal(calls[1].headers['X-App-URL'],app);assert.equal(calls[1].appPricing,undefined);
  assert.deepEqual(client.pageUsage(),{calls:1,tokens:123,missing:0});
  alwaysFail=true;
  const again=client.chat(messages);await new Promise(r=>setImmediate(r));decide(true);assert.equal((await again).ok,false);assert.equal(calls.length,4);
  const ctrl=new AbortController();const stopped=client.chat(messages,{signal:ctrl.signal});await new Promise(r=>setImmediate(r));ctrl.abort();decide(true);assert.equal((await stopped).ok,false);assert.equal(calls.length,5);
});
