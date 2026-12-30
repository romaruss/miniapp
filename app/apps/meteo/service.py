"""Weather aggregation service.

Fetches forecasts from the enabled providers concurrently, aligns them on an
hourly local-time grid and computes the arithmetic mean of the available
values. Daily min/max and precipitation probability are aggregated the same
way.
"""

from __future__ import annotations

import asyncio
import copy
import logging
import os
import time
from collections import Counter
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from .providers import (
    DEFAULT_SOURCES,
    SOURCE_KEYS,
    condition_for_code,
    fetch_metno,
    fetch_open_meteo,
    fetch_wttr,
)

logger = logging.getLogger(__name__)

DEFAULT_TZ = "Europe/Rome"
DEFAULT_CACHE_TTL = 600

_cache: dict[str, tuple[float, dict]] = {}
_geocode_cache: dict[str, tuple[float, list[dict]]] = {}
_reverse_cache: dict[str, tuple[float, dict]] = {}
_cache_lock = asyncio.Lock()


class WeatherUnavailable(Exception):
    pass


def _cache_ttl() -> int:
    try:
        return max(30, int(os.getenv("WEATHER_CACHE_TTL", DEFAULT_CACHE_TTL)))
    except ValueError:
        return DEFAULT_CACHE_TTL


def resolve_timezone(tz_name: str | None) -> tuple[ZoneInfo, str]:
    candidate = (tz_name or DEFAULT_TZ).strip() or DEFAULT_TZ
    try:
        return ZoneInfo(candidate), candidate
    except Exception:
        return ZoneInfo(DEFAULT_TZ), DEFAULT_TZ


def _avg(values: list[float | None], digits: int = 1) -> float | None:
    nums = [v for v in values if v is not None]
    if not nums:
        return None
    return round(sum(nums) / len(nums), digits)


def _mode_int(values: list[Any]) -> int | None:
    valid: list[int] = []
    for value in values:
        if value is None:
            continue
        try:
            valid.append(int(value))
        except (TypeError, ValueError):
            continue
    if not valid:
        return None
    return Counter(valid).most_common(1)[0][0]


def _aggregate_hourly(
    providers: list[dict], start: datetime, hours: int = 121
) -> list[dict]:
    out: list[dict] = []
    for offset in range(hours):
        moment = start + timedelta(hours=offset)
        key = moment.strftime("%Y-%m-%dT%H:00")
        rows = [
            (p["source"], p["hourly"][key])
            for p in providers
            if key in p.get("hourly", {})
        ]
        if not rows:
            continue

        temp = _avg([row.get("temperature") for _, row in rows])
        if temp is None:
            continue
        feels = _avg([row.get("feels_like") for _, row in rows])
        precip = _avg([row.get("precip_prob") for _, row in rows])
        if precip is not None:
            precip = max(0.0, min(100.0, round(precip, 1)))
        humidity = _avg([row.get("humidity") for _, row in rows])
        wind = _avg([row.get("wind_speed") for _, row in rows])
        code = _mode_int([row.get("weather_code") for _, row in rows])

        out.append(
            {
                "time": key,
                "temperature": temp,
                "feels_like": feels,
                "precip_prob": precip,
                "weather_code": code,
                "condition": condition_for_code(code),
                "humidity": humidity,
                "wind_speed": wind,
                "source_count": len(rows),
                "sources": [name for name, _ in rows],
            }
        )
    return out


def _condition_family(code: int | None) -> str:
    if code is None:
        return "unknown"
    code = int(code)
    if code in (95, 96, 99):
        return "storm"
    if code in (71, 73, 75, 77, 85, 86):
        return "snow"
    if code in (51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82):
        return "rain"
    if code in (0, 1, 2, 3, 45, 48):
        return "dry"
    return "other"


def _mean_abs_deviation(values: list[float]) -> float | None:
    if len(values) < 2:
        return None
    mean = sum(values) / len(values)
    return sum(abs(value - mean) for value in values) / len(values)


def _daily_reliability(rows: list[dict]) -> int:
    count = len(rows)
    if count <= 1:
        return 50
    base = 75 if count == 2 else 95

    temp_values: list[float] = []
    for row in rows:
        temps = [
            value
            for value in (row.get("temp_max"), row.get("temp_min"))
            if value is not None
        ]
        if temps:
            temp_values.append(sum(temps) / len(temps))
    temp_dev = _mean_abs_deviation(temp_values)
    temp_score = 1.0 if temp_dev is None else max(0.0, min(1.0, 1.0 - temp_dev / 5.0))

    codes = [
        _condition_family(row.get("weather_code"))
        for row in rows
        if row.get("weather_code") is not None
    ]
    if len(codes) < 2:
        condition_score = 1.0
    else:
        condition_score = Counter(codes).most_common(1)[0][1] / len(codes)

    precip_values = [
        row.get("precip_prob")
        for row in rows
        if row.get("precip_prob") is not None
    ]
    precip_dev = _mean_abs_deviation(precip_values)
    precip_score = (
        1.0 if precip_dev is None else max(0.0, min(1.0, 1.0 - precip_dev / 60.0))
    )

    agreement = 0.5 * temp_score + 0.3 * condition_score + 0.2 * precip_score
    return max(0, min(100, round(base * agreement)))


def _reliability_label(score: int) -> str:
    if score >= 80:
        return "Alta"
    if score >= 60:
        return "Media"
    return "Bassa"


def _aggregate_daily(
    providers: list[dict], tz: ZoneInfo, limit_days: int = 15
) -> list[dict]:
    today_str = datetime.now(tz).strftime("%Y-%m-%d")
    dates: set[str] = set()
    for p in providers:
        for day in p.get("daily", {}):
            if day >= today_str:
                dates.add(day)

    out: list[dict] = []
    for day in sorted(dates)[:limit_days]:
        rows = [
            p["daily"][day]
            for p in providers
            if day in p.get("daily", {})
        ]
        if not rows:
            continue
        sources = [
            p["source"]
            for p in providers
            if day in p.get("daily", {})
        ]
        code = _mode_int([row.get("weather_code") for row in rows])
        reliability = _daily_reliability(rows)
        out.append(
            {
                "date": day,
                "temp_max": _avg([row.get("temp_max") for row in rows]),
                "temp_min": _avg([row.get("temp_min") for row in rows]),
                "precip_prob": (
                    max(
                        0.0,
                        min(
                            100.0,
                            round(
                                _avg([row.get("precip_prob") for row in rows]) or 0.0,
                                1,
                            ),
                        ),
                    )
                    if any(row.get("precip_prob") is not None for row in rows)
                    else None
                ),
                "weather_code": code,
                "condition": condition_for_code(code),
                "source_count": len(rows),
                "sources": sources,
                "reliability": reliability,
                "reliability_label": _reliability_label(reliability),
            }
        )
    return out


async def _fetch_all(
    lat: float,
    lon: float,
    tz_name: str,
    sources: dict[str, bool],
) -> tuple[list[dict], dict[str, str]]:
    errors: dict[str, str] = {}
    jobs: list[tuple[str, Any]] = []
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(15.0, connect=8.0), follow_redirects=True
    ) as client:
        for key in SOURCE_KEYS:
            if not sources.get(key):
                continue
            if key == "open_meteo":
                jobs.append((key, fetch_open_meteo(client, lat, lon, tz_name)))
            elif key == "metno":
                jobs.append((key, fetch_metno(client, lat, lon, tz_name)))
            elif key == "wttr":
                jobs.append((key, fetch_wttr(client, lat, lon, tz_name)))

        results = await asyncio.gather(
            *(job for _, job in jobs), return_exceptions=True
        )

    providers: list[dict] = []
    for (key, _), result in zip(jobs, results):
        if isinstance(result, BaseException):
            message = str(result) or result.__class__.__name__
            logger.warning("Weather source %s failed: %s", key, message)
            errors[key] = message
            continue
        if not result.get("hourly"):
            errors[key] = "Nessun dato orario ricevuto"
            continue
        providers.append(result)

    return providers, errors


async def get_weather(
    lat: float,
    lon: float,
    tz_name: str | None,
    sources: dict[str, bool],
    name: str | None = None,
    force: bool = False,
) -> dict:
    tz, tz_label = resolve_timezone(tz_name)
    normalized_sources = {
        key: bool(sources.get(key, DEFAULT_SOURCES[key])) for key in SOURCE_KEYS
    }
    if not any(normalized_sources.values()):
        raise WeatherUnavailable("Nessuna fonte meteo attiva nelle impostazioni.")

    cache_key = (
        f"{lat:.4f},{lon:.4f}|{tz_label}|"
        + ",".join(f"{k}={int(v)}" for k, v in normalized_sources.items())
    )
    ttl = _cache_ttl()
    now_ts = time.time()

    if not force:
        cached = _cache.get(cache_key)
        if cached and now_ts - cached[0] < ttl:
            return copy.deepcopy(cached[1])

    async with _cache_lock:
        if not force:
            cached = _cache.get(cache_key)
            if cached and time.time() - cached[0] < ttl:
                return copy.deepcopy(cached[1])

        providers, errors = await _fetch_all(lat, lon, tz_label, normalized_sources)
        if not providers:
            detail = "; ".join(f"{k}: {v}" for k, v in errors.items())
            raise WeatherUnavailable(
                "Nessuna fonte meteo ha risposto correttamente"
                + (f" ({detail})" if detail else ".")
            )

        now_local = datetime.now(tz)
        current_hour = now_local.replace(minute=0, second=0, microsecond=0)
        hourly = _aggregate_hourly(providers, current_hour, hours=121)
        if not hourly:
            raise WeatherUnavailable("Dati orari non disponibili per questa località.")
        daily = _aggregate_daily(providers, tz, limit_days=15)

        result = {
            "location": {
                "name": name or "Posizione selezionata",
                "lat": lat,
                "lon": lon,
                "timezone": tz_label,
            },
            "generated_at": now_local.isoformat(timespec="seconds"),
            "sources": {
                "enabled": [k for k, v in normalized_sources.items() if v],
                "active": [p["source"] for p in providers],
                "errors": errors,
            },
            "current": hourly[0],
            "hourly": hourly,
            "daily": daily,
        }
        _cache[cache_key] = (time.time(), copy.deepcopy(result))
        return result


async def geocode(query: str) -> list[dict]:
    q = query.strip()
    if len(q) < 2:
        return []
    cache_key = q.lower()
    cached = _geocode_cache.get(cache_key)
    if cached and time.time() - cached[0] < 86400:
        return copy.deepcopy(cached[1])

    url = "https://geocoding-api.open-meteo.com/v1/search"
    params = {"name": q, "count": 8, "language": "it", "format": "json"}
    headers = {"User-Agent": "miniapp-weather/1.0 (https://github.com/romaruss/miniapp)"}
    async with httpx.AsyncClient(timeout=12) as client:
        resp = await client.get(url, params=params, headers=headers)
        resp.raise_for_status()
        data = resp.json()

    results = []
    for item in data.get("results") or []:
        results.append(
            {
                "id": item.get("id"),
                "name": item.get("name"),
                "lat": item.get("latitude"),
                "lon": item.get("longitude"),
                "country": item.get("country"),
                "country_code": item.get("country_code"),
                "admin1": item.get("admin1"),
                "timezone": item.get("timezone"),
            }
        )
    _geocode_cache[cache_key] = (time.time(), copy.deepcopy(results))
    return results


async def reverse_geocode(lat: float, lon: float) -> dict:
    cache_key = f"{lat:.3f},{lon:.3f}"
    cached = _reverse_cache.get(cache_key)
    if cached and time.time() - cached[0] < 86400:
        return copy.deepcopy(cached[1])

    fallback = {
        "name": f"{lat:.3f}, {lon:.3f}",
        "display_name": f"{lat:.3f}, {lon:.3f}",
        "country": None,
        "admin1": None,
        "lat": lat,
        "lon": lon,
    }
    url = "https://nominatim.openstreetmap.org/reverse"
    params = {
        "format": "jsonv2",
        "lat": f"{lat:.5f}",
        "lon": f"{lon:.5f}",
        "accept-language": "it",
        "zoom": 10,
    }
    headers = {
        "User-Agent": "miniapp-weather/1.0 (https://github.com/romaruss/miniapp)"
    }
    try:
        async with httpx.AsyncClient(timeout=12) as client:
            resp = await client.get(url, params=params, headers=headers)
            resp.raise_for_status()
            data = resp.json()
        address = data.get("address") or {}
        locality = (
            address.get("city")
            or address.get("town")
            or address.get("village")
            or address.get("municipality")
            or address.get("county")
            or address.get("state")
            or data.get("name")
        )
        result = {
            "name": locality or fallback["name"],
            "display_name": data.get("display_name") or locality or fallback["name"],
            "country": address.get("country"),
            "admin1": address.get("state") or address.get("region"),
            "lat": lat,
            "lon": lon,
        }
    except Exception as exc:
        logger.warning("Reverse geocoding failed: %s", exc)
        result = fallback

    _reverse_cache[cache_key] = (time.time(), copy.deepcopy(result))
    return result
