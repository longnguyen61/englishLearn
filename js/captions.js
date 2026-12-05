/* WordBridge – Calls caption: live captions for calls and videos, with a pop-out window,
   a subtitle bar, a full conversation log and saved session history. */
(() => {
  'use strict';

  const App = window.WBApp;
  const { Store, translate } = window.WB;
  const { $, esc, uid, toast, normalize, cleanPick, trimPunct, debounce, STATUS, ICON } = App;

  /* ---------------- Support checks ---------------- */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const chromiumVersion = (() => {
    const brand = navigator.userAgentData?.brands?.find((b) => /Chromium|Google Chrome|Microsoft Edge/.test(b.brand));
    if (brand) return Number(brand.version) || 0;
    const m = navigator.userAgent.match(/Chrom(?:e|ium)\/(\d+)/);
    return m ? Number(m[1]) : 0;
  })();
  // Passing an audio track to SpeechRecognition.start() shipped in Chrome 135.
  const trackInputOK = Boolean(SR) && chromiumVersion >= 135;
  const pipSupported = 'documentPictureInPicture' in window;

  const MAX_SESSIONS = 100;
  const MAX_PICK_WORDS = 8;
  const LANGS = [
    ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['en-AU', 'English (Australia)'],
    ['en-CA', 'English (Canada)'], ['en-IN', 'English (India)'], ['en-SG', 'English (Singapore)'],
    ['en-PH', 'English (Philippines)'], ['en-NZ', 'English (New Zealand)'], ['en-ZA', 'English (South Africa)']
  ];
  const langName = (code) => LANGS.find(([c]) => c === code)?.[1] || code;

  const savedCfg = Store.load('captionSettings', {}) || {};
  const cfg = {
    source: 'display', device: '', lang: 'en-US', vi: true,
    ...savedCfg,
    font: { window: 20, subtitle: 28, ...(savedCfg.font || {}) }
  };
  const saveCfg = () => Store.save('captionSettings', cfg);

  /* ---------------- Sessions (saved history) ---------------- */
  let sessions = Store.load('captionSessions', []);
  if (!Array.isArray(sessions)) sessions = [];
  for (const s of sessions) {
    // A session left running when the page was closed: end it at its last line.
    if (!s.ended) s.ended = s.entries?.at(-1)?.t || s.started;
    s.entries ||= [];
  }

  function saveNow() {
    if (sessions.length > MAX_SESSIONS) sessions = sessions.slice(0, MAX_SESSIONS);
    if (!Store.save('captionSessions', sessions)) {
      toast('Could not save the caption log (browser storage is full). Delete old sessions or download this one.', 'bad');
    }
  }
  const saveSoon = debounce(saveNow, 800);

  /* ---------------- Formatting ---------------- */
  const pad = (n) => String(n).padStart(2, '0');
  const fmtTime = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  const fmtDate = (t) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fmtDur = (ms) => {
    const sec = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return h ? `${h}:${pad(m)}:${pad(sec % 60)}` : `${pad(m)}:${pad(sec % 60)}`;
  };
  const lineCount = (s) => s.entries.filter((e) => !e.note).length;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  /* ---------------- Live state ---------------- */
  const live = {
    session: null, stream: null, track: null, recTrack: null, rec: null,
    audioCtx: null, analyser: null, meterRaf: 0, usedWebAudioFallback: false,
    active: false, paused: false, interim: '',
    restartTimer: 0, clockTimer: 0, lastStart: 0, fastRestarts: 0, networkErrors: 0
  };
  let viewing = null;               // session shown in the log panel (live or past)
  const pending = new WeakSet();    // entries being translated
  const entryEls = new WeakMap();   // entry → element in the log

  /* =========================================================
     CAPTURE + RECOGNITION
     ========================================================= */
  async function getDisplayStream() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('This browser cannot share tab or screen audio. Please use Chrome or Edge.');
    }
    // Keep audio/video constraints simple (`true`): passing processing flags like
    // echoCancellation or suppressLocalAudioPlayback on Windows WASAPI loopback often
    // causes Chrome to fail with NotReadableError ("Could not start audio source").
    return navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: true,
      systemAudio: 'include',
      windowAudio: 'window',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
      monitorTypeSurfaces: 'include'
    });
  }

  async function getDeviceStream() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('This browser cannot access audio input devices.');
    }
    const exact = cfg.device ? { deviceId: { exact: cfg.device } } : true;
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: exact });
    } catch (err) {
      // Retry with relaxed constraints if the exact device or driver flags were rejected.
      if (cfg.device && (err.name === 'NotReadableError' || err.name === 'OverconstrainedError')) {
        return navigator.mediaDevices.getUserMedia({ audio: { deviceId: { ideal: cfg.device } } });
      }
      throw err;
    }
  }

  function setupAudioPipeline(track) {
    cleanupAudioPipeline();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      const ctx = new AC();
      const src = ctx.createMediaStreamSource(new MediaStream([track]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const dest = ctx.createMediaStreamDestination();
      src.connect(analyser);
      analyser.connect(dest);
      // Do NOT connect to ctx.destination (avoids audio echo/feedback).
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      live.audioCtx = ctx;
      live.analyser = analyser;
      startMeter();
      return dest.stream.getAudioTracks()[0] || null;
    } catch (err) {
      console.warn('Web Audio pipeline unavailable:', err);
      return null;
    }
  }

  function cleanupAudioPipeline() {
    if (live.meterRaf) { cancelAnimationFrame(live.meterRaf); live.meterRaf = 0; }
    live.analyser = null;
    if (live.audioCtx) {
      try { live.audioCtx.close(); } catch { /* ignore */ }
      live.audioCtx = null;
    }
    const meter = $('#cap-meter');
    if (meter) meter.style.setProperty('--lvl', '0');
  }

  function startMeter() {
    if (!live.analyser) return;
    const data = new Uint8Array(live.analyser.frequencyBinCount);
    const tick = () => {
      if (!live.active || !live.analyser) return;
      live.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const level = Math.min(1, Math.sqrt(sum / data.length) * 4.5);
      const meter = $('#cap-meter');
      if (meter) meter.style.setProperty('--lvl', live.paused ? '0' : level.toFixed(2));
      live.meterRaf = requestAnimationFrame(tick);
    };
    live.meterRaf = requestAnimationFrame(tick);
  }

  function sourceLabel(stream) {
    if (cfg.source === 'device') {
      return stream.getAudioTracks()[0]?.label || 'Audio input device';
    }
    const surface = stream.getVideoTracks()[0]?.getSettings?.().displaySurface;
    return { browser: 'Browser tab', monitor: 'Entire screen', window: 'App window' }[surface] || 'Shared audio';
  }

  function showSetupError(html, scroll = true) {
    const box = $('#cap-support');
    box.innerHTML = html;
    box.hidden = false;
    if (scroll) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function startCaptions(name) {
    // Older browsers would silently caption the microphone instead of the call, so block them.
    if (!trackInputOK) { showSetupError(supportMessage()); return; }
    const startBtn = $('#cap-start');
    startBtn.disabled = true;
    let stream;
    try {
      stream = cfg.source === 'device' ? await getDeviceStream() : await getDisplayStream();
    } catch (err) {
      startBtn.disabled = false;
      if (err.name === 'NotAllowedError' || err.name === 'AbortError') {
        toast('Sharing was cancelled');
      } else if (err.name === 'OverconstrainedError' || err.name === 'NotFoundError') {
        showSetupError('The selected audio device was not found. Press <b>Refresh</b> and choose another one.');
      } else if (err.name === 'NotReadableError' || /could not start audio source/i.test(err.message || '')) {
        showSetupError(`<b>Could not start audio source.</b> On Windows, desktop call apps like Telegram, Zoom, or Bluetooth headsets can block Chrome from capturing system audio.
          <ul class="cap-err-list">
            <li><b>Try sharing Entire screen:</b> pick <b>Entire screen</b> (not a single app window) and turn on <b>“Also share system audio”</b>.</li>
            <li><b>Or use the web app in Chrome:</b> open the call in a browser tab (e.g. <code>web.telegram.org</code>) and share that <b>Chrome tab</b> with tab audio.</li>
            <li><b>Fix Windows audio lock:</b> press <kbd>Win</kbd>+<kbd>R</kbd> → type <code>mmsys.cpl</code> → open your speaker/headset <b>Properties → Advanced</b> → uncheck <b>“Allow applications to take exclusive control”</b> and turn off audio enhancements. (If using a Bluetooth headset, switch Telegram's call speaker to standard Stereo or wired headphones.)</li>
            <li><b>Or use an Audio input device</b> (Stereo Mix / virtual audio cable) below.</li>
          </ul>`);
      } else {
        showSetupError(esc(err.message || 'Could not start audio capture.'));
      }
      return;
    }
    startBtn.disabled = false;

    const track = stream.getAudioTracks()[0];
    if (!track) {
      stream.getTracks().forEach((t) => t.stop());
      showSetupError(`<b>No sound was shared.</b> Press Start again and turn on
        <b>“Also share tab audio”</b> (for a browser tab) or <b>“Also share system audio”</b> (for Entire screen).`);
      return;
    }
    $('#cap-support').hidden = true;

    const now = Date.now();
    const session = {
      id: uid(),
      title: name || `Call · ${fmtDate(now)}`,
      source: sourceLabel(stream),
      lang: cfg.lang,
      started: now,
      ended: 0,
      entries: []
    };
    sessions.unshift(session);
    saveNow();

    Object.assign(live, {
      session, stream, track, recTrack: track, usedWebAudioFallback: false,
      active: true, paused: false, interim: '', fastRestarts: 0, networkErrors: 0
    });
    const routedTrack = setupAudioPipeline(track);
    live.routedTrack = routedTrack;
    // The user pressed "Stop sharing" in the browser bar → end the session.
    stream.getTracks().forEach((t) => t.addEventListener('ended', () => {
      if (live.active && live.stream === stream) endSession('Audio sharing stopped, so the session ended.');
    }));

    viewing = session;
    $('#cap-form').reset();
    fillForm();
    startRecognition();
    live.clockTimer = setInterval(updateClock, 1000);
    render();
    $('#cap-viewer').scrollIntoView({ block: 'start' });
  }

  function startRecognition() {
    const activeTrack = live.recTrack || live.track;
    if (!live.active || live.paused || activeTrack?.readyState === 'ended') return;
    const rec = new SR();
    rec.lang = live.session.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (e) => {
      if (live.rec !== rec) return;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) addEntry(r[0].transcript);
        else interim += r[0].transcript;
      }
      live.interim = interim.trim();
      live.fastRestarts = 0;
      live.networkErrors = 0;
      updateInterim();
    };

    rec.onerror = (e) => {
      if (live.rec !== rec) return;
      switch (e.error) {
        case 'no-speech':
        case 'aborted':
          break; // silence or restart: handled by onend
        case 'network':
          live.networkErrors++;
          if (live.networkErrors === 1) toast('Caption service connection problem: retrying… · Đang thử lại…', 'bad');
          break;
        case 'not-allowed':
        case 'service-not-allowed':
          endSession('The browser blocked speech recognition. Allow it in site settings, or use Chrome.');
          break;
        case 'language-not-supported':
          endSession(`The caption service does not support ${langName(rec.lang)}. Choose another accent.`);
          break;
        case 'audio-capture':
          // If the raw WASAPI/Bluetooth track failed, retry once using the normalized Web Audio track.
          if (!live.usedWebAudioFallback && live.routedTrack && live.routedTrack.readyState === 'live') {
            live.usedWebAudioFallback = true;
            live.recTrack = live.routedTrack;
            console.warn('Retrying speech recognition with Web Audio normalized track.');
            break;
          }
          endSession('Could not read audio from the shared source. Check that audio is playing and not locked by Exclusive Mode.');
          break;
        default:
          console.warn('Speech recognition error:', e.error, e.message);
      }
    };

    rec.onend = () => {
      if (live.rec !== rec) return;
      live.rec = null;
      if (live.interim) { addEntry(live.interim); live.interim = ''; updateInterim(); }
      if (!live.active || live.paused) return;
      // Chrome stops recognition every so often (silence, time limits, network): restart it.
      const quick = Date.now() - live.lastStart < 2000;
      live.fastRestarts = quick ? live.fastRestarts + 1 : 0;
      const delay = live.networkErrors ? Math.min(10000, 1000 * 2 ** live.networkErrors) : live.fastRestarts > 3 ? 3000 : 150;
      clearTimeout(live.restartTimer);
      live.restartTimer = setTimeout(startRecognition, delay);
    };

    live.rec = rec;
    live.lastStart = Date.now();
    try {
      rec.start(activeTrack);
    } catch (err) {
      if (!live.usedWebAudioFallback && live.routedTrack && live.routedTrack.readyState === 'live') {
        live.usedWebAudioFallback = true;
        live.recTrack = live.routedTrack;
        try {
          rec.start(live.recTrack);
          return;
        } catch (err2) {
          console.error(err2);
        }
      } else {
        console.error(err);
      }
      live.rec = null;
      endSession('Could not start live captions in this browser. Please update Chrome or Edge.');
    }
  }

  function addEntry(raw, session = live.session) {
    let text = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!text || !session) return;
    text = text[0].toUpperCase() + text.slice(1);
    const entry = { t: Date.now(), text, vi: '' };
    session.entries.push(entry);
    saveSoon();
    if (viewing === session) appendEntryEl(entry, session.entries.length - 1);
    else renderPip();
    if (cfg.vi) translateEntry(entry);
    updateMeta();
  }

  function addNote(note) {
    const s = live.session;
    if (!s) return;
    const entry = { t: Date.now(), note };
    s.entries.push(entry);
    saveSoon();
    if (viewing === s) appendEntryEl(entry, s.entries.length - 1);
  }

  async function translateEntry(entry) {
    if (pending.has(entry) || entry.vi || entry.note) return;
    pending.add(entry);
    updateEntryVi(entry);
    try {
      entry.vi = (await translate(entry.text)).text;
      saveSoon();
    } catch { /* offline / rate limited: a Translate button is shown */ }
    pending.delete(entry);
    updateEntryVi(entry);
    renderPip();
  }

  async function translateMissing(session) {
    if (!session) return;
    const todo = session.entries.filter((e) => !e.note && !e.vi).slice(-30);
    for (const e of todo) {
      if (!cfg.vi) break;
      await translateEntry(e);
    }
  }

  function togglePause() {
    if (!live.active) return;
    live.paused = !live.paused;
    clearTimeout(live.restartTimer);
    if (live.paused) {
      const rec = live.rec;
      live.rec = null;
      if (live.interim) { addEntry(live.interim); live.interim = ''; updateInterim(); }
      try { rec?.abort(); } catch { /* ignore */ }
      addNote('Paused · Tạm dừng');
    } else {
      addNote('Resumed · Tiếp tục');
      startRecognition();
    }
    updateStatus();
    renderPip(true);
  }

  function endSession(reason = '') {
    if (!live.active) return;
    live.active = false;
    clearTimeout(live.restartTimer);
    clearInterval(live.clockTimer);
    const s = live.session;
    if (live.interim) addEntry(live.interim, s);
    const rec = live.rec;
    live.rec = null;
    try { rec?.abort(); } catch { /* ignore */ }
    cleanupAudioPipeline();
    live.routedTrack?.stop?.();
    live.stream?.getTracks().forEach((t) => t.stop());
    s.ended = Date.now();
    Object.assign(live, {
      session: null, stream: null, track: null, recTrack: null, routedTrack: null,
      usedWebAudioFallback: false, paused: false, interim: ''
    });
    saveNow();
    closePip();
    viewing = s;
    render();
    toast(reason || `Session ended · ${plural(lineCount(s), 'line', 'lines')} saved`, reason ? 'bad' : 'ok');
  }

  window.addEventListener('beforeunload', (e) => {
    if (!live.active) return;
    e.preventDefault();
    e.returnValue = '';
  });
  window.addEventListener('pagehide', () => {
    if (live.active && live.session) { live.session.ended = Date.now(); saveNow(); }
  });

  /* =========================================================
     PAGE UI
     ========================================================= */
  const log = $('#cap-log');
  const form = $('#cap-form');

  function supportMessage() {
    if (!SR) return '⚠️ Live captions need <b>Google Chrome</b> or <b>Microsoft Edge</b> on a computer. <span class="vi">Hãy dùng Chrome hoặc Edge.</span>';
    if (!trackInputOK) return '⚠️ Please update to <b>Chrome 135</b> or newer. Older versions can only caption your microphone, not the call audio.';
    return '';
  }

  function fillForm() {
    $('#cap-lang').innerHTML = LANGS.map(([c, n]) => `<option value="${c}"${c === cfg.lang ? ' selected' : ''}>${esc(n)}</option>`).join('');
    form.elements.vi.checked = cfg.vi;
    for (const r of form.querySelectorAll('[name="source"]')) r.checked = r.value === cfg.source;
    $('#cap-device-field').hidden = cfg.source !== 'device';
    if (cfg.source === 'device') loadDevices(false);
  }

  async function loadDevices(askPermission) {
    const select = $('#cap-device');
    if (!navigator.mediaDevices?.enumerateDevices) return;
    let devices = await navigator.mediaDevices.enumerateDevices();
    const hasLabels = () => devices.some((d) => d.kind === 'audioinput' && d.label);
    if (askPermission && !hasLabels()) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
        devices = await navigator.mediaDevices.enumerateDevices();
      } catch { /* permission denied: show generic names */ }
    }
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    const loopback = /stereo mix|cable|virtual|loopback|voicemeeter|blackhole/i;
    inputs.sort((a, b) => Number(loopback.test(b.label)) - Number(loopback.test(a.label)));
    select.innerHTML = inputs.length
      ? inputs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Audio input ${i + 1}`)}${loopback.test(d.label) ? ' (plays computer sound)' : ''}</option>`).join('')
      : '<option value="">No audio input found</option>';
    if (inputs.some((d) => d.deviceId === cfg.device)) select.value = cfg.device;
    else { cfg.device = select.value; saveCfg(); }
  }

  form.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'source') {
      cfg.source = t.value;
      $('#cap-device-field').hidden = cfg.source !== 'device';
      if (cfg.source === 'device') loadDevices(true);
    }
    if (t.name === 'device') cfg.device = t.value;
    if (t.name === 'lang') cfg.lang = t.value;
    if (t.name === 'vi') setVi(t.checked);
    saveCfg();
  });
  $('#cap-device-refresh').addEventListener('click', () => loadDevices(true));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (live.active) return;
    startCaptions($('#cap-name').value.trim());
  });

  function setVi(on) {
    cfg.vi = on;
    saveCfg();
    form.elements.vi.checked = on;
    $('#cap-vi-toggle').checked = on;
    log.classList.toggle('hide-vi', !on);
    if (on) translateMissing(viewing);
    renderPip(true);
  }
  $('#cap-vi-toggle').addEventListener('change', (e) => setVi(e.target.checked));

  function render() {
    const isLive = Boolean(viewing) && viewing === live.session;
    $('#cap-setup').hidden = live.active || Boolean(viewing);
    $('#cap-viewer').hidden = !viewing;
    $('#cap-history-panel').hidden = live.active;
    if (!$('#cap-setup').hidden) {
      const msg = supportMessage();
      if (msg) showSetupError(msg, false);
      else $('#cap-support').hidden = true;
    }
    if (viewing) {
      $('#cap-session-title').textContent = viewing.title;
      $('#cap-live-tools').hidden = !isLive;
      $('#cap-end').hidden = !isLive;
      $('#cap-new').hidden = isLive;
      $('#cap-pip-window').disabled = $('#cap-pip-subtitle').disabled = !pipSupported;
      $('#cap-pip-window').title = $('#cap-pip-subtitle').title = pipSupported ? '' : 'Needs Chrome or Edge 116 or newer';
      $('#cap-vi-toggle').checked = cfg.vi;
      log.classList.toggle('hide-vi', !cfg.vi);
      renderLog();
      updateStatus();
      if (cfg.vi && !isLive) translateMissing(viewing);
    }
    updatePipButtons();
    renderHistory();
  }

  function updateMeta() {
    if (!viewing) return;
    const s = viewing;
    const end = s === live.session ? Date.now() : s.ended;
    $('#cap-session-meta').textContent = [
      s.source, langName(s.lang), `Started ${fmtDate(s.started)}`, fmtDur(end - s.started), plural(lineCount(s), 'line', 'lines')
    ].filter(Boolean).join(' · ');
  }

  function updateStatus() {
    const el = $('#cap-status');
    const isLive = viewing && viewing === live.session;
    const meter = $('#cap-meter');
    if (meter) meter.hidden = !isLive;
    if (isLive) {
      el.className = `cap-status ${live.paused ? 'paused' : 'live'}`;
      el.textContent = live.paused ? 'Paused' : 'Live';
      $('#cap-pause').textContent = live.paused ? 'Resume' : 'Pause';
    } else {
      el.className = 'cap-status';
      el.textContent = 'Ended';
    }
    updateMeta();
  }

  function updateClock() {
    updateMeta();
    if (pip) {
      const c = pip.win.document.getElementById('clock');
      if (c && live.session) c.textContent = fmtDur(Date.now() - live.session.started);
    }
  }

  /* ----- Conversation log ----- */
  const tokenRe = /([\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*)/u;
  let known = new Set();
  function refreshKnown() {
    known = new Set(App.words().map((w) => normalize(w.word)).filter((n) => n && !n.includes(' ')));
  }

  function tokensHTML(text) {
    return text.split(tokenRe).map((part, i) => {
      if (!part) return '';
      if (i % 2 === 0) return esc(part);
      return `<span class="w${known.has(normalize(part)) ? ' known' : ''}">${esc(part)}</span>`;
    }).join('');
  }

  function viHTML(e) {
    if (e.vi) return `<p class="cap-vi" lang="vi">${esc(e.vi)}</p>`;
    if (pending.has(e)) return '<p class="cap-vi pending" lang="vi">Đang dịch…</p>';
    return '<p class="cap-vi"><button type="button" class="btn ghost tiny" data-cap-act="translate">↻ Translate · Dịch</button></p>';
  }

  function makeEntryEl(e, i) {
    const el = document.createElement('div');
    if (e.note) {
      el.className = 'cap-note';
      el.textContent = `${fmtTime(e.t)} · ${e.note}`;
      return el;
    }
    el.className = 'cap-entry';
    el.dataset.i = i;
    el.innerHTML = `<time datetime="${new Date(e.t).toISOString()}">${fmtTime(e.t)}</time>
      <div class="cap-text"><p class="cap-en">${tokensHTML(e.text)}</p><div class="cap-vi-wrap">${viHTML(e)}</div></div>`;
    entryEls.set(e, el);
    return el;
  }

  function updateEntryVi(e) {
    const el = entryEls.get(e);
    if (el?.isConnected) el.querySelector('.cap-vi-wrap').innerHTML = viHTML(e);
  }

  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;

  function renderLog() {
    const s = viewing;
    const frag = document.createDocumentFragment();
    s.entries.forEach((e, i) => frag.append(makeEntryEl(e, i)));
    const empty = document.createElement('p');
    empty.className = 'cap-empty';
    empty.id = 'cap-empty';
    empty.innerHTML = s === live.session
      ? 'Listening… captions will appear here when someone speaks.'
      : 'No speech was captured in this session.';
    const interim = document.createElement('p');
    interim.className = 'cap-interim';
    interim.id = 'cap-interim';
    frag.append(empty, interim);
    log.replaceChildren(frag);
    updateInterim();
    log.scrollTop = log.scrollHeight;
    $('#cap-jump').hidden = true;
  }

  function appendEntryEl(e, i) {
    const stick = nearBottom();
    log.insertBefore(makeEntryEl(e, i), $('#cap-empty'));
    updateInterim(stick);
  }

  function updateInterim(stick = nearBottom()) {
    const el = $('#cap-interim');
    if (el && viewing === live.session) el.textContent = live.interim;
    const empty = $('#cap-empty');
    if (empty) empty.hidden = Boolean(viewing?.entries.length || (viewing === live.session && live.interim));
    if (stick) log.scrollTop = log.scrollHeight;
    else if (viewing === live.session) $('#cap-jump').hidden = false;
    renderPip();
  }

  log.addEventListener('scroll', () => { if (nearBottom()) $('#cap-jump').hidden = true; });
  $('#cap-jump').addEventListener('click', () => {
    log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
    $('#cap-jump').hidden = true;
  });

  log.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cap-act="translate"]');
    if (!btn) return;
    const entry = viewing?.entries[Number(btn.closest('.cap-entry')?.dataset.i)];
    if (entry) translateEntry(entry);
  });

  /* ----- Toolbar ----- */
  $('#cap-pause').addEventListener('click', togglePause);
  $('#cap-end').addEventListener('click', () => endSession());
  $('#cap-new').addEventListener('click', () => {
    viewing = null;
    hideCapPick();
    render();
    window.scrollTo({ top: 0 });
  });
  $('#cap-copy').addEventListener('click', () => viewing && copySession(viewing));
  $('#cap-download').addEventListener('click', () => viewing && downloadSession(viewing));
  $('#cap-pip-window').addEventListener('click', () => (pip?.mode === 'window' ? closePip() : openPip('window')));
  $('#cap-pip-subtitle').addEventListener('click', () => (pip?.mode === 'subtitle' ? closePip() : openPip('subtitle')));

  /* ----- Export ----- */
  function sessionText(s) {
    const lines = [
      'WordBridge - Calls caption',
      `Session:  ${s.title}`,
      `Source:   ${s.source} (${langName(s.lang)})`,
      `Started:  ${fmtDate(s.started)}`,
      `Ended:    ${s.ended ? fmtDate(s.ended) : 'still live'}`,
      `Duration: ${fmtDur((s.ended || Date.now()) - s.started)}`,
      ''
    ];
    for (const e of s.entries) {
      if (e.note) { lines.push(`[${fmtTime(e.t)}] --- ${e.note} ---`); continue; }
      lines.push(`[${fmtTime(e.t)}] ${e.text}`);
      if (e.vi) lines.push(`           ${e.vi}`);
    }
    return lines.join('\r\n');
  }

  async function copySession(s) {
    try {
      await navigator.clipboard.writeText(sessionText(s));
      toast('Conversation copied · Đã sao chép', 'ok');
    } catch {
      toast('Could not copy. Use Download instead.', 'bad');
    }
  }

  function downloadSession(s) {
    const d = new Date(s.started);
    const slug = s.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'call';
    const name = `caption-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}-${slug}.txt`;
    const url = URL.createObjectURL(new Blob(['\ufeff' + sessionText(s)], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ----- History ----- */
  function renderHistory() {
    const list = $('#cap-history');
    const past = sessions.filter((s) => s !== live.session);
    list.innerHTML = past.length ? past.map((s) => {
      const first = s.entries.find((e) => !e.note)?.text || 'No speech captured';
      return `
        <li class="word-item cap-hist${s === viewing ? ' current' : ''}" data-id="${s.id}">
          <div class="wi-main">
            <b>${esc(s.title)}</b>
            <span class="wi-vi">${esc(fmtDate(s.started))} · ${fmtDur(s.ended - s.started)} · ${plural(lineCount(s), 'line', 'lines')}</span>
            <span class="cap-preview" lang="en">${esc(first)}</span>
          </div>
          <div class="wi-actions">
            <button type="button" class="btn small ghost" data-act="view">Open</button>
            <button type="button" class="icon-btn" data-act="copy" aria-label="Copy ${esc(s.title)}">${ICON.copy}</button>
            <button type="button" class="icon-btn" data-act="download" aria-label="Download ${esc(s.title)}">${ICON.download}</button>
            <button type="button" class="icon-btn" data-act="rename" aria-label="Rename ${esc(s.title)}">${ICON.edit}</button>
            <button type="button" class="icon-btn" data-act="delete" aria-label="Delete ${esc(s.title)}">${ICON.trash}</button>
          </div>
        </li>`;
    }).join('') : '<li class="empty">No sessions yet.</li>';
  }

  $('#cap-history').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const s = sessions.find((x) => x.id === btn.closest('.cap-hist')?.dataset.id);
    if (!s) return;
    switch (btn.dataset.act) {
      case 'view':
        viewing = s;
        hideCapPick();
        render();
        $('#cap-viewer').scrollIntoView({ block: 'start' });
        break;
      case 'copy': copySession(s); break;
      case 'download': downloadSession(s); break;
      case 'rename': {
        const name = prompt('Session name · Tên phiên', s.title);
        if (name && name.trim()) { s.title = name.trim().slice(0, 80); saveNow(); render(); }
        break;
      }
      case 'delete':
        if (!confirm(`Delete “${s.title}”? · Xoá phiên này?`)) return;
        sessions = sessions.filter((x) => x !== s);
        if (viewing === s) viewing = null;
        saveNow();
        render();
        toast('Session deleted · Đã xoá');
        break;
    }
  });

  /* =========================================================
     PICK WORDS FROM THE LOG → MY WORDS
     ========================================================= */
  let capPick = null;

  function closestEl(node) { return node?.nodeType === 1 ? node : node?.parentElement; }

  function contextFor(text, word) {
    if (text.length <= 300) return text;
    const at = Math.max(0, text.toLowerCase().indexOf(word.toLowerCase()));
    return `…${text.slice(Math.max(0, at - 130), Math.min(text.length, at + word.length + 130)).trim()}…`;
  }

  function pickRange(range) {
    const en = closestEl(range.startContainer)?.closest('#cap-log .cap-en');
    if (!en || !en.contains(range.endContainer)) return;
    let text = cleanPick(range.toString());
    if (!text) return;
    if (text.split(' ').length > MAX_PICK_WORDS) { capPick = { text, tooLong: true }; showCapPick(); return; }
    if (capPick && capPick.text.toLowerCase() === text.toLowerCase()) return;
    const line = viewing?.entries[Number(en.closest('.cap-entry').dataset.i)]?.text || '';
    if (/^[A-Z][a-z'’-]*(\s[a-z'’-]+)*$/.test(text) && !/^I(\s|'|’|$)/.test(text) && trimPunct(line).startsWith(text)) {
      text = text[0].toLowerCase() + text.slice(1);
    }
    const existing = App.findWord(text);
    const p = { text, context: contextFor(line, text), vi: existing?.vi || '', alts: existing?.alts || '', loading: !existing?.vi };
    capPick = p;
    p.promise = existing?.vi
      ? Promise.resolve()
      : translate(text)
        .then((t) => { p.vi = t.text; p.alts = t.alts; })
        .catch((err) => { p.error = err.message; })
        .finally(() => { p.loading = false; if (capPick === p) showCapPick(); });
    showCapPick();
  }

  function showCapPick() {
    const p = capPick;
    if (!p) return;
    $('#cap-pick').hidden = false;
    $('#cap-pick-word').textContent = p.text;
    const vi = $('#cap-pick-vi');
    const badges = $('#cap-pick-existing');
    const saveBtn = $('#cap-pick-save');
    const editBtn = $('#cap-pick-edit');
    const learnBtn = $('#cap-pick-learn');
    vi.className = '';
    if (p.tooLong) {
      badges.hidden = editBtn.hidden = true;
      saveBtn.disabled = learnBtn.disabled = true;
      vi.textContent = `Please select a shorter phrase (max ${MAX_PICK_WORDS} words). · Hãy chọn cụm từ ngắn hơn.`;
      vi.className = 'error';
      return;
    }
    const existing = App.findWord(p.text);
    learnBtn.disabled = false;
    if (existing) {
      badges.hidden = false;
      badges.innerHTML = `<span class="badge mastered">Saved</span><span class="badge ${existing.status}">${STATUS[existing.status]}</span>`;
      editBtn.hidden = false;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saved';
      learnBtn.textContent = existing.status === 'new' ? 'Learn' : 'Review';
    } else {
      badges.hidden = editBtn.hidden = true;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
      learnBtn.textContent = 'Learn';
    }
    const shown = existing?.vi || p.vi;
    if (shown) vi.textContent = shown;
    else if (p.loading) vi.textContent = 'Translating…';
    else { vi.textContent = 'Could not translate (offline?). You can still save it.'; vi.className = 'error'; }
  }

  function hideCapPick() {
    $('#cap-pick').hidden = true;
    capPick = null;
  }

  function savePicked(p) {
    let w = App.findWord(p.text);
    if (w) {
      if (!w.example && p.context) { w.example = p.context; w.exampleVi = ''; }
      if (!w.vi && p.vi) { w.vi = p.vi; w.alts = p.alts; }
      App.saveWords();
    } else {
      w = App.addWord({ word: p.text, vi: p.vi, alts: p.alts, example: p.context, source: 'call', doc: viewing?.title || '' });
    }
    return w;
  }

  let downInLog = false;
  log.addEventListener('pointerdown', (e) => { downInLog = !e.target.closest('button'); });
  document.addEventListener('pointerup', (e) => {
    if (!downInLog) return;
    downInLog = false;
    setTimeout(() => {
      const sel = getSelection();
      if (sel.rangeCount && !sel.isCollapsed && log.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        pickRange(sel.getRangeAt(0));
        return;
      }
      const span = e.target.closest?.('#cap-log .w');
      if (span) {
        const range = document.createRange();
        range.selectNodeContents(span);
        sel.removeAllRanges();
        sel.addRange(range);
        pickRange(range);
      }
    }, 0);
  });

  document.addEventListener('selectionchange', debounce(() => {
    if (downInLog || App.getView() !== 'captions') return;
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (log.contains(range.commonAncestorContainer)) pickRange(range);
  }, 500));

  $('#cap-pick-speak').addEventListener('click', () => {
    if (capPick) App.speakText(capPick.text, false, App.findWord(capPick.text)?.audio);
  });
  $('#cap-pick-edit').addEventListener('click', () => {
    const w = capPick && App.findWord(capPick.text);
    if (w) App.openEdit(w.id);
  });
  $('#cap-pick-save').addEventListener('click', async (e) => {
    const p = capPick;
    if (!p || p.tooLong || App.findWord(p.text)) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await p.promise;
      if (App.findWord(p.text)) {
        if (capPick === p) showCapPick();
        return;
      }
      savePicked(p);
      if (capPick === p) showCapPick();
      toast(`Saved “${p.text}” to My Words · Đã lưu`, 'ok');
    } finally {
      if (capPick === p) showCapPick();
    }
  });
  $('#cap-pick-learn').addEventListener('click', async (e) => {
    const p = capPick;
    if (!p || p.tooLong) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await p.promise;
      const w = savePicked(p);
      if (capPick === p) hideCapPick();
      getSelection().removeAllRanges();
      if (live.active) toast('Live captions keep running in the Calls caption tab. · Phụ đề vẫn chạy.');
      App.startSession([w.id], w.word);
    } finally {
      btn.disabled = false;
    }
  });
  $('#cap-pick-close').addEventListener('click', () => {
    hideCapPick();
    getSelection().removeAllRanges();
  });

  document.addEventListener('wb:words-changed', () => {
    refreshKnown();
    for (const span of log.querySelectorAll('.w')) span.classList.toggle('known', known.has(normalize(span.textContent)));
    if (capPick) showCapPick();
  });
  document.addEventListener('wb:view', (e) => {
    if (e.detail !== 'captions') hideCapPick();
    else render();
  });

  /* =========================================================
     PICTURE-IN-PICTURE: pop-out window and subtitle bar
     ========================================================= */
  let pip = null; // { win, mode: 'window' | 'subtitle' }

  const PIP_CSS = `
    :root { color-scheme: light dark; font-family: "Be Vietnam Pro", system-ui, "Segoe UI", Roboto, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; height: 100vh; display: flex; flex-direction: column; background: Canvas; color: CanvasText; overflow: hidden; }
    button { font: inherit; font-size: 13px; font-weight: 600; border: 1px solid #8886; background: transparent; color: inherit;
      border-radius: 8px; padding: 3px 8px; cursor: pointer; white-space: nowrap; }
    button:hover { background: #8883; }
    button.on { background: #18181b; color: #fff; border-color: transparent; }
    button.end { background: #b91c1c; color: #fff; border-color: transparent; }
    .bar { display: flex; align-items: center; gap: 5px; padding: 6px 8px; border-bottom: 1px solid #8884; font-size: 13px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #dc2626; animation: pulse 1.2s infinite; flex: none; }
    body.paused .dot { background: #d97706; animation: none; }
    .sp { flex: 1; }
    #clock { font-variant-numeric: tabular-nums; opacity: .7; }
    #list { flex: 1; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 10px; }
    .e p { margin: 0; }
    .en { font-size: var(--fs); line-height: 1.38; overflow-wrap: anywhere; }
    .vi { font-size: calc(var(--fs) * .76); color: #6366f1; margin-top: 2px; line-height: 1.35; }
    .interim .en { opacity: .6; font-style: italic; }
    .hide-vi .vi { display: none; }
    .empty { opacity: .65; margin: auto; text-align: center; font-size: 15px; }
    body.subtitle { background: #0b0b0d; color: #fff; }
    .sub { position: relative; flex: 1; min-height: 0; padding: 6px 18px 10px; }
    #lines { height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center;
      gap: 2px; overflow: hidden; text-align: center; }
    .subtitle .en { font-weight: 600; text-shadow: 0 1px 3px #000; }
    .subtitle .en.prev { opacity: .6; font-size: calc(var(--fs) * .8); }
    .subtitle .interim { opacity: .8; font-style: italic; }
    .subtitle .vi { color: #fde047; }
    .ctl { position: absolute; top: 5px; right: 6px; display: flex; align-items: center; gap: 4px; opacity: 0; transition: opacity .2s; }
    .ctl .dot { margin-right: 2px; }
    body:hover .ctl, .ctl:focus-within { opacity: 1; }
    .subtitle button { border-color: #fff4; background: #000b; color: #fff; }
    .subtitle button.on { background: #4f46e5; }
    @keyframes pulse { 50% { opacity: .3; } }
    @media (prefers-reduced-motion: reduce) { .dot { animation: none; } }
  `;

  const WINDOW_SHELL = `
    <header class="bar">
      <span class="dot" aria-hidden="true"></span><b id="state">LIVE</b><span id="clock"></span>
      <span class="sp"></span>
      <button data-pip-act="font-" title="Smaller text" aria-label="Smaller text">A−</button>
      <button data-pip-act="font+" title="Bigger text" aria-label="Bigger text">A+</button>
      <button data-pip-act="vi" title="Vietnamese translation">VI</button>
      <button data-pip-act="pause" title="Pause / resume">⏸</button>
      <button data-pip-act="end" class="end" title="End Session">End</button>
    </header>
    <main id="list" role="log" aria-label="Live captions"></main>`;

  const SUBTITLE_SHELL = `
    <div class="sub">
      <div id="lines" role="log" aria-label="Live captions"></div>
      <div class="ctl">
        <span class="dot" aria-hidden="true"></span><span id="clock"></span>
        <button data-pip-act="font-" title="Smaller text" aria-label="Smaller text">A−</button>
        <button data-pip-act="font+" title="Bigger text" aria-label="Bigger text">A+</button>
        <button data-pip-act="vi" title="Vietnamese translation">VI</button>
        <button data-pip-act="pause" title="Pause / resume">⏸</button>
        <button data-pip-act="end" class="end" title="End Session">End</button>
        <button data-pip-act="close" title="Close subtitle bar" aria-label="Close">✕</button>
      </div>
    </div>`;

  async function openPip(mode) {
    if (!pipSupported) { toast('Pop-out needs Chrome or Edge 116 or newer.', 'bad'); return; }
    if (!live.active) return;
    closePip();
    const size = mode === 'subtitle' ? { width: 1000, height: 170 } : { width: 440, height: 600 };
    let win;
    try {
      win = await window.documentPictureInPicture.requestWindow(size);
    } catch (err) {
      console.error(err);
      toast('Could not open the pop-out window.', 'bad');
      return;
    }
    pip = { win, mode };
    const d = win.document;
    d.title = mode === 'subtitle' ? 'Subtitles · WordBridge' : 'Calls caption · WordBridge';
    d.documentElement.lang = 'en';
    const font = d.createElement('link');
    font.rel = 'stylesheet';
    font.href = 'https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;600&display=swap';
    d.head.append(font);
    const style = d.createElement('style');
    style.textContent = PIP_CSS;
    d.head.append(style);
    d.body.className = mode;
    d.body.innerHTML = mode === 'subtitle' ? SUBTITLE_SHELL : WINDOW_SHELL;
    d.addEventListener('click', onPipClick);
    win.addEventListener('pagehide', () => {
      if (pip?.win === win) { pip = null; updatePipButtons(); }
    });
    updateClock();
    renderPip(true);
    updatePipButtons();
  }

  function closePip() {
    if (!pip) return;
    const { win } = pip;
    pip = null;
    win.close();
    updatePipButtons();
  }

  function updatePipButtons() {
    const w = $('#cap-pip-window');
    const s = $('#cap-pip-subtitle');
    w.setAttribute('aria-pressed', String(pip?.mode === 'window'));
    s.setAttribute('aria-pressed', String(pip?.mode === 'subtitle'));
    w.textContent = pip?.mode === 'window' ? 'Close pop-out' : 'Pop-out';
    s.textContent = pip?.mode === 'subtitle' ? 'Close subtitle bar' : 'Subtitle bar';
  }

  function onPipClick(e) {
    const b = e.target.closest('[data-pip-act]');
    if (!b || !pip) return;
    const mode = pip.mode;
    switch (b.dataset.pipAct) {
      case 'font-': cfg.font[mode] = Math.max(12, (cfg.font[mode] || 20) - 2); saveCfg(); renderPip(); break;
      case 'font+': cfg.font[mode] = Math.min(64, (cfg.font[mode] || 20) + 2); saveCfg(); renderPip(true); break;
      case 'vi': setVi(!cfg.vi); break;
      case 'pause': togglePause(); break;
      case 'close': closePip(); break;
      case 'end':
        // Small buttons: ask for a second click so a mis-click doesn't end the call log.
        if (b.dataset.confirm) { endSession(); break; }
        b.dataset.confirm = '1';
        b.textContent = 'End? Click again';
        setTimeout(() => { if (b.isConnected) { delete b.dataset.confirm; b.textContent = 'End'; } }, 3000);
        break;
    }
  }

  function renderPip(force = false) {
    if (!pip || !live.session) return;
    const d = pip.win.document;
    const s = live.session;
    d.body.style.setProperty('--fs', `${cfg.font[pip.mode] || 20}px`);
    d.body.classList.toggle('hide-vi', !cfg.vi);
    d.body.classList.toggle('paused', live.paused);
    const viBtn = d.querySelector('[data-pip-act="vi"]');
    viBtn?.classList.toggle('on', cfg.vi);
    const pauseBtn = d.querySelector('[data-pip-act="pause"]');
    if (pauseBtn) pauseBtn.textContent = live.paused ? '▶' : '⏸';
    const state = d.getElementById('state');
    if (state) state.textContent = live.paused ? 'PAUSED' : 'LIVE';

    const entries = s.entries.filter((e) => !e.note);
    const waiting = live.paused ? 'Paused · Tạm dừng' : 'Listening… · Đang nghe…';
    if (pip.mode === 'window') {
      const list = d.getElementById('list');
      const stick = force || list.scrollHeight - list.scrollTop - list.clientHeight < 50;
      const html = entries.slice(-50).map((e) =>
        `<div class="e"><p class="en">${esc(e.text)}</p>${e.vi ? `<p class="vi" lang="vi">${esc(e.vi)}</p>` : ''}</div>`).join('') +
        (live.interim ? `<div class="e interim"><p class="en">${esc(live.interim)}</p></div>` : '');
      list.innerHTML = html || `<p class="empty">${waiting}</p>`;
      if (stick) list.scrollTop = list.scrollHeight;
    } else {
      const last = entries.at(-1);
      let html = '';
      if (last) {
        html += `<p class="en${live.interim ? ' prev' : ''}">${esc(last.text)}</p>`;
        if (last.vi) html += `<p class="vi" lang="vi">${esc(last.vi)}</p>`;
      }
      if (live.interim) html += `<p class="en interim">${esc(live.interim)}</p>`;
      d.getElementById('lines').innerHTML = html || `<p class="empty">${waiting}</p>`;
    }
  }

  /* ---------------- Init ---------------- */
  refreshKnown();
  fillForm();
  if (!pipSupported) {
    $('#cap-pip-window').disabled = $('#cap-pip-subtitle').disabled = true;
  }
  render();
})();
