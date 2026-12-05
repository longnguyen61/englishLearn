/* WordBridge services: storage, translation, dictionary, speech and file reading. */
window.WB = (() => {
  'use strict';

  /* ---------------- Storage (localStorage) ---------------- */
  const PREFIX = 'wordbridge.';
  const Store = {
    load(key, fallback) {
      try {
        const raw = localStorage.getItem(PREFIX + key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    save(key, value) {
      try {
        localStorage.setItem(PREFIX + key, JSON.stringify(value));
        return true;
      } catch (err) {
        console.warn('Could not save', key, err);
        return false;
      }
    },
    remove(key) {
      try { localStorage.removeItem(PREFIX + key); } catch { /* ignore */ }
    }
  };

  async function fetchJSON(url, ms = 9000) {
    const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  /* ---------------- Translation EN → VI ---------------- */
  const POS_VI = {
    noun: 'danh từ', verb: 'động từ', adjective: 'tính từ', adverb: 'trạng từ',
    preposition: 'giới từ', pronoun: 'đại từ', conjunction: 'liên từ',
    interjection: 'thán từ', abbreviation: 'viết tắt', phrase: 'cụm từ',
    'phrasal verb': 'cụm động từ', article: 'mạo từ', exclamation: 'thán từ'
  };
  const posVi = (pos) => POS_VI[(pos || '').toLowerCase()] || pos || '';

  const tCache = new Map();
  const MAX_CACHE = 500;
  let googleBlockedUntil = 0;

  function cacheSet(map, key, val) {
    if (map.size >= MAX_CACHE) map.delete(map.keys().next().value);
    map.set(key, val);
  }

  async function translate(text) {
    const q = String(text || '').trim();
    if (!q) return { text: '', alts: '' };
    if (tCache.has(q)) return tCache.get(q);

    let result = null;

    // 1) Google Translate public endpoint (includes dictionary alternatives for single words).
    //    If it fails (e.g. rate limited), skip it for 10 minutes and use the fallback directly.
    if (Date.now() > googleBlockedUntil) try {
      const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&dt=bd&q=' +
        encodeURIComponent(q);
      const data = await fetchJSON(url);
      const main = (data?.[0] || []).map((seg) => seg?.[0] || '').join('').trim();
      let alts = '';
      if (Array.isArray(data?.[1])) {
        alts = data[1]
          .filter((entry) => Array.isArray(entry?.[1]) && entry[1].length)
          .map((entry) => `${posVi(entry[0])}: ${entry[1].slice(0, 4).join(', ')}`)
          .join(' · ');
      }
      if (main) result = { text: main, alts };
    } catch (err) {
      console.warn('Google translate failed, using fallback for a while:', err);
      googleBlockedUntil = Date.now() + 10 * 60 * 1000;
    }

    // 2) Fallback: MyMemory free API
    if (!result) {
      try {
        const url = 'https://api.mymemory.translated.net/get?langpair=en%7Cvi&q=' + encodeURIComponent(q);
        const data = await fetchJSON(url);
        const main = data?.responseData?.translatedText?.trim();
        if (main && Number(data.responseStatus) === 200 && !/MYMEMORY WARNING/i.test(main)) {
          result = { text: main, alts: '' };
        }
      } catch (err) {
        console.warn('MyMemory translate failed:', err);
      }
    }

    if (!result) throw new Error('Could not translate right now. Check your internet connection.');
    cacheSet(tCache, q, result);
    return result;
  }

  /* ---------------- Grammar check (LanguageTool EN) ---------------- */
  async function checkGrammar(text) {
    const q = String(text || '').trim();
    if (!q) return { matches: [], detectedLang: 'en' };
    const body = new URLSearchParams({ text: q, language: 'en-US' });
    let res;
    try {
      res = await fetch('https://api.languagetool.org/v2/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(12000)
      });
    } catch (err) {
      if (err.name === 'TimeoutError') throw new Error('Grammar check timed out. Please try again.');
      throw new Error('Could not reach the grammar service. Check your internet connection.');
    }
    if (res.status === 429) throw new Error('Too many checks in a short time. Please wait a few seconds and try again.');
    if (!res.ok) throw new Error('Grammar service error (HTTP ' + res.status + ').');
    const data = await res.json();
    return {
      matches: Array.isArray(data.matches) ? data.matches : [],
      detectedLang: data.language?.detectedLanguage?.code || 'en',
      detectedConfidence: Number(data.language?.detectedLanguage?.confidence) || 0
    };
  }

  /* ---------------- English dictionary (IPA, audio, definition) ---------------- */
  const dCache = new Map();

  /** Returns null when the word is not in the dictionary; throws on network errors. */
  async function lookup(word) {
    const q = String(word || '').trim().toLowerCase();
    if (!q) return null;
    if (dCache.has(q)) return dCache.get(q);
    const data = await fetchJSON('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(q));
    let info = null;
    if (Array.isArray(data) && data.length) {
      const entries = data;
      const phonetics = entries.flatMap((e) => e.phonetics || []);
      const meanings = entries.flatMap((e) => e.meanings || []);
      const defs = meanings.flatMap((m) => (m.definitions || []).map((d) => ({ ...d, pos: m.partOfSpeech })));
      // Prefer US audio, then any audio
      const audio = (phonetics.find((p) => /-us\.mp3$/.test(p.audio || '')) || phonetics.find((p) => p.audio))?.audio || '';
      info = {
        ipa: entries.find((e) => e.phonetic)?.phonetic || phonetics.find((p) => p.text)?.text || '',
        audio,
        pos: meanings[0]?.partOfSpeech || '',
        def: defs[0]?.definition || '',
        example: defs.find((d) => d.example)?.example || ''
      };
    }
    cacheSet(dCache, q, info);
    return info;
  }

  /* ---------------- Speech (Web Speech API) ---------------- */
  const Speech = {
    supported: 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window,
    voices: [],
    listeners: [],
    currentAudio: null,
    init() {
      if (!this.supported) return;
      const load = () => {
        const rank = (v) => (/en[-_]US/i.test(v.lang) ? 0 : /en[-_]GB/i.test(v.lang) ? 1 : 2) -
          (/google|natural|online|neural/i.test(v.name) ? 0.5 : 0);
        this.voices = speechSynthesis.getVoices()
          .filter((v) => /^en([-_]|$)/i.test(v.lang))
          .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
        this.listeners.forEach((fn) => fn(this.voices));
      };
      load();
      speechSynthesis.addEventListener('voiceschanged', load);
    },
    onVoices(fn) { this.listeners.push(fn); },
    pickVoice(uri) {
      return this.voices.find((v) => v.voiceURI === uri) || this.voices[0] || null;
    },
    speak(text, { rate = 1, voiceURI = '' } = {}) {
      if (!this.supported || !text) return false;
      this.stop();
      const u = new SpeechSynthesisUtterance(text);
      const voice = this.pickVoice(voiceURI);
      if (voice) { u.voice = voice; u.lang = voice.lang; } else { u.lang = 'en-US'; }
      u.rate = rate;
      speechSynthesis.speak(u);
      return true;
    },
    stop() {
      if (this.currentAudio) {
        try { this.currentAudio.pause(); this.currentAudio.currentTime = 0; } catch { /* ignore */ }
        this.currentAudio = null;
      }
      if (this.supported) speechSynthesis.cancel();
    },
    playUrl(url, rate = 1) {
      this.stop();
      const safeUrl = String(url || '').startsWith('//') ? 'https:' + url : url;
      const audio = new Audio(safeUrl);
      audio.playbackRate = rate;
      audio.preservesPitch = true;
      this.currentAudio = audio;
      audio.addEventListener('ended', () => { if (this.currentAudio === audio) this.currentAudio = null; }, { once: true });
      return audio.play().catch((err) => {
        if (this.currentAudio === audio) this.currentAudio = null;
        throw err;
      });
    }
  };

  /* ---------------- File reading (.txt / .pdf / .docx) ---------------- */
  const LIBS = {
    pdf: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
    pdfWorker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js',
    mammoth: 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js'
  };
  const scriptPromises = {};

  function loadScript(src) {
    if (!scriptPromises[src]) {
      scriptPromises[src] = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.async = true;
        s.onload = resolve;
        s.onerror = () => {
          delete scriptPromises[src];
          s.remove();
          reject(new Error('Could not load the file reader. PDF and Word files need an internet connection.'));
        };
        document.head.append(s);
      });
    }
    return scriptPromises[src];
  }

  async function extractPdf(file, onProgress) {
    await loadScript(LIBS.pdf);
    const lib = window.pdfjsLib;
    lib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
    const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      let out = '';
      let lastY = null;
      let lastH = 0;
      for (const item of content.items) {
        if (typeof item.str !== 'string') continue;
        const y = item.transform[5];
        const h = Math.abs(item.transform[3]) || item.height || 10;
        if (lastY !== null && Math.abs(y - lastY) > Math.max(2, h * 0.3)) {
          // New visual line: big vertical gap = new paragraph, otherwise continue the paragraph
          const gap = Math.abs(lastY - y);
          if (gap > Math.max(h, lastH) * 1.7) out = out.trimEnd() + '\n\n';
          else if (/[a-z]-$/i.test(out)) out = out.slice(0, -1); // join hyphenated words
          else if (!/\s$/.test(out)) out += ' ';
        }
        out += item.str;
        if (item.str.trim()) { lastY = y; lastH = h; }
      }
      pages.push(out.trim());
      onProgress?.(n, pdf.numPages);
    }
    return pages.filter(Boolean).join('\n\n');
  }

  async function extractText(file, onProgress) {
    const name = file.name.toLowerCase();
    if (name.endsWith('.txt') || file.type === 'text/plain') return file.text();
    if (name.endsWith('.docx')) {
      await loadScript(LIBS.mammoth);
      const { value } = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
      return value;
    }
    if (name.endsWith('.pdf') || file.type === 'application/pdf') return extractPdf(file, onProgress);
    if (name.endsWith('.doc')) throw new Error('Old .doc files are not supported. Please save the file as .docx first.');
    throw new Error('Unsupported file type. Please use a .txt, .pdf or .docx file.');
  }

  function toParagraphs(text) {
    const t = String(text || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
    const blocks = /\n[ \t]*\n/.test(t) ? t.split(/\n[ \t]*\n+/) : t.split('\n');
    return blocks
      .map((b) => b.replace(/\s*\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim())
      .filter(Boolean);
  }

  return { Store, translate, checkGrammar, lookup, posVi, Speech, extractText, toParagraphs };
})();
