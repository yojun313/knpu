"""CAMPUS — 경찰대학 캠퍼스를 3D로 걸어 다니는 구성원용 공간."""

import os
import sys
import traceback

_REPO_ROOT = os.path.dirname(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
)
if _REPO_ROOT not in sys.path:
    sys.path.insert(0, _REPO_ROOT)

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app.routes.config_routes import router as config_router
from app.routes.page_routes import router as page_router
from app.routes.world_routes import router as world_router
from app.routes.world_routes import start as start_world
from system.auth.middleware import AuthMiddleware
from system.notify.discord import notify_discord
from system.shared_ui import mount_shared_ui

app = FastAPI(title="KNPU FPEI Campus", docs_url=None, redoc_url=None, openapi_url=None)

# 로그인한 구성원만 들어올 수 있다(페이지·API·웹소켓 모두). 정적 파일도 예외로 두지 않는다.
app.add_middleware(AuthMiddleware)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    tb = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    print(f"[CAMPUS] Exception at {request.url.path}:\n{tb}")
    notify_discord(
        "system_error",
        f"[CAMPUS] {request.method} {request.url.path}\n```py\n{tb[-1500:]}\n```",
    )
    return JSONResponse(
        status_code=500,
        content={"status": "error", "message": str(exc), "path": request.url.path},
    )


class _Static(StaticFiles):
    """지도 데이터를 고치면 바로 반영되도록 매번 변경 여부를 확인하게 한다."""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["cache-control"] = "no-cache"
        return response


STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
app.mount("/static", _Static(directory=STATIC_DIR), name="static")

mount_shared_ui(app, app_name="CAMPUS", theme_color="#0B1226", chatbot=None)

app.include_router(page_router, tags=["Pages"])
app.include_router(world_router)
app.include_router(config_router)


@app.on_event("startup")
async def on_startup():
    start_world()


print("Campus server is running...")
