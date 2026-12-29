import json
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from .models import AppSettings


async def get_setting(session: AsyncSession, key: str, default: Any = None) -> Any:
    row = await session.get(AppSettings, key)
    if row is None or row.value is None:
        return default
    try:
        return json.loads(row.value)
    except (ValueError, TypeError):
        return row.value


async def set_setting(session: AsyncSession, key: str, value: Any) -> None:
    row = await session.get(AppSettings, key)
    encoded = json.dumps(value)
    if row is None:
        session.add(AppSettings(key=key, value=encoded))
    else:
        row.value = encoded
        row.updated_at = datetime.now(timezone.utc)
