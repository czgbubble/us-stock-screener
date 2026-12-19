#!/usr/bin/env python3
"""
China A-Share Stock Screener Data Pipeline (Multi-Year Historical Support)
--------------------------------------------------------------------------
Fetches the full China A-Share (SSE & SZSE) common stock universe (~4,500+ stocks)
and computes both current (TTM / latest FY) AND multi-year annual history (up to 5 years) for:
  1. Net Profit Margin: Net Income / Total Revenue
  2. Cash Dividend Yield: Annual CNY Cash Dividends / Year-end CNY Price (or trailing yield)
  3. Net Share Reduction Yield (Strict Buyback Retirement Yield):
       (Prior-Year Diluted Shares - Current Diluted Shares) / Prior-Year Diluted Shares
     Split-adjusted; automatically excludes un-retired shares and deducts all share issuances/dilution.
  4. Total Shareholder Yield: Cash Dividend Yield + Net Share Reduction Yield

Data Sources (100% free, zero API keys):
  - TradingView China Scanner API (Full SSE/SZSE universe, Chinese names, Price, Market Cap, Sector, TTM Margin)
  - Yahoo Finance via yfinance ({code}.SS / {code}.SZ multi-year audited income statements, 7-year prices/dividends & shares)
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

SECTOR_NORMALIZE = {
    # English keys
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
    # Chinese keys (when lang=zh)
    "电子科技": "Technology",
    "科技服务": "Technology",
    "金融": "Financials",
    "医疗科技": "Healthcare",
    "医疗服务": "Healthcare",
    "耐用消费品": "Consumer Discretionary",
    "消费者服务": "Consumer Discretionary",
    "零售贸易": "Consumer Discretionary",
    "非耐用消费品": "Consumer Staples",
    "能源矿产": "Energy",
    "生产制造": "Industrials",
    "工业服务": "Industrials",
    "商业服务": "Industrials",
    "交通运输": "Industrials",
    "分销服务": "Industrials",
    "公用事业": "Utilities",
    "非能源矿产": "Materials",
    "加工工业": "Materials",
    "通讯": "Communication Services",
    "其他": "Other",
    "": "Other",
}


def parse_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return None if (math.isnan(val) or math.isinf(val)) else float(val)
    s = str(val).strip().replace("¥", "").replace("$", "").replace(",", "").replace("%", "")
    if not s or s in ("N/A", "NA", "-", "--", "null", "None"):
        return None
    try:
        v = float(s)
        return None if (math.isnan(v) or math.isinf(v)) else v
    except ValueError:
        return None


def parse_date_obj(val: Any) -> Optional[dt.date]:
    if val is None:
        return None
    if isinstance(val, dt.datetime):
        return val.date()
    if isinstance(val, dt.date):
        return val
    s = str(val)[:10]
    try:
        return dt.date.fromisoformat(s)
    except ValueError:
        return None


def format_cn_ticker(raw_code: str, exchange: str) -> Optional[str]:
    """Convert 6-digit A-share code + exchange to Yahoo Finance ticker (.SS or .SZ)."""
    code = re.sub(r"\D", "", str(raw_code or "").strip())
    if len(code) != 6:
        return None
    ex = str(exchange or "").strip().upper()
    # Exclude B-shares (900xxx on SSE, 200xxx on SZSE)
    if code.startswith("900") or code.startswith("200"):
        return None
    if ex == "SSE" or code.startswith("6"):
        return f"{code}.SS"
    if ex == "SZSE" or code.startswith(("0", "3")):
        return f"{code}.SZ"
    return None


def fetch_tradingview_cn_universe() -> List[Dict[str, Any]]:
    """Fetch full China A-Share (SSE & SZSE) stocks with Chinese names & TTM fundamentals."""
    url = "https://scanner.tradingview.com/china/scan"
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
            {"left": "exchange", "operation": "in_range", "right": ["SSE", "SZSE"]},
            {"left": "type", "operation": "in_range", "right": ["stock"]},
            {"left": "market_cap_basic", "operation": "greater", "right": 1000000000},
        ],
        "options": {"lang": "zh"},
        "symbols": {"query": {"types": []}, "tickers": []},
        "columns": columns,
        "sort": {"sortBy": "market_cap_basic", "sortOrder": "desc"},
        "range": [0, 6000],
    }

    resp = requests.post(url, headers=TV_HEADERS, json=payload, timeout=30)
    resp.raise_for_status()
    rows = resp.json().get("data") or []
    print(f"[TradingView CN] Received {len(rows)} raw A-share stocks")

    seen = set()
    stocks: List[Dict[str, Any]] = []
    for item in rows:
        d = item.get("d") or []
        if len(d) < len(columns):
            continue
        (
            raw_code,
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

        ex_upper = str(exchange or "").strip().upper()
        ticker = format_cn_ticker(str(raw_code or ""), ex_upper)
        if not ticker or ticker in seen:
            continue
        seen.add(ticker)

        name = str(name or "").strip()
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
                "x": ex_upper or ("SSE" if ticker.endswith(".SS") else "SZSE"),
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
                "ty": round(dy_v, 2),
                "per": "TTM",
                "sh_per": "",
                "cur": "CNY",
                "hist": [],
            }
        )

    print(f"[UNIVERSE CN] {len(stocks)} A-share common stocks normalized")
    return stocks


def _get_row_by_date(df: Any, candidates: List[str]) -> Dict[dt.date, float]:
    out: Dict[dt.date, float] = {}
    if df is None or getattr(df, "empty", True):
        return out
    idx = df.index
    for name in candidates:
        if name in idx:
            row = df.loc[name]
            for col in df.columns:
                d = parse_date_obj(col)
                v = parse_float(row[col])
                if d is not None and v is not None:
                    out[d] = v
            if out:
                return out
    return out


def _nearest_value(series_pts: List[Tuple[dt.date, float]], target: dt.date, max_days: int = 60) -> Optional[float]:
    best_val = None
    best_diff = max_days + 1
    for d, v in series_pts:
        diff = abs((d - target).days)
        if diff < best_diff:
            best_diff = diff
            best_val = v
    return best_val


def enrich_single_stock(stock: Dict[str, Any]) -> bool:
    ticker = stock["t"]
    try:
        tk = yf.Ticker(ticker)
        inc = tk.income_stmt
        hist_px = tk.history(period="7y", interval="1mo", auto_adjust=False, actions=True)
    except Exception:
        return False

    if inc is None or getattr(inc, "empty", True):
        return False

    rev_map = _get_row_by_date(inc, ["Total Revenue", "Operating Revenue"])
    ni_map = _get_row_by_date(inc, ["Net Income", "Net Income Common Stockholders"])
    sh_map = _get_row_by_date(inc, ["Diluted Average Shares", "Basic Average Shares"])

    px_pts: List[Tuple[dt.date, float]] = []
    div_pts: List[Tuple[dt.date, float]] = []
    if hist_px is not None and not getattr(hist_px, "empty", True):
        for ts, row in hist_px.iterrows():
            d = parse_date_obj(ts)
            if d is None:
                continue
            c = parse_float(row.get("Close"))
            if c is not None and c > 0:
                px_pts.append((d, c))
            dv = parse_float(row.get("Dividends"))
            if dv is not None and dv > 0:
                div_pts.append((d, dv))

    ext_sh_pts: List[Tuple[dt.date, float]] = []
    try:
        sh_full = tk.get_shares_full(start=(dt.date.today() - dt.timedelta(days=365 * 7)).isoformat())
        if sh_full is not None and len(sh_full) > 0:
            for ts, val in sh_full.items():
                d = parse_date_obj(ts)
                v = parse_float(val)
                if d is not None and v is not None and v > 0:
                    ext_sh_pts.append((d, v))
    except Exception:
        pass

    all_dates = sorted(set(rev_map.keys()) | set(ni_map.keys()) | set(sh_map.keys()), reverse=True)
    if not all_dates:
        return False

    sh_dates = sorted(sh_map.keys(), reverse=True)
    if len(sh_dates) >= 2:
        d_curr, d_prev = sh_dates[0], sh_dates[1]
        sh_curr, sh_prev = sh_map[d_curr], sh_map[d_prev]
        if sh_curr > 0 and sh_prev > 0:
            sry_latest = ((sh_prev - sh_curr) / sh_prev) * 100.0
            if abs(sry_latest) <= 65.0:
                stock["sh_curr"] = int(round(sh_curr))
                stock["sh_prev"] = int(round(sh_prev))
                stock["sry"] = round(sry_latest, 2)
                stock["sh_per"] = f"FY YoY {d_curr.isoformat()}"
                stock["per"] = f"TTM / FY {d_curr.isoformat()}"

    dy_now = stock.get("dy") or 0.0
    sry_now = stock.get("sry")
    stock["ty"] = round(dy_now + sry_now, 2) if sry_now is not None else round(dy_now, 2)

    annual_hist: List[Dict[str, Any]] = []
    for idx, fy_date in enumerate(all_dates[:5]):
        rev_y = rev_map.get(fy_date)
        ni_y = ni_map.get(fy_date)
        nm_y = None
        if rev_y and rev_y > 0 and ni_y is not None:
            nm_calc = (ni_y / rev_y) * 100.0
            if -500.0 <= nm_calc <= 500.0:
                nm_y = round(nm_calc, 2)

        dy_y = 0.0
        px_y = _nearest_value(px_pts, fy_date, max_days=45)
        if px_y and px_y > 0:
            win_start = fy_date - dt.timedelta(days=366)
            div_sum = sum(v for d, v in div_pts if win_start < d <= fy_date)
            dy_calc = (div_sum / px_y) * 100.0
            if 0.0 <= dy_calc <= 50.0:
                dy_y = round(dy_calc, 2)
        elif idx == 0:
            dy_y = round(dy_now, 2)

        sry_y = None
        if fy_date in sh_map:
            sh_c = sh_map[fy_date]
            prev_fy = None
            for cand_d in sh_dates:
                gap = (fy_date - cand_d).days
                if 300 <= gap <= 430:
                    prev_fy = cand_d
                    break
            if prev_fy is not None and sh_map[prev_fy] > 0 and sh_c > 0:
                sry_calc = ((sh_map[prev_fy] - sh_c) / sh_map[prev_fy]) * 100.0
                if abs(sry_calc) <= 65.0:
                    sry_y = round(sry_calc, 2)
            elif ext_sh_pts:
                e_curr = _nearest_value(ext_sh_pts, fy_date, max_days=75)
                e_prev = _nearest_value(ext_sh_pts, fy_date - dt.timedelta(days=365), max_days=75)
                if e_curr and e_prev and e_curr > 0 and e_prev > 0:
                    sry_calc = ((e_prev - e_curr) / e_prev) * 100.0
                    if abs(sry_calc) <= 65.0:
                        sry_y = round(sry_calc, 2)

        if nm_y is None:
            continue

        ty_y = round(dy_y + sry_y, 2) if sry_y is not None else round(dy_y, 2)
        annual_hist.append(
            {
                "y": str(fy_date.year),
                "nm": nm_y,
                "dy": dy_y,
                "sry": sry_y,
                "ty": ty_y,
            }
        )

    stock["hist"] = annual_hist
    return len(annual_hist) > 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch full China A-Share (SSE/SZSE) screener dataset.")
    parser.add_argument(
        "--output",
        default="docs/data/stocks_cn.json",
        help="Output JSON path (default: docs/data/stocks_cn.json)",
    )
    parser.add_argument(
        "--min-enrich-margin",
        type=float,
        default=5.0,
        help="Enrich multi-year financials for stocks with TTM Net Margin >= this %% (default: 5.0)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=6,
        help="Concurrent workers for Yahoo Finance multi-year fetch (default: 6)",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Optional limit on number of stocks to enrich (for debugging)",
    )
    args = parser.parse_args()

    from cache_utils import carry_forward_missing_history, load_previous_by_ticker

    t0 = time.time()
    out_path = Path(args.output)
    prev_map = load_previous_by_ticker(out_path)
    stocks = fetch_tradingview_cn_universe()

    candidates = [
        s
        for idx, s in enumerate(stocks)
        if (s.get("nm") is not None and s["nm"] >= args.min_enrich_margin) or idx < 300
    ]
    if args.limit > 0:
        candidates = candidates[: args.limit]

    print(
        f"[ENRICH CN] Fetching multi-year Net Margin, Dividends & Diluted Shares via yfinance "
        f"for {len(candidates)} candidate A-share stocks (workers={args.workers})..."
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
                    f"[PROGRESS CN] {done_cnt}/{len(candidates)} processed "
                    f"({ok_cnt} enriched with multi-year history) in {elapsed_so_far:.1f}s"
                )

    carried = carry_forward_missing_history(stocks, prev_map)
    if carried:
        print(f"[CACHE CN] Carried forward multi-year history for {carried} tickers")
        ok_cnt += carried

    stocks.sort(key=lambda r: r.get("mc") or 0, reverse=True)

    def passes_years(r: Dict[str, Any], years: int, min_nm: float = 10.0, min_ty: float = 3.0) -> bool:
        if years <= 1:
            return (r.get("nm") or -999) > min_nm and (r.get("ty") or -999) > min_ty
        hist = r.get("hist") or []
        if len(hist) < years:
            return False
        return all((h.get("nm") or -999) > min_nm and (h.get("ty") or -999) > min_ty for h in hist[:years])

    matched_1y = sum(1 for r in stocks if passes_years(r, 1))
    matched_3y = sum(1 for r in stocks if passes_years(r, 3))
    matched_5y = sum(1 for r in stocks if passes_years(r, 5))

    payload = {
        "meta": {
            "market": "CN",
            "currency": "CNY",
            "updated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "total_scanned": len(stocks),
            "enriched_count": ok_cnt,
            "matched_1y": matched_1y,
            "matched_3y": matched_3y,
            "matched_5y": matched_5y,
            "sources": [
                "TradingView China Scanner (Full SSE/SZSE A-Share Universe)",
                "Yahoo Finance Multi-Year Audited Financials & Dividend History",
            ],
            "default_filters": {
                "min_net_margin": 10,
                "min_total_yield": 3,
                "consecutive_years": 3,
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
        f"[DONE CN] Wrote {len(stocks)} A-share stocks ({ok_cnt} enriched | "
        f"1Y={matched_1y}, 3Y={matched_3y}, 5Y={matched_5y}) "
        f"to {out_path} ({size_kb:.1f} KB) in {elapsed:.1f}s"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
