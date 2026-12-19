"""
SEC EDGAR multi-class (Class A + Class B / UP-C / LP) Share Issued resolver.

Yahoo Finance balance_sheet["Share Issued"] often reports ONLY listed Class A shares
for US UP-C / dual-class / LP issuers (e.g. HESM, GCMG, KNTK, LB, OPFI, TPG), while
sponsor-held Class B/C/V units sit under Noncontrolling Interests. When sponsors convert
Class B -> Class A (secondary offerings), Class A jumps +25%..+55% even though total
economic shares (A + B) did not dilute (and often shrank via Class B buybacks).

This helper queries SEC EDGAR 10-K Balance Sheet (Parenthetical) XBRL HTML tables ONLY
for US stocks whose TradingView economic share count (mc / p) exceeds Yahoo Share Issued
by >12%, sums all non-preferred common/LP share classes, and validates that the combined
total matches (mc / p) within 0.82x..1.22x before overriding `sh_map`.
"""

from __future__ import annotations

import datetime as dt
import json
import re
import threading
import time
import urllib.request
from html.parser import HTMLParser
from typing import Any, Dict, List, Optional, Tuple
from xml.etree import ElementTree as ET

SEC_UA = "EquityResearchScreener/1.0 contact@equity-screener.org"
SEC_HEADERS = {"User-Agent": SEC_UA, "Accept-Encoding": "gzip, deflate"}

_sec_lock = threading.Lock()
_last_sec_ts = 0.0
_ticker_cik_cache: Optional[Dict[str, str]] = None


def _sec_get(url: str, timeout: int = 15) -> bytes:
    """Rate-limited GET to SEC EDGAR (~6 req/sec max per runner)."""
    global _last_sec_ts
    with _sec_lock:
        now = time.monotonic()
        wait = 0.16 - (now - _last_sec_ts)
        if wait > 0:
            time.sleep(wait)
        _last_sec_ts = time.monotonic()

    req = urllib.request.Request(url, headers={"User-Agent": SEC_UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def get_sec_ticker_cik_map() -> Dict[str, str]:
    global _ticker_cik_cache
    if _ticker_cik_cache is not None:
        return _ticker_cik_cache
    try:
        raw = _sec_get("https://www.sec.gov/files/company_tickers.json", timeout=20)
        data = json.loads(raw.decode("utf-8"))
        _ticker_cik_cache = {
            str(v.get("ticker", "")).strip().upper(): str(v.get("cik_str", "")).zfill(10)
            for v in data.values()
            if v.get("ticker") and v.get("cik_str") is not None
        }
    except Exception as exc:
        print(f"[SEC] Warning: failed to load company_tickers.json: {exc}")
        _ticker_cik_cache = {}
    return _ticker_cik_cache


def _parse_sec_date(text: str) -> Optional[dt.date]:
    s = re.sub(r"\s+", " ", text or "").strip()
    s = s.replace(".", "")
    for fmt in ("%b %d, %Y", "%B %d, %Y", "%Y-%m-%d", "%m/%d/%Y"):
        try:
            return dt.datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    return None


def _parse_share_num(text: str) -> Optional[float]:
    s = re.sub(r"[\s,$]", "", text or "")
    if not s or s in ("-", "—", "–", "N/A", "Unlimited"):
        return None
    if s.startswith("(") and s.endswith(")"):
        return None
    try:
        v = float(s)
        return v if v >= 0 else None
    except ValueError:
        return None


class _SecTableParser(HTMLParser):
    """Minimal parser for SEC FilingSummary R*.htm report tables."""

    def __init__(self) -> None:
        super().__init__()
        self.in_report_table = False
        self.table_depth = 0
        self.in_row = False
        self.in_cell = False
        self.cell_tag = ""
        self.cell_buf: List[str] = []
        self.cur_row_cells: List[Tuple[str, str]] = []
        self.cur_row_tag: str = ""
        self.rows: List[Tuple[str, List[Tuple[str, str]]]] = []

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        attr_d = dict(attrs)
        cls = attr_d.get("class") or ""
        if tag == "table":
            if not self.in_report_table and "report" in cls.split():
                self.in_report_table = True
                self.table_depth = 1
                return
            if self.in_report_table:
                self.table_depth += 1
        if not self.in_report_table or self.table_depth != 1:
            return
        if tag == "tr":
            self.in_row = True
            self.cur_row_cells = []
            self.cur_row_tag = ""
        elif self.in_row and tag in ("th", "td"):
            self.in_cell = True
            self.cell_tag = tag
            self.cell_buf = []
        elif self.in_cell and tag == "a":
            onclick = attr_d.get("onclick") or ""
            m = re.search(r"defref_([a-zA-Z0-9_-]+)", onclick)
            if m and not self.cur_row_tag:
                self.cur_row_tag = m.group(1)

    def handle_endtag(self, tag: str) -> None:
        if not self.in_report_table:
            return
        if tag == "table":
            self.table_depth -= 1
            if self.table_depth <= 0:
                self.in_report_table = False
            return
        if self.table_depth != 1:
            return
        if tag in ("th", "td") and self.in_cell:
            txt = re.sub(r"\s+", " ", "".join(self.cell_buf)).strip()
            self.cur_row_cells.append((self.cell_tag, txt))
            self.in_cell = False
        elif tag == "tr" and self.in_row:
            if self.cur_row_cells:
                self.rows.append((self.cur_row_tag, self.cur_row_cells))
            self.in_row = False

    def handle_data(self, data: str) -> None:
        if self.in_cell:
            self.cell_buf.append(data)


def _detect_multiplier(text: str, default: float = 1.0) -> float:
    tl = (text or "").lower()
    if "in shares" in tl or "in units" in tl or "actual shares" in tl:
        return 1.0
    if "in billions" in tl:
        return 1e9
    if "in millions" in tl or "$ in millions" in tl:
        return 1e6
    if "in thousands" in tl or "$ in thousands" in tl:
        return 1e3
    return default


def _extract_shares_from_parenthetical(html: str) -> Dict[dt.date, float]:
    """Extract combined multi-class Share Issued per fiscal-year date from a 10-K R*.htm."""
    parser = _SecTableParser()
    parser.feed(html)

    dates: List[dt.date] = []
    table_mult = 1.0
    for tag, cells in parser.rows[:5]:
        header_txt = " ".join(c[1] for c in cells)
        if "shares" in header_txt.lower() or "units" in header_txt.lower():
            # Header often says: "$ / shares in Units, shares in Thousands"
            m_sh = re.search(r"(?:shares|units)\s+in\s+(thousands|millions|billions|shares|units)", header_txt, re.I)
            if m_sh:
                table_mult = _detect_multiplier("in " + m_sh.group(1), 1.0)
        parsed_dates = [d for c in cells if (d := _parse_sec_date(c[1])) is not None]
        if parsed_dates:
            dates = parsed_dates
            break

    if not dates:
        return {}

    # Track per-date top-level LP units total AND per-class issued/outstanding maps
    lp_totals: Dict[dt.date, float] = {}
    class_issued: Dict[dt.date, Dict[str, float]] = {}
    class_outstanding: Dict[dt.date, Dict[str, float]] = {}

    current_class: Optional[str] = None
    in_preferred = False

    for xtag, cells in parser.rows:
        if not cells:
            continue
        label = cells[0][1]
        ll = label.lower()
        xlow = xtag.lower()

        # Detect class-of-stock axis header row
        if "statementclassofstockaxis" in xlow or (len(cells) == 1 and "class" in ll):
            if "preferred" in ll or ("series" in ll and "class" not in ll):
                current_class = None
                in_preferred = True
            else:
                current_class = label.strip()
                in_preferred = False
            continue

        if "preferredstock" in xlow or "preferred" in ll or "treasury" in xlow or "treasury" in ll:
            continue
        if in_preferred:
            continue

        row_mult = _detect_multiplier(label, table_mult)

        is_lp_total = (
            "limitedpartnerscapitalaccountunitsoutstanding" in xlow
            or "limitedpartnerscapitalaccountunitsissued" in xlow
        )
        is_issued = (
            "commonstocksharesissued" in xlow
            or ("issued" in ll and "authorized" not in ll and "preferred" not in ll and "treasury" not in ll)
        )
        is_out = (
            "commonstocksharesoutstanding" in xlow
            or ("outstanding" in ll and "authorized" not in ll and "preferred" not in ll and "treasury" not in ll)
        )

        if not (is_lp_total or is_issued or is_out):
            continue

        # SEC tables with footnote columns place [fn] between label and value columns;
        # value columns always align to the rightmost len(dates) cells.
        if len(cells) < len(dates) + 1:
            continue
        vals = cells[-len(dates):]
        for col_i, d in enumerate(dates):
            num = _parse_share_num(vals[col_i][1])
            if num is None:
                continue
            val = num * row_mult

            if is_lp_total and current_class is None:
                # Top-level total LP units (e.g. HESM A+B combined)
                if d not in lp_totals or val > lp_totals[d]:
                    lp_totals[d] = val
            elif current_class is not None:
                if is_issued or ("unitsissued" in xlow):
                    # Keep first issued row per class (avoid overwriting with notes)
                    class_issued.setdefault(d, {}).setdefault(current_class, val)
                elif is_out or is_lp_total:
                    class_outstanding.setdefault(d, {}).setdefault(current_class, val)

    result: Dict[dt.date, float] = {}
    all_d = set(lp_totals.keys()) | set(class_issued.keys()) | set(class_outstanding.keys())
    for d in all_d:
        cls_map = class_issued.get(d) or class_outstanding.get(d) or {}
        # Count classes with >0 shares, or >=2 defined classes
        cls_sum = sum(cls_map.values()) if len(cls_map) >= 2 else 0.0
        lp_v = lp_totals.get(d, 0.0)
        best = max(cls_sum, lp_v)
        if best > 0:
            result[d] = best
    return result


def fetch_sec_combined_shares(
    ticker: str,
    implied_sh: float,
    bs_sh: float,
) -> Optional[Dict[dt.date, float]]:
    """
    Fetch multi-year combined (Class A + Class B / C / V) Share Issued from SEC 10-K
    Balance Sheet Parenthetical tables. Returns {fy_end_date: combined_shares} if and
    only if validated against (mc / p) and strictly larger than single-class bs_sh.
    """
    cik_map = get_sec_ticker_cik_map()
    cik = cik_map.get(ticker.upper())
    if not cik:
        return None

    try:
        sub_raw = _sec_get(f"https://data.sec.gov/submissions/CIK{cik}.json", timeout=15)
        sub = json.loads(sub_raw.decode("utf-8"))
    except Exception:
        return None

    recent = (sub.get("filings") or {}).get("recent") or {}
    forms = recent.get("form") or []
    accs = recent.get("accessionNumber") or []
    rdates = recent.get("reportDate") or []

    tenks: List[Tuple[str, str]] = []
    for form, acc, rdate in zip(forms, accs, rdates):
        if form == "10-K":
            tenks.append((rdate, acc))

    if not tenks:
        return None

    # Pick every 2nd 10-K (each 10-K covers 2 fiscal years): indices 0, 2, 4 -> up to 6 years!
    selected = []
    for idx in (0, 2, 4):
        if idx < len(tenks):
            selected.append(tenks[idx])
    # If only 2 tenks exist, include index 1 so we get 3 years if needed
    if len(tenks) == 2:
        selected.append(tenks[1])

    combined: Dict[dt.date, float] = {}
    cik_int = str(int(cik))

    for rdate, acc in selected:
        acc_nodash = acc.replace("-", "")
        base = f"https://www.sec.gov/Archives/edgar/data/{cik_int}/{acc_nodash}"
        try:
            fs_raw = _sec_get(f"{base}/FilingSummary.xml", timeout=15)
            root = ET.fromstring(fs_raw)
        except Exception:
            continue

        bs_file = None
        for rep in root.findall(".//Report"):
            sn = (rep.findtext("ShortName") or "").lower()
            hf = rep.findtext("HtmlFileName") or ""
            if "parenthetical" in sn and (
                "balance" in sn or "financial condition" in sn or "financial position" in sn
            ):
                bs_file = hf
                break

        if not bs_file:
            continue

        try:
            html = _sec_get(f"{base}/{bs_file}", timeout=15).decode("utf-8", errors="ignore")
            extracted = _extract_shares_from_parenthetical(html)
            for d, v in extracted.items():
                # Newer 10-K takes precedence over older 10-K for the same date
                if d not in combined:
                    combined[d] = v
        except Exception:
            continue

        # Early abort on latest 10-K if it does not produce a multi-class total matching implied_sh
        if rdate == selected[0][0]:
            if not combined:
                return None
            latest_v = combined[max(combined.keys())]
            if latest_v <= bs_sh * 1.10:
                return None
            ratio_to_implied = latest_v / implied_sh if implied_sh > 0 else 0.0
            if not (0.82 <= ratio_to_implied <= 1.22):
                return None

    if len(combined) < 2:
        return None

    latest_v = combined[max(combined.keys())]
    if latest_v <= bs_sh * 1.10:
        return None
    ratio_to_implied = latest_v / implied_sh if implied_sh > 0 else 0.0
    if not (0.82 <= ratio_to_implied <= 1.22):
        return None

    return combined
