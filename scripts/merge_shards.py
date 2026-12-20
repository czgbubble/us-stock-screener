#!/usr/bin/env python3
"""
Merge sharded stock screener datasets produced by parallel GitHub Actions runners.

Each market shard file (e.g. shard_us_0.json .. shard_us_4.json) contains the full
TradingView universe plus multi-year Yahoo Finance history enriched for its CRC32 shard.
This script merges all available shards per market, applies carry-forward caching from
the previously committed dataset for any still-missing tickers, recomputes summary
metadata, and writes the final docs/data/stocks*.json files.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path
from typing import Any, Dict, List

from cache_utils import SHARE_BASIS, carry_forward_missing_history, load_previous_by_ticker

MARKET_TARGETS = {
    "us": ("shard_us_*.json", "docs/data/stocks.json"),
    "jp": ("shard_jp_*.json", "docs/data/stocks_jp.json"),
    "hk": ("shard_hk_*.json", "docs/data/stocks_hk.json"),
    "cn": ("shard_cn_*.json", "docs/data/stocks_cn.json"),
}


def passes_years(r: Dict[str, Any], years: int, min_nm: float = 10.0, min_ty: float = 3.0) -> bool:
    if years <= 1:
        return (r.get("nm") or -999) > min_nm and (r.get("ty") or -999) > min_ty
    hist = r.get("hist") or []
    if len(hist) < years:
        return False
    return all((h.get("nm") or -999) > min_nm and (h.get("ty") or -999) > min_ty for h in hist[:years])


def merge_market(market: str, shard_files: List[Path], out_path: Path) -> bool:
    if not shard_files:
        return False

    prev_map = load_previous_by_ticker(out_path)
    base_meta: Dict[str, Any] = {}
    by_ticker: Dict[str, Dict[str, Any]] = {}

    loaded_shards = 0
    for sf in sorted(shard_files):
        try:
            with open(sf, "r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception as exc:
            print(f"[MERGE {market.upper()}] Warning: failed to read {sf}: {exc}")
            continue

        stocks = data.get("stocks") or []
        if not stocks:
            continue

        loaded_shards += 1
        if not base_meta:
            base_meta = dict(data.get("meta") or {})
            for s in stocks:
                t = s.get("t")
                if t:
                    by_ticker[t] = dict(s)
            continue

        for s in stocks:
            t = s.get("t")
            if not t:
                continue
            existing = by_ticker.get(t)
            if existing is None:
                by_ticker[t] = dict(s)
                continue

            s_hist = s.get("hist") or []
            ex_hist = existing.get("hist") or []
            if s_hist and len(s_hist) > len(ex_hist):
                existing["hist"] = s_hist
                if s.get("sry") is not None:
                    existing["sry"] = s.get("sry")
                    existing["sh_curr"] = s.get("sh_curr")
                    existing["sh_prev"] = s.get("sh_prev")
                    existing["sh_per"] = s.get("sh_per") or existing.get("sh_per", "")
                    existing["per"] = s.get("per") or existing.get("per", "TTM")
                if "A+B合并" in (s.get("sh_per") or ""):
                    if s.get("ni") is not None:
                        existing["ni"] = s["ni"]
                    if s.get("rev") is not None:
                        existing["rev"] = s["rev"]
                    if s.get("nm") is not None:
                        existing["nm"] = s["nm"]
                dy = existing.get("dy") or 0.0
                sry = existing.get("sry")
                existing["ty"] = round(dy + sry, 2) if sry is not None else round(dy, 2)

    if loaded_shards == 0 or not by_ticker:
        print(f"[MERGE {market.upper()}] No valid shard data found; skipping.")
        return False

    merged_stocks = list(by_ticker.values())
    carried = carry_forward_missing_history(merged_stocks, prev_map)
    if carried:
        print(f"[MERGE {market.upper()}] Carried forward cached history for {carried} tickers")

    merged_stocks.sort(key=lambda r: r.get("mc") or 0, reverse=True)

    enriched_count = sum(1 for r in merged_stocks if r.get("hist"))
    matched_1y = sum(1 for r in merged_stocks if passes_years(r, 1))
    matched_3y = sum(1 for r in merged_stocks if passes_years(r, 3))
    matched_5y = sum(1 for r in merged_stocks if passes_years(r, 5))

    base_meta["share_basis"] = SHARE_BASIS
    base_meta["updated_at"] = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    base_meta["total_scanned"] = len(merged_stocks)
    base_meta["enriched_count"] = enriched_count
    base_meta["matched_1y"] = matched_1y
    base_meta["matched_3y"] = matched_3y
    base_meta["matched_5y"] = matched_5y
    base_meta["shards_merged"] = loaded_shards

    payload = {"meta": base_meta, "stocks": merged_stocks}
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

    size_kb = out_path.stat().st_size / 1024.0
    print(
        f"[MERGE {market.upper()}] Merged {loaded_shards} shards -> {len(merged_stocks)} stocks "
        f"({enriched_count} enriched | 1Y={matched_1y}, 3Y={matched_3y}, 5Y={matched_5y}) "
        f"to {out_path} ({size_kb:.1f} KB)"
    )
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="Merge parallel market shard JSON files.")
    parser.add_argument(
        "--shards-dir",
        required=True,
        help="Directory containing downloaded shard_*.json files",
    )
    args = parser.parse_args()

    shards_dir = Path(args.shards_dir)
    if not shards_dir.exists():
        print(f"[MERGE] Shards directory does not exist: {shards_dir}", file=sys.stderr)
        return 1

    merged_any = False
    for market, (pattern, out_rel) in MARKET_TARGETS.items():
        files = sorted(shards_dir.rglob(pattern))
        if files:
            if merge_market(market, files, Path(out_rel)):
                merged_any = True

    if not merged_any:
        print("[MERGE] Warning: no market shards were merged.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
