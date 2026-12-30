/**
 * Fortress v13.0 — Read-Only Cloudflare Worker + Angel One SmartAPI Client
 *
 * FIXES vs v11.16 / v12.7:
 * 1. ZERO public CORS proxies & ZERO hardcoded credentials/MPIN/TOTP secrets.
 * 2. Sequential single-route queue (1150ms spacing) with exponential backoff on AB1004 / 429.
 * 3. Loads Stock Futures (FUTSTK) in addition to Equity (-EQ), NIFTY FUTIDX, and OPTSTK.
 * 4. Compact ScripMaster mode (?mode=compact) cuts ~40 MB mobile download to ~1–2 MB.
 * 5. Numeric coercion via normalizeQuote() prevents string LTPs dropping to NO DATA.
 * 6. Strict liquidity check: missing bid/ask depth is flagged NO_DEPTH instead of fake 0% spread.
 */
import { CONFIG } from './config.js';
import {
  formatKiteMonthlyCode,
  isMarketOpen,
  parseAngelIstTime,
  parseExpiryDate,
  tradingSessionsUntil
} from './calendar.js';
import { normalizeQuote, toNum } from './indicators.js';

export class SerialQueue {
  constructor() {
    this.q = [];
    this.running = false;
    this.last = 0;
  }

  enqueue(fn, spacingMs = 350) {
    return new Promise((resolve, reject) => {
      this.q.push({ fn, spacingMs, resolve, reject });
      if (!this.running) this._drain();
    });
  }

  async _drain() {
    this.running = true;
    while (this.q.length) {
      const item = this.q.shift();
      const wait = Math.max(0, item.spacingMs - (Date.now() - this.last));
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      this.last = Date.now();
      try {
        item.resolve(await item.fn());
      } catch (err) {
        item.reject(err);
      }
    }
    this.running = false;
  }
}

export function isRateLimitError(msg) {
  return /AB1004|429|rate.?limit|too many|exceeding access rate/i.test(String(msg || ''));
}

export function quoteFreshness(q, fetchedAtMs, isOption = false, nowMs = Date.now()) {
  if (!q || !Number.isFinite(toNum(q.ltp)) || toNum(q.ltp) <= 0) {
    return { status: 'NO DATA', ageSec: Infinity, thin: false };
  }
  const feedMs = parseAngelIstTime(q.exchFeedTime);
  if (q.isDemo) {
    return { status: 'DEMO', ageSec: 0, thin: false };
  }
  if (!isMarketOpen(nowMs)) {
    return { status: 'EOD', ageSec: feedMs ? Math.max(0, (nowMs - feedMs) / 1000) : 0, thin: false };
  }
  const pollAgeSec = fetchedAtMs ? Math.max(0, (nowMs - fetchedAtMs) / 1000) : Infinity;
  const feedAgeSec = feedMs ? Math.max(0, (nowMs - feedMs) / 1000) : Infinity;
  const displayAge = Math.min(pollAgeSec, feedAgeSec);
  const maxFeed = isOption ? CONFIG.optionFeedMaxSec : CONFIG.exchFeedMaxSec;
  let thin = false;
  if (isOption && q.exchTradeTime) {
    const tMs = parseAngelIstTime(q.exchTradeTime);
    if (!tMs || (nowMs - tMs) / 1000 > CONFIG.optionThinMaxSec) thin = true;
  }
  if (pollAgeSec <= CONFIG.pollFreshMaxSec && feedAgeSec <= maxFeed) {
    return { status: thin ? 'THIN' : 'LIVE', ageSec: Math.round(displayAge), thin };
  }
  return { status: 'STALE', ageSec: Math.round(displayAge), thin };
}

export function computeSpreadInfo(q) {
  if (!q) return { hasDepth: false, bid: null, ask: null, spreadPct: null };
  const bid = toNum(q.bestBid ?? q.depth?.buy?.[0]?.price, 0);
  const ask = toNum(q.bestAsk ?? q.depth?.sell?.[0]?.price, 0);
  if (bid > 0 && ask > 0 && ask >= bid) {
    const mid = (bid + ask) / 2;
    return {
      hasDepth: true,
      bid,
      ask,
      spreadPct: Number((((ask - bid) / mid) * 100).toFixed(2))
    };
  }
  // Never mask missing bid/ask depth as 0% spread!
  return { hasDepth: false, bid: null, ask: null, spreadPct: null };
}

export function indexScripMaster(allRows, nowMs = Date.now(), minDteSessions = CONFIG.minDteSessions) {
  const eqBySym = {};
  const futBySym = {};
  const optAll = {};
  const kiteIndex = {};
  let niftyFut = null;
  let niftyFutExp = Infinity;
  let vixToken = '99926017';
  let niftySpotToken = '99926000';
  let bankNiftyToken = '99926009';

  for (const row of allRows) {
    const exch = String(row.exch_seg || '').toUpperCase();
    const name = String(row.name || '').toUpperCase().trim();
    const symStr = String(row.symbol || '').toUpperCase().trim();
    const itype = String(row.instrumenttype || '').toUpperCase();
    const token = String(row.token || '');
    if (!token) continue;

    if (exch === 'NSE' && (name === 'INDIA VIX' || symStr === 'INDIA VIX')) vixToken = token;
    if (exch === 'NSE' && (name === 'NIFTY' || symStr === 'NIFTY 50' || symStr === 'Nifty 50')) niftySpotToken = token;
    if (exch === 'NSE' && (name === 'BANKNIFTY' || symStr === 'NIFTY BANK')) bankNiftyToken = token;

    if (exch === 'NSE' && symStr.endsWith('-EQ')) {
      const base = symStr.slice(0, -3);
      eqBySym[base] = { token, symbol: symStr, name: base };
    } else if (exch === 'NFO' && name === 'NIFTY' && itype === 'FUTIDX') {
      const ed = parseExpiryDate(row.expiry);
      if (ed && ed.getTime() >= nowMs - 86400000 && ed.getTime() < niftyFutExp) {
        niftyFutExp = ed.getTime();
        niftyFut = { token, symbol: symStr, expiry: String(row.expiry).toUpperCase(), lotsize: toNum(row.lotsize, 65) };
      }
    } else if (exch === 'NFO' && itype === 'FUTSTK') {
      const sessions = tradingSessionsUntil(row.expiry, nowMs);
      if (sessions >= 1) {
        const expUp = String(row.expiry).toUpperCase();
        const rec = { token, symbol: symStr, name, expiry: expUp, lotsize: toNum(row.lotsize, 0), sessions };
        const prev = futBySym[name];
        const eligNew = sessions >= minDteSessions;
        const eligPrev = prev && prev.sessions >= minDteSessions;
        if (!prev || (eligNew && !eligPrev) || (eligNew === eligPrev && sessions < prev.sessions)) {
          futBySym[name] = rec;
        }
      }
    } else if (exch === 'NFO' && itype === 'OPTSTK') {
      const sessions = tradingSessionsUntil(row.expiry, nowMs);
      if (sessions >= 1) {
        const expUp = String(row.expiry).toUpperCase();
        const strike = toNum(row.strike, 0) / 100;
        const type = symStr.endsWith('CE') ? 'CE' : symStr.endsWith('PE') ? 'PE' : '';
        if (!type || strike <= 0) continue;
        const rec = { token, symbol: symStr, name, expiry: expUp, strike, type, lotsize: toNum(row.lotsize, 0), sessions };
        (optAll[name] = optAll[name] || []).push(rec);
        kiteIndex[formatKiteMonthlyCode(name, expUp, strike, type)] = rec;
        kiteIndex[symStr] = rec;
      }
    }
  }

  const finalEq = {};
  const nfoBySym = {};
  const finalFut = {};
  const universe = [];

  for (const sym of Object.keys(optAll).sort()) {
    if (!eqBySym[sym]) continue;
    const contracts = optAll[sym];
    const eligible = contracts.filter(c => c.sessions >= minDteSessions);
    const pool = eligible.length ? eligible : contracts;
    const minSess = Math.min(...pool.map(x => x.sessions));
    const chosen = pool.filter(x => x.sessions === minSess).sort((a, b) => a.strike - b.strike);
    if (chosen.length < 4) continue;
    finalEq[sym] = eqBySym[sym];
    nfoBySym[sym] = chosen;
    if (futBySym[sym]) finalFut[sym] = futBySym[sym];
    universe.push({ sym, expiry: chosen[0].expiry, sessionsDte: chosen[0].sessions, lotSize: chosen[0].lotsize });
  }

  return { eqBySym: finalEq, futBySym: finalFut, nfoBySym, kiteIndex, universe, niftyFut, niftySpotToken, bankNiftyToken, vixToken };
}

export class FortressApiClient {
  constructor({ workerUrl = '', appPass = '' } = {}) {
    this.workerUrl = String(workerUrl || '').trim().replace(/\/+$/, '');
    this.appPass = String(appPass || '');
    this.queue = new SerialQueue();
    this.lastError = null;
    this.rateLimitHits = 0;
  }

  configure(workerUrl, appPass) {
    this.workerUrl = String(workerUrl || '').trim().replace(/\/+$/, '');
    this.appPass = String(appPass || '');
  }

  isConfigured() {
    return Boolean(this.workerUrl && this.appPass);
  }

  async request(path, options = {}, spacingMs = 380, timeoutMs = 9500) {
    if (!this.isConfigured()) throw new Error('Worker URL and APP_PASS required');
    return this.queue.enqueue(async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(this.workerUrl + path, {
          ...options,
          signal: ctrl.signal,
          headers: {
            'Content-Type': 'application/json',
            'X-App-Pass': this.appPass,
            ...(options.headers || {})
          }
        });
        const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
        if (res.status === 429 || isRateLimitError(j.error)) {
          this.rateLimitHits++;
          throw new Error(`RATE_LIMIT: ${j.error || 'HTTP 429'}`);
        }
        if (!res.ok || j.ok === false) {
          throw new Error(j.error || `HTTP ${res.status}`);
        }
        this.lastError = null;
        return j.data !== undefined ? j.data : j;
      } catch (err) {
        this.lastError = err.message;
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }, spacingMs);
  }

  async health() {
    return this.request('/api/health', { method: 'GET' }, 150, 6000);
  }

  async fetchMasterCompact() {
    try {
      const res = await fetch(`${this.workerUrl}/api/master?mode=compact`, {
        headers: { 'X-App-Pass': this.appPass },
        signal: AbortSignal.timeout(25000)
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 100) return data;
      }
    } catch {
      // Fallback to raw master stream if older worker is deployed
    }
    const res = await fetch(`${this.workerUrl}/api/master`, {
      headers: { 'X-App-Pass': this.appPass },
      signal: AbortSignal.timeout(35000)
    });
    if (!res.ok) throw new Error(`Master HTTP ${res.status}`);
    return res.json();
  }

  async fetchQuotes(exchange, tokens, onBatch) {
    const clean = [...new Set(tokens.filter(Boolean).map(String))];
    const quotes = [];
    for (let i = 0; i < clean.length; i += CONFIG.quoteBatchSize) {
      const chunk = clean.slice(i, i + CONFIG.quoteBatchSize);
      let done = false;
      for (let attempt = 0; attempt < 3 && !done; attempt++) {
        try {
          const data = await this.request(
            '/api/quote',
            { method: 'POST', body: JSON.stringify({ exchangeTokens: { [exchange]: chunk } }) },
            CONFIG.quoteSpacingMs,
            8500
          );
          const fetched = (data?.fetched || []).map(normalizeQuote).filter(Boolean);
          quotes.push(...fetched);
          if (onBatch) onBatch(fetched);
          done = true;
        } catch (err) {
          const delay = isRateLimitError(err.message)
            ? CONFIG.backoffBaseMs * Math.pow(1.8, attempt)
            : 900 * (attempt + 1);
          if (attempt < 2) await new Promise(r => setTimeout(r, delay));
        }
      }
    }
    return quotes;
  }

  async fetchCandles(exchange, token, interval, days) {
    const qs = new URLSearchParams({ exchange, token: String(token), interval, days: String(days) });
    const raw = await this.request(`/api/candles?${qs}`, { method: 'GET' }, CONFIG.candleSpacingMs, 10000);
    if (!Array.isArray(raw)) return [];
    return raw
      .map(r => ({ t: Date.parse(r[0]), o: toNum(r[1]), h: toNum(r[2]), l: toNum(r[3]), c: toNum(r[4]), v: toNum(r[5], 0) }))
      .filter(k => Number.isFinite(k.t) && Number.isFinite(k.c) && k.c > 0);
  }

  async fetchPositions() {
    return this.request('/api/positions', { method: 'GET' }, 400);
  }

  async fetchHoldings() {
    return this.request('/api/holdings', { method: 'GET' }, 400);
  }

  async fetchNews(query) {
    return this.request(`/api/news?q=${encodeURIComponent(query)}`, { method: 'GET' }, 300);
  }

  async syncWatchlist(items) {
    return this.request('/api/watchlist', { method: 'POST', body: JSON.stringify({ items }) }, 300);
  }

  async askLlmAdvisor(messages) {
    return this.request('/api/llm', { method: 'POST', body: JSON.stringify({ messages }) }, 500, 28000);
  }
}
