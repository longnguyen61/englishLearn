# WordBridge — Learn English with Vietnamese 🌉

A browser app for Vietnamese speakers learning English vocabulary. Nothing to install or build.

## How to run
Double-click `index.html` (Chrome or Edge works best for pronunciation).
You need internet for translations, IPA/definitions, the font, and reading PDF/Word files.

## Features
- **Learn → Test → Re-learn**
  1. Learn the word: Vietnamese meaning, IPA, definition, example sentence, 🔊 normal and 🐢 slow pronunciation.
  2. Press **Test me**: the word is hidden (letter boxes) and you type it.
  3. After **5 wrong tries** you are sent back to learn the word again, then retest.
  4. Answer correctly in 3 sessions in a row (without running out of tries) → *Mastered*.
- **Starter list** of ~100 common words and phrases, plus your own words (auto-translated, editable).
- **Duplicate / already-added detection**:
  - Adding or renaming a word detects existing entries (case-insensitive), prevents duplicates, shows the saved meaning and status, and offers quick **Learn** / **Edit** actions.
  - Reading a document underlines both single words and multi-word phrases already in *My Words*, counts detected entries with a **Review detected** shortcut, and flags already-added selections in the bottom bar.
- **Read tab**: load a `.txt`, `.pdf` or `.docx` file (or paste text). Click a word or drag to select a phrase,
  then **Learn now** (same Learn → Test rules, with the sentence from the document as the example) or **Save**.
- Progress is saved in the browser (localStorage). Settings has backup **Export/Import** and **Reset progress**.

## Files
- `index.html` – layout and dialogs
- `styles.css` – styles (light and dark mode)
- `js/starter-words.js` – built-in vocabulary
- `js/services.js` – storage, translation (Google → MyMemory fallback), dictionary (dictionaryapi.dev), speech, file parsing (pdf.js, mammoth)
- `js/app.js` – app logic and UI
