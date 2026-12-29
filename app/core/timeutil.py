from datetime import date, datetime
from zoneinfo import ZoneInfo

ROME_TZ = ZoneInfo("Europe/Rome")


def now_rome() -> datetime:
    return datetime.now(ROME_TZ)


def today_rome() -> date:
    return now_rome().date()
