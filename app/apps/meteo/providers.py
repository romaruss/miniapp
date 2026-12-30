"""Weather providers and normalization helpers.

Each provider returns data in a common shape::

    {
        "source": provider_identifier,
        "timezone": IANA_timezone_or_None,
        "hourly": {"YYYY-MM-DDTHH:00": {temperature, feels_like,
                                         precip_prob, weather_code,
                                         humidity, wind_speed}},
        "daily": {"YYYY-MM-DD": {temp_max, temp_min, precip_prob,
                                 weather_code}},
    }

Temperatures are in °C, wind speed in km/h, precipitation probability in %.
"""

from __future__ import annotations

import math
import os
from collections import Counter
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx

SOURCE_KEYS = ("open_meteo", "metno", "wttr")

SOURCE_LABELS = {
    "open_meteo": "Open-Meteo",
    "metno": "MET Norway",
    "wttr": "wttr.in",
}

SOURCE_DESCRIPTIONS = {
    "open_meteo": "Open-Meteo (modelli ECMWF/ICON, nessuna chiave richiesta)",
    "metno": "MET Norway (Istituto meteorologico norvegese, nessuna chiave richiesta)",
    "wttr": "wttr.in / WorldWeatherOnline (nessuna chiave richiesta)",
}

DEFAULT_SOURCES = {
    "open_meteo": True,
    "metno": True,
    "wttr": True,
}

USER_AGENT = os.getenv(
    "METNO_USER_AGENT",
    "miniapp-weather/1.0 (https://github.com/romaruss/miniapp)",
)

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
METNO_URL = "https://api.met.no/weatherapi/locationforecast/2.0/compact"
WTTR_URL = "https://wttr.in/{lat},{lon}?format=j1"

WMO_CONDITIONS = {
    0: ("Sereno", "☀️"),
    1: ("Prevalentemente sereno", "🌤️"),
    2: ("Parzialmente nuvoloso", "⛅"),
    3: ("Coperto", "☁️"),
    45: ("Nebbia", "🌫️"),
    48: ("Nebbia con brina", "🌫️"),
    51: ("Pioggerellina debole", "🌦️"),
    53: ("Pioggerellina moderata", "🌦️"),
    55: ("Pioggerellina intensa", "🌦️"),
    56: ("Pioggerellina gelata", "🌧️"),
    57: ("Pioggerellina gelata intensa", "🌧️"),
    61: ("Pioggia debole", "🌦️"),
    63: ("Pioggia moderata", "🌧️"),
    65: ("Pioggia forte", "🌧️"),
    66: ("Pioggia gelata debole", "🌧️"),
    67: ("Pioggia gelata forte", "🌧️"),
    71: ("Neve debole", "🌨️"),
    73: ("Neve moderata", "🌨️"),
    75: ("Neve forte", "❄️"),
    77: ("Granelli di neve", "🌨️"),
    80: ("Rovesci deboli", "🌦️"),
    81: ("Rovesci moderati", "🌧️"),
    82: ("Rovesci forti", "🌧️"),
    85: ("Rovesci di neve deboli", "🌨️"),
    86: ("Rovesci di neve forti", "❄️"),
    95: ("Temporale", "⛈️"),
    96: ("Temporale con grandine", "⛈️"),
    99: ("Temporale con grandine forte", "⛈️"),
}

METNO_SYMBOL_MAP = {
    "clearsky": 0,
    "fair": 1,
    "partlycloudy": 2,
    "cloudy": 3,
    "fog": 45,
    "lightrain": 61,
    "lightrainshowers": 80,
    "rain": 63,
    "rainshowers": 81,
    "heavyrain": 65,
    "heavyrainshowers": 82,
    "lightsleet": 66,
    "lightsleetshowers": 66,
    "sleet": 66,
    "sleetshowers": 66,
    "heavysleet": 67,
    "heavysleetshowers": 67,
    "lightsnow": 71,
    "lightsnowshowers": 85,
    "snow": 73,
    "snowshowers": 85,
    "heavysnow": 75,
    "heavysnowshowers": 86,
    "rainandthunder": 95,
    "rainshowersandthunder": 95,
    "sleetandthunder": 95,
    "sleetshowersandthunder": 95,
    "snowandthunder": 95,
    "snowshowersandthunder": 95,
}

WWO_CODE_MAP = {
    113: 0,
    116: 2,
    119: 3,
    122: 3,
    143: 45,
    176: 61,
    179: 71,
    182: 66,
    185: 66,
    200: 95,
    227: 75,
    230: 75,
    248: 45,
    260: 45,
    263: 61,
    266: 61,
    281: 66,
    284: 67,
    293: 61,
    296: 61,
    299: 63,
    302: 63,
    305: 65,
    308: 65,
    311: 67,
    314: 67,
    317: 66,
    320: 71,
    323: 71,
    326: 73,
    329: 73,
    332: 75,
    335: 75,
    338: 75,
    350: 66,
    353: 61,
    356: 63,
    359: 65,
    362: 66,
    365: 67,
    368: 71,
    371: 75,
    374: 66,
    377: 66,
    386: 95,
    389: 95,
    392: 95,
    395: 95,
}


def _f(value) -> float | None:
    if value is None:
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def condition_for_code(code: int | None) -> dict:
    if code is None:
        return {"code": None, "label": "N/D", "icon": "🌡️"}
    label, icon = WMO_CONDITIONS.get(int(code), ("Variabile", "🌤️"))
    return {"code": int(code), "label": label, "icon": icon}


def _hour_key(value: str | datetime) -> str:
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%dT%H:00")
    # "2026-12-29T10:00" / "2026-12-29T10:30" -> "2026-12-29T10:00"
    return f"{value[:13]}:00"


def _code_from_metno_symbol(symbol: str | None) -> int | None:
    if not symbol:
        return None
    base = (
        symbol.replace("_day", "")
        .replace("_night", "")
        .replace("_polartwilight", "")
        .lower()
    )
    if base in METNO_SYMBOL_MAP:
        return METNO_SYMBOL_MAP[base]
    if "thunder" in base:
        return 95
    if "heavysnow" in base:
        return 75
    if "snow" in base:
        return 73
    if "heavysleet" in base:
        return 67
    if "sleet" in base:
        return 66
    if "heavyrain" in base:
        return 65
    if "lightrain" in base:
        return 61
    if "rain" in base:
        return 63
    if "fog" in base:
        return 45
    if "cloudy" in base:
        return 3
    if "partlycloudy" in base:
        return 2
    if "fair" in base:
        return 1
    if "clearsky" in base:
        return 0
    return None


def _precip_prob_from_metno(symbol: str | None, amount: float | None) -> float | None:
    if symbol:
        base = (
            symbol.replace("_day", "")
            .replace("_night", "")
            .replace("_polartwilight", "")
            .lower()
        )
        if "thunder" in base:
            return 85.0
        if "heavy" in base:
            return 80.0
        if "shower" in base:
            return 60.0
        if "light" in base:
            return 40.0
        if "rain" in base or "sleet" in base or "snow" in base:
            return 65.0
        if "fog" in base:
            return 10.0
        if "cloudy" in base:
            return 15.0
        if "partlycloudy" in base:
            return 8.0
        if "fair" in base:
            return 3.0
        if "clearsky" in base:
            return 0.0
    if amount is not None and amount > 0:
        return min(90.0, 25.0 + amount * 25.0)
    return None


def _code_from_wwo(code: int | None) -> int | None:
    if code is None:
        return None
    if code in WWO_CODE_MAP:
        return WWO_CODE_MAP[code]
    if code in (113,):
        return 0
    if 116 <= code <= 122:
        return 2
    if 176 <= code <= 185:
        return 61
    if 200 <= code <= 230:
        return 71 if code in (227, 230) else 95
    if 248 <= code <= 260:
        return 45
    if 263 <= code <= 296:
        return 61
    if 299 <= code <= 308:
        return 63
    if 311 <= code <= 314:
        return 67
    if 317 <= code <= 338:
        return 73
    if 350 <= code <= 359:
        return 61
    if 362 <= code <= 377:
        return 66
    if 386 <= code <= 395:
        return 95
    return None


def compute_feels_like(
    temperature: float | None,
    wind_kmh: float | None,
    humidity: float | None,
) -> float | None:
    if temperature is None:
        return None
    if temperature <= 10.0 and wind_kmh is not None and wind_kmh > 4.8:
        v = wind_kmh ** 0.16
        chill = 13.12 + 0.6215 * temperature - 11.37 * v + 0.3965 * temperature * v
        return round(chill, 1)
    if temperature >= 27.0 and humidity is not None:
        t_f = temperature * 9.0 / 5.0 + 32.0
        r = humidity
        hi = (
            -42.379
            + 2.04901523 * t_f
            + 10.14333127 * r
            - 0.22475541 * t_f * r
            - 6.83783e-3 * t_f * t_f
            - 5.481717e-2 * r * r
            + 1.22874e-3 * t_f * t_f * r
            + 8.5282e-4 * t_f * r * r
            - 1.99e-6 * t_f * t_f * r * r
        )
        return round((hi - 32.0) * 5.0 / 9.0, 1)
    return round(temperature, 1)


def _mode_code(codes: list[int | None]) -> int | None:
    valid = [int(c) for c in codes if c is not None]
    if not valid:
        return None
    return Counter(valid).most_common(1)[0][0]


async def fetch_open_meteo(
    client: httpx.AsyncClient, lat: float, lon: float, tz_name: str | None
) -> dict:
    params = {
        "latitude": lat,
        "longitude": lon,
        "hourly": ",".join(
            [
                "temperature_2m",
                "apparent_temperature",
                "precipitation_probability",
                "weather_code",
                "relative_humidity_2m",
                "wind_speed_10m",
            ]
        ),
        "daily": ",".join(
            [
                "temperature_2m_max",
                "temperature_2m_min",
                "precipitation_probability_max",
                "weather_code",
            ]
        ),
        "current": ",".join(
            [
                "temperature_2m",
                "apparent_temperature",
                "precipitation_probability",
                "weather_code",
                "relative_humidity_2m",
                "wind_speed_10m",
            ]
        ),
        "past_days": 1,
        "forecast_days": 16,
        "timezone": tz_name or "auto",
    }
    resp = await client.get(OPEN_METEO_URL, params=params)
    resp.raise_for_status()
    data = resp.json()

    hourly_out: dict[str, dict] = {}
    hourly = data.get("hourly") or {}
    times = hourly.get("time") or []
    temps = hourly.get("temperature_2m") or []
    feels = hourly.get("apparent_temperature") or []
    precip = hourly.get("precipitation_probability") or []
    codes = hourly.get("weather_code") or []
    humidity = hourly.get("relative_humidity_2m") or []
    wind = hourly.get("wind_speed_10m") or []

    for i, raw_time in enumerate(times):
        key = _hour_key(raw_time)
        hourly_out[key] = {
            "temperature": _f(temps[i]) if i < len(temps) else None,
            "feels_like": _f(feels[i]) if i < len(feels) else None,
            "precip_prob": _f(precip[i]) if i < len(precip) else None,
            "weather_code": _f(codes[i]) if i < len(codes) else None,
            "humidity": _f(humidity[i]) if i < len(humidity) else None,
            "wind_speed": _f(wind[i]) if i < len(wind) else None,
        }

    current_out = None
    current = data.get("current") or {}
    if current:
        current_out = {
            "temperature": _f(current.get("temperature_2m")),
            "feels_like": _f(current.get("apparent_temperature")),
            "precip_prob": _f(current.get("precipitation_probability")),
            "weather_code": _f(current.get("weather_code")),
            "humidity": _f(current.get("relative_humidity_2m")),
            "wind_speed": _f(current.get("wind_speed_10m")),
        }

    daily_out: dict[str, dict] = {}
    daily = data.get("daily") or {}
    dates = daily.get("time") or []
    d_max = daily.get("temperature_2m_max") or []
    d_min = daily.get("temperature_2m_min") or []
    d_precip = daily.get("precipitation_probability_max") or []
    d_code = daily.get("weather_code") or []
    for i, day in enumerate(dates):
        daily_out[day] = {
            "temp_max": _f(d_max[i]) if i < len(d_max) else None,
            "temp_min": _f(d_min[i]) if i < len(d_min) else None,
            "precip_prob": _f(d_precip[i]) if i < len(d_precip) else None,
            "weather_code": _f(d_code[i]) if i < len(d_code) else None,
        }

    return {
        "source": "open_meteo",
        "timezone": data.get("timezone"),
        "hourly": hourly_out,
        "daily": daily_out,
        "current": current_out,
    }


async def fetch_metno(
    client: httpx.AsyncClient, lat: float, lon: float, tz_name: str
) -> dict:
    tz = ZoneInfo(tz_name)
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    params = {"lat": f"{lat:.4f}", "lon": f"{lon:.4f}"}
    resp = await client.get(METNO_URL, params=params, headers=headers)
    resp.raise_for_status()
    data = resp.json()

    series = ((data.get("properties") or {}).get("timeseries")) or []
    hourly_out: dict[str, dict] = {}

    for item in series:
        raw_time = item.get("time")
        if not raw_time:
            continue
        try:
            dt_utc = datetime.fromisoformat(raw_time.replace("Z", "+00:00"))
        except ValueError:
            continue
        key = _hour_key(dt_utc.astimezone(tz))

        payload = item.get("data") or {}
        instant = ((payload.get("instant") or {}).get("details")) or {}
        temperature = _f(instant.get("air_temperature"))
        wind_ms = _f(instant.get("wind_speed"))
        wind_kmh = round(wind_ms * 3.6, 1) if wind_ms is not None else None
        humidity = _f(instant.get("relative_humidity"))

        next_1 = payload.get("next_1_hours") or {}
        next_6 = payload.get("next_6_hours") or {}
        next_12 = payload.get("next_12_hours") or {}
        detail_block = next_1 if next_1 else (next_6 if next_6 else next_12)
        symbol = ((detail_block.get("summary") or {}).get("symbol_code")) if detail_block else None
        amount = _f(((next_1.get("details") or {}).get("precipitation_amount")))

        code = _code_from_metno_symbol(symbol)
        feels = compute_feels_like(temperature, wind_kmh, humidity)
        precip_prob = _precip_prob_from_metno(symbol, amount)

        hourly_out[key] = {
            "temperature": temperature,
            "feels_like": feels,
            "precip_prob": precip_prob,
            "weather_code": code,
            "humidity": humidity,
            "wind_speed": wind_kmh,
        }

    daily_out: dict[str, dict] = {}
    grouped: dict[str, list[dict]] = {}
    for key, values in sorted(hourly_out.items()):
        grouped.setdefault(key[:10], []).append(values)

    for day, entries in grouped.items():
        temps = [e["temperature"] for e in entries if e["temperature"] is not None]
        if not temps:
            continue
        precip_values = [e["precip_prob"] for e in entries if e["precip_prob"] is not None]
        daily_out[day] = {
            "temp_max": max(temps),
            "temp_min": min(temps),
            "precip_prob": max(precip_values) if precip_values else None,
            "weather_code": _mode_code([e["weather_code"] for e in entries]),
        }

    return {
        "source": "metno",
        "timezone": tz_name,
        "hourly": hourly_out,
        "daily": daily_out,
        "current": None,
    }


async def fetch_wttr(
    client: httpx.AsyncClient, lat: float, lon: float, tz_name: str
) -> dict:
    url = WTTR_URL.format(lat=f"{lat:.4f}", lon=f"{lon:.4f}")
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    resp = await client.get(url, headers=headers)
    resp.raise_for_status()
    data = resp.json()

    points: list[dict] = []
    for day in data.get("weather") or []:
        day_str = day.get("date")
        if not day_str:
            continue
        for hour in day.get("hourly") or []:
            try:
                hh = int(hour.get("time", "0")) // 100
                dt = datetime.fromisoformat(f"{day_str}T{hh:02d}:00")
            except (ValueError, TypeError):
                continue
            chance_rain = _f(hour.get("chanceofrain")) or 0.0
            chance_snow = _f(hour.get("chanceofsnow")) or 0.0
            chance_thunder = _f(hour.get("chanceofthunder")) or 0.0
            precip_prob = min(100.0, max(chance_rain, chance_snow, chance_thunder))
            points.append(
                {
                    "dt": dt,
                    "temperature": _f(hour.get("tempC")),
                    "feels_like": _f(hour.get("FeelsLikeC")),
                    "precip_prob": precip_prob,
                    "weather_code": _code_from_wwo(int(_f(hour.get("weatherCode")) or 0)),
                }
            )

    points.sort(key=lambda p: p["dt"])
    hourly_out: dict[str, dict] = {}

    if len(points) == 1:
        p = points[0]
        hourly_out[_hour_key(p["dt"])] = {
            "temperature": p["temperature"],
            "feels_like": p["feels_like"],
            "precip_prob": p["precip_prob"],
            "weather_code": p["weather_code"],
            "humidity": None,
            "wind_speed": None,
        }
    elif len(points) > 1:
        by_time = {p["dt"]: p for p in points}
        cur = points[0]["dt"].replace(minute=0, second=0, microsecond=0)
        last = points[-1]["dt"]
        idx = 0
        while cur <= last:
            while idx < len(points) - 2 and points[idx + 1]["dt"] <= cur:
                idx += 1
            p1, p2 = points[idx], points[min(idx + 1, len(points) - 1)]
            if cur <= p1["dt"] or p1["dt"] == p2["dt"]:
                interp = {
                    "temperature": p1["temperature"],
                    "feels_like": p1["feels_like"],
                    "precip_prob": p1["precip_prob"],
                    "weather_code": p1["weather_code"],
                }
            elif cur >= p2["dt"]:
                interp = {
                    "temperature": p2["temperature"],
                    "feels_like": p2["feels_like"],
                    "precip_prob": p2["precip_prob"],
                    "weather_code": p2["weather_code"],
                }
            else:
                span = (p2["dt"] - p1["dt"]).total_seconds()
                ratio = (cur - p1["dt"]).total_seconds() / span

                def _lerp(a, b, r):
                    if a is None:
                        return b
                    if b is None:
                        return a
                    return round(a + (b - a) * r, 1)

                interp = {
                    "temperature": _lerp(p1["temperature"], p2["temperature"], ratio),
                    "feels_like": _lerp(p1["feels_like"], p2["feels_like"], ratio),
                    "precip_prob": _lerp(p1["precip_prob"], p2["precip_prob"], ratio),
                    "weather_code": (
                        p1["weather_code"]
                        if abs(cur - p1["dt"]) <= abs(p2["dt"] - cur)
                        else p2["weather_code"]
                    ),
                }
            hourly_out[_hour_key(cur)] = {
                **interp,
                "humidity": None,
                "wind_speed": None,
            }
            cur += timedelta(hours=1)

        # Make sure exact sample times exist (for edge rounding cases)
        for p in points:
            hourly_out.setdefault(
                _hour_key(p["dt"]),
                {
                    "temperature": p["temperature"],
                    "feels_like": p["feels_like"],
                    "precip_prob": p["precip_prob"],
                    "weather_code": p["weather_code"],
                    "humidity": None,
                    "wind_speed": None,
                },
            )

    daily_out: dict[str, dict] = {}
    for day in data.get("weather") or []:
        day_str = day.get("date")
        if not day_str:
            continue
        codes: list[int | None] = []
        precip_values: list[float] = []
        for hour in day.get("hourly") or []:
            code = _code_from_wwo(int(_f(hour.get("weatherCode")) or 0))
            codes.append(code)
            for field in ("chanceofrain", "chanceofsnow", "chanceofthunder"):
                val = _f(hour.get(field))
                if val is not None:
                    precip_values.append(val)
        daily_out[day_str] = {
            "temp_max": _f(day.get("maxtempC")),
            "temp_min": _f(day.get("mintempC")),
            "precip_prob": min(100.0, max(precip_values)) if precip_values else None,
            "weather_code": _mode_code(codes),
        }

    return {
        "source": "wttr",
        "timezone": tz_name,
        "hourly": hourly_out,
        "daily": daily_out,
        "current": None,
    }
