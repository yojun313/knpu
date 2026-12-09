// ============================================================================
// 분석 프로그램 화면 배율 (기본 90% — 크롬에서 90%로 축소해 본 것과 같은 크기)
//
// - 데스크톱(마우스 · 폭 1100px 이상)에서만 줄인다. 휴대전화·태블릿은 100% 그대로.
// - 설정 창의 "화면 배율"에서 바꾸면 ui_scale 쿠키(.knpu.re.kr 공용)에 저장된다.
// - CSS zoom 은 화면만 줄이고 마우스 좌표(clientX 등)·요소 위치(getBoundingClientRect)는
//   줄어든 화면 기준 값을 돌려준다. 그대로 두면 "마우스 위치에 메뉴 띄우기"나 그래프 클릭이
//   배율만큼 어긋나므로, 아래에서 그 값들을 페이지 기준(줄이기 전) 값으로 되돌려 준다.
//   → 페이지 코드와 라이브러리(vis-network · Chart.js 등)는 배율을 모르고 평소처럼 동작한다.
// - 100vh · 100vw 처럼 화면 크기 단위로 잡은 높이는 CSS 에서 calc(100vh / var(--ui-zoom, 1)) 로 보정한다.
// <head> 맨 앞에서 동기로 불러야 첫 화면부터 배율이 맞는다.
// ============================================================================
(function () {
  'use strict';
  if (window.__knpuScale) return;

  var KEY = 'ui_scale';
  var DEFAULT = 90;
  var root = document.documentElement;
  var wide = window.matchMedia('(min-width: 1100px)');
  var touch = window.matchMedia('(pointer: coarse)');
  function desktop() { return wide.matches && !touch.matches; }

  function cookie() {
    try {
      var m = document.cookie.match(/(?:^|; )ui_scale=([^;]*)/);
      var v = m ? parseInt(decodeURIComponent(m[1]), 10) : DEFAULT;
      return v >= 50 && v <= 150 ? v : DEFAULT;
    } catch (e) { return DEFAULT; }
  }

  var Z = 1;
  function apply() {
    Z = desktop() ? cookie() / 100 : 1;
    root.style.zoom = Z === 1 ? '' : String(Z);
    root.style.setProperty('--ui-zoom', String(Z));
  }
  apply();
  // 인쇄는 원래 크기로
  try {
    var ps = document.createElement('style');
    ps.textContent = '@media print{html{zoom:1!important}}';
    (document.head || root).appendChild(ps);
  } catch (e) { /* noop */ }
  [wide, touch].forEach(function (q) { if (q.addEventListener) q.addEventListener('change', apply); });

  function z() { return Z; }

  // ── 좌표 보정 ──────────────────────────────────────────────────────────────
  function wrapGetter(proto, name, fn) {
    var d = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (!d || !d.get) return;
    var get = d.get;
    Object.defineProperty(proto, name, {
      configurable: true, enumerable: d.enumerable,
      get: function () { return fn(get.call(this)); },
    });
  }
  var div = function (v) { return Z === 1 ? v : v / Z; };

  ['clientX', 'clientY', 'pageX', 'pageY', 'x', 'y', 'offsetX', 'offsetY', 'movementX', 'movementY', 'layerX', 'layerY']
    .forEach(function (n) { wrapGetter(window.MouseEvent && MouseEvent.prototype, n, div); });
  ['clientX', 'clientY', 'pageX', 'pageY', 'radiusX', 'radiusY']
    .forEach(function (n) { wrapGetter(window.Touch && Touch.prototype, n, div); });

  function scaleRect(r) {
    if (Z === 1 || !r) return r;
    return new DOMRect(r.x / Z, r.y / Z, r.width / Z, r.height / Z);
  }
  function scaleList(list) {
    if (Z === 1) return list;
    var out = [];
    for (var i = 0; i < list.length; i++) out.push(scaleRect(list[i]));
    out.item = function (i) { return out[i] || null; };
    return out;
  }
  [window.Element && Element.prototype, window.Range && Range.prototype].forEach(function (proto) {
    if (!proto) return;
    var gbcr = proto.getBoundingClientRect, gcr = proto.getClientRects;
    if (gbcr) proto.getBoundingClientRect = function () { return scaleRect(gbcr.call(this)); };
    if (gcr) proto.getClientRects = function () { return scaleList(gcr.call(this)); };
  });

  // 화면 좌표를 받는 함수는 반대로 곱해 넘긴다
  ['elementFromPoint', 'elementsFromPoint', 'caretRangeFromPoint', 'caretPositionFromPoint'].forEach(function (n) {
    var f = Document.prototype[n];
    if (!f) return;
    Document.prototype[n] = function (x, y) {
      var a = Array.prototype.slice.call(arguments);
      a[0] = x * Z; a[1] = y * Z;
      return f.apply(this, a);
    };
  });

  // SVG 의 화면 변환 행렬(d3 등에서 마우스 위치 계산에 씀)
  if (window.SVGGraphicsElement && SVGGraphicsElement.prototype.getScreenCTM) {
    var ctm = SVGGraphicsElement.prototype.getScreenCTM;
    SVGGraphicsElement.prototype.getScreenCTM = function () {
      var m = ctm.call(this);
      if (!m || Z === 1) return m;
      return new DOMMatrix([m.a / Z, m.b / Z, m.c / Z, m.d / Z, m.e / Z, m.f / Z]);
    };
  }

  // 창 크기(줄이기 전 페이지 기준으로 보이게)
  ['innerWidth', 'innerHeight'].forEach(function (n) {
    var d = Object.getOwnPropertyDescriptor(window, n) || Object.getOwnPropertyDescriptor(Window.prototype, n);
    if (!d || !d.get) return;
    var get = d.get;
    try {
      Object.defineProperty(window, n, { configurable: true, get: function () { return div(get.call(window)); } });
    } catch (e) { /* 바꿀 수 없는 브라우저면 그대로 둔다 */ }
  });

  // 문서 전체 스크롤 값은 줄어든 화면 기준으로 나온다(안쪽 스크롤 상자는 원래 기준이라 그대로 둔다)
  ['scrollX', 'scrollY', 'pageXOffset', 'pageYOffset'].forEach(function (n) {
    var d = Object.getOwnPropertyDescriptor(window, n) || Object.getOwnPropertyDescriptor(Window.prototype, n);
    if (!d || !d.get) return;
    var get = d.get;
    try {
      Object.defineProperty(window, n, { configurable: true, get: function () { return div(get.call(window)); } });
    } catch (e) { /* 그대로 둔다 */ }
  });
  ['scrollTo', 'scroll', 'scrollBy'].forEach(function (n) {
    var f = window[n];
    if (typeof f !== 'function') return;
    window[n] = function (a, b) {
      if (Z === 1) return f.apply(window, arguments);
      if (a && typeof a === 'object') {
        var o = {};
        for (var k in a) o[k] = a[k];
        if (typeof o.left === 'number') o.left *= Z;
        if (typeof o.top === 'number') o.top *= Z;
        return f.call(window, o);
      }
      return f.call(window, (+a || 0) * Z, (+b || 0) * Z);
    };
  });
  function isDoc(el) { return el === document.documentElement || el === document.scrollingElement; }
  ['scrollTop', 'scrollLeft'].forEach(function (n) {
    var d = Object.getOwnPropertyDescriptor(Element.prototype, n);
    if (!d || !d.get || !d.set) return;
    Object.defineProperty(Element.prototype, n, {
      configurable: true, enumerable: d.enumerable,
      get: function () { var v = d.get.call(this); return isDoc(this) ? div(v) : v; },
      set: function (v) { d.set.call(this, isDoc(this) ? v * Z : v); },
    });
  });
  ['scrollHeight', 'scrollWidth', 'clientHeight', 'clientWidth'].forEach(function (n) {
    var d = Object.getOwnPropertyDescriptor(Element.prototype, n);
    if (!d || !d.get) return;
    Object.defineProperty(Element.prototype, n, {
      configurable: true, enumerable: d.enumerable,
      get: function () { var v = d.get.call(this); return isDoc(this) ? div(v) : v; },
    });
  });

  window.__knpuScale = {
    zoom: z,
    percent: cookie,
    DEFAULT: DEFAULT,
    set: function (pct) {
      var dom = /(^|\.)knpu\.re\.kr$/.test(location.hostname) ? '; domain=.knpu.re.kr' : '';
      document.cookie = KEY + '=' + pct + '; path=/; max-age=31536000; samesite=lax' + dom +
        (location.protocol === 'https:' ? '; secure' : '');
      apply();
      window.dispatchEvent(new Event('resize'));
    },
  };
})();
