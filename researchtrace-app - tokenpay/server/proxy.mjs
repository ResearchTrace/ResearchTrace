import { tokenDanceGateway } from './tokendance.mjs';
import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { createReadStream } from 'node:fs';
import { isIP } from 'node:net';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MAX_BODY = 2 * 1024 * 1024;
const MAX_SESSION_LLM_KEY_LENGTH = 4096;
const SESSION_LLM_KEY_HEADER = 'x-researchtrace-llm-key';
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const MAX_PDF_BYTES = 60 * 1024 * 1024;
const PDF_TIMEOUT = 25_000;
const MAX_PDF_REDIRECTS = 3;
const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.txt', 'text/plain; charset=utf-8'],
  ['.svg', 'image/svg+xml'], ['.ico', 'image/x-icon'], ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'], ['.gif', 'image/gif'],
  ['.woff', 'font/woff'], ['.woff2', 'font/woff2'], ['.wasm', 'application/wasm'],
]);

// A fully supplied process environment needs no file access (including in tests).
if (['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL', 'LLM_TIMEOUT', 'PORT'].some(key => process.env[key] === undefined)) {
  try { process.loadEnvFile?.(resolve(ROOT, '.env')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function configuredDevOrigins() {
  const defaults = ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://[::1]:5173',
    'http://127.0.0.1:5184'];
  const configured = (process.env.PROXY_DEV_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  return new Set([...defaults, ...configured]);
}

function isAllowedOrigin(origin, localPort) {
  const local = ['127.0.0.1', 'localhost', '[::1]'].some(host => origin === `http://${host}:${localPort}`);
  return local || configuredDevOrigins().has(origin);
}

function config() {
  const key = process.env.LLM_API_KEY?.trim() || '';
  const model = process.env.LLM_MODEL?.trim();
  const seconds = Number(process.env.LLM_TIMEOUT);
  const timeout = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 2_147_483_647) : 240_000;
  let chat;
  try { chat = new URL(process.env.LLM_BASE_URL); } catch { return null; }
  if (!model || !['http:', 'https:'].includes(chat.protocol) || chat.username || chat.password) return null;
  const prefix = chat.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  chat.pathname = `${prefix}/chat/completions`;
  const models = new URL(chat);
  models.pathname = `${prefix}/models`;
  return { key, model, timeout, chat, models };
}

function requestCredential(req, settings, requireSessionKey) {
  const raw = req.headers[SESSION_LLM_KEY_HEADER];
  if (raw === undefined) {
    if (requireSessionKey) throw new PublicError(400, '模型凭据请求头无效。');
    return { key: settings?.key || '', source: settings?.key ? 'server' : undefined };
  }
  if (Array.isArray(raw) || typeof raw !== 'string' || CONTROL_CHARACTERS.test(raw)) {
    throw new PublicError(400, '模型凭据请求头无效。');
  }
  const key = raw.trim();
  if (!key || key.length > MAX_SESSION_LLM_KEY_LENGTH || CONTROL_CHARACTERS.test(key)) {
    throw new PublicError(400, '模型凭据请求头无效。');
  }
  return { key, source: 'session' };
}

function settingsForRequest(settings, credential) {
  if (!settings || !credential.key) return null;
  return { ...settings, key: credential.key };
}

// Only these locally authored errors may be sent to the browser.
class PublicError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function isBlockedAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const octets = address.split('.').map(Number);
    const [a, b] = octets;
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 0 || b === 2 || b === 88 || b === 168))
      || (a === 198 && (b === 18 || b === 19 || b === 51))
      || (a === 203 && b === 0 && octets[2] === 113);
  }
  if (version === 6) {
    const normalized = address.toLowerCase().split('%')[0];
    if (normalized.startsWith('::ffff:')) {
      const tail = normalized.slice(7);
      if (tail.includes('.')) return isBlockedAddress(tail);
      const groups = tail.split(':').filter(Boolean);
      const packed = groups.length === 1 ? [Number.parseInt(groups[0], 16)] : groups.slice(-2).map(part => Number.parseInt(part, 16));
      if (packed.length === 2 && packed.every(Number.isFinite)) {
        return isBlockedAddress(`${packed[0] >> 8}.${packed[0] & 255}.${packed[1] >> 8}.${packed[1] & 255}`);
      }
      return true;
    }
    if (normalized === '::' || normalized === '::1') return true;
    const firstGroup = Number.parseInt(normalized.split(':')[0] || '0', 16);
    return firstGroup < 0x2000 || firstGroup >= 0x4000 || normalized.startsWith('2001:db8:');
  }
  return true;
}

async function resolvePublicAddress(hostname, dnsLookup = lookup) {
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new PublicError(403, 'PDF 来源地址不允许访问本地网络。');
  }
  const literalVersion = isIP(hostname);
  const addresses = literalVersion ? [{ address: hostname, family: literalVersion }] : await dnsLookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => isBlockedAddress(item.address))) {
    throw new PublicError(403, 'PDF 来源地址不允许访问本地网络。');
  }
  return addresses[0];
}

function parsePdfUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new PublicError(400, 'PDF 来源链接无效。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !['', '80', '443'].includes(url.port)) {
    throw new PublicError(400, 'PDF 来源链接无效或端口不受支持。');
  }
  if (url.port && (url.protocol === 'http:' && url.port !== '80' || url.protocol === 'https:' && url.port !== '443')) {
    throw new PublicError(400, 'PDF 来源端口不受支持。');
  }
  return url;
}

function readPdfRequest(req) {
  const url = new URL(req.url, 'http://localhost');
  const values = url.searchParams.getAll('url');
  if (values.length !== 1 || !values[0] || values[0].length > 4096) throw new PublicError(400, 'PDF 来源链接无效。');
  return parsePdfUrl(values[0]);
}

export function requestPublicPdf(url, resolved, signal) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      method: 'GET',
      path: `${url.pathname}${url.search}`,
      headers: { accept: 'application/pdf,application/octet-stream;q=0.7' },
      servername: isIP(url.hostname) ? undefined : url.hostname,
      // Node 22 may request a list. Only use the address already checked above.
      lookup: (_hostname, options, callback) => options.all
        ? callback(null, [{ address: resolved.address, family: resolved.family }])
        : callback(null, resolved.address, resolved.family),
      signal,
    }, resolve);
    request.once('error', reject);
    request.end();
  });
}

async function fetchPublicPdf(initialUrl, signal, dnsLookup, pdfRequest) {
  let url = initialUrl;
  for (let redirects = 0; redirects <= MAX_PDF_REDIRECTS; redirects += 1) {
    const resolved = await resolvePublicAddress(url.hostname, dnsLookup);
    const response = await pdfRequest(url, resolved, signal);
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      const location = response.headers.location;
      response.resume();
      if (!location || redirects === MAX_PDF_REDIRECTS) throw new PublicError(502, 'PDF 来源重定向次数过多。');
      url = parsePdfUrl(new URL(location, url).href);
      continue;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      response.resume();
      throw new PublicError(502, `PDF 来源返回 HTTP ${response.statusCode}。`);
    }
    const contentType = response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    const contentLength = Number(response.headers['content-length']);
    if (contentType !== 'application/pdf') {
      response.destroy();
      throw new PublicError(415, '来源响应不是 application/pdf。');
    }
    if (Number.isFinite(contentLength) && contentLength > MAX_PDF_BYTES) {
      response.destroy();
      throw new PublicError(413, 'PDF 超过 60 MiB。');
    }
    return response;
  }
  throw new PublicError(502, 'PDF 来源重定向次数过多。');
}

async function handlePdf(req, res, dnsLookup, pdfRequest, timeoutMs = PDF_TIMEOUT) {
  if (req.method !== 'GET') throw new PublicError(405, 'Method not allowed.');
  const controller = new AbortController();
  let timedOut = false;
  const onClose = () => { if (!res.writableEnded) controller.abort(); };
  res.once('close', onClose);
  req.once('aborted', onClose);
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    const target = readPdfRequest(req);
    const response = await fetchPublicPdf(target, controller.signal, dnsLookup, pdfRequest);
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.byteLength;
      if (size > MAX_PDF_BYTES) {
        controller.abort();
        throw new PublicError(413, 'PDF 超过 60 MiB。');
      }
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks, size);
    const header = data.subarray(0, Math.min(data.length, 1024)).indexOf(Buffer.from('%PDF-'));
    if (header < 0) throw new PublicError(415, '来源没有返回可识别的 PDF 文件。');
    if (!res.destroyed) {
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-disposition': 'inline',
        'content-length': data.byteLength,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(data);
    }
  } catch (error) {
    if (res.destroyed) return;
    if (timedOut) throw new PublicError(504, '读取 PDF 来源超时。');
    if (error instanceof PublicError) throw error;
    throw new PublicError(502, 'PDF 来源请求失败。');
  } finally {
    clearTimeout(timer);
    res.off('close', onClose);
    req.off('aborted', onClose);
  }
}

async function readChat(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) {
      req.resume();
      throw new PublicError(413, '请求内容超过 2 MiB。');
    }
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new PublicError(400, '聊天请求必须是有效 JSON。'); }
  const messages = body?.messages;
  if (!Array.isArray(messages) || !messages.length || messages.length > 80 || messages.some(message =>
    !['system', 'user', 'assistant'].includes(message?.role) || typeof message.content !== 'string')) {
    throw new PublicError(400, '消息格式无效。');
  }
  return {
    messages: messages.map(({ role, content }) => ({ role, content })),
    temperature: Number.isFinite(body.temperature) ? Math.max(0, Math.min(2, body.temperature)) : 0.1,
  };
}

async function upstream(settings, signal, input) {
  const response = await fetch(input ? settings.chat : settings.models, {
    method: input ? 'POST' : 'GET', redirect: 'error', signal,
    headers: { authorization: `Bearer ${settings.key}`, accept: 'application/json', 'content-type': 'application/json' },
    body: input && JSON.stringify({ model: settings.model, ...input }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    const auth = response.status === 401 || response.status === 403;
    throw new PublicError(502, auth ? '模型服务鉴权失败。' : response.status === 429 ? '模型服务暂时限流，请稍后重试。' : `模型服务返回 HTTP ${response.status}。`);
  }
  return response.json();
}

async function queryModel(settings, signal, input) {
  if (!input) {
    // A missing /models route (or a generic HTML 200) proves nothing about chat.
    const probe = AbortSignal.any([signal, AbortSignal.timeout(3500)]);
    const list = await upstream(settings, probe).catch(() => null);
    signal.throwIfAborted();
    if (!list?.error && Array.isArray(list?.data) && list.data.some(entry => entry?.id === settings.model)) return;
    input = { messages: [{ role: 'user', content: 'Reply only with OK.' }] };
  }
  const data = await upstream(settings, signal, input);
  const content = Array.isArray(data?.choices) ? data.choices[0]?.message?.content : null;
  const text = Array.isArray(content)
    ? content.map(part => typeof part?.text === 'string' ? part.text : '').join('')
    : content;
  if (data?.error || typeof text !== 'string' || !text.trim() || text.includes(settings.key) || text.includes(settings.chat.origin)) {
    throw new PublicError(502, '模型没有返回可用内容。');
  }
  const usedTokens = data?.usage?.total_tokens;
  return Number.isSafeInteger(usedTokens) && usedTokens >= 0 ? { content: text, usedTokens } : { content: text };
}

async function handleModel(req, res, settings, health, requireSessionKey = false) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  let timer;
  let credential = requireSessionKey ? { key: '', source: 'session' } : undefined;
  try {
    credential = requestCredential(req, settings, requireSessionKey);
    const requestSettings = settingsForRequest(settings, credential);
    if (!requestSettings) throw new PublicError(503, '尚未配置可用的模型服务。');
    const input = health ? null : await readChat(req);
    if (res.destroyed) return;
    // One deadline covers both the fetch and reading the entire response body.
    timer = setTimeout(cancel, requestSettings.timeout);
    const result = await queryModel(requestSettings, controller.signal, input);
    if (res.destroyed) return;
    const model = requestSettings.model.includes(requestSettings.key) ? null : requestSettings.model;
    json(res, 200, {
      ok: true, mode: 'llm', ...(health && credential?.source ? { credentialSource: credential.source } : {}),
      ...(health ? { ready: true, model, error: null } : result),
    });
  } catch (error) {
    if (res.destroyed) return;
    if (controller.signal.aborted) error = new PublicError(504, '模型请求超时。');
    if (!(error instanceof PublicError)) error = new PublicError(502, '无法连接模型服务或响应格式无效。');
    json(res, error.status === 400 ? 400 : health ? 200 : error.status, {
      ok: false, mode: 'local', error: error.message,
      ...(health && { ready: false, model: null }),
      ...(credential?.source === 'session' ? { credentialSource: 'session' } : health && credential?.source ? { credentialSource: credential.source } : {}),
    });
  } finally {
    clearTimeout(timer);
    res.off('close', cancel);
  }
}

function sanitizeOpenAlexValue(value, serverKey) {
  if (typeof value === 'string') {
    let safe = value;
    for (const secret of [serverKey, serverKey ? encodeURIComponent(serverKey) : '']) {
      if (secret) safe = safe.split(secret).join('[redacted]');
    }
    return safe.replace(/([?&](?:api[_-]?key|access[_-]?token|authorization)=)[^&#\s]*/gi, '$1[redacted]');
  }
  if (Array.isArray(value)) return value.map(item => sanitizeOpenAlexValue(item, serverKey));
  if (value && typeof value === 'object') {
    const clean = {};
    for (const [name, item] of Object.entries(value)) {
      if (/^(?:api[_-]?key|access[_-]?token|authorization|client[_-]?secret)$/i.test(name)) continue;
      clean[name] = sanitizeOpenAlexValue(item, serverKey);
    }
    return clean;
  }
  return value;
}

async function handleOpenAlex(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new PublicError(405, 'Method not allowed.');
  const rest = pathname.slice('/api/openalex/'.length);
  if (!/^[A-Za-z0-9/_-]+$/.test(rest)) throw new PublicError(400, 'Invalid path.');
  const target = new URL(`https://api.openalex.org/${rest}`);
  const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
  new URLSearchParams(query).forEach((value, name) => {
    if (name !== 'api_key') target.searchParams.set(name, value);
  });
  const key = process.env.OPENALEX_API_KEY?.trim();
  if (key) target.searchParams.set('api_key', key);
  else target.searchParams.set('mailto', process.env.OPENALEX_EMAIL || 'research@example.com');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const upstreamResponse = await fetch(target, { redirect: 'error', signal: controller.signal, headers: { accept: 'application/json' } });
    const body = await upstreamResponse.text();
    let safeBody;
    try {
      safeBody = JSON.stringify(sanitizeOpenAlexValue(JSON.parse(body), key));
    } catch {
      safeBody = JSON.stringify({ error: 'OpenAlex 返回了非 JSON 响应。' });
    }
    res.writeHead(upstreamResponse.status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(upstreamResponse.headers.get('retry-after') ? { 'retry-after': upstreamResponse.headers.get('retry-after') } : {}),
    });
    res.end(safeBody);
  } catch {
    throw new PublicError(controller.signal.aborted ? 504 : 502, controller.signal.aborted ? 'OpenAlex 请求超时。' : 'OpenAlex 请求失败。');
  } finally {
    clearTimeout(timer);
  }
}

async function serveStatic(req, res, dist, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new PublicError(405, 'Method not allowed.');
  let path;
  try { path = decodeURIComponent(pathname); } catch { throw new PublicError(400, 'Invalid path.'); }
  if (!path.startsWith('/') || /[\0\\:]/.test(path) || path.split('/').some(part => part.startsWith('.'))) {
    throw new PublicError(403, 'Forbidden.');
  }
  const missing = new PublicError(503, 'Production assets are missing. Run npm run build first.');
  const root = await realpath(dist).catch(() => { throw missing; });
  const paths = [path.endsWith('/') ? `${path}index.html` : path];
  if (path !== '/' && !extname(path) && !path.startsWith('/assets/')) {
    if (!path.endsWith('/')) paths.push(`${path}/index.html`);
    paths.push('/index.html');
  }
  for (const candidate of paths) {
    let file, info;
    try {
      file = await realpath(resolve(root, `.${candidate}`));
      if (!file.startsWith(root + sep)) throw new PublicError(403, 'Forbidden.');
      info = await stat(file);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue;
      throw error;
    }
    if (!info.isFile()) continue;
    const immutable = /^\/assets\/.+-[\w-]{8,}\.[\w]+$/.test(candidate);
    res.writeHead(200, {
      'content-type': MIME.get(extname(file).toLowerCase()) ?? 'application/octet-stream',
      'content-length': info.size,
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    return pipeline(createReadStream(file), res);
  }
  if (paths.includes('/index.html')) throw missing;
  throw new PublicError(404, 'Not found.');
}

export function createProxyServer({ legacy = false, transport, dist = resolve(ROOT, 'dist'), pdfLookup = lookup, pdfRequest = requestPublicPdf, pdfTimeout = PDF_TIMEOUT } = {}) {
  const settings = legacy ? config() : null;
  const td = tokenDanceGateway({ json, readChat, transport });
  const server = http.createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('vary', 'Origin');
    const pathname = req.url.split('?', 1)[0];
    const session = pathname === '/api/llm/session/health' || pathname === '/api/llm/session/chat';
    try {
      if (!legacy && (pathname.startsWith('/api/td/') || pathname.startsWith('/api/llm/'))) return await td(req, res, pathname);
      const origin = req.headers.origin;
      if (origin) {
        if (!isAllowedOrigin(origin, req.socket.localPort)) throw new PublicError(403, 'Cross-origin requests are not allowed.');
        res.setHeader('access-control-allow-origin', origin);
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-methods': 'GET, POST, HEAD, OPTIONS',
          'access-control-allow-headers': `Content-Type, ${SESSION_LLM_KEY_HEADER}`, 'cache-control': 'no-store',
        });
        return res.end();
      }
      if (pathname === '/api/pdf') return await handlePdf(req, res, pdfLookup, pdfRequest, pdfTimeout);
      if (pathname.startsWith('/api/openalex/')) return await handleOpenAlex(req, res, pathname);
      const health = pathname === '/api/llm/health' || pathname === '/api/llm/session/health';
      if (health || pathname === '/api/llm/chat' || pathname === '/api/llm/session/chat') {
        if (req.method !== (health ? 'GET' : 'POST')) throw new PublicError(405, 'Method not allowed.');
        return await handleModel(req, res, settings, health, session);
      }
      if (pathname === '/api' || pathname.startsWith('/api/')) throw new PublicError(404, 'Not found.');
      await serveStatic(req, res, dist, pathname);
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      if (!(error instanceof PublicError)) error = new PublicError(500, 'Unable to serve this request.');
      json(res, error.status, { ok: false, mode: 'local', error: error.message, ...(session ? { credentialSource: 'session' } : {}) });
    }
  });
  server.once('close', td.dispose);
  return server;
}

function start() {
  const value = Number(process.env.PORT);
  const port = Number.isInteger(value) && value > 0 && value <= 65535 ? value : 8787;
  const host = '127.0.0.1';
  const server = createProxyServer();
  server.on('error', error => {
    process.stderr.write(`Proxy failed: ${error.code ?? 'ERROR'}. Is port ${port} already in use?\n`);
    process.exitCode = 1;
  });
  server.listen(port, host, () => process.stdout.write(`ResearchTrace local proxy and static host: http://${host}:${port}\n`));
  const stop = () => { server.close(); server.closeAllConnections(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start();
