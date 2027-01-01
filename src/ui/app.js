/**
 * Fortress v13.1 — Clean 5-Tab Live Trading Controller
 * Features:
 * - Exact 5 tabs: 1. Top 5 F&O | 2. Futures | 3. F&O Hedge | 4. BTST F&O | 5. Cash & BTST
 * - Order Lock ON by default (cards/rows NEVER jump or vanish every tick!)
 * - Universal Check & Pin bar for ANY stock or option strike (e.g. KEI, KEI 4200 CE)
 * - Option-First SL/T1/T2 cards with live Bid/Ask & Exchange Feed Time for broker verification
 * - Sequential candle fetching with 15-min daily cache (fixes BHEL/PATANJALI INSUFFICIENT_DATA)
 * - Persistent device APP_PASS + #pass= one-tap bookmark + clear 401/CORS diagnostics
 */
import { APP_VERSION, CONFIG } from '../core/config.js';
import { getActiveNseMonthlyExpiry, getMarketPhase, isMarketOpen, nowIstParts } from '../core/calendar.js';
import { FortressApiClient, indexScripMaster } from '../core/angelOne.js';
import { computePositionStrategy, evaluateRegime, resolveUserQuery, scanUniverse } from '../core/scanner.js';
import { buildDemoDataset } from '../core/demoData.js';
import { renderCandlestickChart, renderOscillatorChart, renderPayoffChart } from './charts.js';

const DEFAULT_WORKER_URL = 'https://fortress-bridge.kirubhahar-k.workers.dev';

const STORAGE_KEYS = {
  workerUrl: 'fortress_worker_url',
  devicePass: 'fortress_device_pass',
  sessionPass: 'fortress_session_pass',
  prefs: 'fortress_v131_prefs',
  pinned: 'fortress_v131_pinned'
};

const api = new FortressApiClient();

const STATE = {
  isDemo: true,
  workerUrl: DEFAULT_WORKER_URL,
  appPass: '',
  capital: CONFIG.defaultCapital,
  riskPct: CONFIG.defaultRiskPct,
  btstBudget: CONFIG.btstDefaultBudget,
  dirMode: 'AUTO',
  signalMode: 'BALANCED',
  activeTab: 'tab-top5',
  cashMode: 'btst',
  search: '',
  orderLocked: true,       // Default ON: nothing jumps or vanishes!
  lockedTop5: [],          // Frozen top 5 symbol list
  lockedAll: [],           // Frozen full table order
  pinned: [],              // [{ id, sym, kind, contractSymbol, strike, optType, avgEntry, qty }]
  master: null,
  quotesMap: new Map(),
  fetchedAtMap: new Map(),
  candles5mMap: new Map(),
  candles15mMap: new Map(),
  candlesDayMap: new Map(),
  dailyCandleAt: new Map(), // 15-min TTL cache per symbol
  niftyQuote: null,
  vixQuote: null,
  nifty15m: [],
  niftyFut5m: [],
  regime: null,
  scan: null,
  chartSym: 'HINDALCO',
  chartTf: '5m',
  polling: false,
  pollTimer: null,
  lastCandleSync: 0,
  lastSyncMsg: ''
};

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtRs = n => Number.isFinite(n) ? `₹${Math.round(n).toLocaleString('en-IN')}` : '—';
const fmtPrice = n => Number.isFinite(n) ? `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
const fmtPct = n => Number.isFinite(n) ? `${n >= 0 ? '+' : ''}${Number(n).toFixed(2)}%` : '—';
const fmtTimeOnly = ts => {
  if (!ts) return '—';
  const m = String(ts).match(/(\d{2}:\d{2}:\d{2})/);
  return m ? `${m[1]} IST` : String(ts).slice(-8);
};

function toast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.style.display = 'none'; }, 2400);
}

function fallbackCopy(txt, label) {
  try {
    const ta = document.createElement('textarea');
    ta.value = txt;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, txt.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    toast(ok ? `Copied ${label}: ${txt}` : `${label}: ${txt}`);
  } catch {
    toast(`${label}: ${txt}`);
  }
}

function copyText(txt, label = 'Code', btn = null) {
  const clean = String(txt || '').trim();
  if (!clean) return;
  const flash = () => {
    if (!btn) return;
    if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
    btn.classList.add('copied');
    btn.innerHTML = '✓ Copied';
    clearTimeout(btn._copyT);
    btn._copyT = setTimeout(() => {
      btn.classList.remove('copied');
      if (btn.dataset.origHtml) btn.innerHTML = btn.dataset.origHtml;
    }, 1500);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(clean)
      .then(() => { flash(); toast(`Copied ${label}: ${clean}`); })
      .catch(() => { fallbackCopy(clean, label); flash(); });
  } else {
    fallbackCopy(clean, label);
    flash();
  }
}

function loadLocalPrefs() {
  try {
    if (window.location.hash && window.location.hash.length > 1) {
      const hp = new URLSearchParams(window.location.hash.slice(1));
      const hashUrl = hp.get('url');
      const hashPass = hp.get('pass');
      if (hashUrl) localStorage.setItem(STORAGE_KEYS.workerUrl, hashUrl.trim().replace(/\/+$/, ''));
      if (hashPass) localStorage.setItem(STORAGE_KEYS.devicePass, hashPass);
      if (hashUrl || hashPass) history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    STATE.workerUrl = localStorage.getItem(STORAGE_KEYS.workerUrl) || DEFAULT_WORKER_URL;
    STATE.appPass = localStorage.getItem(STORAGE_KEYS.devicePass) || sessionStorage.getItem(STORAGE_KEYS.sessionPass) || '';
    const p = JSON.parse(localStorage.getItem(STORAGE_KEYS.prefs) || 'null');
    if (p) {
      if (p.capital >= 25000) STATE.capital = p.capital;
      if (p.riskPct > 0 && p.riskPct <= 5) STATE.riskPct = p.riskPct;
      if (p.btstBudget >= 10000) STATE.btstBudget = p.btstBudget;
      if (p.signalMode) STATE.signalMode = p.signalMode;
      if (typeof p.orderLocked === 'boolean') STATE.orderLocked = p.orderLocked;
    }
    // Always use smart Nifty + stock auto CE/PE switching
    STATE.dirMode = 'AUTO';
    const pinned = JSON.parse(localStorage.getItem(STORAGE_KEYS.pinned) || 'null');
    if (Array.isArray(pinned)) STATE.pinned = pinned;
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem(STORAGE_KEYS.prefs, JSON.stringify({
      capital: STATE.capital,
      riskPct: STATE.riskPct,
      btstBudget: STATE.btstBudget,
      signalMode: STATE.signalMode,
      orderLocked: STATE.orderLocked
    }));
  } catch {}
}

function savePinned() {
  try { localStorage.setItem(STORAGE_KEYS.pinned, JSON.stringify(STATE.pinned)); } catch {}
}

function loadDemoMode() {
  const demo = buildDemoDataset();
  STATE.isDemo = true;
  STATE.master = {
    eqBySym: demo.eqBySym,
    futBySym: demo.futBySym,
    nfoBySym: demo.nfoBySym,
    kiteIndex: demo.kiteIndex,
    universe: demo.universe,
    niftySpotToken: demo.niftySpotToken,
    vixToken: demo.vixToken
  };
  STATE.quotesMap = demo.quotesMap;
  STATE.fetchedAtMap = demo.fetchedAtMap;
  STATE.candles5mMap = demo.candles5mMap;
  STATE.candles15mMap = demo.candles15mMap;
  STATE.candlesDayMap = demo.candlesDayMap;
  STATE.niftyQuote = demo.niftyQuote;
  STATE.vixQuote = demo.vixQuote;
  STATE.nifty15m = demo.nifty15m;
  STATE.niftyFut5m = demo.niftyFut5m;
  recompute(true);
  renderAll();
}

function recompute(forceResort = false) {
  if (!STATE.master) return;
  STATE.regime = evaluateRegime({
    niftyQuote: STATE.niftyQuote,
    vixQuote: STATE.vixQuote,
    nifty15m: STATE.nifty15m,
    niftyFut5m: STATE.niftyFut5m,
    niftyFetchedAt: STATE.fetchedAtMap.get(STATE.master.niftySpotToken) || 0
  });
  STATE.scan = scanUniverse({
    universe: STATE.master.universe,
    eqBySym: STATE.master.eqBySym,
    futBySym: STATE.master.futBySym,
    nfoBySym: STATE.master.nfoBySym,
    quotesMap: STATE.quotesMap,
    fetchedAtMap: STATE.fetchedAtMap,
    candles5mMap: STATE.candles5mMap,
    candles15mMap: STATE.candles15mMap,
    candlesDayMap: STATE.candlesDayMap,
    regime: STATE.regime,
    capital: STATE.capital,
    riskPct: STATE.riskPct,
    btstBudget: STATE.btstBudget,
    dirMode: STATE.dirMode,
    signalMode: STATE.signalMode
  });

  // Freeze Top 5 & Table order when Order Lock is ON so cards NEVER jump or vanish every tick!
  if (forceResort || !STATE.orderLocked || !STATE.lockedTop5.length) {
    STATE.lockedTop5 = STATE.scan.top5.map(x => x.sym);
    STATE.lockedAll = STATE.scan.items.map(x => x.sym);
  }
}

function getOrderedTop5() {
  if (!STATE.scan) return [];
  const bySym = new Map(STATE.scan.items.map(x => [x.sym, x]));
  if (STATE.orderLocked && STATE.lockedTop5.length) {
    const frozen = STATE.lockedTop5.map(s => bySym.get(s)).filter(Boolean);
    if (frozen.length) return frozen;
  }
  return STATE.scan.top5;
}

function getOrderedItems(baseList) {
  if (!STATE.orderLocked || !STATE.lockedAll.length) return baseList;
  const idx = new Map(STATE.lockedAll.map((s, i) => [s, i]));
  return [...baseList].sort((a, b) => (idx.get(a.sym) ?? 9999) - (idx.get(b.sym) ?? 9999));
}

function explainConnectError(err) {
  const msg = String(err?.message || err || '');
  if (/locked|401|unauthor/i.test(msg)) {
    return 'Auth error (401 Locked): Your APP_PASS does not match the APP_PASS Secret saved in Cloudflare Worker "fortress-bridge".';
  }
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    if (window.location.protocol === 'file:') {
      return 'CORS blocked (local file://): Open https://kirubhahar.github.io/fortress/ instead so Cloudflare ALLOW_ORIGIN matches.';
    }
    return 'Network/CORS blocked: Verify Worker URL & Cloudflare ALLOW_ORIGIN = "https://kirubhahar.github.io".';
  }
  if (/login paused|login failed/i.test(msg)) {
    return `Broker login error: ${msg}. Verify Angel One Secrets in Cloudflare (10-min cooldown after failed attempts).`;
  }
  return `Connection failed: ${msg}`;
}

async function fetchCandlesSequential(sym, needDaily = true) {
  if (STATE.isDemo || !STATE.master) return;
  const eq = STATE.master.eqBySym[sym];
  if (!eq) return;
  try {
    const c5 = await api.fetchCandles('NSE', eq.token, 'FIVE_MINUTE', 3);
    if (c5.length) STATE.candles5mMap.set(sym, c5);
  } catch {}
  try {
    const c15 = await api.fetchCandles('NSE', eq.token, 'FIFTEEN_MINUTE', 7);
    if (c15.length) STATE.candles15mMap.set(sym, c15);
  } catch {}
  const lastDay = STATE.dailyCandleAt.get(sym) || 0;
  if (needDaily || !STATE.candlesDayMap.get(sym)?.length || Date.now() - lastDay > CONFIG.dailyCandleTtlMs) {
    try {
      const cDay = await api.fetchCandles('NSE', eq.token, 'ONE_DAY', 45);
      if (cDay.length) {
        STATE.candlesDayMap.set(sym, cDay);
        STATE.dailyCandleAt.set(sym, Date.now());
      }
    } catch {}
  }
}

async function fetchDerivativesForSymbols(syms, includeFut = true, includeOpt = true) {
  if (STATE.isDemo || !STATE.master || !syms.length) return;
  const nfoTokens = [];
  if (STATE.master.niftyFut?.token) nfoTokens.push(STATE.master.niftyFut.token);

  for (const sym of [...new Set(syms)]) {
    if (includeFut && STATE.master.futBySym[sym]?.token) {
      nfoTokens.push(STATE.master.futBySym[sym].token);
    }
    if (includeOpt) {
      const q = STATE.quotesMap.get(STATE.master.eqBySym[sym]?.token);
      const opts = STATE.master.nfoBySym[sym] || [];
      if (q && opts.length >= 3) {
        for (const t of ['CE', 'PE']) {
          const typed = opts.filter(c => c.type === t).sort((a, b) => a.strike - b.strike);
          if (typed.length < 3) continue;
          let atm = 0, md = Infinity;
          for (let i = 0; i < typed.length; i++) {
            const d = Math.abs(typed[i].strike - q.ltp);
            if (d < md) { md = d; atm = i; }
          }
          nfoTokens.push(typed[atm].token);
          const otmIdx = t === 'CE' ? Math.min(typed.length - 1, atm + 2) : Math.max(0, atm - 2);
          if (typed[otmIdx]) nfoTokens.push(typed[otmIdx].token);
        }
      }
    }
  }
  // Always include pinned exact option/future tokens!
  for (const pin of STATE.pinned) {
    if (pin.contractToken) nfoTokens.push(pin.contractToken);
    if (STATE.master.futBySym[pin.sym]?.token) nfoTokens.push(STATE.master.futBySym[pin.sym].token);
  }
  if (nfoTokens.length) {
    const quotes = await api.fetchQuotes('NFO', nfoTokens);
    const ts = Date.now();
    for (const q of quotes) {
      STATE.quotesMap.set(q.symbolToken, q);
      STATE.fetchedAtMap.set(q.symbolToken, ts);
    }
  }
}

async function connectAndSyncLive() {
  const rawUrl = $('inWorkerUrl').value.trim().replace(/\/api\/.*$/i, '').replace(/\/+$/, '');
  const url = rawUrl || DEFAULT_WORKER_URL;
  const pass = $('inAppPass').value.trim();
  if (!url || !pass) {
    $('connectStatus').textContent = 'Enter both your Worker URL and APP_PASS passphrase.';
    return;
  }
  $('inWorkerUrl').value = url;
  api.configure(url, pass);
  STATE.workerUrl = url;
  STATE.appPass = pass;
  try {
    localStorage.setItem(STORAGE_KEYS.workerUrl, url);
    if ($('chkRememberPass').checked) {
      localStorage.setItem(STORAGE_KEYS.devicePass, pass);
      sessionStorage.setItem(STORAGE_KEYS.sessionPass, pass);
    } else {
      localStorage.removeItem(STORAGE_KEYS.devicePass);
      sessionStorage.setItem(STORAGE_KEYS.sessionPass, pass);
    }
  } catch {}

  $('connectStatus').textContent = 'Verifying Worker connection & APP_PASS...';
  try {
    try {
      await api.health();
    } catch (healthErr) {
      if (!/404|route not found/i.test(String(healthErr?.message || ''))) throw healthErr;
    }
    $('connectStatus').textContent = 'Loading ScripMaster (EQ + FUTSTK + OPTSTK)...';
    const rawMaster = await api.fetchMasterCompact();
    STATE.master = indexScripMaster(rawMaster, Date.now(), CONFIG.minDteSessions);
    STATE.isDemo = false;
    STATE.quotesMap = new Map();
    STATE.fetchedAtMap = new Map();
    STATE.candles5mMap = new Map();
    STATE.candles15mMap = new Map();
    STATE.candlesDayMap = new Map();
    STATE.dailyCandleAt = new Map();
    $('connectModal').classList.remove('open');
    toast(`Connected! Indexed ${STATE.master.universe.length} F&O symbols.`);
    await runLiveCycle(true, true);
    startLivePolling();
  } catch (err) {
    $('connectStatus').textContent = explainConnectError(err);
  }
}

async function runLiveCycle(forceCandles = false, forceResort = false) {
  if (STATE.isDemo || !STATE.master || STATE.polling) return;
  STATE.polling = true;
  try {
    const nseTokens = [
      STATE.master.niftySpotToken,
      STATE.master.vixToken,
      ...STATE.master.universe.map(u => STATE.master.eqBySym[u.sym]?.token)
    ].filter(Boolean);

    const nseQuotes = await api.fetchQuotes('NSE', nseTokens);
    const now = Date.now();
    for (const q of nseQuotes) {
      STATE.quotesMap.set(q.symbolToken, q);
      STATE.fetchedAtMap.set(q.symbolToken, now);
    }
    STATE.niftyQuote = STATE.quotesMap.get(STATE.master.niftySpotToken) || STATE.niftyQuote;
    STATE.vixQuote = STATE.quotesMap.get(STATE.master.vixToken) || STATE.vixQuote;

    recompute(forceResort);
    const pinnedSyms = STATE.pinned.map(p => p.sym);
    const topSyms = [...new Set([
      ...pinnedSyms,
      ...getOrderedTop5().map(x => x.sym),
      ...STATE.scan.items.slice(0, CONFIG.topOptionLeaders).map(x => x.sym)
    ])].slice(0, CONFIG.topOptionLeaders + pinnedSyms.length);

    await fetchDerivativesForSymbols(topSyms, true, true);
    recompute(forceResort);
    renderAll();

    // Sequential candle fetch (NO Promise.all bursts — fixes BHEL / PATANJALI INSUFFICIENT_DATA!)
    if (forceCandles || Date.now() - STATE.lastCandleSync > CONFIG.candleRefreshMs) {
      STATE.lastCandleSync = Date.now();
      try { STATE.nifty15m = await api.fetchCandles('NSE', STATE.master.niftySpotToken, 'FIFTEEN_MINUTE', 5); } catch {}
      if (STATE.master.niftyFut?.token) {
        try { STATE.niftyFut5m = await api.fetchCandles('NFO', STATE.master.niftyFut.token, 'FIVE_MINUTE', 2); } catch {}
      }
      const candleTargets = [...new Set([...pinnedSyms, ...getOrderedTop5().map(x => x.sym), ...STATE.scan.items.slice(0, 5).map(x => x.sym)])]
        .slice(0, CONFIG.topCandleLeaders);
      for (const sym of candleTargets) {
        await fetchCandlesSequential(sym, false);
      }
      recompute(false);
    }

    STATE.lastSyncMsg = `Synced ${nseQuotes.length} NSE + NFO at ${nowIstParts().timeStr} IST`;
    renderAll();
  } catch (err) {
    toast(`Sync issue: ${err.message}`);
  } finally {
    STATE.polling = false;
  }
}

async function syncSingleSymbol(sym, extraContractToken = null) {
  if (STATE.isDemo || !STATE.master) {
    toast(`Showing DEMO data for ${sym}. Connect Live for Angel One ticks.`);
    return;
  }
  toast(`Fetching live Angel One data for ${sym}...`);
  const eqTok = STATE.master.eqBySym[sym]?.token;
  if (eqTok) {
    const q = await api.fetchQuotes('NSE', [eqTok]);
    const ts = Date.now();
    q.forEach(x => { STATE.quotesMap.set(x.symbolToken, x); STATE.fetchedAtMap.set(x.symbolToken, ts); });
  }
  if (extraContractToken) {
    const q = await api.fetchQuotes('NFO', [extraContractToken]);
    const ts = Date.now();
    q.forEach(x => { STATE.quotesMap.set(x.symbolToken, x); STATE.fetchedAtMap.set(x.symbolToken, ts); });
  }
  await fetchDerivativesForSymbols([sym], true, true);
  await fetchCandlesSequential(sym, true);
  recompute(false);
  renderAll();
  toast(`${sym} live quotes & candles updated!`);
}

function startLivePolling() {
  if (STATE.pollTimer) clearInterval(STATE.pollTimer);
  STATE.pollTimer = setInterval(() => {
    if (!STATE.isDemo && !document.hidden && isMarketOpen()) runLiveCycle(false, false);
  }, CONFIG.livePollMs);
}

/* ---------------- UNIVERSAL PIN / CHECK ANY STOCK OR STRIKE ---------------- */
async function pinFromInput() {
  const raw = $('inpLookupCode').value.trim();
  if (!raw) { $('lookupMsg').textContent = 'Type a stock or option code (e.g. KEI, KEI 4200 CE, HINDALCO25JAN27920CE).'; return; }
  const res = resolveUserQuery(raw, STATE.master);
  if (!res) {
    $('lookupMsg').textContent = `Could not find "${raw}" in active NSE F&O ScripMaster.`;
    return;
  }
  const avgVal = $('inpLookupAvg').value !== '' ? Number($('inpLookupAvg').value) : null;
  const qtyVal = $('inpLookupQty').value !== '' ? Number($('inpLookupQty').value) : null;
  const selKind = $('selLookupKind').value;
  const kind = selKind !== 'AUTO' ? selKind : (res.kind === 'STOCK' ? 'OPTION' : res.kind);

  const contract = res.contract || null;
  const zeroSpaceKite = contract?.strike && contract?.type
    ? `${res.sym}27JAN${contract.strike}${contract.type}`
    : (contract?.symbol || res.sym);
  const pinObj = {
    id: `${res.sym}_${kind}_${contract?.symbol || 'ATM'}`,
    sym: res.sym,
    kind,
    contractToken: contract?.token || null,
    contractSymbol: contract?.symbol || null,
    kiteCode: zeroSpaceKite,
    strike: contract?.strike || null,
    optType: contract?.type || null,
    avgEntry: Number.isFinite(avgVal) && avgVal > 0 ? avgVal : null,
    qty: Number.isFinite(qtyVal) && qtyVal > 0 ? qtyVal : null
  };

  const existingIdx = STATE.pinned.findIndex(p => p.id === pinObj.id);
  if (existingIdx >= 0) STATE.pinned[existingIdx] = pinObj;
  else STATE.pinned.unshift(pinObj);
  savePinned();

  const bseTip = res.sym === 'BSE' ? ' In Kite, paste zero-space code & pick NFO (not BFO!).' : '';
  $('lookupMsg').textContent = res.note
    ? `Pinned ${res.sym} (${res.note}).${bseTip}`
    : `Pinned ${pinObj.contractSymbol || pinObj.sym} (${pinObj.kind}). Locked — will NOT vanish on live ticks!${bseTip}`;
  $('inpLookupCode').value = '';
  $('inpLookupAvg').value = '';
  $('inpLookupQty').value = '';

  renderPinnedSection();
  await syncSingleSymbol(res.sym, contract?.token || null);
}

function pinSymbolQuick(sym, kind = 'OPTION') {
  const item = STATE.scan?.items?.find(x => x.sym === sym);
  const contract = kind === 'OPTION' ? item?.opt?.buyLeg : kind === 'FUTURE' ? item?.future : null;
  const pinObj = {
    id: `${sym}_${kind}_${contract?.symbol || 'ATM'}`,
    sym,
    kind,
    contractToken: contract?.token || null,
    contractSymbol: contract?.symbol || null,
    strike: contract?.strike || null,
    optType: contract?.type || null,
    avgEntry: null,
    qty: contract?.lotsize || contract?.lotSize || item?.opt?.lotSize || 1
  };
  if (!STATE.pinned.some(p => p.id === pinObj.id)) {
    STATE.pinned.unshift(pinObj);
    savePinned();
  }
  renderPinnedSection();
  toast(`Pinned ${pinObj.contractSymbol || sym} — locked at top!`);
}

/* ---------------- RENDERERS ---------------- */
function verdictBadge(v) {
  if (v === 'EXECUTE NOW' || v === 'BTST READY' || v === 'SPREAD READY') return `<span class="badge b-ok">${esc(v)}</span>`;
  if (v === 'EXECUTE SMALL' || v === 'CASH BTST') return `<span class="badge b-info">${esc(v)}</span>`;
  if (v === 'WAIT / HOLD' || v === 'WAIT' || v === 'WATCH' || v === 'SPREAD / CASH ONLY') return `<span class="badge b-warn">${esc(v)}</span>`;
  return `<span class="badge b-bad">${esc(v)}</span>`;
}

function feedMiniBadge(status, ts) {
  const cls = status === 'LIVE' ? 'b-ok' : status === 'EOD' || status === 'DEMO' ? 'b-info' : status === 'THIN' ? 'b-warn' : 'b-bad';
  return `<span class="badge ${cls}">${esc(status)}</span>${ts ? ` <span class="dim mono" style="font-size:9.5px;">${esc(fmtTimeOnly(ts))}</span>` : ''}`;
}

function renderHeader() {
  const ist = nowIstParts();
  const phase = getMarketPhase();
  const exp = getActiveNseMonthlyExpiry();
  const status = STATE.isDemo ? 'DEMO' : (STATE.regime?.niftyFresh?.status || 'WAIT');
  $('feedBadge').className = `badge ${status === 'LIVE' ? 'b-ok' : status === 'EOD' || status === 'DEMO' ? 'b-info' : 'b-bad'}`;
  $('feedBadge').textContent = status === 'DEMO' ? 'DEMO' : status;
  $('istClock').textContent = `${ist.timeStr} IST · ${phase.label}`;
  $('hdrNifty').textContent = STATE.niftyQuote ? STATE.niftyQuote.ltp.toLocaleString('en-IN', { maximumFractionDigits: 1 }) : '—';
  const np = STATE.regime?.niftyPct;
  $('hdrNiftyPct').textContent = fmtPct(np);
  $('hdrNiftyPct').className = `mono ${np >= 0 ? 'up' : 'dn'}`;
  $('hdrVix').textContent = STATE.regime?.vix ? STATE.regime.vix.toFixed(2) : '—';
  $('hdrRegime').textContent = STATE.regime?.state || 'WAIT';
  $('hdrRegime').className = `badge ${STATE.regime?.state === 'UP' ? 'b-ok' : STATE.regime?.state === 'DOWN' ? 'b-bad' : 'b-warn'}`;
  $('hdrExpiry').textContent = `${exp.angelExp} (${exp.sessions}d)`;
  $('futExpLabel').textContent = exp.angelExp;

  $('btnLockOrder').textContent = STATE.orderLocked ? '🔒 Locked' : '🔓 Live Sort';
  $('btnLockOrder').className = `btn-xs ${STATE.orderLocked ? 'btn-ok' : 'btn-warn'}`;

  const banner = $('topBanner');
  if (STATE.isDemo) {
    banner.className = 'banner demo';
    banner.innerHTML = `<span><strong>DEMO PREVIEW</strong> — Sample data shown (incl. HINDALCO &amp; KEI). Tap <strong>Live</strong> to stream real Angel One quotes.</span><button class="btn-xs primary" id="bConn">Connect Live</button>`;
    $('bConn').onclick = () => $('connectModal').classList.add('open');
  } else {
    banner.className = `banner ${isMarketOpen() ? 'ok' : 'demo'}`;
    banner.innerHTML = `<span><strong>${isMarketOpen() ? 'LIVE STREAM' : 'EOD SNAPSHOT'}</strong> · ${esc(STATE.lastSyncMsg || 'Streaming')} · Order ${STATE.orderLocked ? 'FROZEN (cards never vanish)' : 'Auto-Sort'}</span><button class="btn-xs" id="bRef">↻ Sync Now</button>`;
    $('bRef').onclick = () => runLiveCycle(true, false);
  }
}

function sideBadge(dir, reason = '') {
  const isLong = dir !== 'SHORT';
  return `<span class="badge ${isLong ? 'b-ok' : 'b-bad'}" title="${esc(reason)}">${isLong ? 'BUY CE' : 'BUY PE'}</span>`;
}

function renderPinnedSection() {
  const sec = $('pinnedSection');
  const grid = $('pinnedGrid');
  if (!STATE.pinned.length) {
    sec.style.display = 'none';
    return;
  }
  sec.style.display = 'block';
  $('pinnedCount').textContent = String(STATE.pinned.length);
  let snapshotDirty = false;

  grid.innerHTML = STATE.pinned.map(pin => {
    const item = STATE.scan?.items?.find(x => x.sym === pin.sym);
    const spotLtp = item?.ltp ?? STATE.quotesMap.get(STATE.master?.eqBySym?.[pin.sym]?.token)?.ltp ?? pin.lastSpotLtp ?? null;
    const spotPct = item?.pct ?? null;

    let displayCode = pin.contractSymbol || `${pin.sym}-EQ`;
    let copyCode = pin.kiteCode || pin.contractSymbol || pin.sym;
    let liveLtp = spotLtp;
    let feedStatus = item?.freshInfo?.status || (pin.lastLtp ? 'CACHED' : 'NO DATA');
    let feedTime = STATE.quotesMap.get(STATE.master?.eqBySym?.[pin.sym]?.token)?.exchFeedTime || pin.lastFeedTime || null;
    let bidAskStr = '';
    let lotSize = pin.qty || 1;

    if (pin.kind === 'OPTION') {
      const qOpt = pin.contractToken ? STATE.quotesMap.get(pin.contractToken) : null;
      if (qOpt) {
        displayCode = pin.contractSymbol;
        liveLtp = qOpt.ltp;
        feedStatus = qOpt.isDemo ? 'DEMO' : (isMarketOpen() ? 'LIVE' : 'EOD');
        feedTime = qOpt.exchFeedTime;
        if (qOpt.hasDepth) bidAskStr = `Bid ₹${qOpt.bestBid} / Ask ₹${qOpt.bestAsk}`;
        lotSize = pin.qty || item?.opt?.lotSize || 1;
      } else if (item?.opt?.nakedReady) {
        displayCode = item.opt.angelBuy;
        copyCode = item.opt.kiteBuy || item.opt.angelBuy;
        liveLtp = item.opt.ltp;
        feedStatus = item.opt.feedStatus;
        feedTime = item.opt.exchFeedTime;
        if (item.opt.hasDepth) bidAskStr = `Bid ₹${item.opt.bid} / Ask ₹${item.opt.ask}`;
        lotSize = pin.qty || item.opt.lotSize || 1;
      } else {
        liveLtp = pin.lastLtp ?? null;
        displayCode = pin.contractSymbol || `${pin.sym} ATM OPT`;
      }
    } else if (pin.kind === 'FUTURE' && item?.future) {
      displayCode = item.future.symbol;
      copyCode = item.future.symbol;
      liveLtp = item.future.ltp;
      feedStatus = item.future.feedStatus;
      feedTime = item.future.exchFeedTime;
      lotSize = pin.qty || item.future.lotSize || 1;
    }

    // Persist last known live snapshot so a hard refresh instantly shows every pinned position
    if (Number.isFinite(liveLtp) && liveLtp > 0 && (pin.lastLtp !== liveLtp || pin.lastFeedTime !== feedTime || pin.kiteCode !== copyCode)) {
      pin.lastLtp = liveLtp;
      pin.lastSpotLtp = spotLtp;
      pin.lastFeedTime = feedTime;
      pin.kiteCode = copyCode;
      snapshotDirty = true;
    }

    const strat = liveLtp ? computePositionStrategy({
      avgEntry: pin.avgEntry,
      liveLtp,
      qty: lotSize,
      kind: pin.kind,
      dir: item?.dir || 'LONG',
      spotPlan: item?.plan || null
    }) : null;

    return `
      <article class="pick-card pinned">
        <div class="pick-head">
          <div class="pick-left">
            <div class="pick-badges">
              <span class="badge b-info">📌 PINNED</span>
              <span class="badge b-neutral">${esc(pin.kind)}</span>
              ${strat ? `<span class="badge b-${strat.actionTone}">${esc(strat.action)}</span>` : '<span class="badge b-warn">SYNCING</span>'}
            </div>
            <div class="pick-sym">${esc(pin.sym)} <span class="mono dim" style="font-size:11.5px;">${fmtPrice(spotLtp)}</span></div>
            <div class="pick-sub mono" style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              <span>${esc(displayCode)}</span>
              <button class="btn-xs btn-ok copy-inline" data-copy="${esc(String(copyCode || '').replace(/\s+/g, ''))}" data-lbl="Kite" title="Copy exact zero-space Kite code">📋 Copy</button>
              ${pin.sym === 'BSE' ? `<span class="badge b-warn" title="In Kite search, select NFO (stock option), NOT BFO (Sensex/Bankex)">Pick NFO</span>` : ''}
              ${spotPct !== null ? `<span>Spot <span class="${spotPct >= 0 ? 'up' : 'dn'}">${fmtPct(spotPct)}</span></span>` : ''}
            </div>
          </div>
          <div class="pick-right">
            <div class="pick-ltp">${fmtPrice(liveLtp)}</div>
            ${strat?.hasAvg ? `<div class="mono ${strat.pnlRs >= 0 ? 'up' : 'dn'}" style="font-size:11.5px;font-weight:600;">${fmtRs(strat.pnlRs)} (${fmtPct(strat.pnlPct)})</div>` : `<div class="dim" style="font-size:10.5px;">Add Avg ₹ below</div>`}
          </div>
        </div>

        <div class="opt-verify-box">
          <div class="opt-meta-line">
            ${feedMiniBadge(feedStatus, feedTime)}
            <span>Kite: <strong>${esc(String(copyCode || '').replace(/\s+/g, ''))}</strong></span>
            ${bidAskStr ? `<span>${esc(bidAskStr)}</span>` : ''}
            <span>Qty: <strong>${lotSize}</strong></span>
          </div>
          ${strat ? `
            <div class="levels-4">
              <div class="lvl"><div class="ll">${strat.hasAvg ? 'Avg Entry' : 'LTP Ref'}</div><div class="lv sky">${fmtPrice(strat.basis)}</div></div>
              <div class="lvl"><div class="ll">${strat.trailSl > strat.hardSl ? 'Trail SL' : 'Hard SL'}</div><div class="lv dn">${fmtPrice(strat.slTrigger)}</div><div class="lp">Lim ${fmtPrice(strat.slLimit)}</div></div>
              <div class="lvl"><div class="ll">Target 1</div><div class="lv up">${fmtPrice(strat.t1)}</div><div class="lp">${pin.kind === 'OPTION' ? '+30% Book 50%' : '1.65R'}</div></div>
              <div class="lvl"><div class="ll">Target 2</div><div class="lv up">${fmtPrice(strat.t2)}</div><div class="lp">${pin.kind === 'OPTION' ? '+55% Runner' : '2.65R'}</div></div>
            </div>
            <div class="muted" style="font-size:11px;">${esc(strat.note)}</div>
          ` : `<div class="amber" style="font-size:11px;">Live quote not loaded yet — tap Sync to fetch directly from Angel One.</div>`}
        </div>

        <div class="pick-actions" style="align-items:center;">
          <input class="lookup-mini mono" style="width:82px;" type="number" step="0.05" placeholder="Avg ₹" value="${pin.avgEntry ?? ''}" data-pin-avg="${esc(pin.id)}" />
          <input class="lookup-mini mono" style="width:68px;" type="number" step="1" placeholder="Qty" value="${pin.qty ?? ''}" data-pin-qty="${esc(pin.id)}" />
          <button class="btn-xs primary" data-pin-save="${esc(pin.id)}">Save</button>
          <button class="btn-xs" data-pin-sync="${esc(pin.sym)}" data-pin-tok="${esc(pin.contractToken || '')}">↻</button>
          <button class="btn-xs" data-chart="${esc(pin.sym)}">Chart</button>
          <button class="btn-xs btn-bad" data-pin-rm="${esc(pin.id)}">Unpin</button>
        </div>
      </article>`;
  }).join('');

  if (snapshotDirty) savePinned();

  grid.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy, b.dataset.lbl, b));
  grid.querySelectorAll('[data-pin-save]').forEach(b => b.onclick = () => {
    const id = b.dataset.pinSave;
    const pin = STATE.pinned.find(p => p.id === id);
    if (!pin) return;
    const avg = Number(grid.querySelector(`[data-pin-avg="${id}"]`)?.value);
    const qty = Number(grid.querySelector(`[data-pin-qty="${id}"]`)?.value);
    pin.avgEntry = Number.isFinite(avg) && avg > 0 ? avg : null;
    pin.qty = Number.isFinite(qty) && qty > 0 ? qty : pin.qty;
    savePinned();
    renderPinnedSection();
    toast(`Updated ${pin.sym} Avg/Qty!`);
  });
  grid.querySelectorAll('[data-pin-sync]').forEach(b => b.onclick = () => syncSingleSymbol(b.dataset.pinSync, b.dataset.pinTok || null));
  grid.querySelectorAll('[data-pin-rm]').forEach(b => b.onclick = () => {
    STATE.pinned = STATE.pinned.filter(p => p.id !== b.dataset.pinRm);
    savePinned();
    renderPinnedSection();
    toast('Unpinned.');
  });
  grid.querySelectorAll('[data-chart]').forEach(b => b.onclick = () => openChartModal(b.dataset.chart));
}

function renderTop5Tab() {
  const top5 = getOrderedTop5();
  $('top5Meta').textContent = `${top5.length} / ${CONFIG.maxActivePicks} Picks · ${STATE.orderLocked ? 'Order Locked' : 'Auto-Sort'}`;

  const grid = $('top5Grid');
  if (!top5.length) {
    grid.innerHTML = `<div class="panel" style="grid-column:1/-1;text-align:center;padding:24px;">No picks cleared all gates yet. Check tabs 2–5 or tap <strong>↻ Rank</strong>.</div>`;
  } else {
    grid.innerHTML = top5.map((p, idx) => {
      const opt = p.opt;
      const hasOpt = Boolean(opt?.nakedReady);
      const bidAsk = opt?.hasDepth ? `Bid ₹${opt.bid} / Ask ₹${opt.ask} (${opt.buySpreadPct}%)` : (hasOpt ? `No depth (${opt.feedStatus})` : '');
      return `
        <article class="pick-card">
          <div class="pick-head">
            <div class="pick-left">
              <div class="pick-badges">
                <span class="badge b-neutral">#${idx + 1}</span>
                ${sideBadge(p.dir, p.dirReason)}
                ${verdictBadge(p.verdict)}
              </div>
              <div class="pick-sym">${esc(p.sym)}</div>
              <div class="pick-sub">${esc(p.sector)} · ${esc(p.dirReason || '')} · Alpha <span class="${p.alpha >= 0 ? 'up' : 'dn'}">${fmtPct(p.alpha)}</span></div>
            </div>
            <div class="pick-right">
              <div class="pick-ltp">${fmtPrice(p.ltp)}</div>
              <div class="mono ${p.pct >= 0 ? 'up' : 'dn'}" style="font-size:11.5px;">${fmtPct(p.pct)}</div>
              <div class="dim" style="font-size:10px;">Surety <strong style="color:var(--text);">${p.surety}%</strong></div>
            </div>
          </div>

          <div class="opt-verify-box">
            <div class="opt-verify-head">
              <div class="opt-sym-wrap">
                <span class="opt-sym">${esc(hasOpt ? `${opt.strike} ${opt.optType} · ${opt.angelBuy}` : (opt?.angelBuy || `${p.sym} OPT`))}</span>
                ${opt ? `<button class="btn-xs btn-ok copy-inline" data-copy="${esc(opt.kiteBuy)}" data-lbl="Kite" title="Copy exact zero-space Zerodha Kite symbol">📋 Copy</button>` : ''}
                ${p.sym === 'BSE' ? `<span class="badge b-warn">Pick NFO</span>` : ''}
              </div>
              <span class="opt-ltp-big ${hasOpt ? (opt.optPct >= 0 ? 'up' : 'dn') : 'amber'}">${hasOpt ? fmtPrice(opt.ltp) : 'Sync Opt'}</span>
            </div>
            <div class="opt-meta-line">
              ${hasOpt ? feedMiniBadge(opt.feedStatus, opt.exchFeedTime) : '<span class="badge b-warn">NO OPT QUOTE</span>'}
              ${opt ? `<span>Kite: <strong>${esc(opt.kiteBuy)}</strong></span>` : ''}
              ${bidAsk ? `<span>${esc(bidAsk)}</span>` : ''}
              ${hasOpt ? `<span>Lots: <strong>${p.nakedLots}</strong> (${fmtRs(p.nakedPremUsed)})</span>` : ''}
            </div>
            ${hasOpt ? `
              <div class="levels-4">
                <div class="lvl"><div class="ll">Opt Entry</div><div class="lv sky">${fmtPrice(opt.entry)}</div><div class="lp">Ask / LTP</div></div>
                <div class="lvl"><div class="ll">Opt SL</div><div class="lv dn">${fmtPrice(opt.slTrigger)}</div><div class="lp">${opt.slPct}% (Lim ${opt.slLimit})</div></div>
                <div class="lvl"><div class="ll">Opt T1</div><div class="lv up">${fmtPrice(opt.t1)}</div><div class="lp">+${opt.t1Pct}% (50%)</div></div>
                <div class="lvl"><div class="ll">Opt T2</div><div class="lv up">${fmtPrice(opt.t2)}</div><div class="lp">+${opt.t2Pct}% (R:R ${opt.nakedRR})</div></div>
              </div>
            ` : `<div class="muted" style="font-size:11px;">Tap ↻ Sync below to fetch live Angel One option LTP, Bid/Ask &amp; SL/T1/T2.</div>`}
          </div>

          <div class="spot-ref-row">
            <span><strong>SPOT</strong> ${fmtPrice(p.ltp)}</span>
            <span>TRG ${fmtPrice(p.plan.trigger)}</span>
            <span class="dn">SL ${fmtPrice(p.plan.sl)}</span>
            <span class="up">T1 ${fmtPrice(p.plan.t1)}</span>
          </div>

          <div class="pick-actions">
            ${opt ? `<button class="btn-xs btn-ok" data-copy="${esc(opt.kiteBuy)}" data-lbl="Kite">📋 Copy Kite</button>` : ''}
            ${opt ? `<button class="btn-xs" data-copy="${esc(opt.angelBuy)}" data-lbl="Angel">Copy Angel</button>` : ''}
            <button class="btn-xs primary" data-pin-quick="${esc(p.sym)}">📌 Pin</button>
            <button class="btn-xs" data-chart="${esc(p.sym)}">Chart</button>
            <button class="btn-xs" data-sync-one="${esc(p.sym)}">↻</button>
          </div>
        </article>`;
    }).join('');
  }

  // Full F&O table (always populated, with unmistakable inline Copy on every row!)
  const list = getOrderedItems(STATE.scan?.items || []);
  $('allFnoCount').textContent = `${list.length} stocks`;
  $('allFnoBody').innerHTML = list.slice(0, 80).map(x => `
    <tr>
      <td><strong>${esc(x.sym)}</strong> ${sideBadge(x.dir, x.dirReason)}</td>
      <td class="num">${fmtPrice(x.ltp)}</td>
      <td class="num ${x.pct >= 0 ? 'up' : 'dn'}">${fmtPct(x.pct)}</td>
      <td class="mono">${esc(x.opt?.angelBuy || '—')} ${x.opt ? `<button class="btn-xs btn-ok copy-inline" data-copy="${esc(x.opt.kiteBuy)}" data-lbl="Kite" title="Copy exact zero-space Kite code">📋 Copy</button>` : ''}${x.sym === 'BSE' ? ' <span class="badge b-warn">NFO</span>' : ''}</td>
      <td class="num"><strong>${x.opt?.nakedReady ? fmtPrice(x.opt.ltp) : '—'}</strong></td>
      <td class="mono">${x.opt?.nakedReady ? `<span class="dn">${x.opt.slTrigger}</span> / <span class="up">${x.opt.t1}</span> / <span class="up">${x.opt.t2}</span>` : '—'}</td>
      <td>${x.opt?.nakedReady ? feedMiniBadge(x.opt.feedStatus, x.opt.exchFeedTime) : `<button class="btn-xs" data-sync-one="${esc(x.sym)}">Sync Opt</button>`}</td>
      <td class="num"><strong>${x.surety}%</strong></td>
      <td>${verdictBadge(x.verdict)}</td>
      <td><button class="btn-xs" data-pin-quick="${esc(x.sym)}">📌</button> <button class="btn-xs" data-chart="${esc(x.sym)}">Chart</button></td>
    </tr>`).join('');

  bindCardAndRowActions(document.getElementById('tab-top5'));
}

function renderFuturesTab() {
  const list = getOrderedItems(STATE.scan?.items || []).filter(x => x.future);

  $('futuresBody').innerHTML = list.length ? list.map(x => {
    const f = x.future;
    return `
      <tr>
        <td><strong>${esc(x.sym)}</strong> ${sideBadge(x.dir, x.dirReason)}</td>
        <td class="mono">${esc(f.symbol)} <button class="btn-xs btn-ok copy-inline" data-copy="${esc(f.symbol)}" data-lbl="Fut">📋 Copy</button></td>
        <td class="num"><strong>${fmtPrice(f.ltp)}</strong></td>
        <td>${f.hasLiveFut ? feedMiniBadge(f.feedStatus, f.exchFeedTime) : '<span class="badge b-warn">SPOT REF</span>'}</td>
        <td class="num">${fmtPct(f.basisPct)}</td>
        <td class="num">${f.lotSize}</td>
        <td class="num">${fmtRs(f.estMargin)}</td>
        <td class="num dn">${fmtPrice(f.futSl)}</td>
        <td class="num up">${fmtPrice(f.futT1)}</td>
        <td class="num up">${fmtPrice(f.futT2)}</td>
        <td class="num"><strong>${x.surety}%</strong></td>
        <td>${verdictBadge(x.verdict)}</td>
        <td><button class="btn-xs" data-pin-fut="${esc(x.sym)}">📌</button> <button class="btn-xs" data-chart="${esc(x.sym)}">Chart</button></td>
      </tr>`;
  }).join('') : '<tr><td colspan="13" class="muted" style="text-align:center;padding:20px;">No FUTSTK contracts loaded yet.</td></tr>';

  bindCardAndRowActions(document.getElementById('tab-futures'));
}

function renderHedgeTab() {
  const list = getOrderedItems(STATE.scan?.items || []).filter(x => x.opt);

  $('hedgeBody').innerHTML = list.length ? list.map(x => {
    const o = x.opt;
    return `
      <tr>
        <td><strong>${esc(x.sym)}</strong> ${sideBadge(x.dir, x.dirReason)}</td>
        <td class="num">${fmtPrice(x.ltp)}</td>
        <td class="mono">${esc(o.label)} <button class="btn-xs btn-ok copy-inline" data-copy="${esc(o.kiteBuy)}" data-lbl="Buy Leg">📋</button> / ${esc(o.sellLabel)} <button class="btn-xs copy-inline" data-copy="${esc(o.kiteSell)}" data-lbl="Sell Leg">📋</button></td>
        <td class="mono">${o.nakedReady ? fmtPrice(o.ltp) : '—'} / ${o.sellLtp ? fmtPrice(o.sellLtp) : '—'}</td>
        <td class="num"><strong>${o.hedgeReady ? fmtPrice(o.netDebit) : `<button class="btn-xs" data-sync-one="${esc(x.sym)}">Sync</button>`}</strong></td>
        <td class="num up">${o.hedgeReady ? fmtPrice(o.maxProfitPerUnit) : '—'}</td>
        <td class="mono">${o.hedgeReady ? `<span class="dn">${fmtPrice(o.spreadSl)}</span> / <span class="up">${fmtPrice(o.spreadT1)}</span>` : '—'}</td>
        <td class="num">${o.spreadBreakeven ? fmtPrice(o.spreadBreakeven) : '—'}</td>
        <td class="num">${x.hedgeLots}</td>
        <td class="num"><strong>${x.surety}%</strong></td>
        <td>${verdictBadge(x.verdict)}</td>
        <td><button class="btn-xs" data-pin-quick="${esc(x.sym)}">📌</button> <button class="btn-xs" data-chart="${esc(x.sym)}">Chart</button></td>
      </tr>`;
  }).join('') : '<tr><td colspan="12" class="muted" style="text-align:center;padding:20px;">No spreads loaded yet.</td></tr>';

  bindCardAndRowActions(document.getElementById('tab-hedge'));
}

function renderBtstFnoTab() {
  const vix = STATE.regime?.vix;
  const hold = STATE.scan?.summary?.holdInfo;
  const budget = STATE.btstBudget || CONFIG.btstDefaultBudget;
  const budgetLbl = `₹${Math.round(budget / 1000)}k`;

  const banner = $('btstThetaBanner');
  if (banner && hold) {
    banner.className = `banner ${hold.isWeekend ? 'warn' : 'ok'}`;
    banner.innerHTML = hold.isWeekend
      ? `<span><strong>${esc(hold.label)} — ~${hold.effectiveThetaDays}× OPTION THETA!</strong> Never hold naked options blindly over the weekend. Strictly <strong>1 lot ≤ ${budgetLbl}</strong>: prefer <strong>1-Lot Debit Spread (~72% theta hedged)</strong> or <strong>Zero-Theta Cash</strong>.</span>`
      : `<span><strong>${esc(hold.label)}</strong> · Normal ~1.0× overnight theta. Strictly <strong>1 lot ≤ ${budgetLbl}</strong>. Strong closes (≥70%) only; exit 09:20–10:15 IST.</span>`;
  }

  $('btstFnoGate').textContent = vix !== null ? `VIX ${vix.toFixed(2)} (${vix > CONFIG.vixBtstBlock ? 'HIGH — Cash/Spread' : 'OK'})` : 'VIX —';
  $('btstFnoGate').className = `badge ${vix !== null && vix > CONFIG.vixBtstBlock ? 'b-bad' : 'b-ok'}`;

  const top5 = STATE.scan?.btstTop5 || [];
  $('btstTop5Meta').textContent = `${top5.length} / 5 Picks · Cap ${budgetLbl} · 1 Lot Max`;

  const grid = $('btstTop5Grid');
  if (!top5.length) {
    grid.innerHTML = `<div class="panel" style="grid-column:1/-1;text-align:center;padding:22px;">No BTST setups cleared filters yet. Check the table below or adjust BTST cap.</div>`;
  } else {
    grid.innerHTML = top5.map((p, idx) => {
      const b = p.btstPlan;
      const isSpread = b.vehicle === 'SPREAD';
      const isOpt = b.vehicle === 'OPTION';
      const isCash = b.vehicle === 'CASH';
      const vehCls = isCash ? 'b-info' : isSpread ? 'b-ok' : 'b-warn';
      const hasFeed = !isCash && p.opt?.nakedReady;
      const bidAsk = hasFeed && p.opt?.hasDepth ? `Bid ₹${p.opt.bid} / Ask ₹${p.opt.ask} (${p.opt.buySpreadPct}%)` : '';
      const thetaMsg = isCash
        ? `<strong>0% Theta Decay</strong> · Hold ${b.holdDays}d · Break-even gap: <strong>0.00%</strong>`
        : isSpread
          ? `Est Theta: <strong>-₹${b.thetaRs.toLocaleString('en-IN')}</strong> (${b.thetaSavedPct}% hedged vs naked -₹${b.nakedThetaRs.toLocaleString('en-IN')}) · BE Gap: <strong>+${b.beGapPct}%</strong>`
          : `Est Theta: <strong>-₹${b.thetaRs.toLocaleString('en-IN')}</strong> (${b.holdDays}d hold) · BE Gap: <strong>+${b.beGapPct}%</strong>`;
      return `
        <article class="pick-card">
          <div class="pick-head">
            <div class="pick-left">
              <div class="pick-badges">
                <span class="badge b-neutral">#${idx + 1}</span>
                ${sideBadge(p.dir, p.dirReason)}
                ${verdictBadge(b.verdict)}
                <span class="badge ${vehCls}">${esc(b.vehicleLabel)}</span>
              </div>
              <div class="pick-sym">${esc(p.sym)}</div>
              <div class="pick-sub">${esc(p.sector)} · Close Pos <strong>${p.closePos}%</strong> · ${b.fitsBudget ? `<span class="up">✓ Fits ${budgetLbl}</span>` : `<span class="dn">Over ${budgetLbl}</span>`}</div>
            </div>
            <div class="pick-right">
              <div class="pick-ltp">${fmtPrice(p.ltp)}</div>
              <div class="mono ${p.pct >= 0 ? 'up' : 'dn'}" style="font-size:11.5px;">${fmtPct(p.pct)}</div>
              <div class="dim" style="font-size:10px;">BTST <strong style="color:var(--text);">${b.score}</strong></div>
            </div>
          </div>

          <div class="opt-verify-box">
            <div class="opt-verify-head">
              <div class="opt-sym-wrap">
                <span class="opt-sym">${esc(b.contract)}</span>
                ${isSpread
                  ? `<button class="btn-xs btn-ok copy-inline" data-copy="${esc(b.kiteBuy)}" data-lbl="Buy Leg">📋 Buy</button><button class="btn-xs copy-inline" data-copy="${esc(b.kiteSell)}" data-lbl="Sell Leg">📋 Sell</button>`
                  : `<button class="btn-xs btn-ok copy-inline" data-copy="${esc(b.kiteBuy)}" data-lbl="Kite">📋 Copy</button>`}
                ${p.sym === 'BSE' && !isCash ? `<span class="badge b-warn">Pick NFO</span>` : ''}
              </div>
              <span class="opt-ltp-big sky">${fmtPrice(b.ltp)}</span>
            </div>
            <div class="opt-meta-line">
              ${hasFeed ? feedMiniBadge(p.opt.feedStatus, p.opt.exchFeedTime) : '<span class="badge b-info">ZERO THETA</span>'}
              <span>${isCash ? `Qty: <strong>${b.qty} sh</strong>` : `<strong>1 Lot</strong> (${b.qty})`} · Cost: <strong>${fmtRs(b.cost)}</strong></span>
              ${bidAsk ? `<span>${esc(bidAsk)}</span>` : ''}
            </div>
            ${!isCash ? `<div class="opt-meta-line"><span>Kite: <strong>${esc(b.kiteBuy)}</strong>${isSpread ? ` / <strong>${esc(b.kiteSell)}</strong>` : ''}</span></div>` : ''}
            <div class="theta-strip ${isCash || isSpread ? 'safe' : ''}">${thetaMsg}</div>
            <div class="levels-4">
              <div class="lvl"><div class="ll">${isSpread ? 'Net Debit' : 'BTST Entry'}</div><div class="lv sky">${fmtPrice(b.entry)}</div><div class="lp">${isCash ? 'Spot Ref' : '1 Lot Only'}</div></div>
              <div class="lvl"><div class="ll">Hard SL</div><div class="lv dn">${fmtPrice(b.slTrigger)}</div><div class="lp">${b.slPct}% (Lim ${b.slLimit})</div></div>
              <div class="lvl"><div class="ll">Target 1</div><div class="lv up">${fmtPrice(b.t1)}</div><div class="lp">+${b.t1Pct}% (Gap)</div></div>
              <div class="lvl"><div class="ll">Target 2</div><div class="lv up">${fmtPrice(b.t2)}</div><div class="lp">+${b.t2Pct}% (R:R ${b.rr})</div></div>
            </div>
          </div>

          <div class="spot-ref-row">
            <span><strong>SPOT</strong> ${fmtPrice(p.ltp)}</span>
            <span>TRG ${fmtPrice(p.plan.trigger)}</span>
            <span class="dn">SL ${fmtPrice(p.plan.sl)}</span>
            <span class="up">T1 ${fmtPrice(p.plan.t1)}</span>
          </div>
          <div class="dim" style="font-size:10.5px;line-height:1.35;">${esc(b.exitRule)}${b.why.length ? ` · ${esc(b.why.join(' · '))}` : ''}</div>

          <div class="pick-actions">
            <button class="btn-xs btn-ok" data-copy="${esc(b.kiteBuy)}" data-lbl="Kite">${isSpread ? '📋 Copy Buy' : '📋 Copy Kite'}</button>
            ${isSpread ? `<button class="btn-xs" data-copy="${esc(b.kiteSell)}" data-lbl="Sell Leg">Copy Sell</button>` : (!isCash ? `<button class="btn-xs" data-copy="${esc(b.angelBuy)}" data-lbl="Angel">Copy Angel</button>` : '')}
            <button class="btn-xs primary" ${isCash ? `data-pin-cash="${esc(p.sym)}"` : `data-pin-quick="${esc(p.sym)}"`}>📌 Pin</button>
            <button class="btn-xs" data-chart="${esc(p.sym)}">Chart</button>
            <button class="btn-xs" data-sync-one="${esc(p.sym)}">↻</button>
          </div>
        </article>`;
    }).join('');
  }

  const list = getOrderedItems(STATE.scan?.btstList || []);
  $('btstTableCount').textContent = `${list.length} setups · Cap ${budgetLbl}`;
  $('btstFnoBody').innerHTML = list.slice(0, 60).map(x => {
    const b = x.btstPlan;
    const isSpread = b.vehicle === 'SPREAD';
    const isCash = b.vehicle === 'CASH';
    return `
      <tr>
        <td><strong>${esc(x.sym)}</strong> ${sideBadge(x.dir, x.dirReason)}</td>
        <td class="num">${fmtPrice(x.ltp)}</td>
        <td class="num ${x.pct >= 0 ? 'up' : 'dn'}">${fmtPct(x.pct)}</td>
        <td class="num">${x.closePos}%</td>
        <td><span class="badge ${isCash ? 'b-info' : isSpread ? 'b-ok' : 'b-warn'}">${esc(b.vehicle)}</span></td>
        <td class="mono">${esc(b.contract)} ${isSpread
          ? `<button class="btn-xs btn-ok copy-inline" data-copy="${esc(b.kiteBuy)}" data-lbl="Buy Leg">📋B</button> <button class="btn-xs copy-inline" data-copy="${esc(b.kiteSell)}" data-lbl="Sell Leg">📋S</button>`
          : `<button class="btn-xs btn-ok copy-inline" data-copy="${esc(b.kiteBuy)}" data-lbl="Kite">📋 Copy</button>`}</td>
        <td class="num"><strong>${fmtPrice(b.entry)}</strong></td>
        <td class="num ${b.fitsBudget ? 'up' : 'dn'}">${fmtRs(b.cost)}</td>
        <td class="num ${isCash ? 'up' : isSpread ? 'amber' : 'dn'}">${isCash ? '₹0' : `-₹${b.thetaRs.toLocaleString('en-IN')}`}</td>
        <td class="num">${isCash ? '0%' : `+${b.beGapPct}%`}</td>
        <td class="mono"><span class="dn">${b.slTrigger}</span> / <span class="up">${b.t1}</span> / <span class="up">${b.t2}</span></td>
        <td class="num"><strong>${b.score}</strong></td>
        <td>${verdictBadge(b.verdict)}</td>
        <td><button class="btn-xs" ${isCash ? `data-pin-cash="${esc(x.sym)}"` : `data-pin-quick="${esc(x.sym)}"`}>📌</button> <button class="btn-xs" data-chart="${esc(x.sym)}">Chart</button></td>
      </tr>`;
  }).join('');

  bindCardAndRowActions(document.getElementById('tab-btst-fno'));
}

function renderCashTab() {
  const base = STATE.cashMode === 'btst'
    ? (STATE.scan?.btstList || []).filter(x => x.dir === 'LONG')
    : (STATE.scan?.items || []);
  const list = getOrderedItems(base);
  const bCap = `₹${Math.round((STATE.btstBudget || CONFIG.btstDefaultBudget) / 1000)}k`;
  $('cashCount').textContent = STATE.cashMode === 'btst' ? `${list.length} LONG CNC setups` : `${list.length} stocks`;

  if (STATE.cashMode === 'btst') {
    $('cashHead').innerHTML = `<tr><th>Symbol</th><th>Sector</th><th class="num">LTP ₹</th><th class="num">%</th><th class="num">Close Pos</th><th>Coil</th><th class="num">Qty (≤${bCap})</th><th class="num">Cost ₹</th><th class="num">SL</th><th class="num">T1</th><th class="num">T2</th><th class="num">Score</th><th>Verdict</th><th></th></tr>`;
    $('cashBody').innerHTML = list.slice(0, 120).map(x => {
      const cashVerdict = x.isCircuit || x.btstScore < 55 ? 'AVOID' : (x.btstScore >= 70 && x.closePos >= 70 ? 'CASH BTST' : 'WATCH');
      return `
      <tr>
        <td><strong>${esc(x.sym)}</strong> <button class="btn-xs copy-inline" data-copy="${esc(x.sym)}" data-lbl="Sym">📋</button></td>
        <td class="muted">${esc(x.sector)}</td>
        <td class="num"><strong>${fmtPrice(x.ltp)}</strong></td>
        <td class="num ${x.pct >= 0 ? 'up' : 'dn'}">${fmtPct(x.pct)}</td>
        <td class="num">${x.closePos}%</td>
        <td><span class="badge b-neutral">${esc(x.coil.pattern)}</span></td>
        <td class="num">${x.btstPlan.cashQty}</td>
        <td class="num">${fmtRs(x.btstPlan.cashCost)}</td>
        <td class="num dn">${fmtPrice(x.plan.sl)}</td>
        <td class="num up">${fmtPrice(x.plan.t1)}</td>
        <td class="num up">${fmtPrice(x.plan.t2)}</td>
        <td class="num"><strong>${x.btstScore}</strong></td>
        <td>${verdictBadge(cashVerdict)}</td>
        <td><button class="btn-xs" data-pin-cash="${esc(x.sym)}">📌</button> <button class="btn-xs" data-chart="${esc(x.sym)}">Chart</button></td>
      </tr>`;
    }).join('');
  } else {
    $('cashHead').innerHTML = '<tr><th>Symbol</th><th>Sector</th><th class="num">LTP ₹</th><th class="num">%</th><th class="num">Alpha</th><th class="num">Trigger</th><th class="num">SL</th><th class="num">T1</th><th class="num">T2</th><th class="num">Qty</th><th class="num">Capital</th><th>Verdict</th><th></th></tr>';
    $('cashBody').innerHTML = list.slice(0, 120).map(x => `
      <tr>
        <td><strong>${esc(x.sym)}</strong> <button class="btn-xs copy-inline" data-copy="${esc(x.sym)}" data-lbl="Sym">📋</button></td>
        <td class="muted">${esc(x.sector)}</td>
        <td class="num"><strong>${fmtPrice(x.ltp)}</strong></td>
        <td class="num ${x.pct >= 0 ? 'up' : 'dn'}">${fmtPct(x.pct)}</td>
        <td class="num ${x.alpha >= 0 ? 'up' : 'dn'}">${fmtPct(x.alpha)}</td>
        <td class="num sky">${fmtPrice(x.plan.trigger)}</td>
        <td class="num dn">${fmtPrice(x.plan.sl)}</td>
        <td class="num up">${fmtPrice(x.plan.t1)}</td>
        <td class="num up">${fmtPrice(x.plan.t2)}</td>
        <td class="num">${x.cashQty}</td>
        <td class="num">${fmtRs(x.cashVal)}</td>
        <td>${verdictBadge(x.verdict)}</td>
        <td><button class="btn-xs" data-pin-cash="${esc(x.sym)}">📌</button> <button class="btn-xs" data-chart="${esc(x.sym)}">Chart</button></td>
      </tr>`).join('');
  }
  bindCardAndRowActions(document.getElementById('tab-cash'));
}

function bindCardAndRowActions(root) {
  if (!root) return;
  root.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy, b.dataset.lbl, b));
  root.querySelectorAll('[data-chart]').forEach(b => b.onclick = () => openChartModal(b.dataset.chart));
  root.querySelectorAll('[data-pin-quick]').forEach(b => b.onclick = () => pinSymbolQuick(b.dataset.pinQuick, 'OPTION'));
  root.querySelectorAll('[data-pin-fut]').forEach(b => b.onclick = () => pinSymbolQuick(b.dataset.pinFut, 'FUTURE'));
  root.querySelectorAll('[data-pin-cash]').forEach(b => b.onclick = () => pinSymbolQuick(b.dataset.pinCash, 'CASH'));
  root.querySelectorAll('[data-sync-one]').forEach(b => b.onclick = () => syncSingleSymbol(b.dataset.syncOne));
}

function openChartModal(sym) {
  STATE.chartSym = sym;
  $('chartModal').classList.add('open');
  renderChartModal();
}

function renderChartModal() {
  const item = STATE.scan?.items?.find(x => x.sym === STATE.chartSym);
  if (!item) return;
  const candles = STATE.chartTf === '5m' ? item.c5 : STATE.chartTf === '15m' ? item.c15 : item.cDay;
  $('chartModalTitle').textContent = `${item.sym} — ${STATE.chartTf} Chart`;
  $('chartModalMeta').innerHTML = `Spot <strong>${fmtPrice(item.ltp)}</strong> <span class="${item.pct >= 0 ? 'up' : 'dn'}">${fmtPct(item.pct)}</span> · VWAP <span class="sky">${fmtPrice(item.plan.vwap)}</span> · RSI(14) <strong>${item.plan.rsi14}</strong> ${item.opt?.nakedReady ? `· Opt <strong>${esc(item.opt.angelBuy)} @ ${fmtPrice(item.opt.ltp)}</strong> <button class="btn-xs btn-ok copy-inline" data-copy="${esc(item.opt.kiteBuy)}" data-lbl="Kite">📋 Copy</button>` : ''}`;
  $('chartModalMeta').querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy, b.dataset.lbl, b));
  renderCandlestickChart($('candleChart'), $('chartReadout'), candles, item.plan, STATE.chartTf);
  renderOscillatorChart($('oscChart'), candles);
  renderPayoffChart($('payoffChart'), item);
  $('chartModalCoil').innerHTML = `
    <div style="font-size:12px;">
      <strong>Coil Pattern: ${esc(item.coil.pattern)}</strong> <span class="badge b-info">${item.coil.coilScore}/100</span>
      <ul style="margin:6px 0 0;padding-left:16px;color:var(--text-2);font-size:11.5px;">
        ${item.coil.reasons.map(r => `<li>${esc(r)}</li>`).join('')}
      </ul>
    </div>
  `;
}

function renderAll() {
  renderHeader();
  renderPinnedSection();
  renderTop5Tab();
  renderFuturesTab();
  renderHedgeTab();
  renderBtstFnoTab();
  renderCashTab();
  if ($('chartModal').classList.contains('open')) renderChartModal();
}

function switchTab(id) {
  STATE.activeTab = id;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === id));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('active', p.id === id));
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach(b => b.onclick = () => switchTab(b.dataset.tab));
  $('btnLockOrder').onclick = () => {
    STATE.orderLocked = !STATE.orderLocked;
    if (STATE.orderLocked && STATE.scan) {
      STATE.lockedTop5 = STATE.scan.top5.map(x => x.sym);
      STATE.lockedAll = STATE.scan.items.map(x => x.sym);
    }
    savePrefs();
    renderAll();
    toast(STATE.orderLocked ? 'Order LOCKED — cards stay fixed in place!' : 'Auto-Sort enabled.');
  };
  $('btnResortNow').onclick = () => {
    recompute(true);
    renderAll();
    toast('Re-ranked all tabs by live Surety!');
  };
  $('btnLookupPin').onclick = pinFromInput;
  $('inpLookupCode').addEventListener('keydown', e => { if (e.key === 'Enter') pinFromInput(); });
  $('btnSyncPinned').onclick = async () => {
    for (const p of STATE.pinned) await syncSingleSymbol(p.sym, p.contractToken || null);
  };
  $('btnSyncFut').onclick = async () => {
    if (STATE.isDemo) { toast('Connect Live Worker first.'); return; }
    const syms = STATE.scan.items.slice(0, 25).map(x => x.sym);
    toast('Syncing live Futures quotes...');
    await fetchDerivativesForSymbols(syms, true, false);
    recompute(false); renderFuturesTab(); toast('Top 25 Futures synced!');
  };
  $('btnSyncHedge').onclick = async () => {
    if (STATE.isDemo) { toast('Connect Live Worker first.'); return; }
    const syms = STATE.scan.items.slice(0, 20).map(x => x.sym);
    toast('Syncing live Option Spread quotes...');
    await fetchDerivativesForSymbols(syms, false, true);
    recompute(false); renderHedgeTab(); toast('Top 20 Spreads synced!');
  };

  $('selCapital').onchange = e => { STATE.capital = Number(e.target.value) || CONFIG.defaultCapital; savePrefs(); recompute(false); renderAll(); };
  $('selRisk').onchange = e => { STATE.riskPct = Number(e.target.value) || CONFIG.defaultRiskPct; savePrefs(); recompute(false); renderAll(); };
  $('selBtstBudget').onchange = e => { STATE.btstBudget = Number(e.target.value) || CONFIG.btstDefaultBudget; savePrefs(); recompute(false); renderAll(); toast(`BTST Cap set to ₹${Math.round(STATE.btstBudget / 1000)}k (1 lot max)`); };
  $('selSignalMode').onchange = e => { STATE.signalMode = e.target.value; savePrefs(); recompute(true); renderAll(); };

  document.querySelectorAll('[data-cashmode]').forEach(b => b.onclick = () => {
    STATE.cashMode = b.dataset.cashmode;
    document.querySelectorAll('[data-cashmode]').forEach(x => x.classList.toggle('active', x === b));
    renderCashTab();
  });
  document.querySelectorAll('[data-tf]').forEach(b => b.onclick = () => {
    STATE.chartTf = b.dataset.tf;
    document.querySelectorAll('[data-tf]').forEach(x => x.classList.toggle('active', x === b));
    renderChartModal();
  });
  $('btnCloseChart').onclick = () => $('chartModal').classList.remove('open');

  $('btnSettings').onclick = () => $('connectModal').classList.add('open');
  $('btnCloseModal').onclick = () => $('connectModal').classList.remove('open');
  $('btnSaveConnect').onclick = connectAndSyncLive;
  $('btnForgetAuth').onclick = () => {
    try { localStorage.removeItem(STORAGE_KEYS.devicePass); sessionStorage.removeItem(STORAGE_KEYS.sessionPass); } catch {}
    STATE.appPass = ''; $('inAppPass').value = '';
    if (STATE.pollTimer) { clearInterval(STATE.pollTimer); STATE.pollTimer = null; }
    loadDemoMode(); toast('Saved APP_PASS cleared.');
  };
  $('btnUseDemo').onclick = () => { loadDemoMode(); $('connectModal').classList.remove('open'); };

  $('btnPushWatchlist').onclick = async () => {
    if (STATE.isDemo) { toast('Connect Live Worker first to sync 24/7 Telegram alerts.'); $('connectModal').classList.add('open'); return; }
    const merged = [...STATE.pinned.map(p => p.sym), ...getOrderedTop5().map(x => x.sym)];
    const uniqueSyms = [...new Set(merged)].slice(0, 10);
    const items = uniqueSyms.map(sym => {
      const it = STATE.scan.items.find(x => x.sym === sym);
      return it ? { sym: it.sym, token: STATE.master?.eqBySym?.[it.sym]?.token, optSymbol: it.opt?.angelBuy || null, trigger: it.plan.trigger, sl: it.plan.sl, t1: it.plan.t1, dir: it.dir } : null;
    }).filter(Boolean);
    try {
      await api.syncWatchlist(items);
      toast(`Synced ${items.length} picks to 24/7 Worker alerts!`);
    } catch (err) { toast(`Alert sync: ${err.message}`); }
  };
}

function boot() {
  loadLocalPrefs();
  $('inWorkerUrl').value = STATE.workerUrl;
  $('inAppPass').value = STATE.appPass;
  $('selCapital').value = String(STATE.capital);
  $('selRisk').value = String(STATE.riskPct);
  if ($('selBtstBudget')) $('selBtstBudget').value = String(STATE.btstBudget);
  $('selSignalMode').value = STATE.signalMode;
  $('verLabel').textContent = `v${APP_VERSION}`;
  bindEvents();
  loadDemoMode();
  if (STATE.workerUrl && STATE.appPass) {
    toast('Auto-connecting to live Angel One feed...');
    connectAndSyncLive().then(() => {
      if (STATE.isDemo) $('connectModal').classList.add('open');
    }).catch(() => {});
  }
}

boot();
