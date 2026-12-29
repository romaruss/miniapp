import hmac
import os

from fastapi import Header, HTTPException

_APP_KEY = os.getenv("APP_SECRET_KEY", "")


async def api_key_auth(x_api_key: str = Header(default="")) -> None:
    if _APP_KEY and not hmac.compare_digest(x_api_key, _APP_KEY):
        raise HTTPException(status_code=401, detail="API key non valida")
