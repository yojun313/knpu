// 캠퍼스 풍경 — 지형 · 바닥 그림 · 건물 · 나무 · 가로등 · 물 · 하늘
import * as THREE from '../vendor/three.module.min.js';
import { rng, clamp, lerp, smooth, inPoly, nearestOnPoly, polyArea, centroid, walkPath, pathLength, textCanvas } from './util.js';

const TEX_W = 4096;
const SEASONS = {
  spring: { leaf: [0x7fb85a, 0x93c56a, 0x6aa84f], street: [0xf7c6d9, 0xf9d5e2, 0xf2b3cc], pine: [0x559f60, 0x4a9455], red: [0x52a05c, 0x5aa862], meta: [0x7fb45a, 0x8cbf62], grass: 0xffffff },
  summer: { leaf: [0x3f8f3a, 0x4d9a40, 0x2f7d33], street: [0x4a9a44, 0x58a84c, 0x3e8c3c], pine: [0x4f9a5c, 0x448e52], red: [0x4c9658, 0x57a060], meta: [0x5aa84e, 0x66b258], grass: 0xf2ffe8 },
  autumn: { leaf: [0xd98a2b, 0xc9632a, 0xe0b23a, 0x9f8f3a], street: [0xc8402c, 0xd9552e, 0xb5352a, 0xe07a30], pine: [0x4c9156, 0x42874d], red: [0x4a8f54, 0x55985c], meta: [0xb8652e, 0xa85a2a, 0xc47233], grass: 0xfff0cc },
  winter: { leaf: [0x8f8f58, 0x7f8a4e, 0xa39a5e, 0x8a7d52], street: [0xa0563a, 0x8f5a40, 0xb06a44], pine: [0x457f50, 0x4d8a58], red: [0x48854f, 0x508c56], meta: [0x9a5f34, 0x8c5530], grass: 0xe9dfbe },
};

export function currentSeason() {
  const m = new Date().getMonth() + 1;
  return m >= 3 && m <= 5 ? 'spring' : m >= 6 && m <= 8 ? 'summer' : m >= 9 && m <= 11 ? 'autumn' : 'winter';
}

// ── 기하 모으기 ─────────────────────────────────────────────────────────────────
class Geo {
  constructor() { this.p = []; this.n = []; this.u = []; this.c = []; this.i = []; }
  get count() { return this.p.length / 3; }
  vert(x, y, z, nx, ny, nz, u, v, r, g, b) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.u.push(u, v); this.c.push(r, g, b);
    return this.count - 1;
  }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  // 축에 나란한 상자(지붕 설비 · 기둥 · 차양)
  box(cx, cy, cz, sx, sy, sz, col, rot = 0) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2, cs = Math.cos(rot), sn = Math.sin(rot);
    const faces = [
      [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz], [0, 0, 1]],
      [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz], [0, 0, -1]],
      [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [1, 0, 0]],
      [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz], [-1, 0, 0]],
      [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz], [0, 1, 0]],
      [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz], [0, -1, 0]],
    ];
    for (const f of faces) {
      const nrm = f[4];
      const ids = [];
      for (let k = 0; k < 4; k++) {
        const [x, y, z] = f[k];
        const shade = nrm[1] > 0 ? 1 : nrm[1] < 0 ? 0.6 : 0.86;
        ids.push(this.vert(cx + x * cs + z * sn, cy + y, cz - x * sn + z * cs,
          nrm[0] * cs + nrm[2] * sn, nrm[1], -nrm[0] * sn + nrm[2] * cs, 0, 0, col[0] * shade, col[1] * shade, col[2] * shade));
      }
      this.quad(ids[0], ids[1], ids[2], ids[3]);
    }
  }
  // 두 점을 잇는 네모 막대(비스듬한 기둥 · 가지)
  beam(a, b, t, col) {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    const u = new THREE.Vector3(0, 1, 0); if (Math.abs(d.y) > 0.95) u.set(1, 0, 0);
    const p = new THREE.Vector3().crossVectors(d, u).normalize().multiplyScalar(t / 2), q = new THREE.Vector3().crossVectors(d, p).normalize().multiplyScalar(t / 2);
    const corner = (e, sp, sq) => [e[0] + p.x * sp + q.x * sq, e[1] + p.y * sp + q.y * sq, e[2] + p.z * sp + q.z * sq];
    for (const [s1, s2, nrm, sh] of [[[1, 1], [1, -1], p, 1], [[-1, -1], [-1, 1], p.clone().negate(), 0.75], [[-1, 1], [1, 1], q, 0.9], [[1, -1], [-1, -1], q.clone().negate(), 0.82]]) {
      const n = nrm.clone().normalize(), c = col.map((v) => v * sh);
      const v = [corner(a, ...s1), corner(a, ...s2), corner(b, ...s2), corner(b, ...s1)].map((x) => this.vert(x[0], x[1], x[2], n.x, n.y, n.z, 0, 0, ...c));
      this.i.push(v[0], v[1], v[2], v[0], v[2], v[3], v[0], v[2], v[1], v[0], v[3], v[2]);
    }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}

const rgb = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

function noiseCanvas(size, seed, lo = 0, hi = 255) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const r = rng(seed);
  for (let i = 0; i < size * size; i++) {
    const v = lo + r() * (hi - lo);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}

// ── 세계 ────────────────────────────────────────────────────────────────────────
export class World {
  constructor(scene, renderer, data, terrainBuf, farBuf, quality) {
    this.scene = scene; this.renderer = renderer; this.data = data; this.quality = quality;
    const t = data.terrain;
    this.hx = t.hx; this.hz = t.hz; this.cell = t.cell; this.nx = t.nx; this.nz = t.nz;
    this.h = new Float32Array(t.nx * t.nz);
    const raw = new Uint16Array(terrainBuf);
    for (let i = 0; i < raw.length; i++) this.h[i] = raw[i] * t.scale;
    this.uniforms = { uTime: { value: 0 } };
    this.night = 0;
    this.season = currentSeason();
    for (const b of data.buildings) if (b.base == null) b.base = Math.min(...b.pts.map((p) => this.heightAt(p[0], p[1])), this.heightAt(b.c[0], b.c[1]));
    this.solids = data.buildings.filter((b) => b.kind !== 'roof' && b.kind !== 'gazebo' && b.kind !== 'bridge').map((b) => {
      const xs = b.pts.map((p) => p[0]), zs = b.pts.map((p) => p[1]);
      return { pts: b.pts, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs), top: b.base + b.h };
    });
    this.waters = data.areas.filter((a) => a.kind === 'water');
    this.posts = new Map(); // 나무 줄기 · 가로등(부딪히는 것) — 8m 칸
    this.labels = [];
    this.buildTerrain();
    this.buildFar(farBuf);
    this.buildRoads();
    this.buildBuildings();
    this.buildTrees();
    this.buildLamps();
    this.buildCars();
    this.buildWater();
    this.buildSky();
    this.buildLabels();
    this.buildGrass();
    this.setSeason(this.season);
  }

  heightAt(x, z) {
    const fx = clamp((x + this.hx) / this.cell, 0, this.nx - 1.001), fz = clamp((z + this.hz) / this.cell, 0, this.nz - 1.001);
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz, h = this.h, n = this.nx;
    const a = h[iz * n + ix], b = h[iz * n + ix + 1], c = h[(iz + 1) * n + ix], d = h[(iz + 1) * n + ix + 1];
    return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
  }

  // ── 지형과 바닥 그림 ──────────────────────────────────────────────────────────
  buildTerrain() {
    const { nx, nz, hx, hz, cell, h } = this;
    const pos = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      pos[k * 3] = -hx + i * cell; pos[k * 3 + 1] = h[k]; pos[k * 3 + 2] = -hz + j * cell;
      uv[k * 2] = i / (nx - 1); uv[k * 2 + 1] = 1 - j / (nz - 1);
    }
    const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
    let q = 0;
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    this.groundCanvas = this.paintGround();
    const map = new THREE.CanvasTexture(this.groundCanvas);
    this.groundTex = map;
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const detail = new THREE.CanvasTexture(noiseCanvas(256, 11, 150, 255));
    detail.wrapS = detail.wrapT = THREE.RepeatWrapping;
    const mat = new THREE.MeshLambertMaterial({ map });
    mat.onBeforeCompile = (s) => {
      s.uniforms.uDetail = { value: detail };
      s.fragmentShader = s.fragmentShader
        .replace('#include <map_pars_fragment>', '#include <map_pars_fragment>\nuniform sampler2D uDetail;')
        .replace('#include <map_fragment>', `#include <map_fragment>
          float dA = texture2D(uDetail, vMapUv * vec2(520.0, 425.0)).r;
          float dB = texture2D(uDetail, vMapUv * vec2(61.0, 50.0) + 0.37).r;
          diffuseColor.rgb *= 0.7 + 0.22 * dA + 0.18 * dB;`);
    };
    this.groundMat = mat;
    const mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true;
    mesh.name = 'terrain';
    this.terrain = mesh;
    this.scene.add(mesh);
  }

  paintGround() {
    const d = this.data, s = TEX_W / (2 * this.hx);
    // 계절이 바뀌면 같은 캔버스에 다시 그린다(잔디는 봄·여름에 푸르고 가을·겨울에 누렇다)
    const c = this.groundCanvas || document.createElement('canvas');
    c.width = TEX_W; c.height = Math.round(2 * this.hz * s);
    const LAWN = { spring: ['#56793d', '#77a94f'], summer: ['#4c7038', '#5f9a45'], autumn: ['#6f6a3c', '#bfae62'], winter: ['#6b6444', '#c2b074'] }[this.season] || ['#4c7038', '#679a47'];
    const g = c.getContext('2d');
    const X = (x) => (x + this.hx) * s, Z = (z) => (z + this.hz) * s;
    const trace = (pts, close) => {
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(X(p[0]), Z(p[1])) : g.moveTo(X(p[0]), Z(p[1]))));
      if (close) g.closePath();
    };
    const stroke = (pts, w, color, dash) => {
      trace(pts); g.lineWidth = w * s; g.strokeStyle = color; g.setLineDash(dash ? dash.map((v) => v * s) : []); g.stroke(); g.setLineDash([]);
    };
    g.lineJoin = g.lineCap = 'round';

    // 바탕: 숲 바닥 → 캠퍼스 잔디
    g.fillStyle = LAWN[0]; g.fillRect(0, 0, c.width, c.height);
    g.save(); g.filter = 'blur(10px)'; trace(d.boundary, true); g.fillStyle = LAWN[1]; g.fill(); g.restore();
    // 큰 얼룩(풀빛이 고르지 않게)
    const blot = noiseCanvas(64, 5, 60, 200);
    g.save(); g.globalAlpha = 0.16; g.globalCompositeOperation = 'overlay'; g.imageSmoothingEnabled = true;
    g.drawImage(blot, 0, 0, c.width, c.height); g.restore();

    for (const a of d.areas) {
      if (a.kind === 'farmland') {
        g.save(); trace(a.pts, true); g.clip(); g.fillStyle = '#9aa35a'; g.fill();
        g.strokeStyle = 'rgba(96,110,52,0.55)'; g.lineWidth = 1.2 * s;
        for (let x = -c.height; x < c.width; x += 9 * s) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + c.height * 0.6, c.height); g.stroke(); }
        g.restore();
      } else if (a.kind === 'golf_course') { trace(a.pts, true); g.fillStyle = '#7fbf5c'; g.fill(); }
      else if (a.kind === 'cemetery') { trace(a.pts, true); g.fillStyle = '#86a868'; g.fill(); }
      else if (a.kind === 'water') { g.save(); g.filter = 'blur(6px)'; trace(a.pts, true); g.lineWidth = 7 * s; g.strokeStyle = '#7d7353'; g.stroke(); g.fillStyle = '#4b6f78'; g.fill(); g.restore(); }
    }
    for (const st of d.streams) { stroke(st, 5, '#7b8a62'); stroke(st, 2.6, '#5f93b0'); }

    // 건물 둘레의 포장
    for (const b of d.buildings) {
      if (b.kind === 'gazebo' || b.kind === 'roof') continue;
      trace(b.pts, true); g.lineWidth = 9 * s; g.strokeStyle = '#b9b6ab'; g.stroke(); g.fillStyle = '#b9b6ab'; g.fill();
    }
    // 길: 인도 → 차도 → 선
    const order = ['path', 'footway', 'track', 'parking_aisle', 'service', 'residential', 'unclassified', 'tertiary', 'trunk'];
    const inCampus = (r) => inPoly(r.pts[r.pts.length >> 1][0], r.pts[r.pts.length >> 1][1], d.boundary);
    const roads = [...d.roads].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    for (const r of roads) {
      if (r.kind === 'parking_aisle') stroke(r.pts, r.w + 11.5, '#6a6d70');
      else if (['service', 'residential', 'unclassified', 'tertiary'].includes(r.kind) && inCampus(r)) stroke(r.pts, r.w + 3.6, '#a9604f');
    }
    for (const r of roads) {
      if (r.kind === 'path') stroke(r.pts, r.w, '#a8946c');
      else if (r.kind === 'footway') stroke(r.pts, r.w, '#c9c2b0');
      else if (r.kind === 'track') stroke(r.pts, r.w, r.surface === 'gravel' ? '#a39a86' : '#b0aca2');
      else { stroke(r.pts, r.w + 0.7, '#8f9092'); stroke(r.pts, r.w, r.kind === 'parking_aisle' ? '#5f6265' : '#55585c'); }
    }
    for (const r of roads) {
      if (r.kind === 'trunk') { stroke(r.pts, 0.35, '#e9c94a'); }
      else if (r.kind === 'tertiary' || r.kind === 'unclassified') stroke(r.pts, 0.22, '#e9c94a');
      else if (r.kind === 'residential' || (r.kind === 'service' && pathLength(r.pts) > 150)) stroke(r.pts, 0.2, 'rgba(240,240,235,0.85)', [3, 4.5]);
      else if (r.kind === 'parking_aisle') {
        // 주차 칸
        g.strokeStyle = 'rgba(238,238,232,0.9)'; g.lineWidth = 0.16 * s;
        walkPath(r.pts, 2.6, (x, z, ux, uz) => {
          for (const side of [1, -1]) {
            const ax = x - uz * side * (r.w / 2), az = z + ux * side * (r.w / 2);
            g.beginPath(); g.moveTo(X(ax), Z(az)); g.lineTo(X(ax - uz * side * 5.2), Z(az + ux * side * 5.2)); g.stroke();
          }
        }, 1.3);
      }
    }
    // 헬기장: 회색 포장 위에 흰 테두리 · 원 · H
    for (const [hx, hz] of d.helipads || []) {
      g.fillStyle = '#7b7e80'; g.fillRect(X(hx - 11), Z(hz - 11), 22 * s, 22 * s);
      g.strokeStyle = '#f2f2ee'; g.lineWidth = 0.45 * s; g.strokeRect(X(hx - 10), Z(hz - 10), 20 * s, 20 * s);
      g.beginPath(); g.arc(X(hx), Z(hz), 6.2 * s, 0, Math.PI * 2); g.stroke();
      g.lineWidth = 0.9 * s; g.beginPath();
      g.moveTo(X(hx - 2.4), Z(hz - 3.4)); g.lineTo(X(hx - 2.4), Z(hz + 3.4)); g.moveTo(X(hx + 2.4), Z(hz - 3.4)); g.lineTo(X(hx + 2.4), Z(hz + 3.4)); g.moveTo(X(hx - 2.4), Z(hz)); g.lineTo(X(hx + 2.4), Z(hz)); g.stroke();
    }
    // 운동장 · 코트
    for (const a of d.areas) {
      const [cx, cz] = centroid(a.pts);
      const shrink = (k) => a.pts.map((p) => [cx + (p[0] - cx) * k, cz + (p[1] - cz) * k]);
      if (a.kind === 'field') {
        const oval = a.pts.length > 8;
        trace(a.pts, true); g.fillStyle = oval ? '#b5553f' : '#c2a878'; g.fill();
        if (oval) {
          g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 0.14 * s;
          for (const k of [0.97, 0.91, 0.85]) { trace(shrink(k), true); g.stroke(); }
          trace(shrink(0.78), true); g.fillStyle = '#5fa046'; g.fill(); g.stroke();
        } else { trace(shrink(0.94), true); g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 0.18 * s; g.stroke(); }
      } else if (a.kind === 'soccer' || a.kind === 'basketball' || a.kind === 'court') {
        const soccer = a.kind === 'soccer';
        trace(a.pts, true); g.fillStyle = soccer ? '#58a04a' : a.kind === 'basketball' ? '#3f7fa6' : '#4d8f6a'; g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 0.15 * s;
        const inner = shrink(0.93); trace(inner, true); g.stroke();
        if (inner.length === 4) {
          // 긴 변의 가운데를 잇는 중앙선과 원
          const e = [0, 1, 2, 3].map((i) => [(inner[i][0] + inner[(i + 1) % 4][0]) / 2, (inner[i][1] + inner[(i + 1) % 4][1]) / 2]);
          const long01 = Math.hypot(inner[1][0] - inner[0][0], inner[1][1] - inner[0][1]) > Math.hypot(inner[2][0] - inner[1][0], inner[2][1] - inner[1][1]);
          const [m1, m2] = long01 ? [e[0], e[2]] : [e[1], e[3]];
          g.beginPath(); g.moveTo(X(m1[0]), Z(m1[1])); g.lineTo(X(m2[0]), Z(m2[1])); g.stroke();
          g.beginPath(); g.arc(X(cx), Z(cz), (soccer ? 6 : 1.8) * s, 0, Math.PI * 2); g.stroke();
        }
      } else if (a.kind === 'playground') { trace(a.pts, true); g.fillStyle = '#d7c391'; g.fill(); }
    }
    return c;
  }

  // 지도 · 미니맵용 작은 그림(북쪽이 위)
  mapCanvas(size = 1408) {
    const s = size / (2 * this.hx), d = this.data;
    const c = document.createElement('canvas');
    c.width = size; c.height = Math.round(2 * this.hz * s);
    const g = c.getContext('2d');
    g.drawImage(this.groundCanvas, 0, 0, c.width, c.height);
    g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(0, 0, c.width, c.height);
    for (const b of d.buildings) {
      g.beginPath();
      b.pts.forEach((p, i) => (i ? g.lineTo((p[0] + this.hx) * s, (p[1] + this.hz) * s) : g.moveTo((p[0] + this.hx) * s, (p[1] + this.hz) * s)));
      g.closePath(); g.fillStyle = b.kind === 'apartments' ? '#e9e2d4' : '#f3ede0'; g.fill();
      g.lineWidth = 1; g.strokeStyle = '#6f6a5e'; g.stroke();
    }
    g.beginPath();
    d.boundary.forEach((p, i) => (i ? g.lineTo((p[0] + this.hx) * s, (p[1] + this.hz) * s) : g.moveTo((p[0] + this.hx) * s, (p[1] + this.hz) * s)));
    g.closePath(); g.setLineDash([6, 5]); g.lineWidth = 1.5; g.strokeStyle = 'rgba(20,40,90,0.7)'; g.stroke();
    return c;
  }

  buildFar(buf) {
    const f = this.data.far, n = f.n, raw = new Int16Array(buf);
    const pos = new Float32Array(n * n * 3), col = new Float32Array(n * n * 3);
    const lo = new THREE.Color(0x587f45), hi = new THREE.Color(0x3d6238), tmp = new THREE.Color();
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i, y = raw[k] * f.scale;
      pos[k * 3] = -f.h + i * f.cell; pos[k * 3 + 1] = y - 0.6; pos[k * 3 + 2] = -f.h + j * f.cell;
      tmp.copy(lo).lerp(hi, clamp(y / 160, 0, 1));
      col[k * 3] = tmp.r; col[k * 3 + 1] = tmp.g; col[k * 3 + 2] = tmp.b;
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    let q = 0;
    for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    this.farMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.scene.add(new THREE.Mesh(g, this.farMat));
  }


  pavingTexture(kind) {
    const S = 256, c = document.createElement('canvas'); c.width = c.height = S;
    const g = c.getContext('2d'), r = rng(kind === 'block' ? 51 : 52), img = g.createImageData(S, S);
    for (let i = 0; i < S * S; i++) {
      const v = kind === 'block' ? 226 + r() * 22 : 205 + r() * 50 - (r() < 0.04 ? 60 : 0) + (r() < 0.03 ? 40 : 0);
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = Math.max(0, Math.min(255, v)); img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    if (kind === 'block') {
      // 가로 0.2m × 세로 0.1m 블록을 엇갈려 깐 모양(그림 한 장 = 0.8m)
      const bw = S / 4, bh = S / 8;
      for (let j = 0; j < 8; j++) for (let i = -1; i < 5; i++) {
        const x = i * bw + (j % 2 ? bw / 2 : 0), y = j * bh, tone = 0.88 + r() * 0.24;
        g.fillStyle = `rgba(${tone > 1 ? 255 : 0},${tone > 1 ? 255 : 0},${tone > 1 ? 255 : 0},${Math.abs(tone - 1) * 0.9})`; g.fillRect(x + 1.5, y + 1.5, bw - 3, bh - 3);
        g.strokeStyle = 'rgba(40,30,25,0.55)'; g.lineWidth = 2; g.strokeRect(x, y, bw, bh);
      }
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(kind === 'block' ? 1.25 : 0.3, kind === 'block' ? 1.25 : 0.3);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    return t;
  }

  // ── 길(또렷한 가장자리) ───────────────────────────────────────────────────────
  // 바닥 그림만으로는 가까이서 길 가장자리가 흐리므로, 같은 색의 띠를 지형 위에 얇게 덧씌운다.
  buildRoads() {
    const d = this.data, layers = [new Geo(), new Geo(), new Geo(), new Geo()];
    const ribbon = (geo, pts, w, col, lift) => {
      // 4m 이하 간격으로 다시 나눈 중심선
      const line = [];
      for (let i = 0; i < pts.length; i++) {
        if (i) {
          const a = pts[i - 1], b = pts[i], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4);
          for (let k = 1; k < n; k++) line.push([lerp(a[0], b[0], k / n), lerp(a[1], b[1], k / n)]);
        }
        line.push(pts[i]);
      }
      if (line.length < 2) return;
      let prev = null, run = 0;
      for (let i = 0; i < line.length; i++) {
        if (i) run += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
        const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
        let tx = b[0] - a[0], tz = b[1] - a[1];
        const len = Math.hypot(tx, tz) || 1;
        tx /= len; tz /= len;
        const row = [];
        for (const s of [-1, 0, 1]) {
          const x = line[i][0] - tz * s * w / 2, z = line[i][1] + tx * s * w / 2;
          row.push(geo.vert(x, this.heightAt(x, z) + lift, z, 0, 1, 0, (s * w) / 2, run, ...col));
        }
        if (prev) { geo.i.push(prev[0], prev[1], row[0], row[0], prev[1], row[1], prev[1], prev[2], row[1], row[1], prev[2], row[2]); }
        prev = row;
      }
    };
    const dash = (geo, x, z, ux, uz, len, w, col) => {
      const ids = [];
      for (const [f, s] of [[0, -1], [0, 1], [1, 1], [1, -1]]) {
        const px = x + ux * len * f - uz * s * w / 2, pz = z + uz * len * f + ux * s * w / 2;
        ids.push(geo.vert(px, this.heightAt(px, pz) + 0.09, pz, 0, 1, 0, 0, 0, ...col));
      }
      geo.i.push(ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]);
    };
    const C = { walk: rgb(0xa9604f), lot: rgb(0x6a6d70), edge: rgb(0xc9c6bd), road: rgb(0x55585c), aisle: rgb(0x5f6265), yellow: rgb(0xe9c94a), white: rgb(0xeeeee8), path: rgb(0xa8946c), foot: rgb(0xc9c2b0), track: rgb(0xb0aca2), gravel: rgb(0xa39a86) };
    const cars = ['service', 'residential', 'unclassified', 'tertiary'];
    for (const r of d.roads) {
      const mid = r.pts[r.pts.length >> 1];
      if (r.kind === 'path') ribbon(layers[0], r.pts, r.w, C.path, 0.04);
      else if (r.kind === 'footway') ribbon(layers[0], r.pts, r.w, C.foot, 0.04);
      else if (r.kind === 'track') ribbon(layers[0], r.pts, r.w, r.surface === 'gravel' ? C.gravel : C.track, 0.04);
      else {
        if (r.kind === 'parking_aisle') ribbon(layers[0], r.pts, r.w + 11.5, C.lot, 0.03);
        else if (cars.includes(r.kind) && inPoly(mid[0], mid[1], d.boundary)) ribbon(layers[0], r.pts, r.w + 3.6, C.walk, 0.03);
        ribbon(layers[1], r.pts, r.w + 0.7, C.edge, 0.05);
        ribbon(layers[2], r.pts, r.w, r.kind === 'parking_aisle' ? C.aisle : C.road, 0.07);
        if (r.kind === 'trunk') ribbon(layers[3], r.pts, 0.35, C.yellow, 0.09);
        else if (r.kind === 'tertiary' || r.kind === 'unclassified') ribbon(layers[3], r.pts, 0.22, C.yellow, 0.09);
        else if (r.kind === 'residential' || (r.kind === 'service' && pathLength(r.pts) > 150)) walkPath(r.pts, 7.5, (x, z, ux, uz) => dash(layers[3], x, z, ux, uz, 3, 0.2, C.white), 2);
        else if (r.kind === 'parking_aisle') walkPath(r.pts, 2.6, (x, z, ux, uz) => {
          for (const s of [1, -1]) dash(layers[3], x - uz * s * (r.w / 2), z + ux * s * (r.w / 2), -uz * s, ux * s, 5.2, 0.16, C.white);
        }, 1.3);
      }
    }
    layers.forEach((g, i) => {
      if (!g.count) return;
      // 바닥 질감: 보도는 블록 줄눈, 차도는 아스팔트 알갱이(밝기만 담아 색에 곱한다)
      const tex = i === 3 ? null : this.pavingTexture(i === 0 ? 'block' : 'asphalt');
      const m = new THREE.Mesh(g.build(), new THREE.MeshLambertMaterial({ vertexColors: true, map: tex, polygonOffset: true, polygonOffsetFactor: -1 - i, polygonOffsetUnits: -2 - i * 2 }));
      m.receiveShadow = true;
      m.renderOrder = 1;
      this.scene.add(m);
    });
  }

  // ── 건물 ──────────────────────────────────────────────────────────────────────
  // 창을 그림이 아니라 실제로 파서 만든다: 벽을 칸마다 나눠 창 자리를 비우고, 안쪽으로 들어간 창틀 면과 유리를 넣는다.
  // 외벽 양식은 거리뷰(2022-11)에서 본 실제 모습을 따랐고, 지붕은 네이버 항공사진에서 본 종류(태양광 · 금속 · 흰색)를 따른다.
  buildBuildings() {
    const S = {
      beige: { wall: '#cfc5b0', win: [0.34, 0.12, 0.3, 0.7], bay: 2.3, panes: 1, depth: 0.28, glass: '#3a5670', frame: '#b9af9a', podium: true },
      pink: { wall: '#d8c9c1', win: [0.3, 0.2, 0.4, 0.5], bay: 2.7, panes: 1, depth: 0.3, glass: '#3a5670', frame: '#c4b5ad', podium: true },
      panel: { wall: '#c2bbad', win: [0.3, 0.34, 0.4, 0.3], bay: 4.2, panes: 2, depth: 0.22, glass: '#3d5a72', frame: '#aca596', skip: 0.55, podium: true },
      white: { wall: '#ecebe6', win: [0.02, 0.3, 0.96, 0.34], bay: 4.0, panes: 4, depth: 0.2, glass: '#41607a', frame: '#d5d8d8' },
      whiteslit: { wall: '#eae7e0', win: [0.36, 0.14, 0.26, 0.68], bay: 2.6, panes: 1, depth: 0.3, glass: '#3a5670', frame: '#d2cec5' },
      tan: { wall: '#c9a37c', win: [0.3, 0.28, 0.36, 0.4], bay: 3.4, panes: 2, depth: 0.25, glass: '#3e5a70', frame: '#a98866' },
      blank: { wall: '#ecebe8', win: [0, 0, 0, 0], bay: 5, panes: 1, depth: 0, glass: '#000000', frame: '#000000' },
      whiteband: { wall: '#eef0ee', win: [0.02, 0.24, 0.96, 0.5], bay: 3.6, panes: 4, depth: 0.16, glass: '#5d9a9c', frame: '#f4f6f5', ledge: true },
      ivory: { wall: '#e4dfd3', win: [0.3, 0.26, 0.4, 0.44], bay: 2.9, panes: 1, depth: 0.3, glass: '#3d5a74', frame: '#cbc5b7', podium: true },
      blueglass: { wall: '#c9d6e0', win: [0.03, 0.06, 0.94, 0.86], bay: 3.0, panes: 3, depth: 0.07, glass: '#3f84c8', frame: '#d6e2ec', ledge: true },
      service: { wall: '#e9e9e6', win: [0.2, 0.3, 0.6, 0.36], bay: 5.0, panes: 3, depth: 0.18, glass: '#445f76', frame: '#8a9299', skip: 0.35 },
      apart: { wall: '#eceae3', win: [0.12, 0.2, 0.76, 0.6], bay: 3.3, panes: 3, depth: 0.2, glass: '#4a657c', frame: '#f6f4ee', balcony: true },
      podium: { wall: '#aab4b8', win: [0.03, 0.06, 0.94, 0.86], bay: 3.2, panes: 2, depth: 0.12, glass: '#4f7f8c', frame: '#e3e6e6' },
    };
    const wall = new Geo(), glass = new Geo(), lit = new Geo(), roofG = new Geo(), plain = new Geo(), hull = new Geo();
    this.solarGeo = new Geo();
    this.boards = [];
    const unitCol = rgb(0xc9ccce), dark = rgb(0x4a4f55), charcoal = rgb(0x3d4247);
    const ROOF = { flat: [0.6, 0.61, 0.6], solar: [0.5, 0.52, 0.53], metal: [0.74, 0.79, 0.84], white: [0.9, 0.9, 0.88] };
    // 네 점으로 면 하나(법선 쪽에서 볼 때 앞면이 되도록 돌림 방향을 맞춘다)
    const quad = (geo, P, n, uv, col) => {
      const ax = P[1][0] - P[0][0], ay = P[1][1] - P[0][1], az = P[1][2] - P[0][2], bx = P[3][0] - P[0][0], by = P[3][1] - P[0][1], bz = P[3][2] - P[0][2];
      const v = P.map((p, i) => geo.vert(p[0], p[1], p[2], n[0], n[1], n[2], uv ? uv[i][0] : 0.5, uv ? uv[i][1] : 0.5, ...col));
      if ((ay * bz - az * by) * n[0] + (az * bx - ax * bz) * n[1] + (ax * by - ay * bx) * n[2] > 0) geo.i.push(v[0], v[1], v[2], v[0], v[2], v[3]);
      else geo.i.push(v[0], v[2], v[1], v[0], v[3], v[2]);
    };

    for (const b of this.data.buildings) {
      const pts = b.pts, n = pts.length, r = rng(b.id);
      const [cx, cz] = b.c;
      if (b.kind === 'roof') { this.buildGate(plain, b); continue; }
      if (b.kind === 'gazebo') { this.buildGazebo(plain, b); continue; }
      if (b.kind === 'monument') { this.buildMonument(plain, b); continue; }
      if (b.kind === 'bridge') {
        // 건물 사이 구름다리: 공중에 뜬 유리 통로와 받침 기둥
        const e0 = [(pts[0][0] + pts[3][0]) / 2, (pts[0][1] + pts[3][1]) / 2], e1 = [(pts[1][0] + pts[2][0]) / 2, (pts[1][1] + pts[2][1]) / 2];
        const len = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]), wdt = Math.hypot(pts[3][0] - pts[0][0], pts[3][1] - pts[0][1]), rot = Math.atan2(e1[0] - e0[0], e1[1] - e0[1]) + Math.PI / 2;
        const topY = b.base + b.h, gcol = rgb(0x4f86a8), fr = rgb(0xdfe5ea);
        plain.box(cx, topY - 1.7, cz, len, 3.0, wdt, gcol, rot);
        plain.box(cx, topY - 0.1, cz, len + 0.3, 0.25, wdt + 0.4, fr, rot); plain.box(cx, topY - 3.3, cz, len + 0.3, 0.3, wdt + 0.4, fr, rot);
        for (let k = 0; k <= 8; k++) { const f = k / 8 - 0.5; plain.box(cx + Math.cos(rot) * len * f, topY - 1.7, cz - Math.sin(rot) * len * f, 0.12, 3.0, wdt + 0.1, fr, rot); }
        for (const f of [-0.25, 0.25]) { const px = cx + Math.cos(rot) * len * f, pz = cz - Math.sin(rot) * len * f, gy = this.heightAt(px, pz); plain.box(px, (gy + topY - 3.4) / 2, pz, 0.6, topY - 3.4 - gy, 0.6, fr, rot); this.addPost(px, pz, 0.5); }
        continue;
      }
      const st = S[b.style] || S.beige;
      const fh = b.fh || 3.9, top = b.levels * fh;
      const podF = st.podium && b.levels >= 3 ? (b.colonnade ? 2 : 1) : 0;
      const tint = 0.95 + r() * 0.08, tone = rgb(st.wall).map((v) => v * tint);
      const y0 = b.base, y1 = b.base + top, y2 = b.base + Math.max(b.h, top + 0.6), roofY = y2 - 0.75;
      const ccw = polyArea(pts) > 0;
      let longest = { len: 0 }, off = 0;
      for (let i = 0; i < n; i++) {
        const a = pts[i], c = pts[(i + 1) % n];
        const dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz);
        if (len < 0.05) continue;
        const ux = dx / len, uz = dz / len;
        let nx = uz, nz = -ux;
        if (!ccw) { nx = -nx; nz = -nz; }
        if (inPoly((a[0] + c[0]) / 2 + nx * 0.2, (a[1] + c[1]) / 2 + nz * 0.2, pts)) { nx = -nx; nz = -nz; }
        const N = [nx, 0, nz], rot = Math.atan2(nx, nz);
        const pt = (u, y, dep = 0) => [a[0] + ux * u - nx * dep, y, a[1] + uz * u - nz * dep];
        const wq = (u0, u1, ya, yb, col) => {
          if (u1 - u0 < 0.01 || yb - ya < 0.01) return;
          quad(wall, [pt(u0, ya), pt(u1, ya), pt(u1, yb), pt(u0, yb)], N, [[(off + u0) / 2.4, (ya - y0) / 1.3], [(off + u1) / 2.4, (ya - y0) / 1.3], [(off + u1) / 2.4, (yb - y0) / 1.3], [(off + u0) / 2.4, (yb - y0) / 1.3]], col);
        };
        // 충돌 · 카메라용 단순한 벽(보이지 않는다)
        quad(hull, [pt(0, y0 - 2), pt(len, y0 - 2), pt(len, y2), pt(0, y2)], N, null, [1, 1, 1]);
        wq(0, len, y0 - 5, y0, tone.map((v) => v * 0.62));                                   // 기단
        for (let f = 0; f < b.levels; f++) {
          const s2 = f < podF ? S.podium : st, yb = y0 + f * fh, yt = yb + fh;
          const col = f < podF ? rgb(S.podium.wall) : tone, [wx, wy, ww, wh] = s2.win;
          if (len < 2.4 || !ww) { wq(0, len, yb, yt, col); continue; }
          const nb = Math.max(1, Math.round(len / s2.bay)), bw = len / nb, v1 = yt - wy * fh, v0 = v1 - wh * fh, dp = s2.depth;
          const fc = rgb(s2.frame), gc = rgb(s2.glass);
          wq(0, len, yb, v0, col); wq(0, len, v1, yt, col);                                  // 창 아래 · 위의 벽 띠
          for (let k = 0; k < nb; k++) {
            const x0 = k * bw, u0 = x0 + wx * bw, u1 = u0 + ww * bw;
            if (s2.skip && r() < s2.skip) { wq(x0, x0 + bw, v0, v1, col); continue; }
            wq(x0, u0, v0, v1, col); wq(u1, x0 + bw, v0, v1, col);                            // 창 양옆의 벽
            // 들어간 창틀 네 면과 유리
            quad(wall, [pt(u0, v0), pt(u0, v0, dp), pt(u0, v1, dp), pt(u0, v1)], [ux, 0, uz], null, fc.map((v) => v * 0.78));
            quad(wall, [pt(u1, v0), pt(u1, v0, dp), pt(u1, v1, dp), pt(u1, v1)], [-ux, 0, -uz], null, fc.map((v) => v * 0.9));
            quad(wall, [pt(u0, v0), pt(u1, v0), pt(u1, v0, dp), pt(u0, v0, dp)], [0, 1, 0], null, fc);
            quad(wall, [pt(u0, v1), pt(u1, v1), pt(u1, v1, dp), pt(u0, v1, dp)], [0, -1, 0], null, fc.map((v) => v * 0.55));
            quad(r() < 0.3 ? lit : glass, [pt(u0, v0, dp), pt(u1, v0, dp), pt(u1, v1, dp), pt(u0, v1, dp)], N, [[0, 0], [s2.panes, 0], [s2.panes, 1], [0, 1]], gc);
            if (s2.balcony && f > 0) {
              // 발코니: 튀어나온 바닥판과 난간
              const mu = (u0 + u1) / 2, w = u1 - u0 + 0.5, m = pt(mu, 0, -0.5);
              plain.box(m[0], v0 - 0.06, m[2], w, 0.12, 1.0, fc.map((v) => v * 0.92), rot);
              const e = pt(mu, 0, -0.97);
              plain.box(e[0], v0 + 0.5, e[2], w, 1.0, 0.06, fc, rot);
            }
          }
          if (s2.ledge) { const m = pt(len / 2, 0, -0.06); plain.box(m[0], yt - 0.09, m[2], len, 0.18, 0.14, fc, rot); }   // 층 사이 돌출 띠
        }
        if (podF && len >= 2.4) { const m = pt(len / 2, 0, -0.12); plain.box(m[0], y0 + podF * fh, m[2], len, 0.22, 0.26, tone.map((v) => v * 0.92), rot); }
        // 난간벽: 바깥면 · 윗면 · 안쪽면
        const pc = b.frame ? charcoal : tone.map((v) => v * 0.93);
        wq(0, len, y1, y2, pc);
        quad(wall, [pt(0, y2), pt(len, y2), pt(len, y2, 0.35), pt(0, y2, 0.35)], [0, 1, 0], null, pc.map((v) => v * 1.05));
        quad(wall, [pt(0, roofY, 0.35), pt(len, roofY, 0.35), pt(len, y2, 0.35), pt(0, y2, 0.35)], [-nx, 0, -nz], null, pc.map((v) => v * 0.7));
        if (b.colonnade && len > 14) {
          // 벽 앞에 줄지어 선 흰 원기둥과 그 위의 보
          const cols = Math.max(2, Math.round(len / 7));
          for (let k = 0; k <= cols; k++) {
            const p = pt(((k + 0.5) / (cols + 1)) * len, 0, -1.5), gy = this.heightAt(p[0], p[2]);
            for (let sg = 0; sg < 24; sg++) {
              const a0 = (sg / 24) * Math.PI * 2, a1 = ((sg + 1) / 24) * Math.PI * 2;
              const q = [[a0, gy - 0.5], [a1, gy - 0.5], [a1, y0 + podF * fh], [a0, y0 + podF * fh]].map(([an, yy]) => plain.vert(p[0] + Math.cos(an) * 0.55, yy, p[2] + Math.sin(an) * 0.55, Math.cos(an), 0, Math.sin(an), 0, 0, 0.9, 0.9, 0.88));
              plain.i.push(q[0], q[2], q[1], q[0], q[3], q[2]);
            }
            this.addPost(p[0], p[2], 0.6);
          }
          const m = pt(len / 2, 0, -1.1);
          plain.box(m[0], y0 + podF * fh + 0.25, m[2], len, 0.5, 2.4, tone, rot);
        }
        if (len > longest.len) longest = { len, a, c, nx, nz };
        off += len;
      }
      // 지붕 바닥
      const kind = ROOF[b.roof] ? b.roof : 'flat', rc = ROOF[kind];
      const tris = THREE.ShapeUtils.triangulateShape(pts.map((p) => new THREE.Vector2(p[0], p[1])), []);
      for (const [geo, y] of [[roofG, roofY], [hull, y2]]) {
        const base = geo.count;
        for (const p of pts) geo.vert(p[0], y, p[1], 0, 1, 0, p[0] / 5, p[1] / 5, ...rc);
        for (const [i0, i1, i2] of tris) {
          const A = pts[i0], B = pts[i1], C = pts[i2];
          if ((B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]) > 0) geo.i.push(base + i0, base + i1, base + i2); else geo.i.push(base + i0, base + i2, base + i1);
        }
      }
      // 옥상: 태양광 줄, 계단실, 공조 설비
      const lx = longest.len ? (longest.c[0] - longest.a[0]) / longest.len : 1, lz = longest.len ? (longest.c[1] - longest.a[1]) / longest.len : 0;
      const free = (x, z, m) => inPoly(x, z, pts) && nearestOnPoly(x, z, pts)[2] > m;
      const taken = [];
      if (b.area > 500 && b.kind !== 'apartments') {
        for (let t = 0; t < 30; t++) {
          const x = cx + (r() - 0.5) * 40, z = cz + (r() - 0.5) * 40;
          if (!free(x, z, 5)) continue;
          plain.box(x, roofY + 1.5, z, 6, 3, 4.2, tone.map((v) => v * 0.95), Math.atan2(lx, lz));      // 계단실
          plain.box(x, roofY + 3.08, z, 6.4, 0.16, 4.6, unitCol, Math.atan2(lx, lz));
          taken.push([x, z, 5]);
          break;
        }
      }
      const units = b.area > 2500 ? 5 : b.area > 900 ? 3 : b.area > 350 ? 1 : 0;
      for (let k = 0, t = 0; k < units && t < 60; t++) {
        const x = cx + (r() - 0.5) * 46, z = cz + (r() - 0.5) * 46;
        if (!free(x, z, 3.5) || taken.some((q) => Math.hypot(q[0] - x, q[1] - z) < q[2] + 3)) continue;
        const sx = 2.2 + r() * 2.4, sz = 1.8 + r() * 1.6, sy = 1.2 + r() * 1.0, ro = Math.atan2(lx, lz);
        plain.box(x, roofY + sy / 2 + 0.15, z, sx, sy, sz, k % 2 ? unitCol : dark, ro);
        plain.box(x, roofY + sy + 0.2, z, sx * 0.7, 0.1, sz * 0.7, [0.12, 0.13, 0.14], ro);                // 팬 덮개
        taken.push([x, z, Math.max(sx, sz)]);
        k++;
      }
      if (kind === 'solar') {
        // 건물 긴 방향으로 줄지어 기울어진 태양광 판
        const us = pts.map((p) => (p[0] - cx) * lx + (p[1] - cz) * lz), vs = pts.map((p) => -(p[0] - cx) * lz + (p[1] - cz) * lx);
        for (let v = Math.min(...vs) + 2.6; v < Math.max(...vs) - 2.6; v += 3.1) for (let u = Math.min(...us) + 2.6; u < Math.max(...us) - 2.6; u += 2.05) {
          const x = cx + lx * u - lz * v, z = cz + lz * u + lx * v;
          if (!free(x, z, 2.3) || taken.some((q) => Math.hypot(q[0] - x, q[1] - z) < q[2] + 1.5)) continue;
          const P = [[-1, -0.8, 0.3], [1, -0.8, 0.3], [1, 0.8, 0.95], [-1, 0.8, 0.95]].map(([du, dv, h]) => [x + lx * du - lz * dv, roofY + h, z + lz * du + lx * dv]);
          quad(this.solarGeo, P, [0, 1, 0], [[0, 0], [1, 0], [1, 0.8], [0, 0.8]], [1, 1, 1]);
        }
      }
      if (longest.len > 12 && b.kind !== 'apartments') {
        const { a, c, nx, nz } = longest;
        const mx = (a[0] + c[0]) / 2, mz = (a[1] + c[1]) / 2, rot = Math.atan2(nx, nz);
        // 현관 차양 · 문 · 계단
        plain.box(mx + nx * 1.7, b.base + 3.5, mz + nz * 1.7, 7.5, 0.3, 3.6, rgb(0xeeeae2), rot);
        plain.box(mx + nx * 0.02, b.base + 1.5, mz + nz * 0.02, 4.6, 3.0, 0.12, rgb(0x2c3d4f), rot);
        for (const sx of [-3.3, 3.3]) plain.box(mx + nx * 3.1 + Math.cos(rot) * sx, b.base + 1.7, mz + nz * 3.1 - Math.sin(rot) * sx, 0.32, 3.4, 0.32, rgb(0xd9d5cc), rot);
        for (let sN = 0; sN < 3; sN++) plain.box(mx + nx * (1.2 + sN * 0.45), b.base - 0.08 - sN * 0.16, mz + nz * (1.2 + sN * 0.45), 8.4 + sN * 0.9, 0.16, 2.4 + sN * 0.9, rgb(0xb9b6ab), rot);
        b.door = [mx + nx * 4.4, mz + nz * 4.4];
      }
      for (const m of this.data.markers || []) {
        if (m.building !== b.id || !longest.len) continue;
        const { a, c, nx, nz } = longest, fl = clamp(m.floor || 1, 1, b.levels);
        // 그 층을 따라 파란 띠를 두르고 가운데에 간판을 건다
        plain.box((a[0] + c[0]) / 2 + nx * 0.1, b.base + (fl - 1) * fh + 0.3, (a[1] + c[1]) / 2 + nz * 0.1, longest.len * 0.98, 0.4, 0.25, rgb(0x1f5fd4), Math.atan2(nx, nz) + Math.PI);
        this.boards.push({ text: `${m.title}  ${m.sub || ''}`, x: (a[0] + c[0]) / 2 + nx * 0.3, y: b.base + (fl - 0.45) * fh, z: (a[1] + c[1]) / 2 + nz * 0.3, rot: Math.atan2(nx, nz), w: Math.min(longest.len * 0.9, 22), color: '#ffffff', bg: 'rgba(31,95,212,0.96)' });
      }
      // 건물 이름 간판: 가장 긴 벽의 위쪽
      if (b.name && !b.nosign && longest.len > 8) {
        const { a, c, nx, nz } = longest;
        const w = Math.min(longest.len * 0.6, Math.max(6, b.name.length * 1.5));
        this.boards.push({ text: b.name, x: (a[0] + c[0]) / 2 + nx * 0.14, y: b.base + top + Math.min(0.5, (y2 - y1) / 2), z: (a[1] + c[1]) / 2 + nz * 0.14, rot: Math.atan2(nx, nz), w, onWall: true });
      }
    }
    // 재질: 석재 줄눈이 있는 벽, 하늘이 비치는 유리(일부는 밤에 불이 켜진다), 지붕
    const tex = (draw, w, h, repeat = true) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
      if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
      return t;
    };
    const grain = (g, w, h, lo, hi, seed) => { const img = g.createImageData(w, h), r = rng(seed); for (let i = 0; i < w * h; i++) { const v = lo + r() * (hi - lo); img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; } g.putImageData(img, 0, 0); };
    const wallTex = tex((g, w, h) => { grain(g, w, h, 232, 255, 71); g.strokeStyle = 'rgba(0,0,0,0.16)'; g.lineWidth = 2; g.strokeRect(0, 0, w, h); g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.stroke(); }, 256, 128);
    const paneTex = tex((g, w, h) => {
      const gr = g.createLinearGradient(0, 0, w * 0.6, h); gr.addColorStop(0, '#8fa2b3'); gr.addColorStop(0.5, '#dfe8ee'); gr.addColorStop(1, '#a9b9c6');
      g.fillStyle = gr; g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(255,255,255,0.28)'; g.beginPath(); g.moveTo(0, h * 0.75); g.lineTo(w * 0.55, 0); g.lineTo(w * 0.8, 0); g.lineTo(0, h); g.fill();
      g.lineWidth = 7; g.strokeStyle = '#eef1f2'; g.strokeRect(0, 0, w, h);
    }, 64, 128);
    const roofTex = tex((g, w, h) => { grain(g, w, h, 205, 255, 72); g.strokeStyle = 'rgba(0,0,0,0.13)'; g.lineWidth = 2; for (let x = 0; x <= w; x += w / 4) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); } }, 256, 256);
    const group = new THREE.Group();
    const add = (geo, mat, cast = true) => { if (!geo.count) return null; const m = new THREE.Mesh(geo.build(), mat); m.castShadow = cast; m.receiveShadow = true; group.add(m); return m; };
    add(wall, new THREE.MeshLambertMaterial({ map: wallTex, vertexColors: true }));
    const glassOpt = { map: paneTex, vertexColors: true, roughness: 0.1, metalness: 0.6, envMapIntensity: 0.85 };
    add(glass, new THREE.MeshStandardMaterial(glassOpt));
    const litMat = new THREE.MeshStandardMaterial({ ...glassOpt, emissive: 0xffcf8a, emissiveMap: paneTex, emissiveIntensity: 0 });
    add(lit, litMat);
    this.facadeMats = [litMat];
    add(roofG, new THREE.MeshLambertMaterial({ map: roofTex, vertexColors: true }));
    this.buildCanopies(plain, group);
    add(plain, new THREE.MeshLambertMaterial({ vertexColors: true }));
    for (const bd of this.boards) group.add(this.board(bd));
    this.scene.add(group);
    // 카메라가 건물에 가리는지 볼 때는 단순한 겉모양만 쓴다(창까지 만든 벽은 면이 많아 느리다)
    this.buildingGroup = new THREE.Mesh(hull.build(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    this.buildingGroup.updateMatrixWorld();
  }

  // 글자판(건물 간판 · 안내판) — 벽에 붙이거나 세워 둔다
  board(o) {
    const cv = textCanvas(o.text, { size: 64, pad: 26, weight: 800, radius: o.onWall ? 6 : 10, bg: o.bg || 'rgba(255,255,255,0)', color: o.color || '#1f2a3a', stroke: o.stroke });
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    const h = (o.w * cv.height) / cv.width;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(o.w, h), new THREE.MeshBasicMaterial({ map: t, transparent: true, side: o.onWall ? THREE.FrontSide : THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false }));
    const sh = o.shift || 0;
    m.position.set(o.x + Math.sin(o.rot) * sh, o.y, o.z + Math.cos(o.rot) * sh); m.rotation.y = o.rot;
    if (o.both) {
      // 뒤에서도 글자가 뒤집히지 않게 반대쪽을 향한 판을 하나 더 붙인다
      m.material.side = THREE.FrontSide;
      const back = m.clone(); back.rotation.y = o.rot + Math.PI;
      back.position.set(o.x - Math.sin(o.rot) * (sh || 0.02), o.y, o.z - Math.cos(o.rot) * (sh || 0.02));
      const g2 = new THREE.Group(); g2.add(m, back);
      return g2;
    }
    return m;
  }

  // 정문(2025-07 거리뷰 기준): 길 위를 가로지르는 얇고 긴 짙은 회색 지붕, 동쪽의 파란 골강판 기둥벽,
  // 서쪽 지붕 아래의 파란 안내소, 가운데 V자 철골 기둥과 스테인리스 원통 초소, 차단기,
  // 지붕 위 서쪽에 금색 참수리 표지와 파란 글자 "경찰대학".
  buildGate(geo, b) {
    const metal = rgb(0x4d5258), under = rgb(0x3b3f44), steel = rgb(0x8d9399), blue = rgb(0x5f7fa6), chrome = rgb(0xc9ced3), glass = rgb(0x1f2a36);
    const pts = b.pts, n = pts.length, [cx, cz] = b.c;
    let L = { len: 0 };
    for (let i = 0; i < n; i++) { const a = pts[i], c = pts[(i + 1) % n], len = Math.hypot(c[0] - a[0], c[1] - a[1]); if (len > L.len) L = { len, ux: (c[0] - a[0]) / len, uz: (c[1] - a[1]) / len }; }
    if (L.ux < 0) { L.ux = -L.ux; L.uz = -L.uz; }                    // u = 동쪽으로 가는 긴 축
    let ox = -L.uz, oz = L.ux;                                       // o = 캠퍼스 바깥(정문 앞) 방향
    const sp = this.data.spawn;
    if ((sp[0] - cx) * ox + (sp[1] - cz) * oz > 0) { ox = -ox; oz = -oz; }
    const road = Math.max(...pts.map((p) => this.heightAt(p[0], p[1])));
    const half = Math.max(...pts.map((p) => Math.abs((p[0] - cx) * ox + (p[1] - cz) * oz))) || 6;
    const along = (p) => ((p[0] - cx) * L.ux + (p[1] - cz) * L.uz) / L.len;      // -0.5(서) ~ 0.5(동)
    const topAt = (p) => road + b.h + along(p) * -1.6;                           // 서쪽으로 갈수록 살짝 높다
    const at = (f, s) => [cx + L.ux * L.len * f + ox * half * s, cz + L.uz * L.len * f + oz * half * s];
    const yaw = Math.atan2(L.ux, L.uz);
    // 지붕 판(두께 0.7m, 가장자리는 더 얇게 보이도록 아랫면을 안쪽으로 들인다)
    const base = geo.count, contour = pts.map((p) => new THREE.Vector2(p[0], p[1]));
    for (const p of pts) geo.vert(p[0], topAt(p), p[1], 0, 1, 0, 0, 0, ...metal);
    for (const p of pts) geo.vert(p[0], topAt(p) - 0.7, p[1], 0, -1, 0, 0, 0, ...under);
    for (const [i0, i1, i2] of THREE.ShapeUtils.triangulateShape(contour, [])) {
      const A = pts[i0], B = pts[i1], C = pts[i2];
      const up = (B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]) > 0;
      if (up) geo.i.push(base + i0, base + i1, base + i2, base + n + i0, base + n + i2, base + n + i1);
      else geo.i.push(base + i0, base + i2, base + i1, base + n + i0, base + n + i1, base + n + i2);
    }
    for (let i = 0; i < n; i++) {
      const a = pts[i], c = pts[(i + 1) % n], dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz) || 1, nx = dz / len, nz = -dx / len;
      const v0 = geo.vert(a[0], topAt(a) - 0.7, a[1], nx, 0, nz, 0, 0, ...metal), v1 = geo.vert(c[0], topAt(c) - 0.7, c[1], nx, 0, nz, 0, 0, ...metal);
      const v2 = geo.vert(c[0], topAt(c), c[1], nx, 0, nz, 0, 0, ...metal), v3 = geo.vert(a[0], topAt(a), a[1], nx, 0, nz, 0, 0, ...metal);
      geo.i.push(v0, v1, v2, v0, v2, v3, v1, v0, v3, v1, v3, v2);
    }
    const solid = (x, z, hw, hd, rot) => {
      const c = Math.cos(rot), s = Math.sin(rot), q = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([u, v]) => [x + u * c + v * s, z - u * s + v * c]);
      this.solids.push({ pts: q, minX: Math.min(...q.map((p) => p[0])), maxX: Math.max(...q.map((p) => p[0])), minZ: Math.min(...q.map((p) => p[1])), maxZ: Math.max(...q.map((p) => p[1])), top: 1e9 });
    };
    // 골이 진 파란 벽(세로 줄무늬처럼 밝기를 번갈아 준다)
    const ribbed = (x, z, w, h, d, y0) => {
      const strips = Math.max(2, Math.round(w / 0.45));
      for (let k = 0; k < strips; k++) {
        const f = (k + 0.5) / strips - 0.5, sh = k % 2 ? 1 : 0.86;
        geo.box(x + L.ux * w * f, y0 + h / 2, z + L.uz * w * f, w / strips, h, d, blue.map((v) => v * sh), yaw + Math.PI / 2);
      }
      solid(x, z, w / 2, d / 2, yaw + Math.PI / 2);
    };
    // 동쪽 기둥벽: 지붕을 뚫고 올라간다
    const [ex, ez] = at(0.3, 0), ey = this.heightAt(ex, ez);
    ribbed(ex, ez, 5.2, topAt([ex, ez]) + 2.4 - ey, 7.5, ey);
    // 서쪽 안내소
    const [gx, gz] = at(-0.33, -0.1), gy = this.heightAt(gx, gz);
    ribbed(gx, gz, 11, 4.6, 7.5, gy);
    geo.box(gx + ox * 3.8, gy + 2.1, gz + oz * 3.8, 6.5, 1.5, 0.12, glass, yaw + Math.PI / 2);
    // V자 철골 기둥
    const [vx, vz] = at(0.0, 0), vy = this.heightAt(vx, vz), vt = topAt([vx, vz]) - 0.7;
    for (const s of [-1, 1]) geo.beam([vx, vy, vz], [vx + L.ux * 3.6 * s, vt, vz + L.uz * 3.6 * s], 0.42, steel);
    this.addPost(vx, vz, 0.5);
    // 스테인리스 원통 초소
    const [bx, bz] = at(0.07, -0.25), by = this.heightAt(bx, bz);
    for (let k = 0; k < 20; k++) {
      const a0 = (k / 20) * Math.PI * 2, a1 = ((k + 1) / 20) * Math.PI * 2;
      for (const [y0, y1, col] of [[0, 1.0, chrome], [1.0, 2.2, glass], [2.2, 2.9, chrome]]) {
        const sh = 0.7 + 0.3 * Math.abs(Math.cos(a0 - 0.8));
        const q = [[a0, y0], [a1, y0], [a1, y1], [a0, y1]].map(([a, y]) => geo.vert(bx + Math.cos(a) * 1.5, by + y, bz + Math.sin(a) * 1.5, Math.cos(a), 0, Math.sin(a), 0, 0, ...col.map((v) => v * sh)));
        geo.i.push(q[0], q[2], q[1], q[0], q[3], q[2]);
      }
    }
    geo.box(bx, by + 3.0, bz, 3.5, 0.18, 3.5, steel, yaw);
    this.addPost(bx, bz, 1.6);
    // 차단기(노란·검정 받침과 흰 막대)
    for (const s of [-1, 1]) {
      const [px, pz] = at(0.07 + 0.075 * s, -0.55), py = this.heightAt(px, pz);
      geo.box(px, py + 0.55, pz, 0.45, 1.1, 0.45, rgb(0xe9c21f), yaw);
      geo.box(px + L.ux * 2.2 * s, py + 1.0, pz + L.uz * 2.2 * s, 4.2, 0.1, 0.1, rgb(0xf3f3f0), yaw + Math.PI / 2);
    }
    // 지붕 위 표지: 금색 참수리 원판 + 파란 글자 "경찰대학" (바깥을 향한다)
    const [sx, sz] = at(-0.3, 0.92), sy = topAt([sx, sz]);
    const face = Math.atan2(ox, oz);
    this.boards.push({ text: '경찰대학', x: sx, y: sy + 1.25, z: sz, rot: face, w: 9.5, color: '#1f4fa8', stroke: '#ffffff', both: true });
    const [mx, mz] = at(-0.3 + 7.2 / L.len, 0.92);
    for (let k = 0; k < 16; k++) {
      const a0 = (k / 16) * Math.PI * 2, a1 = ((k + 1) / 16) * Math.PI * 2, gold = rgb(0xd9b13c);
      const c0 = geo.vert(mx, sy + 1.35, mz, ox, 0, oz, 0, 0, ...gold);
      const p0 = geo.vert(mx + L.ux * Math.cos(a0) * 1.15, sy + 1.35 + Math.sin(a0) * 1.15, mz + L.uz * Math.cos(a0) * 1.15, ox, 0, oz, 0, 0, ...gold.map((v) => v * 0.85));
      const p1 = geo.vert(mx + L.ux * Math.cos(a1) * 1.15, sy + 1.35 + Math.sin(a1) * 1.15, mz + L.uz * Math.cos(a1) * 1.15, ox, 0, oz, 0, 0, ...gold.map((v) => v * 0.85));
      geo.i.push(c0, p0, p1, c0, p1, p0);
    }
    // 정문 안쪽 길가의 파란 안내판
    const d = Math.hypot(sp[0] - cx, sp[1] - cz) || 1;
    const kx = cx + ((sp[0] - cx) / d) * 34 - L.ux * 9, kz = cz + ((sp[1] - cz) / d) * 34 - L.uz * 9, ky = this.heightAt(kx, kz);
    geo.box(kx, ky + 1.6, kz, 2.6, 3.2, 0.4, rgb(0x1f6fc4), yaw + Math.PI / 2);
    this.boards.push({ text: 'KNPU', x: kx, y: ky + 2.2, z: kz, rot: face, w: 2.2, color: '#ffffff', shift: 0.22, both: true });
  }


  // 기념탑: 넓은 받침 위에 가늘게 솟은 흰 첨탑
  buildMonument(geo, b) {
    const [cx, cz] = b.c, gy = this.heightAt(cx, cz), white = rgb(0xf1f0ec), H = b.h;
    const pyramid = (rad, y0, y1, topRad, sides, rot) => {
      const lo = [], hi = [];
      for (let k = 0; k <= sides; k++) {
        const a = rot + (k / sides) * Math.PI * 2, sh = 0.78 + 0.22 * Math.abs(Math.cos(a - 0.6));
        lo.push(geo.vert(cx + Math.cos(a) * rad, y0, cz + Math.sin(a) * rad, Math.cos(a), 0.3, Math.sin(a), 0, 0, ...white.map((v) => v * sh)));
        hi.push(geo.vert(cx + Math.cos(a) * topRad, y1, cz + Math.sin(a) * topRad, Math.cos(a), 0.3, Math.sin(a), 0, 0, ...white.map((v) => v * sh)));
      }
      for (let k = 0; k < sides; k++) geo.i.push(lo[k], hi[k], lo[k + 1], lo[k + 1], hi[k], hi[k + 1], lo[k], lo[k + 1], hi[k], lo[k + 1], hi[k + 1], hi[k]);
    };
    pyramid(7.5, gy - 0.5, gy + 1.2, 6.2, 8, 0.39);
    pyramid(4.6, gy + 1.2, gy + 5.5, 1.5, 4, 0.78);
    pyramid(1.5, gy + 5.5, gy + H, 0.12, 4, 0.78);
    this.addPost(cx, cz, 4.6);
  }

  buildGazebo(geo, b) {
    const [cx, cz] = b.c, wood = rgb(0x8a6a48), roof = rgb(0x5f4a3a);
    const rad = Math.max(...b.pts.map((p) => Math.hypot(p[0] - cx, p[1] - cz)));
    const gy = this.heightAt(cx, cz);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2, px = cx + Math.cos(a) * rad * 0.85, pz = cz + Math.sin(a) * rad * 0.85;
      geo.box(px, gy + 1.3, pz, 0.22, 2.6, 0.22, wood);
      this.addPost(px, pz, 0.3);
    }
    const apex = geo.vert(cx, gy + 4.1, cz, 0, 1, 0, 0, 0, ...roof);
    const ring = [];
    for (let k = 0; k <= 12; k++) { const a = (k / 12) * Math.PI * 2; ring.push(geo.vert(cx + Math.cos(a) * rad * 1.15, gy + 2.6, cz + Math.sin(a) * rad * 1.15, Math.cos(a) * 0.6, 0.8, Math.sin(a) * 0.6, 0, 0, ...roof.map((v) => v * (0.85 + 0.15 * (k % 2))))); }
    for (let k = 0; k < 12; k++) geo.i.push(apex, ring[k + 1], ring[k], apex, ring[k], ring[k + 1]);
    geo.box(cx, gy + 0.08, cz, rad * 1.5, 0.16, rad * 1.5, rgb(0xb4a78f), Math.PI / 4);
  }

  // 주차장 위 태양광 지붕 · 운동장 스탠드 지붕: 기둥 위에 한쪽으로 기운 판
  buildCanopies(geo, group) {
    const list = this.data.canopies || [];
    const solar = this.solarGeo || new Geo(), steel = rgb(0xb4babf), plainTop = rgb(0x6a7076);
    for (const c of list) {
      const p = c.pts;
      // 0→1 이 긴 변이 되도록 돌려 놓는다
      const e01 = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]), e12 = Math.hypot(p[2][0] - p[1][0], p[2][1] - p[1][1]);
      const q = e01 >= e12 ? p : [p[1], p[2], p[3], p[0]];
      const len = Math.max(e01, e12), wid = Math.min(e01, e12);
      const gy = Math.max(...q.map((v) => this.heightAt(v[0], v[1])));
      const ys = [gy + c.h, gy + c.h, gy + c.h + wid * 0.16, gy + c.h + wid * 0.16];
      const target = c.solar ? solar : geo, top = c.solar ? [1, 1, 1] : plainTop;
      const uvs = [[0, 0], [len / 2, 0], [len / 2, wid / 2], [0, wid / 2]];
      const t = q.map((v, i) => target.vert(v[0], ys[i], v[1], 0, 1, 0, uvs[i][0], uvs[i][1], ...top));
      const up = (q[1][1] - q[0][1]) * (q[2][0] - q[0][0]) - (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) > 0;
      if (up) target.i.push(t[0], t[1], t[2], t[0], t[2], t[3]); else target.i.push(t[0], t[2], t[1], t[0], t[3], t[2]);
      const u = q.map((v, i) => geo.vert(v[0], ys[i] - 0.18, v[1], 0, -1, 0, 0, 0, ...steel.map((x) => x * 0.8)));
      if (up) geo.i.push(u[0], u[2], u[1], u[0], u[3], u[2]); else geo.i.push(u[0], u[1], u[2], u[0], u[2], u[3]);
      // 기둥: 두 긴 변을 따라
      const count = Math.max(2, Math.round(len / 7.5));
      for (let k = 0; k <= count; k++) for (const [a, b2, yi] of [[q[0], q[1], 0], [q[3], q[2], 2]]) {
        const f = (k + 0.0) / count, x0 = lerp(a[0], b2[0], f), z0 = lerp(a[1], b2[1], f);
        const cxm = (q[0][0] + q[2][0]) / 2, czm = (q[0][1] + q[2][1]) / 2;
        const x = x0 + (cxm - x0) * 0.12, z = z0 + (czm - z0) * 0.12, y0 = this.heightAt(x, z), y1 = ys[yi] - 0.18;
        geo.box(x, (y0 + y1) / 2, z, 0.22, y1 - y0, 0.22, steel);
        this.addPost(x, z, 0.25);
      }
    }
    if (solar.count) {
      const cv = document.createElement('canvas'); cv.width = cv.height = 128;
      const g = cv.getContext('2d');
      g.fillStyle = '#1b2a4a'; g.fillRect(0, 0, 128, 128);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const gr = g.createLinearGradient(i * 32, j * 32, i * 32 + 32, j * 32 + 32); gr.addColorStop(0, '#22386a'); gr.addColorStop(1, '#16223f'); g.fillStyle = gr; g.fillRect(i * 32 + 1, j * 32 + 1, 30, 30); }
      g.strokeStyle = 'rgba(200,215,235,0.55)'; g.lineWidth = 2; g.strokeRect(0, 0, 128, 128); g.beginPath(); g.moveTo(64, 0); g.lineTo(64, 128); g.moveTo(0, 64); g.lineTo(128, 64); g.stroke();
      const tx = new THREE.CanvasTexture(cv); tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = 8;
      const m = new THREE.Mesh(solar.build(), new THREE.MeshStandardMaterial({ map: tx, roughness: 0.22, metalness: 0.65, side: THREE.DoubleSide }));
      m.castShadow = true;
      group.add(m);
    }
  }

  // ── 나무 ──────────────────────────────────────────────────────────────────────
  addPost(x, z, r, crown) {
    const k = `${Math.floor(x / 8)},${Math.floor(z / 8)}`;
    if (!this.posts.has(k)) this.posts.set(k, []);
    this.posts.get(k).push(crown ? [x, z, r, crown[0] * crown[1], crown[1]] : [x, z, r]);
  }

  // 잎 질감: 작은 잎(또는 솔잎) 수백 장을 그린 반투명 그림. 밝은 회색조로 그려 계절 색을 곱해 쓴다.
  // 잎마다 불투명도가 달라서, 잘라내는 기준(alphaTest)을 올리면 잎이 성긴 겨울나무가 된다.
  leafTexture(needle) {
    const S = 256, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d'), r = rng(needle ? 31 : 17);
    const count = needle ? 260 : 300;
    for (let i = 0; i < count; i++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 112, x = S / 2 + Math.cos(a) * d, y = S / 2 + Math.sin(a) * d;
      const v = 175 + r() * 80, depth = i / count;      // 먼저 그린 잎이 어둡다(안쪽)
      const k = 0.72 + depth * 0.28;
      g.save(); g.translate(x, y); g.rotate(r() * Math.PI * 2);
      g.globalAlpha = 0.55 + r() * 0.45;
      g.fillStyle = `rgb(${v * k},${v * k},${v * k * 0.86})`;
      if (needle) {
        g.strokeStyle = g.fillStyle; g.lineWidth = 1.6;
        for (let n = 0; n < 9; n++) { const na = (n / 9) * Math.PI * 2; g.beginPath(); g.moveTo(0, 0); g.lineTo(Math.cos(na) * (9 + r() * 6), Math.sin(na) * (9 + r() * 6)); g.stroke(); }
      } else {
        g.beginPath(); g.ellipse(0, 0, 8 + r() * 6, 3.5 + r() * 2.5, 0, 0, Math.PI * 2); g.fill();
        g.globalAlpha *= 0.5; g.strokeStyle = 'rgba(40,40,30,0.6)'; g.lineWidth = 0.8; g.beginPath(); g.moveTo(-9, 0); g.lineTo(9, 0); g.stroke();
      }
      g.restore();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return t;
  }

  // 나무 한 그루의 모양: 줄기(가지 포함)와 잎(잎 질감을 입힌 판 여러 장). hi=true 는 가까이서 보는 캠퍼스 나무.
  treeGeometry(kind, hi) {
    const trunk = new Geo(), r = rng(100 + kind * 7 + (hi ? 1 : 0));
    const bark = kind === 3 ? rgb(0x9a5a40) : rgb(0x5d4633);
    // 두 점을 잇는 원기둥
    const limb = (ax, ay, az, bx, by, bz, r0, r1, seg = hi ? 8 : 5) => {
      const d = new THREE.Vector3(bx - ax, by - ay, bz - az), len = d.length(); d.normalize();
      const u = new THREE.Vector3(1, 0, 0); if (Math.abs(d.x) > 0.9) u.set(0, 0, 1);
      const p = new THREE.Vector3().crossVectors(d, u).normalize(), q = new THREE.Vector3().crossVectors(d, p);
      const ids = [];
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2, cx = Math.cos(a), sx = Math.sin(a), nx = p.x * cx + q.x * sx, ny = p.y * cx + q.y * sx, nz = p.z * cx + q.z * sx;
        const sh = 0.75 + 0.25 * cx;
        ids.push([trunk.vert(ax + nx * r0, ay + ny * r0, az + nz * r0, nx, ny, nz, 0, 0, ...bark.map((v) => v * sh * 0.85)),
          trunk.vert(bx + nx * r1, by + ny * r1, bz + nz * r1, nx, ny, nz, 0, 0, ...bark.map((v) => v * sh))]);
      }
      for (let k = 0; k < seg; k++) trunk.i.push(ids[k][0], ids[k][1], ids[k + 1][1], ids[k][0], ids[k + 1][1], ids[k + 1][0]);
      return len;
    };
    const P = [], N = [], U = [], SW = [], I = [];
    // 잎 판 한 장: 중심 c, 두 방향 벡터(u, v)와 크기, 조명용 법선(바깥쪽)
    const card = (cx, cy, cz, ux, uy, uz, vx, vy, vz, su, sv, nx, ny, nz) => {
      const b = P.length / 3, nl = Math.hypot(nx, ny, nz) || 1;
      for (const [a, c2, tu, tv] of [[-1, -1, 0, 0], [1, -1, 1, 0], [1, 1, 1, 1], [-1, 1, 0, 1]]) {
        const y = cy + uy * su * a + vy * sv * c2;
        P.push(cx + ux * su * a + vx * sv * c2, y, cz + uz * su * a + vz * sv * c2);
        N.push(nx / nl, ny / nl, nz / nl); U.push(tu, tv); SW.push(y * y * 0.0042);
      }
      I.push(b, b + 1, b + 2, b, b + 2, b + 3, b, b + 2, b + 1, b, b + 3, b + 2);
    };
    const cloud = (cx, cy, cz, rx, ry, rz, n, size) => {
      for (let i = 0; i < n; i++) {
        // 타원체 겉쪽에 고르게
        const th = r() * Math.PI * 2, ph = Math.acos(2 * r() - 1), k = 0.55 + r() * 0.45;
        const dx = Math.sin(ph) * Math.cos(th), dy = Math.cos(ph), dz = Math.sin(ph) * Math.sin(th);
        const u = new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize();
        const v = new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).cross(u).normalize();
        const s = size * (0.8 + r() * 0.5);
        card(cx + dx * rx * k, cy + dy * ry * k, cz + dz * rz * k, u.x, u.y, u.z, v.x, v.y, v.z, s, s, dx, dy * 0.8 + 0.45, dz);
      }
    };
    const tiers = (y0, step, rad0, shrink, count, drop) => {
      for (let k = 0; k < count; k++) {
        const y = y0 + k * step, rad = Math.max(0.35, rad0 - k * shrink), n = hi ? 9 : 6;
        for (let s = 0; s < n; s++) {
          const a = (s / n) * Math.PI * 2 + k * 0.6, cx = Math.cos(a), sz = Math.sin(a), cd = Math.cos(drop), sd = Math.sin(drop);
          // 바깥으로 뻗으며 아래로 처진 가지
          card(cx * rad * 0.5, y - sd * rad * 0.5, sz * rad * 0.5, cx * cd, -sd, sz * cd, -sz, 0, cx, rad * 0.66, rad * 0.85, cx, 0.9, sz);
        }
      }
    };
    if (kind === 3) {
      limb(0, 0, 0, 0.25, 4.2, 0.1, 0.22, 0.16); limb(0.25, 4.2, 0.1, 0.1, 7.0, -0.15, 0.16, 0.1);
      const tops = [[0.1, 7.3, -0.1, 2.3], [-1.5, 6.3, 0.7, 1.7], [1.5, 6.0, -0.8, 1.6], [0.6, 6.6, 1.3, 1.4]];
      for (const [x, y, z, rad] of tops) { limb(0.15, 5.4, 0, x, y - 0.2, z, 0.09, 0.05, 5); cloud(x, y, z, rad, rad * 0.32, rad, hi ? 13 : 5, hi ? 1.0 : 1.5); }
    } else if (kind === 1 || kind === 4) {
      const tall = kind === 4;
      limb(0, 0, 0, 0, tall ? 11.5 : 8.5, 0, tall ? 0.26 : 0.2, 0.05);
      tiers(tall ? 2.6 : 1.8, tall ? 1.25 : 1.15, tall ? 2.1 : 2.5, tall ? 0.24 : 0.36, tall ? 8 : 6, 0.45);
    } else {
      const street = kind === 2, top = street ? 4.6 : 5.4, rad = street ? 2.3 : 2.9;
      limb(0, 0, 0, 0.1, top - 2.2, 0.05, street ? 0.19 : 0.25, 0.14);
      const forks = hi ? 5 : 2;
      for (let k = 0; k < forks; k++) {
        const a = (k / forks) * Math.PI * 2 + 0.4, x = Math.cos(a) * rad * 0.62, z = Math.sin(a) * rad * 0.62;
        limb(0.1, top - 2.4, 0.05, x, top + (r() - 0.3) * 1.2, z, 0.1, 0.035, 5);
        if (hi) limb(x * 0.55, top - 1.3, z * 0.55, x * 0.9 + (r() - 0.5), top + 1.4, z * 0.9 + (r() - 0.5), 0.05, 0.02, 4);
      }
      cloud(0, top, 0, rad, rad * 0.78, rad, hi ? 46 : 11, hi ? 1.15 : 2.1);
      if (hi) cloud(0, top - 0.2, 0, rad * 0.55, rad * 0.5, rad * 0.55, 10, 1.2);
    }
    const leaves = new THREE.BufferGeometry();
    leaves.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    leaves.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    leaves.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
    leaves.setAttribute('aSway', new THREE.Float32BufferAttribute(SW, 1));
    leaves.setIndex(I);
    return { trunk: trunk.build(), leaves };
  }

  buildTrees() {
    const d = this.data, CH = 220, keep = this.quality === 'low' ? 0.5 : this.quality === 'mid' ? 0.8 : 1;
    const r = rng(77), buckets = new Map();
    for (const t of d.trees) {
      const inCampus = t[3] >= 2 || inPoly(t[0], t[1], d.boundary);
      if (!inCampus && r() > keep) continue;
      const key = `${Math.floor(t[0] / CH)},${Math.floor(t[1] / CH)},${t[3]},${inCampus && this.quality !== 'low' ? 1 : 0}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(t);
      this.addPost(t[0], t[1], 0.38, [[3.1, 2.0, 2.6, 0, 1.6][t[3]], t[2] / 80]);
    }
    const leafTex = [this.leafTexture(false), this.leafTexture(true)];
    const sway = (s) => {
      s.uniforms.uTime = this.uniforms.uTime;
      s.vertexShader = 'uniform float uTime;\nattribute float aSway;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float ph = instanceMatrix[3][0] * 0.31 + instanceMatrix[3][2] * 0.27;
          transformed.x += sin(uTime * 1.25 + ph + position.y) * aSway;
          transformed.z += cos(uTime * 0.95 + ph * 1.3 + position.x) * aSway;
        #endif`);
    };
    // 종류별 잎 재질(겨울에 활엽수만 성기게 하려고 따로 둔다)
    this.leafMats = [0, 1, 2, 3, 4].map((k) => {
      const needle = k === 1 || k === 3 || k === 4;
      const m = new THREE.MeshLambertMaterial({ map: leafTex[needle ? 1 : 0], alphaTest: 0.5 });
      m.onBeforeCompile = sway;
      m.userData.depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: leafTex[needle ? 1 : 0], alphaTest: 0.5 });
      return m;
    });
    const trunkMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const geos = {};
    this.treeMeshes = [];
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3(), ps = new THREE.Vector3();
    for (const [key, list] of buckets) {
      const [, , kindS, hiS] = key.split(','), kind = +kindS, hi = hiS === '1';
      const g = geos[`${kind},${hi}`] || (geos[`${kind},${hi}`] = this.treeGeometry(kind, hi));
      const trunks = new THREE.InstancedMesh(g.trunk, trunkMat, list.length), leaves = new THREE.InstancedMesh(g.leaves, this.leafMats[kind], list.length);
      list.forEach((t, i) => {
        const s = t[2] / 80;
        q.setFromAxisAngle(up, r() * Math.PI * 2);
        sc.set(s * (0.9 + r() * 0.25), s, s * (0.9 + r() * 0.25));
        ps.set(t[0], this.heightAt(t[0], t[1]) - 0.15, t[1]);
        m4.compose(ps, q, sc);
        trunks.setMatrixAt(i, m4); leaves.setMatrixAt(i, m4);
      });
      leaves.userData = { kind, seeds: list.map(() => r()) };
      leaves.customDepthMaterial = this.leafMats[kind].userData.depth;
      const shadow = this.quality === 'high' || (hi && this.quality !== 'low');
      trunks.castShadow = leaves.castShadow = shadow;
      trunks.computeBoundingSphere(); leaves.computeBoundingSphere();
      this.treeMeshes.push(leaves);
      this.scene.add(trunks, leaves);
    }
  }

  setSeason(name) {
    this.season = name;
    const pal = SEASONS[name], c = new THREE.Color();
    for (const mesh of this.treeMeshes) {
      const set = [pal.leaf, pal.pine, pal.street, pal.red, pal.meta][mesh.userData.kind];
      mesh.userData.seeds.forEach((s, i) => {
        c.setHex(set[Math.floor(s * set.length) % set.length]).multiplyScalar(0.95 + ((s * 7) % 1) * 0.45);
        mesh.setColorAt(i, c);
      });
      mesh.instanceColor.needsUpdate = true;
    }
    // 낙엽수는 겨울에 잎이 거의 없고 가을에는 조금 성기다
    const cut = { spring: 0.5, summer: 0.5, autumn: 0.6, winter: 0.93 }[name];
    for (const k of [0, 2, 4]) { this.leafMats[k].alphaTest = cut; this.leafMats[k].userData.depth.alphaTest = cut; }
    this.paintGround(); this.groundTex.needsUpdate = true;
    if (this.grassMat) this.grassMat.color.set({ spring: '#9bd06a', summer: '#84c45e', autumn: '#ecdc8c', winter: '#e9d99c' }[name]);
    this.groundMat.color.setHex(0xffffff);
  }

  // ── 풀 ────────────────────────────────────────────────────────────────────────
  // 잔디밭에만, 주인공 둘레 일정 범위에 풀 포기를 심는다. 주인공이 움직이면 범위 밖으로 나간 포기를 반대편으로 옮겨 다시 쓴다.
  buildGrass() {
    if (this.quality === 'low') return;
    const d = this.data, M = 2, W = Math.round((2 * this.hx) / M), H = Math.round((2 * this.hz) / M);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true }), X = (x) => (x + this.hx) / M, Z = (z) => (z + this.hz) / M;
    const trace = (pts, close) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(X(p[0]), Z(p[1])) : g.moveTo(X(p[0]), Z(p[1])))); if (close) g.closePath(); };
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    trace(d.boundary, true); g.fillStyle = '#fff'; g.fill();
    g.fillStyle = g.strokeStyle = '#000'; g.lineCap = g.lineJoin = 'round';
    for (const r of d.roads) { trace(r.pts); g.lineWidth = (r.w + (r.kind === 'parking_aisle' ? 13 : 5)) / M; g.stroke(); }
    for (const b of d.buildings) { trace(b.pts, true); g.lineWidth = 9 / M; g.stroke(); g.fill(); }
    for (const a of d.areas) if (a.kind !== 'wood') { trace(a.pts, true); g.lineWidth = 3 / M; g.stroke(); g.fill(); }
    for (const cn of d.canopies || []) { trace(cn.pts, true); g.lineWidth = 4 / M; g.stroke(); g.fill(); }
    for (const [hx, hz] of d.helipads || []) g.fillRect(X(hx - 12), Z(hz - 12), 24 / M, 24 / M);
    const img = g.getImageData(0, 0, W, H).data;
    this.lawn = { w: W, h: H, m: M, data: new Uint8Array(W * H) };
    for (let i = 0; i < W * H; i++) this.lawn.data[i] = img[i * 4] > 127 ? 1 : 0;

    // 풀 포기 그림(여러 가닥) → 서로 엇갈린 판 두 장
    const tc = document.createElement('canvas'); tc.width = 128; tc.height = 64;
    const tg = tc.getContext('2d'), r = rng(909);
    for (let i = 0; i < 60; i++) {
      const x = 4 + r() * 120, h = 26 + r() * 36, lean = (r() - 0.5) * 14, v = 215 + r() * 40;
      tg.strokeStyle = `rgb(${v},${v},${v * 0.8})`; tg.lineWidth = 1.6 + r() * 1.6; tg.lineCap = 'round';
      tg.beginPath(); tg.moveTo(x, 64); tg.quadraticCurveTo(x + lean * 0.3, 64 - h * 0.6, x + lean, 64 - h); tg.stroke();
    }
    const tex = new THREE.CanvasTexture(tc); tex.colorSpace = THREE.SRGBColorSpace;
    const P = [], N = [], U = [], I = [];
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI, cx = Math.cos(a) * 0.5, cz = Math.sin(a) * 0.5, b = P.length / 3;
      P.push(-cx, 0, -cz, cx, 0, cz, cx, 0.2, cz, -cx, 0.2, -cz);
      for (let q = 0; q < 4; q++) N.push(0, 1, 0);
      U.push(0, 0, 1, 0, 1, 1, 0, 1); I.push(b, b + 1, b + 2, b, b + 2, b + 3, b, b + 2, b + 1, b, b + 3, b + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2)); geo.setIndex(I);
    this.grassMat = new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.35 });
    this.grassMat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = this.uniforms.uTime;
      sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float gph = instanceMatrix[3][0] * 0.7 + instanceMatrix[3][2] * 0.9;
          transformed.x += sin(uTime * 2.1 + gph) * 0.035 * uv.y;
          transformed.z += cos(uTime * 1.7 + gph * 1.3) * 0.028 * uv.y;
        #endif`);
    };
    const count = this.quality === 'high' ? 26000 : 10000;
    this.grassR = this.quality === 'high' ? 34 : 26;
    this.grass = new THREE.InstancedMesh(geo, this.grassMat, count);
    this.grass.frustumCulled = false; this.grass.receiveShadow = true;
    this.grassSeed = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) { this.grassSeed[i * 4] = r() * this.grassR * 2; this.grassSeed[i * 4 + 1] = r() * this.grassR * 2; this.grassSeed[i * 4 + 2] = r() * Math.PI; this.grassSeed[i * 4 + 3] = 0.7 + r() * 0.8; }
    this.grassAt = new THREE.Vector3(1e9, 0, 1e9);
    this.scene.add(this.grass);
  }

  isLawn(x, z) {
    const L = this.lawn, i = Math.floor((x + this.hx) / L.m), j = Math.floor((z + this.hz) / L.m);
    return i >= 0 && j >= 0 && i < L.w && j < L.h && L.data[j * L.w + i] === 1;
  }

  updateGrass(focus) {
    if (!this.grass || Math.hypot(focus.x - this.grassAt.x, focus.z - this.grassAt.z) < 2.5) return;
    this.grassAt.copy(focus);
    const R = this.grassR, S = this.grassSeed, m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3(), ps = new THREE.Vector3();
    const mod = (a, n) => ((a % n) + n) % n;
    for (let i = 0; i < this.grass.count; i++) {
      const x = focus.x + mod(S[i * 4] - focus.x, 2 * R) - R, z = focus.z + mod(S[i * 4 + 1] - focus.z, 2 * R) - R;
      const dist = Math.hypot(x - focus.x, z - focus.z);
      // 범위 가장자리로 갈수록 작아져 갑자기 끊겨 보이지 않게 한다
      const k = this.isLawn(x, z) ? S[i * 4 + 3] * smooth(R, R * 0.6, dist) : 0;
      q.setFromAxisAngle(up, S[i * 4 + 2]);
      this.grass.setMatrixAt(i, m4.compose(ps.set(x, this.heightAt(x, z) - 0.02, z), q, sc.set(k, k, k)));
    }
    this.grass.instanceMatrix.needsUpdate = true;
  }

  // ── 가로등 · 차 ───────────────────────────────────────────────────────────────
  buildLamps() {
    const lamps = this.data.lamps;
    if (!lamps.length) return;
    const g = new Geo(), pole = rgb(0x3d4349);
    for (let k = 0; k < 10; k++) {
      const a0 = (k / 10) * Math.PI * 2, a1 = ((k + 1) / 10) * Math.PI * 2;
      const q = [[a0, 0, 0.1], [a1, 0, 0.1], [a1, 5.4, 0.055], [a0, 5.4, 0.055]].map(([a, y, rr]) => g.vert(Math.cos(a) * rr, y, Math.sin(a) * rr, Math.cos(a), 0, Math.sin(a), 0, 0, ...pole));
      g.i.push(q[0], q[2], q[1], q[0], q[3], q[2]);
    }
    g.beam([0, 5.3, 0], [0, 5.48, 0.5], 0.07, pole); g.beam([0, 5.48, 0.5], [0, 5.42, 1.25], 0.07, pole);
    const poleMesh = new THREE.InstancedMesh(g.build(), new THREE.MeshLambertMaterial({ vertexColors: true }), lamps.length);
    this.lampHeadMat = new THREE.MeshBasicMaterial({ color: 0x555a60 });
    const headMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.34, 0.12, 0.7), this.lampHeadMat, lamps.length);
    const glowTex = (() => {
      const c = document.createElement('canvas'); c.width = c.height = 128;
      const x = c.getContext('2d'), gr = x.createRadialGradient(64, 64, 0, 64, 64, 64);
      gr.addColorStop(0, 'rgba(255,214,150,0.85)'); gr.addColorStop(0.4, 'rgba(255,200,120,0.3)'); gr.addColorStop(1, 'rgba(255,190,110,0)');
      x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
      return new THREE.CanvasTexture(c);
    })();
    this.glowMat = new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4 });
    const glow = new THREE.InstancedMesh(new THREE.PlaneGeometry(15, 15).rotateX(-Math.PI / 2), this.glowMat, lamps.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), ps = new THREE.Vector3();
    lamps.forEach((l, i) => {
      const y = this.heightAt(l[0], l[1]);
      q.setFromAxisAngle(up, l[2]);
      poleMesh.setMatrixAt(i, m4.compose(ps.set(l[0], y, l[1]), q, one));
      const hx = l[0] + Math.sin(l[2]) * 1.05, hz = l[1] + Math.cos(l[2]) * 1.05;
      headMesh.setMatrixAt(i, m4.compose(ps.set(hx, y + 5.3, hz), q, one));
      glow.setMatrixAt(i, m4.compose(ps.set(hx, this.heightAt(hx, hz) + 0.12, hz), q.identity(), one));
      this.addPost(l[0], l[1], 0.25);
    });
    poleMesh.castShadow = true;
    glow.renderOrder = 2;
    this.glowMesh = glow;
    this.scene.add(poleMesh, headMesh, glow);
  }

  // 사람이 타는 차 한 대(주차된 차와 같은 모양, 색만 다르다)
  makeCar(color) {
    const mat = this.carMat.clone(); mat.color.set(color);
    const m = new THREE.Mesh(this.carGeo, mat);
    m.castShadow = true; m.rotation.order = 'YXZ';
    return m;
  }

  // 운전석에서 보이는 차 안: 계기판 · 핸들과 핸들을 잡은 팔 · 앞기둥 · 천장 · 문턱 · 거울 · 좌석
  makeCarInterior(color, style) {
    const g = new THREE.Group(), M = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, ...o });
    const dark = M(0x1b1d21), mid = M(0x2a2d33), trim = M(0x3a3e45), chrome = M(0xc8ccd0, { roughness: 0.25, metalness: 0.8 });
    const box = (w, h, d, x, y, z, m, rx = 0, rz = 0) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); b.rotation.set(rx, 0, rz); g.add(b); return b; };
    // 운전석에서는 바깥 차체를 끄고(차체 윗면이 실내를 가로지른다) 보닛 · 앞 펜더만 따로 보여 준다
    const paint = new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.45, envMapIntensity: 0.9 });
    box(1.74, 0.1, 1.3, 0, 0.83, 1.52, paint, 0.09);
    box(1.74, 0.5, 0.12, 0, 0.6, 2.12, paint);
    box(1.52, 0.2, 0.46, 0, 0.93, 0.84, dark, -0.12);                          // 계기판 윗면
    box(1.52, 0.36, 0.2, 0, 0.74, 0.7, mid);                                    // 계기판 앞면
    box(0.42, 0.13, 0.2, 0.37, 1.02, 0.7, dark, -0.25);                         // 계기판 덮개
    const dial = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.09), new THREE.MeshBasicMaterial({ color: 0x7fd4ff })); dial.position.set(0.37, 1.0, 0.598); dial.rotation.set(0.25, Math.PI, 0); g.add(dial);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.17), new THREE.MeshBasicMaterial({ color: 0x244a7a })); screen.position.set(-0.05, 0.9, 0.598); screen.rotation.y = Math.PI; g.add(screen);
    box(0.3, 0.3, 0.9, 0, 0.5, 0.25, mid);                                      // 가운데 수납부
    for (const sx of [-1, 1]) {
      box(0.09, 0.08, 0.86, sx * 0.76, 1.13, 0.96, trim, -0.62);                // 앞기둥
      box(0.12, 0.2, 2.6, sx * 0.83, 0.86, -0.2, mid);                          // 문턱(창 아래)
      box(0.08, 0.5, 0.09, sx * 0.78, 1.15, -0.12, trim);                       // 가운데 기둥
      box(0.2, 0.12, 0.05, sx * 0.98, 0.98, 0.62, dark);                        // 옆 거울
    }
    box(1.56, 0.05, 1.75, 0, 1.4, -0.2, M(0xd9d6cf, { emissive: 0x6a6862 }));    // 천장
    box(1.5, 0.06, 0.1, 0, 1.36, 0.66, trim);                                   // 앞유리 윗테
    box(0.22, 0.07, 0.03, 0, 1.3, 0.6, dark);                                   // 실내 거울
    for (const sx of [0.37, -0.37]) { box(0.5, 0.12, 0.5, sx, 0.52, -0.2, mid); box(0.5, 0.62, 0.12, sx, 0.84, -0.5, mid, -0.12); box(0.24, 0.2, 0.1, sx, 1.24, -0.55, mid); }
    // 핸들: 운전자 쪽으로 기울어 있고, 좌우로 돌 때 손과 팔이 함께 돈다
    const col = new THREE.Group(); col.position.set(0.37, 0.95, 0.6); col.rotation.x = -0.42; g.add(col);
    const wheel = new THREE.Group(); col.add(wheel);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.017, 12, 40), dark); wheel.add(rim);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.05, 20), mid); hub.rotation.x = Math.PI / 2; wheel.add(hub);
    for (const a of [0, 2.2, -2.2]) { const sp = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.17, 0.016), mid); sp.position.set(Math.sin(a) * 0.095, -Math.cos(a) * 0.095, 0); sp.rotation.z = a; wheel.add(sp); }
    const logo = new THREE.Mesh(new THREE.CircleGeometry(0.025, 16), chrome); logo.position.z = -0.03; logo.rotation.y = Math.PI; wheel.add(logo);
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.3, 12), mid); stalk.rotation.x = Math.PI / 2; stalk.position.z = 0.15; col.add(stalk);
    const sleeve = M(style === 'cadet' ? 0x1b2947 : new THREE.Color(color).getHex()), skin = M(0xf0c8a0);
    for (const sx of [1, -1]) {
      const a = sx * 1.05, hx = Math.sin(a) * 0.175, hy = Math.cos(a) * 0.175;
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.04, 14, 10), skin); hand.scale.set(1, 1.15, 0.8); hand.position.set(hx, hy, -0.02); wheel.add(hand);
      // 팔뚝: 손에서 어깨 쪽(뒤 · 아래 · 바깥)으로
      const from = new THREE.Vector3(hx, hy, -0.03), to = new THREE.Vector3(hx + sx * 0.2, hy - 0.36, -0.4), d = to.clone().sub(from), len = d.length();
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, len - 0.07, 6, 12), sleeve);
      arm.position.copy(from).addScaledVector(d, 0.5); arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); wheel.add(arm);
    }
    g.userData.wheel = wheel;
    g.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
    return g;
  }

  buildCars() {
    const carGeo = (() => {
      const P = [], N = [], C = [];
      const add = (geo, col, m) => {
        const g2 = geo.index ? geo.toNonIndexed() : geo; if (m) g2.applyMatrix4(m);
        const p = g2.attributes.position, n = g2.attributes.normal;
        for (let i = 0; i < p.count; i++) { P.push(p.getX(i), p.getY(i), p.getZ(i)); N.push(n.getX(i), n.getY(i), n.getZ(i)); C.push(...col); }
      };
      // 옆모습(z=앞뒤, y=높이)을 차폭만큼 돌출시킨다. 돌출 방향이 z 이므로 y축으로 90도 돌려 x가 차폭이 되게 한다
      const side = (pts, width, bevel) => {
        const sh = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
        const g2 = new THREE.ExtrudeGeometry(sh, { depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, curveSegments: 8 });
        g2.translate(0, 0, -(width - bevel * 2) / 2); g2.rotateY(Math.PI / 2);
        return g2;
      };
      // 아래 차체 · 유리로 된 객실 · 차체색 지붕과 기둥
      add(side([[-2.12, 0.32], [2.05, 0.32], [2.16, 0.55], [2.1, 0.76], [1.32, 0.9], [-1.72, 0.95], [-2.16, 0.86], [-2.2, 0.55]], 1.78, 0.15), [1, 1, 1]);
      add(side([[1.28, 0.88], [0.62, 1.34], [-0.98, 1.38], [-1.68, 0.93]], 1.6, 0.05), [0.07, 0.09, 0.12]);
      add(side([[0.66, 1.33], [-1.0, 1.37], [-1.02, 1.43], [0.62, 1.4]], 1.5, 0.06), [1, 1, 1]);
      for (const x of [-0.62, 0.62]) add(new THREE.SphereGeometry(0.11, 10, 8), [1.3, 0.12, 0.1], new THREE.Matrix4().makeScale(1.4, 0.7, 0.4).setPosition(x, 0.7, -2.17)); // 후미등
      for (const [x, z] of [[-0.82, 1.32], [0.82, 1.32], [-0.82, -1.35], [0.82, -1.35]]) {
        add(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 18), [0.06, 0.06, 0.07], new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, 0.33, z));
        add(new THREE.CylinderGeometry(0.19, 0.19, 0.26, 12), [0.55, 0.56, 0.58], new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, 0.33, z));
      }
      for (const x of [-0.6, 0.6]) add(new THREE.SphereGeometry(0.12, 10, 8), [1.6, 1.6, 1.5], new THREE.Matrix4().makeScale(1.3, 0.7, 0.5).setPosition(x, 0.66, 2.12)); // 전조등
      const g3 = new THREE.BufferGeometry();
      g3.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g3.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g3.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
      return g3;
    })();
    const r = rng(4242), spots = [];
    const colors = [0xf2f2f0, 0xf2f2f0, 0xd9dbde, 0x2a2d33, 0x2a2d33, 0x8d9299, 0x1f3a5f, 0x8c2f2f, 0xb9b3a3];
    for (const road of this.data.roads) {
      if (road.kind !== 'parking_aisle') continue;
      walkPath(road.pts, 2.6, (x, z, ux, uz) => {
        for (const side of [1, -1]) {
          if (r() > 0.42) continue;
          const px = x - uz * side * (road.w / 2 + 2.7), pz = z + ux * side * (road.w / 2 + 2.7);
          if (this.solids.some((s) => px > s.minX - 2 && px < s.maxX + 2 && pz > s.minZ - 2 && pz < s.maxZ + 2 && (inPoly(px, pz, s.pts) || nearestOnPoly(px, pz, s.pts)[2] < 2.6))) continue;
          if (spots.some((s) => Math.hypot(s[0] - px, s[1] - pz) < 2.3)) continue;
          spots.push([px, pz, Math.atan2(-uz * side, ux * side) + Math.PI / 2 + (r() < 0.5 ? Math.PI : 0), colors[Math.floor(r() * colors.length)]]);
        }
      }, 2.6);
    }
    this.carGeo = carGeo;
    this.carMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.45, envMapIntensity: 0.9 });
    if (!spots.length) return;
    const mesh = new THREE.InstancedMesh(carGeo, this.carMat, spots.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), ps = new THREE.Vector3(), c = new THREE.Color();
    spots.forEach((s, i) => {
      q.setFromAxisAngle(up, s[2]);
      mesh.setMatrixAt(i, m4.compose(ps.set(s[0], this.heightAt(s[0], s[1]) + 0.02, s[1]), q, one));
      mesh.setColorAt(i, c.setHex(s[3]));
      this.addPost(s[0], s[1], 1.25);
    });
    mesh.castShadow = true;
    this.scene.add(mesh);
  }

  buildWater() {
    // 잔물결: 높낮이 그림에서 법선 지도를 만들어 두 방향으로 흘려보낸다
    const N = 128, hc = noiseCanvas(N, 404, 0, 255), hg = hc.getContext('2d');
    hg.filter = 'blur(2.2px)'; hg.drawImage(hc, 0, 0); hg.drawImage(hc, -N, 0); hg.drawImage(hc, N, 0); hg.drawImage(hc, 0, -N); hg.drawImage(hc, 0, N);
    const hd = hg.getImageData(0, 0, N, N).data, nc = document.createElement('canvas'); nc.width = nc.height = N;
    const ng = nc.getContext('2d'), nd = ng.createImageData(N, N), H = (x, y) => hd[(((y + N) % N) * N + ((x + N) % N)) * 4] / 255;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * 2.2, dy = (H(x, y + 1) - H(x, y - 1)) * 2.2, l = Math.hypot(dx, dy, 1), i = (y * N + x) * 4;
      nd.data[i] = (-dx / l * 0.5 + 0.5) * 255; nd.data[i + 1] = (-dy / l * 0.5 + 0.5) * 255; nd.data[i + 2] = (1 / l * 0.5 + 0.5) * 255; nd.data[i + 3] = 255;
    }
    ng.putImageData(nd, 0, 0);
    this.waterNormal = new THREE.CanvasTexture(nc);
    this.waterNormal.wrapS = this.waterNormal.wrapT = THREE.RepeatWrapping; this.waterNormal.repeat.set(0.12, 0.12);
    this.waterMat = new THREE.MeshStandardMaterial({ color: 0x3f7f9c, transparent: true, opacity: 0.9, roughness: 0.06, metalness: 0.6, envMapIntensity: 1.3, normalMap: this.waterNormal, normalScale: new THREE.Vector2(0.55, 0.55) });
    for (const a of this.waters) {
      const shape = new THREE.Shape(a.pts.map((p) => new THREE.Vector2(p[0], -p[1])));
      const g = new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(g, this.waterMat);
      m.position.y = a.level;
      m.receiveShadow = true;
      this.scene.add(m);
    }
  }

  // ── 하늘 · 빛 ─────────────────────────────────────────────────────────────────
  buildSky() {
    this.skyUniforms = { uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() }, uStars: { value: 0 } };
    const sky = new THREE.Mesh(new THREE.SphereGeometry(5200, 32, 16), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false, uniforms: this.skyUniforms,
      vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec3 vDir; uniform vec3 uTop; uniform vec3 uHorizon; uniform vec3 uSun; uniform vec3 uSunCol; uniform float uStars;
        float hash(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        void main(){
          float h = max(vDir.y, 0.0);
          vec3 col = mix(uHorizon, uTop, pow(h, 0.55));
          float d = max(dot(normalize(vDir), normalize(uSun)), 0.0);
          col += uSunCol * (pow(d, 900.0) * 3.0 + pow(d, 14.0) * 0.28);
          vec3 cell = floor(normalize(vDir) * 260.0);
          float st = step(0.9975, hash(cell)) * uStars * smoothstep(0.02, 0.25, vDir.y);
          col += vec3(st);
          gl_FragColor = vec4(col, 1.0);
        }`,
    }));
    // 유리 · 물에 비칠 주변 풍경(하늘 + 땅). 시각이 바뀌면 다시 굽는다
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envScene = new THREE.Scene();
    this.envScene.add(new THREE.Mesh(sky.geometry, sky.material));
    this.envGround = new THREE.Mesh(new THREE.CircleGeometry(5000, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x5c7a4a }));
    this.envGround.position.y = -30;
    this.envScene.add(this.envGround);
    this.envHour = -99;
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    this.sky = sky;
    this.scene.add(sky);
    this.hemi = new THREE.HemisphereLight(0xcfe3ff, 0x6b7a55, 1);
    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.sun.castShadow = this.quality !== 'low';
    const sz = this.quality === 'high' ? 4096 : 2048, cam = this.sun.shadow.camera;
    this.sun.shadow.mapSize.set(sz, sz);
    cam.left = cam.bottom = -95; cam.right = cam.top = 95; cam.near = 1; cam.far = 700;
    this.sun.shadow.bias = -0.0006; this.sun.shadow.normalBias = 0.5;
    this.scene.add(this.hemi, this.sun, this.sun.target);
    this.scene.fog = new THREE.Fog(0xbcd9f2, 260, 2600);

    // 구름
    const cc = document.createElement('canvas'); cc.width = cc.height = 256;
    const cg = cc.getContext('2d'), r = rng(9);
    for (let i = 0; i < 46; i++) {
      const x = 128 + (r() - 0.5) * 150, y = 128 + (r() - 0.5) * 70, rad = 18 + r() * 36;
      const gr = cg.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, 'rgba(255,255,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      cg.fillStyle = gr; cg.fillRect(0, 0, 256, 256);
    }
    this.cloudMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cc), transparent: true, depthWrite: false, fog: false, opacity: 0.9, side: THREE.DoubleSide });
    this.clouds = new THREE.Group();
    for (let i = 0; i < 22; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.cloudMat);
      const s = 500 + r() * 900;
      m.scale.set(s, 1, s * (0.5 + r() * 0.4));
      m.position.set((r() - 0.5) * 7000, 520 + r() * 260, (r() - 0.5) * 7000);
      m.rotation.y = r() * 3;
      this.clouds.add(m);
    }
    this.scene.add(this.clouds);
  }

  // hour: 0~24
  setTime(hour) {
    this.hour = hour;
    const a = ((hour - 6) / 12) * Math.PI, sunH = Math.sin(a);
    const dir = new THREE.Vector3(Math.cos(a) * 0.9, sunH * 0.85, 0.45 + Math.abs(sunH) * 0.1).normalize();
    const day = smooth(-0.08, 0.3, sunH), dusk = smooth(0.42, 0.0, Math.abs(sunH - 0.04)) * smooth(-0.3, -0.02, sunH);
    const night = 1 - smooth(-0.22, 0.06, sunH);
    this.night = night;
    const top = new THREE.Color(0x070c1f).lerp(new THREE.Color(0x3a7bd5), day).lerp(new THREE.Color(0x3b4f8f), dusk * 0.55);
    const hor = new THREE.Color(0x121b36).lerp(new THREE.Color(0xc3def5), day).lerp(new THREE.Color(0xf6a15c), dusk * 0.85);
    this.skyUniforms.uTop.value.copy(top); this.skyUniforms.uHorizon.value.copy(hor);
    this.skyUniforms.uStars.value = night;
    const lightDir = sunH > -0.06 ? dir : dir.clone().multiplyScalar(-1).setY(Math.max(0.35, -dir.y));
    this.lightDir = lightDir.normalize();
    this.skyUniforms.uSun.value.copy(sunH > -0.06 ? dir : this.lightDir);
    this.skyUniforms.uSunCol.value.set(sunH > -0.06 ? 0xfff1d0 : 0x9fb4e0).lerp(new THREE.Color(0xffa35a), dusk);
    this.sun.color.set(0xfff6e6).lerp(new THREE.Color(0xffa866), dusk).lerp(new THREE.Color(0x8fa6dc), night);
    this.sun.intensity = lerp(lerp(0.9, 2.9, day), 0.75, night);
    this.hemi.intensity = lerp(lerp(0.9, 1.55, day), 1.05, night);
    this.renderer.toneMappingExposure = lerp(0.95, 1.25, night);
    this.hemi.color.set(0xcfe3ff).lerp(new THREE.Color(0x7388c4), night);
    this.hemi.groundColor.set(0x77855e).lerp(new THREE.Color(0x2a3350), night);
    this.scene.fog.color.copy(hor);
    this.scene.fog.near = lerp(300, 180, night); this.scene.fog.far = lerp(2700, 1700, night);
    this.cloudMat.color.set(0xffffff).lerp(new THREE.Color(0xffc49a), dusk).lerp(new THREE.Color(0x27304d), night);
    for (const m of this.facadeMats) m.emissiveIntensity = night * 3.2;
    if (this.glowMat) { this.glowMat.opacity = night * 0.55; this.glowMesh.visible = night > 0.02; this.lampHeadMat.color.set(0x555a60).lerp(new THREE.Color(0xffe2ae), night); }
    this.waterMat.color.set(0x3f7f9c).lerp(new THREE.Color(0x13243a), night);
    for (const l of this.labels) l.material.opacity = lerp(1, 0.85, night);
    if (Math.abs(hour - this.envHour) > 0.2) {
      this.envHour = hour;
      this.envGround.material.color.set(0x5c7a4a).multiplyScalar(lerp(0.25, 1, day));
      const old = this.scene.environment;
      this.scene.environment = this.pmrem.fromScene(this.envScene, 0, 1, 7000).texture;
      if (old) old.dispose();
    }
  }

  buildLabels() {
    const add = (text, x, y, z, w) => {
      const cv = textCanvas(text, { size: 46, bg: 'rgba(11,18,38,0.78)', border: 'rgba(255,255,255,0.35)' });
      const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false, fog: false }));
      const width = w || Math.max(7, cv.width / 26);
      sp.scale.set(width, (width * cv.height) / cv.width, 1);
      sp.position.set(x, y, z);
      sp.userData.base = width;
      sp.renderOrder = 5;
      this.labels.push(sp);
      this.scene.add(sp);
    };
    for (const b of this.data.buildings) if (b.name) add(b.name, b.c[0], b.base + b.h + 5, b.c[1]);
    for (const a of this.data.areas) if (a.name) { const [x, z] = centroid(a.pts); add(a.name, x, this.heightAt(x, z) + 9, z); }
    for (const m of this.data.markers || []) {
      const b = this.data.buildings.find((x) => x.id === m.building);
      if (!b) continue;
      const cv = textCanvas(`${m.title}\n${m.sub || ''}`, { size: 44, bg: 'rgba(31,95,212,0.94)', border: '#ffffff', maxLines: 2, maxWidth: 1200 });
      const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false, depthTest: false, fog: false }));
      const w = cv.width / 22;
      sp.scale.set(w, (w * cv.height) / cv.width, 1); sp.userData.base = w; sp.userData.pin = true;
      sp.position.set(b.c[0], b.base + b.h + 11, b.c[1]); sp.renderOrder = 7;
      this.labels.push(sp); this.scene.add(sp);
    }
  }

  // 사람이 설 수 있는 자리인지 — 건물 · 기둥 · 물을 피해 (x,z)를 밀어낸다
  resolve(x, z, radius, y) {
    for (const s of this.solids) {
      if (x < s.minX - radius || x > s.maxX + radius || z < s.minZ - radius || z > s.maxZ + radius) continue;
      if (y > s.top - 0.2) continue; // 지붕 위
      const [px, pz, dist] = nearestOnPoly(x, z, s.pts);
      const inside = inPoly(x, z, s.pts);
      if (inside || dist < radius) {
        let nx = x - px, nz = z - pz;
        const len = Math.hypot(nx, nz) || 1e-6;
        nx /= len; nz /= len;
        if (inside) { nx = -nx; nz = -nz; }
        x = px + nx * (radius + 0.001); z = pz + nz * (radius + 0.001);
      }
    }
    const cx = Math.floor(x / 8), cz = Math.floor(z / 8);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const list = this.posts.get(`${cx + i},${cz + j}`);
      if (!list) continue;
      for (const p of list) {
        const dx = x - p[0], dz = z - p[1], d = Math.hypot(dx, dz), min = radius + p[2];
        if (d < min && d > 1e-6) { x = p[0] + (dx / d) * min; z = p[1] + (dz / d) * min; }
      }
    }
    return [clamp(x, -this.hx + 3, this.hx - 3), clamp(z, -this.hz + 3, this.hz - 3)];
  }

  // 카메라가 나무 잎 속에 들어갔는지(들어가면 화면이 가려진다)
  inCrown(x, y, z) {
    const cx = Math.floor(x / 8), cz = Math.floor(z / 8);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const list = this.posts.get(`${cx + i},${cz + j}`);
      if (!list) continue;
      for (const p of list) {
        if (!p[3]) continue;
        const dy = y - (this.heightAt(p[0], p[1]) + 4.4 * p[4]);
        if ((x - p[0]) ** 2 + (z - p[1]) ** 2 + dy * dy * 0.6 < (p[3] + 0.5) ** 2) return true;
      }
    }
    return false;
  }

  inWater(x, z) {
    for (const a of this.waters) if (inPoly(x, z, a.pts) && this.heightAt(x, z) < a.level - 0.55) return true;
    return false;
  }

  update(dt, time, camera, focus) {
    this.uniforms.uTime.value = time;
    this.updateGrass(focus);
    if (this.waterNormal) this.waterNormal.offset.set(time * 0.012, time * 0.02);
    this.sky.position.copy(camera.position);
    for (const c of this.clouds.children) { c.position.x += dt * 6; if (c.position.x > 3600) c.position.x = -3600; }
    // 그림자는 주인공 둘레만 — 그림자 지도 한 칸 단위로 맞춰 떨림을 없앤다
    const snap = 190 / this.sun.shadow.mapSize.x;
    const fx = Math.round(focus.x / snap) * snap, fz = Math.round(focus.z / snap) * snap;
    this.sun.target.position.set(fx, focus.y, fz);
    this.sun.position.set(fx, focus.y, fz).addScaledVector(this.lightDir, 320);
    for (const l of this.labels) {
      const d = camera.position.distanceTo(l.position), k = clamp(d / 70, 0.7, l.userData.pin ? 2.0 : 3.2);
      l.scale.set(l.userData.base * k, (l.userData.base * k * l.material.map.image.height) / l.material.map.image.width, 1);
      l.visible = l.userData.pin ? d < 1500 : d < 420 && d > 14;
    }
  }
}
