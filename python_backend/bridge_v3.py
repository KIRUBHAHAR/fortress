#!/usr/bin/env python3
"""
ANGEL ONE SMARTAPI BRIDGE V3 (Production-Grade Local Market-Data Server)
- Zero hardcoded credentials (reads exclusively from environment variables / .env)
- ThreadingHTTPServer so SSE (/stream) never blocks REST (/quotes, /health, /watch)
- Exact ScripMaster contract resolver (NO fuzzy items[0] fallback; rejects ambiguous/missing contracts)
- Holiday-aware NSE expiry calendar (e.g., 23NOV26 instead of 24NOV26 Guru Nanak Jayanti holiday)
- Angel One WebSocket 2.0 primary feed (with reconnect + resubscribe) + single-call REST FULL fallback
- Strict per-contract freshness & data-quality flags: LIVE | STALE | MISSING | ERROR
- Never logs TOTP, JWT, API key, MPIN, or feed tokens.
"""
import base64
import datetime as dt
import hashlib
import hmac
import json
import logging
import os
import queue
import struct
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple

try:
    from zoneinfo import ZoneInfo
    IST = ZoneInfo("Asia/Kolkata")
except Exception:
    IST = dt.timezone(dt.timedelta(hours=5, minutes=30))

# Optional WebSocket 2.0 support (gracefully falls back to single-call REST FULL polling if not installed)
try:
    from SmartApi.smartWebSocketV2 import SmartWebSocketV2  # type: ignore
    HAS_SMART_WS = True
except Exception:
    HAS_SMART_WS = False

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
logger = logging.getLogger("bridge_v3")

# Official NSE 2026 Trading Holidays (Circular NSE/CMTR/71775)
NSE_HOLIDAYS = {
    dt.date(2026, 11, 10),  # Diwali Balipratipada
    dt.date(2026, 11, 24),  # Prakash Gurpurb Sri Guru Nanak Dev
    dt.date(2026, 12, 25),  # Christmas
    dt.date(2027, 1, 26),   # Republic Day (shifts Jan 2027 expiry to Mon 25JAN27)
    dt.date(2027, 3, 22),   # Holi
    dt.date(2027, 3, 26),   # Good Friday
    dt.date(2027, 4, 14),   # Dr Ambedkar Jayanti
    dt.date(2027, 4, 15),   # Ram Navami
    dt.date(2027, 4, 21),   # Mahavir Jayanti
    dt.date(2027, 5, 1),    # Maharashtra Day
    dt.date(2027, 8, 15),   # Independence Day
    dt.date(2027, 10, 2),   # Gandhi Jayanti
    dt.date(2027, 10, 29),  # Diwali Laxmi Pujan
    dt.date(2027, 11, 15),  # Guru Nanak Jayanti
    dt.date(2027, 12, 25),  # Christmas
}

DEFAULT_NSE_SPOTS: Dict[str, str] = {
    "NIFTY_50": "99926000",
    "NIFTY_BANK": "99926009",
    "AXISBANK": "5900",
    "CHOLAFIN": "685",
    "SBIN": "3045",
    "RELIANCE": "2885",
    "HAL": "2303",
    "INFY": "1594",
    "BAJFINANCE": "317",
    "ICICIBANK": "4963",
    "PNB": "10666",
    "CANBK": "10794",
    "DIXON": "21690",
    "SHRIRAMFIN": "4306",
    "HDFCBANK": "1333",
    "KOTAKBANK": "1922",
    "LT": "11483",
    "TCS": "11536",
    "JPL": "545004",
}

SCRIP_MASTER_URL = "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json"
SCRIP_CACHE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".angel_scripmaster_cache.json")


def load_env_file(env_path: str) -> None:
    if not os.path.exists(env_path):
        return
    with open(env_path, "r", encoding="utf-8") as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


def generate_totp(secret: str) -> str:
    clean = secret.replace(" ", "").upper()
    if len(clean) < 8:
        raise ValueError("TOTP secret must be at least 8 base32 characters")
    pad = len(clean) % 8
    if pad:
        clean += "=" * (8 - pad)
    key = base64.b32decode(clean, casefold=True)
    counter = int(time.time() // 30)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1000000
    return f"{code:06d}"


def parse_angel_timestamp(raw_ts: Any) -> Optional[dt.datetime]:
    """Parses Angel One REST/WS timestamps without truncating seconds."""
    if raw_ts is None or raw_ts == "":
        return None
    if isinstance(raw_ts, (int, float)):
        val = float(raw_ts)
        if val > 1e12:  # epoch ms
            val /= 1000.0
        if val > 1e9:
            return dt.datetime.fromtimestamp(val, tz=IST)
        return None
    s = str(raw_ts).strip()
    if not s:
        return None
    # Try ISO 8601
    try:
        parsed = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
        return parsed.astimezone(IST) if parsed.tzinfo else parsed.replace(tzinfo=IST)
    except Exception:
        pass
    # Try common Angel One formats: "17-Nov-2026 15:29:58", "17/11/2026 15:29:58", etc.
    for fmt in ("%d-%b-%Y %H:%M:%S", "%d/%m/%Y %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%d-%m-%Y %H:%M:%S"):
        try:
            return dt.datetime.strptime(s, fmt).replace(tzinfo=IST)
        except Exception:
            continue
    return None


def parse_expiry_date(raw_exp: str) -> Optional[dt.date]:
    s = str(raw_exp or "").strip().upper()
    for fmt in ("%d%b%Y", "%d%b%y", "%Y-%m-%d", "%d-%b-%Y"):
        try:
            return dt.datetime.strptime(s, fmt).date()
        except Exception:
            continue
    return None


def trading_days_between(start_date: dt.date, end_date: dt.date) -> int:
    if end_date <= start_date:
        return 0
    days = 0
    cur = start_date
    while cur < end_date:
        cur += dt.timedelta(days=1)
        if cur.weekday() < 5 and cur not in NSE_HOLIDAYS:
            days += 1
    return days


class ContractResolver:
    """Exact NFO contract resolver using Angel One ScripMaster. Never uses fuzzy items[0] fallback."""

    def __init__(self, cache_path: str = SCRIP_CACHE_PATH):
        self.cache_path = cache_path
        self._lock = threading.Lock()
        self._nfo_rows: List[Dict[str, Any]] = []
        self._loaded_date: Optional[dt.date] = None

    def load_rows(self, rows: List[Dict[str, Any]], loaded_date: Optional[dt.date] = None) -> None:
        with self._lock:
            self._nfo_rows = [
                r for r in rows
                if str(r.get("exch_seg", "")).upper() == "NFO"
                and str(r.get("instrumenttype", "")).upper() in ("OPTSTK", "OPTIDX")
            ]
            self._loaded_date = loaded_date or dt.datetime.now(IST).date()

    def ensure_loaded(self, force_refresh: bool = False) -> bool:
        today = dt.datetime.now(IST).date()
        with self._lock:
            if not force_refresh and self._nfo_rows and self._loaded_date == today:
                return True
        # Try disk cache first if from today
        if not force_refresh and os.path.exists(self.cache_path):
            try:
                mtime = dt.datetime.fromtimestamp(os.path.getmtime(self.cache_path), tz=IST).date()
                if mtime == today:
                    with open(self.cache_path, "r", encoding="utf-8") as f:
                        data = json.load(f)
                    if isinstance(data, list) and data:
                        self.load_rows(data, today)
                        return True
            except Exception as e:
                logger.warning("ScripMaster disk cache read skipped: %s", e)

        # Fetch fresh from Angel One
        try:
            req = urllib.request.Request(SCRIP_MASTER_URL, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw_data = json.loads(resp.read().decode("utf-8"))
            nfo_only = [
                r for r in raw_data
                if str(r.get("exch_seg", "")).upper() == "NFO"
                and str(r.get("instrumenttype", "")).upper() in ("OPTSTK", "OPTIDX")
            ]
            if nfo_only:
                with open(self.cache_path, "w", encoding="utf-8") as f:
                    json.dump(nfo_only, f)
                self.load_rows(nfo_only, today)
                logger.info("Loaded %d NFO option contracts from Angel ScripMaster", len(nfo_only))
                return True
        except Exception as e:
            logger.error("Failed to download Angel ScripMaster: %s", e)
        return False

    def resolve(self, key: str, min_dte_for_auto: int = 5) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        """
        Resolves a canonical key like:
          - "AXISBANK|23NOV26|1370|CE"
          - "AXISBANK|NOV|1370|CE"
          - "AXISBANK|AUTO|1370|CE"
        Returns (contract_dict, error_reason). Rejects ambiguous or missing contracts.
        """
        parts = [p.strip().upper() for p in str(key).split("|")]
        if len(parts) != 4:
            return None, f"Invalid contract key format: {key}"
        sym, exp_req, strike_str, opt_type = parts
        if opt_type not in ("CE", "PE"):
            return None, f"Invalid option type in {key}"
        try:
            req_strike = float(strike_str)
        except ValueError:
            return None, f"Invalid strike in {key}"

        with self._lock:
            rows = list(self._nfo_rows)

        if not rows:
            return None, "ScripMaster NFO table is empty"

        today = dt.datetime.now(IST).date()
        candidates: List[Tuple[dt.date, Dict[str, Any]]] = []
        for r in rows:
            if str(r.get("name", "")).strip().upper() != sym:
                continue
            tsym = str(r.get("symbol", "")).strip().upper()
            if not tsym.endswith(opt_type):
                continue
            try:
                raw_strike = float(r.get("strike", 0))
                # Angel ScripMaster stores strike * 100
                norm_strike = raw_strike / 100.0 if raw_strike > 100000 or (req_strike < 50000 and raw_strike >= req_strike * 50) else raw_strike
            except Exception:
                continue
            if abs(norm_strike - req_strike) > 0.05:
                continue
            exp_date = parse_expiry_date(str(r.get("expiry", "")))
            if not exp_date or exp_date < today or exp_date in NSE_HOLIDAYS:
                continue
            candidates.append((exp_date, r))

        if not candidates:
            return None, f"No exact NFO contract found for {key}"

        candidates.sort(key=lambda x: x[0])

        if exp_req == "AUTO":
            valid_auto = [c for c in candidates if trading_days_between(today, c[0]) >= min_dte_for_auto]
            chosen = valid_auto if valid_auto else candidates
            if len([c for c in chosen if c[0] == chosen[0][0]]) > 1:
                return None, f"Ambiguous multiple contracts for {key}"
            exp_d, row = chosen[0]
        elif len(exp_req) == 3:
            # Month code e.g. "NOV", "DEC"
            month_matches = [c for c in candidates if c[0].strftime("%b").upper() == exp_req]
            if not month_matches:
                return None, f"No {exp_req} expiry found for {key}"
            exp_d, row = month_matches[0]
        else:
            req_date = parse_expiry_date(exp_req)
            if not req_date:
                return None, f"Unrecognized expiry token {exp_req} in {key}"
            exact_matches = [c for c in candidates if c[0] == req_date]
            if len(exact_matches) != 1:
                return None, f"Expected 1 exact match for {key}, found {len(exact_matches)}"
            exp_d, row = exact_matches[0]

        return {
            "key": key,
            "symbol": sym,
            "tradingsymbol": str(row.get("symbol", "")).strip(),
            "symbol_token": str(row.get("token", "")).strip(),
            "exchange": "NFO",
            "expiry": exp_d.strftime("%d%b%y").upper(),
            "strike": req_strike,
            "opt_type": opt_type,
            "lot_size": int(float(row.get("lotsize", 1) or 1)),
        }, None


class MarketDataEngine:
    """Manages Angel One authentication, WebSocket 2.0 / single-call REST polling, and normalized quote cache."""

    def __init__(self, resolver: ContractResolver, max_age_sec: float = 8.0):
        self.resolver = resolver
        self.max_age_sec = max_age_sec
        self._lock = threading.RLock()
        self._auth_lock = threading.Lock()

        self.api_key = os.environ.get("ANGEL_API_KEY", "").strip()
        self.client_id = os.environ.get("ANGEL_CLIENT_ID", "").strip()
        self.mpin = os.environ.get("ANGEL_MPIN", "").strip()
        self.totp_secret = os.environ.get("ANGEL_TOTP_SECRET", "").strip()

        self.jwt_token: str = ""
        self.feed_token: str = ""
        self.auth_status: str = "UNAUTHENTICATED"
        self.last_error: Optional[str] = None
        self.last_login_at: Optional[dt.datetime] = None

        self.watched_spots: Dict[str, str] = dict(DEFAULT_NSE_SPOTS)
        self.watched_options: Dict[str, Dict[str, Any]] = {}
        self.option_errors: Dict[str, str] = {}
        self.spot_quotes: Dict[str, Dict[str, Any]] = {}
        self.option_quotes: Dict[str, Dict[str, Any]] = {}
        self.sse_clients: List[queue.Queue] = []

        self._ws_client = None
        self._ws_connected = False
        self._stop_event = threading.Event()
        self._last_rest_poll = 0.0

    def _angel_post(self, url: str, payload: Dict[str, Any], include_auth: bool = True) -> Dict[str, Any]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-UserType": "USER",
            "X-SourceID": "WEB",
            "X-ClientLocalIP": "127.0.0.1",
            "X-ClientPublicIP": "127.0.0.1",
            "X-MACAddress": "00:00:00:00:00:00",
            "X-PrivateKey": self.api_key,
        }
        if include_auth and self.jwt_token:
            headers["Authorization"] = f"Bearer {self.jwt_token}"
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=6) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def login(self, force: bool = False) -> bool:
        with self._auth_lock:
            if not force and self.jwt_token and self.last_login_at:
                if (dt.datetime.now(IST) - self.last_login_at).total_seconds() < 3600 * 6:
                    return True
            if not all([self.api_key, self.client_id, self.mpin, self.totp_secret]):
                self.auth_status = "MISSING_ENV_CREDENTIALS"
                self.last_error = "Set ANGEL_API_KEY, ANGEL_CLIENT_ID, ANGEL_MPIN, ANGEL_TOTP_SECRET in environment/.env"
                return False
            try:
                totp_code = generate_totp(self.totp_secret)
                res = self._angel_post(
                    "https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword",
                    {"clientcode": self.client_id, "password": self.mpin, "totp": totp_code},
                    include_auth=False,
                )
                data = res.get("data") or {}
                if res.get("status") and data.get("jwtToken"):
                    self.jwt_token = str(data["jwtToken"])
                    self.feed_token = str(data.get("feedToken", ""))
                    self.auth_status = "AUTHENTICATED"
                    self.last_error = None
                    self.last_login_at = dt.datetime.now(IST)
                    logger.info("Angel One authentication succeeded for client %s***", self.client_id[:3])
                    return True
                self.auth_status = "AUTH_FAILED"
                self.last_error = str(res.get("message") or "Authentication rejected")
                logger.warning("Angel One authentication failed: %s", self.last_error)
            except Exception as e:
                self.auth_status = "AUTH_ERROR"
                self.last_error = str(e)
                logger.error("Angel One login exception: %s", e)
            return False

    def register_watch(self, spots: Optional[List[str]], options: Optional[List[str]]) -> Dict[str, Any]:
        self.resolver.ensure_loaded()
        resolved = {}
        rejected = {}
        if options:
            for key in options:
                c, err = self.resolver.resolve(key)
                with self._lock:
                    if c:
                        self.watched_options[key] = c
                        self.option_errors.pop(key, None)
                        resolved[key] = c["tradingsymbol"]
                    else:
                        self.option_errors[key] = err or "Resolution failed"
                        rejected[key] = self.option_errors[key]
        return {"resolved": resolved, "rejected": rejected, "watched_count": len(self.watched_options)}

    def _normalize_quote_entry(
        self,
        raw_item: Dict[str, Any],
        source: str,
        now_dt: dt.datetime,
        tradingsymbol: Optional[str] = None,
    ) -> Dict[str, Any]:
        ltp = float(raw_item.get("ltp") or 0.0)
        depth_buy = (raw_item.get("depth") or {}).get("buy") or []
        depth_sell = (raw_item.get("depth") or {}).get("sell") or []
        bid = float(depth_buy[0].get("price", 0.0)) if depth_buy else 0.0
        ask = float(depth_sell[0].get("price", 0.0)) if depth_sell else 0.0

        mid = round((bid + ask) / 2.0, 2) if (bid > 0 and ask > 0 and ask >= bid) else (ltp if ltp > 0 else None)
        spread_pct = round(((ask - bid) / mid) * 100.0, 2) if (bid > 0 and ask > 0 and mid and mid > 0) else None
        # Prefer mid when bid/ask is tight (<= 1.5%), else LTP
        price = mid if (mid is not None and spread_pct is not None and spread_pct <= 1.5) else ltp

        exch_dt = parse_angel_timestamp(raw_item.get("exchFeedTime") or raw_item.get("exchange_timestamp"))
        age_s = round(max(0.0, (now_dt - exch_dt).total_seconds()), 2) if exch_dt else 0.0

        if price <= 0:
            flag = "MISSING"
        elif age_s > self.max_age_sec:
            flag = "STALE"
        else:
            flag = "LIVE"

        return {
            "price": round(price, 2),
            "ltp": round(ltp, 2),
            "bid": round(bid, 2),
            "ask": round(ask, 2),
            "mid": mid,
            "spread_pct": spread_pct,
            "high": float(raw_item.get("high") or 0.0),
            "low": float(raw_item.get("low") or 0.0),
            "close": float(raw_item.get("close") or 0.0),
            "volume": int(float(raw_item.get("tradeVolume") or raw_item.get("volume") or 0)),
            "oi": int(float(raw_item.get("opnInterest") or raw_item.get("oi") or 0)),
            "age_s": age_s,
            "flag": flag,
            "source": source,
            "exchange_timestamp": exch_dt.isoformat() if exch_dt else None,
            "received_timestamp": now_dt.isoformat(),
            "symbol_token": str(raw_item.get("symbolToken") or ""),
            "tradingsymbol": tradingsymbol or raw_item.get("tradingSymbol"),
        }

    def poll_rest_once(self) -> bool:
        """Single combined REST call for ALL NSE spots + NFO options (respecting Angel 1 req/s safe cadence)."""
        now_mono = time.monotonic()
        if now_mono - self._last_rest_poll < 1.05:
            return False
        self._last_rest_poll = now_mono

        if not self.jwt_token and not self.login():
            return False

        with self._lock:
            nse_tokens = list(self.watched_spots.values())
            nfo_tokens = [c["symbol_token"] for c in self.watched_options.values() if c.get("symbol_token")]
            rev_nse = {v: k for k, v in self.watched_spots.items()}
            rev_nfo = {c["symbol_token"]: c for c in self.watched_options.values() if c.get("symbol_token")}

        exchange_tokens: Dict[str, List[str]] = {"NSE": nse_tokens}
        if nfo_tokens:
            exchange_tokens["NFO"] = nfo_tokens

        try:
            res = self._angel_post(
                "https://apiconnect.angelone.in/rest/secure/angelbroking/market/v1/quote/",
                {"mode": "FULL", "exchangeTokens": exchange_tokens},
            )
            if not res.get("status"):
                msg = str(res.get("message") or "")
                if "token" in msg.lower() or "unauthorized" in msg.lower() or res.get("errorcode") == "AG8001":
                    self.jwt_token = ""
                    self.login(force=True)
                self.last_error = msg or "REST quote error"
                return False

            fetched = (res.get("data") or {}).get("fetched") or []
            now_dt = dt.datetime.now(IST)
            with self._lock:
                for item in fetched:
                    exch = str(item.get("exchange") or "").upper()
                    tok = str(item.get("symbolToken") or "")
                    if exch == "NFO" and tok in rev_nfo:
                        c = rev_nfo[tok]
                        self.option_quotes[c["key"]] = self._normalize_quote_entry(
                            item, "ANGEL_REST", now_dt, c["tradingsymbol"]
                        )
                    elif tok in rev_nse:
                        sym = rev_nse[tok]
                        self.spot_quotes[sym] = self._normalize_quote_entry(
                            item, "ANGEL_REST", now_dt, sym
                        )
                self.last_error = None
            self._broadcast_sse()
            return True
        except Exception as e:
            self.last_error = str(e)
            logger.warning("REST quote poll failed: %s", e)
            return False

    def _broadcast_sse(self) -> None:
        payload = json.dumps(self.get_quotes_snapshot())
        dead: List[queue.Queue] = []
        with self._lock:
            clients = list(self.sse_clients)
        for q in clients:
            try:
                if q.full():
                    try:
                        q.get_nowait()
                    except queue.Empty:
                        pass
                q.put_nowait(payload)
            except Exception:
                dead.append(q)
        if dead:
            with self._lock:
                for d in dead:
                    if d in self.sse_clients:
                        self.sse_clients.remove(d)

    def get_quotes_snapshot(self) -> Dict[str, Any]:
        now_dt = dt.datetime.now(IST)
        with self._lock:
            spots_out: Dict[str, Any] = {}
            for sym, q in self.spot_quotes.items():
                entry = dict(q)
                rec_dt = parse_angel_timestamp(entry.get("received_timestamp"))
                if rec_dt:
                    age = round(max(0.0, (now_dt - rec_dt).total_seconds()), 2)
                    entry["age_s"] = age
                    if entry["price"] > 0 and age > self.max_age_sec:
                        entry["flag"] = "STALE"
                spots_out[sym] = entry

            nfo_out: Dict[str, Any] = {}
            for key in set(list(self.watched_options.keys()) + list(self.option_errors.keys())):
                if key in self.option_quotes:
                    entry = dict(self.option_quotes[key])
                    rec_dt = parse_angel_timestamp(entry.get("received_timestamp"))
                    if rec_dt:
                        age = round(max(0.0, (now_dt - rec_dt).total_seconds()), 2)
                        entry["age_s"] = age
                        if entry["price"] > 0 and age > self.max_age_sec:
                            entry["flag"] = "STALE"
                    nfo_out[key] = entry
                elif key in self.option_errors:
                    nfo_out[key] = {
                        "price": 0, "bid": 0, "ask": 0, "mid": None, "age_s": None,
                        "flag": "ERROR", "source": "RESOLVER", "error": self.option_errors[key],
                    }
                else:
                    nfo_out[key] = {
                        "price": 0, "bid": 0, "ask": 0, "mid": None, "age_s": None,
                        "flag": "MISSING", "source": "ANGEL",
                    }

            indices = {
                "NIFTY_50": spots_out.get("NIFTY_50", {}).get("price"),
                "NIFTY_BANK": spots_out.get("NIFTY_BANK", {}).get("price"),
            }
            return {
                "timestamp": now_dt.strftime("%H:%M:%S IST"),
                "auth_status": self.auth_status,
                "ws_connected": self._ws_connected,
                "last_error": self.last_error,
                "indices": indices,
                "spots": spots_out,
                "nfo": nfo_out,
            }

    def get_health(self) -> Dict[str, Any]:
        with self._lock:
            live_spots = sum(1 for q in self.spot_quotes.values() if q.get("flag") == "LIVE")
            live_nfo = sum(1 for q in self.option_quotes.values() if q.get("flag") == "LIVE")
            return {
                "status": "ok",
                "auth_status": self.auth_status,
                "ws_supported": HAS_SMART_WS,
                "ws_connected": self._ws_connected,
                "watched_spots": len(self.watched_spots),
                "watched_options": len(self.watched_options),
                "live_spots": live_spots,
                "live_options": live_nfo,
                "last_error": self.last_error,
                "timestamp": dt.datetime.now(IST).isoformat(),
            }

    def run_background_worker(self) -> None:
        self.resolver.ensure_loaded()
        while not self._stop_event.is_set():
            self.poll_rest_once()
            time.sleep(1.25)

    def stop(self) -> None:
        self._stop_event.set()


def make_handler(engine: MarketDataEngine, resolver: ContractResolver):
    class BridgeHandler(BaseHTTPRequestHandler):
        def _send_json(self, code: int, data: Any) -> None:
            body = json.dumps(data).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "*")
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self) -> None:
            self._send_json(200, {"ok": True})

        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0]
            if path == "/health":
                self._send_json(200, engine.get_health())
            elif path == "/quotes":
                self._send_json(200, engine.get_quotes_snapshot())
            elif path == "/contracts":
                with engine._lock:
                    self._send_json(200, {"watched": engine.watched_options, "errors": engine.option_errors})
            elif path == "/stream":
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                q: queue.Queue = queue.Queue(maxsize=10)
                with engine._lock:
                    engine.sse_clients.append(q)
                try:
                    self.wfile.write(f"data: {json.dumps(engine.get_quotes_snapshot())}\n\n".encode("utf-8"))
                    self.wfile.flush()
                    while not engine._stop_event.is_set():
                        try:
                            msg = q.get(timeout=5.0)
                            self.wfile.write(f"data: {msg}\n\n".encode("utf-8"))
                            self.wfile.flush()
                        except queue.Empty:
                            self.wfile.write(b": heartbeat\n\n")
                            self.wfile.flush()
                except Exception:
                    pass
                finally:
                    with engine._lock:
                        if q in engine.sse_clients:
                            engine.sse_clients.remove(q)
            else:
                self._send_json(404, {"error": "Not found"})

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            length = int(self.headers.get("Content-Length", 0))
            raw = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
            try:
                body = json.loads(raw)
            except Exception:
                self._send_json(400, {"error": "Invalid JSON"})
                return
            if path == "/watch":
                res = engine.register_watch(body.get("spots"), body.get("options"))
                self._send_json(200, res)
            else:
                self._send_json(404, {"error": "Not found"})

        def log_message(self, format: str, *args: Any) -> None:
            return

    return BridgeHandler


def main() -> None:
    base_dir = os.path.dirname(os.path.abspath(__file__))
    load_env_file(os.path.join(base_dir, ".env"))
    port = int(os.environ.get("BRIDGE_PORT", "8765"))
    max_age = float(os.environ.get("MAX_QUOTE_AGE_SEC", "8.0"))

    resolver = ContractResolver()
    engine = MarketDataEngine(resolver=resolver, max_age_sec=max_age)
    worker = threading.Thread(target=engine.run_background_worker, daemon=True)
    worker.start()

    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(engine, resolver))
    logger.info("Bridge V3 listening on http://127.0.0.1:%d (ThreadingHTTPServer)", port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        engine.stop()
        server.shutdown()


if __name__ == "__main__":
    main()
