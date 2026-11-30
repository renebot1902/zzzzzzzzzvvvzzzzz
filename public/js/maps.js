/* =====================================================================
 * SECTOR OVERRIDE – maps.js
 * MapBuilder: erzeugt Karten aus einer kompakten Form-Beschreibung
 * (Flüsse, Felsen, Straßen, Brücken …), spiegelt sie optional für faire
 * Multiplayer-Karten und berechnet die Sektoren automatisch.
 * Dazu die Standardkarten für Gefecht & Online.
 * ===================================================================== */
(function (G) {
  'use strict';
  const SO = G.SO = G.SO || {};
  const T = SO.T, U = SO.util;
  const CH = { g: T.GRASS, w: T.WATER, r: T.ROCK, s: T.ROAD, m: T.SWAMP, b: T.BRIDGE, x: T.BROKEN };

  // Weiches Wertrauschen für organische Kanten
  function noise(x, y, seed) {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const s = t => t * t * (3 - 2 * t);
    const a = U.hash2(xi, yi, seed), b = U.hash2(xi + 1, yi, seed), c = U.hash2(xi, yi + 1, seed), d = U.hash2(xi + 1, yi + 1, seed);
    const u = s(xf), v = s(yf);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy || 1e-9;
    let t = ((px - ax) * dx + (py - ay) * dy) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  const MapBuilder = SO.MapBuilder = {
    /**
     * spec: {
     *   name, biome, w, h, base:'g', seed, mirror:'point'|'h'|'v'|null,
     *   shapes:[{t:'w', line:[[x,y],...], width, wobble, over:'g'} |
     *           {t:'r', circle:[cx,cy,r], wobble} | {t:'m', ellipse:[cx,cy,rx,ry], wobble} |
     *           {t:'s', rect:[x,y,w,h]}],
     *   bridges:[{line:[x1,y1,x2,y2], width:2, broken:false}],
     *   flags:[[x,y]...], hq:[[team,x,y]...],
     *   buildings:[['barracks',x,y], ['turret',x,y,team], ['barrier',x,y] ...],
     *   units:[['striker',team,x,y,anzahl] ...]
     * }
     * Bei mirror werden alle Objekte gespiegelt und die Teams getauscht.
     */
    build(spec) {
      const w = spec.w, h = spec.h, N = w * h;
      const seed = spec.seed || 7;
      const terrain = new Uint8Array(N).fill(CH[spec.base || 'g']);
      const paint = (shape) => {
        const val = CH[shape.t];
        const over = shape.over ? shape.over.split('').map(c => CH[c]) : null;
        const wob = shape.wobble || 0;
        const test = (x, y, inside) => {
          const i = y * w + x;
          if (over && over.indexOf(terrain[i]) < 0) return;
          if (inside) terrain[i] = val;
        };
        const nz = (x, y) => wob ? (noise(x * 0.33, y * 0.33, seed + val * 31) - 0.5) * 2 * wob : 0;
        if (shape.line) {
          const pts = shape.line, half = (shape.width || 1) / 2;
          let minx = 1e9, miny = 1e9, maxx = -1e9, maxy = -1e9;
          pts.forEach(([x, y]) => { minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); });
          const pad = Math.ceil(half + wob + 1);
          for (let y = Math.max(0, Math.floor(miny - pad)); y <= Math.min(h - 1, Math.ceil(maxy + pad)); y++)
            for (let x = Math.max(0, Math.floor(minx - pad)); x <= Math.min(w - 1, Math.ceil(maxx + pad)); x++) {
              let d = 1e9;
              for (let k = 0; k < pts.length - 1; k++) d = Math.min(d, segDist(x + 0.5, y + 0.5, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]));
              test(x, y, d <= half + nz(x, y));
            }
        } else if (shape.circle) {
          const [cx, cy, r] = shape.circle;
          for (let y = Math.max(0, Math.floor(cy - r - wob - 1)); y <= Math.min(h - 1, Math.ceil(cy + r + wob + 1)); y++)
            for (let x = Math.max(0, Math.floor(cx - r - wob - 1)); x <= Math.min(w - 1, Math.ceil(cx + r + wob + 1)); x++)
              test(x, y, Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r + nz(x, y));
        } else if (shape.ellipse) {
          const [cx, cy, rx, ry] = shape.ellipse;
          for (let y = Math.max(0, Math.floor(cy - ry - wob - 1)); y <= Math.min(h - 1, Math.ceil(cy + ry + wob + 1)); y++)
            for (let x = Math.max(0, Math.floor(cx - rx - wob - 1)); x <= Math.min(w - 1, Math.ceil(cx + rx + wob + 1)); x++) {
              const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
              const rr = Math.sqrt(dx * dx + dy * dy);
              test(x, y, rr <= 1 + nz(x, y) / Math.max(rx, ry));
            }
        } else if (shape.rect) {
          const [rx, ry, rw, rh] = shape.rect;
          for (let y = Math.max(0, ry); y < Math.min(h, ry + rh); y++)
            for (let x = Math.max(0, rx); x < Math.min(w, rx + rw); x++) test(x, y, true);
        }
      };
      (spec.shapes || []).forEach(paint);
      // Brücken: nur über Wasser
      (spec.bridges || []).forEach(b => {
        const [x1, y1, x2, y2] = b.line;
        const half = (b.width || 2) / 2;
        for (let y = Math.max(0, Math.floor(Math.min(y1, y2) - 2)); y <= Math.min(h - 1, Math.ceil(Math.max(y1, y2) + 2)); y++)
          for (let x = Math.max(0, Math.floor(Math.min(x1, x2) - 2)); x <= Math.min(w - 1, Math.ceil(Math.max(x1, x2) + 2)); x++) {
            const i = y * w + x;
            if (terrain[i] !== T.WATER && terrain[i] !== T.BRIDGE && terrain[i] !== T.BROKEN) continue;
            if (segDist(x + 0.5, y + 0.5, x1, y1, x2, y2) <= half) terrain[i] = b.broken ? T.BROKEN : T.BRIDGE;
          }
      });
      // Spiegeln (Terrain)
      const mir = spec.mirror;
      const mx = (x, bw) => w - x - (bw || 1), my = (y, bh) => h - y - (bh || 1);
      if (mir === 'point') { for (let i = 0; i < N; i++) if (i > (N - 1) / 2) terrain[i] = terrain[N - 1 - i]; }
      else if (mir === 'h') { for (let y = 0; y < h; y++) for (let x = Math.ceil(w / 2); x < w; x++) terrain[y * w + x] = terrain[y * w + (w - 1 - x)]; }
      else if (mir === 'v') { for (let y = Math.ceil(h / 2); y < h; y++) for (let x = 0; x < w; x++) terrain[y * w + x] = terrain[(h - 1 - y) * w + x]; }
      const mirPt = (x, y, bw, bh) => mir === 'point' ? [mx(x, bw), my(y, bh)] : mir === 'h' ? [mx(x, bw), y] : [x, my(y, bh)];

      const p = { v: 1, name: spec.name, biome: spec.biome, author: 'SECTOR OVERRIDE', w, h, terrain, sector: new Uint8Array(N), flags: [], objects: [], units: [] };
      const land = (x, y) => x >= 0 && y >= 0 && x < w && y < h && SO.isLand(terrain[y * w + x]);
      const nearestLand = (x, y) => {
        if (land(x, y)) return [x, y];
        for (let r = 1; r < 8; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (land(x + dx, y + dy)) return [x + dx, y + dy];
        }
        return [x, y];
      };
      // Flaggen (gespiegelte direkt dahinter)
      (spec.flags || []).forEach(([x, y]) => {
        const a = nearestLand(x, y); p.flags.push({ x: a[0], y: a[1] });
        if (mir) { const m = mirPt(x, y); const b = nearestLand(m[0], m[1]); p.flags.push({ x: b[0], y: b[1] }); }
      });
      (spec.hq || []).forEach(([team, x, y]) => {
        p.objects.push({ k: 'hq', team, x, y });
        if (mir) { const m = mirPt(x, y, 3, 3); p.objects.push({ k: 'hq', team: 1 - team, x: m[0], y: m[1] }); }
      });
      (spec.buildings || []).forEach(b => {
        const k = b[0], d = SO.BUILDINGS[k];
        const o = { k, x: b[1], y: b[2] };
        if (k === 'turret') o.team = b[3] === undefined ? -1 : b[3];
        p.objects.push(o);
        if (mir) {
          const m = mirPt(b[1], b[2], d.w, d.h);
          const o2 = { k, x: m[0], y: m[1] };
          if (k === 'turret') o2.team = o.team < 0 ? -1 : 1 - o.team;
          p.objects.push(o2);
        }
      });
      // Objekt-Footprints auf festen Boden zwingen (Ufer glätten)
      p.objects.forEach(o => { for (const [x, y] of SO.footprint(o)) if (x >= 0 && y >= 0 && x < w && y < h && !SO.isLand(terrain[y * w + x])) terrain[y * w + x] = T.GRASS; });
      const occ = new Uint8Array(N);
      p.objects.forEach(o => { for (const [x, y] of SO.footprint(o)) if (x >= 0 && y >= 0 && x < w && y < h) occ[y * w + x] = 1; });
      const placeUnits = (type, team, x, y, n) => {
        const d = SO.UNITS[type];
        let placed = 0;
        for (let r = 0; r < 6 && placed < n; r++) for (let dy = -r; dy <= r && placed < n; dy++) for (let dx = -r; dx <= r && placed < n; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const tx = x + dx, ty = y + dy;
          if (tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
          const i = ty * w + tx;
          if (occ[i] || !SO.NAV[d.nav][terrain[i]]) continue;
          occ[i] = 1; p.units.push({ u: type, team, x: tx, y: ty }); placed++;
        }
      };
      (spec.units || []).forEach(([type, team, x, y, n]) => {
        placeUnits(type, team, x, y, n || 1);
        if (mir) { const m = mirPt(x, y); placeUnits(type, team < 0 ? -1 : 1 - team, m[0], m[1], n || 1); }
      });
      SO.autoSectors(p);
      return SO.serializeMap(p);
    }
  };

  /* ------------------------------------------------------------------ */
  /* Standardkarten (Gefecht & Online)                                   */
  /* ------------------------------------------------------------------ */
  const STD = [
    {
      id: 'std-delta', size: 'S', players: '1v1 · 2v2',
      desc: 'Kompakte Flusskreuzung mit zwei Brücken – schnelle Duelle.',
      spec: {
        name: 'Delta-Kreuzung', biome: 'delta', w: 48, h: 36, mirror: 'point', seed: 11,
        shapes: [
          { t: 'w', line: [[17, -2], [19, 8], [24, 18]], width: 3.2, wobble: 0.8 },
          { t: 'w', line: [[24, 18], [40, 14], [50, 15]], width: 2.4, wobble: 0.8 },
          { t: 'm', circle: [9, 15, 3], wobble: 1 },
          { t: 'r', circle: [30, 4, 2.4], wobble: 1 },
          { t: 'r', circle: [40, 7, 1.8], wobble: 0.8 },
          { t: 's', line: [[5, 7], [12, 9], [18, 9.5], [26, 10], [34, 7]], width: 1, over: 'gm' },
          { t: 's', line: [[5, 7], [6, 15], [14, 21]], width: 1, over: 'gm' }
        ],
        bridges: [{ line: [15, 9.5, 23, 9.5], width: 1.8 }, { line: [33, 12.5, 33, 18.5], width: 1.8 }],
        flags: [[12, 4], [5, 19], [14, 14], [30, 9], [37, 4]],
        hq: [[0, 2, 2]],
        buildings: [['barracks', 13, 5], ['factory', 3, 24], ['lab', 38, 1], ['turret', 22, 12, -1], ['turret', 7, 2, 0]],
        units: [['striker', 0, 6, 6, 4], ['gunner', 0, 8, 7, 1], ['buggy', 0, 7, 3, 1], ['tank', -1, 27, 12, 1]]
      }
    },
    {
      id: 'std-canyon', size: 'M', players: '1v1 · 2v2',
      desc: 'Enge Canyon-Pässe, zerstörbare Felsbarrieren und eine Oase in der Mitte.',
      spec: {
        name: 'Canyon-Pass', biome: 'canyon', w: 64, h: 48, mirror: 'point', seed: 23,
        shapes: [
          { t: 'r', line: [[14, 0], [16, 8], [12, 14]], width: 3.4, wobble: 1.1 },
          { t: 'r', line: [[24, 6], [30, 12], [28, 20]], width: 3.6, wobble: 1.2 },
          { t: 'r', line: [[40, 0], [42, 8]], width: 3.2, wobble: 1 },
          { t: 'r', circle: [8, 24, 3.2], wobble: 1.2 },
          { t: 'r', circle: [50, 16, 3], wobble: 1.2 },
          { t: 'w', ellipse: [32, 24, 5, 3.2], wobble: 0.8 },
          { t: 'w', line: [[32, 24], [44, 22], [56, 26], [66, 25]], width: 2.2, wobble: 0.6 },
          { t: 'm', circle: [20, 22, 2.6], wobble: 1 },
          { t: 's', line: [[6, 9], [20, 10], [22, 16], [34, 16], [46, 12], [58, 8]], width: 1, over: 'gm' },
          { t: 's', line: [[10, 10.5], [20, 10.5]], width: 1.3, over: 'r' },
          { t: 's', line: [[24, 14.5], [34, 14.5]], width: 1.3, over: 'r' }
        ],
        bridges: [{ line: [50, 20, 50, 28], width: 2 }, { line: [40, 19.5, 40, 25.5], width: 1.6, broken: true }],
        flags: [[10, 4], [6, 16], [22, 3], [35, 6], [18, 19]],
        hq: [[0, 3, 4]],
        buildings: [['barracks', 21, 6], ['factory', 4, 17], ['lab', 46, 7], ['turret', 33, 9, -1], ['turret', 17, 15, -1], ['turret', 8, 3, 0],
          ['barrier', 14, 10], ['barrier', 29, 14]],
        units: [['striker', 0, 8, 9, 4], ['gunner', 0, 9, 10, 1], ['buggy', 0, 7, 5, 2], ['pioneer', 0, 9, 8, 1], ['buggy', -1, 36, 14, 1]]
      }
    },
    {
      id: 'std-archipel', size: 'M', players: '1v1 · 2v2',
      desc: 'Solar-Inseln, verbunden durch Brücken – Hover-Skimmer regieren das Wasser.',
      spec: {
        name: 'Solar-Archipel', biome: 'archipel', w: 64, h: 48, mirror: 'point', base: 'w', seed: 31,
        shapes: [
          { t: 'g', ellipse: [8, 8, 8, 7], wobble: 1.4 },
          { t: 'g', ellipse: [24, 6, 5, 4], wobble: 1.2 },
          { t: 'g', ellipse: [42, 7, 6, 5], wobble: 1.3 },
          { t: 'g', ellipse: [8, 26, 6, 5], wobble: 1.3 },
          { t: 'g', ellipse: [24, 18, 5, 4], wobble: 1.2 },
          { t: 'g', ellipse: [34, 23, 6, 4], wobble: 1.2 },
          { t: 'g', ellipse: [56, 4, 4, 3], wobble: 1 },
          { t: 'm', circle: [42, 7, 1.6], wobble: 0.6 },
          { t: 'r', circle: [24, 18, 1.4], wobble: 0.5 },
          { t: 's', line: [[6, 6], [12, 9], [18, 7], [24, 6]], width: 1, over: 'gm' }
        ],
        bridges: [{ line: [14, 8, 21, 7], width: 2 }, { line: [28, 6, 38, 7], width: 2 }, { line: [8, 13, 8, 22], width: 2 },
          { line: [13, 24, 20, 20], width: 2 }, { line: [28, 19, 30, 22], width: 2 }, { line: [24, 10, 24, 15], width: 1.6, broken: true },
          { line: [46, 6, 53, 4], width: 1.6 }],
        flags: [[13, 11], [24, 5], [42, 9], [6, 27], [23, 19]],
        hq: [[0, 3, 4]],
        buildings: [['barracks', 21, 4], ['lab', 7, 24], ['factory', 39, 4], ['turret', 33, 22, -1], ['turret', 8, 3, 0]],
        units: [['striker', 0, 8, 9, 4], ['gunner', 0, 6, 9, 1], ['hover', 0, 10, 3, 1], ['buggy', 0, 4, 9, 1], ['hover', -1, 26, 21, 1]]
      }
    },
    {
      id: 'std-zitadelle', size: 'L', players: '2v2 · 1v1',
      desc: 'Große 2v2-Festungsschlacht: zwei Kommandozentralen pro Team, Wassergräben & Tore.',
      spec: {
        name: 'Zitadellen-Ring', biome: 'zitadelle', w: 80, h: 60, mirror: 'point', seed: 47,
        shapes: [
          { t: 'w', line: [[-2, 22], [16, 20], [30, 26], [40, 30]], width: 3, wobble: 0.6 },
          { t: 'r', line: [[22, 0], [22, 10]], width: 2.2 },
          { t: 'r', line: [[0, 34], [10, 34]], width: 2.2 },
          { t: 'r', line: [[34, 8], [44, 8], [48, 14]], width: 2.4, wobble: 0.5 },
          { t: 'r', circle: [56, 22, 3], wobble: 1 },
          { t: 'm', circle: [36, 18, 3], wobble: 1 },
          { t: 's', line: [[10, 12], [28, 14], [40, 22], [40, 30]], width: 1.2, over: 'gm' },
          { t: 's', line: [[10, 12], [8, 40], [16, 48]], width: 1.2, over: 'gm' }
        ],
        bridges: [{ line: [9, 18, 9, 25], width: 2 }, { line: [27, 21, 26, 29], width: 2 }, { line: [38, 26, 38, 34], width: 2, broken: true }],
        flags: [[14, 6], [6, 28], [34, 22], [50, 4]],
        hq: [[0, 3, 3], [0, 3, 46]],
        buildings: [['barracks', 16, 7], ['factory', 4, 29], ['lab', 51, 6], ['turret', 22, 13, -1], ['barrier', 22, 11], ['barrier', 10, 34], ['turret', 8, 3, 0], ['turret', 8, 50, 0]],
        units: [['striker', 0, 8, 8, 2], ['buggy', 0, 9, 4, 1], ['striker', 0, 8, 44, 2], ['buggy', 0, 9, 49, 1], ['tank', -1, 30, 18, 1]]
      }
    }
  ];

  SO.STANDARD_MAPS = STD.map(m => {
    const data = MapBuilder.build(m.spec);
    return { id: m.id, name: m.spec.name, size: m.size, players: m.players, desc: m.desc, biome: m.spec.biome, data };
  });
  SO.getStandardMap = id => SO.STANDARD_MAPS.find(m => m.id === id) || null;

  if (typeof module !== 'undefined' && module.exports) module.exports = SO;
})(typeof window !== 'undefined' ? window : globalThis);
