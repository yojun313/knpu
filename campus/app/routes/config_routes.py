"""캠퍼스 설정 — 관리자가 화면에서 고치는 값(건물 이름·층수·외벽, 추가 건물, 지붕, 장소, 전체 설정).

지도에서 만든 기본 데이터(world.json)는 그대로 두고, 여기 저장한 값을 브라우저가 그 위에 덧씌운다.
저장 위치는 관리자 설정 컬렉션의 문서 하나(_id="campus_config")이고, 읽기는 구성원 누구나, 쓰기는 관리자만 한다.
"""

import math
import re
import time

from fastapi import APIRouter, HTTPException, Request

router = APIRouter()

_DOC_ID = "campus_config"
_CACHE_S = 5.0
_cache: tuple[float, dict] | None = None

STYLES = (
    "beige", "pink", "panel", "white", "whiteslit", "whiteband", "ivory", "tan", "blank", "blueglass", "service", "apart",
)  # fmt: skip
SEASONS = ("auto", "spring", "summer", "autumn", "winter")
LIMIT = 900  # 좌표 한계(m)

DEFAULT = {
    "settings": {
        "welcome": "",
        "time": "real",  # real | fixed
        "hour": 14,
        "season": "auto",
        "walk_speed": 5.2,
        "run_speed": 11.5,
        "chat": True,
        "spawn": None,
    },
    "buildings": {},
    "added": [],
    "areas": {},
    "canopies": None,
    "helipads": None,
    "places": [],
    "markers": None,
}


def _collection():
    from system.db import admin_settings_db  # 지연 import

    return admin_settings_db


def _num(v, lo, hi, default=None):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return min(hi, max(lo, f)) if math.isfinite(f) else default


def _text(v, n=40) -> str:
    return re.sub(r"\s+", " ", str(v or "")).strip()[:n]


def _point(p):
    if not isinstance(p, (list, tuple)) or len(p) != 2:
        return None
    x, z = _num(p[0], -LIMIT, LIMIT), _num(p[1], -LIMIT, LIMIT)
    return None if x is None or z is None else [round(x, 1), round(z, 1)]


def _poly(pts, lo=3, hi=40):
    out = [q for q in (_point(p) for p in (pts if isinstance(pts, list) else [])) if q]
    return out if lo <= len(out) <= hi else None


def _building(raw: dict) -> dict:
    """건물 하나에 덮어쓸 값. 빈 값은 '기본값 그대로'라는 뜻이므로 넣지 않는다."""
    out: dict = {}
    if not isinstance(raw, dict):
        return out
    if "name" in raw:
        out["name"] = _text(raw["name"])
    if raw.get("levels") not in (None, ""):
        out["levels"] = int(_num(raw["levels"], 1, 60, 1))
    if raw.get("fh") not in (None, ""):
        out["fh"] = round(_num(raw["fh"], 2.2, 12, 3.9), 2)
    if raw.get("height") not in (None, ""):
        out["height"] = round(_num(raw["height"], 1, 300, 10), 1)
    if raw.get("style") in STYLES:
        out["style"] = raw["style"]
    for key in ("frame", "colonnade", "hidden", "nosign"):
        if key in raw:
            out[key] = bool(raw[key])
    return out


def clean(raw: dict) -> dict:
    """받은 설정을 허용된 항목 · 범위로 다듬는다(모르는 항목은 버린다)."""
    raw = raw if isinstance(raw, dict) else {}
    s_in = raw.get("settings") if isinstance(raw.get("settings"), dict) else {}
    d = DEFAULT["settings"]
    settings = {
        "welcome": _text(s_in.get("welcome"), 200),
        "time": "fixed" if s_in.get("time") == "fixed" else "real",
        "hour": round(_num(s_in.get("hour"), 0, 23.99, d["hour"]), 2),
        "season": s_in.get("season") if s_in.get("season") in SEASONS else "auto",
        "walk_speed": round(_num(s_in.get("walk_speed"), 1, 20, d["walk_speed"]), 1),
        "run_speed": round(_num(s_in.get("run_speed"), 2, 40, d["run_speed"]), 1),
        "chat": bool(s_in.get("chat", True)),
        "spawn": _point(s_in.get("spawn")),
    }
    buildings = {}
    for key, value in (
        (raw.get("buildings") or {}).items()
        if isinstance(raw.get("buildings"), dict)
        else []
    ):
        if re.fullmatch(r"\d{1,12}", str(key)):
            item = _building(value)
            if item:
                buildings[str(key)] = item
    added = []
    for i, a in enumerate(
        raw.get("added") if isinstance(raw.get("added"), list) else []
    ):
        pts = _poly(a.get("pts") if isinstance(a, dict) else None)
        if not pts or len(added) >= 80:
            continue
        item = _building(a)
        item.pop("hidden", None)
        added.append(
            {
                "id": 8_000_000 + i,
                "name": item.get("name", ""),
                "style": item.get("style", "beige"),
                "levels": item.get("levels", 3),
                "fh": item.get("fh", 3.9),
                **{
                    k: item[k]
                    for k in ("height", "frame", "colonnade", "nosign")
                    if k in item
                },
                "pts": pts,
            }
        )
    areas = {}
    for key, value in (
        (raw.get("areas") or {}).items() if isinstance(raw.get("areas"), dict) else []
    ):
        if re.fullmatch(r"\d{1,4}", str(key)) and isinstance(value, dict):
            areas[str(key)] = {"name": _text(value.get("name"))}

    def canopy_list(v):
        if not isinstance(v, list):
            return None
        out = []
        for c in v[:120]:
            pts = _poly(c.get("pts") if isinstance(c, dict) else None, 4, 4)
            if pts:
                out.append(
                    {
                        "pts": pts,
                        "h": round(_num(c.get("h"), 2.5, 30, 5.5), 1),
                        "solar": bool(c.get("solar", True)),
                    }
                )
        return out

    helipads = None
    if isinstance(raw.get("helipads"), list):
        helipads = [q for q in (_point(p) for p in raw["helipads"][:20]) if q]
    places = []
    for p in raw.get("places") if isinstance(raw.get("places"), list) else []:
        if (
            isinstance(p, dict)
            and _text(p.get("name"))
            and _point([p.get("x"), p.get("z")])
            and len(places) < 60
        ):
            x, z = _point([p.get("x"), p.get("z")])
            places.append({"name": _text(p["name"]), "x": x, "z": z})
    markers = None
    if isinstance(raw.get("markers"), list):
        markers = []
        for m in raw["markers"][:30]:
            if (
                isinstance(m, dict)
                and _text(m.get("title"), 60)
                and _num(m.get("building"), 0, 1e12) is not None
            ):
                markers.append(
                    {
                        "building": int(_num(m["building"], 0, 1e12)),
                        "title": _text(m["title"], 60),
                        "sub": _text(m.get("sub"), 60),
                        "floor": int(_num(m.get("floor"), 1, 60, 1)),
                    }
                )
    return {
        "markers": markers,
        "settings": settings,
        "buildings": buildings,
        "added": added,
        "areas": areas,
        "canopies": canopy_list(raw.get("canopies")),
        "helipads": helipads,
        "places": places,
    }


def get() -> dict:
    global _cache
    if _cache and time.monotonic() - _cache[0] < _CACHE_S:
        return _cache[1]
    try:
        doc = _collection().find_one({"_id": _DOC_ID}) or {}
        value = clean(doc.get("config") or {})
        value["updated_at"] = doc.get("updated_at")
        value["updated_by"] = doc.get("updated_by")
    except Exception:
        # DB를 못 읽어도 캠퍼스는 기본 모습으로 열려야 한다
        value = clean({})
    _cache = (time.monotonic(), value)
    return value


def is_admin(request: Request) -> bool:
    user = getattr(request.state, "user", None) or {}
    return user.get("role") == "admin"


@router.get("/api/config")
async def read_config(request: Request):
    return {**get(), "admin": is_admin(request)}


@router.put("/api/admin/config")
async def write_config(request: Request):
    global _cache
    if not is_admin(request):
        raise HTTPException(403, "관리자만 설정을 바꿀 수 있습니다.")
    body = await request.json()
    value = clean(body)
    user = request.state.user
    _collection().update_one(
        {"_id": _DOC_ID},
        {
            "$set": {
                "config": value,
                "updated_at": int(time.time()),
                "updated_by": user.get("name"),
            }
        },
        upsert=True,
    )
    _cache = None
    return {"ok": True, **get()}


@router.delete("/api/admin/config")
async def reset_config(request: Request):
    global _cache
    if not is_admin(request):
        raise HTTPException(403, "관리자만 설정을 바꿀 수 있습니다.")
    _collection().delete_one({"_id": _DOC_ID})
    _cache = None
    return {"ok": True, **get()}
