import logging
from contextlib import asynccontextmanager
from pathlib import Path

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.apps.meteo.router import router as meteo_router
from app.apps.pollini.routers import diary, homeassistant, pollen, settings_router
from app.apps.pollini.scraper import fetch_pollen_data
from app.core.database import create_tables

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).parent
POLLINI_STATIC = BASE_DIR / "apps" / "pollini" / "static"
METEO_STATIC = BASE_DIR / "apps" / "meteo" / "static"
ROOT_STATIC = BASE_DIR / "static"

scheduler = AsyncIOScheduler(timezone="Europe/Rome")


@asynccontextmanager
async def lifespan(app: FastAPI):
    await create_tables()
    try:
        await fetch_pollen_data()
    except Exception as exc:
        logger.warning("Initial pollen fetch failed: %s", exc)
    scheduler.add_job(
        fetch_pollen_data,
        "cron",
        hour=7,
        minute=30,
        id="daily_fetch",
        replace_existing=True,
    )
    scheduler.start()
    yield
    scheduler.shutdown()


app = FastAPI(title="Miniapp", lifespan=lifespan)


# ── Pollini Tracker ────────────────────────────────────────────────────
app.include_router(pollen.router, prefix="/pollini/api/pollen", tags=["pollini"])
app.include_router(diary.router, prefix="/pollini/api/diary", tags=["pollini"])
app.include_router(
    settings_router.router, prefix="/pollini/api/settings", tags=["pollini"]
)
app.include_router(
    homeassistant.router, prefix="/pollini/api/ha", tags=["pollini"]
)
app.mount("/pollini/static", StaticFiles(directory=str(POLLINI_STATIC)), name="pollini-static")


@app.get("/pollini", include_in_schema=False)
@app.get("/pollini/", include_in_schema=False)
async def pollini_index():
    return FileResponse(str(POLLINI_STATIC / "index.html"))


@app.get("/pollini/quick", include_in_schema=False)
@app.get("/pollini/quick/", include_in_schema=False)
async def pollini_quick():
    return FileResponse(str(POLLINI_STATIC / "quick.html"))


# ── Meteo ──────────────────────────────────────────────────────────────
app.include_router(meteo_router, prefix="/meteo/api", tags=["meteo"])
app.mount("/meteo/static", StaticFiles(directory=str(METEO_STATIC)), name="meteo-static")


@app.get("/meteo", include_in_schema=False)
@app.get("/meteo/", include_in_schema=False)
async def meteo_index():
    return FileResponse(str(METEO_STATIC / "index.html"))


@app.get("/meteo/widget", include_in_schema=False)
@app.get("/meteo/widget/", include_in_schema=False)
async def meteo_widget():
    return FileResponse(str(METEO_STATIC / "widget.html"))


@app.get("/meteo/sw.js", include_in_schema=False)
async def meteo_service_worker():
    return FileResponse(
        str(METEO_STATIC / "sw.js"),
        media_type="application/javascript",
        headers={
            "Service-Worker-Allowed": "/meteo/",
            "Cache-Control": "no-cache",
        },
    )


# ── Landing & health ───────────────────────────────────────────────────
@app.get("/", include_in_schema=False)
async def index():
    return FileResponse(str(ROOT_STATIC / "index.html"))


@app.get("/health")
async def health():
    return {"status": "ok", "apps": ["pollini", "meteo"]}
