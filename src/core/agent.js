/**
 * Fortress v13.0 — ASTRA + Omni Hybrid Advisory Agent
 *
 * Architecture inspired by:
 * - ASTRA (srijan-76448/ASTRA): Human-in-the-loop NSE SmartAPI advisory system,
 *   wall-clock market/off-market cycle, unknown wallet != ₹0, hard risk caps.
 * - GPT-6.3 Astra Quant Pattern: "The model proposes, deterministic code disposes."
 * - Clear Street Omni AI: Side-by-side options / spread / futures / cash scenario comparison
 *   showing capital at risk, max loss, breakeven, theta impact, and risk-reward.
 */
import { CONFIG } from './config.js';
import { getMarketPhase } from './calendar.js';

export function buildVehicleComparison(item) {
  const rows = [];
  const ltp = item.ltp;
  const slDistSpot = Math.max(0.5, Math.abs(ltp - (item.plan.sl || ltp * 0.985)));
  const t1DistSpot = Math.max(0.5, Math.abs((item.plan.t1 || ltp * 1.025) - ltp));

  // 1. Naked Option
  if (item.opt?.nakedReady) {
    const qty = Math.max(1, item.nakedLots) * item.opt.lotSize;
    const cap = Math.round(item.opt.entry * qty);
    const maxLoss = Math.round((item.opt.entry - item.opt.slLimit) * qty);
    const tgtProfit = Math.round((item.opt.t1 - item.opt.entry) * qty);
    const be = item.dir === 'LONG'
      ? (item.opt.buyLeg.strike + item.opt.entry).toFixed(2)
      : (item.opt.buyLeg.strike - item.opt.entry).toFixed(2);
    rows.push({
      vehicle: 'OPTION',
      label: `1-Leg ${item.dir === 'LONG' ? 'CE' : 'PE'} (${item.opt.angelBuy} · Kite: ${item.opt.kiteBuy})`,
      capitalAtRisk: cap,
      slRiskRs: maxLoss,
      targetGainRs: tgtProfit,
      breakeven: `₹${be}`,
      thetaRisk: item.opt.sessionsDte < 12 ? 'HIGH' : 'MEDIUM',
      rr: item.opt.nakedRR,
      recommended: item.bestVehicle === 'OPTION',
      fitNote: item.nakedLots >= 1 ? `${item.nakedLots} lot (${qty} qty)` : 'Exceeds risk budget'
    });
  }

  // 2. Defined-Risk Debit Spread
  if (item.opt?.hedgeReady) {
    const qty = Math.max(1, item.hedgeLots) * item.opt.lotSize;
    const cap = Math.round(item.opt.netDebit * qty);
    const tgtProfit = Math.round(Math.max(0, item.opt.spreadT1 - item.opt.netDebit) * qty);
    rows.push({
      vehicle: 'SPREAD',
      label: `Debit Spread (${item.opt.label} / ${item.opt.sellLabel})`,
      capitalAtRisk: cap,
      slRiskRs: cap,
      targetGainRs: tgtProfit,
      breakeven: `₹${item.opt.spreadBreakeven}`,
      thetaRisk: 'LOW',
      rr: cap > 0 ? Number((tgtProfit / cap).toFixed(2)) : 0,
      recommended: item.bestVehicle === 'SPREAD',
      fitNote: item.hedgeLots >= 1 ? `${item.hedgeLots} lot (${qty} qty) — cuts theta ~60%` : 'Adjust capital'
    });
  }

  // 3. Stock Future (FUTSTK)
  if (item.future) {
    const f = item.future;
    const tgtProfit = Math.round(t1DistSpot * f.lotSize);
    rows.push({
      vehicle: 'FUTURE',
      label: `Stock Future (${f.symbol})`,
      capitalAtRisk: f.estMargin,
      slRiskRs: f.riskPerLotRs,
      targetGainRs: tgtProfit,
      breakeven: `₹${(f.ltp + (item.dir === 'LONG' ? 1 : -1) * (f.ltp * 0.0008)).toFixed(2)}`,
      thetaRisk: 'NONE',
      rr: f.riskPerLotRs > 0 ? Number((tgtProfit / f.riskPerLotRs).toFixed(2)) : 0,
      recommended: item.bestVehicle === 'FUTURE',
      fitNote: f.fitsBudget ? `1 lot (${f.lotSize} qty) — 0 theta` : 'Large lot risk'
    });
  }

  // 4. Cash Equity (Zero Theta)
  const cashLoss = Math.round(slDistSpot * item.cashQty + item.cashCharges.total);
  const cashGain = Math.round(t1DistSpot * item.cashQty - item.cashCharges.total);
  rows.push({
    vehicle: 'CASH',
    label: `Cash CNC (${item.sym})`,
    capitalAtRisk: item.cashVal,
    slRiskRs: cashLoss,
    targetGainRs: cashGain,
    breakeven: `₹${(ltp + item.cashCharges.breakevenPts).toFixed(2)}`,
    thetaRisk: 'NONE',
    rr: cashLoss > 0 ? Number((cashGain / cashLoss).toFixed(2)) : 0,
    recommended: item.bestVehicle === 'CASH',
    fitNote: `${item.cashQty} sh — safest for fresh portfolio`
  });

  return rows;
}

export function buildLocalAgentBrief(scan, regime, walletStatus = { state: 'UNKNOWN', cash: null }) {
  const phase = getMarketPhase();
  const picks = scan.top3.map((p, idx) => ({
    rank: idx + 1,
    sym: p.sym,
    sector: p.sector,
    dir: p.dir,
    vehicle: p.bestVehicle,
    contract: p.bestVehicle === 'OPTION' ? p.opt?.angelBuy
      : p.bestVehicle === 'SPREAD' ? `${p.opt?.kiteBuy} / ${p.opt?.kiteSell}`
        : p.bestVehicle === 'FUTURE' ? p.future?.symbol
          : `${p.sym}-EQ`,
    kiteCode: p.opt?.kiteBuy || `${p.sym}-EQ`,
    surety: p.surety,
    verdict: p.verdict,
    trigger: p.plan.trigger,
    sl: p.plan.sl,
    t1: p.plan.t1,
    t2: p.plan.t2,
    coilPattern: p.coil.pattern,
    rationale: `Surety ${p.surety}%, Alpha ${p.alpha >= 0 ? '+' : ''}${p.alpha}% vs Nifty, ${p.coil.reasons[0]}. Best vehicle: ${p.bestVehicle} (VIX ${regime.vix ?? '—'}).`
  }));

  const warnings = [];
  if (walletStatus.state === 'UNKNOWN') {
    warnings.push('Wallet telemetry is UNKNOWN (not treated as ₹0) — verify free margin in Kite/Angel before ordering.');
  }
  if (scan.summary.breakerTripped) {
    warnings.push('2-STOP DAILY CIRCUIT BREAKER TRIPPED — zero new F&O entries until next session.');
  }
  if (scan.summary.friBan) {
    warnings.push('Friday > 14:30 IST naked-option ban active — prefer Cash CNC or Defined-Risk Spreads.');
  }
  if (scan.summary.vixBlocked) {
    warnings.push(`India VIX elevated (${regime.vix?.toFixed(2)}) — avoid naked overnight BTST options.`);
  }
  if (scan.traps.length > 0) {
    warnings.push(`${scan.traps.length} anomaly/chase/circuit trap(s) filtered out automatically.`);
  }

  return {
    source: 'DETERMINISTIC_QUANT_ENGINE',
    phase,
    regimeState: regime.state,
    headline: picks.length
      ? `${picks.length} sector-diversified setup(s) passed risk gates (cap: ${CONFIG.maxActivePicks} max).`
      : 'NO_TRADE — Default fail-closed posture until clean setups pass all gates.',
    picks,
    warnings,
    topCoils: scan.coils.slice(0, 3).map(c => ({
      sym: c.sym,
      pattern: c.coil.pattern,
      coilScore: c.coil.coilScore,
      reason: c.coil.reasons[0]
    })),
    disclaimer: 'Human-in-the-loop advisory only. Never auto-places orders.'
  };
}

export function buildLlmPromptPayload(scan, regime) {
  const candidates = scan.items.slice(0, 10).map(x => ({
    sym: x.sym,
    sector: x.sector,
    dir: x.dir,
    ltp: x.ltp,
    pct: x.pct,
    alpha: x.alpha,
    surety: x.surety,
    verdict: x.verdict,
    trigger: x.plan.trigger,
    sl: x.plan.sl,
    t1: x.plan.t1,
    coil: x.coil.pattern,
    coilScore: x.coil.coilScore,
    optCode: x.opt?.angelBuy || null,
    optLtp: x.opt?.ltp || null,
    dte: x.opt?.sessionsDte || null,
    futSym: x.future?.symbol || null,
    trapFlags: x.trapFlags
  }));

  return [
    {
      role: 'system',
      content: 'You are FORTRESS-ASTRA, a strict read-only NSE/NFO quantitative risk & options copilot. Follow "model proposes, code disposes". Return ONLY valid JSON: {"headline": string, "picks": [{"sym": string, "vehicle": "OPTION"|"SPREAD"|"FUTURE"|"CASH", "thesis": string, "riskNote": string}], "avoidList": [string]}. Max 3 picks, 1 per sector, NEVER invent prices, NEVER pick stocks with trapFlags or DTE < 10.'
    },
    {
      role: 'user',
      content: JSON.stringify({
        regime: regime.state,
        niftyPct: regime.niftyPct,
        vix: regime.vix,
        riskBudgetRs: scan.summary.riskBudget,
        candidates
      })
    }
  ];
}

/**
 * Deterministic guardrail validator ("code disposes") on LLM output.
 */
export function validateLlmProposals(rawContent, scan) {
  let parsed = null;
  if (typeof rawContent === 'object' && rawContent !== null) {
    parsed = rawContent;
  } else {
    const cleaned = String(rawContent || '').replace(/```json|```/g, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) parsed = JSON.parse(cleaned.slice(start, end + 1));
  }
  if (!parsed || !Array.isArray(parsed.picks)) throw new Error('LLM returned invalid JSON schema');

  const bySym = new Map(scan.items.map(x => [x.sym, x]));
  const accepted = [];
  const rejected = [];
  const usedSectors = new Set();

  for (const p of parsed.picks) {
    const sym = String(p.sym || '').toUpperCase().trim();
    const item = bySym.get(sym);
    if (!item) { rejected.push({ sym, reason: 'Symbol not in live universe' }); continue; }
    if (accepted.length >= CONFIG.maxActivePicks) { rejected.push({ sym, reason: `Max ${CONFIG.maxActivePicks} picks cap` }); continue; }
    if (usedSectors.has(item.sector)) { rejected.push({ sym, reason: `Duplicate sector (${item.sector})` }); continue; }
    if (item.isCircuit || item.plan.isChased) { rejected.push({ sym, reason: 'Failed circuit/anti-chase gate' }); continue; }
    if ((p.vehicle === 'OPTION' || p.vehicle === 'SPREAD') && item.opt && item.opt.sessionsDte < CONFIG.minDteSessions) {
      rejected.push({ sym, reason: 'Failed min DTE >= 10 gate' }); continue;
    }
    usedSectors.add(item.sector);
    accepted.push({
      sym,
      vehicle: ['OPTION', 'SPREAD', 'FUTURE', 'CASH'].includes(p.vehicle) ? p.vehicle : item.bestVehicle,
      thesis: String(p.thesis || '').slice(0, 260),
      riskNote: String(p.riskNote || '').slice(0, 180),
      liveRef: item
    });
  }

  return {
    headline: String(parsed.headline || 'AI Advisory Synthesis (Validated by Risk Gates)'),
    accepted,
    rejected,
    avoidList: Array.isArray(parsed.avoidList) ? parsed.avoidList.slice(0, 6).map(String) : []
  };
}
