// Fortress v12.1 Phone Bridge (Cloudflare Worker — 100% Free Tier, Read-Only: ZERO order routes)
// Required Secrets: ANGEL_API_KEY, ANGEL_CLIENT, ANGEL_MPIN, ANGEL_TOTP_SECRET, APP_PASS (20+ random chars)
// Optional Secrets (for LLM Watchlist): HF_TOKEN (free Hugging Face) OR OPENAI_API_KEY
// Optional Variables (Text): LLM_PROVIDER ("hf" default | "openai"), HF_MODEL, HF_ENDPOINT
// Required Variable (Text): ALLOW_ORIGIN (e.g. https://username.github.io or https://fortress.pages.dev, lowercase, no trailing slash)
// Required KV Binding: SESSION (Workers KV namespace)

const BASE = 'https://apiconnect.angelone.in';
const MASTER = 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';

async function totp(secret, now = Date.now()) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(secret || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  const bits = [...clean].map(c => abc.indexOf(c).toString(2).padStart(5, '0')).join('');
  const byteArr = bits.match(/.{8}/g);
  if (!byteArr || !byteArr.length) throw new Error('Invalid TOTP secret');
  const key = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(byteArr.map(b => parseInt(b, 2))),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  const ctr = new DataView(new ArrayBuffer(8));
  ctr.setBigUint64(0, BigInt(Math.floor(now / 30000)));
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, ctr.buffer));
  const o = h[19] & 15;
  return String((new DataView(h.buffer).getUint32(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

async function callBroker(env, route, jwt, body) {
  const res = await fetch(BASE + route, {
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8500),
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': '127.0.0.1',
      'X-ClientPublicIP': '127.0.0.1',
      'X-MACAddress': '00:00:00:00:00:00',
      'X-PrivateKey': env.ANGEL_API_KEY,
      ...(jwt ? { Authorization: 'Bearer ' + jwt } : {})
    }
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Broker HTTP ' + res.status);
  }
}

async function login(env) {
  // 10-minute cooldown after a failed login to protect broker account from lockout
  const held = await env.SESSION.get('loginFail');
  if (held) throw new Error('Login paused 10 min after: ' + held);
  const r = await callBroker(env, '/rest/auth/angelbroking/user/v1/loginByPassword', '', {
    clientcode: env.ANGEL_CLIENT,
    password: env.ANGEL_MPIN,
    totp: await totp(env.ANGEL_TOTP_SECRET)
  });
  if (!r.data?.jwtToken) {
    await env.SESSION.put('loginFail', String(r.message || 'Unknown error'), { expirationTtl: 600 });
    throw new Error('Login failed: ' + (r.message || 'Check Angel credentials'));
  }
  await env.SESSION.put('jwt', r.data.jwtToken, { expirationTtl: 21600 });
  return r.data.jwtToken;
}

async function api(env, route, body) {
  let jwt = (await env.SESSION.get('jwt')) || (await login(env));
  let r = await callBroker(env, route, jwt, body);
  if (/AG800[12]|AB1010|AB8050|Invalid Token/i.test(`${r.errorcode || ''} ${r.errorCode || ''} ${r.message || ''}`)) {
    jwt = await login(env);
    r = await callBroker(env, route, jwt, body);
  }
  if (r.status !== true && r.success !== true) {
    throw new Error(r.message || 'Broker error');
  }
  return r.data;
}

const ist = ms => new Date(ms + 19800000).toISOString().slice(0, 16).replace('T', ' ');

export default {
  async fetch(req, env) {
    const origin = env.ALLOW_ORIGIN || '*';
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Content-Type, X-App-Pass',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Cache-Control': 'no-store'
    };
    const json = (o, status = 200) =>
      new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (!env.APP_PASS || req.headers.get('X-App-Pass') !== env.APP_PASS) {
      return json({ ok: false, error: 'Locked' }, 401);
    }

    const url = new URL(req.url);
    const q = url.searchParams;

    try {
      // 1. Daily Scrip Master stream (cached client-side in IndexedDB)
      if (url.pathname === '/api/master') {
        const upstream = await fetch(MASTER, { signal: AbortSignal.timeout(20000) });
        if (!upstream.ok) throw new Error('Master HTTP ' + upstream.status);
        return new Response(upstream.body, { headers: { ...cors, 'Content-Type': 'application/json' } });
      }

      // 2. Key-free Google News India RSS catalyst feed
      if (url.pathname === '/api/news') {
        const sym = (q.get('q') || 'NSE Nifty').slice(0, 40);
        const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(sym + ' stock NSE India')}&hl=en-IN&gl=IN&ceid=IN:en`;
        const rss = await fetch(rssUrl, { signal: AbortSignal.timeout(7000) });
        const xml = await rss.text();
        const items = [...xml.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<pubDate>([\s\S]*?)<\/pubDate>[\s\S]*?<\/item>/g)]
          .slice(0, 5)
          .map(m => ({
            t: m[2].trim(),
            title: m[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim()
          }));
        return json({ ok: true, data: items });
      }

      // 3. Optional Free/Paid LLM Synthesis (Default: Hugging Face free serverless; OpenAI GPT-6.3 Astra optional)
      if (url.pathname === '/api/llm') {
        const body = await req.json();
        const provider = (env.LLM_PROVIDER || 'hf').toLowerCase();
        if (provider === 'openai') {
          if (!env.OPENAI_API_KEY) return json({ ok: false, error: 'OPENAI_API_KEY not configured (using scanner rank only)' }, 200);
          const r = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            signal: AbortSignal.timeout(20000),
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.OPENAI_API_KEY },
            body: JSON.stringify({
              model: env.OPENAI_MODEL || 'gpt-6.3-astra',
              messages: body.messages,
              response_format: { type: 'json_object' },
              temperature: 0.2
            })
          });
          const j = await r.json();
          const content = j?.choices?.[0]?.message?.content;
          if (!content) return json({ ok: false, error: j?.error?.message || 'OpenAI empty response' }, 200);
          return json({ ok: true, provider: 'openai', data: content });
        } else {
          if (!env.HF_TOKEN) return json({ ok: false, error: 'HF_TOKEN not configured — standalone scanner mode active' }, 200);
          const model = env.HF_MODEL || 'Qwen/Qwen2.5-72B-Instruct';
          const endpoint = env.HF_ENDPOINT
            ? env.HF_ENDPOINT.replace(/\/+$/, '') + '/v1/chat/completions'
            : 'https://router.huggingface.co/v1/chat/completions';
          const r = await fetch(endpoint, {
            method: 'POST',
            signal: AbortSignal.timeout(25000),
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.HF_TOKEN },
            body: JSON.stringify({
              model,
              messages: body.messages,
              temperature: 0.2,
              max_tokens: 900
            })
          });
          const j = await r.json();
          const content = j?.choices?.[0]?.message?.content || j?.generated_text || '';
          if (!content) return json({ ok: false, error: j?.error || 'HF rate-limited or cold-starting' }, 200);
          return json({ ok: true, provider: 'hf', model, data: content });
        }
      }

      // 4. Read-only Angel One SmartAPI Market & Portfolio Routes
      let data;
      if (url.pathname === '/api/quote') {
        const reqBody = await req.json();
        data = await api(env, '/rest/secure/angelbroking/market/v1/quote/', {
          mode: 'FULL',
          exchangeTokens: reqBody.exchangeTokens
        });
      } else if (url.pathname === '/api/candles') {
        const days = Math.min(30, Math.max(1, Number(q.get('days')) || 5));
        data = await api(env, '/rest/secure/angelbroking/historical/v1/getCandleData', {
          exchange: q.get('exchange') || 'NSE',
          symboltoken: q.get('token'),
          interval: q.get('interval') || 'FIVE_MINUTE',
          fromdate: ist(Date.now() - days * 864e5),
          todate: ist(Date.now())
        });
      } else if (url.pathname === '/api/positions') {
        data = await api(env, '/rest/secure/angelbroking/order/v1/getPosition');
      } else if (url.pathname === '/api/holdings') {
        data = await api(env, '/rest/secure/angelbroking/portfolio/v1/getHolding');
      } else {
        return json({ ok: false, error: 'Route not found' }, 404);
      }

      return json({ ok: true, data });
    } catch (e) {
      return json({ ok: false, error: e.message || 'Worker error' }, 502);
    }
  }
};

export { totp };
