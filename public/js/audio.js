/* =====================================================================
 * SECTOR OVERRIDE – audio.js
 * Prozedurale Soundeffekte & treibender Taktik-Soundtrack über die
 * Web Audio API (Agent 2). Keine Audiodateien – alles synthetisiert.
 * ===================================================================== */
(function (G) {
  'use strict';
  const SO = G.SO = G.SO || {};

  const A = SO.Audio = {
    ctx: null, master: null, sfx: null, music: null,
    enabled: { music: true, sfx: true }, muted: false,
    listener: { x: 0, y: 0, zoom: 32 },
    last: {}, playing: 0, noise: null,
    musicOn: false, intensity: 0.3, step: 0, nextT: 0, timer: null, mode: 'menu',

    load() {
      try {
        const s = JSON.parse(localStorage.getItem('so_audio') || '{}');
        if (typeof s.music === 'boolean') this.enabled.music = s.music;
        if (typeof s.sfx === 'boolean') this.enabled.sfx = s.sfx;
        if (typeof s.muted === 'boolean') this.muted = s.muted;
      } catch (e) { /* ignorieren */ }
    },
    save() { try { localStorage.setItem('so_audio', JSON.stringify({ music: this.enabled.music, sfx: this.enabled.sfx, muted: this.muted })); } catch (e) { /* voll */ } },

    /** Muss aus einer Nutzer-Geste heraus aufgerufen werden (Autoplay-Regeln) */
    unlock() {
      if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
      const AC = G.AudioContext || G.webkitAudioContext;
      if (!AC) return;
      const ctx = this.ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14; comp.knee.value = 12; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
      comp.connect(ctx.destination);
      this.master = ctx.createGain(); this.master.connect(comp);
      this.sfx = ctx.createGain(); this.sfx.gain.value = 0.8; this.sfx.connect(this.master);
      this.music = ctx.createGain(); this.music.gain.value = 0.32; this.music.connect(this.master);
      const len = ctx.sampleRate;
      this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.apply();
      if (this.musicOn) this._startSeq();
    },
    apply() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      this.master.gain.setTargetAtTime(this.muted ? 0 : 1, t, 0.05);
      this.sfx.gain.setTargetAtTime(this.enabled.sfx ? 0.8 : 0, t, 0.05);
      this.music.gain.setTargetAtTime(this.enabled.music ? 0.32 : 0, t, 0.2);
    },
    toggleMute() { this.muted = !this.muted; this.apply(); this.save(); return this.muted; },
    setListener(x, y, zoom) { this.listener.x = x; this.listener.y = y; this.listener.zoom = zoom; },

    /* ---------------------------- Bausteine ---------------------------- */
    _env(g, t, a, peak, dec) {
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
      g.gain.exponentialRampToValueAtTime(0.0001, t + a + dec);
    },
    _osc(type, f0, f1, t, dur, vol, dest, a) {
      const c = this.ctx, o = c.createOscillator(), g = c.createGain();
      o.type = type; o.frequency.setValueAtTime(f0, t);
      if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
      this._env(g, t, a || 0.005, vol, dur);
      o.connect(g); g.connect(dest || this.sfx);
      o.start(t); o.stop(t + dur + (a || 0.005) + 0.05);
    },
    _noise(t, dur, vol, ftype, f0, f1, q, dest, a) {
      const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
      s.buffer = this.noise; s.loop = true;
      f.type = ftype || 'lowpass'; f.frequency.setValueAtTime(f0, t);
      if (f1 && f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
      f.Q.value = q || 0.7;
      this._env(g, t, a || 0.003, vol, dur);
      s.connect(f); f.connect(g); g.connect(dest || this.sfx);
      s.start(t, Math.random() * 0.5); s.stop(t + dur + (a || 0.003) + 0.05);
    },
    _spatial(x, y) {
      if (x === undefined) return 1;
      const L = this.listener;
      const d = Math.hypot(x - L.x, y - L.y);
      const range = Math.max(14, 900 / Math.max(8, L.zoom));
      if (d > range * 1.6) return 0;
      return Math.max(0, 1 / (1 + (d / range) * (d / range) * 2.5));
    },
    _ok(name, gap, max) {
      const now = this.ctx.currentTime;
      if (this.last[name] && now - this.last[name] < gap) return false;
      this.last[name] = now;
      return true;
    },

    play(name, x, y, vol) {
      if (!this.ctx || this.muted || !this.enabled.sfx) return;
      const sp = this._spatial(x, y) * (vol === undefined ? 1 : vol);
      if (sp < 0.03) return;
      const t = this.ctx.currentTime + 0.005;
      const r = 0.92 + Math.random() * 0.16;
      switch (name) {
        case 'bullet': if (!this._ok(name, 0.035)) return;
          this._noise(t, 0.05, 0.25 * sp, 'highpass', 1800 * r, 900, 0.8); this._osc('square', 180 * r, 60, t, 0.04, 0.06 * sp); break;
        case 'sniper': if (!this._ok(name, 0.05)) return;
          this._noise(t, 0.08, 0.45 * sp, 'highpass', 3000, 1500, 1); this._osc('sine', 2400, 300, t, 0.12, 0.12 * sp); break;
        case 'rocket': if (!this._ok(name, 0.06)) return;
          this._noise(t, 0.45, 0.25 * sp, 'bandpass', 400 * r, 1800, 2.5, null, 0.03); break;
        case 'cannon': if (!this._ok(name, 0.06)) return;
          this._osc('sine', 130 * r, 38, t, 0.3, 0.6 * sp); this._noise(t, 0.25, 0.35 * sp, 'lowpass', 1200, 200, 0.7); break;
        case 'rail': if (!this._ok(name, 0.08)) return;
          this._osc('sawtooth', 2200, 180, t, 0.3, 0.22 * sp); this._noise(t, 0.2, 0.2 * sp, 'highpass', 4000, 2000, 1); break;
        case 'emp': if (!this._ok(name, 0.1)) return;
          this._osc('square', 900, 60, t, 0.5, 0.14 * sp); this._osc('sine', 120, 40, t, 0.4, 0.25 * sp); break;
        case 'empThrow': this._osc('triangle', 500, 900, t, 0.12, 0.08 * sp); break;
        case 'boomS': if (!this._ok(name, 0.05)) return;
          this._noise(t, 0.35, 0.45 * sp, 'lowpass', 1500, 120, 0.8); this._osc('sine', 90, 35, t, 0.3, 0.4 * sp); break;
        case 'boomL': if (!this._ok(name, 0.08)) return;
          this._noise(t, 1.1, 0.7 * sp, 'lowpass', 900, 60, 0.7, null, 0.01); this._osc('sine', 70, 25, t, 0.9, 0.7 * sp); break;
        case 'death': if (!this._ok(name, 0.06)) return;
          this._noise(t, 0.12, 0.18 * sp, 'bandpass', 700, 300, 1.2); break;
        case 'capture': this._chord(t, [523.3, 659.3, 784], 0.09, 0.18 * sp); break;
        case 'lost': this._chord(t, [440, 349.2, 293.7], 0.11, 0.16 * sp); break;
        case 'hijack': this._osc('triangle', 440, 880, t, 0.18, 0.15 * sp); this._osc('triangle', 660, 1320, t + 0.1, 0.18, 0.12 * sp); break;
        case 'driver': this._osc('sine', 1400, 1400, t, 0.15, 0.14 * sp); this._osc('sine', 1050, 1050, t + 0.08, 0.2, 0.1 * sp); break;
        case 'jump': this._noise(t, 0.4, 0.2 * sp, 'bandpass', 300, 2400, 3, null, 0.02); break;
        case 'spawn': if (!this._ok(name, 0.25)) return; this._osc('triangle', 660, 990, t, 0.08, 0.06); break;
        case 'heal': if (!this._ok(name, 0.4)) return; this._osc('sine', 880, 1320, t, 0.18, 0.05 * sp); break;
        case 'repair': this._chord(t, [392, 523.3, 659.3, 784], 0.07, 0.15); break;
        case 'select': if (!this._ok(name, 0.05)) return; this._osc('triangle', 1200, 1500, t, 0.04, 0.07); break;
        case 'order': if (!this._ok(name, 0.06)) return; this._osc('triangle', 900, 900, t, 0.04, 0.07); this._osc('triangle', 1350, 1350, t + 0.05, 0.05, 0.06); break;
        case 'attackOrder': if (!this._ok(name, 0.06)) return; this._osc('square', 500, 500, t, 0.04, 0.05); this._osc('square', 380, 380, t + 0.05, 0.06, 0.05); break;
        case 'click': this._osc('triangle', 1600, 1100, t, 0.03, 0.06); break;
        case 'alert': if (!this._ok(name, 2.5)) return; for (let i = 0; i < 2; i++) { this._osc('square', 880, 880, t + i * 0.3, 0.12, 0.08); this._osc('square', 660, 660, t + i * 0.3 + 0.14, 0.12, 0.08); } break;
        case 'ping': this._osc('sine', 1760, 1760, t, 0.12, 0.12); this._osc('sine', 2640, 2640, t + 0.09, 0.18, 0.08); break;
        case 'error': this._osc('square', 220, 160, t, 0.15, 0.06); break;
        case 'win': this._chord(t, [523.3, 659.3, 784, 1046.5], 0.16, 0.2, 'sawtooth'); break;
        case 'lose': this._chord(t, [392, 311.1, 261.6, 196], 0.25, 0.18, 'sawtooth'); break;
      }
    },
    _chord(t, notes, gap, vol, type) {
      notes.forEach((f, i) => this._osc(type || 'triangle', f, f, t + i * gap, 0.35, vol));
    },

    /** Engine-Ereignisse → Sounds */
    handleEvents(evs, myTeam, world) {
      if (!this.ctx) return;
      let combat = 0;
      for (const e of evs) {
        switch (e[0]) {
          case 'f': {
            const w = SO.WEAPON_LIST[e[6]];
            combat++;
            this.play(w === 'emp' ? 'empThrow' : w, e[2], e[3], 0.8);
            break;
          }
          case 'h': this.play(SO.WEAPON_LIST[e[3]] === 'cannon' ? 'boomS' : 'boomS', e[1], e[2], 0.6); break;
          case 'x': this.play(e[3] === 0 ? 'death' : e[3] >= 2 ? 'boomL' : 'boomS', e[1], e[2]); combat += 3; break;
          case 'c': this.play(e[2] === myTeam ? 'capture' : 'lost'); break;
          case 'k': this.play('hijack'); break;
          case 'd': this.play('driver'); break;
          case 'j': { const u = world && world.unitById && world.unitById.get(e[1]); this.play('jump', u ? u.x : undefined, u ? u.y : undefined); break; }
          case 'e': this.play('emp', e[1], e[2]); break;
          case 'b': if (e[2] === 1) this.play('repair'); break;
          case 'q': if (e[1] === myTeam) this.play('alert'); break;
          case 'p': this.play('heal', e[1], e[2], 0.6); break;
          case 's': if (e[2] === myTeam) this.play('spawn'); break;
        }
      }
      this.intensity = Math.min(1, this.intensity * 0.995 + combat * 0.004);
    },

    /* ------------------------------- Musik ------------------------------- */
    startMusic(mode) {
      this.mode = mode || 'game';
      this.musicOn = true;
      if (this.ctx && !this.timer) this._startSeq();
    },
    stopMusic() { this.musicOn = false; if (this.timer) { clearInterval(this.timer); this.timer = null; } },
    _startSeq() {
      this.step = 0; this.nextT = this.ctx.currentTime + 0.1;
      this.timer = setInterval(() => this._sched(), 25);
    },
    _sched() {
      if (!this.ctx || !this.musicOn) return;
      const bpm = this.mode === 'menu' ? 96 : 116;
      const stepDur = 60 / bpm / 4;
      while (this.nextT < this.ctx.currentTime + 0.14) {
        this._playStep(this.step, this.nextT, stepDur);
        this.step++; this.nextT += stepDur;
      }
    },
    _playStep(s, t, sd) {
      if (!this.enabled.music || this.muted) return;
      const M = this.music;
      const bar = Math.floor(s / 16) % 4, st = s % 16;
      // Am – F – C – G
      const roots = [110, 87.31, 130.81, 98.0];
      const chords = [[220, 261.6, 329.6], [174.6, 220, 261.6], [261.6, 329.6, 392], [196, 246.9, 293.7]];
      const root = roots[bar];
      const inten = this.mode === 'menu' ? 0.25 : this.intensity;
      // Bass: treibende Achtel
      if (st % 2 === 0) {
        const oct = (st === 6 || st === 14) ? 2 : 1;
        this._bass(root * oct, t, sd * 1.6, 0.22);
      }
      // Kick
      if (this.mode !== 'menu' ? (st % 4 === 0) : (st === 0 || st === 8)) {
        this._osc('sine', 150, 42, t, 0.22, 0.55, M);
      }
      // Snare
      if (this.mode !== 'menu' && (st === 4 || st === 12)) this._noise(t, 0.14, 0.22, 'bandpass', 1800, 900, 0.8, M);
      // Hi-Hats (mehr bei Intensität)
      if (st % 2 === 1 || (inten > 0.5 && this.mode !== 'menu')) this._noise(t, 0.03, 0.05 + inten * 0.04, 'highpass', 7000, 7000, 0.7, M);
      // Arpeggio
      if (inten > 0.15 && st % 2 === 0) {
        const ch = chords[bar];
        const f = ch[(st / 2) % 3] * (st >= 8 ? 2 : 1);
        this._osc('triangle', f, f, t, sd * 1.2, 0.035 + inten * 0.03, M, 0.004);
      }
      // Pad am Taktanfang
      if (st === 0) {
        for (const f of chords[bar]) this._pad(f, t, sd * 16, 0.028);
      }
    },
    _bass(f, t, dur, vol) {
      const c = this.ctx, o = c.createOscillator(), fl = c.createBiquadFilter(), g = c.createGain();
      o.type = 'sawtooth'; o.frequency.value = f;
      fl.type = 'lowpass'; fl.frequency.setValueAtTime(900, t); fl.frequency.exponentialRampToValueAtTime(180, t + dur); fl.Q.value = 6;
      this._env(g, t, 0.006, vol, dur);
      o.connect(fl); fl.connect(g); g.connect(this.music);
      o.start(t); o.stop(t + dur + 0.05);
    },
    _pad(f, t, dur, vol) {
      const c = this.ctx, g = c.createGain(), fl = c.createBiquadFilter();
      fl.type = 'lowpass'; fl.frequency.value = 1400;
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.6); g.gain.linearRampToValueAtTime(0.0001, t + dur);
      for (const det of [-6, 6]) {
        const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det;
        o.connect(fl); o.start(t); o.stop(t + dur + 0.1);
      }
      fl.connect(g); g.connect(this.music);
    }
  };
  A.load();
})(typeof window !== 'undefined' ? window : globalThis);
