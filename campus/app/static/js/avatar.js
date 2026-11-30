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
export const A = { IDLE: 0, WALK: 1, RUN: 2, JUMP: 3, SIT: 4 };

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

  build() {
    this.body.clear();
    const s = this.style, top = new THREE.Color(this.color);
    const navy = 0x1c2a4a;
    const topCol = s === 'cadet' ? navy : top.getHex();
    const legCol = s === 'cadet' ? navy : s === 'sport' ? 0x2a2d33 : s === 'coat' ? 0x3a3f48 : 0x39445a;
    const shoe = s === 'sport' ? 0xf2f2f0 : 0x1b1b1d;
    const mTop = lam(topCol), mLeg = lam(legCol), mSkin = lam(SKIN), mHair = lam(HAIR), mShoe = lam(shoe), mAcc = lam(top.getHex());

    this.hips = new THREE.Group(); this.hips.position.y = 0.86; this.body.add(this.hips);
    const torsoH = s === 'coat' ? 0.78 : 0.6;
    this.torso = part(new THREE.CapsuleGeometry(0.2, torsoH - 0.3, 4, 10), mTop, 0, 0.3, 0, this.hips);
    this.torso.scale.set(1.08, 1, 0.78);
    if (s === 'coat') this.torso.position.y = 0.22;
    if (s === 'cadet') {
      // 정복: 넥타이 색 띠와 어깨 견장으로 고른 색을 드러낸다
      part(new THREE.BoxGeometry(0.07, 0.3, 0.02), mAcc, 0, 0.38, 0.165, this.hips);
      for (const x of [-0.2, 0.2]) part(new THREE.BoxGeometry(0.12, 0.03, 0.1), mAcc, x, 0.585, 0, this.hips);
      part(new THREE.BoxGeometry(0.42, 0.05, 0.3), lam(0x111111), 0, 0.05, 0, this.hips);
    }
    if (s === 'sport') for (const x of [-0.215, 0.215]) part(new THREE.BoxGeometry(0.02, 0.5, 0.06), lam(0xffffff), x, 0.3, 0, this.hips);
    this.head = part(new THREE.SphereGeometry(0.17, 16, 12), mSkin, 0, 0.82, 0, this.hips);
    part(new THREE.SphereGeometry(0.178, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), mHair, 0, 0.005, -0.012, this.head);
    for (const x of [-0.06, 0.06]) part(new THREE.SphereGeometry(0.02, 6, 6), lam(0x1a1a1a), x, 0.01, 0.158, this.head);
    part(new THREE.CylinderGeometry(0.06, 0.07, 0.1, 8), mSkin, 0, 0.65, 0, this.hips);
    if (s === 'cadet') {
      const cap = part(new THREE.CylinderGeometry(0.19, 0.175, 0.09, 16), lam(navy), 0, 0.13, 0, this.head);
      part(new THREE.CylinderGeometry(0.2, 0.2, 0.025, 16), lam(0x0e1424), 0, -0.035, 0.07, cap).scale.set(1, 1, 0.9);
      part(new THREE.BoxGeometry(0.05, 0.05, 0.01), lam(0xd9b34a), 0, 0.01, 0.185, cap);
    }
    const limb = (x, y, len, rad, mat, endMat, endGeo) => {
      const pivot = new THREE.Group(); pivot.position.set(x, y, 0); this.hips.add(pivot);
      part(new THREE.CapsuleGeometry(rad, len - rad * 2, 3, 8), mat, 0, -len / 2, 0, pivot);
      const end = part(endGeo, endMat, 0, -len, 0, pivot);
      return { pivot, end };
    };
    const hand = new THREE.SphereGeometry(0.058, 8, 6), foot = new THREE.BoxGeometry(0.13, 0.08, 0.26);
    this.armL = limb(-0.285, 0.55, 0.56, 0.062, mTop, mSkin, hand).pivot;
    this.armR = limb(0.285, 0.55, 0.56, 0.062, mTop, mSkin, hand).pivot;
    const lL = limb(-0.105, 0.03, 0.84, 0.078, mLeg, mShoe, foot), lR = limb(0.105, 0.03, 0.84, 0.078, mLeg, mShoe, foot);
    lL.end.position.z = lR.end.position.z = 0.05;
    this.legL = lL.pivot; this.legR = lR.pivot;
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
    let lL = sw, lR = -sw, aL = -sw * 0.9, aR = sw * 0.9, aLz = 0.06, aRz = -0.06, lean = a === A.RUN ? 0.16 * this.speed : 0.04 * this.speed, hip = 0.86 + Math.abs(Math.cos(this.phase)) * 0.035 * this.speed + idle * 0.3;
    if (a === A.JUMP) { lL = 0.5; lR = -0.25; aL = -2.2; aR = -2.2; aLz = 0.3; aRz = -0.3; }
    if (a === A.SIT) { lL = lR = -1.5; hip = 0.42; aL = aR = -0.5; lean = -0.08; }
    if (this.emoteT > 0 && this.emote && this.emote !== 'sit') {
      this.emoteT -= dt;
      const t = performance.now() * 0.012;
      if (this.emote === 'wave') { aR = -2.7; aRz = -0.25 + Math.sin(t) * 0.45; }
      else if (this.emote === 'cheer') { aL = aR = -2.9; aLz = 0.3 + Math.sin(t) * 0.15; aRz = -0.3 - Math.sin(t) * 0.15; hip += Math.abs(Math.sin(t * 0.7)) * 0.1; }
      else if (this.emote === 'clap') { aL = aR = -1.35; aLz = -0.5 - Math.sin(t * 1.6) * 0.22; aRz = 0.5 + Math.sin(t * 1.6) * 0.22; }
      else if (this.emote === 'heart') { aL = aR = -2.5; aLz = -0.55; aRz = 0.55; }
      if (this.emoteT <= 0) this.emote = null;
    }
    const k = 1 - Math.exp(-dt * 16);
    this.legL.rotation.x = lerp(this.legL.rotation.x, lL, k); this.legR.rotation.x = lerp(this.legR.rotation.x, lR, k);
    this.armL.rotation.x = lerp(this.armL.rotation.x, aL, k); this.armR.rotation.x = lerp(this.armR.rotation.x, aR, k);
    this.armL.rotation.z = lerp(this.armL.rotation.z, aLz, k); this.armR.rotation.z = lerp(this.armR.rotation.z, aRz, k);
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
