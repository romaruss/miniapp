from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import api_key_auth
from app.core.database import get_session
from app.core.models import DiaryEntry
from app.core.timeutil import today_rome

router = APIRouter(dependencies=[Depends(api_key_auth)])


class DiaryIn(BaseModel):
    date: date
    allergy_level: Optional[int] = Field(default=None, ge=1, le=5)
    antihistamine: Optional[bool] = None
    notes: Optional[str] = None


@router.get("/")
async def list_diary(
    from_date: Optional[date] = None,
    to_date: Optional[date] = None,
    session: AsyncSession = Depends(get_session),
):
    if not from_date:
        from_date = today_rome() - timedelta(days=90)
    if not to_date:
        to_date = today_rome()

    stmt = (
        select(DiaryEntry)
        .where(DiaryEntry.date >= from_date, DiaryEntry.date <= to_date)
        .order_by(DiaryEntry.date)
    )
    result = await session.execute(stmt)
    entries = result.scalars().all()

    return [
        {
            "date": e.date.isoformat(),
            "allergy_level": e.allergy_level,
            "antihistamine": e.antihistamine,
            "notes": e.notes,
        }
        for e in entries
    ]


@router.post("/")
async def save_diary(body: DiaryIn, session: AsyncSession = Depends(get_session)):
    stmt = select(DiaryEntry).where(DiaryEntry.date == body.date)
    result = await session.execute(stmt)
    existing = result.scalar_one_or_none()

    if existing:
        if body.allergy_level is not None:
            existing.allergy_level = body.allergy_level
        if body.antihistamine is not None:
            existing.antihistamine = body.antihistamine
        if body.notes is not None:
            existing.notes = body.notes
        existing.updated_at = datetime.now(timezone.utc)
    else:
        session.add(
            DiaryEntry(
                date=body.date,
                allergy_level=body.allergy_level,
                antihistamine=body.antihistamine,
                notes=body.notes,
            )
        )

    await session.commit()
    return {"status": "ok"}


@router.get("/{date_str}")
async def get_diary_entry(date_str: str, session: AsyncSession = Depends(get_session)):
    try:
        d = date.fromisoformat(date_str)
    except ValueError:
        raise HTTPException(status_code=400, detail="Formato data non valido")

    stmt = select(DiaryEntry).where(DiaryEntry.date == d)
    result = await session.execute(stmt)
    entry = result.scalar_one_or_none()

    if not entry:
        return {"date": date_str, "allergy_level": None, "antihistamine": False, "notes": None}

    return {
        "date": entry.date.isoformat(),
        "allergy_level": entry.allergy_level,
        "antihistamine": entry.antihistamine,
        "notes": entry.notes,
    }
