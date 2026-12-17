from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings
from app.api.routes import router
from app.api.planner import router as planner_router
from app.api.master_data import router as master_data_router
from app.api.resources import router as resources_router
from app.api.reports import router as reports_router
from app.api.exports import router as exports_router
from app.api.bench import router as bench_router
from app.db import Base, engine
import app.models

@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)  # Alembic migrations are the production path.
    yield

app = FastAPI(title="Resource360 API", version="0.1.0", description="Resource capacity, allocation and utilization management", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins.split(','), allow_credentials=True, allow_methods=['*'], allow_headers=['*'])
app.include_router(router)
app.include_router(planner_router)
app.include_router(master_data_router)
app.include_router(resources_router)
app.include_router(reports_router)
app.include_router(exports_router)
app.include_router(bench_router)

# ---- Built frontend (production) ----
# On Azure App Service the deploy pipeline copies the React build (frontend/dist) into backend/static, so one site
# serves both the UI and the API on the same URL. Locally there is no backend/static and the Vite dev server serves
# the UI as before. Registered last, so every /api route (and /docs, /openapi.json) is matched first.
STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
if (STATIC_DIR / "index.html").is_file():
    @app.get("/{path:path}", include_in_schema=False)
    def frontend(path: str):
        if path == "api" or path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")
        file = (STATIC_DIR / path).resolve()
        if path and file.is_file() and file.is_relative_to(STATIC_DIR):
            return FileResponse(file)
        return FileResponse(STATIC_DIR / "index.html")  # client-side pages all load the single-page app
