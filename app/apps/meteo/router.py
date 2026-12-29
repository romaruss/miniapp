from __future__ import annotations

from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import api_key_auth
from app.core.database import get_session
from app.core.settings_store import get_setting, set_setting

from .providers import (
    DEFAULT_SOURCES,
    SOURCE_DESCRIPTIONS,
    SOURCE_KEYS,
    SOURCE_LABELS,
    USER_AGENT,
)
from .service import WeatherUnavailable, geocode, get_weather, reverse_geocode

router = APIRouter(dependencies=[Depends(api_key_auth)])

SETTINGS_KEY = "meteo_settings"
FAVORITES_KEY = "meteo_favorites"
MAX_FAVORITES = 30


async def _get_weather_settings(session: AsyncSession) -> dict[str, bool]:
    stored = await get_setting(session, SETTINGS_KEY, {})
    sources = dict(DEFAULT_SOURCES)
    if isinstance(stored, dict) and isinstance(stored.get("sources"), dict):
        for key in SOURCE_KEYS:
            if key in stored["sources"]:
                sources[key] = bool(stored["sources"][key])
    return sources


def _settings_payload(sources: dict[str, bool]) -> dict:
    return {
        "sources": {key: bool(sources.get(key, False)) for key in SOURCE_KEYS},
        "providers": [
            {
                "key": key,
                "label": SOURCE_LABELS[key],
                "description": SOURCE_DESCRIPTIONS[key],
                "enabled": bool(sources.get(key, False)),
            }
            for key in SOURCE_KEYS
        ],
    }


@router.get("/weather")
async def weather(
    lat: float = Query(..., ge=-90, le=90),
    lon: float = Query(..., ge=-180, le=180),
    tz: Optional[str] = Query(default=None),
    name: Optional[str] = Query(default=None),
    refresh: bool = Query(default=False),
    session: AsyncSession = Depends(get_session),
):
    sources = await _get_weather_settings(session)
    if not any(sources.values()):
        raise HTTPException(
            status_code=400,
            detail="Nessuna fonte meteo attiva: abilita almeno una fonte nelle impostazioni.",
        )
    try:
        data = await get_weather(
            lat, lon, tz, sources, name=name, force=refresh
        )
    except WeatherUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    return data


@router.get("/geocode")
async def geocode_endpoint(
    q: str = Query(..., min_length=2, max_length=120),
):
    try:
        return await geocode(q)
    except Exception as exc:
        raise HTTPException(
            status_code=502, detail=f"Ricerca località non disponibile: {exc}"
        )


@router.get("/reverse")
async def reverse_endpoint(
    lat: float = Query(..., ge=-90, le=90),
    lon: float = Query(..., ge=-180, le=180),
):
    return await reverse_geocode(lat, lon)


@router.get("/locate")
async def locate_by_ip():
    """Fallback when browser geolocation is denied/unavailable (HTTPS required)."""
    try:
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get("https://ipwho.is/", headers=headers)
            resp.raise_for_status()
            data = resp.json()
        if not data.get("success", True):
            raise ValueError(data.get("message") or "localizzazione IP non riuscita")
        lat = data.get("latitude")
        lon = data.get("longitude")
        if lat is None or lon is None:
            raise ValueError("coordinate mancanti")
        tz = data.get("timezone")
        tz_id = tz.get("id") if isinstance(tz, dict) else tz
        return {
            "name": data.get("city") or data.get("region") or data.get("country") or "Posizione approssimativa",
            "lat": float(lat),
            "lon": float(lon),
            "country": data.get("country"),
            "admin1": data.get("region"),
            "timezone": tz_id,
            "approximate": True,
        }
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail=f"Posizione approssimativa non disponibile: {exc}",
        )


@router.get("/settings")
async def get_meteo_settings(session: AsyncSession = Depends(get_session)):
    sources = await _get_weather_settings(session)
    return _settings_payload(sources)


class SourcesIn(BaseModel):
    sources: dict[str, bool]


@router.put("/settings")
async def update_meteo_settings(
    body: SourcesIn, session: AsyncSession = Depends(get_session)
):
    current = await _get_weather_settings(session)
    updated = dict(current)
    for key, value in body.sources.items():
        if key in SOURCE_KEYS:
            updated[key] = bool(value)
    if not any(updated.values()):
        raise HTTPException(
            status_code=400,
            detail="Deve rimanere attiva almeno una fonte meteo.",
        )
    await set_setting(session, SETTINGS_KEY, {"sources": updated})
    await session.commit()
    return _settings_payload(updated)


class FavoriteIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    country: Optional[str] = Field(default=None, max_length=120)
    admin1: Optional[str] = Field(default=None, max_length=120)
    timezone: Optional[str] = Field(default=None, max_length=80)


def _favorite_id(lat: float, lon: float) -> str:
    return f"{lat:.4f},{lon:.4f}"


async def _get_favorites(session: AsyncSession) -> list[dict]:
    stored = await get_setting(session, FAVORITES_KEY, [])
    if not isinstance(stored, list):
        return []
    favorites = []
    for item in stored:
        if not isinstance(item, dict):
            continue
        if "lat" not in item or "lon" not in item or "name" not in item:
            continue
        favorites.append(
            {
                "id": item.get("id") or _favorite_id(float(item["lat"]), float(item["lon"])),
                "name": str(item["name"]),
                "lat": float(item["lat"]),
                "lon": float(item["lon"]),
                "country": item.get("country"),
                "admin1": item.get("admin1"),
                "timezone": item.get("timezone"),
            }
        )
    return favorites


@router.get("/favorites")
async def list_favorites(session: AsyncSession = Depends(get_session)):
    return await _get_favorites(session)


@router.post("/favorites")
async def add_favorite(
    body: FavoriteIn, session: AsyncSession = Depends(get_session)
):
    favorites = await _get_favorites(session)
    fav_id = _favorite_id(body.lat, body.lon)
    favorite = {
        "id": fav_id,
        "name": body.name.strip(),
        "lat": body.lat,
        "lon": body.lon,
        "country": body.country,
        "admin1": body.admin1,
        "timezone": body.timezone,
    }
    existing_idx = next(
        (i for i, item in enumerate(favorites) if item["id"] == fav_id), None
    )
    if existing_idx is not None:
        favorites[existing_idx] = favorite
    else:
        if len(favorites) >= MAX_FAVORITES:
            raise HTTPException(
                status_code=400,
                detail=f"Limite di {MAX_FAVORITES} preferiti raggiunto.",
            )
        favorites.append(favorite)

    await set_setting(session, FAVORITES_KEY, favorites)
    await session.commit()
    return favorites


@router.delete("/favorites/{fav_id}")
async def remove_favorite(
    fav_id: str, session: AsyncSession = Depends(get_session)
):
    favorites = await _get_favorites(session)
    filtered = [item for item in favorites if item["id"] != fav_id]
    await set_setting(session, FAVORITES_KEY, filtered)
    await session.commit()
    return filtered
