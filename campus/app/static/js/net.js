// 다른 접속자와 위치 · 채팅을 주고받는 웹소켓(끊기면 스스로 다시 붙는다)

export class Net {
  constructor(handlers) {
    this.h = handlers;
    this.ws = null; this.id = null; this.retry = 0; this.closed = false;
    this.last = ''; this.lastAt = 0;
    this.connect();
    setInterval(() => this.flush(), 100);
  }

  connect() {
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    let ws;
    try { ws = new WebSocket(url); } catch (e) { this.schedule(); return; }
    this.ws = ws;
    ws.onopen = () => { this.retry = 0; this.last = ''; this.h.status(true); };
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'hello') this.id = m.id;
      if (m.t === 'full') this.closed = true;
      const fn = this.h[m.t];
      if (fn) fn(m);
    };
    ws.onclose = (ev) => {
      this.h.status(false, ev.code);
      // 1008: 로그인이 풀렸다 → 다시 붙어도 소용없으니 새로 고침을 안내한다
      if (ev.code === 1008) { this.closed = true; this.h.expired(); }
      if (!this.closed) this.schedule();
    };
    ws.onerror = () => {};
  }

  schedule() {
    this.retry = Math.min(this.retry + 1, 6);
    setTimeout(() => this.connect(), 600 * 2 ** this.retry * (0.7 + Math.random() * 0.6));
  }

  get open() { return this.ws && this.ws.readyState === 1; }
  send(obj) { if (this.open) this.ws.send(JSON.stringify(obj)); }

  // 내 위치: 바뀌었을 때만, 가만히 있어도 3초에 한 번은 보낸다
  setState(x, y, z, r, a) { this.state = [x, y, z, r, a]; }
  flush() {
    if (!this.open || !this.state) return;
    const [x, y, z, r, a] = this.state;
    const key = `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)},${r.toFixed(2)},${a}`;
    const now = performance.now();
    if (key === this.last && now - this.lastAt < 3000) return;
    this.last = key; this.lastAt = now;
    this.send({ t: 's', x: +x.toFixed(2), y: +y.toFixed(2), z: +z.toFixed(2), r: +r.toFixed(2), a });
  }
}
