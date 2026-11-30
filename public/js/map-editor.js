/* =====================================================================
 * SECTOR OVERRIDE – map-editor.js
 * Karteneditor für PC & Smartphone (Agent 5):
 * Terrain-Pinsel, Sektoren (manuell + Auto-Voronoi), Flaggen, Gebäude,
 * Brücken, Barrieren, Türme, Start-Einheiten, Spiegel-Helper, Undo/Redo,
 * Plausibilitäts-Check, localStorage, Map-Code/JSON Export & Import,
 * 1-Klick-Testfunktion.
 * ===================================================================== */
(function (G) {
  'use strict';
  const SO = G.SO = G.SO || {};
  const T = SO.T;
  const $ = s => document.querySelector(s);
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TCH = { g: T.GRASS, w: T.WATER, r: T.ROCK, s: T.ROAD, m: T.SWAMP };
  const secColor = s => s ? 'hsl(' + (s * 47 % 360) + ',70%,55%)' : '#333';

  const CATS = [
    { id: 'terrain', name: 'Terrain' },
    { id: 'sector', name: 'Sektoren' },
    { id: 'objects', name: 'Gebäude & Objekte' },
    { id: 'units', name: 'Einheiten' }
  ];

  class Editor {
    constructor(app) {
      this.app = app;
      this.r = app.r;
      this.cat = 'terrain'; this.tool = 'w'; this.brush = 2; this.team = 0; this.mirror = 'none';
      this.undoStack = []; this.redoStack = [];
      this.map = null; this.id = null; this.dirty = false;
      this.hover = null; this.painting = false;
      this._bindUI();
    }

    /* ----------------------------- Öffnen ----------------------------- */
    newMap(size, biome) {
      const s = SO.C.MAP_SIZES[size || 'M'];
      const w = s.w, h = s.h;
      const p = {
        v: 1, name: 'Neue Karte', biome: biome || 'delta', author: this.app.settings.name || '', w, h,
        terrain: new Uint8Array(w * h), sector: new Uint8Array(w * h), flags: [], objects: [], units: []
      };
      const my = Math.floor(h / 2) - 1;
      p.objects.push({ k: 'hq', team: 0, x: 3, y: my }, { k: 'hq', team: 1, x: w - 6, y: my });
      p.flags.push({ x: Math.round(w * 0.25), y: Math.round(h * 0.3) }, { x: Math.round(w * 0.25), y: Math.round(h * 0.7) },
        { x: Math.round(w * 0.75), y: Math.round(h * 0.3) }, { x: Math.round(w * 0.75), y: Math.round(h * 0.7) }, { x: Math.round(w / 2), y: Math.round(h / 2) });
      p.units.push({ u: 'striker', team: 0, x: 8, y: my }, { u: 'striker', team: 0, x: 8, y: my + 2 }, { u: 'buggy', team: 0, x: 9, y: my + 1 },
        { u: 'striker', team: 1, x: w - 9, y: my }, { u: 'striker', team: 1, x: w - 9, y: my + 2 }, { u: 'buggy', team: 1, x: w - 10, y: my + 1 });
      SO.autoSectors(p);
      return p;
    }
    open(mapData, id) {
      this.map = mapData ? SO.cloneParsed(SO.parseMap(mapData)) : this.newMap('M');
      this.id = id || null;
      this.undoStack = []; this.redoStack = []; this.dirty = false;
      this._world(true);
      const r = this.r;
      r.cam.zoom = Math.max(r.minZoom() * 1.05, 10);
      r.centerOn(this.map.w / 2, this.map.h / 2);
      this.app.show('editor');
      this._buildBar();
      this._refreshTop();
    }
    resume() {
      if (!this.map) return this.open(null);
      this._world(true);
      this.app.show('editor');
      this._buildBar();
      this._refreshTop();
    }

    /* ------------------------- Welt für den Renderer ------------------------- */
    _world(full) {
      const p = this.map, w = p.w, h = p.h;
      const occ = new Uint8Array(w * h);
      const buildings = [], barriers = [];
      for (const o of p.objects) {
        const d = SO.BUILDINGS[o.k];
        for (const [x, y] of SO.footprint(o)) if (x >= 0 && y >= 0 && x < w && y < h) occ[y * w + x] = 1;
        if (o.k === 'barrier') barriers.push({ id: barriers.length, x: o.x, y: o.y, alive: true, hp: 1, maxHp: 1 });
        else buildings.push({ id: buildings.length, kind: o.k, def: d, x: o.x, y: o.y, w: d.w, h: d.h, cx: o.x + d.w / 2, cy: o.y + d.h / 2, team: o.k === 'hq' ? o.team : o.k === 'turret' ? o.team : -1, alive: true, hp: 1, maxHp: 1, prod: null, aim: Math.PI / 2, fireT: 0, stun: 0, repair: 0 });
      }
      const sectors = [], sectorList = [];
      const cnt = {}, sx = {}, sy = {};
      for (let i = 0; i < w * h; i++) { const s = p.sector[i]; if (!s) continue; cnt[s] = (cnt[s] || 0) + 1; sx[s] = (sx[s] || 0) + i % w; sy[s] = (sy[s] || 0) + ((i / w) | 0); }
      for (const k of Object.keys(cnt)) { const s = +k; const sec = { id: s, team: -1, flag: null, isHQ: false, cx: sx[s] / cnt[s] + 0.5, cy: sy[s] / cnt[s] + 0.5 }; sectors[s] = sec; sectorList.push(sec); }
      for (const o of p.objects) if (o.k === 'hq') { const s = sectors[p.sector[(o.y + 1) * w + o.x + 1]]; if (s) { s.isHQ = true; s.team = o.team; } }
      const looseFlags = [];
      for (const f of p.flags) {
        const s = sectors[p.sector[f.y * w + f.x]];
        if (s && !s.flag && !s.isHQ) s.flag = { x: f.x + 0.5, y: f.y + 0.5 };
        else looseFlags.push(f);
      }
      const units = p.units.map((u, i) => {
        const d = SO.UNITS[u.u], a = u.team === 1 ? Math.PI : 0;
        return { id: i + 1, type: u.u, def: d, team: u.team, owner: u.team, x: u.x + 0.5, y: u.y + 0.5, px: u.x + 0.5, py: u.y + 0.5, z: 0, pz: 0, angle: a, pangle: a, aim: a, paim: a, hp: d.hp, maxHp: d.hp, crew: u.team >= 0, cargoN: 0, moving: false, fireT: 0, stun: 0, det: 0 };
      });
      const W = this.world || {};
      Object.assign(W, {
        w, h, biome: p.biome, terrain: p.terrain, sectorOf: p.sector, blocked: occ, sectors, sectorList, buildings, barriers, bridges: [], units,
        unitById: new Map(units.map(u => [u.id, u])), hqFlags: [], looseFlags,
        terrainVersion: W.terrainVersion || 1, sectorVersion: (W.sectorVersion || 1)
      });
      this.world = W;
      if (full || this.r.world !== W || this._biome !== p.biome) { this._biome = p.biome; this.r.setWorld(W); }
    }
    _terrainChanged(x0, y0, x1, y1) {
      this.world.terrainVersion++;
      this.r.markDirty(x0, y0, x1, y1);
    }
    _sectorChanged() { this.world.sectorVersion++; }

    /* ------------------------------ Undo ------------------------------ */
    _snap() {
      this.undoStack.push(SO.cloneParsed(this.map));
      if (this.undoStack.length > 60) this.undoStack.shift();
      this.redoStack.length = 0;
      this.dirty = true;
    }
    undo() {
      if (!this.undoStack.length) return;
      this.redoStack.push(SO.cloneParsed(this.map));
      this.map = this.undoStack.pop();
      this.world.terrainVersion++; this.world.sectorVersion++;
      this._world(true); this._refreshTop();
    }
    redo() {
      if (!this.redoStack.length) return;
      this.undoStack.push(SO.cloneParsed(this.map));
      this.map = this.redoStack.pop();
      this.world.terrainVersion++; this.world.sectorVersion++;
      this._world(true); this._refreshTop();
    }

    /* ------------------------------ Malen ------------------------------ */
    paintStart(wx, wy) {
      if (!this.map) return;
      this._snap();
      this.painting = true;
      this._changed = false;
      const tx = Math.floor(wx), ty = Math.floor(wy);
      this.last = [tx, ty];
      this._applyAt(tx, ty, true);
      this._after();
    }
    paintMove(wx, wy) {
      this.hover = [wx, wy];
      if (!this.painting) return;
      const tx = Math.floor(wx), ty = Math.floor(wy);
      if (!this._drags()) return;
      const [lx, ly] = this.last;
      const n = Math.max(Math.abs(tx - lx), Math.abs(ty - ly));
      for (let i = 1; i <= n; i++) this._applyAt(Math.round(lx + (tx - lx) * i / n), Math.round(ly + (ty - ly) * i / n), false);
      this.last = [tx, ty];
      this._after();
    }
    paintEnd() {
      if (!this.painting) return;
      this.painting = false;
      if (!this._changed) { this.undoStack.pop(); }
      this._after(true);
    }
    _drags() {
      return this.cat === 'terrain' || this.cat === 'sector' && this.tool !== 'flag' || this.tool === 'bridge' || this.tool === 'bridgeX' || this.tool === 'erase' || this.tool === 'barrier' || this.cat === 'units';
    }
    _mirrorPts(x, y, bw, bh) {
      const p = this.map; bw = bw || 1; bh = bh || 1;
      if (this.mirror === 'point') return [[p.w - x - bw, p.h - y - bh]];
      if (this.mirror === 'h') return [[p.w - x - bw, y]];
      if (this.mirror === 'v') return [[x, p.h - y - bh]];
      return [];
    }
    _applyAt(tx, ty, first) {
      const p = this.map;
      if (tx < 0 || ty < 0 || tx >= p.w || ty >= p.h) return;
      const pts = [[tx, ty]].concat(this._mirrorPts(tx, ty));
      const t = this.tool;
      if (this.cat === 'terrain') { for (const [x, y] of pts) this._brushTerrain(x, y, TCH[t]); return; }
      if (this.cat === 'sector') {
        if (t === 'flag') { if (first) { this._placeFlag(tx, ty); for (const [x, y] of this._mirrorPts(tx, ty)) this._placeFlag(x, y, true); } return; }
        this._brushSector(tx, ty, +t);
        return;
      }
      if (t === 'bridge' || t === 'bridgeX') { for (const [x, y] of pts) this._brushBridge(x, y, t === 'bridgeX'); return; }
      if (t === 'erase') { for (const [x, y] of pts) this._erase(x, y); return; }
      if (this.cat === 'units') {
        this._placeUnit(t, this.team, tx, ty, first);
        for (const [x, y] of this._mirrorPts(tx, ty)) this._placeUnit(t, this.team < 0 ? -1 : 1 - this.team, x, y, false, true);
        return;
      }
      // Objekte
      if (!first && t !== 'barrier') return;
      const d = SO.BUILDINGS[t.replace(/[01n]$/, '')];
      const k = t.startsWith('hq') ? 'hq' : t.startsWith('turret') ? 'turret' : t;
      const team = t === 'hq0' ? 0 : t === 'hq1' ? 1 : t === 'turretn' ? -1 : t === 'turret0' ? 0 : t === 'turret1' ? 1 : -1;
      const bw = SO.BUILDINGS[k].w, bh = SO.BUILDINGS[k].h;
      const ox = Math.max(0, Math.min(p.w - bw, tx - Math.floor(bw / 2))), oy = Math.max(0, Math.min(p.h - bh, ty - Math.floor(bh / 2)));
      if (this._placeObj(k, ox, oy, team, !first && t === 'barrier')) {
        for (const [x, y] of this._mirrorPts(ox, oy, bw, bh)) this._placeObj(k, x, y, team < 0 ? -1 : 1 - team, true);
      }
      void d;
    }
    _brushTerrain(cx, cy, val) {
      const p = this.map, r = this.brush - 1;
      const occ = this.world.blocked;
      let ch = false;
      for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
        if (x < 0 || y < 0 || x >= p.w || y >= p.h) continue;
        if (r >= 2 && Math.hypot(x - cx, y - cy) > r + 0.5) continue;
        const i = y * p.w + x;
        if (occ[i] && !SO.isLand(val)) continue;
        if (p.terrain[i] !== val) { p.terrain[i] = val; ch = true; }
      }
      if (ch) {
        this._changed = true;
        p.units = p.units.filter(u => SO.NAV[SO.UNITS[u.u].nav][p.terrain[u.y * p.w + u.x]] > 0);
        this._dirtyRect(cx - r, cy - r, cx + r, cy + r);
      }
    }
    _brushBridge(cx, cy, broken) {
      const p = this.map, r = Math.max(0, this.brush - 2);
      let ch = false;
      for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
        if (x < 0 || y < 0 || x >= p.w || y >= p.h) continue;
        const i = y * p.w + x, t = p.terrain[i];
        if (t !== T.WATER && t !== T.BRIDGE && t !== T.BROKEN) continue;
        const v = broken ? T.BROKEN : T.BRIDGE;
        if (t !== v) { p.terrain[i] = v; ch = true; }
      }
      if (ch) { this._changed = true; this._dirtyRect(cx - r, cy - r, cx + r, cy + r); }
      else if (!this._warnedBridge) { this._warnedBridge = true; this.app.toast('Brücken werden über Wasser gemalt.', 'warn'); setTimeout(() => { this._warnedBridge = false; }, 3000); }
    }
    _dirtyRect(x0, y0, x1, y1) {
      if (!this._dr) this._dr = [x0, y0, x1, y1];
      else { this._dr[0] = Math.min(this._dr[0], x0); this._dr[1] = Math.min(this._dr[1], y0); this._dr[2] = Math.max(this._dr[2], x1); this._dr[3] = Math.max(this._dr[3], y1); }
      for (const [mx, my] of this._mirrorPts(x0, y0, x1 - x0 + 1, y1 - y0 + 1)) {
        this._dr[0] = Math.min(this._dr[0], mx); this._dr[1] = Math.min(this._dr[1], my);
        this._dr[2] = Math.max(this._dr[2], mx + (x1 - x0)); this._dr[3] = Math.max(this._dr[3], my + (y1 - y0));
      }
    }
    _brushSector(cx, cy, s) {
      const p = this.map, r = this.brush - 1;
      let ch = false;
      for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
        if (x < 0 || y < 0 || x >= p.w || y >= p.h) continue;
        const i = y * p.w + x;
        if (p.sector[i] !== s) { p.sector[i] = s; ch = true; }
      }
      if (ch) { this._changed = true; this._secCh = true; }
    }
    _placeFlag(x, y, quiet) {
      const p = this.map;
      if (!SO.isLand(p.terrain[y * p.w + x])) { if (!quiet) this.app.toast('Flaggen gehören auf festen Boden.', 'warn'); return; }
      const s = p.sector[y * p.w + x];
      p.flags = p.flags.filter(f => !(f.x === x && f.y === y) && !(s && p.sector[f.y * p.w + f.x] === s));
      p.flags.push({ x, y });
      this._changed = true;
      if (!s && !quiet) this.app.toast('Flagge gesetzt – dieses Feld hat noch keinen Sektor. Tipp: „Auto-Sektoren“.', 'warn', 3500);
    }
    _placeObj(k, x, y, team, quiet) {
      const p = this.map, d = SO.BUILDINGS[k];
      if (x < 0 || y < 0 || x + d.w > p.w || y + d.h > p.h) return false;
      const fp = SO.footprint({ k, x, y });
      for (const [fx, fy] of fp) {
        if (!SO.isLand(p.terrain[fy * p.w + fx])) { if (!quiet) this.app.toast(d.name + ' braucht festen Boden.', 'warn'); return false; }
        for (const o of p.objects) if (SO.footprint(o).some(([ox, oy]) => ox === fx && oy === fy)) { if (!quiet) this.app.toast('Platz belegt – erst entfernen.', 'warn'); return false; }
      }
      if (k === 'hq' && p.objects.filter(o => o.k === 'hq' && o.team === team).length >= 2) { if (!quiet) this.app.toast('Maximal 2 Kommandozentralen pro Team.', 'warn'); return false; }
      const o = { k, x, y }; if (k === 'hq' || k === 'turret') o.team = team;
      p.objects.push(o);
      p.units = p.units.filter(u => !fp.some(([fx, fy]) => fx === u.x && fy === u.y));
      p.flags = p.flags.filter(f => !fp.some(([fx, fy]) => fx === f.x && fy === f.y));
      this._changed = true;
      return true;
    }
    _placeUnit(type, team, x, y, first, quiet) {
      const p = this.map, d = SO.UNITS[type];
      if (x < 0 || y < 0 || x >= p.w || y >= p.h) return;
      if (team < 0 && d.cls === 'inf') { if (first && !quiet) this.app.toast('Nur Fahrzeuge können leer/neutral sein.', 'warn'); return; }
      if (!SO.NAV[d.nav][p.terrain[y * p.w + x]] || this.world.blocked[y * p.w + x]) { if (first && !quiet) this.app.toast(d.name + ' kann hier nicht stehen.', 'warn'); return; }
      if (p.units.some(u => u.x === x && u.y === y)) return;
      if (p.units.length >= 160) { if (!quiet) this.app.toast('Maximal 160 Start-Einheiten.', 'warn'); return; }
      p.units.push({ u: type, team, x, y });
      this._changed = true;
    }
    _erase(x, y) {
      const p = this.map;
      const nu = p.units.length, no = p.objects.length, nf = p.flags.length;
      p.units = p.units.filter(u => !(u.x === x && u.y === y));
      if (p.units.length === nu) p.objects = p.objects.filter(o => !SO.footprint(o).some(([ox, oy]) => ox === x && oy === y));
      p.flags = p.flags.filter(f => !(f.x === x && f.y === y));
      if (p.units.length !== nu || p.objects.length !== no || p.flags.length !== nf) this._changed = true;
    }
    _after(end) {
      if (this._dr) { const d = this._dr; this._dr = null; this._world(false); this._terrainChanged(d[0], d[1], d[2], d[3]); }
      else this._world(false);
      if (this._secCh) { this._secCh = false; this._sectorChanged(); }
      if (end) this._refreshTop();
    }
    autoSectors() {
      const p = this.map;
      if (!p.flags.length && !p.objects.some(o => o.k === 'hq')) { this.app.toast('Setze zuerst Flaggen und Kommandozentralen.', 'warn'); return; }
      this._snap();
      const n = SO.autoSectors(p);
      const total = p.flags.length + p.objects.filter(o => o.k === 'hq').length;
      this._sectorChanged(); this._world(false); this._refreshTop();
      this.app.toast(n + ' Sektoren berechnet' + (total > n ? ' – ' + (total - n) + ' Flaggen zu viel (max. 12 Sektoren inkl. Kommandozentralen)' : ''), total > n ? 'warn' : '', 3500);
    }
    mirrorAll(mode) {
      const p = this.map, w = p.w, h = p.h, N = w * h;
      if (!mode || mode === 'none') return;
      this._snap();
      const inSecond = (x, y) => mode === 'point' ? (y * w + x) > (N - 1) / 2 : mode === 'h' ? x >= Math.ceil(w / 2) : y >= Math.ceil(h / 2);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inSecond(x, y)) {
        const mx = mode === 'v' ? x : w - 1 - x, my = mode === 'h' ? y : h - 1 - y;
        p.terrain[y * w + x] = p.terrain[my * w + mx];
      }
      const mp = (x, y, bw, bh) => mode === 'point' ? [w - x - bw, h - y - bh] : mode === 'h' ? [w - x - bw, y] : [x, h - y - bh];
      const center = o => { const d = SO.BUILDINGS[o.k]; return [o.x + (d.w - 1) / 2, o.y + (d.h - 1) / 2]; };
      const firstHalf = (cx, cy) => !inSecond(Math.floor(cx), Math.floor(cy)) || (mode === 'point' && Math.abs(cx - (w - 1) / 2) < 0.6 && Math.abs(cy - (h - 1) / 2) < 0.6);
      const objs = p.objects.filter(o => firstHalf(...center(o)));
      p.objects = objs.slice();
      for (const o of objs) {
        const d = SO.BUILDINGS[o.k];
        const [x, y] = mp(o.x, o.y, d.w, d.h);
        const n = { k: o.k, x, y };
        if (o.team !== undefined) n.team = o.team < 0 ? -1 : 1 - o.team;
        if (!(x === o.x && y === o.y)) p.objects.push(n);
      }
      const units = p.units.filter(u => !inSecond(u.x, u.y));
      p.units = units.slice();
      for (const u of units) { const [x, y] = mp(u.x, u.y, 1, 1); p.units.push({ u: u.u, team: u.team < 0 ? -1 : 1 - u.team, x, y }); }
      const flags = p.flags.filter(f => !inSecond(f.x, f.y));
      p.flags = flags.slice();
      for (const f of flags) { const [x, y] = mp(f.x, f.y, 1, 1); if (!(x === f.x && y === f.y)) p.flags.push({ x, y }); }
      SO.autoSectors(p);
      this.world.terrainVersion++; this.world.sectorVersion++;
      this._world(true); this._refreshTop();
      this.app.toast('Karte gespiegelt & Sektoren neu berechnet');
    }
    resize(sizeKey) {
      const s = SO.C.MAP_SIZES[sizeKey];
      const p = this.map;
      if (!s || (s.w === p.w && s.h === p.h)) return;
      this._snap();
      const nt = new Uint8Array(s.w * s.h), ns = new Uint8Array(s.w * s.h);
      for (let y = 0; y < Math.min(p.h, s.h); y++) for (let x = 0; x < Math.min(p.w, s.w); x++) { nt[y * s.w + x] = p.terrain[y * p.w + x]; ns[y * s.w + x] = p.sector[y * p.w + x]; }
      p.terrain = nt; p.sector = ns; p.w = s.w; p.h = s.h;
      p.objects = p.objects.filter(o => { const d = SO.BUILDINGS[o.k]; return o.x + d.w <= s.w && o.y + d.h <= s.h; });
      p.units = p.units.filter(u => u.x < s.w && u.y < s.h);
      p.flags = p.flags.filter(f => f.x < s.w && f.y < s.h);
      this.world.terrainVersion++; this.world.sectorVersion++;
      this._world(true);
      this.r.cam.zoom = Math.max(this.r.minZoom() * 1.05, 10); this.r.centerOn(p.w / 2, p.h / 2);
      this._refreshTop();
    }

    /* ------------------------------ Overlay ------------------------------ */
    draw() {
      this.r.draw(1, { myTeam: 0, editor: true, editorOverlay: (ctx, r) => this._overlay(ctx, r) });
    }
    _overlay(ctx, r) {
      const p = this.map, W = this.world;
      if (r.cam.zoom >= 14) {
        ctx.strokeStyle = 'rgba(255,255,255,0.07)'; ctx.lineWidth = r.px;
        ctx.beginPath();
        const v = r.view;
        for (let x = Math.max(0, Math.floor(v.x0)); x <= Math.min(p.w, Math.ceil(v.x1)); x++) { ctx.moveTo(x, Math.max(0, v.y0)); ctx.lineTo(x, Math.min(p.h, v.y1)); }
        for (let y = Math.max(0, Math.floor(v.y0)); y <= Math.min(p.h, Math.ceil(v.y1)); y++) { ctx.moveTo(Math.max(0, v.x0), y); ctx.lineTo(Math.min(p.w, v.x1), y); }
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 2 * r.px; ctx.strokeRect(0, 0, p.w, p.h);
      // Sektor-Nummern
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const fs = Math.max(0.5, 14 / r.cam.zoom);
      ctx.font = '800 ' + fs + 'px system-ui, sans-serif';
      for (const s of W.sectorList) {
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.beginPath(); ctx.arc(s.cx, s.cy, fs * 0.9, 0, 6.283); ctx.fill();
        ctx.fillStyle = s.isHQ ? SO.TEAMS[s.team].light : secColor(s.id);
        ctx.fillText(s.isHQ ? 'HQ' : String(s.id), s.cx, s.cy + fs * 0.05);
      }
      // Lose Flaggen (ohne Sektor / doppelt)
      for (const f of W.looseFlags) {
        ctx.strokeStyle = '#ff5a5a'; ctx.lineWidth = 0.08;
        ctx.beginPath(); ctx.moveTo(f.x + 0.2, f.y + 0.2); ctx.lineTo(f.x + 0.8, f.y + 0.8); ctx.moveTo(f.x + 0.8, f.y + 0.2); ctx.lineTo(f.x + 0.2, f.y + 0.8); ctx.stroke();
      }
      // Spiegelachse
      if (this.mirror !== 'none') {
        ctx.strokeStyle = 'rgba(255,210,74,0.75)'; ctx.lineWidth = 2 * r.px; ctx.setLineDash([0.4, 0.3]);
        ctx.beginPath();
        if (this.mirror === 'h') { ctx.moveTo(p.w / 2, 0); ctx.lineTo(p.w / 2, p.h); }
        else if (this.mirror === 'v') { ctx.moveTo(0, p.h / 2); ctx.lineTo(p.w, p.h / 2); }
        else { ctx.arc(p.w / 2, p.h / 2, 0.6, 0, 6.283); ctx.moveTo(0, 0); ctx.lineTo(p.w, p.h); }
        ctx.stroke(); ctx.setLineDash([]);
      }
      // Pinsel-Vorschau
      if (this.hover) {
        const tx = Math.floor(this.hover[0]), ty = Math.floor(this.hover[1]);
        let x0 = tx, y0 = ty, ww = 1, hh = 1;
        if (this.cat === 'terrain' || (this.cat === 'sector' && this.tool !== 'flag')) { const rr = this.brush - 1; x0 = tx - rr; y0 = ty - rr; ww = hh = rr * 2 + 1; }
        if (this.cat === 'objects' && !['bridge', 'bridgeX', 'erase', 'barrier'].includes(this.tool)) {
          const k = this.tool.startsWith('hq') ? 'hq' : this.tool.startsWith('turret') ? 'turret' : this.tool;
          const d = SO.BUILDINGS[k]; x0 = tx - Math.floor(d.w / 2); y0 = ty - Math.floor(d.h / 2); ww = d.w; hh = d.h;
        }
        ctx.strokeStyle = this.tool === 'erase' ? '#ff6b6b' : '#ffe14a'; ctx.lineWidth = 2 * r.px;
        ctx.strokeRect(x0, y0, ww, hh);
        for (const [mx, my] of this._mirrorPts(x0, y0, ww, hh)) { ctx.strokeStyle = 'rgba(255,225,74,0.45)'; ctx.strokeRect(mx, my, ww, hh); }
      }
    }

    /* ------------------------------ UI ------------------------------ */
    _bindUI() {
      $('#ed-exit').onclick = () => {
        const go = () => { this.app.show('menu'); };
        if (this.dirty) this.app.confirm('Ungespeicherte Änderungen verwerfen?', go); else go();
      };
      $('#ed-undo').onclick = () => this.undo();
      $('#ed-redo').onclick = () => this.redo();
      $('#ed-name').onclick = () => this.settingsDialog();
      $('#ed-set').onclick = () => this.settingsDialog();
      $('#ed-check').onclick = () => this.checkDialog();
      $('#ed-save').onclick = () => this.save();
      $('#ed-test').onclick = () => this.test();
      $('#ed-share').onclick = () => this.shareDialog();
      $('#ed-open').onclick = () => this.openDialog();
    }
    onKey(e) {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { if (e.shiftKey) this.redo(); else this.undo(); return true; }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { this.redo(); return true; }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { this.save(); return true; }
      if (/^Digit[1-3]$/.test(e.code)) { this.brush = +e.code.slice(5); this._buildBar(); return true; }
      return false;
    }
    _refreshTop() {
      $('#ed-name').textContent = (this.map.name || 'Neue Karte') + (this.dirty ? ' •' : '');
      $('#ed-undo').disabled = !this.undoStack.length;
      $('#ed-redo').disabled = !this.redoStack.length;
      this._hint();
    }
    _hint() {
      const H = {
        terrain: 'Terrain malen – Wasser ist nur für Hover-Skimmer passierbar, Fels ist unpassierbar, Straßen sind schneller.',
        sector: this.tool === 'flag' ? 'Flagge setzen – eine pro Sektor. Danach „Auto-Sektoren“ für automatische Grenzen.' : 'Sektor ' + (this.tool === '0' ? 'löschen' : this.tool) + ' malen – oder „Auto-Sektoren“ aus Flaggen berechnen.',
        objects: this.tool === 'erase' ? 'Radierer: Einheiten, Gebäude & Flaggen entfernen' : this.tool.startsWith('bridge') ? 'Brücke über Wasser malen' : 'Tippen zum Platzieren',
        units: 'Start-Einheiten setzen (Team: ' + (this.team === 0 ? 'Blau' : this.team === 1 ? 'Rot' : 'leer/neutral') + ')'
      };
      const pinch = (G.matchMedia && G.matchMedia('(pointer: coarse)').matches) ? ' · 2 Finger: Kamera' : ' · Rechte Maustaste ziehen: Kamera';
      $('#ed-hint').textContent = H[this.cat] + pinch;
    }
    _buildBar() {
      const cats = $('#ed-cats'), items = $('#ed-items'), extra = $('#ed-extra');
      cats.innerHTML = ''; items.innerHTML = ''; extra.innerHTML = '';
      for (const c of CATS) {
        const b = el('button', c.id === this.cat ? 'on' : '', c.name);
        b.onclick = () => { this.cat = c.id; this.tool = { terrain: 'w', sector: 'flag', objects: 'hq0', units: 'striker' }[c.id]; this._buildBar(); };
        cats.appendChild(b);
      }
      const P = SO.PALETTES[this.map.biome] || SO.PALETTES.delta;
      const add = (id, label, swatch, canvas) => {
        const b = el('button', id === this.tool ? 'on' : '');
        if (canvas) b.appendChild(canvas);
        else b.appendChild(el('div', 'sw', swatch.txt || '')).style.background = swatch.bg;
        b.appendChild(el('span', '', esc(label)));
        b.onclick = () => { this.tool = id; this._buildBar(); };
        items.appendChild(b);
      };
      if (this.cat === 'terrain') {
        add('g', 'Gras / Boden', { bg: P.grass[0] }); add('w', 'Wasser', { bg: P.water }); add('r', 'Fels / Schlucht', { bg: P.rockTop });
        add('s', 'Straße', { bg: P.road }); add('m', 'Sumpf', { bg: P.swamp });
      } else if (this.cat === 'sector') {
        add('flag', 'Flagge', { bg: '#ffffff', txt: '⚑' });
        for (let s = 1; s <= 12; s++) add(String(s), 'Sektor ' + s, { bg: secColor(s), txt: s });
        add('0', 'Sektor löschen', { bg: '#333', txt: '∅' });
      } else if (this.cat === 'objects') {
        add('hq0', 'Kommando­zentrale Blau', { bg: SO.TEAMS[0].color, txt: 'HQ' }); add('hq1', 'Kommando­zentrale Rot', { bg: SO.TEAMS[1].color, txt: 'HQ' });
        add('barracks', 'Kaserne', { bg: '#cfd6cf', txt: '⌂' }); add('factory', 'Fahrzeug-Werk', { bg: '#d6d0c4', txt: '⚙' }); add('lab', 'Tech-Lab', { bg: '#7fe0ff', txt: '◒' });
        add('bridge', 'Brücke', { bg: P.bridge, txt: '═' }); add('bridgeX', 'Brücke gesprengt', { bg: P.water, txt: '╳' });
        add('barrier', 'Fels-Barriere', { bg: P.rockSide, txt: '▲' });
        add('turretn', 'Turm neutral', { bg: SO.NEUTRAL_COLOR, txt: '◎' }); add('turret0', 'Turm Blau', { bg: SO.TEAMS[0].color, txt: '◎' }); add('turret1', 'Turm Rot', { bg: SO.TEAMS[1].color, txt: '◎' });
        add('erase', 'Radierer', { bg: '#552222', txt: '✕' });
      } else if (this.cat === 'units') {
        for (const k of SO.UNIT_KEYS) add(k, SO.UNITS[k].name, null, this.r.unitIcon(k, this.team, 34));
        add('erase', 'Radierer', { bg: '#552222', txt: '✕' });
      }
      const xb = (label, on, fn) => { const b = el('button', on ? 'on' : '', label); b.onclick = fn; extra.appendChild(b); return b; };
      if (this.cat === 'terrain' || this.cat === 'sector' || this.tool.startsWith('bridge')) {
        extra.appendChild(el('span', '', 'Pinsel'));
        for (const n of [1, 2, 3, 4]) xb(String(n), this.brush === n, () => { this.brush = n; this._buildBar(); });
      }
      if (this.cat === 'units') {
        extra.appendChild(el('span', '', 'Team'));
        xb('Blau', this.team === 0, () => { this.team = 0; this._buildBar(); });
        xb('Rot', this.team === 1, () => { this.team = 1; this._buildBar(); });
        xb('Leer (neutral)', this.team === -1, () => { this.team = -1; if (SO.UNITS[this.tool] && SO.UNITS[this.tool].cls === 'inf') this.tool = 'tank'; this._buildBar(); });
      }
      if (this.cat === 'sector') xb('⚡ Auto-Sektoren', false, () => this.autoSectors());
      extra.appendChild(el('span', '', 'Spiegeln'));
      const mm = el('select');
      mm.style.width = 'auto'; mm.style.minHeight = '36px'; mm.style.padding = '4px 8px';
      mm.innerHTML = '<option value="none">Aus</option><option value="point">Punkt (diagonal)</option><option value="h">Links ↔ Rechts</option><option value="v">Oben ↔ Unten</option>';
      mm.value = this.mirror;
      mm.onchange = () => { this.mirror = mm.value; this.app.toast(this.mirror === 'none' ? 'Spiegeln aus' : 'Live-Spiegeln an – alles wird für faire Karten gespiegelt (Teams getauscht)'); };
      extra.appendChild(mm);
      this._hint();
    }

    /* ------------------------------ Dialoge ------------------------------ */
    _valHtml(v) {
      let h = '<div class="vlist">';
      if (v.ok && !v.warnings.length) h += '<div class="ok">✔ Alles in Ordnung – die Karte ist spielbereit.</div>';
      for (const e of v.errors) h += '<div class="e">✖ ' + esc(e) + '</div>';
      for (const w of v.warnings) h += '<div class="w">⚠ ' + esc(w) + '</div>';
      if (v.info && v.info.sectors !== undefined) h += '<div class="muted small" style="margin-top:6px">' + v.info.w + '×' + v.info.h + ' · ' + v.info.sectors + ' Sektoren · ' + v.info.flags + ' Flaggen</div>';
      return h + '</div>';
    }
    serialized() { return SO.serializeMap(this.map); }
    checkDialog() {
      const v = SO.validateMap(this.serialized());
      this.app.modal('<h3>Plausibilitäts-Check</h3>' + this._valHtml(v) + '<button class="wide" id="x1">Schließen</button>', b => b.querySelector('#x1').onclick = () => this.app.closeModal());
      return v;
    }
    save(quiet) {
      const data = this.serialized();
      const v = SO.validateMap(data);
      const doSave = () => {
        const list = SO.Store.get('so_maps', []);
        if (!this.id) this.id = 'c' + Date.now().toString(36);
        const entry = { id: this.id, name: this.map.name || 'Neue Karte', updated: Date.now(), data };
        const i = list.findIndex(x => x.id === this.id);
        if (i >= 0) list[i] = entry; else list.unshift(entry);
        SO.Store.set('so_maps', list);
        this.dirty = false; this._refreshTop();
        if (!quiet) this.app.toast(v.ok ? 'Karte gespeichert ✔' : 'Als Entwurf gespeichert (noch nicht spielbar)', v.ok ? '' : 'warn');
      };
      if (!v.ok && !quiet) {
        this.app.modal('<h3>Die Karte hat noch Fehler</h3>' + this._valHtml(v) + '<p class="muted">Entwürfe kannst du speichern, aber erst ohne Fehler spielen.</p><div class="btnrow"><button id="s-no">Abbrechen</button><button class="primary" id="s-yes">Als Entwurf speichern</button></div>', b => {
          b.querySelector('#s-no').onclick = () => this.app.closeModal();
          b.querySelector('#s-yes').onclick = () => { this.app.closeModal(); doSave(); };
        });
        return;
      }
      if (v.warnings.length && !quiet) this.app.toast(v.warnings.length + ' Hinweis(e) – siehe ✔ Prüfen', 'warn');
      doSave();
    }
    test() {
      const data = this.serialized();
      const v = SO.validateMap(data);
      if (!v.ok) { this.app.modal('<h3>Test nicht möglich</h3>' + this._valHtml(v) + '<button class="wide" id="x2">OK</button>', b => b.querySelector('#x2').onclick = () => this.app.closeModal()); return; }
      if (this.dirty) this.save(true);
      this.app.startSkirmish(data, { editorTest: true, diff: 'taktiker', team: 0, mode: '1v1' });
    }
    settingsDialog() {
      const p = this.map;
      const sizeKey = Object.keys(SO.C.MAP_SIZES).find(k => SO.C.MAP_SIZES[k].w === p.w && SO.C.MAP_SIZES[k].h === p.h) || '';
      this.app.modal('<h3>Karten-Einstellungen</h3>' +
        '<label>Kartenname<input id="es-name" maxlength="40" value="' + esc(p.name) + '"></label>' +
        '<label>Biom<select id="es-biome">' + Object.keys(SO.BIOMES).map(k => '<option value="' + k + '"' + (k === p.biome ? ' selected' : '') + '>' + SO.BIOMES[k].name + '</option>').join('') + '</select></label>' +
        '<label>Kartengröße<select id="es-size">' + (sizeKey ? '' : '<option value="">' + p.w + '×' + p.h + ' (benutzerdefiniert)</option>') + Object.keys(SO.C.MAP_SIZES).map(k => '<option value="' + k + '"' + (k === sizeKey ? ' selected' : '') + '>' + SO.C.MAP_SIZES[k].label + ' – ' + SO.C.MAP_SIZES[k].w + '×' + SO.C.MAP_SIZES[k].h + '</option>').join('') + '</select></label>' +
        '<label>Symmetrie-Helfer<select id="es-mir"><option value="point">Punkt (diagonal)</option><option value="h">Links ↔ Rechts</option><option value="v">Oben ↔ Unten</option></select></label>' +
        '<button class="wide" id="es-mirror">Erste Hälfte jetzt auf die zweite spiegeln</button>' +
        '<div class="btnrow" style="margin-top:12px"><button id="es-x">Abbrechen</button><button class="primary" id="es-ok">Übernehmen</button></div>', b => {
          b.querySelector('#es-x').onclick = () => this.app.closeModal();
          b.querySelector('#es-mirror').onclick = () => { const m = b.querySelector('#es-mir').value; this.app.closeModal(); this.mirrorAll(m); };
          b.querySelector('#es-ok').onclick = () => {
            const name = b.querySelector('#es-name').value.trim() || 'Neue Karte';
            const biome = b.querySelector('#es-biome').value;
            const size = b.querySelector('#es-size').value;
            if (name !== p.name || biome !== p.biome) { this._snap(); p.name = name; p.biome = biome; this._world(true); this._buildBar(); }
            if (size) this.resize(size);
            this.app.closeModal(); this._refreshTop();
          };
        });
    }
    openDialog() {
      const list = SO.Store.get('so_maps', []);
      let h = '<h3>Karte öffnen</h3><div class="btnrow"><button id="od-newS">Neu klein</button><button id="od-newM">Neu mittel</button><button id="od-newL">Neu groß</button></div>';
      h += '<div class="obj-h" style="margin-top:10px">Eigene Karten</div><div class="savedlist" id="od-list">' + (list.length ? '' : '<div class="muted">Noch keine gespeicherten Karten.</div>') + '</div>';
      h += '<div class="obj-h">Standardkarte als Vorlage</div><div class="savedlist" id="od-std"></div><button class="wide" id="od-x">Schließen</button>';
      this.app.modal(h, b => {
        const go = (fn) => { const run = () => { this.app.closeModal(); fn(); }; if (this.dirty) this.app.confirm('Ungespeicherte Änderungen verwerfen?', run); else run(); };
        b.querySelector('#od-x').onclick = () => this.app.closeModal();
        for (const k of ['S', 'M', 'L']) b.querySelector('#od-new' + k).onclick = () => go(() => { this.map = this.newMap(k, this.map ? this.map.biome : 'delta'); this.id = null; this.undoStack = []; this.redoStack = []; this.dirty = false; this.world.terrainVersion++; this.world.sectorVersion++; this.open(SO.serializeMap(this.map)); });
        const mk = (box, name, sub, data, actions) => {
          const row = el('div', 'saved');
          row.appendChild(SO.Renderer.mapThumb(data, 64));
          row.appendChild(el('div', 't', esc(name) + '<small>' + esc(sub) + '</small>'));
          for (const [label, fn, cls] of actions) { const bt = el('button', cls || '', label); bt.onclick = fn; row.appendChild(bt); }
          box.appendChild(row);
        };
        const lb = b.querySelector('#od-list');
        for (const m of list) {
          let ok = false; try { ok = SO.validateMap(m.data).ok; } catch (e) { ok = false; }
          mk(lb, m.name, (ok ? 'spielbereit' : 'Entwurf') + ' · ' + new Date(m.updated).toLocaleDateString('de-AT'), m.data, [
            ['Öffnen', () => go(() => this.open(m.data, m.id)), 'primary'],
            ['🗑', () => this.app.confirm('„' + m.name + '“ löschen?', () => { SO.Store.set('so_maps', SO.Store.get('so_maps', []).filter(x => x.id !== m.id)); if (this.id === m.id) this.id = null; this.openDialog(); }), 'danger']
          ]);
        }
        const sb = b.querySelector('#od-std');
        for (const m of SO.STANDARD_MAPS) mk(sb, m.name, m.size + ' · ' + SO.BIOMES[m.biome].name, m.data, [['Als Vorlage', () => go(() => { const d = JSON.parse(JSON.stringify(m.data)); d.name = m.name + ' (Kopie)'; this.open(d, null); this.dirty = true; this._refreshTop(); })]]);
      });
    }
    shareDialog() {
      const data = this.serialized();
      const code = SO.MapCode.encode(data);
      const v = SO.validateMap(data);
      this.app.modal('<h3>Karte teilen</h3>' + (v.ok ? '' : '<div class="vlist"><div class="w">⚠ Die Karte hat noch Fehler – Empfänger können sie erst nach dem Beheben spielen.</div></div>') +
        '<label>Map-Code (' + Math.round(code.length / 1024 * 10) / 10 + ' KB)<textarea readonly id="sh-code">' + esc(code) + '</textarea></label>' +
        '<div class="btnrow"><button id="sh-copy" class="primary">Code kopieren</button><button id="sh-share">Teilen (WhatsApp …)</button><button id="sh-dl">JSON herunterladen</button></div>' +
        '<div class="obj-h" style="margin-top:14px">Importieren</div>' +
        '<textarea id="sh-in" placeholder="Map-Code (SO1:…) oder JSON hier einfügen"></textarea>' +
        '<div class="btnrow"><button id="sh-imp" class="primary">Code importieren</button><label class="btnlike" style="flex:1;margin:0"><button id="sh-filebtn" style="width:100%">JSON-Datei wählen</button><input type="file" id="sh-file" accept=".json,application/json,text/plain" class="hidden"></label></div>' +
        '<button class="wide" id="sh-x">Schließen</button>', b => {
          b.querySelector('#sh-x').onclick = () => this.app.closeModal();
          b.querySelector('#sh-copy').onclick = () => {
            const ta = b.querySelector('#sh-code');
            if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(() => this.app.toast('Map-Code kopiert!'), () => { ta.select(); document.execCommand('copy'); });
            else { ta.select(); document.execCommand('copy'); this.app.toast('Map-Code kopiert!'); }
          };
          b.querySelector('#sh-share').onclick = () => {
            const text = 'SECTOR OVERRIDE Karte „' + this.map.name + '“ – im Karteneditor unter ⇪ → Importieren einfügen:\n' + code;
            if (navigator.share) navigator.share({ title: 'SECTOR OVERRIDE Karte', text }).catch(() => {});
            else window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
          };
          b.querySelector('#sh-dl').onclick = () => {
            const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = (this.map.name || 'karte').replace(/[^\wäöüÄÖÜß\- ]+/g, '').replace(/\s+/g, '_') + '.sector.json';
            document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
          };
          const doImport = text => {
            try {
              const m = SO.MapCode.decode(text);
              this.app.closeModal();
              this.open(m, null); this.dirty = true; this._refreshTop();
              const vv = SO.validateMap(m);
              this.app.toast('Karte „' + (m.name || '') + '“ importiert' + (vv.ok ? '' : ' (mit Fehlern)'), vv.ok ? '' : 'warn');
            } catch (e) { this.app.toast('Ungültiger Map-Code / JSON', 'warn'); }
          };
          b.querySelector('#sh-imp').onclick = () => doImport(b.querySelector('#sh-in').value);
          const fi = b.querySelector('#sh-file');
          b.querySelector('#sh-filebtn').onclick = () => fi.click();
          fi.onchange = () => { const f = fi.files && fi.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => doImport(String(rd.result)); rd.readAsText(f); };
        });
    }
  }

  SO.Editor = Editor;
})(typeof window !== 'undefined' ? window : globalThis);
