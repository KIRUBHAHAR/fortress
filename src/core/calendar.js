/**
 * Fortress v13.0 — Holiday-Aware IST Market Clock & Exact NSE Expiry Resolver
 *
 * CRITICAL FIX (vs v11.16 ZIP bug):
 * Zerodha Kite monthly code "BAJFINANCE27JAN1080CE" uses YY ("27" = year 2027) + MON ("JAN"),
 * NOT day-of-month 27! Actual January 2027 NSE monthly expiry is MONDAY 25JAN27 because
 * Tuesday 26 Jan 2027 is Republic Day (market holiday).
 */
import { NSE_HOLIDAYS } from './config.js';

const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const IST_OFFSET_MS = 19800000;

export function nowIstParts(nowMs = Date.now()) {
  const d = new Date(nowMs + IST_OFFSET_MS);
  return {
    isoDate: d.toISOString().slice(0, 10),
    hh: d.getUTCHours(),
    mm: d.getUTCMinutes(),
    ss: d.getUTCSeconds(),
    dow: d.getUTCDay(),
    mins: d.getUTCHours() * 60 + d.getUTCMinutes(),
    timeStr: d.toISOString().slice(11, 19)
  };
}

export function toIstDate(ms) {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function isTradingDay(isoDate) {
  const dt = new Date(isoDate + 'T00:00:00Z');
  const dow = dt.getUTCDay();
  return dow !== 0 && dow !== 6 && !NSE_HOLIDAYS.has(isoDate);
}

export function isMarketOpen(nowMs = Date.now()) {
  const p = nowIstParts(nowMs);
  return p.dow !== 0 && p.dow !== 6 && !NSE_HOLIDAYS.has(p.isoDate) && p.mins >= 555 && p.mins <= 930;
}

export function isFnoEntryWindow(nowMs = Date.now()) {
  const p = nowIstParts(nowMs);
  return isMarketOpen(nowMs) && p.mins >= 557 && p.mins <= 920; // 09:17–15:20 IST
}

export function isMiddayChopWindow(nowMs = Date.now()) {
  const p = nowIstParts(nowMs);
  return isMarketOpen(nowMs) && p.mins >= 690 && p.mins <= 855; // 11:30–14:15 IST
}

export function isBtstWindow(nowMs = Date.now()) {
  const p = nowIstParts(nowMs);
  return isMarketOpen(nowMs) && p.mins >= 885 && p.mins <= 929; // 14:45–15:29 IST
}

export function isFridayNakedBan(nowMs = Date.now()) {
  const p = nowIstParts(nowMs);
  return isMarketOpen(nowMs) && p.dow === 5 && p.mins >= 870; // Friday >= 14:30 IST
}

/**
 * Computes exact calendar days until the next NSE trading day (e.g. Fri -> Mon = 3 days)
 * and the effective IV-adjusted theta decay multiplier for BTST option risk analysis.
 */
export function getOvernightHoldInfo(nowMs = Date.now()) {
  const p = nowIstParts(nowMs);
  const start = new Date(p.isoDate + 'T00:00:00Z');
  const next = new Date(start.getTime());
  let calDays = 0;
  do {
    next.setUTCDate(next.getUTCDate() + 1);
    calDays++;
  } while (!isTradingDay(next.toISOString().slice(0, 10)) && calDays < 10);

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const nextDayName = dayNames[next.getUTCDay()];
  const isWeekend = calDays >= 3;
  // Option markets partially pre-price weekend theta on Fri afternoon (~1.8–2.5d effective bleed vs 1.0d weekday)
  const effectiveThetaDays = calDays === 1 ? 1.0 : Number(Math.min(calDays, 1.0 + (calDays - 1) * 0.75).toFixed(2));
  return {
    calDays,
    isWeekend,
    effectiveThetaDays,
    fromDay: dayNames[p.dow],
    nextIso: next.toISOString().slice(0, 10),
    nextDayName,
    label: isWeekend ? `${calDays}-Day Weekend (${dayNames[p.dow]} → ${nextDayName})` : `Overnight (${dayNames[p.dow]} → ${nextDayName})`
  };
}

export function getMarketPhase(nowMs = Date.now()) {
  const p = nowIstParts(nowMs);
  if (!isTradingDay(p.isoDate)) return { code: 'CLOSED', label: 'Weekend / Holiday', color: 'info' };
  if (p.mins < 540) return { code: 'PRE_MARKET', label: 'Pre-Market Planning', color: 'info' };
  if (p.mins < 555) return { code: 'PRE_OPEN', label: 'Pre-Open Discovery', color: 'warn' };
  if (p.mins <= 570) return { code: 'ORB', label: 'Opening Range (ORB)', color: 'warn' };
  if (p.mins <= 690) return { code: 'PRIME_AM', label: 'Prime Morning Trend', color: 'ok' };
  if (p.mins <= 855) return { code: 'MIDDAY', label: 'Midday Selective', color: 'warn' };
  if (p.mins <= 885) return { code: 'PM_TREND', label: 'Afternoon Drive', color: 'ok' };
  if (p.mins <= 930) return { code: 'BTST', label: 'BTST Close Window', color: 'ok' };
  return { code: 'EOD', label: 'Post-Close / T-1 Scan', color: 'info' };
}

/**
 * Returns the official NSE monthly F&O expiry date (last Tuesday of the month, shifted
 * backward to the preceding trading session if Tuesday is an NSE holiday).
 * Example: Jan 2027 last Tuesday = 26 Jan (Republic Day) -> Mon 25 Jan 2027 ("25JAN27").
 */
export function getNseMonthlyExpiry(year, monthIdx0) {
  const lastDay = new Date(Date.UTC(year, monthIdx0 + 1, 0));
  const cur = new Date(lastDay.getTime());
  while (cur.getUTCDay() !== 2) cur.setUTCDate(cur.getUTCDate() - 1);
  while (cur.getUTCDay() === 0 || cur.getUTCDay() === 6 || NSE_HOLIDAYS.has(cur.toISOString().slice(0, 10))) {
    cur.setUTCDate(cur.getUTCDate() - 1);
  }
  const dd = String(cur.getUTCDate()).padStart(2, '0');
  const mmm = MONTH_NAMES[cur.getUTCMonth()];
  const yy = String(cur.getUTCFullYear()).slice(2);
  const yyyy = String(cur.getUTCFullYear());
  return {
    isoDate: cur.toISOString().slice(0, 10),
    angelExp: `${dd}${mmm}${yy}`,   // e.g. 25JAN27
    scripExp: `${dd}${mmm}${yyyy}`, // e.g. 25JAN2027
    kitePrefix: `${yy}${mmm}`       // e.g. 27JAN (YY + MMM, NEVER DD!)
  };
}

export function getActiveNseMonthlyExpiry(nowMs = Date.now(), minSessions = 1) {
  const p = nowIstParts(nowMs);
  const [y, m] = p.isoDate.split('-').map(Number);
  for (let offset = 0; offset < 4; offset++) {
    const dt = new Date(Date.UTC(y, m - 1 + offset, 1));
    const exp = getNseMonthlyExpiry(dt.getUTCFullYear(), dt.getUTCMonth());
    const sessions = tradingSessionsUntil(exp.scripExp, nowMs);
    if (sessions >= minSessions) return { ...exp, sessions };
  }
  return { ...getNseMonthlyExpiry(y, m - 1), sessions: 0 };
}

export function parseExpiryDate(expStr) {
  const clean = String(expStr || '').toUpperCase().trim();
  const m4 = clean.match(/^(\d{2})([A-Z]{3})(\d{4})$/);
  if (m4 && MONTHS[m4[2]] !== undefined) return new Date(Date.UTC(+m4[3], MONTHS[m4[2]], +m4[1]));
  const m2 = clean.match(/^(\d{2})([A-Z]{3})(\d{2})$/);
  if (m2 && MONTHS[m2[2]] !== undefined) return new Date(Date.UTC(2000 + +m2[3], MONTHS[m2[2]], +m2[1]));
  return null;
}

/**
 * Counts trading sessions remaining until expiry.
 * FIX vs v12.7: After 15:30 IST close, today is NOT counted as a remaining full trading session.
 */
export function tradingSessionsUntil(expStr, nowMs = Date.now()) {
  const exp = parseExpiryDate(expStr);
  if (!exp) return 0;
  const p = nowIstParts(nowMs);
  const today = new Date(p.isoDate + 'T00:00:00Z');
  if (exp < today) return 0;
  const cur = new Date(today.getTime());
  if (p.mins > 930) cur.setUTCDate(cur.getUTCDate() + 1);
  let count = 0;
  while (cur <= exp) {
    if (isTradingDay(cur.toISOString().slice(0, 10))) count++;
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return count;
}

export function parseAngelIstTime(str) {
  if (!str) return null;
  const m = String(str).trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/);
  if (m && MONTHS[m[2].toUpperCase()] !== undefined) {
    return Date.UTC(+m[3], MONTHS[m[2].toUpperCase()], +m[1], +m[4], +m[5], +m[6]) - IST_OFFSET_MS;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatAngelOptionSymbol(sym, scripExp, strike, type) {
  const exp = parseExpiryDate(scripExp);
  if (!exp) return `${sym}${scripExp}${strike}${type}`;
  const dd = String(exp.getUTCDate()).padStart(2, '0');
  const mmm = MONTH_NAMES[exp.getUTCMonth()];
  const yy = String(exp.getUTCFullYear()).slice(2);
  return `${sym.toUpperCase()}${dd}${mmm}${yy}${strike}${type.toUpperCase()}`;
}

export function formatKiteMonthlyCode(sym, scripExp, strike, type) {
  const exp = parseExpiryDate(scripExp);
  if (!exp) return `${sym}${strike}${type}`;
  const yy = String(exp.getUTCFullYear()).slice(2);
  const mmm = MONTH_NAMES[exp.getUTCMonth()];
  return `${sym.toUpperCase()}${yy}${mmm}${strike}${type.toUpperCase()}`;
}

export function formatShortStrike(sym, scripExp, strike, type) {
  const exp = parseExpiryDate(scripExp);
  if (!exp) return `${sym} ${strike} ${type}`;
  const dd = String(exp.getUTCDate()).padStart(2, '0');
  const mmm = MONTH_NAMES[exp.getUTCMonth()];
  return `${sym.toUpperCase()} ${dd}${mmm} ${strike} ${type.toUpperCase()}`;
}
