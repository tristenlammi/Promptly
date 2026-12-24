"""The day's exchange rates, from the European Central Bank's public list
(no key, nothing about anyone is sent). Asked at most every few hours for the
whole server; yesterday's stand in when it can't be reached."""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from datetime import date

from defusedxml import ElementTree

from app.net.safe_fetch import safe_fetch
from app.redis_client import redis

logger = logging.getLogger("promptly.clips.rates")

SOURCE = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
KEY = "clips:rates:v1"
FRESH = 4 * 3600
AGAIN_AFTER_FAIL = 15 * 60
KEEP = 14 * 86400
_one = asyncio.Lock()


def read(xml: bytes) -> dict:
    """{"base": "EUR", "date": "2026-12-24", "rates": {"USD": 1.09, …}}."""
    day, rates = "", {"EUR": 1.0}
    for cube in ElementTree.fromstring(xml).iter():
        if not cube.tag.endswith("Cube"):
            continue
        if t := cube.get("time"):
            day = date.fromisoformat(t).isoformat()
        code, rate = cube.get("currency") or "", cube.get("rate")
        if re.fullmatch(r"[A-Z]{3}", code) and rate and float(rate) > 0:
            rates[code] = float(rate)
    if not day or len(rates) < 10:
        raise ValueError("not the list of rates")
    return {"base": "EUR", "date": day, "rates": rates}


async def today() -> dict | None:
    """The newest there is, or None when there never was one."""
    async with _one:
        raw = await redis.get(KEY)
        kept = json.loads(raw) if raw else None
        if kept and kept["again"] > time.time():
            return kept["list"]
        try:
            answer = await safe_fetch("GET", SOURCE, timeout_seconds=12, max_bytes=200_000)
            if answer.status_code != 200:
                raise ValueError(f"status {answer.status_code}")
            fresh, wait = read(answer.content), FRESH
        except Exception as e:  # noqa: BLE001 - a missing rate is said in the app, never an error page
            logger.warning("the exchange rates could not be fetched: %s", type(e).__name__)
            fresh, wait = (kept or {}).get("list"), AGAIN_AFTER_FAIL
        await redis.set(KEY, json.dumps({"list": fresh, "again": time.time() + wait}), ex=KEEP)
        return fresh
