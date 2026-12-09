// 캠퍼스 관리 화면 — 지도에서 건물을 골라 이름 · 층수 · 외벽을 고치고, 건물 · 지붕 · 장소 · 표시 · 전체 설정을 관리한다
import { applyConfig } from './config.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STYLES = { beige: '베이지 석재 · 세로 창', pink: '분홍빛 석재 · 네모 창', panel: '석재 패널(창 적음)', white: '흰 석재 · 가로 띠창', whiteslit: '흰 석재 · 세로 창', tan: '황갈색 벽', blank: '창 없는 흰 패널', whiteband: '흰 벽 · 청록 띠창', ivory: '아이보리 · 작은 네모 창', blueglass: '푸른 유리', service: '흰 창고형', apart: '아파트' };
const KINDS = { field: '운동장', court: '코트', soccer: '축구장', basketball: '농구장', golf_course: '골프장', playground: '놀이터', water: '물', wood: '숲', farmland: '농지', cemetery: '묘지' };

let world = null, cfg = null, data = null, dirty = false;
let tab = 'building', selected = null, mode = null;
const view = { x: 120, z: -60, s: 0.9 };

const clone = (o) => JSON.parse(JSON.stringify(o));
function rebuild() { data = applyConfig(clone(world), { ...cfg, _keepHidden: true }); draw(); }
function touch() { dirty = true; $('btn-save').disabled = false; $('status').textContent = '저장하지 않은 변경이 있습니다'; rebuild(); }
const errText = (e) => (e instanceof TypeError ? '서버에 연결하지 못했습니다' : e.message);
function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2600); }
function setMode(m, label) {
  mode = m; $('mode').hidden = !m; $('map').style.cursor = m ? 'crosshair' : 'grab';
  $('mode').innerHTML = m ? `<span>${esc(label || '')}</span><button type="button" id="mode-cancel">취소 (Esc)</button>` : '';
  if (m) $('mode-cancel').onclick = () => setMode(null);
}
addEventListener('keydown', (e) => { if (e.key === 'Escape' && mode) setMode(null); });

// ── 지도 ────────────────────────────────────────────────────────────────────────
const cv = $('map'), g = cv.getContext('2d');
const X = (x) => cv.width / 2 + (x - view.x) * view.s * devicePixelRatio, Z = (z) => cv.height / 2 + (z - view.z) * view.s * devicePixelRatio;
const toWorld = (e) => { const r = cv.getBoundingClientRect(); return [view.x + (e.clientX - r.left - r.width / 2) / view.s, view.z + (e.clientY - r.top - r.height / 2) / view.s]; };
const inPoly = (x, z, pts) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const a = pts[i], b = pts[j]; if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
const path = (pts, close) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(X(p[0]), Z(p[1])) : g.moveTo(X(p[0]), Z(p[1])))); if (close) g.closePath(); };

function draw() {
  if (!data) return;
  const r = cv.getBoundingClientRect(), k = devicePixelRatio;
  if (cv.width !== Math.round(r.width * k) || cv.height !== Math.round(r.height * k)) { cv.width = Math.round(r.width * k); cv.height = Math.round(r.height * k); }
  g.fillStyle = '#56793d'; g.fillRect(0, 0, cv.width, cv.height);
  path(data.boundary, true); g.fillStyle = '#7aa653'; g.fill();
  const fills = { water: '#5f93b0', field: '#c2a878', court: '#4d8f6a', soccer: '#58a04a', basketball: '#3f7fa6', golf_course: '#8fc56c', playground: '#d7c391', farmland: '#9aa35a' };
  for (const a of data.areas) if (fills[a.kind]) { path(a.pts, true); g.fillStyle = fills[a.kind]; g.fill(); }
  g.lineCap = g.lineJoin = 'round';
  for (const rd of data.roads) { path(rd.pts); g.lineWidth = Math.max(1, rd.w * view.s * k); g.strokeStyle = rd.kind === 'path' || rd.kind === 'footway' ? '#b9a47c' : '#5a5d61'; g.stroke(); }
  for (const c of data.canopies || []) { path(c.pts, true); g.fillStyle = c.solar ? 'rgba(27,42,74,0.85)' : 'rgba(110,116,122,0.85)'; g.fill(); }
  for (const [hx, hz] of data.helipads || []) { g.fillStyle = '#7b7e80'; g.fillRect(X(hx - 10), Z(hz - 10), 20 * view.s * k, 20 * view.s * k); g.fillStyle = '#fff'; g.font = `${14 * k}px sans-serif`; g.textAlign = 'center'; g.fillText('H', X(hx), Z(hz) + 5 * k); }
  g.font = `600 ${12 * k}px "Pretendard","Malgun Gothic",sans-serif`; g.textAlign = 'center';
  for (const b of data.buildings) {
    path(b.pts, true);
    g.fillStyle = b.id === selected ? '#ffd166' : b.hidden ? 'rgba(240,240,240,0.35)' : b.added ? '#cfe3ff' : '#f3ede0';
    g.fill(); g.lineWidth = (b.id === selected ? 3 : 1) * k; g.strokeStyle = b.id === selected ? '#d9534f' : '#5f5a4e'; g.stroke();
  }
  for (const b of data.buildings) if (b.name && view.s > 0.45) {
    const w = g.measureText(b.name).width + 8 * k;
    g.fillStyle = 'rgba(11,18,38,0.78)'; g.fillRect(X(b.c[0]) - w / 2, Z(b.c[1]) - 9 * k, w, 17 * k);
    g.fillStyle = '#fff'; g.fillText(b.name, X(b.c[0]), Z(b.c[1]) + 4 * k);
  }
  for (const p of cfg.places || []) { g.beginPath(); g.arc(X(p.x), Z(p.z), 6 * k, 0, 7); g.fillStyle = '#d9534f'; g.fill(); g.fillStyle = '#fff'; g.fillText(p.name, X(p.x), Z(p.z) - 10 * k); }
  const sp = data.spawn; g.beginPath(); g.arc(X(sp[0]), Z(sp[1]), 7 * k, 0, 7); g.fillStyle = '#3b6fd4'; g.fill(); g.lineWidth = 2 * k; g.strokeStyle = '#fff'; g.stroke();
  g.fillStyle = '#fff'; g.fillText('시작 위치', X(sp[0]), Z(sp[1]) - 11 * k);
}

let drag = null;
cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, moved: false }; });
cv.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
  if (drag.moved && !mode) { view.x -= dx / view.s; view.z -= dy / view.s; drag.x = e.clientX; drag.y = e.clientY; draw(); }
});
cv.addEventListener('pointerup', (e) => {
  const moved = drag && drag.moved; drag = null;
  if (moved && !mode) return;
  const [x, z] = toWorld(e), p = [+x.toFixed(1), +z.toFixed(1)];
  if (mode === 'add-building') { cfg.added.push({ name: '새 건물', style: 'beige', levels: 3, fh: 3.9, pts: rect(p[0], p[1], 30, 14, 0) }); setMode(null); touch(); selected = data.buildings[data.buildings.length - 1].id; tab = 'building'; render(); return; }
  if (mode === 'add-canopy') { cfg.canopies = cfg.canopies || clone(world.canopies || []); cfg.canopies.push({ pts: rect(p[0], p[1], 40, 10, 0), h: 5.5, solar: true }); setMode(null); touch(); render(); return; }
  if (mode === 'add-helipad') { cfg.helipads = cfg.helipads || clone(world.helipads || []); cfg.helipads.push(p); setMode(null); touch(); render(); return; }
  if (mode === 'add-place') { const name = prompt('장소 이름을 입력해 주시기 바랍니다.'); setMode(null); if (name && name.trim()) { cfg.places.push({ name: name.trim().slice(0, 40), x: p[0], z: p[1] }); touch(); render(); } return; }
  if (mode === 'spawn') { cfg.settings.spawn = p; setMode(null); touch(); render(); return; }
  const hit = [...data.buildings].reverse().find((b) => inPoly(x, z, b.pts));
  selected = hit ? hit.id : null; tab = hit ? 'building' : tab; draw(); render();
});
const zoom = (k) => { view.s = Math.min(6, Math.max(0.25, view.s * k)); draw(); };
cv.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.0012)); }, { passive: false });
$('zoom-in').onclick = () => zoom(1.4);
$('zoom-out').onclick = () => zoom(1 / 1.4);
if (matchMedia('(pointer: coarse)').matches) $('maphint').textContent = '건물을 눌러 고릅니다 · 끌어서 이동 · ± 단추로 확대';
addEventListener('resize', draw);

// 중심 · 가로 · 세로 · 회전(도)으로 네모 꼭짓점을 만든다 / 꼭짓점에서 되돌린다
function rect(cx, cz, w, d, deg) {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([u, v]) => [+(cx + u * c - v * s).toFixed(1), +(cz + u * s + v * c).toFixed(1)]);
}
function unrect(pts) {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cz = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  return { cx: +cx.toFixed(1), cz: +cz.toFixed(1), w: +Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]).toFixed(1), d: +Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]).toFixed(1), deg: Math.round((Math.atan2(pts[1][1] - pts[0][1], pts[1][0] - pts[0][0]) * 180) / Math.PI) };
}

// ── 오른쪽 패널 ─────────────────────────────────────────────────────────────────
const field = (label, html, hint) => `<div class="field"><label>${label}</label>${html}${hint ? `<span class="hint muted">${hint}</span>` : ''}</div>`;
const num = (id, v, step = 1, ph = '') => `<input type="number" id="${id}" value="${v ?? ''}" step="${step}" placeholder="${ph}">`;
const rectFields = (r) => field('중심 (동, 남)', `<span style="display:flex;gap:6px">${num('r-cx', r.cx, 0.5)}${num('r-cz', r.cz, 0.5)}</span>`) + field('가로 × 세로', `<span style="display:flex;gap:6px">${num('r-w', r.w, 0.5)}${num('r-d', r.d, 0.5)}</span>`, '단위: m') + field('회전', num('r-deg', r.deg, 1), '도(시계 방향)');
const readRect = () => rect(+$('r-cx').value, +$('r-cz').value, Math.max(2, +$('r-w').value), Math.max(2, +$('r-d').value), +$('r-deg').value);

function render() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  ({ building: renderBuilding, extra: renderExtra, places: renderPlaces, markers: renderMarkers, settings: renderSettings })[tab]();
}

function renderBuilding() {
  const P = $('panel'), b = data.buildings.find((x) => x.id === selected);
  const list = `<h3>건물 목록</h3>${data.buildings.map((x) => `<div class="item"><span class="name">${esc(x.name || '(이름 없음)')} <span class="muted">${x.levels}층</span></span>${x.added ? '<span class="tag">추가</span>' : cfg.buildings[x.id] ? '<span class="tag mod">수정됨</span>' : ''}${x.hidden ? '<span class="tag">숨김</span>' : ''}<button class="small" data-pick="${x.id}">고르기</button></div>`).join('')}`;
  if (!b) {
    P.innerHTML = `<h2>건물</h2><p class="muted">지도에서 건물을 누르거나 아래 목록에서 골라 주시기 바랍니다.</p><div class="row"><button id="add-b" class="primary">건물 추가</button></div>${list}`;
  } else {
    const ai = b.added ? cfg.added.findIndex((_, i) => 8000000 + i === b.id) : -1, o = b.added ? cfg.added[ai] : cfg.buildings[b.id] || {};
    const base = b._base || {}, special = ['roof', 'gazebo', 'monument'].includes(b.kind);
    P.innerHTML = `<h2>${esc(b.name || '(이름 없음)')}</h2><p class="muted">번호 ${b.id} · 면적 약 ${b.area}㎡${b.added ? ' · 추가한 건물' : ''}</p>
      ${field('이름', `<input type="text" id="f-name" value="${esc(b.name)}" maxlength="40">`, '벽 간판과 지도에 표시됩니다')}
      ${special ? '' : field('층수', num('f-levels', b.levels)) + field('층고', num('f-fh', b.fh, 0.1), '한 층의 높이(m)')}
      ${field('전체 높이', num('f-height', o.height ?? '', 0.5, `자동 ${b.h}m`), '비워 두면 층수 × 층고로 정합니다')}
      ${special ? '' : field('외벽 양식', `<select id="f-style">${Object.entries(STYLES).map(([k, v]) => `<option value="${k}" ${b.style === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`)}
      ${special ? '' : `<label class="check"><input type="checkbox" id="f-frame" ${b.frame ? 'checked' : ''}> 지붕 둘레를 짙은 테두리로 두릅니다</label>
      <label class="check"><input type="checkbox" id="f-colonnade" ${b.colonnade ? 'checked' : ''}> 1~2층을 유리와 흰 원기둥(필로티)으로 만듭니다</label>`}
      <label class="check"><input type="checkbox" id="f-nosign" ${b.nosign ? 'checked' : ''}> 벽 간판을 달지 않습니다</label>
      ${b.added ? `<h3>위치와 크기</h3>${rectFields(unrect(b.pts))}` : `<label class="check"><input type="checkbox" id="f-hidden" ${b.hidden ? 'checked' : ''}> 이 건물을 캠퍼스에서 숨깁니다</label>`}
      <div class="row">${b.added ? '<button id="b-del" class="danger">이 건물 삭제</button>' : `<button id="b-reset" ${cfg.buildings[b.id] ? '' : 'disabled'}>기본값으로 되돌리기</button>`}<button id="b-none">선택 해제</button></div>
      ${b.added ? '' : `<p class="note">기본값: ${esc(base.name || '(이름 없음)')} · ${base.levels}층 · ${STYLES[base.style] || base.style}</p>`}${list}`;
    const apply = () => {
      const v = { name: $('f-name').value.trim() };
      if ($('f-levels')) { v.levels = Math.max(1, Math.round(+$('f-levels').value || 1)); v.fh = +$('f-fh').value || 3.9; v.style = $('f-style').value; v.frame = $('f-frame').checked; v.colonnade = $('f-colonnade').checked; }
      if ($('f-height').value !== '') v.height = +$('f-height').value;
      v.nosign = $('f-nosign').checked;
      if (b.added) cfg.added[ai] = { ...v, pts: readRect() };
      else { if ($('f-hidden').checked) v.hidden = true; cfg.buildings[b.id] = v; }
      touch();
    };
    P.querySelectorAll('input,select').forEach((el) => el.addEventListener('change', () => { apply(); render(); }));
    if ($('b-del')) $('b-del').onclick = () => { cfg.added.splice(ai, 1); selected = null; touch(); render(); };
    if ($('b-reset')) $('b-reset').onclick = () => { delete cfg.buildings[b.id]; touch(); render(); };
    $('b-none').onclick = () => { selected = null; draw(); render(); };
  }
  if ($('add-b')) $('add-b').onclick = () => setMode('add-building', '지도에서 새 건물을 놓을 자리를 눌러 주시기 바랍니다');
  P.querySelectorAll('[data-pick]').forEach((el) => (el.onclick = () => { selected = +el.dataset.pick; const x = data.buildings.find((q) => q.id === selected); view.x = x.c[0]; view.z = x.c[1]; draw(); render(); $('panel').scrollTop = 0; }));
}

function renderExtra() {
  const P = $('panel'), cs = data.canopies || [], hs = data.helipads || [];
  P.innerHTML = `<h2>지붕 · 헬기장</h2><p class="muted">주차장 위 태양광 지붕, 스탠드 지붕, 헬기장을 관리합니다.</p>
    <h3>지붕 ${cs.length}개</h3>${cs.map((c, i) => { const r = unrect(c.pts); return `<div class="item"><span class="name">${i + 1}. ${r.w}×${r.d}m <span class="muted">(${r.cx}, ${r.cz})</span></span>높이 <input type="number" data-ch="${i}" value="${c.h}" step="0.5"><label><input type="checkbox" data-cs="${i}" ${c.solar ? 'checked' : ''}> 태양광</label><button class="small" data-cg="${i}">보기</button><button class="small danger" data-cd="${i}">삭제</button></div>`; }).join('')}
    <div class="row"><button id="add-c" class="primary">지붕 추가</button>${cfg.canopies ? '<button id="c-reset">기본값으로</button>' : ''}</div>
    <h3>헬기장 ${hs.length}면</h3>${hs.map((h, i) => `<div class="item"><span class="name">${i + 1}. (${h[0]}, ${h[1]})</span><button class="small danger" data-hd="${i}">삭제</button></div>`).join('')}
    <div class="row"><button id="add-h" class="primary">헬기장 추가</button>${cfg.helipads ? '<button id="h-reset">기본값으로</button>' : ''}</div>
    <p class="note">추가한 지붕은 40×10m로 놓입니다. 크기를 바꾸려면 삭제한 뒤 다시 놓아 주시기 바랍니다.</p>`;
  const own = () => (cfg.canopies = cfg.canopies || clone(world.canopies || []));
  P.querySelectorAll('[data-ch]').forEach((el) => (el.onchange = () => { own()[+el.dataset.ch].h = +el.value || 5.5; touch(); }));
  P.querySelectorAll('[data-cs]').forEach((el) => (el.onchange = () => { own()[+el.dataset.cs].solar = el.checked; touch(); }));
  P.querySelectorAll('[data-cg]').forEach((el) => (el.onclick = () => { const r = unrect(cs[+el.dataset.cg].pts); view.x = r.cx; view.z = r.cz; view.s = Math.max(view.s, 2); draw(); }));
  P.querySelectorAll('[data-cd]').forEach((el) => (el.onclick = () => { own().splice(+el.dataset.cd, 1); touch(); render(); }));
  P.querySelectorAll('[data-hd]').forEach((el) => (el.onclick = () => { cfg.helipads = cfg.helipads || clone(world.helipads || []); cfg.helipads.splice(+el.dataset.hd, 1); touch(); render(); }));
  $('add-c').onclick = () => setMode('add-canopy', '지도에서 지붕을 놓을 자리를 눌러 주시기 바랍니다');
  $('add-h').onclick = () => setMode('add-helipad', '지도에서 헬기장 자리를 눌러 주시기 바랍니다');
  if ($('c-reset')) $('c-reset').onclick = () => { cfg.canopies = null; touch(); render(); };
  if ($('h-reset')) $('h-reset').onclick = () => { cfg.helipads = null; touch(); render(); };
}

function renderPlaces() {
  const P = $('panel');
  P.innerHTML = `<h2>이름 · 장소</h2><p class="muted">운동장 · 연못 같은 구역의 이름과, 지도의 바로가기 장소를 관리합니다.</p>
    <h3>구역 이름</h3>${data.areas.map((a, i) => (['wood', 'farmland', 'cemetery'].includes(a.kind) ? '' : `<div class="item"><span class="tag">${KINDS[a.kind] || a.kind}</span><input type="text" data-an="${i}" value="${esc(a.name)}" maxlength="40" placeholder="이름 없음"><button class="small" data-ag="${i}">보기</button></div>`)).join('')}
    <h3>추가 장소 ${cfg.places.length}곳</h3>${cfg.places.map((p, i) => `<div class="item"><input type="text" data-pn="${i}" value="${esc(p.name)}" maxlength="40"><span class="muted">(${p.x}, ${p.z})</span><button class="small danger" data-pd="${i}">삭제</button></div>`).join('')}
    <div class="row"><button id="add-p" class="primary">장소 추가</button></div>
    <p class="note">장소는 3D 화면의 지도에서 바로가기 단추로 나타납니다.</p>`;
  P.querySelectorAll('[data-an]').forEach((el) => (el.onchange = () => { cfg.areas[el.dataset.an] = { name: el.value.trim() }; touch(); }));
  P.querySelectorAll('[data-ag]').forEach((el) => (el.onclick = () => { const a = data.areas[+el.dataset.ag]; view.x = a.pts[0][0]; view.z = a.pts[0][1]; draw(); }));
  P.querySelectorAll('[data-pn]').forEach((el) => (el.onchange = () => { cfg.places[+el.dataset.pn].name = el.value.trim() || '장소'; touch(); }));
  P.querySelectorAll('[data-pd]').forEach((el) => (el.onclick = () => { cfg.places.splice(+el.dataset.pd, 1); touch(); render(); }));
  $('add-p').onclick = () => setMode('add-place', '지도에서 장소 자리를 눌러 주시기 바랍니다');
}

function renderMarkers() {
  const P = $('panel'), ms = data.markers || [];
  const opts = (id) => data.buildings.filter((b) => b.name).map((b) => `<option value="${b.id}" ${b.id === id ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
  P.innerHTML = `<h2>표시</h2><p class="muted">연구실처럼 건물 안의 특정 위치를 눈에 띄게 표시합니다. 지붕 위 파란 이름표, 해당 층의 파란 띠와 간판, 지도 바로가기가 생깁니다.</p>
    ${ms.map((m, i) => `<h3>표시 ${i + 1}</h3>${field('건물', `<select data-mb="${i}">${opts(m.building)}</select>`)}${field('제목', `<input type="text" data-mt="${i}" value="${esc(m.title)}" maxlength="60">`)}${field('설명', `<input type="text" data-ms="${i}" value="${esc(m.sub)}" maxlength="60">`, '예: 4층 401~404호')}${field('층', `<input type="number" data-mf="${i}" value="${m.floor}" min="1">`)}<div class="row"><button class="small danger" data-md="${i}">이 표시 삭제</button></div>`).join('')}
    <div class="row"><button id="add-m" class="primary">표시 추가</button>${cfg.markers ? '<button id="m-reset">기본값으로</button>' : ''}</div>`;
  const own = () => (cfg.markers = cfg.markers || clone(world.markers || []));
  const bind = (attr, key, conv) => P.querySelectorAll(`[${attr}]`).forEach((el) => (el.onchange = () => { own()[+el.getAttribute(attr)][key] = conv(el.value); touch(); }));
  bind('data-mb', 'building', Number); bind('data-mt', 'title', (v) => v.trim() || '표시'); bind('data-ms', 'sub', (v) => v.trim()); bind('data-mf', 'floor', (v) => Math.max(1, Math.round(+v || 1)));
  P.querySelectorAll('[data-md]').forEach((el) => (el.onclick = () => { own().splice(+el.dataset.md, 1); touch(); render(); }));
  $('add-m').onclick = () => { const first = data.buildings.find((b) => b.name); own().push({ building: selected || first.id, title: '새 표시', sub: '', floor: 1 }); touch(); render(); };
  if ($('m-reset')) $('m-reset').onclick = () => { cfg.markers = null; touch(); render(); };
}

function renderSettings() {
  const P = $('panel'), s = cfg.settings;
  P.innerHTML = `<h2>전체 설정</h2><p class="muted">모든 구성원에게 적용되는 기본값입니다.</p>
    ${field('환영 문구', `<input type="text" id="s-welcome" value="${esc(s.welcome)}" maxlength="200">`, '들어올 때 잠깐 표시됩니다. 비우면 표시하지 않습니다')}
    ${field('기본 시각', `<select id="s-time"><option value="real" ${s.time === 'real' ? 'selected' : ''}>실제 시각</option><option value="fixed" ${s.time === 'fixed' ? 'selected' : ''}>정한 시각으로 고정</option></select>`)}
    ${field('고정 시각', num('s-hour', s.hour, 0.25), '0~24시. 사용자가 설정에서 직접 바꾸면 그 값이 우선합니다')}
    ${field('기본 계절', `<select id="s-season">${[['auto', '지금 계절'], ['spring', '봄'], ['summer', '여름'], ['autumn', '가을'], ['winter', '겨울']].map(([k, v]) => `<option value="${k}" ${s.season === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`)}
    ${field('걷는 속도', num('s-walk', s.walk_speed, 0.1), '초당 m')}
    ${field('달리는 속도', num('s-run', s.run_speed, 0.1), '초당 m')}
    <label class="check"><input type="checkbox" id="s-chat" ${s.chat ? 'checked' : ''}> 채팅을 사용합니다</label>
    <h3>시작 위치</h3><p class="muted">${s.spawn ? `(${s.spawn[0]}, ${s.spawn[1]})` : '정문 안쪽(기본값)'}</p>
    <div class="row"><button id="s-spawn" class="primary">지도에서 시작 위치 정하기</button>${s.spawn ? '<button id="s-spawn-reset">기본값으로</button>' : ''}</div>
    <p class="note">${cfg.updated_at ? `마지막 저장: ${new Date(cfg.updated_at * 1000).toLocaleString('ko-KR')} · ${esc(cfg.updated_by || '')}` : '아직 저장한 설정이 없습니다.'}</p>`;
  const apply = () => { Object.assign(s, { welcome: $('s-welcome').value.trim(), time: $('s-time').value, hour: +$('s-hour').value || 0, season: $('s-season').value, walk_speed: +$('s-walk').value || 5.2, run_speed: +$('s-run').value || 11.5, chat: $('s-chat').checked }); touch(); };
  P.querySelectorAll('input,select').forEach((el) => el.addEventListener('change', apply));
  $('s-spawn').onclick = () => setMode('spawn', '지도에서 시작 위치를 눌러 주시기 바랍니다');
  if ($('s-spawn-reset')) $('s-spawn-reset').onclick = () => { s.spawn = null; touch(); render(); };
}

// ── 저장 ────────────────────────────────────────────────────────────────────────
document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => { tab = b.dataset.tab; setMode(null); render(); }));
$('btn-save').onclick = async () => {
  $('btn-save').disabled = true;
  try {
    const res = await fetch('/api/admin/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(cfg) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || `오류 ${res.status}`);
    cfg = await res.json(); dirty = false; $('status').textContent = '저장했습니다. 3D 화면을 새로 고치면 반영됩니다.'; toast('저장했습니다.');
    rebuild(); render();
  } catch (e) { $('btn-save').disabled = false; toast(`저장하지 못했습니다: ${errText(e)}`); }
};
$('btn-reset').onclick = async () => {
  if (!confirm('저장된 설정을 모두 지우고 기본 모습으로 되돌리시겠습니까? 되돌릴 수 없습니다.')) return;
  try {
    const res = await fetch('/api/admin/config', { method: 'DELETE', credentials: 'same-origin' });
    if (!res.ok) throw new Error(`오류 ${res.status}`);
    cfg = await res.json(); dirty = false; selected = null; $('btn-save').disabled = true; $('status').textContent = '기본 모습으로 되돌렸습니다.'; rebuild(); render();
  } catch (e) { toast(`되돌리지 못했습니다: ${errText(e)}`); }
};
addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

(async () => {
  const [w, c] = await Promise.all([fetch('/static/data/world.json', { cache: 'no-store' }).then((r) => r.json()), fetch('/api/config', { cache: 'no-store' }).then((r) => r.json())]);
  world = w; cfg = c;
  rebuild(); render();
})().catch((e) => { $('panel').innerHTML = `<p class="note">불러오지 못했습니다: ${esc(e.message)}</p>`; });
