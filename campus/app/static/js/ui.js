// 화면 위의 조작부 — 채팅 · 미니맵 · 지도 · 꾸미기 · 설정 · 안내
import { COLORS, STYLES, EMOTES } from './avatar.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class UI {
  constructor(cfg, settings, profile) {
    this.cfg = cfg; this.settings = settings; this.profile = profile;
    this.handlers = {}; this.runHeld = false; this.unread = 0;
    this.bindPanels();
    this.bindChat();
    this.bindProfile();
    this.bindSettings();
    $('me-name').textContent = cfg.name || '';
    // 휴대전화에서는 채팅을 접어 두고 시작한다(조이스틱 자리를 비운다)
    if (matchMedia('(pointer: coarse)').matches) $('chat').classList.add('folded');
    this.syncChatToggle();
  }

  on(name, fn) { this.handlers[name] = fn; }
  emit(name, ...args) { if (this.handlers[name]) this.handlers[name](...args); }

  loading(text) { $('load-text').textContent = text; }
  // 관리자가 정한 전체 설정: 채팅 끄기, 관리자에게만 관리 화면 버튼
  applySite(site, admin) {
    if (!site.chat) $('chat').hidden = true;
    const b = $('admin-link'); if (b) b.hidden = !admin;
  }
  ready(skipHelp) {
    $('loading').classList.add('gone');
    setTimeout(() => $('loading').remove(), 700);
    document.body.classList.add('ready');
    let seen = !!skipHelp;
    try { seen = seen || localStorage.getItem('campus_help_seen') === '1'; } catch (e) { /* 무시 */ }
    if (!seen) { this.open('help'); try { localStorage.setItem('campus_help_seen', '1'); } catch (e) { /* 무시 */ } }
  }
  fatal(text, reload) {
    const box = $('loading');
    if (box) box.classList.remove('gone'); else document.body.insertAdjacentHTML('beforeend', '<div id="loading"><div class="load-card"><p id="load-text"></p></div></div>');
    document.querySelector('#loading .spinner')?.remove();
    $('load-text').textContent = text;
    if (reload) $('load-text').insertAdjacentHTML('afterend', '<button class="btn primary" onclick="location.reload()">새로 고침</button>');
  }
  toast(text, ms = 3800) {
    const el = document.createElement('div');
    el.className = 'toast'; el.textContent = text;
    $('toasts').appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, ms);
  }

  // ── 패널 ──────────────────────────────────────────────────────────────────────
  bindPanels() {
    document.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => this.toggle(b.dataset.open)));
    document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => this.closeAll()));
    document.querySelectorAll('.panel').forEach((p) => p.addEventListener('pointerdown', (e) => { if (e.target === p) this.closeAll(); }));
    $('emote-list').addEventListener('click', (e) => { const b = e.target.closest('[data-emote]'); if (b) { this.emit('emote', b.dataset.emote); this.closeAll(); } });
    $('btn-jump').addEventListener('pointerdown', (e) => { e.preventDefault(); this.emit('jump'); });
    const run = $('btn-run');
    run.addEventListener('pointerdown', (e) => { e.preventDefault(); this.runHeld = !this.runHeld; run.classList.toggle('on', this.runHeld); });
    $('btn-view').addEventListener('click', () => this.emit('view'));
    $('btn-car').addEventListener('click', () => this.emit('car'));
    this.bindMapSize();
  }
  setView(v) { $('btn-view').querySelector('span').textContent = v === 'first' ? '1인칭' : '3인칭'; }
  setCar(on) { $('btn-car').classList.toggle('on', on); $('btn-car').querySelector('span').textContent = on ? '내리기' : '차 타기'; $('speed').hidden = !on; $('btn-jump').textContent = on ? '브레이크' : '점프'; }
  setSpeed(kmh) { if (kmh !== this.kmh) { this.kmh = kmh; $('speed-n').textContent = kmh; } }

  // 미니맵 크기: 모서리 손잡이를 끌거나 미니맵 위에서 휠을 굴려 바꾸고, 손잡이를 두 번 누르면 기본 크기로 돌아간다
  bindMapSize() {
    const box = $('mapbox'), cv = $('minimap'), grip = $('map-grip'), DEF = matchMedia('(pointer: coarse)').matches ? 116 : 150;
    const set = (px, save = true) => {
      const size = Math.round(Math.min(Math.min(innerWidth, innerHeight) - 110, innerWidth - 210, Math.max(90, px)));
      box.style.width = box.style.height = `${size}px`;
      cv.width = cv.height = Math.round(size * Math.min(devicePixelRatio || 1, 2));
      this.mapSize = size;
      document.documentElement.style.setProperty('--map', `${size}px`);
      if (save) { this.mapWant = size; try { localStorage.setItem('campus_map_size', String(size)); } catch (e) { /* 무시 */ } }
    };
    let saved = NaN;
    try { saved = parseFloat(localStorage.getItem('campus_map_size')); } catch (e) { /* 무시 */ }
    this.mapWant = isFinite(saved) ? saved : DEF;
    set(this.mapWant, false);
    let drag = null;
    grip.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); grip.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, size: this.mapSize }; });
    grip.addEventListener('pointermove', (e) => { if (drag) set(drag.size + Math.max(drag.x - e.clientX, e.clientY - drag.y)); });
    grip.addEventListener('pointerup', () => { drag = null; });
    grip.addEventListener('dblclick', (e) => { e.stopPropagation(); set(DEF); this.toast('지도를 기본 크기로 되돌렸습니다.', 1600); });
    grip.addEventListener('click', (e) => e.stopPropagation());
    cv.addEventListener('wheel', (e) => { e.preventDefault(); set(this.mapSize * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    cv.addEventListener('click', () => this.open('map'));
    // 화면 크기가 바뀌면(휴대전화 회전 등) 줄어들었던 지도를 원하던 크기로 다시 맞춘다
    addEventListener('resize', () => set(this.mapWant, false));
  }

  open(name) { this.closeAll(); const p = $(`panel-${name}`); if (p) { p.classList.add('open'); if (name === 'map') this.drawBigMap(); } }
  toggle(name) { const p = $(`panel-${name}`); if (p && p.classList.contains('open')) this.closeAll(); else this.open(name); }
  toggleMap() { this.toggle('map'); }
  closeAll() { document.querySelectorAll('.panel.open').forEach((p) => p.classList.remove('open')); $('chat-input').blur(); }

  // ── 채팅 ──────────────────────────────────────────────────────────────────────
  bindChat() {
    const input = $('chat-input'), form = $('chat-form');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (text) this.emit('chat', text.slice(0, 300));
      input.value = '';
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') input.blur(); e.stopPropagation(); });
    input.addEventListener('focus', () => { $('chat').classList.add('active'); this.unread = 0; this.badge(); });
    input.addEventListener('blur', () => $('chat').classList.remove('active'));
    $('chat-toggle').addEventListener('click', () => { $('chat').classList.toggle('folded'); this.syncChatToggle(); this.unread = 0; this.badge(); });
  }
  syncChatToggle() { $('chat-toggle').setAttribute('aria-expanded', String(!$('chat').classList.contains('folded'))); }
  focusChat() { $('chat').classList.remove('folded'); this.syncChatToggle(); $('chat-input').focus(); }
  badge() { const b = $('chat-badge'); b.textContent = this.unread > 9 ? '9+' : this.unread; b.hidden = !this.unread; }
  line(html, cls) {
    const log = $('chat-log'), el = document.createElement('div');
    el.className = `msg ${cls || ''}`; el.innerHTML = html;
    log.appendChild(el);
    while (log.children.length > 80) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
    if ($('chat').classList.contains('folded')) { this.unread++; this.badge(); }
  }
  addChat(m) {
    const t = new Date(m.ts || Date.now());
    const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    this.line(`<span class="who" style="color:${/^#[0-9a-f]{6}$/i.test(m.color) ? m.color : '#9ec1ff'}">${esc(m.name)}</span><span class="txt">${esc(m.m)}</span><span class="at">${hm}</span>`);
  }
  setChat(list) { $('chat-log').innerHTML = ''; (list || []).forEach((m) => this.addChat(m)); this.unread = 0; this.badge(); }
  system(text) { this.line(esc(text), 'sys'); }

  setConnected(ok) { $('conn').classList.toggle('off', !ok); $('conn').title = ok ? '연결됨' : '연결이 끊겨 다시 연결하고 있습니다'; $('online-count').textContent = ok ? $('online-count').textContent : '–'; }
  setOnline(names) {
    $('online-count').textContent = names.length;
    $('online-list').innerHTML = names.map((n, i) => `<li>${esc(n)}${i === 0 ? ' <em>(나)</em>' : ''}</li>`).join('');
  }

  // ── 꾸미기 ────────────────────────────────────────────────────────────────────
  bindProfile() {
    const sw = $('color-list'), st = $('style-list');
    sw.innerHTML = COLORS.map((c) => `<button type="button" class="swatch" data-color="${c}" style="background:${c}" aria-label="색 ${c}"></button>`).join('');
    st.innerHTML = STYLES.map((s) => `<button type="button" class="chip" data-style="${s.key}">${s.name}</button>`).join('');
    const mark = () => {
      sw.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('on', b.dataset.color === this.profile.color));
      st.querySelectorAll('.chip').forEach((b) => b.classList.toggle('on', b.dataset.style === this.profile.style));
    };
    sw.addEventListener('click', (e) => { const b = e.target.closest('.swatch'); if (b) { this.emit('profile', { color: b.dataset.color }); mark(); } });
    st.addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) { this.emit('profile', { style: b.dataset.style }); mark(); } });
    mark();
    $('emote-list').innerHTML = Object.entries(EMOTES).map(([k, v]) => `<button type="button" class="emote" data-emote="${k}" title="${{ wave: '인사', cheer: '환호', sit: '앉기', clap: '박수', heart: '하트' }[k]}">${v}</button>`).join('');
  }

  // ── 설정 ──────────────────────────────────────────────────────────────────────
  bindSettings() {
    const s = this.settings, real = $('set-real'), hour = $('set-hour'), label = $('set-hour-label');
    const show = () => { label.textContent = s.time === 'real' ? '지금 시각' : `${String(Math.floor(s.hour)).padStart(2, '0')}:${String(Math.round((s.hour % 1) * 60)).padStart(2, '0')}`; hour.disabled = s.time === 'real'; };
    real.checked = s.time === 'real'; hour.value = s.hour; $('set-season').value = s.season; $('set-quality').value = s.quality; $('set-tags').checked = s.tags;
    real.addEventListener('change', () => { this.emit('settings', { time: real.checked ? 'real' : 'fixed' }); show(); });
    hour.addEventListener('input', () => { this.emit('settings', { hour: +hour.value }); show(); });
    $('set-season').addEventListener('change', (e) => this.emit('settings', { season: e.target.value }));
    $('set-tags').addEventListener('change', (e) => this.emit('settings', { tags: e.target.checked }));
    $('set-quality').addEventListener('change', (e) => { this.emit('settings', { quality: e.target.value }); this.toast('화질은 페이지를 새로 고치면 적용됩니다.'); $('quality-reload').hidden = false; });
    $('quality-reload').addEventListener('click', () => location.reload());
    show();
  }

  // ── 조이스틱(터치) ────────────────────────────────────────────────────────────
  joystick() {
    const state = { x: 0, y: 0, mag: 0 }, base = $('stick'), knob = $('stick-knob');
    let id = null;
    const set = (e) => {
      const r = base.getBoundingClientRect(), R = r.width / 2;
      let dx = (e.clientX - (r.left + R)) / R, dy = (e.clientY - (r.top + R)) / R;
      const m = Math.hypot(dx, dy);
      if (m > 1) { dx /= m; dy /= m; }
      state.x = dx; state.y = dy; state.mag = Math.min(1, m);
      knob.style.transform = `translate(${dx * R * 0.6}px, ${dy * R * 0.6}px)`;
    };
    base.addEventListener('pointerdown', (e) => { id = e.pointerId; base.setPointerCapture(id); set(e); e.preventDefault(); });
    base.addEventListener('pointermove', (e) => { if (e.pointerId === id) set(e); });
    const end = (e) => { if (e.pointerId !== id) return; id = null; state.x = state.y = state.mag = 0; knob.style.transform = ''; };
    base.addEventListener('pointerup', end); base.addEventListener('pointercancel', end);
    return state;
  }

  // ── 지도 ──────────────────────────────────────────────────────────────────────
  setMap(canvas, hx, hz, places) {
    this.map = { canvas, hx, hz, places, s: canvas.width / (2 * hx) };
    $('place-list').innerHTML = places.map((p, i) => `<button type="button" class="chip" data-place="${i}">${esc(p.name)}</button>`).join('');
    $('place-list').addEventListener('click', (e) => { const b = e.target.closest('[data-place]'); if (b) { const p = places[+b.dataset.place]; this.emit('teleport', p.x, p.z); this.closeAll(); } });
    const big = $('bigmap');
    big.addEventListener('click', (e) => {
      const r = big.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * 2 * hx - hx, z = ((e.clientY - r.top) / r.height) * 2 * hz - hz;
      this.emit('teleport', x, z); this.closeAll();
    });
  }
  updateMap(x, z, heading, camYaw, others) {
    if (!this.map) return;
    this.last = { x, z, heading, others };
    // 지도가 커지면 그만큼 넓은 범위를 보여 준다(기본 크기에서 반경 150m)
    const cv = $('minimap'), g = cv.getContext('2d'), m = this.map, W = cv.width, view = Math.max(100, (this.mapSize || 150));
    const k = W / (2 * view);
    g.save();
    g.clearRect(0, 0, W, W);
    g.beginPath(); g.arc(W / 2, W / 2, W / 2 - 1, 0, Math.PI * 2); g.clip();
    g.fillStyle = '#4c7038'; g.fillRect(0, 0, W, W);
    g.drawImage(m.canvas, (x + m.hx - view) * m.s, (z + m.hz - view) * m.s, 2 * view * m.s, 2 * view * m.s, 0, 0, W, W);
    for (const o of others) {
      const ox = W / 2 + (o[0] - x) * k, oz = W / 2 + (o[1] - z) * k;
      if (Math.hypot(ox - W / 2, oz - W / 2) > W / 2 - 4) continue;
      g.beginPath(); g.arc(ox, oz, 4.5, 0, Math.PI * 2); g.fillStyle = o[2]; g.fill(); g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.stroke();
    }
    // 시야 방향 부채꼴과 내 위치 화살표
    g.translate(W / 2, W / 2);
    g.save(); g.rotate(-camYaw); g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, 46, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5); g.closePath(); g.fillStyle = 'rgba(255,255,255,0.22)'; g.fill(); g.restore();
    g.rotate(Math.PI - heading);
    g.beginPath(); g.moveTo(0, -9); g.lineTo(6.5, 7); g.lineTo(0, 3.5); g.lineTo(-6.5, 7); g.closePath();
    g.fillStyle = '#3b6fd4'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
    g.restore();
    const near = this.nearest(x, z);
    if (near !== this.nearName) { this.nearName = near; $('where').textContent = near; }
    if ($('panel-map').classList.contains('open')) this.drawBigMap();
  }
  nearest(x, z) {
    let best = null, bd = 70;
    for (const p of this.map.places) { const d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; best = p.name; } }
    return best ? `${best} 근처` : '경찰대학 캠퍼스';
  }
  drawBigMap() {
    if (!this.map || !this.last) return;
    const cv = $('bigmap'), m = this.map;
    if (cv.width !== m.canvas.width) { cv.width = m.canvas.width; cv.height = m.canvas.height; }
    const g = cv.getContext('2d'), s = m.s, P = (x, z) => [(x + m.hx) * s, (z + m.hz) * s];
    g.drawImage(m.canvas, 0, 0);
    // 화면에 줄여 보이는 비율만큼 글자를 키워 이름표가 너무 작아지지 않게 한다
    const f = Math.min(1.6, Math.max(1, (cv.width / (cv.clientWidth || cv.width)) * 0.75));
    g.font = `600 ${Math.round(15 * f)}px "Pretendard","Apple SD Gothic Neo","Malgun Gothic",sans-serif`; g.textAlign = 'center';
    for (const p of m.places) {
      const [px, pz] = P(p.x, p.z), w = g.measureText(p.name).width + 12 * f;
      g.fillStyle = 'rgba(11,18,38,0.78)'; g.beginPath(); g.roundRect(px - w / 2, pz - 26 * f, w, 20 * f, 6 * f); g.fill();
      g.fillStyle = '#fff'; g.fillText(p.name, px, pz - 11 * f);
    }
    for (const o of this.last.others) {
      const [ox, oz] = P(o[0], o[1]);
      g.beginPath(); g.arc(ox, oz, 6 * f, 0, Math.PI * 2); g.fillStyle = o[2]; g.fill(); g.lineWidth = 2 * f; g.strokeStyle = '#fff'; g.stroke();
      g.fillStyle = '#0b1226'; g.fillText(o[3], ox, oz + 22 * f);
    }
    const [x, z] = P(this.last.x, this.last.z);
    g.save(); g.translate(x, z); g.scale(f, f); g.rotate(Math.PI - this.last.heading);
    g.beginPath(); g.moveTo(0, -13); g.lineTo(9, 10); g.lineTo(0, 5); g.lineTo(-9, 10); g.closePath();
    g.fillStyle = '#3b6fd4'; g.fill(); g.lineWidth = 2.5; g.strokeStyle = '#fff'; g.stroke(); g.restore();
  }
}
