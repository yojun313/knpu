// 캠퍼스 풍경 — 지형 · 바닥 그림 · 건물 · 나무 · 가로등 · 물 · 하늘
import * as THREE from '../vendor/three.module.min.js';
import { rng, clamp, lerp, smooth, inPoly, nearestOnPoly, polyArea, centroid, walkPath, pathLength, textCanvas } from './util.js';

const TEX_W = 4096;
const SEASONS = {
  spring: { leaf: [0x7fb85a, 0x93c56a, 0x6aa84f], street: [0xf7c6d9, 0xf9d5e2, 0xf2b3cc], pine: [0x3f7d4a, 0x35703f], grass: 0xffffff },
  summer: { leaf: [0x3f8f3a, 0x4d9a40, 0x2f7d33], street: [0x4a9a44, 0x58a84c, 0x3e8c3c], pine: [0x2d6a3e, 0x275f37], grass: 0xf2ffe8 },
  autumn: { leaf: [0xd98a2b, 0xc9632a, 0xe0b23a, 0x9f8f3a], street: [0xe8b53a, 0xf0c84a, 0xd9a02e], pine: [0x3a6e42, 0x2f6238], grass: 0xfff4d6 },
  winter: { leaf: [0x8f8f58, 0x7f8a4e, 0xa39a5e, 0x8a7d52], street: [0xa89a66, 0x97905a, 0xb3a56e], pine: [0x2e5f3c, 0x356844], grass: 0xe9e2c8 },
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
    this.solids = data.buildings.filter((b) => b.kind !== 'roof' && b.kind !== 'gazebo').map((b) => {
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
    const c = document.createElement('canvas');
    c.width = TEX_W; c.height = Math.round(2 * this.hz * s);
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
    g.fillStyle = '#4c7038'; g.fillRect(0, 0, c.width, c.height);
    g.save(); g.filter = 'blur(10px)'; trace(d.boundary, true); g.fillStyle = '#679a47'; g.fill(); g.restore();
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
      if (b.kind === 'gazebo') continue;
      trace(b.pts, true); g.lineWidth = 9 * s; g.strokeStyle = '#b9b6ab'; g.stroke(); g.fillStyle = '#b9b6ab'; g.fill();
    }
    // 길: 인도 → 차도 → 선
    const order = ['path', 'footway', 'track', 'parking_aisle', 'service', 'residential', 'unclassified', 'tertiary', 'trunk'];
    const inCampus = (r) => inPoly(r.pts[r.pts.length >> 1][0], r.pts[r.pts.length >> 1][1], d.boundary);
    const roads = [...d.roads].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    for (const r of roads) {
      if (r.kind === 'parking_aisle') stroke(r.pts, r.w + 11.5, '#6a6d70');
      else if (['service', 'residential', 'unclassified', 'tertiary'].includes(r.kind) && inCampus(r)) stroke(r.pts, r.w + 4.4, '#c4c0b4');
    }
    for (const r of roads) {
      if (r.kind === 'path') stroke(r.pts, r.w, '#a8946c');
      else if (r.kind === 'footway') stroke(r.pts, r.w, '#c9c2b0');
      else if (r.kind === 'track') stroke(r.pts, r.w, r.surface === 'gravel' ? '#a39a86' : '#b0aca2');
      else { stroke(r.pts, r.w + 0.5, '#8f9092'); stroke(r.pts, r.w, r.kind === 'parking_aisle' ? '#5f6265' : '#55585c'); }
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
      let prev = null;
      for (let i = 0; i < line.length; i++) {
        const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
        let tx = b[0] - a[0], tz = b[1] - a[1];
        const len = Math.hypot(tx, tz) || 1;
        tx /= len; tz /= len;
        const row = [];
        for (const s of [-1, 0, 1]) {
          const x = line[i][0] - tz * s * w / 2, z = line[i][1] + tx * s * w / 2;
          row.push(geo.vert(x, this.heightAt(x, z) + lift, z, 0, 1, 0, 0, 0, ...col));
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
    const C = { walk: rgb(0xc4c0b4), lot: rgb(0x6a6d70), edge: rgb(0x8f9092), road: rgb(0x55585c), aisle: rgb(0x5f6265), yellow: rgb(0xe9c94a), white: rgb(0xeeeee8), path: rgb(0xa8946c), foot: rgb(0xc9c2b0), track: rgb(0xb0aca2), gravel: rgb(0xa39a86) };
    const cars = ['service', 'residential', 'unclassified', 'tertiary'];
    for (const r of d.roads) {
      const mid = r.pts[r.pts.length >> 1];
      if (r.kind === 'path') ribbon(layers[0], r.pts, r.w, C.path, 0.04);
      else if (r.kind === 'footway') ribbon(layers[0], r.pts, r.w, C.foot, 0.04);
      else if (r.kind === 'track') ribbon(layers[0], r.pts, r.w, r.surface === 'gravel' ? C.gravel : C.track, 0.04);
      else {
        if (r.kind === 'parking_aisle') ribbon(layers[0], r.pts, r.w + 11.5, C.lot, 0.03);
        else if (cars.includes(r.kind) && inPoly(mid[0], mid[1], d.boundary)) ribbon(layers[0], r.pts, r.w + 4.4, C.walk, 0.03);
        ribbon(layers[1], r.pts, r.w + 0.5, C.edge, 0.05);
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
      const m = new THREE.Mesh(g.build(), new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1 - i, polygonOffsetUnits: -2 - i * 2 }));
      m.receiveShadow = true;
      m.renderOrder = 1;
      this.scene.add(m);
    });
  }

  // ── 건물 ──────────────────────────────────────────────────────────────────────
  facade(style) {
    const W = 512, c = document.createElement('canvas'), e = document.createElement('canvas');
    c.width = c.height = e.width = e.height = W;
    const g = c.getContext('2d'), ge = e.getContext('2d'), r = rng(style.seed), n = 4, s = W / n;
    g.fillStyle = style.wall; g.fillRect(0, 0, W, W);
    ge.fillStyle = '#000'; ge.fillRect(0, 0, W, W);
    if (style.brick) {
      g.strokeStyle = 'rgba(0,0,0,0.10)'; g.lineWidth = 1;
      for (let y = 0; y < W; y += 8) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); for (let x = (y / 8) % 2 ? 0 : 10; x < W; x += 20) { g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 8); g.stroke(); } }
    }
    for (let j = 0; j < n; j++) {
      // 층 사이 띠
      g.fillStyle = style.band; g.fillRect(0, j * s + s - 7, W, 7);
      for (let i = 0; i < n; i++) {
        const [wx, wy, ww, wh] = style.win;
        const x = i * s + wx * s, y = j * s + wy * s, w = ww * s, h = wh * s;
        const lit = r() < 0.42;
        const shade = 0.75 + r() * 0.5;
        g.fillStyle = style.frame; g.fillRect(x - 3, y - 3, w + 6, h + 6);
        const grad = g.createLinearGradient(x, y, x, y + h);
        grad.addColorStop(0, style.glassTop); grad.addColorStop(1, style.glassBot);
        g.fillStyle = grad; g.fillRect(x, y, w, h);
        g.fillStyle = `rgba(255,255,255,${0.05 * shade})`; g.fillRect(x, y, w * 0.45, h);
        g.fillStyle = style.frame;
        for (let k = 1; k < style.panes; k++) g.fillRect(x + (w * k) / style.panes - 1.5, y, 3, h);
        if (style.balcony) { g.fillStyle = 'rgba(235,235,230,0.92)'; g.fillRect(x - 5, y + h * 0.62, w + 10, h * 0.38 + 4); g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(x - 5, y + h * 0.62, w + 10, 3); }
        if (lit) {
          const warm = r() < 0.75;
          ge.fillStyle = warm ? `rgba(255,${190 + r() * 40},${110 + r() * 50},${0.6 + r() * 0.4})` : `rgba(190,220,255,${0.5 + r() * 0.4})`;
          ge.fillRect(x, y, w, style.balcony ? h * 0.62 : h);
        }
      }
    }
    const mk = (cv, srgb) => {
      const t = new THREE.CanvasTexture(cv);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      return t;
    };
    const mat = new THREE.MeshLambertMaterial({ map: mk(c, true), emissiveMap: mk(e, true), emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true });
    return mat;
  }

  buildBuildings() {
    const STYLES = {
      stone: { seed: 1, wall: '#d8cdb6', band: '#c3b79d', frame: '#f1ede4', glassTop: '#2f4257', glassBot: '#52708c', win: [0.16, 0.2, 0.68, 0.5], panes: 3, bay: 3.6, tone: '#d8cdb6' },
      brick: { seed: 2, wall: '#a8563f', band: '#d9cfbd', frame: '#e8e2d5', glassTop: '#27384a', glassBot: '#4a667f', win: [0.2, 0.2, 0.6, 0.52], panes: 2, bay: 3.4, brick: true, tone: '#a8563f' },
      white: { seed: 3, wall: '#e6e3dc', band: '#bfc3c7', frame: '#7b8793', glassTop: '#30475e', glassBot: '#5d7f9c', win: [0.1, 0.18, 0.8, 0.56], panes: 4, bay: 4.0, tone: '#e6e3dc' },
      glass: { seed: 4, wall: '#8fa3b3', band: '#dfe5ea', frame: '#dfe5ea', glassTop: '#2b4f73', glassBot: '#6e9cc0', win: [0.04, 0.06, 0.92, 0.82], panes: 3, bay: 3.2, tone: '#9fb4c4' },
      apart: { seed: 5, wall: '#e9e4d8', band: '#cfc8b8', frame: '#f6f4ee', glassTop: '#33475a', glassBot: '#64809a', win: [0.12, 0.2, 0.76, 0.6], panes: 3, bay: 3.3, balcony: true, tone: '#e9e4d8' },
    };
    this.facadeMats = [];
    const fgeo = {}, plain = new Geo();
    for (const k in STYLES) fgeo[k] = new Geo();
    const roofCol = rgb(0x8d8f8c), unitCol = rgb(0xc9ccce), dark = rgb(0x4a4f55);
    const hallStyles = ['stone', 'brick', 'white', 'stone'];

    for (const b of this.data.buildings) {
      const pts = b.pts, n = pts.length, r = rng(b.id);
      const [cx, cz] = b.c;
      if (b.kind === 'roof') { this.buildGate(plain, b); continue; }
      if (b.kind === 'gazebo') { this.buildGazebo(plain, b); continue; }
      const key = b.kind === 'apartments' ? 'apart' : b.kind === 'library' ? 'glass' : hallStyles[b.id % hallStyles.length];
      const st = STYLES[key], g = fgeo[key];
      const fh = b.kind === 'apartments' ? 2.9 : 3.9, top = b.levels * fh;
      const tone = rgb(st.tone);
      const tint = 0.9 + r() * 0.16;
      const ccw = polyArea(pts) > 0;
      let longest = { len: 0 };
      for (let i = 0; i < n; i++) {
        const a = pts[i], c = pts[(i + 1) % n];
        const dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz);
        if (len < 0.05) continue;
        let nx = dz / len, nz = -dx / len;
        if (!ccw) { nx = -nx; nz = -nz; }
        // 바깥을 향하는지 한 번 더 확인한다
        if (inPoly((a[0] + c[0]) / 2 + nx * 0.2, (a[1] + c[1]) / 2 + nz * 0.2, pts)) { nx = -nx; nz = -nz; }
        const bays = Math.max(1, Math.round(len / st.bay));
        const y0 = b.base, y1 = b.base + top, y2 = b.base + b.h;
        const wind = (g2, ya, yb, ua, ub, va, vb, col) => {
          const v0 = g2.vert(a[0], ya, a[1], nx, 0, nz, ua, va, ...col), v1 = g2.vert(c[0], ya, c[1], nx, 0, nz, ub, va, ...col);
          const v2 = g2.vert(c[0], yb, c[1], nx, 0, nz, ub, vb, ...col), v3 = g2.vert(a[0], yb, a[1], nx, 0, nz, ua, vb, ...col);
          // 바깥에서 볼 때 시계 반대 방향이 되도록
          const cross = (c[0] - a[0]) * nz - (c[1] - a[1]) * nx;
          if (cross > 0) g2.quad(v0, v1, v2, v3); else g2.quad(v1, v0, v3, v2);
        };
        const white = [tint, tint, tint];
        if (len >= 2.4) wind(g, y0, y1, 0, bays / 4, 0, b.levels / 4, white);
        else wind(plain, y0, y1, 0, 0, 0, 0, tone.map((v) => v * tint));
        wind(plain, y0 - 5, y0, 0, 0, 0, 0, tone.map((v) => v * 0.62));          // 기단
        wind(plain, y1, y2, 0, 0, 0, 0, tone.map((v) => v * tint * 0.9));        // 난간벽
        if (len > longest.len) longest = { len, a, c, nx, nz };
      }
      // 지붕
      const contour = pts.map((p) => new THREE.Vector2(p[0], p[1]));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      const base = plain.count, y = b.base + b.h - 0.35;
      for (const p of pts) plain.vert(p[0], y, p[1], 0, 1, 0, 0, 0, ...roofCol);
      for (const t of tris) {
        const [i0, i1, i2] = t, A = pts[i0], B = pts[i1], C = pts[i2];
        const up = (B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]) > 0;
        if (up) plain.i.push(base + i0, base + i1, base + i2); else plain.i.push(base + i0, base + i2, base + i1);
      }
      // 옥상 설비
      const units = b.area > 2500 ? 4 : b.area > 900 ? 2 : b.area > 350 ? 1 : 0;
      for (let k = 0, tries = 0; k < units && tries < 40; tries++) {
        const ux = cx + (r() - 0.5) * 30, uz = cz + (r() - 0.5) * 30;
        if (!inPoly(ux, uz, pts) || nearestOnPoly(ux, uz, pts)[2] < 4) continue;
        const sx = 2.5 + r() * 3, sz = 2.5 + r() * 3, sy = 1.4 + r() * 1.6;
        plain.box(ux, y + sy / 2, uz, sx, sy, sz, k % 2 ? unitCol : dark, r() * 3.14);
        k++;
      }
      // 가장 긴 벽 가운데에 현관
      if (longest.len > 12 && b.kind !== 'apartments') {
        const { a, c, nx, nz } = longest;
        const mx = (a[0] + c[0]) / 2, mz = (a[1] + c[1]) / 2, rot = Math.atan2(nx, nz);
        plain.box(mx + nx * 1.6, b.base + 3.5, mz + nz * 1.6, 7.5, 0.3, 3.4, rgb(0xeeeae2), rot);
        plain.box(mx + nx * 0.08, b.base + 1.55, mz + nz * 0.08, 4.6, 3.1, 0.2, rgb(0x2c3d4f), rot);
        for (const sx of [-3.3, 3.3]) plain.box(mx + nx * 2.9 + Math.cos(rot) * sx, b.base + 1.7, mz + nz * 2.9 - Math.sin(rot) * sx, 0.32, 3.4, 0.32, rgb(0xd9d5cc), rot);
        b.door = [mx + nx * 4, mz + nz * 4];
      }
    }
    const group = new THREE.Group();
    for (const k in fgeo) {
      if (!fgeo[k].count) continue;
      const mat = this.facade(STYLES[k]);
      this.facadeMats.push(mat);
      const m = new THREE.Mesh(fgeo[k].build(), mat);
      m.castShadow = m.receiveShadow = true;
      group.add(m);
    }
    const pm = new THREE.Mesh(plain.build(), new THREE.MeshLambertMaterial({ vertexColors: true }));
    pm.castShadow = pm.receiveShadow = true;
    group.add(pm);
    this.buildingGroup = group;
    this.scene.add(group);
  }

  buildGate(geo, b) {
    const top = b.base + b.h, col = rgb(0xe9e6de), pillar = rgb(0xc9c3b6);
    const n = b.pts.length, y = top - 0.9;
    const base = geo.count;
    const contour = b.pts.map((p) => new THREE.Vector2(p[0], p[1]));
    for (const yy of [top, y]) for (const p of b.pts) geo.vert(p[0], yy, p[1], 0, yy === top ? 1 : -1, 0, 0, 0, ...col.map((v) => v * (yy === top ? 1 : 0.7)));
    for (const [i0, i1, i2] of THREE.ShapeUtils.triangulateShape(contour, [])) {
      const A = b.pts[i0], B = b.pts[i1], C = b.pts[i2];
      const up = (B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]) > 0;
      if (up) { geo.i.push(base + i0, base + i1, base + i2); geo.i.push(base + n + i0, base + n + i2, base + n + i1); }
      else { geo.i.push(base + i0, base + i2, base + i1); geo.i.push(base + n + i0, base + n + i1, base + n + i2); }
    }
    for (let i = 0; i < n; i++) {
      const a = b.pts[i], c = b.pts[(i + 1) % n], dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz) || 1;
      let nx = dz / len, nz = -dx / len;
      if (inPoly((a[0] + c[0]) / 2 + nx * 0.2, (a[1] + c[1]) / 2 + nz * 0.2, b.pts)) { nx = -nx; nz = -nz; }
      const v0 = geo.vert(a[0], y, a[1], nx, 0, nz, 0, 0, ...col), v1 = geo.vert(c[0], y, c[1], nx, 0, nz, 0, 0, ...col);
      const v2 = geo.vert(c[0], top, c[1], nx, 0, nz, 0, 0, ...col), v3 = geo.vert(a[0], top, a[1], nx, 0, nz, 0, 0, ...col);
      geo.i.push(v0, v1, v2, v0, v2, v3, v1, v0, v3, v1, v3, v2);
    }
    // 네 모서리 안쪽에 기둥
    for (const p of b.pts) {
      const px = b.c[0] + (p[0] - b.c[0]) * 0.86, pz = b.c[1] + (p[1] - b.c[1]) * 0.86;
      const gy = this.heightAt(px, pz);
      geo.box(px, (gy + y) / 2 - 0.5, pz, 1.1, y - gy + 1, 1.1, pillar);
      this.addPost(px, pz, 0.8);
    }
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

  // ── 나무 ──────────────────────────────────────────────────────────────────────
  addPost(x, z, r, crown) {
    const k = `${Math.floor(x / 8)},${Math.floor(z / 8)}`;
    if (!this.posts.has(k)) this.posts.set(k, []);
    this.posts.get(k).push(crown ? [x, z, r, crown[0] * crown[1], crown[1]] : [x, z, r]);
  }

  treeGeometry(kind) {
    const g = new Geo(), r = rng(100 + kind), trunk = rgb(0x5a432f);
    const cyl = (r0, r1, y0, y1, seg, col) => {
      const ids = [];
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        ids.push([g.vert(c * r0, y0, s * r0, c, 0.2, s, 0, 0, ...col.map((v) => v * 0.8)), g.vert(c * r1, y1, s * r1, c, 0.2, s, 0, 0, ...col)]);
      }
      for (let k = 0; k < seg; k++) g.quad(ids[k][0], ids[k][1], ids[k + 1][1], ids[k + 1][0]);
    };
    const blob = (cx, cy, cz, rad, detail, sy = 1) => {
      const ico = new THREE.IcosahedronGeometry(rad, detail);
      const p = ico.attributes.position;
      const seen = new Map();
      for (let i = 0; i < p.count; i++) {
        // 같은 꼭짓점은 같은 만큼 흔들어 틈이 생기지 않게 한다
        const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
        if (!seen.has(key)) seen.set(key, 0.82 + r() * 0.36);
        const k = seen.get(key);
        const x = p.getX(i) * k, y = p.getY(i) * k * sy, z = p.getZ(i) * k;
        const len = Math.hypot(x, y, z) || 1;
        const shade = 0.66 + 0.34 * clamp((y / (rad * sy) + 1) / 2, 0, 1);
        g.vert(cx + x, cy + y, cz + z, x / len, y / len, z / len, 0, 1, shade, shade, shade);
      }
      const base = g.count - p.count;
      for (let i = 0; i < p.count; i += 3) g.i.push(base + i, base + i + 1, base + i + 2);
    };
    if (kind === 1) {
      cyl(0.2, 0.12, 0, 2.4, 5, trunk);
      for (let k = 0; k < 3; k++) {
        const y0 = 1.5 + k * 2.0, rad = 2.3 - k * 0.6, y1 = y0 + 2.9;
        const tip = g.vert(0, y1, 0, 0, 1, 0, 0, 1, 1, 1, 1), ring = [];
        for (let s = 0; s <= 7; s++) { const a = (s / 7) * Math.PI * 2; ring.push(g.vert(Math.cos(a) * rad, y0, Math.sin(a) * rad, Math.cos(a), 0.45, Math.sin(a), 0, 1, 0.62, 0.62, 0.62)); }
        for (let s = 0; s < 7; s++) g.i.push(tip, ring[s + 1], ring[s]);
      }
    } else if (kind === 2) {
      cyl(0.2, 0.13, 0, 2.6, 6, trunk);
      blob(0, 4.3, 0, 2.3, 1, 0.85); blob(1.2, 3.7, 0.5, 1.5, 1, 0.9); blob(-1.1, 3.9, -0.6, 1.6, 1, 0.9);
    } else {
      cyl(0.26, 0.16, 0, 2.8, 5, trunk);
      blob(0, 5.0, 0, 2.7, 0, 1.15); blob(1.3, 4.0, 0.7, 1.9, 0, 1); blob(-1.2, 4.2, -0.8, 2.0, 0, 1);
    }
    return g.build();
  }

  buildTrees() {
    const d = this.data, CH = 220, keep = this.quality === 'low' ? 0.5 : this.quality === 'mid' ? 0.8 : 1;
    const r = rng(77), buckets = new Map();
    for (const t of d.trees) {
      const inCampus = t[3] === 2 || inPoly(t[0], t[1], d.boundary);
      if (!inCampus && r() > keep) continue;
      const key = `${Math.floor(t[0] / CH)},${Math.floor(t[1] / CH)},${t[3]}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(t);
      this.addPost(t[0], t[1], 0.38, [t[3] === 1 ? 2.0 : 3.1, t[2] / 80]);
    }
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    mat.onBeforeCompile = (s) => {
      s.uniforms.uTime = this.uniforms.uTime;
      s.vertexShader = 'uniform float uTime;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float ph = instanceMatrix[3][0] * 0.31 + instanceMatrix[3][2] * 0.27;
          float bend = uv.y * position.y * position.y * 0.0042;
          transformed.x += sin(uTime * 1.25 + ph) * bend;
          transformed.z += cos(uTime * 0.95 + ph * 1.3) * bend;
        #endif`);
    };
    const geos = [0, 1, 2].map((k) => this.treeGeometry(k));
    this.treeMeshes = [];
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3(), ps = new THREE.Vector3();
    for (const [key, list] of buckets) {
      const kind = +key.split(',')[2];
      const mesh = new THREE.InstancedMesh(geos[kind], mat, list.length);
      list.forEach((t, i) => {
        const s = t[2] / 80;
        q.setFromAxisAngle(up, r() * Math.PI * 2);
        sc.set(s * (0.9 + r() * 0.25), s, s * (0.9 + r() * 0.25));
        ps.set(t[0], this.heightAt(t[0], t[1]) - 0.15, t[1]);
        mesh.setMatrixAt(i, m4.compose(ps, q, sc));
      });
      mesh.userData = { kind, seeds: list.map(() => r()) };
      mesh.castShadow = this.quality !== 'low';
      mesh.receiveShadow = false;
      mesh.computeBoundingSphere();
      this.treeMeshes.push(mesh);
      this.scene.add(mesh);
    }
  }

  setSeason(name) {
    this.season = name;
    const pal = SEASONS[name], c = new THREE.Color();
    for (const mesh of this.treeMeshes) {
      const set = mesh.userData.kind === 1 ? pal.pine : mesh.userData.kind === 2 ? pal.street : pal.leaf;
      mesh.userData.seeds.forEach((s, i) => {
        c.setHex(set[Math.floor(s * set.length) % set.length]).multiplyScalar(0.82 + ((s * 7) % 1) * 0.3);
        mesh.setColorAt(i, c);
      });
      mesh.instanceColor.needsUpdate = true;
    }
    this.groundMat.color.setHex(pal.grass);
  }

  // ── 가로등 · 차 ───────────────────────────────────────────────────────────────
  buildLamps() {
    const lamps = this.data.lamps;
    if (!lamps.length) return;
    const g = new Geo(), pole = rgb(0x3d4349);
    g.box(0, 2.7, 0, 0.14, 5.4, 0.14, pole);
    g.box(0, 5.35, 0.55, 0.1, 0.1, 1.2, pole);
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

  buildCars() {
    const g = new Geo(), white = [1, 1, 1], glass = [0.16, 0.2, 0.26], tire = [0.08, 0.08, 0.09];
    g.box(0, 0.62, 0, 1.78, 0.62, 4.3, white);
    g.box(0, 1.2, -0.15, 1.6, 0.56, 2.3, glass);
    for (const [x, z] of [[-0.9, 1.35], [0.9, 1.35], [-0.9, -1.35], [0.9, -1.35]]) g.box(x, 0.32, z, 0.22, 0.64, 0.64, tire);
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
    if (!spots.length) return;
    const mesh = new THREE.InstancedMesh(g.build(), new THREE.MeshLambertMaterial({ vertexColors: true }), spots.length);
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
    this.waterMat = new THREE.MeshPhongMaterial({ color: 0x3f7f9c, transparent: true, opacity: 0.84, shininess: 90, specular: 0xbfd8e6 });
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
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    this.sky = sky;
    this.scene.add(sky);
    this.hemi = new THREE.HemisphereLight(0xcfe3ff, 0x6b7a55, 1);
    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.sun.castShadow = this.quality !== 'low';
    const sz = this.quality === 'high' ? 2048 : 1024, cam = this.sun.shadow.camera;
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
    this.hemi.intensity = lerp(lerp(0.85, 1.25, day), 1.05, night);
    this.renderer.toneMappingExposure = lerp(0.95, 1.25, night);
    this.hemi.color.set(0xcfe3ff).lerp(new THREE.Color(0x7388c4), night);
    this.hemi.groundColor.set(0x77855e).lerp(new THREE.Color(0x2a3350), night);
    this.scene.fog.color.copy(hor);
    this.scene.fog.near = lerp(300, 180, night); this.scene.fog.far = lerp(2700, 1700, night);
    this.cloudMat.color.set(0xffffff).lerp(new THREE.Color(0xffc49a), dusk).lerp(new THREE.Color(0x27304d), night);
    for (const m of this.facadeMats) m.emissiveIntensity = night * 1.25;
    if (this.glowMat) { this.glowMat.opacity = night * 0.9; this.glowMesh.visible = night > 0.02; this.lampHeadMat.color.set(0x555a60).lerp(new THREE.Color(0xffe2ae), night); }
    this.waterMat.color.set(0x3f7f9c).lerp(new THREE.Color(0x13243a), night);
    for (const l of this.labels) l.material.opacity = lerp(1, 0.85, night);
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
    this.sky.position.copy(camera.position);
    for (const c of this.clouds.children) { c.position.x += dt * 6; if (c.position.x > 3600) c.position.x = -3600; }
    // 그림자는 주인공 둘레만 — 그림자 지도 한 칸 단위로 맞춰 떨림을 없앤다
    const snap = 190 / this.sun.shadow.mapSize.x;
    const fx = Math.round(focus.x / snap) * snap, fz = Math.round(focus.z / snap) * snap;
    this.sun.target.position.set(fx, focus.y, fz);
    this.sun.position.set(fx, focus.y, fz).addScaledVector(this.lightDir, 320);
    for (const l of this.labels) {
      const d = camera.position.distanceTo(l.position), k = clamp(d / 70, 0.7, 5.5);
      l.scale.set(l.userData.base * k, (l.userData.base * k * l.material.map.image.height) / l.material.map.image.width, 1);
      l.visible = d < 750;
    }
  }
}
