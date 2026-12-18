#!/usr/bin/env python3
"""
US Stock Screener Data Pipeline
-------------------------------
Fetches full US-listed common stock universe (NYSE / NASDAQ / AMEX) and computes:
  1. Net Profit Margin (TTM or latest annual 10-K/20-F)
  2. Cash Dividend Yield (TTM/Annual Cash Dividends Paid / Market Cap)
  3. Net Share Reduction Yield (Strict Buyback Retirement Yield):
       (Prior-Year Diluted Shares - Current Diluted Shares) / Prior-Year Diluted Shares
     Extracted from the SAME SEC filing (10-Q YoY or 10-K YoY) so it is 100% split-adjusted,
     excludes un-retired/reissued shares, and automatically deducts all share issuances & SBC dilution.
  4. Net Cash Buyback Yield (Cash Flow Statement):
       (Stock Repurchased - Stock Issued) / Market Cap
  5. Total Shareholder Yield:
       - Primary (Share Reduction mode): Cash Dividend Yield + Net Share Reduction Yield
       - Secondary (Cash Flow mode):     Cash Dividend Yield + Net Cash Buyback Yield

Data Sources (100% free, zero API keys):
  - NASDAQ Screener API & NASDAQ Trader SymDir (Universe, Price, Market Cap, Sector, Industry)
  - SEC EDGAR company_tickers.json & companyfacts.zip (Official audited XBRL financials)
  - Yahoo Finance (yfinance batch fallback for missing prices)
"""

from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import math
import os
import re
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests

SEC_HEADERS = {
    "User-Agent": "USStockScreenerResearch czgbubble@users.noreply.github.com",
    "Accept": "application/json, */*",
    "Accept-Encoding": "gzip, deflate",
}

TV_HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Content-Type": "application/json",
    "Origin": "https://www.tradingview.com",
    "Referer": "https://www.tradingview.com/",
}

# XBRL tags in priority order
REVENUE_TAGS = [
    ("us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"),
    ("us-gaap", "Revenues"),
    ("us-gaap", "SalesRevenueNet"),
    ("us-gaap", "RevenueFromContractWithCustomerIncludingAssessedTax"),
    ("us-gaap", "RevenuesNetOfInterestExpense"),
    ("us-gaap", "InterestAndDividendIncomeOperating"),
    ("us-gaap", "RealEstateRevenueNet"),
    ("us-gaap", "HealthCareOrganizationRevenue"),
    ("us-gaap", "RegulatedAndUnregulatedOperatingRevenue"),
    ("ifrs-full", "Revenue"),
]

NET_INCOME_TAGS = [
    ("us-gaap", "NetIncomeLoss"),
    ("us-gaap", "NetIncomeLossAvailableToCommonStockholdersBasic"),
    ("us-gaap", "ProfitLoss"),
    ("ifrs-full", "ProfitLossAttributableToOwnersOfParent"),
    ("ifrs-full", "ProfitLoss"),
]

DIVIDEND_TAGS = [
    ("us-gaap", "PaymentsOfDividendsCommonStock"),
    ("us-gaap", "PaymentsOfDividends"),
    ("us-gaap", "DividendsCommonStockCash"),
    ("us-gaap", "PaymentsOfOrdinaryDividends"),
    ("ifrs-full", "DividendsPaidClassifiedAsFinancingActivities"),
    ("ifrs-full", "DividendsPaid"),
]

REPURCHASE_TAGS = [
    ("us-gaap", "PaymentsForRepurchaseOfCommonStock"),
    ("us-gaap", "PaymentsForRepurchaseOfEquity"),
    ("us-gaap", "StockRepurchasedAndRetiredDuringPeriodValue"),
    ("us-gaap", "StockRepurchasedDuringPeriodValue"),
    ("ifrs-full", "PaymentsToAcquireOrRedeemEntitysShares"),
]

ISSUANCE_TAGS = [
    ("us-gaap", "ProceedsFromIssuanceOfCommonStock"),
    ("us-gaap", "ProceedsFromIssuanceOrSaleOfEquity"),
    ("ifrs-full", "ProceedsFromIssuingShares"),
]

OPTION_PROCEEDS_TAGS = [
    ("us-gaap", "ProceedsFromStockOptionsExercised"),
    ("us-gaap", "ProceedsFromIssuanceOfSharesUnderIncentiveAndShareBasedCompensationPlansIncludingStockOptions"),
]

DILUTED_SHARES_TAGS = [
    ("us-gaap", "WeightedAverageNumberOfDilutedSharesOutstanding"),
    ("us-gaap", "WeightedAverageNumberOfShareOutstandingBasicAndDiluted"),
    ("us-gaap", "WeightedAverageNumberOfSharesOutstandingBasic"),
    ("ifrs-full", "AdjustedWeightedAverageShares"),
    ("ifrs-full", "WeightedAverageShares"),
]

OUTSTANDING_SHARES_TAGS = [
    ("dei", "EntityCommonStockSharesOutstanding"),
    ("us-gaap", "CommonStockSharesOutstanding"),
]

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


def parse_date(s: Optional[str]) -> Optional[dt.date]:
    if not s:
        return None
    try:
        return dt.date.fromisoformat(s[:10])
    except ValueError:
        return None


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
    # Exclude 5-letter NASDAQ special suffixes (W=warrant, R=right, U=unit, P=preferred)
    if len(ticker) == 5 and ticker[-1] in ("W", "R", "U", "P"):
        return False
    if name and EXCLUDE_NAME_PATTERNS.search(name):
        return False
    return True


def fetch_tradingview_universe() -> Dict[str, Dict[str, Any]]:
    """Fetch full US exchange common stocks with price, market cap, sector & industry in one request."""
    stocks: Dict[str, Dict[str, Any]] = {}
    url = "https://scanner.tradingview.com/america/scan"
    payload = {
        "filter": [
            {"left": "exchange", "operation": "in_range", "right": ["NYSE", "NASDAQ", "AMEX"]},
            {"left": "type", "operation": "in_range", "right": ["stock", "dr"]},
            {"left": "market_cap_basic", "operation": "greater", "right": 10000000},
        ],
        "options": {"lang": "en"},
        "symbols": {"query": {"types": []}, "tickers": []},
        "columns": [
            "name",
            "description",
            "exchange",
            "close",
            "market_cap_basic",
            "sector",
            "industry",
        ],
        "sort": {"sortBy": "market_cap_basic", "sortOrder": "desc"},
        "range": [0, 8000],
    }
    try:
        resp = requests.post(url, headers=TV_HEADERS, json=payload, timeout=30)
        resp.raise_for_status()
        data = resp.json()
        rows = data.get("data") or []
        print(f"[TradingView] Received {len(rows)} US stocks")
        for item in rows:
            d = item.get("d") or []
            if len(d) < 7:
                continue
            raw_sym, name, exchange, price, mcap, raw_sector, industry = d[:7]
            raw_sym = str(raw_sym or "").strip()
            name = str(name or "").strip()
            if not is_common_stock_symbol(raw_sym, name):
                continue
            ticker = normalize_ticker(raw_sym)
            sec_str = str(raw_sector or "").strip()
            sector = SECTOR_NORMALIZE.get(sec_str, sec_str or "Other")
            stocks[ticker] = {
                "ticker": ticker,
                "name": name,
                "exchange": str(exchange or "US").strip().upper(),
                "price": parse_float(price),
                "market_cap": parse_float(mcap),
                "sector": sector,
                "industry": str(industry or "").strip(),
            }
    except Exception as exc:
        print(f"[WARN] TradingView Scanner failed: {exc}")
    return stocks


def fetch_nasdaq_trader_fallback() -> Dict[str, Dict[str, Any]]:
    """Fallback universe discovery via NASDAQ Trader SymDir text files."""
    stocks: Dict[str, Dict[str, Any]] = {}
    urls = [
        ("https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt", "NASDAQ", True),
        ("https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt", "OTHER", False),
    ]
    ex_map = {"N": "NYSE", "A": "AMEX", "P": "NYSE Arca", "Z": "BATS"}
    for url, label, is_nasdaq in urls:
        try:
            resp = requests.get(url, timeout=30)
            resp.raise_for_status()
            lines = resp.text.splitlines()
            if not lines:
                continue
            header = lines[0].split("|")
            for line in lines[1:]:
                if line.startswith("File Creation Time"):
                    continue
                parts = line.split("|")
                if len(parts) < len(header):
                    continue
                row = dict(zip(header, parts))
                if row.get("Test Issue") == "Y" or row.get("ETF") == "Y":
                    continue
                if is_nasdaq:
                    raw_sym = row.get("Symbol", "").strip()
                    name = row.get("Security Name", "").strip()
                    exchange = "NASDAQ"
                else:
                    raw_sym = row.get("ACT Symbol", "").strip()
                    name = row.get("Security Name", "").strip()
                    ex_code = row.get("Exchange", "").strip()
                    if ex_code not in ("N", "A"):
                        continue
                    exchange = ex_map.get(ex_code, "NYSE")
                if not is_common_stock_symbol(raw_sym, name):
                    continue
                ticker = normalize_ticker(raw_sym)
                stocks[ticker] = {
                    "ticker": ticker,
                    "name": name.split(" - ")[0].strip(),
                    "exchange": exchange,
                    "price": None,
                    "market_cap": None,
                    "sector": "Other",
                    "industry": "",
                }
        except Exception as exc:
            print(f"[WARN] NASDAQ Trader fallback failed for {label}: {exc}")
    return stocks


def fetch_sec_cik_map() -> Dict[str, Tuple[str, str]]:
    """Return mapping: normalized_ticker -> (cik_10digit, sec_title)."""
    url = "https://www.sec.gov/files/company_tickers.json"
    resp = requests.get(url, headers=SEC_HEADERS, timeout=30)
    resp.raise_for_status()
    data = resp.json()
    mapping: Dict[str, Tuple[str, str]] = {}
    for item in data.values():
        raw_t = (item.get("ticker") or "").strip()
        if not raw_t:
            continue
        cik = str(item["cik_str"]).zfill(10)
        title = (item.get("title") or "").strip()
        mapping[normalize_ticker(raw_t)] = (cik, title)
    print(f"[SEC] Loaded {len(mapping)} ticker->CIK mappings")
    return mapping


def download_companyfacts_zip(dest_path: Path) -> None:
    url = "https://www.sec.gov/Archives/edgar/daily-index/xbrl/companyfacts.zip"
    print(f"[SEC] Downloading {url} ...")
    t0 = time.time()
    with requests.get(url, headers=SEC_HEADERS, stream=True, timeout=180) as r:
        r.raise_for_status()
        total = 0
        with open(dest_path, "wb") as f:
            for chunk in r.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    f.write(chunk)
                    total += len(chunk)
    elapsed = time.time() - t0
    print(f"[SEC] Downloaded {total / (1024 * 1024):.1f} MB in {elapsed:.1f}s")


def get_fact_entries(
    facts: Dict[str, Any],
    tag_list: List[Tuple[str, str]],
    unit_preference: Tuple[str, ...] = ("USD",),
    allow_any_currency: bool = False,
) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    """Return raw XBRL entries for the first matching tag that has recent data."""
    for ns, tag in tag_list:
        ns_obj = facts.get(ns)
        if not ns_obj or tag not in ns_obj:
            continue
        units = ns_obj[tag].get("units") or {}
        for u in unit_preference:
            if u in units and units[u]:
                return units[u], u
        if allow_any_currency and units:
            # Pick the currency unit with the most entries
            best_u = max(units.keys(), key=lambda k: len(units[k]))
            if units[best_u]:
                return units[best_u], best_u
    return [], None


def extract_ttm_or_annual(
    entries: List[Dict[str, Any]],
    min_end_date: dt.date,
    take_abs: bool = False,
) -> Tuple[Optional[float], Optional[str]]:
    """
    Compute TTM (Trailing Twelve Months) if a newer 10-Q YTD exists after the latest 10-K;
    otherwise return the latest annual (10-K / 20-F) value.
    """
    annual_items: List[Tuple[dt.date, dt.date, float, str]] = []
    ytd_items: List[Tuple[dt.date, int, dt.date, float, str]] = []

    for e in entries:
        form = (e.get("form") or "").upper()
        if not (form.startswith("10-K") or form.startswith("10-Q") or form.startswith("20-F")):
            continue
        start = parse_date(e.get("start"))
        end = parse_date(e.get("end"))
        filed = parse_date(e.get("filed"))
        val = parse_float(e.get("val"))
        if not start or not end or not filed or val is None:
            continue
        if take_abs:
            val = abs(val)
        days = (end - start).days
        accn = e.get("accn") or ""

        if 340 <= days <= 385 and (form.startswith("10-K") or form.startswith("20-F")):
            annual_items.append((end, filed, val, accn))
        elif 70 <= days <= 300 and form.startswith("10-Q"):
            ytd_items.append((end, days, filed, val, accn))

    if not annual_items:
        return None, None

    # Deduplicate by end date keeping latest filed
    annual_by_end: Dict[dt.date, Tuple[dt.date, float, str]] = {}
    for end, filed, val, accn in annual_items:
        prev = annual_by_end.get(end)
        if prev is None or filed > prev[0]:
            annual_by_end[end] = (filed, val, accn)

    latest_fy_end = max(annual_by_end.keys())
    if latest_fy_end < min_end_date:
        return None, None
    _, latest_fy_val, _ = annual_by_end[latest_fy_end]

    # Try to build TTM using a 10-Q YTD ending after latest_fy_end
    newer_ytds = [x for x in ytd_items if x[0] > latest_fy_end]
    if newer_ytds:
        # Pick the latest end date, and among entries with that end date, longest YTD duration (e.g. 9M > 3M)
        max_q_end = max(x[0] for x in newer_ytds)
        cand_curr = [x for x in newer_ytds if x[0] == max_q_end]
        # Prefer longest duration (YTD from fiscal year start) and latest filed
        cand_curr.sort(key=lambda x: (x[1], x[2]), reverse=True)
        curr_end, curr_days, _, curr_val, curr_accn = cand_curr[0]

        # Find matching prior-year YTD (same duration ±12 days, end date ~365 days earlier)
        target_prev_end = curr_end - dt.timedelta(days=365)
        prior_cands = [
            x
            for x in ytd_items
            if abs((x[0] - target_prev_end).days) <= 20 and abs(x[1] - curr_days) <= 12
        ]
        if prior_cands:
            # Prefer exact same filing (accn) first, then latest filed
            prior_cands.sort(key=lambda x: (x[4] == curr_accn, x[2]), reverse=True)
            prev_val = prior_cands[0][3]
            ttm_val = latest_fy_val + curr_val - prev_val
            return ttm_val, f"TTM {curr_end.isoformat()}"

    return latest_fy_val, f"FY {latest_fy_end.isoformat()}"


def extract_split_safe_share_reduction(
    facts: Dict[str, Any],
    min_end_date: dt.date,
) -> Tuple[Optional[float], Optional[float], Optional[float], Optional[str]]:
    """
    Compute split-safe Net Share Reduction Yield:
        (shares_prev - shares_curr) / shares_prev * 100

    By requiring BOTH shares_curr and shares_prev to come from the EXACT SAME SEC filing (accn),
    SEC GAAP restatement rules guarantee both numbers are on the exact same post-split basis.
    It also inherently excludes un-retired/reissued shares and deducts all share issuances & SBC.

    Returns: (shares_curr, shares_prev, reduction_pct, period_label)
    """
    entries, _ = get_fact_entries(facts, DILUTED_SHARES_TAGS, unit_preference=("shares",))
    if not entries:
        return None, None, None, None

    # Group by (accn, form)
    by_accn: Dict[str, List[Tuple[dt.date, int, dt.date, float, str]]] = {}
    for e in entries:
        form = (e.get("form") or "").upper()
        if not (form.startswith("10-K") or form.startswith("10-Q") or form.startswith("20-F")):
            continue
        start = parse_date(e.get("start"))
        end = parse_date(e.get("end"))
        filed = parse_date(e.get("filed"))
        val = parse_float(e.get("val"))
        accn = e.get("accn") or ""
        if not start or not end or not filed or val is None or val <= 0 or not accn:
            continue
        days = (end - start).days
        by_accn.setdefault(accn, []).append((end, days, filed, val, form))

    best_q_pair: Optional[Tuple[dt.date, dt.date, float, float, str]] = None
    best_k_pair: Optional[Tuple[dt.date, dt.date, float, float, str]] = None

    for accn, rows in by_accn.items():
        # Check 10-K / 20-F annual pairs (duration 340-385 days)
        k_rows = [r for r in rows if 340 <= r[1] <= 385 and (r[4].startswith("10-K") or r[4].startswith("20-F"))]
        if len(k_rows) >= 2:
            k_by_end = {r[0]: r for r in k_rows}
            sorted_ends = sorted(k_by_end.keys(), reverse=True)
            curr = k_by_end[sorted_ends[0]]
            if curr[0] >= min_end_date:
                for prev_end in sorted_ends[1:]:
                    gap = (curr[0] - prev_end).days
                    if 330 <= gap <= 400:
                        prev = k_by_end[prev_end]
                        cand = (curr[0], curr[2], curr[3], prev[3], f"10-K YoY {curr[0].isoformat()}")
                        if best_k_pair is None or (cand[0], cand[1]) > (best_k_pair[0], best_k_pair[1]):
                            best_k_pair = cand
                        break

        # Check 10-Q single-quarter YoY pairs (duration 70-105 days)
        q_rows = [r for r in rows if 70 <= r[1] <= 105 and r[4].startswith("10-Q")]
        if len(q_rows) >= 2:
            q_by_end = {r[0]: r for r in q_rows}
            sorted_ends = sorted(q_by_end.keys(), reverse=True)
            curr = q_by_end[sorted_ends[0]]
            if curr[0] >= min_end_date:
                for prev_end in sorted_ends[1:]:
                    gap = (curr[0] - prev_end).days
                    if 330 <= gap <= 400:
                        prev = q_by_end[prev_end]
                        cand = (curr[0], curr[2], curr[3], prev[3], f"10-Q YoY {curr[0].isoformat()}")
                        if best_q_pair is None or (cand[0], cand[1]) > (best_q_pair[0], best_q_pair[1]):
                            best_q_pair = cand
                        break

    # Prefer latest 10-Q YoY if newer than 10-K and not an extreme anomaly (> 40% jump)
    chosen = None
    if best_q_pair and (best_k_pair is None or best_q_pair[0] > best_k_pair[0]):
        q_red = (best_q_pair[3] - best_q_pair[2]) / best_q_pair[3] * 100.0
        if abs(q_red) <= 45.0 or best_k_pair is None:
            chosen = best_q_pair
        else:
            chosen = best_k_pair
    elif best_k_pair:
        chosen = best_k_pair
    elif best_q_pair:
        chosen = best_q_pair

    if not chosen:
        return None, None, None, None

    _, _, sh_curr, sh_prev, label = chosen
    red_pct = (sh_prev - sh_curr) / sh_prev * 100.0
    # Guard against extreme corporate actions / data errors
    if abs(red_pct) > 65.0:
        return None, None, None, None

    return sh_curr, sh_prev, round(red_pct, 2), label


def extract_latest_outstanding_shares(facts: Dict[str, Any]) -> Optional[float]:
    entries, _ = get_fact_entries(facts, OUTSTANDING_SHARES_TAGS, unit_preference=("shares",))
    if not entries:
        return None
    best = None
    for e in entries:
        end = parse_date(e.get("end"))
        filed = parse_date(e.get("filed"))
        val = parse_float(e.get("val"))
        if not end or not filed or val is None or val <= 0:
            continue
        key = (end, filed)
        if best is None or key > best[0]:
            best = (key, val)
    return best[1] if best else None


def fill_missing_prices_yfinance(stocks: Dict[str, Dict[str, Any]]) -> None:
    """Batch-fetch latest close prices via yfinance for any tickers missing price."""
    missing = [t for t, info in stocks.items() if not info.get("price")]
    if not missing:
        return
    print(f"[yfinance] Fetching missing prices for {len(missing)} tickers...")
    try:
        import yfinance as yf
    except ImportError:
        print("[WARN] yfinance not installed; skipping price fallback")
        return

    chunk_size = 200
    for i in range(0, len(missing), chunk_size):
        chunk = missing[i : i + chunk_size]
        try:
            df = yf.download(
                tickers=chunk,
                period="5d",
                interval="1d",
                group_by="ticker",
                progress=False,
                threads=True,
                auto_adjust=False,
            )
            if df is None or df.empty:
                continue
            if len(chunk) == 1:
                t = chunk[0]
                if "Close" in df:
                    s = df["Close"].dropna()
                    if not s.empty:
                        stocks[t]["price"] = float(s.iloc[-1])
            else:
                for t in chunk:
                    if t in df.columns.get_level_values(0):
                        sub = df[t]
                        if "Close" in sub:
                            s = sub["Close"].dropna()
                            if not s.empty:
                                stocks[t]["price"] = float(s.iloc[-1])
        except Exception as exc:
            print(f"[WARN] yfinance batch {i} failed: {exc}")


def process_company_facts(
    raw_json: Dict[str, Any],
    base_info: Dict[str, Any],
    cik: str,
    min_end_date: dt.date,
) -> Optional[Dict[str, Any]]:
    facts = raw_json.get("facts") or {}
    if not facts:
        return None

    # 1. Revenue & Net Income (currency-consistent ratio)
    rev_entries, rev_unit = get_fact_entries(
        facts, REVENUE_TAGS, unit_preference=("USD",), allow_any_currency=True
    )
    ni_entries, ni_unit = get_fact_entries(
        facts, NET_INCOME_TAGS, unit_preference=(rev_unit or "USD",), allow_any_currency=True
    )
    if not rev_entries or not ni_entries or rev_unit != ni_unit:
        return None

    rev_val, rev_per = extract_ttm_or_annual(rev_entries, min_end_date)
    ni_val, ni_per = extract_ttm_or_annual(ni_entries, min_end_date)

    if rev_val is None or ni_val is None or rev_val <= 1_000_000:
        return None

    net_margin = (ni_val / rev_val) * 100.0
    # Filter out extreme accounting anomalies (e.g. > 500% margin from one-time non-operating gains)
    if net_margin < -500.0 or net_margin > 500.0:
        return None

    # 2. Price & Market Cap
    price = base_info.get("price")
    mcap = base_info.get("market_cap")
    out_shares = extract_latest_outstanding_shares(facts)
    if (not mcap or mcap <= 0) and price and out_shares:
        mcap = price * out_shares
    if not mcap or mcap < 10_000_000:  # Minimum $10M market cap to exclude shells
        return None

    # 3. Cash Dividends Paid (must be USD to divide by USD Market Cap)
    div_entries, div_unit = get_fact_entries(facts, DIVIDEND_TAGS, unit_preference=("USD",))
    div_val = 0.0
    if div_entries and div_unit == "USD":
        dv, _ = extract_ttm_or_annual(div_entries, min_end_date, take_abs=True)
        if dv is not None and dv >= 0:
            div_val = dv
    div_yield = (div_val / mcap) * 100.0
    # Cap/guard absurd dividend data errors
    if div_yield > 50.0:
        div_yield = 0.0
        div_val = 0.0

    # 4. Strict Net Share Reduction Yield (split-safe, deducts all issuances & SBC!)
    sh_curr, sh_prev, sry, sh_per = extract_split_safe_share_reduction(facts, min_end_date)

    # 5. Cash Flow Net Buyback Yield (USD only)
    rep_entries, rep_unit = get_fact_entries(facts, REPURCHASE_TAGS, unit_preference=("USD",))
    rep_val = 0.0
    if rep_entries and rep_unit == "USD":
        rv, _ = extract_ttm_or_annual(rep_entries, min_end_date, take_abs=True)
        if rv is not None and rv >= 0:
            rep_val = rv

    iss_entries, iss_unit = get_fact_entries(facts, ISSUANCE_TAGS, unit_preference=("USD",))
    iss_val = 0.0
    if iss_entries and iss_unit == "USD":
        iv, _ = extract_ttm_or_annual(iss_entries, min_end_date, take_abs=True)
        if iv is not None and iv >= 0:
            iss_val += iv

    opt_entries, opt_unit = get_fact_entries(facts, OPTION_PROCEEDS_TAGS, unit_preference=("USD",))
    if opt_entries and opt_unit == "USD":
        ov, _ = extract_ttm_or_annual(opt_entries, min_end_date, take_abs=True)
        if ov is not None and ov >= 0:
            iss_val += ov

    cf_net_buyback = rep_val - iss_val
    cfby = (cf_net_buyback / mcap) * 100.0
    if abs(cfby) > 65.0:
        cfby = None
    else:
        cfby = round(cfby, 2)

    # 6. Total Shareholder Yields
    total_yield = round(div_yield + sry, 2) if sry is not None else round(div_yield, 2)
    total_yield_cf = round(div_yield + cfby, 2) if cfby is not None else round(div_yield, 2)

    return {
        "t": base_info["ticker"],
        "n": base_info["name"] or raw_json.get("entityName") or base_info["ticker"],
        "x": base_info["exchange"],
        "s": base_info["sector"],
        "i": base_info["industry"],
        "cik": cik,
        "p": round(price, 2) if price is not None else None,
        "mc": int(round(mcap)),
        "rev": int(round(rev_val)),
        "ni": int(round(ni_val)),
        "nm": round(net_margin, 2),
        "div": int(round(div_val)),
        "dy": round(div_yield, 2),
        "sh_curr": int(round(sh_curr)) if sh_curr is not None else None,
        "sh_prev": int(round(sh_prev)) if sh_prev is not None else None,
        "sry": sry,
        "rep": int(round(rep_val)),
        "iss": int(round(iss_val)),
        "cfby": cfby,
        "ty": total_yield,
        "ty_cf": total_yield_cf,
        "per": rev_per or ni_per or "",
        "sh_per": sh_per or "",
        "cur": rev_unit or "USD",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch full US stock screener dataset.")
    parser.add_argument(
        "--output",
        default="docs/data/stocks.json",
        help="Output JSON path (default: docs/data/stocks.json)",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Optional limit on number of stocks to process (for debugging)",
    )
    args = parser.parse_args()

    t_start = time.time()
    min_end_date = dt.date.today() - dt.timedelta(days=560)

    # 1. Universe discovery
    universe = fetch_tradingview_universe()
    if len(universe) < 500:
        print("[INFO] TradingView Scanner returned too few stocks; using NASDAQ Trader fallback...")
        fallback = fetch_nasdaq_trader_fallback()
        for t, info in fallback.items():
            universe.setdefault(t, info)
    print(f"[UNIVERSE] {len(universe)} US common stocks discovered")

    # Fill missing prices if any
    fill_missing_prices_yfinance(universe)

    # 2. Map tickers to SEC CIKs
    cik_map = fetch_sec_cik_map()
    cik_to_tickers: Dict[str, List[str]] = {}
    for ticker, info in universe.items():
        match = cik_map.get(ticker)
        if not match:
            continue
        cik, sec_title = match
        if not info.get("name"):
            info["name"] = sec_title
        cik_to_tickers.setdefault(cik, []).append(ticker)

    print(f"[MATCH] {len(cik_to_tickers)} unique SEC CIKs matched to listed US common stocks")

    # 3. Download & stream-parse SEC companyfacts.zip
    results: List[Dict[str, Any]] = []
    with tempfile.TemporaryDirectory() as tmpdir:
        zip_path = Path(tmpdir) / "companyfacts.zip"
        download_companyfacts_zip(zip_path)

        print("[PARSE] Extracting financials from companyfacts.zip ...")
        processed = 0
        with zipfile.ZipFile(zip_path, "r") as zf:
            available_names = set(zf.namelist())
            for cik, tickers in cik_to_tickers.items():
                member = f"CIK{cik}.json"
                if member not in available_names:
                    continue
                try:
                    with zf.open(member) as f:
                        raw_json = json.loads(f.read().decode("utf-8"))
                except Exception:
                    continue

                for ticker in tickers:
                    rec = process_company_facts(raw_json, universe[ticker], cik, min_end_date)
                    if rec is not None:
                        results.append(rec)
                        processed += 1
                        if args.limit and processed >= args.limit:
                            break
                if args.limit and processed >= args.limit:
                    break

    # Sort by Market Cap descending by default
    results.sort(key=lambda r: r.get("mc") or 0, reverse=True)

    matched_default = sum(
        1 for r in results if (r.get("nm") or -999) > 10.0 and (r.get("ty") or -999) > 3.0
    )

    payload = {
        "meta": {
            "updated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "total_scanned": len(results),
            "matched_default": matched_default,
            "sources": [
                "SEC EDGAR XBRL (companyfacts.zip)",
                "TradingView US Scanner",
                "Yahoo Finance",
            ],
            "default_filters": {
                "min_net_margin": 10,
                "min_total_yield": 3,
            },
        },
        "stocks": results,
    }

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

    elapsed = time.time() - t_start
    size_kb = out_path.stat().st_size / 1024.0
    print(
        f"[DONE] Wrote {len(results)} US stocks ({matched_default} match NM>10% & Yield>3%) "
        f"to {out_path} ({size_kb:.1f} KB) in {elapsed:.1f}s"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
