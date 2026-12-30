# Fortress v13.0 — NSE/NFO Trading Terminal (ASTRA + Omni Edition)

100% Freeware, Strictly Read-Only (zero order execution routes) trading terminal for **NSE/NFO Options, Stock Futures (`FUTSTK`), and Cash Equities**, designed for a **fresh portfolio** (`0` open positions by default, max **3** sector-diversified high-conviction picks at once).

## Quick Commands
```bash
npm run build   # Bundles src/ -> single-file root index.html (GitHub Pages ready)
npm test        # Runs automated core & bug-fix tests (node --test)
```

## Critical Bugs Fixed (vs. v11.16 ZIP & v12.7 Repo)
1. **Jan 2027 Expiry Bug (`27JAN27` → `25JAN27`):** Zerodha Kite's monthly code `DIVISLAB27JAN13100CE` uses `27` = **year 2027**, not day 27. Because Tuesday **26 Jan 2027** is Republic Day (market holiday), NSE's official monthly expiry is **Monday, `25JAN27`** (per circular `NSE/FAOP/78275`). Both `src/core/calendar.js` and `python_backend/bridge_v3.py` now calculate this dynamically.
2. **Security Leak Removed:** The uploaded standalone `v11.16` HTML embedded an Angel One Client ID, API Key, and Base32 TOTP secret and routed broker auth through public CORS proxies (`cors.eu.org`, `corsfix`, `thingproxy`). **Rotate those credentials immediately in Angel One.** v13.0 stores zero secrets in code/HTML/Git and connects strictly to your private Cloudflare Worker (`worker.js`).
3. **Angel One String-Number & Depth Bugs:** Added `normalizeQuote()` numeric coercion and strict `computeSpreadInfo()` depth checks so missing bid/ask depth is never masked as `0%` spread.
4. **Stock Futures (`FUTSTK`) Added:** Previously only `OPTSTK` and `NIFTY FUTIDX` were indexed; v13.0 indexes and sizes **all NSE Stock Futures** alongside Naked Options, Debit Spreads, and Cash Swing.
5. **Rate-Limit Backoff & Compact Master:** `worker.js` now exposes `/api/master?mode=compact` (cuts ~40 MB ScripMaster to ~1.5 MB), `/api/health`, `/api/watchlist`, and explicit `429`/`AB1004` passthrough with exponential backoff in `FortressApiClient`.
6. **Fresh Portfolio & Interactive Charts:** Removed stale Dec-24 hardcoded positions; added SVG **Candlestick + Volume + VWAP + EMA20 + Trigger/SL/T1/T2** charts, **RSI(14)/MACD**, **Options Expiry Payoff Curve**, **T-1 Pre-Breakout Coil Scanner** (`NR2/NR4/NR7`, VCP dry-up, Connors `RSI(2)+IBS`), and **Anomaly/Hype Trap Radar**.

## 24/7 Screen-Off Alerts Setup (Cloudflare Worker Cron — ₹0/month)
1. Deploy updated `worker.js` to your Cloudflare Worker (`fortress-bridge`) with existing KV binding **`SESSION`**.
2. Add optional **Secrets** in Cloudflare Dashboard:
   - `TELEGRAM_BOT_TOKEN` (from `@BotFather`)
   - `TELEGRAM_CHAT_ID` (your Telegram user/group ID)
3. Enable Cron Trigger from `wrangler.toml`: `* 3-10 * * 1-5` (inside `worker.js`, `scheduled()` strictly gates on `09:15–15:30 IST`, Mon–Fri, non-holidays).
4. Open the dashboard, connect your Worker, and click **Sync 24/7 Alerts** in the header to push your Top 3 picks & SL/T1/Trigger levels into KV.

## Local / Cloud Python Backend (Optional WebSocket 2.0)
See `python_backend/bridge_v3.py` (patched with 2026–2027 NSE holidays). Copy `python_backend/.env.example` to `python_backend/.env` locally — never commit `.env`.

## Architecture
- `src/core/config.js` — FY 2026–27 charges, 2026–2027 NSE holidays, sector map, case studies
- `src/core/calendar.js` — IST clock & exact holiday-adjusted NSE expiry calculator
- `src/core/charges.js` — Options (`0.15%` sell STT), Futures (`0.05%` sell STT), Cash CNC/MIS
- `src/core/indicators.js` — Coercion, EMA/SMA/RSI/MACD/ATR/Supertrend/VWAP, NR2/4/7 & VCP coils
- `src/core/angelOne.js` — Rate-limited Worker client & `FUTSTK`+`OPTSTK`+`EQ` indexer
- `src/core/scanner.js` — Multi-asset scoring, Top-3 sector-diversified picks, trap radar
- `src/core/agent.js` — ASTRA + Omni hybrid advisory ("model proposes, code disposes")
- `src/ui/charts.js` — Interactive SVG candlestick, oscillator, and payoff diagrams
- `src/ui/app.js` & `src/ui/styles.css` — 6-tab terminal interface
- `worker.js` & `wrangler.toml` — Read-only Cloudflare Worker + 24/7 Cron Telegram monitor
- `tests/core.test.mjs` — Automated unit tests (`node --test`)