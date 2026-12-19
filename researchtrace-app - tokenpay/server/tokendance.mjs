import { randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto';

const platform = 'https://tokendance.space';
const app = `${platform}/apps/01MA653XB0YENBSK18VSJPH1PY`;
const token = () => randomBytes(32).toString('base64url');
const recoveries = {
  top_up_balance: '余额不足，请充值后手动重试。',
  reauthorize_api_key: '授权已失效或总额度已用完，请重新授权。',
  api_key_quota: '周期额度已用完，请等待重置或重新授权。',
};

// The deployment origin, not an arbitrary forwarded Host, owns the callback.
function publicOrigin(req) {
  const origin = process.env.TOKENDANCE_ORIGIN || `http://${req.headers.host}`;
  const url = new URL(origin);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.origin !== origin || (!loopback && (!process.env.TOKENDANCE_ORIGIN || url.protocol !== 'https:'))) return null;
  return origin;
}

export function tokenDanceGateway({ json, readChat, transport = fetch }) {
  const secret = randomBytes(32);
  const records = new Map();
  const model = process.env.TOKENDANCE_MODEL?.trim() || 'deepseek-flash-latest';
  const expire = () => {
    for (const [id, record] of records) if (record.until <= Date.now()) records.delete(id);
  };
  const sweep = setInterval(expire, 60000);
  sweep.unref();
  function seal(key) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', secret, iv);
    const bytes = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
    return { iv, bytes, tag: cipher.getAuthTag() };
  }
  function open({ iv, bytes, tag }) {
    const cipher = createDecipheriv('aes-256-gcm', secret, iv);
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(bytes), cipher.final()]).toString();
  }
  async function route(req, res, path) {
    res.setHeader('cache-control', 'no-store');
    const fail = (status, error, recovery) => json(res, status, { ok: false, mode: 'local', error, recovery });
    const origin = publicOrigin(req);
    if (!origin || (req.headers.origin && req.headers.origin !== origin)) return fail(403, '请检查站点来源。');
    const secure = origin.startsWith('https:');
    const name = secure ? '__Host-rt_td' : 'rt_td';
    const cookie = (id, age) => res.setHeader('set-cookie', `${name}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`);
    const id = req.headers.cookie?.split(/;\s*/).find(s => s.startsWith(name + '='))?.slice(name.length + 1);
    const record = records.get(id);
    const session = record?.until > Date.now() ? record : null;
    const url = new URL(req.url, origin);
    if (path === '/api/td/callback' && req.method === 'GET') {
      const finish = status => {
        res.writeHead(303, { location: `/?td=${status}` });
        res.end();
      };
      if (!session?.state || session.state !== url.searchParams.get('state')) return finish('expired');
      const { verifier } = session;
      delete session.state;
      delete session.verifier;
      const code = url.searchParams.get('code');
      if (url.searchParams.has('error') || !code) return finish('denied');
      try {
        const response = await transport(`${platform}/portal/api/v1/auth/keys`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
        });
        if (!response.ok || records.get(id) !== session) return finish('expired');
        const { key } = await response.json();
        if (typeof key !== 'string' || !/^[!-~]{1,4096}$/.test(key) || records.get(id) !== session) return finish('expired');
        const next = token();
        records.delete(id);
        records.set(next, { key: seal(key), until: Date.now() + 8 * 3600000 });
        cookie(next, 28800);
        return finish('connected');
      } catch { return finish('expired'); }
    }
    if (path === '/api/llm/health' && req.method === 'GET') {
      const ready = !!session?.key && !session.invalid;
      return json(res, 200, { provider: 'tokendance', model, ready, ok: ready, mode: ready ? 'llm' : 'local',
        connected: !!session?.key, error: ready ? null : session?.invalid ? recoveries.reauthorize_api_key : '请在设置中连接 TokenDance。' });
    }
    if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-researchtrace'] !== 'td') return fail(403, '仅允许本站操作。');
    if (path === '/api/td/disconnect') {
      records.delete(id);
      cookie('', 0);
      return json(res, 200, { ok: true });
    }
    if (path === '/api/td/connect') {
      if (records.size >= 4096) return fail(429, '授权会话过多，请稍后再试。');
      const verifier = token(), state = token(), pending = token();
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      records.delete(id);
      records.set(pending, { state, verifier, until: Date.now() + 600000 });
      cookie(pending, 600);
      const params = new URLSearchParams({ callback_url: `${origin}/api/td/callback?state=${state}`,
        code_challenge: challenge, code_challenge_method: 'S256', app_url: app, key_name: 'ResearchTrace' });
      return json(res, 200, { url: `${platform}/auth?${params}` });
    }
    if (path !== '/api/llm/chat') return fail(404, '未知接口。');
    if (!session?.key || session.invalid) return fail(401, recoveries.reauthorize_api_key, 'reauthorize_api_key');
    const input = await readChat(req);
    const ctrl = new AbortController();
    res.once('close', () => ctrl.abort());
    try {
      const key = open(session.key);
      const response = await transport(`${platform}/gateway/v1/chat/completions`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(240000)]),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-App-URL': app },
        body: JSON.stringify({ model, ...input }),
      });
      if (!response.ok) {
        const action = response.headers.get('TokenDance-Recovery-Action');
        await response.body?.cancel();
        if (action === 'reauthorize_api_key') session.invalid = true;
        if (Object.hasOwn(recoveries, action)) return fail(response.status, recoveries[action], action);
        return fail(502, `TokenDance 返回 HTTP ${response.status}，请检查授权和模型配置。`);
      }
      const data = await response.json();
      const raw = data.choices?.[0]?.message?.content;
      const content = Array.isArray(raw) ? raw.map(p => p?.text ?? '').join('') : raw;
      if (data.error || typeof content !== 'string' || !content.trim() || content.includes(key)) return fail(502, '模型响应无效。');
      const usedTokens = data.usage?.total_tokens;
      return json(res, 200, { ok: true, mode: 'llm', content, usedTokens: Number.isSafeInteger(usedTokens) ? usedTokens : undefined });
    } catch { if (!res.destroyed) return fail(502, '模型请求中断，请核对调用记录后再试。'); }
  }
  route.dispose = () => { clearInterval(sweep); records.clear(); };
  return route;
}
