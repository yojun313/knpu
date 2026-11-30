"""캠퍼스 월드 데이터 생성 — 공개 지도(OSM)와 고도(DEM)를 브라우저용 파일로 바꾼다.

    .venv/bin/python campus/scripts/build_world.py

입력  scripts/source/osm.json   OpenStreetMap(Overpass) 원본에서 필요한 요소만 추린 것
      scripts/source/dem.npz    고도 타일(Terrarium, z13)을 이어 붙인 것(0.1m 단위)
      scripts/source/labels.json 건물 이름·층수 보정(사람이 고치는 파일, 없어도 됨)
출력  app/static/data/world.json 건물·도로·구역·나무·가로등
      app/static/data/terrain.bin 캠퍼스 지형 높이(Uint16, cm)
      app/static/data/far.bin     먼 산 지형 높이(Int16, 0.1m)

좌표: 원점은 캠퍼스 중심. x=동쪽(m), z=남쪽(m), y=높이(m, 캠퍼스 최저점 기준).
건물 높이는 지도에 층수 정보가 없어 건물 종류·면적으로 추정한 값이다(labels.json 으로 보정).
"""

import json
import math
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

HERE = Path(__file__).resolve().parent
SRC = HERE / "source"
OUT = HERE.parent / "app" / "static" / "data"

LAT0, LON0 = 36.7479, 126.9538
KX = 111320 * math.cos(math.radians(LAT0))
KZ = 110574
HX, HZ, CELL = 880, 720, 4  # 걸어 다니는 영역(반폭 m) · 지형 격자 간격
FAR_H, FAR_CELL = 2800, 35  # 먼 산
M = 2  # 마스크 해상도(m)

ROAD_W = {
    "trunk": 15, "tertiary": 7.5, "unclassified": 6.5, "residential": 6.5,
    "service": 5.5, "parking_aisle": 5.5, "track": 3.2, "path": 1.8, "footway": 2.2,
}  # fmt: skip


def xz(lat, lon):
    return (lon - LON0) * KX, -(lat - LAT0) * KZ


def pts_of(geom):
    out = []
    for p in geom:
        x, z = xz(p["lat"], p["lon"])
        if not out or abs(out[-1][0] - x) + abs(out[-1][1] - z) > 0.05:
            out.append((x, z))
    return out


def area_of(pts):
    return 0.5 * sum(
        pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1]
        for i in range(len(pts))
    )


def centroid(pts):
    return sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)


def rnd(pts, nd=1):
    return [[round(x, nd), round(z, nd)] for x, z in pts]


# ── 고도 ────────────────────────────────────────────────────────────────────────
dem_file = np.load(SRC / "dem.npz")
DEM = dem_file["dem"].astype(np.float32) / 10
DZ, DX0, DY0 = int(dem_file["z"]), int(dem_file["x0"]), int(dem_file["y0"])


def dem_sample(xs, zs):
    lat = LAT0 - zs / KZ
    lon = LON0 + xs / KX
    n = 2**DZ
    px = ((lon + 180) / 360 * n - DX0) * 256 - 0.5
    py = ((1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n - DY0) * 256 - 0.5
    return ndimage.map_coordinates(DEM, [py, px], order=3, mode="nearest")


# ── 마스크(2m 격자) ─────────────────────────────────────────────────────────────
MW, MH = int(2 * HX / M) + 1, int(2 * HZ / M) + 1


def mpx(pts):
    return [((x + HX) / M, (z + HZ) / M) for x, z in pts]


def poly_mask(polys):
    im = Image.new("L", (MW, MH), 0)
    dr = ImageDraw.Draw(im)
    for pts in polys:
        if len(pts) >= 3:
            dr.polygon(mpx(pts), fill=255)
    return np.asarray(im) > 0


def line_mask(lines):
    im = Image.new("L", (MW, MH), 0)
    dr = ImageDraw.Draw(im)
    for pts, w in lines:
        dr.line(mpx(pts), fill=255, width=max(1, round(w / M)), joint="curve")
    return np.asarray(im) > 0


def at(mask, x, z):
    i, j = int(round((x + HX) / M)), int(round((z + HZ) / M))
    return 0 <= i < MW and 0 <= j < MH and bool(mask[j, i])


# ── OSM 읽기 ────────────────────────────────────────────────────────────────────
osm = json.loads((SRC / "osm.json").read_text(encoding="utf-8"))
labels = {}
if (SRC / "labels.json").exists():
    labels = json.loads((SRC / "labels.json").read_text(encoding="utf-8"))

manual = {}
if (SRC / "manual.json").exists():
    manual = json.loads((SRC / "manual.json").read_text(encoding="utf-8"))
OVERRIDES = manual.get("overrides", {})

buildings, roads, areas, streams, stops = [], [], [], [], []
boundary = []
for e in osm["elements"]:
    t = e.get("tags", {})
    if e["type"] == "node":
        if t.get("highway") == "bus_stop":
            x, z = xz(e["lat"], e["lon"])
            stops.append(
                {"name": t.get("name", ""), "x": round(x, 1), "z": round(z, 1)}
            )
        continue
    if e["type"] == "relation":
        continue  # 지역 전체를 덮는 숲 관계 — 숲은 아래에서 지형으로 판단해 심는다
    pts = pts_of(e["geometry"])
    closed = len(pts) > 3 and pts[0] == pts[-1]
    if closed:
        pts = pts[:-1]
    if t.get("amenity") == "university":
        boundary = pts
    elif "building" in t and closed:
        buildings.append({"id": e["id"], "tags": t, "pts": pts})
    elif "highway" in t:
        kind = t["highway"]
        length = sum(math.dist(a, b) for a, b in zip(pts, pts[1:]))
        # 이 지역 지도는 캠퍼스 안 찻길까지 주차장 통로로 적혀 있다 — 짧은 것만 주차장으로 본다
        if t.get("service") == "parking_aisle" and length < 110:
            kind = "parking_aisle"
        if kind in ROAD_W:
            roads.append({"kind": kind, "name": t.get("name", ""), "w": ROAD_W[kind],
                          "pts": pts + ([pts[0]] if closed else []),
                          "surface": t.get("surface", "")})  # fmt: skip
    elif t.get("waterway") == "stream" and t.get("tunnel") != "culvert":
        streams.append(pts)
    elif closed:
        kind = (
            (t.get("sport") if t.get("leisure") == "pitch" and t.get("sport") else None)
            or t.get("leisure")
            or t.get("natural")
            or t.get("landuse")
        )
        if kind in ("pitch", "soccer", "basketball", "golf_course", "playground",
                    "water", "wood", "farmland", "cemetery"):  # fmt: skip
            areas.append({"kind": kind, "name": t.get("name", ""), "pts": pts})

# 지도에 없어 위성 사진에서 따 넣은 건물
for mb in manual.get("buildings", []):
    buildings.append(
        {
            "id": mb["id"],
            "tags": {"building": "yes"},
            "pts": [tuple(p) for p in mb["pts"]],
        }
    )
    OVERRIDES[str(mb["id"])] = {k: v for k, v in mb.items() if k not in ("id", "pts")}
canopies = [
    {
        "pts": [tuple(p) for p in c["pts"]],
        "h": c.get("h", 5.5),
        "solar": c.get("solar", True),
    }
    for c in manual.get("canopies", [])
]
helipads = manual.get("helipads", [])

# 운동장 종류가 없는 pitch 는 크기로 구분한다(축구장 크기면 잔디, 작으면 코트)
for a in areas:
    if a["kind"] == "pitch":
        a["kind"] = "field" if abs(area_of(a["pts"])) > 3500 else "court"

# ── 지형 ────────────────────────────────────────────────────────────────────────
NX, NZ = int(2 * HX / CELL) + 1, int(2 * HZ / CELL) + 1
gx, gz = np.meshgrid(np.linspace(-HX, HX, NX), np.linspace(-HZ, HZ, NZ))
H = ndimage.gaussian_filter(dem_sample(gx, gz), 2.5)


def to_grid(mask):
    """2m 마스크 → 지형 격자(4m)."""
    return mask[:: CELL // M, :: CELL // M][:NZ, :NX]


def flatten(polys, grow, fade, level=None, drop=0.0):
    """구역 안을 평평하게 다지고 둘레는 부드럽게 잇는다. 구역별 높이를 돌려준다."""
    global H
    levels = []
    for pts in polys:
        m = to_grid(poly_mask([pts]))
        if not m.any():
            # 격자보다 작은 구역: 중심의 높이만 쓴다
            cx, cz = centroid(pts)
            levels.append(float(dem_h(cx, cz)))
            continue
        dist = ndimage.distance_transform_edt(~m) * CELL
        base = float(np.median(H[m])) if level is None else level(H, m)
        w = np.clip(1 - (dist - grow) / fade, 0, 1)
        w = w * w * (3 - 2 * w)
        H = H * (1 - w) + (base - drop) * w
        levels.append(base)
    return levels


def dem_h(x, z):
    i, j = (x + HX) / CELL, (z + HZ) / CELL
    return ndimage.map_coordinates(H, [[j], [i]], order=1, mode="nearest")[0]


# 공식 안내도의 이름: 캠퍼스 안 연못 = 비룡지, 트랙이 있는 운동장 = 대운동장, 그 옆 큰 운동장 = 중운동장
for a in areas:
    acx, acz = centroid(a["pts"])
    inside = (
        len(boundary) > 2
        and abs(acx) < HX
        and abs(acz) < HZ
        and at(poly_mask([boundary]), acx, acz)
    )
    if a["kind"] == "water" and not a.get("name") and inside:
        a["name"] = "비룡지"
    elif a["kind"] == "field" and inside:
        a["name"] = (
            "대운동장"
            if len(a["pts"]) > 8
            else ("중운동장" if abs(area_of(a["pts"])) > 8000 else "")
        )
    elif a["kind"] == "golf_course":
        a["name"] = "체력단련장"

water = [a for a in areas if a["kind"] == "water"]
wl = flatten(
    [a["pts"] for a in water], 0, 10, level=lambda h, m: float(h[m].min()), drop=1.6
)
for a, lv in zip(water, wl):
    a["level"] = lv - 0.25
fields = [
    a
    for a in areas
    if a["kind"] in ("field", "court", "soccer", "basketball", "playground")
]
flatten([a["pts"] for a in fields], 4, 16)
pads = flatten([b["pts"] for b in buildings], 6, 18)
H = ndimage.gaussian_filter(H, 0.6)
for b in buildings:  # 다진 뒤의 실제 높이
    m = to_grid(poly_mask([b["pts"]]))
    cx, cz = centroid(b["pts"])
    b["base"] = float(H[m].min()) if m.any() else float(dem_h(cx, cz))

HMIN = float(H.min())
H -= HMIN
far_x, far_z = np.meshgrid(
    np.linspace(-FAR_H, FAR_H, int(2 * FAR_H / FAR_CELL) + 1),
    np.linspace(-FAR_H, FAR_H, int(2 * FAR_H / FAR_CELL) + 1),
)
FAR = ndimage.gaussian_filter(dem_sample(far_x, far_z), 1.0) - HMIN
# 캠퍼스 지형과 겹치는 안쪽은 아래로 내려 비쳐 보이지 않게 한다
inside = (np.abs(far_x) < HX - FAR_CELL) & (np.abs(far_z) < HZ - FAR_CELL)
FAR[inside] -= 30

# ── 건물 ────────────────────────────────────────────────────────────────────────
out_b = []
for b in sorted(buildings, key=lambda b: b["id"]):
    if OVERRIDES.get(str(b["id"]), {}).get("hidden"):
        continue  # 실제로는 건물이 아닌 것(온실 · 앞이 트인 차고)
    t, pts = b["tags"], b["pts"]
    if area_of(pts) < 0:
        pts = pts[::-1]
    a = abs(area_of(pts))
    kind = t.get("building")
    if t.get("amenity") == "shelter":
        kind, levels, fh = "gazebo", 1, 3.2
    elif kind == "roof":
        levels, fh = 1, 4.5
    elif kind == "apartments":
        levels, fh = 12, 2.9
    else:
        kind = "library" if t.get("amenity") == "library" else "hall"
        levels, fh = (1 if a < 150 else 2 if a < 500 else 3 if a < 1200 else 4), 3.9
    fix = {**OVERRIDES.get(str(b["id"]), {}), **labels.get(str(b["id"]), {})}
    kind = fix.get("kind", kind)
    fh = float(fix.get("fh", fh))
    levels = int(fix.get("levels", t.get("building:levels", levels)))
    name = fix.get("name", t.get("name", ""))
    if kind == "apartments" and name.isdigit():
        name = f"{name}동"
    cx, cz = centroid(pts)
    out_b.append({
        "id": b["id"], "name": name, "kind": kind, "levels": levels, "fh": fh,
        "style": fix.get("style", "apart" if kind == "apartments" else "beige"), "frame": bool(fix.get("frame")), "colonnade": bool(fix.get("colonnade")), "roof": fix.get("roof", ""),
        "h": round(float(fix.get("height", levels * fh + (0 if kind in ("roof", "gazebo", "monument", "bridge") else 1.2))), 1),
        "base": round(b["base"] - HMIN, 2), "area": round(a), "c": [round(cx, 1), round(cz, 1)],
        "pts": rnd(pts, 2),
    })  # fmt: skip

# ── 나무 · 가로등 ───────────────────────────────────────────────────────────────
rng = random.Random(20261201)
m_build = ndimage.binary_dilation(
    poly_mask(
        [b["pts"] for b in buildings]
        + [c["pts"] for c in canopies]
        + [
            [(x - 13, z - 13), (x + 13, z - 13), (x + 13, z + 13), (x - 13, z + 13)]
            for x, z in helipads
        ]
    ),
    iterations=3,
)
m_road = line_mask(
    [(r["pts"], r["w"] + (14 if r["kind"] == "parking_aisle" else 3)) for r in roads]
)
m_open = poly_mask([a["pts"] for a in areas if a["kind"] not in ("wood",)])
m_open = ndimage.binary_dilation(m_open, iterations=2)
m_stream = line_mask([(s, 6) for s in streams])
m_wood = poly_mask([a["pts"] for a in areas if a["kind"] == "wood"])
m_campus = poly_mask([boundary])
blocked = m_build | m_road | m_open | m_stream
slope = np.hypot(*np.gradient(H, CELL))
noise = ndimage.gaussian_filter(np.random.default_rng(7).random((MH, MW)), 9)
noise = (noise - noise.min()) / (noise.max() - noise.min())

trees = []  # x, z, 크기(0.1m), 종류(0 활엽 · 1 침엽 · 2 벚나무)
STEP = 9.0
z = -HZ + 4
while z < HZ - 4:
    x = -HX + 4
    while x < HX - 4:
        px, pz = x + rng.uniform(-3, 3), z + rng.uniform(-3, 3)
        x += STEP
        if at(blocked, px, pz):
            continue
        i, j = int((px + HX) / M), int((pz + HZ) / M)
        s = float(
            slope[
                min(NZ - 1, int((pz + HZ) / CELL)), min(NX - 1, int((px + HX) / CELL))
            ]
        )
        if at(m_campus, px, pz):
            # 캠퍼스 안: 비탈과 숲 구역에만 빽빽하게, 평지는 드문드문
            p = (
                0.85
                if at(m_wood, px, pz)
                else (0.75 if s > 0.2 else 0.5 if s > 0.11 else 0.05)
            )
        else:
            p = (
                0.9
                if at(m_wood, px, pz) or s > 0.12
                else 0.3 + 0.5 * float(noise[j, i])
            )
        if rng.random() < p:
            if at(m_campus, px, pz) and s <= 0.2:
                kind_t = 3 if rng.random() < 0.6 else 0  # 캠퍼스 조경: 소나무가 많다
            else:
                kind_t = 1 if rng.random() < (0.45 if s > 0.2 else 0.2) else 0
            trees.append([round(px, 1), round(pz, 1), rng.randint(60, 115), kind_t])
    z += STEP


def hash_road(r):
    """길마다 가로수 종류를 정한다(단풍나무 / 메타세쿼이아)."""
    return int(abs(r["pts"][0][0]) * 7 + abs(r["pts"][0][1]) * 3) % 2 == 0


lamps = []
for r in roads:
    inside_campus = at(m_campus, *r["pts"][len(r["pts"]) // 2])
    if (
        r["kind"] not in ("tertiary", "unclassified", "residential", "service")
        or not inside_campus
    ):
        continue
    acc, side = 9.0, 1
    for (x1, z1), (x2, z2) in zip(r["pts"], r["pts"][1:]):
        seg = math.hypot(x2 - x1, z2 - z1)
        if seg < 0.01:
            continue
        ux, uz = (x2 - x1) / seg, (z2 - z1) / seg
        while acc < seg:
            off = r["w"] / 2 + 2.6
            cx, cz = x1 + ux * acc - uz * off * side, z1 + uz * acc + ux * off * side
            if not at(m_build, cx, cz) and not at(m_open, cx, cz):
                # 가로수(벚나무)와 가로등을 번갈아 둔다
                if len(lamps) % 2 == 0 or r["kind"] == "service":
                    tx, tz = (
                        cx + ux * 8.5 - uz * 1.4 * side,
                        cz + uz * 8.5 + ux * 1.4 * side,
                    )
                    if not at(m_build, tx, tz):
                        trees.append(
                            [
                                round(tx, 1),
                                round(tz, 1),
                                rng.randint(60, 85),
                                4 if hash_road(r) else 2,
                            ]
                        )
                lamps.append(
                    [
                        round(cx, 1),
                        round(cz, 1),
                        round(math.atan2(uz * side, -ux * side), 2),
                    ]
                )
            side = -side
            acc += 17
        acc -= seg

# 길 위에 선 가로수는 지운다(다른 길과 겹친 경우)
m_road_tight = line_mask([(r["pts"], r["w"]) for r in roads])
trees = [t for t in trees if not at(m_road_tight, t[0], t[1])]
lamps = [p for p in lamps if not at(m_road_tight, p[0], p[1])]

# ── 시작 위치: 정문 안쪽 ─────────────────────────────────────────────────────────
bx, bz = centroid(boundary)
gate = next((b for b in out_b if b["kind"] == "roof"), None)  # 정문 지붕
if gate:
    gx0, gz0 = gate["c"]
    d = math.hypot(bx - gx0, bz - gz0)
    spawn = [round(gx0 + (bx - gx0) / d * 26, 1), round(gz0 + (bz - gz0) / d * 26, 1)]
else:
    spawn = [round(bx, 1), round(bz, 1)]

trees = [t for t in trees if math.hypot(t[0] - spawn[0], t[1] - spawn[1]) > 16]

# ── 쓰기 ────────────────────────────────────────────────────────────────────────
OUT.mkdir(parents=True, exist_ok=True)
(OUT / "terrain.bin").write_bytes(
    np.clip(np.round(H * 100), 0, 65535).astype("<u2").tobytes()
)
(OUT / "far.bin").write_bytes(
    np.clip(np.round(FAR * 10), -32768, 32767).astype("<i2").tobytes()
)
world = {
    "name": "경찰대학",
    "origin": {"lat": LAT0, "lon": LON0},
    "attribution": "지도 데이터 © OpenStreetMap 기여자(ODbL) · 고도 Mapzen Terrain Tiles(SRTM)",
    "terrain": {"hx": HX, "hz": HZ, "cell": CELL, "nx": NX, "nz": NZ, "scale": 0.01, "hmin": round(HMIN, 1)},
    "far": {"h": FAR_H, "cell": FAR_CELL, "n": FAR.shape[0], "scale": 0.1},
    "spawn": spawn,
    "boundary": rnd(boundary),
    "buildings": out_b,
    "roads": [{"kind": r["kind"], "name": r["name"], "w": r["w"], "surface": r["surface"], "pts": rnd(r["pts"])}
              for r in roads],
    "areas": [{"kind": a["kind"], "name": a.get("name", ""), "pts": rnd(a["pts"]),
               **({"level": round(a["level"] - HMIN, 2)} if "level" in a else {})} for a in areas],
    "streams": [rnd(s) for s in streams],
    "stops": stops,
    "canopies": [{"pts": rnd(c["pts"]), "h": c["h"], "solar": c["solar"]} for c in canopies],
    "helipads": helipads,
    "markers": manual.get("markers", []),
    "trees": trees,
    "lamps": lamps,
}  # fmt: skip
(OUT / "world.json").write_text(
    json.dumps(world, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
)
print(
    f"건물 {len(out_b)} · 도로 {len(roads)} · 구역 {len(areas)} · 나무 {len(trees)} · 가로등 {len(lamps)}"
)
print(
    f"지형 {NX}x{NZ} 높이 0~{H.max():.1f}m (해발 {HMIN:.1f}m 기준) · 시작 위치 {spawn}"
)
for f in sorted(OUT.iterdir()):
    print(f"  {f.name} {f.stat().st_size / 1024:.0f}KB")
