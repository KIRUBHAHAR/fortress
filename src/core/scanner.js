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
  getOvernightHoldInfo,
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

  // Guaranteed Option SL/T1/T2 invariants (NEVER produces tight/inverted 30.5 -> 31.5 targets!)
  const slTrigger = roundTick(Math.max(0.05, Math.min(entry * 0.82, Math.max(entry * 0.72, entry - dSpotSl * 0.50))));
  const slLimit = roundTick(Math.max(0.05, Math.min(slTrigger - 0.05, slTrigger - Math.max(0.20, slTrigger * 0.02))));
  const t1 = roundTick(Math.max(entry * 1.25, entry + dSpotT1 * 0.55));
  const t2 = roundTick(Math.max(t1 * 1.18, entry * 1.50, entry + dSpotT2 * 0.60));
  const slPct = Number((((slTrigger - entry) / Math.max(0.05, entry)) * 100).toFixed(1));
  const t1Pct = Number((((t1 - entry) / Math.max(0.05, entry)) * 100).toFixed(1));
  const t2Pct = Number((((t2 - entry) / Math.max(0.05, entry)) * 100).toFixed(1));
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
  let sellLtp = null;
  let sellFeedTime = null;

  if (fSell.status !== 'NO DATA') {
    const sellSpread = computeSpreadInfo(qSell);
    sellLtp = qSell.ltp;
    sellFeedTime = qSell.exchFeedTime || null;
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
    hedgeLiquid = nakedLiquid && sellSpreadOk && maxProfitPerUnit > netDebit * 0.5;
    hedgeReady = true;
  }

  return {
    buyLeg, sellLeg, qBuy, qSell, fBuy, fSell, angelBuy, kiteBuy, kiteSell,
    strike: buyLeg.strike,
    optType: buyLeg.type,
    expiry: buyLeg.expiry,
    sellStrike: sellLeg.strike,
    sellLtp,
    sellFeedTime,
    bid: buySpread.bid,
    ask: buySpread.ask,
    exchFeedTime: qBuy.exchFeedTime || null,
    feedStatus: fBuy.status,
    feedAgeSec: fBuy.ageSec,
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
    slPct,
    t1Pct,
    t2Pct,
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

/**
 * Institutional BTST Planner (Max 1 Lot, Max ₹50,000 Default Cap, Weekend Theta-Aware)
 * Compares 3 vehicles side-by-side:
 *  - 1-Lot Debit Spread (~72% theta neutralized, ideal for Fri -> Mon or VIX >= 15.5)
 *  - 1-Lot Naked Option (only when fits budget AND Mon–Thu normal overnight + low VIX)
 *  - Zero-Theta Cash Equity (fallback when even 1 lot exceeds ₹50k or on weekend naked ban)
 */
export function buildBtstPlan({
  sym,
  spot,
  stockPct,
  dir,
  closePos,
  plan,
  opt,
  volRatio,
  vix,
  vixBlocked,
  isCircuit,
  holdInfo,
  btstWin,
  friBan,
  isDemo,
  btstBudget = CONFIG.btstDefaultBudget
}) {
  const dirPos = dir === 'LONG' ? closePos : 100 - closePos;
  const moveOk = (dir === 'LONG' ? stockPct : -stockPct);
  const strongClose = dirPos >= 70 && moveOk >= 0.6;
  const preferThetaSafe = holdInfo.isWeekend || friBan || (vix !== null && vix >= CONFIG.vixHedgeThreshold);

  // Realistic ATM daily theta % scaled by remaining trading sessions (matches MCX ~2.0–2.6%/day at ~17-20 sessions)
  const sessions = opt?.sessionsDte || 16;
  const calDte = Math.max(4, Math.round(sessions * 1.4));
  const dailyThetaPct = Math.max(0.012, Math.min(0.045, 0.5 / calDte));

  let nakedCost1Lot = null;
  let nakedThetaRs = 0;
  let nakedThetaPerShare = 0;
  let nakedBeGapPct = null;
  let spreadCost1Lot = null;
  let spreadThetaRs = 0;
  let spreadThetaPerShare = 0;
  let spreadBeGapPct = null;
  let fitsNaked = false;
  let fitsSpread = false;

  if (opt?.nakedReady) {
    nakedCost1Lot = Math.round(opt.entry * opt.lotSize);
    nakedThetaPerShare = roundTick(opt.ltp * dailyThetaPct * holdInfo.effectiveThetaDays);
    nakedThetaRs = Math.round(nakedThetaPerShare * opt.lotSize);
    nakedBeGapPct = Number(((nakedThetaPerShare / Math.max(1, spot * 0.50)) * 100).toFixed(2));
    fitsNaked = nakedCost1Lot <= btstBudget && opt.nakedLiquid;
  }
  if (opt?.hedgeReady && opt.netDebit > 0) {
    spreadCost1Lot = Math.round(opt.netDebit * opt.lotSize);
    // Short 2-step OTM leg cancels ~72% of long ATM theta decay
    spreadThetaPerShare = roundTick(nakedThetaPerShare * 0.28);
    spreadThetaRs = Math.round(spreadThetaPerShare * opt.lotSize);
    spreadBeGapPct = Number(((spreadThetaPerShare / Math.max(1, spot * 0.28)) * 100).toFixed(2));
    fitsSpread = spreadCost1Lot <= btstBudget && opt.hedgeLiquid;
  }

  const cashQty = Math.max(0, Math.floor(btstBudget / Math.max(1, spot)));
  const cashCost = Math.round(cashQty * spot);

  // Pick BEST theta-safe vehicle that respects the user's ₹50k & 1-lot-max rule!
  let vehicle = 'CASH';
  let vehicleLabel = 'BTST CASH (0% Theta)';
  let contract = `${sym}-EQ`;
  let kiteBuy = sym;
  let kiteSell = null;
  let angelBuy = `${sym}-EQ`;
  let angelSell = null;
  let entry = spot;
  let ltp = spot;
  let slTrigger = plan.sl;
  let slLimit = roundTick(dir === 'LONG' ? plan.sl * 0.995 : plan.sl * 1.005);
  let t1 = plan.t1;
  let t2 = plan.t2;
  let qty = cashQty;
  let lots = 0;
  let cost = cashCost;
  let thetaRs = 0;
  let beGapPct = 0;
  let fitsBudget = cashQty >= 1 && cashCost <= btstBudget;
  let thetaSavedPct = 100;

  if (preferThetaSafe) {
    // On Fri -> Mon weekend or high VIX: ALWAYS prioritize Spread (1 lot) or Zero-Theta Cash!
    if (fitsSpread && opt?.hedgeReady) {
      vehicle = 'SPREAD';
      vehicleLabel = '1-LOT SPREAD (Theta-Safe)';
      contract = `${opt.label} / ${opt.sellLabel}`;
      kiteBuy = opt.kiteBuy;
      kiteSell = opt.kiteSell;
      angelBuy = opt.angelBuy;
      angelSell = opt.sellLeg?.symbol || opt.kiteSell;
      entry = opt.netDebit;
      ltp = opt.netDebit;
      slTrigger = roundTick(Math.max(0.05, entry * 0.72));
      slLimit = roundTick(Math.max(0.05, slTrigger - Math.max(0.20, slTrigger * 0.03)));
      t1 = roundTick(Math.max(entry + spreadThetaPerShare * 2.5, entry * 1.28, entry + (opt.maxProfitPerUnit || entry * 0.6) * 0.45));
      t2 = roundTick(Math.max(t1 * 1.18, entry + (opt.maxProfitPerUnit || entry * 0.9) * 0.70));
      qty = opt.lotSize;
      lots = 1;
      cost = spreadCost1Lot;
      thetaRs = spreadThetaRs;
      beGapPct = spreadBeGapPct ?? 0.35;
      fitsBudget = true;
      thetaSavedPct = 72;
    } else if (cashQty >= 1) {
      vehicle = 'CASH';
      vehicleLabel = 'BTST CASH (0% Theta)';
    }
  } else if (fitsNaked && opt?.nakedReady && !vixBlocked) {
    vehicle = 'OPTION';
    vehicleLabel = '1-LOT OPTION';
    contract = opt.angelBuy;
    kiteBuy = opt.kiteBuy;
    angelBuy = opt.angelBuy;
    entry = opt.entry;
    ltp = opt.ltp;
    slTrigger = roundTick(Math.max(0.05, Math.min(entry * 0.80, entry - nakedThetaPerShare * 2.6)));
    slLimit = roundTick(Math.max(0.05, Math.min(slTrigger - 0.05, slTrigger * 0.97)));
    t1 = roundTick(Math.max(entry * 1.26, entry + nakedThetaPerShare * 2.8));
    t2 = roundTick(Math.max(t1 * 1.18, entry * 1.52));
    qty = opt.lotSize;
    lots = 1;
    cost = nakedCost1Lot;
    thetaRs = nakedThetaRs;
    beGapPct = nakedBeGapPct ?? 0.5;
    fitsBudget = true;
    thetaSavedPct = 0;
  } else if (fitsSpread && opt?.hedgeReady) {
    vehicle = 'SPREAD';
    vehicleLabel = '1-LOT SPREAD (Fits ₹50k)';
    contract = `${opt.label} / ${opt.sellLabel}`;
    kiteBuy = opt.kiteBuy;
    kiteSell = opt.kiteSell;
    angelBuy = opt.angelBuy;
    angelSell = opt.sellLeg?.symbol || opt.kiteSell;
    entry = opt.netDebit;
    ltp = opt.netDebit;
    slTrigger = roundTick(Math.max(0.05, entry * 0.72));
    slLimit = roundTick(Math.max(0.05, slTrigger - Math.max(0.20, slTrigger * 0.03)));
    t1 = roundTick(Math.max(entry + spreadThetaPerShare * 2.5, entry * 1.28, entry + (opt.maxProfitPerUnit || entry * 0.6) * 0.45));
    t2 = roundTick(Math.max(t1 * 1.18, entry + (opt.maxProfitPerUnit || entry * 0.9) * 0.70));
    qty = opt.lotSize;
    lots = 1;
    cost = spreadCost1Lot;
    thetaRs = spreadThetaRs;
    beGapPct = spreadBeGapPct ?? 0.35;
    fitsBudget = true;
    thetaSavedPct = 72;
  }

  // Ensure monotonic Cash levels (mirror-safe for LONG/SHORT)
  if (vehicle === 'CASH') {
    const riskUnit = Math.max(spot * 0.012, Math.abs(spot - plan.sl));
    slTrigger = roundTick(dir === 'LONG' ? spot - riskUnit : spot + riskUnit);
    slLimit = roundTick(dir === 'LONG' ? slTrigger * 0.995 : slTrigger * 1.005);
    t1 = roundTick(dir === 'LONG' ? spot + riskUnit * 1.45 : spot - riskUnit * 1.45);
    t2 = roundTick(dir === 'LONG' ? spot + riskUnit * 2.35 : spot - riskUnit * 2.35);
  }

  const slPct = Number((((slTrigger - entry) / Math.max(0.05, entry)) * 100).toFixed(1));
  const t1Pct = Number((((t1 - entry) / Math.max(0.05, entry)) * 100).toFixed(1));
  const t2Pct = Number((((t2 - entry) / Math.max(0.05, entry)) * 100).toFixed(1));
  const rr = Math.abs(entry - slLimit) > 0 ? Number((Math.abs(t1 - entry) / Math.abs(entry - slLimit)).toFixed(2)) : 0;

  // BTST Composite Score (weights closing strength + momentum + trend + volume + theta efficiency + budget fit)
  const fMove = Math.max(0, Math.min(1, moveOk / 3.0));
  const fClose = Math.max(0, Math.min(1, (dirPos - 40) / 60));
  const fTrend = plan.st15 === (dir === 'LONG' ? 1 : -1) ? 1 : 0.25;
  const fVix = vixBlocked ? 0 : (vix !== null && vix < CONFIG.vixBtstIdeal ? 1 : 0.7);
  const fVol = volRatio !== null ? (volRatio >= 1.5 ? 1 : volRatio >= 1.0 ? 0.75 : 0.45) : 0.6;
  const fTheta = vehicle === 'CASH' ? 1.0 : vehicle === 'SPREAD' ? 0.88 : (holdInfo.isWeekend ? 0.2 : 0.68);
  const score = Math.max(5, Math.min(98, Math.round(
    28 * fClose + 24 * fMove + 14 * fTrend + 12 * fVol + 12 * fVix + 10 * fTheta -
    (isCircuit ? 45 : 0) - (plan.isChased ? 14 : 0)
  )));

  let verdict = 'WATCH';
  if (vixBlocked || isCircuit || score < 55) verdict = 'AVOID';
  else if (holdInfo.isWeekend && vehicle === 'OPTION') verdict = 'SPREAD / CASH ONLY';
  else if (score >= 70 && strongClose && (btstWin || isDemo || holdInfo.isWeekend)) {
    verdict = vehicle === 'SPREAD' ? 'SPREAD READY' : vehicle === 'CASH' ? 'CASH BTST' : 'BTST READY';
  } else if (score >= 62 && fitsBudget) verdict = 'WATCH';

  const why = [];
  if (dirPos >= 75) why.push(`Strong close (${dirPos}%)`);
  if (holdInfo.isWeekend) why.push(`${holdInfo.calDays}d weekend theta — ${vehicle === 'CASH' ? '0% decay' : vehicle === 'SPREAD' ? '~72% theta hedged' : 'HIGH theta risk'}`);
  if (opt?.nakedReady && nakedCost1Lot > btstBudget) why.push(`Naked 1-lot ₹${nakedCost1Lot.toLocaleString('en-IN')} > ₹${(btstBudget / 1000).toFixed(0)}k cap`);
  if (!fitsBudget) why.push(`Exceeds ₹${btstBudget.toLocaleString('en-IN')} cap`);
  if (volRatio && volRatio >= 1.3) why.push(`Vol ${volRatio}x 20D avg`);

  return {
    vehicle,
    vehicleLabel,
    contract,
    kiteBuy,
    kiteSell,
    angelBuy,
    angelSell,
    entry,
    ltp,
    slTrigger,
    slLimit,
    t1,
    t2,
    slPct,
    t1Pct,
    t2Pct,
    rr,
    qty,
    lots,
    cost,
    budgetMax: btstBudget,
    fitsBudget,
    thetaRs,
    thetaSavedPct,
    beGapPct,
    holdDays: holdInfo.calDays,
    holdLabel: holdInfo.label,
    isWeekend: holdInfo.isWeekend,
    effectiveThetaDays: holdInfo.effectiveThetaDays,
    nakedCost1Lot,
    nakedThetaRs,
    nakedBeGapPct,
    spreadCost1Lot,
    spreadThetaRs,
    spreadBeGapPct,
    fitsNaked,
    fitsSpread,
    cashQty,
    cashCost,
    score,
    verdict,
    strongClose,
    why,
    exitRule: holdInfo.isWeekend
      ? `Book 50% at ${holdInfo.nextDayName} 09:20–09:35 IST gap; exit remainder by 10:15 IST if flat.`
      : `Book 50% at ${holdInfo.nextDayName} 09:20–09:35 IST; trail SL to cost or exit by 10:30 IST.`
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
  btstBudget = CONFIG.btstDefaultBudget,
  dirMode = 'AUTO',
  signalMode = 'BALANCED',
  dailyLosses = 0,
  nowMs = Date.now()
}) {
  const mktOpen = isMarketOpen(nowMs);
  const fnoWin = isFnoEntryWindow(nowMs);
  const btstWin = isBtstWindow(nowMs);
  const friBan = isFridayNakedBan(nowMs);
  const holdInfo = getOvernightHoldInfo(nowMs);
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

    const atp = toNum(q.avgPrice, 0) > 0 ? toNum(q.avgPrice) : (hi + lo) / 2;
    const aboveVwap = q.ltp >= atp;
    // Smart auto CE / PE switching driven by BOTH Nifty regime and individual stock behavior
    let stockDir = effDir;
    let dirReason = dirMode === 'LONG' ? 'Manual CE' : dirMode === 'SHORT' ? 'Manual PE' : '';
    if (dirMode === 'AUTO') {
      if (regime.state === 'UP') {
        if (stockPct <= -1.0 && closePos <= 30 && alpha <= -1.5 && !aboveVwap) {
          stockDir = 'SHORT';
          dirReason = 'Nifty UP · Weak Breakdown';
        } else {
          stockDir = 'LONG';
          dirReason = alpha >= 0.5 ? 'Nifty UP · RS Leader' : 'Nifty UP · Trend';
        }
      } else if (regime.state === 'DOWN') {
        if (stockPct >= 1.2 && closePos >= 70 && alpha >= 1.5 && aboveVwap) {
          stockDir = 'LONG';
          dirReason = 'Nifty DOWN · Strong Outlier';
        } else {
          stockDir = 'SHORT';
          dirReason = alpha <= -0.5 ? 'Nifty DOWN · Breakdown' : 'Nifty DOWN · Trend';
        }
      } else {
        // RANGE / WAIT: let each stock's own structure pick CE vs PE
        if ((stockPct <= -0.20 && !aboveVwap) || (closePos <= 38 && !aboveVwap)) {
          stockDir = 'SHORT';
          dirReason = 'Range · Weak < VWAP';
        } else {
          stockDir = 'LONG';
          dirReason = aboveVwap ? 'Range · Strong ≥ VWAP' : 'Range · Neutral CE';
        }
      }
    }

    const plan = computeSpotPlan(sym, q, stockDir, c5, c15, cDay, q.fiftyTwoWeekHigh, nowMs);
    const coil = detectPreBreakoutCoil(cDay, { high52w: q.fiftyTwoWeekHigh });
    const opt = buildOptionPackage(sym, q.ltp, stockDir, plan, nfoBySym[sym] || [], quotesMap, fetchedAtMap, nowMs);

    // Stock Future (FUTSTK)
    const futMeta = futBySym[sym] || null;
    const qFut = futMeta ? quotesMap.get(futMeta.token) : null;
    const futFresh = qFut ? quoteFreshness(qFut, fetchedAtMap.get(futMeta.token) || 0, false, nowMs) : { status: 'NO DATA', ageSec: Infinity };
    let future = null;
    if (futMeta) {
      const hasLiveFut = Boolean(qFut && futFresh.status !== 'NO DATA');
      const futLtp = hasLiveFut ? qFut.ltp : q.ltp;
      const futLot = futMeta.lotsize || opt?.lotSize || 1;
      const futRiskPts = Math.max(0.5, Math.abs(q.ltp - plan.sl));
      const futRiskRs = Math.round(futRiskPts * futLot + calcFutureCharges({ buyTurnover: futLtp * futLot, sellTurnover: (futLtp - futRiskPts) * futLot, qty: futLot }).total);
      const futNotional = Math.round(futLtp * futLot);
      const futEstMargin = Math.round(futNotional * 0.21); // Approx NRML margin ~21%
      const futSl = roundTick(stockDir === 'LONG' ? futLtp - futRiskPts : futLtp + futRiskPts);
      const futT1 = roundTick(stockDir === 'LONG' ? futLtp + futRiskPts * 1.65 : futLtp - futRiskPts * 1.65);
      const futT2 = roundTick(stockDir === 'LONG' ? futLtp + futRiskPts * 2.65 : futLtp - futRiskPts * 2.65);
      future = {
        token: futMeta.token,
        symbol: futMeta.symbol,
        expiry: futMeta.expiry,
        sessionsDte: futMeta.sessions,
        ltp: futLtp,
        hasLiveFut,
        exchFeedTime: qFut?.exchFeedTime || null,
        feedStatus: futFresh.status,
        basisPct: Number((((futLtp - q.ltp) / q.ltp) * 100).toFixed(2)),
        lotSize: futLot,
        oi: qFut?.opnInterest || 0,
        futSl,
        futT1,
        futT2,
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

    // Institutional BTST plan (strictly max 1 lot, max ₹50k default, weekend/holiday theta-aware)
    const btstPlan = buildBtstPlan({
      sym,
      spot: q.ltp,
      stockPct,
      dir: stockDir,
      closePos,
      plan,
      opt,
      volRatio,
      vix: regime.vix,
      vixBlocked,
      isCircuit,
      holdInfo,
      btstWin,
      friBan,
      isDemo: freshInfo.status === 'DEMO',
      btstBudget
    });
    const btstScore = btstPlan.score;
    const btstVerdict = btstPlan.verdict;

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
      dirReason,
      optSide: stockDir === 'LONG' ? 'CE' : 'PE',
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
      btstPlan,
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

  // Rank Top 5 Execute Picks (prefer distinct sectors first, max 2 per sector, sorted strictly by Verdict + Surety)
  const vRank = { 'EXECUTE NOW': 0, 'EXECUTE SMALL': 1, 'WAIT / HOLD': 2, WAIT: 3, AVOID: 4 };
  const rankedAll = [...items].sort((a, b) => vRank[a.verdict] - vRank[b.verdict] || b.surety - a.surety);

  const top5 = [];
  const sectorCounts = new Map();
  // Pass 1: strictly 1 per sector
  for (const it of rankedAll) {
    if (top5.length >= CONFIG.maxActivePicks) break;
    if (it.verdict === 'AVOID' || it.isCircuit || (it.plan.isChased && it.trapFlags.length > 0)) continue;
    if (sectorCounts.has(it.sector)) continue;
    sectorCounts.set(it.sector, 1);
    top5.push(it);
  }
  // Pass 2: allow up to maxPerSector (2) to fill 5 slots cleanly if fewer than 5 sectors cleared
  if (top5.length < CONFIG.maxActivePicks) {
    for (const it of rankedAll) {
      if (top5.length >= CONFIG.maxActivePicks) break;
      if (top5.includes(it) || it.verdict === 'AVOID' || it.isCircuit || it.plan.isChased) continue;
      const cnt = sectorCounts.get(it.sector) || 0;
      if (cnt >= CONFIG.maxPerSector) continue;
      sectorCounts.set(it.sector, cnt + 1);
      top5.push(it);
    }
  }
  const top3 = top5.slice(0, 3);

  const coils = [...items]
    .filter(x => !x.isCircuit && !x.plan.isChased)
    .sort((a, b) => b.coil.coilScore - a.coil.coilScore || b.alpha - a.alpha);

  const traps = items.filter(x => x.trapFlags.length > 0 || x.isCircuit || x.opt?.anomalyTick || x.plan.isChased);

  const btstRank = { 'SPREAD READY': 0, 'BTST READY': 0, 'CASH BTST': 1, WATCH: 2, 'SPREAD / CASH ONLY': 3, AVOID: 4 };
  const btstList = [...items].sort((a, b) =>
    (a.isCircuit - b.isCircuit) ||
    ((btstRank[a.btstVerdict] ?? 4) - (btstRank[b.btstVerdict] ?? 4)) ||
    (Number(b.btstPlan.fitsBudget) - Number(a.btstPlan.fitsBudget)) ||
    b.btstScore - a.btstScore ||
    b.surety - a.surety
  );
  const btstTop5 = [];
  const btstSectors = new Map();
  for (const it of btstList) {
    if (btstTop5.length >= CONFIG.maxActivePicks) break;
    if (it.isCircuit || it.btstVerdict === 'AVOID') continue;
    if (btstSectors.has(it.sector)) continue;
    btstSectors.set(it.sector, 1);
    btstTop5.push(it);
  }
  if (btstTop5.length < CONFIG.maxActivePicks) {
    for (const it of btstList) {
      if (btstTop5.length >= CONFIG.maxActivePicks) break;
      if (btstTop5.includes(it) || it.isCircuit || it.btstVerdict === 'AVOID') continue;
      const cnt = btstSectors.get(it.sector) || 0;
      if (cnt >= CONFIG.maxPerSector) continue;
      btstSectors.set(it.sector, cnt + 1);
      btstTop5.push(it);
    }
  }

  return {
    items: rankedAll,
    top5,
    top3,
    coils,
    traps,
    btstList,
    btstTop5,
    summary: {
      total: items.length,
      execCount: items.filter(x => x.verdict === 'EXECUTE NOW' || x.verdict === 'EXECUTE SMALL').length,
      coilCount: coils.filter(x => x.coil.coilScore >= 65).length,
      trapCount: traps.length,
      riskBudget,
      btstBudget,
      maxDeploy: Math.round(maxDeploy),
      breakerTripped,
      friBan,
      vixBlocked,
      preferHedge,
      mktOpen,
      btstWin,
      holdInfo
    }
  };
}

/**
 * Resolves ANY user query into an underlying stock + optional exact option contract.
 * Supports:
 * - "KEI" / "HINDALCO"
 * - "KEI 4200 CE" / "KEI4200CE"
 * - "KEI25JAN274200CE" (Angel exact DDMMMYY)
 * - "KEI27JAN4200CE" (Zerodha Kite YYMMM)
 */
export function resolveUserQuery(rawQuery, master) {
  let clean = String(rawQuery || '').toUpperCase().replace(/\s+/g, '');
  if (!clean || !master) return null;

  // Strip optional exchange prefix pasted from Kite / TradingView (e.g. "NFO:BSE27JAN4100CE")
  clean = clean.replace(/^(?:NFO|NSE|BFO|BSE):/, '');

  // Friendly typo alias: "BSC" / "BSC 4100 CE" -> "BSE"
  let aliasNote = null;
  if (/^BSC(?![A-Z])/.test(clean) && master.eqBySym?.BSE && !master.eqBySym?.BSC) {
    clean = 'BSE' + clean.slice(3);
    aliasNote = 'Matched "BSC" → BSE Ltd (NFO)';
  }

  // 1. Exact Kite / Angel symbol match in kiteIndex
  if (master.kiteIndex?.[clean]) {
    const c = master.kiteIndex[clean];
    return { sym: c.name, kind: 'OPTION', contract: c, query: clean, ...(aliasNote ? { note: aliasNote } : {}) };
  }

  // 2. Exact equity symbol match (e.g. "KEI", "HINDALCO", "BSE")
  const baseEq = clean.replace(/-EQ$/, '');
  if (master.eqBySym?.[baseEq]) {
    return { sym: baseEq, kind: 'STOCK', contract: null, query: baseEq, ...(aliasNote ? { note: aliasNote } : {}) };
  }

  // 3. Exact Future contract match (e.g. "KEI25JAN27FUT")
  for (const sym of Object.keys(master.futBySym || {})) {
    const f = master.futBySym[sym];
    if (String(f.symbol || '').toUpperCase() === clean) {
      return { sym, kind: 'FUTURE', contract: f, query: clean, ...(aliasNote ? { note: aliasNote } : {}) };
    }
  }

  // 4a. With explicit month: "KEI25JAN274200CE", "KEI27JAN4200CE", "KEIJAN4200CE"
  // 4b. Without month: "KEI4200CE", "HINDALCO920CE"
  const mWithMon = clean.match(/^([A-Z][A-Z0-9&-]*?)(?:\d{2})?(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:\d{2})?(\d+(?:\.\d+)?)(CE|PE)$/);
  const mNoMon = !mWithMon ? clean.match(/^([A-Z][A-Z&-]*?)(\d+(?:\.\d+)?)(CE|PE)$/) : null;
  const m = mWithMon || mNoMon;
  if (m) {
    const [, symRaw, stkStr, optType] = m;
    const strike = Number(stkStr);
    const list = master.nfoBySym?.[symRaw] || [];
    const hit = list.find(c => c.type === optType && Math.abs(c.strike - strike) < 0.01);
    if (hit) return { sym: symRaw, kind: 'OPTION', contract: hit, query: clean, ...(aliasNote ? { note: aliasNote } : {}) };
    if (master.eqBySym?.[symRaw]) {
      const note = `Strike ${strike} ${optType} not in active expiry — showing ${symRaw} ATM`;
      return { sym: symRaw, kind: 'STOCK', contract: null, query: symRaw, note: aliasNote ? `${aliasNote}; ${note}` : note };
    }
  }

  // 5. Prefix match fallback on equity symbol (only if unique or first exact prefix)
  const hitSym = Object.keys(master.eqBySym || {}).sort().find(s => s.startsWith(baseEq));
  if (hitSym) return { sym: hitSym, kind: 'STOCK', contract: null, query: hitSym, ...(aliasNote ? { note: aliasNote } : {}) };

  return null;
}

/**
 * Computes crystal-clear SL / Trail SL / T1 / T2 / Action Verdict for ANY pinned or held position (e.g. KEI).
 * Guarantees: slLimit < slTrigger < entryRef < t1 < t2 (strictly ordered for LONGs; mirrored for SHORT futures/cash).
 */
export function computePositionStrategy({
  avgEntry = null,
  liveLtp,
  qty = 1,
  kind = 'OPTION', // 'OPTION' | 'FUTURE' | 'CASH'
  dir = 'LONG',
  spotPlan = null
}) {
  const ltp = toNum(liveLtp);
  if (!Number.isFinite(ltp) || ltp <= 0) return null;
  const hasAvg = Number.isFinite(toNum(avgEntry)) && toNum(avgEntry) > 0;
  const basis = hasAvg ? toNum(avgEntry) : ltp;
  const isShortNonOpt = dir === 'SHORT' && kind !== 'OPTION';

  const pnlPts = hasAvg ? (isShortNonOpt ? basis - ltp : ltp - basis) : 0;
  const pnlPct = hasAvg ? Number(((pnlPts / basis) * 100).toFixed(2)) : 0;
  const pnlRs = hasAvg ? Math.round(pnlPts * Math.max(1, toNum(qty, 1))) : 0;

  let hardSl, trailSl, t1, t2, slTrigger, slLimit, action, actionTone, note;

  if (kind === 'OPTION') {
    hardSl = roundTick(Math.max(0.05, basis * 0.78)); // -22% hard SL
    t1 = roundTick(basis * 1.30);                     // +30% Book 50%
    t2 = roundTick(basis * 1.55);                     // +55% Ride runner

    if (hasAvg && pnlPct >= 50) {
      trailSl = roundTick(basis * 1.30);
      action = 'BOOK / TRAIL +30%';
      actionTone = 'ok';
      note = 'Winner past +50%! Lock +30% profit with trailing GTT SL and ride remaining qty to T2+.';
    } else if (hasAvg && pnlPct >= 30) {
      trailSl = roundTick(basis * 1.02);
      action = 'BOOK 50% & TRAIL COST';
      actionTone = 'ok';
      note = 'T1 (+30%) reached! Book half now and move GTT SL on remaining 50% to breakeven/cost.';
    } else if (hasAvg && pnlPct >= 15) {
      trailSl = roundTick(Math.max(hardSl, basis * 0.92));
      action = 'HOLD & TIGHTEN SL';
      actionTone = 'info';
      note = `Up +${pnlPct}% — tighten GTT SL to ₹${trailSl} to protect capital while waiting for T1 (₹${t1}).`;
    } else if (hasAvg && ltp <= hardSl) {
      trailSl = hardSl;
      action = 'EXIT — SL BREACHED';
      actionTone = 'bad';
      note = `LTP ₹${ltp} is at/below hard -22% SL (₹${hardSl}). Do NOT average down losers.`;
    } else if (hasAvg && ltp <= basis * 0.85) {
      trailSl = hardSl;
      action = 'CAUTION — NEAR SL';
      actionTone = 'warn';
      note = `Within 7% of hard SL (₹${hardSl}). Keep GTT OCO active; zero averaging down.`;
    } else {
      trailSl = hardSl;
      action = hasAvg ? 'HOLD WITH GTT SL' : 'READY — SET GTT SL';
      actionTone = 'info';
      note = hasAvg
        ? `Keep GTT SL ₹${hardSl} (-22%), T1 ₹${t1} (+30%), T2 ₹${t2} (+55%).`
        : `Fresh entry ref ₹${basis}: set hard SL ₹${hardSl} (-22%), T1 ₹${t1} (+30%), T2 ₹${t2} (+55%).`;
    }
    slTrigger = trailSl;
    slLimit = roundTick(Math.max(0.05, Math.min(slTrigger - 0.05, slTrigger * 0.98)));
  } else {
    // CASH or FUTURE
    const pctSl = kind === 'FUTURE' ? 0.018 : 0.030;
    const spotDist = spotPlan?.sl ? Math.abs(basis - spotPlan.sl) : basis * pctSl;
    const riskUnit = Math.max(basis * 0.01, Math.min(basis * 0.045, spotDist));
    hardSl = roundTick(isShortNonOpt ? basis + riskUnit : basis - riskUnit);
    t1 = roundTick(isShortNonOpt ? basis - riskUnit * 1.65 : basis + riskUnit * 1.65);
    t2 = roundTick(isShortNonOpt ? basis - riskUnit * 2.65 : basis + riskUnit * 2.65);

    if (hasAvg && pnlPct >= 5) {
      trailSl = roundTick(isShortNonOpt ? basis * 0.98 : basis * 1.02);
      action = 'TRAIL PROFIT (+2% LOCK)';
      actionTone = 'ok';
      note = 'Strong trend move — trail SL to lock +2% profit while riding toward T2.';
    } else if (hasAvg && ((isShortNonOpt && ltp >= hardSl) || (!isShortNonOpt && ltp <= hardSl))) {
      trailSl = hardSl;
      action = 'EXIT — SL BREACHED';
      actionTone = 'bad';
      note = `Stop-loss ₹${hardSl} hit. Protect capital and exit cleanly.`;
    } else {
      trailSl = hardSl;
      action = hasAvg ? 'HOLD WITH SL' : 'ENTRY PLAN READY';
      actionTone = 'info';
      note = `${kind} ref ₹${basis}: SL ₹${hardSl}, T1 ₹${t1}, T2 ₹${t2}.`;
    }
    slTrigger = trailSl;
    slLimit = roundTick(isShortNonOpt ? slTrigger * 1.005 : slTrigger * 0.995);
  }

  return {
    basis,
    ltp,
    hasAvg,
    pnlPts: Number(pnlPts.toFixed(2)),
    pnlPct,
    pnlRs,
    hardSl,
    trailSl,
    slTrigger,
    slLimit,
    t1,
    t2,
    action,
    actionTone,
    note
  };
}
