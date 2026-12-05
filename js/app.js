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
    download: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>'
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

  /* ---------------- Views ---------------- */
  function showView(name, opts = {}) {
    state.view = name;
    $$('.tab').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === name)));
    $$('.view').forEach((v) => { v.hidden = v.id !== `view-${name}`; });
    if (name !== 'study') Speech.stop();
    if (name === 'study') renderStudy(opts);
    if (name === 'words') renderWords();
    if (name === 'read') renderReader();
    document.dispatchEvent(new CustomEvent('wb:view', { detail: name }));
    window.scrollTo({ top: 0 });
  }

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

  function audioButtons() {
    return `
      <div class="row center">
        <button type="button" class="btn audio small" data-act="speak">${ICON.speak} Listen</button>
        <button type="button" class="btn audio small" data-act="speak-slow">Slow</button>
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
          ${audioButtons()}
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
        ${audioButtons()}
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
      case 'speak': speakWord(w); break;
      case 'speak-slow': speakWord(w, true); break;
      case 'speak-example': speakText(w?.example); break;
      case 'test':
        Speech.stop();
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
      case 'edit': openEdit(w.id); break;
      case 'quit':
      case 'home':
        Speech.stop();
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
