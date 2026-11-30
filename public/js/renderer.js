/* =====================================================================
 * SECTOR OVERRIDE – renderer.js
 * Prozedurales High-DPI-2.5D-Rendering (Agent 2). Keine externen Bilder:
 * Terrain wird in Chunks gestochen scharf in der aktuellen Zoomstufe
 * vorgerendert, Einheiten/Gebäude/Effekte werden live gezeichnet.
 * ===================================================================== */
(function (G) {
  'use strict';
  const SO = G.SO = G.SO || {};
  const T = SO.T, U = SO.util;
  const CH = 8;           // Chunk-Größe in Tiles
  const RH = 0.42;        // Felshöhe (2.5D)
  const MAX_PIXELS = 30e6;  // ~120 MB Terrain-Cache

  const PAL = {
    delta: {
      grass: ['#7cc96a', '#72bf61', '#88d276'], swamp: '#6b8f50', swampWater: '#4c7b5a', water: '#3b9fe6', deep: '#2a7fcc', shallow: '#68c3f1', foam: '#e3f6ff',
      sand: '#eadb9f', rockTop: '#b0ab9f', rockTop2: '#a29d90', rockSide: '#7d786d', rockDark: '#5d594f', road: '#ddd3b6', roadEdge: '#bcae8b', roadLine: '#fff8e6',
      bridge: '#c8965f', bridgeDark: '#8f6436', rail: '#6d4a29', deco: ['#ffe45c', '#ffffff', '#ff8fb8'], bg: '#123b5e', tuft: '#5aa64c'
    },
    canyon: {
      grass: ['#eecb8e', '#e7c083', '#f3d49b'], swamp: '#a29f62', swampWater: '#6f9178', water: '#2bb8be', deep: '#1c95a3', shallow: '#66d6d0', foam: '#eafffb',
      sand: '#f6e1b0', rockTop: '#d68e57', rockTop2: '#c97f4b', rockSide: '#a65d33', rockDark: '#7b4224', road: '#cdb38b', roadEdge: '#ad916a', roadLine: '#fbefd6',
      bridge: '#9aa0a8', bridgeDark: '#62666e', rail: '#454b53', deco: ['#5f9e57', '#c86b3a', '#efe5cf'], bg: '#5a3520', tuft: '#c9a46a'
    },
    archipel: {
      grass: ['#a8de7d', '#9dd672', '#b2e489'], swamp: '#7aa86a', swampWater: '#4fa59a', water: '#22c3d8', deep: '#138dbd', shallow: '#68e1e6', foam: '#f2ffff',
      sand: '#f7e8b9', rockTop: '#d2ccbd', rockTop2: '#c4bdac', rockSide: '#9c9584', rockDark: '#787160', road: '#efe6cc', roadEdge: '#d4c8a4', roadLine: '#ffffff',
      bridge: '#ece6d8', bridgeDark: '#aca596', rail: '#5d8fa9', deco: ['#2b5f9e', '#ffffff', '#ffd34d'], bg: '#0b5f86', tuft: '#7fc45c'
    },
    zitadelle: {
      grass: ['#cbd3dd', '#c3ccd7', '#d3dbe4'], swamp: '#8c9e92', swampWater: '#5f8a86', water: '#3fb5ff', deep: '#2b87d6', shallow: '#82d5ff', foam: '#ecf9ff',
      sand: '#e2e8ef', rockTop: '#717c8e', rockTop2: '#667183', rockSide: '#4d5667', rockDark: '#383f4c', road: '#9ca9b8', roadEdge: '#7f8c9d', roadLine: '#3ff0ff',
      bridge: '#adb9c7', bridgeDark: '#6f7b8b', rail: '#36e0ff', deco: ['#36e0ff', '#ff5ac8', '#ffffff'], bg: '#1d2531', tuft: '#aeb8c4'
    }
  };
  SO.PALETTES = PAL;

  const isWaterish = t => t === T.WATER || t === T.BRIDGE || t === T.BROKEN;
  const isLandT = t => t === T.GRASS || t === T.ROAD || t === T.SWAMP;
  function tc(team, k) {
    if (team < 0 || team === undefined) return k === 'dark' ? '#8a8376' : k === 'light' ? '#f6f1e7' : k === 'glow' ? 'rgba(230,222,206,' : SO.NEUTRAL_COLOR;
    return SO.TEAMS[team][k || 'color'];
  }
  SO.teamColor = tc;

  class Renderer {
    constructor(canvas) {
      this.cv = canvas;
      this.ctx = canvas.getContext('2d');
      this.cam = { x: 24, y: 18, zoom: 32 };
      this.world = null;
      this.chunks = new Map();
      this.chunkScale = 0;
      this.lastZoomChange = 0;
      this.tracers = []; this.parts = []; this.decals = []; this.floaters = []; this.rings = []; this.markers = []; this.pings = [];
      this.time = 0;
      this.quality = 'high';
      this.iconCache = new Map();
      this.resize();
    }

    /* ---------------------------- Grundlagen ---------------------------- */
    resize() {
      const dpr = Math.min(G.devicePixelRatio || 1, 3);
      const r = this.cv.getBoundingClientRect();
      this.W = Math.max(1, r.width); this.H = Math.max(1, r.height); this.dpr = dpr;
      this.cv.width = Math.round(this.W * dpr); this.cv.height = Math.round(this.H * dpr);
    }
    setWorld(world) {
      this.world = world;
      this.pal = PAL[world.biome] || PAL.delta;
      this.chunks.clear();
      this._tv = -1; this._sv = -1;
      this.tracers.length = 0; this.parts.length = 0; this.decals.length = 0; this.floaters.length = 0; this.rings.length = 0; this.markers.length = 0; this.pings.length = 0;
      this._mmBase = null;
      this._prepStatic();
    }
    worldToScreen(x, y) { const z = this.cam.zoom; return [(x - this.cam.x) * z + this.W / 2, (y - this.cam.y) * z + this.H / 2]; }
    screenToWorld(sx, sy) { const z = this.cam.zoom; return [(sx - this.W / 2) / z + this.cam.x, (sy - this.H / 2) / z + this.cam.y]; }
    clampCam() {
      const W = this.world;
      if (!W) return;
      const c = this.cam;
      c.zoom = U.clamp(c.zoom, this.minZoom(), 72);
      const hw = this.W / 2 / c.zoom, hh = this.H / 2 / c.zoom;
      const mx = Math.min(2, W.w / 2), my = Math.min(2.5, W.h / 2);
      c.x = hw * 2 > W.w + mx * 2 ? W.w / 2 : U.clamp(c.x, hw - mx, W.w - hw + mx);
      c.y = hh * 2 > W.h + my * 2 ? W.h / 2 : U.clamp(c.y, hh - my, W.h - hh + my);
    }
    minZoom() { const W = this.world; if (!W) return 8; return Math.max(7, Math.min(this.W / (W.w + 6), this.H / (W.h + 6))); }
    zoomAt(sx, sy, factor) {
      const [wx, wy] = this.screenToWorld(sx, sy);
      this.cam.zoom = U.clamp(this.cam.zoom * factor, this.minZoom(), 72);
      const [nx, ny] = this.screenToWorld(sx, sy);
      this.cam.x += wx - nx; this.cam.y += wy - ny;
      this.lastZoomChange = performance.now();
      this.clampCam();
    }
    centerOn(x, y) { this.cam.x = x; this.cam.y = y; this.clampCam(); }

    _prepStatic(keepChunks) {
      const W = this.world, w = W.w, h = W.h, ter = W.terrain;
      this._tv = W.terrainVersion || 0;
      // Wassertiefe (Abstand zum Land, max 4)
      const depth = new Uint8Array(w * h).fill(9);
      const q = [];
      for (let i = 0; i < w * h; i++) if (!isWaterish(ter[i])) { depth[i] = 0; q.push(i); }
      for (let qi = 0; qi < q.length; qi++) {
        const i = q[qi], x = i % w, y = (i / w) | 0, d = depth[i];
        if (d >= 4) continue;
        for (const n of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
          if (n >= 0 && depth[n] > d + 1) { depth[n] = d + 1; q.push(n); }
        }
      }
      this.depth = depth;
      // Wasser-Tiefenbild (1 Pixel = 1 Tile) → bilinear hochskaliert = weiche Verläufe
      if (typeof document !== 'undefined') {
        const P = PAL[W.biome] || PAL.delta;
        const wc = document.createElement('canvas');
        wc.width = w; wc.height = h;
        const wx = wc.getContext('2d');
        const img = wx.createImageData(w, h);
        const hex = c => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
        const cs = hex(P.shallow), cw = hex(P.water), cd = hex(P.deep);
        for (let i = 0; i < w * h; i++) {
          const d = depth[i];
          const col = d <= 1 ? cs : d === 2 ? cw : cd;
          img.data[i * 4] = col[0]; img.data[i * 4 + 1] = col[1]; img.data[i * 4 + 2] = col[2]; img.data[i * 4 + 3] = 255;
        }
        wx.putImageData(img, 0, 0);
        this.waterImg = wc;
      }
      // Brücken-Ausrichtung
      this.bridgeDir = new Int8Array(w * h);
      const comps = W.bridges && W.bridges.length ? W.bridges : this._bridgeCompsFromTerrain();
      for (const br of comps) {
        let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
        for (const t of br.tiles) { const x = t % w, y = (t / w) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        const dir = (x1 - x0) >= (y1 - y0) ? 1 : 2;
        for (const t of br.tiles) this.bridgeDir[t] = dir;
      }
      if (!keepChunks) this.chunks.clear();
      this._mmBase = null;
    }
    /** Editor: nur einen Bereich neu zeichnen */
    markDirty(x0, y0, x1, y1) {
      this._prepStatic(true);
      const cx0 = Math.floor((x0 - 2) / CH), cx1 = Math.floor((x1 + 2) / CH), cy0 = Math.floor((y0 - 2) / CH), cy1 = Math.floor((y1 + 2) / CH);
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) this.chunks.delete(cx + ',' + cy);
    }
    _bridgeCompsFromTerrain() {
      const W = this.world, w = W.w, h = W.h, ter = W.terrain;
      const seen = new Uint8Array(w * h), out = [];
      for (let i = 0; i < w * h; i++) {
        if (seen[i] || (ter[i] !== T.BRIDGE && ter[i] !== T.BROKEN)) continue;
        const tiles = [], st = [i]; seen[i] = 1;
        while (st.length) {
          const c = st.pop(); tiles.push(c);
          const x = c % w, y = (c / w) | 0;
          for (const n of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, y > 0 ? c - w : -1, y < h - 1 ? c + w : -1])
            if (n >= 0 && !seen[n] && (ter[n] === T.BRIDGE || ter[n] === T.BROKEN)) { seen[n] = 1; st.push(n); }
        }
        out.push({ tiles });
      }
      return out;
    }
    invalidateTerrain() { this._tv = -2; }

    /* ------------------------------ Chunks ------------------------------ */
    _chunk(cx, cy, scale) {
      const key = cx + ',' + cy;
      let ch = this.chunks.get(key);
      if (ch && ch.scale === scale) { ch.used = this.frame; return ch; }
      if (this._renders <= 0 && ch) { ch.used = this.frame; return ch; }
      if (this._renders <= 0 && !ch && this._anyChunk) return null;
      this._renders--;
      const size = Math.ceil(CH * scale);
      const cv = ch ? ch.cv : (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : document.createElement('canvas'));
      cv.width = size; cv.height = size;
      const c = cv.getContext('2d');
      c.setTransform(scale, 0, 0, scale, -cx * CH * scale, -cy * CH * scale);
      c.beginPath(); c.rect(cx * CH, cy * CH, CH, CH); c.clip();
      this._paintTerrain(c, cx * CH, cy * CH);
      ch = { cv, scale, used: this.frame, px: size * size };
      this.chunks.set(key, ch);
      // Speicherbudget (Pixel) – nie Chunks des aktuellen Frames verwerfen
      let total = 0;
      for (const v of this.chunks.values()) total += v.px;
      while (total > MAX_PIXELS && this.chunks.size > 1) {
        let oldK = null, oldU = 1e18;
        for (const [k, v] of this.chunks) if (v.used < oldU && v.used !== this.frame) { oldU = v.used; oldK = k; }
        if (!oldK) break;
        total -= this.chunks.get(oldK).px;
        this.chunks.delete(oldK);
      }
      return ch;
    }

    _paintTerrain(c, x0, y0) {
      const W = this.world, P = this.pal, w = W.w, h = W.h, ter = W.terrain, blk = W.blocked;
      const xa = Math.max(0, x0 - 1), xb = Math.min(w - 1, x0 + CH), ya = Math.max(0, y0 - 1), yb = Math.min(h - 1, y0 + CH + 1);
      const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h) ? T.ROCK : ter[y * w + x];
      const H2 = U.hash2;
      const biome = W.biome;
      // 1) Grundfläche
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        const t = ter[y * w + x];
        if (isWaterish(t)) c.fillStyle = P.water;
        else if (t === T.SWAMP) c.fillStyle = P.swamp;
        else if (t === T.ROCK) c.fillStyle = P.rockDark;
        else c.fillStyle = P.grass[0];
        c.fillRect(x - 0.01, y - 0.01, 1.02, 1.02);
      }
      // weiche Wassertiefen (bilinear skaliertes Tiefenbild statt Kacheln)
      if (this.waterImg) {
        c.imageSmoothingEnabled = true;
        if ('imageSmoothingQuality' in c) c.imageSmoothingQuality = 'high';
        c.drawImage(this.waterImg, 0, 0, w, h);
      }
      // Land über dem Wasser-Überlauf wiederherstellen
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        const t = ter[y * w + x];
        if (isWaterish(t)) continue;
        c.fillStyle = t === T.SWAMP ? P.swamp : t === T.ROCK ? P.rockDark : P.grass[0];
        c.fillRect(x - 0.01, y - 0.01, 1.02, 1.02);
      }
      // Gras-Flecken (organisch)
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        const t = ter[y * w + x];
        if (t !== T.GRASS && t !== T.ROAD) continue;
        const r = H2(x, y, 1);
        if (r < 0.45) continue;
        c.fillStyle = r > 0.75 ? P.grass[2] : P.grass[1];
        c.globalAlpha = 0.75;
        c.beginPath(); c.arc(x + 0.5 + (H2(x, y, 2) - 0.5) * 0.5, y + 0.5 + (H2(x, y, 3) - 0.5) * 0.5, 0.45 + H2(x, y, 4) * 0.35, 0, 6.283); c.fill();
        c.globalAlpha = 1;
      }
      if (biome === 'zitadelle') {
        c.strokeStyle = 'rgba(70,85,105,0.18)'; c.lineWidth = 0.03;
        c.beginPath();
        for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) if (isLandT(ter[y * w + x]) && ter[y * w + x] !== T.SWAMP) { c.rect(x + 0.03, y + 0.03, 0.94, 0.94); }
        c.stroke();
      }
      // 2) Sumpf
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        if (ter[y * w + x] !== T.SWAMP) continue;
        c.fillStyle = P.swampWater;
        for (let k = 0; k < 2; k++) {
          const px = x + 0.2 + H2(x, y, 10 + k) * 0.6, py = y + 0.2 + H2(x, y, 20 + k) * 0.6;
          c.beginPath(); c.ellipse(px, py, 0.18 + H2(x, y, 30 + k) * 0.15, 0.1 + H2(x, y, 40 + k) * 0.08, 0, 0, 6.283); c.fill();
        }
        c.strokeStyle = '#3f6233'; c.lineWidth = 0.04;
        c.beginPath();
        const rx = x + H2(x, y, 50) * 0.8 + 0.1, ry = y + H2(x, y, 51) * 0.8 + 0.1;
        for (let k = 0; k < 3; k++) { c.moveTo(rx + k * 0.07, ry + 0.15); c.lineTo(rx + k * 0.07 - 0.04 + k * 0.03, ry - 0.12); }
        c.stroke();
      }
      // 3) Ufer: Sand auf Landseite, Schaum auf Wasserseite
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        const t = ter[y * w + x];
        if (!isLandT(t)) continue;
        const L = isWaterish(at(x - 1, y)) && at(x - 1, y) !== T.ROCK, R = isWaterish(at(x + 1, y)), Up = isWaterish(at(x, y - 1)), Dn = isWaterish(at(x, y + 1));
        if (!(L || R || Up || Dn)) continue;
        c.fillStyle = P.sand;
        const s = 0.3;
        if (L) c.fillRect(x, y, s, 1);
        if (R) c.fillRect(x + 1 - s, y, s, 1);
        if (Up) c.fillRect(x, y, 1, s);
        if (Dn) c.fillRect(x, y + 1 - s, 1, s);
        c.beginPath();
        if (L && Up) c.arc(x + s, y + s, s, 0, 6.283);
        if (R && Up) c.arc(x + 1 - s, y + s, s, 0, 6.283);
        if (L && Dn) c.arc(x + s, y + 1 - s, s, 0, 6.283);
        if (R && Dn) c.arc(x + 1 - s, y + 1 - s, s, 0, 6.283);
        c.fill();
      }
      c.strokeStyle = P.foam; c.lineWidth = 0.06; c.globalAlpha = 0.65;
      c.beginPath();
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        const t = ter[y * w + x];
        if (!isWaterish(t)) continue;
        if (isLandT(at(x - 1, y))) { c.moveTo(x + 0.06, y); c.lineTo(x + 0.06, y + 1); }
        if (isLandT(at(x + 1, y))) { c.moveTo(x + 0.94, y); c.lineTo(x + 0.94, y + 1); }
        if (isLandT(at(x, y - 1))) { c.moveTo(x, y + 0.06); c.lineTo(x + 1, y + 0.06); }
        if (isLandT(at(x, y + 1))) { c.moveTo(x, y + 0.94); c.lineTo(x + 1, y + 0.94); }
      }
      c.stroke(); c.globalAlpha = 1;
      // 4) Straßen
      const roadish = t => t === T.ROAD || t === T.BRIDGE;
      const roadPass = (width, color) => {
        c.strokeStyle = color; c.fillStyle = color; c.lineWidth = width; c.lineCap = 'round';
        c.beginPath();
        for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
          if (ter[y * w + x] !== T.ROAD) continue;
          const cx = x + 0.5, cy = y + 0.5;
          let n = 0;
          for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1]]) {
            const nt = at(x + dx, y + dy);
            if (!roadish(nt)) continue;
            if (dx && dy && (roadish(at(x + dx, y)) || roadish(at(x, y + dy)))) continue;
            c.moveTo(cx, cy); c.lineTo(cx + dx * (nt === T.BRIDGE ? 0.5 : 1), cy + dy * (nt === T.BRIDGE ? 0.5 : 1)); n++;
          }
          if (!n) { c.moveTo(cx - 0.01, cy); c.lineTo(cx + 0.01, cy); }
        }
        c.stroke();
      };
      const roadBlocks = (pad, color) => {
        c.fillStyle = color;
        for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
          if (ter[y * w + x] !== T.ROAD) continue;
          if (roadish(at(x + 1, y)) && roadish(at(x, y + 1)) && roadish(at(x + 1, y + 1))) c.fillRect(x + 0.5 - pad, y + 0.5 - pad, 1 + pad * 2, 1 + pad * 2);
        }
      };
      roadPass(0.66, P.roadEdge);
      roadBlocks(0.33, P.roadEdge);
      roadPass(0.54, P.road);
      roadBlocks(0.27, P.road);
      c.setLineDash([0.18, 0.22]); c.lineDashOffset = 0;
      roadPass(0.05, P.roadLine);
      c.setLineDash([]);
      // 5) Brücken
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        const i = y * w + x, t = ter[i];
        if (t !== T.BRIDGE && t !== T.BROKEN) continue;
        const hor = this.bridgeDir[i] !== 2;
        if (t === T.BRIDGE) {
          c.fillStyle = 'rgba(0,30,60,0.25)';
          if (hor) c.fillRect(x, y + 0.2, 1.02, 0.75); else c.fillRect(x + 0.18, y + 0.08, 0.75, 1.02);
          c.fillStyle = P.bridge;
          if (hor) c.fillRect(x - 0.01, y + 0.1, 1.02, 0.8); else c.fillRect(x + 0.1, y - 0.01, 0.8, 1.02);
          c.strokeStyle = P.bridgeDark; c.lineWidth = 0.035;
          c.beginPath();
          for (let k = 0.1; k < 1; k += 0.2) { if (hor) { c.moveTo(x + k, y + 0.12); c.lineTo(x + k, y + 0.88); } else { c.moveTo(x + 0.12, y + k); c.lineTo(x + 0.88, y + k); } }
          c.stroke();
          c.strokeStyle = P.rail; c.lineWidth = 0.07;
          c.beginPath();
          if (hor) { c.moveTo(x, y + 0.12); c.lineTo(x + 1, y + 0.12); c.moveTo(x, y + 0.88); c.lineTo(x + 1, y + 0.88); }
          else { c.moveTo(x + 0.12, y); c.lineTo(x + 0.12, y + 1); c.moveTo(x + 0.88, y); c.lineTo(x + 0.88, y + 1); }
          c.stroke();
        } else {
          // gesprengt: Pfeiler + Trümmer
          c.fillStyle = P.bridgeDark;
          if (hor) { c.fillRect(x + 0.4, y + 0.08, 0.2, 0.16); c.fillRect(x + 0.4, y + 0.76, 0.2, 0.16); }
          else { c.fillRect(x + 0.08, y + 0.4, 0.16, 0.2); c.fillRect(x + 0.76, y + 0.4, 0.16, 0.2); }
          c.fillStyle = P.bridge;
          for (let k = 0; k < 2; k++) {
            c.save();
            c.translate(x + 0.2 + H2(x, y, 60 + k) * 0.6, y + 0.2 + H2(x, y, 70 + k) * 0.6);
            c.rotate(H2(x, y, 80 + k) * 3);
            c.fillRect(-0.16, -0.05, 0.32, 0.1);
            c.restore();
          }
          c.strokeStyle = 'rgba(255,255,255,0.5)'; c.lineWidth = 0.03;
          c.beginPath(); c.arc(x + 0.5, y + 0.5, 0.25, 0, 6.283); c.stroke();
        }
      }
      // 6) Dekoration
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        const i = y * w + x, t = ter[i];
        if (t !== T.GRASS || (blk && blk[i])) continue;
        const r = H2(x, y, 90);
        const px = x + 0.2 + H2(x, y, 91) * 0.6, py = y + 0.25 + H2(x, y, 92) * 0.55;
        const nearWater = isWaterish(at(x - 1, y)) || isWaterish(at(x + 1, y)) || isWaterish(at(x, y - 1)) || isWaterish(at(x, y + 1));
        if (biome === 'delta') {
          if (r < 0.22) { c.strokeStyle = P.tuft; c.lineWidth = 0.05; c.beginPath(); c.moveTo(px - 0.08, py + 0.06); c.lineTo(px - 0.1, py - 0.1); c.moveTo(px, py + 0.06); c.lineTo(px, py - 0.14); c.moveTo(px + 0.08, py + 0.06); c.lineTo(px + 0.11, py - 0.09); c.stroke(); }
          else if (r < 0.3) { c.fillStyle = P.deco[(H2(x, y, 93) * 3) | 0]; for (let k = 0; k < 3; k++) { c.beginPath(); c.arc(px + (k - 1) * 0.12, py + (k % 2) * 0.08, 0.04, 0, 6.283); c.fill(); } }
          else if (r < 0.34) { c.fillStyle = 'rgba(0,0,0,0.15)'; c.beginPath(); c.ellipse(px + 0.06, py + 0.1, 0.24, 0.12, 0, 0, 6.283); c.fill(); c.fillStyle = '#4f9a45'; c.beginPath(); c.arc(px, py, 0.2, 0, 6.283); c.fill(); c.fillStyle = '#6cba5b'; c.beginPath(); c.arc(px - 0.05, py - 0.05, 0.11, 0, 6.283); c.fill(); }
        } else if (biome === 'canyon') {
          if (r < 0.14) { c.fillStyle = 'rgba(120,70,30,0.35)'; c.beginPath(); c.ellipse(px, py, 0.12, 0.07, 0, 0, 6.283); c.fill(); }
          else if (r < 0.19) {
            c.fillStyle = 'rgba(0,0,0,0.15)'; c.beginPath(); c.ellipse(px + 0.08, py + 0.16, 0.16, 0.06, 0, 0, 6.283); c.fill();
            c.strokeStyle = '#4f8a49'; c.lineCap = 'round'; c.lineWidth = 0.1;
            c.beginPath(); c.moveTo(px, py + 0.15); c.lineTo(px, py - 0.22); c.moveTo(px - 0.12, py - 0.02); c.lineTo(px - 0.12, py - 0.12); c.moveTo(px - 0.12, py - 0.02); c.lineTo(px, py - 0.02); c.moveTo(px + 0.12, py - 0.06); c.lineTo(px + 0.12, py - 0.16); c.moveTo(px + 0.12, py - 0.06); c.lineTo(px, py - 0.06); c.stroke();
          } else if (r < 0.32) { c.strokeStyle = 'rgba(160,110,60,0.25)'; c.lineWidth = 0.035; c.beginPath(); c.moveTo(x + 0.1, py); c.quadraticCurveTo(x + 0.5, py - 0.1, x + 0.9, py); c.stroke(); }
        } else if (biome === 'archipel') {
          if (nearWater && r < 0.28) {
            c.fillStyle = 'rgba(0,0,0,0.16)'; c.beginPath(); c.ellipse(px + 0.15, py + 0.12, 0.3, 0.12, 0, 0, 6.283); c.fill();
            c.strokeStyle = '#9a6a3c'; c.lineWidth = 0.07; c.beginPath(); c.moveTo(px, py + 0.12); c.quadraticCurveTo(px + 0.08, py - 0.1, px + 0.02, py - 0.3); c.stroke();
            c.strokeStyle = '#3f9f4b'; c.lineWidth = 0.08; c.lineCap = 'round'; c.beginPath();
            for (let k = 0; k < 5; k++) { const a = k * 1.26 + H2(x, y, 94); c.moveTo(px + 0.02, py - 0.3); c.quadraticCurveTo(px + 0.02 + Math.cos(a) * 0.2, py - 0.34 + Math.sin(a) * 0.12, px + 0.02 + Math.cos(a) * 0.3, py - 0.26 + Math.sin(a) * 0.2); }
            c.stroke();
          } else if (r < 0.05) {
            c.fillStyle = '#5c6470'; c.fillRect(px - 0.3, py - 0.18, 0.6, 0.36);
            c.fillStyle = '#2b5f9e'; c.fillRect(px - 0.27, py - 0.15, 0.54, 0.3);
            c.strokeStyle = 'rgba(180,220,255,0.6)'; c.lineWidth = 0.02; c.beginPath(); for (let k = 1; k < 4; k++) { c.moveTo(px - 0.27 + k * 0.135, py - 0.15); c.lineTo(px - 0.27 + k * 0.135, py + 0.15); } c.moveTo(px - 0.27, py); c.lineTo(px + 0.27, py); c.stroke();
          } else if (r < 0.16) { c.fillStyle = P.deco[2]; c.beginPath(); c.arc(px, py, 0.045, 0, 6.283); c.fill(); }
        } else if (biome === 'zitadelle') {
          if (r < 0.06) { c.fillStyle = '#7b8798'; c.fillRect(px - 0.18, py - 0.12, 0.36, 0.24); c.strokeStyle = '#4c5667'; c.lineWidth = 0.03; c.beginPath(); for (let k = -1; k <= 1; k++) { c.moveTo(px - 0.13, py + k * 0.06); c.lineTo(px + 0.13, py + k * 0.06); } c.stroke(); }
          else if (r < 0.1) { c.fillStyle = P.deco[(H2(x, y, 95) * 2) | 0]; c.globalAlpha = 0.8; c.fillRect(x + 0.05, y + 0.48, 0.9, 0.04); c.globalAlpha = 1; }
        }
      }
      // 7) Felsen (erhöht) – Schatten, Seitenflächen, Oberseiten
      c.fillStyle = 'rgba(0,0,0,0.16)';
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        if (ter[y * w + x] !== T.ROCK) continue;
        if (at(x + 1, y) !== T.ROCK && x + 1 < w) c.fillRect(x + 1, y - RH + 0.2, 0.28, 1);
      }
      for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
        if (ter[y * w + x] !== T.ROCK) continue;
        const top = y - RH;
        const dn = at(x, y + 1) === T.ROCK && y + 1 < h;
        c.fillStyle = H2(x, y, 100) > 0.5 ? P.rockTop : P.rockTop2;
        c.fillRect(x - 0.01, top - 0.01, 1.02, 1.02);
        if (!dn) {
          const g = c.createLinearGradient(0, top + 1, 0, top + 1 + RH);
          g.addColorStop(0, P.rockSide); g.addColorStop(1, P.rockDark);
          c.fillStyle = g; c.fillRect(x - 0.01, top + 1, 1.02, RH + 0.01);
          c.strokeStyle = 'rgba(0,0,0,0.25)'; c.lineWidth = 0.03;
          c.beginPath(); c.moveTo(x + 0.35, top + 1.02); c.lineTo(x + 0.3, top + 1 + RH); c.moveTo(x + 0.72, top + 1.02); c.lineTo(x + 0.76, top + 1 + RH * 0.8); c.stroke();
        }
        c.strokeStyle = 'rgba(255,255,255,0.28)'; c.lineWidth = 0.05;
        c.beginPath();
        if (at(x, y - 1) !== T.ROCK) { c.moveTo(x, top + 0.03); c.lineTo(x + 1, top + 0.03); }
        if (at(x - 1, y) !== T.ROCK) { c.moveTo(x + 0.03, top); c.lineTo(x + 0.03, top + 1); }
        c.stroke();
        c.strokeStyle = 'rgba(0,0,0,0.22)'; c.lineWidth = 0.04;
        c.beginPath();
        if (at(x + 1, y) !== T.ROCK) { c.moveTo(x + 0.98, top); c.lineTo(x + 0.98, top + 1); }
        c.stroke();
        const r = H2(x, y, 101);
        if (r < 0.35) { c.strokeStyle = 'rgba(0,0,0,0.18)'; c.lineWidth = 0.035; c.beginPath(); c.moveTo(x + 0.2 + r, top + 0.25); c.lineTo(x + 0.45 + r * 0.5, top + 0.5); c.lineTo(x + 0.4 + r, top + 0.75); c.stroke(); }
        if (r > 0.7) { c.fillStyle = 'rgba(255,255,255,0.12)'; c.beginPath(); c.arc(x + 0.5, top + 0.45, 0.22, 0, 6.283); c.fill(); }
      }
    }

    /* ------------------------------- Effekte ------------------------------- */
    addEvents(evs, myTeam) {
      const W = this.world;
      if (!W) return;
      for (const e of evs) {
        switch (e[0]) {
          case 'f': {
            const wt = SO.WEAPON_LIST[e[6]], dur = Math.max(0.04, e[7] || 0.1);
            this.tracers.push({ x: e[2], y: e[3], tx: e[4], ty: e[5], w: wt, t0: this.time, dur, src: e[1] });
            if (wt !== 'emp') this._flash(e[2], e[3], e[4], e[5], wt);
            break;
          }
          case 'h': {
            const wt = SO.WEAPON_LIST[e[3]];
            if (wt === 'rail') { this._sparks(e[1], e[2], 10, '#9ff6ff'); this._decal(e[1], e[2], 0.25); }
            else this._explode(e[1], e[2], wt === 'cannon' ? 0.7 : 0.55);
            break;
          }
          case 'x': this._explode(e[1], e[2], [0.35, 1.0, 1.5, 2.6][e[3]] || 0.5, e[3] === 0); break;
          case 'c': {
            const s = W.sectors[e[1]];
            if (s && s.flag) {
              this.rings.push({ x: s.flag.x, y: s.flag.y, t0: this.time, dur: 1.2, r: 3.2, color: tc(e[2]), w: 0.12 });
              this.floaters.push({ x: s.flag.x, y: s.flag.y - 1.4, text: 'Sektor ' + e[1], color: tc(e[2]), t0: this.time, dur: 1.8 });
            }
            break;
          }
          case 'd': { const u = W.unitById && W.unitById.get(e[1]); if (u) { this.floaters.push({ x: u.x, y: u.y - 0.9, text: 'Fahrer ✕', color: '#ffd24a', t0: this.time, dur: 1.6 }); this._sparks(u.x, u.y, 6, '#ffe9a6'); } break; }
          case 'k': { const u = W.unitById && W.unitById.get(e[1]); if (u) { this.rings.push({ x: u.x, y: u.y, t0: this.time, dur: 0.8, r: 1.4, color: tc(e[2]), w: 0.1 }); this.floaters.push({ x: u.x, y: u.y - 0.9, text: 'Gekapert!', color: tc(e[2]), t0: this.time, dur: 1.6 }); } break; }
          case 'b': {
            const br = W.bridges[e[1]];
            if (br) {
              for (const t of br.tiles) {
                const x = t % W.w + 0.5, y = ((t / W.w) | 0) + 0.5;
                if (e[2] === 0) { this._splash(x, y); } else this._sparkle(x, y, '#ffe27a');
              }
              this.invalidateTerrain();
            }
            break;
          }
          case 'r': { const ba = W.barriers[e[1]]; if (ba) { this._debris(ba.x + 0.5, ba.y + 0.5, 12, this.pal.rockTop); } this.invalidateTerrain(); break; }
          case 'e':
            this.rings.push({ x: e[1], y: e[2], t0: this.time, dur: 0.6, r: 1.8, color: '#5fd0ff', w: 0.14 });
            this._sparks(e[1], e[2], 14, '#8fe3ff');
            break;
          case 'j': { const u = W.unitById && W.unitById.get(e[1]); if (u) { this._dust(u.x, u.y, 8); } break; }
          case 'p': this._sparkle(e[1], e[2], '#8dffb0'); break;
          case 's': { const u = W.unitById && W.unitById.get(e[1]); if (u) this.rings.push({ x: u.x, y: u.y, t0: this.time, dur: 0.5, r: 0.9, color: tc(e[2]), w: 0.06 }); break; }
          case 't': if (e[2] === 1) { const b = W.buildings[e[1]]; if (b) this._sparkle(b.cx, b.cy, '#8dffb0'); } break;
        }
      }
    }
    _p(o) { if (this.parts.length < (this.quality === 'high' ? 900 : 350)) this.parts.push(o); }
    _flash(x, y, tx, ty, wt) {
      const a = Math.atan2(ty - y, tx - x);
      const big = wt === 'cannon' || wt === 'rail' || wt === 'rocket';
      this._p({ k: 'flash', x: x + Math.cos(a) * 0.35, y: y + Math.sin(a) * 0.35, a, t0: this.time, dur: big ? 0.12 : 0.06, s: big ? 0.55 : 0.28, color: wt === 'rail' ? '#bffaff' : '#ffe9a0' });
      if (wt === 'cannon') for (let k = 0; k < 3; k++) this._p({ k: 'smoke', x: x + Math.cos(a) * 0.5, y: y + Math.sin(a) * 0.5, vx: Math.cos(a) * 0.6 + (Math.random() - 0.5) * 0.4, vy: Math.sin(a) * 0.6 + (Math.random() - 0.5) * 0.4, t0: this.time, dur: 0.7, s: 0.25, g: 0.75 });
    }
    _explode(x, y, size, small) {
      const n = small ? 5 : Math.round(8 + size * 10);
      if (!small) {
        this._p({ k: 'boom', x, y, t0: this.time, dur: 0.35 + size * 0.15, s: size });
        this._decal(x, y, size * 0.7);
        this._debris(x, y, Math.round(size * 6), '#3b3b3b');
      }
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.283, sp = (0.4 + Math.random()) * size * 1.6;
        this._p({ k: small ? 'dust' : 'fire', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t0: this.time, dur: 0.3 + Math.random() * 0.4, s: size * (0.25 + Math.random() * 0.3) });
      }
      for (let i = 0; i < (small ? 2 : 4 + size * 3); i++) {
        const a = Math.random() * 6.283;
        this._p({ k: 'smoke', x: x + Math.cos(a) * 0.2, y: y + Math.sin(a) * 0.2, vx: Math.cos(a) * 0.3, vy: Math.sin(a) * 0.3 - 0.3, t0: this.time + Math.random() * 0.2, dur: 1.2 + Math.random() * 1.2, s: size * 0.4, g: small ? 0.8 : 0.35 });
      }
    }
    _sparks(x, y, n, color) {
      for (let i = 0; i < n; i++) { const a = Math.random() * 6.283, sp = 2 + Math.random() * 3; this._p({ k: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t0: this.time, dur: 0.25 + Math.random() * 0.25, color }); }
    }
    _sparkle(x, y, color) {
      for (let i = 0; i < 3; i++) this._p({ k: 'plus', x: x + (Math.random() - 0.5) * 0.8, y: y + (Math.random() - 0.5) * 0.6, vx: 0, vy: -0.8, t0: this.time + i * 0.08, dur: 0.7, color });
    }
    _dust(x, y, n) { for (let i = 0; i < n; i++) { const a = Math.random() * 6.283; this._p({ k: 'dust', x, y, vx: Math.cos(a) * 1.2, vy: Math.sin(a) * 1.2, t0: this.time, dur: 0.5, s: 0.25 }); } }
    _debris(x, y, n, color) {
      for (let i = 0; i < n; i++) { const a = Math.random() * 6.283, sp = 1 + Math.random() * 2.5; this._p({ k: 'debris', x, y, z: 0, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, vz: 2 + Math.random() * 3, t0: this.time, dur: 0.9, color, r: Math.random() * 6 }); }
    }
    _splash(x, y) { for (let i = 0; i < 4; i++) { const a = Math.random() * 6.283; this._p({ k: 'drop', x, y, z: 0, vx: Math.cos(a) * 1.2, vy: Math.sin(a) * 1.2, vz: 3 + Math.random() * 2, t0: this.time, dur: 0.8 }); } this.rings.push({ x, y, t0: this.time, dur: 0.7, r: 0.9, color: '#e9f8ff', w: 0.06 }); }
    _decal(x, y, r) { this.decals.push({ x, y, r: r * (0.8 + Math.random() * 0.4), t0: this.time, rot: Math.random() * 3 }); if (this.decals.length > 70) this.decals.shift(); }
    addMarker(x, y, kind) { this.markers.push({ x, y, kind: kind || 'move', t0: this.time }); if (this.markers.length > 12) this.markers.shift(); }
    addPing(x, y, team, label) { this.pings.push({ x, y, team, label: label || '', t0: this.time }); if (this.pings.length > 8) this.pings.shift(); }

    update(dt) {
      this.time += dt;
      const now = this.time;
      // Raketen-Rauchspur
      for (const tr of this.tracers) {
        if (tr.w !== 'rocket' || this.quality !== 'high') continue;
        const p = (now - tr.t0) / tr.dur;
        if (p < 0 || p > 1) continue;
        if (Math.random() < 0.6) this._p({ k: 'smoke', x: tr.x + (tr.tx - tr.x) * p, y: tr.y + (tr.ty - tr.y) * p, vx: 0, vy: -0.15, t0: now, dur: 0.6, s: 0.14, g: 0.85 });
      }
      this.tracers = this.tracers.filter(t => now - t.t0 < t.dur + (t.w === 'rail' ? 0.18 : 0));
      let j = 0;
      for (const p of this.parts) {
        if (now - p.t0 > p.dur) continue;
        if (now >= p.t0) {
          if (p.vx !== undefined) { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.94; p.vy *= 0.94; }
          if (p.vz !== undefined) { p.z += p.vz * dt; p.vz -= 12 * dt; if (p.z < 0) { p.z = 0; p.vz *= -0.3; p.vx *= 0.6; p.vy *= 0.6; } }
        }
        this.parts[j++] = p;
      }
      this.parts.length = j;
      this.rings = this.rings.filter(r => now - r.t0 < r.dur);
      this.floaters = this.floaters.filter(f => now - f.t0 < f.dur);
      this.markers = this.markers.filter(m => now - m.t0 < 0.9);
      this.pings = this.pings.filter(p => now - p.t0 < 4);
      this.decals = this.decals.filter(d => now - d.t0 < 25);
    }

    /* =============================== Zeichnen =============================== */
    draw(alpha, o) {
      o = o || {};
      const W = this.world, ctx = this.ctx, dpr = this.dpr, cam = this.cam;
      this.frame = (this.frame || 0) + 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = this.pal ? this.pal.bg : '#14202c';
      ctx.fillRect(0, 0, this.cv.width, this.cv.height);
      if (!W) return;
      if ((W.terrainVersion || 0) !== this._tv) this._prepStatic();
      const z = cam.zoom;
      const ox = this.W / 2 - cam.x * z, oy = this.H / 2 - cam.y * z;
      // Chunk-Auflösung (quantisiert, verzögert beim Zoomen)
      let desired = U.clamp(z * dpr, 6, 84);
      desired = Math.pow(2, Math.round(Math.log2(desired) * 3) / 3);
      if (!this.chunkScale) this.chunkScale = desired;
      if (desired !== this.chunkScale && performance.now() - this.lastZoomChange > 220) this.chunkScale = desired;
      const scale = this.chunkScale;
      this._renders = this.chunks.size ? 6 : 96;
      this._anyChunk = this.chunks.size > 0;
      const vx0 = cam.x - this.W / 2 / z - 1, vx1 = cam.x + this.W / 2 / z + 1;
      const vy0 = cam.y - this.H / 2 / z - 1, vy1 = cam.y + this.H / 2 / z + 1.5;
      this.view = { x0: vx0, x1: vx1, y0: vy0, y1: vy1 };
      const cx0 = Math.max(0, Math.floor(vx0 / CH)), cx1 = Math.min(Math.ceil(W.w / CH) - 1, Math.floor(vx1 / CH));
      const cy0 = Math.max(0, Math.floor(vy0 / CH)), cy1 = Math.min(Math.ceil(W.h / CH) - 1, Math.floor(vy1 / CH));
      ctx.imageSmoothingEnabled = true;
      // nahe Chunks zuerst
      const order = [];
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) order.push([cx, cy, Math.hypot((cx + 0.5) * CH - cam.x, (cy + 0.5) * CH - cam.y)]);
      order.sort((a, b) => a[2] - b[2]);
      for (const [cx, cy] of order) {
        const ch = this._chunk(cx, cy, scale);
        if (!ch) continue;
        const sx = (ox + cx * CH * z) * dpr, sy = (oy + cy * CH * z) * dpr, sz = CH * z * dpr;
        ctx.drawImage(ch.cv, Math.floor(sx), Math.floor(sy), Math.ceil(sz) + 1, Math.ceil(sz) + 1);
      }
      // ---- ab hier Welt-Koordinaten (1 Einheit = 1 Tile)
      ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * ox, dpr * oy);
      this.px = 1 / z; // 1 CSS-Pixel in Tiles
      this._waterShimmer(ctx);
      this._territory(ctx, o);
      this._drawDecals(ctx);
      this._drawFlags(ctx, o);
      this._drawBarriers(ctx);
      // Gebäude & Einheiten tiefensortiert
      const items = [];
      for (const b of W.buildings) if (b.x + b.w >= vx0 && b.x <= vx1 && b.y + b.h >= vy0 && b.y - 1.5 <= vy1) items.push({ y: b.y + b.h - 0.2, b });
      const myTeam = o.myTeam === undefined ? 0 : o.myTeam;
      for (const u of W.units) {
        if (u.dead || u.boarded) continue;
        const x = u.px + (u.x - u.px) * alpha, y = u.py + (u.y - u.py) * alpha;
        if (x < vx0 - 1 || x > vx1 + 1 || y < vy0 - 1 || y > vy1 + 2) continue;
        if (u.cloaked && u.team !== myTeam && !(u.det & (1 << myTeam)) && !o.revealAll) continue;
        items.push({ y, u, x });
      }
      items.sort((a, b) => a.y - b.y);
      for (const it of items) if (it.b) this._shadowBuilding(ctx, it.b);
      for (const it of items) {
        if (it.b) this._drawBuilding(ctx, it.b, o);
        else this._drawUnit(ctx, it.u, it.x, it.y, alpha, o, myTeam);
      }
      this._drawProjectiles(ctx);
      this._drawParticles(ctx);
      this._drawRings(ctx);
      this._drawMarkers(ctx, o);
      if (o.editorOverlay) o.editorOverlay(ctx, this);
      // ---- Bildschirm-Koordinaten
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this._drawFloaters(ctx);
      this._drawPings(ctx);
      if (o.box) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]); ctx.fillStyle = 'rgba(255,255,255,0.08)'; const b = o.box; ctx.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); ctx.setLineDash([]); }
      if (o.lasso && o.lasso.length > 1) {
        ctx.beginPath(); ctx.moveTo(o.lasso[0][0], o.lasso[0][1]);
        for (const p of o.lasso) ctx.lineTo(p[0], p[1]);
        ctx.closePath(); ctx.fillStyle = 'rgba(120,220,255,0.12)'; ctx.fill();
        ctx.strokeStyle = '#8fe6ff'; ctx.lineWidth = 2; ctx.setLineDash([7, 5]); ctx.stroke(); ctx.setLineDash([]);
      }
    }

    _waterShimmer(ctx) {
      if (this.cam.zoom < 13 || this.quality !== 'high') return;
      const W = this.world, v = this.view, ter = W.terrain, w = W.w;
      const x0 = Math.max(0, v.x0 | 0), x1 = Math.min(W.w - 1, v.x1 | 0), y0 = Math.max(0, v.y0 | 0), y1 = Math.min(W.h - 1, v.y1 | 0);
      const t = this.time;
      ctx.strokeStyle = 'rgba(255,255,255,0.32)';
      ctx.lineWidth = 0.05; ctx.lineCap = 'round';
      ctx.beginPath();
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const tt = ter[y * w + x];
        if (tt !== T.WATER && tt !== T.BROKEN) continue;
        const h = U.hash2(x, y, 7);
        if (h > 0.45) continue;
        const ph = t * 1.4 + h * 20;
        const a = (Math.sin(ph) + 1) * 0.5;
        if (a < 0.35) continue;
        const px = x + 0.15 + h * 1.3, py = y + 0.3 + ((h * 7) % 1) * 0.5 + Math.sin(ph * 0.5) * 0.06;
        ctx.moveTo(px, py); ctx.quadraticCurveTo(px + 0.15, py - 0.07 * a, px + 0.3, py);
      }
      ctx.stroke();
    }

    _territory(ctx, o) {
      const W = this.world;
      const sv = (W.sectorVersion || 0) + ':' + (W.terrainVersion || 0);
      if (this._sv !== sv) this._buildSectorPaths();
      const pulse = 0.5 + Math.sin(this.time * 2.2) * 0.5;
      for (const s of W.sectorList || []) {
        const p = this.secPaths[s.id];
        if (!p) continue;
        if (s.team >= 0) {
          ctx.fillStyle = SO.TEAMS[s.team].glow + (o.editor ? 0.12 : 0.1) + ')';
          ctx.fill(p.fill);
        } else if (o.editor) {
          ctx.fillStyle = 'hsla(' + (s.id * 47 % 360) + ',70%,60%,0.16)';
          ctx.fill(p.fill);
        }
      }
      for (const s of W.sectorList || []) {
        const p = this.secPaths[s.id];
        if (!p) continue;
        if (s.team >= 0) {
          ctx.strokeStyle = SO.TEAMS[s.team].glow + (0.35 + pulse * 0.15) + ')';
          ctx.lineWidth = Math.max(0.12, 5 * this.px);
          ctx.stroke(p.edge);
          ctx.strokeStyle = SO.TEAMS[s.team].light;
          ctx.lineWidth = Math.max(0.04, 1.6 * this.px);
          ctx.stroke(p.edge);
        } else {
          ctx.strokeStyle = o.editor ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.45)';
          ctx.lineWidth = Math.max(0.035, 1.2 * this.px);
          ctx.setLineDash([0.22, 0.16]);
          ctx.stroke(p.edge);
          ctx.setLineDash([]);
        }
      }
    }
    _buildSectorPaths() {
      const W = this.world, w = W.w, h = W.h, so = W.sectorOf;
      this._sv = (W.sectorVersion || 0) + ':' + (W.terrainVersion || 0);
      this.secPaths = {};
      const mk = id => (this.secPaths[id] = this.secPaths[id] || { fill: new Path2D(), edge: new Path2D() });
      for (let y = 0; y < h; y++) {
        let run = -1, rs = 0;
        for (let x = 0; x <= w; x++) {
          const s = x < w ? so[y * w + x] : -1;
          if (s !== run) { if (run > 0) mk(run).fill.rect(rs, y, x - rs, 1); run = s; rs = x; }
        }
      }
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const s = so[y * w + x];
        if (!s) continue;
        const p = mk(s).edge;
        if (x < w - 1 && so[y * w + x + 1] !== s) { p.moveTo(x + 1, y); p.lineTo(x + 1, y + 1); }
        if (x > 0 && so[y * w + x - 1] !== s) { p.moveTo(x, y); p.lineTo(x, y + 1); }
        if (y < h - 1 && so[(y + 1) * w + x] !== s) { p.moveTo(x, y + 1); p.lineTo(x + 1, y + 1); }
        if (y > 0 && so[(y - 1) * w + x] !== s) { p.moveTo(x, y); p.lineTo(x + 1, y); }
      }
    }

    _drawDecals(ctx) {
      for (const d of this.decals) {
        const a = Math.max(0, 1 - (this.time - d.t0) / 25) * 0.4;
        ctx.fillStyle = 'rgba(30,24,20,' + a + ')';
        ctx.beginPath(); ctx.ellipse(d.x, d.y, d.r, d.r * 0.7, d.rot, 0, 6.283); ctx.fill();
      }
    }

    _drawFlags(ctx, o) {
      const W = this.world, v = this.view;
      for (const s of W.sectorList || []) {
        if (!s.flag || s.isHQ) continue;
        const { x, y } = s.flag;
        if (x < v.x0 || x > v.x1 || y < v.y0 || y > v.y1 + 1) continue;
        this._flag(ctx, x, y, s.team, s.id, o);
      }
      for (const f of W.hqFlags || []) {
        const b = W.buildings[f.b];
        if (b && b.alive) this._flag(ctx, f.x, f.y, f.team, '★', o, true);
      }
    }
    _flag(ctx, x, y, team, label, o, special) {
      const col = tc(team), light = tc(team, 'light');
      ctx.strokeStyle = team >= 0 ? SO.TEAMS[team].glow + '0.5)' : 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 0.05;
      ctx.setLineDash([0.15, 0.12]);
      ctx.beginPath(); ctx.ellipse(x, y, SO.C.FLAG_RADIUS, SO.C.FLAG_RADIUS * 0.75, 0, 0, 6.283); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath(); ctx.ellipse(x + 0.18, y + 0.04, 0.3, 0.12, 0, 0, 6.283); ctx.fill();
      ctx.fillStyle = '#4a4f57';
      ctx.beginPath(); ctx.ellipse(x, y, 0.22, 0.12, 0, 0, 6.283); ctx.fill();
      ctx.strokeStyle = '#e8edf2'; ctx.lineWidth = 0.06;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - 1.15); ctx.stroke();
      const t = this.time * 4 + x;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(x, y - 1.12);
      ctx.quadraticCurveTo(x + 0.3, y - 1.12 + Math.sin(t) * 0.06, x + 0.62, y - 1.0 + Math.sin(t + 1) * 0.05);
      ctx.quadraticCurveTo(x + 0.32, y - 0.86 + Math.sin(t + 2) * 0.05, x, y - 0.74);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = team >= 0 ? SO.TEAMS[team].dark : '#9b9488'; ctx.lineWidth = 0.025; ctx.stroke();
      if (this.cam.zoom >= 18) {
        ctx.fillStyle = team >= 0 ? light : '#5b554b';
        ctx.font = 'bold 0.26px system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = team >= 0 ? '#ffffff' : '#4a463e';
        ctx.fillText(String(label), x + 0.25, y - 0.95);
      }
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(x, y - 1.16, 0.06, 0, 6.283); ctx.fill();
    }

    _drawBarriers(ctx) {
      const W = this.world, P = this.pal;
      for (const b of W.barriers || []) {
        if (!b.alive) continue;
        const x = b.x, y = b.y;
        ctx.fillStyle = 'rgba(0,0,0,0.2)';
        ctx.beginPath(); ctx.ellipse(x + 0.62, y + 0.78, 0.5, 0.22, 0, 0, 6.283); ctx.fill();
        const shapes = [[0.3, 0.6, 0.3], [0.68, 0.62, 0.28], [0.5, 0.36, 0.3]];
        for (const [sx, sy, r] of shapes) {
          ctx.fillStyle = P.rockSide;
          ctx.beginPath(); ctx.arc(x + sx, y + sy + 0.06, r, 0, 6.283); ctx.fill();
          ctx.fillStyle = P.rockTop;
          ctx.beginPath(); ctx.arc(x + sx - 0.03, y + sy - 0.02, r * 0.85, 0, 6.283); ctx.fill();
        }
        ctx.strokeStyle = '#ffcf4a'; ctx.lineWidth = 0.05; ctx.setLineDash([0.1, 0.08]);
        ctx.strokeRect(x + 0.06, y + 0.06, 0.88, 0.88); ctx.setLineDash([]);
        if (b.hp < b.maxHp) this._bar(ctx, x + 0.5, y - 0.2, 0.8, b.hp / b.maxHp);
      }
    }

    /* ------------------------------ Gebäude ------------------------------ */
    _shadowBuilding(ctx, b) {
      const hgt = { hq: 1.1, barracks: 0.7, factory: 0.85, lab: 0.8, turret: 0.5 }[b.kind] || 0.6;
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.beginPath();
      ctx.moveTo(b.x + b.w - 0.1, b.y + 0.2 - hgt * 0.4);
      ctx.lineTo(b.x + b.w + hgt * 0.55, b.y + 0.2);
      ctx.lineTo(b.x + b.w + hgt * 0.55, b.y + b.h + 0.1);
      ctx.lineTo(b.x + 0.2, b.y + b.h + 0.1);
      ctx.lineTo(b.x + b.w - 0.1, b.y + b.h - 0.1);
      ctx.closePath(); ctx.fill();
    }
    _box(ctx, x, y, w, h, hgt, top, side, edge) {
      ctx.fillStyle = side;
      ctx.fillRect(x, y + h - hgt, w, hgt);
      ctx.fillStyle = top;
      ctx.fillRect(x, y - hgt, w, h);
      ctx.strokeStyle = edge || 'rgba(0,0,0,0.25)'; ctx.lineWidth = 0.035;
      ctx.strokeRect(x, y - hgt, w, h);
      ctx.beginPath(); ctx.moveTo(x, y + h - hgt); ctx.lineTo(x, y + h); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w, y + h - hgt); ctx.stroke();
    }
    _drawBuilding(ctx, b, o) {
      const team = b.team, col = tc(team), dark = tc(team, 'dark'), light = tc(team, 'light');
      const x = b.x, y = b.y, w = b.w, h = b.h;
      const sel = o.selBuilding === b.id;
      // Bodenplatte
      ctx.fillStyle = '#8b9299';
      ctx.fillRect(x + 0.04, y + 0.04, w - 0.08, h - 0.08);
      ctx.fillStyle = '#a9b0b7';
      ctx.fillRect(x + 0.1, y + 0.1, w - 0.2, h - 0.2);
      if (sel) {
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(0.05, 2 * this.px);
        ctx.setLineDash([0.2, 0.12]); ctx.lineDashOffset = -this.time * 0.6;
        ctx.strokeRect(x - 0.08, y - 0.08, w + 0.16, h + 0.16); ctx.setLineDash([]);
      }
      if (b.kind === 'turret') return this._drawTurret(ctx, b, o);
      if (!b.alive) {
        ctx.fillStyle = '#3d3a36';
        ctx.beginPath(); ctx.ellipse(b.cx, b.cy, w * 0.45, h * 0.38, 0, 0, 6.283); ctx.fill();
        if (Math.random() < 0.15) this._p({ k: 'smoke', x: b.cx + (Math.random() - 0.5) * w * 0.5, y: b.cy, vx: 0, vy: -0.4, t0: this.time, dur: 1.5, s: 0.4, g: 0.3 });
        return;
      }
      const m = 0.18;
      if (b.kind === 'hq') {
        this._box(ctx, x + m, y + m, w - 2 * m, h - 2 * m, 1.0, '#dfe4ea', '#9ea8b3');
        ctx.fillStyle = col;
        ctx.fillRect(x + m, y + h - m - 0.45, w - 2 * m, 0.18);
        ctx.fillStyle = dark;
        ctx.fillRect(x + m + 0.2, y + m - 1.0 + 0.2, w - 2 * m - 0.4, h - 2 * m - 0.4);
        ctx.fillStyle = light;
        ctx.beginPath();
        const cx = b.cx, cy = b.cy - 1.0;
        if (team === 0) { ctx.moveTo(cx, cy - 0.5); ctx.lineTo(cx + 0.42, cy - 0.25); ctx.lineTo(cx + 0.32, cy + 0.3); ctx.lineTo(cx, cy + 0.5); ctx.lineTo(cx - 0.32, cy + 0.3); ctx.lineTo(cx - 0.42, cy - 0.25); }
        else if (team === 1) { ctx.moveTo(cx - 0.45, cy - 0.4); ctx.lineTo(cx - 0.15, cy - 0.4); ctx.lineTo(cx, cy + 0.05); ctx.lineTo(cx + 0.15, cy - 0.4); ctx.lineTo(cx + 0.45, cy - 0.4); ctx.lineTo(cx, cy + 0.5); }
        else { ctx.arc(cx, cy, 0.4, 0, 6.283); }
        ctx.closePath(); ctx.fill();
        // Radar
        const ra = this.time * 1.5;
        ctx.strokeStyle = '#f0f4f8'; ctx.lineWidth = 0.07;
        ctx.beginPath(); ctx.moveTo(x + w - 0.5, y + 0.5 - 1.0); ctx.lineTo(x + w - 0.5 + Math.cos(ra) * 0.3, y + 0.5 - 1.0 + Math.sin(ra) * 0.15); ctx.stroke();
        ctx.fillStyle = '#ff5252'; ctx.beginPath(); ctx.arc(x + 0.45, y + 0.45 - 1.0, 0.06 + (Math.sin(this.time * 6) > 0 ? 0.02 : 0), 0, 6.283); ctx.fill();
        // Kanone
        this._gun(ctx, b.cx, b.cy - 1.05, b.paim !== undefined ? b.aim : b.aim, 0.75, 0.28, col, b.fireT > 0);
        this._bar(ctx, b.cx, y - 1.35, w * 0.9, b.hp / b.maxHp, team);
      } else if (b.kind === 'barracks') {
        this._box(ctx, x + m, y + m, w - 2 * m, h - 2 * m, 0.7, '#cfd6cf', '#8f9a90');
        ctx.fillStyle = col; ctx.fillRect(x + m, y + h - m - 0.7 + 0.05, w - 2 * m, 0.14);
        ctx.fillStyle = '#56606a'; ctx.fillRect(b.cx - 0.22, y + h - m - 0.42, 0.44, 0.42);
        ctx.fillStyle = dark;
        for (let k = 0; k < 3; k++) ctx.fillRect(x + m + 0.2 + k * 0.45, y + m - 0.7 + 0.25, 0.3, 0.9);
        this._kindIcon(ctx, b.cx, b.cy - 0.75, 'inf', light);
      } else if (b.kind === 'factory') {
        this._box(ctx, x + m, y + m, w - 2 * m, h - 2 * m, 0.85, '#d6d0c4', '#968f82');
        ctx.fillStyle = col; ctx.fillRect(x + m, y + h - m - 0.85 + 0.05, w - 2 * m, 0.14);
        ctx.fillStyle = '#4c535b'; ctx.fillRect(b.cx - 0.38, y + h - m - 0.55, 0.76, 0.55);
        ctx.strokeStyle = '#ffcf4a'; ctx.lineWidth = 0.05; ctx.beginPath();
        for (let k = 0; k < 4; k++) { ctx.moveTo(b.cx - 0.38 + k * 0.2, y + h - m - 0.55); ctx.lineTo(b.cx - 0.28 + k * 0.2, y + h - m - 0.45); }
        ctx.stroke();
        ctx.fillStyle = '#7a7f86'; ctx.fillRect(x + w - m - 0.42, y + m - 1.25, 0.24, 0.55);
        if (Math.random() < 0.04 && this.quality === 'high') this._p({ k: 'smoke', x: x + w - m - 0.3, y: y + m - 1.3, vx: 0.1, vy: -0.4, t0: this.time, dur: 1.8, s: 0.18, g: 0.85 });
        this._kindIcon(ctx, b.cx - 0.15, b.cy - 0.9, 'veh', light);
      } else if (b.kind === 'lab') {
        this._box(ctx, x + m, y + m, w - 2 * m, h - 2 * m, 0.6, '#e6ecf3', '#a1acb9');
        ctx.fillStyle = col; ctx.fillRect(x + m, y + h - m - 0.6 + 0.05, w - 2 * m, 0.12);
        const glow = 0.5 + Math.sin(this.time * 3) * 0.2;
        const g = ctx.createRadialGradient(b.cx - 0.12, b.cy - 0.85, 0.05, b.cx, b.cy - 0.7, 0.6);
        g.addColorStop(0, '#ffffff'); g.addColorStop(0.5, 'rgba(90,230,255,' + (0.7 + glow * 0.3) + ')'); g.addColorStop(1, 'rgba(30,140,200,0.9)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(b.cx, b.cy - 0.62, 0.52, Math.PI, 0); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = light; ctx.lineWidth = 0.04; ctx.beginPath(); ctx.arc(b.cx, b.cy - 0.62, 0.52, Math.PI, 0); ctx.stroke();
      }
      // Produktionsanzeige (eigenes Team)
      if (b.prod && team >= 0 && (team === o.myTeam || o.showAllProd)) {
        const def = SO.UNITS[b.prod.type];
        const frac = Math.min(1, b.prod.t / def.build);
        ctx.fillStyle = 'rgba(10,16,24,0.7)';
        ctx.fillRect(x + 0.15, y + h + 0.05, w - 0.3, 0.16);
        ctx.fillStyle = b.prod.blocked ? '#ff6b6b' : col;
        ctx.fillRect(x + 0.17, y + h + 0.07, (w - 0.34) * frac, 0.12);
        if (sel && b.rally) {
          ctx.strokeStyle = light; ctx.lineWidth = 0.05; ctx.setLineDash([0.18, 0.12]);
          ctx.beginPath(); ctx.moveTo(b.cx, b.cy); ctx.lineTo(b.rally.x, b.rally.y); ctx.stroke(); ctx.setLineDash([]);
          ctx.fillStyle = col; ctx.beginPath(); ctx.arc(b.rally.x, b.rally.y, 0.2, 0, 6.283); ctx.fill();
        }
      }
      if (b.stun > 0) this._zap(ctx, b.cx, b.cy - 0.5, 0.8);
    }
    _kindIcon(ctx, x, y, k, color) {
      ctx.fillStyle = color; ctx.globalAlpha = 0.9;
      if (k === 'inf') { ctx.beginPath(); ctx.arc(x, y - 0.14, 0.1, 0, 6.283); ctx.fill(); ctx.fillRect(x - 0.12, y - 0.02, 0.24, 0.22); }
      else { ctx.fillRect(x - 0.22, y - 0.08, 0.44, 0.2); ctx.beginPath(); ctx.arc(x, y - 0.1, 0.1, 0, 6.283); ctx.fill(); ctx.fillRect(x, y - 0.13, 0.28, 0.05); }
      ctx.globalAlpha = 1;
    }
    _drawTurret(ctx, b, o) {
      const x = b.cx, y = b.cy;
      if (!b.alive) {
        ctx.fillStyle = '#4b4742'; ctx.beginPath(); ctx.ellipse(x, y, 0.42, 0.3, 0, 0, 6.283); ctx.fill();
        ctx.strokeStyle = '#2c2a27'; ctx.lineWidth = 0.08; ctx.beginPath(); ctx.moveTo(x - 0.1, y - 0.1); ctx.lineTo(x + 0.35, y + 0.15); ctx.stroke();
        if (b.repair > 0) this._bar(ctx, x, y - 0.6, 0.8, b.repair, -2);
        if (Math.random() < 0.05) this._p({ k: 'smoke', x, y, vx: 0, vy: -0.3, t0: this.time, dur: 1.4, s: 0.2, g: 0.4 });
        return;
      }
      const col = tc(b.team);
      ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.beginPath(); ctx.ellipse(x + 0.12, y + 0.12, 0.45, 0.32, 0, 0, 6.283); ctx.fill();
      ctx.fillStyle = '#6e767f'; ctx.beginPath(); ctx.arc(x, y, 0.42, 0, 6.283); ctx.fill();
      ctx.fillStyle = '#9aa3ad'; ctx.beginPath(); ctx.arc(x, y - 0.12, 0.38, 0, 6.283); ctx.fill();
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y - 0.12, 0.24, 0, 6.283); ctx.fill();
      this._gun(ctx, x, y - 0.14, b.aim, 0.55, 0.2, col, b.fireT > 0);
      if (b.team < 0 && this.cam.zoom >= 16) {
        ctx.fillStyle = 'rgba(20,20,20,0.6)'; ctx.font = 'bold 0.22px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('inaktiv', x, y + 0.58);
      }
      if (b.hp < b.maxHp) this._bar(ctx, x, y - 0.68, 0.8, b.hp / b.maxHp, b.team);
      if (b.stun > 0) this._zap(ctx, x, y - 0.1, 0.5);
    }
    _gun(ctx, x, y, a, len, r, col, firing) {
      ctx.save();
      ctx.translate(x, y); ctx.rotate(a);
      ctx.fillStyle = '#3d434b';
      ctx.fillRect(0, -0.055, len, 0.11);
      ctx.fillStyle = '#5c636c'; ctx.fillRect(len - 0.12, -0.07, 0.12, 0.14);
      ctx.fillStyle = '#d7dde3'; ctx.beginPath(); ctx.arc(0, 0, r, 0, 6.283); ctx.fill();
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(0, 0, r * 0.6, 0, 6.283); ctx.fill();
      ctx.restore();
    }
    _bar(ctx, x, y, w, f, team) {
      f = U.clamp(f, 0, 1);
      ctx.fillStyle = 'rgba(8,12,18,0.75)';
      ctx.fillRect(x - w / 2 - 0.02, y - 0.02, w + 0.04, 0.13);
      ctx.fillStyle = team === -2 ? '#7fe3ff' : f > 0.6 ? '#5fe37a' : f > 0.3 ? '#ffd24a' : '#ff5a5a';
      ctx.fillRect(x - w / 2, y, w * f, 0.09);
    }
    _zap(ctx, x, y, r) {
      ctx.strokeStyle = 'rgba(140,230,255,0.9)'; ctx.lineWidth = 0.04;
      ctx.beginPath();
      for (let k = 0; k < 3; k++) {
        let a = Math.random() * 6.283, px = x + Math.cos(a) * r * 0.3, py = y + Math.sin(a) * r * 0.3;
        ctx.moveTo(px, py);
        for (let s = 0; s < 3; s++) { a += (Math.random() - 0.5) * 1.5; px += Math.cos(a) * r * 0.25; py += Math.sin(a) * r * 0.25; ctx.lineTo(px, py); }
      }
      ctx.stroke();
    }

    /* ------------------------------ Einheiten ------------------------------ */
    _drawUnit(ctx, u, x, y, alpha, o, myTeam) {
      const d = u.def;
      const z = (u.pz || 0) + ((u.z || 0) - (u.pz || 0)) * alpha;
      const ang = u.pangle !== undefined ? U.angleLerp(u.pangle, u.angle, alpha) : u.angle;
      const aim = u.paim !== undefined ? U.angleLerp(u.paim, u.aim, alpha) : u.aim;
      const sel = o.selection && o.selection.has(u.id);
      const team = u.crew === false ? -1 : u.team;
      const yy = y - z * 0.8;
      // Schatten
      ctx.fillStyle = 'rgba(0,0,0,' + (0.28 - Math.min(0.15, z * 0.08)) + ')';
      ctx.beginPath(); ctx.ellipse(x + 0.08 + z * 0.3, y + 0.1, d.radius * (1 + z * 0.1), d.radius * 0.55, 0, 0, 6.283); ctx.fill();
      if (d.shield && u.crew && team >= 0) {
        const r = d.shield.radius;
        ctx.strokeStyle = SO.TEAMS[team].glow + (0.18 + Math.sin(this.time * 2) * 0.05) + ')';
        ctx.lineWidth = 0.05; ctx.setLineDash([0.25, 0.2]); ctx.lineDashOffset = this.time * 0.4;
        ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = SO.TEAMS[team].glow + '0.05)'; ctx.fill();
      }
      if (sel) {
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(0.045, 1.8 * this.px);
        ctx.beginPath(); ctx.ellipse(x, y + 0.04, d.radius + 0.12, (d.radius + 0.12) * 0.7, 0, 0, 6.283); ctx.stroke();
        ctx.strokeStyle = 'rgba(120,255,170,0.6)'; ctx.lineWidth = Math.max(0.03, 1 * this.px);
        ctx.beginPath(); ctx.ellipse(x, y + 0.04, d.radius + 0.2, (d.radius + 0.2) * 0.7, 0, 0, 6.283); ctx.stroke();
      }
      let ga = 1;
      if (u.cloaked) ga = u.team === myTeam ? 0.42 + Math.sin(this.time * 5) * 0.08 : 0.55;
      ctx.globalAlpha = ga;
      if (d.cls === 'inf') this._drawInf(ctx, u, x, yy, ang, aim, team);
      else this._drawVeh(ctx, u, x, yy, ang, aim, team);
      ctx.globalAlpha = 1;
      if (u.shield && !d.shield) { ctx.strokeStyle = 'rgba(160,230,255,0.45)'; ctx.lineWidth = 0.03; ctx.beginPath(); ctx.arc(x, yy, d.radius + 0.1, 0, 6.283); ctx.stroke(); }
      if (u.stun > 0) this._zap(ctx, x, yy, d.radius * 2);
      if (u.team < 0) {
        if (this.cam.zoom >= 14) {
          ctx.fillStyle = 'rgba(20,24,30,0.75)'; ctx.fillRect(x - 0.32, yy - d.radius - 0.42, 0.64, 0.24);
          ctx.fillStyle = '#ffd24a'; ctx.font = 'bold 0.17px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('LEER', x, yy - d.radius - 0.3);
        }
      } else if (sel || u.hp < u.maxHp * 0.999) {
        this._bar(ctx, x, yy - d.radius - 0.28, d.cls === 'veh' ? 0.8 : 0.5, u.hp / u.maxHp, u.team);
      }
      if (u.cargoN > 0) {
        for (let k = 0; k < u.cargoN; k++) { ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(x - 0.16 + k * 0.16, yy + d.radius + 0.12, 0.05, 0, 6.283); ctx.fill(); }
      }
      if (d.jump && u.team === myTeam && sel && u.jumpCd > 0) {
        ctx.strokeStyle = 'rgba(255,200,80,0.8)'; ctx.lineWidth = 0.04;
        ctx.beginPath(); ctx.arc(x, yy, d.radius + 0.06, -Math.PI / 2, -Math.PI / 2 + 6.283 * (1 - u.jumpCd / d.jump.cd)); ctx.stroke();
      }
    }
    _drawInf(ctx, u, x, y, ang, aim, team) {
      const col = tc(team), dark = tc(team, 'dark'), light = tc(team, 'light');
      const k = u.type;
      const bob = u.moving ? Math.sin(this.time * 14 + u.id) * 0.03 : 0;
      ctx.save();
      ctx.translate(x, y + bob);
      // Jetpack-Flamme
      if (k === 'jetpack' && (u.z > 0.05 || u.jumping)) {
        ctx.fillStyle = 'rgba(255,170,60,0.9)';
        ctx.beginPath(); ctx.moveTo(-0.08, 0.1); ctx.lineTo(0, 0.45 + Math.random() * 0.15); ctx.lineTo(0.08, 0.1); ctx.fill();
      }
      ctx.rotate(ang);
      // Beine/Körper
      ctx.fillStyle = dark;
      ctx.beginPath(); ctx.ellipse(-0.02, 0, 0.13, 0.19, 0, 0, 6.283); ctx.fill();
      if (k === 'pioneer') { ctx.fillStyle = '#ffb02e'; ctx.fillRect(-0.2, -0.12, 0.12, 0.24); }
      if (k === 'jetpack') { ctx.fillStyle = '#c9d1db'; ctx.fillRect(-0.22, -0.15, 0.1, 0.12); ctx.fillRect(-0.22, 0.03, 0.1, 0.12); }
      if (k === 'emp') { ctx.fillStyle = '#4fd3ff'; ctx.beginPath(); ctx.arc(-0.16, 0, 0.07, 0, 6.283); ctx.fill(); }
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.ellipse(0, 0, 0.12, 0.16, 0, 0, 6.283); ctx.fill();
      ctx.restore();
      // Waffe in Zielrichtung
      ctx.save();
      ctx.translate(x, y + bob);
      ctx.rotate(aim);
      ctx.strokeStyle = '#2e3238'; ctx.lineCap = 'round';
      const wl = k === 'marksman' ? 0.42 : k === 'gunner' ? 0.32 : k === 'rocket' ? 0.34 : 0.26;
      ctx.lineWidth = k === 'gunner' ? 0.09 : k === 'rocket' ? 0.1 : 0.055;
      ctx.beginPath(); ctx.moveTo(0.02, 0.06); ctx.lineTo(0.02 + wl, 0.06); ctx.stroke();
      if (k === 'rocket') { ctx.fillStyle = '#5b6b3d'; ctx.fillRect(-0.06, -0.11, 0.38, 0.11); ctx.fillStyle = '#ff6b3d'; ctx.fillRect(0.3, -0.1, 0.05, 0.09); }
      if (k === 'marksman') { ctx.fillStyle = '#9fe8ff'; ctx.beginPath(); ctx.arc(0.18, 0.02, 0.03, 0, 6.283); ctx.fill(); }
      if (u.fireT > 0) { ctx.fillStyle = '#fff1b0'; ctx.beginPath(); ctx.arc(0.04 + wl, 0.06, 0.07, 0, 6.283); ctx.fill(); }
      ctx.restore();
      // Kopf/Helm
      ctx.fillStyle = '#f1d3b3';
      ctx.beginPath(); ctx.arc(x, y + bob - 0.02, 0.085, 0, 6.283); ctx.fill();
      ctx.fillStyle = k === 'pioneer' ? '#ffcf3a' : light;
      ctx.beginPath(); ctx.arc(x, y + bob - 0.04, 0.085, Math.PI * 1.05, Math.PI * 1.95); ctx.fill();
      if (k === 'gunner') { ctx.strokeStyle = dark; ctx.lineWidth = 0.03; ctx.beginPath(); ctx.arc(x, y + bob, 0.17, 0, 6.283); ctx.stroke(); }
    }
    _drawVeh(ctx, u, x, y, ang, aim, team) {
      const col = tc(team), dark = tc(team, 'dark'), light = tc(team, 'light');
      const k = u.type;
      ctx.save();
      ctx.translate(x, y);
      if (k === 'hover') {
        const hov = Math.sin(this.time * 4 + u.id) * 0.03;
        ctx.translate(0, hov - 0.06);
      }
      ctx.rotate(ang);
      const R = (rx, ry, rw, rh, c) => { ctx.fillStyle = c; ctx.fillRect(rx, ry, rw, rh); };
      if (k === 'buggy') {
        R(-0.3, -0.27, 0.16, 0.1, '#25282d'); R(0.14, -0.27, 0.16, 0.1, '#25282d'); R(-0.3, 0.17, 0.16, 0.1, '#25282d'); R(0.14, 0.17, 0.16, 0.1, '#25282d');
        ctx.fillStyle = col; this._rr(ctx, -0.32, -0.19, 0.64, 0.38, 0.1); ctx.fill();
        ctx.fillStyle = light; this._rr(ctx, -0.12, -0.13, 0.26, 0.26, 0.05); ctx.fill();
        ctx.strokeStyle = dark; ctx.lineWidth = 0.04; ctx.strokeRect(-0.16, -0.15, 0.3, 0.3);
      } else if (k === 'tank' || k === 'titan' || k === 'phantom') {
        const s = k === 'titan' ? 1.25 : 1;
        R(-0.46 * s, -0.36 * s, 0.92 * s, 0.14 * s, '#2a2e33'); R(-0.46 * s, 0.22 * s, 0.92 * s, 0.14 * s, '#2a2e33');
        ctx.strokeStyle = '#4a5058'; ctx.lineWidth = 0.025; ctx.beginPath();
        const off = (u.moving ? this.time * 2 : 0) % 0.12;
        for (let t = -0.44 * s + off; t < 0.46 * s; t += 0.12) { ctx.moveTo(t, -0.36 * s); ctx.lineTo(t, -0.22 * s); ctx.moveTo(t, 0.22 * s); ctx.lineTo(t, 0.36 * s); }
        ctx.stroke();
        ctx.fillStyle = k === 'phantom' ? dark : col;
        if (k === 'phantom') { ctx.beginPath(); ctx.moveTo(-0.44, -0.24); ctx.lineTo(0.36, -0.2); ctx.lineTo(0.5, 0); ctx.lineTo(0.36, 0.2); ctx.lineTo(-0.44, 0.24); ctx.closePath(); ctx.fill(); }
        else { this._rr(ctx, -0.44 * s, -0.25 * s, 0.88 * s, 0.5 * s, 0.07); ctx.fill(); }
        ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(-0.4 * s, -0.22 * s, 0.8 * s, 0.08 * s);
        if (k === 'titan') { ctx.fillStyle = dark; ctx.fillRect(-0.5, -0.12, 0.14, 0.24); }
      } else if (k === 'apc') {
        for (let i = 0; i < 3; i++) { R(-0.36 + i * 0.28, -0.3, 0.16, 0.08, '#25282d'); R(-0.36 + i * 0.28, 0.22, 0.16, 0.08, '#25282d'); }
        ctx.fillStyle = col; this._rr(ctx, -0.48, -0.24, 0.96, 0.48, 0.08); ctx.fill();
        ctx.fillStyle = dark; ctx.fillRect(-0.4, -0.16, 0.42, 0.32);
        ctx.fillStyle = light; ctx.fillRect(0.2, -0.18, 0.16, 0.36);
      } else if (k === 'hover') {
        ctx.fillStyle = 'rgba(120,230,255,0.35)';
        ctx.beginPath(); ctx.ellipse(0, 0, 0.5, 0.36, 0, 0, 6.283); ctx.fill();
        ctx.fillStyle = '#30353c'; ctx.beginPath(); ctx.ellipse(0, 0, 0.46, 0.32, 0, 0, 6.283); ctx.fill();
        ctx.fillStyle = col; ctx.beginPath(); ctx.ellipse(0.02, 0, 0.38, 0.25, 0, 0, 6.283); ctx.fill();
        ctx.fillStyle = light; ctx.beginPath(); ctx.ellipse(0.12, 0, 0.14, 0.1, 0, 0, 6.283); ctx.fill();
        ctx.fillStyle = '#9ff1ff'; ctx.fillRect(-0.44, -0.16, 0.08, 0.1); ctx.fillRect(-0.44, 0.06, 0.08, 0.1);
      } else if (k === 'drone') {
        ctx.fillStyle = '#2a2e33';
        ctx.beginPath(); for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; ctx.lineTo(Math.cos(a) * 0.56, Math.sin(a) * 0.48); } ctx.closePath(); ctx.fill();
        ctx.fillStyle = col;
        ctx.beginPath(); for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; ctx.lineTo(Math.cos(a) * 0.48, Math.sin(a) * 0.4); } ctx.closePath(); ctx.fill();
        ctx.fillStyle = light; ctx.beginPath(); ctx.arc(-0.06, 0, 0.18, 0, 6.283); ctx.fill();
        ctx.strokeStyle = dark; ctx.lineWidth = 0.04; ctx.beginPath(); ctx.arc(-0.06, 0, 0.12, 0, 6.283); ctx.stroke();
      }
      ctx.restore();
      // Turm / Waffe
      if (k === 'tank') this._gun(ctx, x, y, aim, 0.58, 0.2, col, u.fireT > 0);
      else if (k === 'titan') {
        ctx.save(); ctx.translate(x, y); ctx.rotate(aim);
        ctx.fillStyle = '#3d434b'; ctx.fillRect(0, -0.13, 0.78, 0.09); ctx.fillRect(0, 0.04, 0.78, 0.09);
        ctx.fillStyle = '#d7dde3'; this._rr(ctx, -0.26, -0.24, 0.5, 0.48, 0.08); ctx.fill();
        ctx.fillStyle = col; this._rr(ctx, -0.18, -0.16, 0.34, 0.32, 0.06); ctx.fill();
        ctx.restore();
      } else if (k === 'phantom') {
        ctx.save(); ctx.translate(x, y); ctx.rotate(aim);
        ctx.fillStyle = '#2f343b'; ctx.fillRect(-0.1, -0.05, 0.85, 0.1);
        ctx.fillStyle = 'rgba(100,240,255,' + (0.6 + Math.sin(this.time * 8) * 0.3) + ')';
        for (let i = 0; i < 3; i++) ctx.fillRect(0.2 + i * 0.16, -0.07, 0.05, 0.14);
        ctx.fillStyle = light; ctx.beginPath(); ctx.arc(-0.05, 0, 0.14, 0, 6.283); ctx.fill();
        ctx.restore();
      } else if (k === 'buggy' || k === 'apc' || k === 'hover') {
        ctx.save(); ctx.translate(x + (k === 'apc' ? Math.cos(ang) * 0.1 : 0), y + (k === 'apc' ? Math.sin(ang) * 0.1 : 0)); ctx.rotate(aim);
        ctx.fillStyle = '#2f343b'; ctx.fillRect(0, -0.035, 0.32, 0.07);
        ctx.fillStyle = '#5b626b'; ctx.beginPath(); ctx.arc(0, 0, 0.08, 0, 6.283); ctx.fill();
        if (u.fireT > 0) { ctx.fillStyle = '#fff1b0'; ctx.beginPath(); ctx.arc(0.36, 0, 0.07, 0, 6.283); ctx.fill(); }
        ctx.restore();
      } else if (k === 'drone') {
        for (let i = 0; i < 3; i++) {
          const a = this.time * 1.6 + i * 2.094 + u.id;
          const dx = x + Math.cos(a) * 0.8, dy = y + Math.sin(a) * 0.55 - 0.35;
          ctx.fillStyle = 'rgba(0,0,0,0.2)'; ctx.beginPath(); ctx.ellipse(dx + 0.15, dy + 0.45, 0.09, 0.05, 0, 0, 6.283); ctx.fill();
          ctx.fillStyle = light; ctx.beginPath(); ctx.arc(dx, dy, 0.075, 0, 6.283); ctx.fill();
          ctx.strokeStyle = dark; ctx.lineWidth = 0.02; ctx.beginPath(); ctx.moveTo(dx - 0.12, dy); ctx.lineTo(dx + 0.12, dy); ctx.stroke();
        }
      }
    }
    _rr(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
    }

    /* ----------------------- Projektile & Partikel ----------------------- */
    _drawProjectiles(ctx) {
      const now = this.time;
      for (const t of this.tracers) {
        const p = (now - t.t0) / t.dur;
        const dx = t.tx - t.x, dy = t.ty - t.y, L = Math.hypot(dx, dy) || 1;
        const nx = dx / L, ny = dy / L;
        if (t.w === 'rail') {
          const a = Math.max(0, 1 - (now - t.t0) / (t.dur + 0.18));
          ctx.strokeStyle = 'rgba(120,245,255,' + a + ')'; ctx.lineWidth = 0.12 * a + 0.03;
          ctx.beginPath(); ctx.moveTo(t.x, t.y); ctx.lineTo(t.tx, t.ty); ctx.stroke();
          ctx.strokeStyle = 'rgba(255,255,255,' + a + ')'; ctx.lineWidth = 0.035;
          ctx.stroke();
          continue;
        }
        if (p < 0 || p > 1) continue;
        const cx = t.x + dx * p, cy = t.y + dy * p;
        if (t.w === 'bullet') {
          ctx.strokeStyle = 'rgba(255,232,140,0.95)'; ctx.lineWidth = 0.05;
          ctx.beginPath(); ctx.moveTo(cx - nx * 0.35, cy - ny * 0.35); ctx.lineTo(cx, cy); ctx.stroke();
        } else if (t.w === 'sniper') {
          ctx.strokeStyle = 'rgba(220,250,255,0.95)'; ctx.lineWidth = 0.04;
          ctx.beginPath(); ctx.moveTo(cx - nx * 0.9, cy - ny * 0.9); ctx.lineTo(cx, cy); ctx.stroke();
        } else if (t.w === 'rocket') {
          ctx.fillStyle = '#ffb347'; ctx.beginPath(); ctx.arc(cx, cy, 0.09, 0, 6.283); ctx.fill();
          ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(cx, cy, 0.04, 0, 6.283); ctx.fill();
        } else if (t.w === 'cannon') {
          ctx.fillStyle = 'rgba(255,210,120,0.5)'; ctx.beginPath(); ctx.arc(cx, cy, 0.13, 0, 6.283); ctx.fill();
          ctx.fillStyle = '#2b2b2b'; ctx.beginPath(); ctx.arc(cx, cy, 0.07, 0, 6.283); ctx.fill();
        } else if (t.w === 'emp') {
          const h = Math.sin(p * Math.PI) * 0.9;
          ctx.fillStyle = 'rgba(90,210,255,0.4)'; ctx.beginPath(); ctx.arc(cx, cy - h, 0.18, 0, 6.283); ctx.fill();
          ctx.fillStyle = '#c9f4ff'; ctx.beginPath(); ctx.arc(cx, cy - h, 0.08, 0, 6.283); ctx.fill();
        }
      }
    }
    _drawParticles(ctx) {
      const now = this.time;
      for (const p of this.parts) {
        if (now < p.t0) continue;
        const f = (now - p.t0) / p.dur, a = 1 - f;
        switch (p.k) {
          case 'flash':
            ctx.fillStyle = p.color; ctx.globalAlpha = a;
            ctx.beginPath(); ctx.arc(p.x, p.y, p.s * (0.6 + f * 0.6), 0, 6.283); ctx.fill();
            ctx.globalAlpha = 1; break;
          case 'boom': {
            const r = p.s * (0.4 + f * 1.1);
            const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
            g.addColorStop(0, 'rgba(255,255,220,' + a + ')'); g.addColorStop(0.35, 'rgba(255,190,80,' + a + ')'); g.addColorStop(0.75, 'rgba(255,90,40,' + a * 0.7 + ')'); g.addColorStop(1, 'rgba(120,40,20,0)');
            ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 6.283); ctx.fill();
            break;
          }
          case 'fire':
            ctx.fillStyle = 'rgba(255,' + Math.round(200 - f * 150) + ',60,' + a + ')';
            ctx.beginPath(); ctx.arc(p.x, p.y, p.s * (1 - f * 0.5), 0, 6.283); ctx.fill(); break;
          case 'smoke': {
            const gcol = Math.round(70 + (p.g || 0.5) * 120);
            ctx.fillStyle = 'rgba(' + gcol + ',' + gcol + ',' + gcol + ',' + a * 0.45 + ')';
            ctx.beginPath(); ctx.arc(p.x, p.y, p.s * (0.6 + f * 1.6), 0, 6.283); ctx.fill(); break;
          }
          case 'dust':
            ctx.fillStyle = 'rgba(210,195,160,' + a * 0.5 + ')';
            ctx.beginPath(); ctx.arc(p.x, p.y, (p.s || 0.2) * (0.5 + f), 0, 6.283); ctx.fill(); break;
          case 'spark':
            ctx.strokeStyle = p.color; ctx.globalAlpha = a; ctx.lineWidth = 0.035;
            ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.04, p.y - p.vy * 0.04); ctx.stroke(); ctx.globalAlpha = 1; break;
          case 'plus':
            ctx.strokeStyle = p.color; ctx.globalAlpha = a; ctx.lineWidth = 0.05;
            ctx.beginPath(); ctx.moveTo(p.x - 0.08, p.y); ctx.lineTo(p.x + 0.08, p.y); ctx.moveTo(p.x, p.y - 0.08); ctx.lineTo(p.x, p.y + 0.08); ctx.stroke(); ctx.globalAlpha = 1; break;
          case 'debris':
            ctx.fillStyle = p.color; ctx.globalAlpha = Math.min(1, a * 2);
            ctx.save(); ctx.translate(p.x, p.y - p.z * 0.3); ctx.rotate(p.r + f * 8); ctx.fillRect(-0.05, -0.04, 0.1, 0.08); ctx.restore(); ctx.globalAlpha = 1; break;
          case 'drop':
            ctx.fillStyle = 'rgba(230,248,255,' + a + ')'; ctx.beginPath(); ctx.arc(p.x, p.y - p.z * 0.3, 0.06, 0, 6.283); ctx.fill(); break;
        }
      }
    }
    _drawRings(ctx) {
      for (const r of this.rings) {
        const f = (this.time - r.t0) / r.dur;
        ctx.strokeStyle = r.color; ctx.globalAlpha = 1 - f; ctx.lineWidth = r.w * (1 - f * 0.5);
        ctx.beginPath(); ctx.ellipse(r.x, r.y, r.r * (0.2 + f * 0.8), r.r * (0.2 + f * 0.8) * 0.75, 0, 0, 6.283); ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
    _drawMarkers(ctx, o) {
      for (const m of this.markers) {
        const f = (this.time - m.t0) / 0.9;
        const col = m.kind === 'attack' ? '#ff5a5a' : m.kind === 'special' ? '#ffd24a' : '#7dffa5';
        ctx.strokeStyle = col; ctx.globalAlpha = 1 - f; ctx.lineWidth = 0.07;
        const r = 0.5 * (1 - f * 0.6);
        ctx.beginPath(); ctx.ellipse(m.x, m.y, r, r * 0.7, 0, 0, 6.283); ctx.stroke();
        if (m.kind === 'attack') { ctx.beginPath(); ctx.moveTo(m.x - r * 0.6, m.y - r * 0.6); ctx.lineTo(m.x + r * 0.6, m.y + r * 0.6); ctx.moveTo(m.x + r * 0.6, m.y - r * 0.6); ctx.lineTo(m.x - r * 0.6, m.y + r * 0.6); ctx.stroke(); }
        ctx.globalAlpha = 1;
      }
      if (o.hoverTile) {
        const h = o.hoverTile;
        ctx.strokeStyle = h.color || 'rgba(255,255,255,0.6)'; ctx.lineWidth = 0.05;
        ctx.strokeRect(h.x, h.y, h.w || 1, h.h || 1);
      }
    }
    _drawFloaters(ctx) {
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const f of this.floaters) {
        const p = (this.time - f.t0) / f.dur;
        const [sx, sy] = this.worldToScreen(f.x, f.y - p * 0.8);
        ctx.globalAlpha = 1 - p * p;
        ctx.font = '800 ' + Math.round(12 + Math.min(6, this.cam.zoom * 0.12)) + 'px system-ui, sans-serif';
        ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.strokeText(f.text, sx, sy);
        ctx.fillStyle = f.color; ctx.fillText(f.text, sx, sy);
        ctx.globalAlpha = 1;
      }
    }
    _drawPings(ctx) {
      for (const p of this.pings) {
        const age = this.time - p.t0;
        const [sx, sy] = this.worldToScreen(p.x, p.y);
        const col = tc(p.team);
        for (let k = 0; k < 2; k++) {
          const f = ((age * 1.2 + k * 0.5) % 1);
          ctx.strokeStyle = col; ctx.globalAlpha = (1 - f) * Math.max(0, 1 - age / 4); ctx.lineWidth = 3;
          ctx.beginPath(); ctx.arc(sx, sy, 8 + f * 34, 0, 6.283); ctx.stroke();
        }
        ctx.globalAlpha = Math.max(0, 1 - age / 4);
        ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx - 9, sy - 18); ctx.lineTo(sx + 9, sy - 18); ctx.closePath(); ctx.fill();
        if (p.label) { ctx.font = '700 13px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.strokeText(p.label, sx, sy - 28); ctx.fillStyle = '#fff'; ctx.fillText(p.label, sx, sy - 28); }
        ctx.globalAlpha = 1;
      }
    }

    /* ------------------------------ Minimap ------------------------------ */
    drawMinimap(mc, o) {
      const W = this.world;
      if (!W || !mc) return;
      const c = mc.getContext('2d');
      const cw = mc.width, chh = mc.height;
      const sc = Math.min(cw / W.w, chh / W.h);
      const offx = (cw - W.w * sc) / 2, offy = (chh - W.h * sc) / 2;
      this._mm = { sc, offx, offy };
      if (!this._mmBase || this._mmBaseV !== (W.terrainVersion || 0) + ':' + (W.sectorVersion || 0)) {
        this._mmBaseV = (W.terrainVersion || 0) + ':' + (W.sectorVersion || 0);
        const cv = document.createElement('canvas');
        cv.width = W.w; cv.height = W.h;
        const cc = cv.getContext('2d');
        const img = cc.createImageData(W.w, W.h);
        const P = this.pal;
        const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
        const cols = [hex(P.grass[0]), hex(P.water), hex(P.rockTop), hex(P.road), hex(P.swamp), hex(P.bridge), hex(P.shallow)];
        for (let i = 0; i < W.w * W.h; i++) {
          const col = cols[W.terrain[i]];
          img.data[i * 4] = col[0]; img.data[i * 4 + 1] = col[1]; img.data[i * 4 + 2] = col[2]; img.data[i * 4 + 3] = 255;
        }
        cc.putImageData(img, 0, 0);
        this._mmBase = cv;
        this._mmSec = null;
      }
      c.fillStyle = '#0b121a'; c.fillRect(0, 0, cw, chh);
      c.imageSmoothingEnabled = false;
      c.drawImage(this._mmBase, offx, offy, W.w * sc, W.h * sc);
      // Sektorbesitz
      if (!this.secPaths) this._buildSectorPaths();
      c.save();
      c.translate(offx, offy); c.scale(sc, sc);
      for (const s of W.sectorList || []) {
        const p = this.secPaths && this.secPaths[s.id];
        if (!p || s.team < 0) continue;
        c.fillStyle = SO.TEAMS[s.team].glow + '0.38)';
        c.fill(p.fill);
      }
      for (const b of W.buildings) {
        if (!b.alive && b.kind !== 'turret') continue;
        c.fillStyle = b.team >= 0 ? SO.TEAMS[b.team].light : '#ffffff';
        c.fillRect(b.x, b.y, b.w, b.h);
        c.strokeStyle = '#000'; c.lineWidth = 0.4; c.strokeRect(b.x, b.y, b.w, b.h);
      }
      for (const s of W.sectorList || []) if (s.flag && !s.isHQ) { c.fillStyle = s.team >= 0 ? SO.TEAMS[s.team].color : '#ffffff'; c.beginPath(); c.arc(s.flag.x, s.flag.y, 0.9, 0, 6.283); c.fill(); }
      const myTeam = o && o.myTeam !== undefined ? o.myTeam : 0;
      for (const u of W.units) {
        if (u.dead || u.boarded) continue;
        if (u.cloaked && u.team !== myTeam && !(u.det & (1 << myTeam))) continue;
        c.fillStyle = u.team >= 0 ? SO.TEAMS[u.team].color : '#d0d0d0';
        const r = u.def.cls === 'veh' ? 0.9 : 0.6;
        c.fillRect(u.x - r, u.y - r, r * 2, r * 2);
      }
      for (const p of this.pings) { c.strokeStyle = '#ffe14a'; c.lineWidth = 0.8; c.beginPath(); c.arc(p.x, p.y, 2 + ((this.time - p.t0) * 3) % 3, 0, 6.283); c.stroke(); }
      // Kamera
      const z = this.cam.zoom;
      c.strokeStyle = '#ffffff'; c.lineWidth = 0.7;
      c.strokeRect(this.cam.x - this.W / 2 / z, this.cam.y - this.H / 2 / z, this.W / z, this.H / z);
      c.restore();
    }
    minimapToWorld(mx, my) {
      const m = this._mm || { sc: 1, offx: 0, offy: 0 };
      return [(mx - m.offx) / m.sc, (my - m.offy) / m.sc];
    }

    /** Vorschaubild einer Karte (für Menüs) */
    static mapThumb(mapData, size) {
      const p = SO.parseMap(mapData);
      const P = PAL[p.biome] || PAL.delta;
      const cv = document.createElement('canvas');
      const sc = Math.max(1, Math.floor(size / Math.max(p.w, p.h)));
      cv.width = p.w * sc; cv.height = p.h * sc;
      const c = cv.getContext('2d');
      const cols = [P.grass[0], P.water, P.rockTop, P.road, P.swamp, P.bridge, P.shallow];
      for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) { c.fillStyle = cols[p.terrain[y * p.w + x]]; c.fillRect(x * sc, y * sc, sc, sc); }
      for (const o of p.objects) {
        const d = SO.BUILDINGS[o.k];
        c.fillStyle = o.k === 'hq' ? SO.TEAMS[o.team].color : o.k === 'barrier' ? '#6b5b4b' : '#f4f4f4';
        c.fillRect(o.x * sc, o.y * sc, d.w * sc, d.h * sc);
      }
      for (const f of p.flags) { c.fillStyle = '#ffffff'; c.fillRect(f.x * sc - sc, f.y * sc - sc, sc * 2.5, sc * 2.5); c.fillStyle = '#222'; c.fillRect(f.x * sc - sc * 0.4, f.y * sc - sc * 0.4, sc, sc); }
      return cv;
    }

    /** Einheiten-Icon für HUD-Buttons */
    unitIcon(type, team, px) {
      const key = type + ':' + team + ':' + px;
      if (this.iconCache.has(key)) return this.iconCache.get(key);
      const cv = document.createElement('canvas');
      const dpr = Math.min(G.devicePixelRatio || 1, 3);
      cv.width = cv.height = Math.round(px * dpr);
      const c = cv.getContext('2d');
      const d = SO.UNITS[type];
      const s = px * dpr / (d.cls === 'inf' ? 0.52 : 1.25);
      c.setTransform(s, 0, 0, s, px * dpr / 2, px * dpr / 2 + (d.cls === 'inf' ? 0.04 * s : 0));
      const fake = { id: 7, type, def: d, team, moving: false, fireT: 0, z: 0, cargoN: 0, jumping: false };
      const keepT = this.time; this.time = 0.3;
      if (d.cls === 'inf') this._drawInf(c, fake, 0, 0, -0.6, -0.6, team);
      else this._drawVeh(c, fake, 0, 0, -0.5, -0.5, team);
      this.time = keepT;
      this.iconCache.set(key, cv);
      return cv;
    }
  }

  SO.Renderer = Renderer;
})(typeof window !== 'undefined' ? window : globalThis);
