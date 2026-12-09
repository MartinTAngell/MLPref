/* syncplayer.js — play two or three silent clips of identical length frame-locked, looping together.
 *
 *   const g = new AFCSync.SyncGroup([leftVideo, rightVideo, refVideo], { fps: 25, frames: 111, onLoop, onEvent });
 *   await g.start();          // resolves when EVERY clip is confirmed playing (play() resolved and currentTime moved)
 *   g.stats();                // loops, drift, stalls, dropped frames ...
 *   g.pause('tab_hidden'); g.resume(); g.destroy();
 *
 * How the lock is kept (no library, no `loop` attribute):
 *   start     all clips are paused, sought to 0, and play() is called on all in one task. The first play() of a clip
 *             can lag by hundreds of ms while its decoder starts (iOS Safari), so the clips of a trial would start
 *             raggedly and then be reset. The first start, and every start after an interruption, therefore runs
 *             behind covers ('cover' events): if the clips do not start within `startTolMs` of each other they are
 *             started again, now warm, up to `maxStartPasses` times, and only then shown. (The page also runs each
 *             clip's decoder once ahead of time, so that normally the first pass is already together.)
 *   loop      when the clips end (all of them, or 120 ms after the first) they are paused, sought to 0 and started
 *             together again, so an offset can never accumulate over loops.
 *   drift     every display frame the followers' currentTime is compared with the leader's (the first clip). The
 *             smoothed offset is steered back with a small playbackRate change (proportional, at most +-25 %), which
 *             does not glitch like a seek does (these clips have ONE keyframe, so a mid-clip seek decodes from frame 0).
 *             An offset above `hardMs` (default 200 ms, i.e. after a stall) restarts the loop for all clips, behind
 *             the covers.
 *   measure   stats() reports the largest and mean offset between the clips' media clocks. That equal clocks mean
 *             equal frames on screen was checked outside the page, with screenshots of three copies of a clip that
 *             has a burnt-in frame counter. (An in-page measure with requestVideoFrameCallback was tried and dropped:
 *             it reported different frames in 29 % of display frames while every screenshot showed identical ones.)
 * Nothing here knows what a clip shows.
 */
(function (root) {
  'use strict';

  const now = () => performance.now();

  function SyncGroup(videos, opts) {
    this.videos = videos.slice();
    this.o = Object.assign({ fps: 25, frames: 111, deadbandMs: 2, gain: 6, maxRateDelta: 0.25, hardMs: 200, settleMs: 400,
                             endGraceMs: 120, stallMs: 250, stallRestartMs: 2000, startTolMs: 60, maxStartPasses: 3,
                             onLoop: null, onEvent: null }, opts || {});
    this.duration = this.o.frames / this.o.fps;
    this.state = 'idle';                       // idle | starting | playing | restarting | paused | destroyed
    this.S = { loops_completed: 0, loops_started: 0, hard_resyncs: 0, rate_corrections: 0, waiting_events: 0, stalled_events: 0,
               error_events: 0, stall_events: 0, stall_ms: 0, max_drift_ms: 0, sum_abs_drift_ms: 0, n_drift: 0, max_start_offset_ms: 0,
               view_ms: 0, pauses: 0, paused_ms: 0, play_rejections: 0, start_passes: 0, first_pass_offset_ms: null,
               last_pass_offsets_ms: [], last_cover_ms: null,
               first_playback_at: null, last_start_latency_ms: null };
    this._ema = this.videos.map(() => null);
    this._raf = 0;
    this._gen = 0;                             // bumps on every (re)start, so stale async continuations can tell
    this._endSeenAt = null;
    this._loopStartAt = 0;
    this._lastLeaderTime = 0;
    this._lastAdvanceAt = 0;
    this._stallOpen = false;
    this._pausedAt = null;
    this._lastTickAt = 0;
    this._listeners = [];
    const self = this;
    this.videos.forEach((v, i) => {
      const on = (type, fn) => { v.addEventListener(type, fn); self._listeners.push([v, type, fn]); };
      on('waiting', () => { if (self.state === 'playing') { self.S.waiting_events += 1; self._emit('waiting', { clip: i }); } });
      on('stalled', () => { if (self.state === 'playing') { self.S.stalled_events += 1; self._emit('stalled', { clip: i }); } });
      on('error', () => { self.S.error_events += 1; self._emit('video_error', { clip: i, code: v.error ? v.error.code : null }); });
    });
    this._tick = this._tick.bind(this);
  }

  SyncGroup.prototype._emit = function (type, detail) {
    if (this.o.onEvent) { try { this.o.onEvent(type, detail || {}); } catch (e) { /* a listener must not break playback */ } }
  };

  SyncGroup.prototype._seekAllToZero = function () {
    return Promise.all(this.videos.map((v) => new Promise((resolve) => {
      if (v.currentTime === 0 && !v.ended && !v.seeking) { resolve(); return; }
      let done = false;
      const fin = () => { if (done) return; done = true; v.removeEventListener('seeked', fin); clearTimeout(to); resolve(); };
      const to = setTimeout(fin, 1500);
      v.addEventListener('seeked', fin);
      try { v.currentTime = 0; } catch (e) { fin(); }
    })));
  };

  SyncGroup.prototype._playAll = function () {
    const self = this;
    return Promise.all(this.videos.map((v) => {
      v.playbackRate = 1;
      let p;
      try { p = v.play(); } catch (e) { p = Promise.reject(e); }
      return (p || Promise.resolve()).catch((e) => { self.S.play_rejections += 1; throw e; });
    }));
  };

  SyncGroup.prototype._waitAdvancing = function (gen) {
    const self = this;
    return new Promise((resolve, reject) => {
      let waited = 0;                           // counted in display frames actually shown: a hidden tab does not run this down
      let last = now();
      (function poll() {
        if (self._gen !== gen || self.state === 'destroyed') { reject(new Error('superseded')); return; }
        if (self.videos.every((v) => !v.paused && v.currentTime > 0.0005)) { resolve(); return; }
        const t = now();
        waited += Math.min(t - last, 100);
        last = t;
        if (waited > 5000) { reject(new Error('clips did not start within 5 s')); return; }
        requestAnimationFrame(poll);
      })();
    });
  };

  /* Pause all clips, seek them to frame 0 and play them. Resolves, once every clip is confirmed playing (play() resolved
     and currentTime moved), with how far apart they started. */
  SyncGroup.prototype._startAll = function (gen) {
    const self = this;
    this.videos.forEach((v) => { try { v.pause(); } catch (e) { /* ignore */ } });
    const t0 = now();
    return this._seekAllToZero().then(() => {
      if (self._gen !== gen || self.state === 'destroyed' || self.state === 'paused') throw new Error('superseded');
      return self._playAll();
    }).then(() => self._waitAdvancing(gen)).then(() => {
      const t = now();
      const times = self.videos.map((v) => v.currentTime);
      const off = Math.max.apply(null, times.map((x) => Math.abs(x - times[0]))) * 1000;
      return { t: t, times: times, off: off, latency: t - t0 };
    });
  };

  /* The clips run together from now on: reset the loop's bookkeeping. */
  SyncGroup.prototype._begin = function (why, r) {
    const S = this.S;
    S.max_start_offset_ms = Math.max(S.max_start_offset_ms, r.off);
    S.last_start_latency_ms = r.latency;
    S.loops_started += 1;
    this._ema = this.videos.map(() => null);
    this._loopStartAt = r.t;
    this._lastLeaderTime = r.times[0];
    this._lastAdvanceAt = r.t;
    this._stallOpen = false;
    this.state = 'playing';
    if (S.first_playback_at === null) S.first_playback_at = r.t;
    if (!this._raf) this._raf = requestAnimationFrame(this._tick);
    this._emit('loop_start', { why: why, start_offset_ms: r.off, latency_ms: r.latency, loop: S.loops_started });
  };

  /* Next loop: one pass, in view (the clips are warm, and a small offset is steered out by the drift control). */
  SyncGroup.prototype._restart = function (why) {
    const self = this;
    const gen = ++this._gen;
    this.state = 'restarting';
    this._endSeenAt = null;
    return this._startAll(gen).then((r) => self._begin(why, r));
  };

  /* First start and every start after an interruption: behind the covers, repeated until the clips start together. */
  SyncGroup.prototype._alignedStart = function (why) {
    const self = this;
    const o = this.o;
    const gen = ++this._gen;
    this.state = this.S.first_playback_at === null ? 'starting' : 'restarting';
    this._endSeenAt = null;
    this._emit('cover', { on: true });
    const t0 = now();
    const offsets = [];
    const pass = () => self._startAll(gen).then((r) => {
      offsets.push(Math.round(r.off));
      self.S.start_passes += 1;
      if (self.S.first_pass_offset_ms === null) self.S.first_pass_offset_ms = r.off;
      if (r.off > o.startTolMs && offsets.length < o.maxStartPasses) return pass();
      self.S.last_pass_offsets_ms = offsets;       // what is left after the last pass is steered out by the drift control
      self.S.last_cover_ms = r.t - t0;
      self._begin(why, r);
      self._emit('cover', { on: false });
      return undefined;
    });
    return pass();
  };

  SyncGroup.prototype.start = function () { return this._alignedStart('start'); };

  SyncGroup.prototype._hardResync = function (why) {
    this.S.hard_resyncs += 1;
    this._emit('hard_resync', { why: why });
    this._alignedStart('resync:' + why).catch((e) => { if (e.message !== 'superseded') this._emit('restart_failed', { message: e.message }); });
  };

  SyncGroup.prototype._tick = function (t) {
    if (this.state === 'destroyed') { this._raf = 0; return; }
    this._raf = requestAnimationFrame(this._tick);
    if (this.state !== 'playing') { this._lastTickAt = 0; return; }
    const o = this.o;
    const S = this.S;
    const vids = this.videos;
    const tL = vids[0].currentTime;
    const dt = this._lastTickAt ? Math.min(t - this._lastTickAt, 1000) : 0;
    this._lastTickAt = t;

    // ---- end of the loop: restart everything together
    let nEnded = 0;
    for (let i = 0; i < vids.length; i++) if (vids[i].ended || vids[i].currentTime >= this.duration - 0.0005) nEnded += 1;
    if (nEnded > 0) {
      if (this._endSeenAt === null) this._endSeenAt = t;
      if (nEnded === vids.length || t - this._endSeenAt > o.endGraceMs) {
        S.loops_completed += 1;
        S.view_ms += Math.max(0, (this.duration - this._lastLeaderTime) * 1000);
        const n = S.loops_completed;
        this._restart('loop').catch((e) => { if (e.message !== 'superseded') this._emit('restart_failed', { message: e.message }); });
        if (o.onLoop) { try { o.onLoop(n); } catch (e) { /* ignore */ } }
      }
      return;
    }

    // ---- viewing time and stall watchdog (leader)
    if (tL > this._lastLeaderTime) {
      S.view_ms += Math.min((tL - this._lastLeaderTime) * 1000, 250);
      this._lastLeaderTime = tL;
      this._lastAdvanceAt = t;
      this._stallOpen = false;
    } else if (t - this._lastAdvanceAt > o.stallMs) {
      if (!this._stallOpen) { this._stallOpen = true; S.stall_events += 1; this._emit('stall', { at_s: tL }); }
      S.stall_ms += dt;
      if (t - this._lastAdvanceAt > o.stallRestartMs) { this._hardResync('stall'); return; }
    }

    // ---- drift of the followers against the leader
    const settled = t - this._loopStartAt > o.settleMs;
    for (let i = 1; i < vids.length; i++) {
      const d = vids[i].currentTime - tL;                                   // seconds; > 0: this clip is ahead
      this._ema[i] = this._ema[i] === null ? d : this._ema[i] + 0.3 * (d - this._ema[i]);
      const e = this._ema[i];
      if (settled) {
        const a = Math.abs(d) * 1000;
        if (a > S.max_drift_ms) S.max_drift_ms = a;
        S.sum_abs_drift_ms += a;
        S.n_drift += 1;
      }
      if (settled && Math.abs(e) * 1000 > o.hardMs) { this._hardResync('drift'); return; }   // never in the first moments of a loop
      let rate = 1;
      if (Math.abs(e) * 1000 > o.deadbandMs) rate = Math.min(1 + o.maxRateDelta, Math.max(1 - o.maxRateDelta, 1 - o.gain * e));
      rate = Math.round(rate * 100) / 100;
      if (Math.abs(rate - vids[i].playbackRate) >= 0.01) {
        vids[i].playbackRate = rate;
        if (rate !== 1 && settled) S.rate_corrections += 1;
      }
    }

  };

  /* Pause all clips (tab hidden, window too small ...). resume() restarts the loop from frame 0, behind the covers. */
  SyncGroup.prototype.pause = function (why) {
    if (this.state === 'destroyed' || this.state === 'paused') return;
    this._gen += 1;
    this.state = 'paused';
    this._pausedAt = now();
    this.S.pauses += 1;
    this.videos.forEach((v) => { try { v.pause(); } catch (e) { /* ignore */ } });
    this._emit('paused', { why: why });
  };

  SyncGroup.prototype.resume = function () {
    if (this.state !== 'paused') return Promise.resolve();
    if (this._pausedAt !== null) { this.S.paused_ms += now() - this._pausedAt; this._pausedAt = null; }
    this.state = 'restarting';
    return this._alignedStart('resume');
  };

  SyncGroup.prototype.loopsWatched = function () {
    const v = this.videos[0];
    const frac = this.state === 'playing' ? Math.min(1, Math.max(0, v.currentTime / this.duration)) : 0;
    return this.S.loops_completed + frac;
  };

  SyncGroup.prototype.stats = function () {
    const S = Object.assign({}, this.S);
    let dropped = 0;
    let total = 0;
    let haveQuality = false;
    this.videos.forEach((v) => {
      if (typeof v.getVideoPlaybackQuality === 'function') {
        const q = v.getVideoPlaybackQuality();
        dropped += q.droppedVideoFrames || 0;
        total += q.totalVideoFrames || 0;
        haveQuality = true;
      }
    });
    S.dropped_frames = haveQuality ? dropped : null;
    S.total_frames = haveQuality ? total : null;
    S.mean_abs_drift_ms = S.n_drift ? S.sum_abs_drift_ms / S.n_drift : null;
    S.loops_watched = this.loopsWatched();
    S.state = this.state;
    return S;
  };

  SyncGroup.prototype.destroy = function () {
    this.state = 'destroyed';
    this._gen += 1;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._listeners.forEach((l) => l[0].removeEventListener(l[1], l[2]));
    this._listeners = [];
    this.videos.forEach((v) => { try { v.pause(); } catch (e) { /* ignore */ } });
  };

  root.AFCSync = { SyncGroup: SyncGroup };
})(window);
