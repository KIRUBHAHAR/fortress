/**
 * Fortress v13.0 — FY 2026–27 Indian Equity, Futures & Options Charge Calculator
 */
import { CHARGES_FY2627 } from './config.js';

export function roundTick(x) {
  return Math.max(0.05, Math.round(Number(x || 0) * 20) / 20);
}

export function calcOptionCharges({ buyTurnover, sellTurnover, orders = 2, qty = 1 }) {
  const bT = Math.max(0, Number(buyTurnover) || 0);
  const sT = Math.max(0, Number(sellTurnover) || 0);
  const totalT = bT + sT;
  const brokerage = orders * CHARGES_FY2627.brokeragePerOrder;
  const stt = Math.round(sT * CHARGES_FY2627.sttOptionSellPct);
  const exchTxn = totalT * CHARGES_FY2627.nseOptionTxnPct;
  const sebi = totalT * CHARGES_FY2627.sebiTurnoverPct;
  const stamp = bT * CHARGES_FY2627.stampOptionBuyPct;
  const gst = (brokerage + exchTxn + sebi) * CHARGES_FY2627.gstPct;
  const total = brokerage + stt + exchTxn + sebi + stamp + gst;
  return {
    brokerage: +brokerage.toFixed(2),
    stt: +stt.toFixed(2),
    exchTxn: +exchTxn.toFixed(2),
    sebi: +sebi.toFixed(2),
    stamp: +stamp.toFixed(2),
    gst: +gst.toFixed(2),
    total: +total.toFixed(2),
    breakevenPts: qty > 0 ? +(total / qty).toFixed(2) : 0
  };
}

export function calcFutureCharges({ buyTurnover, sellTurnover, orders = 2, qty = 1 }) {
  const bT = Math.max(0, Number(buyTurnover) || 0);
  const sT = Math.max(0, Number(sellTurnover) || 0);
  const totalT = bT + sT;
  const brokerage = orders * CHARGES_FY2627.brokeragePerOrder;
  const stt = Math.round(sT * CHARGES_FY2627.sttFutureSellPct);
  const exchTxn = totalT * CHARGES_FY2627.nseFutureTxnPct;
  const sebi = totalT * CHARGES_FY2627.sebiTurnoverPct;
  const stamp = bT * CHARGES_FY2627.stampFutureBuyPct;
  const gst = (brokerage + exchTxn + sebi) * CHARGES_FY2627.gstPct;
  const total = brokerage + stt + exchTxn + sebi + stamp + gst;
  return {
    brokerage: +brokerage.toFixed(2),
    stt: +stt.toFixed(2),
    exchTxn: +exchTxn.toFixed(2),
    sebi: +sebi.toFixed(2),
    stamp: +stamp.toFixed(2),
    gst: +gst.toFixed(2),
    total: +total.toFixed(2),
    breakevenPts: qty > 0 ? +(total / qty).toFixed(2) : 0
  };
}

export function calcEquityCharges({ buyTurnover, sellTurnover, delivery = true, orders = 2, qty = 1 }) {
  const bT = Math.max(0, Number(buyTurnover) || 0);
  const sT = Math.max(0, Number(sellTurnover) || 0);
  const totalT = bT + sT;
  const brokerage = delivery ? 0 : Math.min(orders * CHARGES_FY2627.brokeragePerOrder, totalT * 0.0003);
  const stt = Math.round(delivery ? totalT * CHARGES_FY2627.sttEquityDeliveryPct : sT * CHARGES_FY2627.sttEquityIntraSellPct);
  const exchTxn = totalT * CHARGES_FY2627.nseEquityTxnPct;
  const sebi = totalT * CHARGES_FY2627.sebiTurnoverPct;
  const stamp = bT * (delivery ? CHARGES_FY2627.stampEquityDelBuyPct : CHARGES_FY2627.stampEquityIntraBuyPct);
  const gst = (brokerage + exchTxn + sebi) * CHARGES_FY2627.gstPct;
  const total = brokerage + stt + exchTxn + sebi + stamp + gst;
  return {
    brokerage: +brokerage.toFixed(2),
    stt: +stt.toFixed(2),
    exchTxn: +exchTxn.toFixed(2),
    sebi: +sebi.toFixed(2),
    stamp: +stamp.toFixed(2),
    gst: +gst.toFixed(2),
    total: +total.toFixed(2),
    breakevenPts: qty > 0 ? +(total / qty).toFixed(2) : 0
  };
}

export const estimateNakedRoundTripCharges = (entry, exit, qty) =>
  calcOptionCharges({ buyTurnover: entry * qty, sellTurnover: Math.max(0.05, exit) * qty, orders: 2, qty });

export const estimateSpreadRoundTripCharges = (buyEntry, sellEntry, qty, gainPts = 0) =>
  calcOptionCharges({
    buyTurnover: (buyEntry + Math.max(0.05, sellEntry)) * qty,
    sellTurnover: (sellEntry + Math.max(0.05, buyEntry + gainPts)) * qty,
    orders: 4,
    qty
  });
