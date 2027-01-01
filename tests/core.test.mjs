/**
 * Fortress v13.0 — Automated Core & Bug-Fix Test Suite (node --test)
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatAngelOptionSymbol,
  formatKiteMonthlyCode,
  getNseMonthlyExpiry,
  getOvernightHoldInfo,
  tradingSessionsUntil
} from '../src/core/calendar.js';
import { calcEquityCharges, calcFutureCharges, calcOptionCharges } from '../src/core/charges.js';
import { calcPctChange, detectPreBreakoutCoil, normalizeQuote } from '../src/core/indicators.js';
import { computeSpreadInfo, indexScripMaster } from '../src/core/angelOne.js';
import { computePositionStrategy, evaluateRegime, resolveUserQuery, scanUniverse } from '../src/core/scanner.js';
import { buildLocalAgentBrief, validateLlmProposals } from '../src/core/agent.js';
import { buildDemoDataset } from '../src/core/demoData.js';
import { compactMasterRows } from '../worker.js';

test('Jan 2027 NSE monthly expiry resolves to Monday 25JAN27 (Republic Day adjusted), NOT 27JAN27', () => {
  const jan27 = getNseMonthlyExpiry(2027, 0);
  assert.equal(jan27.isoDate, '2027-01-25');
  assert.equal(jan27.angelExp, '25JAN27');
  assert.equal(jan27.kitePrefix, '27JAN');
  assert.equal(formatAngelOptionSymbol('DIVISLAB', jan27.scripExp, 13100, 'CE'), 'DIVISLAB25JAN2713100CE');
  assert.equal(formatKiteMonthlyCode('DIVISLAB', jan27.scripExp, 13100, 'CE'), 'DIVISLAB27JAN13100CE');
});

test('tradingSessionsUntil excludes today after 15:30 IST close', () => {
  const afterClose = Date.UTC(2026, 11, 30, 10, 5, 0);
  const duringMkt = Date.UTC(2026, 11, 30, 4, 30, 0);
  const sAfter = tradingSessionsUntil('25JAN2027', afterClose);
  const sDuring = tradingSessionsUntil('25JAN2027', duringMkt);
  assert.equal(sDuring - sAfter, 1);
  assert.ok(sAfter >= 15);
});

test('normalizeQuote & calcPctChange coerce Angel One numeric strings safely', () => {
  const q = normalizeQuote({
    symbolToken: 99926000,
    ltp: '25407.55',
    close: '25280.00',
    percentChange: '0.50',
    tradeVolume: '123456',
    depth: { buy: [{ price: '25400' }], sell: [{ price: '25410' }] }
  });
  assert.equal(q.ltp, 25407.55);
  assert.equal(q.hasDepth, true);
  assert.equal(calcPctChange(q), 0.5);
});

test('computeSpreadInfo does NOT mask missing bid/ask depth as 0% spread', () => {
  const q = normalizeQuote({ symbolToken: '1', ltp: '42.50', depth: { buy: [], sell: [] } });
  const sp = computeSpreadInfo(q);
  assert.equal(sp.hasDepth, false);
  assert.equal(sp.spreadPct, null);
});

test('indexScripMaster indexes EQ + FUTSTK + OPTSTK cleanly and compactMasterRows shrinks universe', () => {
  const raw = [
    { exch_seg: 'NSE', symbol: 'INFY-EQ', name: 'INFY', token: '1594' },
    { exch_seg: 'NSE', symbol: 'OTHER-EQ', name: 'OTHER', token: '9999' },
    { exch_seg: 'NFO', symbol: 'INFY25JAN27FUT', name: 'INFY', expiry: '25JAN2027', lotsize: '400', instrumenttype: 'FUTSTK', token: '50001' },
    { exch_seg: 'NFO', symbol: 'INFY25JAN271500CE', name: 'INFY', expiry: '25JAN2027', strike: '150000', lotsize: '400', instrumenttype: 'OPTSTK', token: '60001' },
    { exch_seg: 'NFO', symbol: 'INFY25JAN271520CE', name: 'INFY', expiry: '25JAN2027', strike: '152000', lotsize: '400', instrumenttype: 'OPTSTK', token: '60002' },
    { exch_seg: 'NFO', symbol: 'INFY25JAN271500PE', name: 'INFY', expiry: '25JAN2027', strike: '150000', lotsize: '400', instrumenttype: 'OPTSTK', token: '60003' },
    { exch_seg: 'NFO', symbol: 'INFY25JAN271520PE', name: 'INFY', expiry: '25JAN2027', strike: '152000', lotsize: '400', instrumenttype: 'OPTSTK', token: '60004' }
  ];
  const compact = compactMasterRows(raw);
  assert.equal(compact.some(r => r.symbol === 'OTHER-EQ'), false);
  const idx = indexScripMaster(compact, Date.UTC(2026, 11, 30, 5, 0, 0), 10);
  assert.equal(idx.universe.length, 1);
  assert.equal(idx.futBySym.INFY.symbol, 'INFY25JAN27FUT');
  assert.equal(idx.nfoBySym.INFY.length, 4);
});

test('FY 2026–27 charge calculators enforce 0.15% option sell STT and 0.05% futures sell STT', () => {
  const opt = calcOptionCharges({ buyTurnover: 100000, sellTurnover: 100000, orders: 2, qty: 100 });
  assert.equal(opt.stt, 150);
  const fut = calcFutureCharges({ buyTurnover: 1000000, sellTurnover: 1000000, orders: 2, qty: 500 });
  assert.equal(fut.stt, 500);
  const eq = calcEquityCharges({ buyTurnover: 100000, sellTurnover: 100000, delivery: true, qty: 100 });
  assert.equal(eq.brokerage, 0);
  assert.equal(eq.stt, 200);
});

test('detectPreBreakoutCoil flags NR7 + VCP dry-up contraction accurately', () => {
  const candles = [
    { o: 100, h: 108, l: 96, c: 102, v: 2000000 },
    { o: 102, h: 109, l: 98, c: 103, v: 1900000 },
    { o: 103, h: 108, l: 99, c: 104, v: 1800000 },
    { o: 104, h: 108, l: 100, c: 104, v: 1700000 },
    { o: 104, h: 107, l: 101, c: 104.5, v: 1600000 },
    { o: 104.5, h: 106.5, l: 102, c: 104.2, v: 1500000 },
    { o: 104.2, h: 104.9, l: 103.6, c: 104.4, v: 700000 }
  ];
  const res = detectPreBreakoutCoil(candles);
  assert.equal(res.isNr7, true);
  assert.equal(res.volDryUp, true);
  assert.equal(res.pattern, 'NR7_VCP_COIL');
  assert.ok(res.coilScore >= 75);
});

test('Reverse-test: ALL options enforce 0 < slLimit < slTrigger < entry < t1 < t2 and min +25% T1 / +50% T2', () => {
  const demo = buildDemoDataset();
  const regime = evaluateRegime({
    niftyQuote: demo.niftyQuote,
    vixQuote: demo.vixQuote,
    nifty15m: demo.nifty15m,
    niftyFut5m: demo.niftyFut5m,
    niftyFetchedAt: Date.now()
  });
  const scan = scanUniverse({ ...demo, regime, capital: 1000000, riskPct: 1.0 });

  assert.equal(scan.top5.length, 5, 'Should return Top 5 picks when sufficient stocks exist');
  assert.ok(scan.traps.some(t => t.sym === 'CUPID'), 'CUPID -21.4% crash must be flagged');

  for (const item of scan.items) {
    if (!item.opt?.nakedReady) continue;
    const o = item.opt;
    assert.ok(o.slLimit > 0 && o.slLimit < o.slTrigger, `${item.sym}: slLimit < slTrigger`);
    assert.ok(o.slTrigger < o.entry, `${item.sym}: slTrigger < entry`);
    assert.ok(o.t1 >= o.entry * 1.24, `${item.sym}: T1 must be at least ~+25% above entry (got ${o.entry} -> ${o.t1})`);
    assert.ok(o.t2 > o.t1 && o.t2 >= o.entry * 1.49, `${item.sym}: T2 must be > T1 and >= +50%`);
    assert.ok(o.exchFeedTime, `${item.sym}: option must carry exchFeedTime for live verification`);
    if (o.hedgeReady) {
      assert.ok(o.spreadSl < o.netDebit && o.spreadT1 > o.netDebit, `${item.sym}: spread SL < debit < T1`);
    }
  }

  const hind = scan.items.find(x => x.sym === 'HINDALCO');
  assert.ok(hind?.opt, 'HINDALCO must exist with option');
  assert.equal(hind.opt.angelBuy, 'HINDALCO25JAN27920CE');

  // Agent validator checks
  const brief = buildLocalAgentBrief(scan, regime);
  assert.ok(brief.picks.length <= 3);
  const validated = validateLlmProposals({
    headline: 'Test',
    picks: [
      { sym: scan.top3[0].sym, vehicle: 'OPTION', thesis: 'ok', riskNote: 'sl' },
      { sym: 'CUPID', vehicle: 'OPTION', thesis: 'bad', riskNote: 'none' }
    ]
  }, scan);
  assert.equal(validated.accepted.length, 1);
  assert.equal(validated.rejected[0].sym, 'CUPID');
});

test('Reverse-test: resolveUserQuery handles KEI, KEI 4200 CE, Angel & Kite formats cleanly', () => {
  const demo = buildDemoDataset();
  assert.equal(resolveUserQuery('KEI', demo).sym, 'KEI');
  assert.equal(resolveUserQuery('KEI 4200 CE', demo).contract.symbol, 'KEI25JAN274200CE');
  assert.equal(resolveUserQuery('KEI25JAN274200CE', demo).contract.symbol, 'KEI25JAN274200CE');
  assert.equal(resolveUserQuery('KEI27JAN4200CE', demo).contract.symbol, 'KEI25JAN274200CE');
  assert.equal(resolveUserQuery('HINDALCO 920 CE', demo).contract.symbol, 'HINDALCO25JAN27920CE');
  assert.equal(resolveUserQuery('ZZZZZZNOTREAL', demo), null);
});

test('Reverse-test: computePositionStrategy handles ALL KEI option & cash/future lifecycle states', () => {
  const sExit = computePositionStrategy({ avgEntry: 100, liveLtp: 75, qty: 175, kind: 'OPTION' });
  assert.equal(sExit.action, 'EXIT — SL BREACHED');
  assert.equal(sExit.pnlRs, -4375);

  const sHold = computePositionStrategy({ avgEntry: 100, liveLtp: 104, qty: 175, kind: 'OPTION' });
  assert.equal(sHold.hardSl, 78);
  assert.equal(sHold.t1, 130);
  assert.equal(sHold.t2, 155);

  const sTighten = computePositionStrategy({ avgEntry: 100, liveLtp: 118, qty: 175, kind: 'OPTION' });
  assert.equal(sTighten.action, 'HOLD & TIGHTEN SL');
  assert.ok(sTighten.trailSl > sTighten.hardSl);

  const sBook = computePositionStrategy({ avgEntry: 100, liveLtp: 135, qty: 175, kind: 'OPTION' });
  assert.equal(sBook.action, 'BOOK 50% & TRAIL COST');
  assert.ok(sBook.trailSl >= 100);

  const sTrail = computePositionStrategy({ avgEntry: 100, liveLtp: 158, qty: 175, kind: 'OPTION' });
  assert.equal(sTrail.action, 'BOOK / TRAIL +30%');
  assert.equal(sTrail.trailSl, 130);

  const sFut = computePositionStrategy({ avgEntry: 4200, liveLtp: 4250, qty: 175, kind: 'FUTURE', dir: 'LONG' });
  assert.ok(sFut.hardSl < 4200 && sFut.t1 > 4200 && sFut.t2 > sFut.t1);
});

test('Reverse-test: smart auto CE/PE switches accurately across Nifty UP, DOWN, and RANGE regimes', () => {
  const demo = buildDemoDataset();
  // RANGE regime: strong HINDALCO (+4.87%) -> CE, weak TCS (-0.95%) -> PE
  const rangeScan = scanUniverse({
    ...demo,
    regime: { state: 'RANGE', niftyPct: 0.05, vix: 13.5, vixJumpPct: 0, niftyFresh: { status: 'DEMO' } },
    dirMode: 'AUTO'
  });
  const hindRange = rangeScan.items.find(x => x.sym === 'HINDALCO');
  const tcsRange = rangeScan.items.find(x => x.sym === 'TCS');
  assert.equal(hindRange.optSide, 'CE');
  assert.equal(tcsRange.optSide, 'PE');

  // DOWN regime: falling stocks -> PE, strong outlier HINDALCO (+4.87%) -> CE
  const downScan = scanUniverse({
    ...demo,
    regime: { state: 'DOWN', niftyPct: -1.1, vix: 15.0, vixJumpPct: 2, niftyFresh: { status: 'DEMO' } },
    dirMode: 'AUTO'
  });
  const bajDown = downScan.items.find(x => x.sym === 'BAJFINANCE');
  const hindDown = downScan.items.find(x => x.sym === 'HINDALCO');
  assert.equal(bajDown.optSide, 'PE');
  assert.equal(hindDown.optSide, 'CE');
  assert.ok(bajDown.dirReason.includes('Nifty DOWN'));
  assert.ok(hindDown.dirReason.includes('Outlier'));

  // UP regime: rising stocks -> CE
  const upScan = scanUniverse({
    ...demo,
    regime: { state: 'UP', niftyPct: 0.9, vix: 12.8, vixJumpPct: -2, niftyFresh: { status: 'DEMO' } },
    dirMode: 'AUTO'
  });
  assert.equal(upScan.items.find(x => x.sym === 'HINDALCO').optSide, 'CE');
  assert.equal(upScan.items.find(x => x.sym === 'BEL').optSide, 'CE');
});

test('Reverse-test: BSE zero-space Kite format, spaces, NFO prefix, and BSC typo all resolve cleanly', () => {
  const demo = buildDemoDataset();
  const jan27 = getNseMonthlyExpiry(2027, 0);
  const bseKite = formatKiteMonthlyCode('BSE', jan27.scripExp, 4100, 'CE');
  assert.equal(bseKite, 'BSE27JAN4100CE');
  assert.equal(/\s/.test(bseKite), false, 'Kite code must have ZERO spaces so BSE never matches BFO SENSEX/BANKEX');

  assert.equal(resolveUserQuery('BSE 27 JAN 4100CE', demo).contract.symbol, 'BSE25JAN274100CE');
  assert.equal(resolveUserQuery('BSE27JAN4100CE', demo).contract.symbol, 'BSE25JAN274100CE');
  assert.equal(resolveUserQuery('NFO:BSE27JAN4100CE', demo).contract.symbol, 'BSE25JAN274100CE');

  const bscExact = resolveUserQuery('BSC', demo);
  assert.equal(bscExact.sym, 'BSE');
  assert.ok(bscExact.note && bscExact.note.includes('BSE Ltd'));

  const bscOpt = resolveUserQuery('BSC 4100 CE', demo);
  assert.equal(bscOpt.sym, 'BSE');
  assert.equal(bscOpt.contract.symbol, 'BSE25JAN274100CE');

  const bseDemo = demo.universe.find(u => u.sym === 'BSE');
  assert.equal(bseDemo.lotSize, 200);
});

test('Reverse-test: v13.4 BTST enforces 1-lot max, ₹50k cap, and blocks naked options on Fri -> Mon weekend', () => {
  // Friday, Jan 1, 2027 15:20 IST (09:50 UTC)
  const friMs = Date.UTC(2027, 0, 1, 9, 50, 0);
  const friHold = getOvernightHoldInfo(friMs);
  assert.equal(friHold.calDays, 3);
  assert.equal(friHold.isWeekend, true);
  assert.equal(friHold.nextDayName, 'Mon');
  assert.equal(friHold.effectiveThetaDays, 2.5);

  // Monday, Jan 4, 2027 15:20 IST (09:50 UTC)
  const monMs = Date.UTC(2027, 0, 4, 9, 50, 0);
  const monHold = getOvernightHoldInfo(monMs);
  assert.equal(monHold.calDays, 1);
  assert.equal(monHold.isWeekend, false);
  assert.equal(monHold.effectiveThetaDays, 1);

  const demo = buildDemoDataset();
  const regime = evaluateRegime({
    niftyQuote: demo.niftyQuote,
    vixQuote: demo.vixQuote,
    nifty15m: demo.nifty15m,
    niftyFut5m: demo.niftyFut5m,
    niftyFetchedAt: friMs,
    nowMs: friMs
  });
  const friScan = scanUniverse({ ...demo, regime, btstBudget: 50000, nowMs: friMs });
  assert.ok(friScan.btstTop5.length >= 3, 'Should return BTST Top 5 cards');
  assert.equal(friScan.summary.holdInfo.isWeekend, true);

  for (const item of friScan.items) {
    const b = item.btstPlan;
    assert.ok(b.lots <= 1, `${item.sym}: BTST must NEVER exceed 1 lot`);
    assert.notEqual(b.vehicle, 'OPTION', `${item.sym}: Friday weekend BTST must prefer SPREAD or CASH over naked OPTION`);
    if (b.vehicle === 'SPREAD') {
      assert.ok(b.cost <= 50000, `${item.sym}: BTST spread cost must fit ₹50k cap`);
      assert.ok(b.thetaRs < b.nakedThetaRs, `${item.sym}: spread must reduce weekend theta vs naked`);
      assert.ok(b.slLimit < b.slTrigger && b.slTrigger < b.entry && b.t1 > b.entry && b.t2 > b.t1, `${item.sym}: spread SL/T1/T2 ordered`);
    }
    if (b.vehicle === 'CASH') {
      assert.equal(b.thetaRs, 0, `${item.sym}: cash BTST has zero theta`);
      assert.ok(b.cost <= 50000, `${item.sym}: cash BTST cost must fit ₹50k cap`);
    }
  }
});
