"""
Carry-forward cache helper for stock screener pipelines.

If Yahoo Finance temporarily rate-limits (HTTP 429) or fails for any ticker during a run,
preserve its previously fetched multi-year `hist`, `sry`, `sh_curr`, `sh_prev`, `sh_per`,
and `per` (ONLY if the previous dataset uses the same `share_basis == "share_issued"`),
while keeping today's fresh TradingView price, market cap, TTM margin, and dividend yield.
"""

from __future__ import annotations

import json
import zlib
from pathlib import Path
from typing import Any, Dict, List

SHARE_BASIS = "share_issued"


def select_shard(
    items: List[Dict[str, Any]],
    shard_index: int,
    shard_count: int,
) -> List[Dict[str, Any]]:
    """Deterministically assign each ticker to exactly one shard using CRC32."""
    if shard_count <= 1:
        return items
    if shard_index < 0 or shard_index >= shard_count:
        raise ValueError(f"Invalid shard_index={shard_index} for shard_count={shard_count}")
    return [
        s
        for s in items
        if (zlib.crc32(str(s.get("t", "")).encode("utf-8")) & 0xFFFFFFFF) % shard_count == shard_index
    ]


def load_previous_by_ticker(out_path: Path) -> Dict[str, Dict[str, Any]]:
    if not out_path.exists():
        return {}
    try:
        with open(out_path, "r", encoding="utf-8") as f:
            payload = json.load(f)
        meta = payload.get("meta") or {}
        if meta.get("share_basis") != SHARE_BASIS:
            return {}
        stocks = payload.get("stocks") or []
        return {s["t"]: s for s in stocks if isinstance(s, dict) and s.get("t")}
    except Exception:
        return {}


def carry_forward_missing_history(
    stocks: List[Dict[str, Any]],
    prev_map: Dict[str, Dict[str, Any]],
) -> int:
    """Carry forward previous multi-year history when current fetch returned empty hist."""
    carried = 0
    for s in stocks:
        if s.get("hist"):
            continue
        prev = prev_map.get(s.get("t", ""))
        if not prev or not prev.get("hist"):
            continue
        s["hist"] = prev["hist"]
        if s.get("sry") is None and prev.get("sry") is not None:
            s["sry"] = prev["sry"]
            s["sh_curr"] = prev.get("sh_curr")
            s["sh_prev"] = prev.get("sh_prev")
            s["sh_per"] = prev.get("sh_per") or s.get("sh_per", "")
            s["per"] = prev.get("per") or s.get("per", "TTM")
        dy = s.get("dy") or 0.0
        sry = s.get("sry")
        s["ty"] = round(dy + sry, 2) if sry is not None else round(dy, 2)
        carried += 1
    return carried

