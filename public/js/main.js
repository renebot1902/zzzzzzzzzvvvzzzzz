/* =====================================================================
 * SECTOR OVERRIDE – main.js
 * Integration (Agent 7): Menüs, Kampagne, Gefecht, Online-Lobby, HUD,
 * Auswahl & Kontext-Befehle, Spielende, Fortschritt.
 * ===================================================================== */
(function () {
  'use strict';
  const SO = window.SO, U = SO.util, C = SO.C;
  const $ = s => document.querySelector(s);
  const $$ = s => Array.prototype.slice.call(document.querySelectorAll(s));
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const Store = SO.Store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* Speicher voll */ } }
  };
  const REASON = { hq: 'Kommandozentrale zerstört', flag: 'Basis-Flagge erobert', territory: 'Gebietssieg', time: 'Zeitlimit erreicht' };
  const BONUS_CHECK = {
    sectorsBy: (st, b) => st.reach[b.n] >= 0 && st.reach[b.n] <= b.t,
    holdSectors: (st, b) => st.maxSectors >= b.n,
    hijack: (st, b) => st.hijacks >= b.n,
    repair: (st, b) => st.repairs >= b.n,
    hqHealth: (st, b) => st.hqMinFrac >= b.frac,
    losses: (st, b) => st.losses <= b.max
  };

  /* ================================================================== */
  /* Sitzungen                                                          */
  /* ================================================================== */
  class SoloSession {
    constructor(cfg) {
      this.kind = 'solo';
      this.cfg = cfg;
      this.engine = new SO.Engine(cfg.map, { players: cfg.players, seed: cfg.seed || ((Math.random() * 1e9) | 0), rules: cfg.rules, mode: cfg.mode });
      this.mySlot = cfg.mySlot;
      this.myTeam = this.engine.players[this.mySlot].team;
      this.acc = 0; this.paused = false; this.alpha = 1;
    }
    update(dt) {
      if (this.paused || this.engine.winner !== -1) return this.alpha;
      this.acc += dt;
      let n = 0;
      while (this.acc >= C.DT && n < 5) {
        this.engine.step();
        this.acc -= C.DT; n++;
        const ev = this.engine.drainEvents();
        if (ev.length) App.onEvents(ev);
      }
      if (n >= 5) this.acc = 0;
      this.alpha = U.clamp(this.acc / C.DT, 0, 1);
      return this.alpha;
    }
    send(c) { this.engine.command(this.mySlot, c); }
  }
  class OnlineSession {
    constructor(st) {
      this.kind = 'online';
      this.cfg = st;
      this.engine = new SO.Engine(st.map, { players: st.players, rules: st.rules, mode: st.mode, view: true, seed: st.seed });
      this.mySlot = st.slot;
      const me = this.engine.players[this.mySlot];
      this.myTeam = me ? me.team : 0;
      this.ng = new SO.NetGame(this.engine);
      if (st.snap) this.ng.push(st.snap);
      this.paused = false;
    }
    update(dt) {
      const r = this.ng.update(dt);
      if (r.events.length) App.onEvents(r.events);
      return r.alpha;
    }
    send(c) { SO.Net.send({ t: 'cmd', c }); }
  }

  /* ================================================================== */
  /* App                                                                */
  /* ================================================================== */
  const App = SO.App = {
    settings: Object.assign({ name: '', edge: true, hq: true, unlockAll: false }, Store.get('so_settings', {})),
    progress: Store.get('so_campaign', { done: {} }),
    screen: 'menu', session: null, sel: new Set(), selB: null, info: null, pending: null, groups: {},
    lobby: null, lobbyMap: null, lobbyMapSrc: '', skMap: null, last: 0, hudT: 0, demo: null,

    init() {
      this.cv = $('#cv');
      this.r = new SO.Renderer(this.cv);
      this.ctl = new SO.Controls(this.cv, this.r);
      this.editor = new SO.Editor(this);
      this.r.quality = this.settings.hq ? 'high' : 'low';
      this.ctl.edgeScroll = this.settings.edge;
      SO.Net.init();
      addEventListener('resize', () => { this.r.resize(); this._sizeMinimap(); if (this.r.world) this.r.clampCam(); });
      const unlock = () => { SO.Audio.unlock(); };
      document.addEventListener('pointerdown', unlock, { capture: true });
      document.addEventListener('keydown', unlock, { capture: true });
      this._bindMenus();
      this._bindHud();
      this._bindNet();
      this._bindControls();
      this._fillRuleSelects();
      $('#st-ver').textContent = C.VERSION;
      this._sizeMinimap();
      // Einladungslink ?room=1234
      const q = new URLSearchParams(location.search);
      const room = q.get('room');
      this.show('menu');
      if (room && /^\d{4}$/.test(room)) {
        history.replaceState(null, '', location.pathname);
        this.show('online');
        $('#on-code').value = room;
        if (this.settings.name) this._join(room);
        else $('#on-status').textContent = 'Gib deinen Namen ein und tippe auf „Beitreten“.';
      } else {
        const recent = SO.Net.recentRoom();
        if (recent && this.settings.name) { SO.Net.connect(this.settings.name); }
      }
      requestAnimationFrame(t => this.loop(t));
    },
    saveSettings() { Store.set('so_settings', this.settings); },
    saveProgress() { Store.set('so_campaign', this.progress); },

    /* ------------------------------ Schleife ------------------------------ */
    loop(t) {
      const dt = Math.min(0.1, Math.max(0, (t - (this.last || t)) / 1000));
      this.last = t;
      try { this.frame(dt); } catch (e) { console.error(e); }
      requestAnimationFrame(tt => this.loop(tt));
    },
    frame(dt) {
      this.ctl.update(dt);
      const s = this.session;
      if (s) {
        const alpha = s.update(dt);
        this.r.update(dt);
        this._cleanSel();
        const myTeam = s.myTeam;
        this.r.draw(alpha, {
          myTeam, selection: this.sel, selBuilding: this.selB, box: this.ctl.box,
          lasso: this.ctl.lasso, revealAll: s.engine.winner !== -1
        });
        this.hudT -= dt;
        this._updateTop();
        if (this.hudT <= 0) { this.hudT = 0.2; this._updatePanels(); this.r.drawMinimap(this.mm, { myTeam }); }
        else this._updateFacBar();
      } else if (this.screen === 'editor') {
        this.r.update(dt);
        this.editor.draw();
      } else {
        this._demoFrame(dt);
      }
      SO.Audio.setListener(this.r.cam.x, this.r.cam.y, this.r.cam.zoom);
    },

    /* ------------------------- Menü-Hintergrund ------------------------- */
    _demoFrame(dt) {
      if (!this.demo || this.demo.e.winner !== -1 || this.demo.e.time > 420) {
        const maps = SO.STANDARD_MAPS;
        const m = maps[(Math.random() * maps.length) | 0];
        const e = new SO.Engine(m.data, { players: [{ slot: 0, team: 0, bot: true, diff: 'taktiker' }, { slot: 1, team: 1, bot: true, diff: 'taktiker' }], seed: (Math.random() * 1e9) | 0 });
        for (let i = 0; i < 20 * 25; i++) { e.step(); e.drainEvents(); }
        this.demo = { e, acc: 0, t: Math.random() * 100 };
        this.r.setWorld(e);
        this.r.cam.zoom = Math.max(this.r.minZoom() * 1.6, 22);
      }
      const d = this.demo;
      d.acc += dt; d.t += dt;
      let n = 0;
      while (d.acc >= C.DT && n < 3) { d.e.step(); d.acc -= C.DT; n++; const ev = d.e.drainEvents(); this.r.addEvents(ev, 0); }
      if (n >= 3) d.acc = 0;
      const W = d.e;
      this.r.cam.x = W.w / 2 + Math.sin(d.t * 0.05) * W.w * 0.28;
      this.r.cam.y = W.h / 2 + Math.cos(d.t * 0.037) * W.h * 0.25;
      this.r.clampCam();
      this.r.update(dt);
      this.r.draw(U.clamp(d.acc / C.DT, 0, 1), { myTeam: 0 });
    },

    /* ------------------------------- Screens ------------------------------- */
    show(name) {
      this.screen = name;
      $$('.screen').forEach(s => s.classList.toggle('on', s.id === 's-' + name));
      const inGame = name === 'game';
      $('#hud').classList.toggle('hidden', !inGame);
      this.ctl.mode = inGame ? 'game' : name === 'editor' ? 'editor' : 'off';
      if (name === 'solo') this._buildSolo();
      if (name === 'settings') this._buildSettings();
      if (name === 'help') this._buildHelp();
      if (name === 'online') { $('#on-name').value = this.settings.name || ''; }
      if (name === 'menu' || name === 'solo' || name === 'online' || name === 'lobby') { SO.Audio.startMusic('menu'); }
    },
    toast(msg, cls, ms) {
      const box = $('#toasts');
      const t = el('div', 'toast ' + (cls || ''), esc(msg));
      box.appendChild(t);
      while (box.children.length > 4) box.removeChild(box.firstChild);
      setTimeout(() => { t.style.transition = 'opacity .4s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 450); }, ms || 2800);
    },
    modal(html, onReady) {
      $('#modal-body').innerHTML = html;
      $('#ov-modal').classList.remove('hidden');
      if (onReady) onReady($('#modal-body'));
    },
    closeModal() { $('#ov-modal').classList.add('hidden'); $('#modal-body').innerHTML = ''; },
    confirm(text, yes, no) {
      this.modal('<h3>' + esc(text) + '</h3><div class="btnrow"><button id="cf-no">Abbrechen</button><button class="primary" id="cf-yes">OK</button></div>', b => {
        b.querySelector('#cf-yes').onclick = () => { this.closeModal(); if (yes) yes(); };
        b.querySelector('#cf-no').onclick = () => { this.closeModal(); if (no) no(); };
      });
    },

    _bindMenus() {
      $$('[data-go]').forEach(b => b.addEventListener('click', () => {
        SO.Audio.play('click');
        const go = b.getAttribute('data-go');
        if (go === 'editor') this.openEditor(null);
        else this.show(go);
      }));
      $$('.tab').forEach(t => t.addEventListener('click', () => {
        $$('.tab').forEach(x => x.classList.toggle('on', x === t));
        $('#tab-campaign').classList.toggle('hidden', t.dataset.tab !== 'campaign');
        $('#tab-skirmish').classList.toggle('hidden', t.dataset.tab !== 'skirmish');
      }));
      $('#sk-start').onclick = () => this._startSkirmishFromUI();
      $('#br-start').onclick = () => { if (this.briefLevel) this.startCampaign(this.briefLevel); };
      // Online
      $('#on-create').onclick = () => {
        const name = this._takeName(); if (!name) return;
        if (!SO.Net.available()) return this._onStatus('Online-Modus braucht den Server (npm start).', true);
        this._onStatus('Verbinde …');
        SO.Net.connect(name);
        SO.Net.send({ t: 'create', name });
      };
      $('#on-join').onclick = () => { const code = $('#on-code').value.trim(); this._join(code); };
      $('#on-code').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); if (e.target.value.length === 4) this._join(e.target.value); });
      $('#lb-leave').onclick = () => { SO.Net.send({ t: 'leave' }); SO.Net.rememberRoom(null); this.lobby = null; this.show('online'); };
      $('#lb-copy').onclick = () => this._copyInvite();
      $('#lb-share').onclick = () => this._shareInvite();
      $$('#lb-mode button').forEach(b => b.onclick = () => SO.Net.send({ t: 'mode', mode: b.dataset.mode }));
      $('#lb-map').onchange = () => this._lobbyPickMap($('#lb-map').value);
      ['lb-hqflag', 'lb-territory', 'lb-time', 'lb-speed'].forEach(id => $('#' + id).onchange = () => SO.Net.send({ t: 'rules', rules: this._readRules('lb') }));
      $('#lb-start').onclick = () => SO.Net.send({ t: 'start' });
      // Einstellungen
      $('#st-name').onchange = e => { this.settings.name = e.target.value.trim().slice(0, 16); this.saveSettings(); };
      $('#st-music').onchange = e => { SO.Audio.enabled.music = e.target.checked; SO.Audio.apply(); SO.Audio.save(); };
      $('#st-sfx').onchange = e => { SO.Audio.enabled.sfx = e.target.checked; SO.Audio.apply(); SO.Audio.save(); };
      $('#st-edge').onchange = e => { this.settings.edge = e.target.checked; this.ctl.edgeScroll = e.target.checked; this.saveSettings(); };
      $('#st-hq').onchange = e => { this.settings.hq = e.target.checked; this.r.quality = e.target.checked ? 'high' : 'low'; this.saveSettings(); };
      $('#st-unlock').onchange = e => { this.settings.unlockAll = e.target.checked; this.saveSettings(); };
      $('#st-reset').onclick = () => this.confirm('Kampagnen-Fortschritt wirklich löschen?', () => { this.progress = { done: {} }; this.saveProgress(); this.toast('Fortschritt zurückgesetzt'); });
      // Pause / Ende
      $('#pz-resume').onclick = () => this.resume();
      $('#pz-restart').onclick = () => { this.resume(); this.restart(); };
      $('#pz-editor').onclick = () => { this.resume(); this.backToEditor(); };
      $('#pz-help').onclick = () => { this.modal('<h3>Steuerung</h3>' + this._controlsHelp() + '<button class="wide" id="hx">Schließen</button>', b => b.querySelector('#hx').onclick = () => this.closeModal()); };
      $('#pz-quit').onclick = () => { this.resume(); this.quitGame(); };
      $('#pz-full').onclick = () => {
        const d = document;
        if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
        else { const e = d.documentElement; const f = e.requestFullscreen || e.webkitRequestFullscreen; if (f) { const pr = f.call(e); if (pr && pr.catch) pr.catch(() => this.toast('Vollbild wird von diesem Browser nicht unterstützt', 'warn')); } else this.toast('Tipp: „Zum Home-Bildschirm hinzufügen“ für Vollbild', 'warn'); }
        this.resume();
      };
    },
    _takeName() {
      let name = ($('#on-name').value || '').trim().slice(0, 16);
      if (!name) { this._onStatus('Bitte gib zuerst einen Namen ein.', true); $('#on-name').focus(); return null; }
      this.settings.name = name; this.saveSettings();
      return name;
    },
    _join(code) {
      if (!/^\d{4}$/.test(code)) return this._onStatus('Der Raumcode hat 4 Ziffern.', true);
      const name = this._takeName(); if (!name) return;
      if (!SO.Net.available()) return this._onStatus('Online-Modus braucht den Server (npm start).', true);
      this._onStatus('Trete Raum ' + code + ' bei …');
      SO.Net.connect(name);
      SO.Net.send({ t: 'join', code, name });
    },
    _onStatus(msg, err) { const s = $('#on-status'); s.textContent = msg; s.classList.toggle('err', !!err); },
    _fillRuleSelects() {
      for (const p of ['sk', 'lb']) {
        $('#' + p + '-territory').innerHTML = SO.RULE_OPTIONS.territory.map(o => '<option value="' + o.v + '">' + o.name + '</option>').join('');
        $('#' + p + '-time').innerHTML = SO.RULE_OPTIONS.timeLimit.map(o => '<option value="' + o.v + '">' + o.name + '</option>').join('');
      }
    },
    _readRules(p) {
      return SO.normalizeRules({ hqFlag: $('#' + p + '-hqflag').value === '1', territory: +$('#' + p + '-territory').value, timeLimit: +$('#' + p + '-time').value, speed: $('#' + p + '-speed').value });
    },

    /* ------------------------------ Solo-Menü ------------------------------ */
    _levelUnlocked(id) { return this.settings.unlockAll || id === 1 || !!(this.progress.done[id - 1]); },
    _starsHtml(n) { let s = ''; for (let i = 0; i < 3; i++) s += i < n ? '★' : '<span class="off">★</span>'; return s; },
    _buildSolo() {
      const box = $('#levels');
      box.innerHTML = '';
      for (const l of SO.CAMPAIGN) {
        const done = this.progress.done[l.id];
        const ok = this._levelUnlocked(l.id);
        const b = el('button', 'lvl' + (ok ? '' : ' locked'));
        const th = SO.Renderer.mapThumb(SO.getLevelMap(l), 180);
        b.appendChild(th);
        b.appendChild(el('div', 'num', String(l.id)));
        const body = el('div', 'lvl-b', '<div class="lvl-n">' + esc(l.name) + '</div><div class="lvl-s">' + esc(l.subtitle) + ' · KI: ' + SO.DIFFICULTIES[l.difficulty].name + '</div><div class="stars">' + this._starsHtml(done ? done.stars : 0) + '</div>');
        b.appendChild(body);
        b.onclick = () => { if (!ok) { SO.Audio.play('error'); this.toast('Schließe zuerst Mission ' + (l.id - 1) + ' ab.', 'warn'); return; } this.openBriefing(l); };
        box.appendChild(b);
      }
      // Gefecht
      const list = $('#sk-maps');
      list.innerHTML = '';
      const maps = this.allMaps(true);
      if (!this.skMap || !maps.find(m => m.id === this.skMap)) this.skMap = maps[0].id;
      for (const m of maps) {
        const c = el('button', 'mapc' + (m.id === this.skMap ? ' on' : ''));
        c.appendChild(SO.Renderer.mapThumb(m.data, 160));
        c.appendChild(el('div', '', '<b>' + esc(m.name) + '</b>' + esc(m.custom ? 'Eigene Karte · ' + m.size : m.desc)));
        c.onclick = () => { this.skMap = m.id; $$('.mapc').forEach(x => x.classList.remove('on')); c.classList.add('on'); };
        list.appendChild(c);
      }
    },
    allMaps(onlyValid) {
      const out = SO.STANDARD_MAPS.map(m => ({ id: m.id, name: m.name, data: m.data, desc: m.desc, size: m.size, custom: false }));
      for (const c of this.customMaps()) {
        let ok = true;
        if (onlyValid) { try { ok = SO.validateMap(c.data).ok; } catch (e) { ok = false; } }
        if (!ok) continue;
        const p = SO.parseMap(c.data);
        out.push({ id: c.id, name: c.name, data: c.data, desc: '', size: p.w + '×' + p.h, custom: true });
      }
      return out;
    },
    customMaps() { return Store.get('so_maps', []); },
    openBriefing(l) {
      this.briefLevel = l;
      $('#br-title').textContent = 'Mission ' + l.id + ': ' + l.name;
      $('#br-sub').textContent = l.subtitle + ' · KI: ' + SO.DIFFICULTIES[l.difficulty].name;
      const done = this.progress.done[l.id];
      $('#br-stars').innerHTML = this._starsHtml(done ? done.stars : 0);
      $('#br-best').textContent = done && done.best ? 'Bestzeit: ' + U.fmtTime(done.best) : 'Noch nicht abgeschlossen';
      $('#br-text').textContent = l.briefing;
      $('#br-primary').textContent = l.objectives.primary;
      $('#br-bonus').textContent = l.objectives.bonus.text;
      $('#br-par').textContent = 'Gewinne in unter ' + U.fmtTime(l.parTime) + ' (Spielzeit).';
      $('#br-tips').innerHTML = l.tips.map(t => '<li>' + esc(t) + '</li>').join('');
      const th = SO.Renderer.mapThumb(SO.getLevelMap(l), 260);
      const cv = $('#br-thumb'); cv.width = th.width; cv.height = th.height; cv.getContext('2d').drawImage(th, 0, 0);
      this.show('brief');
    },

    /* ------------------------------ Spielstart ------------------------------ */
    startCampaign(l) {
      const players = l.players.map(p => p.human ? { slot: p.slot, team: p.team, name: this.settings.name || 'Du' } : { slot: p.slot, team: p.team, bot: true, diff: p.diff, bias: p.bias, cap: p.cap, name: 'Vanguard KI' });
      this._start(new SoloSession({ map: SO.getLevelMap(l), players, rules: l.rules, mode: '1v1', mySlot: 0, campaign: l }));
    },
    _startSkirmishFromUI() {
      const m = this.allMaps(true).find(x => x.id === this.skMap);
      if (!m) return;
      this.startSkirmish(m.data, { diff: $('#sk-diff').value, team: +$('#sk-team').value, mode: $('#sk-mode').value, rules: this._readRules('sk'), label: m.name });
    },
    startSkirmish(map, o) {
      o = o || {};
      const team = o.team || 0, diff = o.diff || 'taktiker';
      let players, mySlot;
      if (o.mode === '2v2') {
        const mine = team === 0 ? 0 : 2;
        players = [0, 1, 2, 3].map(s => ({ slot: s, team: s < 2 ? 0 : 1, bot: s !== mine, diff: s < 2 === (team === 0) ? 'taktiker' : diff, name: s === mine ? (this.settings.name || 'Du') : 'KI ' + (s + 1) }));
        mySlot = mine;
      } else {
        players = [{ slot: 0, team: 0 }, { slot: 1, team: 1 }].map(p => p.team === team ? { ...p, name: this.settings.name || 'Du' } : { ...p, bot: true, diff, name: 'KI' });
        mySlot = team === 0 ? 0 : 1;
      }
      this.lastSkirmish = { map, o };
      this._start(new SoloSession({ map, players, rules: o.rules, mode: o.mode === '2v2' ? '2v2' : '1v1', mySlot, editorTest: !!o.editorTest }));
    },
    startOnline(st) { this._start(new OnlineSession(st)); },
    _start(sess) {
      this.session = sess;
      this.sel.clear(); this.selB = null; this.info = null; this.pending = null; this.groups = {};
      this._secPrev = null;
      this.r.setWorld(sess.engine);
      const hq = sess.engine.buildings.find(b => b.kind === 'hq' && b.team === sess.myTeam && b.ctrl === sess.mySlot) || sess.engine.buildings.find(b => b.kind === 'hq' && b.team === sess.myTeam);
      this.r.cam.zoom = U.clamp(Math.min(this.r.W, this.r.H) / 15, 24, 44);
      if (hq) this.r.centerOn(hq.cx, hq.cy + 2); else this.r.centerOn(sess.engine.w / 2, sess.engine.h / 2);
      $('#ov-end').classList.add('hidden'); $('#ov-pause').classList.add('hidden');
      $('#q-radio').classList.toggle('hidden', sess.kind !== 'online');
      $('#radio').classList.add('hidden');
      $('#pz-restart').classList.toggle('hidden', sess.kind !== 'solo');
      $('#pz-editor').classList.toggle('hidden', !(sess.cfg && sess.cfg.editorTest));
      $('#pz-quit').textContent = sess.kind === 'online' ? 'Spiel verlassen' : 'Aufgeben & Menü';
      $('#h-mute').textContent = SO.Audio.muted ? '🔇' : '🔊';
      this.show('game');
      SO.Audio.intensity = 0.3;
      SO.Audio.startMusic('game');
      this._updatePanels(true);
      if (sess.cfg && sess.cfg.campaign) this.toast('Mission ' + sess.cfg.campaign.id + ': ' + sess.cfg.campaign.name, 't0', 3500);
    },
    restart() {
      const s = this.session;
      if (!s || s.kind !== 'solo') return;
      if (s.cfg.campaign) this.startCampaign(s.cfg.campaign);
      else this._start(new SoloSession(Object.assign({}, s.cfg, { seed: (Math.random() * 1e9) | 0 })));
    },
    pause() {
      const s = this.session; if (!s) return;
      if (s.kind === 'solo') s.paused = true;
      $('#pz-rules').textContent = SO.describeRules(s.engine.rules);
      $('#ov-pause').classList.remove('hidden');
    },
    resume() { const s = this.session; if (s && s.kind === 'solo') s.paused = false; $('#ov-pause').classList.add('hidden'); },
    quitGame() {
      const s = this.session;
      if (s && s.kind === 'online') { SO.Net.send({ t: 'leave' }); SO.Net.rememberRoom(null); this.lobby = null; }
      const wasTest = s && s.cfg && s.cfg.editorTest;
      this.session = null;
      $('#ov-end').classList.add('hidden');
      if (wasTest) return this.backToEditor();
      this.show('menu');
    },
    backToEditor() { this.session = null; $('#ov-end').classList.add('hidden'); this.editor.resume(); },
    openEditor(map) { this.session = null; this.editor.open(map); },

    /* ------------------------------ Ereignisse ------------------------------ */
    onEvents(evs) {
      const s = this.session; if (!s) return;
      const E = s.engine, my = s.myTeam;
      this.r.addEvents(evs, my);
      SO.Audio.handleEvents(evs, my, E);
      for (const e of evs) {
        switch (e[0]) {
          case 'c': {
            const prev = this._secPrev && this._secPrev[e[1]];
            if (e[2] === my) this.toast((e[3] === s.mySlot ? '' : (E.players[e[3]] ? E.players[e[3]].name + ': ' : '')) + 'Sektor ' + e[1] + ' erobert', 't' + my, 1800);
            else if (prev === my) this.toast('Sektor ' + e[1] + ' verloren!', 'warn');
            break;
          }
          case 'd': if (e[2] === my) this.toast('Fahrer ausgeschaltet – Fahrzeug verloren!', 'warn'); else this.toast('Fahrer ausgeschaltet! Jetzt mit Infanterie kapern.', 't' + my); break;
          case 'k': if (e[2] === my) this.toast('Fahrzeug gekapert!', 't' + my); else this.toast('Der Gegner hat ein Fahrzeug gekapert', 'warn'); break;
          case 'b': this.toast(e[2] ? 'Brücke repariert' : 'Brücke gesprengt!', e[2] ? '' : 'warn', 2000); break;
          case 'q': if (e[1] === my) { this.toast('Kommandozentrale wird angegriffen!', 'warn'); const b = E.buildings[e[2]]; if (b) this.r.addPing(b.cx, b.cy, my, 'Angriff!'); } break;
          case 'w': this.toast((e[1] === my ? 'Gebietssieg in ' : 'Gegner-Gebietssieg in ') + C.TERRITORY_HOLD + ' s – halte die Sektoren!', 'warn', 4000); break;
          case 'g': setTimeout(() => this.onGameOver(), 1400); break;
        }
      }
      this._secPrev = E.sectors.map(x => x ? x.team : -1);
    },
    onGameOver() {
      const s = this.session; if (!s) return;
      const E = s.engine;
      const win = E.winner === s.myTeam, draw = E.winner === -2;
      SO.Audio.play(win ? 'win' : 'lose');
      SO.Audio.stopMusic();
      const t = $('#end-title');
      t.textContent = draw ? 'Unentschieden' : win ? 'Sieg!' : 'Niederlage';
      t.className = draw ? '' : win ? 'win' : 'lose';
      $('#end-reason').textContent = (REASON[E.winReason] || '') + ' · Spielzeit ' + U.fmtTime(E.time);
      const st = E.stats[s.myTeam], so = E.stats[1 - s.myTeam];
      const rows = [['Zerstört', 'kills'], ['Verluste', 'losses'], ['Eroberungen', 'captures'], ['Gekapert', 'hijacks'], ['Fahrer ausgeschaltet', 'driverKills'], ['Brücken repariert', 'repairs'], ['Einheiten gebaut', 'built'], ['Max. Sektoren', 'maxSectors']];
      const tb = s.myTeam === 0 ? 'b' : 'r', tr = s.myTeam === 0 ? 'r' : 'b';
      $('#end-stats').innerHTML = '<tr><th></th><th class="' + tb + '">' + SO.TEAMS[s.myTeam].short + '</th><th class="' + tr + '">' + SO.TEAMS[1 - s.myTeam].short + '</th></tr>' +
        rows.map(r => '<tr><td>' + r[0] + '</td><td>' + st[r[1]] + '</td><td>' + so[r[1]] + '</td></tr>').join('');
      const btns = $('#end-btns'); btns.innerHTML = '';
      const add = (txt, cls, fn) => { const b = el('button', 'big wide ' + (cls || ''), txt); b.onclick = fn; btns.appendChild(b); };
      $('#end-stars').innerHTML = ''; $('#end-crit').innerHTML = '';
      const lv = s.cfg && s.cfg.campaign;
      if (lv) {
        const bonusOk = win && (BONUS_CHECK[lv.objectives.bonus.type] || (() => false))(st, lv.objectives.bonus);
        const timeOk = win && E.time <= lv.parTime;
        const stars = win ? 1 + (bonusOk ? 1 : 0) + (timeOk ? 1 : 0) : 0;
        $('#end-stars').innerHTML = this._starsHtml(stars);
        $('#end-crit').innerHTML = '<div>' + (win ? '✔' : '✖') + ' ' + esc(lv.objectives.primary) + '</div><div>' + (bonusOk ? '✔' : '✖') + ' ' + esc(lv.objectives.bonus.text) + '</div><div>' + (timeOk ? '✔' : '✖') + ' Bestzeit unter ' + U.fmtTime(lv.parTime) + '</div>';
        if (win) {
          const prev = this.progress.done[lv.id] || { stars: 0, best: 0 };
          this.progress.done[lv.id] = { stars: Math.max(prev.stars, stars), best: prev.best ? Math.min(prev.best, Math.round(E.time)) : Math.round(E.time) };
          this.saveProgress();
          const next = SO.getLevel(lv.id + 1);
          if (next) add('Nächste Mission: ' + next.name, 'primary', () => { $('#ov-end').classList.add('hidden'); this.session = null; this.openBriefing(next); });
          else $('#end-crit').innerHTML += '<div class="ok">Kampagne abgeschlossen – gratuliere, Kommandant!</div>';
        }
        add('Nochmal', win ? '' : 'primary', () => { $('#ov-end').classList.add('hidden'); this.startCampaign(lv); });
        add('Missionsübersicht', '', () => { $('#ov-end').classList.add('hidden'); this.session = null; this.show('solo'); });
      } else if (s.cfg && s.cfg.editorTest) {
        add('Zurück zum Editor', 'primary', () => this.backToEditor());
        add('Nochmal testen', '', () => { $('#ov-end').classList.add('hidden'); this.restart(); });
      } else if (s.kind === 'online') {
        if (this.lobby && this.lobby.isHost) add('Zurück zur Lobby', 'primary', () => SO.Net.send({ t: 'lobby' }));
        else add('Warte auf den Host …', '', () => {});
        add('Spiel verlassen', 'danger', () => this.quitGame());
      } else {
        add('Revanche', 'primary', () => { $('#ov-end').classList.add('hidden'); this.restart(); });
        add('Hauptmenü', '', () => this.quitGame());
      }
      $('#ov-end').classList.remove('hidden');
    },

    /* ======================= Steuerung & Befehle ======================= */
    _bindControls() {
      const h = this.ctl.h;
      h.onTap = (x, y, m) => this.onTap(x, y, m);
      h.onContext = (x, y, m) => this.contextCommand(x, y, m);
      h.onBox = (b, m) => this.boxSelect(b, m);
      h.onLasso = (p, m) => this.lassoSelect(p, m);
      h.onPing = (x, y) => this.doPing(x, y);
      h.onKey = e => this.onKey(e);
      h.onHover = (x, y) => this._hover(x, y);
      h.onPaintStart = (x, y) => this.editor.paintStart(x, y);
      h.onPaintMove = (x, y) => this.editor.paintMove(x, y);
      h.onPaintEnd = () => this.editor.paintEnd();
    },
    _myUnits() { const s = this.session; return s ? s.engine.units.filter(u => u.owner === s.mySlot && !u.dead && !u.boarded) : []; },
    _selUnits() { const s = this.session; if (!s) return []; const out = []; for (const id of this.sel) { const u = s.engine.unitById.get(id); if (u && u.owner === s.mySlot) out.push(u); } return out; },
    _cleanSel() {
      const s = this.session; if (!s) return;
      for (const id of [...this.sel]) { const u = s.engine.unitById.get(id); if (!u || u.owner !== s.mySlot || u.dead || u.boarded) this.sel.delete(id); }
      if (this.selB !== null) { const b = s.engine.buildings[this.selB]; if (!b || (b.kind === 'turret' && !b.alive)) this.selB = null; }
    },
    _pick(x, y, touch, filter) {
      const s = this.session; if (!s) return null;
      const r = (touch ? 22 : 10) / this.r.cam.zoom;
      let best = null, bd = 1e9;
      for (const u of s.engine.near(x, y, r + 1)) {
        if (u.dead || u.boarded) continue;
        if (u.cloaked && u.team !== s.myTeam && !(u.det & (1 << s.myTeam))) continue;
        if (filter && !filter(u)) continue;
        const d = Math.hypot(u.x - x, u.y - (u.z || 0) * 0.8 - y) - u.def.radius;
        if (d < r && d < bd) { bd = d; best = u; }
      }
      return best;
    },
    onTap(x, y, m) {
      const s = this.session; if (!s) return;
      const E = s.engine;
      if (this.pending) {
        const p = this.pending; this._setPending(null);
        if (p === 'ping') return this.doPing(x, y);
        if (p === 'rally' && this.selB !== null) { s.send({ t: 'rally', b: this.selB, x, y }); this.r.addMarker(x, y, 'special'); SO.Audio.play('order'); return; }
        if (p === 'demolish') {
          const ids = this._selUnits().map(u => u.id);
          const br = E.bridgeAt(x, y), ba = E.barrierAtXY(x, y);
          if (br && br.state === 1) { s.send({ t: 'attack', ids, ref: { k: 'br', id: br.id } }); this.r.addMarker(x, y, 'attack'); SO.Audio.play('attackOrder'); }
          else if (ba) { s.send({ t: 'attack', ids, ref: { k: 'ba', id: ba.id } }); this.r.addMarker(x, y, 'attack'); SO.Audio.play('attackOrder'); }
          else { SO.Audio.play('error'); this.toast('Tippe auf eine intakte Brücke oder Barriere.', 'warn'); }
          return;
        }
      }
      const own = this._pick(x, y, m.touch, u => u.owner === s.mySlot);
      if (own) {
        if (m.double) {
          const v = this.r.view;
          this.sel.clear();
          for (const u of this._myUnits()) if (u.type === own.type && u.x >= v.x0 && u.x <= v.x1 && u.y >= v.y0 && u.y <= v.y1) this.sel.add(u.id);
        } else if (m.shift || m.ctrl) { if (this.sel.has(own.id)) this.sel.delete(own.id); else this.sel.add(own.id); }
        else if (m.touch && this.sel.size && !this.sel.has(own.id) && own.def.capacity && this._selUnits().some(u => u.def.cls === 'inf')) { return this.contextCommand(x, y, m); }
        else { this.sel.clear(); this.sel.add(own.id); }
        this.selB = null; this.info = null;
        SO.Audio.play('select');
        this._updatePanels(true);
        return;
      }
      const b = E.buildingAt(x, y);
      if (m.touch && this.sel.size) return this.contextCommand(x, y, m);
      if (b && b.prod && b.alive) {
        this.sel.clear(); this.selB = b.id; this.info = null;
        SO.Audio.play('select'); this._updatePanels(true);
        return;
      }
      if (!m.touch && this.sel.size && !m.shift) { this.sel.clear(); }
      const other = this._pick(x, y, m.touch);
      this.selB = null;
      this.info = other ? { k: 'u', id: other.id } : b ? { k: 'b', id: b.id } : null;
      this._updatePanels(true);
    },
    contextCommand(x, y, m) {
      const s = this.session; if (!s) return;
      const E = s.engine, my = s.myTeam;
      const units = this._selUnits();
      if (!units.length) {
        if (this.selB !== null) { s.send({ t: 'rally', b: this.selB, x, y }); this.r.addMarker(x, y, 'special'); SO.Audio.play('order'); }
        return;
      }
      const ids = units.map(u => u.id);
      const hasInf = units.some(u => u.def.cls === 'inf');
      const pio = units.some(u => u.type === 'pioneer');
      const tu = this._pick(x, y, m && m.touch);
      const atk = ref => { s.send({ t: 'attack', ids, ref }); this.r.addMarker(x, y, 'attack'); SO.Audio.play('attackOrder'); };
      if (tu) {
        if (tu.team >= 0 && tu.team !== my) return atk({ k: 'u', id: tu.id });
        if (tu.team < 0 && hasInf) { s.send({ t: 'enter', ids, target: tu.id }); this.r.addMarker(tu.x, tu.y, 'special'); SO.Audio.play('order'); return; }
        if (tu.team === my && tu.def.capacity && hasInf && !this.sel.has(tu.id)) { s.send({ t: 'enter', ids, target: tu.id }); this.r.addMarker(tu.x, tu.y, 'special'); SO.Audio.play('order'); return; }
      }
      const b = E.buildingAt(x, y);
      if (b) {
        if (b.kind === 'turret' && !b.alive && pio) { s.send({ t: 'repairT', ids, target: b.id }); this.r.addMarker(x, y, 'special'); SO.Audio.play('order'); this.toast('Pionier reaktiviert den Turm …'); return; }
        if ((b.kind === 'hq' || b.kind === 'turret') && b.alive && b.team >= 0 && b.team !== my) return atk({ k: 'b', id: b.id });
      }
      const ba = E.barrierAtXY(x, y);
      if (ba) return atk({ k: 'ba', id: ba.id });
      const br = E.bridgeAt(x, y);
      if (br && br.state === 0) {
        if (pio) { s.send({ t: 'repair', ids, bridge: br.id }); this.r.addMarker(x, y, 'special'); SO.Audio.play('order'); this.toast('Pionier repariert die Brücke …'); return; }
        if (!units.some(u => u.def.nav === 'hover' || u.def.jump)) this.toast('Gesprengte Brücke – ein Tech-Pionier kann sie reparieren.', 'warn');
      }
      s.send({ t: 'move', ids, x, y });
      this.r.addMarker(x, y, 'move');
      SO.Audio.play('order');
    },
    boxSelect(b, m) {
      const s = this.session; if (!s) return;
      if (!m.shift) this.sel.clear();
      for (const u of this._myUnits()) {
        const [sx, sy] = this.r.worldToScreen(u.x, u.y);
        if (sx >= b.x0 && sx <= b.x1 && sy >= b.y0 && sy <= b.y1) this.sel.add(u.id);
      }
      this.selB = null; this.info = null;
      if (this.sel.size) SO.Audio.play('select');
      this._updatePanels(true);
    },
    lassoSelect(poly, m) {
      const s = this.session; if (!s) return;
      const pre = this.sel.size;
      const hits = this._myUnits().filter(u => SO.pointInPoly(u.x, u.y, poly));
      if (!hits.length) {
        // Lasso ohne Treffer: als Kamera-Geste ignorieren
        return;
      }
      if (!m.shift) this.sel.clear();
      hits.forEach(u => this.sel.add(u.id));
      this.selB = null; this.info = null;
      if (this.sel.size !== pre || hits.length) SO.Audio.play('select');
      this._updatePanels(true);
    },
    doPing(x, y) {
      const s = this.session; if (!s) return;
      this.r.addPing(x, y, s.myTeam, '');
      SO.Audio.play('ping');
      if (s.kind === 'online') SO.Net.send({ t: 'ping', x, y });
    },
    selectAll() {
      this.sel.clear();
      for (const u of this._myUnits()) if (u.def.weapon && u.type !== 'pioneer') this.sel.add(u.id);
      if (!this.sel.size) for (const u of this._myUnits()) this.sel.add(u.id);
      this.selB = null; this.info = null;
      SO.Audio.play('select'); this._updatePanels(true);
    },
    nextFactory() {
      const s = this.session; if (!s) return;
      const fs = s.engine.buildings.filter(b => b.prod && b.alive && b.ctrl === s.mySlot);
      if (!fs.length) { this.toast('Du hast keine Fabriken.', 'warn'); return; }
      const i = fs.findIndex(b => b.id === this.selB);
      const b = fs[(i + 1) % fs.length];
      this.sel.clear(); this.selB = b.id; this.info = null;
      this.r.centerOn(b.cx, b.cy + 1.5);
      SO.Audio.play('select'); this._updatePanels(true);
    },
    _setPending(p) {
      this.pending = p;
      $('#q-ping').classList.toggle('on', p === 'ping');
      $$('[data-act="demolish"]').forEach(b => b.classList.toggle('on', p === 'demolish'));
      $$('[data-act="rally"]').forEach(b => b.classList.toggle('on', p === 'rally'));
      if (p === 'ping') this.toast('Tippe auf die Karte für einen Team-Ping');
      if (p === 'demolish') this.toast('Tippe auf eine Brücke oder Barriere zum Sprengen', 'warn');
      if (p === 'rally') this.toast('Tippe auf die Karte für den Sammelpunkt');
    },
    onKey(e) {
      const s = this.session;
      if (this.screen === 'editor') return this.editor.onKey(e);
      if (!s) return false;
      const k = e.code;
      if (k === 'Escape') { if (this.pending) { this._setPending(null); return true; } if (this.sel.size || this.selB !== null) { this.sel.clear(); this.selB = null; this.info = null; this._updatePanels(true); return true; } if ($('#ov-pause').classList.contains('hidden')) this.pause(); else this.resume(); return true; }
      if (/^Digit[1-9]$/.test(k)) {
        const d = k.slice(5);
        if (e.ctrlKey || e.metaKey) { this.groups[d] = [...this.sel]; this.toast('Gruppe ' + d + ' gespeichert'); return true; }
        const g = this.groups[d];
        if (g && g.length) {
          const now = performance.now();
          this.sel = new Set(g.filter(id => s.engine.unitById.has(id)));
          if (this._lastGroup === d && now - this._lastGroupT < 350) { const us = this._selUnits(); if (us.length) this.r.centerOn(us.reduce((a, u) => a + u.x, 0) / us.length, us.reduce((a, u) => a + u.y, 0) / us.length); }
          this._lastGroup = d; this._lastGroupT = now;
          this.selB = null; this._updatePanels(true);
        }
        return true;
      }
      switch (k) {
        case 'KeyQ': this.selectAll(); return true;
        case 'KeyF': case 'Tab': this.nextFactory(); return true;
        case 'KeyX': if (this.sel.size) { s.send({ t: 'stop', ids: [...this.sel] }); SO.Audio.play('order'); } return true;
        case 'KeyE': if (this.sel.size) s.send({ t: 'unload', ids: [...this.sel] }); return true;
        case 'KeyB': if (this.sel.size) this._setPending(this.pending === 'demolish' ? null : 'demolish'); return true;
        case 'KeyR': if (this.selB !== null) this._setPending('rally'); return true;
        case 'KeyG': { if (this.ctl.mouse.inside) { const [wx, wy] = this.r.screenToWorld(this.ctl.mouse.x, this.ctl.mouse.y); this.doPing(wx, wy); } else this._setPending('ping'); return true; }
        case 'KeyM': $('#h-mute').textContent = SO.Audio.toggleMute() ? '🔇' : '🔊'; return true;
        case 'KeyH': { const hq = s.engine.buildings.find(b => b.kind === 'hq' && b.team === s.myTeam && b.alive); if (hq) this.r.centerOn(hq.cx, hq.cy); return true; }
        case 'Space': { const us = this._selUnits(); if (us.length) this.r.centerOn(us[0].x, us[0].y); else if (this.selB !== null) { const b = s.engine.buildings[this.selB]; this.r.centerOn(b.cx, b.cy); } return true; }
      }
      return false;
    },
    _hover(x, y) {
      if (this.screen === 'editor') { this.editor.hover = [x, y]; this.cv.style.cursor = 'crosshair'; return; }
      const s = this.session; if (!s) { this.cv.style.cursor = ''; return; }
      if (this._hoverT && performance.now() - this._hoverT < 60) return;
      this._hoverT = performance.now();
      let cur = 'default';
      if (this.sel.size) {
        const tu = this._pick(x, y, false);
        const b = s.engine.buildingAt(x, y);
        if ((tu && tu.team >= 0 && tu.team !== s.myTeam) || (b && b.alive && b.team >= 0 && b.team !== s.myTeam && b.def.hp) || s.engine.barrierAtXY(x, y)) cur = 'crosshair';
        else if (tu && tu.team < 0) cur = 'alias';
        else cur = 'pointer';
      }
      if (this.pending) cur = 'cell';
      this.cv.style.cursor = cur;
    },

    /* =============================== HUD =============================== */
    _sizeMinimap() {
      const mm = this.mm = $('#minimap');
      const r = mm.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      mm.width = Math.max(60, Math.round(r.width * dpr)); mm.height = Math.max(45, Math.round(r.height * dpr));
    },
    _bindHud() {
      $('#h-pause').onclick = () => this.pause();
      $('#h-mute').onclick = () => { $('#h-mute').textContent = SO.Audio.toggleMute() ? '🔇' : '🔊'; };
      $('#q-all').onclick = () => this.selectAll();
      $('#q-fac').onclick = () => this.nextFactory();
      $('#q-ping').onclick = () => this._setPending(this.pending === 'ping' ? null : 'ping');
      $('#q-map').onclick = () => { this.mm.classList.toggle('hidden'); };
      $('#q-sel').onclick = () => {
        this.ctl.touchSel = this.ctl.touchSel === 'lasso' ? 'pan' : 'lasso';
        const pan = this.ctl.touchSel === 'pan';
        $('#q-sel').innerHTML = pan ? '<b>✋</b><span>Kamera</span>' : '<b>⬚</b><span>Lasso</span>';
        this.toast(pan ? '1 Finger verschiebt jetzt die Kamera' : '1 Finger zieht jetzt ein Auswahl-Lasso');
      };
      $('#q-radio').onclick = () => {
        const r = $('#radio');
        r.innerHTML = SO.RADIO.map((t, i) => '<button data-i="' + i + '">' + esc(t) + '</button>').join('');
        r.classList.toggle('hidden');
        r.querySelectorAll('button').forEach(b => b.onclick = () => { SO.Net.send({ t: 'radio', i: +b.dataset.i }); r.classList.add('hidden'); });
      };
      const mm = $('#minimap');
      const jump = e => { const b = mm.getBoundingClientRect(); const sx = (e.clientX - b.left) / b.width * mm.width, sy = (e.clientY - b.top) / b.height * mm.height; const [wx, wy] = this.r.minimapToWorld(sx, sy); this.r.centerOn(wx, wy); };
      mm.addEventListener('pointerdown', e => { e.preventDefault(); mm.setPointerCapture(e.pointerId); this._mmDrag = true; jump(e); });
      mm.addEventListener('pointermove', e => { if (this._mmDrag) jump(e); });
      mm.addEventListener('pointerup', () => { this._mmDrag = false; });
      mm.addEventListener('contextmenu', e => e.preventDefault());
    },
    _updateTop() {
      const s = this.session, E = s.engine;
      const total = Math.max(1, E.sectorList.length);
      const sb = E.teamSectors[0], sr = E.teamSectors[1];
      $('#h-sb').textContent = sb; $('#h-sr').textContent = sr;
      $('#h-bb').style.width = (sb / total * 100) + '%'; $('#h-br').style.width = (sr / total * 100) + '%';
      const lim = E.rules.timeLimit;
      $('#h-time').textContent = lim ? '⏱ ' + U.fmtTime(lim - E.time) : U.fmtTime(E.time);
      const sp = E.teamSpeed[s.myTeam] || 1;
      const pct = Math.round(sp * 100);
      const pe = $('#h-prod');
      pe.textContent = 'Fabrik-Tempo ' + pct + ' %';
      pe.style.color = pct >= 100 ? '' : '#ffd9a0';
      const ban = $('#h-banner');
      let txt = '';
      for (const t of [0, 1]) if (E.territoryHold[t] > 0) txt = 'Gebietssieg für ' + SO.TEAMS[t].short + ' in ' + Math.ceil(C.TERRITORY_HOLD - E.territoryHold[t]) + ' s';
      if (!txt && lim && lim - E.time < 60 && E.winner === -1) txt = 'Zeitlimit: noch ' + Math.ceil(lim - E.time) + ' s – mehr Sektoren gewinnt!';
      ban.textContent = txt; ban.classList.toggle('hidden', !txt);
    },
    _updatePanels(force) {
      const s = this.session; if (!s) return;
      const sp = $('#sel-panel'), fp = $('#fac-panel');
      if (this.selB !== null) {
        sp.classList.add('hidden'); fp.classList.remove('hidden');
        this._buildFac(force);
        return;
      }
      fp.classList.add('hidden'); this._facSig = null;
      const units = this._selUnits();
      if (!units.length && !this.info) { sp.classList.add('hidden'); this._selSig = null; return; }
      sp.classList.remove('hidden');
      const sig = units.length ? units.map(u => u.id + ':' + Math.round(u.hp / u.maxHp * 10) + ':' + u.cargoN).join(',') : 'i' + JSON.stringify(this.info) + (this.info ? this._infoHp() : '');
      if (!force && sig === this._selSig) return;
      this._selSig = sig;
      if (!units.length) return this._buildInfo();
      const groups = {};
      for (const u of units) { const g = groups[u.type] = groups[u.type] || { n: 0, hp: 0, mhp: 0 }; g.n++; g.hp += u.hp; g.mhp += u.maxHp; }
      const row = el('div', 'sp-row');
      for (const k of Object.keys(groups)) {
        const g = groups[k];
        const b = el('button', 'ucard');
        b.title = SO.UNITS[k].name;
        b.appendChild(this.r.unitIcon(k, s.myTeam, 40));
        b.appendChild(el('span', 'n', g.n > 1 ? '×' + g.n : ''));
        const hb = el('div', 'hb'); const hi = el('i'); hi.style.width = (g.hp / g.mhp * 100) + '%'; hi.style.background = g.hp / g.mhp > 0.6 ? '#5fe37a' : g.hp / g.mhp > 0.3 ? '#ffd24a' : '#ff5a5a'; hb.appendChild(hi); b.appendChild(hb);
        b.onclick = () => { this.sel = new Set(units.filter(u => u.type === k).map(u => u.id)); this._updatePanels(true); };
        row.appendChild(b);
      }
      const one = units.length === 1 ? units[0] : null;
      const info = el('div', 'sp-info', one ? '<b>' + esc(one.def.name) + '</b>' + Math.ceil(one.hp) + ' / ' + one.maxHp + ' HP' + (one.cargo && one.cargoN ? ' · ' + one.cargoN + ' an Bord' : '') + (one.def.jump ? ' · Sprung ' + (one.jumpCd > 0 ? Math.ceil(one.jumpCd) + ' s' : 'bereit') : '')
        : '<b>' + units.length + ' Einheiten</b>' + Object.keys(groups).length + ' Typen');
      row.appendChild(info);
      const acts = el('div', 'sp-acts');
      const act = (txt, key, fn) => { const b = el('button', '', txt); b.dataset.act = key; b.onclick = fn; acts.appendChild(b); return b; };
      act('■ Stopp', 'stop', () => { s.send({ t: 'stop', ids: units.map(u => u.id) }); SO.Audio.play('order'); });
      if (units.some(u => u.cargoN > 0)) act('⇩ Aussteigen', 'unload', () => { s.send({ t: 'unload', ids: units.map(u => u.id) }); SO.Audio.play('order'); });
      if (units.some(u => u.def.weapon && SO.MULT[u.def.weapon.type].bridge > 0.3)) { const b = act('✹ Sprengen', 'demolish', () => this._setPending(this.pending === 'demolish' ? null : 'demolish')); b.classList.toggle('on', this.pending === 'demolish'); }
      act('✕', 'close', () => { this.sel.clear(); this._updatePanels(true); });
      row.appendChild(acts);
      sp.innerHTML = ''; sp.appendChild(row);
    },
    _infoHp() { const t = this._infoTarget(); return t ? Math.round(t.hp) : ''; },
    _infoTarget() {
      const s = this.session; if (!s || !this.info) return null;
      return this.info.k === 'u' ? s.engine.unitById.get(this.info.id) : s.engine.buildings[this.info.id];
    },
    _buildInfo() {
      const s = this.session, t = this._infoTarget(), sp = $('#sel-panel');
      if (!t) { this.info = null; sp.classList.add('hidden'); return; }
      const team = t.team;
      const owner = team < 0 ? (this.info.k === 'u' ? 'Leeres Fahrzeug – mit Infanterie kapern' : 'Neutral') : SO.TEAMS[team].name;
      const name = this.info.k === 'u' ? t.def.name : t.def.name;
      const hp = t.def.hp ? Math.ceil(t.hp) + ' / ' + (t.maxHp || t.def.hp) + ' HP' : 'unzerstörbar';
      const row = el('div', 'sp-row');
      if (this.info.k === 'u') row.appendChild(this.r.unitIcon(t.type, t.crew === false ? -1 : team, 40));
      row.appendChild(el('div', 'sp-info', '<b>' + esc(name) + '</b>' + esc(owner) + ' · ' + hp + '<br><span class="muted">' + esc(t.def.desc || '') + '</span>'));
      const x = el('button', 'x', '✕'); x.onclick = () => { this.info = null; this._updatePanels(true); };
      row.appendChild(x);
      sp.innerHTML = ''; sp.appendChild(row);
    },
    _buildFac(force) {
      const s = this.session, E = s.engine, b = E.buildings[this.selB], fp = $('#fac-panel');
      if (!b) { this.selB = null; return; }
      const mine = b.ctrl === s.mySlot && b.team === s.myTeam;
      const sig = b.id + ':' + b.team + ':' + b.ctrl + ':' + (b.prod ? b.prod.type : '') + ':' + Math.round((E.teamSpeed[b.team] || 0) * 20);
      if (!force && sig === this._facSig) return this._updateFacBar();
      this._facSig = sig;
      const sec = E.sectors[b.sector];
      const owner = b.team < 0 ? 'Neutral – erobere die Flagge im Sektor' : mine ? 'Deine Fabrik' : b.team === s.myTeam ? 'Fabrik von ' + (E.players[b.ctrl] ? E.players[b.ctrl].name : 'Teamkamerad') : SO.TEAMS[b.team].name;
      fp.innerHTML = '';
      const head = el('div', 'fp-head');
      head.appendChild(el('div', 't', '<b>' + esc(b.def.name) + '</b><div>' + esc(owner) + (sec ? ' · Sektor ' + sec.id : '') + '</div>'));
      if (mine) { const rb = el('button', '', '⚑ Sammelpunkt'); rb.dataset.act = 'rally'; rb.onclick = () => this._setPending('rally'); head.appendChild(rb); }
      const x = el('button', 'x', '✕'); x.onclick = () => { this.selB = null; this._updatePanels(true); };
      head.appendChild(x);
      fp.appendChild(head);
      const info = el('div', 'muted small'); info.id = 'fp-info'; fp.appendChild(info);
      const bar = el('div', 'fp-bar'); bar.id = 'fp-bar'; bar.appendChild(el('i')); fp.appendChild(bar);
      if (mine && b.prod) {
        const grid = el('div', 'fp-grid');
        const pi = E.prodInfo(b);
        for (const k of b.def.produces) {
          const d = SO.UNITS[k];
          const btn = el('button', 'pbtn' + (b.prod.type === k ? ' on' : ''));
          btn.title = d.desc;
          btn.appendChild(this.r.unitIcon(k, s.myTeam, 40));
          btn.appendChild(el('span', '', esc(d.name)));
          const secs = pi && pi.rate > 0 ? d.build / pi.rate / E.speed : d.build;
          btn.appendChild(el('small', '', Math.round(secs) + ' s'));
          btn.onclick = () => { s.send({ t: 'produce', b: b.id, u: k }); SO.Audio.play('click'); if (s.kind === 'solo') this._updatePanels(true); else { grid.querySelectorAll('.pbtn').forEach(x2 => x2.classList.remove('on')); btn.classList.add('on'); } };
          grid.appendChild(btn);
        }
        fp.appendChild(grid);
      }
      this._updateFacBar();
    },
    _updateFacBar() {
      const s = this.session; if (!s || this.selB === null) return;
      const E = s.engine, b = E.buildings[this.selB];
      const bar = document.getElementById('fp-bar'), info = document.getElementById('fp-info');
      if (!b || !bar) return;
      const pi = E.prodInfo(b);
      if (!pi || b.team < 0) { bar.style.display = 'none'; if (info) info.textContent = b.def.desc; return; }
      bar.style.display = '';
      bar.firstChild.style.width = (pi.frac * 100) + '%';
      bar.classList.toggle('blocked', pi.blocked);
      const pl = E.players[b.ctrl];
      if (info) info.textContent = pi.blocked ? 'Einheitenlimit erreicht (' + (pl ? pl.cap : '') + ')' : SO.UNITS[pi.type].name + ' · noch ' + Math.ceil(pi.left) + ' s · Tempo ×' + pi.rate.toFixed(2).replace('.', ',');
    },

    /* ============================ Online-Lobby ============================ */
    _bindNet() {
      const N = SO.Net;
      N.on('state', m => {
        if (m.state === 'closed' && this.session && this.session.kind === 'online') this.toast('Verbindung unterbrochen – verbinde neu …', 'warn', 2500);
        if (m.state === 'unavailable') this._onStatus('Online-Modus braucht den Server.', true);
      });
      N.on('room', m => {
        this.lobby = m;
        N.rememberRoom(m.code);
        if (m.state === 'lobby') {
          if (this.session && this.session.kind === 'online') { this.session = null; $('#ov-end').classList.add('hidden'); }
          if (!this.session && this.screen !== 'lobby') this.show('lobby');
        }
        if (!this.session) this._renderLobby();
      });
      N.on('mapData', m => { this.lobbyMap = m.map; this.lobbyMapSrc = m.src || ''; this._renderLobbyMap(); });
      N.on('start', m => { this.closeModal(); this.startOnline(m); });
      N.on('snap', m => { if (this.session && this.session.kind === 'online') this.session.ng.push(m); });
      N.on('ping', m => { if (!this.session || m.slot === this.session.mySlot) return; this.r.addPing(m.x, m.y, m.team, m.name); SO.Audio.play('ping'); });
      N.on('radio', m => { if (!this.session) return; this.toast(m.name + ': ' + (SO.RADIO[m.i] || ''), 't' + m.team, 3000); SO.Audio.play('ping'); });
      N.on('status', m => this.toast(m.msg, m.warn ? 'warn' : '', 3200));
      N.on('error', m => { if (this.screen === 'online') this._onStatus(m.msg, true); else this.toast(m.msg, 'warn'); SO.Audio.play('error'); });
      N.on('left', () => { this.lobby = null; N.rememberRoom(null); if (!this.session) this.show('online'); });
    },
    _renderLobby() {
      const L = this.lobby; if (!L) return;
      $('#lb-code').textContent = L.code;
      const host = L.isHost;
      $$('#lb-mode button').forEach(b => { b.classList.toggle('on', b.dataset.mode === L.mode); b.disabled = !host; });
      const box = $('#lb-slots'); box.innerHTML = '';
      for (const sl of L.slots) {
        const d = el('div', 'slot t' + sl.team + (sl.me ? ' me' : ''));
        let nm;
        if (sl.kind === 'human') nm = '<span class="dot' + (sl.conn ? '' : ' off') + '"></span> ' + esc(sl.name) + (sl.host ? ' 👑' : '') + '<small>' + (sl.me ? 'Du' : sl.conn ? 'verbunden' : 'Verbindung unterbrochen …') + '</small>';
        else if (sl.kind === 'bot') nm = '🤖 KI-Bot<small>' + SO.DIFFICULTIES[sl.diff].name + '</small>';
        else nm = '<span class="muted">Freier Platz</span><small>' + SO.TEAMS[sl.team].short + '</small>';
        d.appendChild(el('div', 'nm', nm));
        if (sl.kind === 'open') {
          const mv = el('button', '', 'Hierher'); mv.onclick = () => SO.Net.send({ t: 'slot', slot: sl.i }); d.appendChild(mv);
          if (host) { const add = el('button', '', '+ KI'); add.onclick = () => SO.Net.send({ t: 'bot', slot: sl.i, diff: 'taktiker' }); d.appendChild(add); }
        } else if (sl.kind === 'bot' && host) {
          const sel = el('select'); sel.innerHTML = Object.keys(SO.DIFFICULTIES).map(k => '<option value="' + k + '"' + (k === sl.diff ? ' selected' : '') + '>' + SO.DIFFICULTIES[k].name + '</option>').join('');
          sel.onchange = () => SO.Net.send({ t: 'bot', slot: sl.i, diff: sel.value });
          d.appendChild(sel);
          const rm = el('button', '', '✕'); rm.onclick = () => SO.Net.send({ t: 'bot', slot: sl.i, diff: null }); d.appendChild(rm);
        }
        box.appendChild(d);
      }
      // Kartenwahl
      const ms = $('#lb-map');
      const maps = this.allMaps(true);
      const cur = L.mapSrc;
      ms.innerHTML = '<optgroup label="Standardkarten">' + maps.filter(m => !m.custom).map(m => '<option value="std:' + m.id + '">' + esc(m.name) + ' (' + m.size + ')</option>').join('') + '</optgroup>' +
        (maps.some(m => m.custom) ? '<optgroup label="Eigene Karten">' + maps.filter(m => m.custom).map(m => '<option value="custom:' + m.id + '">' + esc(m.name) + '</option>').join('') + '</optgroup>' : '');
      if (!host) ms.innerHTML = '<option>' + esc(L.mapName || '—') + '</option>';
      else if (cur && ms.querySelector('option[value="' + cur + '"]')) ms.value = cur;
      else if (cur && cur.indexOf('custom:') === 0) { ms.insertAdjacentHTML('beforeend', '<option value="' + esc(cur) + '">' + esc(L.mapName) + '</option>'); ms.value = cur; }
      ms.disabled = !host;
      const r = L.rules;
      $('#lb-hqflag').value = r.hqFlag ? '1' : '0'; $('#lb-territory').value = String(r.territory); $('#lb-time').value = String(r.timeLimit); $('#lb-speed').value = r.speed;
      ['lb-hqflag', 'lb-territory', 'lb-time', 'lb-speed'].forEach(id => { $('#' + id).disabled = !host; });
      const st = $('#lb-start');
      st.classList.toggle('hidden', !host);
      const teams = [0, 1].map(t => L.slots.some(x => x.team === t && x.kind !== 'open'));
      st.disabled = !(teams[0] && teams[1]);
      $('#lb-status').textContent = host ? (teams[0] && teams[1] ? 'Bereit – du bist der Host.' : 'Fülle freie Plätze mit Mitspielern oder KI-Bots.') : 'Warte, bis der Host die Schlacht startet …';
      this._renderLobbyMap();
    },
    _renderLobbyMap() {
      const L = this.lobby;
      const cv = $('#lb-thumb');
      if (!this.lobbyMap) { cv.width = 1; cv.height = 1; return; }
      const th = SO.Renderer.mapThumb(this.lobbyMap, 220);
      cv.width = th.width; cv.height = th.height; cv.getContext('2d').drawImage(th, 0, 0);
      const p = SO.parseMap(this.lobbyMap);
      $('#lb-mapinfo').textContent = (L ? L.mapName : p.name) + ' · ' + p.w + '×' + p.h + ' · ' + SO.BIOMES[p.biome].name;
    },
    _lobbyPickMap(val) {
      if (!val) return;
      if (val.indexOf('std:') === 0) SO.Net.send({ t: 'map', src: val });
      else {
        const id = val.slice(7);
        const m = this.customMaps().find(x => x.id === id);
        if (m) SO.Net.send({ t: 'map', src: val, map: m.data, name: m.name });
      }
    },
    _inviteUrl() { return location.origin + location.pathname + '?room=' + (this.lobby ? this.lobby.code : ''); },
    _copyInvite() {
      const url = this._inviteUrl();
      const done = () => this.toast('Einladungslink kopiert!');
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, () => this._showText('Einladungslink', url));
      else this._showText('Einladungslink', url);
    },
    _shareInvite() {
      const url = this._inviteUrl();
      const text = 'SECTOR OVERRIDE – komm in meinen Raum ' + (this.lobby ? this.lobby.code : '') + '!';
      if (navigator.share) navigator.share({ title: 'SECTOR OVERRIDE', text, url }).catch(() => {});
      else window.open('https://wa.me/?text=' + encodeURIComponent(text + ' ' + url), '_blank');
    },
    _showText(title, text) {
      this.modal('<h3>' + esc(title) + '</h3><textarea readonly id="tx">' + esc(text) + '</textarea><button class="wide" id="tx-c">Schließen</button>', b => {
        const ta = b.querySelector('#tx'); ta.focus(); ta.select();
        b.querySelector('#tx-c').onclick = () => this.closeModal();
      });
    },

    /* ======================= Einstellungen & Hilfe ======================= */
    _buildSettings() {
      $('#st-name').value = this.settings.name || '';
      $('#st-music').checked = SO.Audio.enabled.music;
      $('#st-sfx').checked = SO.Audio.enabled.sfx;
      $('#st-edge').checked = !!this.settings.edge;
      $('#st-hq').checked = !!this.settings.hq;
      $('#st-unlock').checked = !!this.settings.unlockAll;
    },
    _controlsHelp() {
      return '<table><tr><th>PC</th><th>Handy</th></tr>' +
        '<tr><td>Linksklick / Rahmen ziehen: auswählen</td><td>Einheit antippen / mit 1 Finger Lasso ziehen</td></tr>' +
        '<tr><td>Rechtsklick: bewegen, angreifen, einsteigen, kapern, reparieren</td><td>Mit Auswahl auf Ziel tippen</td></tr>' +
        '<tr><td>Mausrad: Zoom · WASD/Pfeile/Bildschirmrand: Kamera · Rechts-Ziehen: Kamera</td><td>2 Finger: Zoom & Kamera · Knopf „Lasso/Kamera“ schaltet 1 Finger um</td></tr>' +
        '<tr><td>Mittelklick / Alt+Klick / <kbd>G</kbd>: Team-Ping</td><td>Lange drücken oder Knopf „Ping“</td></tr>' +
        '<tr><td><kbd>Q</kbd> alle Einheiten · <kbd>F</kbd> nächste Fabrik · <kbd>X</kbd> Stopp · <kbd>E</kbd> aussteigen · <kbd>B</kbd> sprengen · <kbd>R</kbd> Sammelpunkt · <kbd>H</kbd> Basis · <kbd>Strg</kbd>+<kbd>1-9</kbd> Gruppe · <kbd>M</kbd> Ton · <kbd>Esc</kbd> Menü</td><td>Doppeltipp auf Einheit: alle dieses Typs · Fabrik antippen: Produktion wählen</td></tr></table>';
    },
    _buildHelp() {
      const box = $('#help-body');
      if (box.dataset.built) return;
      box.dataset.built = '1';
      let h = '<h3>Das Prinzip</h3><p>Kein Rohstoffabbau, kein Basisbau – <b>nur Territorium und Tempo zählen</b>. Berührt eine deiner Einheiten die Flagge eines Sektors, gehört dir sofort der ganze Sektor samt Fabriken und Türmen. Je mehr Sektoren du hältst, desto schneller produzieren <b>alle</b> deine Fabriken (bis 2,5×). Fabriken bauen die gewählte Einheit endlos weiter.</p>' +
        '<p><b>Sieg:</b> Zerstöre die feindliche Kommandozentrale. Optional (Gefecht/Lobby): Basis-Flagge berühren, Gebietssieg (75 %/100 % für 20 s halten) oder Zeitlimit.</p>' +
        '<p><b>Fahrer & Kapern:</b> Marksmen schießen Fahrer aus Fahrzeugen – das leere Fahrzeug (Schild „LEER“) kann jede Infanterie übernehmen. <b>Brücken</b> werden von Titan, Raketen & Railgun gesprengt und von Tech-Pionieren repariert. Neutrale Geschütztürme sind inaktiv, bis jemand ihren Sektor erobert.</p>';
      h += '<h3>Steuerung</h3>' + this._controlsHelp();
      h += '<h3>Einheiten</h3><table><tr><th>Einheit</th><th>HP</th><th>Waffe</th><th>Bauzeit</th><th>Beschreibung</th></tr>';
      for (const k of SO.UNIT_KEYS) {
        const d = SO.UNITS[k];
        h += '<tr><td><div class="ucell"><span data-icon="' + k + '"></span>' + esc(d.name) + '</div></td><td>' + d.hp + '</td><td>' + SO.WEAPON_NAMES[d.weapon.type] + ' ' + d.weapon.dmg + ' · ' + d.weapon.range + ' R</td><td>' + d.build + ' s</td><td>' + esc(d.desc) + '</td></tr>';
      }
      h += '</table><h3>Konter-Tabelle (Schadensfaktor)</h3><table><tr><th>Waffe</th><th>Infanterie</th><th>Leicht</th><th>Schwer</th><th>Gebäude</th><th>Brücke</th></tr>';
      for (const w of ['bullet', 'sniper', 'rocket', 'cannon', 'rail']) { const m = SO.MULT[w]; h += '<tr><td>' + SO.WEAPON_NAMES[w] + '</td><td>' + m.inf + '</td><td>' + m.light + '</td><td>' + m.heavy + '</td><td>' + m.building + '</td><td>' + m.bridge + '</td></tr>'; }
      h += '</table><h3>Gebäude</h3><ul>';
      for (const k of Object.keys(SO.BUILDINGS)) { const b = SO.BUILDINGS[k]; h += '<li><b>' + esc(b.name) + ':</b> ' + esc(b.desc) + (b.produces ? ' Baut: ' + b.produces.map(u => SO.UNITS[u].name).join(', ') + '.' : '') + '</li>'; }
      h += '</ul>';
      box.innerHTML = h;
      box.querySelectorAll('[data-icon]').forEach(sp => sp.appendChild(this.r.unitIcon(sp.dataset.icon, 0, 30)));
    }
  };

  window.addEventListener('DOMContentLoaded', () => App.init());
})();
