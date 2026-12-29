"""The weather for "Read me my day" (Talk phase 2, WP-T12) and Today's brief.

From the Open-Meteo forecast API (open-meteo.com): no key, free for
non-commercial use under 10,000 calls a day, data under CC BY 4.0 (credited on
the Today page). The only thing sent is your Home place **rounded to 0.1°**
(about 10 km); the answer is cached for :data:`CACHE_S` in Redis per rounded
place, so a household shares one call. Admins can turn it off
(``app_settings.weather_enabled``, Admin -> Talk). No Home place, the switch
off, or no answer: no weather line, nothing else changes.

"Sunny, 31 degrees. A storm likely after three."

The brief on Today reads the same forecast (:func:`hours`), and mentions it only
when it changes something the person is doing (``brief._weather_facts``). The phone's Weather widget gets all of it
(:func:`week`), never the place.
"""
from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timezone
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User

logger = logging.getLogger("promptly.today")

URL = "https://api.open-meteo.com/v1/forecast"
CACHE_S = 30 * 60
TIMEOUT_S = 4.0
LIKELY = 50  # % chance of rain or storm that's worth saying

_HOURS = ["twelve", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven"]


def sky(code: int) -> str:
    """A WMO weather code, as people say it."""
    if code == 0:
        return "Sunny"
    if code in (1, 2):
        return "Mostly sunny"
    if code == 3:
        return "Cloudy"
    if code in (45, 48):
        return "Foggy"
    if 51 <= code <= 57:
        return "Drizzly"
    if 61 <= code <= 67 or 80 <= code <= 82:
        return "Rainy"
    if 71 <= code <= 77 or code in (85, 86):
        return "Snowy"
    if code >= 95:
        return "Stormy"
    return "Mixed"


def hour_words(hour: int) -> str:
    return _HOURS[hour % 12]


def describe(data: dict[str, Any], now: datetime) -> str | None:
    """The forecast as one or two short sentences."""
    daily = data.get("daily") or {}
    try:
        code = int((daily.get("weather_code") or [None])[0])
        high = round(float((daily.get("temperature_2m_max") or [None])[0]))
    except (TypeError, ValueError, IndexError):
        return None
    line = f"{sky(code)}, {high} degrees."
    hourly = data.get("hourly") or {}
    times, codes, chances = hourly.get("time") or [], hourly.get("weather_code") or [], hourly.get("precipitation_probability") or []
    storm = rain = None
    for t, c, p in zip(times, codes, chances):
        try:
            at = datetime.fromisoformat(str(t))
        except ValueError:
            continue
        if at.date() != now.date() or at.hour < now.hour or p is None or p < LIKELY:
            continue
        if c is not None and c >= 95 and storm is None:
            storm = at.hour
        elif c is not None and (51 <= c <= 67 or 80 <= c <= 82) and rain is None:
            rain = at.hour
    if storm is not None:
        line += f" A storm likely after {hour_words(storm)}."
    elif rain is not None and code < 51:
        line += f" Rain likely after {hour_words(rain)}."
    return line


def hours(data: dict[str, Any], now: datetime) -> dict[str, Any]:
    """What the brief looks at: the hours a storm or rain is likely today, and
    how hot and cold it gets."""
    hourly, daily = data.get("hourly") or {}, data.get("daily") or {}
    storm, rain = [], []
    for t, c, p in zip(hourly.get("time") or [], hourly.get("weather_code") or [], hourly.get("precipitation_probability") or []):
        try:
            at = datetime.fromisoformat(str(t))
        except ValueError:
            continue
        if at.date() != now.date() or c is None or p is None or p < LIKELY:
            continue
        if c >= 95:
            storm.append(at.hour)
        elif 51 <= c <= 67 or 80 <= c <= 82:
            rain.append(at.hour)

    def first(key: str) -> float | None:
        try:
            return float((daily.get(key) or [None])[0])
        except (TypeError, ValueError, IndexError):
            return None

    return {"storm": storm, "rain": rain, "high": first("temperature_2m_max"), "low": first("temperature_2m_min")}


def tile(data: dict[str, Any], now: datetime) -> dict[str, Any] | None:
    """The weather tile on Today: how it is out there this hour, and what is
    coming. Like :func:`week`, never where."""
    hourly = data.get("hourly") or {}
    temps, codes = hourly.get("temperature_2m") or [], hourly.get("weather_code") or []
    here = now.strftime("%Y-%m-%dT%H:00")
    try:
        at = (hourly.get("time") or []).index(here)
        temp, code = round(float(temps[at])), int(codes[at])
    except (ValueError, IndexError, TypeError):
        return None
    day = hours(data, now)
    later = lambda key: next((h for h in day[key] if h > now.hour), None)  # noqa: E731
    storm, rain = later("storm"), later("rain")
    kind, hour = ("storm", storm) if storm is not None else ("rain", rain) if rain is not None and not 51 <= code <= 82 else (None, None)
    return {
        "temp": temp,
        "words": sky(code) if day_time(data, now) or code else "Clear",
        "high": None if day["high"] is None else round(day["high"]),
        "low": None if day["low"] is None else round(day["low"]),
        "later": {"kind": kind, "hour": hour} if kind else None,
    }


def day_time(data: dict[str, Any], now: datetime) -> bool:
    """Between sunrise and sunset, as far as the forecast says."""
    daily = data.get("daily") or {}
    try:
        up, down = (datetime.fromisoformat(str((daily.get(k) or [None])[0])) for k in ("sunrise", "sunset"))
    except ValueError:
        return True
    return up <= now.replace(tzinfo=None) <= down


def week(data: dict[str, Any], now: datetime) -> dict[str, Any] | None:
    """The whole forecast for the phone's Weather widget: every hour of the
    week, so it goes on being right with no signal. Never where it's for: the
    provider's answer has the coordinates in it, and those stay here."""
    hourly, daily = data.get("hourly") or {}, data.get("daily") or {}
    times = hourly.get("time") or []
    if not times or not hourly.get("temperature_2m"):
        return None

    def col(src: dict[str, Any], key: str, digits: int | None = None) -> list[Any]:
        return [None if v is None else (round(float(v), digits) if digits else round(float(v))) for v in src.get(key) or []]

    dates = daily.get("time") or []
    cols = {
        "code": col(daily, "weather_code"),
        "high": col(daily, "temperature_2m_max", 1),
        "low": col(daily, "temperature_2m_min", 1),
        # Asked for since the widget: a forecast cached before that has none.
        "rain": col(daily, "precipitation_probability_max"),
        "rise": daily.get("sunrise") or [],
        "set": daily.get("sunset") or [],
    }
    days = [{"date": d, **{k: v[i] for k, v in cols.items() if i < len(v) and v[i] is not None}} for i, d in enumerate(dates)]
    return {
        "state": "ok",
        "at": data.get("asked_at") or now.isoformat(),
        "tz": data.get("timezone"),
        "offset": int(data.get("utc_offset_seconds") or 0),
        "hours": {
            "from": times[0],
            "temp": col(hourly, "temperature_2m", 1),
            "code": col(hourly, "weather_code"),
            "rain": col(hourly, "precipitation_probability"),
        },
        "days": days,
    }


async def _fetch(lat: float, lon: float) -> dict[str, Any] | None:
    params = {
        "latitude": lat,
        "longitude": lon,
        "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset",
        "hourly": "weather_code,precipitation_probability,temperature_2m",
        "timezone": "auto",
        "forecast_days": 7,  # today for the brief, the rest for Talk (``talk/instant.py``)
    }
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_S) as client:
            r = await client.get(URL, params=params)
            if r.status_code != 200:
                logger.info("weather: Open-Meteo said %s", r.status_code)
                return None
            data = r.json()
            data["asked_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
            return data
    except (httpx.HTTPError, ValueError):
        logger.info("weather: Open-Meteo unreachable")
        return None


async def enabled(db: AsyncSession) -> bool:
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings

    row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    return True if row is None else bool(getattr(row, "weather_enabled", True))


async def home(db: AsyncSession, user: User) -> tuple[float, float] | None:
    from app.maps.models import MapPlace

    place = (await db.execute(select(MapPlace).where(MapPlace.user_id == user.id, MapPlace.kind == "home"))).scalars().first()
    if place is None:
        return None
    # About 10 km: all that leaves this server.
    return round(place.lat, 1), round(place.lon, 1)


async def line(db: AsyncSession, user: User, now: datetime) -> str | None:
    data = await forecast(db, user)
    return describe(data, now) if data else None


_asking: set[asyncio.Task] = set()


async def forecast(db: AsyncSession, user: User, *, wait: bool = True) -> dict[str, Any] | None:
    """The forecast for Home, if there is one. ``wait=False`` never holds a page
    up: what isn't in the cache yet is fetched beside it, for the next look."""
    if not await enabled(db):
        return None
    where = await home(db, user)
    if where is None:
        return None
    if wait:
        return await _held(where)
    from app.redis_client import redis

    try:
        held = await redis.get(_key(where))
        if held:
            return json.loads(held)
        # One try a minute, however many people look (and none pile up when it's down).
        if await redis.set(f"{_key(where)}:asked", "1", ex=60, nx=True):
            task = asyncio.create_task(_held(where), name="weather")
            _asking.add(task)
            task.add_done_callback(_asking.discard)
    except Exception:  # noqa: BLE001 - no cache, no weather in the brief
        logger.info("weather: the cache can't be reached")
    return None


def _key(where: tuple[float, float]) -> str:
    return f"weather:{where[0]:.1f},{where[1]:.1f}"


async def _held(where: tuple[float, float]) -> dict[str, Any] | None:
    from app.redis_client import redis

    key = _key(where)
    data: dict[str, Any] | None = None
    try:
        held = await redis.get(key)
        if held:
            data = json.loads(held)
    except Exception:  # noqa: BLE001 - without the cache it's just one more call
        data = None
    if data is None:
        data = await _fetch(*where)
        if data is None:
            return None
        try:
            await redis.set(key, json.dumps(data), ex=CACHE_S)
        except Exception:  # noqa: BLE001
            pass
    return data
