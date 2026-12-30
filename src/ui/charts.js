/**
 * Fortress v13.0 — Zero-Dependency Interactive SVG Charts
 * 1. Candlestick Chart (OHLC + Volume + VWAP + EMA20 + Trigger/SL/T1/T2 + hover readout)
 * 2. Oscillator Panel (RSI 14 + MACD Histogram)
 * 3. Expiry Payoff Curve (Naked Option vs Debit Spread vs Future vs Cash)
 */
import { ema, macdSeries, rsi, computeSessionVwapSeries } from '../core/indicators.js';
import { nowIstParts } from '../core/calendar.js';

function _escChart(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function renderCandlestickChart(container, readoutEl, candles, overlays = {}, tf = '5m') {
  if (!container) return;
  if (!Array.isArray(candles) || candles.length < 3) {
    container.innerHTML = '<div class="muted" style="padding:40px;text-align:center;">No candle history available for this timeframe yet. Connect Worker or switch timeframe.</div>';
    return;
  }

  const data = candles.slice(-70);
  const W = 820;
  const H = 310;
  const padL = 10;
  const padR = 66;
  const padT = 14;
  const volH = 54;
  const priceH = H - padT - volH - 18;
  const plotW = W - padL - padR;

  const extraLevels = [overlays.trigger, overlays.sl, overlays.t1, overlays.t2].filter(v => Number.isFinite(v) && v > 0);
  let pMin = Math.min(...data.map(k => k.l), ...(extraLevels.length ? extraLevels : [Infinity]));
  let pMax = Math.max(...data.map(k => k.h), ...(extraLevels.length ? extraLevels : [-Infinity]));
  const pPad = Math.max(0.5, (pMax - pMin) * 0.07);
  pMin -= pPad;
  pMax += pPad;
  const yP = p => padT + ((pMax - p) / Math.max(0.01, pMax - pMin)) * priceH;

  const maxV = Math.max(1, ...data.map(k => k.v || 0));
  const yV = v => padT + priceH + 10 + volH - (v / maxV) * volH;

  const step = plotW / data.length;
  const cw = Math.max(3, Math.min(11, step * 0.62));
  const xC = i => padL + i * step + step / 2;

  const closes = data.map(k => k.c);
  const ema20 = ema(closes, 20);
  const vwapArr = tf === '1D' ? [] : computeSessionVwapSeries(data, nowIstParts(data[data.length - 1].t).isoDate);

  let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block;max-height:330px;" role="img" aria-label="Candlestick chart">`;

  // Horizontal price gridlines
  for (let g = 0; g <= 4; g++) {
    const val = pMin + ((pMax - pMin) * g) / 4;
    const y = yP(val);
    svg += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(148,163,184,0.10)" stroke-width="1"/>`;
    svg += `<text x="${W - padR + 6}" y="${y + 3.5}" fill="#7f93ad" font-size="10" font-family="JetBrains Mono,monospace">${val.toFixed(1)}</text>`;
  }

  // Trade level overlays with right-axis label collision avoidance
  const levelDefs = [
    { key: 't2', lbl: 'T2', color: '#10b981', dash: '3,3' },
    { key: 't1', lbl: 'T1', color: '#34d399', dash: '5,3' },
    { key: 'trigger', lbl: 'TRG', color: '#38bdf8', dash: '4,3' },
    { key: 'sl', lbl: 'SL', color: '#ef4444', dash: '5,3' }
  ];
  const visibleLevels = levelDefs
    .map(lv => ({ ...lv, val: overlays[lv.key], y: yP(overlays[lv.key]) }))
    .filter(lv => Number.isFinite(lv.val) && lv.val > 0 && lv.y >= padT && lv.y <= padT + priceH)
    .sort((a, b) => a.y - b.y);
  let lastBadgeY = -999;
  for (const lv of visibleLevels) {
    const labelY = Math.max(padT + 8, Math.min(padT + priceH - 6, Math.max(lv.y, lastBadgeY + 16)));
    lastBadgeY = labelY;
    svg += `<line x1="${padL}" y1="${lv.y}" x2="${W - padR}" y2="${lv.y}" stroke="${lv.color}" stroke-width="1" stroke-dasharray="${lv.dash}" opacity="0.85"/>`;
    svg += `<rect x="${W - padR + 2}" y="${labelY - 7}" width="62" height="14" rx="3" fill="#0b0f15" stroke="${lv.color}" stroke-width="0.8"/>`;
    svg += `<text x="${W - padR + 5}" y="${labelY + 3.3}" fill="${lv.color}" font-size="9" font-weight="600" font-family="JetBrains Mono,monospace">${lv.lbl} ${lv.val.toFixed(0)}</text>`;
  }

  // Candles + Volume
  data.forEach((k, i) => {
    const bull = k.c >= k.o;
    const col = bull ? '#10b981' : '#ef4444';
    const x = xC(i);
    const yTop = yP(Math.max(k.o, k.c));
    const yBot = yP(Math.min(k.o, k.c));
    const bodyH = Math.max(1.5, yBot - yTop);
    svg += `<line x1="${x}" y1="${yP(k.h)}" x2="${x}" y2="${yP(k.l)}" stroke="${col}" stroke-width="1"/>`;
    svg += `<rect x="${x - cw / 2}" y="${yTop}" width="${cw}" height="${bodyH}" fill="${col}" rx="0.8"/>`;
    const vh = Math.max(1, (padT + priceH + 10 + volH) - yV(k.v || 0));
    svg += `<rect x="${x - cw / 2}" y="${yV(k.v || 0)}" width="${cw}" height="${vh}" fill="${col}" opacity="0.28"/>`;
    svg += `<rect class="ch-hit" data-i="${i}" x="${padL + i * step}" y="${padT}" width="${step}" height="${H - padT}" fill="transparent" style="cursor:crosshair;"/>`;
  });

  // EMA20 line
  const emaPath = ema20.map((v, i) => `${i === 0 ? 'M' : 'L'}${xC(i).toFixed(1)},${yP(v).toFixed(1)}`).join(' ');
  svg += `<path d="${emaPath}" fill="none" stroke="#f59e0b" stroke-width="1.4" opacity="0.9"/>`;

  // Session VWAP line
  if (vwapArr.length) {
    let seg = '';
    vwapArr.forEach((v, i) => {
      if (v === null) return;
      seg += `${seg === '' ? 'M' : 'L'}${xC(i).toFixed(1)},${yP(v).toFixed(1)} `;
    });
    if (seg) svg += `<path d="${seg}" fill="none" stroke="#38bdf8" stroke-width="1.4" opacity="0.9"/>`;
  }

  svg += `<line id="chCross" x1="0" y1="${padT}" x2="0" y2="${H - 8}" stroke="rgba(226,232,240,0.28)" stroke-width="1" stroke-dasharray="3,3" visibility="hidden"/>`;
  svg += '</svg>';
  container.innerHTML = svg;

  const updateReadout = idx => {
    if (!readoutEl) return;
    const k = data[idx];
    if (!k) return;
    const d = nowIstParts(k.t);
    const stamp = tf === '1D' ? d.isoDate : `${d.isoDate.slice(5)} ${d.timeStr.slice(0, 5)} IST`;
    const chg = (((k.c - k.o) / Math.max(0.01, k.o)) * 100);
    readoutEl.innerHTML = `
      <span><b>${_escChart(stamp)}</b></span>
      <span>O: <b>${k.o.toFixed(2)}</b></span>
      <span>H: <b class="up">${k.h.toFixed(2)}</b></span>
      <span>L: <b class="dn">${k.l.toFixed(2)}</b></span>
      <span>C: <b class="${chg >= 0 ? 'up' : 'dn'}">${k.c.toFixed(2)} (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%)</b></span>
      <span>Vol: <b>${(k.v || 0).toLocaleString('en-IN')}</b></span>
      <span class="amber">EMA20: ${ema20[idx].toFixed(2)}</span>
      ${vwapArr[idx] ? `<span class="sky">VWAP: ${vwapArr[idx].toFixed(2)}</span>` : ''}
    `;
  };
  updateReadout(data.length - 1);

  const cross = container.querySelector('#chCross');
  container.querySelectorAll('.ch-hit').forEach(el => {
    el.addEventListener('mouseenter', () => {
      const i = Number(el.dataset.i);
      const x = xC(i);
      if (cross) { cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible'); }
      updateReadout(i);
    });
  });
  container.addEventListener('mouseleave', () => {
    if (cross) cross.setAttribute('visibility', 'hidden');
    updateReadout(data.length - 1);
  });
}

export function renderOscillatorChart(container, candles) {
  if (!container) return;
  if (!Array.isArray(candles) || candles.length < 15) {
    container.innerHTML = '<div class="muted" style="padding:18px;text-align:center;">Need ≥ 15 candles for RSI/MACD.</div>';
    return;
  }
  const data = candles.slice(-70);
  const rsiArr = rsi(data.map(k => k.c), 14);
  const macd = macdSeries(data);
  const W = 820;
  const H = 128;
  const padL = 10;
  const padR = 66;
  const plotW = W - padL - padR;
  const step = plotW / data.length;
  const xC = i => padL + i * step + step / 2;

  const yRsi = v => 10 + ((100 - v) / 100) * 52;
  const maxAbsM = Math.max(0.1, ...macd.hist.map(v => Math.abs(v)));
  const yMid = 96;

  let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block;max-height:140px;">`;
  svg += `<line x1="${padL}" y1="${yRsi(70)}" x2="${W - padR}" y2="${yRsi(70)}" stroke="rgba(239,68,68,0.28)" stroke-dasharray="3,3"/>`;
  svg += `<line x1="${padL}" y1="${yRsi(30)}" x2="${W - padR}" y2="${yRsi(30)}" stroke="rgba(16,185,129,0.28)" stroke-dasharray="3,3"/>`;
  svg += `<text x="${W - padR + 6}" y="${yRsi(70) + 3}" fill="#7f93ad" font-size="9" font-family="JetBrains Mono,monospace">RSI 70</text>`;
  svg += `<text x="${W - padR + 6}" y="${yRsi(30) + 3}" fill="#7f93ad" font-size="9" font-family="JetBrains Mono,monospace">RSI 30</text>`;

  const rsiPath = rsiArr.map((v, i) => `${i === 0 ? 'M' : 'L'}${xC(i).toFixed(1)},${yRsi(v).toFixed(1)}`).join(' ');
  svg += `<path d="${rsiPath}" fill="none" stroke="#38bdf8" stroke-width="1.4"/>`;

  svg += `<line x1="${padL}" y1="${yMid}" x2="${W - padR}" y2="${yMid}" stroke="rgba(148,163,184,0.22)"/>`;
  svg += `<text x="${W - padR + 6}" y="${yMid + 3}" fill="#7f93ad" font-size="9" font-family="JetBrains Mono,monospace">MACD</text>`;
  macd.hist.forEach((h, i) => {
    const bh = (Math.abs(h) / maxAbsM) * 24;
    const y = h >= 0 ? yMid - bh : yMid;
    svg += `<rect x="${xC(i) - Math.max(1.5, step * 0.28)}" y="${y}" width="${Math.max(3, step * 0.56)}" height="${Math.max(1, bh)}" fill="${h >= 0 ? '#10b981' : '#ef4444'}" opacity="0.72"/>`;
  });
  svg += '</svg>';
  container.innerHTML = svg;
}

export function renderPayoffChart(container, item) {
  if (!container || !item) return;
  const spot = item.ltp;
  const lo = spot * 0.90;
  const hi = spot * 1.10;
  const opt = item.opt;
  const pts = 40;
  const xs = [];
  for (let i = 0; i <= pts; i++) xs.push(lo + ((hi - lo) * i) / pts);

  const isLong = item.dir === 'LONG';
  const hasSpread = Boolean(opt?.hedgeReady && opt?.netDebit > 0);
  const qty = opt?.lotSize || 1;
  const nakedPrem = opt?.entry || spot * 0.03;
  const strike = opt?.buyLeg?.strike || Math.round(spot);
  const sellStrike = opt?.sellLeg?.strike || (isLong ? strike * 1.04 : strike * 0.96);

  const nakedPnl = s => {
    const intrinsic = isLong ? Math.max(0, s - strike) : Math.max(0, strike - s);
    return (intrinsic - nakedPrem) * qty;
  };
  const spreadPnl = s => {
    const buyI = isLong ? Math.max(0, s - strike) : Math.max(0, strike - s);
    const sellI = isLong ? Math.max(0, s - sellStrike) : Math.max(0, sellStrike - s);
    return (buyI - sellI - (opt?.netDebit || nakedPrem * 0.55)) * qty;
  };

  const nVals = xs.map(nakedPnl);
  const sVals = hasSpread ? xs.map(spreadPnl) : [];
  const allVals = [...nVals, ...sVals, 0];
  const minY = Math.min(...allVals);
  const maxY = Math.max(...allVals);
  const pad = Math.max(1000, (maxY - minY) * 0.12);
  const W = 460;
  const H = 200;
  const pL = 56;
  const pR = 14;
  const pT = 16;
  const pB = 26;
  const xMap = x => pL + ((x - lo) / (hi - lo)) * (W - pL - pR);
  const yMap = y => pT + ((maxY + pad - y) / Math.max(1, maxY - minY + 2 * pad)) * (H - pT - pB);
  const y0 = yMap(0);

  const nPath = xs.map((x, i) => `${i === 0 ? 'M' : 'L'}${xMap(x).toFixed(1)},${yMap(nVals[i]).toFixed(1)}`).join(' ');
  const sPath = hasSpread ? xs.map((x, i) => `${i === 0 ? 'M' : 'L'}${xMap(x).toFixed(1)},${yMap(sVals[i]).toFixed(1)}`).join(' ') : '';

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block;">
      <line x1="${pL}" y1="${y0}" x2="${W - pR}" y2="${y0}" stroke="rgba(148,163,184,0.35)" stroke-dasharray="4,3"/>
      <line x1="${xMap(spot)}" y1="${pT}" x2="${xMap(spot)}" y2="${H - pB}" stroke="rgba(56,189,248,0.45)" stroke-dasharray="3,3"/>
      <path d="${nPath}" fill="none" stroke="#f59e0b" stroke-width="2"/>
      ${sPath ? `<path d="${sPath}" fill="none" stroke="#10b981" stroke-width="2"/>` : ''}
      <text x="${pL - 6}" y="${y0 + 3}" text-anchor="end" fill="#9fb0c6" font-size="9.5" font-family="JetBrains Mono,monospace">₹0</text>
      <text x="${pL - 6}" y="${pT + 6}" text-anchor="end" fill="#34d399" font-size="9.5" font-family="JetBrains Mono,monospace">+₹${Math.round((maxY + pad) / 1000)}k</text>
      <text x="${pL - 6}" y="${H - pB}" text-anchor="end" fill="#f87171" font-size="9.5" font-family="JetBrains Mono,monospace">-₹${Math.round(Math.abs(minY - pad) / 1000)}k</text>
      <text x="${xMap(lo)}" y="${H - 8}" fill="#7f93ad" font-size="9.5" font-family="JetBrains Mono,monospace">₹${Math.round(lo)}</text>
      <text x="${xMap(spot)}" y="${H - 8}" text-anchor="middle" fill="#38bdf8" font-size="9.5" font-family="JetBrains Mono,monospace">Spot ₹${Math.round(spot)}</text>
      <text x="${xMap(hi)}" y="${H - 8}" text-anchor="end" fill="#7f93ad" font-size="9.5" font-family="JetBrains Mono,monospace">₹${Math.round(hi)}</text>
    </svg>
    <div style="display:flex;gap:14px;font-size:11px;margin-top:4px;color:var(--text-2);">
      <span><span style="color:#f59e0b;">━━</span> 1-Leg Naked (1 lot)</span>
      ${hasSpread ? '<span><span style="color:#10b981;">━━</span> Defined-Risk Spread (1 lot)</span>' : ''}
    </div>
  `;
}
