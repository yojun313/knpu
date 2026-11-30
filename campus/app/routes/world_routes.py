"""접속자 위치 공유와 채팅(웹소켓).

상태는 모두 이 프로세스의 메모리에만 둔다(DB에 쓰지 않는다). 서버를 다시 시작하면 채팅 기록은 사라진다.
웹소켓 인증은 AuthMiddleware 가 세션 쿠키로 처리하므로, 여기까지 온 연결은 로그인한 구성원이다.

보내는 쪽 → 서버   {"t":"s","x","y","z","r","a"}  내 위치(초당 10번 이하) · r=바라보는 방향 · a=동작
                   {"t":"c","m"}  채팅 · {"t":"p","color","style"}  아바타 · {"t":"e","k"}  감정 표현
서버 → 모두        {"t":"hello"} 접속 직후 한 번 · {"t":"u","s":[[id,x,y,z,r,a],…]} 바뀐 위치(초당 10번)
                   {"t":"j"} 입장 · {"t":"l"} 퇴장 · {"t":"c"} 채팅 · {"t":"p"} 아바타 변경 · {"t":"e"} 감정 표현
"""

import asyncio
import json
import logging
import math
import re
import time
from collections import deque
from pathlib import Path

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect

logger = logging.getLogger(__name__)
router = APIRouter()

TICK_S = 0.1
MAX_PLAYERS = 120
MAX_CHAT = 300
CHAT_KEEP = 60
CHAT_LIMIT = (6, 8.0)  # 8초에 6번
EMOTES = ("wave", "cheer", "sit", "clap", "heart")
STYLES = ("cadet", "casual", "sport", "coat")
_COLOR_RX = re.compile(r"^#[0-9a-fA-F]{6}$")

_world = json.loads(
    (Path(__file__).resolve().parents[1] / "static" / "data" / "world.json").read_text(
        encoding="utf-8"
    )
)
HX, HZ = _world["terrain"]["hx"], _world["terrain"]["hz"]
SPAWN = _world["spawn"]


class Player:
    __slots__ = (
        "id",
        "uid",
        "name",
        "ws",
        "color",
        "style",
        "x",
        "y",
        "z",
        "r",
        "a",
        "dirty",
        "chat_at",
    )

    def __init__(self, pid: int, uid: str, name: str, ws: WebSocket):
        self.id, self.uid, self.name, self.ws = pid, uid, name, ws
        self.color, self.style = "#3b6fd4", "cadet"
        self.x, self.y, self.z, self.r, self.a = (
            float(SPAWN[0]),
            0.0,
            float(SPAWN[1]),
            0.0,
            0,
        )
        self.dirty = False
        self.chat_at: deque = deque(maxlen=CHAT_LIMIT[0])

    def public(self) -> dict:
        return {
            "id": self.id, "name": self.name, "color": self.color, "style": self.style,
            "x": round(self.x, 2), "y": round(self.y, 2), "z": round(self.z, 2),
            "r": round(self.r, 2), "a": self.a,
        }  # fmt: skip


players: dict[int, Player] = {}
chat_log: deque = deque(maxlen=CHAT_KEEP)
_next_id = 0
_task: asyncio.Task | None = None


def _num(v, lo: float, hi: float, default: float = 0.0) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return min(hi, max(lo, f)) if math.isfinite(f) else default


async def _send(p: Player, text: str) -> None:
    try:
        await p.ws.send_text(text)
    except Exception:
        pass  # 끊긴 연결은 받는 쪽 루프가 정리한다


async def broadcast(message: dict, skip: int | None = None) -> None:
    text = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
    await asyncio.gather(
        *[_send(p, text) for p in list(players.values()) if p.id != skip]
    )


async def _tick_loop() -> None:
    while True:
        await asyncio.sleep(TICK_S)
        try:
            moved = [p for p in players.values() if p.dirty]
            if not moved:
                continue
            for p in moved:
                p.dirty = False
            await broadcast(
                {"t": "u", "s": [[p.id, round(p.x, 2), round(p.y, 2), round(p.z, 2), round(p.r, 2), p.a] for p in moved]}
            )  # fmt: skip
        except Exception:
            logger.exception("캠퍼스 위치 방송 실패")


def start() -> None:
    global _task
    if _task is None or _task.done():
        _task = asyncio.get_running_loop().create_task(_tick_loop())


@router.get("/api/online")
async def online(request: Request):
    return {"count": len(players), "names": sorted({p.name for p in players.values()})}


@router.websocket("/ws")
async def world_socket(ws: WebSocket):
    global _next_id
    user = (ws.scope.get("state") or {}).get("user")
    if not user:  # 미들웨어를 거치지 않은 연결은 받지 않는다
        await ws.close(code=1008)
        return
    await ws.accept()
    if len(players) >= MAX_PLAYERS:
        await ws.send_text(json.dumps({"t": "full"}))
        await ws.close(code=1013)
        return

    _next_id += 1
    me = Player(_next_id, str(user["uid"]), str(user.get("name") or "구성원")[:20], ws)
    players[me.id] = me
    await ws.send_text(
        json.dumps(
            {
                "t": "hello",
                "id": me.id,
                "name": me.name,
                "players": [p.public() for p in players.values() if p.id != me.id],
                "chat": list(chat_log),
            },
            ensure_ascii=False,
        )  # fmt: skip
    )
    announced = False
    try:
        while True:
            raw = await ws.receive_text()
            if len(raw) > 2000:
                continue
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue
            kind = msg.get("t")
            if kind == "s":
                me.x = _num(msg.get("x"), -HX, HX, me.x)
                me.z = _num(msg.get("z"), -HZ, HZ, me.z)
                me.y = _num(msg.get("y"), -50, 600, me.y)
                me.r = _num(msg.get("r"), -7, 7, me.r)
                me.a = int(_num(msg.get("a"), 0, 4, 0))
                me.dirty = True
                if not announced:
                    # 첫 위치를 받은 뒤에 알린다(시작 위치에 잠깐 겹쳐 보이지 않게)
                    announced = True
                    await broadcast({"t": "j", "p": me.public()}, skip=me.id)
            elif kind == "p":
                color, style = str(msg.get("color") or ""), str(msg.get("style") or "")
                if _COLOR_RX.match(color):
                    me.color = color.lower()
                if style in STYLES:
                    me.style = style
                await broadcast(
                    {"t": "p", "id": me.id, "color": me.color, "style": me.style}
                )
            elif kind == "c":
                text = re.sub(r"\s+", " ", str(msg.get("m") or "")).strip()[:MAX_CHAT]
                if not text:
                    continue
                now = time.monotonic()
                if (
                    len(me.chat_at) == CHAT_LIMIT[0]
                    and now - me.chat_at[0] < CHAT_LIMIT[1]
                ):
                    await _send(me, json.dumps({"t": "slow"}))
                    continue
                me.chat_at.append(now)
                item = {
                    "t": "c",
                    "id": me.id,
                    "name": me.name,
                    "color": me.color,
                    "m": text,
                    "ts": int(time.time() * 1000),
                }
                chat_log.append(item)
                await broadcast(item)
            elif kind == "e" and msg.get("k") in EMOTES:
                await broadcast({"t": "e", "id": me.id, "k": msg["k"]})
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.exception("캠퍼스 웹소켓 오류")
    finally:
        players.pop(me.id, None)
        if announced:
            await broadcast({"t": "l", "id": me.id})
