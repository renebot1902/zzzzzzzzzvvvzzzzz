/* =====================================================================
 * SECTOR OVERRIDE – controls.js
 * Hybrid-Steuerung PC & Smartphone (Agent 3).
 *  PC:    Links-Klick/Rahmen = Auswahl, Rechts-Klick = Kontext-Aktion,
 *         Rechts-/Mittel-Ziehen = Kamera, Mausrad = Zoom, WASD/Pfeile &
 *         Kanten-Scrolling, Mittelklick/Alt-Klick = Team-Ping
 *  Touch: 1 Finger ziehen = Auswahl-Lasso (oder Kamera, umschaltbar),
 *         Tippen = Auswahl/Kontext-Aktion, lange drücken = Ping,
 *         2 Finger = Pinch-Zoom & Verschieben
 *  Editor: 1 Finger/Linksklick = malen, 2 Finger/Rechtsklick-Ziehen = Kamera
 * Die Spiellogik bekommt nur semantische Ereignisse über this.h.*
 * ===================================================================== */
(function (G) {
  'use strict';
  const SO = G.SO = G.SO || {};

  class Controls {
    constructor(canvas, renderer) {
      this.cv = canvas;
      this.r = renderer;
      this.mode = 'off';
      this.h = {};
      this.touchSel = 'lasso';
      this.edgeScroll = true;
      this.pointers = new Map();
      this.keys = new Set();
      this.mouse = { x: -1, y: -1, inside: false };
      this.g = null;          // aktuelle Geste
      this.lastTap = { t: 0, x: 0, y: 0 };
      this.lasso = null; this.box = null;
      this._bind();
    }
    _pos(e) { const b = this.cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
    _bind() {
      const cv = this.cv;
      cv.addEventListener('pointerdown', e => this._down(e));
      cv.addEventListener('pointermove', e => this._move(e));
      cv.addEventListener('pointerup', e => this._up(e));
      cv.addEventListener('pointercancel', e => this._cancel(e));
      cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') this.mouse.inside = false; });
      cv.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') this.mouse.inside = true; });
      cv.addEventListener('contextmenu', e => e.preventDefault());
      cv.addEventListener('wheel', e => {
        if (this.mode === 'off') return;
        e.preventDefault();
        const [x, y] = this._pos(e);
        const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        this.r.zoomAt(x, y, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0016)));
      }, { passive: false });
      G.addEventListener('keydown', e => {
        if (this.mode === 'off') return;
        const tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        this.keys.add(e.code);
        if (this.h.onKey && this.h.onKey(e) === true) e.preventDefault();
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab'].indexOf(e.code) >= 0) e.preventDefault();
      });
      G.addEventListener('keyup', e => this.keys.delete(e.code));
      G.addEventListener('blur', () => { this.keys.clear(); this.pointers.clear(); this.g = null; this.lasso = null; this.box = null; });
    }

    _down(e) {
      if (this.mode === 'off') return;
      if (this.h.onAnyInput) this.h.onAnyInput();
      const [x, y] = this._pos(e);
      try { this.cv.setPointerCapture(e.pointerId); } catch (err) { /* egal */ }
      this.pointers.set(e.pointerId, { x, y, sx: x, sy: y, type: e.pointerType, t: performance.now(), button: e.button });
      if (e.pointerType === 'mouse') { this.mouse.x = x; this.mouse.y = y; this.mouse.inside = true; this._mouseDown(e, x, y); return; }
      // Touch / Stift
      if (this.pointers.size === 2) {
        // Wechsel zu Pinch/Pan
        if (this.g && this.g.kind === 'paint' && this.h.onPaintEnd) this.h.onPaintEnd();
        if (this.g && this.g.longT) clearTimeout(this.g.longT);
        if (this.g && this.g.paintT) clearTimeout(this.g.paintT);
        const ps = [...this.pointers.values()];
        this.g = { kind: 'pinch', d0: Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y), z0: this.r.cam.zoom, mx: (ps[0].x + ps[1].x) / 2, my: (ps[0].y + ps[1].y) / 2 };
        this.lasso = null;
        return;
      }
      if (this.pointers.size > 2) return;
      const g = this.g = { kind: 'touch1', x0: x, y0: y, moved: false, t0: performance.now() };
      if (this.mode === 'game') {
        g.longT = setTimeout(() => {
          if (this.g === g && !g.moved) { g.kind = 'done'; if (navigator.vibrate) navigator.vibrate(30); const [wx, wy] = this.r.screenToWorld(x, y); if (this.h.onPing) this.h.onPing(wx, wy); }
        }, 550);
      } else if (this.mode === 'editor') {
        g.paintT = setTimeout(() => { if (this.g === g && g.kind === 'touch1') this._startPaint(g, x, y); }, 70);
      }
    }
    _startPaint(g, x, y) {
      g.kind = 'paint';
      const [wx, wy] = this.r.screenToWorld(x, y);
      if (this.h.onPaintStart) this.h.onPaintStart(wx, wy);
    }
    _mouseDown(e, x, y) {
      const btn = e.button;
      if (btn === 1 || (btn === 0 && e.altKey && this.mode === 'game')) { this.g = { kind: 'mpan', x0: x, y0: y, cx: this.r.cam.x, cy: this.r.cam.y, moved: false, ping: true }; e.preventDefault(); return; }
      if (btn === 2) { this.g = { kind: 'mpan', x0: x, y0: y, cx: this.r.cam.x, cy: this.r.cam.y, moved: false, context: true, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey }; return; }
      if (btn === 0) {
        if (this.mode === 'editor') { this.g = { kind: 'paint' }; const [wx, wy] = this.r.screenToWorld(x, y); if (this.h.onPaintStart) this.h.onPaintStart(wx, wy); return; }
        this.g = { kind: 'mleft', x0: x, y0: y, moved: false, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
      }
    }
    _move(e) {
      if (this.mode === 'off') return;
      const [x, y] = this._pos(e);
      if (e.pointerType === 'mouse') { this.mouse.x = x; this.mouse.y = y; this.mouse.inside = true; if (this.h.onHover) { const [wx, wy] = this.r.screenToWorld(x, y); this.h.onHover(wx, wy, x, y); } }
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      p.x = x; p.y = y;
      const g = this.g;
      if (!g) return;
      if (g.kind === 'pinch') {
        const ps = [...this.pointers.values()];
        if (ps.length < 2) return;
        const d = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
        const mx = (ps[0].x + ps[1].x) / 2, my = (ps[0].y + ps[1].y) / 2;
        const cam = this.r.cam;
        cam.x -= (mx - g.mx) / cam.zoom; cam.y -= (my - g.my) / cam.zoom;
        g.mx = mx; g.my = my;
        const target = g.z0 * d / Math.max(10, g.d0);
        this.r.zoomAt(mx, my, target / cam.zoom);
        return;
      }
      if (g.kind === 'mpan') {
        const dx = x - g.x0, dy = y - g.y0;
        if (Math.hypot(dx, dy) > 5) g.moved = true;
        if (g.moved) { this.r.cam.x = g.cx - dx / this.r.cam.zoom; this.r.cam.y = g.cy - dy / this.r.cam.zoom; this.r.clampCam(); }
        return;
      }
      if (g.kind === 'paint') { const [wx, wy] = this.r.screenToWorld(x, y); if (this.h.onPaintMove) this.h.onPaintMove(wx, wy); return; }
      if (g.kind === 'mleft') {
        if (Math.hypot(x - g.x0, y - g.y0) > 6) g.moved = true;
        if (g.moved) this.box = { x0: Math.min(g.x0, x), y0: Math.min(g.y0, y), x1: Math.max(g.x0, x), y1: Math.max(g.y0, y) };
        return;
      }
      if (g.kind === 'touch1') {
        const dist = Math.hypot(x - g.x0, y - g.y0);
        if (!g.moved && dist > 10) {
          g.moved = true;
          if (g.longT) clearTimeout(g.longT);
          if (this.mode === 'editor') { if (g.paintT) clearTimeout(g.paintT); this._startPaint(g, g.x0, g.y0); const [wx, wy] = this.r.screenToWorld(x, y); if (this.h.onPaintMove) this.h.onPaintMove(wx, wy); return; }
          if (this.mode === 'game' && this.touchSel === 'lasso') { g.kind = 'lasso'; this.lasso = [[g.x0, g.y0]]; }
          else { g.kind = 'tpan'; g.cx = this.r.cam.x; g.cy = this.r.cam.y; }
        }
        return;
      }
      if (g.kind === 'lasso') {
        const l = this.lasso, last = l[l.length - 1];
        if (Math.hypot(x - last[0], y - last[1]) > 5) l.push([x, y]);
        return;
      }
      if (g.kind === 'tpan') {
        this.r.cam.x = g.cx - (x - g.x0) / this.r.cam.zoom; this.r.cam.y = g.cy - (y - g.y0) / this.r.cam.zoom; this.r.clampCam();
      }
    }
    _up(e) {
      const p = this.pointers.get(e.pointerId);
      this.pointers.delete(e.pointerId);
      if (this.mode === 'off' || !p) return;
      const [x, y] = this._pos(e);
      const g = this.g;
      if (!g) return;
      if (g.kind === 'pinch') { if (this.pointers.size === 0) this.g = null; return; }
      if (g.longT) clearTimeout(g.longT);
      if (g.paintT) clearTimeout(g.paintT);
      const [wx, wy] = this.r.screenToWorld(x, y);
      const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, touch: e.pointerType !== 'mouse' };
      switch (g.kind) {
        case 'mpan':
          if (!g.moved) {
            if (g.ping && this.h.onPing) this.h.onPing(wx, wy);
            else if (g.context && this.h.onContext) this.h.onContext(wx, wy, { shift: g.shift, ctrl: g.ctrl, touch: false });
          }
          break;
        case 'mleft':
          if (g.moved && this.box) { if (this.h.onBox) this.h.onBox(this.box, { shift: g.shift, ctrl: g.ctrl }); }
          else this._tap(x, y, wx, wy, { shift: g.shift, ctrl: g.ctrl, touch: false });
          this.box = null;
          break;
        case 'paint': if (this.h.onPaintEnd) this.h.onPaintEnd(); break;
        case 'touch1':
          if (this.mode === 'editor') { this._startPaint(g, x, y); if (this.h.onPaintEnd) this.h.onPaintEnd(); }
          else this._tap(x, y, wx, wy, mods);
          break;
        case 'lasso':
          if (this.lasso && this.lasso.length > 2 && this.h.onLasso) this.h.onLasso(this.lasso.map(([sx, sy]) => this.r.screenToWorld(sx, sy)), mods);
          this.lasso = null;
          break;
      }
      this.g = null;
    }
    _cancel(e) {
      this.pointers.delete(e.pointerId);
      if (this.g && this.g.kind === 'paint' && this.h.onPaintEnd) this.h.onPaintEnd();
      if (this.g && this.g.longT) clearTimeout(this.g.longT);
      this.g = null; this.lasso = null; this.box = null;
    }
    _tap(sx, sy, wx, wy, mods) {
      const now = performance.now();
      const dbl = now - this.lastTap.t < 320 && Math.hypot(sx - this.lastTap.x, sy - this.lastTap.y) < 24;
      this.lastTap = { t: dbl ? 0 : now, x: sx, y: sy };
      mods.double = dbl;
      if (this.h.onTap) this.h.onTap(wx, wy, mods);
    }

    update(dt) {
      if (this.mode !== 'game' && this.mode !== 'editor' && this.mode !== 'menu') return;
      const cam = this.r.cam;
      let vx = 0, vy = 0;
      const k = this.keys;
      if (this.mode !== 'menu') {
        if (k.has('KeyW') || k.has('ArrowUp')) vy -= 1;
        if (k.has('KeyS') || k.has('ArrowDown')) vy += 1;
        if (k.has('KeyA') || k.has('ArrowLeft')) vx -= 1;
        if (k.has('KeyD') || k.has('ArrowRight')) vx += 1;
        if (this.edgeScroll && this.mouse.inside && !this.g && document.hasFocus && document.hasFocus()) {
          const m = 14, W = this.r.W, H = this.r.H;
          if (this.mouse.x >= 0 && this.mouse.x < m) vx -= 1;
          if (this.mouse.x > W - m && this.mouse.x <= W) vx += 1;
          if (this.mouse.y >= 0 && this.mouse.y < m) vy -= 1;
          if (this.mouse.y > H - m && this.mouse.y <= H) vy += 1;
        }
      }
      if (vx || vy) {
        const sp = 760 / cam.zoom * dt * (k.has('ShiftLeft') || k.has('ShiftRight') ? 2 : 1);
        cam.x += vx * sp; cam.y += vy * sp;
        this.r.clampCam();
      }
    }
  }

  /** Punkt-in-Polygon (Lasso-Auswahl) */
  SO.pointInPoly = function (x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-9) + xi)) inside = !inside;
    }
    return inside;
  };

  SO.Controls = Controls;
})(typeof window !== 'undefined' ? window : globalThis);
