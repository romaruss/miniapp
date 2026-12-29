import logging
from datetime import date, datetime, timezone

import httpx
from sqlalchemy import select

from app.core.database import AsyncSessionLocal
from app.core.models import PollenReading
from app.core.timeutil import today_rome

logger = logging.getLogger(__name__)

RIVOLI_LAT = 45.0714
RIVOLI_LON = 7.5178

OPEN_METEO_AIR_QUALITY_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"

# OpenMeteo variable → internal pollen key
POLLEN_VARS: dict[str, str] = {
    "alder_pollen": "ontano",
    "birch_pollen": "betulla",
    "grass_pollen": "graminacee",
    "mugwort_pollen": "assenzio",
    "olive_pollen": "ulivo",
    "ragweed_pollen": "ambrosia",
}

# All supported pollen types (including manual ones without API data)
POLLEN_LABELS: dict[str, str] = {
    "graminacee": "Graminacee",
    "betulla": "Betulla",
    "assenzio": "Assenzio selvatico",
    "ulivo": "Ulivo",
    "ambrosia": "Ambrosia",
    "ontano": "Ontano",
    # Manual types — no automated data source
    "platano": "Platano",
    "nocciolo": "Nocciolo",
    "lanciola": "Lanciola",
}

# These types have no automated data; they must be entered manually
MANUAL_TYPES: frozenset[str] = frozenset({"platano", "nocciolo", "lanciola"})

# EAN thresholds (grains/m³): value < thresholds[level] → that level
# 0=assente, 1=molto basso, 2=basso, 3=medio, 4=alto, 5=molto alto
THRESHOLDS: dict[str, list[float]] = {
    "ontano": [1, 15, 90, 1500, 5000],
    "betulla": [1, 15, 90, 1500, 5000],
    "graminacee": [1, 10, 50, 200, 500],
    "assenzio": [1, 10, 30, 100, 300],
    "ulivo": [1, 10, 50, 200, 500],
    "ambrosia": [1, 10, 30, 100, 300],
}

LEVEL_NAMES = ["assente", "molto basso", "basso", "medio", "alto", "molto alto"]


def value_to_level(value: float | None, pollen_type: str) -> int:
    if value is None or value < 0:
        return 0
    thresholds = THRESHOLDS.get(pollen_type, [1, 10, 50, 200, 500])
    for level, threshold in enumerate(thresholds):
        if value < threshold:
            return level
    return 5


async def fetch_pollen_data() -> None:
    logger.info("Fetching pollen data from OpenMeteo…")
    params = {
        "latitude": RIVOLI_LAT,
        "longitude": RIVOLI_LON,
        "hourly": ",".join(POLLEN_VARS.keys()),
        "past_days": 7,
        "forecast_days": 3,
        "timezone": "Europe/Rome",
    }

    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.get(OPEN_METEO_AIR_QUALITY_URL, params=params)
        resp.raise_for_status()
        data = resp.json()

    hourly = data.get("hourly") or {}
    times: list[str] = hourly.get("time") or []
    if not times:
        logger.warning("OpenMeteo returned no pollen timestamps")
        return

    # Aggregate hourly → daily maximum per pollen type
    daily: dict[str, dict[str, list[float]]] = {}
    for i, ts in enumerate(times):
        day_str = ts[:10]
        day_bucket = daily.setdefault(day_str, {})
        for var, pollen_name in POLLEN_VARS.items():
            raw = hourly.get(var) or []
            val = raw[i] if i < len(raw) else None
            if val is not None and val >= 0:
                day_bucket.setdefault(pollen_name, []).append(val)

    today = today_rome()
    async with AsyncSessionLocal() as session:
        for day_str, pollens in daily.items():
            day = date.fromisoformat(day_str)
            is_forecast = day > today
            for pollen_name, values in pollens.items():
                if not values:
                    continue
                max_val = max(values)
                level = value_to_level(max_val, pollen_name)
                stmt = select(PollenReading).where(
                    PollenReading.date == day,
                    PollenReading.pollen_type == pollen_name,
                )
                result = await session.execute(stmt)
                existing = result.scalar_one_or_none()
                if existing:
                    existing.value_raw = max_val
                    existing.level = level
                    existing.level_text = LEVEL_NAMES[level]
                    existing.is_forecast = is_forecast
                    existing.updated_at = datetime.now(timezone.utc)
                else:
                    session.add(
                        PollenReading(
                            date=day,
                            pollen_type=pollen_name,
                            value_raw=max_val,
                            level=level,
                            level_text=LEVEL_NAMES[level],
                            is_forecast=is_forecast,
                        )
                    )
        await session.commit()
    logger.info("Pollen data updated successfully.")
