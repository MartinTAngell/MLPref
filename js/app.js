/* app.js — the study page: consent -> instructions -> looping two-clip trials (Part 1 without, Part 2 with a reference
 * on top) -> optional experience question -> the responses are sent ONCE, at the end, to DataPipe.
 *
 * Plain JavaScript, no library and no CDN. The only request that leaves this site is the final save. Until then the
 * answers live in this tab's sessionStorage (so a reload can continue), which the browser deletes when the tab closes:
 * a participant who leaves early leaves no data.
 *
 * URL parameters
 *   ?test=1              test mode: nothing is sent; the last screen shows the results instead.
 *   with ?test=1 only:   &seed=<text>            fix the randomisation (trial order and sides)
 *                        &order=blocked|mixed    two parts (default) or one shuffled list
 *                        &minview=<seconds>      unlock the buttons after this much playback instead of one full loop
 *                        &debug=1                show playback numbers (start passes, offsets, stalls) in a corner
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------- settings
  const DATAPIPE_ID = 'f8ABngBRajwj';
  const DATAPIPE_URL = 'https://pipe.jspsych.org/api/data/';
  const CONTACT = 'mo2273@nyu.edu';          // the study contact named in the consent form
  const PAGE_VERSION = '2026-12';
  const STORE_KEY = 'water_study_session';
  const STORE_VERSION = 2;
  const RECORD_DIAGNOSTICS = false;          // true adds browser and playback details to the saved data (see DIAG_* below).
                                             // Off because the consent form lists only responses, response times and window size.
  const MIN_CLIP_W = 320;                    // below this clip width (CSS px) the page asks for a larger window instead of showing tiny clips
  const MIN_CLIP_W_HIDPI = 200;              // the same on screens with 2 or more device pixels per CSS px (phones)
  const COMPACT_H = 500;                     // a viewport lower than this is a phone on its side: tighter layout, reference between the two clips
  const WARN_W = 900;                        // "your window is small" note on the instruction pages
  const WARN_H = 600;

  const SPEC = window.AFC_SPEC;
  const app = document.getElementById('app');
  const banner = document.getElementById('banner');
  const blocker = document.getElementById('blocker');
  const CONSENT_HTML = app.innerHTML;
  if (!SPEC || !window.AFCPlan || !window.AFCSync) {
    app.innerHTML = '<div class="card narrow"><p>The study could not be loaded. Please reload the page.</p></div>';
    return;
  }

  const URLP = new URLSearchParams(location.search);
  const TEST = URLP.get('test') === '1';
  const MINVIEW_S = TEST && URLP.get('minview') !== null && isFinite(parseFloat(URLP.get('minview'))) ? Math.max(0, parseFloat(URLP.get('minview'))) : null;
  const DEBUG = TEST && URLP.get('debug') === '1';
  const NATIVE_W = SPEC.clip.width;
  const TOUCH = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const QUESTION_ROW = SPEC.questions.with_reference_row || 'Which video, left or right, looks more like the <b>reference</b> in the middle?';
  if (TEST) {
    banner.hidden = false;
    document.body.classList.add('has-banner');
  }

  const $ = (sel, el) => (el || document).querySelector(sel);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const iso = (tPerf) => new Date(performance.timeOrigin + tPerf).toISOString();
  const r1 = (x) => (x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 10) / 10);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------------------------------------------------------------- the trial list
  const TRIALS = SPEC.trials.map((t) => ({ id: t.id, scene: t.scene, kind: t.kind, group: t.group, first: t.files[0], second: t.files[1],
                                           ref: t.ref || null, has_ref: !!t.ref, repeat_of: t.repeat_of || null }));
  const TRIAL = {};
  TRIALS.forEach((t) => { TRIAL[t.id] = t; });

  // ---------------------------------------------------------------- session state and its running copy in this tab
  let session = null;
  let tBase = performance.now();             // performance.now() at which session.active_ms_base was valid
  const elapsed = () => (session ? session.active_ms_base + (performance.now() - tBase) : 0);

  function loadStored() {
    try {
      const s = sessionStorage.getItem(STORE_KEY);
      return s ? JSON.parse(s) : null;
    } catch (e) { return null; }
  }
  function save() {
    if (!session) return;
    session.active_ms = Math.round(elapsed());
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify(session)); } catch (e) { /* no storage: a reload starts over */ }
  }
  function clearStored() { try { sessionStorage.removeItem(STORE_KEY); } catch (e) { /* ignore */ } }

  function randomId(n) {
    const chars = '0123456789abcdefghjklmnopqrstuvwxyz';
    const r = crypto.getRandomValues(new Uint32Array(n));
    let s = '';
    for (let i = 0; i < n; i++) s += chars[r[i] % chars.length];
    return s;
  }

  function newSession() {
    const urlSeed = TEST ? URLP.get('seed') : null;
    const seed = urlSeed ? urlSeed.slice(0, 64) : String(crypto.getRandomValues(new Uint32Array(1))[0]);
    const order = TEST && URLP.get('order') === 'mixed' ? 'mixed' : (TEST && URLP.get('order') === 'blocked' ? 'blocked' : SPEC.settings.order);
    const plan = AFCPlan.makePlan(TRIALS, seed, { order: order, minRepeatGap: SPEC.settings.min_repeat_gap,
                                                  avoidAdjacentSameScene: SPEC.settings.avoid_adjacent_same_scene });
    tBase = performance.now();
    return {
      store_version: STORE_VERSION, page_version: PAGE_VERSION, build_id: SPEC.build_id, test_mode: TEST,
      participant_id: randomId(10), seed: seed, order_mode: plan.order_mode, plan: plan.trials,
      session_start_utc: new Date().toISOString(), viewport_w: window.innerWidth, viewport_h: window.innerHeight, dpr: window.devicePixelRatio,
      user_agent: RECORD_DIAGNOSTICS ? navigator.userAgent : null, screen_w: RECORD_DIAGNOSTICS ? screen.width : null, screen_h: RECORD_DIAGNOSTICS ? screen.height : null,
      intro1_done: false, intro2_done: false, next_index: 0, expertise: null, done: false, saved: false, save_attempts: 0,
      resumed_count: 0, resume_pending: false, active_ms_base: 0, active_ms: 0, trials_end_ms: null, records: [],
    };
  }

  // ---------------------------------------------------------------- the data that is saved: one CSV row per trial
  const SESSION_COLS = ['participant_id', 'page_version', 'build_id', 'test_mode', 'seed', 'order_mode', 'viewport_w', 'viewport_h', 'dpr', 'expertise', 'resumed_count'];
  const TRIAL_COLS = ['trial_type', 'task', 'trial_index', 'trial_id', 'block', 'has_reference', 'kind', 'group', 'scene', 'repeat_of',
                      'left_file', 'right_file', 'ref_file', 'response', 'chose_side', 'chose_file',
                      'rt_ms', 'rt_since_display_ms', 'rt_since_enabled_ms', 'loops_watched', 'time_elapsed',
                      'trial_viewport_w', 'trial_viewport_h', 'layout', 'video_css_w', 'video_css_h', 'after_resume'];
  const DIAG_SESSION_COLS = ['session_start_utc', 'user_agent', 'screen_w', 'screen_h'];
  const DIAG_TRIAL_COLS = ['response_device', 'response_key', 'early_responses', 'loops_completed', 'view_ms', 't_trial_start_utc', 't_playback_utc',
                           't_response_utc', 'load_wait_ms', 'start_latency_ms', 'trial_dpr', 'fullscreen', 'tab_hidden_count', 'tab_hidden_ms',
                           'resize_count', 'window_too_small_ms', 'stall_events', 'stall_ms', 'waiting_events', 'dropped_frames', 'total_frames',
                           'hard_resyncs', 'rate_corrections', 'max_drift_ms', 'mean_abs_drift_ms', 'max_start_offset_ms', 'start_passes', 'first_pass_offset_ms',
                           'video_errors', 'load_retries'];

  function csvCell(v) {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCSV() {
    const sCols = SESSION_COLS.concat(RECORD_DIAGNOSTICS ? DIAG_SESSION_COLS : []);
    const tCols = TRIAL_COLS.concat(RECORD_DIAGNOSTICS ? DIAG_TRIAL_COLS : []);
    const lines = [sCols.concat(tCols).join(',')];
    session.records.forEach((rec) => {
      lines.push(sCols.map((c) => csvCell(session[c])).concat(tCols.map((c) => csvCell(rec[c]))).join(','));
    });
    return lines.join('\r\n') + '\r\n';
  }

  // ---------------------------------------------------------------- clips: fetched whole into memory, then played from a blob
  // A blob never stalls on the network and is always seekable. Under file:// fetch is not allowed, so the clip is then
  // played from its path directly.
  const blobCache = new Map();
  const prepared = new Map();
  let lastUse = {};
  let preloadRun = 0;

  function trialFiles(idx) {
    const p = session.plan[idx];
    const t = TRIAL[p.id];
    return { left: p.first_left ? t.first : t.second, right: p.first_left ? t.second : t.first, ref: t.ref };
  }
  function computeLastUse() {
    lastUse = {};
    session.plan.forEach((p, idx) => {
      const f = trialFiles(idx);
      [f.left, f.right, f.ref].forEach((x) => { if (x) lastUse[x] = idx; });
    });
  }
  const net = { clips: 0, bytes: 0, busy_ms: 0, inflight: 0, since: 0 };       // download totals, for the debug corner only
  function fetchBlob(file) {
    if (location.protocol === 'file:') return Promise.resolve(null);
    let attempt = 0;
    const once = () => fetch(SPEC.media_dir + file + '.mp4').then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    }).then((b) => (b.type === 'video/mp4' ? b : new Blob([b], { type: 'video/mp4' }))).catch((e) => {
      attempt += 1;
      if (attempt >= 3) throw e;
      return sleep(300 * attempt).then(once);
    });
    if (net.inflight === 0) net.since = performance.now();
    net.inflight += 1;
    const settle = () => { net.inflight -= 1; if (net.inflight === 0) net.busy_ms += performance.now() - net.since; };
    return once().then((b) => { net.clips += 1; net.bytes += b.size; settle(); return b; }, (e) => { settle(); throw e; });
  }
  function getBlob(file) {
    if (!blobCache.has(file)) {
      const p = fetchBlob(file);
      blobCache.set(file, p);
      p.catch(() => { blobCache.delete(file); });
    }
    return blobCache.get(file);
  }
  /* Download the remaining clips in the order they will be shown, two at a time, while the participant reads and answers. */
  function preloadRemaining() {
    const run = ++preloadRun;
    const queue = [];
    const seen = new Set();
    for (let j = session.next_index; j < session.plan.length; j++) {
      const f = trialFiles(j);
      [f.left, f.right, f.ref].forEach((x) => { if (x && !seen.has(x)) { seen.add(x); queue.push(x); } });
    }
    let k = 0;
    const worker = async () => {
      while (k < queue.length && run === preloadRun && session) {
        const file = queue[k++];
        if (lastUse[file] < session.next_index) continue;                  // its last trial is already over
        try { await getBlob(file); } catch (e) { /* the trial that needs it retries and reports */ }
        if (session && lastUse[file] < session.next_index) blobCache.delete(file);
      }
    };
    worker();
    worker();
  }
  function makeVideo(file) {
    return getBlob(file).then((blob) => new Promise((resolve, reject) => {
      const v = document.createElement('video');
      v.muted = true;
      v.defaultMuted = true;
      v.setAttribute('muted', '');
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.preload = 'auto';
      v.controls = false;
      v.loop = false;
      v.draggable = false;
      v.disablePictureInPicture = true;
      v.disableRemotePlayback = true;
      v.setAttribute('controlslist', 'nodownload nofullscreen noremoteplayback');
      v.setAttribute('tabindex', '-1');
      const url = blob ? URL.createObjectURL(blob) : SPEC.media_dir + file + '.mp4';
      v._objUrl = blob ? url : null;
      let done = false;
      const fin = (err) => {
        if (done) return;
        done = true;
        clearTimeout(to);
        v.removeEventListener('canplaythrough', ok);
        v.removeEventListener('error', bad);
        if (err) { freeVideo(v); reject(err); return; }
        resolve(v);
      };
      const ok = () => fin(null);
      const bad = () => fin(new Error('the browser could not decode a clip (code ' + (v.error ? v.error.code : '?') + ')'));
      const to = setTimeout(() => fin(v.readyState >= 3 ? null : new Error('a clip did not become playable within 20 s')), 20000);
      v.addEventListener('canplaythrough', ok);
      v.addEventListener('error', bad);
      v.src = url;
      v.load();
      if (v.readyState >= 4) fin(null);
    }));
  }
  /* Run a clip's decoder once, out of sight, and leave the clip paused on frame 0. The first play() of a <video> is slow
     on iOS, because the decoder starts only then. Paying that here, while the previous trial is still on screen, lets
     the clips of the next trial start at once and together. */
  function prime(v) {
    return new Promise((resolve) => {
      let done = false;
      let poll = 0;
      const rewind = () => {
        if (done) return;
        done = true;
        clearTimeout(guard);
        clearInterval(poll);
        try { v.pause(); } catch (e) { /* ignore */ }
        if (v.currentTime === 0) { resolve(); return; }
        const fin = () => { v.removeEventListener('seeked', fin); clearTimeout(to); resolve(); };
        const to = setTimeout(fin, 1500);
        v.addEventListener('seeked', fin);
        try { v.currentTime = 0; } catch (e) { fin(); }
      };
      const guard = setTimeout(rewind, 3000);                 // never hold a trial up for this
      let p;
      try { p = v.play(); } catch (e) { p = Promise.reject(e); }
      (p || Promise.resolve()).then(() => { poll = setInterval(() => { if (v.currentTime > 0.02) rewind(); }, 10); }, rewind);
    });
  }
  function freeVideo(v) {
    try { v.pause(); } catch (e) { /* ignore */ }
    if (v.parentNode) v.parentNode.removeChild(v);
    const url = v._objUrl;
    v.removeAttribute('src');
    try { v.load(); } catch (e) { /* ignore */ }
    if (url) URL.revokeObjectURL(url);
  }
  /* Build the <video> elements of trial `idx` ahead of time and warm them up, so they are ready when the trial starts. */
  function prepare(idx) {
    if (!session || idx >= session.plan.length) return null;
    if (!prepared.has(idx)) {
      const f = trialFiles(idx);
      const jobs = [makeVideo(f.left), makeVideo(f.right)];
      if (f.ref) jobs.push(makeVideo(f.ref));
      const p = Promise.allSettled(jobs).then((res) => {
        const failed = res.find((r) => r.status === 'rejected');
        if (failed) {
          res.forEach((r) => { if (r.status === 'fulfilled') freeVideo(r.value); });
          throw failed.reason;
        }
        const out = { left: res[0].value, right: res[1].value, ref: f.ref ? res[2].value : null, files: f };
        return Promise.all([out.left, out.right, out.ref].filter(Boolean).map(prime)).then(() => out);
      });
      prepared.set(idx, p);
      p.catch(() => { /* reported by whoever awaits it */ });
    }
    return prepared.get(idx);
  }
  function dropPrepared() {
    prepared.forEach((p) => p.then((x) => [x.left, x.right, x.ref].forEach((v) => { if (v) freeVideo(v); })).catch(() => {}));
    prepared.clear();
    preloadRun += 1;
    blobCache.clear();
  }

  // ---------------------------------------------------------------- layout: every clip of a trial at the same size, 1:1 when it fits
  let layout = null;
  let stageActive = false;
  let cur = null;                              // the trial on screen, from mount to response

  function fit() {
    const stage = $('.stage');
    if (!stage) { layout = null; return null; }
    const hasRef = stage.classList.contains('with-ref');
    const compact = window.innerHeight < COMPACT_H;
    const row = hasRef && compact;              // no room for the reference above the pair: put it between the two clips
    stage.classList.toggle('compact', compact);
    stage.classList.toggle('ref-row', row);
    const name = !hasRef ? 'pair' : (row ? 'ref_row' : 'ref_stack');
    const q = $('#question', stage);
    if (q.dataset.layout !== name) {
      q.dataset.layout = name;
      q.innerHTML = !hasRef ? SPEC.questions.no_reference : (row ? QUESTION_ROW : SPEC.questions.with_reference);
    }
    const rows = hasRef && !row ? 2 : 1;
    const cols = row ? 3 : 2;
    const gap = compact ? 12 : 24;
    const pad = compact ? 8 : 16;
    stage.style.setProperty('--gap', gap + 'px');
    stage.style.setProperty('--vw', '160px');
    stage.style.setProperty('--vh', '90px');
    const overhead = $('.topbar', stage).offsetHeight + $('.stage-inner', stage).offsetHeight - rows * 90;
    const availH = window.innerHeight - (banner.hidden ? 0 : banner.offsetHeight) - overhead - 2;
    const availW = window.innerWidth - 2 * pad - (cols - 1) * gap;
    let w = Math.min(NATIVE_W, Math.floor(availW / cols), Math.floor((availH / rows) * 16 / 9));
    w = Math.floor(w / 16) * 16;                // multiples of 16 x 9: whole pixels, exact aspect
    const tooSmall = w < (window.devicePixelRatio >= 2 ? MIN_CLIP_W_HIDPI : MIN_CLIP_W);
    w = Math.max(w, 160);
    stage.style.setProperty('--vw', w + 'px');
    stage.style.setProperty('--vh', (w * 9 / 16) + 'px');
    // centre the block, then nudge it so that the clip boxes sit on whole pixels (no resampling blur)
    const inner = $('.stage-inner', stage);
    inner.style.marginTop = '0px';
    inner.style.left = '0px';
    inner.style.top = '0px';
    inner.style.marginTop = Math.max(0, Math.floor(($('.stage-fill', stage).clientHeight - inner.offsetHeight) / 2)) + 'px';
    const r = $('#box-left', stage).getBoundingClientRect();
    inner.style.left = (Math.round(r.left) - r.left) + 'px';
    inner.style.top = (Math.round(r.top) - r.top) + 'px';
    layout = { w: w, h: w * 9 / 16, tooSmall: tooSmall, name: name };
    return layout;
  }

  /* Pause the clips while the tab is hidden or the window is too small; restart them together afterwards. */
  function syncPause() {
    const blocked = !!(stageActive && layout && layout.tooSmall);
    blocker.hidden = !blocked;
    if (blocked) {                               // a phone held upright only has to be turned
      const rotate = TOUCH && window.innerHeight > window.innerWidth;
      $('#blocker-rotate').hidden = !rotate;
      $('#blocker-small').hidden = rotate;
    }
    if (!cur) return;
    const t = performance.now();
    if (blocked && cur.blockedAt === null) cur.blockedAt = t;
    if (!blocked && cur.blockedAt !== null) { cur.blocked_ms += t - cur.blockedAt; cur.blockedAt = null; }
    const want = document.hidden || blocked;
    if (cur.group) {
      if (want) cur.group.pause(document.hidden ? 'tab_hidden' : 'window_too_small');
      else if (cur.group.state === 'paused' && cur.started) cur.group.resume().catch((e) => { if (e.message !== 'superseded') startFailed(cur, e); });
    }
    if (!want && cur.wake) { const w = cur.wake; cur.wake = null; w(); }
  }

  function onResize() {
    if (cur) cur.resize_count += 1;
    fit();
    syncPause();
  }
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', () => { setTimeout(onResize, 300); });   // iOS reports the new size late
  document.addEventListener('visibilitychange', () => {
    if (cur) {
      const t = performance.now();
      if (document.hidden) { cur.hidden_count += 1; cur.hiddenAt = t; }
      else if (cur.hiddenAt !== null) { cur.hidden_ms += t - cur.hiddenAt; cur.hiddenAt = null; }
    }
    syncPause();
  });
  document.addEventListener('keydown', (e) => {
    if (!cur || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    let side = null;
    if (e.code === 'ArrowLeft' || e.code === 'KeyF') side = 'left';
    else if (e.code === 'ArrowRight' || e.code === 'KeyJ') side = 'right';
    if (!side) return;
    e.preventDefault();
    if (cur.respond) cur.respond(side, 'keyboard', e.code);
  });
  if (!TEST) {
    document.addEventListener('contextmenu', (e) => { if (cur) e.preventDefault(); });
    document.addEventListener('dragstart', (e) => e.preventDefault());
  }
  window.addEventListener('pagehide', () => { if (session && !session.saved) save(); });

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  }

  // ---------------------------------------------------------------- text screens
  function show(html) {
    stageActive = false;
    blocker.hidden = true;
    document.body.classList.remove('in-trial');
    app.innerHTML = html;
    window.scrollTo(0, 0);
  }
  const card = (html) => '<div class="card narrow">' + html + '</div>';

  function showConsent() {
    show(CONSENT_HTML);
    // "Yes, I agree" unlocks (and turns green) once the form has been scrolled to its end.
    const box = $('#consent-box');
    const agree = $('#agree');
    const atEnd = () => {
      if (box.scrollTop + box.clientHeight < box.scrollHeight - 8) return;
      agree.disabled = false;
      $('#consent-hint').hidden = true;
      box.removeEventListener('scroll', atEnd);
      window.removeEventListener('resize', atEnd);
    };
    box.addEventListener('scroll', atEnd, { passive: true });
    window.addEventListener('resize', atEnd);
    atEnd();
    $('#decline').onclick = () => {
      show(card('<p>You chose not to take part. Nothing was recorded. You can close this tab.</p>'));
    };
    $('#agree').onclick = () => {
      session = newSession();
      computeLastUse();
      save();
      preloadRemaining();
      runAll();
    };
  }

  function showResume(stored) {
    const n = stored.records.length;
    show(card('<h1>Welcome back</h1><p>You have an unfinished session in this tab: ' + n + ' of ' + stored.plan.length + ' trials answered.</p>' +
              '<div class="btns"><button class="btn primary" id="res">Continue</button><button class="btn" id="fresh">Start over</button></div>'));
    $('#fresh').onclick = () => { session = null; clearStored(); showConsent(); };
    $('#res').onclick = () => {
      session = stored;
      session.active_ms_base = stored.active_ms || 0;
      tBase = performance.now();
      session.resumed_count += 1;
      session.resume_pending = true;
      computeLastUse();
      save();
      preloadRemaining();
      runAll();
    };
  }

  function introScreen(which) {
    const small = !TOUCH && (window.innerWidth < WARN_W || window.innerHeight < WARN_H);
    const smallNote = small ? '<p class="note">Your browser window is small. If you can, make it larger or use a laptop or desktop.</p>' : '';
    const turnNote = TOUCH && window.innerHeight > window.innerWidth ? '<p><b>Please turn your phone sideways now.</b> The videos are shown side by side.</p>' : '';
    const keys = TOUCH ? '' : '<p class="note">You can also answer with the <kbd>&larr;</kbd> and <kbd>&rarr;</kbd> keys.</p>';
    const tap = TOUCH ? 'tap' : 'click';
    const Tap = TOUCH ? 'Tap' : 'Click';
    const refRow = Math.min(window.innerWidth, window.innerHeight) < COMPACT_H;       // the layout a phone on its side gets
    const once = '<p>The buttons become active after the videos have played once. There are no right or wrong answers; go with your impression.</p>';
    let body;
    if (which === 1) {
      body = '<p class="lead">You will watch pairs of short, silent water animations, played side by side and looping.</p>' +
             '<p>For each pair, ' + tap + ' <b>Left</b> or <b>Right</b> for the video that looks more like <b>real water</b>.</p>' + once + keys + turnNote + smallNote;
    } else if (which === 2) {
      body = '<p class="lead">Part 2.</p>' +
             (refRow ? '<p>Now a <b>reference</b> video plays in the middle, with one video on each side of it.</p>' +
                       '<p>' + Tap + ' <b>Left</b> or <b>Right</b> for the video that looks more like the reference.</p>'
                     : '<p>Now a <b>reference</b> video plays at the top, with two videos below it.</p>' +
                       '<p>' + Tap + ' <b>Left</b> or <b>Right</b> for the lower video that looks more like the reference.</p>') + turnNote + smallNote;
    } else {
      body = '<p class="lead">You will watch pairs of short, silent water animations, played side by side and looping.</p>' +
             '<p>In some trials there are only the two videos: ' + tap + ' <b>Left</b> or <b>Right</b> for the one that looks more like <b>real water</b>.</p>' +
             '<p>In other trials a <b>reference</b> video plays as well: ' + tap + ' <b>Left</b> or <b>Right</b> for the video that looks more like the reference. ' +
             'The question above the videos always says which.</p>' + once + keys + turnNote + smallNote;
    }
    const fs = document.documentElement.requestFullscreen ? '<button class="btn" id="fs">Full screen on / off</button>' : '';
    show(card(body + '<div class="btns"><button class="btn primary" id="go">' + (which === 2 ? 'Continue' : 'Start') + '</button>' + fs + '</div>'));
    if ($('#fs')) $('#fs').onclick = toggleFullscreen;
    prepare(session.next_index);
    return new Promise((resolve) => { $('#go').onclick = resolve; });
  }

  function showExpertise() {
    show(card('<p class="lead">Last question (optional): how much experience do you have with 3D graphics, animation or visual effects?</p>' +
              '<div class="btns">' + ['None', 'Some', 'Professional', 'Prefer not to say'].map((c, i) => '<button class="btn" data-i="' + i + '">' + c + '</button>').join('') +
              '</div>'));
    app.querySelectorAll('button[data-i]').forEach((b) => {
      b.onclick = () => {
        session.expertise = ['none', 'some', 'professional', 'no_answer'][+b.dataset.i];
        save();
        submit();
      };
    });
  }

  // ---------------------------------------------------------------- the final save
  /* One POST of the whole CSV, as the jsPsych DataPipe client does it. DataPipe answers with JSON; a non-empty `error`
     means it refused. */
  async function postResults() {
    const body = JSON.stringify({ experimentID: DATAPIPE_ID, filename: session.participant_id + '.csv', data: toCSV() });
    let res;
    try {
      res = await fetch(DATAPIPE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: '*/*' }, body: body });
    } catch (e) {
      return { ok: false, status: 0, code: 'NETWORK' };
    }
    let json = null;
    try { json = await res.json(); } catch (e) { /* not JSON */ }
    if (res.ok && json && !json.error) return { ok: true };
    return { ok: false, status: res.status, code: (json && json.error) || 'HTTP_' + res.status };
  }

  let submitting = false;
  async function submit() {
    if (submitting) return;
    submitting = true;
    show(card('<p class="lead">Saving your responses&hellip;</p><p>Please do not close this page.</p><div class="spinner" role="status" aria-label="Saving"></div>'));
    let last = { ok: TEST };
    for (let attempt = 0; attempt < 3 && !last.ok; attempt++) {
      if (attempt) await sleep(1500 * attempt);
      session.save_attempts += 1;
      save();
      last = await postResults();
      // A file of this name can only be there because an earlier attempt of this session did arrive.
      if (!last.ok && last.code === 'FILE_EXISTS' && session.save_attempts > 1) last = { ok: true };
      if (!last.ok && last.status >= 400 && last.status < 500) break;       // refused: the same request again cannot succeed
    }
    submitting = false;
    if (!last.ok) {
      show(card('<h1>Your responses could not be saved</h1><p>Please check your internet connection and try again. Your answers are still here as long as this tab stays open.</p>' +
                '<p>If it keeps failing, please contact <a href="mailto:' + CONTACT + '" style="color:inherit">' + CONTACT + '</a>.</p>' +
                '<div class="btns"><button class="btn primary" id="retry">Try again</button></div><p class="note">Error code: ' + esc(last.code) + '</p>'));
      $('#retry').onclick = submit;
      return;
    }
    session.done = true;
    session.saved = true;
    if (TEST) save();
    else { try { sessionStorage.setItem(STORE_KEY, JSON.stringify({ store_version: STORE_VERSION, saved: true })); } catch (e) { /* ignore */ } }
    showDone();
  }

  function showDone() {
    if (!TEST || !session) {
      show(card('<h1>Thank you!</h1><p class="lead">Your responses have been saved.</p><p>You can close this tab.</p>'));
      return;
    }
    const s = Math.round((session.trials_end_ms || 0) / 1000);
    show(card('<h1>Test mode: nothing was sent</h1><p class="note">' + session.records.length + ' trials &middot; seed ' + esc(session.seed) + ' &middot; order ' + session.order_mode +
              ' &middot; consent to last answer: ' + Math.floor(s / 60) + ' min ' + (s % 60) + ' s</p>' +
              '<p>This is the file a real session would send:</p><pre class="csv" id="csv-preview"></pre>' +
              '<div class="btns"><button class="btn" id="dl-csv">Download CSV</button><button class="btn" id="again">Start again</button></div>'));
    $('#csv-preview').textContent = toCSV();
    $('#dl-csv').onclick = () => {
      const url = URL.createObjectURL(new Blob([toCSV()], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'test_' + session.participant_id + '.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    };
    $('#again').onclick = () => { clearStored(); location.reload(); };
  }

  // ---------------------------------------------------------------- the trial screen
  function ensureStage(hasRef) {
    let stage = $('.stage');
    const cls = hasRef ? 'with-ref' : 'no-ref';
    if (stage && stage.classList.contains(cls)) return stage;
    document.body.classList.add('in-trial');
    app.innerHTML =
      '<div class="stage ' + cls + '"><div class="topbar"><span class="count" id="count"></span>' +
      '<div class="progress" id="progress" role="progressbar" aria-valuemin="0" aria-label="Progress"><i></i></div>' +
      (document.documentElement.requestFullscreen ? '<button class="ghost" id="fs" tabindex="-1">Full screen</button>' : '') + '</div>' +
      '<div class="stage-fill"><div class="stage-inner"><p class="question" id="question"></p><div class="clips">' +
      (hasRef ? '<figure class="ref"><figcaption class="cap">Reference</figcaption><div class="vbox" id="box-ref"></div></figure>' : '') +
      '<figure class="cand-left"><div class="vbox" id="box-left"></div><button class="choice" id="btn-left" disabled>Left <kbd>&larr;</kbd></button></figure>' +
      '<figure class="cand-right"><div class="vbox" id="box-right"></div><button class="choice" id="btn-right" disabled>Right <kbd>&rarr;</kbd></button></figure></div>' +
      '<p class="hint" id="hint"></p></div></div><div class="stage-msg" id="stage-msg"></div></div>';
    stage = $('.stage');
    if ($('#fs')) $('#fs').onclick = (e) => { toggleFullscreen(); e.currentTarget.blur(); };
    const answer = (side) => (e) => {
      e.currentTarget.blur();
      if (cur && cur.respond) cur.respond(side, e.pointerType || (e.detail === 0 ? 'keyboard_button' : 'mouse'), '');
    };
    $('#btn-left').addEventListener('click', answer('left'));
    $('#btn-right').addEventListener('click', answer('right'));
    window.scrollTo(0, 0);
    return stage;
  }
  function stageMsg(html) { const m = $('#stage-msg'); if (m) m.innerHTML = html || ''; }
  function clearBoxes() {
    ['#box-left', '#box-right', '#box-ref'].forEach((s) => { const b = $(s); if (b) b.innerHTML = ''; });
  }
  function waitClick(html) {
    return new Promise((resolve) => {
      stageMsg(html);
      $('#stage-msg button').onclick = () => { stageMsg(''); resolve(); };
    });
  }
  const PLAY_BUTTON = '<button class="btn primary">Click to play the videos</button>';
  function startFailed(c, e) {
    if (c.failing || c !== cur) return;
    c.failing = true;
    c.group.pause('start_failed');
    waitClick(PLAY_BUTTON).then(() => {
      c.failing = false;
      if (c !== cur) return;
      if (document.hidden || (layout && layout.tooSmall)) return;       // syncPause() resumes later
      c.group.resume().catch((e2) => { if (e2.message !== 'superseded') startFailed(c, e2); });
    });
  }
  async function startGroup(c) {
    for (;;) {
      while (document.hidden || (layout && layout.tooSmall)) await new Promise((r) => { c.wake = r; });
      try {
        await c.group.start();
        c.started = true;
        return;
      } catch (e) {
        if (e && e.message === 'superseded') continue;
        await waitClick(PLAY_BUTTON);                                     // e.g. the browser blocked autoplay
      }
    }
  }

  async function runTrial(idx) {
    const p = session.plan[idx];
    const t = TRIAL[p.id];
    const n = session.plan.length;
    const stage = ensureStage(t.has_ref);
    stageActive = true;
    clearBoxes();
    stage.classList.add('covered');             // the clips stay hidden until they are confirmed to run together
    $('#count').textContent = (idx + 1) + ' / ' + n;
    $('#progress').firstElementChild.style.width = (100 * idx / n) + '%';
    $('#progress').setAttribute('aria-valuemax', n);
    $('#progress').setAttribute('aria-valuenow', idx);
    $('#hint').textContent = 'The buttons become active after the videos have played once.';
    const btnL = $('#btn-left');
    const btnR = $('#btn-right');
    btnL.disabled = true;
    btnR.disabled = true;
    btnL.classList.remove('chosen');
    btnR.classList.remove('chosen');
    fit();

    const tStart = performance.now();
    const c = { idx: idx, group: null, started: false, enabled: false, responded: false, respond: null, wake: null, failing: false, tEnabled: null,
                hidden_count: 0, hidden_ms: 0, hiddenAt: document.hidden ? tStart : null, resize_count: 0, blocked_ms: 0, blockedAt: null,
                early: 0, load_retries: 0, video_errors: 0, ready_ms: null, shown_ms: null };
    cur = c;
    syncPause();

    // ---- the clips (normally ready already: the next trial is prepared while the current one plays)
    let prep = null;
    const slow = setTimeout(() => { if (!prep) stageMsg('<span class="pill">Loading the videos&hellip;</span>'); }, 400);
    for (;;) {
      try { prep = await prepare(idx); break; } catch (e) {
        c.load_retries += 1;
        prepared.delete(idx);
        await waitClick('<span class="pill">A video could not be loaded. Please check your connection.</span><button class="btn primary">Try again</button>');
      }
    }
    clearTimeout(slow);
    stageMsg('');
    prepared.delete(idx);
    const loadWait = performance.now() - tStart;
    c.ready_ms = loadWait;
    $('#box-left').appendChild(prep.left);
    $('#box-right').appendChild(prep.right);
    if (prep.ref) $('#box-ref').appendChild(prep.ref);
    const vids = [prep.left, prep.right];
    if (prep.ref) vids.push(prep.ref);
    fit();
    syncPause();

    c.group = new AFCSync.SyncGroup(vids, {
      fps: SPEC.clip.fps, frames: SPEC.clip.frames,
      onLoop: (k) => { if (MINVIEW_S === null && k >= SPEC.settings.min_view_loops) enable(); },
      onEvent: (type, d) => {
        if (type === 'cover') stage.classList.toggle('covered', d.on);
        if (type === 'video_error') c.video_errors += 1;
        if (type === 'restart_failed') startFailed(c, new Error(d.message));
      },
    });
    function enable() {
      if (c.enabled || c.responded) return;
      c.enabled = true;
      c.tEnabled = performance.now();
      btnL.disabled = false;
      btnR.disabled = false;
      $('#hint').textContent = '';
    }
    const answered = new Promise((resolve) => {
      c.respond = (side, device, key) => {
        if (c.responded) return;
        if (document.hidden || !blocker.hidden) return;            // nothing counts while the trial is interrupted
        if (!c.enabled) { c.early += 1; return; }
        c.responded = true;
        resolve({ side: side, device: device, key: key, t: performance.now() });
      };
    });
    await startGroup(c);
    const tPlay = c.group.S.first_playback_at;
    c.shown_ms = tPlay - tStart;
    setTimeout(() => prepare(idx + 1), 500);    // the next trial's clips: built and warmed up while this one plays
    let poll = 0;
    if (MINVIEW_S !== null) poll = setInterval(() => { if (c.group.stats().view_ms >= MINVIEW_S * 1000) enable(); }, 50);

    const resp = await answered;
    clearInterval(poll);
    const st = c.group.stats();
    if (c.hiddenAt !== null) { c.hidden_ms += resp.t - c.hiddenAt; c.hiddenAt = null; }
    if (c.blockedAt !== null) { c.blocked_ms += resp.t - c.blockedAt; c.blockedAt = null; }
    const files = prep.files;
    const rec = {
      trial_type: 'video-2afc', task: '2afc', trial_index: idx, trial_id: t.id, block: p.block, has_reference: t.has_ref, kind: t.kind, group: t.group,
      scene: t.scene, repeat_of: t.repeat_of || '',
      left_file: files.left, right_file: files.right, ref_file: files.ref || '',
      response: resp.side === 'left' ? 0 : 1, chose_side: resp.side, chose_file: resp.side === 'left' ? files.left : files.right,
      rt_ms: Math.round(resp.t - tPlay),                           // from the first confirmed playback of all clips of the trial
      rt_since_display_ms: Math.round(resp.t - tStart), rt_since_enabled_ms: Math.round(resp.t - c.tEnabled),
      loops_watched: Math.round(st.loops_watched * 1000) / 1000, time_elapsed: Math.round(elapsed()),
      trial_viewport_w: window.innerWidth, trial_viewport_h: window.innerHeight, layout: layout ? layout.name : '',
      video_css_w: layout ? layout.w : null, video_css_h: layout ? layout.h : null,
      after_resume: !!session.resume_pending,
    };
    if (RECORD_DIAGNOSTICS) {
      Object.assign(rec, {
        response_device: resp.device, response_key: resp.key, early_responses: c.early, loops_completed: st.loops_completed, view_ms: Math.round(st.view_ms),
        t_trial_start_utc: iso(tStart), t_playback_utc: iso(tPlay), t_response_utc: iso(resp.t),
        load_wait_ms: Math.round(loadWait), start_latency_ms: Math.round(tPlay - tStart - loadWait), trial_dpr: window.devicePixelRatio,
        fullscreen: !!document.fullscreenElement, tab_hidden_count: c.hidden_count, tab_hidden_ms: Math.round(c.hidden_ms), resize_count: c.resize_count,
        window_too_small_ms: Math.round(c.blocked_ms), stall_events: st.stall_events, stall_ms: Math.round(st.stall_ms), waiting_events: st.waiting_events,
        dropped_frames: st.dropped_frames, total_frames: st.total_frames, hard_resyncs: st.hard_resyncs, rate_corrections: st.rate_corrections,
        max_drift_ms: r1(st.max_drift_ms), mean_abs_drift_ms: st.mean_abs_drift_ms === null ? null : Math.round(st.mean_abs_drift_ms * 100) / 100,
        max_start_offset_ms: r1(st.max_start_offset_ms), start_passes: st.start_passes, first_pass_offset_ms: r1(st.first_pass_offset_ms),
        video_errors: c.video_errors, load_retries: c.load_retries,
      });
    }
    session.resume_pending = false;
    session.records.push(rec);
    session.next_index = idx + 1;
    if (session.next_index >= n) session.trials_end_ms = Math.round(elapsed());
    save();

    // ---- leave the trial
    (resp.side === 'left' ? btnL : btnR).classList.add('chosen');
    btnL.disabled = true;
    btnR.disabled = true;
    c.group.destroy();
    cur = null;
    await sleep(120);
    vids.forEach(freeVideo);
    clearBoxes();
    prepare(idx + 1);                           // (already done unless the answer came within half a second)
    btnL.classList.remove('chosen');
    btnR.classList.remove('chosen');
    $('#progress').firstElementChild.style.width = (100 * (idx + 1) / n) + '%';
    [files.left, files.right, files.ref].forEach((f) => { if (f && lastUse[f] <= idx) blobCache.delete(f); });
    await sleep(Math.max(0, SPEC.settings.iti_ms - 120));
  }

  async function runAll() {
    const n = session.plan.length;
    if (!session.intro1_done) {
      await introScreen(session.order_mode === 'blocked' ? 1 : 'mixed');
      session.intro1_done = true;
      save();
    }
    while (session.next_index < n) {
      const p = session.plan[session.next_index];
      if (session.order_mode === 'blocked' && p.block === 2 && !session.intro2_done) {
        await introScreen(2);
        session.intro2_done = true;
        save();
      }
      await runTrial(session.next_index);
    }
    dropPrepared();
    if (session.expertise === null) showExpertise();
    else submit();
  }

  // ---------------------------------------------------------------- test mode only: a handle for automated checks
  if (TEST) {
    window.__afc = { session: () => session, current: () => cur, layout: () => layout, csv: () => toCSV(),
                     plan: (seed, opts) => AFCPlan.makePlan(TRIALS, seed, Object.assign({ order: SPEC.settings.order, minRepeatGap: SPEC.settings.min_repeat_gap,
                                                                                          avoidAdjacentSameScene: SPEC.settings.avoid_adjacent_same_scene }, opts || {})) };
  }

  if (DEBUG) {
    const panel = document.createElement('pre');
    panel.id = 'debug';
    document.body.appendChild(panel);
    const log = [];
    let seen = -1;
    setInterval(() => {
      if (cur && cur.group) {
        const st = cur.group.stats();
        if (cur.idx !== seen) { seen = cur.idx; log.unshift(''); }
        log[0] = 'trial ' + (cur.idx + 1) + ' ' + (layout ? layout.name + ' ' + layout.w + 'x' + layout.h : '') +
                 ' | clips ready after ' + Math.round(cur.ready_ms || 0) + ' ms, shown after ' + (cur.shown_ms === null ? '...' : Math.round(cur.shown_ms) + ' ms') +
                 ' | start passes ' + st.start_passes + ' apart ' + JSON.stringify(st.last_pass_offsets_ms) + ' ms, covered ' + Math.round(st.last_cover_ms || 0) + ' ms' +
                 ' | resyncs ' + st.hard_resyncs + ' drift max ' + r1(st.max_drift_ms) + ' ms rate fixes ' + st.rate_corrections +
                 ' | stalls ' + st.stall_events + ' dropped ' + st.dropped_frames + '/' + st.total_frames + ' loops ' + st.loops_watched.toFixed(1);
      }
      const busy = net.busy_ms + (net.inflight ? performance.now() - net.since : 0);
      panel.textContent = 'DEBUG ' + window.innerWidth + 'x' + window.innerHeight + ' dpr ' + window.devicePixelRatio + (TOUCH ? ' touch' : '') +
                          ' | downloaded ' + net.clips + '/' + Object.keys(lastUse).length + ' clips, ' + (net.bytes / 1e6).toFixed(1) + ' MB' +
                          (busy > 500 ? ' at about ' + (net.bytes * 8 / busy / 1000).toFixed(1) + ' Mbit/s' : '') + '\n' + log.slice(0, 4).join('\n');
    }, 250);
  }

  // ---------------------------------------------------------------- start
  const stored = loadStored();
  const usable = stored && stored.store_version === STORE_VERSION;
  if (usable && stored.saved && !stored.plan && !TEST) showDone();                      // already submitted from this tab
  else if (usable && Array.isArray(stored.records) && Array.isArray(stored.plan) && stored.build_id === SPEC.build_id &&
           stored.page_version === PAGE_VERSION && stored.test_mode === TEST) {
    if (stored.done) { session = stored; showDone(); }                                  // a finished test session
    else if (stored.next_index > 0 || stored.intro1_done) showResume(stored);
    else { clearStored(); showConsent(); }
  } else {
    if (stored) clearStored();
    showConsent();
  }
})();
