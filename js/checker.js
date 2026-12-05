/* WordBridge – Sentence checker: English grammar checking (wrong words crossed out,
   correct words in green) with English → Vietnamese translation only. */
(() => {
  'use strict';

  const App = window.WBApp;
  const { Store, translate, checkGrammar } = window.WB;
  const { $, esc, uid, toast, ICON } = App;

  const MAX_HISTORY = 20;
  const MAX_CHARS = 2000;
  const TOK_RE = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|\s+|[^\p{L}\p{N}\s]+/gu;

  let history = Store.load('sentenceHistory', []);
  if (!Array.isArray(history)) history = [];
  const saveHistory = () => Store.save('sentenceHistory', history.slice(0, MAX_HISTORY));

  let current = null; // { original, passes, corrected, vi, viError, detectedLang, detectedConfidence }
  let activeReq = 0;

  /* ---------------- Elements ---------------- */
  const form = $('#chk-form');
  const input = $('#chk-input');
  const charCount = $('#chk-char-count');
  const errorBox = $('#chk-error');
  const submitBtn = $('#chk-submit');
  const loadingEl = $('#chk-loading');
  const resultPanel = $('#chk-result');
  const badgeEl = $('#chk-badge');
  const langNote = $('#chk-lang-note');
  const diffEl = $('#chk-diff');
  const correctedEl = $('#chk-corrected');
  const viEl = $('#chk-vi');
  const issuesWrap = $('#chk-issues-wrap');
  const issuesList = $('#chk-issues');
  const historyList = $('#chk-history');
  const historyClearBtn = $('#chk-history-clear');

  /* ---------------- Helpers ---------------- */
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function updateCharCount() {
    charCount.textContent = `${input.value.length} / ${MAX_CHARS}`;
  }

  function showError(msg) {
    input.setAttribute('aria-invalid', 'true');
    input.setCustomValidity(msg);
    errorBox.textContent = msg;
    errorBox.hidden = false;
  }

  function clearError() {
    input.removeAttribute('aria-invalid');
    input.setCustomValidity('');
    errorBox.hidden = true;
    errorBox.textContent = '';
  }

  /* ---------------- LanguageTool match application ---------------- */
  function normalizeMatches(text, rawMatches) {
    const sorted = [...rawMatches].sort((a, b) => a.offset - b.offset || b.length - a.length);
    const picked = [];
    let cursor = 0;
    for (const m of sorted) {
      const start = Number(m.offset);
      const len = Number(m.length);
      if (!Number.isFinite(start) || !Number.isFinite(len) || start < 0 || start + len > text.length) continue;
      if (start < cursor) continue; // skip overlapping match
      const reps = (m.replacements || [])
        .map((r) => String(r?.value ?? ''))
        .filter((v, idx, arr) => arr.indexOf(v) === idx)
        .slice(0, 5);
      picked.push({
        offset: start,
        length: len,
        bad: text.slice(start, start + len),
        message: m.message || m.shortMessage || 'Grammar or spelling issue',
        shortMessage: m.shortMessage || '',
        category: m.rule?.category?.name || 'Grammar',
        replacements: reps,
        chosen: reps.length ? 0 : -1
      });
      cursor = start + len;
    }
    return picked;
  }

  function applyMatches(base, matches) {
    let out = '';
    let pos = 0;
    for (const m of matches) {
      out += base.slice(pos, m.offset);
      if (m.chosen >= 0 && m.chosen < m.replacements.length) {
        out += m.replacements[m.chosen];
      } else {
        out += base.slice(m.offset, m.offset + m.length);
      }
      pos = m.offset + m.length;
    }
    out += base.slice(pos);
    return out;
  }

  /* ---------------- Word-level diff (LCS) ---------------- */
  function tokenize(text) {
    return text.match(TOK_RE) || [];
  }

  function diffWords(orig, corr) {
    const a = tokenize(orig);
    const b = tokenize(corr);

    // Strip common prefix and suffix for speed
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

    const aMid = a.slice(pre, a.length - suf);
    const bMid = b.slice(pre, b.length - suf);
    const n = aMid.length;
    const m = bMid.length;

    const ops = [];
    if (pre > 0) ops.push({ type: 'eq', text: a.slice(0, pre).join('') });

    if (n === 0 && m > 0) {
      ops.push({ type: 'ins', text: bMid.join('') });
    } else if (m === 0 && n > 0) {
      ops.push({ type: 'del', text: aMid.join('') });
    } else if (n > 0 && m > 0) {
      // Guard against pathological huge inputs
      if (n * m > 350000) {
        ops.push({ type: 'del', text: aMid.join('') });
        ops.push({ type: 'ins', text: bMid.join('') });
      } else {
        const w = m + 1;
        const dp = new Int32Array((n + 1) * w);
        for (let i = n - 1; i >= 0; i--) {
          const row = i * w;
          const next = (i + 1) * w;
          for (let j = m - 1; j >= 0; j--) {
            dp[row + j] = aMid[i] === bMid[j]
              ? dp[next + j + 1] + 1
              : Math.max(dp[next + j], dp[row + j + 1]);
          }
        }
        let i = 0;
        let j = 0;
        while (i < n || j < m) {
          if (i < n && j < m && aMid[i] === bMid[j]) {
            ops.push({ type: 'eq', text: aMid[i++] });
            j++;
          } else if (i < n && (j === m || dp[(i + 1) * w + j] >= dp[i * w + j + 1])) {
            ops.push({ type: 'del', text: aMid[i++] });
          } else {
            ops.push({ type: 'ins', text: bMid[j++] });
          }
        }
      }
    }

    if (suf > 0) ops.push({ type: 'eq', text: a.slice(a.length - suf).join('') });

    // Merge consecutive ops of the same type and normalize del-before-ins pairs
    const merged = [];
    for (const op of ops) {
      const prev = merged.at(-1);
      if (prev && prev.type === op.type) prev.text += op.text;
      else merged.push({ ...op });
    }
    for (let k = 0; k < merged.length - 1; k++) {
      if (merged[k].type === 'ins' && merged[k + 1].type === 'del') {
        [merged[k], merged[k + 1]] = [merged[k + 1], merged[k]];
      }
    }
    return merged;
  }

  function renderDiffHTML(orig, corr) {
    const ops = diffWords(orig, corr);
    let html = '';
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op.type === 'eq') {
        html += esc(op.text);
        continue;
      }
      // Keep leading/trailing whitespace outside <del>/<ins> chips
      const lead = op.text.match(/^\s+/)?.[0] || '';
      const trail = op.text.match(/\s+$/)?.[0] || '';
      const core = op.text.trim();
      if (!core) {
        if (op.type === 'ins') html += esc(op.text);
        continue;
      }
      if (op.type === 'del') {
        const next = ops[i + 1];
        const nextCore = next?.type === 'ins' ? next.text.trim() : '';
        html += esc(lead) + `<del class="chk-del">${esc(core)}</del>`;
        if (nextCore) html += ' ';
        else html += esc(trail);
      } else {
        html += esc(lead) + `<ins class="chk-ins">${esc(core)}</ins>` + esc(trail);
      }
    }
    return html;
  }

  /* ---------------- Core check flow ---------------- */
  async function checkSentence(rawText) {
    const text = String(rawText || '').replace(/\r\n?/g, '\n').trim();
    if (!text) {
      showError('Please enter an English sentence to check. · Hãy nhập câu tiếng Anh.');
      input.focus();
      return;
    }
    clearError();
    const reqId = ++activeReq;
    submitBtn.disabled = true;
    loadingEl.hidden = false;

    try {
      // Pass 1: initial grammar + spelling check
      const res1 = await checkGrammar(text);
      if (reqId !== activeReq) return;
      const matches1 = normalizeMatches(text, res1.matches);
      const pass1Text = applyMatches(text, matches1);

      const passes = [{ base: text, matches: matches1 }];
      let corrected = pass1Text;

      // Pass 2: if pass 1 changed the sentence (e.g. fixed "dont" → "don't"), run one follow-up pass
      // to catch grammar issues that became visible after spelling fixes.
      if (pass1Text !== text) {
        try {
          const res2 = await checkGrammar(pass1Text);
          if (reqId !== activeReq) return;
          const matches2 = normalizeMatches(pass1Text, res2.matches);
          if (matches2.length) {
            passes.push({ base: pass1Text, matches: matches2 });
            corrected = applyMatches(pass1Text, matches2);
          }
        } catch {
          // Pass 2 is best-effort; keep Pass 1 result if rate-limited or timed out.
        }
      }

      // Translate the corrected English sentence into Vietnamese (English → Vietnamese only)
      let vi = '';
      let viError = '';
      try {
        vi = (await translate(corrected)).text;
      } catch (err) {
        viError = err.message || 'Could not translate to Vietnamese right now.';
      }
      if (reqId !== activeReq) return;

      current = {
        original: text,
        passes,
        corrected,
        vi,
        viError,
        detectedLang: res1.detectedLang,
        detectedConfidence: res1.detectedConfidence
      };

      pushHistory(current);
      renderResult();
      resultPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (err) {
      if (reqId !== activeReq) return;
      showError(err.message || 'Could not check this sentence right now.');
    } finally {
      if (reqId === activeReq) {
        submitBtn.disabled = false;
        loadingEl.hidden = true;
      }
    }
  }

  async function selectAlternative(passIdx, matchIdx, repIdx) {
    if (!current || !current.passes[passIdx]) return;
    const pass = current.passes[passIdx];
    const match = pass.matches[matchIdx];
    if (!match || repIdx < 0 || repIdx >= match.replacements.length) return;

    match.chosen = repIdx;
    // If user changes a Pass 1 alternative when Pass 2 exists, drop Pass 2 because offsets would shift.
    if (passIdx === 0 && current.passes.length > 1) {
      current.passes = [pass];
    }
    const lastPass = current.passes.at(-1);
    current.corrected = applyMatches(lastPass.base, lastPass.matches);
    current.vi = '';
    current.viError = '';
    renderResult();

    const reqId = ++activeReq;
    try {
      const t = await translate(current.corrected);
      if (reqId !== activeReq || !current) return;
      current.vi = t.text;
    } catch (err) {
      if (reqId !== activeReq || !current) return;
      current.viError = err.message || 'Could not translate to Vietnamese right now.';
    }
    pushHistory(current, true);
    renderResult();
  }

  /* ---------------- Render result & history ---------------- */
  function countIssues(item) {
    if (item.passes.length) return item.passes.reduce((sum, p) => sum + p.matches.length, 0);
    return item.savedIssueCount || 0;
  }

  function renderResult() {
    if (!current) {
      resultPanel.hidden = true;
      return;
    }
    resultPanel.hidden = false;
    const { original, corrected, vi, viError, detectedLang, detectedConfidence } = current;
    const hasDiff = original !== corrected;
    const totalIssues = countIssues(current);

    if (hasDiff || totalIssues > 0) {
      const n = Math.max(totalIssues, hasDiff ? 1 : 0);
      badgeEl.className = 'badge learning';
      badgeEl.textContent = `${plural(n, 'issue', 'issues')}`;
    } else {
      badgeEl.className = 'badge mastered';
      badgeEl.textContent = '✓ No issues';
    }

    // Warn gently if user typed Vietnamese into an English → Vietnamese checker
    if (/^vi\b/i.test(detectedLang || '') && detectedConfidence >= 0.7) {
      langNote.hidden = false;
      langNote.innerHTML = `<div class="dup-text"><strong>English → Vietnamese only:</strong>
        Please enter an English sentence to check its grammar and translate to Vietnamese.</div>`;
    } else {
      langNote.hidden = true;
      langNote.innerHTML = '';
    }

    diffEl.innerHTML = hasDiff
      ? renderDiffHTML(original, corrected)
      : `${esc(original)} <span class="chk-perfect">✓ Correct</span>`;

    correctedEl.textContent = corrected;

    if (vi) {
      viEl.className = 'vi-main';
      viEl.textContent = vi;
    } else if (viError) {
      viEl.className = 'vi-main chk-vi-err';
      viEl.textContent = viError;
    } else {
      viEl.className = 'vi-main chk-vi-loading';
      viEl.textContent = 'Translating… · Đang dịch…';
    }

    // Grammar details list (clickable alternative suggestions when available)
    const flatIssues = [];
    current.passes.forEach((pass, pIdx) => {
      pass.matches.forEach((m, mIdx) => flatIssues.push({ pIdx, mIdx, m }));
    });

    if (flatIssues.length) {
      issuesWrap.hidden = false;
      issuesList.innerHTML = flatIssues.map(({ pIdx, mIdx, m }) => {
        const chips = m.replacements.length
          ? `<div class="chk-reps">${m.replacements.map((rep, rIdx) => `
              <button type="button" class="chk-rep${m.chosen === rIdx ? ' active' : ''}"
                      data-p="${pIdx}" data-m="${mIdx}" data-r="${rIdx}"
                      aria-pressed="${m.chosen === rIdx}">${esc(rep || '(remove)')}</button>`).join('')}</div>`
          : '';
        return `
          <li class="chk-issue">
            <div class="chk-issue-head">
              <span class="badge new">${esc(m.category)}</span>
              ${m.bad ? `<del class="chk-del">${esc(m.bad)}</del>` : ''}
              ${m.chosen >= 0 && m.replacements[m.chosen] !== undefined
                ? `<span aria-hidden="true">→</span> <ins class="chk-ins">${esc(m.replacements[m.chosen] || '(remove)')}</ins>`
                : ''}
            </div>
            <p class="chk-issue-msg">${esc(m.message)}</p>
            ${chips}
          </li>`;
      }).join('');
    } else {
      issuesWrap.hidden = true;
      issuesList.innerHTML = '';
    }
  }

  function pushHistory(item, replaceTop = false) {
    const entry = {
      id: replaceTop && history[0]?.original === item.original ? history[0].id : uid(),
      original: item.original,
      corrected: item.corrected,
      vi: item.vi,
      issueCount: countIssues(item),
      t: Date.now()
    };
    const idx = history.findIndex((h) => h.original === entry.original);
    if (idx >= 0) history.splice(idx, 1);
    history.unshift(entry);
    if (history.length > MAX_HISTORY) history = history.slice(0, MAX_HISTORY);
    saveHistory();
    renderHistory();
  }

  function renderHistory() {
    historyClearBtn.hidden = history.length === 0;
    historyList.innerHTML = history.length ? history.map((h) => `
      <li class="word-item chk-hist-item" data-id="${h.id}">
        <div class="wi-main">
          <b lang="en">${esc(h.corrected)}</b>
          ${h.original !== h.corrected ? `<span class="chk-hist-orig" lang="en">Original: ${esc(h.original)}</span>` : ''}
          ${h.vi ? `<span class="wi-vi" lang="vi">${esc(h.vi)}</span>` : ''}
        </div>
        <div class="wi-actions">
          <button type="button" class="btn small ghost" data-act="open">Open</button>
          <button type="button" class="icon-btn" data-act="speak" aria-label="Listen to ${esc(h.corrected.slice(0, 40))}">${ICON.speak}</button>
          <button type="button" class="icon-btn" data-act="delete" aria-label="Delete ${esc(h.corrected.slice(0, 40))}">${ICON.trash}</button>
        </div>
      </li>`).join('') : '<li class="empty">No sentences checked yet.</li>';
  }

  /* ---------------- Events ---------------- */
  input.addEventListener('input', () => {
    updateCharCount();
    if (!errorBox.hidden && input.value.trim()) clearError();
  });

  // IME-safe Ctrl+Enter / Cmd+Enter submit
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (submitBtn.disabled) return;
    checkSentence(input.value);
  });

  $('#chk-clear').addEventListener('click', () => {
    activeReq++;
    submitBtn.disabled = false;
    loadingEl.hidden = true;
    input.value = '';
    updateCharCount();
    clearError();
    current = null;
    renderResult();
    input.focus();
  });

  $('#chk-speak').addEventListener('click', () => {
    if (current?.corrected) App.speakText(current.corrected, false);
  });
  $('#chk-speak-slow').addEventListener('click', () => {
    if (current?.corrected) App.speakText(current.corrected, true);
  });
  $('#chk-copy').addEventListener('click', async () => {
    if (!current?.corrected) return;
    try {
      await navigator.clipboard.writeText(current.corrected);
      toast('Corrected sentence copied · Đã sao chép', 'ok');
    } catch {
      toast('Could not copy to clipboard.', 'bad');
    }
  });

  issuesList.addEventListener('click', (e) => {
    const btn = e.target.closest('.chk-rep');
    if (!btn) return;
    selectAlternative(Number(btn.dataset.p), Number(btn.dataset.m), Number(btn.dataset.r));
  });

  historyList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = btn.closest('.chk-hist-item')?.dataset.id;
    const item = history.find((h) => h.id === id);
    if (!item) return;
    switch (btn.dataset.act) {
      case 'open':
        activeReq++;
        submitBtn.disabled = false;
        loadingEl.hidden = true;
        clearError();
        input.value = item.original;
        updateCharCount();
        current = {
          original: item.original,
          passes: [],
          savedIssueCount: item.issueCount || 0,
          corrected: item.corrected,
          vi: item.vi,
          viError: '',
          detectedLang: 'en',
          detectedConfidence: 1
        };
        renderResult();
        resultPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        break;
      case 'speak':
        App.speakText(item.corrected, false);
        break;
      case 'delete':
        history = history.filter((h) => h.id !== id);
        saveHistory();
        renderHistory();
        toast('Deleted · Đã xoá');
        break;
    }
  });

  historyClearBtn.addEventListener('click', () => {
    if (!confirm('Clear all recent sentence checks? · Xoá tất cả câu đã kiểm tra?')) return;
    history = [];
    saveHistory();
    renderHistory();
    toast('History cleared · Đã xoá lịch sử');
  });

  document.addEventListener('wb:view', (e) => {
    if (e.detail === 'checker') {
      updateCharCount();
      renderHistory();
    }
  });

  /* ---------------- Init ---------------- */
  updateCharCount();
  renderHistory();
})();
