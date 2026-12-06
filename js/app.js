/* WordBridge – main app UI */
(() => {
  'use strict';

  const { Store, translate, lookup, posVi, Speech, extractText, toParagraphs } = window.WB;

  const MAX_TRIES = 5;          // wrong answers allowed before re-learning the word
  const MASTER_STREAK = 3;      // correct sessions in a row → "mastered"
  const MAX_PICK_WORDS = 8;     // longest phrase that can be picked from a document

  /* ---------------- Helpers ---------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const trimPunct = (s) => s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  const normalize = (s) => trimPunct(String(s || '').normalize('NFC').toLowerCase()
    .replace(/[’‘`´]/g, "'").replace(/\s+/g, ' ').trim());
  const cleanPick = (s) => trimPunct(String(s || '').replace(/\s+/g, ' ').trim());
  const letters = (s) => normalize(s).replace(/[^\p{L}\p{N}]/gu, '');
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const debounce = (fn, ms) => {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  const STATUS = { new: 'New', learning: 'Learning', mastered: 'Mastered' };
  const SOURCE = { starter: 'Starter', custom: 'Added by me', file: 'From file', call: 'From a call' };
  const ICON = {
    speak: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>',
    edit: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    trash: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    copy: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    download: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
    mic: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="21"/><line x1="8" y1="21" x2="16" y2="21"/></svg>'
  };

  const FILTERS = {
    due: { label: 'New & learning words', fn: (w) => w.status !== 'mastered' },
    new: { label: 'Only new words', fn: (w) => w.status === 'new' },
    learning: { label: 'Words I am learning', fn: (w) => w.status === 'learning' },
    all: { label: 'All words', fn: () => true },
    mastered: { label: 'Review mastered words', fn: (w) => w.status === 'mastered' },
    file: { label: 'Words from my files', fn: (w) => w.source === 'file' },
    custom: { label: 'Words I added', fn: (w) => w.source === 'custom' },
    call: { label: 'Words from my calls', fn: (w) => w.source === 'call' },
    starter: { label: 'Starter words', fn: (w) => w.source === 'starter' }
  };

  const DEFAULT_SETTINGS = {
    voiceURI: '', rate: 0.9, autoPlay: true, useRecordings: false,
    showLetters: true, audioInTest: true,
    filter: 'due', count: '10', shuffle: true
  };

  /* ---------------- State ---------------- */
  function makeWord(props) {
    return {
      id: uid(), word: '', vi: '', alts: '', pos: '', ipa: '', audio: '', def: '',
      example: '', exampleVi: '', source: 'custom', doc: '',
      status: 'new', streak: 0, correct: 0, fails: 0,
      added: Date.now(), last: 0, dictChecked: false,
      ...props
    };
  }

  function loadWords() {
    const words = Store.load('words', []);
    if (!Store.load('seeded', false)) {
      const have = new Set(words.map((w) => normalize(w.word)));
      for (const [word, vi, pos, example] of window.STARTER_WORDS || []) {
        if (!have.has(normalize(word))) words.push(makeWord({ word, vi, pos, example, source: 'starter' }));
      }
      Store.save('words', words);
      Store.save('seeded', true);
    }
    return words;
  }

  const state = {
    view: 'study',
    settings: { ...DEFAULT_SETTINGS, ...Store.load('settings', {}) },
    words: loadWords(),
    session: null,
    doc: Store.load('doc', null),
    detectedKnownIds: [],
    pick: null,
    editingId: null
  };

  const saveWords = () => {
    if (!Store.save('words', state.words)) toast('Could not save progress (storage full?)', 'bad');
    document.dispatchEvent(new CustomEvent('wb:words-changed'));
  };
  const saveSettings = () => Store.save('settings', state.settings);
  const findWord = (text, excludeId = null) => {
    const n = normalize(text);
    if (!n) return undefined;
    return state.words.find((w) => w.id !== excludeId && normalize(w.word) === n);
  };
  const byId = (id) => state.words.find((w) => w.id === id);

  /* ---------------- Toast / announcements ---------------- */
  let toastTimer;
  function toast(msg, kind = '') {
    const el = $('#toast');
    el.textContent = msg;
    el.className = `toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 3000);
  }

  /* ---------------- Pronunciation ---------------- */
  function speakText(text, slow = false, audioUrl = '') {
    const s = state.settings;
    if (!text) return;
    if (s.useRecordings && audioUrl) {
      Speech.stop();
      Speech.playUrl(audioUrl, slow ? 0.7 : 1).catch(() => speakText(text, slow));
      return;
    }
    const rate = slow ? Math.max(0.4, s.rate * 0.6) : s.rate;
    if (!Speech.speak(text, { rate, voiceURI: s.voiceURI })) {
      toast('Your browser cannot speak. Please try Chrome or Edge.', 'bad');
    }
  }
  const speakWord = (w, slow = false) => w && speakText(w.word, slow, w.audio);

  /* ---------------- Views & Categories ---------------- */
  const VIEW_CAT = {
    study: 'study', phrases: 'study', words: 'study', read: 'study',
    checker: 'work', captions: 'work'
  };
  const lastViewInCat = { study: 'study', work: 'checker' };

  function showView(name, opts = {}) {
    const cat = VIEW_CAT[name] || 'study';
    state.view = name;
    lastViewInCat[cat] = name;
    $$('.cat-tab').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cat === cat)));
    $$('.tab').forEach((b) => {
      b.hidden = b.dataset.cat !== cat;
      b.setAttribute('aria-pressed', String(b.dataset.view === name));
    });
    $$('.view').forEach((v) => { v.hidden = v.id !== `view-${name}`; });
    if (name !== 'study') { Speech.stop(); stopPronunciation(true); }
    if (name === 'study') renderStudy(opts);
    if (name === 'words') renderWords();
    if (name === 'read') renderReader();
    document.dispatchEvent(new CustomEvent('wb:view', { detail: name }));
    window.scrollTo({ top: 0 });
  }

  $$('.cat-tab').forEach((b) => b.addEventListener('click', () => {
    const cat = b.dataset.cat;
    if (VIEW_CAT[state.view] === cat) return;
    showView(lastViewInCat[cat] || (cat === 'work' ? 'checker' : 'study'));
  }));
  $$('.tab').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

  /* =========================================================
     LEARN / TEST
     ========================================================= */
  const currentWord = () => {
    const s = state.session;
    return s ? byId(s.queue[s.index]) : null;
  };
  const freshCard = () => ({ phase: 'learn', tries: MAX_TRIES, wrong: [], relearn: false, hadFail: false, feedback: '' });

  function startSession(ids, label = '') {
    if (!ids.length) { toast('There are no words to study here yet.'); return; }
    stopPronunciation(true);
    state.session = { queue: ids, index: 0, label, stats: { correct: 0, firstTry: 0, relearned: 0 }, ...freshCard() };
    showView('study', { speak: true });
  }

  function buildQueue(filterKey, count, doShuffle) {
    let list = state.words.filter((FILTERS[filterKey] || FILTERS.due).fn);
    if (doShuffle) list = shuffle(list);
    else list.sort((a, b) => (a.status === 'learning' ? 0 : 1) - (b.status === 'learning' ? 0 : 1));
    if (count > 0) list = list.slice(0, count);
    return list.map((w) => w.id);
  }

  function nextCard() {
    stopPronunciation(true);
    const s = state.session;
    s.index++;
    Object.assign(s, freshCard());
    renderStudy({ speak: true });
  }

  function renderStudy(opts = {}) {
    const root = $('#study');
    const s = state.session;
    if (!s) {
      root.innerHTML = setupHTML();
    } else if (s.index >= s.queue.length) {
      root.innerHTML = summaryHTML();
    } else {
      const w = currentWord();
      if (!w) { s.index++; Object.assign(s, freshCard()); renderStudy(opts); return; } // word was deleted
      root.innerHTML = cardHTML(w, s);
      if (s.phase === 'learn') {
        enrich(w);
        if (opts.speak && state.settings.autoPlay) speakWord(w);
      }
      if (s.phase === 'correct' && opts.speak) speakWord(w);
    }
    const auto = root.querySelector('[data-autofocus]');
    if (auto && state.view === 'study' && !$('dialog[open]')) auto.focus();
  }

  function setupHTML() {
    const total = state.words.length;
    const count = (st) => state.words.filter((w) => w.status === st).length;
    const st = state.settings;
    const opt = (v, label, cur) => `<option value="${v}"${String(cur) === String(v) ? ' selected' : ''}>${esc(label)}</option>`;
    return `
      <section class="panel setup" aria-labelledby="setup-title">
        <h1 id="setup-title">Learn</h1>
        <div class="stats">
          <div class="stat info"><b>${total}</b><span>Total</span></div>
          <div class="stat"><b>${count('new')}</b><span>New</span></div>
          <div class="stat warn"><b>${count('learning')}</b><span>Learning</span></div>
          <div class="stat ok"><b>${count('mastered')}</b><span>Mastered</span></div>
        </div>
        <form id="setup-form" class="setup-form">
          <label>Study set
            <select name="filter">
              ${Object.entries(FILTERS).map(([k, f]) =>
                opt(k, `${f.label} (${state.words.filter(f.fn).length})`, st.filter)).join('')}
            </select>
          </label>
          <label>Words per session
            <select name="count">
              ${opt(5, '5 words', st.count)}${opt(10, '10 words', st.count)}${opt(20, '20 words', st.count)}${opt(0, 'All', st.count)}
            </select>
          </label>
          <label class="check"><input type="checkbox" name="shuffle"${st.shuffle ? ' checked' : ''}> Shuffle words</label>
          <button type="submit" class="btn primary big" data-autofocus>Start learning</button>
        </form>
      </section>`;
  }

  function summaryHTML() {
    const { stats } = state.session;
    return `
      <section class="panel summary" aria-labelledby="sum-title">
        <div class="celebrate" aria-hidden="true">✓</div>
        <h1 id="sum-title">Session complete</h1>
        <div class="stats">
          <div class="stat ok"><b>${stats.correct}</b><span>Correct</span></div>
          <div class="stat info"><b>${stats.firstTry}</b><span>First try</span></div>
          <div class="stat warn"><b>${stats.relearned}</b><span>Re-learned</span></div>
        </div>
        <div class="actions center">
          <button type="button" class="btn ghost" data-act="home">Back</button>
          <button type="button" class="btn primary" data-act="again" data-autofocus>Study again</button>
        </div>
      </section>`;
  }

  /** Regex that finds the word (plus simple endings like -s, -ed, -ing) inside a sentence. */
  function wordRegex(word) {
    const core = reEsc(word.trim()).replace(/\s+/g, '\\s+');
    return new RegExp(`(?<![\\p{L}\\p{N}])${core}(?:s|es|ed|d|ing|ren|er|est)?(?![\\p{L}\\p{N}])`, 'giu');
  }

  function sentenceHTML(text, word, blank) {
    let out = '';
    let last = 0;
    for (const m of text.matchAll(wordRegex(word))) {
      out += esc(text.slice(last, m.index));
      out += blank ? '<span class="gap" aria-label="blank">_____</span>' : `<mark>${esc(m[0])}</mark>`;
      last = m.index + m[0].length;
    }
    return out + esc(text.slice(last));
  }

  function exampleHTML(w, blank) {
    if (!w.example) return '';
    return `
      <figure class="example">
        <blockquote lang="en">${sentenceHTML(w.example, w.word, blank)}</blockquote>
        ${!blank && w.exampleVi ? `<figcaption lang="vi">${esc(w.exampleVi)}</figcaption>` : ''}
        ${!blank ? `<button type="button" class="icon-btn" data-act="speak-example" aria-label="Listen to the sentence">${ICON.speak}</button>` : ''}
      </figure>`;
  }

  function meaningHTML(w) {
    return `
      <div class="meaning" lang="vi">
        <span class="label">Tiếng Việt</span>
        <p class="vi-main">${w.vi ? esc(w.vi) : '<i>No meaning yet — press Edit</i>'}</p>
        ${w.alts ? `<p class="alts">${esc(w.alts)}</p>` : ''}
      </div>`;
  }

  /* ---------------- Pronunciation check (Web Speech Recognition) ---------------- */
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const MAX_PRON_LOG = 50;
  const pron = {
    rec: null, active: false, wordId: null,
    status: 'idle', // 'idle' | 'listening' | 'result' | 'error'
    interim: '', message: '', log: [], matched: false,
    seq: 0, newSeq: 0,
    stream: null, audioCtx: null, analyser: null, meterRaf: 0, meterReqId: 0
  };

  function fmtPronTime() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function setPronMeter(level) {
    const meter = $('#pron-meter');
    if (!meter) return;
    const clamped = Math.max(0, Math.min(1, level));
    meter.style.setProperty('--lvl', clamped.toFixed(3));
    meter.classList.toggle('hot', clamped > 0.08);
  }

  function stopPronMeter() {
    pron.meterReqId++;
    if (pron.meterRaf) { cancelAnimationFrame(pron.meterRaf); pron.meterRaf = 0; }
    pron.analyser = null;
    if (pron.audioCtx) {
      try { pron.audioCtx.close(); } catch { /* ignore */ }
      pron.audioCtx = null;
    }
    if (pron.stream) {
      for (const t of pron.stream.getTracks()) { try { t.stop(); } catch { /* ignore */ } }
      pron.stream = null;
    }
    setPronMeter(0);
  }

  function startPronMeter(rec) {
    stopPronMeter();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!navigator.mediaDevices?.getUserMedia || !AC) return;
    const reqId = ++pron.meterReqId;
    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      if (!pron.active || pron.rec !== rec || pron.meterReqId !== reqId) {
        for (const t of stream.getTracks()) { try { t.stop(); } catch { /* ignore */ } }
        return;
      }
      try {
        const ctx = new AC();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.5;
        src.connect(analyser);
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        pron.stream = stream;
        pron.audioCtx = ctx;
        pron.analyser = analyser;

        const data = new Uint8Array(analyser.frequencyBinCount);
        let smooth = 0;
        const tick = () => {
          if (!pron.active || !pron.analyser) { setPronMeter(0); return; }
          pron.analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            const v = (data[i] - 128) / 128;
            sum += v * v;
          }
          const raw = Math.min(1, Math.sqrt(sum / data.length) * 5.5);
          smooth = raw > smooth ? raw : smooth * 0.78 + raw * 0.22;
          setPronMeter(smooth < 0.015 ? 0 : smooth);
          pron.meterRaf = requestAnimationFrame(tick);
        };
        pron.meterRaf = requestAnimationFrame(tick);
      } catch {
        for (const t of stream.getTracks()) { try { t.stop(); } catch { /* ignore */ } }
      }
    }).catch(() => { /* Meter is optional; SpeechRecognition still works without it. */ });
  }

  function pronLang() {
    const voice = Speech.pickVoice(state.settings.voiceURI);
    return (voice?.lang || 'en-US').replace('_', '-');
  }

  function editDistance(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let diag = prev[0];
      prev[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const temp = prev[j];
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + cost);
        diag = temp;
      }
    }
    return prev[b.length];
  }

  function similarity(a, b) {
    if (!a && !b) return 1;
    if (!a || !b) return 0;
    return 1 - editDistance(a, b) / Math.max(a.length, b.length);
  }

  const pronTokens = (s) => normalize(s).replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);

  function scoreTranscript(target, heard) {
    const tNorm = normalize(target);
    const aNorm = normalize(heard);
    if (!tNorm || !aNorm) return 0;
    if (aNorm === tNorm) return 1;
    if (new RegExp(`(?:^|\\s)${reEsc(tNorm)}(?:$|\\s)`, 'i').test(aNorm)) return 0.95;

    const tWords = pronTokens(tNorm);
    const aWords = pronTokens(aNorm);
    if (!tWords.length || !aWords.length) return similarity(tNorm, aNorm);

    if (tWords.length === 1) {
      const tw = tWords[0];
      let best = similarity(tw, aWords.join(''));
      for (const aw of aWords) best = Math.max(best, similarity(tw, aw));
      return best;
    }

    let sum = 0;
    for (const tw of tWords) {
      let best = 0;
      for (const aw of aWords) best = Math.max(best, similarity(tw, aw));
      sum += best;
    }
    return Math.min(similarity(tNorm, aNorm), sum / tWords.length) * 0.5 +
      Math.max(similarity(tNorm, aNorm), sum / tWords.length) * 0.5;
  }

  function evaluatePronunciation(target, heard) {
    const score = scoreTranscript(target, heard);
    if (score >= 0.85) return { grade: 'ok', message: 'Sounds good!' };
    if (score >= 0.6) return { grade: 'warn', message: 'Close — try again' };
    return { grade: 'bad', message: 'Not quite — try again' };
  }

  function pronButtonHTML() {
    const listening = pron.active && pron.wordId === currentWord()?.id;
    return `<button type="button" class="btn audio small pron-btn${listening ? ' listening' : ''}" data-act="pronounce" aria-pressed="${listening}">${ICON.mic} ${listening ? 'Stop' : 'Pronounce'}</button>`;
  }

  function pronItemHTML(item, isNew = false) {
    const label = item.grade === 'ok' ? 'Correct' : item.grade === 'warn' ? 'Close' : 'Try again';
    return `
      <li class="pron-log-item ${esc(item.grade)}${isNew ? ' is-new' : ''}" data-seq="${item.seq}">
        <span class="pron-seq" aria-hidden="true">#${item.seq}</span>
        <span class="pron-heard" lang="en">${esc(item.heard)}</span>
        <span class="pron-item-meta">
          <time class="pron-time">${esc(item.time)}</time>
          <span class="badge pron-badge ${esc(item.grade)}">${esc(label)}</span>
        </span>
      </li>`;
  }

  function pronPanelHTML(w) {
    if (!w || pron.wordId !== w.id || (pron.status === 'idle' && !pron.log.length)) return '';
    const last = pron.log[pron.log.length - 1];
    const listening = pron.status === 'listening';
    const boxTone = listening ? 'listening' : (pron.matched ? 'ok' : (pron.status === 'error' ? 'bad' : (last?.grade || '')));
    const liveMode = listening ? 'off' : 'polite';

    const head = listening
      ? `<div class="pron-head">
           <span class="pron-status"><span class="pron-dot" aria-hidden="true"></span><span id="pron-status-text">${pron.log.length ? `Listening… try again (${pron.log.length})` : 'Listening… say the word'}</span></span>
           <span class="pron-meter-wrap" aria-hidden="true" title="Microphone input level">
             <span class="pron-meter-label">Mic</span>
             <span id="pron-meter" class="pron-meter"><span></span></span>
           </span>
         </div>`
      : last
        ? `<div class="pron-head">
             <span class="pron-label">You said · ${plural(pron.log.length, 'attempt', 'attempts')}</span>
             <span class="badge pron-badge ${esc(last.grade)}">${esc(last.message)}</span>
           </div>`
        : '';

    const logHTML = `
      <ol id="pron-log" class="pron-log" role="list" aria-label="Pronunciation attempts"${pron.log.length ? '' : ' hidden'}>
        ${pron.log.map((item) => pronItemHTML(item, item.seq === pron.newSeq)).join('')}
      </ol>`;

    const interimHTML = `
      <div id="pron-interim" class="pron-interim"${listening && pron.interim ? '' : ' hidden'}>
        <span class="pron-interim-tag">Hearing</span>
        <span id="pron-interim-text" class="pron-heard interim" lang="en">${esc(pron.interim)}</span>
      </div>`;

    const errHTML = pron.status === 'error' && pron.message
      ? `<p class="pron-msg">${esc(pron.message)}</p>`
      : '';

    return `
      <div id="pron-box" class="pron-box ${esc(boxTone)}"${liveMode === 'polite' ? ' role="status"' : ''} aria-live="${liveMode}">
        ${head}
        ${logHTML}
        ${interimHTML}
        ${errHTML}
      </div>`;
  }

  function updatePronUI(opts = {}) {
    const w = currentWord();
    if (!w || state.view !== 'study') return;
    const btn = $('#study [data-act="pronounce"]');
    if (btn) {
      const listening = pron.active && pron.wordId === w.id;
      btn.classList.toggle('listening', listening);
      btn.setAttribute('aria-pressed', String(listening));
      btn.innerHTML = `${ICON.mic} ${listening ? 'Stop' : 'Pronounce'}`;
    }
    const slot = $('#pron-slot');
    if (!slot) return;

    const existingBox = $('#pron-box', slot);
    // Incremental update while listening so the live volume bar never flickers
    // and only the newly received attempt plays its arrival animation.
    if (pron.status === 'listening' && existingBox?.classList.contains('listening')) {
      if (opts.appended) {
        const logEl = $('#pron-log', existingBox);
        if (logEl) {
          logEl.hidden = false;
          logEl.insertAdjacentHTML('beforeend', pronItemHTML(opts.appended, true));
          while (logEl.children.length > MAX_PRON_LOG) logEl.firstElementChild.remove();
          logEl.scrollTop = logEl.scrollHeight;
        }
        const stEl = $('#pron-status-text', existingBox);
        if (stEl) stEl.textContent = `Listening… try again (${pron.log.length})`;
        pron.newSeq = 0;
      }
      const interimWrap = $('#pron-interim', existingBox);
      const interimText = $('#pron-interim-text', existingBox);
      if (interimWrap && interimText) {
        interimWrap.hidden = !pron.interim;
        interimText.textContent = pron.interim;
      }
      return;
    }

    slot.innerHTML = pronPanelHTML(w);
    pron.newSeq = 0;
    const logEl = $('#pron-log', slot);
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  }

  function stopPronunciation(clear = false) {
    stopPronMeter();
    const rec = pron.rec;
    pron.rec = null;
    pron.active = false;
    if (rec) {
      rec.onstart = rec.onsoundstart = rec.onsoundend = rec.onresult = rec.onerror = rec.onend = null;
      try { rec.abort(); } catch { /* ignore */ }
    }
    if (clear) {
      Object.assign(pron, { wordId: null, status: 'idle', interim: '', message: '', log: [], matched: false, seq: 0, newSeq: 0 });
    } else if (pron.status === 'listening') {
      Object.assign(pron, { status: pron.log.length ? 'result' : 'idle', interim: '' });
    }
    updatePronUI();
  }

  function recordPronAttempt(w, rawTranscript) {
    const heard = String(rawTranscript || '').trim();
    if (!heard) return null;
    const { grade, message } = evaluatePronunciation(w.word, heard);
    const entry = { seq: ++pron.seq, time: fmtPronTime(), heard, grade, message };
    pron.log.push(entry);
    if (pron.log.length > MAX_PRON_LOG) pron.log.shift();
    pron.newSeq = entry.seq;
    pron.interim = '';
    if (grade === 'ok') {
      pron.matched = true;
      stopPronMeter();
      const rec = pron.rec;
      pron.rec = null;
      pron.active = false;
      pron.status = 'result';
      if (rec) {
        rec.onstart = rec.onsoundstart = rec.onsoundend = rec.onresult = rec.onerror = rec.onend = null;
        try { rec.stop(); } catch { /* ignore */ }
      }
    }
    return entry;
  }

  function startPronunciation(w) {
    if (!w) return;
    if (!SpeechRec) {
      Object.assign(pron, {
        wordId: w.id, status: 'error', interim: '', log: [], matched: false, seq: 0, newSeq: 0,
        message: 'Pronunciation check is not supported in this browser. Try Chrome, Edge, or Safari.'
      });
      updatePronUI();
      return;
    }
    Speech.stop();
    const keepLog = pron.wordId === w.id && !pron.matched;
    stopPronunciation(!keepLog);

    const rec = new SpeechRec();
    rec.lang = pronLang();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    let processedIndex = 0;
    let lastInterim = '';

    pron.rec = rec;
    pron.active = true;
    pron.wordId = w.id;
    pron.status = 'listening';
    pron.interim = '';
    pron.message = '';
    if (!keepLog) {
      pron.log = [];
      pron.matched = false;
      pron.seq = 0;
      pron.newSeq = 0;
    }
    updatePronUI();

    rec.onstart = () => {
      if (pron.rec !== rec) return;
      startPronMeter(rec);
    };
    // Fallback visual bounce on the meter if getUserMedia/AudioContext isn't active
    rec.onsoundstart = () => { if (pron.rec === rec && !pron.analyser) setPronMeter(0.45); };
    rec.onsoundend = () => { if (pron.rec === rec && !pron.analyser) setPronMeter(0); };

    rec.onresult = (e) => {
      if (pron.rec !== rec) return;
      for (let i = Math.max(processedIndex, e.resultIndex); i < e.results.length; i++) {
        const res = e.results[i];
        if (!res?.isFinal) continue;
        processedIndex = i + 1;
        lastInterim = '';
        const heard = res[0]?.transcript?.trim() || '';
        const entry = recordPronAttempt(w, heard);
        if (entry) {
          if (entry.grade === 'ok') { updatePronUI(); return; }
          updatePronUI({ appended: entry });
        }
      }
      let interim = '';
      for (let i = processedIndex; i < e.results.length; i++) {
        if (!e.results[i]?.isFinal) interim += e.results[i][0]?.transcript || '';
      }
      lastInterim = interim.trim();
      pron.interim = lastInterim;
      if (lastInterim && !pron.analyser) setPronMeter(0.65);
      updatePronUI({ interimOnly: true });
    };

    rec.onerror = (e) => {
      if (pron.rec !== rec) return;
      if (e.error === 'aborted') return;
      const messages = {
        'not-allowed': 'Microphone access was blocked. Allow microphone permission in your browser and try again.',
        'service-not-allowed': 'Speech recognition permission was blocked by the browser.',
        'audio-capture': 'No microphone was found. Check your audio input device and try again.',
        'no-speech': 'No speech detected — tap Pronounce and speak clearly.',
        network: 'Speech recognition needs an internet connection.'
      };
      stopPronMeter();
      rec.onstart = rec.onsoundstart = rec.onsoundend = rec.onresult = rec.onerror = rec.onend = null;
      pron.active = false;
      pron.rec = null;
      pron.interim = '';
      if (e.error === 'no-speech' && pron.log.length) {
        pron.status = 'result';
        pron.message = '';
      } else {
        pron.status = 'error';
        pron.message = messages[e.error] || `Could not check pronunciation (${e.error}).`;
      }
      updatePronUI();
    };

    rec.onend = () => {
      if (pron.rec !== rec) return;
      if (lastInterim) {
        const entry = recordPronAttempt(w, lastInterim);
        lastInterim = '';
        if (entry?.grade === 'ok') { updatePronUI(); return; }
      }
      stopPronMeter();
      pron.active = false;
      pron.rec = null;
      pron.interim = '';
      if (pron.log.length) {
        pron.status = 'result';
        pron.message = '';
      } else {
        pron.status = 'error';
        pron.message = 'No speech detected — tap Pronounce and speak clearly.';
      }
      updatePronUI();
    };

    try {
      rec.start();
    } catch {
      stopPronMeter();
      Object.assign(pron, {
        active: false, rec: null, wordId: w.id, status: 'error', interim: '',
        message: 'Could not start the microphone. Please try again.'
      });
      updatePronUI();
    }
  }

  function togglePronunciation(w) {
    if (!w) return;
    if (pron.active && pron.wordId === w.id) {
      if (pron.interim && pron.rec) {
        try { pron.rec.stop(); } catch { stopPronunciation(false); }
      } else {
        stopPronunciation(false);
      }
      return;
    }
    startPronunciation(w);
  }

  function audioButtons(withPron = false) {
    return `
      <div class="row center">
        <button type="button" class="btn audio small" data-act="speak">${ICON.speak} Listen</button>
        <button type="button" class="btn audio small" data-act="speak-slow">Slow</button>
        ${withPron ? pronButtonHTML() : ''}
      </div>`;
  }

  function blankSlots(word) {
    if (!state.settings.showLetters) return '<span class="slot-line"></span>';
    return [...word.trim()].map((ch) => {
      if (/\s/.test(ch)) return '<span class="slot-gap"></span>';
      if (/[\p{L}\p{N}]/u.test(ch)) return '<span class="slot"></span>';
      return `<span class="slot-punct">${esc(ch)}</span>`;
    }).join('');
  }

  function cardHTML(w, s) {
    const n = s.queue.length;
    const pct = Math.round((s.index / n) * 100);
    const label = { learn: 'Learn', test: 'Test', correct: 'Correct' }[s.phase];
    const top = `
      <div class="card-top">
        <span class="pill">${label}</span>
        <span class="counter">${s.index + 1} / ${n}</span>
        <button type="button" class="icon-btn" data-act="quit" aria-label="End this session">✕</button>
      </div>
      <div class="progress" aria-hidden="true"><span style="width:${pct}%"></span></div>`;
    const sub = [
      w.ipa ? `<span class="ipa">${esc(w.ipa)}</span>` : '',
      w.pos ? `<i>${esc(w.pos)}</i>${posVi(w.pos) && posVi(w.pos) !== w.pos ? ` (${esc(posVi(w.pos))})` : ''}` : ''
    ].filter(Boolean).join(' · ');

    if (s.phase === 'learn') {
      return `
        <article class="card phase-learn" aria-label="Learn the word">
          ${top}
          ${s.relearn ? `<div class="alert" role="alert">Out of tries (${MAX_TRIES}). Review this word and test again.</div>` : ''}
          <h2 class="word" lang="en">${esc(w.word)}</h2>
          <p class="sub">${sub || '&nbsp;'}</p>
          ${audioButtons(true)}
          <div id="pron-slot">${pronPanelHTML(w)}</div>
          ${meaningHTML(w)}
          ${w.def ? `<p class="def"><b>Definition:</b> ${esc(w.def)}</p>` : ''}
          ${exampleHTML(w, false)}
          <div class="actions center">
            <button type="button" class="btn ghost" data-act="edit">Edit</button>
            <button type="button" class="btn ghost" data-act="skip">Skip</button>
            <button type="button" class="btn primary big" data-act="test" data-autofocus>Test me</button>
          </div>
        </article>`;
    }

    if (s.phase === 'test') {
      const dots = Array.from({ length: MAX_TRIES }, (_, i) =>
        `<span class="dot${i < s.tries ? ' on' : ''}"></span>`).join('');
      return `
        <article class="card phase-test" aria-label="Type the word">
          ${top}
          <div class="tries">${dots}<span>${plural(s.tries, 'try', 'tries')} left</span></div>
          <div class="blank" aria-hidden="true">${blankSlots(w.word)}</div>
          ${meaningHTML(w)}
          ${state.settings.audioInTest ? `<div style="margin-top:1rem">${audioButtons()}</div>` : ''}
          ${exampleHTML(w, true)}
          <form id="answer-form" class="answer" autocomplete="off">
            <label for="answer" class="sr-only">Type the English word for “${esc(w.vi)}”</label>
            <input id="answer" name="answer" lang="en" autocomplete="off" autocapitalize="none" autocorrect="off"
                   spellcheck="false" enterkeyhint="done" placeholder="Type the English word…" aria-describedby="feedback" data-autofocus>
            <button type="submit" class="btn primary">Check</button>
          </form>
          <p id="feedback" class="feedback">${esc(s.feedback)}</p>
          ${s.wrong.length ? `<p class="wrong-list">Tried: ${s.wrong.map((x) => `<s>${esc(x)}</s>`).join(' ')}</p>` : ''}
          <div class="actions center">
            <button type="button" class="btn ghost small" data-act="back-learn">Show word</button>
          </div>
        </article>`;
    }

    // correct
    const isLast = s.index + 1 >= n;
    return `
      <article class="card phase-correct" aria-label="Correct answer">
        ${top}
        <div class="celebrate" aria-hidden="true">✓</div>
        <h2 class="word" lang="en">${esc(w.word)}</h2>
        <p class="vi-main" lang="vi">${esc(w.vi)}</p>
        <p class="sub" style="margin-top:.75rem">
          ${s.first ? 'First try' : `Correct in ${plural(s.usedTries, 'try', 'tries')}`}
          · <span class="badge ${w.status}">${STATUS[w.status]}</span>
        </p>
        ${audioButtons(true)}
        <div id="pron-slot">${pronPanelHTML(w)}</div>
        <div class="actions center">
          <button type="button" class="btn primary big" data-act="next" data-autofocus>${isLast ? 'Finish' : 'Next word'}</button>
        </div>
      </article>`;
  }

  function hintFor(guess, target) {
    if (!state.settings.showLetters) return 'Not quite — try again. · Chưa đúng, thử lại nhé.';
    const g = letters(guess);
    const t = letters(target);
    if (g.length !== t.length) {
      return `Not quite. The answer has ${t.length} letters — you typed ${g.length}.`;
    }
    let same = 0;
    for (let i = 0; i < t.length; i++) if (g[i] === t[i]) same++;
    return `Not quite. ${same} of ${t.length} letters are in the right place.`;
  }

  function checkAnswer(raw) {
    const s = state.session;
    const w = currentWord();
    const guess = raw.trim();
    if (!normalize(guess)) { toast('Type the word first · Hãy gõ từ trước'); return; }

    if (normalize(guess) === normalize(w.word)) {
      const first = s.tries === MAX_TRIES && !s.hadFail;
      w.correct++;
      w.last = Date.now();
      w.streak = s.hadFail ? 0 : w.streak + 1;
      w.status = w.streak >= MASTER_STREAK ? 'mastered' : 'learning';
      s.stats.correct++;
      if (first) s.stats.firstTry++;
      Object.assign(s, { phase: 'correct', first, usedTries: MAX_TRIES - s.tries + 1 });
      saveWords();
      renderStudy({ speak: true });
      return;
    }

    s.tries--;
    s.wrong.push(guess);
    w.last = Date.now();

    if (s.tries <= 0) {
      // Out of tries → back to learning this word
      w.fails++;
      w.streak = 0;
      w.status = 'learning';
      s.stats.relearned++;
      saveWords();
      Object.assign(s, freshCard(), { relearn: true, hadFail: true });
      toast(`Out of tries — let's learn “${w.word}” again.`, 'bad');
      renderStudy({ speak: true });
      return;
    }

    s.feedback = hintFor(guess, w.word);
    renderStudy();
    const input = $('#answer');
    input.value = guess;
    input.select();
    fillSlots(guess);
    $('#answer-form').classList.add('shake');
    toast(`Not quite — ${plural(s.tries, 'try', 'tries')} left`, 'bad');
  }

  function fillSlots(value) {
    const slots = $$('#study .slot');
    if (!slots.length) return;
    const chars = [...value.replace(/[^\p{L}\p{N}]/gu, '')];
    slots.forEach((el, i) => {
      el.textContent = chars[i] || '';
      el.classList.toggle('filled', Boolean(chars[i]));
    });
  }

  /** Fill in missing IPA / audio / meaning / example translation from online sources. */
  const enriching = new Set();
  async function enrich(w) {
    const needDict = !w.dictChecked;
    const needVi = !w.vi;
    const needExVi = Boolean(w.example) && !w.exampleVi;
    if ((!needDict && !needVi && !needExVi) || enriching.has(w.id) || !navigator.onLine) return;
    enriching.add(w.id);
    try {
      const jobs = [];
      if (needDict) {
        jobs.push(lookup(w.word).then((d) => {
          w.dictChecked = true;
          if (!d) return;
          w.ipa ||= d.ipa;
          w.audio ||= d.audio;
          w.pos ||= d.pos;
          w.def ||= d.def;
          if (!w.example && d.example) w.example = d.example;
        }).catch(() => {}));
      }
      if (needVi) {
        jobs.push(translate(w.word).then((t) => { w.vi ||= t.text; w.alts ||= t.alts; }).catch(() => {}));
      }
      await Promise.all(jobs);
      if (w.example && !w.exampleVi) {
        try { w.exampleVi = (await translate(w.example)).text; } catch { /* offline */ }
      }
      saveWords();
      const s = state.session;
      if (state.view === 'study' && s && s.phase === 'learn' && currentWord()?.id === w.id) renderStudy();
    } finally {
      enriching.delete(w.id);
    }
  }

  // Study events (delegated)
  $('#study').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const s = state.session;
    const w = currentWord();
    switch (btn.dataset.act) {
      case 'speak': stopPronunciation(false); speakWord(w); break;
      case 'speak-slow': stopPronunciation(false); speakWord(w, true); break;
      case 'speak-example': stopPronunciation(false); speakText(w?.example); break;
      case 'pronounce': togglePronunciation(w); break;
      case 'test':
        Speech.stop();
        stopPronunciation(true);
        Object.assign(s, { phase: 'test', tries: MAX_TRIES, wrong: [], feedback: '', relearn: false });
        renderStudy();
        break;
      case 'back-learn':
        Object.assign(s, { phase: 'learn', relearn: false });
        renderStudy({ speak: true });
        break;
      case 'skip':
      case 'next':
        nextCard();
        break;
      case 'edit': stopPronunciation(false); openEdit(w.id); break;
      case 'quit':
      case 'home':
        Speech.stop();
        stopPronunciation(true);
        state.session = null;
        renderStudy();
        break;
      case 'again': startSession(s.queue.filter((id) => byId(id)), s.label); break;
    }
  });

  $('#study').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.id === 'setup-form') {
      Object.assign(state.settings, { filter: f.filter.value, count: f.count.value, shuffle: f.shuffle.checked });
      saveSettings();
      startSession(buildQueue(f.filter.value, Number(f.count.value), f.shuffle.checked), FILTERS[f.filter.value].label);
    } else if (f.id === 'answer-form') {
      checkAnswer(f.answer.value);
    }
  });

  $('#study').addEventListener('input', (e) => {
    if (e.target.id === 'answer') fillSlots(e.target.value);
  });
  $('#study').addEventListener('animationend', (e) => e.target.classList.remove('shake'));

  /* =========================================================
     MY WORDS
     ========================================================= */
  function filteredWords() {
    const q = normalize($('#word-search').value);
    const st = $('#word-status').value;
    const src = $('#word-source').value;
    return state.words
      .filter((w) => (!st || w.status === st) && (!src || w.source === src) &&
        (!q || normalize(w.word).includes(q) || normalize(w.vi).includes(q)))
      .sort((a, b) => b.added - a.added);
  }

  function renderWords() {
    const list = filteredWords();
    $('#word-count').textContent = `${list.length} of ${plural(state.words.length, 'word', 'words')}`;
    $('#word-list').innerHTML = list.length ? list.map((w) => `
      <li class="word-item" data-id="${w.id}">
        <div class="wi-main">
          <span><b lang="en">${esc(w.word)}</b>${w.ipa ? `<span class="wi-ipa">${esc(w.ipa)}</span>` : ''}</span>
          <span class="wi-vi" lang="vi">${esc(w.vi) || '—'}</span>
        </div>
        <div class="wi-meta">
          <span class="badge ${w.status}">${STATUS[w.status]}</span>
          <span class="src">${SOURCE[w.source] || ''}${w.fails ? ` · re-learned ${w.fails}×` : ''}</span>
        </div>
        <div class="wi-actions">
          <button type="button" class="icon-btn" data-act="speak" aria-label="Listen to ${esc(w.word)}">${ICON.speak}</button>
          <button type="button" class="btn small ghost" data-act="study">Learn</button>
          <button type="button" class="icon-btn" data-act="edit" aria-label="Edit ${esc(w.word)}">${ICON.edit}</button>
          <button type="button" class="icon-btn" data-act="delete" aria-label="Delete ${esc(w.word)}">${ICON.trash}</button>
        </div>
      </li>`).join('') : '<li class="empty">No words found.</li>';
  }

  ['#word-search', '#word-status', '#word-source'].forEach((sel) =>
    $(sel).addEventListener('input', debounce(renderWords, 120)));

  $('#word-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const w = byId(btn.closest('.word-item').dataset.id);
    if (!w) return;
    switch (btn.dataset.act) {
      case 'speak': speakWord(w); break;
      case 'study': startSession([w.id], w.word); break;
      case 'edit': openEdit(w.id); break;
      case 'delete':
        if (confirm(`Delete “${w.word}”? · Xoá từ này?`)) {
          state.words = state.words.filter((x) => x.id !== w.id);
          saveWords();
          if (addDupNotice.dataset.word === normalize(w.word)) clearAddNotice();
          renderWords();
          toast('Word deleted · Đã xoá');
        }
        break;
    }
  });

  $('#study-filtered').addEventListener('click', () => {
    startSession(filteredWords().map((w) => w.id), 'Filtered words');
  });

  const addForm = $('#add-form');
  const addWordInput = $('#add-word');
  const addDupNotice = $('#add-dup-notice');

  function clearAddNotice() {
    addWordInput.removeAttribute('aria-invalid');
    addWordInput.setCustomValidity('');
    addDupNotice.hidden = true;
    addDupNotice.innerHTML = '';
    delete addDupNotice.dataset.word;
  }

  function showAddMissing() {
    addWordInput.setAttribute('aria-invalid', 'true');
    addWordInput.setCustomValidity('Please enter an English word or phrase.');
    addDupNotice.dataset.word = '';
    addDupNotice.className = 'dup-notice bad';
    addDupNotice.hidden = false;
    addDupNotice.innerHTML = '<div class="dup-text">⚠️ Please enter an English word or phrase. · Hãy nhập từ tiếng Anh.</div>';
  }

  function showAddDuplicate(existing) {
    addWordInput.setAttribute('aria-invalid', 'true');
    addWordInput.setCustomValidity(`“${existing.word}” is already in My Words.`);
    addDupNotice.dataset.word = normalize(existing.word);
    addDupNotice.className = 'dup-notice';
    addDupNotice.hidden = false;
    addDupNotice.innerHTML = `
      <div class="dup-text">
        <strong>Already added:</strong>
        <span lang="en">“${esc(existing.word)}”</span>
        ${existing.vi ? `— <span lang="vi">${esc(existing.vi)}</span>` : ''}
        <span class="badge ${existing.status}">${STATUS[existing.status]}</span>
      </div>
      <div class="dup-actions">
        <button type="button" class="btn small primary" data-dup-act="study" data-id="${existing.id}">Learn</button>
        <button type="button" class="btn small ghost" data-dup-act="edit" data-id="${existing.id}">Edit</button>
      </div>`;
  }

  addDupNotice.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-dup-act]');
    if (!btn) return;
    const w = byId(btn.dataset.id);
    if (!w) { clearAddNotice(); return; }
    if (btn.dataset.dupAct === 'study') {
      clearAddNotice();
      addForm.reset();
      startSession([w.id], w.word);
    } else if (btn.dataset.dupAct === 'edit') {
      openEdit(w.id);
    }
  });

  // Validate duplicate on blur (avoid premature warnings while typing); clear error state on input once resolved.
  addWordInput.addEventListener('blur', () => {
    const word = cleanPick(addWordInput.value);
    if (!word) return;
    const existing = findWord(word);
    if (existing) showAddDuplicate(existing);
  });

  addWordInput.addEventListener('input', () => {
    delete addForm.dataset.alts;
    if (!addDupNotice.hidden) {
      const current = normalize(addWordInput.value);
      const flagged = addDupNotice.dataset.word;
      if (!flagged ? Boolean(current) : current !== flagged) clearAddNotice();
    }
  });

  $('#add-translate').addEventListener('click', async (e) => {
    const word = cleanPick(addWordInput.value);
    if (!word) { showAddMissing(); addWordInput.focus(); return; }
    const existing = findWord(word);
    if (existing) {
      showAddDuplicate(existing);
      toast(`“${existing.word}” is already in My Words · Đã có sẵn`, 'bad');
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const t = await translate(word);
      addForm.vi.value = t.text;
      addForm.dataset.alts = t.alts;
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      btn.disabled = false;
    }
  });

  addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const word = cleanPick(addWordInput.value);
    if (!word) {
      showAddMissing();
      addWordInput.focus();
      return;
    }
    const existing = findWord(word);
    if (existing) {
      showAddDuplicate(existing);
      addWordInput.focus();
      toast(`“${existing.word}” is already in My Words · Từ này đã có sẵn`, 'bad');
      return;
    }
    clearAddNotice();
    const submit = $('#add-submit');
    submit.disabled = true;
    try {
      let vi = addForm.vi.value.trim();
      let alts = addForm.dataset.alts || '';
      if (!vi) {
        try {
          const t = await translate(word);
          vi = t.text;
          alts = t.alts;
        } catch {
          toast('Saved without meaning (offline). You can edit it later.', 'bad');
        }
      }
      const example = addForm.example.value.trim();
      state.words.push(makeWord({ word, vi, alts, example, source: 'custom' }));
      toast(`Added “${word}” · Đã thêm`, 'ok');
      saveWords();
      addForm.reset();
      delete addForm.dataset.alts;
      renderWords();
      addWordInput.focus();
    } finally {
      submit.disabled = false;
    }
  });

  /* =========================================================
     EDIT DIALOG
     ========================================================= */
  const editDialog = $('#edit-dialog');
  const editForm = $('#edit-form');
  const editWordInput = $('#edit-word');
  const editDupNotice = $('#edit-dup-notice');

  function clearEditNotice() {
    editWordInput.removeAttribute('aria-invalid');
    editWordInput.setCustomValidity('');
    editDupNotice.hidden = true;
    editDupNotice.innerHTML = '';
    delete editDupNotice.dataset.word;
  }

  function showEditDuplicate(dup) {
    editWordInput.setAttribute('aria-invalid', 'true');
    editWordInput.setCustomValidity(`“${dup.word}” is already in My Words.`);
    editDupNotice.dataset.word = normalize(dup.word);
    editDupNotice.className = 'dup-notice bad';
    editDupNotice.hidden = false;
    editDupNotice.innerHTML = `<div class="dup-text">⚠️ <strong>“${esc(dup.word)}”</strong> is already in My Words${dup.vi ? ` (${esc(dup.vi)})` : ''}. Choose a different word or cancel to edit that entry.</div>`;
  }

  function showEditMissing() {
    editWordInput.setAttribute('aria-invalid', 'true');
    editWordInput.setCustomValidity('Please enter an English word or phrase.');
    editDupNotice.dataset.word = '';
    editDupNotice.className = 'dup-notice bad';
    editDupNotice.hidden = false;
    editDupNotice.innerHTML = '<div class="dup-text">⚠️ Please enter an English word or phrase. · Hãy nhập từ tiếng Anh.</div>';
  }

  function openEdit(id) {
    const w = byId(id);
    if (!w) return;
    state.editingId = id;
    clearEditNotice();
    for (const k of ['word', 'vi', 'alts', 'pos', 'ipa', 'example']) editForm[k].value = w[k] || '';
    editDialog.showModal();
  }

  editWordInput.addEventListener('blur', () => {
    const word = cleanPick(editWordInput.value);
    if (!word) return;
    const dup = findWord(word, state.editingId);
    if (dup) showEditDuplicate(dup);
  });

  editWordInput.addEventListener('input', () => {
    if (!editDupNotice.hidden) {
      const current = normalize(editWordInput.value);
      const flagged = editDupNotice.dataset.word;
      if (!flagged ? Boolean(current) : current !== flagged) clearEditNotice();
    }
  });

  editForm.addEventListener('submit', (e) => {
    if (e.submitter?.value === 'cancel') return;
    const newWord = cleanPick(editWordInput.value);
    if (!newWord) {
      e.preventDefault();
      showEditMissing();
      editWordInput.focus();
      return;
    }
    const dup = findWord(newWord, state.editingId);
    if (dup) {
      e.preventDefault();
      showEditDuplicate(dup);
      editWordInput.focus();
      toast(`“${dup.word}” is already in your list.`, 'bad');
    }
  });

  $('#edit-translate').addEventListener('click', async (e) => {
    const word = cleanPick(editWordInput.value);
    if (!word) { showEditMissing(); editWordInput.focus(); return; }
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const t = await translate(word);
      editForm.vi.value = t.text;
      if (t.alts) editForm.alts.value = t.alts;
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      btn.disabled = false;
    }
  });

  editDialog.addEventListener('close', () => {
    const action = editDialog.returnValue;
    editDialog.returnValue = '';
    const w = byId(state.editingId);
    state.editingId = null;
    clearEditNotice();
    if (action !== 'save' || !w) return;
    const newWord = cleanPick(editWordInput.value);
    if (!newWord) return;
    const dup = findWord(newWord, w.id);
    if (dup) { toast(`“${newWord}” is already in your list.`, 'bad'); return; }
    if (normalize(newWord) !== normalize(w.word)) {
      Object.assign(w, { audio: '', dictChecked: false, def: '' });
    }
    const newExample = editForm.example.value.trim();
    if (newExample !== w.example) w.exampleVi = '';
    Object.assign(w, {
      word: newWord,
      vi: editForm.vi.value.trim(),
      alts: editForm.alts.value.trim(),
      pos: editForm.pos.value.trim(),
      ipa: editForm.ipa.value.trim(),
      example: newExample
    });
    saveWords();
    toast('Saved · Đã lưu', 'ok');
    if (state.view === 'study') renderStudy();
    if (state.view === 'words') {
      renderWords();
      if (!addDupNotice.hidden) {
        const match = findWord(addWordInput.value);
        if (match) showAddDuplicate(match); else clearAddNotice();
      }
    }
    if (state.view === 'read') markKnownWords();
  });

  /* =========================================================
     READ: load files and pick words / phrases
     ========================================================= */
  const reader = $('#reader');
  const fileInput = $('#file-input');
  const loadStatus = $('#load-status');

  function openDocument(name, text) {
    const paras = toParagraphs(text);
    if (!paras.length) {
      toast('No readable text found. (Scanned PDFs/images are not supported.)', 'bad');
      return;
    }
    state.doc = { id: uid(), name, text };
    if (!Store.save('doc', state.doc)) toast('Opened. (Too large to remember after closing the app.)');
    renderReader();
    window.scrollTo({ top: 0 });
  }

  function renderReader() {
    const d = state.doc;
    $('#read-loader').hidden = Boolean(d);
    $('#doc-area').hidden = !d;
    if (!d) { hidePick(); return; }
    const docKey = d.id || (d.name + ':' + d.text.length);
    if (reader.dataset.doc === docKey) { markKnownWords(); return; } // already rendered

    const paras = toParagraphs(d.text);
    const tokenRe = /([\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*)/u;
    const frag = document.createDocumentFragment();
    let count = 0;
    for (const para of paras) {
      const p = document.createElement('p');
      para.split(tokenRe).forEach((part, i) => {
        if (!part) return;
        if (i % 2 === 1) {
          const span = document.createElement('span');
          span.className = 'w';
          span.textContent = part;
          p.append(span);
          count++;
        } else {
          p.append(part);
        }
      });
      frag.append(p);
    }
    reader.replaceChildren(frag);
    reader.dataset.doc = docKey;
    reader.dataset.baseMeta = `${plural(paras.length, 'paragraph', 'paragraphs')} · ${plural(count, 'word', 'words')}`;
    $('#doc-title').textContent = d.name;
    markKnownWords();
  }

  function markKnownWords() {
    if (!state.doc) return;
    const singleMap = new Map();
    const phrases = [];
    for (const w of state.words) {
      const norm = normalize(w.word);
      if (!norm) continue;
      const parts = norm.split(' ');
      if (parts.length === 1) singleMap.set(norm, w);
      else phrases.push({ parts, word: w });
    }
    phrases.sort((a, b) => b.parts.length - a.parts.length);

    const detectedIds = new Set();
    for (const s of reader.querySelectorAll('.w')) {
      s.classList.remove('known');
      s.removeAttribute('title');
    }

    const separatedOnlyBySpace = (a, b) => {
      const next = a.nextSibling;
      if (next === b) return true;
      return Boolean(next && next.nodeType === 3 && next.nextSibling === b && /^\s+$/.test(next.textContent));
    };

    for (const p of reader.querySelectorAll('p')) {
      const spans = [...p.querySelectorAll('.w')];
      const norms = spans.map((s) => normalize(s.textContent));

      for (let i = 0; i < spans.length; i++) {
        for (const ph of phrases) {
          const len = ph.parts.length;
          if (i + len > spans.length) continue;
          let ok = true;
          for (let k = 0; k < len; k++) {
            if (norms[i + k] !== ph.parts[k]) { ok = false; break; }
            if (k > 0 && !separatedOnlyBySpace(spans[i + k - 1], spans[i + k])) { ok = false; break; }
          }
          if (ok) {
            detectedIds.add(ph.word.id);
            const tip = `Already in My Words: “${ph.word.word}” — ${ph.word.vi || 'no meaning yet'} (${STATUS[ph.word.status]})`;
            for (let k = 0; k < len; k++) {
              spans[i + k].classList.add('known');
              spans[i + k].title ||= tip;
            }
          }
        }
      }

      for (let i = 0; i < spans.length; i++) {
        const w = singleMap.get(norms[i]);
        if (w) {
          detectedIds.add(w.id);
          spans[i].classList.add('known');
          spans[i].title = `Already in My Words: “${w.word}” — ${w.vi || 'no meaning yet'} (${STATUS[w.status]})`;
        }
      }
    }

    state.detectedKnownIds = [...detectedIds];
    const baseMeta = reader.dataset.baseMeta || '';
    const nKnown = state.detectedKnownIds.length;
    $('#doc-meta').textContent = baseMeta
      ? `${baseMeta} · ${nKnown} already in My Words`
      : `${nKnown} already in My Words`;
    const studyKnownBtn = $('#doc-study-known');
    studyKnownBtn.hidden = nKnown === 0;
    if (nKnown > 0) studyKnownBtn.textContent = `Review detected (${nKnown})`;
    if (state.pick) showPick();
  }

  async function handleFile(file) {
    if (!file) return;
    loadStatus.textContent = `Reading “${file.name}”… · Đang đọc tệp…`;
    try {
      const text = await extractText(file, (page, total) => {
        loadStatus.textContent = `Reading page ${page} of ${total}…`;
      });
      loadStatus.textContent = '';
      openDocument(file.name, text);
    } catch (err) {
      console.error(err);
      loadStatus.textContent = '';
      toast(err.message || 'Could not read this file.', 'bad');
    } finally {
      fileInput.value = '';
    }
  }

  $('#file-btn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => handleFile(fileInput.files[0]));

  const drop = $('#drop-zone');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    handleFile(e.dataTransfer.files[0]);
  });
  // Don't let the browser open a file dropped next to the drop zone
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  const pasteToggle = $('#paste-toggle');
  const pasteForm = $('#paste-form');
  pasteToggle.addEventListener('click', () => {
    pasteForm.hidden = !pasteForm.hidden;
    pasteToggle.setAttribute('aria-expanded', String(!pasteForm.hidden));
    if (!pasteForm.hidden) $('#paste-text').focus();
  });
  pasteForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#paste-text').value;
    if (!text.trim()) return;
    openDocument('Pasted text', text);
    $('#paste-text').value = '';
  });

  $('#doc-study-known').addEventListener('click', () => {
    startSession(state.detectedKnownIds, `Words in ${state.doc?.name || 'document'}`);
  });

  $('#doc-close').addEventListener('click', () => {
    state.doc = null;
    state.detectedKnownIds = [];
    Store.remove('doc');
    reader.replaceChildren();
    delete reader.dataset.doc;
    delete reader.dataset.baseMeta;
    renderReader();
  });

  /* ----- Selecting words / phrases ----- */
  function contextOf(range) {
    const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const p = startEl?.closest('#reader p');
    if (!p) return '';
    const pre = document.createRange();
    pre.selectNodeContents(p);
    pre.setEnd(range.startContainer, range.startOffset);
    const text = p.textContent;
    const start = pre.toString().length;
    const end = Math.min(text.length, start + range.toString().length);
    let a = start;
    while (a > 0 && !/[.!?…]/.test(text[a - 1])) a--;
    let b = end;
    while (b < text.length && !/[.!?…]/.test(text[b])) b++;
    while (b < text.length && /[.!?…"'”’)]/.test(text[b])) b++;
    let sentence = text.slice(a, b).trim();
    if (sentence.length > 300) {
      sentence = `…${text.slice(Math.max(0, start - 120), Math.min(text.length, end + 120)).trim()}…`;
    }
    return sentence;
  }

  function pickRange(range) {
    let text = cleanPick(range.toString());
    if (!text) return;
    if (text.split(' ').length > MAX_PICK_WORDS) {
      state.pick = { text, tooLong: true };
      showPick();
      return;
    }
    if (state.pick && state.pick.text.toLowerCase() === text.toLowerCase()) return;
    const context = contextOf(range);
    // "The" at the start of a sentence → "the" (but keep "I" and ALL-CAPS words)
    if (/^[A-Z][a-z'’-]*(\s[a-z'’-]+)*$/.test(text) && !/^I(\s|'|’|$)/.test(text) &&
        trimPunct(context).startsWith(text)) {
      text = text[0].toLowerCase() + text.slice(1);
    }
    const existing = findWord(text);
    const pick = { text, context, vi: existing?.vi || '', alts: existing?.alts || '', loading: !existing?.vi };
    state.pick = pick;
    pick.promise = existing?.vi
      ? Promise.resolve()
      : translate(text)
        .then((t) => { pick.vi = t.text; pick.alts = t.alts; })
        .catch((err) => { pick.error = err.message; })
        .finally(() => { pick.loading = false; if (state.pick === pick) showPick(); });
    showPick();
  }

  function showPick() {
    const p = state.pick;
    if (!p) return;
    $('#pick-bar').hidden = false;
    $('#pick-word').textContent = p.text;
    const vi = $('#pick-vi');
    const badges = $('#pick-existing');
    const saveBtn = $('#pick-save');
    const editBtn = $('#pick-edit');
    const learnBtn = $('#pick-learn');
    vi.className = '';

    if (p.tooLong) {
      badges.hidden = true;
      editBtn.hidden = true;
      saveBtn.disabled = learnBtn.disabled = true;
      saveBtn.textContent = '＋ Save';
      learnBtn.textContent = 'Learn now →';
      vi.textContent = `Please select a shorter phrase (max ${MAX_PICK_WORDS} words). · Hãy chọn cụm từ ngắn hơn.`;
      vi.className = 'error';
      return;
    }

    const existing = findWord(p.text);
    if (existing) {
      badges.hidden = false;
      badges.innerHTML = `<span class="badge mastered">Saved</span>` +
        `<span class="badge ${existing.status}">${STATUS[existing.status]}</span>`;
      editBtn.hidden = false;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saved';
      learnBtn.disabled = false;
      learnBtn.textContent = existing.status === 'new' ? 'Learn' : 'Review';
      const shownVi = existing.vi || p.vi;
      if (shownVi) vi.textContent = shownVi;
      else if (p.loading) vi.textContent = 'Translating…';
      else { vi.textContent = 'No meaning saved yet — click Edit.'; vi.className = 'error'; }
      return;
    }

    badges.hidden = true;
    editBtn.hidden = true;
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save';
    learnBtn.disabled = false;
    learnBtn.textContent = 'Learn';
    if (p.vi) vi.textContent = p.vi;
    else if (p.loading) vi.textContent = 'Translating…';
    else { vi.textContent = 'Could not translate (offline?). You can still save it.'; vi.className = 'error'; }
  }

  function hidePick() {
    $('#pick-bar').hidden = true;
    state.pick = null;
  }

  function savePicked(p) {
    let w = findWord(p.text);
    if (w) {
      if (p.context && (w.source === 'file' || !w.example)) {
        if (w.example !== p.context) { w.example = p.context; w.exampleVi = ''; }
      }
      if (!w.vi && p.vi) { w.vi = p.vi; w.alts = p.alts; }
    } else {
      w = makeWord({
        word: p.text, vi: p.vi, alts: p.alts, example: p.context,
        source: 'file', doc: state.doc?.name || ''
      });
      state.words.push(w);
    }
    saveWords();
    markKnownWords();
    return w;
  }

  let pointerDown = false;
  reader.addEventListener('pointerdown', () => { pointerDown = true; });
  document.addEventListener('pointerup', (e) => {
    if (!pointerDown) return;
    pointerDown = false;
    setTimeout(() => {
      const sel = getSelection();
      if (sel.rangeCount && !sel.isCollapsed && reader.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        pickRange(sel.getRangeAt(0));
        return;
      }
      // Simple click on a word → select it
      const span = e.target.closest?.('#reader .w');
      if (span) {
        const range = document.createRange();
        range.selectNodeContents(span);
        sel.removeAllRanges();
        sel.addRange(range);
        pickRange(range);
      }
    }, 0);
  });
  // Keyboard / touch selection handles
  document.addEventListener('selectionchange', debounce(() => {
    if (pointerDown || state.view !== 'read') return;
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (reader.contains(range.commonAncestorContainer)) pickRange(range);
  }, 500));

  $('#pick-speak').addEventListener('click', () => {
    const p = state.pick;
    if (p) speakText(p.text, false, findWord(p.text)?.audio);
  });
  $('#pick-edit').addEventListener('click', () => {
    const p = state.pick;
    const existing = p && findWord(p.text);
    if (existing) openEdit(existing.id);
  });
  $('#pick-save').addEventListener('click', async (e) => {
    const p = state.pick;
    if (!p || p.tooLong) return;
    if (findWord(p.text)) {
      showPick();
      toast(`“${p.text}” is already in My Words · Đã có sẵn`);
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await p.promise;
      if (findWord(p.text)) {
        if (state.pick === p) showPick();
        return;
      }
      savePicked(p);
      if (state.pick === p) showPick();
      toast(`Saved “${p.text}” to My Words · Đã lưu`, 'ok');
    } finally {
      if (state.pick === p) showPick();
    }
  });
  $('#pick-learn').addEventListener('click', async (e) => {
    const p = state.pick;
    if (!p || p.tooLong) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await p.promise;
      const w = savePicked(p);
      if (state.pick === p) hidePick();
      getSelection().removeAllRanges();
      startSession([w.id], w.word);
    } finally {
      btn.disabled = false;
    }
  });
  $('#pick-close').addEventListener('click', () => {
    hidePick();
    getSelection().removeAllRanges();
  });

  /* =========================================================
     SETTINGS DIALOG
     ========================================================= */
  const settingsDialog = $('#settings-dialog');
  const settingsForm = $('#settings-form');
  const voiceSelect = $('#voice-select');

  function fillVoices() {
    const voices = Speech.voices;
    if (!Speech.supported) {
      voiceSelect.innerHTML = '<option value="">Speech not supported in this browser</option>';
      voiceSelect.disabled = true;
      return;
    }
    voiceSelect.innerHTML = voices.length
      ? voices.map((v) => `<option value="${esc(v.voiceURI)}">${esc(v.name)} (${esc(v.lang)})</option>`).join('')
      : '<option value="">Default English voice</option>';
    const chosen = Speech.pickVoice(state.settings.voiceURI);
    if (chosen) voiceSelect.value = chosen.voiceURI;
  }

  function fillSettings() {
    const s = state.settings;
    fillVoices();
    settingsForm.rate.value = s.rate;
    $('#rate-out').textContent = `${Number(s.rate).toFixed(2)}×`;
    for (const k of ['autoPlay', 'useRecordings', 'showLetters', 'audioInTest']) settingsForm[k].checked = Boolean(s[k]);
  }

  $('#settings-btn').addEventListener('click', () => {
    fillSettings();
    settingsDialog.showModal();
  });

  settingsForm.addEventListener('input', () => {
    const s = state.settings;
    s.voiceURI = voiceSelect.value;
    s.rate = Number(settingsForm.rate.value);
    for (const k of ['autoPlay', 'useRecordings', 'showLetters', 'audioInTest']) s[k] = settingsForm[k].checked;
    $('#rate-out').textContent = `${s.rate.toFixed(2)}×`;
    saveSettings();
  });

  settingsDialog.addEventListener('close', () => {
    settingsDialog.returnValue = '';
    if (state.view === 'study' && state.session?.phase === 'test') {
      // re-render so letter-box / audio settings apply, keeping what was typed
      const typed = $('#answer')?.value || '';
      renderStudy();
      if ($('#answer')) { $('#answer').value = typed; fillSlots(typed); }
    }
  });

  $('#voice-test').addEventListener('click', () => speakText('Hello! Welcome to WordBridge. Let\'s learn English together.'));

  $('#export-btn').addEventListener('click', () => {
    const data = JSON.stringify({ app: 'WordBridge', version: 1, exported: new Date().toISOString(), words: state.words, settings: state.settings }, null, 2);
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `wordbridge-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $('#import-btn').addEventListener('click', () => $('#import-input').click());
  $('#import-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.words)) throw new Error('bad file');
      let added = 0;
      let updated = 0;
      const validStatuses = new Set(['new', 'learning', 'mastered']);
      const validSources = new Set(['starter', 'custom', 'file', 'call']);
      const sanitize = (raw) => {
        const word = cleanPick(raw.word);
        if (!word) return null;
        return {
          word,
          vi: typeof raw.vi === 'string' ? raw.vi.trim() : '',
          alts: typeof raw.alts === 'string' ? raw.alts.trim() : '',
          pos: typeof raw.pos === 'string' ? raw.pos.trim() : '',
          ipa: typeof raw.ipa === 'string' ? raw.ipa.trim() : '',
          audio: typeof raw.audio === 'string' ? raw.audio : '',
          def: typeof raw.def === 'string' ? raw.def : '',
          example: typeof raw.example === 'string' ? raw.example.trim() : '',
          exampleVi: typeof raw.exampleVi === 'string' ? raw.exampleVi.trim() : '',
          source: validSources.has(raw.source) ? raw.source : 'custom',
          doc: typeof raw.doc === 'string' ? raw.doc : '',
          status: validStatuses.has(raw.status) ? raw.status : 'new',
          streak: Number.isFinite(Number(raw.streak)) ? Math.max(0, Number(raw.streak)) : 0,
          correct: Number.isFinite(Number(raw.correct)) ? Math.max(0, Number(raw.correct)) : 0,
          fails: Number.isFinite(Number(raw.fails)) ? Math.max(0, Number(raw.fails)) : 0,
          added: Number.isFinite(Number(raw.added)) ? Number(raw.added) : Date.now(),
          last: Number.isFinite(Number(raw.last)) ? Number(raw.last) : 0,
          dictChecked: Boolean(raw.dictChecked)
        };
      };
      for (const raw of data.words) {
        if (!raw || typeof raw.word !== 'string') continue;
        const clean = sanitize(raw);
        if (!clean) continue;
        const existing = findWord(clean.word);
        if (existing) { Object.assign(existing, clean, { id: existing.id }); updated++; }
        else { state.words.push(makeWord({ ...clean, id: uid() })); added++; }
      }
      saveWords();
      toast(`Imported: ${added} new, ${updated} updated`, 'ok');
      if (state.view === 'words') renderWords();
      if (state.view === 'study' && !state.session) renderStudy();
      if (state.view === 'read') markKnownWords();
    } catch {
      toast('This is not a valid WordBridge backup file.', 'bad');
    }
  });

  $('#reset-btn').addEventListener('click', () => {
    if (!confirm('Reset learning progress for ALL words? Your words are kept. · Đặt lại tiến độ học?')) return;
    for (const w of state.words) Object.assign(w, { status: 'new', streak: 0, correct: 0, fails: 0, last: 0 });
    saveWords();
    state.session = null;
    toast('Progress reset · Đã đặt lại', 'ok');
    if (state.view === 'study') renderStudy();
    if (state.view === 'words') renderWords();
    if (state.view === 'read') markKnownWords();
  });

  // Light-dismiss fallback for browsers without <dialog closedby> support
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
      dialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e, dialog)) dialog.close(); });
    }
  }

  /* ---------------- Shared API (used by js/captions.js, js/checker.js) ---------------- */
  window.WBApp = {
    $, $$, esc, uid, toast, normalize, cleanPick, trimPunct, debounce, STATUS, ICON,
    getView: () => state.view,
    words: () => state.words,
    findWord, byId, saveWords, startSession, openEdit, speakText, showView,
    addWord(props) {
      const w = makeWord(props);
      state.words.push(w);
      saveWords();
      return w;
    }
  };

  /* ---------------- Init ---------------- */
  Speech.init();
  Speech.onVoices(() => { if (settingsDialog.open) fillVoices(); });
  showView('study');
})();
