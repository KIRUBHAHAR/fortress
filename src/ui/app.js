/**
 * Fortress v13.0 — ASTRA + Omni Interactive Dashboard Controller
 * Fresh-portfolio default (0 open positions), max 3 sector-diversified picks,
 * live Angel One SmartAPI via private read-only Cloudflare Worker (or clearly marked DEMO preview).
 */
import { APP_VERSION, CONFIG, REAL_CASE_STUDIES } from '../core/config.js';
import { getActiveNseMonthlyExpiry, getMarketPhase, isMarketOpen, nowIstParts } from '../core/calendar.js';
import { calcEquityCharges, calcFutureCharges, calcOptionCharges } from '../core/charges.js';
import { FortressApiClient, indexScripMaster } from '../core/angelOne.js';
import { evaluateRegime, scanUniverse } from '../core/scanner.js';
import { buildLocalAgentBrief, buildLlmPromptPayload, buildVehicleComparison, validateLlmProposals } from '../core/agent.js';
import { buildDemoDataset } from '../core/demoData.js';
import { renderCandlestickChart, renderOscillatorChart, renderPayoffChart } from './charts.js';

const DEFAULT_WORKER_URL = 'https://fortress-bridge.kirubhahar-k.workers.dev';

const STORAGE_KEYS = {
  workerUrl: 'fortress_worker_url',
  devicePass: 'fortress_device_pass',
  sessionPass: 'fortress_session_pass',
  prefs: 'fortress_v13_prefs',
  paper: 'fortress_v13_paper_positions',
  journal: 'fortress_v13_journal'
};

const api = new FortressApiClient();

const STATE = {
  isDemo: true,
  workerUrl: DEFAULT_WORKER_URL,
  appPass: '',
  capital: CONFIG.defaultCapital,
  riskPct: CONFIG.defaultRiskPct,
  dirMode: 'AUTO',
  signalMode: 'BALANCED',
  activeTab: 'tab-top3',
  scannerMode: 'naked',
  scannerSearch: '',
  scannerFilter: 'ALL',
  chartSym: 'DIVISLAB',
  chartTf: '5m',
  master: null,
  quotesMap: new Map(),
  fetchedAtMap: new Map(),
  candles5mMap: new Map(),
  candles15mMap: new Map(),
  candlesDayMap: new Map(),
  niftyQuote: null,
  vixQuote: null,
  nifty15m: [],
  niftyFut5m: [],
  regime: null,
  scan: null,
  wallet: { state: 'UNKNOWN', cash: null }, // ASTRA rule: Unknown != ₹0
  paperPositions: [], // Fresh portfolio: starts empty!
  journal: [],
  llmResult: null,
  polling: false,
  pollTimer: null,
  lastCandleSync: 0,
  lastSyncMsg: '',
  workerHealth: null
};

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtRs = n => Number.isFinite(n) ? `₹${Math.round(n).toLocaleString('en-IN')}` : '—';
const fmtPrice = n => Number.isFinite(n) ? `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
const fmtPct = n => Number.isFinite(n) ? `${n >= 0 ? '+' : ''}${Number(n).toFixed(2)}%` : '—';

function toast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.style.display = 'none'; }, 2100);
}

function copyText(txt, label) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(txt).then(() => toast(`Copied ${label}: ${txt}`)).catch(() => toast(txt));
  } else {
    toast(`${label}: ${txt}`);
  }
}

function loadLocalPrefs() {
  try {
    // Support private one-tap bookmark URL: https://kirubhahar.github.io/fortress/#pass=YOUR_APP_PASS
    // Hash fragments are NEVER sent to GitHub servers; immediately scrub from URL bar after saving.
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
      if (p.dirMode) STATE.dirMode = p.dirMode;
      if (p.signalMode) STATE.signalMode = p.signalMode;
    }
    const paper = JSON.parse(localStorage.getItem(STORAGE_KEYS.paper) || 'null');
    if (Array.isArray(paper)) STATE.paperPositions = paper;
    const jr = JSON.parse(localStorage.getItem(STORAGE_KEYS.journal) || 'null');
    if (Array.isArray(jr)) STATE.journal = jr;
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem(STORAGE_KEYS.prefs, JSON.stringify({
      capital: STATE.capital,
      riskPct: STATE.riskPct,
      dirMode: STATE.dirMode,
      signalMode: STATE.signalMode
    }));
  } catch {}
}

function savePaper() {
  try { localStorage.setItem(STORAGE_KEYS.paper, JSON.stringify(STATE.paperPositions)); } catch {}
}

function saveJournal() {
  try { localStorage.setItem(STORAGE_KEYS.journal, JSON.stringify(STATE.journal)); } catch {}
}

function loadDemoMode() {
  const demo = buildDemoDataset();
  STATE.isDemo = true;
  STATE.master = {
    eqBySym: demo.eqBySym,
    futBySym: demo.futBySym,
    nfoBySym: demo.nfoBySym,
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
  STATE.wallet = { state: 'UNKNOWN', cash: null };
  recompute();
  renderAll();
}

function getDailyLossesCount() {
  const today = nowIstParts().isoDate;
  return STATE.journal.filter(t => t.date === today && (Number(t.netPnl) || 0) < 0).length;
}

function recompute() {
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
    dirMode: STATE.dirMode,
    signalMode: STATE.signalMode,
    dailyLosses: getDailyLossesCount()
  });
  if (STATE.scan.items.length && !STATE.scan.items.some(x => x.sym === STATE.chartSym)) {
    STATE.chartSym = STATE.scan.top3[0]?.sym || STATE.scan.items[0].sym;
  }
}

function explainConnectError(err) {
  const msg = String(err?.message || err || '');
  if (/locked|401|unauthor/i.test(msg)) {
    return 'Auth error (401 Locked): Your APP_PASS does not match the APP_PASS Secret saved in Cloudflare Worker "fortress-bridge".';
  }
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    if (window.location.protocol === 'file:') {
      return 'CORS blocked (opened from local file://): A local file sends Origin "null". Open https://kirubhahar.github.io/fortress/ instead so Cloudflare ALLOW_ORIGIN matches.';
    }
    return 'Network/CORS blocked: Verify Worker URL and ensure Cloudflare ALLOW_ORIGIN is exactly "https://kirubhahar.github.io" (lowercase, no trailing slash, no /fortress).';
  }
  if (/login paused|login failed/i.test(msg)) {
    return `Broker login error: ${msg}. Verify ANGEL_API_KEY, ANGEL_CLIENT, ANGEL_MPIN & ANGEL_TOTP_SECRET in Cloudflare Secrets (10-min cooldown after failed attempts).`;
  }
  return `Connection failed: ${msg}`;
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
      STATE.workerHealth = await api.health();
    } catch (healthErr) {
      // Only ignore 404 from older v12.1 worker; surface 401/CORS errors immediately!
      if (!/404|route not found/i.test(String(healthErr?.message || ''))) throw healthErr;
      STATE.workerHealth = null;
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
    $('connectModal').classList.remove('open');
    toast(`Connected! Indexed ${STATE.master.universe.length} F&O symbols (Futures + Options).`);
    await runLiveCycle(true);
    startLivePolling();
  } catch (err) {
    $('connectStatus').textContent = explainConnectError(err);
  }
}

async function runLiveCycle(forceCandles = false) {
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

    recompute();
    const topSyms = [...new Set([
      ...(STATE.scan?.top3 || []).map(x => x.sym),
      ...(STATE.scan?.coils || []).slice(0, 6).map(x => x.sym),
      STATE.chartSym
    ])].slice(0, CONFIG.topOptionLeaders);

    // Fetch live Option + Futures quotes for Top Leaders (sequentially, respecting rate limits)
    const nfoTokens = [];
    if (STATE.master.niftyFut?.token) nfoTokens.push(STATE.master.niftyFut.token);
    for (const sym of topSyms) {
      const f = STATE.master.futBySym[sym];
      if (f?.token) nfoTokens.push(f.token);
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
    if (nfoTokens.length) {
      const nfoQuotes = await api.fetchQuotes('NFO', nfoTokens);
      const t2 = Date.now();
      for (const q of nfoQuotes) {
        STATE.quotesMap.set(q.symbolToken, q);
        STATE.fetchedAtMap.set(q.symbolToken, t2);
      }
    }

    if (forceCandles || Date.now() - STATE.lastCandleSync > CONFIG.candleRefreshMs) {
      STATE.lastCandleSync = Date.now();
      STATE.nifty15m = await api.fetchCandles('NSE', STATE.master.niftySpotToken, 'FIFTEEN_MINUTE', 5).catch(() => []);
      if (STATE.master.niftyFut?.token) {
        STATE.niftyFut5m = await api.fetchCandles('NFO', STATE.master.niftyFut.token, 'FIVE_MINUTE', 2).catch(() => []);
      }
      for (const sym of topSyms.slice(0, 6)) {
        const eq = STATE.master.eqBySym[sym];
        if (!eq) continue;
        const [c5, c15, cDay] = await Promise.all([
          api.fetchCandles('NSE', eq.token, 'FIVE_MINUTE', 3).catch(() => []),
          api.fetchCandles('NSE', eq.token, 'FIFTEEN_MINUTE', 7).catch(() => []),
          api.fetchCandles('NSE', eq.token, 'ONE_DAY', 45).catch(() => [])
        ]);
        if (c5.length) STATE.candles5mMap.set(sym, c5);
        if (c15.length) STATE.candles15mMap.set(sym, c15);
        if (cDay.length) STATE.candlesDayMap.set(sym, cDay);
      }
    }

    STATE.lastSyncMsg = `Synced ${nseQuotes.length} quotes at ${nowIstParts().timeStr} IST`;
    recompute();
    renderAll();
  } catch (err) {
    toast(`Live sync issue: ${err.message}`);
  } finally {
    STATE.polling = false;
  }
}

function startLivePolling() {
  if (STATE.pollTimer) clearInterval(STATE.pollTimer);
  STATE.pollTimer = setInterval(() => {
    if (!STATE.isDemo && !document.hidden && isMarketOpen()) runLiveCycle(false);
  }, CONFIG.livePollMs);
}

/* ---------------- RENDERERS ---------------- */
function verdictBadge(v) {
  if (v === 'EXECUTE NOW' || v === 'BTST READY') return `<span class="badge b-ok">${esc(v)}</span>`;
  if (v === 'EXECUTE SMALL') return `<span class="badge b-info">${esc(v)}</span>`;
  if (v === 'WAIT / HOLD' || v === 'WAIT' || v === 'WATCH') return `<span class="badge b-warn">${esc(v)}</span>`;
  return `<span class="badge b-bad">${esc(v)}</span>`;
}

function renderHeader() {
  const ist = nowIstParts();
  const phase = getMarketPhase();
  const exp = getActiveNseMonthlyExpiry();
  const feedStatus = STATE.isDemo ? 'DEMO' : (STATE.regime?.niftyFresh?.status || 'WAIT');
  const feedCls = feedStatus === 'LIVE' ? 'b-ok' : feedStatus === 'EOD' || feedStatus === 'DEMO' ? 'b-info' : 'b-bad';

  $('feedBadge').className = `badge ${feedCls}`;
  $('feedBadge').textContent = feedStatus === 'DEMO' ? 'DEMO PREVIEW' : feedStatus;
  $('istClock').textContent = `${ist.timeStr} IST · ${phase.label}`;

  $('hdrNifty').textContent = STATE.niftyQuote ? `${STATE.niftyQuote.ltp.toLocaleString('en-IN', { maximumFractionDigits: 1 })}` : '—';
  const np = STATE.regime?.niftyPct;
  $('hdrNiftyPct').textContent = fmtPct(np);
  $('hdrNiftyPct').className = `mono ${np >= 0 ? 'up' : 'dn'}`;

  $('hdrVix').textContent = STATE.regime?.vix ? STATE.regime.vix.toFixed(2) : '—';
  $('hdrRegime').textContent = STATE.regime?.state || 'WAIT';
  $('hdrRegime').className = `badge ${STATE.regime?.state === 'UP' ? 'b-ok' : STATE.regime?.state === 'DOWN' ? 'b-bad' : 'b-warn'}`;
  $('hdrExpiry').textContent = `${exp.angelExp} (${exp.sessions}d)`;

  const banner = $('topBanner');
  if (STATE.isDemo) {
    banner.className = 'banner demo';
    banner.innerHTML = `
      <span><strong>DEMO / OFFLINE PREVIEW</strong> — Sample prices shown so you can explore Top 3 Picks, interactive charts, T-1 Coils, Stock Futures &amp; ASTRA+Omni agent. Connect your private Cloudflare Worker for live Angel One SmartAPI streaming.</span>
      <button class="btn-xs primary" id="bannerConnectBtn">Connect Live Worker</button>
    `;
    $('bannerConnectBtn').onclick = () => $('connectModal').classList.add('open');
  } else {
    banner.className = `banner ${isMarketOpen() ? 'ok' : 'demo'}`;
    banner.innerHTML = `
      <span><strong>${isMarketOpen() ? 'LIVE STREAM ACTIVE' : 'POST-CLOSE EOD SNAPSHOT'}</strong> · ${esc(STATE.lastSyncMsg || 'Ready')} · Active NSE Expiry: <strong>${exp.angelExp}</strong> (Republic Day adjusted) · API Rate-Limit Hits: ${api.rateLimitHits}</span>
      <button class="btn-xs" id="bannerRefreshBtn">Refresh Now</button>
    `;
    $('bannerRefreshBtn').onclick = () => runLiveCycle(true);
  }
}

function renderTop3Tab() {
  const s = STATE.scan?.summary;
  const top3 = STATE.scan?.top3 || [];
  const exp = getActiveNseMonthlyExpiry();

  $('kCap').textContent = fmtRs(STATE.capital);
  $('kCapSub').textContent = `Fresh Portfolio · ${STATE.paperPositions.length} open`;
  $('kRisk').textContent = fmtRs(s?.riskBudget || 0);
  $('kRiskSub').textContent = `${STATE.riskPct}%/trade · Breaker ${getDailyLossesCount()}/${CONFIG.dailyMaxLosses}`;
  $('kExec').textContent = `${top3.length} / ${CONFIG.maxActivePicks}`;
  $('kExecSub').textContent = `${s?.execCount || 0} passed (${s?.coilCount || 0} T-1 coils)`;
  $('kTraps').textContent = `${s?.trapCount || 0}`;
  $('kTrapsSub').textContent = `Circuits / chases / traps filtered`;

  const grid = $('top3Grid');
  if (!top3.length) {
    grid.innerHTML = `<div class="panel" style="grid-column:1/-1;text-align:center;padding:34px;">
      <div class="badge b-warn" style="margin-bottom:8px;">NO_TRADE — FAIL-CLOSED</div>
      <div class="muted">Zero setups cleared all strict risk, liquidity, anti-chase, and regime gates right now. Switch Signal Mode or check T-1 Coils.</div>
    </div>`;
  } else {
    grid.innerHTML = top3.map((p, idx) => {
      const codeAngel = p.bestVehicle === 'OPTION' ? p.opt?.angelBuy
        : p.bestVehicle === 'SPREAD' ? `${p.opt?.label} / ${p.opt?.sellLabel}`
          : p.bestVehicle === 'FUTURE' ? p.future?.symbol
            : `${p.sym}-EQ`;
      const kiteCode = p.bestVehicle === 'OPTION' || p.bestVehicle === 'SPREAD' ? (p.opt?.kiteBuy || `${p.sym}-EQ`)
        : p.bestVehicle === 'FUTURE' ? (p.future?.symbol || `${p.sym}-EQ`)
          : `${p.sym}-EQ`;
      const lotNote = p.bestVehicle === 'OPTION' ? `${p.nakedLots} lot · Prem ${fmtRs(p.nakedPremUsed)}`
        : p.bestVehicle === 'SPREAD' ? `${p.hedgeLots} lot · Debit ${fmtRs(p.hedgeCapUsed)}`
          : p.bestVehicle === 'FUTURE' ? `1 lot · Margin ~${fmtRs(p.future?.estMargin)}`
            : `${p.cashQty} sh · Value ${fmtRs(p.cashVal)}`;

      return `
      <article class="pick-card">
        <div class="pick-head">
          <div>
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:3px;">
              <span class="badge b-neutral">#${idx + 1}</span>
              <span class="badge ${p.dir === 'LONG' ? 'b-ok' : 'b-bad'}">${p.dir}</span>
              <span class="badge b-info">${p.bestVehicle}</span>
              ${verdictBadge(p.verdict)}
            </div>
            <div class="pick-sym">${esc(p.sym)}</div>
            <div class="pick-meta">${esc(p.sector)} · Coil: <strong>${esc(p.coil.pattern)}</strong> (${p.coil.coilScore}) · Alpha <span class="${p.alpha >= 0 ? 'up' : 'dn'}">${fmtPct(p.alpha)}</span></div>
          </div>
          <div class="pick-price">
            <div class="ltp">${fmtPrice(p.ltp)}</div>
            <div class="mono ${p.pct >= 0 ? 'up' : 'dn'}" style="font-size:12px;">${fmtPct(p.pct)}</div>
            <div class="dim" style="font-size:10.5px;">Surety <strong style="color:var(--text);">${p.surety}%</strong></div>
          </div>
        </div>

        <div class="levels-grid">
          <div class="lvl-cell"><div class="ll">Trigger</div><div class="lv sky">${fmtPrice(p.plan.trigger)}</div></div>
          <div class="lvl-cell"><div class="ll">Stop-Loss</div><div class="lv dn">${fmtPrice(p.plan.sl)}</div></div>
          <div class="lvl-cell"><div class="ll">Target 1</div><div class="lv up">${fmtPrice(p.plan.t1)}</div></div>
          <div class="lvl-cell"><div class="ll">Target 2</div><div class="lv up">${fmtPrice(p.plan.t2)}</div></div>
        </div>

        <div class="contract-bar">
          <div>
            <div class="dim" style="font-size:10px;text-transform:uppercase;">Angel / Kite Contract (${exp.angelExp})</div>
            <div class="mono" style="font-weight:600;">${esc(codeAngel)}</div>
            <div class="dim" style="font-size:10.5px;">${esc(lotNote)}</div>
          </div>
          <button class="btn-xs" data-copy="${esc(kiteCode)}" data-label="Kite">Copy</button>
        </div>

        <div style="font-size:11.5px;color:var(--text-2);line-height:1.4;">
          ${esc(p.coil.reasons[0])}. ${p.opt?.nakedReady ? `ATM Opt LTP <strong>${fmtPrice(p.opt.ltp)}</strong> (SL ${fmtPrice(p.opt.slTrigger)} / T1 ${fmtPrice(p.opt.t1)}, R:R ${p.opt.nakedRR}).` : ''}
        </div>

        <div class="pick-actions">
          <button class="btn-xs primary" data-chart="${esc(p.sym)}">Inspect Chart</button>
          <button class="btn-xs btn-ok" data-paper="${esc(p.sym)}">+ Paper Trade</button>
          <button class="btn-xs" data-copy="${esc(codeAngel)}" data-label="Angel">Copy Angel</button>
        </div>
      </article>`;
    }).join('');
  }

  // Omni-style comparison table for the #1 pick
  const focusItem = top3[0] || STATE.scan?.items?.[0];
  $('omniCompareTitle').textContent = focusItem ? `Vehicle Comparison (Omni-Style) — ${focusItem.sym}` : 'Vehicle Comparison';
  if (focusItem) {
    const cmp = buildVehicleComparison(focusItem);
    $('omniCompareBody').innerHTML = cmp.map(r => `
      <tr>
        <td><strong>${esc(r.vehicle)}</strong> ${r.recommended ? '<span class="badge b-ok">BEST</span>' : ''}</td>
        <td class="mono">${esc(r.label)}</td>
        <td class="num">${fmtRs(r.capitalAtRisk)}</td>
        <td class="num dn">${fmtRs(r.slRiskRs)}</td>
        <td class="num up">${fmtRs(r.targetGainRs)}</td>
        <td class="num">${esc(r.breakeven)}</td>
        <td class="num">${r.rr}</td>
        <td><span class="badge ${r.thetaRisk === 'NONE' ? 'b-ok' : r.thetaRisk === 'LOW' ? 'b-info' : 'b-warn'}">${esc(r.thetaRisk)}</span></td>
        <td class="muted">${esc(r.fitNote)}</td>
      </tr>
    `).join('');
  }

  // Bind card buttons
  grid.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy, b.dataset.label));
  grid.querySelectorAll('[data-chart]').forEach(b => b.onclick = () => {
    STATE.chartSym = b.dataset.chart;
    switchTab('tab-chart');
  });
  grid.querySelectorAll('[data-paper]').forEach(b => b.onclick = () => addPaperTrade(b.dataset.paper));
}

function renderChartTab() {
  const items = STATE.scan?.items || [];
  const sel = $('chartSymSelect');
  if (sel) {
    sel.innerHTML = items.map(x => `<option value="${esc(x.sym)}" ${x.sym === STATE.chartSym ? 'selected' : ''}>${esc(x.sym)} (${fmtPct(x.pct)})</option>`).join('');
  }
  const item = items.find(x => x.sym === STATE.chartSym) || items[0];
  if (!item) return;

  const candles = STATE.chartTf === '5m' ? item.c5 : STATE.chartTf === '15m' ? item.c15 : item.cDay;
  $('chartMeta').innerHTML = `
    <strong>${esc(item.sym)}</strong> · ${fmtPrice(item.ltp)} <span class="${item.pct >= 0 ? 'up' : 'dn'}">${fmtPct(item.pct)}</span>
    · ${verdictBadge(item.verdict)} · RSI(14): <span class="mono">${item.plan.rsi14}</span>
    · MACD Hist: <span class="mono ${item.plan.macdHist >= 0 ? 'up' : 'dn'}">${item.plan.macdHist}</span>
    · VWAP: <span class="mono sky">${fmtPrice(item.plan.vwap)}</span>
  `;
  renderCandlestickChart($('candleChart'), $('chartReadout'), candles, item.plan, STATE.chartTf);
  renderOscillatorChart($('oscChart'), candles);
  renderPayoffChart($('payoffChart'), item);

  const cmp = buildVehicleComparison(item);
  $('chartVehicleSummary').innerHTML = cmp.map(r => `
    <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border);font-size:11.5px;">
      <span><strong>${esc(r.vehicle)}</strong> ${r.recommended ? '<span class="badge b-ok">REC</span>' : ''}</span>
      <span class="mono">Cap ${fmtRs(r.capitalAtRisk)} · SL <span class="dn">${fmtRs(r.slRiskRs)}</span> · T1 <span class="up">${fmtRs(r.targetGainRs)}</span></span>
    </div>
  `).join('');

  $('chartCoilBox').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
      <strong>${esc(item.coil.pattern)}</strong>
      <span class="badge ${item.coil.coilScore >= 70 ? 'b-ok' : 'b-info'}">Score ${item.coil.coilScore}/100</span>
    </div>
    <ul class="list-clean">${item.coil.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>
    ${item.trapFlags.length ? `<div style="margin-top:8px;"><span class="badge b-bad">TRAP / RISK FLAG</span><ul class="list-clean">${item.trapFlags.map(t => `<li class="dn">${esc(t)}</li>`).join('')}</ul></div>` : ''}
  `;
}

function renderCoilsTab() {
  const coils = STATE.scan?.coils || [];
  $('coilsBody').innerHTML = coils.map(c => `
    <tr>
      <td><strong>${esc(c.sym)}</strong><div class="dim" style="font-size:10.5px;">${esc(c.sector)}</div></td>
      <td class="num">${fmtPrice(c.ltp)}</td>
      <td class="num ${c.pct >= 0 ? 'up' : 'dn'}">${fmtPct(c.pct)}</td>
      <td><span class="badge ${c.coil.isNr7 ? 'b-ok' : c.coil.volDryUp ? 'b-info' : 'b-neutral'}">${esc(c.coil.pattern)}</span></td>
      <td class="num"><strong>${c.coil.coilScore}</strong></td>
      <td class="num">${c.coil.lastRangePct ?? '—'}%</td>
      <td class="num">${c.coil.volDryRatio ?? '—'}x</td>
      <td class="num">${c.coil.rsi2 ?? '—'} / ${c.coil.ibsVal ?? '—'}</td>
      <td class="num">${c.coil.near52wPct !== null ? `${c.coil.near52wPct}%` : '—'}</td>
      <td class="muted wrap">${esc(c.coil.reasons[0])}</td>
      <td><button class="btn-xs" data-chart="${esc(c.sym)}">Chart</button></td>
    </tr>
  `).join('');

  $('coilsBody').querySelectorAll('[data-chart]').forEach(b => b.onclick = () => {
    STATE.chartSym = b.dataset.chart;
    switchTab('tab-chart');
  });

  $('caseStudiesGrid').innerHTML = REAL_CASE_STUDIES.map(cs => `
    <div class="case-card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span class="badge ${cs.severity === 'HIGH' ? 'b-bad' : cs.severity === 'INFO' ? 'b-info' : 'b-ok'}">${esc(cs.tag)}</span>
        <span class="dim mono" style="font-size:10.5px;">${esc(cs.date)}</span>
      </div>
      <h4>${esc(cs.sym)} — ${esc(cs.headline)}</h4>
      <p>${esc(cs.lesson)}</p>
    </div>
  `).join('');

  const traps = STATE.scan?.traps || [];
  $('liveTrapsBody').innerHTML = traps.length
    ? traps.map(t => `
      <tr>
        <td><strong>${esc(t.sym)}</strong></td>
        <td class="num">${fmtPrice(t.ltp)}</td>
        <td class="num ${t.pct >= 0 ? 'up' : 'dn'}">${fmtPct(t.pct)}</td>
        <td class="dn wrap">${esc(t.trapFlags.join(' · '))}</td>
        <td><span class="badge b-bad">SKIP / DO NOT CHASE</span></td>
      </tr>
    `).join('')
    : `<tr><td colspan="5" class="muted" style="text-align:center;padding:18px;">No extreme circuit / anomaly / chase traps detected in current scan.</td></tr>`;
}

function renderScannersTab() {
  const q = STATE.scannerSearch.toUpperCase();
  let list = STATE.scannerMode === 'btst' ? (STATE.scan?.btstList || []) : (STATE.scan?.items || []);
  if (q) list = list.filter(x => x.sym.includes(q) || x.sector.includes(q));
  if (STATE.scannerFilter === 'EXEC') list = list.filter(x => x.verdict === 'EXECUTE NOW' || x.verdict === 'EXECUTE SMALL' || x.btstVerdict === 'BTST READY');
  if (STATE.scannerFilter === 'NIFTY50') list = list.filter(x => x.isNifty50);

  const head = $('scannerHead');
  const body = $('scannerBody');

  if (STATE.scannerMode === 'naked') {
    head.innerHTML = '<tr><th>Symbol</th><th class="num">Spot ₹</th><th class="num">%</th><th class="num">Alpha</th><th>Option (25JAN27)</th><th class="num">Opt LTP</th><th class="num">SL / T1</th><th class="num">Spread</th><th class="num">Lots</th><th class="num">Surety</th><th>Verdict</th><th></th></tr>';
    body.innerHTML = list.map(x => `
      <tr>
        <td><strong>${esc(x.sym)}</strong> <span class="dim">${x.dir}</span></td>
        <td class="num">${fmtPrice(x.ltp)}</td>
        <td class="num ${x.pct >= 0 ? 'up' : 'dn'}">${fmtPct(x.pct)}</td>
        <td class="num ${x.alpha >= 0 ? 'up' : 'dn'}">${fmtPct(x.alpha)}</td>
        <td class="mono">${esc(x.opt?.angelBuy || '—')}</td>
        <td class="num">${x.opt?.nakedReady ? fmtPrice(x.opt.ltp) : '—'}</td>
        <td class="num">${x.opt?.nakedReady ? `${x.opt.slTrigger} / ${x.opt.t1}` : '—'}</td>
        <td class="num">${x.opt?.buySpreadPct !== null && x.opt?.buySpreadPct !== undefined ? `${x.opt.buySpreadPct}%` : '<span class="amber">N/A</span>'}</td>
        <td class="num">${x.nakedLots}</td>
        <td class="num"><strong>${x.surety}%</strong></td>
        <td>${verdictBadge(x.verdict)}</td>
        <td><button class="btn-xs" data-chart="${esc(x.sym)}">Chart</button></td>
      </tr>`).join('');
  } else if (STATE.scannerMode === 'spread') {
    head.innerHTML = '<tr><th>Symbol</th><th class="num">Spot ₹</th><th>Spread Legs</th><th class="num">Net Debit</th><th class="num">Max Profit</th><th class="num">Breakeven</th><th class="num">Lots</th><th class="num">Surety</th><th>Verdict</th></tr>';
    body.innerHTML = list.map(x => `
      <tr>
        <td><strong>${esc(x.sym)}</strong></td>
        <td class="num">${fmtPrice(x.ltp)}</td>
        <td class="mono">${x.opt?.hedgeReady ? `${esc(x.opt.label)} / ${esc(x.opt.sellLabel)}` : '—'}</td>
        <td class="num">${x.opt?.netDebit ? fmtPrice(x.opt.netDebit) : '—'}</td>
        <td class="num up">${x.opt?.maxProfitPerUnit ? fmtPrice(x.opt.maxProfitPerUnit) : '—'}</td>
        <td class="num">${x.opt?.spreadBreakeven ? fmtPrice(x.opt.spreadBreakeven) : '—'}</td>
        <td class="num">${x.hedgeLots}</td>
        <td class="num"><strong>${x.surety}%</strong></td>
        <td>${verdictBadge(x.verdict)}</td>
      </tr>`).join('');
  } else if (STATE.scannerMode === 'future') {
    head.innerHTML = '<tr><th>Symbol</th><th>Future Contract</th><th class="num">Fut LTP</th><th class="num">Basis %</th><th class="num">Lot Size</th><th class="num">Est Margin</th><th class="num">SL Risk/Lot</th><th class="num">T1</th><th>Fit</th><th></th></tr>';
    body.innerHTML = list.map(x => `
      <tr>
        <td><strong>${esc(x.sym)}</strong> <span class="dim">${x.dir}</span></td>
        <td class="mono">${esc(x.future?.symbol || '—')}</td>
        <td class="num">${x.future ? fmtPrice(x.future.ltp) : '—'}</td>
        <td class="num">${x.future ? fmtPct(x.future.basisPct) : '—'}</td>
        <td class="num">${x.future?.lotSize || '—'}</td>
        <td class="num">${x.future ? fmtRs(x.future.estMargin) : '—'}</td>
        <td class="num dn">${x.future ? fmtRs(x.future.riskPerLotRs) : '—'}</td>
        <td class="num up">${fmtPrice(x.plan.t1)}</td>
        <td>${x.future?.fitsBudget ? '<span class="badge b-ok">FITS</span>' : '<span class="badge b-warn">HIGH RISK</span>'}</td>
        <td><button class="btn-xs" data-chart="${esc(x.sym)}">Chart</button></td>
      </tr>`).join('');
  } else if (STATE.scannerMode === 'btst') {
    head.innerHTML = '<tr><th>Symbol</th><th class="num">Spot ₹</th><th class="num">%</th><th class="num">Close Pos</th><th class="num">BTST Score</th><th>SL / T1</th><th>Pref Mode</th><th>Verdict</th></tr>';
    body.innerHTML = list.map(x => `
      <tr>
        <td><strong>${esc(x.sym)}</strong></td>
        <td class="num">${fmtPrice(x.ltp)}</td>
        <td class="num ${x.pct >= 0 ? 'up' : 'dn'}">${fmtPct(x.pct)}</td>
        <td class="num">${x.closePos}%</td>
        <td class="num"><strong>${x.btstScore}</strong></td>
        <td class="mono">${fmtPrice(x.plan.sl)} / ${fmtPrice(x.plan.t1)}</td>
        <td><span class="badge b-info">${x.preferHedge ? 'SPREAD / CASH' : x.bestVehicle}</span></td>
        <td>${verdictBadge(x.btstVerdict)}</td>
      </tr>`).join('');
  } else {
    head.innerHTML = '<tr><th>Symbol</th><th>Sector</th><th class="num">Spot ₹</th><th class="num">%</th><th class="num">Trigger</th><th class="num">SL</th><th class="num">T1</th><th class="num">Qty</th><th class="num">Capital</th><th>Verdict</th></tr>';
    body.innerHTML = list.map(x => `
      <tr>
        <td><strong>${esc(x.sym)}</strong></td>
        <td class="muted">${esc(x.sector)}</td>
        <td class="num">${fmtPrice(x.ltp)}</td>
        <td class="num ${x.pct >= 0 ? 'up' : 'dn'}">${fmtPct(x.pct)}</td>
        <td class="num sky">${fmtPrice(x.plan.trigger)}</td>
        <td class="num dn">${fmtPrice(x.plan.sl)}</td>
        <td class="num up">${fmtPrice(x.plan.t1)}</td>
        <td class="num">${x.cashQty}</td>
        <td class="num">${fmtRs(x.cashVal)}</td>
        <td>${verdictBadge(x.verdict)}</td>
      </tr>`).join('');
  }

  body.querySelectorAll('[data-chart]').forEach(b => b.onclick = () => {
    STATE.chartSym = b.dataset.chart;
    switchTab('tab-chart');
  });
}

function addPaperTrade(sym) {
  const item = STATE.scan?.items?.find(x => x.sym === sym);
  if (!item) return;
  if (STATE.paperPositions.length >= CONFIG.maxActivePicks) {
    toast(`Max ${CONFIG.maxActivePicks} concurrent picks reached — close one first!`);
    return;
  }
  const code = item.bestVehicle === 'OPTION' ? (item.opt?.angelBuy || `${sym}-EQ`)
    : item.bestVehicle === 'FUTURE' ? (item.future?.symbol || `${sym}-EQ`) : `${sym}-EQ`;
  const entry = item.bestVehicle === 'OPTION' ? (item.opt?.entry || item.ltp) : item.ltp;
  const qty = item.bestVehicle === 'OPTION' ? Math.max(1, item.nakedLots) * (item.opt?.lotSize || 1)
    : item.bestVehicle === 'FUTURE' ? (item.future?.lotSize || 1) : item.cashQty;
  const sl = item.bestVehicle === 'OPTION' ? (item.opt?.slTrigger || entry * 0.78) : item.plan.sl;
  const t1 = item.bestVehicle === 'OPTION' ? (item.opt?.t1 || entry * 1.30) : item.plan.t1;

  STATE.paperPositions.unshift({
    id: String(Date.now()),
    sym,
    vehicle: item.bestVehicle,
    code,
    dir: item.dir,
    qty,
    entry,
    sl,
    t1,
    openedAt: nowIstParts().isoDate
  });
  savePaper();
  renderTop3Tab();
  renderPortfolioTab();
  toast(`Paper-traded ${code} (${qty} qty @ ${fmtPrice(entry)})`);
}

function renderPortfolioTab() {
  $('walletBadge').textContent = STATE.wallet.state === 'KNOWN' ? `WALLET: ${fmtRs(STATE.wallet.cash)}` : 'WALLET: UNKNOWN (≠ ₹0)';
  $('walletBadge').className = `badge ${STATE.wallet.state === 'KNOWN' ? 'b-ok' : 'b-warn'}`;
  $('btnResetPaper').textContent = `Reset Fresh (${STATE.paperPositions.length})`;

  const pBody = $('paperPosBody');
  if (!STATE.paperPositions.length) {
    pBody.innerHTML = '<tr><td colspan="8" class="muted" style="text-align:center;padding:24px;">Fresh Portfolio — 0 open positions. Click <strong>+ Paper Trade</strong> on any Top 3 Pick to track GTT SL/T1 &amp; simulated MTM.</td></tr>';
  } else {
    pBody.innerHTML = STATE.paperPositions.map(p => {
      const liveItem = STATE.scan?.items?.find(x => x.sym === p.sym);
      const ltp = p.vehicle === 'OPTION' ? (liveItem?.opt?.ltp || p.entry) : (liveItem?.ltp || p.entry);
      const mult = p.dir === 'SHORT' && p.vehicle !== 'OPTION' ? -1 : 1;
      const mtm = Math.round((ltp - p.entry) * p.qty * mult);
      return `
        <tr>
          <td><strong>${esc(p.sym)}</strong><div class="dim" style="font-size:10.5px;">${esc(p.vehicle)}</div></td>
          <td class="mono">${esc(p.code)}</td>
          <td class="num">${p.qty}</td>
          <td class="num">${fmtPrice(p.entry)}</td>
          <td class="num">${fmtPrice(ltp)}</td>
          <td class="num">${fmtPrice(p.sl)} / ${fmtPrice(p.t1)}</td>
          <td class="num ${mtm >= 0 ? 'up' : 'dn'}"><strong>${fmtRs(mtm)}</strong></td>
          <td><button class="btn-xs btn-bad" data-close-paper="${esc(p.id)}">Close</button></td>
        </tr>`;
    }).join('');
    pBody.querySelectorAll('[data-close-paper]').forEach(b => b.onclick = () => {
      const id = b.dataset.closePaper;
      const pos = STATE.paperPositions.find(x => x.id === id);
      if (pos) {
        const liveItem = STATE.scan?.items?.find(x => x.sym === pos.sym);
        const exit = pos.vehicle === 'OPTION' ? (liveItem?.opt?.ltp || pos.entry) : (liveItem?.ltp || pos.entry);
        const mult = pos.dir === 'SHORT' && pos.vehicle !== 'OPTION' ? -1 : 1;
        const gross = (exit - pos.entry) * pos.qty * mult;
        const chg = pos.vehicle === 'OPTION'
          ? calcOptionCharges({ buyTurnover: pos.entry * pos.qty, sellTurnover: exit * pos.qty, qty: pos.qty }).total
          : pos.vehicle === 'FUTURE'
            ? calcFutureCharges({ buyTurnover: pos.entry * pos.qty, sellTurnover: exit * pos.qty, qty: pos.qty }).total
            : calcEquityCharges({ buyTurnover: pos.entry * pos.qty, sellTurnover: exit * pos.qty, qty: pos.qty }).total;
        STATE.journal.unshift({ date: nowIstParts().isoDate, sym: pos.sym, vehicle: pos.vehicle, qty: pos.qty, charges: Math.round(chg), netPnl: Math.round(gross - chg) });
        saveJournal();
      }
      STATE.paperPositions = STATE.paperPositions.filter(x => x.id !== id);
      savePaper();
      recompute();
      renderAll();
      toast('Closed & logged to Journal with FY26–27 charges.');
    });
  }

  $('journalBody').innerHTML = STATE.journal.length
    ? STATE.journal.map(j => `
      <tr>
        <td class="mono">${esc(j.date)}</td>
        <td><strong>${esc(j.sym)}</strong></td>
        <td>${esc(j.vehicle)}</td>
        <td class="num">${j.qty}</td>
        <td class="num">${fmtRs(j.charges)}</td>
        <td class="num ${j.netPnl >= 0 ? 'up' : 'dn'}"><strong>${fmtRs(j.netPnl)}</strong></td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="muted" style="text-align:center;padding:18px;">No closed trades yet.</td></tr>';

  updateChargesCalc();
}

function updateChargesCalc() {
  const mode = $('ccMode').value;
  const qty = Math.max(1, Number($('ccQty').value) || 1);
  const buy = Math.max(0, Number($('ccBuy').value) || 0);
  const sell = Math.max(0, Number($('ccSell').value) || 0);
  const buyT = buy * qty;
  const sellT = sell * qty;
  const chg = mode === 'OPT' ? calcOptionCharges({ buyTurnover: buyT, sellTurnover: sellT, orders: 2, qty })
    : mode === 'FUT' ? calcFutureCharges({ buyTurnover: buyT, sellTurnover: sellT, orders: 2, qty })
      : calcEquityCharges({ buyTurnover: buyT, sellTurnover: sellT, delivery: mode === 'CNC', orders: 2, qty });
  const gross = (sell - buy) * qty;
  const net = gross - chg.total;
  $('ccOut').innerHTML = `
    <div style="display:flex;flex-wrap:wrap;gap:14px;font-family:var(--font-mono);font-size:12px;">
      <span>Gross: <b class="${gross >= 0 ? 'up' : 'dn'}">${fmtRs(gross)}</b></span>
      <span>STT: <b>₹${chg.stt}</b></span>
      <span>Brok: <b>₹${chg.brokerage}</b></span>
      <span>Exch+SEBI+Stamp+GST: <b>₹${(chg.exchTxn + chg.sebi + chg.stamp + chg.gst).toFixed(2)}</b></span>
      <span>Total Charges: <b class="amber">₹${chg.total.toFixed(2)}</b></span>
      <span>Net P&amp;L: <b class="${net >= 0 ? 'up' : 'dn'}">${fmtRs(net)}</b></span>
      <span>BE: <b>₹${chg.breakevenPts} pts</b></span>
    </div>
  `;
}

function renderAgentTab() {
  if (!STATE.scan || !STATE.regime) return;
  const brief = buildLocalAgentBrief(STATE.scan, STATE.regime, STATE.wallet);
  $('agentLocalOut').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <strong>${esc(brief.headline)}</strong>
      <span class="badge b-info">${esc(brief.phase.code)}</span>
    </div>
    <ul class="list-clean">
      ${brief.picks.map(p => `<li><strong>#${p.rank} ${esc(p.sym)} (${esc(p.vehicle)})</strong> — ${esc(p.rationale)} <span class="mono sky">[${esc(p.contract)}]</span></li>`).join('') || '<li>No qualified picks — holding cash.</li>'}
    </ul>
    <div style="margin-top:9px;font-size:11.5px;">
      <strong class="amber">Active Guardrails &amp; Warnings:</strong>
      <ul class="list-clean">${brief.warnings.map(w => `<li>${esc(w)}</li>`).join('') || '<li>All clear.</li>'}</ul>
    </div>
    <div class="dim" style="margin-top:8px;font-size:11px;">${esc(brief.disclaimer)}</div>
  `;

  if (STATE.llmResult) {
    $('agentLlmOut').innerHTML = `
      <div class="badge b-ok" style="margin-bottom:6px;">VALIDATED BY RISK GATES</div>
      <div style="margin-bottom:6px;"><strong>${esc(STATE.llmResult.headline)}</strong></div>
      <ul class="list-clean">
        ${STATE.llmResult.accepted.map(a => `<li><strong>${esc(a.sym)} (${esc(a.vehicle)})</strong>: ${esc(a.thesis)} <span class="dim">(${esc(a.riskNote)})</span></li>`).join('')}
      </ul>
      ${STATE.llmResult.rejected.length ? `<div style="margin-top:6px;" class="dn">Code-rejected: ${STATE.llmResult.rejected.map(r => `${esc(r.sym)} [${esc(r.reason)}]`).join(', ')}</div>` : ''}
    `;
  }
}

function renderAll() {
  renderHeader();
  renderTop3Tab();
  renderChartTab();
  renderCoilsTab();
  renderScannersTab();
  renderPortfolioTab();
  renderAgentTab();
}

function switchTab(id) {
  STATE.activeTab = id;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === id));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('active', p.id === id));
  if (id === 'tab-chart') renderChartTab();
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach(b => b.onclick = () => switchTab(b.dataset.tab));
  $('btnSettings').onclick = () => $('connectModal').classList.add('open');
  $('btnCloseModal').onclick = () => $('connectModal').classList.remove('open');
  $('btnSaveConnect').onclick = connectAndSyncLive;
  $('btnForgetAuth').onclick = () => {
    try {
      localStorage.removeItem(STORAGE_KEYS.devicePass);
      sessionStorage.removeItem(STORAGE_KEYS.sessionPass);
    } catch {}
    STATE.appPass = '';
    $('inAppPass').value = '';
    $('connectStatus').textContent = 'Saved APP_PASS cleared from this device.';
    if (STATE.pollTimer) { clearInterval(STATE.pollTimer); STATE.pollTimer = null; }
    loadDemoMode();
    toast('Device passphrase forgotten — switched to DEMO mode.');
  };
  $('btnUseDemo').onclick = () => { loadDemoMode(); $('connectModal').classList.remove('open'); toast('Loaded DEMO preview mode.'); };

  $('selCapital').onchange = e => {
    STATE.capital = Number(e.target.value) || CONFIG.defaultCapital;
    savePrefs();
    recompute();
    renderAll();
  };
  $('selRisk').onchange = e => {
    STATE.riskPct = Number(e.target.value) || CONFIG.defaultRiskPct;
    savePrefs();
    recompute();
    renderAll();
  };
  $('selDir').onchange = e => {
    STATE.dirMode = e.target.value;
    savePrefs();
    recompute();
    renderAll();
  };
  $('selSignalMode').onchange = e => {
    STATE.signalMode = e.target.value;
    savePrefs();
    recompute();
    renderAll();
  };

  $('chartSymSelect').onchange = e => { STATE.chartSym = e.target.value; renderChartTab(); };
  document.querySelectorAll('[data-tf]').forEach(b => b.onclick = () => {
    STATE.chartTf = b.dataset.tf;
    document.querySelectorAll('[data-tf]').forEach(x => x.classList.toggle('active', x === b));
    renderChartTab();
  });

  document.querySelectorAll('[data-scmode]').forEach(b => b.onclick = () => {
    STATE.scannerMode = b.dataset.scmode;
    document.querySelectorAll('[data-scmode]').forEach(x => x.classList.toggle('active', x === b));
    renderScannersTab();
  });
  $('scannerSearch').oninput = e => { STATE.scannerSearch = e.target.value; renderScannersTab(); };
  $('scannerFilter').onchange = e => { STATE.scannerFilter = e.target.value; renderScannersTab(); };

  ['ccMode', 'ccQty', 'ccBuy', 'ccSell'].forEach(id => { $(id).oninput = updateChargesCalc; });

  $('btnExportJournal').onclick = () => {
    const csv = ['date,sym,vehicle,qty,charges,netPnl']
      .concat(STATE.journal.map(r => `${r.date},${r.sym},${r.vehicle},${r.qty},${r.charges},${r.netPnl}`))
      .join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `fortress_journal_${nowIstParts().isoDate}.csv`;
    a.click();
  };
  $('btnResetPaper').onclick = () => {
    STATE.paperPositions = [];
    savePaper();
    renderTop3Tab();
    renderPortfolioTab();
    toast('Reset to fresh 0-position portfolio.');
  };

  $('btnPushWatchlist').onclick = async () => {
    if (STATE.isDemo) { toast('Connect live Cloudflare Worker first to sync 24/7 Telegram alerts.'); $('connectModal').classList.add('open'); return; }
    const items = (STATE.scan?.top3 || []).map(p => ({
      sym: p.sym,
      token: STATE.master?.eqBySym?.[p.sym]?.token,
      optToken: p.opt?.buyLeg?.token || null,
      optSymbol: p.opt?.angelBuy || null,
      trigger: p.plan.trigger,
      sl: p.plan.sl,
      t1: p.plan.t1,
      dir: p.dir
    }));
    try {
      await api.syncWatchlist(items);
      toast(`Synced ${items.length} Top Picks to 24/7 Worker Cron!`);
    } catch (err) {
      toast(`Sync failed: ${err.message}`);
    }
  };

  $('btnRunAgentLlm').onclick = async () => {
    if (STATE.isDemo) {
      toast('Using deterministic quant brief in DEMO mode (connect Worker + HF/OpenAI token for LLM).');
      return;
    }
    $('agentLlmOut').textContent = 'Running ASTRA+Omni LLM proposal + deterministic guardrail validation...';
    try {
      const messages = buildLlmPromptPayload(STATE.scan, STATE.regime);
      const res = await api.askLlmAdvisor(messages);
      const content = typeof res === 'string' ? res : (res?.data ?? res);
      STATE.llmResult = validateLlmProposals(content, STATE.scan);
      renderAgentTab();
    } catch (err) {
      $('agentLlmOut').textContent = `LLM unavailable (${err.message}). Deterministic Quant Engine remains active.`;
    }
  };
}

function boot() {
  loadLocalPrefs();
  $('inWorkerUrl').value = STATE.workerUrl;
  $('inAppPass').value = STATE.appPass;
  $('selCapital').value = String(STATE.capital);
  $('selRisk').value = String(STATE.riskPct);
  $('selDir').value = STATE.dirMode;
  $('selSignalMode').value = STATE.signalMode;
  $('verLabel').textContent = `v${APP_VERSION}`;
  bindEvents();

  // Always load honest DEMO preview immediately so UI is alive & inspectable on first load
  loadDemoMode();

  // If user already has device credentials saved (or used #pass=... bookmark), auto-connect seamlessly
  if (STATE.workerUrl && STATE.appPass) {
    toast('Auto-connecting to live Angel One feed...');
    connectAndSyncLive().then(() => {
      if (STATE.isDemo) $('connectModal').classList.add('open');
    }).catch(() => {});
  }
}

boot();
