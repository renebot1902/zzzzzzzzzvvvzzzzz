/* =====================================================================
 * SECTOR OVERRIDE – engine.js
 * Deterministische Spiel-Engine (Agent 4). Läuft identisch im Browser
 * (Solo: Kampagne, Gefecht, Editor-Test) und im Node-Server (Online).
 *  - Fester Zeitschritt (20 Ticks/s × Spieltempo)
 *  - A*-Pathfinding mit 3 Bewegungsprofilen, dynamisch bei Brücken/Barrieren
 *  - Sektoren & Flaggen, dynamische Produktion, Fahrer-Mechanik, Kapern,
 *    APC, Jetpack-Sprung, EMP, Tarnung, Energieschild, Brückenbau
 *  - Kompakte Snapshots für den Netcode
 * ===================================================================== */
(function (G) {
  'use strict';
  const SO = G.SO = G.SO || {};
  const C = SO.C, T = SO.T, UNITS = SO.UNITS, BUILD = SO.BUILDINGS, MULT = SO.MULT, NAV = SO.NAV, U = SO.util;
  const WEAPONS = ['bullet', 'sniper', 'rocket', 'cannon', 'rail', 'emp'];
  const W_IDX = {}; WEAPONS.forEach((w, i) => { W_IDX[w] = i; });
  const ARMOR = { bridge: 'bridge', barrier: 'barrier', building: 'building' };
  const CELL = 2;

  function mkStats() {
    return { kills: 0, losses: 0, captures: 0, hijacks: 0, driverKills: 0, repairs: 0, bridgesDestroyed: 0, built: 0, maxSectors: 0, reach: new Array(C.MAX_SECTORS + 2).fill(-1), hqMinFrac: 1, jumps: 0 };
  }

  /* --------------------------- Binär-Heap ---------------------------- */
  class Heap {
    constructor(cap) { this.i = new Int32Array(cap); this.f = new Float32Array(cap); this.n = 0; }
    push(i, f) {
      if (this.n >= this.i.length) { const ni = new Int32Array(this.i.length * 2), nf = new Float32Array(this.f.length * 2); ni.set(this.i); nf.set(this.f); this.i = ni; this.f = nf; }
      let c = this.n++;
      const I = this.i, F = this.f;
      while (c > 0) { const p = (c - 1) >> 1; if (F[p] <= f) break; I[c] = I[p]; F[c] = F[p]; c = p; }
      I[c] = i; F[c] = f;
    }
    pop() {
      const I = this.i, F = this.f;
      const top = I[0];
      const n = --this.n;
      if (n > 0) {
        const li = I[n], lf = F[n];
        let c = 0;
        for (;;) {
          let l = c * 2 + 1;
          if (l >= n) break;
          if (l + 1 < n && F[l + 1] < F[l]) l++;
          if (F[l] >= lf) break;
          I[c] = I[l]; F[c] = F[l]; c = l;
        }
        I[c] = li; F[c] = lf;
      }
      return top;
    }
  }

  class Engine {
    /**
     * @param map  serialisierte Karte (JSON/Objekt) oder geparste Karte
     * @param opts {players:[{slot,team,name,bot,diff,bias,cap}], seed, rules, mode:'1v1'|'2v2', view:true}
     *             view = nur Darstellung (Online-Client): keine KI, kein step()
     */
    constructor(map, opts) {
      opts = opts || {};
      this.raw = typeof map === 'string' ? JSON.parse(map) : map;
      const p = SO.parseMap(this.raw);
      this.parsed = p;
      this.name = p.name; this.biome = p.biome;
      this.w = p.w; this.h = p.h; this.N = p.w * p.h;
      this.terrain = new Uint8Array(p.terrain);
      this.sectorOf = new Uint8Array(p.sector);
      this.rules = SO.normalizeRules(opts.rules);
      this.speed = SO.SPEEDS[this.rules.speed].mult;
      this.dt = C.DT * this.speed;
      this.mode = opts.mode || '1v1';
      this.view = !!opts.view;
      this.seed = (opts.seed >>> 0) || 1234567;
      this.rng = U.rng(this.seed);
      this.tick = 0; this.time = 0;
      this.nextId = 1;
      this.events = [];
      this.units = []; this.unitById = new Map();
      this.buildings = []; this.bridges = []; this.barriers = [];
      this.shots = [];
      this.sectors = [];
      this.sectorList = [];
      this.players = [];
      this.ais = [];
      this.winner = -1; this.winReason = '';
      this.navVersion = 1; this.terrainVersion = 1; this.sectorVersion = 1;
      this.blocked = new Uint8Array(this.N);
      this.objAt = new Int32Array(this.N).fill(-1);       // Gebäude-ID je Tile
      this.barrierAt = new Int32Array(this.N).fill(-1);   // Barriere-ID je Tile
      this.bridgeOf = new Int16Array(this.N).fill(-1);
      this.stats = [mkStats(), mkStats()];
      this.teamSpeed = [1, 1];
      this.teamSectors = [0, 0];
      this.teamCapturable = [0, 0];
      this.territoryHold = [0, 0];
      this.capturableCount = 0;
      this.hqFlags = [];
      this.gw = Math.ceil(this.w / CELL); this.gh = Math.ceil(this.h / CELL);
      this.cells = new Array(this.gw * this.gh);
      for (let i = 0; i < this.cells.length; i++) this.cells[i] = [];
      this._compCache = {};
      this._pathBudget = 0;
      this._initPath();
      this._setupPlayers(opts.players || [{ slot: 0, team: 0, name: 'Blau' }, { slot: 1, team: 1, name: 'Rot', bot: true }]);
      this._compile(p);
      this._recount();
      if (!this.view && SO.AI) for (const pl of this.players) if (pl && pl.bot) this.setBot(pl.slot, pl.diff, pl.bias);
    }

    /* =========================== Setup =========================== */
    _setupPlayers(list) {
      this.teamPlayers = [[], []];
      for (const p of list) {
        if (!p || p.slot === undefined) continue;
        const diff = SO.DIFFICULTIES[p.diff] ? p.diff : 'taktiker';
        const team = p.team === 1 ? 1 : 0;
        this.players[p.slot] = {
          slot: p.slot, team, name: p.name || ('Spieler ' + (p.slot + 1)), bot: !!p.bot, diff, bias: p.bias || null,
          prodMult: p.bot ? SO.DIFFICULTIES[diff].prodMult : 1,
          cap: p.cap || (this.mode === '2v2' ? C.UNIT_CAP_2V2 : C.UNIT_CAP_1V1), unitCount: 0
        };
        this.teamPlayers[team].push(p.slot);
      }
      this.teamPlayers.forEach(a => a.sort((x, y) => x - y));
    }

    _ownerFor(team, k) {
      const tp = this.teamPlayers[team];
      return tp && tp.length ? tp[k % tp.length] : -1;
    }

    _compile(p) {
      const w = this.w, N = this.N, ter = this.terrain;
      // ---- Sektoren
      const cnt = new Int32Array(C.MAX_SECTORS + 1), sx = new Float64Array(C.MAX_SECTORS + 1), sy = new Float64Array(C.MAX_SECTORS + 1);
      for (let i = 0; i < N; i++) { const s = this.sectorOf[i]; if (s) { cnt[s]++; sx[s] += i % w + 0.5; sy[s] += ((i / w) | 0) + 0.5; } }
      for (let s = 1; s <= C.MAX_SECTORS; s++) if (cnt[s]) {
        const sec = { id: s, team: -1, ctrl: -1, flag: null, isHQ: false, tiles: cnt[s], cx: sx[s] / cnt[s], cy: sy[s] / cnt[s] };
        this.sectors[s] = sec; this.sectorList.push(sec);
      }
      // ---- Brücken (Zusammenhangskomponenten)
      for (let i = 0; i < N; i++) {
        if ((ter[i] !== T.BRIDGE && ter[i] !== T.BROKEN) || this.bridgeOf[i] >= 0) continue;
        const id = this.bridges.length, tiles = [], q = [i];
        this.bridgeOf[i] = id;
        let intact = true;
        while (q.length) {
          const c = q.pop(); tiles.push(c);
          if (ter[c] === T.BROKEN) intact = false;
          const x = c % w, y = (c / w) | 0;
          const nb = [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, y > 0 ? c - w : -1, y < this.h - 1 ? c + w : -1];
          for (const n of nb) if (n >= 0 && this.bridgeOf[n] < 0 && (ter[n] === T.BRIDGE || ter[n] === T.BROKEN)) { this.bridgeOf[n] = id; q.push(n); }
        }
        let cx = 0, cy = 0;
        for (const t of tiles) { ter[t] = intact ? T.BRIDGE : T.BROKEN; cx += t % w + 0.5; cy += ((t / w) | 0) + 0.5; }
        const edge = [], seen = new Set();
        for (const t of tiles) {
          const x = t % w, y = (t / w) | 0;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= this.h) continue;
            const n = ny * w + nx;
            if (SO.isLand(ter[n]) && !seen.has(n)) { seen.add(n); edge.push(n); }
          }
        }
        this.bridges.push({ id, tiles, tileSet: new Set(tiles), state: intact ? 1 : 0, hp: intact ? C.BRIDGE_HP : 0, maxHp: C.BRIDGE_HP, repair: 0, cx: cx / tiles.length, cy: cy / tiles.length, edge });
      }
      // ---- Objekte
      const hqByTeam = [[], []];
      for (const o of p.objects) {
        const d = BUILD[o.k];
        if (o.x < 0 || o.y < 0 || o.x + d.w > w || o.y + d.h > this.h) continue;
        if (o.k === 'barrier') {
          const i = o.y * w + o.x;
          if (this.blocked[i]) continue;
          const ba = { id: this.barriers.length, x: o.x, y: o.y, idx: i, hp: d.hp, maxHp: d.hp, alive: true };
          this.barriers.push(ba); this.blocked[i] = 2; this.barrierAt[i] = ba.id;
          continue;
        }
        let clash = false;
        for (const [x, y] of SO.footprint(o)) if (this.blocked[y * w + x]) clash = true;
        if (clash) continue;
        const b = {
          id: this.buildings.length, kind: o.k, def: d, x: o.x, y: o.y, w: d.w, h: d.h, cx: o.x + d.w / 2, cy: o.y + d.h / 2,
          team: -1, ctrl: -1, sector: this.sectorOf[Math.floor(o.y + d.h / 2) * w + Math.floor(o.x + d.w / 2)],
          hp: d.hp || 1, maxHp: d.hp || 1, alive: true, prod: d.produces ? { type: d.produces[0], t: 0, blocked: false } : null,
          cd: 1, stun: 0, rally: null, repair: 0, aim: Math.PI / 2, initTeam: o.k === 'hq' ? o.team : (o.team === undefined ? -1 : o.team), fireT: 0
        };
        this.buildings.push(b);
        for (const [x, y] of SO.footprint(o)) { this.blocked[y * w + x] = 1; this.objAt[y * w + x] = b.id; }
        if (o.k === 'hq') hqByTeam[o.team].push(b);
      }
      // ---- HQs → Spieler & Sektoren
      for (const t of [0, 1]) hqByTeam[t].forEach((b, k) => {
        b.team = t; b.ctrl = this._ownerFor(t, k);
        const s = this.sectors[b.sector];
        if (s && !s.isHQ) { s.isHQ = true; s.team = t; s.ctrl = b.ctrl; }
      });
      // ---- Flaggen
      for (const f of p.flags) {
        if (f.x < 0 || f.y < 0 || f.x >= w || f.y >= this.h) continue;
        const s = this.sectors[this.sectorOf[f.y * w + f.x]];
        if (s && !s.flag && !s.isHQ) s.flag = { x: f.x + 0.5, y: f.y + 0.5 };
      }
      for (const s of this.sectorList) {
        if (s.isHQ || s.flag) continue;
        let best = -1, bd = 1e9;
        for (let i = 0; i < N; i++) {
          if (this.sectorOf[i] !== s.id || this.blocked[i] || !SO.isLand(ter[i])) continue;
          const d = (i % w + 0.5 - s.cx) ** 2 + (((i / w) | 0) + 0.5 - s.cy) ** 2;
          if (d < bd) { bd = d; best = i; }
        }
        if (best >= 0) s.flag = { x: best % w + 0.5, y: ((best / w) | 0) + 0.5 };
      }
      this.capturableCount = this.sectorList.filter(s => !s.isHQ && s.flag).length;
      // ---- Gebäude erben Sektorbesitz
      for (const b of this.buildings) {
        if (b.kind === 'hq') continue;
        const s = this.sectors[b.sector];
        if (s && s.team >= 0) { b.team = s.team; b.ctrl = s.ctrl; }
        else if (b.kind === 'turret' && b.initTeam >= 0) { b.team = b.initTeam; b.ctrl = this._ownerFor(b.initTeam, 0); }
      }
      for (const b of this.buildings) b.exit = this._findExit(b);
      // ---- Basis-Flaggen (Regel)
      if (this.rules.hqFlag) for (const b of this.buildings) if (b.kind === 'hq') this.hqFlags.push({ b: b.id, team: b.team, x: b.exit.x, y: b.exit.y + 0.6 });
      // ---- Start-Einheiten
      const k = [0, 0];
      for (const su of p.units) {
        const d = UNITS[su.u];
        if (su.x < 0 || su.y < 0 || su.x >= w || su.y >= this.h) continue;
        if (su.team < 0 && d.cls === 'inf') continue;
        if (!this.passIdx(d.nav, su.y * w + su.x)) continue;
        const owner = su.team >= 0 ? this._ownerFor(su.team, k[su.team]++) : -1;
        if (su.team >= 0 && owner < 0) continue;
        this._spawn(su.u, su.team, owner, su.x + 0.5, su.y + 0.5);
      }
    }

    _findExit(b) {
      const w = this.w;
      const ok = (x, y) => x >= 0 && y >= 0 && x < w && y < this.h && !this.blocked[y * w + x] && NAV.veh[this.terrain[y * w + x]] > 0;
      const bx = b.x + Math.floor(b.w / 2), by = b.y + b.h;
      if (ok(bx, by)) return { x: bx + 0.5, y: by + 0.5 };
      let best = null, bd = 1e9;
      for (let r = 1; r < 6 && !best; r++) {
        for (let y = b.y - r; y < b.y + b.h + r; y++) for (let x = b.x - r; x < b.x + b.w + r; x++) {
          if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) continue;
          if (!ok(x, y) && !(this.passIdx('inf', y * w + x) && x >= 0 && y >= 0 && x < w && y < this.h)) continue;
          const d = (x - bx) ** 2 + (y - by) ** 2;
          if (d < bd) { bd = d; best = { x: x + 0.5, y: y + 0.5 }; }
        }
      }
      return best || { x: b.cx, y: b.y + b.h + 0.5 };
    }

    setBot(slot, diff, bias) {
      const pl = this.players[slot];
      if (!pl || !SO.AI) return;
      this.ais = this.ais.filter(a => a.slot !== slot);
      pl.bot = true; pl.diff = SO.DIFFICULTIES[diff] ? diff : 'taktiker'; pl.bias = bias || pl.bias;
      pl.prodMult = SO.DIFFICULTIES[pl.diff].prodMult;
      this.ais.push(new SO.AI(this, slot, pl.diff, pl.bias));
    }
    removeBot(slot) {
      const pl = this.players[slot];
      this.ais = this.ais.filter(a => a.slot !== slot);
      if (pl) { pl.bot = false; pl.prodMult = 1; }
    }

    /* ====================== Navigation ====================== */
    passIdx(nav, i) { return this.blocked[i] ? 0 : NAV[nav][this.terrain[i]]; }
    passXY(nav, x, y) {
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0;
      return this.passIdx(nav, (y | 0) * this.w + (x | 0));
    }
    _initPath() {
      const N = this.N;
      this._g = new Float32Array(N);
      this._par = new Int32Array(N);
      this._stamp = new Uint32Array(N);
      this._closed = new Uint32Array(N);
      this._st = 0;
      this._heap = new Heap(4096);
    }
    _comp(nav) {
      const c = this._compCache[nav];
      if (c && c.v === this.navVersion) return c.a;
      const a = new Int32Array(this.N), w = this.w, h = this.h;
      let id = 0;
      const q = new Int32Array(this.N);
      for (let i = 0; i < this.N; i++) {
        if (a[i] || !this.passIdx(nav, i)) continue;
        id++; let qh = 0, qt = 0; q[qt++] = i; a[i] = id;
        while (qh < qt) {
          const c2 = q[qh++], x = c2 % w, y = (c2 / w) | 0;
          if (x > 0 && !a[c2 - 1] && this.passIdx(nav, c2 - 1)) { a[c2 - 1] = id; q[qt++] = c2 - 1; }
          if (x < w - 1 && !a[c2 + 1] && this.passIdx(nav, c2 + 1)) { a[c2 + 1] = id; q[qt++] = c2 + 1; }
          if (y > 0 && !a[c2 - w] && this.passIdx(nav, c2 - w)) { a[c2 - w] = id; q[qt++] = c2 - w; }
          if (y < h - 1 && !a[c2 + w] && this.passIdx(nav, c2 + w)) { a[c2 + w] = id; q[qt++] = c2 + w; }
        }
      }
      this._compCache[nav] = { v: this.navVersion, a };
      return a;
    }
    compAt(nav, x, y) {
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0;
      return this._comp(nav)[(y | 0) * this.w + (x | 0)];
    }
    _nearestInComp(comp, cid, tx, ty) {
      const w = this.w;
      // zuerst lokal suchen
      const cx = tx | 0, cy = ty | 0;
      for (let r = 0; r < 10; r++) {
        let best = -1, bd = 1e9;
        for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
          if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== r) continue;
          if (x < 0 || y < 0 || x >= w || y >= this.h) continue;
          const i = y * w + x;
          if (comp[i] !== cid) continue;
          const d = (x + 0.5 - tx) ** 2 + (y + 0.5 - ty) ** 2;
          if (d < bd) { bd = d; best = i; }
        }
        if (best >= 0) return best;
      }
      let best = -1, bd = 1e18;
      for (let i = 0; i < this.N; i++) {
        if (comp[i] !== cid) continue;
        const d = (i % w + 0.5 - tx) ** 2 + (((i / w) | 0) + 0.5 - ty) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
      return best;
    }

    /** A* → Liste von Wegpunkten [[x,y],...] oder null */
    findPath(nav, sx, sy, tx, ty) {
      const w = this.w, h = this.h;
      tx = U.clamp(tx, 0.05, w - 0.05); ty = U.clamp(ty, 0.05, h - 0.05);
      const comp = this._comp(nav);
      let s = (sy | 0) * w + (sx | 0);
      if (s < 0 || s >= this.N) return null;
      if (!comp[s]) {
        // Start auf unpassierbarem Feld (z. B. weggeschoben): nächstes freies Feld
        let best = -1, bd = 1e9;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const x = (sx | 0) + dx, y = (sy | 0) + dy;
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          const i = y * w + x;
          if (!comp[i]) continue;
          const d = (x + 0.5 - sx) ** 2 + (y + 0.5 - sy) ** 2;
          if (d < bd) { bd = d; best = i; }
        }
        if (best < 0) return null;
        s = best;
      }
      let t = (ty | 0) * w + (tx | 0);
      let exact = true;
      if (comp[t] !== comp[s]) { t = this._nearestInComp(comp, comp[s], tx, ty); exact = false; if (t < 0) return null; }
      if (s === t) return [[exact ? tx : t % w + 0.5, exact ? ty : ((t / w) | 0) + 0.5]];
      const st = ++this._st;
      const g = this._g, par = this._par, stamp = this._stamp, closed = this._closed, heap = this._heap;
      const navArr = NAV[nav], ter = this.terrain, blk = this.blocked;
      const hmul = 1 / SO.NAV_MAX[nav];
      const txi = t % w, tyi = (t / w) | 0;
      const H = (i) => { const dx = Math.abs(i % w - txi), dy = Math.abs(((i / w) | 0) - tyi); return (dx + dy + (1.4142 - 2) * Math.min(dx, dy)) * hmul * 1.05; };
      heap.n = 0;
      g[s] = 0; stamp[s] = st; par[s] = -1;
      heap.push(s, H(s));
      let found = false, iter = 0;
      const fac = (i) => blk[i] ? 0 : navArr[ter[i]];
      while (heap.n) {
        const c = heap.pop();
        if (closed[c] === st) continue;
        closed[c] = st;
        if (c === t) { found = true; break; }
        if (++iter > this.N * 2) break;
        const cx = c % w, cy = (c / w) | 0, gc = g[c];
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const n = ny * w + nx;
            if (closed[n] === st) continue;
            const f = fac(n);
            if (!f) continue;
            if (dx && dy && (!fac(cy * w + nx) || !fac(ny * w + cx))) continue;
            const ng = gc + (dx && dy ? 1.4142 : 1) / f;
            if (stamp[n] !== st || ng < g[n]) { stamp[n] = st; g[n] = ng; par[n] = c; heap.push(n, ng + H(n)); }
          }
        }
      }
      if (!found) return null;
      const tiles = [];
      for (let c = t; c >= 0; c = par[c]) tiles.push(c);
      tiles.reverse();
      const pts = tiles.map(i => [i % w + 0.5, ((i / w) | 0) + 0.5]);
      pts[0] = [sx, sy];
      if (exact) pts[pts.length - 1] = [tx, ty];
      return this._smooth(nav, pts);
    }
    _los(nav, ax, ay, bx, by) {
      const d = Math.hypot(bx - ax, by - ay);
      const n = Math.ceil(d / 0.3);
      const f0 = this.passXY(nav, ax, ay), f1 = this.passXY(nav, bx, by);
      const minF = Math.min(f0 || 1, f1 || 1) * 0.95;
      for (let k = 1; k < n; k++) {
        const x = ax + (bx - ax) * k / n, y = ay + (by - ay) * k / n;
        const f = this.passXY(nav, x, y);
        if (!f || f < minF) return false;
        // Ecken nicht schneiden
        const fx = this.passXY(nav, x + 0.3, y), fx2 = this.passXY(nav, x - 0.3, y), fy = this.passXY(nav, x, y + 0.3), fy2 = this.passXY(nav, x, y - 0.3);
        if (!fx || !fx2 || !fy || !fy2) return false;
      }
      return true;
    }
    _smooth(nav, pts) {
      if (pts.length <= 2) return pts.slice(1);
      const out = [];
      let i = 0;
      while (i < pts.length - 1) {
        let j = Math.min(pts.length - 1, i + 14);
        while (j > i + 1 && !this._los(nav, pts[i][0], pts[i][1], pts[j][0], pts[j][1])) j--;
        out.push(pts[j]);
        i = j;
      }
      return out;
    }
    pathLength(sx, sy, path) {
      let L = 0, x = sx, y = sy;
      for (const p of path) { L += Math.hypot(p[0] - x, p[1] - y); x = p[0]; y = p[1]; }
      return L;
    }

    /* ====================== Einheiten ====================== */
    _spawn(type, team, owner, x, y) {
      const d = UNITS[type];
      const u = {
        id: this.nextId++, type, def: d, team, owner, x, y, px: x, py: y, z: 0, pz: 0,
        angle: team === 1 ? Math.PI : 0, aim: team === 1 ? Math.PI : 0, pangle: team === 1 ? Math.PI : 0, paim: team === 1 ? Math.PI : 0, hp: d.hp, maxHp: d.hp,
        order: null, path: null, pi: 0, goal: null, needPath: false, chaseT: 0,
        autoT: null, acqT: 0, cd: 0.2 + this.rng() * 0.5, stun: 0, jump: null, jumpCd: 0, empCd: 2,
        stillT: 0, cloaked: false, det: 0, shield: false, moving: false, fireT: 0,
        cargo: d.capacity ? [] : null, cargoN: 0, crew: d.cls === 'veh' ? team >= 0 : true,
        dead: false, boarded: false, stuckT: 0, stuckN: 0, lastX: x, lastY: y, guardX: x, guardY: y,
        healRef: null, healT: 0, sparkT: 0, task: null
      };
      this.units.push(u); this.unitById.set(u.id, u);
      return u;
    }
    _ev(a) { this.events.push(a); }
    drainEvents() { const e = this.events; this.events = []; return e; }

    _orderMove(u, x, y) {
      u.order = { t: 'move', x, y };
      u.goal = { x, y };
      u.needPath = true; u.path = null; u.stuckN = 0;
    }
    _formationSlots(x, y, n, nav) {
      const w = this.w, h = this.h;
      const slots = [];
      let start = (y | 0) * w + (x | 0);
      const ok = i => this.passIdx(nav, i) > 0;
      if (!ok(start)) {
        const comp = this._comp(nav);
        let best = -1, bd = 1e9;
        for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
          const xx = (x | 0) + dx, yy = (y | 0) + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const i = yy * w + xx;
          if (!comp[i]) continue;
          const d = dx * dx + dy * dy;
          if (d < bd) { bd = d; best = i; }
        }
        if (best < 0) return slots;
        start = best;
      }
      const seen = new Set([start]), q = [start];
      for (let qi = 0; qi < q.length && slots.length < n; qi++) {
        const c = q[qi];
        slots.push(c);
        const cx = c % w, cy = (c / w) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (!seen.has(ni) && ok(ni)) { seen.add(ni); q.push(ni); }
        }
      }
      return slots;
    }
    _groupMove(units, x, y) {
      if (!units.length) return;
      x = U.clamp(x, 0.1, this.w - 0.1); y = U.clamp(y, 0.1, this.h - 0.1);
      if (units.length === 1) { this._orderMove(units[0], x, y); return; }
      const groundNav = units.some(u => u.def.nav !== 'hover') ? 'inf' : 'hover';
      const slots = this._formationSlots(x, y, units.length + 4, groundNav);
      const sorted = units.slice().sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
      const used = new Set();
      for (const u of sorted) {
        let pick = -1;
        for (const s of slots) if (!used.has(s) && this.passIdx(u.def.nav, s)) { pick = s; break; }
        if (pick >= 0) {
          used.add(pick);
          const jx = (U.hash2(u.id, pick, 3) - 0.5) * 0.3, jy = (U.hash2(pick, u.id, 5) - 0.5) * 0.3;
          this._orderMove(u, pick % this.w + 0.5 + jx, ((pick / this.w) | 0) + 0.5 + jy);
        } else this._orderMove(u, x, y);
      }
    }

    _computePath(u) {
      const g = u.goal;
      if (!g) return;
      const d = u.def;
      if (d.jump && u.jumpCd <= 0) {
        const direct = Math.hypot(g.x - u.x, g.y - u.y);
        if (direct > 2.5) {
          const comp = this._comp('inf');
          const cs = comp[(u.y | 0) * this.w + (u.x | 0)], ct = this.compAt('inf', g.x, g.y);
          let need = cs !== ct || !ct;
          let path = null;
          if (!need) {
            path = this.findPath('inf', u.x, u.y, g.x, g.y);
            if (!path || this.pathLength(u.x, u.y, path) > direct * 1.6 + 4) need = true;
          }
          if (need) {
            const land = this._jumpLanding(u, g.x, g.y, ct, cs);
            if (land) { this._startJump(u, land); return; }
          }
          if (path) { u.path = path; u.pi = 0; return; }
        }
      }
      u.path = this.findPath(d.nav, u.x, u.y, g.x, g.y);
      u.pi = 0;
      if (!u.path && u.order && u.order.t === 'move') u.order = null;
    }
    _jumpLanding(u, gx, gy, ct, cs) {
      const R = u.def.jump.range;
      const D = Math.hypot(gx - u.x, gy - u.y);
      const dx = (gx - u.x) / D, dy = (gy - u.y) / D;
      const comp = this._comp('inf');
      let fallback = null;
      for (let d = Math.min(R, D); d >= 1.5; d -= 0.5) {
        for (const off of [0, 0.8, -0.8, 1.6, -1.6]) {
          const x = u.x + dx * d - dy * off, y = u.y + dy * d + dx * off;
          if (x < 0 || y < 0 || x >= this.w || y >= this.h) continue;
          const i = (y | 0) * this.w + (x | 0);
          if (!comp[i]) continue;
          if (ct && comp[i] === ct) return { x: (x | 0) + 0.5, y: (y | 0) + 0.5 };
          if (!fallback && comp[i] !== cs && Math.hypot(gx - x, gy - y) < D - 2) fallback = { x: (x | 0) + 0.5, y: (y | 0) + 0.5 };
        }
      }
      return fallback;
    }
    _startJump(u, p) {
      const dist = Math.hypot(p.x - u.x, p.y - u.y);
      u.jump = { sx: u.x, sy: u.y, tx: p.x, ty: p.y, t: 0, dur: Math.max(0.55, dist / 8) };
      u.path = null;
      u.jumpCd = u.def.jump.cd;
      this.stats[u.team].jumps++;
      this._ev(['j', u.id]);
    }
    _updateJump(u, dt) {
      const j = u.jump;
      j.t += dt;
      const k = Math.min(1, j.t / j.dur);
      u.x = j.sx + (j.tx - j.sx) * k; u.y = j.sy + (j.ty - j.sy) * k;
      u.z = Math.sin(Math.PI * k) * 1.5;
      u.angle = Math.atan2(j.ty - j.sy, j.tx - j.sx);
      if (k >= 1) {
        u.jump = null; u.z = 0;
        if (u.goal && u.order && Math.hypot(u.goal.x - u.x, u.goal.y - u.y) > 0.4) u.needPath = true;
        else if (u.order && u.order.t === 'move') u.order = null;
      }
    }

    _turn(u, target, rate, dt) {
      let d = target - u.angle;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      const m = rate * dt;
      u.angle += Math.abs(d) <= m ? d : Math.sign(d) * m;
    }
    _step(u, tx, ty, dt) {
      const d = u.def;
      const f = this.passXY(d.nav, u.x, u.y) || 0.6;
      const step = d.speed * f * dt;
      const dx = tx - u.x, dy = ty - u.y;
      const dist = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      if (d.cls === 'veh') {
        this._turn(u, ang, 7, dt);
        let diff = Math.abs(ang - u.angle) % (Math.PI * 2);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        if (diff > 1.4 && dist > 0.3) return false; // erst drehen
      } else u.angle = ang;
      if (dist <= step) { this._tryPos(u, tx, ty); return true; }
      this._tryPos(u, u.x + dx / dist * step, u.y + dy / dist * step);
      return false;
    }
    _tryPos(u, nx, ny) {
      const nav = u.def.nav;
      if (this.passXY(nav, nx, ny)) { u.x = nx; u.y = ny; return true; }
      if (this.passXY(nav, nx, u.y)) { u.x = nx; return true; }
      if (this.passXY(nav, u.x, ny)) { u.y = ny; return true; }
      return false;
    }
    _follow(u, dt) {
      if (!u.path) return true;
      const wp = u.path[u.pi];
      if (!wp) { u.path = null; return true; }
      const last = u.pi === u.path.length - 1;
      const reached = this._step(u, wp[0], wp[1], dt);
      if (reached || (!last && Math.hypot(wp[0] - u.x, wp[1] - u.y) < 0.25)) {
        u.pi++;
        if (u.pi >= u.path.length) { u.path = null; return true; }
      }
      return false;
    }
    _stuckCheck(u, dt) {
      if (!u.path) { u.stuckT = 0; return; }
      u.stuckT += dt;
      if (u.stuckT < 1.2) return;
      const prog = Math.hypot(u.x - u.lastX, u.y - u.lastY);
      u.lastX = u.x; u.lastY = u.y; u.stuckT = 0;
      if (prog < u.def.speed * 0.25) {
        u.stuckN++;
        if (u.stuckN > 3) {
          u.path = null;
          if (u.order && u.order.t === 'move') u.order = null;
          u.stuckN = 0;
        } else u.needPath = true;
      } else u.stuckN = 0;
    }

    /* ---------- Ziel-Referenzen: {k:'u'|'b'|'br'|'ba', id} ---------- */
    resolve(ref) {
      if (!ref) return null;
      switch (ref.k) {
        case 'u': { const u = this.unitById.get(ref.id); return u && !u.dead && !u.boarded ? u : null; }
        case 'b': { const b = this.buildings[ref.id]; return b && b.alive ? b : null; }
        case 'br': { const b = this.bridges[ref.id]; return b && b.state === 1 ? b : null; }
        case 'ba': { const b = this.barriers[ref.id]; return b && b.alive ? b : null; }
      }
      return null;
    }
    _armor(k, e) { return k === 'u' ? e.def.armor : k === 'b' ? 'building' : k === 'br' ? 'bridge' : 'barrier'; }
    _teamOf(k, e) { return k === 'u' || k === 'b' ? e.team : -2; }
    /** nächster Punkt des Ziels zu (fx,fy) → [x,y,radius] */
    _aimPoint(k, e, fx, fy) {
      if (k === 'u') return [e.x, e.y, e.def.radius];
      if (k === 'b') return [U.clamp(fx, e.x + 0.2, e.x + e.w - 0.2), U.clamp(fy, e.y + 0.2, e.y + e.h - 0.2), 0.3];
      if (k === 'ba') return [e.x + 0.5, e.y + 0.5, 0.45];
      let best = null, bd = 1e9;
      for (const t of e.tiles) {
        const x = t % this.w + 0.5, y = ((t / this.w) | 0) + 0.5;
        const d = (x - fx) ** 2 + (y - fy) ** 2;
        if (d < bd) { bd = d; best = [x, y, 0.45]; }
      }
      return best;
    }
    canSee(team, u) { return !u.cloaked || u.team === team || (u.det & (1 << team)) !== 0; }

    /* ---------------------- Spatial Grid ----------------------- */
    _buildGrid() {
      for (const c of this.cells) c.length = 0;
      for (const u of this.units) {
        if (u.dead) continue;
        const cx = U.clamp((u.x / CELL) | 0, 0, this.gw - 1), cy = U.clamp((u.y / CELL) | 0, 0, this.gh - 1);
        this.cells[cy * this.gw + cx].push(u);
      }
    }
    near(x, y, r, out) {
      out = out || [];
      const x0 = U.clamp(((x - r) / CELL) | 0, 0, this.gw - 1), x1 = U.clamp(((x + r) / CELL) | 0, 0, this.gw - 1);
      const y0 = U.clamp(((y - r) / CELL) | 0, 0, this.gh - 1), y1 = U.clamp(((y + r) / CELL) | 0, 0, this.gh - 1);
      const r2 = (r + 0.7) * (r + 0.7);
      for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
        const cell = this.cells[cy * this.gw + cx];
        for (let k = 0; k < cell.length; k++) {
          const u = cell[k];
          if (u.dead || u.boarded) continue;
          const dx = u.x - x, dy = u.y - y;
          if (dx * dx + dy * dy <= r2) out.push(u);
        }
      }
      return out;
    }

    /* ========================= Kommandos ========================= */
    command(slot, c) {
      const pl = this.players[slot];
      if (!pl || this.winner !== -1 || !c || typeof c !== 'object') return;
      const ids = Array.isArray(c.ids) ? c.ids.slice(0, 120) : [];
      const units = [];
      for (const id of ids) { const u = this.unitById.get(id); if (u && !u.dead && !u.boarded && u.owner === slot) units.push(u); }
      const num = v => typeof v === 'number' && isFinite(v);
      switch (c.t) {
        case 'move':
          if (!num(c.x) || !num(c.y)) return;
          this._groupMove(units, c.x, c.y);
          break;
        case 'attack': {
          const ref = c.ref && ['u', 'b', 'br', 'ba'].indexOf(c.ref.k) >= 0 ? { k: c.ref.k, id: c.ref.id | 0 } : null;
          const tgt = this.resolve(ref);
          if (!tgt) return;
          const tt = this._teamOf(ref.k, tgt);
          if (tt === pl.team) return;
          const armor = this._armor(ref.k, tgt);
          const movers = [];
          for (const u of units) {
            const wpn = u.def.weapon;
            if (wpn && (MULT[wpn.type][armor] || 0) > 0) { u.order = { t: 'attack', ref }; u.path = null; u.chaseT = 0; }
            else movers.push(u);
          }
          if (movers.length) { const ap = this._aimPoint(ref.k, tgt, movers[0].x, movers[0].y); this._groupMove(movers, ap[0], ap[1]); }
          break;
        }
        case 'enter': {
          const v = this.unitById.get(c.target | 0);
          if (!v || v.dead || v.def.cls !== 'veh') return;
          const inf = units.filter(u => u.def.cls === 'inf');
          let space = v.team < 0 ? 1 : (v.team === pl.team && v.cargo ? v.def.capacity - v.cargo.length : 0);
          inf.sort((a, b) => Math.hypot(a.x - v.x, a.y - v.y) - Math.hypot(b.x - v.x, b.y - v.y));
          const rest = [];
          for (const u of inf) {
            if (space > 0) { u.order = { t: 'enter', id: v.id }; u.path = null; u.chaseT = 0; space--; } else rest.push(u);
          }
          const others = units.filter(u => u.def.cls !== 'inf').concat(rest);
          if (others.length) this._groupMove(others, v.x, v.y);
          break;
        }
        case 'repair': {
          const br = this.bridges[c.bridge | 0];
          if (!br || br.state === 1) return;
          const pio = units.filter(u => u.def.key === 'pioneer');
          pio.forEach(u => { u.order = { t: 'repair', id: br.id }; u.path = null; u.chaseT = 0; });
          const others = units.filter(u => u.def.key !== 'pioneer');
          if (others.length && br.edge.length) {
            const e = br.edge[0];
            this._groupMove(others, e % this.w + 0.5, ((e / this.w) | 0) + 0.5);
          }
          break;
        }
        case 'repairT': {
          const b = this.buildings[c.target | 0];
          if (!b || b.kind !== 'turret' || b.alive) return;
          units.filter(u => u.def.key === 'pioneer').forEach(u => { u.order = { t: 'repairT', id: b.id }; u.path = null; u.chaseT = 0; });
          break;
        }
        case 'unload':
          units.forEach(u => { if (u.cargo && u.cargo.length) this._unload(u, false); });
          break;
        case 'stop':
          units.forEach(u => { u.order = null; u.path = null; u.needPath = false; u.guardX = u.x; u.guardY = u.y; });
          break;
        case 'produce': {
          const b = this.buildings[c.b | 0];
          if (!b || !b.prod || b.ctrl !== slot || b.def.produces.indexOf(c.u) < 0) return;
          if (b.prod.type !== c.u) { b.prod.type = c.u; b.prod.t = 0; }
          break;
        }
        case 'rally': {
          const b = this.buildings[c.b | 0];
          if (!b || !b.prod || b.ctrl !== slot) return;
          b.rally = num(c.x) && num(c.y) ? { x: U.clamp(c.x, 0, this.w), y: U.clamp(c.y, 0, this.h) } : null;
          break;
        }
      }
    }

    /* ======================== Simulation ======================== */
    step() {
      if (this.winner !== -1 || this.view) return;
      const dt = this.dt;
      this.tick++; this.time += dt;
      this._pathBudget = 28;
      this._buildGrid();
      for (const ai of this.ais) ai.update(dt);
      this._auras();
      const n = this.units.length;
      for (let i = 0; i < n; i++) this._updateUnit(this.units[i], dt);
      this._separate();
      for (const b of this.buildings) this._updateBuilding(b, dt);
      this._updateShots(dt);
      this._buildGrid();
      this._captures();
      this._cleanup();
      this._production(dt);
      this._recount();
      this._rulesCheck(dt);
    }

    _auras() {
      const drones = [];
      for (const u of this.units) {
        u.shield = false; u.det = 0;
        if (u.def.shield && u.crew && u.team >= 0 && !u.dead) drones.push(u);
      }
      for (const d of drones) {
        for (const v of this.near(d.x, d.y, d.def.shield.radius)) if (v.team === d.team && Math.hypot(v.x - d.x, v.y - d.y) <= d.def.shield.radius) v.shield = true;
      }
      for (const u of this.units) {
        if (!u.cloaked) continue;
        for (const v of this.near(u.x, u.y, 7.5)) {
          if (v.team < 0 || v.team === u.team) continue;
          const d = Math.hypot(v.x - u.x, v.y - u.y);
          if (d <= 2.2 || (v.def.detect && v.crew && d <= v.def.detect)) u.det |= 1 << v.team;
        }
        for (const b of this.buildings) if (b.alive && b.def.weapon && b.team >= 0 && b.team !== u.team && Math.hypot(b.cx - u.x, b.cy - u.y) <= 3) u.det |= 1 << b.team;
      }
    }

    _updateUnit(u, dt) {
      u.px = u.x; u.py = u.y; u.pz = u.z; u.pangle = u.angle; u.paim = u.aim;
      if (u.dead || u.boarded) return;
      if (u.fireT > 0) u.fireT -= dt;
      if (u.team < 0) { u.moving = false; return; }
      if (u.cd > 0) u.cd -= dt;
      if (u.jumpCd > 0) u.jumpCd -= dt;
      if (u.empCd > 0) u.empCd -= dt;
      if (u.jump) { this._updateJump(u, dt); return; }
      if (u.stun > 0) { u.stun -= dt; return; }
      if (u.needPath && this._pathBudget > 0) { this._pathBudget--; u.needPath = false; this._computePath(u); if (u.jump) return; }
      const o = u.order;
      if (o) {
        switch (o.t) {
          case 'move':
            if (u.path) {
              if (this._follow(u, dt)) {
                if (u.goal && Math.hypot(u.goal.x - u.x, u.goal.y - u.y) > 0.8 && u.stuckN < 3 && !u.retried) { u.retried = true; u.needPath = true; }
                else { u.order = null; u.retried = false; u.guardX = u.x; u.guardY = u.y; }
              }
            } else if (!u.needPath) { u.order = null; u.guardX = u.x; u.guardY = u.y; }
            break;
          case 'attack': this._doAttack(u, dt); break;
          case 'enter': this._doEnter(u, dt); break;
          case 'repair': this._doRepair(u, dt); break;
          case 'repairT': this._doRepairT(u, dt); break;
          default: u.order = null;
        }
      } else this._idleGuard(u, dt);
      if (u.dead || u.boarded) return;
      this._stuckCheck(u, dt);
      if (u.def.empAbility) this._tryEmp(u);
      if (u.def.heal && (!u.order || u.order.t === 'move')) this._tryHeal(u, dt);
      this._fire(u);
      if (u.def.cloak) {
        if (u.moving || u.path || u.fireT > 0) u.stillT = 0; else u.stillT += dt;
        u.cloaked = u.stillT >= u.def.cloak.delay;
      }
    }

    _chase(u, x, y, dt) {
      u.chaseT -= dt;
      if ((!u.path && !u.needPath) || u.chaseT <= 0) {
        if (!u.goal || Math.hypot(u.goal.x - x, u.goal.y - y) > 0.6 || !u.path) { u.goal = { x, y }; u.needPath = true; }
        u.chaseT = 1.2;
      }
      if (u.path) this._follow(u, dt);
    }
    _doAttack(u, dt) {
      const ref = u.order.ref;
      const tgt = this.resolve(ref);
      if (!tgt || (ref.k === 'u' && (!this.canSee(u.team, tgt) || tgt.team === u.team)) || (ref.k === 'b' && tgt.team === u.team)) { u.order = null; u.path = null; u.guardX = u.x; u.guardY = u.y; return; }
      const ap = this._aimPoint(ref.k, tgt, u.x, u.y);
      const d = Math.hypot(ap[0] - u.x, ap[1] - u.y) - ap[2];
      if (d <= u.def.weapon.range) { u.path = null; u.needPath = false; u.chaseT = 0; return; }
      let gx = ap[0], gy = ap[1];
      if (ref.k === 'br' && tgt.edge.length) {
        let best = null, bd = 1e9;
        for (const e of tgt.edge) { const x = e % this.w + 0.5, y = ((e / this.w) | 0) + 0.5; const dd = (x - u.x) ** 2 + (y - u.y) ** 2; if (dd < bd) { bd = dd; best = [x, y]; } }
        gx = best[0]; gy = best[1];
      }
      this._chase(u, gx, gy, dt);
    }
    _doEnter(u, dt) {
      const v = this.unitById.get(u.order.id);
      const ok = v && !v.dead && !v.boarded && ((v.team < 0 && v.def.cls === 'veh') || (v.team === u.team && v.cargo && v.cargo.length < v.def.capacity));
      if (!ok) { u.order = null; u.path = null; return; }
      if (Math.hypot(v.x - u.x, v.y - u.y) <= v.def.radius + u.def.radius + 0.4) {
        if (v.team < 0) {
          v.team = u.team; v.owner = u.owner; v.crew = true; v.order = null; v.path = null; v.guardX = v.x; v.guardY = v.y; v.stun = 0;
          v.cd = 0.5;
          u.dead = true; u.hijacked = true;
          this.stats[u.team].hijacks++;
          this._ev(['k', v.id, v.team]);
        } else {
          u.boarded = true; u.order = null; u.path = null;
          v.cargo.push(u); v.cargoN = v.cargo.length;
          this.unitById.delete(u.id);
          this._ev(['u', v.id]);
        }
        return;
      }
      this._chase(u, v.x, v.y, dt);
    }
    _doRepair(u, dt) {
      const br = this.bridges[u.order.id];
      if (!br || br.state === 1) { u.order = null; u.path = null; return; }
      let best = null, bd = 1e9;
      for (const t of br.tiles) { const x = t % this.w + 0.5, y = ((t / this.w) | 0) + 0.5; const d = Math.hypot(x - u.x, y - u.y); if (d < bd) { bd = d; best = [x, y]; } }
      if (bd <= 1.6) {
        u.path = null; u.needPath = false;
        u.angle = Math.atan2(best[1] - u.y, best[0] - u.x);
        br.repair += dt / C.BRIDGE_REPAIR_TIME;
        u.sparkT -= dt;
        if (u.sparkT <= 0) { u.sparkT = 0.5; this._ev(['p', +best[0].toFixed(2), +best[1].toFixed(2)]); }
        if (br.repair >= 1) this._repairBridge(br, u.team);
        return;
      }
      // nächstes erreichbares Ufer-Feld
      const comp = this._comp('inf');
      const cs = comp[(u.y | 0) * this.w + (u.x | 0)];
      let eb = null, ed = 1e9;
      for (const e of br.edge) { if (comp[e] !== cs) continue; const x = e % this.w + 0.5, y = ((e / this.w) | 0) + 0.5; const d = (x - u.x) ** 2 + (y - u.y) ** 2; if (d < ed) { ed = d; eb = [x, y]; } }
      if (!eb) { u.order = null; u.path = null; return; }
      this._chase(u, eb[0], eb[1], dt);
    }
    _doRepairT(u, dt) {
      const b = this.buildings[u.order.id];
      if (!b || b.alive) { u.order = null; u.path = null; return; }
      const ap = this._aimPoint('b', b, u.x, u.y);
      if (Math.hypot(ap[0] - u.x, ap[1] - u.y) <= 1.6) {
        u.path = null; u.needPath = false;
        b.repair += dt / C.TURRET_REPAIR_TIME;
        u.sparkT -= dt;
        if (u.sparkT <= 0) { u.sparkT = 0.5; this._ev(['p', +b.cx.toFixed(2), +b.cy.toFixed(2)]); }
        if (b.repair >= 1) {
          b.alive = true; b.hp = b.maxHp * 0.5; b.repair = 0; b.team = u.team; b.ctrl = u.owner; b.cd = 1;
          this._ev(['t', b.id, 1]);
          u.order = null;
        }
        return;
      }
      this._chase(u, ap[0], ap[1], dt);
    }
    _idleGuard(u, dt) {
      if (!u.def.weapon || !u.autoT) return;
      const tgt = this.resolve(u.autoT);
      if (!tgt) return;
      const ap = this._aimPoint(u.autoT.k, tgt, u.x, u.y);
      const d = Math.hypot(ap[0] - u.x, ap[1] - u.y) - ap[2];
      if (d <= u.def.weapon.range) return;
      if (Math.hypot(u.x - u.guardX, u.y - u.guardY) > 5 || d > u.def.weapon.range + 3) {
        // zurück zur Wachposition
        if (Math.hypot(u.x - u.guardX, u.y - u.guardY) > 0.5) this._step(u, u.guardX, u.guardY, dt);
        return;
      }
      this._step(u, ap[0], ap[1], dt);
    }

    /* ----------------------------- Kampf ----------------------------- */
    _acquire(u, radius) {
      const w = u.def.weapon;
      let best = null, bs = 0;
      const myT = u.team;
      for (const v of this.near(u.x, u.y, radius + 0.7)) {
        if (v.team < 0 || v.team === myT || !this.canSee(myT, v) || v.z > 0.5) continue;
        const d = Math.hypot(v.x - u.x, v.y - u.y) - v.def.radius;
        if (d > radius) continue;
        let m = MULT[w.type][v.def.armor];
        if (u.def.driverKill && v.def.cls === 'veh' && v.crew) m = Math.max(m, v.def.exposure * 4);
        if (m <= 0.05) continue;
        const s = m * (1.4 - (v.hp / v.maxHp) * 0.4) / (1 + Math.max(0, d) * 0.15);
        if (s > bs) { bs = s; best = { k: 'u', id: v.id }; }
      }
      const mb = MULT[w.type].building;
      if (mb > 0) for (const b of this.buildings) {
        if (!b.alive || !b.def.weapon || b.team < 0 || b.team === myT) continue;
        const ap = this._aimPoint('b', b, u.x, u.y);
        const d = Math.hypot(ap[0] - u.x, ap[1] - u.y);
        if (d > radius) continue;
        const s = mb * (b.kind === 'hq' ? 0.5 : 0.8) / (1 + d * 0.15);
        if (s > bs) { bs = s; best = { k: 'b', id: b.id }; }
      }
      return best;
    }
    _inRange(u, ref, tgt, range) {
      const ap = this._aimPoint(ref.k, tgt, u.x, u.y);
      return Math.hypot(ap[0] - u.x, ap[1] - u.y) - ap[2] <= range;
    }
    _validAuto(u, ref, tgt) {
      if (!tgt) return false;
      if (ref.k === 'u') return tgt.team >= 0 && tgt.team !== u.team && this.canSee(u.team, tgt) && tgt.z <= 0.5;
      if (ref.k === 'b') return tgt.team >= 0 && tgt.team !== u.team;
      return true;
    }
    _fire(u) {
      const wpn = u.def.weapon;
      if (!wpn) return;
      const idle = !u.order;
      if (--u.acqT <= 0 || (u.autoT && !this._validAuto(u, u.autoT, this.resolve(u.autoT)))) {
        u.autoT = this._acquire(u, wpn.range + (idle ? 3 : 0.3));
        u.acqT = 5 + (u.id % 3);
      }
      let ref = null, tgt = null;
      if (u.order && u.order.t === 'attack') {
        tgt = this.resolve(u.order.ref);
        if (tgt && this._inRange(u, u.order.ref, tgt, wpn.range)) ref = u.order.ref;
      }
      if (!ref && u.autoT) {
        tgt = this.resolve(u.autoT);
        if (tgt && this._inRange(u, u.autoT, tgt, wpn.range)) ref = u.autoT;
      }
      if (!ref) return;
      const ap = this._aimPoint(ref.k, tgt, u.x, u.y);
      u.aim = Math.atan2(ap[1] - u.y, ap[0] - u.x);
      if (u.def.cls === 'inf' && (!u.path || u.order && u.order.t === 'attack')) u.angle = u.aim;
      if (u.cd > 0) return;
      this._shoot(u.x, u.y, u.team, u.id, wpn, ref, ap[0], ap[1], u.def);
      u.cd = wpn.cd * (0.92 + this.rng() * 0.16);
      u.fireT = 0.15;
      if (u.def.cloak) { u.stillT = 0; u.cloaked = false; }
    }
    _shoot(x, y, team, src, wpn, ref, tx, ty, def) {
      const d = Math.hypot(tx - x, ty - y);
      this.shots.push({
        type: wpn.type, x, y, ref, tx, ty, t: d / wpn.speed, dmg: wpn.dmg, splash: wpn.splash || 0, team, src,
        demolish: (def && def.demolish) || 1, sniper: !!(def && def.driverKill)
      });
      this._ev(['f', src, +x.toFixed(2), +y.toFixed(2), +tx.toFixed(2), +ty.toFixed(2), W_IDX[wpn.type], +(d / wpn.speed).toFixed(3)]);
    }
    _updateShots(dt) {
      let j = 0;
      for (const s of this.shots) {
        s.t -= dt;
        if (s.ref) {
          const tgt = this.resolve(s.ref);
          if (tgt && s.ref.k === 'u') { s.tx = tgt.x; s.ty = tgt.y; }
        }
        if (s.t > 0) { this.shots[j++] = s; continue; }
        this._impact(s);
      }
      this.shots.length = j;
    }
    _impact(s) {
      if (s.type === 'emp') { this._empBurst(s.tx, s.ty, s.empR, s.empDur, s.team); return; }
      const tgt = this.resolve(s.ref);
      if (tgt) this._damage(s.ref, tgt, s.dmg, s);
      if (s.splash > 0) {
        for (const v of this.near(s.tx, s.ty, s.splash)) {
          if (v.team < 0 || v.team === s.team || (s.ref.k === 'u' && v.id === s.ref.id) || v.z > 0.5) continue;
          const d = Math.hypot(v.x - s.tx, v.y - s.ty);
          if (d > s.splash) continue;
          this._damage({ k: 'u', id: v.id }, v, s.dmg * 0.5 * (1 - d / (s.splash * 1.6)), s, true);
        }
      }
      if (s.type !== 'bullet' && s.type !== 'sniper') this._ev(['h', +s.tx.toFixed(2), +s.ty.toFixed(2), W_IDX[s.type]]);
    }
    _damage(ref, tgt, dmg, s, splash) {
      const armor = this._armor(ref.k, tgt);
      let m = MULT[s.type][armor] || 0;
      if (s.demolish > 1 && (armor === 'bridge' || armor === 'barrier' || armor === 'building')) m *= s.demolish;
      if (ref.k === 'u') {
        if (tgt.team === s.team) return;
        if (tgt.shield) m *= UNITS.drone.shield.mult;
        if (s.sniper && !splash && tgt.def.cls === 'veh' && tgt.crew && tgt.team >= 0 && this.rng() < tgt.def.exposure) { this._driverKill(tgt, s.team); return; }
      } else if (ref.k === 'b') {
        if (tgt.def.indestructible || tgt.team === s.team) return;
        if (tgt.def.fortify) m *= tgt.def.fortify;
      }
      const a = dmg * m;
      if (a <= 0) return;
      tgt.hp -= a;
      if (ref.k === 'u') {
        if (tgt.hp <= 0) this._killUnit(tgt, s.team);
      } else if (ref.k === 'b') {
        tgt.lastHit = this.time;
        if (tgt.kind === 'hq') {
          const st = this.stats[tgt.team];
          st.hqMinFrac = Math.min(st.hqMinFrac, Math.max(0, tgt.hp / tgt.maxHp));
          if (!tgt.alertT || this.time - tgt.alertT > 6) { tgt.alertT = this.time; this._ev(['q', tgt.team, tgt.id]); }
        }
        if (tgt.hp <= 0) this._destroyBuilding(tgt);
      } else if (ref.k === 'br') {
        if (tgt.hp <= 0) this._destroyBridge(tgt, s.team);
      } else if (ref.k === 'ba') {
        if (tgt.hp <= 0) this._destroyBarrier(tgt);
      }
    }
    _killUnit(u, byTeam) {
      if (u.dead) return;
      u.dead = true; u.hp = 0;
      if (u.team >= 0) this.stats[u.team].losses++;
      if (byTeam >= 0 && byTeam !== u.team) this.stats[byTeam].kills++;
      if (u.cargo && u.cargo.length) this._unload(u, true);
      this._ev(['x', +u.x.toFixed(2), +u.y.toFixed(2), u.def.cls === 'veh' ? (u.def.value >= 4 ? 2 : 1) : 0, u.team, u.def.idx]);
    }
    _driverKill(v, byTeam) {
      const old = v.team;
      if (old >= 0) this.stats[old].losses++;
      if (byTeam >= 0) this.stats[byTeam].driverKills++;
      if (v.cargo && v.cargo.length) this._unload(v, true);
      v.team = -1; v.owner = -1; v.crew = false; v.order = null; v.path = null; v.needPath = false;
      v.cloaked = false; v.stillT = 0; v.stun = 0; v.autoT = null; v.task = null;
      this._ev(['d', v.id, old]);
    }
    _unload(v, eject) {
      const w = this.w;
      for (const c of v.cargo) {
        let px = v.x, py = v.y, placed = false;
        for (let r = 0; r < 4 && !placed; r++) for (let dy = -r; dy <= r && !placed; dy++) for (let dx = -r; dx <= r && !placed; dx++) {
          const x = (v.x | 0) + dx, y = (v.y | 0) + dy;
          if (x < 0 || y < 0 || x >= w || y >= this.h) continue;
          if (this.passIdx('inf', y * w + x)) { px = x + 0.5 + (this.rng() - 0.5) * 0.4; py = y + 0.5 + (this.rng() - 0.5) * 0.4; placed = true; }
        }
        c.boarded = false; c.order = null; c.path = null; c.needPath = false; c.task = null;
        c.x = c.px = px; c.y = c.py = py; c.guardX = px; c.guardY = py;
        if (!placed) { c.dead = true; continue; }
        if (eject) c.hp = Math.max(1, c.hp * 0.5);
        if (c.team !== v.team && v.team >= 0) { c.team = v.team; c.owner = v.owner; }
        this.units.push(c); this.unitById.set(c.id, c);
      }
      v.cargo.length = 0; v.cargoN = 0;
      this._ev(['u', v.id]);
    }
    _destroyBuilding(b) {
      b.alive = false; b.hp = 0; b.repair = 0; b.stun = 0;
      this._ev(['x', +b.cx.toFixed(2), +b.cy.toFixed(2), b.kind === 'hq' ? 3 : 2, b.team, -1]);
      this._ev(['t', b.id, 0]);
    }
    _destroyBridge(br, byTeam) {
      br.state = 0; br.hp = 0; br.repair = 0;
      for (const t of br.tiles) this.terrain[t] = T.BROKEN;
      for (const u of this.units) {
        if (u.dead || u.jump || u.def.nav === 'hover') continue;
        if (br.tileSet.has((u.y | 0) * this.w + (u.x | 0))) this._killUnit(u, byTeam);
      }
      if (byTeam >= 0) this.stats[byTeam].bridgesDestroyed++;
      this._navChanged();
      this._ev(['b', br.id, 0]);
      this._ev(['x', +br.cx.toFixed(2), +br.cy.toFixed(2), 2, -1, -1]);
    }
    _repairBridge(br, team) {
      br.state = 1; br.hp = br.maxHp; br.repair = 0;
      for (const t of br.tiles) this.terrain[t] = T.BRIDGE;
      if (team >= 0) this.stats[team].repairs++;
      this._navChanged();
      this._ev(['b', br.id, 1]);
    }
    _destroyBarrier(ba) {
      ba.alive = false; ba.hp = 0;
      this.blocked[ba.idx] = 0; this.barrierAt[ba.idx] = -1;
      this._navChanged();
      this._ev(['r', ba.id]);
      this._ev(['x', ba.x + 0.5, ba.y + 0.5, 1, -1, -1]);
    }
    _navChanged() {
      this.navVersion++; this.terrainVersion++;
      for (const u of this.units) if (u.goal && (u.path || (u.order && u.order.t !== 'attack'))) u.needPath = true;
    }
    _tryEmp(u) {
      if (u.empCd > 0) return;
      const a = u.def.empAbility;
      const cands = [];
      for (const v of this.near(u.x, u.y, a.range)) {
        if (v.def.cls !== 'veh' || v.team < 0 || v.team === u.team || v.stun > 0.5 || !this.canSee(u.team, v)) continue;
        if (Math.hypot(v.x - u.x, v.y - u.y) <= a.range) cands.push([v.x, v.y]);
      }
      for (const b of this.buildings) if (b.kind === 'turret' && b.alive && b.team >= 0 && b.team !== u.team && b.stun <= 0.5 && Math.hypot(b.cx - u.x, b.cy - u.y) <= a.range) cands.push([b.cx, b.cy]);
      if (!cands.length) return;
      let best = cands[0], bn = 0;
      for (const c of cands) {
        let n = 0;
        for (const o of cands) if (Math.hypot(o[0] - c[0], o[1] - c[1]) <= a.radius) n++;
        if (n > bn) { bn = n; best = c; }
      }
      u.empCd = a.cd;
      const d = Math.hypot(best[0] - u.x, best[1] - u.y);
      this.shots.push({ type: 'emp', x: u.x, y: u.y, ref: null, tx: best[0], ty: best[1], t: d / 9, dmg: 0, splash: 0, team: u.team, src: u.id, empR: a.radius, empDur: a.dur });
      this._ev(['f', u.id, +u.x.toFixed(2), +u.y.toFixed(2), +best[0].toFixed(2), +best[1].toFixed(2), W_IDX.emp, +(d / 9).toFixed(3)]);
      u.fireT = 0.2;
    }
    _empBurst(x, y, r, dur, team) {
      for (const v of this.near(x, y, r)) {
        if (v.def.cls !== 'veh' || v.team === team || v.team < 0) continue;
        if (Math.hypot(v.x - x, v.y - y) <= r) { v.stun = Math.max(v.stun, dur); v.path = v.path; }
      }
      for (const b of this.buildings) if (b.kind === 'turret' && b.alive && b.team !== team && Math.hypot(b.cx - x, b.cy - y) <= r + 0.5) b.stun = Math.max(b.stun, dur);
      this._ev(['e', +x.toFixed(2), +y.toFixed(2)]);
    }
    _tryHeal(u, dt) {
      u.healT -= dt;
      if (u.healT <= 0) {
        u.healT = 0.5;
        u.healRef = null;
        let bd = 1e9;
        for (const v of this.near(u.x, u.y, 2)) {
          if (v.team !== u.team || v.def.cls !== 'veh' || v.hp >= v.maxHp) continue;
          const d = Math.hypot(v.x - u.x, v.y - u.y);
          if (d <= 1.9 && d < bd) { bd = d; u.healRef = { k: 'u', id: v.id }; }
        }
        if (!u.healRef) for (const b of this.buildings) {
          if (!b.alive || b.team !== u.team || !b.def.hp || b.hp >= b.maxHp) continue;
          const ap = this._aimPoint('b', b, u.x, u.y);
          if (Math.hypot(ap[0] - u.x, ap[1] - u.y) <= 2.2) { u.healRef = { k: 'b', id: b.id }; break; }
        }
      }
      const t = this.resolve(u.healRef);
      if (!t) return;
      t.hp = Math.min(t.maxHp, t.hp + u.def.heal * dt * (u.healRef.k === 'b' ? 0.7 : 1));
      u.sparkT -= dt;
      if (u.sparkT <= 0) { u.sparkT = 0.7; const ap = this._aimPoint(u.healRef.k, t, u.x, u.y); this._ev(['p', +ap[0].toFixed(2), +ap[1].toFixed(2)]); }
    }

    _separate() {
      const tmp = [];
      for (const u of this.units) {
        if (u.dead || u.boarded || u.jump) continue;
        tmp.length = 0;
        this.near(u.x, u.y, 1.4, tmp);
        for (const v of tmp) {
          if (v.id <= u.id || v.jump || v.dead) continue;
          let dx = v.x - u.x, dy = v.y - u.y;
          let d = Math.hypot(dx, dy);
          const min = (u.def.radius + v.def.radius) * 0.85;
          if (d >= min) continue;
          if (d < 1e-4) { dx = U.hash2(u.id, v.id, this.tick) - 0.5; dy = U.hash2(v.id, u.id, this.tick) - 0.5; d = Math.hypot(dx, dy) || 1; }
          const push = (min - d) * 0.5;
          const nx = dx / d, ny = dy / d;
          const wu = u.team < 0 ? 0 : (v.team < 0 ? 2 : (u.moving && !v.moving ? 1.4 : !u.moving && v.moving ? 0.6 : 1));
          const wv = v.team < 0 ? 0 : (u.team < 0 ? 2 : 2 - wu);
          if (wu) this._tryPos(u, u.x - nx * push * wu, u.y - ny * push * wu);
          if (wv) this._tryPos(v, v.x + nx * push * wv, v.y + ny * push * wv);
        }
      }
      for (const u of this.units) u.moving = Math.abs(u.x - u.px) + Math.abs(u.y - u.py) > 0.004;
    }

    /* --------------------------- Gebäude --------------------------- */
    _updateBuilding(b, dt) {
      if (b.fireT > 0) b.fireT -= dt;
      if (b.alive && b.def.regen && b.hp < b.maxHp && this.time - (b.lastHit || -99) > 6) b.hp = Math.min(b.maxHp, b.hp + b.def.regen * dt);
      if (!b.alive || !b.def.weapon || b.team < 0) return;
      if (b.stun > 0) { b.stun -= dt; return; }
      if (b.cd > 0) { b.cd -= dt; return; }
      const wpn = b.def.weapon;
      let best = null, bs = 0;
      for (const v of this.near(b.cx, b.cy, wpn.range + 1.5)) {
        if (v.team < 0 || v.team === b.team || !this.canSee(b.team, v) || v.z > 0.5) continue;
        const ap = this._aimPoint('b', b, v.x, v.y);
        const d = Math.hypot(v.x - ap[0], v.y - ap[1]) - v.def.radius;
        if (d > wpn.range) continue;
        const s = (MULT[wpn.type][v.def.armor] + 0.3) / (1 + d * 0.2);
        if (s > bs) { bs = s; best = v; }
      }
      if (!best) { b.cd = 0.25; return; }
      b.aim = Math.atan2(best.y - b.cy, best.x - b.cx);
      this._shoot(b.cx, b.cy - (b.kind === 'hq' ? 0.6 : 0.3), b.team, -(b.id + 1), wpn, { k: 'u', id: best.id }, best.x, best.y, null);
      b.cd = wpn.cd;
      b.fireT = 0.15;
    }

    _production(dt) {
      for (const b of this.buildings) {
        if (!b.prod || !b.alive || b.team < 0 || b.ctrl < 0) continue;
        const pl = this.players[b.ctrl];
        if (!pl) continue;
        const def = UNITS[b.prod.type];
        if (pl.unitCount >= pl.cap) { b.prod.blocked = true; b.prod.t = Math.min(b.prod.t, def.build); continue; }
        b.prod.blocked = false;
        b.prod.t += dt * Math.max(this.teamSpeed[b.team], b.def.minProd || 0) * pl.prodMult;
        if (b.prod.t >= def.build) {
          const u = this._spawnFrom(b, b.prod.type);
          if (u) { b.prod.t = 0; pl.unitCount++; this.stats[b.team].built++; }
          else b.prod.t = def.build;
        }
      }
    }
    _spawnFrom(b, type) {
      const d = UNITS[type], w = this.w;
      const ex = b.exit.x | 0, ey = b.exit.y | 0;
      let spot = null;
      for (let r = 0; r < 4 && !spot; r++) for (let dy = -r; dy <= r && !spot; dy++) for (let dx = -r; dx <= r && !spot; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = ex + dx, y = ey + dy;
        if (x < 0 || y < 0 || x >= w || y >= this.h) continue;
        if (!this.passIdx(d.nav, y * w + x)) continue;
        let crowded = 0;
        for (const v of this.near(x + 0.5, y + 0.5, 0.6)) if (Math.hypot(v.x - x - 0.5, v.y - y - 0.5) < 0.45) crowded++;
        if (crowded < 2) spot = [x + 0.5, y + 0.5];
      }
      if (!spot) return null;
      const u = this._spawn(type, b.team, b.ctrl, spot[0], spot[1]);
      u.angle = Math.PI / 2;
      this._ev(['s', u.id, u.team, b.id]);
      if (b.rally) this._orderMove(u, b.rally.x + (this.rng() - 0.5) * 1.2, b.rally.y + (this.rng() - 0.5) * 1.2);
      else {
        const ax = spot[0] - b.cx, ay = spot[1] - b.cy, al = Math.hypot(ax, ay) || 1;
        const tx = spot[0] + ax / al * 1.6 + (this.rng() - 0.5) * 1.4, ty = spot[1] + ay / al * 1.6 + (this.rng() - 0.5) * 1.4;
        if (this.passXY(d.nav, tx, ty)) this._orderMove(u, tx, ty);
      }
      return u;
    }

    /* --------------------------- Sektoren --------------------------- */
    _captures() {
      const R = C.FLAG_RADIUS;
      for (const s of this.sectorList) {
        if (s.isHQ || !s.flag) continue;
        let mask = 0, cap = null, cd = 1e9;
        for (const v of this.near(s.flag.x, s.flag.y, R + 0.6)) {
          if (v.team < 0 || v.z > 0.3) continue;
          const d = Math.hypot(v.x - s.flag.x, v.y - s.flag.y);
          if (d > R + v.def.radius * 0.5) continue;
          mask |= 1 << v.team;
          if (v.team !== s.team && d < cd) { cd = d; cap = v; }
        }
        if (cap && mask === (1 << cap.team)) this._capture(s, cap.team, cap.owner);
      }
      if (this.rules.hqFlag) for (const f of this.hqFlags) {
        const b = this.buildings[f.b];
        if (!b.alive) continue;
        for (const v of this.near(f.x, f.y, R + 0.6)) {
          if (v.team < 0 || v.team === b.team || v.z > 0.3) continue;
          if (Math.hypot(v.x - f.x, v.y - f.y) <= R + v.def.radius * 0.5) { this._win(v.team, 'flag'); return; }
        }
      }
    }
    _capture(s, team, ctrl) {
      s.team = team; s.ctrl = ctrl;
      for (const b of this.buildings) {
        if (b.sector !== s.id || b.kind === 'hq') continue;
        b.team = team; b.ctrl = ctrl; b.rally = null; b.stun = 0;
        if (b.prod) b.prod.t = 0;
      }
      this.stats[team].captures++;
      this._ev(['c', s.id, team, ctrl]);
    }

    _cleanup() {
      let j = 0;
      for (const u of this.units) {
        if (u.dead) { this.unitById.delete(u.id); continue; }
        if (u.boarded) continue;
        this.units[j++] = u;
      }
      this.units.length = j;
      for (const pl of this.players) if (pl) pl.unitCount = 0;
      for (const u of this.units) {
        if (u.owner < 0) continue;
        const pl = this.players[u.owner];
        if (pl) pl.unitCount += 1 + (u.cargo ? u.cargo.length : 0);
      }
    }

    _recount() {
      const ts = [0, 0], tc = [0, 0];
      for (const s of this.sectorList) if (s.team >= 0) { ts[s.team]++; if (!s.isHQ && s.flag) tc[s.team]++; }
      this.teamSectors = ts; this.teamCapturable = tc;
      const total = Math.max(1, this.sectorList.length);
      for (const t of [0, 1]) {
        this.teamSpeed[t] = C.PROD_BASE + C.PROD_SCALE * ts[t] / total;
        const st = this.stats[t];
        if (ts[t] > st.maxSectors) st.maxSectors = ts[t];
        for (let n = 1; n <= ts[t]; n++) if (st.reach[n] < 0) st.reach[n] = this.time;
      }
    }

    _rulesCheck(dt) {
      if (this.winner !== -1) return;
      const alive = [false, false];
      for (const b of this.buildings) if (b.kind === 'hq' && b.alive) alive[b.team] = true;
      if (!alive[0] && !alive[1]) return this._win(-2, 'hq');
      if (!alive[0]) return this._win(1, 'hq');
      if (!alive[1]) return this._win(0, 'hq');
      const r = this.rules;
      if (r.territory && this.capturableCount > 0) {
        for (const t of [0, 1]) {
          const pct = this.teamCapturable[t] / this.capturableCount * 100;
          if (pct >= r.territory - 0.01) {
            if (this.territoryHold[t] === 0) this._ev(['w', t]);
            this.territoryHold[t] += dt;
            if (this.territoryHold[t] >= C.TERRITORY_HOLD) return this._win(t, 'territory');
          } else this.territoryHold[t] = 0;
        }
      }
      if (r.timeLimit && this.time >= r.timeLimit) {
        const s = this.teamSectors;
        if (s[0] !== s[1]) return this._win(s[0] > s[1] ? 0 : 1, 'time');
        const v = [0, 0];
        for (const u of this.units) if (u.team >= 0) v[u.team] += u.def.value * (u.hp / u.maxHp);
        if (Math.abs(v[0] - v[1]) > 0.5) return this._win(v[0] > v[1] ? 0 : 1, 'time');
        return this._win(-2, 'time');
      }
    }
    _win(team, reason) {
      if (this.winner !== -1) return;
      this.winner = team; this.winReason = reason;
      this._ev(['g', team, reason]);
    }

    /* ---------------------- Hilfen für UI & KI ---------------------- */
    unitAtPoint(x, y, r) {
      let best = null, bd = 1e9;
      for (const u of this.near(x, y, (r || 0.5) + 0.7)) {
        const d = Math.hypot(u.x - x, u.y - y - u.z * 0.5) - u.def.radius - (r || 0.25);
        if (d < 0 && d < bd) { bd = d; best = u; }
      }
      return best;
    }
    buildingAt(x, y) {
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
      const id = this.objAt[(y | 0) * this.w + (x | 0)];
      return id >= 0 ? this.buildings[id] : null;
    }
    bridgeAt(x, y) {
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
      const id = this.bridgeOf[(y | 0) * this.w + (x | 0)];
      return id >= 0 ? this.bridges[id] : null;
    }
    barrierAtXY(x, y) {
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
      const id = this.barrierAt[(y | 0) * this.w + (x | 0)];
      return id >= 0 ? this.barriers[id] : null;
    }
    sectorAt(x, y) {
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
      return this.sectors[this.sectorOf[(y | 0) * this.w + (x | 0)]] || null;
    }
    prodInfo(b) {
      if (!b || !b.prod) return null;
      const pl = this.players[b.ctrl];
      const def = UNITS[b.prod.type];
      const rate = b.team >= 0 ? Math.max(this.teamSpeed[b.team], b.def.minProd || 0) * (pl ? pl.prodMult : 1) : 0;
      return { type: b.prod.type, frac: Math.min(1, b.prod.t / def.build), left: rate > 0 ? Math.max(0, (def.build - b.prod.t) / rate / this.speed) : Infinity, blocked: b.prod.blocked, rate };
    }

    /* ============================ Netcode ============================ */
    encodeSnapshot(events) {
      const u = [];
      for (const v of this.units) {
        let f = 0;
        if (v.moving) f |= 1;
        if (v.stun > 0) f |= 2;
        if (v.cloaked) f |= 4;
        if (v.shield) f |= 8;
        if (v.det & 1) f |= 16;
        if (v.det & 2) f |= 32;
        if (v.fireT > 0) f |= 64;
        if (v.crew) f |= 128;
        if (v.jump) f |= 256;
        u.push(v.id, v.def.idx, v.team, v.owner, Math.round(v.x * 32), Math.round(v.y * 32), Math.round(v.angle * 100), Math.round(v.aim * 100), Math.ceil(v.hp), f, Math.round(v.z * 10), v.cargoN);
      }
      const b = [];
      for (const x of this.buildings) {
        b.push(x.team, x.ctrl, Math.ceil(x.hp), x.alive ? 1 : 0, x.prod ? SO.UNIT_INDEX[x.prod.type] : -1, x.prod ? Math.round(x.prod.t * 10) : 0,
          (x.stun > 0 ? 1 : 0) | (x.prod && x.prod.blocked ? 2 : 0) | (x.fireT > 0 ? 4 : 0), Math.round(x.aim * 100),
          x.rally ? Math.round(x.rally.x * 10) : -1, x.rally ? Math.round(x.rally.y * 10) : -1, Math.round(x.repair * 100));
      }
      const s = [];
      for (const sec of this.sectorList) s.push(sec.id, sec.team, sec.ctrl);
      const br = [];
      for (const x of this.bridges) br.push(x.state, Math.round(x.repair * 100), Math.ceil(x.hp));
      const ba = [];
      for (const x of this.barriers) ba.push(x.alive ? 1 : 0, Math.ceil(x.hp));
      const pc = [];
      for (const p of this.players) if (p) pc.push(p.slot, p.unitCount, p.bot ? 1 : 0);
      return {
        k: this.tick, tm: Math.round(this.time * 100) / 100, u, b, s, br, ba, pc,
        sp: this.teamSpeed.map(x => Math.round(x * 1000) / 1000), th: this.territoryHold.map(x => Math.round(x * 10) / 10),
        wn: this.winner, wr: this.winReason, ev: events || []
      };
    }
    /** Online-Client: Snapshot in die (nur darstellende) Engine übernehmen */
    applySnapshot(sn) {
      const keep = new Map();
      const list = [];
      const A = sn.u;
      for (let k = 0; k < A.length; k += 12) {
        const id = A[k];
        const type = SO.UNIT_KEYS[A[k + 1]];
        let u = this.unitById.get(id);
        const x = A[k + 4] / 32, y = A[k + 5] / 32;
        if (!u || u.type !== type) {
          u = this._spawnView(id, type, x, y);
        } else { u.px = u.x; u.py = u.y; u.pz = u.z; u.pangle = u.angle; u.paim = u.aim; }
        u.team = A[k + 2]; u.owner = A[k + 3]; u.x = x; u.y = y;
        u.angle = A[k + 6] / 100; u.aim = A[k + 7] / 100; u.hp = A[k + 8];
        const f = A[k + 9];
        u.moving = !!(f & 1); u.stun = f & 2 ? 1 : 0; u.cloaked = !!(f & 4); u.shield = !!(f & 8);
        u.det = (f & 16 ? 1 : 0) | (f & 32 ? 2 : 0); u.fireT = f & 64 ? 0.1 : 0; u.crew = !!(f & 128); u.jumping = !!(f & 256);
        u.z = A[k + 10] / 10; u.cargoN = A[k + 11];
        keep.set(id, u); list.push(u);
      }
      this.units = list; this.unitById = keep;
      const B = sn.b;
      for (let i = 0, k = 0; i < this.buildings.length && k < B.length; i++, k += 11) {
        const x = this.buildings[i];
        x.team = B[k]; x.ctrl = B[k + 1]; x.hp = B[k + 2]; x.alive = !!B[k + 3];
        if (x.prod && B[k + 4] >= 0) { x.prod.type = SO.UNIT_KEYS[B[k + 4]]; x.prod.t = B[k + 5] / 10; x.prod.blocked = !!(B[k + 6] & 2); }
        x.stun = B[k + 6] & 1 ? 1 : 0; x.fireT = B[k + 6] & 4 ? 0.1 : 0;
        x.paim = x.aim; x.aim = B[k + 7] / 100;
        x.rally = B[k + 8] >= 0 ? { x: B[k + 8] / 10, y: B[k + 9] / 10 } : null;
        x.repair = B[k + 10] / 100;
      }
      for (let k = 0; k < sn.s.length; k += 3) { const s = this.sectors[sn.s[k]]; if (s) { s.team = sn.s[k + 1]; s.ctrl = sn.s[k + 2]; } }
      let navCh = false;
      for (let i = 0, k = 0; i < this.bridges.length; i++, k += 3) {
        const br = this.bridges[i];
        const st = sn.br[k];
        if (st !== br.state) { br.state = st; for (const t of br.tiles) this.terrain[t] = st ? T.BRIDGE : T.BROKEN; navCh = true; }
        br.repair = sn.br[k + 1] / 100; br.hp = sn.br[k + 2];
      }
      for (let i = 0, k = 0; i < this.barriers.length; i++, k += 2) {
        const ba = this.barriers[i];
        const al = !!sn.ba[k];
        if (al !== ba.alive) { ba.alive = al; this.blocked[ba.idx] = al ? 2 : 0; this.barrierAt[ba.idx] = al ? ba.id : -1; navCh = true; }
        ba.hp = sn.ba[k + 1];
      }
      if (navCh) { this.navVersion++; this.terrainVersion++; }
      for (let k = 0; k < sn.pc.length; k += 3) { const p = this.players[sn.pc[k]]; if (p) { p.unitCount = sn.pc[k + 1]; p.bot = !!sn.pc[k + 2]; } }
      this.tick = sn.k; this.time = sn.tm;
      this.teamSpeed = sn.sp; this.territoryHold = sn.th;
      this.winner = sn.wn; this.winReason = sn.wr;
      this._recountView();
      this._buildGrid();
    }
    _spawnView(id, type, x, y) {
      const d = UNITS[type];
      const u = {
        id, type, def: d, team: 0, owner: 0, x, y, px: x, py: y, z: 0, pz: 0, angle: 0, pangle: 0, aim: 0, paim: 0, hp: d.hp, maxHp: d.hp,
        moving: false, stun: 0, cloaked: false, shield: false, det: 0, fireT: 0, crew: true, cargoN: 0, cargo: null, dead: false, boarded: false, order: null
      };
      return u;
    }
    _recountView() {
      const ts = [0, 0], tc = [0, 0];
      for (const s of this.sectorList) if (s.team >= 0) { ts[s.team]++; if (!s.isHQ && s.flag) tc[s.team]++; }
      this.teamSectors = ts; this.teamCapturable = tc;
    }
  }

  SO.Engine = Engine;
  SO.WEAPON_LIST = WEAPONS;

  if (typeof module !== 'undefined' && module.exports) module.exports = SO;
})(typeof window !== 'undefined' ? window : globalThis);
