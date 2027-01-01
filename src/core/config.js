/**
 * Fortress v13.0 — Core Configuration, FY 2026–27 Charges & Universe Metadata
 * Strictly read-only & freeware. Zero secrets or hardcoded credentials.
 */

export const APP_VERSION = '13.4.0';

export const CHARGES_FY2627 = Object.freeze({
  brokeragePerOrder: 20,
  sttOptionSellPct: 0.0015,     // 0.15% on option sell turnover (FY 2026–27)
  sttFutureSellPct: 0.0005,     // 0.05% on futures sell turnover (updated Oct 2026)
  sttEquityDeliveryPct: 0.001,  // 0.10% on buy & sell
  sttEquityIntraSellPct: 0.00025,
  nseOptionTxnPct: 0.0003553,
  nseFutureTxnPct: 0.0000183,
  nseEquityTxnPct: 0.0000307,
  sebiTurnoverPct: 0.000001,
  stampOptionBuyPct: 0.00003,
  stampFutureBuyPct: 0.00002,
  stampEquityDelBuyPct: 0.00015,
  stampEquityIntraBuyPct: 0.00003,
  gstPct: 0.18
});

export const CONFIG = Object.freeze({
  // Fresh portfolio defaults
  defaultCapital: 1000000,   // ₹10,00,000 editable
  defaultRiskPct: 1.0,       // 1% risk per trade
  maxActivePicks: 5,         // Top 5 Execute picks ranked by surety
  maxPerSector: 2,
  maxOpenRiskPct: 3.0,
  maxCapitalDeployPct: 30.0, // Max 30% in options premium / debit
  cashMaxPositionPct: 25.0,  // Max 25% of capital per cash swing
  btstDefaultBudget: 50000,  // ₹50,000 max per BTST trade (user rule)
  btstMaxLots: 1,            // Strictly max 1 lot per BTST F&O trade (never 2 lots!)
  dailyMaxLosses: 2,         // 2-stop circuit breaker
  dailyMaxLossPct: 2.0,

  // Contract & microstructure guards
  minDteSessions: 10,        // Avoid last-week theta cliff
  maxBidAskSpreadPct: 3.0,
  circuitGuardPct: 12.0,     // Flag extreme single-day moves / freeze traps
  chaseMaxPctFromTrigger: 2.2,
  anomalyOptPctThreshold: 1000, // Flag fake/illiquid >1000% option ticks

  // Freshness & rate-limit guards (Angel One SmartAPI safe defaults)
  pollFreshMaxSec: 25,
  exchFeedMaxSec: 65,
  optionFeedMaxSec: 150,
  optionThinMaxSec: 240,
  quoteBatchSize: 40,        // Safe below 50-token combined limit
  quoteSpacingMs: 1150,      // Safe sequential spacing to avoid AB1004 / 429
  candleSpacingMs: 550,
  backoffBaseMs: 2500,
  livePollMs: 10000,         // 10s quote poll (stays well inside Angel limits)
  candleRefreshMs: 180000,   // 3 min intraday candle sync
  dailyCandleTtlMs: 900000,  // 15 min cache for daily candles

  // VIX gates
  vixHalfRiskJumpPct: 8.0,
  vixHedgeThreshold: 15.5,
  vixBtstIdeal: 15.0,
  vixBtstBlock: 18.0,

  // Scan depth
  topOptionLeaders: 24,
  topCandleLeaders: 10,
  cuesMaxAgeMs: 21600000
});

// Official NSE Trading Holidays 2026–2027 (note: Tue 26 Jan 2027 Republic Day shifts Jan expiry to Mon 25 Jan 2027)
export const NSE_HOLIDAYS = new Set([
  '2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31', '2026-04-03', '2026-04-14',
  '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14', '2026-10-02', '2026-10-20',
  '2026-11-10', '2026-11-24', '2026-12-25',
  '2027-01-26', '2027-03-22', '2027-03-26', '2027-04-14', '2027-04-15', '2027-04-21',
  '2027-05-01', '2027-08-15', '2027-10-02', '2027-10-29', '2027-11-15', '2027-12-25'
]);

export const NIFTY50_SET = new Set([
  'ADANIENT', 'ADANIPORTS', 'APOLLOHOSP', 'ASIANPAINT', 'AXISBANK', 'BAJAJ-AUTO', 'BAJFINANCE', 'BAJAJFINSV',
  'BEL', 'BHARTIARTL', 'CIPLA', 'COALINDIA', 'DRREDDY', 'EICHERMOT', 'ETERNAL', 'GRASIM', 'HCLTECH', 'HDFCBANK',
  'HDFCLIFE', 'HEROMOTOCO', 'HINDALCO', 'HINDUNILVR', 'ICICIBANK', 'INDUSINDBK', 'INFY', 'ITC', 'JIOFIN',
  'JSWSTEEL', 'KOTAKBANK', 'LT', 'M&M', 'MARUTI', 'NESTLEIND', 'NTPC', 'ONGC', 'POWERGRID', 'RELIANCE',
  'SBILIFE', 'SBIN', 'SHRIRAMFIN', 'SUNPHARMA', 'TATACONSUM', 'TATAMOTORS', 'TATASTEEL', 'TCS', 'TECHM',
  'TITAN', 'TRENT', 'ULTRACEMCO', 'WIPRO'
]);

export const SECTOR_MAP = Object.freeze({
  RELIANCE: 'ENERGY', ONGC: 'ENERGY', IOC: 'ENERGY', BPCL: 'ENERGY', HINDPETRO: 'ENERGY', GAIL: 'ENERGY',
  IGL: 'ENERGY', MGL: 'ENERGY', PETRONET: 'ENERGY', OIL: 'ENERGY', COALINDIA: 'ENERGY',
  NTPC: 'POWER', POWERGRID: 'POWER', TATAPOWER: 'POWER', TORNTPOWER: 'POWER', ADANIPOWER: 'POWER',
  ADANIGREEN: 'POWER', ADANIENSOL: 'POWER', NHPC: 'POWER', SJVN: 'POWER', CESC: 'POWER', JSWENERGY: 'POWER',
  INOXWIND: 'POWER', SUZLON: 'POWER', IEX: 'POWER',
  HDFCBANK: 'BANK', ICICIBANK: 'BANK', SBIN: 'BANK', KOTAKBANK: 'BANK', AXISBANK: 'BANK', INDUSINDBK: 'BANK',
  BANKBARODA: 'BANK', PNB: 'BANK', CANBK: 'BANK', UNIONBANK: 'BANK', INDIANB: 'BANK', BANKINDIA: 'BANK',
  FEDERALBNK: 'BANK', IDFCFIRSTB: 'BANK', AUBANK: 'BANK', RBLBANK: 'BANK', BANDHANBNK: 'BANK', YESBANK: 'BANK',
  BAJFINANCE: 'FIN', BAJAJFINSV: 'FIN', SHRIRAMFIN: 'FIN', CHOLAFIN: 'FIN', JIOFIN: 'FIN', PFC: 'FIN',
  RECLTD: 'FIN', IRFC: 'FIN', HUDCO: 'FIN', MUTHOOTFIN: 'FIN', MANAPPURAM: 'FIN', LTF: 'FIN', LICHSGFIN: 'FIN',
  PNBHOUSING: 'FIN', ABCAPITAL: 'FIN', 'M&MFIN': 'FIN', SBICARD: 'FIN', MFSL: 'FIN', POONAWALLA: 'FIN',
  IIFL: 'FIN', SBILIFE: 'FIN', HDFCLIFE: 'FIN', ICICIPRULI: 'FIN', ICICIGI: 'FIN', LICI: 'FIN',
  BSE: 'CAPMKT', CDSL: 'CAPMKT', MCX: 'CAPMKT', ANGELONE: 'CAPMKT', '360ONE': 'CAPMKT', CAMS: 'CAPMKT', KFINTECH: 'CAPMKT',
  INFY: 'IT', TCS: 'IT', HCLTECH: 'IT', WIPRO: 'IT', TECHM: 'IT', LTIM: 'IT', COFORGE: 'IT', PERSISTENT: 'IT',
  MPHASIS: 'IT', KPITTECH: 'IT', OFSS: 'IT', CYIENT: 'IT', TATAELXSI: 'IT', TATATECH: 'IT', SONATSOFTW: 'IT',
  SUNPHARMA: 'PHARMA', CIPLA: 'PHARMA', DRREDDY: 'PHARMA', DIVISLAB: 'PHARMA', AUROPHARMA: 'PHARMA',
  LUPIN: 'PHARMA', TORNTPHARM: 'PHARMA', ALKEM: 'PHARMA', BIOCON: 'PHARMA', GLENMARK: 'PHARMA',
  SYNGENE: 'PHARMA', GRANULES: 'PHARMA', ZYDUSLIFE: 'PHARMA', MANKIND: 'PHARMA', LAURUSLABS: 'PHARMA',
  APOLLOHOSP: 'HEALTH', MAXHEALTH: 'HEALTH', FORTIS: 'HEALTH', LALPATHLAB: 'HEALTH', CUPID: 'HEALTH',
  TATAMOTORS: 'AUTO', 'M&M': 'AUTO', MARUTI: 'AUTO', 'BAJAJ-AUTO': 'AUTO', EICHERMOT: 'AUTO', BHARATFORG: 'AUTO',
  TVSMOTOR: 'AUTO', HEROMOTOCO: 'AUTO', ASHOKLEY: 'AUTO', EXIDEIND: 'AUTO', BALKRISIND: 'AUTO', MOTHERSON: 'AUTO',
  SONACOMS: 'AUTO', TIINDIA: 'AUTO', ESCORTS: 'AUTO', BOSCHLTD: 'AUTO', UNOMINDA: 'AUTO',
  TATASTEEL: 'METAL', HINDALCO: 'METAL', JSWSTEEL: 'METAL', VEDL: 'METAL', JINDALSTEL: 'METAL', SAIL: 'METAL',
  NMDC: 'METAL', NATIONALUM: 'METAL', APLAPOLLO: 'METAL', HINDZINC: 'METAL',
  LT: 'INFRA', ADANIPORTS: 'INFRA', ADANIENT: 'INFRA', RVNL: 'INFRA', NBCC: 'INFRA', NCC: 'INFRA',
  CONCOR: 'INFRA', GMRAIRPORT: 'INFRA', IRB: 'INFRA',
  HAL: 'DEFENCE', BEL: 'DEFENCE', MAZDOCK: 'DEFENCE', BDL: 'DEFENCE', SOLARINDS: 'DEFENCE',
  SIEMENS: 'CAPGOODS', ABB: 'CAPGOODS', CGPOWER: 'CAPGOODS', CUMMINSIND: 'CAPGOODS', BHEL: 'CAPGOODS',
  POLYCAB: 'CAPGOODS', KEI: 'CAPGOODS', HAVELLS: 'CAPGOODS', VOLTAS: 'CAPGOODS', BLUESTARCO: 'CAPGOODS',
  DIXON: 'EMS', AMBER: 'EMS', KAYNES: 'EMS', PGEL: 'EMS', TITAGARH: 'CAPGOODS', ASTRAL: 'CAPGOODS',
  SUPREMEIND: 'CAPGOODS', CROMPTON: 'CAPGOODS',
  BHARTIARTL: 'TELECOM', TATACOMM: 'TELECOM', INDUSTOWER: 'TELECOM', IDEA: 'TELECOM', HFCL: 'TELECOM',
  ITC: 'FMCG', HINDUNILVR: 'FMCG', NESTLEIND: 'FMCG', BRITANNIA: 'FMCG', DABUR: 'FMCG', MARICO: 'FMCG',
  GODREJCP: 'FMCG', COLPAL: 'FMCG', TATACONSUM: 'FMCG', VBL: 'FMCG', UNITDSPR: 'FMCG', UBL: 'FMCG', PATANJALI: 'FMCG',
  TITAN: 'CONSUMER', TRENT: 'CONSUMER', DMART: 'CONSUMER', JUBLFOOD: 'CONSUMER', KALYANKJIL: 'CONSUMER',
  PAGEIND: 'CONSUMER', ASIANPAINT: 'CONSUMER', BERGEPAINT: 'CONSUMER', PIDILITIND: 'CONSUMER',
  ZOMATO: 'TECH', ETERNAL: 'TECH', PAYTM: 'TECH', NAUKRI: 'TECH', POLICYBZR: 'TECH', NYKAA: 'TECH', DELHIVERY: 'TECH',
  ULTRACEMCO: 'CEMENT', GRASIM: 'CEMENT', SHREECEM: 'CEMENT', AMBUJACEM: 'CEMENT', ACC: 'CEMENT',
  DLF: 'REALTY', GODREJPROP: 'REALTY', OBEROIRLTY: 'REALTY', LODHA: 'REALTY', PRESTIGE: 'REALTY',
  PIIND: 'CHEM', SRF: 'CHEM', UPL: 'CHEM', AARTIIND: 'CHEM', DEEPAKNTR: 'CHEM', NAVINFLUOR: 'CHEM'
});

// Real documented F&O-debut / hype risk case studies shown strictly in the Market-Reality Radar
export const REAL_CASE_STUDIES = Object.freeze([
  {
    sym: 'CUPID',
    date: '2026-12-30',
    tag: 'F&O DEBUT TRAP',
    severity: 'HIGH',
    headline: 'Joined NSE F&O on Dec 30, 2026 after ~250–380% YTD rally — plunged ~20–26% on debut',
    lesson: 'Multibaggers entering F&O often trigger institutional shorting, hedging supply & retail profit-booking. Never chase an extended name into F&O inclusion day without a fresh base and hard SL.'
  },
  {
    sym: 'ILLIQUID-OPT',
    date: '2026-12-28',
    tag: 'FAKE +18,000% TICK',
    severity: 'INFO',
    headline: 'Deep-OTM / illiquid option prints jumping ₹0.01 → ₹1.80 show "+18,000%" on screener feeds',
    lesson: 'On NSE/BSE, cash equities have 2%–20% daily circuit bands — no legitimate stock rises +18,000% in one day (unless relisting, reverse split, or multi-year compounding like Colab Platforms over 5Y). Always filter by Bid/Ask spread ≤ 3% and traded volume!'
  },
  {
    sym: 'BSE',
    date: '2026-12-18',
    tag: 'CATALYST BREAKOUT',
    severity: 'LOW',
    headline: 'Exchange revised index option (+9.2%) & cash (-20%) transaction charges effective Jan 1, 2027',
    lesson: 'Legitimate Day-1 catalyst moves in liquid F&O names with volume > 1.8x 20D avg and tight spreads are the tradable edge — NOT illiquid penny spikes.'
  }
]);
