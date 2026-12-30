/**
 * Fortress v13.0 — Technical Indicators, Pre-Breakout Coil & Numeric Coercion
 *
 * FIX vs v12.7:
 * Coerces Angel One numeric strings (e.g. "25407.55") safely via toNum() so live quotes
 * never silently drop to NO DATA / 0%.
 */
import { toIstDate } from './calendar.js';

export function toNum(v, fallback = NaN) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeQuote(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ltp = toNum(raw.ltp);
  if (!Number.isFinite(ltp) || ltp <= 0) return null;
  const depthBuy = Array.isArray(raw.depth?.buy) ? raw.depth.buy : [];
  const depthSell = Array.isArray(raw.depth?.sell) ? raw.depth.sell : [];
  const bestBid = toNum(depthBuy[0]?.price, 0);
  const bestAsk = toNum(depthSell[0]?.price, 0);
  return {
    ...raw,
    symbolToken: String(raw.symbolToken || raw.token || ''),
    ltp,
    open: toNum(raw.open, ltp),
    high: toNum(raw.high, ltp),
    low: toNum(raw.low, ltp),
    close: toNum(raw.close, ltp),
    avgPrice: toNum(raw.avgPrice, 0),
    netChange: toNum(raw.netChange, NaN),
    percentChange: toNum(raw.percentChange, NaN),
    tradeVolume: toNum(raw.tradeVolume, 0),
    opnInterest: toNum(raw.opnInterest, 0),
    totBuyQuan: toNum(raw.totBuyQuan, 0),
    totSellQuan: toNum(raw.totSellQuan, 0),
    fiftyTwoWeekHigh: toNum(raw['52WeekHigh'] ?? raw.fiftyTwoWeekHigh, 0),
    fiftyTwoWeekLow: toNum(raw['52WeekLow'] ?? raw.fiftyTwoWeekLow, 0),
    bestBid: bestBid > 0 ? bestBid : null,
    bestAsk: bestAsk > 0 ? bestAsk : null,
    hasDepth: bestBid > 0 && bestAsk > 0 && bestAsk >= bestBid
  };
}

export function calcPctChange(q) {
  if (!q) return null;
  const ltp = toNum(q.ltp);
  if (!Number.isFinite(ltp)) return null;
  const pct = toNum(q.percentChange);
  if (Number.isFinite(pct) && pct !== 0) return pct;
  const close = toNum(q.close);
  if (Number.isFinite(close) && close > 0) return ((ltp - close) / close) * 100;
  const nc = toNum(q.netChange);
  if (Number.isFinite(nc) && ltp - nc > 0) return (nc / (ltp - nc)) * 100;
  return 0;
}

export function closedOnly(candles, intervalMins, nowMs = Date.now()) {
  if (!Array.isArray(candles)) return [];
  return candles.filter(k => k.t + intervalMins * 60000 <= nowMs);
}

export function sma(values, period) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    out.push(i >= period - 1 ? sum / period : sum / (i + 1));
  }
  return out;
}

export function ema(values, period) {
  const out = [];
  if (!values.length) return out;
  const k = 2 / (period + 1);
  out.push(values[0]);
  for (let i = 1; i < values.length; i++) {
    out.push(out[i - 1] + (values[i] - out[i - 1]) * k);
  }
  return out;
}

export function rsi(closes, period = 14) {
  if (closes.length < 2) return closes.map(() => 50);
  const out = [50];
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (i <= period) {
      avgGain += gain / period;
      avgLoss += loss / period;
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    out.push(avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + rs));
  }
  return out;
}

export function macdSeries(candles) {
  const closes = candles.map(k => k.c);
  const fast = ema(closes, 12);
  const slow = ema(closes, 26);
  const line = fast.map((v, i) => v - slow[i]);
  const signal = ema(line, 9);
  const hist = line.map((v, i) => v - signal[i]);
  return { line, signal, hist };
}

export function atr(candles, period = 14) {
  if (!candles.length) return [];
  const tr = candles.map((k, i) =>
    i === 0
      ? k.h - k.l
      : Math.max(k.h - k.l, Math.abs(k.h - candles[i - 1].c), Math.abs(k.l - candles[i - 1].c))
  );
  const out = [];
  for (let i = 0; i < tr.length; i++) {
    if (i < period) {
      out.push(tr.slice(0, i + 1).reduce((a, b) => a + b, 0) / (i + 1));
    } else {
      out.push((out[i - 1] * (period - 1) + tr[i]) / period);
    }
  }
  return out;
}

export function supertrend(candles, period = 10, mult = 3) {
  if (!candles.length) return [];
  const a = atr(candles, period);
  let upper = 0;
  let lower = 0;
  let dir = 1;
  return candles.map((k, i) => {
    const mid = (k.h + k.l) / 2;
    const basicUp = mid + mult * a[i];
    const basicDn = mid - mult * a[i];
    const prevClose = candles[i - 1]?.c ?? k.c;
    upper = i === 0 ? basicUp : (basicUp < upper || prevClose > upper ? basicUp : upper);
    lower = i === 0 ? basicDn : (basicDn > lower || prevClose < lower ? basicDn : lower);
    if (i > 0) {
      if (k.c > upper) dir = 1;
      else if (k.c < lower) dir = -1;
    }
    return { dir, upper, lower };
  });
}

export function computeSessionVwapSeries(candles, istDateStr) {
  let pv = 0;
  let vSum = 0;
  return candles.map(k => {
    if (toIstDate(k.t) !== istDateStr) return null;
    const v = Math.max(0, Number(k.v) || 0);
    pv += ((k.h + k.l + k.c) / 3) * v;
    vSum += v;
    return vSum > 0 ? pv / vSum : null;
  });
}

export function computeSessionVwap(candles, istDateStr) {
  const s = computeSessionVwapSeries(candles, istDateStr);
  for (let i = s.length - 1; i >= 0; i--) if (s[i] !== null) return s[i];
  return null;
}

export function ibs(candle) {
  if (!candle) return 0.5;
  const rng = candle.h - candle.l;
  if (rng <= 0) return 0.5;
  return (candle.c - candle.l) / rng;
}

/**
 * T-1 Pre-Breakout Coil & Accumulation Detector
 * Built from Strategy v5.3 backtest proof (NR2/NR4/NR7, VCP Volume Dry-Up, Connors RSI(2)+IBS).
 * Returns honest predictive setup scores — never claims to foresee impossible 18,000% spikes.
 */
export function detectPreBreakoutCoil(dailyCandles, opts = {}) {
  const c = Array.isArray(dailyCandles) ? dailyCandles : [];
  if (c.length < 5) {
    return {
      pattern: 'INSUFFICIENT_DATA',
      coilScore: 0,
      isNr2: false,
      isNr4: false,
      isNr7: false,
      volDryUp: false,
      volDryRatio: null,
      rsi2: null,
      ibsVal: null,
      near52wPct: null,
      stage2Up: false,
      reasons: ['Need ≥ 5 daily candles']
    };
  }

  const last = c[c.length - 1];
  const prev = c[c.length - 2];
  const ranges = c.map(k => Math.max(0.0001, k.h - k.l));
  const lastRange = ranges[ranges.length - 1];
  const lastRangePct = (lastRange / Math.max(0.01, last.c)) * 100;

  const isNr2 = lastRange < ranges[ranges.length - 2];
  const isNr4 = c.length >= 4 && lastRange <= Math.min(...ranges.slice(-4));
  const isNr7 = c.length >= 7 && lastRange <= Math.min(...ranges.slice(-7));

  const volSlice = c.slice(-21, -1).map(k => Math.max(0, k.v || 0));
  const avgVol = volSlice.length ? volSlice.reduce((a, b) => a + b, 0) / volSlice.length : 0;
  const volDryRatio = avgVol > 0 ? last.v / avgVol : null;
  const volDryUp = volDryRatio !== null && volDryRatio <= 0.78 && Math.abs((last.c - prev.c) / Math.max(0.01, prev.c)) <= 0.016;

  const closes = c.map(k => k.c);
  const rsi2Arr = rsi(closes, 2);
  const rsi2 = Number(rsi2Arr[rsi2Arr.length - 1].toFixed(1));
  const ibsVal = Number(ibs(last).toFixed(2));
  const twoDayFlush = c.length >= 3 && last.c < prev.c && prev.c < c[c.length - 3].c;
  const connorsDip = rsi2 <= 18 && ibsVal <= 0.28;

  const ema20Arr = ema(closes, 20);
  const ema50Arr = ema(closes, Math.min(50, closes.length));
  const lastEma20 = ema20Arr[ema20Arr.length - 1];
  const lastEma50 = ema50Arr[ema50Arr.length - 1];
  const stage2Up = last.c >= lastEma20 * 0.985 && lastEma20 >= lastEma50 * 0.99;

  const highRef = opts.high52w > 0 ? opts.high52w : Math.max(...c.map(k => k.h));
  const near52wPct = highRef > 0 ? Number((((highRef - last.c) / highRef) * 100).toFixed(2)) : null;

  let score = 35;
  const reasons = [];
  if (isNr7) { score += 24; reasons.push(`NR7 tightest 7-day range (${lastRangePct.toFixed(2)}%)`); }
  else if (isNr4) { score += 17; reasons.push(`NR4 tightest 4-day range (${lastRangePct.toFixed(2)}%)`); }
  else if (isNr2) { score += 9; reasons.push(`NR2 contraction (${lastRangePct.toFixed(2)}%)`); }

  if (volDryUp) { score += 18; reasons.push(`VCP volume dry-up (${(volDryRatio * 100).toFixed(0)}% of 20D avg)`); }
  if (near52wPct !== null && near52wPct <= 4.0) { score += 12; reasons.push(`${near52wPct.toFixed(1)}% from high (low overhead supply)`); }
  if (stage2Up) { score += 10; reasons.push('Above rising EMA20/EMA50 structure'); }
  if (connorsDip) {
    score += twoDayFlush ? 20 : 12;
    reasons.push(`Flush bounce setup (RSI2 ${rsi2}, IBS ${ibsVal})`);
  }

  let pattern = 'CONSOLIDATION';
  if (isNr7 && volDryUp) pattern = 'NR7_VCP_COIL';
  else if (isNr7) pattern = 'NR7_COIL';
  else if (isNr4 && volDryUp) pattern = 'NR4_VCP_COIL';
  else if (connorsDip && twoDayFlush) pattern = 'FLUSH_BOUNCE';
  else if (volDryUp && stage2Up) pattern = 'VCP_DRY_UP';
  else if (isNr4 || isNr2) pattern = 'RANGE_COIL';
  else if (near52wPct !== null && near52wPct <= 2.5 && stage2Up) pattern = 'HIGH_TIGHT_BASE';

  return {
    pattern,
    coilScore: Math.max(5, Math.min(98, Math.round(score))),
    isNr2,
    isNr4,
    isNr7,
    lastRangePct: Number(lastRangePct.toFixed(2)),
    volDryUp,
    volDryRatio: volDryRatio !== null ? Number(volDryRatio.toFixed(2)) : null,
    rsi2,
    ibsVal,
    near52wPct,
    stage2Up,
    ema20: Number(lastEma20.toFixed(2)),
    ema50: Number(lastEma50.toFixed(2)),
    reasons: reasons.length ? reasons : ['Standard daily range — no tight coil yet']
  };
}
