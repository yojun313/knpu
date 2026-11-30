// 공용 도우미 — 난수 · 다각형 · 캔버스 글자

export function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export function inPoly(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

// 다각형 둘레에서 (x,z)에 가장 가까운 점 → [px, pz, 거리]
export function nearestOnPoly(x, z, pts) {
  let best = [x, z, Infinity];
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ax = pts[j][0], az = pts[j][1], bx = pts[i][0], bz = pts[i][1];
    const dx = bx - ax, dz = bz - az;
    const len2 = dx * dx + dz * dz || 1e-9;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / len2, 0, 1);
    const px = ax + dx * t, pz = az + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < best[2]) best = [px, pz, d];
  }
  return best;
}

export function polyArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  return a / 2;
}

export function centroid(pts) {
  let x = 0, z = 0;
  for (const p of pts) { x += p[0]; z += p[1]; }
  return [x / pts.length, z / pts.length];
}

export function pathLength(pts) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return l;
}

// 길을 따라 일정 간격으로 걸으며 fn(x, z, ux, uz, 누적거리)를 부른다
export function walkPath(pts, step, fn, start = 0) {
  let acc = start, total = 0;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], az = pts[i - 1][1];
    const dx = pts[i][0] - ax, dz = pts[i][1] - az;
    const seg = Math.hypot(dx, dz);
    if (seg < 1e-6) continue;
    const ux = dx / seg, uz = dz / seg;
    while (acc < seg) {
      fn(ax + ux * acc, az + uz * acc, ux, uz, total + acc);
      acc += step;
    }
    acc -= seg;
    total += seg;
  }
}

export function hashColor(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

// 둥근 사각형 안에 글자를 그린 캔버스(이름표 · 건물 이름 · 말풍선)
export function textCanvas(text, opt = {}) {
  const size = opt.size || 44, pad = opt.pad || 18, max = opt.maxWidth || 900;
  const font = `${opt.weight || 700} ${size}px "Pretendard","Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif`;
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = font;
  const lines = [];
  let line = '';
  for (const ch of String(text)) {
    if (ch === '\n' || probe.measureText(line + ch).width > max) {
      lines.push(line);
      line = ch === '\n' ? '' : ch;
      if (lines.length >= (opt.maxLines || 4)) { line = ''; lines[lines.length - 1] += '…'; break; }
    } else line += ch;
  }
  if (line) lines.push(line);
  const w = Math.ceil(Math.max(...lines.map((l) => probe.measureText(l).width), 10)) + pad * 2;
  const lh = Math.round(size * 1.28);
  const tail = opt.tail ? 16 : 0;
  const h = lh * lines.length + pad * 1.3 + tail;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  const r = Math.min(opt.radius ?? 20, (h - tail) / 2);
  g.beginPath();
  g.roundRect(1, 1, w - 2, h - tail - 2, r);
  if (opt.tail) { g.moveTo(w / 2 - 12, h - tail - 2); g.lineTo(w / 2, h - 2); g.lineTo(w / 2 + 12, h - tail - 2); }
  g.fillStyle = opt.bg || 'rgba(12,18,38,0.72)';
  g.fill();
  if (opt.border) { g.lineWidth = 3; g.strokeStyle = opt.border; g.stroke(); }
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  if (opt.stroke) { g.lineWidth = size * 0.16; g.lineJoin = 'round'; g.strokeStyle = opt.stroke; lines.forEach((l, i) => g.strokeText(l, w / 2, pad * 0.65 + lh * (i + 0.5))); }
  g.fillStyle = opt.color || '#ffffff';
  lines.forEach((l, i) => g.fillText(l, w / 2, pad * 0.65 + lh * (i + 0.5)));
  return c;
}
