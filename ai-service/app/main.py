from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI

load_dotenv(Path(__file__).resolve().parents[1] / ".env")

from .db import connection  # noqa: E402
from .routers.assistant import router as assistant_router  # noqa: E402
from .routers.recommendations import router as recommendations_router  # noqa: E402
from .routers.slots import router as slots_router  # noqa: E402

app = FastAPI(title="MediSlot AI Service", version="1.0.0")
app.include_router(recommendations_router)
app.include_router(slots_router)
app.include_router(assistant_router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready")
def readiness() -> dict[str, str]:
    with connection() as conn:
        conn.execute("SELECT 1")
    return {"status": "ok", "database": "connected"}
