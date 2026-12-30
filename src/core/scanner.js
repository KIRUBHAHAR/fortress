/**
 * Fortress v13.0 — Multi-Asset Quantitative Scanner & Top-3 Picks Engine
 *
 * Covers:
 * - Options Naked Buying (ATM CE / PE with exact 25JAN27 Angel One & 27JAN Kite codes)
 * - Defined-Risk Spreads (ATM Buy + 2-Step OTM Sell)
 * - Stock Futures (FUTSTK)
 * - Cash Swing & Intraday (Zero Theta)
 * - BTST (Closing-range + VWAP hold + VIX gate + Friday naked ban)
 * - T-1 Pre-Breakout Coil Scanner (NR2/NR4/NR7, VCP Dry-Up, Connors RSI2+IBS)
 * - Anomaly / Trap / Anti-Chase Radar (catches F&O-debut dumps & fake +18,000% ticks)
 */
import { CONFIG, NIFTY50_SET, SECTOR_MAP } from './config.js';
import {
  formatAngelOptionSymbol,
  formatKiteMonthlyCode,
  formatShortStrike,
  isBtstWindow,
  isFnoEntryWindow,
  isFridayNakedBan,
  isMarketOpen,
  nowIstParts
} from './calendar.js';
import {
  calcFutureCharges,
  calcEquityCharges,
  estimateNakedRoundTripCharges,
  estimateSpreadRoundTripCharges,
  roundTick
} from './charges.js';
import {
  atr,
  calcPctChange,
  computeSessionVwap,
  detectPreBreakoutCoil,
  macdSeries,
  rsi,
  supertrend,
  toNum
} from './indicators.js';
import { computeSpreadInfo, quoteFreshness } from './angelOne.js';

export function evaluateRegime({ niftyQuote, vixQuote, nifty15m = [], niftyFut5m = [], niftyFetchedAt = 0, nowMs = Date.now() }) {
  const niftyFresh = quoteFreshness(niftyQuote, niftyFetchedAt, false, nowMs);
  const stArr = nifty15m.length >= 15 ? supertrend(nifty15m, 10, 3) : [];
  const stDir = stArr.length ? stArr[stArr.length - 1].dir : 0;
  const futVwap = computeSessionVwap(niftyFut5m, nowIstParts(nowMs).isoDate);
  const futLast = niftyFut5m.length ? niftyFut5m[niftyFut5m.length - 1].c : null;
  const futAboveVwap = (futVwap !== null && futLast !== null) ? futLast > futVwap : null;
  const niftyPct = calcPctChange(niftyQuote);
  const vix = vixQuote ? toNum(vixQuote.ltp, null) : null;
  const vixJumpPct = calcPctChange(vixQuote) || 0;

  let state = 'RANGE';
  if ((niftyFresh.status !== 'LIVE' && niftyFresh.status !== 'EOD' && niftyFresh.status !== 'DEMO') || (stDir === 0 && niftyPct === null)) {
    state = 'WAIT';
  } else if (stDir === 1 && futAboveVwap !== false) {
    state = 'UP';
  } else if (stDir === -1 && futAboveVwap !== true) {
    state = 'DOWN';
  } else if (niftyPct !== null) {
    state = niftyPct >= 0.25 ? 'UP' : niftyPct <= -0.25 ? 'DOWN' : 'RANGE';
  }

  return { state, niftySt: stDir, futAboveVwap, niftyPct, vix, vixJumpPct, niftyFresh, niftyLtp: niftyQuote?.ltp ?? null };
}

export function computeSpotPlan(sym, q, dir, c5 = [], c15 = [], cDay = [], high52w = 0, nowMs = Date.now()) {
  const ltp = toNum(q?.ltp);
  if (!Number.isFinite(ltp) || ltp <= 0) {
    return { mode: 'NONE', setup: 'SCAN', state: 'WATCH', trigger: null, sl: null, t1: null, t2: null, vwap: null, atr5: 0, rsi14: 50, macdHist: 0, st15: 0, chasePct: 0, isChased: false, stopBasis: '—' };
  }
  const today = nowIstParts(nowMs).isoDate;
  const hi = Math.max(ltp, toNum(q.high, ltp));
  const lo = Math.min(ltp, toNum(q.low, ltp));
  const atp = toNum(q.avgPrice, 0) > 0 ? toNum(q.avgPrice) : (hi + lo) / 2;
  const vwap = computeSessionVwap(c5, today) || atp;
  const atr5Arr = c5.length >= 15 ? atr(c5, 14) : [];
  const atr5 = atr5Arr.length ? atr5Arr[atr5Arr.length - 1] : Math.max(ltp * 0.004, (hi - lo) * 0.18);
  const rsi14Arr = c5.length >= 15 ? rsi(c5.map(k => k.c), 14) : [];
  const rsi14 = rsi14Arr.length ? Number(rsi14Arr[rsi14Arr.length - 1].toFixed(1)) : 50;
  const macd15 = c15.length >= 28 ? macdSeries(c15) : null;
  const mh15 = macd15 ? macd15.hist[macd15.hist.length - 1] : 0;
  const st15Arr = c15.length >= 15 ? supertrend(c15, 10, 3) : [];
  const st15 = st15Arr.length ? st15Arr[st15Arr.length - 1].dir : (ltp >= vwap ? 1 : -1);

  // FIX vs v12.7: Use true prior closed daily candle for PDH/PDL, and handle post-close correctly!
  const prevDay = cDay.length >= 2 ? cDay[cDay.length - 2] : cDay[cDay.length - 1];
  const orb = c5.filter(k => {
    const d = nowIstParts(k.t);
    return d.isoDate === today && d.mins >= 555 && d.mins < 570;
  });
  const orbHigh = orb.length >= 3 ? Math.max(...orb.map(k => k.h)) : null;
  const orbLow = orb.length >= 3 ? Math.min(...orb.map(k => k.l)) : null;

  let trigger;
  if (dir === 'LONG') {
    trigger = orbHigh || prevDay?.h || Math.max(ltp, hi * 0.996);
  } else {
    trigger = orbLow || prevDay?.l || Math.min(ltp, lo * 1.004);
  }
  trigger = roundTick(trigger);

  const rawDist = dir === 'LONG' ? ((ltp - trigger) / Math.max(0.01, trigger)) * 100 : ((trigger - ltp) / Math.max(0.01, trigger)) * 100;
  const chasePct = Number(rawDist.toFixed(2));
  const isChased = chasePct > CONFIG.chaseMaxPctFromTrigger;

  let state = 'WATCH';
  let setup = dir === 'LONG' ? 'BREAKOUT' : 'BREAKDOWN';
  if (isChased) {
    state = 'EXTENDED';
    setup = 'CHASE_GUARD';
  } else if (dir === 'LONG') {
    if (ltp >= trigger && ltp >= vwap) { state = 'TRIGGERED'; setup = orbHigh ? 'ORB_BREAKOUT' : 'PDH_BREAKOUT'; }
    else if (trigger - ltp <= Math.max(atr5 * 1.4, ltp * 0.008) && ltp >= vwap * 0.995) { state = 'ARMED'; setup = 'COIL_TRIGGER'; }
    else if (st15 === 1 && ltp >= vwap * 0.997 && rsi14 <= 60) { state = 'ARMED'; setup = 'VWAP_PULLBACK'; }
  } else {
    if (ltp <= trigger && ltp <= vwap) { state = 'TRIGGERED'; setup = orbLow ? 'ORB_BREAKDOWN' : 'PDL_BREAKDOWN'; }
    else if (ltp - trigger <= Math.max(atr5 * 1.4, ltp * 0.008) && ltp <= vwap * 1.005) { state = 'ARMED'; setup = 'COIL_BREAKDOWN'; }
    else if (st15 === -1 && ltp <= vwap * 1.003 && rsi14 >= 40) { state = 'ARMED'; setup = 'VWAP_REJECT'; }
  }

  const riskUnit = Math.max(ltp * 0.009, Math.min(ltp * 0.025, atr5 * 1.5));
  const sl = roundTick(dir === 'LONG' ? Math.min(ltp - riskUnit * 0.75, trigger - riskUnit) : Math.max(ltp + riskUnit * 0.75, trigger + riskUnit));
  const risk = Math.max(0.5, Math.abs(ltp - sl));
  const t1 = roundTick(dir === 'LONG' ? ltp + 1.65 * risk : ltp - 1.65 * risk);
  const t2 = roundTick(dir === 'LONG' ? ltp + 2.65 * risk : ltp - 2.65 * risk);

  return {
    mode: c5.length >= 15 ? 'CHART' : 'SESSION',
    setup,
    state,
    trigger,
    sl,
    t1,
    t2,
    vwap: Number(vwap.toFixed(2)),
    atr5: Number(atr5.toFixed(2)),
    rsi14,
    macdHist: Number(mh15.toFixed(2)),
    st15,
    orbHigh,
    orbLow,
    prevHigh: prevDay?.h ?? null,
    prevLow: prevDay?.l ?? null,
    chasePct,
    isChased,
    stopBasis: c5.length >= 15 ? '1.5×ATR / VWAP' : 'Session ATP'
  };
}

export function sizeNakedLots(entry, slLimit, lotSize, riskBudget, maxDeploy) {
  if (!(entry > 0) || !(lotSize > 0)) return 0;
  const slDist = Math.max(0.5, entry - slLimit);
  let best = 0;
  for (let n = 1; n <= 20; n++) {
    const qty = n * lotSize;
    const chg = estimateNakedRoundTripCharges(entry, slLimit, qty).total;
    if (slDist * qty + chg <= riskBudget && entry * qty <= maxDeploy) best = n;
    else break;
  }
  return best;
}

export function sizeSpreadLots(netDebit, buyLtp, sellLtp, lotSize, riskBudget, maxDeploy) {
  if (!(netDebit > 0) || !(lotSize > 0)) return 0;
  let best = 0;
  for (let n = 1; n <= 20; n++) {
    const qty = n * lotSize;
    const chg = estimateSpreadRoundTripCharges(buyLtp, sellLtp, qty, 0).total;
    if (netDebit * qty + chg <= riskBudget && netDebit * qty <= maxDeploy) best = n;
    else break;
  }
  return best;
}

export function buildOptionPackage(sym, spot, direction, spotPlan, nfoContracts = [], quotesMap, fetchedAtMap, nowMs = Date.now()) {
  if (!nfoContracts.length || !Number.isFinite(spot)) return null;
  const optType = direction === 'LONG' ? 'CE' : 'PE';
  const typed = nfoContracts.filter(c => c.type === optType).sort((a, b) => a.strike - b.strike);
  if (typed.length < 3) return null;

  let atmIdx = 0;
  let minD = Infinity;
  for (let i = 0; i < typed.length; i++) {
    const d = Math.abs(typed[i].strike - spot);
    if (d < minD) { minD = d; atmIdx = i; }
  }
  const buyLeg = typed[atmIdx];
  const sellLeg = typed[direction === 'LONG' ? Math.min(typed.length - 1, atmIdx + 2) : Math.max(0, atmIdx - 2)];
  if (!buyLeg || !sellLeg || buyLeg.token === sellLeg.token) return null;

  const qBuy = quotesMap.get(buyLeg.token);
  const qSell = quotesMap.get(sellLeg.token);
  const fBuy = quoteFreshness(qBuy, fetchedAtMap.get(buyLeg.token) || 0, true, nowMs);
  const fSell = quoteFreshness(qSell, fetchedAtMap.get(sellLeg.token) || 0, true, nowMs);

  const angelBuy = buyLeg.symbol || formatAngelOptionSymbol(buyLeg.name, buyLeg.expiry, buyLeg.strike, buyLeg.type);
  const kiteBuy = formatKiteMonthlyCode(buyLeg.name, buyLeg.expiry, buyLeg.strike, buyLeg.type);
  const kiteSell = formatKiteMonthlyCode(sellLeg.name, sellLeg.expiry, sellLeg.strike, sellLeg.type);
  const width = Math.abs(sellLeg.strike - buyLeg.strike);

  if (fBuy.status === 'NO DATA') {
    return {
      buyLeg, sellLeg, angelBuy, kiteBuy, kiteSell,
      label: formatShortStrike(buyLeg.name, buyLeg.expiry, buyLeg.strike, buyLeg.type),
      sellLabel: formatShortStrike(sellLeg.name, sellLeg.expiry, sellLeg.strike, sellLeg.type),
      lotSize: buyLeg.lotsize, sessionsDte: buyLeg.sessions, width,
      nakedReady: false, hedgeReady: false, buySpreadPct: null, hasDepth: false, anomalyTick: false
    };
  }

  const buySpread = computeSpreadInfo(qBuy);
  const buyPct = Math.abs(calcPctChange(qBuy) || 0);
  const anomalyTick = buyPct >= CONFIG.anomalyOptPctThreshold;
  const entry = roundTick(buySpread.ask ?? qBuy.ltp);
  const dSpotSl = Math.abs(spot - (spotPlan.sl || spot * 0.985));
  const dSpotT1 = Math.abs((spotPlan.t1 || spot * 1.025) - spot);
  const dSpotT2 = Math.abs((spotPlan.t2 || spot * 1.04) - spot);
  // Dynamic SL: bounded between -18% and -25% of option premium, anchored to chart ATR delta (~0.50 ATM)
  const slTrigger = roundTick(Math.max(entry * 0.75, Math.min(entry * 0.82, entry - dSpotSl * 0.5)));
  const slLimit = roundTick(Math.max(0.05, slTrigger - Math.max(0.25, slTrigger * 0.015)));
  const t1 = roundTick(Math.max(entry * 1.30, entry + dSpotT1 * 0.55));
  const t2 = roundTick(Math.max(entry * 1.55, entry + dSpotT2 * 0.55));
  const nakedRR = (entry - slLimit) > 0 ? Number(((t1 - entry) / (entry - slLimit)).toFixed(2)) : 0;

  // Liquidity gate strictly requires real bid/ask depth when live!
  const spreadOk = buySpread.hasDepth
    ? buySpread.spreadPct <= CONFIG.maxBidAskSpreadPct
    : (fBuy.status === 'DEMO' || fBuy.status === 'EOD');
  const nakedLiquid = !anomalyTick && spreadOk && entry > 0;

  let hedgeReady = false;
  let hedgeLiquid = false;
  let netDebit = null;
  let maxProfitPerUnit = 0;
  let spreadT1 = null;
  let spreadSl = null;
  let spreadBreakeven = null;
  let worstSpreadPct = buySpread.spreadPct;

  if (fSell.status !== 'NO DATA') {
    const sellSpread = computeSpreadInfo(qSell);
    if (sellSpread.hasDepth && buySpread.hasDepth) {
      worstSpreadPct = Math.max(buySpread.spreadPct, sellSpread.spreadPct);
    }
    const sellBid = sellSpread.bid ?? qSell.ltp;
    netDebit = Number(Math.max(0.1, entry - sellBid).toFixed(2));
    maxProfitPerUnit = Math.max(0, Number((width - netDebit).toFixed(2)));
    spreadT1 = roundTick(netDebit + maxProfitPerUnit * 0.65);
    spreadSl = roundTick(Math.max(0.05, netDebit * 0.65));
    spreadBreakeven = Number((direction === 'LONG' ? buyLeg.strike + netDebit : buyLeg.strike - netDebit).toFixed(2));
    const sellSpreadOk = sellSpread.hasDepth ? sellSpread.spreadPct <= CONFIG.maxBidAskSpreadPct : (fSell.status === 'DEMO' || fSell.status === 'EOD');
    hedgeLiquid = nakedLiquid && sellSpreadOk && maxProfitPerUnit > netDebit * 0.6;
    hedgeReady = true;
  }

  return {
    buyLeg, sellLeg, qBuy, qSell, fBuy, fSell, angelBuy, kiteBuy, kiteSell,
    label: formatShortStrike(buyLeg.name, buyLeg.expiry, buyLeg.strike, buyLeg.type),
    sellLabel: formatShortStrike(sellLeg.name, sellLeg.expiry, sellLeg.strike, sellLeg.type),
    lotSize: buyLeg.lotsize,
    sessionsDte: buyLeg.sessions,
    width,
    ltp: qBuy.ltp,
    oi: qBuy.opnInterest || 0,
    optPct: Number((calcPctChange(qBuy) || 0).toFixed(2)),
    buySpreadPct: buySpread.spreadPct,
    hasDepth: buySpread.hasDepth,
    anomalyTick,
    nakedReady: true,
    nakedLiquid,
    entry,
    slTrigger,
    slLimit,
    t1,
    t2,
    nakedRR,
    hedgeReady,
    hedgeLiquid,
    netDebit,
    maxProfitPerUnit,
    spreadT1,
    spreadSl,
    spreadBreakeven,
    worstSpreadPct
  };
}

export function scanUniverse({
  universe = [],
  eqBySym = {},
  futBySym = {},
  nfoBySym = {},
  quotesMap = new Map(),
  fetchedAtMap = new Map(),
  candles5mMap = new Map(),
  candles15mMap = new Map(),
  candlesDayMap = new Map(),
  regime,
  capital = CONFIG.defaultCapital,
  riskPct = CONFIG.defaultRiskPct,
  dirMode = 'AUTO',
  signalMode = 'BALANCED',
  dailyLosses = 0,
  nowMs = Date.now()
}) {
  const mktOpen = isMarketOpen(nowMs);
  const fnoWin = isFnoEntryWindow(nowMs);
  const btstWin = isBtstWindow(nowMs);
  const friBan = isFridayNakedBan(nowMs);
  const effDir = dirMode === 'LONG' ? 'LONG' : dirMode === 'SHORT' ? 'SHORT' : (regime.state === 'DOWN' ? 'SHORT' : 'LONG');
  const rawRisk = capital * (riskPct / 100);
  const riskBudget = Math.max(1500, Math.round(rawRisk * (regime.vixJumpPct > CONFIG.vixHalfRiskJumpPct ? 0.5 : 1)));
  const maxDeploy = capital * (CONFIG.maxCapitalDeployPct / 100);
  const vixBlocked = regime.vix !== null && regime.vix > CONFIG.vixBtstBlock;
  const preferHedge = regime.vix !== null && regime.vix >= CONFIG.vixHedgeThreshold;
  const breakerTripped = dailyLosses >= CONFIG.dailyMaxLosses;

  const items = [];
  for (const u of universe) {
    const sym = u.sym;
    const sector = u.sector || SECTOR_MAP[sym] || 'OTHER';
    const eq = eqBySym[sym];
    const q = eq ? quotesMap.get(eq.token) : null;
    if (!q) continue;

    const freshInfo = quoteFreshness(q, fetchedAtMap.get(eq.token) || 0, false, nowMs);
    const c5 = candles5mMap.get(sym) || [];
    const c15 = candles15mMap.get(sym) || [];
    const cDay = candlesDayMap.get(sym) || [];
    const stockPct = calcPctChange(q) || 0;
    const alpha = regime.niftyPct !== null ? Number((stockPct - regime.niftyPct).toFixed(2)) : Number(stockPct.toFixed(2));
    const isCircuit = Math.abs(stockPct) >= CONFIG.circuitGuardPct;

    const hi = Math.max(q.ltp, toNum(q.high, q.ltp));
    const lo = Math.min(q.ltp, toNum(q.low, q.ltp));
    const rng = Math.max(0.01, hi - lo);
    const closePos = Math.round(((q.ltp - lo) / rng) * 100);

    // Direction per stock: allow auto-hedge short if stock is strongly weak in AUTO mode
    const stockDir = dirMode === 'AUTO'
      ? (regime.state === 'DOWN' ? 'SHORT' : (alpha <= -2.5 && closePos <= 25 ? 'SHORT' : 'LONG'))
      : effDir;

    const plan = computeSpotPlan(sym, q, stockDir, c5, c15, cDay, q.fiftyTwoWeekHigh, nowMs);
    const coil = detectPreBreakoutCoil(cDay, { high52w: q.fiftyTwoWeekHigh });
    const opt = buildOptionPackage(sym, q.ltp, stockDir, plan, nfoBySym[sym] || [], quotesMap, fetchedAtMap, nowMs);

    // Stock Future (FUTSTK)
    const futMeta = futBySym[sym] || null;
    const qFut = futMeta ? quotesMap.get(futMeta.token) : null;
    let future = null;
    if (futMeta) {
      const futLtp = qFut?.ltp || q.ltp;
      const futLot = futMeta.lotsize || opt?.lotSize || 1;
      const futRiskPts = Math.max(0.5, Math.abs(q.ltp - plan.sl));
      const futRiskRs = Math.round(futRiskPts * futLot + calcFutureCharges({ buyTurnover: futLtp * futLot, sellTurnover: (futLtp - futRiskPts) * futLot, qty: futLot }).total);
      const futNotional = Math.round(futLtp * futLot);
      const futEstMargin = Math.round(futNotional * 0.21); // Approx NRML margin ~21%
      future = {
        symbol: futMeta.symbol,
        expiry: futMeta.expiry,
        sessionsDte: futMeta.sessions,
        ltp: futLtp,
        basisPct: Number((((futLtp - q.ltp) / q.ltp) * 100).toFixed(2)),
        lotSize: futLot,
        oi: qFut?.opnInterest || 0,
        notional: futNotional,
        estMargin: futEstMargin,
        riskPerLotRs: futRiskRs,
        fitsBudget: futRiskRs <= riskBudget * 1.4 && futEstMargin <= capital * 0.55
      };
    }

    // Avg daily volume ratio
    const avgVol20 = cDay.length >= 5
      ? cDay.slice(-20).reduce((s, k) => s + (k.v || 0), 0) / Math.min(20, cDay.length)
      : 0;
    const volRatio = avgVol20 > 0 && q.tradeVolume > 0 ? Number((q.tradeVolume / avgVol20).toFixed(2)) : null;

    // 5-factor composite surety score
    const dirAlpha = stockDir === 'LONG' ? alpha : -alpha;
    const fAlpha = Math.max(0, Math.min(1, (dirAlpha + 0.8) / 3.0));
    const fTrend = (stockDir === 'LONG' ? plan.st15 === 1 : plan.st15 === -1)
      ? (stockDir === 'LONG' ? (plan.macdHist >= 0 ? 1.0 : 0.7) : (plan.macdHist <= 0 ? 1.0 : 0.7))
      : 0.22;
    const fProx = (isCircuit || plan.isChased) ? 0 : plan.state === 'TRIGGERED' ? 1.0 : plan.state === 'ARMED' ? 0.86 : 0.42;
    const fVol = volRatio !== null ? (volRatio >= 1.8 ? 1.0 : volRatio >= 1.2 ? 0.78 : volRatio <= 0.75 ? 0.65 : 0.48) : (q.tradeVolume > 1000000 ? 0.72 : 0.45);
    const fCoil = Math.min(1, coil.coilScore / 90);
    const fLiq = (!opt || opt.nakedLiquid) ? 0.9 : 0.3;

    const penalty = (isCircuit ? 45 : 0) + (plan.isChased ? 18 : 0) + (opt?.anomalyTick ? 35 : 0);
    const surety = Math.max(5, Math.min(98, Math.round(
      100 * (0.24 * fAlpha + 0.20 * fTrend + 0.18 * fProx + 0.13 * fVol + 0.15 * fCoil + 0.10 * fLiq) - penalty
    )));

    // Option sizing
    const nakedLots = opt?.nakedReady ? sizeNakedLots(opt.entry, opt.slLimit, opt.lotSize, riskBudget, maxDeploy) : 0;
    const hedgeLots = opt?.hedgeReady ? sizeSpreadLots(opt.netDebit, opt.ltp, opt.qSell?.ltp || 0, opt.lotSize, riskBudget, maxDeploy) : 0;
    const nakedPremUsed = opt?.nakedReady ? Math.round(opt.entry * Math.max(1, nakedLots) * opt.lotSize) : 0;
    const nakedCharges = opt?.nakedReady ? estimateNakedRoundTripCharges(opt.entry, opt.t1, Math.max(1, nakedLots) * opt.lotSize) : null;
    const hedgeCapUsed = opt?.hedgeReady ? Math.round(opt.netDebit * Math.max(1, hedgeLots) * opt.lotSize) : 0;

    // Cash sizing (zero theta)
    const cashRiskPerShare = Math.max(0.5, Math.abs(q.ltp - plan.sl));
    const cashMaxVal = capital * (CONFIG.cashMaxPositionPct / 100);
    const cashQty = Math.max(1, Math.min(Math.floor(riskBudget / cashRiskPerShare), Math.floor(cashMaxVal / q.ltp)));
    const cashVal = Math.round(cashQty * q.ltp);
    const cashCharges = calcEquityCharges({ buyTurnover: cashVal, sellTurnover: Math.round(cashQty * plan.t1), delivery: true, qty: cashQty });

    // Gate verdict
    const execMin = signalMode === 'AGGRESSIVE' ? 66 : signalMode === 'STRICT' ? 78 : 71;
    const holdMin = signalMode === 'AGGRESSIVE' ? 48 : 55;
    const gates = {
      fresh: freshInfo.status === 'LIVE' || freshInfo.status === 'DEMO',
      notCircuit: !isCircuit,
      notChased: !plan.isChased,
      notBreaker: !breakerTripped,
      dteOk: !opt || opt.sessionsDte >= CONFIG.minDteSessions,
      liquidity: !opt || opt.nakedLiquid,
      friSafe: !friBan,
      timeWin: fnoWin || freshInfo.status === 'DEMO' || freshInfo.status === 'EOD'
    };
    const hardBlock = !gates.notCircuit || !gates.notChased || !gates.notBreaker || !gates.dteOk || !gates.liquidity || opt?.anomalyTick;

    let verdict = 'WAIT';
    if (hardBlock) verdict = 'AVOID';
    else if (surety >= execMin && (mktOpen || freshInfo.status === 'DEMO') && (plan.state === 'TRIGGERED' || plan.state === 'ARMED')) verdict = 'EXECUTE NOW';
    else if (surety >= execMin - 6 && (mktOpen || freshInfo.status === 'DEMO')) verdict = 'EXECUTE SMALL';
    else if (surety >= holdMin) verdict = 'WAIT / HOLD';
    else verdict = 'AVOID';

    // BTST score
    const dirPos = stockDir === 'LONG' ? closePos : 100 - closePos;
    const btstScore = Math.max(5, Math.min(98, Math.round(
      32 * Math.max(0, Math.min(1, (stockDir === 'LONG' ? stockPct : -stockPct) / 3.2)) +
      32 * Math.max(0, Math.min(1, (dirPos - 35) / 65)) +
      16 * (plan.st15 === (stockDir === 'LONG' ? 1 : -1) ? 1 : 0.25) +
      20 * (vixBlocked ? 0 : (regime.vix !== null && regime.vix < CONFIG.vixBtstIdeal ? 1 : 0.7)) -
      (isCircuit ? 45 : 0) - (plan.isChased ? 14 : 0)
    )));
    const btstVerdict = (vixBlocked || isCircuit || friBan || btstScore < 58)
      ? 'AVOID'
      : ((btstWin || freshInfo.status === 'DEMO') && btstScore >= 72 ? 'BTST READY' : 'WATCH');

    // Recommended best vehicle (Omni-style comparison)
    let bestVehicle = 'CASH';
    if (opt?.nakedReady && gates.dteOk && gates.liquidity && !friBan) {
      if (preferHedge && opt.hedgeReady && opt.hedgeLiquid && hedgeLots >= 1) bestVehicle = 'SPREAD';
      else if (nakedLots >= 1 && !vixBlocked) bestVehicle = 'OPTION';
      else if (future?.fitsBudget) bestVehicle = 'FUTURE';
    } else if (future?.fitsBudget && !isCircuit) {
      bestVehicle = 'FUTURE';
    }

    // Anomaly flags
    const trapFlags = [];
    if (isCircuit) trapFlags.push(`Extreme ${stockPct >= 0 ? '+' : ''}${stockPct.toFixed(1)}% move — circuit/corporate-action risk`);
    if (opt?.anomalyTick) trapFlags.push(`Abnormal option tick (${opt.optPct}%) — likely illiquid print`);
    if (plan.isChased) trapFlags.push(`Anti-Chase: +${plan.chasePct}% beyond trigger — wait VWAP pullback`);
    if (opt && !opt.hasDepth && freshInfo.status === 'LIVE') trapFlags.push('Missing live option bid/ask depth');
    if (sym === 'CUPID') trapFlags.push('F&O debut distribution risk (Dec 30, 2026 case study)');

    items.push({
      sym,
      sector,
      isNifty50: NIFTY50_SET.has(sym),
      dir: stockDir,
      ltp: q.ltp,
      open: q.open,
      high: hi,
      low: lo,
      close: q.close,
      pct: Number(stockPct.toFixed(2)),
      alpha,
      closePos,
      tradeVolume: q.tradeVolume,
      volRatio,
      freshInfo,
      isCircuit,
      surety,
      verdict,
      plan,
      coil,
      opt,
      future,
      nakedLots,
      nakedPremUsed,
      nakedCharges,
      hedgeLots,
      hedgeCapUsed,
      cashQty,
      cashVal,
      cashCharges,
      btstScore,
      btstVerdict,
      bestVehicle,
      preferHedge,
      gates,
      trapFlags,
      riskBudget,
      c5,
      c15,
      cDay
    });
  }

  // Rank Top 3 Picks (strictly non-correlated: max 1 per sector, non-avoid, sorted by surety!)
  const vRank = { 'EXECUTE NOW': 0, 'EXECUTE SMALL': 1, 'WAIT / HOLD': 2, WAIT: 3, AVOID: 4 };
  const rankedAll = [...items].sort((a, b) => vRank[a.verdict] - vRank[b.verdict] || b.surety - a.surety);

  const top3 = [];
  const usedSectors = new Set();
  for (const it of rankedAll) {
    if (top3.length >= CONFIG.maxActivePicks) break;
    if (it.verdict === 'AVOID' || it.isCircuit || it.trapFlags.length > 0 && it.plan.isChased) continue;
    if (usedSectors.has(it.sector)) continue;
    usedSectors.add(it.sector);
    top3.push(it);
  }

  const coils = [...items]
    .filter(x => !x.isCircuit && !x.plan.isChased)
    .sort((a, b) => b.coil.coilScore - a.coil.coilScore || b.alpha - a.alpha);

  const traps = items.filter(x => x.trapFlags.length > 0 || x.isCircuit || x.opt?.anomalyTick || x.plan.isChased);

  const btstList = [...items].sort((a, b) => (a.isCircuit - b.isCircuit) || b.btstScore - a.btstScore);

  return {
    items: rankedAll,
    top3,
    coils,
    traps,
    btstList,
    summary: {
      total: items.length,
      execCount: items.filter(x => x.verdict === 'EXECUTE NOW' || x.verdict === 'EXECUTE SMALL').length,
      coilCount: coils.filter(x => x.coil.coilScore >= 65).length,
      trapCount: traps.length,
      riskBudget,
      maxDeploy: Math.round(maxDeploy),
      breakerTripped,
      friBan,
      vixBlocked,
      preferHedge,
      mktOpen,
      btstWin
    }
  };
}
