import json
from datetime import date, timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import api_key_auth
from app.core.database import get_session
from app.core.models import AppSettings, PollenReading
from app.core.timeutil import today_rome

router = APIRouter(dependencies=[Depends(api_key_auth)])

_COLOR_MAP = {0: "green", 1: "green", 2: "green", 3: "yellow", 4: "red", 5: "red"}
_MSG = {
    "green": "Pollini bassi — buona giornata",
    "yellow": "Pollini medi — attenzione",
    "red": "Pollini alti — rischio elevato",
    "unknown": "Dati non disponibili",
}


def _day_color(readings: list[PollenReading]) -> str:
    if not readings:
        return "unknown"
    levels = [r.level for r in readings if r.level is not None]
    if not levels:
        return "unknown"
    mx = max(levels)
    return _COLOR_MAP.get(mx, "red")


def _day_detail(readings: list[PollenReading]) -> dict:
    return {
        r.pollen_type: {
            "level": r.level,
            "level_text": r.level_text,
            "value_raw": r.value_raw,
            "is_forecast": r.is_forecast,
        }
        for r in readings
    }


async def _get_selected(session: AsyncSession) -> list[str]:
    row = await session.get(AppSettings, "selected_pollens")
    if row and row.value:
        try:
            return json.loads(row.value)
        except Exception:
            pass
    return ["graminacee", "betulla", "assenzio", "ulivo", "ambrosia"]


# ── /pollini/api/ha/status  (window -3 / +1 days, for HA sensor) ──────
@router.get("/status")
async def ha_status(session: AsyncSession = Depends(get_session)):
    selected = await _get_selected(session)
    today = today_rome()
    from_date = today - timedelta(days=3)
    to_date = today + timedelta(days=1)

    stmt = select(PollenReading).where(
        PollenReading.date >= from_date,
        PollenReading.date <= to_date,
        PollenReading.pollen_type.in_(selected),
    )
    result = await session.execute(stmt)
    readings = result.scalars().all()

    if not readings:
        return {
            "status": "unknown",
            "color": "grey",
            "message": _MSG["unknown"],
            "max_level": None,
            "selected_pollens": selected,
            "period": {"from": from_date.isoformat(), "to": to_date.isoformat()},
        }

    max_level = max((r.level for r in readings if r.level is not None), default=0)
    color = _COLOR_MAP.get(max_level, "red")

    detail: dict = {}
    for r in readings:
        detail.setdefault(r.date.isoformat(), {})[r.pollen_type] = {
            "level": r.level,
            "level_text": r.level_text,
            "value_raw": r.value_raw,
            "is_forecast": r.is_forecast,
        }

    return {
        "status": color,
        "color": color,
        "message": _MSG.get(color, ""),
        "max_level": max_level,
        "selected_pollens": selected,
        "period": {"from": from_date.isoformat(), "to": to_date.isoformat()},
        "detail": detail,
    }


# ── /pollini/api/ha/daily-status  (ieri / oggi / domani, for quick page) ──
@router.get("/daily-status")
async def ha_daily_status(session: AsyncSession = Depends(get_session)):
    selected = await _get_selected(session)
    today = today_rome()
    yesterday = today - timedelta(days=1)
    tomorrow = today + timedelta(days=1)

    stmt = select(PollenReading).where(
        PollenReading.date >= yesterday,
        PollenReading.date <= tomorrow,
        PollenReading.pollen_type.in_(selected),
    )
    result = await session.execute(stmt)
    all_readings = result.scalars().all()

    by_day: dict[date, list[PollenReading]] = {yesterday: [], today: [], tomorrow: []}
    for r in all_readings:
        if r.date in by_day:
            by_day[r.date].append(r)

    def day_info(d: date, label: str) -> dict:
        readings = by_day[d]
        color = _day_color(readings)
        max_lv = max((r.level for r in readings if r.level is not None), default=None)
        return {
            "date": d.isoformat(),
            "label": label,
            "color": color,
            "max_level": max_lv,
            "data": _day_detail(readings),
        }

    days = [
        day_info(yesterday, "Ieri"),
        day_info(today, "Oggi"),
        day_info(tomorrow, "Domani"),
    ]

    colors = [d["color"] for d in days if d["color"] != "unknown"]
    order = {"red": 2, "yellow": 1, "green": 0}
    overall = max(colors, key=lambda c: order.get(c, -1)) if colors else "unknown"

    return {
        "overall": overall,
        "overall_message": _MSG.get(overall, ""),
        "days": days,
        "selected_pollens": selected,
    }
