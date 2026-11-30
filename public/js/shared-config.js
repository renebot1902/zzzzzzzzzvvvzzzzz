/* =====================================================================
 * SECTOR OVERRIDE – shared-config.js
 * Gemeinsames Regelwerk (Agent 1): Konstanten, Einheiten- & Gebäudewerte,
 * Konter-Matrix, Map-Format (RLE), Map-Code (Teilen), Validierung,
 * Auto-Sektoren (geodätisches Voronoi).
 * Läuft im Browser (window.SO) UND in Node (require → globalThis.SO).
 * ===================================================================== */
(function (G) {
  'use strict';
  const SO = G.SO = G.SO || {};

  /* ------------------------------------------------------------------ */
  /* Grundkonstanten                                                     */
  /* ------------------------------------------------------------------ */
  const C = SO.C = {
    VERSION: '1.0.0',
    TICK_RATE: 20,             // Simulationsschritte pro Sekunde (Server & Solo)
    DT: 1 / 20,
    SNAP_EVERY: 2,             // Server sendet jedes 2. Tick ein Snapshot (10/s)
    INTERP_DELAY: 120,         // ms Puffer für Client-Interpolation
    MAX_SECTORS: 12,
    NEUTRAL: -1,
    FLAG_RADIUS: 0.8,          // Berührungsradius der Sektor-Flagge (Tiles)
    UNIT_CAP_1V1: 40,          // Einheitenlimit pro Spieler im 1v1
    UNIT_CAP_2V2: 26,          // … im 2v2
    RECONNECT_GRACE: 30,       // Sekunden Platzreservierung bei Verbindungsabbruch
    PROD_BASE: 0.7,            // Produktionstempo = BASE + SCALE * Sektoranteil
    PROD_SCALE: 1.3,
    BRIDGE_HP: 450,
    BRIDGE_REPAIR_TIME: 5,     // Sekunden für 1 Pionier
    TURRET_REPAIR_TIME: 4,
    TERRITORY_HOLD: 20,        // Sekunden, die ein Gebietssieg gehalten werden muss
    MAP_MIN: 24,
    MAP_MAX: 96,
    MAP_SIZES: {
      S: { w: 48, h: 36, label: 'Klein (1v1)' },
      M: { w: 64, h: 48, label: 'Mittel (1v1 / 2v2)' },
      L: { w: 80, h: 60, label: 'Groß (2v2)' }
    }
  };

  /* ------------------------------------------------------------------ */
  /* Fraktionen                                                          */
  /* ------------------------------------------------------------------ */
  SO.TEAMS = [
    { id: 0, key: 'blue', name: 'Aegis Directorate', short: 'Aegis', color: '#2f9bff', light: '#9cd4ff', dark: '#155fae', glow: 'rgba(47,155,255,' },
    { id: 1, key: 'red', name: 'Vanguard Syndicate', short: 'Vanguard', color: '#ff4257', light: '#ffa1ac', dark: '#a91d2e', glow: 'rgba(255,66,87,' }
  ];
  SO.NEUTRAL_COLOR = '#e3d9c6';

  /* ------------------------------------------------------------------ */
  /* Terrain                                                             */
  /* ------------------------------------------------------------------ */
  const T = SO.T = { GRASS: 0, WATER: 1, ROCK: 2, ROAD: 3, SWAMP: 4, BRIDGE: 5, BROKEN: 6 };
  SO.T_CHARS = 'gwrsmbx';            // RLE-Alphabet Terrain (Index = Terrain-ID)
  SO.S_CHARS = 'ABCDEFGHIJKLM';      // RLE-Alphabet Sektoren (A = kein Sektor, B = 1 … M = 12)
  SO.TERRAIN_NAMES = ['Gras / Boden', 'Wasser', 'Fels / Schlucht', 'Straße', 'Sumpf', 'Brücke', 'Brücke (gesprengt)'];

  // Geschwindigkeitsfaktor je Bewegungsprofil und Terrain (0 = unpassierbar)
  SO.NAV = {
    //       Gras  Wasser Fels Straße Sumpf Brücke Gesprengt
    inf:   [1.0,  0,     0,   1.15,  0.6,  1.0,   0],
    veh:   [1.0,  0,     0,   1.35,  0.45, 1.0,   0],
    hover: [1.0,  0.95,  0,   1.3,   0.9,  1.0,   0.95]
  };
  SO.NAV_MAX = { inf: 1.15, veh: 1.35, hover: 1.3 };

  SO.BIOMES = {
    delta: { name: 'Grasdelta' },
    canyon: { name: 'Wüsten-Canyon' },
    archipel: { name: 'Solar-Archipel' },
    zitadelle: { name: 'Tech-Zitadelle' }
  };

  /* ------------------------------------------------------------------ */
  /* Konter-Matrix: Schadensmultiplikator Waffe → Panzerung              */
  /* ------------------------------------------------------------------ */
  SO.MULT = {
    //          inf   light heavy building bridge barrier
    bullet: { inf: 1.0, light: 0.55, heavy: 0.15, building: 0.08, bridge: 0, barrier: 0.1 },
    sniper: { inf: 2.2, light: 0.25, heavy: 0.1, building: 0, bridge: 0, barrier: 0 },
    rocket: { inf: 0.35, light: 1.25, heavy: 1.5, building: 1.3, bridge: 0.7, barrier: 1.2 },
    cannon: { inf: 0.7, light: 1.1, heavy: 1.0, building: 1.1, bridge: 0.8, barrier: 1.4 },
    rail: { inf: 0.6, light: 1.4, heavy: 1.7, building: 0.8, bridge: 0.4, barrier: 0.7 },
    emp: { inf: 0, light: 0, heavy: 0, building: 0, bridge: 0, barrier: 0 }
  };
  SO.WEAPON_NAMES = { bullet: 'Maschinenwaffe', sniper: 'Präzisionsgewehr', rocket: 'Raketen', cannon: 'Kanone', rail: 'Railgun', emp: 'EMP' };

  /* ------------------------------------------------------------------ */
  /* Einheiten                                                           */
  /* speed: Tiles/s · range: Tiles · cd: Sekunden · build: Sekunden      */
  /* exposure: Chance, dass ein Marksman-Treffer den Fahrer ausschaltet  */
  /* ------------------------------------------------------------------ */
  SO.UNITS = {
    // ---------------- Infanterie ----------------
    striker: {
      name: 'Striker-Trupp', cls: 'inf', nav: 'inf', armor: 'inf', hp: 90, speed: 1.9, radius: 0.28, build: 11, value: 1,
      weapon: { type: 'bullet', dmg: 9, range: 4.0, cd: 0.8, speed: 24 },
      desc: 'Allrounder, schnell gebaut. Ideal zum Flaggen-Sprint und zum Kapern leerer Fahrzeuge.'
    },
    gunner: {
      name: 'Heavy Gunner', cls: 'inf', nav: 'inf', armor: 'inf', hp: 140, speed: 1.35, radius: 0.3, build: 19, value: 1.6,
      weapon: { type: 'bullet', dmg: 6, range: 4.5, cd: 0.25, speed: 26 },
      desc: 'Sperrfeuer – zerlegt Infanterie, stark in der Verteidigung, langsam.'
    },
    marksman: {
      name: 'Marksman', cls: 'inf', nav: 'inf', armor: 'inf', hp: 75, speed: 1.7, radius: 0.27, build: 21, value: 1.8,
      weapon: { type: 'sniper', dmg: 45, range: 7.0, cd: 2.4, speed: 45 },
      driverKill: true,
      desc: 'Scharfschütze – schaltet Fahrer aus, ohne das Fahrzeug zu zerstören. Danach kapern!'
    },
    rocket: {
      name: 'Rocket-Trooper', cls: 'inf', nav: 'inf', armor: 'inf', hp: 100, speed: 1.6, radius: 0.28, build: 20, value: 1.7,
      weapon: { type: 'rocket', dmg: 55, range: 5.0, cd: 2.2, speed: 10 },
      desc: 'Panzer- und Gebäudejäger. Sprengt auch Brücken.'
    },
    pioneer: {
      name: 'Tech-Pionier', cls: 'inf', nav: 'inf', armor: 'inf', hp: 90, speed: 1.8, radius: 0.28, build: 18, value: 1.2,
      weapon: { type: 'bullet', dmg: 5, range: 3.5, cd: 1.0, speed: 22 },
      heal: 14, tech: true,
      desc: 'Repariert Brücken, heilt Fahrzeuge & Türme, reaktiviert zerstörte Geschütztürme.'
    },
    emp: {
      name: 'EMP-Saboteur', cls: 'inf', nav: 'inf', armor: 'inf', hp: 80, speed: 1.8, radius: 0.28, build: 22, value: 1.6,
      weapon: { type: 'bullet', dmg: 5, range: 3.5, cd: 1.0, speed: 22 },
      empAbility: { range: 4.5, radius: 1.6, dur: 4.0, cd: 11 }, tech: true,
      desc: 'Wirft EMP-Granaten: friert Fahrzeuge und Türme für 4 Sekunden ein.'
    },
    jetpack: {
      name: 'Jetpack-Springer', cls: 'inf', nav: 'inf', armor: 'inf', hp: 80, speed: 2.2, radius: 0.28, build: 20, value: 1.5,
      weapon: { type: 'bullet', dmg: 8, range: 3.8, cd: 0.8, speed: 24 },
      jump: { range: 7, cd: 10 }, tech: true,
      desc: 'Springt automatisch über Flüsse und Schluchten (Abklingzeit 10 s) – perfekt zum Flaggen-Klau.'
    },
    // ---------------- Fahrzeuge ----------------
    buggy: {
      name: 'Recon-Buggy', cls: 'veh', nav: 'veh', armor: 'light', hp: 210, speed: 4.0, radius: 0.42, build: 18, value: 1.6,
      weapon: { type: 'bullet', dmg: 8, range: 4.5, cd: 0.35, speed: 26 }, exposure: 0.45,
      desc: 'Ultraschnell für den frühen Sektor-Rush.'
    },
    tank: {
      name: 'Strike-Tank', cls: 'veh', nav: 'veh', armor: 'heavy', hp: 570, speed: 2.4, radius: 0.5, build: 35, value: 3.2,
      weapon: { type: 'cannon', dmg: 42, range: 5.5, cd: 1.6, speed: 15, splash: 0.7 }, exposure: 0.22,
      desc: 'Ausgewogener Kampfpanzer.'
    },
    titan: {
      name: 'Titan-Tank', cls: 'veh', nav: 'veh', armor: 'heavy', hp: 1125, speed: 1.4, radius: 0.62, build: 60, value: 5.5,
      weapon: { type: 'cannon', dmg: 85, range: 6.5, cd: 2.6, speed: 13, splash: 1.1 }, exposure: 0.12, demolish: 1.8,
      desc: 'Schwerer Belagerungspanzer – zerstört Brücken, Barrieren und Verteidigungslinien.'
    },
    apc: {
      name: 'Truppentransporter', cls: 'veh', nav: 'veh', armor: 'light', hp: 390, speed: 3.0, radius: 0.5, build: 25, value: 2.2,
      weapon: { type: 'bullet', dmg: 7, range: 4.0, cd: 0.5, speed: 24 }, exposure: 0.3, capacity: 3,
      desc: 'Transportiert bis zu 3 Infanterie-Einheiten (Infanterie auswählen → APC antippen).'
    },
    hover: {
      name: 'Hover-Skimmer', cls: 'veh', nav: 'hover', armor: 'light', hp: 300, speed: 3.4, radius: 0.45, build: 28, value: 2.2,
      weapon: { type: 'bullet', dmg: 11, range: 4.5, cd: 0.4, speed: 26 }, exposure: 0.35, tech: true,
      desc: 'Amphibien-Gleiter – schwebt über Wasser, unabhängig von Brücken.'
    },
    phantom: {
      name: 'Phantom-Railgun', cls: 'veh', nav: 'veh', armor: 'heavy', hp: 360, speed: 2.0, radius: 0.5, build: 48, value: 4,
      weapon: { type: 'rail', dmg: 110, range: 8.5, cd: 3.2, speed: 70 }, exposure: 0.2,
      cloak: { delay: 2.0 }, tech: true,
      desc: 'Tarnt sich nach 2 s Stillstand. Enorme Reichweite für Hinterhalte an Engpässen.'
    },
    drone: {
      name: 'Aegis-Drohnenträger', cls: 'veh', nav: 'veh', armor: 'heavy', hp: 630, speed: 2.0, radius: 0.58, build: 52, value: 4,
      weapon: { type: 'bullet', dmg: 7, range: 5.0, cd: 0.4, speed: 22 }, exposure: 0.18,
      shield: { radius: 3.5, mult: 0.6 }, detect: 7, tech: true,
      desc: 'Energieschild (−40 % Schaden) für Verbündete in der Nähe, Drohnen enttarnen Phantome.'
    }
  };
  SO.UNIT_KEYS = Object.keys(SO.UNITS);
  SO.UNIT_INDEX = {};
  SO.UNIT_KEYS.forEach((k, i) => { SO.UNIT_INDEX[k] = i; SO.UNITS[k].key = k; SO.UNITS[k].idx = i; });
  SO.INFANTRY = SO.UNIT_KEYS.filter(k => SO.UNITS[k].cls === 'inf');
  SO.VEHICLES = SO.UNIT_KEYS.filter(k => SO.UNITS[k].cls === 'veh');

  /* ------------------------------------------------------------------ */
  /* Gebäude & Taktik-Objekte                                            */
  /* ------------------------------------------------------------------ */
  SO.BUILDINGS = {
    hq: {
      name: 'Kommandozentrale', w: 3, h: 3, hp: 8000, armor: 'building', team: true, regen: 12, minProd: 1.3, fortify: 0.6,
      produces: ['striker', 'pioneer', 'buggy'],
      weapon: { type: 'cannon', dmg: 65, range: 7.5, cd: 1.0, speed: 16, splash: 1.0 },
      desc: 'Command Fort. Gepanzert (−40 % Schaden), repariert sich selbst und produziert immer mit mindestens 130 % Tempo. Wird sie zerstört, ist die Schlacht verloren.'
    },
    barracks: {
      name: 'Infanterie-Kaserne', w: 2, h: 2, armor: 'building', indestructible: true,
      produces: ['striker', 'gunner', 'marksman', 'rocket'],
      desc: 'Produziert Infanterie. Gehört immer dem Besitzer des Sektors.'
    },
    factory: {
      name: 'Fahrzeug-Werk', w: 2, h: 2, armor: 'building', indestructible: true,
      produces: ['buggy', 'tank', 'titan', 'apc'],
      desc: 'Produziert Fahrzeuge.'
    },
    lab: {
      name: 'Tech-Lab', w: 2, h: 2, armor: 'building', indestructible: true,
      produces: ['pioneer', 'emp', 'jetpack', 'hover', 'phantom', 'drone'],
      desc: 'Produziert Spezialeinheiten der neuen Generation.'
    },
    turret: {
      name: 'Geschützturm', w: 1, h: 1, hp: 650, armor: 'building',
      weapon: { type: 'cannon', dmg: 30, range: 6.0, cd: 1.3, speed: 16, splash: 0.4 },
      desc: 'Verteidigt seinen Sektor. Neutrale Türme sind inaktiv, bis jemand ihren Sektor erobert.'
    },
    barrier: {
      name: 'Felsbarriere', w: 1, h: 1, hp: 350, armor: 'barrier',
      desc: 'Zerstörbares Hindernis. Titan, Raketen & Railgun räumen es weg.'
    }
  };
  SO.FACTORY_KINDS = ['hq', 'barracks', 'factory', 'lab'];

  SO.DIFFICULTIES = {
    rekrut: { name: 'Rekrut', think: 2.2, prodMult: 0.8, captureSquads: 2, attackAt: 22, firstAttack: 300, micro: 0 },
    taktiker: { name: 'Taktiker', think: 1.0, prodMult: 1.0, captureSquads: 3, attackAt: 17, firstAttack: 210, micro: 1 },
    kommandant: { name: 'Kommandant', think: 0.5, prodMult: 1.12, captureSquads: 4, attackAt: 14, firstAttack: 160, micro: 2 }
  };

  /* ------------------------------------------------------------------ */
  /* Spielregeln (einstellbar in Gefecht & Lobby)                        */
  /* ------------------------------------------------------------------ */
  SO.SPEEDS = {
    slow: { name: 'Gemütlich', mult: 0.8 },
    normal: { name: 'Normal', mult: 1.0 },
    fast: { name: 'Hektisch', mult: 1.25 }
  };
  SO.RULE_OPTIONS = {
    territory: [{ v: 0, name: 'Aus' }, { v: 75, name: '75 % der Sektoren' }, { v: 100, name: 'Alles erobert (100 %)' }],
    timeLimit: [{ v: 0, name: 'Kein Zeitlimit' }, { v: 600, name: '10 Minuten' }, { v: 900, name: '15 Minuten' }, { v: 1200, name: '20 Minuten' }],
    hqFlag: [{ v: false, name: 'Aus' }, { v: true, name: 'An' }]
  };
  SO.DEFAULT_RULES = { hqFlag: false, territory: 0, timeLimit: 0, speed: 'normal' };
  SO.normalizeRules = function (r) {
    r = r || {};
    return {
      hqFlag: !!r.hqFlag,
      territory: [0, 75, 100].indexOf(+r.territory) >= 0 ? +r.territory : 0,
      timeLimit: [0, 600, 900, 1200].indexOf(+r.timeLimit) >= 0 ? +r.timeLimit : 0,
      speed: SO.SPEEDS[r.speed] ? r.speed : 'normal'
    };
  };
  SO.describeRules = function (r) {
    r = SO.normalizeRules(r);
    const parts = ['Kommandozentrale zerstören'];
    if (r.hqFlag) parts.push('Basis-Flagge berühren');
    if (r.territory) parts.push(r.territory === 100 ? 'alles erobern' : r.territory + ' % Gebiet halten');
    if (r.timeLimit) parts.push('Zeitlimit ' + (r.timeLimit / 60) + ' Min');
    return parts.join(' · ') + ' · Tempo: ' + SO.SPEEDS[r.speed].name;
  };

  SO.RADIO = ['Angriff!', 'Sektor sichern!', 'Brauche Pionier!', 'Rückzug!', 'Gut gemacht!', 'GG!'];

  /* ------------------------------------------------------------------ */
  /* Hilfsfunktionen                                                     */
  /* ------------------------------------------------------------------ */
  const U = SO.util = {
    clamp: (v, a, b) => v < a ? a : v > b ? b : v,
    lerp: (a, b, t) => a + (b - a) * t,
    dist: (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay),
    // Deterministischer PRNG (mulberry32)
    rng(seed) {
      let a = (seed >>> 0) || 0x9e3779b9;
      const f = function () {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      f.state = () => a; f.set = s => { a = s | 0; };
      return f;
    },
    hash2(x, y, s) {
      let h = (x * 374761393 + y * 668265263 + (s || 0) * 2147483647) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    },
    angleLerp(a, b, t) {
      let d = b - a;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      return a + d * t;
    },
    fmtTime(sec) {
      sec = Math.max(0, Math.floor(sec));
      const m = Math.floor(sec / 60), s = sec % 60;
      return m + ':' + (s < 10 ? '0' : '') + s;
    }
  };

  /* ------------------------------------------------------------------ */
  /* RLE                                                                 */
  /* ------------------------------------------------------------------ */
  SO.rle = {
    encode(arr, alphabet) {
      if (!arr.length) return '';
      let out = '', prev = arr[0], n = 1;
      for (let i = 1; i <= arr.length; i++) {
        const v = i < arr.length ? arr[i] : -1;
        if (v === prev) { n++; continue; }
        out += alphabet[prev] + (n > 1 ? n : '');
        prev = v; n = 1;
      }
      return out;
    },
    decode(str, alphabet, len) {
      const out = new Uint8Array(len);
      if (!str) return out;
      const re = /([A-Za-z])(\d*)/g;
      let m, i = 0;
      while ((m = re.exec(str)) && i < len) {
        const v = alphabet.indexOf(m[1]);
        const n = m[2] ? parseInt(m[2], 10) : 1;
        const val = v < 0 ? 0 : v;
        for (let k = 0; k < n && i < len; k++) out[i++] = val;
      }
      return out;
    }
  };

  /* ------------------------------------------------------------------ */
  /* Map-Format                                                          */
  /* Serialisiert (JSON, teilbar):                                       */
  /*  { v:1, name, biome, w, h, t:'<RLE Terrain>', s:'<RLE Sektoren>',   */
  /*    flags:[[x,y]...], obj:[[kind,...]...], units:[[typ,team,x,y]...] }*/
  /*  obj: ['hq',team,x,y] | ['turret',x,y,team] | [kind,x,y]            */
  /* Geparst (Laufzeit): typed Arrays + Objektlisten                     */
  /* ------------------------------------------------------------------ */
  SO.parseMap = function (m) {
    if (typeof m === 'string') m = JSON.parse(m);
    if (!m || typeof m !== 'object') throw new Error('Ungültige Kartendaten');
    if (m.terrain instanceof Uint8Array) return m; // bereits geparst
    const w = U.clamp(m.w | 0, C.MAP_MIN, C.MAP_MAX), h = U.clamp(m.h | 0, C.MAP_MIN, C.MAP_MAX);
    const terrain = SO.rle.decode(m.t || '', SO.T_CHARS, w * h);
    const sector = SO.rle.decode(m.s || '', SO.S_CHARS, w * h);
    const flags = (Array.isArray(m.flags) ? m.flags : []).filter(f => Array.isArray(f)).map(f => ({ x: f[0] | 0, y: f[1] | 0 }));
    const objects = [];
    for (const o of (Array.isArray(m.obj) ? m.obj : [])) {
      if (!Array.isArray(o) || !SO.BUILDINGS[o[0]]) continue;
      const k = o[0];
      if (k === 'hq') objects.push({ k, team: o[1] === 1 ? 1 : 0, x: o[2] | 0, y: o[3] | 0 });
      else if (k === 'turret') objects.push({ k, x: o[1] | 0, y: o[2] | 0, team: (o[3] === 0 || o[3] === 1) ? o[3] : -1 });
      else objects.push({ k, x: o[1] | 0, y: o[2] | 0 });
    }
    const units = [];
    for (const u of (Array.isArray(m.units) ? m.units : [])) {
      if (!Array.isArray(u) || !SO.UNITS[u[0]]) continue;
      const team = (u[1] === 0 || u[1] === 1) ? u[1] : -1;
      units.push({ u: u[0], team, x: u[2] | 0, y: u[3] | 0 });
    }
    return {
      v: 1, name: String(m.name || 'Unbenannte Karte').slice(0, 40), biome: SO.BIOMES[m.biome] ? m.biome : 'delta',
      author: String(m.author || '').slice(0, 24), w, h, terrain, sector, flags, objects, units
    };
  };

  SO.serializeMap = function (p) {
    return {
      v: 1, name: p.name, biome: p.biome, author: p.author || '', w: p.w, h: p.h,
      t: SO.rle.encode(p.terrain, SO.T_CHARS),
      s: SO.rle.encode(p.sector, SO.S_CHARS),
      flags: p.flags.map(f => [f.x, f.y]),
      obj: p.objects.map(o => o.k === 'hq' ? ['hq', o.team, o.x, o.y] : o.k === 'turret' ? ['turret', o.x, o.y, o.team] : [o.k, o.x, o.y]),
      units: p.units.map(u => [u.u, u.team, u.x, u.y])
    };
  };

  SO.cloneParsed = function (p) {
    return {
      v: 1, name: p.name, biome: p.biome, author: p.author, w: p.w, h: p.h,
      terrain: new Uint8Array(p.terrain), sector: new Uint8Array(p.sector),
      flags: p.flags.map(f => ({ ...f })), objects: p.objects.map(o => ({ ...o })), units: p.units.map(u => ({ ...u }))
    };
  };

  /* ------------------------------------------------------------------ */
  /* Map-Code zum Teilen (WhatsApp/Telegram): "SO1:" + base64url(JSON)   */
  /* ------------------------------------------------------------------ */
  function b64encode(str) {
    let b64;
    if (typeof Buffer !== 'undefined' && typeof window === 'undefined') b64 = Buffer.from(str, 'utf8').toString('base64');
    else {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      b64 = btoa(bin);
    }
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64decode(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
    while (s.length % 4) s += '=';
    if (typeof Buffer !== 'undefined' && typeof window === 'undefined') return Buffer.from(s, 'base64').toString('utf8');
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  SO.MapCode = {
    encode(serialized) { return 'SO1:' + b64encode(JSON.stringify(serialized)); },
    decode(text) {
      text = String(text || '').trim();
      const idx = text.indexOf('SO1:');
      let json;
      if (idx >= 0) {
        const code = text.slice(idx + 4).match(/^[A-Za-z0-9\-_+/=\s]+/);
        json = b64decode(code ? code[0] : '');
      } else json = text;
      const obj = JSON.parse(json);
      SO.parseMap(obj); // wirft bei Defekt
      return obj;
    }
  };

  /* ------------------------------------------------------------------ */
  /* Geodätisches Voronoi: Sektoren automatisch aus Flaggen + HQs        */
  /* ------------------------------------------------------------------ */
  SO.autoSectors = function (p) {
    const { w, h, terrain } = p;
    const N = w * h;
    const seeds = [];
    for (const o of p.objects) if (o.k === 'hq') seeds.push({ x: o.x + 1, y: o.y + 1 });
    for (const f of p.flags) seeds.push({ x: f.x, y: f.y });
    const sector = new Uint8Array(N);
    if (!seeds.length) { p.sector = sector; return 0; }
    const used = seeds.slice(0, C.MAX_SECTORS);
    const dist = new Float32Array(N).fill(1e9);
    // einfacher Binär-Heap
    const heapI = [], heapD = [];
    const push = (i, d) => {
      heapI.push(i); heapD.push(d);
      let c = heapI.length - 1;
      while (c > 0) {
        const pa = (c - 1) >> 1;
        if (heapD[pa] <= heapD[c]) break;
        [heapI[pa], heapI[c]] = [heapI[c], heapI[pa]]; [heapD[pa], heapD[c]] = [heapD[c], heapD[pa]];
        c = pa;
      }
    };
    const pop = () => {
      const ri = heapI[0], rd = heapD[0];
      const li = heapI.pop(), ld = heapD.pop();
      if (heapI.length) {
        heapI[0] = li; heapD[0] = ld;
        let c = 0;
        for (;;) {
          const l = c * 2 + 1, r = l + 1;
          let m = c;
          if (l < heapI.length && heapD[l] < heapD[m]) m = l;
          if (r < heapI.length && heapD[r] < heapD[m]) m = r;
          if (m === c) break;
          [heapI[m], heapI[c]] = [heapI[c], heapI[m]]; [heapD[m], heapD[c]] = [heapD[c], heapD[m]];
          c = m;
        }
      }
      return [ri, rd];
    };
    used.forEach((s, k) => {
      const x = U.clamp(s.x, 0, w - 1), y = U.clamp(s.y, 0, h - 1);
      const i = y * w + x;
      if (dist[i] > 0) { dist[i] = 0; sector[i] = k + 1; push(i, 0); }
    });
    const cost = t => (t === T.WATER || t === T.BROKEN) ? 2.6 : t === T.ROCK ? 3.5 : t === T.BRIDGE ? 1.4 : 1;
    while (heapI.length) {
      const [i, d] = pop();
      if (d > dist[i]) continue;
      const x = i % w, y = (i / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = ny * w + nx;
        const nd = d + cost(terrain[n]) * (dx && dy ? 1.414 : 1);
        if (nd < dist[n]) { dist[n] = nd; sector[n] = sector[i]; push(n, nd); }
      }
    }
    p.sector = sector;
    return used.length;
  };

  /* ------------------------------------------------------------------ */
  /* Footprint-Hilfen                                                    */
  /* ------------------------------------------------------------------ */
  SO.footprint = function (o) {
    const d = SO.BUILDINGS[o.k];
    const tiles = [];
    for (let y = 0; y < d.h; y++) for (let x = 0; x < d.w; x++) tiles.push([o.x + x, o.y + y]);
    return tiles;
  };
  SO.isLand = t => t === T.GRASS || t === T.ROAD || t === T.SWAMP;

  /* ------------------------------------------------------------------ */
  /* Validierung (Editor, Server, Gefecht)                               */
  /* ------------------------------------------------------------------ */
  SO.validateMap = function (input) {
    const errors = [], warnings = [];
    let p;
    try { p = SO.parseMap(input); } catch (e) { return { ok: false, errors: ['Kartendaten defekt: ' + e.message], warnings, info: {} }; }
    const { w, h, terrain, sector } = p;
    const N = w * h;
    const occ = new Int16Array(N).fill(-1);
    const hqs = { 0: [], 1: [] };
    // Objekte prüfen
    p.objects.forEach((o, oi) => {
      const d = SO.BUILDINGS[o.k];
      if (o.x < 0 || o.y < 0 || o.x + d.w > w || o.y + d.h > h) { errors.push(d.name + ' liegt außerhalb der Karte.'); return; }
      for (const [x, y] of SO.footprint(o)) {
        const i = y * w + x;
        if (!SO.isLand(terrain[i])) { errors.push(d.name + ' bei (' + o.x + '|' + o.y + ') steht nicht auf festem Boden.'); return; }
        if (occ[i] >= 0) { errors.push(d.name + ' bei (' + o.x + '|' + o.y + ') überlappt ein anderes Objekt.'); return; }
        occ[i] = oi;
      }
      if (o.k === 'hq') hqs[o.team].push(o);
    });
    if (!hqs[0].length) errors.push('Kommandozentrale für Blau (Aegis) fehlt.');
    if (!hqs[1].length) errors.push('Kommandozentrale für Rot (Vanguard) fehlt.');
    if (hqs[0].length > 2 || hqs[1].length > 2) errors.push('Maximal 2 Kommandozentralen pro Team.');
    // Sektoren
    const counts = new Int32Array(C.MAX_SECTORS + 1);
    for (let i = 0; i < N; i++) counts[sector[i]]++;
    let used = 0;
    for (let s = 1; s <= C.MAX_SECTORS; s++) if (counts[s]) used++;
    if (!used) errors.push('Keine Sektoren definiert – nutze „Auto-Sektoren“ oder male Sektoren.');
    const hqSectors = {};
    for (const t of [0, 1]) for (const o of hqs[t]) {
      const s = sector[(o.y + 1) * w + (o.x + 1)];
      if (!s) errors.push('Eine Kommandozentrale liegt in keinem Sektor.');
      else if (hqSectors[s] !== undefined && hqSectors[s] !== t) errors.push('Zwei gegnerische Kommandozentralen im selben Sektor ' + s + '.');
      else hqSectors[s] = t;
    }
    const flagOf = {};
    p.flags.forEach(f => {
      if (f.x < 0 || f.y < 0 || f.x >= w || f.y >= h) { warnings.push('Flagge außerhalb der Karte wird ignoriert.'); return; }
      const i = f.y * w + f.x;
      const s = sector[i];
      if (!s) { warnings.push('Flagge bei (' + f.x + '|' + f.y + ') liegt in keinem Sektor.'); return; }
      if (!SO.isLand(terrain[i]) && terrain[i] !== T.BRIDGE) warnings.push('Flagge in Sektor ' + s + ' steht auf unpassierbarem Feld.');
      if (occ[i] >= 0) warnings.push('Flagge in Sektor ' + s + ' wird von einem Gebäude verdeckt.');
      if (flagOf[s]) warnings.push('Sektor ' + s + ' hat mehrere Flaggen – nur die erste zählt.');
      else flagOf[s] = f;
    });
    for (let s = 1; s <= C.MAX_SECTORS; s++) {
      if (counts[s] && !flagOf[s] && hqSectors[s] === undefined) warnings.push('Sektor ' + s + ' hat keine Flagge (wird automatisch mittig gesetzt).');
    }
    // Einheiten
    p.units.forEach(u => {
      const d = SO.UNITS[u.u];
      if (u.x < 0 || u.y < 0 || u.x >= w || u.y >= h) { warnings.push(d.name + ' außerhalb der Karte wird entfernt.'); return; }
      const i = u.y * w + u.x;
      if (!SO.NAV[d.nav][terrain[i]] || occ[i] >= 0) warnings.push(d.name + ' bei (' + u.x + '|' + u.y + ') steht auf unpassierbarem Feld.');
      if (u.team < 0 && d.cls === 'inf') warnings.push('Neutrale Infanterie ist nicht möglich (' + d.name + ') – wird ignoriert.');
    });
    // Eingemauerte Spawns + Erreichbarkeit
    const passOpt = (i, optimistic) => {
      if (occ[i] >= 0) {
        const o = p.objects[occ[i]];
        return optimistic && o.k === 'barrier';
      }
      const t = terrain[i];
      if (SO.isLand(t) || t === T.BRIDGE) return true;
      return optimistic && t === T.BROKEN;
    };
    const flood = (o, optimistic) => {
      const d = SO.BUILDINGS[o.k];
      const seen = new Uint8Array(N);
      const q = [];
      for (let y = o.y - 1; y <= o.y + d.h; y++) for (let x = o.x - 1; x <= o.x + d.w; x++) {
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const i = y * w + x;
        if (!seen[i] && passOpt(i, optimistic)) { seen[i] = 1; q.push(i); }
      }
      for (let qi = 0; qi < q.length; qi++) {
        const i = q[qi], x = i % w, y = (i / w) | 0;
        if (x > 0 && !seen[i - 1] && passOpt(i - 1, optimistic)) { seen[i - 1] = 1; q.push(i - 1); }
        if (x < w - 1 && !seen[i + 1] && passOpt(i + 1, optimistic)) { seen[i + 1] = 1; q.push(i + 1); }
        if (y > 0 && !seen[i - w] && passOpt(i - w, optimistic)) { seen[i - w] = 1; q.push(i - w); }
        if (y < h - 1 && !seen[i + w] && passOpt(i + w, optimistic)) { seen[i + w] = 1; q.push(i + w); }
      }
      return { seen, count: q.length };
    };
    for (const t of [0, 1]) for (const o of hqs[t]) {
      const r = flood(o, false);
      if (r.count < 12) errors.push('Spawn von ' + SO.TEAMS[t].short + ' ist komplett eingemauert.');
      else {
        const enemy = hqs[1 - t][0];
        if (enemy) {
          const ro = flood(o, true);
          let reach = false;
          for (let y = enemy.y - 1; y <= enemy.y + 3 && !reach; y++) for (let x = enemy.x - 1; x <= enemy.x + 3; x++) {
            if (x < 0 || y < 0 || x >= w || y >= h) continue;
            if (ro.seen[y * w + x]) { reach = true; break; }
          }
          if (!reach && t === 0) warnings.push('Die Kommandozentralen sind am Boden nicht verbunden – nur Hover-Skimmer & Jetpacks kommen durch.');
        }
      }
    }
    if (!p.name || p.name === 'Unbenannte Karte') warnings.push('Die Karte hat noch keinen Namen.');
    const info = {
      w, h, sectors: used, flags: Object.keys(flagOf).length, hqBlue: hqs[0].length, hqRed: hqs[1].length,
      size: w * h <= 48 * 36 ? 'S' : w * h <= 64 * 48 ? 'M' : 'L',
      maxPlayers: 4
    };
    return { ok: errors.length === 0, errors, warnings, info };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SO;
})(typeof window !== 'undefined' ? window : globalThis);
