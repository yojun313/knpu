// 관리자 설정을 기본 지도 데이터 위에 덧씌운다(3D 화면과 관리 화면이 함께 쓴다)

export async function loadConfig() {
  try {
    const res = await fetch('/api/config', { credentials: 'same-origin', cache: 'no-store' });
    if (res.ok) return await res.json();
  } catch (e) { /* 설정을 못 읽으면 기본 모습으로 연다 */ }
  return { settings: {}, buildings: {}, added: [], areas: {}, canopies: null, helipads: null, places: [], admin: false };
}

const FLAT = ['roof', 'gazebo', 'monument'];
const center = (pts) => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
const area = (pts) => Math.abs(pts.reduce((s, p, i) => s + p[0] * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * p[1], 0) / 2);

// data(world.json)를 직접 고친다. 원래 값은 건물마다 _base 에 남겨 관리 화면이 '기본값'을 보여 줄 수 있게 한다.
export function applyConfig(data, cfg) {
  cfg = cfg || {};
  const out = [];
  for (const b of data.buildings) {
    b._base = { name: b.name, levels: b.levels, fh: b.fh, h: b.h, style: b.style, frame: !!b.frame, colonnade: !!b.colonnade };
    const o = (cfg.buildings || {})[String(b.id)];
    if (o) {
      for (const k of ['name', 'levels', 'fh', 'style', 'frame', 'colonnade', 'nosign', 'hidden']) if (k in o) b[k] = o[k];
      if (o.height != null) b.h = o.height;
      else if ('levels' in o || 'fh' in o) b.h = FLAT.includes(b.kind) ? b._base.h : +(b.levels * b.fh + 1.2).toFixed(1);
    }
    if (!b.hidden || cfg._keepHidden) out.push(b);
  }
  for (const a of cfg.added || []) {
    const c = center(a.pts);
    out.push({
      id: a.id ?? 8000000 + (cfg.added || []).indexOf(a), name: a.name || '', kind: 'hall', levels: a.levels, fh: a.fh, style: a.style, frame: !!a.frame, colonnade: !!a.colonnade, nosign: !!a.nosign,
      h: a.height != null ? a.height : +(a.levels * a.fh + 1.2).toFixed(1), base: null, area: Math.round(area(a.pts)), c: [+c[0].toFixed(1), +c[1].toFixed(1)], pts: a.pts, added: true,
    });
  }
  data.buildings = out;
  data.areas.forEach((a, i) => { a._base = a.name || ''; const o = (cfg.areas || {})[String(i)]; if (o && 'name' in o) a.name = o.name; });
  if (Array.isArray(cfg.canopies)) data.canopies = cfg.canopies;
  if (Array.isArray(cfg.helipads)) data.helipads = cfg.helipads;
  if (Array.isArray(cfg.markers)) data.markers = cfg.markers;
  data.extraPlaces = cfg.places || [];
  if (cfg.settings && Array.isArray(cfg.settings.spawn)) data.spawn = cfg.settings.spawn;
  return data;
}
