// Fortress v13.0 Cloudflare Worker Bridge — 100% Free Tier, Strictly Read-Only (ZERO order routes)
//
// Required Secrets: ANGEL_API_KEY, ANGEL_CLIENT, ANGEL_MPIN, ANGEL_TOTP_SECRET, APP_PASS (20+ chars)
// Optional Secrets: HF_TOKEN (free Hugging Face) | OPENAI_API_KEY | TELEGRAM_BOT_TOKEN | TELEGRAM_CHAT_ID
// Required Variable (Text): ALLOW_ORIGIN (e.g. https://kirubhahar.github.io)
// Required KV Binding: SESSION (Workers KV namespace: fortress-session)
// Optional Cron Trigger (wrangler.toml): */1 3-10 * * 1-5  (24/7 screen-off SL/T1/Trigger alerts during 09:15–15:30 IST)

const BASE = 'https://apiconnect.angelone.in';
const MASTER = 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';
const NSE_HOLIDAYS = new Set([
  '2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31', '2026-04-03', '2026-04-14',
  '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14', '2026-10-02', '2026-10-20',
  '2026-11-10', '2026-11-24', '2026-12-25',
  '2027-01-26', '2027-03-22', '2027-03-26', '2027-04-14', '2027-04-15', '2027-04-21',
  '2027-05-01', '2027-08-15', '2027-10-02', '2027-10-29', '2027-11-15', '2027-12-25'
]);

const istNow = (ms = Date.now()) => {
  const d = new Date(ms + 19800000);
  return {
    isoDate: d.toISOString().slice(0, 10),
    dow: d.getUTCDay(),
    mins: d.getUTCHours() * 60 + d.getUTCMinutes(),
    stamp: d.toISOString().slice(0, 16).replace('T', ' ')
  };
};

const isMarketOpen = (ms = Date.now()) => {
  const p = istNow(ms);
  return p.dow !== 0 && p.dow !== 6 && !NSE_HOLIDAYS.has(p.isoDate) && p.mins >= 555 && p.mins <= 930;
};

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
    signal: AbortSignal.timeout(9000),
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
  if (res.status === 429) {
    const err = new Error('AB1004 Rate Limited (HTTP 429)');
    err.status = 429;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Broker HTTP ' + res.status);
  }
}

async function login(env) {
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
  if (/AB1004|rate.?limit/i.test(`${r.errorcode || ''} ${r.errorCode || ''} ${r.message || ''}`)) {
    const err = new Error(r.message || 'AB1004 Rate limit exceeded');
    err.status = 429;
    throw err;
  }
  if (r.status !== true && r.success !== true) {
    throw new Error(r.message || 'Broker error');
  }
  return r.data;
}

async function sendTelegram(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(6000)
    });
    return r.ok;
  } catch {
    return false;
  }
}

function compactMasterRows(all) {
  if (!Array.isArray(all)) return [];
  const fnoSyms = new Set();
  const kept = [];
  for (const r of all) {
    const exch = String(r.exch_seg || '').toUpperCase();
    const itype = String(r.instrumenttype || '').toUpperCase();
    const sym = String(r.symbol || '').toUpperCase();
    const name = String(r.name || '').toUpperCase();
    if (exch === 'NFO' && (itype === 'OPTSTK' || itype === 'FUTSTK' || (itype === 'FUTIDX' && name === 'NIFTY'))) {
      fnoSyms.add(name);
      kept.push({ token: r.token, symbol: r.symbol, name: r.name, expiry: r.expiry, strike: r.strike, lotsize: r.lotsize, instrumenttype: r.instrumenttype, exch_seg: r.exch_seg });
    }
  }
  for (const r of all) {
    const exch = String(r.exch_seg || '').toUpperCase();
    const sym = String(r.symbol || '').toUpperCase();
    const name = String(r.name || '').toUpperCase();
    if (exch === 'NSE' && (name === 'INDIA VIX' || sym === 'INDIA VIX' || sym === 'NIFTY 50' || name === 'NIFTY' || name === 'BANKNIFTY')) {
      kept.push({ token: r.token, symbol: r.symbol, name: r.name, exch_seg: r.exch_seg });
    } else if (exch === 'NSE' && sym.endsWith('-EQ') && fnoSyms.has(sym.slice(0, -3))) {
      kept.push({ token: r.token, symbol: r.symbol, name: r.name, exch_seg: r.exch_seg });
    }
  }
  return kept;
}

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
      // 0. Health check (never leaks secret values!)
      if (url.pathname === '/api/health') {
        const p = istNow();
        return json({
          ok: true,
          version: '13.0.0',
          ist: p.stamp,
          marketOpen: isMarketOpen(),
          kvBound: Boolean(env.SESSION),
          angelConfigured: Boolean(env.ANGEL_API_KEY && env.ANGEL_CLIENT && env.ANGEL_MPIN && env.ANGEL_TOTP_SECRET),
          telegramConfigured: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
          llmConfigured: Boolean(env.HF_TOKEN || env.OPENAI_API_KEY)
        });
      }

      // 1. Daily Scrip Master (compact server-side filter cuts ~40 MB -> ~1.5 MB!)
      if (url.pathname === '/api/master') {
        const upstream = await fetch(MASTER, { signal: AbortSignal.timeout(25000) });
        if (!upstream.ok) throw new Error('Master HTTP ' + upstream.status);
        if (q.get('mode') === 'compact') {
          const all = await upstream.json();
          return new Response(JSON.stringify(compactMasterRows(all)), {
            headers: { ...cors, 'Content-Type': 'application/json' }
          });
        }
        return new Response(upstream.body, { headers: { ...cors, 'Content-Type': 'application/json' } });
      }

      // 2. Sync Top-3 watchlist for 24/7 Cron alerts
      if (url.pathname === '/api/watchlist') {
        if (req.method === 'GET') {
          const raw = await env.SESSION.get('alerts_watchlist');
          return json({ ok: true, data: raw ? JSON.parse(raw) : [] });
        }
        const body = await req.json();
        const items = Array.isArray(body?.items) ? body.items.slice(0, 10) : [];
        await env.SESSION.put('alerts_watchlist', JSON.stringify(items), { expirationTtl: 604800 });
        return json({ ok: true, data: { saved: items.length } });
      }

      // 3. Google News India RSS feed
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

      // 4. Optional LLM Synthesis (Hugging Face free default | OpenAI optional)
      if (url.pathname === '/api/llm') {
        const body = await req.json();
        const provider = (env.LLM_PROVIDER || 'hf').toLowerCase();
        if (provider === 'openai' && env.OPENAI_API_KEY) {
          const r = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            signal: AbortSignal.timeout(22000),
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.OPENAI_API_KEY },
            body: JSON.stringify({
              model: env.OPENAI_MODEL || 'gpt-4o-mini',
              messages: body.messages,
              response_format: { type: 'json_object' },
              temperature: 0.2
            })
          });
          const j = await r.json();
          const content = j?.choices?.[0]?.message?.content;
          if (!content) return json({ ok: false, error: j?.error?.message || 'OpenAI empty response' }, 200);
          return json({ ok: true, provider: 'openai', data: content });
        }
        if (!env.HF_TOKEN) return json({ ok: false, error: 'HF_TOKEN not configured — deterministic engine active' }, 200);
        const model = env.HF_MODEL || 'Qwen/Qwen2.5-72B-Instruct';
        const endpoint = env.HF_ENDPOINT
          ? env.HF_ENDPOINT.replace(/\/+$/, '') + '/v1/chat/completions'
          : 'https://router.huggingface.co/v1/chat/completions';
        const r = await fetch(endpoint, {
          method: 'POST',
          signal: AbortSignal.timeout(25000),
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.HF_TOKEN },
          body: JSON.stringify({ model, messages: body.messages, temperature: 0.2, max_tokens: 900 })
        });
        const j = await r.json();
        const content = j?.choices?.[0]?.message?.content || '';
        if (!content) return json({ ok: false, error: j?.error || 'HF rate-limited' }, 200);
        return json({ ok: true, provider: 'hf', model, data: content });
      }

      // 5. Read-only Angel One SmartAPI routes
      let data;
      if (url.pathname === '/api/quote') {
        const reqBody = await req.json();
        data = await api(env, '/rest/secure/angelbroking/market/v1/quote/', {
          mode: 'FULL',
          exchangeTokens: reqBody.exchangeTokens
        });
      } else if (url.pathname === '/api/candles') {
        const days = Math.min(60, Math.max(1, Number(q.get('days')) || 5));
        const allowedExch = new Set(['NSE', 'NFO', 'BSE']);
        const exch = allowedExch.has((q.get('exchange') || 'NSE').toUpperCase()) ? (q.get('exchange') || 'NSE').toUpperCase() : 'NSE';
        data = await api(env, '/rest/secure/angelbroking/historical/v1/getCandleData', {
          exchange: exch,
          symboltoken: String(q.get('token') || ''),
          interval: q.get('interval') || 'FIVE_MINUTE',
          fromdate: istNow(Date.now() - days * 864e5).stamp,
          todate: istNow().stamp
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
      return json({ ok: false, error: e.message || 'Worker error' }, e.status === 429 ? 429 : 502);
    }
  },

  // 24/7 Screen-Off Cron Trigger: Checks saved Top-3 Watchlist SL/T1/Trigger every minute during NSE hours
  async scheduled(_event, env, ctx) {
    if (!isMarketOpen() || !env.SESSION || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
    ctx.waitUntil((async () => {
      const raw = await env.SESSION.get('alerts_watchlist');
      if (!raw) return;
      const items = JSON.parse(raw);
      if (!Array.isArray(items) || !items.length) return;
      const tokens = [...new Set(items.map(x => String(x.token || '')).filter(Boolean))];
      if (!tokens.length) return;

      const data = await api(env, '/rest/secure/angelbroking/market/v1/quote/', {
        mode: 'LTP',
        exchangeTokens: { NSE: tokens }
      });
      const byTok = new Map((data?.fetched || []).map(q => [String(q.symbolToken), Number(q.ltp)]));

      for (const it of items) {
        const ltp = byTok.get(String(it.token));
        if (!Number.isFinite(ltp) || ltp <= 0) continue;
        const hits = [];
        if (it.sl && ((it.dir !== 'SHORT' && ltp <= it.sl) || (it.dir === 'SHORT' && ltp >= it.sl))) {
          hits.push({ kind: 'SL_HIT', msg: `🚨 STOP-LOSS HIT: ${it.sym} @ ₹${ltp} (SL ₹${it.sl})` });
        } else if (it.t1 && ((it.dir !== 'SHORT' && ltp >= it.t1) || (it.dir === 'SHORT' && ltp <= it.t1))) {
          hits.push({ kind: 'T1_HIT', msg: `🎯 TARGET 1 HIT: ${it.sym} @ ₹${ltp} (T1 ₹${it.t1}) — Book 50% & trail SL to cost` });
        } else if (it.trigger && Math.abs(ltp - it.trigger) / it.trigger <= 0.0025) {
          hits.push({ kind: 'TRIGGER_NEAR', msg: `⚡ TRIGGER NEAR: ${it.sym} @ ₹${ltp} (Trigger ₹${it.trigger})` });
        }
        for (const h of hits) {
          const dedupKey = `alert_${it.sym}_${h.kind}`;
          if (!(await env.SESSION.get(dedupKey))) {
            const ok = await sendTelegram(env, `${h.msg}\n${it.optSymbol ? `Opt: ${it.optSymbol}` : ''}\n${istNow().stamp} IST`);
            if (ok) await env.SESSION.put(dedupKey, '1', { expirationTtl: 900 });
          }
        }
      }
    })());
  }
};

export { totp, compactMasterRows, isMarketOpen };
