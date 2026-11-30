/* =====================================================================
 * SECTOR OVERRIDE – netcode.js
 * Client-Netcode (Agent 6): WebSocket-Verbindung mit automatischem
 * Reconnect (Mobile-App-Wechsel), Token-basierter Wiederaufnahme und
 * Snapshot-Interpolation (Server 20 Ticks/s, 10 Snapshots/s → 60 FPS).
 * ===================================================================== */
(function (G) {
  'use strict';
  const SO = G.SO = G.SO || {};
  const C = SO.C;

  const Net = SO.Net = {
    ws: null, state: 'idle', want: false, token: null, id: null, name: '',
    handlers: {}, queue: [], retry: 0, timer: null, lastMsg: 0,

    init() {
      try { this.token = localStorage.getItem('so_token') || null; } catch (e) { this.token = null; }
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.want && (!this.ws || this.ws.readyState > 1)) { this.retry = 0; clearTimeout(this.timer); this._open(); }
      });
      G.addEventListener('online', () => { if (this.want && (!this.ws || this.ws.readyState > 1)) { this.retry = 0; this._open(); } });
    },
    available() { return location.protocol === 'http:' || location.protocol === 'https:'; },
    url() { return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'; },
    on(t, fn) { (this.handlers[t] = this.handlers[t] || []).push(fn); },
    emit(t, m) { (this.handlers[t] || []).forEach(f => { try { f(m); } catch (e) { console.error(e); } }); },
    connect(name) {
      this.want = true;
      if (name) this.name = name;
      if (this.ws && this.ws.readyState <= 1) return;
      this._open();
    },
    _open() {
      if (!this.available()) { this.emit('state', { state: 'unavailable' }); return; }
      this.state = 'connecting';
      this.emit('state', { state: this.state });
      let ws;
      try { ws = new WebSocket(this.url()); } catch (e) { this._retry(); return; }
      this.ws = ws;
      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.state = 'open'; this.retry = 0;
        this._raw({ t: 'hello', token: this.token, name: this.name, v: C.VERSION });
        const q = this.queue.splice(0);
        q.forEach(m => this._raw(m));
        this.emit('state', { state: 'open' });
      };
      ws.onmessage = ev => {
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        this.lastMsg = Date.now();
        if (m.t === 'welcome') {
          this.token = m.token; this.id = m.id;
          try { localStorage.setItem('so_token', m.token); } catch (e) { /* egal */ }
        }
        this.emit(m.t, m);
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null; this.state = 'closed';
        this.emit('state', { state: 'closed' });
        if (this.want) this._retry();
      };
      ws.onerror = () => { /* onclose folgt */ };
    },
    _retry() {
      clearTimeout(this.timer);
      const d = Math.min(4000, 400 * Math.pow(1.5, this.retry++));
      this.timer = setTimeout(() => { if (this.want) this._open(); }, d);
    },
    _raw(m) { try { this.ws.send(JSON.stringify(m)); } catch (e) { /* Verbindung weg */ } },
    send(m) {
      if (this.ws && this.ws.readyState === 1) this._raw(m);
      else if (this.want && m.t !== 'cmd' && m.t !== 'ping') this.queue.push(m);
    },
    disconnect() {
      this.want = false; clearTimeout(this.timer);
      const ws = this.ws; this.ws = null;
      if (ws) try { ws.close(); } catch (e) { /* egal */ }
      this.state = 'idle'; this.queue.length = 0;
    },
    rememberRoom(code) { try { if (code) localStorage.setItem('so_room', JSON.stringify({ code, t: Date.now() })); else localStorage.removeItem('so_room'); } catch (e) { /* egal */ } },
    recentRoom() {
      try {
        const r = JSON.parse(localStorage.getItem('so_room') || 'null');
        if (r && Date.now() - r.t < 10 * 60 * 1000) return r.code;
      } catch (e) { /* egal */ }
      return null;
    }
  };

  /* ----------------- Snapshot-Puffer & Interpolation ----------------- */
  const KEEP_WHEN_SKIPPING = { c: 1, g: 1, q: 1, w: 1, k: 1, d: 1 };
  class NetGame {
    constructor(engine) {
      this.e = engine;
      this.buf = [];
      this.prevK = 0; this.curK = -1;
      this.renderK = null;
      this.delay = C.INTERP_DELAY / 1000 * C.TICK_RATE; // in Ticks
    }
    push(s) {
      if (!s || typeof s.k !== 'number') return;
      if (this.buf.length && s.k <= this.buf[this.buf.length - 1].k) return;
      this.buf.push(s);
      if (this.buf.length > 200) this.buf.splice(0, this.buf.length - 200);
    }
    update(dt) {
      const out = [];
      if (this.renderK === null) {
        if (!this.buf.length) return { alpha: 1, events: out };
        const s = this.buf.shift();
        this.e.applySnapshot(s);
        this.prevK = this.curK = s.k;
        this.renderK = s.k;
        for (const ev of s.ev) out.push(ev);
        return { alpha: 1, events: out };
      }
      const latest = this.buf.length ? this.buf[this.buf.length - 1].k : this.curK;
      this.renderK += dt * C.TICK_RATE;
      const target = latest - this.delay;
      const diff = target - this.renderK;
      let skipping = false;
      if (diff > 30) { this.renderK = target; skipping = true; }
      else if (diff < -12) this.renderK = Math.max(this.curK, target);
      else this.renderK += diff * 0.06;
      while (this.buf.length && this.renderK >= this.curK) {
        const s = this.buf.shift();
        if (s.k <= this.curK) continue;
        const ff = skipping && this.buf.length > 1;
        this.e.applySnapshot(s);
        this.prevK = this.curK; this.curK = s.k;
        for (const ev of s.ev) if (!ff || KEEP_WHEN_SKIPPING[ev[0]]) out.push(ev);
        if (ff) { for (const u of this.e.units) { u.px = u.x; u.py = u.y; } }
      }
      const span = Math.max(1, this.curK - this.prevK);
      const alpha = U_clamp((this.renderK - this.prevK) / span, 0, 1);
      return { alpha, events: out };
    }
  }
  function U_clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  SO.NetGame = NetGame;
})(typeof window !== 'undefined' ? window : globalThis);
