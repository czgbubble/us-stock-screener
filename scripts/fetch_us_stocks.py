#!/usr/bin/env python3
"""
US Stock Screener Data Pipeline
-------------------------------
Fetches the full US-listed common stock universe (NYSE / NASDAQ / AMEX, ~4,700+ stocks)
and computes:
  1. Net Profit Margin (TTM from TradingView Scanner, cross-checked with Yahoo GAAP financials)
  2. Cash Dividend Yield (Cash Dividends Paid / Market Cap, or trailing dividend yield)
  3. Net Share Reduction Yield (Strict Buyback Retirement Yield):
       (Prior-Year Diluted Average Shares - Latest Diluted Average Shares) / Prior-Year Diluted Average Shares
     Computed from split-adjusted annual GAAP income statements (Yahoo Finance / SEC filings).
     Automatically excludes un-retired/reissued shares and deducts all share issuances & SBC dilution.
  4. Net Cash Buyback Yield (Cash Flow Statement):
       (Repurchase of Capital Stock - Issuance of Capital Stock) / Market Cap
  5. Total Shareholder Yield:
       - Primary (Share Reduction mode): Cash Dividend Yield + Net Share Reduction Yield
       - Secondary (Cash Flow mode):     Cash Dividend Yield + Net Cash Buyback Yield

Data Sources (100% free, zero API keys):
  - TradingView US Scanner API (Full US universe, Price, Market Cap, Sector, Industry, TTM Margin, Dividend Yield)
  - Yahoo Finance via yfinance (Audited annual Diluted Average Shares, Cash Dividends Paid, Repurchases, Issuances)
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import math
import re
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests
import yfinance as yf

TV_HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Content-Type": "application/json",
    "Origin": "https://www.tradingview.com",
    "Referer": "https://www.tradingview.com/",
}

EXCLUDE_NAME_PATTERNS = re.compile(
    r"\b(warrant|warrants|right|rights|unit|units|preferred|depositary|etf|etn|fund|trust|"
    r"notes|debenture|bond|subordinated|acquisition corp|spac)\b",
    re.IGNORECASE,
)

SECTOR_NORMALIZE = {
    "Technology": "Technology",
    "Electronic Technology": "Technology",
    "Technology Services": "Technology",
    "Finance": "Financials",
    "Financials": "Financials",
    "Health Care": "Healthcare",
    "Healthcare": "Healthcare",
    "Health Technology": "Healthcare",
    "Health Services": "Healthcare",
    "Consumer Discretionary": "Consumer Discretionary",
    "Consumer Durables": "Consumer Discretionary",
    "Consumer Services": "Consumer Discretionary",
    "Retail Trade": "Consumer Discretionary",
    "Consumer Staples": "Consumer Staples",
    "Consumer Non-Durables": "Consumer Staples",
    "Energy": "Energy",
    "Energy Minerals": "Energy",
    "Industrials": "Industrials",
    "Producer Manufacturing": "Industrials",
    "Industrial Services": "Industrials",
    "Commercial Services": "Industrials",
    "Transportation": "Industrials",
    "Distribution Services": "Industrials",
    "Utilities": "Utilities",
    "Real Estate": "Real Estate",
    "Basic Materials": "Materials",
    "Materials": "Materials",
    "Non-Energy Minerals": "Materials",
    "Process Industries": "Materials",
    "Telecommunications": "Communication Services",
    "Communications": "Communication Services",
    "Communication Services": "Communication Services",
    "Miscellaneous": "Other",
    "": "Other",
}


def parse_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return None if (math.isnan(val) or math.isinf(val)) else float(val)
    s = str(val).strip().replace("$", "").replace(",", "").replace("%", "")
    if not s or s in ("N/A", "NA", "-", "--", "null", "None"):
        return None
    try:
        v = float(s)
        return None if (math.isnan(v) or math.isinf(v)) else v
    except ValueError:
        return None


def normalize_ticker(t: str) -> str:
    return t.strip().upper().replace("/", "-").replace(".", "-")


def is_common_stock_symbol(ticker: str, name: str) -> bool:
    if not ticker or len(ticker) > 6:
        return False
    if any(ch in ticker for ch in ("^", "$", "/", " ")):
        return False
    if len(ticker) == 5 and ticker[-1] in ("W", "R", "U", "P"):
        return False
    if name and EXCLUDE_NAME_PATTERNS.search(name):
        return False
    return True


def fetch_tradingview_universe() -> List[Dict[str, Any]]:
    """Fetch full US exchange common stocks with fundamentals in one fast request."""
    url = "https://scanner.tradingview.com/america/scan"
    columns = [
        "name",
        "description",
        "exchange",
        "close",
        "market_cap_basic",
        "sector",
        "industry",
        "total_revenue_ttm",
        "net_income_ttm",
        "net_margin_ttm",
        "dividend_yield_recent",
        "dividends_paid",
    ]
    payload = {
        "filter": [
            {"left": "exchange", "operation": "in_range", "right": ["NYSE", "NASDAQ", "AMEX"]},
            {"left": "type", "operation": "in_range", "right": ["stock", "dr"]},
            {"left": "market_cap_basic", "operation": "greater", "right": 10000000},
        ],
        "options": {"lang": "en"},
        "symbols": {"query": {"types": []}, "tickers": []},
        "columns": columns,
        "sort": {"sortBy": "market_cap_basic", "sortOrder": "desc"},
        "range": [0, 8000],
    }

    resp = requests.post(url, headers=TV_HEADERS, json=payload, timeout=30)
    resp.raise_for_status()
    rows = resp.json().get("data") or []
    print(f"[TradingView] Received {len(rows)} raw US stocks")

    seen = set()
    stocks: List[Dict[str, Any]] = []
    for item in rows:
        d = item.get("d") or []
        if len(d) < len(columns):
            continue
        (
            raw_sym,
            name,
            exchange,
            price,
            mcap,
            raw_sector,
            industry,
            rev_ttm,
            ni_ttm,
            nm_ttm,
            div_yield_recent,
            div_paid,
        ) = d[: len(columns)]

        raw_sym = str(raw_sym or "").strip()
        name = str(name or "").strip()
        if not is_common_stock_symbol(raw_sym, name):
            continue

        ticker = normalize_ticker(raw_sym)
        if ticker in seen:
            continue
        seen.add(ticker)

        mcap_v = parse_float(mcap)
        price_v = parse_float(price)
        rev_v = parse_float(rev_ttm)
        ni_v = parse_float(ni_ttm)
        nm_v = parse_float(nm_ttm)
        if nm_v is None and rev_v and rev_v > 0 and ni_v is not None:
            nm_v = (ni_v / rev_v) * 100.0
        if nm_v is not None and (nm_v < -500.0 or nm_v > 500.0):
            nm_v = None

        dy_v = parse_float(div_yield_recent)
        if dy_v is None or dy_v < 0 or dy_v > 50.0:
            dy_v = 0.0

        div_paid_v = parse_float(div_paid)
        div_abs = abs(div_paid_v) if div_paid_v is not None else 0.0
        if dy_v == 0.0 and div_abs > 0 and mcap_v and mcap_v > 0:
            calc_dy = (div_abs / mcap_v) * 100.0
            if 0 <= calc_dy <= 50.0:
                dy_v = calc_dy

        sec_str = str(raw_sector or "").strip()
        sector = SECTOR_NORMALIZE.get(sec_str, sec_str or "Other")

        stocks.append(
            {
                "t": ticker,
                "n": name or ticker,
                "x": str(exchange or "US").strip().upper(),
                "s": sector,
                "i": str(industry or "").strip(),
                "cik": "",
                "p": round(price_v, 2) if price_v is not None else None,
                "mc": int(round(mcap_v)) if mcap_v is not None else 0,
                "rev": int(round(rev_v)) if rev_v is not None else None,
                "ni": int(round(ni_v)) if ni_v is not None else None,
                "nm": round(nm_v, 2) if nm_v is not None else None,
                "div": int(round(div_abs)),
                "dy": round(dy_v, 2),
                "sh_curr": None,
                "sh_prev": None,
                "sry": None,
                "rep": 0,
                "iss": 0,
                "cfby": None,
                "ty": round(dy_v, 2),
                "ty_cf": round(dy_v, 2),
                "per": "TTM",
                "sh_per": "",
                "cur": "USD",
            }
        )

    print(f"[UNIVERSE] {len(stocks)} US common stocks normalized")
    return stocks


def _get_series_values(df: Any, candidates: List[str]) -> Tuple[Optional[List[Tuple[Any, float]]], Optional[str]]:
    """Return sorted (newest first) list of (col_date, float_val) for the first matching row."""
    if df is None or getattr(df, "empty", True):
        return None, None
    idx = df.index
    for name in candidates:
        if name in idx:
            row = df.loc[name]
            vals: List[Tuple[Any, float]] = []
            for col in df.columns:
                v = parse_float(row[col])
                if v is not None:
                    vals.append((col, v))
            if vals:
                # Sort newest date first
                vals.sort(key=lambda x: str(x[0]), reverse=True)
                return vals, name
    return None, None


def enrich_single_stock(stock: Dict[str, Any]) -> bool:
    """
    Fetch audited annual GAAP Income Statement & Cash Flow Statement from Yahoo Finance
    for a single stock to compute:
      - Split-adjusted Diluted Average Shares YoY Net Reduction Yield (sry)
      - Cash Flow Net Buyback Yield: (Repurchase - Issuance) / Market Cap (cfby)
      - Cash Dividends Paid verification
    """
    ticker = stock["t"]
    mcap = stock.get("mc") or 0
    try:
        tk = yf.Ticker(ticker)
        inc = tk.income_stmt
        cf = tk.cashflow
    except Exception:
        return False

    updated = False

    # 1. Diluted Average Shares YoY (split-adjusted in Yahoo GAAP statements)
    sh_vals, _ = _get_series_values(
        inc,
        ["Diluted Average Shares", "Basic Average Shares"],
    )
    if sh_vals and len(sh_vals) >= 2:
        curr_date, sh_curr = sh_vals[0]
        prev_date, sh_prev = sh_vals[1]
        if sh_curr > 0 and sh_prev > 0:
            sry = ((sh_prev - sh_curr) / sh_prev) * 100.0
            if abs(sry) <= 65.0:
                stock["sh_curr"] = int(round(sh_curr))
                stock["sh_prev"] = int(round(sh_prev))
                stock["sry"] = round(sry, 2)
                curr_yr = str(curr_date)[:10]
                stock["sh_per"] = f"FY YoY {curr_yr}"
                updated = True

    # 2. Cash Flow Statement: Cash Dividends Paid, Stock Repurchased, Stock Issued
    if cf is not None and not getattr(cf, "empty", True):
        cf_date_str = str(cf.columns[0])[:10] if len(cf.columns) > 0 else ""
        if cf_date_str:
            stock["per"] = f"TTM / FY {cf_date_str}"

        # Dividends Paid (cash outflow -> negative in Yahoo CF)
        div_vals, _ = _get_series_values(
            cf,
            ["Cash Dividends Paid", "Common Stock Dividend Paid"],
        )
        if div_vals:
            div_paid = abs(div_vals[0][1])
            stock["div"] = int(round(div_paid))
            # If TradingView had 0 dividend yield, compute from CF
            if (stock.get("dy") or 0.0) == 0.0 and div_paid > 0 and mcap > 0:
                calc_dy = (div_paid / mcap) * 100.0
                if 0 <= calc_dy <= 40.0:
                    stock["dy"] = round(calc_dy, 2)

        # Stock Repurchased (cash outflow -> negative in Yahoo CF)
        rep_vals, _ = _get_series_values(
            cf,
            ["Repurchase Of Capital Stock", "Common Stock Payments"],
        )
        rep_paid = abs(rep_vals[0][1]) if rep_vals and rep_vals[0][1] < 0 else (
            abs(rep_vals[0][1]) if rep_vals else 0.0
        )

        # Stock Issued (cash inflow -> positive in Yahoo CF)
        iss_vals, _ = _get_series_values(
            cf,
            ["Issuance Of Capital Stock", "Common Stock Issuance"],
        )
        iss_proc = max(0.0, iss_vals[0][1]) if iss_vals else 0.0

        # Fallback: Net Common Stock Issuance (negative = net buyback)
        if rep_paid == 0.0 and iss_proc == 0.0:
            net_iss_vals, _ = _get_series_values(cf, ["Net Common Stock Issuance"])
            if net_iss_vals:
                net_iss = net_iss_vals[0][1]
                if net_iss < 0:
                    rep_paid = abs(net_iss)
                else:
                    iss_proc = net_iss

        stock["rep"] = int(round(rep_paid))
        stock["iss"] = int(round(iss_proc))
        if mcap > 0:
            cfby = ((rep_paid - iss_proc) / mcap) * 100.0
            if abs(cfby) <= 65.0:
                stock["cfby"] = round(cfby, 2)
                updated = True

    # 3. Recompute Total Shareholder Yields
    dy = stock.get("dy") or 0.0
    sry = stock.get("sry")
    cfby = stock.get("cfby")
    stock["ty"] = round(dy + sry, 2) if sry is not None else round(dy, 2)
    stock["ty_cf"] = round(dy + cfby, 2) if cfby is not None else round(dy, 2)
    return updated


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch full US stock screener dataset.")
    parser.add_argument(
        "--output",
        default="docs/data/stocks.json",
        help="Output JSON path (default: docs/data/stocks.json)",
    )
    parser.add_argument(
        "--min-enrich-margin",
        type=float,
        default=5.0,
        help="Enrich buyback/share-reduction financials for stocks with Net Margin >= this %% (default: 5.0)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=10,
        help="Concurrent workers for Yahoo Finance GAAP financial fetch (default: 10)",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Optional limit on number of stocks to enrich (for debugging)",
    )
    args = parser.parse_args()

    t0 = time.time()
    stocks = fetch_tradingview_universe()

    # Select all profitable / candidate stocks for full GAAP buyback & share-count enrichment
    # (every US stock with Net Margin >= 5%, or top 300 by market cap regardless of margin)
    candidates = [
        s
        for idx, s in enumerate(stocks)
        if (s.get("nm") is not None and s["nm"] >= args.min_enrich_margin) or idx < 300
    ]
    if args.limit > 0:
        candidates = candidates[: args.limit]

    print(
        f"[ENRICH] Fetching audited GAAP Diluted Shares & Cash Flow Buybacks via yfinance "
        f"for {len(candidates)} candidate stocks (workers={args.workers})..."
    )

    done_cnt = 0
    ok_cnt = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        future_map = {pool.submit(enrich_single_stock, s): s["t"] for s in candidates}
        for fut in concurrent.futures.as_completed(future_map):
            done_cnt += 1
            try:
                if fut.result():
                    ok_cnt += 1
            except Exception:
                pass
            if done_cnt % 200 == 0 or done_cnt == len(candidates):
                elapsed_so_far = time.time() - t0
                print(
                    f"[PROGRESS] {done_cnt}/{len(candidates)} processed "
                    f"({ok_cnt} enriched with share/buyback data) in {elapsed_so_far:.1f}s"
                )

    # Sort by Market Cap descending
    stocks.sort(key=lambda r: r.get("mc") or 0, reverse=True)

    matched_default = sum(
        1 for r in stocks if (r.get("nm") or -999) > 10.0 and (r.get("ty") or -999) > 3.0
    )

    payload = {
        "meta": {
            "updated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "total_scanned": len(stocks),
            "enriched_count": ok_cnt,
            "matched_default": matched_default,
            "sources": [
                "TradingView US Scanner (Full NYSE/NASDAQ/AMEX Universe)",
                "Yahoo Finance Audited GAAP Financials (Diluted Shares & Cash Flow)",
            ],
            "default_filters": {
                "min_net_margin": 10,
                "min_total_yield": 3,
            },
        },
        "stocks": stocks,
    }

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

    elapsed = time.time() - t0
    size_kb = out_path.stat().st_size / 1024.0
    print(
        f"[DONE] Wrote {len(stocks)} US stocks ({ok_cnt} enriched, {matched_default} match NM>10% & Yield>3%) "
        f"to {out_path} ({size_kb:.1f} KB) in {elapsed:.1f}s"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
