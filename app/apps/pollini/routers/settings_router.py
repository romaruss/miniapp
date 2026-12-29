import json
from typing import List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import api_key_auth
from app.core.database import get_session
from app.core.models import AppSettings
from app.core.settings_store import set_setting

router = APIRouter(dependencies=[Depends(api_key_auth)])

DEFAULTS = {
    "selected_pollens": [
        "graminacee",
        "betulla",
        "assenzio",
        "ulivo",
        "ambrosia",
        "platano",
        "nocciolo",
        "lanciola",
    ],
    "chart_days": 30,
}


@router.get("/")
async def get_settings(session: AsyncSession = Depends(get_session)):
    result = await session.execute(select(AppSettings))
    rows = {r.key: r.value for r in result.scalars().all()}

    out = dict(DEFAULTS)
    for key in DEFAULTS:
        if key in rows:
            try:
                out[key] = json.loads(rows[key])
            except Exception:
                out[key] = rows[key]
    return out


class SettingsIn(BaseModel):
    selected_pollens: Optional[List[str]] = None
    chart_days: Optional[int] = None


@router.put("/")
async def update_settings(body: SettingsIn, session: AsyncSession = Depends(get_session)):
    if body.selected_pollens is not None:
        await set_setting(session, "selected_pollens", body.selected_pollens)
    if body.chart_days is not None:
        await set_setting(session, "chart_days", body.chart_days)

    await session.commit()
    return {"status": "ok"}
