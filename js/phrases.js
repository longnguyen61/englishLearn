/* WordBridge – Phrase & Sentence Learning + Common English Sentence Structures */
(() => {
  'use strict';

  const App = window.WBApp;
  const { Store, translate, Speech, extractText, toParagraphs } = window.WB;
  const { $, $$, esc, uid, toast, normalize, debounce, STATUS, ICON } = App;

  const MAX_TRIES = 5;
  const MASTER_STREAK = 3;
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const ICON_BOOK = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';

  /* =========================================================
     STATIC DATA: COMMON ENGLISH SENTENCE STRUCTURES
     ========================================================= */
  const STRUCTURE_GROUPS = [
    {
      id: 'core',
      label: '5 Core Patterns',
      vi: '5 mẫu câu nền tảng',
      items: [
        {
          formula: 'S + V',
          title: 'Subject + Intransitive Verb',
          vi: 'Chủ ngữ + Động từ (không cần tân ngữ theo sau).',
          examples: [
            { en: 'The baby is sleeping.', vi: 'Em bé đang ngủ.' },
            { en: 'The rain stopped in the afternoon.', vi: 'Cơn mưa đã tạnh vào buổi chiều.' }
          ]
        },
        {
          formula: 'S + V + O',
          title: 'Subject + Verb + Object',
          vi: 'Chủ ngữ + Động từ + Tân ngữ (mẫu câu phổ biến nhất trong tiếng Anh).',
          examples: [
            { en: 'I drink coffee every morning.', vi: 'Tôi uống cà phê mỗi sáng.' },
            { en: 'She found a new job.', vi: 'Cô ấy đã tìm được một công việc mới.' }
          ]
        },
        {
          formula: 'S + be / LV + Adj / Noun',
          title: 'Subject + Linking Verb + Complement',
          vi: 'Mô tả tính chất hoặc danh phận (be, look, feel, sound, become, seem).',
          examples: [
            { en: 'This pho is delicious.', vi: 'Món phở này ngon.' },
            { en: 'She looks very happy today.', vi: 'Hôm nay cô ấy trông rất vui.' }
          ]
        },
        {
          formula: 'S + V + IO + DO',
          title: 'Verb + Indirect Object + Direct Object',
          vi: 'Làm gì cho ai (give, send, tell, ask, show, buy + người + vật).',
          examples: [
            { en: 'Can I ask you a question?', vi: 'Tôi có thể hỏi bạn một câu hỏi không?' },
            { en: 'She sent me a message yesterday.', vi: 'Hôm qua cô ấy đã gửi cho tôi một tin nhắn.' }
          ]
        },
        {
          formula: 'S + V + O + Adj / Noun',
          title: 'Verb + Object + Object Complement',
          vi: 'Làm cho ai/cái gì trở nên như thế nào (make, keep, call, find).',
          examples: [
            { en: 'Music makes me happy.', vi: 'Âm nhạc làm tôi vui.' },
            { en: 'Please keep the door closed.', vi: 'Vui lòng giữ cửa đóng.' }
          ]
        }
      ]
    },
    {
      id: 'questions',
      label: 'Questions & Negatives',
      vi: 'Câu hỏi & Phủ định',
      items: [
        {
          formula: 'Do / Does / Did + S + V(base)?',
          title: 'Yes / No Question (Action Verbs)',
          vi: 'Câu hỏi Có/Không với động từ thường — động từ chính luôn ở dạng nguyên mẫu.',
          examples: [
            { en: 'Do you remember my name?', vi: 'Bạn có nhớ tên tôi không?' },
            { en: 'Did you finish your homework?', vi: 'Bạn đã làm xong bài tập về nhà chưa?' }
          ]
        },
        {
          formula: 'Wh- + aux + S + V?',
          title: 'Wh- Information Question',
          vi: 'Câu hỏi với What, Where, When, Why, Who, How + trợ động từ + chủ ngữ.',
          examples: [
            { en: 'How much is this shirt?', vi: 'Cái áo này bao nhiêu tiền?' },
            { en: 'Where do you live?', vi: 'Bạn sống ở đâu?' }
          ]
        },
        {
          formula: "S + don't / doesn't / didn't + V(base)",
          title: 'Negative Statement',
          vi: 'Câu phủ định với động từ thường — bỏ -s/-ed trên động từ chính.',
          examples: [
            { en: "I don't understand this word.", vi: 'Tôi không hiểu từ này.' },
            { en: "She doesn't drink coffee at night.", vi: 'Cô ấy không uống cà phê vào buổi tối.' }
          ]
        },
        {
          formula: 'Can / Could / Would + S + V(base)?',
          title: 'Polite Request & Ability Question',
          vi: 'Hỏi khả năng hoặc nhờ vả lịch sự — đảo động từ khuyết thiếu lên trước chủ ngữ.',
          examples: [
            { en: 'Can you speak more slowly?', vi: 'Bạn có thể nói chậm hơn được không?' },
            { en: 'Could you help me, please?', vi: 'Bạn có thể giúp tôi được không?' }
          ]
        }
      ]
    },
    {
      id: 'everyday',
      label: 'Everyday Patterns',
      vi: 'Mẫu câu giao tiếp thông dụng',
      items: [
        {
          formula: 'There is / There are + Noun (+ Place)',
          title: 'Existence ("Có...")',
          vi: 'Dùng There is cho danh từ số ít/không đếm được, There are cho số nhiều.',
          examples: [
            { en: 'There is a tall tree in the yard.', vi: 'Có một cái cây cao ở trong sân.' },
            { en: 'There are many motorbikes on this street.', vi: 'Có rất nhiều xe máy trên con phố này.' }
          ]
        },
        {
          formula: 'It is + Adj + to + V(base)',
          title: 'Commenting on an Action',
          vi: 'Nhận xét việc làm gì đó như thế nào ("Thật ... để làm gì").',
          examples: [
            { en: 'It is important to practice every day.', vi: 'Luyện tập mỗi ngày là rất quan trọng.' },
            { en: 'It is easy to learn new words in context.', vi: 'Học từ mới theo ngữ cảnh rất dễ.' }
          ]
        },
        {
          formula: 'S + want / need / plan / decide + to + V',
          title: 'Verb + to-Infinitive',
          vi: 'Diễn tả mong muốn, nhu cầu, kế hoạch hoặc quyết định.',
          examples: [
            { en: 'I want to learn English.', vi: 'Tôi muốn học tiếng Anh.' },
            { en: 'I need to wash my clothes.', vi: 'Tôi cần giặt quần áo.' }
          ]
        },
        {
          formula: 'S + enjoy / finish / look forward to + V-ing',
          title: 'Verb + Gerund (V-ing)',
          vi: 'Một số động từ và cụm động từ luôn đi với V-ing (lưu ý: look forward to + V-ing).',
          examples: [
            { en: 'I look forward to meeting you.', vi: 'Tôi mong chờ được gặp bạn.' },
            { en: 'She enjoys reading books in the evening.', vi: 'Cô ấy thích đọc sách vào buổi tối.' }
          ]
        },
        {
          formula: 'Would you like + Noun / to + V?',
          title: 'Polite Offer & Invitation',
          vi: 'Mời ai đó ăn/uống hoặc làm gì một cách lịch sự.',
          examples: [
            { en: 'Would you like a glass of water?', vi: 'Bạn có muốn một ly nước không?' },
            { en: 'Would you like to have lunch together?', vi: 'Bạn có muốn ăn trưa cùng nhau không?' }
          ]
        },
        {
          formula: "Let's + V(base) / How about + V-ing?",
          title: 'Making Suggestions',
          vi: 'Rủ rê hoặc đề xuất ý tưởng.',
          examples: [
            { en: "Let's go to the beach this weekend.", vi: 'Cuối tuần này hãy đi biển nhé.' },
            { en: 'How about eating dinner together?', vi: 'Ăn tối cùng nhau thì sao?' }
          ]
        },
        {
          formula: 'S + used to + V(base)',
          title: 'Past Habit',
          vi: 'Đã từng làm gì thường xuyên trong quá khứ (bây giờ không còn nữa).',
          examples: [
            { en: 'I used to live in a small town.', vi: 'Tôi từng sống ở một thị trấn nhỏ.' }
          ]
        }
      ]
    },
    {
      id: 'connecting',
      label: 'Connecting Ideas',
      vi: 'Nối câu & Mệnh đề',
      items: [
        {
          formula: 'Clause + because / so / but / although + Clause',
          title: 'Cause, Result & Contrast',
          vi: 'Không dùng cả "although" và "but", hoặc cả "because" và "so" trong cùng một câu!',
          examples: [
            { en: 'He was sad because his team lost.', vi: 'Anh ấy buồn vì đội của anh ấy thua.' },
            { en: 'Although it is difficult, I will not give up.', vi: 'Mặc dù khó nhưng tôi sẽ không bỏ cuộc.' }
          ]
        },
        {
          formula: 'If + S + V(present), S + will + V(base)',
          title: 'First Conditional (Real Future)',
          vi: 'Câu điều kiện loại 1: diễn tả điều có thể xảy ra ở hiện tại/tương lai.',
          examples: [
            { en: 'If it rains, we will stay at home.', vi: 'Nếu trời mưa, chúng tôi sẽ ở nhà.' }
          ]
        },
        {
          formula: 'When / Before / After / While + Clause, Clause',
          title: 'Time Clauses',
          vi: 'Nối hai hành động theo trình tự thời gian.',
          examples: [
            { en: 'Please call me when you arrive at the airport.', vi: 'Hãy gọi cho tôi khi bạn đến sân bay.' }
          ]
        },
        {
          formula: 'Noun + who / which / that + Clause',
          title: 'Relative Clauses',
          vi: 'Bổ sung thông tin cho danh từ đứng trước (who cho người, which cho vật, that cho cả hai).',
          examples: [
            { en: 'The teacher who helps us is very kind.', vi: 'Giáo viên giúp đỡ chúng tôi rất tốt bụng.' },
            { en: 'This is the book that I am reading.', vi: 'Đây là quyển sách mà tôi đang đọc.' }
          ]
        }
      ]
    },
    {
      id: 'order',
      label: 'Word Order Tips',
      vi: 'Quy tắc trật tự từ nhanh',
      items: [
        {
          formula: 'S + V + O + Manner + Place + Time',
          title: 'Place Before Time',
          vi: 'Trong tiếng Anh, nơi chốn thường đứng trước thời gian (hoặc đưa thời gian lên đầu câu).',
          examples: [
            { en: 'We go to the market on Sunday.', vi: 'Chúng tôi đi chợ vào Chủ nhật.' },
            { en: 'They arrived at the airport early.', vi: 'Họ đã đến sân bay sớm.' }
          ]
        },
        {
          formula: '(a/an/the) + Adjective + Noun',
          title: 'Adjective Before Noun',
          vi: 'Tính từ luôn đứng TRƯỚC danh từ — ngược với trật tự trong tiếng Việt!',
          examples: [
            { en: 'They live in a big house.', vi: 'Họ sống trong một ngôi nhà lớn.' },
            { en: 'I am reading a good book.', vi: 'Tôi đang đọc một quyển sách hay.' }
          ]
        },
        {
          formula: 'S + always / usually / often / never + V',
          title: 'Frequency Adverbs',
          vi: 'Trạng từ tần suất đứng TRƯỚC động từ thường, nhưng đứng SAU động từ "to be".',
          examples: [
            { en: 'I usually have breakfast at seven.', vi: 'Tôi thường ăn sáng lúc 7 giờ.' },
            { en: 'The bus is always slow in the morning.', vi: 'Xe buýt luôn chậm vào buổi sáng.' }
          ]
        }
      ]
    }
  ];

  /* =========================================================
     STATE & PERSISTENCE
     ========================================================= */
  const DEFAULT_CFG = { filter: 'all', mode: 'tiles', count: '10', shuffle: true };
  let imported = Store.load('phrases', []);
  if (!Array.isArray(imported)) imported = [];
  let progress = Store.load('phraseProgress', {});
  if (!progress || typeof progress !== 'object') progress = {};
  const cfg = { ...DEFAULT_CFG, ...(Store.load('phraseSettings', {}) || {}) };

  const saveImported = () => {
    if (!Store.save('phrases', imported)) toast('Could not save phrases (storage full?)', 'bad');
  };
  const saveProgress = () => Store.save('phraseProgress', progress);
  const saveCfg = () => Store.save('phraseSettings', cfg);

  const pState = {
    sub: 'practice', // 'practice' | 'structures'
    session: null,
    structCat: 'all',
    structQuery: ''
  };

  /* ---------------- Build unified item pool ---------------- */
  function getProg(id) {
    const p = progress[id];
    return {
      status: p?.status || 'new',
      streak: Number(p?.streak) || 0,
      correct: Number(p?.correct) || 0,
      fails: Number(p?.fails) || 0,
      last: Number(p?.last) || 0
    };
  }

  function setProg(item, patch) {
    if (item.source === 'imported') {
      const rec = imported.find((x) => x.id === item.id);
      if (rec) { Object.assign(rec, patch); saveImported(); }
    } else {
      progress[item.id] = { ...getProg(item.id), ...patch };
      saveProgress();
    }
    Object.assign(item, patch);
  }

  function allItems() {
    const out = [];
    const seen = new Set();

    // 1) User-imported / added phrases & sentences first
    for (const r of imported) {
      const key = normalize(r.text);
      if (!key) continue;
      seen.add(key);
      out.push({
        id: r.id,
        text: r.text,
        vi: r.vi || '',
        focus: r.focus || '',
        focusVi: '',
        source: 'imported',
        sourceLabel: 'Imported',
        wordId: null,
        added: r.added || 0,
        status: r.status || 'new',
        streak: Number(r.streak) || 0,
        correct: Number(r.correct) || 0,
        fails: Number(r.fails) || 0,
        last: Number(r.last) || 0
      });
    }

    // 2) Existing words: example sentences + multi-word phrases
    for (const w of App.words()) {
      const ex = String(w.example || '').trim();
      if (ex) {
        const key = normalize(ex);
        if (key && !seen.has(key)) {
          seen.add(key);
          const id = `we:${w.id}`;
          out.push({
            id,
            text: ex,
            vi: w.exampleVi || '',
            focus: w.word,
            focusVi: w.vi || '',
            source: 'word-example',
            sourceLabel: `Example for “${w.word}”`,
            wordId: w.id,
            added: w.added || 0,
            ...getProg(id)
          });
        }
      }
      const phrase = String(w.word || '').trim();
      if (phrase.includes(' ')) {
        const key = normalize(phrase);
        if (key && !seen.has(key)) {
          seen.add(key);
          const id = `wp:${w.id}`;
          out.push({
            id,
            text: phrase,
            vi: w.vi || '',
            focus: '',
            focusVi: '',
            source: 'word-phrase',
            sourceLabel: 'My Words phrase',
            wordId: w.id,
            added: w.added || 0,
            ...getProg(id)
          });
        }
      }
    }
    return out;
  }

  const findItemById = (id) => allItems().find((x) => x.id === id) || null;

  const FILTERS = {
    all: { label: 'All phrases & sentences', fn: () => true },
    due: { label: 'New & learning', fn: (x) => x.status !== 'mastered' },
    'word-example': { label: 'From My Words (example sentences)', fn: (x) => x.source === 'word-example' },
    'word-phrase': { label: 'From My Words (multi-word phrases)', fn: (x) => x.source === 'word-phrase' },
    imported: { label: 'Imported & added by me', fn: (x) => x.source === 'imported' },
    mastered: { label: 'Review mastered', fn: (x) => x.status === 'mastered' }
  };

  const MODES = {
    tiles: 'Build sentence (word tiles)',
    type: 'Type the full phrase / sentence',
    blank: 'Fill in the missing word'
  };

  /* =========================================================
     TEXT & MATCHING HELPERS
     ========================================================= */
  function sentenceWords(text) {
    return String(text || '').trim().split(/\s+/).filter(Boolean);
  }

  function normSentence(s) {
    return String(s || '').normalize('NFC').toLowerCase()
      .replace(/[’‘`´]/g, "'")
      .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function wordRegex(word) {
    const core = reEsc(word.trim()).replace(/\s+/g, '\\s+');
    return new RegExp(`(?<![\\p{L}\\p{N}])${core}(?:s|es|ed|d|ing|ren|er|est)?(?![\\p{L}\\p{N}])`, 'giu');
  }

  /** Choose the target word to blank out in Fill-in-the-blank mode. */
  function pickBlankTarget(item) {
    const text = item.text;
    if (item.focus) {
      const m = text.match(wordRegex(item.focus));
      if (m && m[0]) return m[0];
    }
    // Fallback: pick the longest word (preferring >= 4 letters) inside the phrase/sentence
    const words = text.match(/[\p{L}]+(?:'[\p{L}]+)?/gu) || [];
    if (!words.length) return text;
    const sorted = [...words].sort((a, b) => b.length - a.length);
    return sorted[0];
  }

  function renderHighlighted(text, focus, blank = false) {
    if (!focus) return esc(text);
    const rx = wordRegex(focus);
    let out = '';
    let last = 0;
    let hit = false;
    for (const m of text.matchAll(rx)) {
      hit = true;
      out += esc(text.slice(last, m.index));
      out += blank ? '<span class="gap" aria-label="blank">_____</span>' : `<mark>${esc(m[0])}</mark>`;
      last = m.index + m[0].length;
    }
    return hit ? out + esc(text.slice(last)) : esc(text);
  }

  function sentenceHint(guess, target) {
    const g = normSentence(guess).split(' ').filter(Boolean);
    const t = normSentence(target).split(' ').filter(Boolean);
    if (!g.length) return 'Type your answer first.';
    let inPlace = 0;
    for (let i = 0; i < Math.min(g.length, t.length); i++) {
      if (g[i] === t[i]) inPlace++;
    }
    if (g.length !== t.length) {
      return `Not quite — expected ${plural(t.length, 'word', 'words')} (you wrote ${g.length}), ${inPlace} in the right place.`;
    }
    return `Not quite — ${inPlace} of ${t.length} words are in the right place.`;
  }

  /* =========================================================
     CHILD TAB NAVIGATION (Practice | Sentence Structures)
     ========================================================= */
  const subTabs = $$('#view-phrases .subtab');
  const practicePanel = $('#phr-panel-practice');
  const structuresPanel = $('#phr-panel-structures');

  function showSubTab(name, focusTab = false) {
    pState.sub = name;
    subTabs.forEach((btn) => {
      const active = btn.dataset.sub === name;
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      if (active && focusTab) btn.focus();
    });
    practicePanel.hidden = name !== 'practice';
    structuresPanel.hidden = name !== 'structures';
    if (name === 'structures') renderStructures($('#structures-inline'));
  }

  subTabs.forEach((btn) => {
    btn.addEventListener('click', () => showSubTab(btn.dataset.sub));
    btn.addEventListener('keydown', (e) => {
      const idx = subTabs.indexOf(btn);
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const next = subTabs[(idx + (e.key === 'ArrowRight' ? 1 : -1) + subTabs.length) % subTabs.length];
        showSubTab(next.dataset.sub, true);
      } else if (e.key === 'Home') {
        e.preventDefault();
        showSubTab(subTabs[0].dataset.sub, true);
      } else if (e.key === 'End') {
        e.preventDefault();
        showSubTab(subTabs[subTabs.length - 1].dataset.sub, true);
      }
    });
  });

  $('#phr-back-practice').addEventListener('click', () => showSubTab('practice'));

  /* =========================================================
     STATIC COMMON ENGLISH SENTENCE STRUCTURES (Child Tab + Hint Dialog)
     ========================================================= */
  const structuresDialog = $('#structures-dialog');
  const structuresModalBody = $('#structures-modal-body');

  function structuresHTML(cat, query) {
    const q = normalize(query);
    const pills = [
      `<button type="button" class="struct-pill" data-cat="all" aria-pressed="${cat === 'all'}">All</button>`,
      ...STRUCTURE_GROUPS.map((g) =>
        `<button type="button" class="struct-pill" data-cat="${g.id}" aria-pressed="${cat === g.id}">${esc(g.label)}</button>`)
    ].join('');

    const groups = STRUCTURE_GROUPS
      .filter((g) => cat === 'all' || g.id === cat)
      .map((g) => {
        const items = q
          ? g.items.filter((it) =>
              normalize(it.formula).includes(q) ||
              normalize(it.title).includes(q) ||
              normalize(it.vi).includes(q) ||
              it.examples.some((ex) => normalize(ex.en).includes(q) || normalize(ex.vi).includes(q)))
          : g.items;
        return { ...g, items };
      })
      .filter((g) => g.items.length);

    const body = groups.length ? groups.map((g) => `
      <section class="struct-group">
        <h3>${esc(g.label)} <span class="vi">${esc(g.vi)}</span></h3>
        <div class="struct-grid">
          ${g.items.map((it) => `
            <article class="struct-card">
              <div class="struct-card-head">
                <code class="struct-formula" lang="en">${esc(it.formula)}</code>
                <span class="struct-name">${esc(it.title)}</span>
              </div>
              <p class="struct-vi" lang="vi">${esc(it.vi)}</p>
              <ul class="struct-examples" role="list">
                ${it.examples.map((ex) => `
                  <li>
                    <div class="struct-ex-text">
                      <span class="struct-ex-en" lang="en">${esc(ex.en)}</span>
                      <span class="struct-ex-vi" lang="vi">${esc(ex.vi)}</span>
                    </div>
                    <button type="button" class="icon-btn" data-say="${esc(ex.en)}" aria-label="Listen to example">${ICON.speak}</button>
                  </li>`).join('')}
              </ul>
            </article>`).join('')}
        </div>
      </section>`).join('') : '<p class="empty">No matching sentence structures.</p>';

    return `
      <div class="struct-tools">
        <div class="struct-pills" role="group" aria-label="Filter by category">${pills}</div>
        <input type="search" class="struct-search" value="${esc(query)}" placeholder="Filter structures (e.g. if, because, question, V-ing)…"
               aria-label="Filter sentence structures" autocapitalize="none" autocorrect="off" spellcheck="false">
      </div>
      <div class="struct-content">${body}</div>`;
  }

  function renderStructures(container) {
    if (!container) return;
    const prevSearch = container.querySelector('.struct-search');
    const hadFocus = prevSearch && document.activeElement === prevSearch;
    const selStart = prevSearch?.selectionStart ?? null;
    container.innerHTML = structuresHTML(pState.structCat, pState.structQuery);
    if (hadFocus) {
      const nextSearch = container.querySelector('.struct-search');
      if (nextSearch) {
        nextSearch.focus();
        if (selStart !== null) nextSearch.setSelectionRange(selStart, selStart);
      }
    }
  }

  function wireStructuresContainer(container) {
    container.addEventListener('click', (e) => {
      const sayBtn = e.target.closest('[data-say]');
      if (sayBtn) { App.speakText(sayBtn.dataset.say); return; }
      const pill = e.target.closest('.struct-pill');
      if (pill) {
        pState.structCat = pill.dataset.cat;
        renderStructures(container);
      }
    });
    container.addEventListener('input', (e) => {
      if (!e.target.classList.contains('struct-search')) return;
      pState.structQuery = e.target.value;
      const content = container.querySelector('.struct-content');
      if (!content) { renderStructures(container); return; }
      const tmp = document.createElement('div');
      tmp.innerHTML = structuresHTML(pState.structCat, pState.structQuery);
      const nextContent = tmp.querySelector('.struct-content');
      if (nextContent) content.replaceWith(nextContent);
    });
  }

  wireStructuresContainer($('#structures-inline'));
  wireStructuresContainer(structuresModalBody);

  function openStructuresHint() {
    renderStructures(structuresModalBody);
    structuresDialog.showModal();
  }

  structuresDialog.addEventListener('close', () => {
    structuresDialog.returnValue = '';
  });

  /* =========================================================
     PHRASE & SENTENCE LEARNING SESSION
     ========================================================= */
  const studyRoot = $('#phr-study');
  const manageWrap = $('#phr-manage');

  const currentItem = () => {
    const s = pState.session;
    return s ? findItemById(s.queue[s.index]) : null;
  };

  function makeTiles(text) {
    const words = sentenceWords(text);
    const indexed = words.map((word, id) => ({ id, word }));
    let shuffled = shuffle(indexed);
    // Avoid returning the exact original order when there are >= 2 distinct words
    if (words.length >= 2 && new Set(words.map((w) => w.toLowerCase())).size > 1) {
      let guard = 0;
      while (shuffled.every((t, i) => t.word === words[i]) && guard++ < 6) {
        shuffled = shuffle(indexed);
      }
    }
    return shuffled;
  }

  function freshCard(item, mode) {
    return {
      phase: 'learn',
      tries: MAX_TRIES,
      wrong: [],
      relearn: false,
      hadFail: false,
      feedback: '',
      tiles: item && mode === 'tiles' ? makeTiles(item.text) : [],
      picked: [],
      blankTarget: item && mode === 'blank' ? pickBlankTarget(item) : ''
    };
  }

  function startPhraseSession(ids, mode = cfg.mode) {
    if (!ids.length) { toast('There are no phrases or sentences to study here yet.'); return; }
    const firstItem = findItemById(ids[0]);
    pState.session = {
      queue: ids,
      index: 0,
      mode,
      stats: { correct: 0, firstTry: 0, relearned: 0 },
      ...freshCard(firstItem, mode)
    };
    showSubTab('practice');
    renderStudy({ speak: true });
    window.scrollTo({ top: 0 });
  }

  function buildQueue(filterKey, count, doShuffle) {
    let list = allItems().filter((FILTERS[filterKey] || FILTERS.all).fn);
    if (doShuffle) list = shuffle(list);
    else list.sort((a, b) => (a.status === 'learning' ? 0 : 1) - (b.status === 'learning' ? 0 : 1));
    if (count > 0) list = list.slice(0, count);
    return list.map((x) => x.id);
  }

  function nextCard() {
    Speech.stop();
    const s = pState.session;
    s.index++;
    const next = currentItem();
    Object.assign(s, freshCard(next, s.mode));
    renderStudy({ speak: true });
  }

  const translatingIds = new Set();
  async function ensureTranslation(item) {
    if (!item || item.vi || translatingIds.has(item.id) || !navigator.onLine) return;
    translatingIds.add(item.id);
    try {
      const res = await translate(item.text);
      if (!res?.text) return;
      if (item.source === 'imported') {
        const rec = imported.find((x) => x.id === item.id);
        if (rec) { rec.vi = res.text; saveImported(); }
      } else if (item.source === 'word-example' && item.wordId) {
        const w = App.byId(item.wordId);
        if (w && !w.exampleVi) { w.exampleVi = res.text; App.saveWords(); }
      }
      const s = pState.session;
      if (App.getView() === 'phrases' && s && currentItem()?.id === item.id) {
        renderStudy();
      }
    } catch { /* offline */ } finally {
      translatingIds.delete(item.id);
    }
  }

  function setupHTML() {
    const items = allItems();
    const total = items.length;
    const count = (st) => items.filter((x) => x.status === st).length;
    const opt = (v, label, cur) => `<option value="${v}"${String(cur) === String(v) ? ' selected' : ''}>${esc(label)}</option>`;

    return `
      <section class="panel setup" aria-labelledby="phr-title">
        <div class="phr-setup-head">
          <h1 id="phr-title">Phrase &amp; Sentence Learning</h1>
          <button type="button" class="btn ghost small" data-act="open-structures">${ICON_BOOK} Sentence Structures</button>
        </div>
        <p class="hint">Practice example sentences &amp; phrases from <b>My Words</b> or import your own sentences. Open <b>Sentence Structures</b> anytime as a hint.</p>
        <div class="stats">
          <div class="stat info"><b>${total}</b><span>Total</span></div>
          <div class="stat"><b>${count('new')}</b><span>New</span></div>
          <div class="stat warn"><b>${count('learning')}</b><span>Learning</span></div>
          <div class="stat ok"><b>${count('mastered')}</b><span>Mastered</span></div>
        </div>
        <form id="phr-setup-form" class="setup-form phr-setup-form">
          <label>Study set
            <select name="filter">
              ${Object.entries(FILTERS).map(([k, f]) =>
                opt(k, `${f.label} (${items.filter(f.fn).length})`, cfg.filter)).join('')}
            </select>
          </label>
          <label>Practice mode
            <select name="mode">
              ${Object.entries(MODES).map(([k, label]) => opt(k, label, cfg.mode)).join('')}
            </select>
          </label>
          <label>Items per session
            <select name="count">
              ${opt(5, '5 items', cfg.count)}${opt(10, '10 items', cfg.count)}${opt(20, '20 items', cfg.count)}${opt(0, 'All', cfg.count)}
            </select>
          </label>
          <label class="check"><input type="checkbox" name="shuffle"${cfg.shuffle ? ' checked' : ''}> Shuffle order</label>
          <button type="submit" class="btn primary big">Start practicing</button>
        </form>
      </section>`;
  }

  function summaryHTML() {
    const { stats } = pState.session;
    return `
      <section class="panel summary" aria-labelledby="phr-sum-title">
        <div class="celebrate" aria-hidden="true">✓</div>
        <h1 id="phr-sum-title">Session complete</h1>
        <div class="stats">
          <div class="stat ok"><b>${stats.correct}</b><span>Correct</span></div>
          <div class="stat info"><b>${stats.firstTry}</b><span>First try</span></div>
          <div class="stat warn"><b>${stats.relearned}</b><span>Re-learned</span></div>
        </div>
        <div class="actions center">
          <button type="button" class="btn ghost" data-act="home">Back</button>
          <button type="button" class="btn primary" data-act="again" data-autofocus>Practice again</button>
        </div>
      </section>`;
  }

  function phraseAudioButtons() {
    return `
      <div class="row center">
        <button type="button" class="btn audio small" data-act="speak">${ICON.speak} Listen</button>
        <button type="button" class="btn audio small" data-act="speak-slow">Slow</button>
        <button type="button" class="btn ghost small" data-act="hint-structures">${ICON_BOOK} Structures hint</button>
      </div>`;
  }

  function cardHTML(item, s) {
    const n = s.queue.length;
    const pct = Math.round((s.index / n) * 100);
    const phaseLabel = { learn: 'Learn', test: 'Practice', correct: 'Correct' }[s.phase];
    const top = `
      <div class="card-top">
        <span class="pill">${phaseLabel}</span>
        <span class="phr-source-pill">${esc(item.sourceLabel)}</span>
        <span class="counter">${s.index + 1} / ${n}</span>
        <button type="button" class="icon-btn" data-act="quit" aria-label="End this session">✕</button>
      </div>
      <div class="progress" aria-hidden="true"><span style="width:${pct}%"></span></div>`;

    const meaningBox = `
      <div class="meaning" lang="vi">
        <span class="label">Tiếng Việt</span>
        <p class="vi-main">${item.vi ? esc(item.vi) : '<i>Translating…</i>'}</p>
        ${item.focus && item.focusVi ? `<p class="alts"><b lang="en">${esc(item.focus)}</b>: ${esc(item.focusVi)}</p>` : ''}
      </div>`;

    if (s.phase === 'learn') {
      return `
        <article class="card phase-learn" aria-label="Learn the phrase or sentence">
          ${top}
          ${s.relearn ? `<div class="alert" role="alert">Out of tries (${MAX_TRIES}). Review this sentence and try again.</div>` : ''}
          <p class="phr-sentence" lang="en">${renderHighlighted(item.text, item.focus, false)}</p>
          ${phraseAudioButtons()}
          ${meaningBox}
          <div class="actions center">
            <button type="button" class="btn ghost" data-act="skip">Skip</button>
            <button type="button" class="btn primary big" data-act="test" data-autofocus>Practice it</button>
          </div>
        </article>`;
    }

    if (s.phase === 'test') {
      const dots = Array.from({ length: MAX_TRIES }, (_, i) =>
        `<span class="dot${i < s.tries ? ' on' : ''}"></span>`).join('');

      let body = '';
      if (s.mode === 'tiles') {
        const pickedSet = new Set(s.picked);
        const placedBtns = s.picked.map((tileId) => {
          const t = s.tiles.find((x) => x.id === tileId);
          return t ? `<button type="button" class="tile placed" data-act="unpick-tile" data-tid="${t.id}" lang="en">${esc(t.word)}</button>` : '';
        }).join('');
        const bankBtns = s.tiles.map((t) => {
          const used = pickedSet.has(t.id);
          return `<button type="button" class="tile bank" data-act="pick-tile" data-tid="${t.id}" lang="en"${used ? ' disabled' : ''}>${esc(t.word)}</button>`;
        }).join('');
        body = `
          <div class="tile-zone" aria-label="Your sentence">
            ${placedBtns || '<span class="tile-placeholder">Tap the words below in the right order…</span>'}
          </div>
          <div class="tile-bank" aria-label="Available words">${bankBtns}</div>
          <div class="row center" style="margin-top:1rem">
            <button type="button" class="btn ghost small" data-act="clear-tiles"${s.picked.length ? '' : ' disabled'}>Clear</button>
            <button type="button" class="btn primary" data-act="check-tiles"${s.picked.length ? '' : ' disabled'}>Check</button>
          </div>`;
      } else if (s.mode === 'blank') {
        body = `
          <p class="phr-sentence phr-blank-line" lang="en">${renderHighlighted(item.text, s.blankTarget, true)}</p>
          <form id="phr-answer-form" class="answer" autocomplete="off">
            <label for="phr-answer" class="sr-only">Type the missing word</label>
            <input id="phr-answer" name="answer" lang="en" autocomplete="off" autocapitalize="none" autocorrect="off"
                   spellcheck="false" enterkeyhint="done" placeholder="Type the missing word…" aria-describedby="phr-feedback" data-autofocus>
            <button type="submit" class="btn primary">Check</button>
          </form>`;
      } else {
        body = `
          <form id="phr-answer-form" class="answer phr-answer-wide" autocomplete="off">
            <label for="phr-answer" class="sr-only">Type the English phrase or sentence</label>
            <input id="phr-answer" name="answer" lang="en" autocomplete="off" autocapitalize="none" autocorrect="off"
                   spellcheck="false" enterkeyhint="done" placeholder="Type the English phrase or sentence…" aria-describedby="phr-feedback" data-autofocus>
            <button type="submit" class="btn primary">Check</button>
          </form>`;
      }

      return `
        <article class="card phase-test" aria-label="Practice the phrase or sentence">
          ${top}
          <div class="tries">${dots}<span>${plural(s.tries, 'try', 'tries')} left</span></div>
          ${meaningBox}
          <div style="margin-top:0.9rem">${phraseAudioButtons()}</div>
          ${body}
          <p id="phr-feedback" class="feedback" role="status" aria-live="polite">${esc(s.feedback)}</p>
          ${s.wrong.length ? `<p class="wrong-list">Tried: ${s.wrong.map((x) => `<s>${esc(x)}</s>`).join(' ')}</p>` : ''}
          <div class="actions center">
            <button type="button" class="btn ghost small" data-act="back-learn">Show answer</button>
          </div>
        </article>`;
    }

    // correct
    const isLast = s.index + 1 >= n;
    return `
      <article class="card phase-correct" aria-label="Correct answer">
        ${top}
        <div class="celebrate" aria-hidden="true">✓</div>
        <p class="phr-sentence" lang="en">${renderHighlighted(item.text, item.focus, false)}</p>
        <p class="vi-main" lang="vi">${esc(item.vi)}</p>
        <p class="sub" style="margin-top:.75rem">
          ${s.first ? 'First try' : `Correct in ${plural(s.usedTries, 'try', 'tries')}`}
          · <span class="badge ${item.status}">${STATUS[item.status]}</span>
        </p>
        ${phraseAudioButtons()}
        <div class="actions center">
          <button type="button" class="btn primary big" data-act="next" data-autofocus>${isLast ? 'Finish' : 'Next'}</button>
        </div>
      </article>`;
  }

  function renderStudy(opts = {}) {
    const s = pState.session;
    manageWrap.hidden = Boolean(s);
    if (!s) {
      studyRoot.innerHTML = setupHTML();
      renderList();
    } else if (s.index >= s.queue.length) {
      studyRoot.innerHTML = summaryHTML();
    } else {
      const item = currentItem();
      if (!item) { s.index++; Object.assign(s, freshCard(currentItem(), s.mode)); renderStudy(opts); return; }
      studyRoot.innerHTML = cardHTML(item, s);
      if (s.phase === 'learn') {
        ensureTranslation(item);
        if (opts.speak) App.speakText(item.text);
      }
      if (s.phase === 'correct' && opts.speak) App.speakText(item.text);
    }
    const auto = studyRoot.querySelector('[data-autofocus]');
    if (auto && App.getView() === 'phrases' && pState.sub === 'practice' && !$('dialog[open]')) {
      auto.focus();
    }
  }

  function checkPhraseAnswer(raw) {
    const s = pState.session;
    const item = currentItem();
    if (!s || !item) return;
    const guess = String(raw || '').trim();
    if (!normSentence(guess)) { toast('Enter your answer first'); return; }

    const expected = s.mode === 'blank' ? s.blankTarget : item.text;
    const isRight = normSentence(guess) === normSentence(expected);

    if (isRight) {
      const first = s.tries === MAX_TRIES && !s.hadFail;
      const streak = s.hadFail ? 0 : item.streak + 1;
      setProg(item, {
        correct: item.correct + 1,
        last: Date.now(),
        streak,
        status: streak >= MASTER_STREAK ? 'mastered' : 'learning'
      });
      s.stats.correct++;
      if (first) s.stats.firstTry++;
      Object.assign(s, { phase: 'correct', first, usedTries: MAX_TRIES - s.tries + 1 });
      renderStudy({ speak: true });
      return;
    }

    s.tries--;
    s.wrong.push(guess);
    setProg(item, { last: Date.now() });

    if (s.tries <= 0) {
      setProg(item, { fails: item.fails + 1, streak: 0, status: 'learning' });
      s.stats.relearned++;
      Object.assign(s, freshCard(item, s.mode), { relearn: true, hadFail: true });
      toast("Out of tries — let's review this one again.", 'bad');
      renderStudy({ speak: true });
      return;
    }

    s.feedback = s.mode === 'blank'
      ? `Not quite — the missing word has ${expected.replace(/[^\p{L}\p{N}]/gu, '').length} letters.`
      : sentenceHint(guess, expected);
    renderStudy();
    const input = $('#phr-answer');
    if (input) { input.value = guess; input.select(); }
    const box = $('#phr-answer-form') || $('.tile-zone', studyRoot);
    if (box) box.classList.add('shake');
    toast(`Not quite — ${plural(s.tries, 'try', 'tries')} left`, 'bad');
  }

  studyRoot.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const s = pState.session;
    const item = currentItem();
    switch (btn.dataset.act) {
      case 'open-structures': showSubTab('structures'); break;
      case 'hint-structures': openStructuresHint(); break;
      case 'speak': if (item) App.speakText(item.text); break;
      case 'speak-slow': if (item) App.speakText(item.text, true); break;
      case 'test':
        Speech.stop();
        Object.assign(s, {
          phase: 'test', tries: MAX_TRIES, wrong: [], feedback: '', relearn: false,
          tiles: s.mode === 'tiles' ? makeTiles(item.text) : [],
          picked: [],
          blankTarget: s.mode === 'blank' ? pickBlankTarget(item) : ''
        });
        renderStudy();
        break;
      case 'back-learn':
        Object.assign(s, { phase: 'learn', relearn: false });
        renderStudy({ speak: true });
        break;
      case 'pick-tile': {
        const tid = Number(btn.dataset.tid);
        if (!s.picked.includes(tid)) { s.picked.push(tid); renderStudy(); }
        break;
      }
      case 'unpick-tile': {
        const tid = Number(btn.dataset.tid);
        s.picked = s.picked.filter((id) => id !== tid);
        renderStudy();
        break;
      }
      case 'clear-tiles':
        s.picked = [];
        renderStudy();
        break;
      case 'check-tiles': {
        const built = s.picked.map((id) => s.tiles.find((t) => t.id === id)?.word || '').join(' ');
        checkPhraseAnswer(built);
        break;
      }
      case 'skip':
      case 'next':
        nextCard();
        break;
      case 'quit':
      case 'home':
        Speech.stop();
        pState.session = null;
        renderStudy();
        break;
      case 'again':
        startPhraseSession(s.queue.filter((id) => findItemById(id)), s.mode);
        break;
    }
  });

  studyRoot.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.id === 'phr-setup-form') {
      Object.assign(cfg, {
        filter: f.filter.value,
        mode: f.mode.value,
        count: f.count.value,
        shuffle: f.shuffle.checked
      });
      saveCfg();
      startPhraseSession(buildQueue(cfg.filter, Number(cfg.count), cfg.shuffle), cfg.mode);
    } else if (f.id === 'phr-answer-form') {
      checkPhraseAnswer(f.answer.value);
    }
  });

  studyRoot.addEventListener('animationend', (e) => e.target.classList.remove('shake'));

  /* =========================================================
     ADD, IMPORT & BROWSE PHRASES / SENTENCES
     ========================================================= */
  const addForm = $('#phr-add-form');
  const addEn = $('#phr-add-en');
  const addVi = $('#phr-add-vi');
  const addFocus = $('#phr-add-word');
  const bulkToggle = $('#phr-bulk-toggle');
  const bulkForm = $('#phr-bulk-form');
  const bulkText = $('#phr-bulk-text');
  const fileInput = $('#phr-file-input');
  const importStatus = $('#phr-import-status');

  function addImportedEntries(entries) {
    const existing = new Set(allItems().map((x) => normalize(x.text)));
    let added = 0;
    let skipped = 0;
    for (const raw of entries) {
      const text = String(raw.text || '').replace(/\s+/g, ' ').trim();
      const key = normalize(text);
      if (!key || text.length < 2) continue;
      if (existing.has(key)) { skipped++; continue; }
      existing.add(key);
      imported.unshift({
        id: 'imp:' + uid(),
        text,
        vi: String(raw.vi || '').trim(),
        focus: String(raw.focus || '').trim(),
        added: Date.now(),
        status: 'new', streak: 0, correct: 0, fails: 0, last: 0
      });
      added++;
    }
    if (added) saveImported();
    renderStudy();
    return { added, skipped };
  }

  function parseBulkText(rawText) {
    const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
    const out = [];
    for (const line of lines) {
      // Support "English | Vietnamese" or "English\tVietnamese" pairs
      const sep = line.includes('\t') ? '\t' : (line.includes('|') ? '|' : null);
      if (sep) {
        const [en, ...rest] = line.split(sep);
        const text = en.trim();
        const vi = rest.join(sep).trim();
        if (text) out.push({ text, vi });
        continue;
      }
      // If a single line is a multi-sentence paragraph, split cleanly into sentences
      const sentences = line.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [line];
      for (const s of sentences) {
        const clean = s.trim();
        if (clean.length >= 3) out.push({ text: clean, vi: '' });
      }
    }
    return out;
  }

  $('#phr-add-translate').addEventListener('click', async () => {
    const text = addEn.value.trim();
    if (!text) { addEn.focus(); return; }
    const btn = $('#phr-add-translate');
    btn.disabled = true;
    btn.textContent = '…';
    try {
      const res = await translate(text);
      addVi.value = res.text;
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Translate';
    }
  });

  addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = addEn.value.trim();
    if (!text) { toast('Please enter an English phrase or sentence', 'bad'); addEn.focus(); return; }
    let vi = addVi.value.trim();
    const focus = addFocus.value.trim();
    const btn = $('#phr-add-submit');
    btn.disabled = true;
    try {
      if (!vi && navigator.onLine) {
        try { vi = (await translate(text)).text; } catch { /* allow blank */ }
      }
      const { added, skipped } = addImportedEntries([{ text, vi, focus }]);
      if (added) {
        addForm.reset();
        toast('Added to Phrases & Sentences', 'ok');
      } else if (skipped) {
        toast('That phrase or sentence already exists.');
      }
    } finally {
      btn.disabled = false;
    }
  });

  bulkToggle.addEventListener('click', () => {
    const open = bulkForm.hidden;
    bulkForm.hidden = !open;
    bulkToggle.setAttribute('aria-expanded', String(open));
    if (open) bulkText.focus();
  });
  $('#phr-bulk-cancel').addEventListener('click', () => {
    bulkForm.hidden = true;
    bulkToggle.setAttribute('aria-expanded', 'false');
  });

  bulkForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const entries = parseBulkText(bulkText.value);
    if (!entries.length) { toast('Paste at least one phrase or sentence first', 'bad'); return; }
    const { added, skipped } = addImportedEntries(entries);
    bulkForm.reset();
    bulkForm.hidden = true;
    bulkToggle.setAttribute('aria-expanded', 'false');
    importStatus.textContent = `Imported ${plural(added, 'item', 'items')}${skipped ? ` (${skipped} already existed)` : ''}.`;
    toast(`Imported ${plural(added, 'phrase/sentence', 'phrases/sentences')}`, added ? 'ok' : '');
  });

  $('#phr-import-file-btn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    importStatus.textContent = `Reading ${file.name}…`;
    try {
      let raw;
      if (file.name.toLowerCase().endsWith('.csv')) {
        raw = await file.text();
        // Convert simple 2-column CSV lines into pipe-separated lines
        const lines = raw.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
        const entries = lines.map((line) => {
          const parts = line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((s) => s.trim().replace(/^"|"$/g, '').replace(/""/g, '"'));
          return { text: parts[0] || '', vi: parts[1] || '', focus: parts[2] || '' };
        });
        const { added, skipped } = addImportedEntries(entries);
        importStatus.textContent = `Imported ${plural(added, 'item', 'items')} from ${file.name}${skipped ? ` (${skipped} skipped)` : ''}.`;
        toast(`Imported ${plural(added, 'item', 'items')}`, added ? 'ok' : '');
        return;
      }
      raw = await extractText(file, (n, total) => { importStatus.textContent = `Reading page ${n} / ${total}…`; });
      const blocks = toParagraphs(raw).join('\n');
      const entries = parseBulkText(blocks);
      const { added, skipped } = addImportedEntries(entries);
      importStatus.textContent = `Imported ${plural(added, 'item', 'items')} from ${file.name}${skipped ? ` (${skipped} already existed)` : ''}.`;
      toast(`Imported ${plural(added, 'item', 'items')}`, added ? 'ok' : '');
    } catch (err) {
      importStatus.textContent = '';
      toast(err.message || 'Could not read that file.', 'bad');
    }
  });

  /* ---------------- List of phrases & sentences ---------------- */
  function filteredList() {
    const q = normalize($('#phr-search').value);
    const src = $('#phr-src-filter').value;
    return allItems()
      .filter((x) => (src === 'all' || x.source === src) &&
        (!q || normalize(x.text).includes(q) || normalize(x.vi).includes(q) || normalize(x.focus).includes(q)))
      .sort((a, b) => b.added - a.added);
  }

  function renderList() {
    const list = filteredList();
    const total = allItems().length;
    $('#phr-list-count').textContent = `${list.length} of ${plural(total, 'item', 'items')}`;
    const shown = list.slice(0, 120);
    $('#phr-list').innerHTML = shown.length ? shown.map((item) => `
      <li class="word-item" data-id="${esc(item.id)}">
        <div class="wi-main">
          <b lang="en">${renderHighlighted(item.text, item.focus, false)}</b>
          <span class="wi-vi" lang="vi">${item.vi ? esc(item.vi) : '—'}</span>
        </div>
        <div class="wi-meta">
          <span class="badge ${item.status}">${STATUS[item.status]}</span>
          <span class="src">${esc(item.sourceLabel)}</span>
        </div>
        <div class="wi-actions">
          <button type="button" class="icon-btn" data-act="speak" aria-label="Listen">${ICON.speak}</button>
          <button type="button" class="btn small ghost" data-act="study">Practice</button>
          ${item.source === 'imported' ? `<button type="button" class="icon-btn" data-act="delete" aria-label="Delete">${ICON.trash}</button>` : ''}
        </div>
      </li>`).join('') : '<li class="empty">No phrases or sentences found.</li>';
  }

  ['#phr-search', '#phr-src-filter'].forEach((sel) =>
    $(sel).addEventListener('input', debounce(renderList, 120)));

  $('#phr-study-imported').addEventListener('click', () => {
    const ids = filteredList().map((x) => x.id);
    startPhraseSession(ids, cfg.mode);
  });

  $('#phr-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = btn.closest('.word-item')?.dataset.id;
    const item = findItemById(id);
    if (!item) return;
    if (btn.dataset.act === 'speak') {
      App.speakText(item.text);
    } else if (btn.dataset.act === 'study') {
      startPhraseSession([item.id], cfg.mode);
    } else if (btn.dataset.act === 'delete' && item.source === 'imported') {
      if (confirm(`Delete “${item.text}”?`)) {
        imported = imported.filter((x) => x.id !== item.id);
        saveImported();
        renderStudy();
        toast('Deleted', 'ok');
      }
    }
  });

  /* ---------------- Lifecycle hooks ---------------- */
  document.addEventListener('wb:view', (e) => {
    if (e.detail === 'phrases') {
      if (pState.sub === 'structures') renderStructures($('#structures-inline'));
      else if (!pState.session) renderStudy();
    } else {
      Speech.stop();
    }
  });

  document.addEventListener('wb:words-changed', () => {
    if (App.getView() === 'phrases' && !pState.session) renderStudy();
  });

  // Initial static render and roving tabindex setup
  showSubTab('practice');
  renderStructures($('#structures-inline'));
})();
