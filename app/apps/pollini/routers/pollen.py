from datetime import date, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import distinct, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.apps.pollini.scraper import MANUAL_TYPES, POLLEN_LABELS, fetch_pollen_data
from app.core.auth import api_key_auth
from app.core.database import get_session
from app.core.models import PollenReading
from app.core.timeutil import today_rome

router = APIRouter(dependencies=[Depends(api_key_auth)])


@router.get("/")
async def list_pollen(
    from_date: Optional[date] = Query(default=None),
    to_date: Optional[date] = Query(default=None),
    pollen_types: Optional[str] = Query(default=None),
    session: AsyncSession = Depends(get_session),
):
    if not from_date:
        from_date = today_rome() - timedelta(days=30)
    if not to_date:
        to_date = today_rome() + timedelta(days=3)

    stmt = select(PollenReading).where(
        PollenReading.date >= from_date,
        PollenReading.date <= to_date,
    )
    if pollen_types:
        types = [t.strip() for t in pollen_types.split(",")]
        stmt = stmt.where(PollenReading.pollen_type.in_(types))

    stmt = stmt.order_by(PollenReading.date, PollenReading.pollen_type)
    result = await session.execute(stmt)
    readings = result.scalars().all()

    return [
        {
            "date": r.date.isoformat(),
            "pollen_type": r.pollen_type,
            "value_raw": r.value_raw,
            "level": r.level,
            "level_text": r.level_text,
            "is_forecast": r.is_forecast,
        }
        for r in readings
    ]


@router.post("/refresh")
async def refresh():
    await fetch_pollen_data()
    return {"status": "ok", "message": "Dati aggiornati"}


@router.get("/types")
async def pollen_types(session: AsyncSession = Depends(get_session)):
    stmt = select(distinct(PollenReading.pollen_type))
    result = await session.execute(stmt)
    db_types = set(result.scalars().all())

    return [
        {
            "key": key,
            "label": label,
            "manual": key in MANUAL_TYPES,
            "has_data": key in db_types,
        }
        for key, label in POLLEN_LABELS.items()
    ]


@router.get("/labels")
async def pollen_labels():
    return POLLEN_LABELS
