import os

from fastapi import APIRouter, Request
from fastapi.responses import RedirectResponse
from fastapi.templating import Jinja2Templates

from system.auth.jwt import decode_token as verify_token
from system.endpoints import LOGIN_URL, public_url

router = APIRouter()

TEMPLATE_DIR = os.path.join(os.path.dirname(__file__), "..", "templates")
templates = Jinja2Templates(directory=TEMPLATE_DIR)

COOKIE_MAX_AGE = 30 * 24 * 60 * 60


@router.get("/")
async def index_page(request: Request):
    user = getattr(request.state, "user", None) or {}
    return templates.TemplateResponse(
        request=request,
        name="index.html",
        context={
            "request": request,
            "username": user.get("name", ""),
            "home_url": public_url("homepage"),
            "is_admin": user.get("role") == "admin",
        },
    )


@router.get("/admin")
async def admin_page(request: Request):
    """캠퍼스 관리 화면 — 관리자 계정만 열 수 있다."""
    user = getattr(request.state, "user", None) or {}
    if user.get("role") != "admin":
        return templates.TemplateResponse(
            request=request,
            name="denied.html",
            context={"request": request},
            status_code=403,
        )
    return templates.TemplateResponse(
        request=request,
        name="admin.html",
        context={"request": request, "username": user.get("name", "")},
    )


@router.get("/api/health")
async def health():
    return {"status": "ok"}


@router.get("/auth/token-login")
async def token_login(token: str):
    payload = verify_token(token)
    if not payload:
        return RedirectResponse(url=LOGIN_URL)

    response = RedirectResponse(url="/")
    response.set_cookie(
        key="session",
        value=token,
        max_age=COOKIE_MAX_AGE,
        httponly=True,
        secure=True,
        samesite="lax",
    )
    return response
