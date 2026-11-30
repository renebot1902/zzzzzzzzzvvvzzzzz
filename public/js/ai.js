/* =====================================================================
 * SECTOR OVERRIDE – ai.js
 * Bot-KI (Agent 4) – 3 Stufen: Rekrut, Taktiker, Kommandant.
 * Spielt fair über dieselben Kommandos wie ein Mensch (engine.command).
 * Läuft im Solo-Client und auf dem Server (Lückenfüller in Lobbys).
 * ===================================================================== */
(function (G) {
  'use strict';
  const SO = G.SO = G.SO || {};
  const UNITS = SO.UNITS, U = SO.util;

  const BASE_W = {
    striker: 1.0, gunner: 0.8, marksman: 0.7, rocket: 0.95, pioneer: 0.25, emp: 0.6, jetpack: 0.6,
    buggy: 0.9, tank: 1.25, titan: 0.6, apc: 0.25, hover: 0.5, phantom: 0.6, drone: 0.4
  };
  const SECTOR_VALUE = { barracks: 2, factory: 2.6, lab: 2.4, turret: 0.8 };
  const FAST = { buggy: 3, jetpack: 2.5, hover: 2.6, striker: 1.6, apc: 1.2 };

  class AI {
    constructor(engine, slot, diff, bias) {
      this.e = engine;
      this.slot = slot;
      this.diff = diff;
      this.cfg = SO.DIFFICULTIES[diff] || SO.DIFFICULTIES.taktiker;
      this.bias = bias || {};
      this.rng = U.rng((engine.seed ^ (slot * 7919 + 1013)) >>> 0);
      this.t = 0.5 + this.rng() * this.cfg.think;
      this.team = engine.players[slot].team;
      this.waveT = 0;
      this.lastWave = -999;
      this.waterRatio = this._waterRatio();
    }
    _waterRatio() {
      const t = this.e.terrain;
      let n = 0;
      for (let i = 0; i < t.length; i++) if (t[i] === SO.T.WATER || t[i] === SO.T.BROKEN) n++;
      return n / t.length;
    }
    update(dt) {
      this.t -= dt;
      if (this.t > 0) return;
      this.t = this.cfg.think * (0.85 + this.rng() * 0.3);
      try { this.think(); } catch (err) { if (typeof console !== 'undefined') console.error('KI-Fehler', err); }
    }

    think() {
      const e = this.e, me = this.team;
      const mine = [], enemies = [], neutralVeh = [];
      for (const u of e.units) {
        if (u.dead || u.boarded) continue;
        if (u.owner === this.slot) mine.push(u);
        else if (u.team >= 0 && u.team !== me && e.canSee(me, u)) enemies.push(u);
        else if (u.team < 0 && u.def.cls === 'veh') neutralVeh.push(u);
      }
      this.mine = mine; this.enemies = enemies;
      this.myHQs = e.buildings.filter(b => b.kind === 'hq' && b.alive && b.team === me);
      this.myHQ = this.myHQs.find(b => b.ctrl === this.slot) || this.myHQs[0] || null;
      this.enemyHQs = e.buildings.filter(b => b.kind === 'hq' && b.alive && b.team !== me);
      this._production(mine, enemies);
      this._tactics(mine, enemies, neutralVeh);
    }

    /* ------------------------------ Produktion ------------------------------ */
    _production(mine, enemies) {
      const e = this.e;
      let ev = 0, ei = 0;
      for (const u of enemies) { if (u.def.cls === 'veh') ev += u.def.value; else ei += u.def.value; }
      const tot = ev + ei || 1;
      const evs = ev / tot, eis = ei / tot;
      const count = {};
      for (const u of mine) count[u.type] = (count[u.type] || 0) + 1;
      const myVeh = mine.filter(u => u.def.cls === 'veh').length;
      const broken = e.bridges.filter(b => b.state === 0).length;
      for (const b of e.buildings) {
        if (!b.prod || !b.alive || b.ctrl !== this.slot) continue;
        if (b.prod.t > 0.6 && b._aiSet) continue; // laufende Produktion nicht verwerfen
        const w = {};
        let sum = 0;
        for (const k of b.def.produces) {
          let x = BASE_W[k] || 0.5;
          if (this.cfg.micro > 0) {
            if (k === 'rocket') x *= 1 + 2.2 * evs;
            if (k === 'marksman') x *= 1 + 1.2 * evs + 0.6 * eis;
            if (k === 'emp') x *= 1 + 1.8 * evs;
            if (k === 'phantom') x *= 1 + 1.2 * evs;
            if (k === 'gunner') x *= 1 + 2 * eis;
            if (k === 'tank') x *= 1 + 0.8 * eis;
            if (k === 'buggy') x *= 1 + 0.6 * eis;
          }
          if (k === 'pioneer') {
            const n = count.pioneer || 0;
            if (broken && n < 2) x *= 7;
            else if (n >= 2) x *= 0.05;
          }
          if (k === 'hover' && this.waterRatio > 0.22) x *= 2.6;
          if (k === 'jetpack' && (this.waterRatio > 0.12 || broken)) x *= 1.6;
          if (k === 'drone') x *= (count.drone || 0) ? 0.15 : (myVeh >= 5 ? 3 : 0.6);
          if (k === 'apc') x *= (count.apc || 0) >= 1 ? 0.1 : 1;
          if (e.time < 70 && (k === 'striker' || k === 'buggy' || k === 'jetpack')) x *= 2.2;
          if (this.cfg.micro === 0) x = 0.5 + x * 0.5;
          if (this.bias[k] !== undefined) x *= this.bias[k];
          w[k] = x; sum += x;
        }
        let r = this.rng() * sum, pick = b.def.produces[0];
        for (const k of b.def.produces) { r -= w[k]; if (r <= 0) { pick = k; break; } }
        b._aiSet = true;
        if (b.prod.type !== pick) e.command(this.slot, { t: 'produce', b: b.id, u: pick });
      }
    }

    /* -------------------------------- Taktik -------------------------------- */
    _reach(u, x, y) {
      if (u.def.jump) return true;
      const e = this.e;
      const a = e.compAt(u.def.nav, u.x, u.y), b = e.compAt(u.def.nav, x, y);
      if (a && a === b) return true;
      // Ziel liegt evtl. auf Gebäude/Flagge neben Hindernis: Nachbarn prüfen
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (a && e.compAt(u.def.nav, x + dx, y + dy) === a) return true;
      return false;
    }
    _cmd(units, c) {
      if (!units.length) return;
      c.ids = units.map(u => u.id);
      this.e.command(this.slot, c);
    }
    _setTask(u, task) { u.task = task; u.taskT = this.e.time; }

    _tactics(mine, enemies, neutralVeh) {
      const e = this.e, me = this.team, micro = this.cfg.micro;
      // Gültigkeit bestehender Aufgaben prüfen
      for (const u of mine) {
        const t = u.task;
        if (!t) continue;
        let ok = true;
        if (t.type === 'capture') { const s = e.sectors[t.s]; ok = s && s.team !== me && e.time - u.taskT < 70; }
        else if (t.type === 'hijack') { const v = e.unitById.get(t.id); ok = v && v.team < 0 && !v.dead && u.order; }
        else if (t.type === 'repair') { const br = e.bridges[t.id]; ok = br && br.state === 0 && u.order; }
        else if (t.type === 'defend') ok = e.time - u.taskT < 18;
        else if (t.type === 'attack') ok = this.enemyHQs.length > 0 && e.time - u.taskT < 150;
        else if (t.type === 'snipe') ok = !!u.order;
        else if (t.type === 'rally') ok = e.time - u.taskT < 25;
        if (!ok) u.task = null;
      }
      const free = () => mine.filter(u => !u.task && u.team >= 0);
      // Lage: im Rückstand → einigeln, Kräfte sammeln, nur nahe Sektoren holen
      const myV = mine.reduce((a, u) => a + (u.def.weapon ? u.def.value : 0), 0);
      const enV = enemies.reduce((a, u) => a + u.def.value, 0);
      const other = 1 - me;
      this.turtle = micro >= 1 && myV < enV * 0.65 && e.teamSectors[me] < e.teamSectors[other];

      // 1) Verteidigung – Bedrohung nahe Kommandozentrale & eigenen Fabriken
      const guardPts = [];
      for (const b of this.myHQs) guardPts.push({ x: b.cx, y: b.cy, w: 3 });
      for (const b of e.buildings) if (b.team === me && b.prod && b.kind !== 'hq') guardPts.push({ x: b.cx, y: b.cy, w: 1.2 });
      let worst = null, worstV = 0;
      for (const g of guardPts) {
        let v = 0, cx = 0, cy = 0, n = 0;
        for (const en of enemies) {
          const d = Math.hypot(en.x - g.x, en.y - g.y);
          if (d < 9) { v += en.def.value; cx += en.x; cy += en.y; n++; }
        }
        if (v * g.w > worstV) { worstV = v * g.w; worst = { x: cx / n, y: cy / n, v, g }; }
      }
      if (worst && worst.v >= 1.5) {
        const need = worst.v * (micro >= 2 ? 1.5 : 1.1);
        const cands = mine.filter(u => u.def.weapon && u.team >= 0 && (!u.task || u.task.type === 'rally' || u.task.type === 'attack' && micro < 2 || u.task.type === 'capture' && Math.hypot(u.x - worst.x, u.y - worst.y) < 14))
          .filter(u => u.def.key !== 'pioneer' || !u.task)
          .sort((a, b) => Math.hypot(a.x - worst.x, a.y - worst.y) - Math.hypot(b.x - worst.x, b.y - worst.y));
        let got = 0;
        const def = [];
        for (const u of cands) {
          if (got >= need) break;
          if (Math.hypot(u.x - worst.x, u.y - worst.y) > 30) break;
          if (!this._reach(u, worst.x, worst.y)) continue;
          def.push(u); got += u.def.value;
        }
        if (def.length) {
          def.forEach(u => this._setTask(u, { type: 'defend' }));
          const near = enemies.slice().sort((a, b) => Math.hypot(a.x - worst.x, a.y - worst.y) - Math.hypot(b.x - worst.x, b.y - worst.y))[0];
          if (near) this._cmd(def, { t: 'attack', ref: { k: 'u', id: near.id } });
          else this._cmd(def, { t: 'move', x: worst.x, y: worst.y });
        }
      }

      // 2) Leere Fahrzeuge kapern
      for (const v of neutralVeh) {
        if (mine.some(u => u.task && u.task.type === 'hijack' && u.task.id === v.id)) continue;
        const inf = free().filter(u => u.def.cls === 'inf' && u.def.key !== 'pioneer' && Math.hypot(u.x - v.x, u.y - v.y) < (micro ? 16 : 10) && this._reach(u, v.x, v.y))
          .sort((a, b) => (a.def.value - b.def.value) || (Math.hypot(a.x - v.x, a.y - v.y) - Math.hypot(b.x - v.x, b.y - v.y)));
        if (inf.length) { this._setTask(inf[0], { type: 'hijack', id: v.id }); this._cmd([inf[0]], { t: 'enter', target: v.id }); }
      }

      // 3) Marksman: Fahrer gezielt ausschalten (Taktiker+)
      if (micro >= 1) {
        for (const m of mine) {
          if (m.def.key !== 'marksman' || (m.task && m.task.type !== 'rally' && m.task.type !== 'attack')) continue;
          let best = null, bd = 9.5;
          for (const en of enemies) {
            if (en.def.cls !== 'veh' || !en.crew) continue;
            const d = Math.hypot(en.x - m.x, en.y - m.y);
            if (d < bd) { bd = d; best = en; }
          }
          if (best) { this._setTask(m, { type: 'snipe' }); this._cmd([m], { t: 'attack', ref: { k: 'u', id: best.id } }); }
        }
      }

      // 4) Gesprengte Brücken reparieren
      const broken = e.bridges.filter(b => b.state === 0);
      if (broken.length) {
        for (const p of mine) {
          if (p.def.key !== 'pioneer' || p.task) continue;
          let best = null, bd = 1e9;
          const comp = e._comp('inf');
          const cs = comp[(p.y | 0) * e.w + (p.x | 0)];
          for (const br of broken) {
            if (mine.some(u => u.task && u.task.type === 'repair' && u.task.id === br.id && u !== p) && micro < 2) continue;
            if (!br.edge.some(i => comp[i] === cs)) continue;
            const d = Math.hypot(br.cx - p.x, br.cy - p.y) + (this.myHQ ? Math.hypot(br.cx - this.myHQ.cx, br.cy - this.myHQ.cy) * 0.5 : 0);
            if (d < bd) { bd = d; best = br; }
          }
          if (best) { this._setTask(p, { type: 'repair', id: best.id }); this._cmd([p], { t: 'repair', bridge: best.id }); }
        }
      }

      // 5) Sektoren erobern
      const homeX = this.myHQ ? this.myHQ.cx : e.w / 2, homeY = this.myHQ ? this.myHQ.cy : e.h / 2;
      const targets = [];
      for (const s of e.sectorList) {
        if (s.isHQ || !s.flag || s.team === me) continue;
        let val = 1;
        for (const b of e.buildings) if (b.sector === s.id && SECTOR_VALUE[b.kind]) val += SECTOR_VALUE[b.kind];
        if (s.team >= 0) val += 0.8; // Gegner schwächen
        let threat = 0;
        for (const en of enemies) if (Math.hypot(en.x - s.flag.x, en.y - s.flag.y) < 7) threat += en.def.value;
        for (const b of e.buildings) if (b.sector === s.id && b.kind === 'turret' && b.alive && b.team >= 0 && b.team !== me) threat += 3;
        const dHome = Math.hypot(s.flag.x - homeX, s.flag.y - homeY);
        const already = mine.filter(u => u.task && u.task.type === 'capture' && u.task.s === s.id);
        if (this.turtle && dHome > 20 && !already.length) continue;
        targets.push({ s, val, threat, score: val / (1 + dHome * 0.06) / (1 + threat * 0.25), already });
      }
      targets.sort((a, b) => b.score - a.score);
      const squads = this.cfg.captureSquads + (e.time < 120 ? 1 : 0);
      let active = targets.filter(t => t.already.length).length;
      for (const tg of targets) {
        if (active >= squads && !tg.already.length) continue;
        const have = tg.already.reduce((a, u) => a + u.def.value, 0);
        const need = Math.max(this.turtle ? 2.5 : 1, tg.threat * (micro >= 1 ? 1.3 : 0.9) + (tg.threat > 0 ? 1 : 0) + (this.turtle ? 1.5 : 0));
        if (have >= need) continue;
        const f = tg.s.flag;
        const pool = free().filter(u => u.def.key !== 'pioneer' && this._reach(u, f.x, f.y))
          .sort((a, b) => (Math.hypot(a.x - f.x, a.y - f.y) / (FAST[a.type] || 1)) - (Math.hypot(b.x - f.x, b.y - f.y) / (FAST[b.type] || 1)));
        const squad = [];
        let got = have;
        for (const u of pool) {
          if (got >= need && squad.length) break;
          if (squad.length >= 5) break;
          squad.push(u); got += u.def.value;
        }
        if (squad.length) {
          squad.forEach(u => this._setTask(u, { type: 'capture', s: tg.s.id }));
          this._cmd(squad, { t: 'move', x: f.x, y: f.y });
          if (!tg.already.length) active++;
        }
      }

      // 6) Angriffswelle auf die feindliche Kommandozentrale
      const army = mine.filter(u => (!u.task || u.task.type === 'rally') && u.def.weapon && u.def.key !== 'pioneer');
      const armyV = army.reduce((a, u) => a + u.def.value, 0);
      const enemyArmyV = enemies.reduce((a, u) => a + u.def.value, 0);
      const threshold = Math.max(this.cfg.attackAt, micro >= 1 ? enemyArmyV * 1.1 + 8 : 0);
      if (!this.turtle && this.enemyHQs.length && e.time >= (this.cfg.firstAttack || 0) && army.length >= 5 && (armyV >= threshold || (e.time > 720 && army.length >= 10)) && e.time - this.lastWave > (micro >= 2 ? 30 : 45)) {
        this.lastWave = e.time;
        let target = this.enemyHQs[0], td = 1e9;
        for (const h of this.enemyHQs) { const d = Math.hypot(h.cx - homeX, h.cy - homeY) + h.hp / 100; if (d < td) { td = d; target = h; } }
        const harass = micro >= 2 ? army.filter(u => FAST[u.type] >= 2).slice(0, 3) : [];
        const main = army.filter(u => harass.indexOf(u) < 0);
        main.forEach(u => this._setTask(u, { type: 'attack', b: target.id }));
        this._cmd(main.filter(u => this._reach(u, target.exit.x, target.exit.y)), { t: 'attack', ref: { k: 'b', id: target.id } });
        const stranded = main.filter(u => !this._reach(u, target.exit.x, target.exit.y));
        if (stranded.length) {
          const enemyFlag = e.sectorList.filter(s => s.team >= 0 && s.team !== me && s.flag && !s.isHQ).find(s => this._reach(stranded[0], s.flag.x, s.flag.y));
          if (enemyFlag) this._cmd(stranded, { t: 'move', x: enemyFlag.flag.x, y: enemyFlag.flag.y });
        }
        for (const h of harass) {
          const s = e.sectorList.filter(s2 => s2.team >= 0 && s2.team !== me && s2.flag && !s2.isHQ && this._reach(h, s2.flag.x, s2.flag.y))
            .sort((a, b) => Math.hypot(a.flag.x - h.x, a.flag.y - h.y) - Math.hypot(b.flag.x - h.x, b.flag.y - h.y))[0];
          if (s) { this._setTask(h, { type: 'capture', s: s.id }); this._cmd([h], { t: 'move', x: s.flag.x, y: s.flag.y }); }
        }
      }
      // laufende Angriffe: auf nahe Feinde umschalten, sonst weiter zur Kommandozentrale
      const attackers = mine.filter(u => u.task && u.task.type === 'attack');
      for (const u of attackers) {
        if (u.order && u.order.t === 'attack' && u.order.ref.k === 'u') continue;
        let near = null, nd = micro >= 1 ? 6.5 : 4.5;
        for (const en of enemies) { const d = Math.hypot(en.x - u.x, en.y - u.y); if (d < nd) { nd = d; near = en; } }
        if (near && u.def.weapon && (SO.MULT[u.def.weapon.type][near.def.armor] || 0) > 0.1) this._cmd([u], { t: 'attack', ref: { k: 'u', id: near.id } });
        else if (!u.order) {
          const hq = e.buildings[u.task.b];
          if (hq && hq.alive) this._cmd([u], { t: 'attack', ref: { k: 'b', id: hq.id } });
          else u.task = null;
        }
      }

      // 7) Rest sammelt sich an der Front
      const rest = free().filter(u => !u.order);
      if (rest.length) {
        const eHQ = this.enemyHQs[0];
        let front = null, fd = 1e9;
        for (const s of e.sectorList) {
          if (s.team !== me || !s.flag || s.isHQ) continue;
          const d = eHQ ? Math.hypot(s.flag.x - eHQ.cx, s.flag.y - eHQ.cy) : 0;
          if (d < fd) { fd = d; front = s.flag; }
        }
        const pt = (this.turtle && this.myHQ) ? this.myHQ.exit : (front || (this.myHQ ? this.myHQ.exit : null));
        if (pt) {
          const go = rest.filter(u => Math.hypot(u.x - pt.x, u.y - pt.y) > 4 && this._reach(u, pt.x, pt.y));
          go.forEach(u => this._setTask(u, { type: 'rally' }));
          if (go.length) this._cmd(go, { t: 'move', x: pt.x + (this.rng() - 0.5) * 3, y: pt.y + (this.rng() - 0.5) * 3 });
        }
      }
    }
  }

  SO.AI = AI;
  if (typeof module !== 'undefined' && module.exports) module.exports = SO;
})(typeof window !== 'undefined' ? window : globalThis);
