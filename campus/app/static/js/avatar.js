// 아바타 — 간단한 사람 모형과 걷기 · 뛰기 · 감정 표현 동작
import * as THREE from '../vendor/three.module.min.js';
import { textCanvas, lerp, lerpAngle, clamp } from './util.js';

export const STYLES = [
  { key: 'cadet', name: '정복' },
  { key: 'casual', name: '평상복' },
  { key: 'sport', name: '운동복' },
  { key: 'coat', name: '코트' },
];
export const COLORS = ['#3b6fd4', '#1f8a70', '#d9534f', '#e0932b', '#8e5bd0', '#d4587f', '#3aa7c9', '#5b6472', '#f2f2f0', '#22262e'];
export const EMOTES = { wave: '👋', cheer: '🙌', sit: '🪑', clap: '👏', heart: '❤️' };
export const A = { IDLE: 0, WALK: 1, RUN: 2, JUMP: 3, SIT: 4, DRIVE: 5 };

const SKIN = 0xf0c8a0, HAIR = 0x24201d;
const lam = (color) => new THREE.MeshLambertMaterial({ color });

function part(geo, mat, x, y, z, parent) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  parent.add(m);
  return m;
}

export class Avatar {
  constructor(name, color = COLORS[0], style = 'cadet', self = false) {
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);
    this.name = name; this.self = self;
    this.color = color; this.style = style;
    this.anim = A.IDLE; this.phase = Math.random() * 6; this.speed = 0;
    this.emote = null; this.emoteT = 0;
    this.build();
    this.tag = this.makeSprite(textCanvas(name, { size: 40, bg: self ? 'rgba(59,111,212,0.86)' : 'rgba(12,18,38,0.72)', pad: 16 }), 2.02, 0.0085);
    this.bubble = null; this.bubbleT = 0;
    // 다른 사람: 받은 위치를 조금 늦게 따라가 부드럽게 보이게 한다
    this.buf = [];
  }

  makeSprite(canvas, y, k) {
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false, fog: false }));
    sp.scale.set(canvas.width * k, canvas.height * k, 1);
    sp.position.y = y + (canvas.height * k) / 2;
    sp.renderOrder = 6;
    this.group.add(sp);
    return sp;
  }

  // 사람 모형: 매끈한 몸통(회전체) · 두 마디 팔다리(팔꿈치 · 무릎) · 얼굴 · 머리카락 · 옷차림별 소품
  build() {
    this.body.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    this.body.clear();
    const s = this.style, top = new THREE.Color(this.color).getHex();
    const navy = 0x1b2947;
    const topCol = s === 'cadet' ? navy : top;
    const legCol = s === 'cadet' ? navy : s === 'sport' ? 0x23262c : s === 'coat' ? 0x343a44 : 0x34415a;
    const shoe = s === 'sport' ? 0xf4f4f2 : s === 'casual' ? 0xe9e6df : 0x17171a;
    const mTop = lam(topCol), mLeg = lam(legCol), mSkin = lam(SKIN), mHair = lam(HAIR), mShoe = lam(shoe), mAcc = lam(top), mDark = lam(0x14161a), mWhite = lam(0xf5f5f2), mGold = lam(0xd8b24a);
    const SEG = 24;
    const lathe = (pts, mat, parent, y = 0, sz = 0.7) => {
      const m = part(new THREE.LatheGeometry(pts.map(([r, h]) => new THREE.Vector2(r, h)), SEG), mat, 0, y, 0, parent);
      m.scale.set(1, 1, sz);
      return m;
    };
    this.hips = new THREE.Group(); this.hips.position.y = 0.92; this.body.add(this.hips);
    // 몸통: 엉덩이 → 허리 → 가슴 → 어깨 → 목
    const long = s === 'coat';
    lathe([[0.001, long ? -0.42 : -0.1], [long ? 0.215 : 0.168, long ? -0.42 : -0.1], [0.186, 0.0], [0.176, 0.1], [0.162, 0.22], [0.178, 0.34], [0.196, 0.44], [0.19, 0.5], [0.15, 0.555], [0.075, 0.59], [0.06, 0.62], [0.001, 0.62]], mTop, this.hips, 0, 0.68);
    for (const x of [-0.19, 0.19]) part(new THREE.SphereGeometry(0.072, 16, 12), mTop, x, 0.505, 0, this.hips).scale.set(1, 0.85, 0.95);
    // 목 · 머리
    part(new THREE.CylinderGeometry(0.047, 0.055, 0.1, 16), mSkin, 0, 0.64, 0, this.hips);
    this.head = new THREE.Group(); this.head.position.set(0, 0.795, 0); this.hips.add(this.head);
    part(new THREE.SphereGeometry(0.112, 28, 22), mSkin, 0, 0, 0, this.head).scale.set(0.93, 1.12, 1.0);
    part(new THREE.SphereGeometry(0.06, 16, 12), mSkin, 0, -0.075, 0.03, this.head).scale.set(1.15, 0.8, 1.05);      // 턱
    for (const x of [-0.1, 0.1]) part(new THREE.SphereGeometry(0.024, 10, 8), mSkin, x, -0.005, 0, this.head).scale.set(0.5, 1.2, 0.8); // 귀
    part(new THREE.SphereGeometry(0.017, 10, 8), mSkin, 0, -0.022, 0.108, this.head).scale.set(0.9, 1.2, 1);          // 코
    for (const x of [-0.04, 0.04]) {
      part(new THREE.SphereGeometry(0.0165, 12, 10), mWhite, x, 0.012, 0.094, this.head).scale.set(1.25, 0.8, 0.55);
      part(new THREE.SphereGeometry(0.0085, 10, 8), mDark, x, 0.012, 0.1035, this.head).scale.set(1, 1, 0.5);
      part(new THREE.BoxGeometry(0.036, 0.007, 0.008), mHair, x, 0.037, 0.098, this.head).rotation.z = x > 0 ? -0.1 : 0.1;
    }
    part(new THREE.BoxGeometry(0.036, 0.006, 0.006), lam(0xb0685c), 0, -0.058, 0.097, this.head);                      // 입
    // 머리카락: 윗머리 + 뒷머리 + 앞머리
    part(new THREE.SphereGeometry(0.119, 28, 16, 0, Math.PI * 2, 0, Math.PI * 0.5), mHair, 0, 0.012, -0.008, this.head).scale.set(0.96, 1.1, 1.03);
    part(new THREE.SphereGeometry(0.116, 24, 14, Math.PI * 0.08, Math.PI * 0.84, Math.PI * 0.3, Math.PI * 0.42), mHair, 0, 0.0, -0.012, this.head).rotation.y = Math.PI;
    if (s !== 'cadet') part(new THREE.SphereGeometry(0.06, 16, 10), mHair, 0.015, 0.088, 0.062, this.head).scale.set(1.5, 0.42, 0.75);
    if (s === 'cadet') {
      // 정모: 위가 넓은 모자 몸통 · 띠 · 챙 · 모표
      const cap = new THREE.Group(); cap.position.set(0, 0.092, 0); this.head.add(cap);
      part(new THREE.CylinderGeometry(0.152, 0.118, 0.07, 28), lam(navy), 0, 0.045, 0, cap);
      part(new THREE.CylinderGeometry(0.152, 0.152, 0.012, 28), lam(navy), 0, 0.085, 0, cap);
      part(new THREE.CylinderGeometry(0.119, 0.119, 0.03, 28), mDark, 0, 0.0, 0, cap);
      const visor = part(new THREE.CylinderGeometry(0.13, 0.13, 0.008, 24, 1, false, -Math.PI / 2 + 0.25, Math.PI - 0.5), mDark, 0, -0.012, 0.035, cap);
      visor.rotation.x = 0.22; visor.scale.set(1, 1, 0.75);
      part(new THREE.SphereGeometry(0.02, 10, 8), mGold, 0, 0.04, 0.128, cap).scale.set(1, 1.2, 0.4);
      // 정복: 넥타이 · 금단추 · 견장 · 허리띠
      part(new THREE.BoxGeometry(0.2, 0.012, 0.012), mWhite, 0, 0.575, 0.075, this.hips);
      part(new THREE.BoxGeometry(0.035, 0.2, 0.012), mAcc, 0, 0.455, 0.128, this.hips);
      for (let k = 0; k < 4; k++) part(new THREE.SphereGeometry(0.011, 8, 6), mGold, 0.035, 0.42 - k * 0.085, 0.127 - (k === 0 ? 0.006 : 0), this.hips);
      for (const x of [-0.185, 0.185]) part(new THREE.BoxGeometry(0.085, 0.012, 0.06), mAcc, x, 0.572, 0, this.hips);
      lathe([[0.184, 0.0], [0.19, 0.0], [0.19, 0.045], [0.184, 0.045]], mDark, this.hips, 0.085, 0.7);
      part(new THREE.BoxGeometry(0.04, 0.035, 0.012), mGold, 0, 0.108, 0.133, this.hips);
    } else if (s === 'sport') {
      lathe([[0.076, 0.585], [0.086, 0.6], [0.08, 0.635], [0.066, 0.64]], mWhite, this.hips, 0, 0.8);     // 옷깃
      part(new THREE.BoxGeometry(0.012, 0.42, 0.012), mWhite, 0, 0.36, 0.127, this.hips);                 // 지퍼
    } else if (s === 'coat') {
      lathe([[0.082, 0.56], [0.1, 0.59], [0.092, 0.645], [0.07, 0.65]], lam(0xc9b79a), this.hips, 0, 0.9); // 목도리
      for (let k = 0; k < 3; k++) part(new THREE.SphereGeometry(0.012, 8, 6), mDark, 0.04, 0.38 - k * 0.13, 0.128, this.hips);
    } else {
      lathe([[0.168, -0.1], [0.19, -0.1], [0.19, -0.06], [0.168, -0.06]], lam(0x2a2f3a), this.hips, 0, 0.7); // 밑단
    }
    // 팔다리: 위·아래 두 마디
    const limb = (x, y, upLen, upR, loLen, loR, upMat, loMat) => {
      const pivot = new THREE.Group(); pivot.position.set(x, y, 0); this.hips.add(pivot);
      part(new THREE.CapsuleGeometry(upR, upLen - upR * 1.4, 6, 16), upMat, 0, -upLen / 2, 0, pivot);
      const joint = new THREE.Group(); joint.position.y = -upLen; pivot.add(joint);
      part(new THREE.SphereGeometry(upR * 0.96, 14, 10), upMat, 0, 0, 0, joint);
      part(new THREE.CapsuleGeometry(loR, loLen - loR * 1.4, 6, 16), loMat, 0, -loLen / 2, 0, joint);
      return { pivot, joint };
    };
    const sleeve = s === 'casual' ? mSkin : mTop;
    const aL = limb(-0.238, 0.5, 0.275, 0.05, 0.25, 0.041, mTop, sleeve), aR = limb(0.238, 0.5, 0.275, 0.05, 0.25, 0.041, mTop, sleeve);
    for (const a of [aL, aR]) {
      part(new THREE.SphereGeometry(0.043, 14, 10), mSkin, 0, -0.285, 0.005, a.joint).scale.set(0.8, 1.25, 1);
      if (s === 'sport') { part(new THREE.BoxGeometry(0.012, 0.25, 0.03), mWhite, a === aL ? -0.05 : 0.05, -0.14, 0, a.pivot); }
      if (s === 'cadet') part(new THREE.CylinderGeometry(0.044, 0.044, 0.02, 14), mGold, 0, -0.2, 0, a.joint);
    }
    const lL = limb(-0.092, -0.02, 0.43, 0.078, 0.42, 0.058, mLeg, mLeg), lR = limb(0.092, -0.02, 0.43, 0.078, 0.42, 0.058, mLeg, mLeg);
    for (const l of [lL, lR]) {
      const sh = part(new THREE.CapsuleGeometry(0.052, 0.13, 6, 14), mShoe, 0, -0.455, 0.052, l.joint);
      sh.rotation.x = Math.PI / 2; sh.scale.set(1, 1, 0.72);
      if (s === 'sport') part(new THREE.BoxGeometry(0.012, 0.4, 0.03), mWhite, l === lL ? -0.08 : 0.08, -0.2, 0, l.pivot);
    }
    this.armL = aL.pivot; this.armR = aR.pivot; this.elbowL = aL.joint; this.elbowR = aR.joint;
    this.legL = lL.pivot; this.legR = lR.pivot; this.kneeL = lL.joint; this.kneeR = lR.joint;
  }

  // 차를 타고 있으면 사람 대신 차를 보여 준다(차 모양은 main 이 Avatar.makeCar 로 넘겨준다)
  setCar(on) {
    if (on === !!this.car) return;
    if (on && Avatar.makeCar) { this.car = Avatar.makeCar(this.color); this.group.add(this.car); this.body.visible = false; this.tag.position.y += 0.4; }
    else if (this.car) { this.group.remove(this.car); this.car.material.dispose(); this.car = null; this.body.visible = true; this.tag.position.y -= 0.4; }
  }

  setLook(color, style) {
    if (color === this.color && style === this.style) return;
    this.color = color; this.style = style;
    this.build();
  }

  say(text) {
    if (this.bubble) { this.group.remove(this.bubble); this.bubble.material.map.dispose(); this.bubble.material.dispose(); }
    const cv = textCanvas(text, { size: 38, bg: 'rgba(255,255,255,0.96)', color: '#131a2c', weight: 600, maxWidth: 620, maxLines: 3, tail: true, radius: 22 });
    this.bubble = this.makeSprite(cv, 2.5, 0.0095);
    this.bubbleT = 4 + Math.min(4, text.length * 0.08);
  }

  play(kind) { this.emote = kind; this.emoteT = kind === 'sit' ? 1e9 : 2.6; if (EMOTES[kind] && kind !== 'sit') this.say(EMOTES[kind]); }

  // 다른 사람의 위치 기록(서버가 초당 10번 보낸다)
  push(x, y, z, r, a, now) {
    this.buf.push({ t: now, x, y, z, r, a });
    if (this.buf.length > 12) this.buf.shift();
  }

  follow(now, dt) {
    const b = this.buf;
    if (!b.length) return;
    const t = now - 0.16;
    let i = b.length - 1;
    while (i > 0 && b[i - 1].t > t) i--;
    const p1 = b[i], p0 = b[Math.max(0, i - 1)];
    const k = p1.t === p0.t ? 1 : clamp((t - p0.t) / (p1.t - p0.t), 0, 1.3);
    const g = this.group.position;
    const far = Math.hypot(p1.x - g.x, p1.z - g.z) > 30;
    const nx = lerp(p0.x, p1.x, k), ny = lerp(p0.y, p1.y, k), nz = lerp(p0.z, p1.z, k);
    if (far) g.set(p1.x, p1.y, p1.z); else g.set(lerp(g.x, nx, 0.5), lerp(g.y, ny, 0.5), lerp(g.z, nz, 0.5));
    this.group.rotation.y = lerpAngle(this.group.rotation.y, lerpAngle(p0.r, p1.r, clamp(k, 0, 1)), 0.35);
    this.anim = p1.a;
    this.setCar(this.anim === A.DRIVE);
    if (this.anim !== A.SIT && this.emote === 'sit') this.emote = null;
    if (this.anim === A.SIT) this.emote = 'sit';
  }

  animate(dt) {
    const a = this.emote === 'sit' ? A.SIT : this.anim;
    const moving = a === A.WALK || a === A.RUN;
    const rate = a === A.RUN ? 13 : 8.5, amp = a === A.RUN ? 1.0 : 0.62;
    if (moving) this.phase += dt * rate;
    this.speed = lerp(this.speed, moving ? 1 : 0, 1 - Math.exp(-dt * 10));
    const sw = Math.sin(this.phase) * amp * this.speed;
    const idle = Math.sin(performance.now() * 0.002 + this.phase) * 0.03;
    let lL = sw, lR = -sw, aL = -sw * 0.9, aR = sw * 0.9, aLz = 0.06, aRz = -0.06, lean = a === A.RUN ? 0.16 * this.speed : 0.04 * this.speed, hip = 0.92 + Math.abs(Math.cos(this.phase)) * 0.035 * this.speed + idle * 0.3;
    // 무릎은 다리가 뒤에서 앞으로 넘어올 때 굽히고, 팔꿈치는 걸을수록 더 굽힌다
    let kL = Math.max(0, Math.sin(this.phase + 1.9)) * 1.25 * amp * this.speed + 0.04, kR = Math.max(0, Math.sin(this.phase + 1.9 + Math.PI)) * 1.25 * amp * this.speed + 0.04;
    let eL = -0.18 - (a === A.RUN ? 1.1 : 0.3) * this.speed, eR = eL;
    if (a === A.JUMP) { lL = -0.7; lR = 0.2; kL = 1.2; kR = 0.5; aL = -2.2; aR = -2.2; aLz = 0.3; aRz = -0.3; eL = eR = -0.4; }
    if (a === A.SIT) { lL = lR = -1.5; kL = kR = 1.45; hip = 0.5; aL = aR = -0.55; eL = eR = -0.5; lean = -0.06; }
    if (this.emoteT > 0 && this.emote && this.emote !== 'sit') {
      this.emoteT -= dt;
      const t = performance.now() * 0.012;
      eL = eR = -0.3;
      if (this.emote === 'wave') { aR = -2.7; eR = -0.5 + Math.sin(t) * 0.4; aRz = -0.25 + Math.sin(t) * 0.45; }
      else if (this.emote === 'cheer') { aL = aR = -2.9; aLz = 0.3 + Math.sin(t) * 0.15; aRz = -0.3 - Math.sin(t) * 0.15; hip += Math.abs(Math.sin(t * 0.7)) * 0.1; }
      else if (this.emote === 'clap') { eL = eR = -1.0; aL = aR = -0.9; aLz = -0.5 - Math.sin(t * 1.6) * 0.22; aRz = 0.5 + Math.sin(t * 1.6) * 0.22; }
      else if (this.emote === 'heart') { aL = aR = -2.5; aLz = -0.55; aRz = 0.55; }
      if (this.emoteT <= 0) this.emote = null;
    }
    const k = 1 - Math.exp(-dt * 16);
    this.legL.rotation.x = lerp(this.legL.rotation.x, lL, k); this.legR.rotation.x = lerp(this.legR.rotation.x, lR, k);
    this.armL.rotation.x = lerp(this.armL.rotation.x, aL, k); this.armR.rotation.x = lerp(this.armR.rotation.x, aR, k);
    this.armL.rotation.z = lerp(this.armL.rotation.z, aLz, k); this.armR.rotation.z = lerp(this.armR.rotation.z, aRz, k);
    this.kneeL.rotation.x = lerp(this.kneeL.rotation.x, kL, k); this.kneeR.rotation.x = lerp(this.kneeR.rotation.x, kR, k);
    this.elbowL.rotation.x = lerp(this.elbowL.rotation.x, eL, k); this.elbowR.rotation.x = lerp(this.elbowR.rotation.x, eR, k);
    this.hips.position.y = lerp(this.hips.position.y, hip, k);
    this.hips.rotation.x = lerp(this.hips.rotation.x, lean, k);
    if (this.bubble) {
      this.bubbleT -= dt;
      this.bubble.material.opacity = clamp(this.bubbleT * 2, 0, 1);
      if (this.bubbleT <= 0) { this.group.remove(this.bubble); this.bubble.material.map.dispose(); this.bubble.material.dispose(); this.bubble = null; }
    }
  }

  dispose() {
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); } });
  }
}
