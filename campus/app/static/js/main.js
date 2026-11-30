// 경찰대학 3D 캠퍼스 — 시작 · 조작 · 카메라 · 그리기
import * as THREE from '../vendor/three.module.min.js';
import { World, currentSeason } from './world.js';
import { Avatar, A, COLORS } from './avatar.js';
import { Net } from './net.js';
import { UI } from './ui.js';
import { clamp, lerp, lerpAngle } from './util.js';

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 저장 못 해도 동작한다 */ } },
};
const touch = matchMedia('(pointer: coarse)').matches;
const settings = Object.assign({ quality: touch ? 'mid' : 'high', time: 'real', hour: 14, season: 'auto', tags: true }, store.get('campus_settings', {}));
const profile = Object.assign({ color: COLORS[0], style: 'cadet' }, store.get('campus_profile', {}));
const cfg = window.CAMPUS || {};
// 주소로 시작 위치 · 시각을 정할 수 있다: ?x=120&z=-40&yaw=1.2&pitch=0.4&dist=30&hour=18 (저장하지 않는다)
const qs = new URLSearchParams(location.search);
const qn = (k) => (qs.has(k) && isFinite(+qs.get(k)) ? +qs.get(k) : null);
if (qn('hour') !== null) { settings.time = 'fixed'; settings.hour = clamp(qn('hour'), 0, 23.99); }
if (qs.get('season')) settings.season = qs.get('season');
if (qs.get('quality')) settings.quality = qs.get('quality');
const ui = new UI(cfg, settings, profile);

async function load() {
  const get = async (url, kind, label) => {
    ui.loading(label);
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`${label} (${res.status})`);
    return kind === 'json' ? res.json() : res.arrayBuffer();
  };
  const data = await get('/static/data/world.json', 'json', '지도 데이터를 불러오는 중입니다');
  const terrain = await get('/static/data/terrain.bin', 'bin', '지형을 불러오는 중입니다');
  const far = await get('/static/data/far.bin', 'bin', '주변 산을 불러오는 중입니다');
  return { data, terrain, far };
}

function start({ data, terrain, far }) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('view'), antialias: settings.quality !== 'low', powerPreference: 'high-performance' });
  } catch (e) {
    ui.fatal('이 브라우저에서는 3D 화면을 표시할 수 없습니다. 최신 Chrome · Edge · Safari에서 다시 열어 주시기 바랍니다.');
    return;
  }
  const dprCap = settings.quality === 'high' ? 2 : settings.quality === 'mid' ? 1.5 : 1;
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, dprCap));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.shadowMap.enabled = settings.quality !== 'low';
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(58, 1, 0.3, 9000);
  ui.loading('캠퍼스를 짓는 중입니다');
  const world = new World(scene, renderer, data, terrain, far, settings.quality);
  if (settings.season !== 'auto') world.setSeason(settings.season);

  const me = new Avatar(cfg.name || '나', profile.color, profile.style, true);
  scene.add(me.group);
  const pos = new THREE.Vector3(qn('x') ?? data.spawn[0], 0, qn('z') ?? data.spawn[1]);
  pos.y = world.heightAt(pos.x, pos.z);
  let vy = 0, grounded = true, heading = Math.PI, auto = null, sitting = false;
  // 정문에서 캠퍼스 안쪽을 바라보며 시작한다
  const cam = { yaw: Math.atan2(data.spawn[0], data.spawn[1]), pitch: 0.32, dist: 9, cur: 9 };
  heading = cam.yaw + Math.PI;
  if (qn('yaw') !== null) cam.yaw = qn('yaw');
  if (qn('pitch') !== null) cam.pitch = clamp(qn('pitch'), -0.2, 1.45);
  if (qn('dist') !== null) cam.dist = cam.cur = clamp(qn('dist'), 2.2, 170);

  const others = new Map();
  const marker = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.62, 28).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false }));
  marker.visible = false; marker.renderOrder = 3;
  scene.add(marker);

  // ── 네트워크 ──────────────────────────────────────────────────────────────────
  const addOther = (p) => {
    if (others.has(p.id)) return;
    const a = new Avatar(p.name, p.color, p.style);
    a.group.position.set(p.x, p.y, p.z); a.group.rotation.y = p.r;
    a.push(p.x, p.y, p.z, p.r, p.a, performance.now() / 1000);
    a.tag.visible = settings.tags;
    others.set(p.id, a); scene.add(a.group);
    ui.setOnline([cfg.name, ...[...others.values()].map((o) => o.name)]);
  };
  const dropOther = (id) => {
    const a = others.get(id);
    if (!a) return;
    scene.remove(a.group); a.dispose(); others.delete(id);
    ui.setOnline([cfg.name, ...[...others.values()].map((o) => o.name)]);
  };
  const net = new Net({
    status: (ok) => ui.setConnected(ok),
    expired: () => ui.fatal('로그인이 만료되었습니다. 페이지를 새로 고쳐 다시 로그인해 주시기 바랍니다.', true),
    full: () => ui.toast('접속 인원이 가득 찼습니다. 혼자 둘러보기로 전환합니다.'),
    hello: (m) => {
      for (const id of [...others.keys()]) dropOther(id);
      m.players.forEach(addOther);
      ui.setOnline([cfg.name, ...m.players.map((p) => p.name)]);
      ui.setChat(m.chat);
      net.send({ t: 'p', color: profile.color, style: profile.style });
    },
    j: (m) => { addOther(m.p); ui.system(`${m.p.name} 님이 들어왔습니다.`); },
    l: (m) => { const a = others.get(m.id); if (a) ui.system(`${a.name} 님이 나갔습니다.`); dropOther(m.id); },
    u: (m) => { const now = performance.now() / 1000; for (const s of m.s) { const a = others.get(s[0]); if (a) a.push(s[1], s[2], s[3], s[4], s[5], now); } },
    p: (m) => { const a = others.get(m.id); if (a) a.setLook(m.color, m.style); },
    c: (m) => { ui.addChat(m); const a = m.id === net.id ? me : others.get(m.id); if (a) a.say(m.m); },
    e: (m) => { const a = m.id === net.id ? me : others.get(m.id); if (a) a.play(m.k); },
    slow: () => ui.toast('메시지를 너무 빠르게 보내고 있습니다. 잠시 후 다시 보내 주시기 바랍니다.'),
  });

  // ── 입력 ──────────────────────────────────────────────────────────────────────
  const keys = new Set();
  const typing = () => { const el = document.activeElement; return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'); };
  addEventListener('keydown', (e) => {
    if (typing()) return;
    if (e.code === 'Enter') { ui.focusChat(); e.preventDefault(); return; }
    if (e.code === 'KeyM') { ui.toggleMap(); return; }
    if (e.code === 'Escape') { ui.closeAll(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    keys.add(e.code);
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());

  const canvas = renderer.domElement, ptrs = new Map();
  let drag = null, pinch = 0;
  const ray = new THREE.Raycaster();
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), moved: false };
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = Math.hypot(a[0] - b[0], a[1] - b[1]); }
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) cam.dist = clamp(cam.dist * (pinch / d), 2.2, 170);
      pinch = d;
      if (drag) drag.moved = true;
      return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 6) drag.moved = true;
    if (drag.moved) { cam.yaw -= dx * 0.0052; cam.pitch = clamp(cam.pitch + dy * 0.004, -0.2, 1.45); }
  });
  const up = (e) => {
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = 0;
    if (drag && !drag.moved && performance.now() - drag.t < 350 && e.type === 'pointerup' && e.button === 0) {
      // 땅을 누르면 그 자리로 걸어간다
      const r = canvas.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObject(world.terrain, false)[0];
      if (hit && hit.distance < 400) { auto = { x: hit.point.x, z: hit.point.z, t: 0 }; marker.position.set(hit.point.x, hit.point.y + 0.12, hit.point.z); marker.visible = true; sitting = false; }
    }
    if (!ptrs.size) drag = null;
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); cam.dist = clamp(cam.dist * Math.exp(e.deltaY * 0.0011), 2.2, 170); }, { passive: false });

  const stick = ui.joystick();
  ui.on('jump', () => { if (grounded) { vy = 8.2; grounded = false; sitting = false; } });
  ui.on('emote', (k) => { if (k === 'sit') { sitting = !sitting; auto = null; } else { sitting = false; me.play(k); } net.send({ t: 'e', k }); });
  ui.on('chat', (text) => net.send({ t: 'c', m: text }));
  ui.on('profile', (p) => { Object.assign(profile, p); store.set('campus_profile', profile); me.setLook(profile.color, profile.style); net.send({ t: 'p', color: profile.color, style: profile.style }); });
  ui.on('settings', (s) => {
    Object.assign(settings, s); store.set('campus_settings', settings);
    world.setSeason(settings.season === 'auto' ? currentSeason() : settings.season);
    for (const o of others.values()) o.tag.visible = settings.tags;
    me.tag.visible = settings.tags;
  });
  ui.on('teleport', (x, z) => {
    [x, z] = world.resolve(x, z, 0.5, world.heightAt(x, z));
    pos.set(x, world.heightAt(x, z), z); vy = 0; auto = null; marker.visible = false; sitting = false;
    cam.cur = cam.dist;
  });

  // 지도 · 장소 목록
  const places = [{ name: '정문', x: data.spawn[0], z: data.spawn[1] }];
  const seenNames = new Set(['정문']);
  for (const b of data.buildings) if (b.name && !seenNames.has(b.name) && seenNames.add(b.name)) places.push({ name: b.name, x: (b.door || b.c)[0], z: (b.door || b.c)[1], inside: !b.door, pts: b.pts });
  data.areas.forEach((a) => {
    const cx = a.pts.reduce((s, p) => s + p[0], 0) / a.pts.length, cz = a.pts.reduce((s, p) => s + p[1], 0) / a.pts.length;
    if (a.kind === 'water') places.push({ name: a.name || '연못', x: a.pts[0][0], z: a.pts[0][1] });
    else if (a.name) places.push({ name: a.name, x: cx, z: cz });
  });
  for (const p of places) if (p.inside) { const [x, z] = world.resolve(p.x, p.z, 3, 0); p.x = x; p.z = z; }
  ui.setMap(world.mapCanvas(), world.hx, world.hz, places);

  // ── 한 프레임 ─────────────────────────────────────────────────────────────────
  const resize = () => { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  addEventListener('resize', resize); resize();
  const clock = new THREE.Clock(), tmp = new THREE.Vector3(), target = new THREE.Vector3(), camRay = new THREE.Raycaster();
  let time = 0, lastTimeSet = -1, frames = 0, fpsT = 0, slow = 0, mapT = 1;

  function step(dt) {
    // 방향: 카메라가 보는 쪽이 앞
    let fwd = 0, right = 0;
    if (!typing()) {
      if (keys.has('KeyW') || keys.has('ArrowUp')) fwd += 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) fwd -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) right += 1;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) right -= 1;
      if (keys.has('KeyQ')) cam.yaw += dt * 1.9;
      if (keys.has('KeyE')) cam.yaw -= dt * 1.9;
      if (keys.has('Space') && grounded) { vy = 8.2; grounded = false; sitting = false; }
    }
    fwd += -stick.y; right += stick.x;
    let run = keys.has('ShiftLeft') || keys.has('ShiftRight') || stick.mag > 0.92 || ui.runHeld;
    const fx = -Math.sin(cam.yaw), fz = -Math.cos(cam.yaw);
    let mx = fx * fwd + -fz * right, mz = fz * fwd + fx * right;
    let mag = Math.hypot(mx, mz);
    if (mag > 0.05) { auto = null; marker.visible = false; sitting = false; }
    else if (auto) {
      const dx = auto.x - pos.x, dz = auto.z - pos.z, d = Math.hypot(dx, dz);
      auto.t += dt;
      if (d < 0.5 || auto.t > 60) { auto = null; marker.visible = false; }
      else { mx = dx / d; mz = dz / d; mag = 1; run = d > 25; }
    }
    let anim = A.IDLE;
    if (mag > 0.05) {
      mx /= Math.max(mag, 1); mz /= Math.max(mag, 1);
      const speed = (run ? 11.5 : 5.2) * Math.min(1, mag);
      const ox = pos.x, oz = pos.z;
      let [nx, nz] = world.resolve(pos.x + mx * speed * dt, pos.z + mz * speed * dt, 0.42, pos.y);
      if (world.inWater(nx, nz)) { nx = ox; nz = oz; }
      if (auto && Math.hypot(nx - ox, nz - oz) < speed * dt * 0.25) { auto.stuck = (auto.stuck || 0) + dt; if (auto.stuck > 0.8) { auto = null; marker.visible = false; } }
      pos.x = nx; pos.z = nz;
      heading = lerpAngle(heading, Math.atan2(mx, mz), 1 - Math.exp(-dt * 12));
      anim = run ? A.RUN : A.WALK;
    }
    const ground = world.heightAt(pos.x, pos.z);
    if (!grounded || pos.y > ground + 0.02) {
      vy -= 24 * dt; pos.y += vy * dt;
      if (pos.y <= ground) { pos.y = ground; vy = 0; grounded = true; } else { grounded = false; anim = A.JUMP; }
    } else { pos.y = ground; grounded = true; }
    if (sitting && anim === A.IDLE) anim = A.SIT;
    me.anim = anim;
    me.emote = sitting ? 'sit' : me.emote === 'sit' ? null : me.emote;
    me.group.position.copy(pos);
    me.group.rotation.y = heading;
    net.setState(pos.x, pos.y, pos.z, heading, anim);
  }

  function placeCamera(dt) {
    target.set(pos.x, pos.y + 1.55, pos.z);
    const cp = Math.cos(cam.pitch);
    tmp.set(Math.sin(cam.yaw) * cp, Math.sin(cam.pitch), Math.cos(cam.yaw) * cp);
    let want = cam.dist;
    // 건물에 가리면 카메라를 당긴다
    camRay.set(target, tmp); camRay.far = cam.dist + 0.5;
    const hit = camRay.intersectObject(world.buildingGroup, true)[0];
    if (hit) want = Math.max(0.6, hit.distance - 0.45);
    // 나무 잎 속이면 잎 밖으로 나올 때까지 당긴다
    for (let k = 0; k < 14 && want > 2.4; k++) {
      if (!world.inCrown(target.x + tmp.x * want, target.y + tmp.y * want, target.z + tmp.z * want)) break;
      want -= 0.7;
    }
    cam.cur = want < cam.cur ? want : lerp(cam.cur, want, 1 - Math.exp(-dt * 5));
    camera.position.copy(target).addScaledVector(tmp, cam.cur);
    const floor = world.heightAt(camera.position.x, camera.position.z) + 0.7;
    if (camera.position.y < floor) camera.position.y = floor;
    camera.lookAt(target);
    me.body.visible = cam.cur > 1.1; // 아주 가까우면 1인칭처럼
  }

  function frame() {
    requestAnimationFrame(frame);
    // 화면이 느린 기기에서도 걷는 속도가 같도록, 지난 시간을 잘게 나눠 여러 번 움직인다
    const elapsed = Math.min(clock.getDelta(), 0.3), dt = Math.min(elapsed, 0.05);
    time += elapsed;
    const hour = settings.time === 'real' ? new Date().getHours() + new Date().getMinutes() / 60 : settings.hour;
    if (Math.abs(hour - lastTimeSet) > 0.004) { world.setTime(hour); lastTimeSet = hour; }
    for (let left = elapsed; left > 1e-4; left -= 0.05) step(Math.min(left, 0.05));
    const now = performance.now() / 1000;
    for (const o of others.values()) { o.follow(now, dt); o.animate(dt); }
    me.animate(dt);
    placeCamera(dt);
    world.update(elapsed, time, camera, pos);
    if (marker.visible) { marker.scale.setScalar(1 + Math.sin(time * 6) * 0.12); marker.material.opacity = 0.6 + Math.sin(time * 6) * 0.25; }
    renderer.render(scene, camera);
    mapT += elapsed;
    if (mapT > 0.1) { mapT = 0; ui.updateMap(pos.x, pos.z, heading, cam.yaw, [...others.values()].map((o) => [o.group.position.x, o.group.position.z, o.color, o.name])); }
    // 계속 느리면 화질을 낮추라고 한 번 알려 준다
    frames++; fpsT += elapsed;
    if (fpsT > 4) { if (frames / fpsT < 22 && settings.quality !== 'low') slow++; else slow = 0; if (slow === 2) ui.toast('화면이 느리면 설정에서 화질을 낮춰 주시기 바랍니다.', 7000); frames = 0; fpsT = 0; }
  }

  world.setTime(settings.time === 'real' ? new Date().getHours() + new Date().getMinutes() / 60 : settings.hour);
  window.__campus = { world, me, pos, cam, settings, others, net, scene, camera, renderer };
  // 첫 화면을 한 번 그려 셰이더를 준비한 뒤 가림막을 걷는다
  step(0.016); placeCamera(1); world.update(0, 0, camera, pos); renderer.render(scene, camera);
  ui.ready(qs.get('help') === '0');
  frame();
}

load().then(start).catch((e) => { console.error(e); ui.fatal(`캠퍼스를 불러오지 못했습니다. 페이지를 새로 고쳐 주시기 바랍니다. (${e.message})`); });
