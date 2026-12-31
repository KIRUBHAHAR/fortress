/**
 * Fortress v13.0 — Clearly-Labelled Offline DEMO Preview Dataset
 *
 * IMPORTANT: Used ONLY when no Cloudflare Worker URL + APP_PASS is connected yet,
 * so the user can inspect charts, Top-3 picks, T-1 coils, payoff lab & trap radar immediately.
 * Every quote carries isDemo: true and displays an explicit DEMO badge — NEVER pretends to be live.
 */
import { getActiveNseMonthlyExpiry } from './calendar.js';
import { normalizeQuote } from './indicators.js';

function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function genDailyCandles(basePrice, days, profile, seed) {
  const rnd = seededRand(seed);
  const candles = [];
  const end = Date.UTC(2026, 11, 30, 10, 0, 0);
  let p = basePrice * (profile === 'crash' ? 1.18 : profile === 'strong' ? 0.90 : 0.96);

  for (let i = days; i >= 1; i--) {
    const t = end - i * 86400000;
    const isLast = i === 1;
    const isCoilTail = (profile === 'nr7' && i <= 3) || (profile === 'vcp' && i <= 4);
    const drift = profile === 'strong' ? 0.0038 : profile === 'crash' ? -0.004 : profile === 'flush' && i <= 2 ? -0.017 : 0.0012;
    const volScale = isCoilTail ? 0.0055 : profile === 'crash' && isLast ? 0.14 : 0.019;
    const chg = (rnd() - 0.48) * volScale + drift;
    const o = p;
    const c = isLast ? basePrice : Math.max(5, p * (1 + chg));
    const spread = isCoilTail ? Math.max(0.004, rnd() * 0.007) : Math.max(0.008, rnd() * volScale * 1.15);
    const h = Math.max(o, c) * (1 + spread * 0.55);
    const l = Math.min(o, c) * (1 - spread * 0.45);
    const baseVol = 1500000;
    const v = Math.round(baseVol * (isCoilTail ? 0.52 + rnd() * 0.18 : (isLast && profile === 'strong' ? 1.95 : 0.8 + rnd() * 0.7)));
    candles.push({ t, o: +o.toFixed(2), h: +h.toFixed(2), l: +l.toFixed(2), c: +c.toFixed(2), v });
    p = c;
  }
  return candles;
}

function genIntraday5m(lastClose, dayPct, seed) {
  const rnd = seededRand(seed + 77);
  const candles = [];
  const start = Date.UTC(2026, 11, 30, 3, 45, 0); // 09:15 IST
  const open = lastClose / (1 + dayPct / 100);
  let p = open;
  const bars = 48;
  for (let i = 0; i < bars; i++) {
    const t = start + i * 300000;
    const target = open + ((lastClose - open) * (i + 1)) / bars;
    const noise = (rnd() - 0.5) * lastClose * 0.0038;
    const c = i === bars - 1 ? lastClose : Math.max(1, target + noise);
    const o = p;
    const h = Math.max(o, c) + rnd() * lastClose * 0.0018;
    const l = Math.min(o, c) - rnd() * lastClose * 0.0018;
    const v = Math.round(45000 + rnd() * 65000 + (i < 3 || i > 40 ? 45000 : 0));
    candles.push({ t, o: +o.toFixed(2), h: +h.toFixed(2), l: +l.toFixed(2), c: +c.toFixed(2), v });
    p = c;
  }
  return candles;
}

function gen15mFrom5m(c5) {
  const out = [];
  for (let i = 0; i < c5.length; i += 3) {
    const chunk = c5.slice(i, i + 3);
    if (!chunk.length) break;
    out.push({
      t: chunk[0].t,
      o: chunk[0].o,
      h: Math.max(...chunk.map(k => k.h)),
      l: Math.min(...chunk.map(k => k.l)),
      c: chunk[chunk.length - 1].c,
      v: chunk.reduce((s, k) => s + k.v, 0)
    });
  }
  return out;
}

export function buildDemoDataset() {
  const exp = getActiveNseMonthlyExpiry(Date.UTC(2026, 11, 30, 6, 0, 0), 10);
  const specs = [
    { sym: 'DIVISLAB', sector: 'PHARMA', ltp: 13180, pct: 1.85, lot: 100, step: 100, optLtp: 540.6, profile: 'strong', seed: 11 },
    { sym: 'ICICIBANK', sector: 'BANK', ltp: 1668, pct: 1.42, lot: 1400, step: 20, optLtp: 36.2, profile: 'nr7', seed: 22 },
    { sym: 'INDIGO', sector: 'TRAVEL', ltp: 5442, pct: 2.05, lot: 300, step: 50, optLtp: 179.6, profile: 'strong', seed: 33 },
    { sym: 'SUNPHARMA', sector: 'PHARMA', ltp: 2174, pct: 1.15, lot: 1750, step: 20, optLtp: 52.1, profile: 'vcp', seed: 44 },
    { sym: 'HDFCBANK', sector: 'BANK', ltp: 1742, pct: 0.42, lot: 550, step: 10, optLtp: 31.4, profile: 'nr7', seed: 55 },
    { sym: 'BEL', sector: 'DEFENCE', ltp: 428.5, pct: 1.68, lot: 2850, step: 5, optLtp: 13.8, profile: 'vcp', seed: 66 },
    { sym: 'LT', sector: 'INFRA', ltp: 3748, pct: 1.24, lot: 150, step: 20, optLtp: 98.5, profile: 'strong', seed: 77 },
    { sym: 'TCS', sector: 'IT', ltp: 4082, pct: -0.95, lot: 175, step: 20, optLtp: 84.0, profile: 'flush', seed: 88 },
    { sym: 'BSE', sector: 'CAPMKT', ltp: 3966, pct: -6.30, lot: 200, step: 50, optLtp: 140.6, profile: 'flush', seed: 99 },
    { sym: 'HINDALCO', sector: 'METAL', ltp: 917.65, pct: 4.87, lot: 700, step: 10, optLtp: 24.70, profile: 'strong', seed: 105 },
    { sym: 'KEI', sector: 'CAPGOODS', ltp: 4218.0, pct: 1.54, lot: 175, step: 50, optLtp: 132.50, profile: 'vcp', seed: 108 },
    { sym: 'SBIN', sector: 'BANK', ltp: 1126, pct: 0.94, lot: 750, step: 10, optLtp: 27.6, profile: 'vcp', seed: 110 },
    { sym: 'BAJFINANCE', sector: 'FIN', ltp: 1084, pct: -1.62, lot: 750, step: 20, optLtp: 34.2, profile: 'flush', seed: 121 },
    { sym: 'HAL', sector: 'DEFENCE', ltp: 4688, pct: 0.72, lot: 150, step: 50, optLtp: 128.4, profile: 'nr7', seed: 132 },
    { sym: 'CUPID', sector: 'HEALTH', ltp: 304.2, pct: -21.4, lot: 1800, step: 5, optLtp: 22.8, profile: 'crash', seed: 143 }
  ];

  const eqBySym = {};
  const futBySym = {};
  const nfoBySym = {};
  const quotesMap = new Map();
  const fetchedAtMap = new Map();
  const candles5mMap = new Map();
  const candles15mMap = new Map();
  const candlesDayMap = new Map();
  const universe = [];
  const now = Date.now();

  const niftyQuote = normalizeQuote({
    symbolToken: '99926000', ltp: 25642.5, open: 25530, high: 25678, low: 25498, close: 25512.0,
    percentChange: 0.51, tradeVolume: 0, exchFeedTime: '30-Dec-2026 15:29:59', isDemo: true
  });
  const vixQuote = normalizeQuote({
    symbolToken: '99926017', ltp: 13.84, open: 14.1, high: 14.25, low: 13.6, close: 14.08,
    percentChange: -1.70, exchFeedTime: '30-Dec-2026 15:29:59', isDemo: true
  });
  quotesMap.set('99926000', niftyQuote);
  quotesMap.set('99926017', vixQuote);
  fetchedAtMap.set('99926000', now);
  fetchedAtMap.set('99926017', now);

  specs.forEach((s, idx) => {
    const eqTok = String(10000 + idx);
    const futTok = String(20000 + idx);
    const cDay = genDailyCandles(s.ltp, 35, s.profile, s.seed);
    const c5 = genIntraday5m(s.ltp, s.pct, s.seed);
    const c15 = gen15mFrom5m(c5);
    const close = +(s.ltp / (1 + s.pct / 100)).toFixed(2);
    const hi = Math.max(...c5.map(k => k.h));
    const lo = Math.min(...c5.map(k => k.l));
    const high52w = +(Math.max(...cDay.map(k => k.h)) * (s.profile === 'strong' ? 1.01 : 1.05)).toFixed(2);

    eqBySym[s.sym] = { token: eqTok, symbol: `${s.sym}-EQ`, name: s.sym };
    futBySym[s.sym] = {
      token: futTok, symbol: `${s.sym}${exp.angelExp}FUT`, name: s.sym,
      expiry: exp.scripExp, lotsize: s.lot, sessions: exp.sessions
    };
    universe.push({ sym: s.sym, sector: s.sector, expiry: exp.scripExp, sessionsDte: exp.sessions, lotSize: s.lot });

    quotesMap.set(eqTok, normalizeQuote({
      symbolToken: eqTok, ltp: s.ltp, open: c5[0].o, high: +hi.toFixed(2), low: +lo.toFixed(2), close,
      avgPrice: +(c5.reduce((a, b) => a + b.c, 0) / c5.length).toFixed(2),
      percentChange: s.pct,
      tradeVolume: s.profile === 'strong' ? 3200000 : s.profile === 'nr7' ? 890000 : 1850000,
      '52WeekHigh': high52w,
      '52WeekLow': +(s.ltp * 0.62).toFixed(2),
      exchFeedTime: '30-Dec-2026 15:29:59',
      isDemo: true
    }));
    fetchedAtMap.set(eqTok, now);

    quotesMap.set(futTok, normalizeQuote({
      symbolToken: futTok, ltp: +(s.ltp * 1.0038).toFixed(2), close, opnInterest: 4200000 + idx * 180000,
      percentChange: s.pct, exchFeedTime: '30-Dec-2026 15:29:59', isDemo: true
    }));
    fetchedAtMap.set(futTok, now);

    // Build ATM ± 3 CE & PE option chain with exact 25JAN27 expiry
    const atmStrike = Math.round(s.ltp / s.step) * s.step;
    const contracts = [];
    for (let k = -3; k <= 3; k++) {
      const strike = atmStrike + k * s.step;
      if (strike <= 0) continue;
      ['CE', 'PE'].forEach(type => {
        const tok = String(30000 + idx * 100 + (k + 3) * 2 + (type === 'CE' ? 0 : 1));
        contracts.push({
          token: tok,
          symbol: `${s.sym}${exp.angelExp}${strike}${type}`,
          name: s.sym,
          expiry: exp.scripExp,
          strike,
          type,
          lotsize: s.lot,
          sessions: exp.sessions
        });
        const dist = type === 'CE' ? (strike - atmStrike) / s.step : (atmStrike - strike) / s.step;
        // Realistic decay ensuring demo debit spread net debit stays well below strike width
        const rawOpt = Math.max(0.5, s.optLtp * Math.pow(0.76, dist));
        const maxSensibleAtm = Math.min(s.optLtp, s.step * 1.45);
        const optPrice = Math.max(0.5, +(dist === 0 ? maxSensibleAtm : Math.min(rawOpt, maxSensibleAtm * Math.pow(0.68, dist))).toFixed(2));
        quotesMap.set(tok, normalizeQuote({
          symbolToken: tok,
          ltp: optPrice,
          close: +(optPrice / (1 + (type === 'CE' ? s.pct : -s.pct) * 0.045)).toFixed(2),
          percentChange: +(type === 'CE' ? s.pct * 4.5 : -s.pct * 4.5).toFixed(2),
          opnInterest: 280000 + idx * 25000,
          bestBid: +(optPrice * 0.992).toFixed(2),
          bestAsk: +(optPrice * 1.008).toFixed(2),
          depth: {
            buy: [{ price: +(optPrice * 0.992).toFixed(2) }],
            sell: [{ price: +(optPrice * 1.008).toFixed(2) }]
          },
          exchFeedTime: '30-Dec-2026 15:29:59',
          isDemo: true
        }));
        fetchedAtMap.set(tok, now);
      });
    }
    nfoBySym[s.sym] = contracts;
    candles5mMap.set(s.sym, c5);
    candles15mMap.set(s.sym, c15);
    candlesDayMap.set(s.sym, cDay);
  });

  const kiteIndex = {};
  for (const sym of Object.keys(nfoBySym)) {
    for (const c of nfoBySym[sym]) {
      kiteIndex[c.symbol] = c;
      kiteIndex[`${c.name}27JAN${c.strike}${c.type}`] = c;
    }
  }

  return {
    isDemo: true,
    exp,
    universe,
    eqBySym,
    futBySym,
    nfoBySym,
    kiteIndex,
    quotesMap,
    fetchedAtMap,
    candles5mMap,
    candles15mMap,
    candlesDayMap,
    niftySpotToken: '99926000',
    vixToken: '99926017',
    niftyQuote,
    vixQuote,
    nifty15m: gen15mFrom5m(genIntraday5m(25642.5, 0.51, 901)),
    niftyFut5m: genIntraday5m(25710.0, 0.52, 902)
  };
}
