#!/usr/bin/env python3
"""Automated test suite for Angel One Bridge V3."""
import datetime as dt
import json
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer

import bridge_v3


SAMPLE_SCRIP_MASTER = [
    {
        "token": "59001",
        "symbol": "AXISBANK23NOV261370CE",
        "name": "AXISBANK",
        "expiry": "23NOV2026",
        "strike": "137000.000000",
        "lotsize": "625",
        "instrumenttype": "OPTSTK",
        "exch_seg": "NFO",
    },
    {
        "token": "59002",
        "symbol": "AXISBANK29DEC261370CE",
        "name": "AXISBANK",
        "expiry": "29DEC2026",
        "strike": "137000.000000",
        "lotsize": "625",
        "instrumenttype": "OPTSTK",
        "exch_seg": "NFO",
    },
    {
        "token": "99999",
        "symbol": "AXISBANK24NOV261370CE",
        "name": "AXISBANK",
        "expiry": "24NOV2026",  # NSE Guru Nanak Jayanti holiday — must be rejected!
        "strike": "137000.000000",
        "lotsize": "625",
        "instrumenttype": "OPTSTK",
        "exch_seg": "NFO",
    },
]


class TestBridgeV3(unittest.TestCase):
    def setUp(self):
        self.resolver = bridge_v3.ContractResolver()
        self.resolver.load_rows(SAMPLE_SCRIP_MASTER, loaded_date=dt.date(2026, 11, 17))
        self.engine = bridge_v3.MarketDataEngine(resolver=self.resolver, max_age_sec=8.0)

    def test_exact_contract_resolution_and_holiday_rejection(self):
        c, err = self.resolver.resolve("AXISBANK|23NOV26|1370|CE")
        self.assertIsNone(err)
        self.assertEqual(c["symbol_token"], "59001")
        self.assertEqual(c["tradingsymbol"], "AXISBANK23NOV261370CE")

        # Holiday expiry (24NOV26) must be rejected — never fuzzy fallback!
        c_hol, err_hol = self.resolver.resolve("AXISBANK|24NOV26|1370|CE")
        self.assertIsNone(c_hol)
        self.assertIsNotNone(err_hol)

        # Missing strike must be rejected — never items[0] fallback!
        c_miss, err_miss = self.resolver.resolve("AXISBANK|23NOV26|1999|CE")
        self.assertIsNone(c_miss)
        self.assertIsNotNone(err_miss)

    def test_timestamp_parsing_preserves_seconds(self):
        parsed = bridge_v3.parse_angel_timestamp("17-Nov-2026 15:29:58")
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed.hour, 15)
        self.assertEqual(parsed.minute, 29)
        self.assertEqual(parsed.second, 58)

    def test_quote_normalization_live_vs_stale_vs_missing(self):
        now = dt.datetime.now(bridge_v3.IST)
        fresh = self.engine._normalize_quote_entry(
            {
                "ltp": 21.5,
                "symbolToken": "59001",
                "exchFeedTime": now.strftime("%d-%b-%Y %H:%M:%S"),
                "depth": {"buy": [{"price": 21.4}], "sell": [{"price": 21.6}]},
            },
            "ANGEL_REST",
            now,
            "AXISBANK23NOV261370CE",
        )
        self.assertEqual(fresh["flag"], "LIVE")
        self.assertEqual(fresh["mid"], 21.5)

        old_dt = now - dt.timedelta(seconds=25)
        stale = self.engine._normalize_quote_entry(
            {
                "ltp": 21.5,
                "symbolToken": "59001",
                "exchFeedTime": old_dt.strftime("%d-%b-%Y %H:%M:%S"),
            },
            "ANGEL_REST",
            now,
            "AXISBANK23NOV261370CE",
        )
        self.assertEqual(stale["flag"], "STALE")

        missing = self.engine._normalize_quote_entry(
            {"ltp": 0, "symbolToken": "59001"},
            "ANGEL_REST",
            now,
            "AXISBANK23NOV261370CE",
        )
        self.assertEqual(missing["flag"], "MISSING")

    def test_threaded_http_endpoints(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), bridge_v3.make_handler(self.engine, self.resolver))
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            # POST /watch
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/watch",
                data=json.dumps({"options": ["AXISBANK|23NOV26|1370|CE", "FAKE|23NOV26|100|CE"]}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=3) as resp:
                watch_res = json.loads(resp.read().decode("utf-8"))
            self.assertIn("AXISBANK|23NOV26|1370|CE", watch_res["resolved"])
            self.assertIn("FAKE|23NOV26|100|CE", watch_res["rejected"])

            # GET /health
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=3) as resp:
                health = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(health["status"], "ok")
            self.assertEqual(health["watched_options"], 1)

            # GET /quotes
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/quotes", timeout=3) as resp:
                quotes = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(quotes["nfo"]["FAKE|23NOV26|100|CE"]["flag"], "ERROR")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
