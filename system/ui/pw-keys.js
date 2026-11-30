// Password fields take the keys that were pressed, not the Korean letters they produce.
// With the keyboard left in Korean (2-set) mode, "password" comes out as "ㅔㅁㄴㄴ재ㄱㅇ". This script turns every Hangul
// letter typed into a password field back into the key that made it (ㅂ → q, ㅃ → Q), so the keyboard mode no longer matters.
// It covers <input type="password">, fields switched to text by a "show" button, and anything marked data-pw-keys.
// Self-contained: no dependencies, safe to load more than once.
(function () {
  'use strict';
  if (window.__pwKeys) return;

  const CHO = ['r', 'R', 's', 'e', 'E', 'f', 'a', 'q', 'Q', 't', 'T', 'd', 'w', 'W', 'c', 'z', 'x', 'v', 'g'];
  const JUNG = ['k', 'o', 'i', 'O', 'j', 'p', 'u', 'P', 'h', 'hk', 'ho', 'hl', 'y', 'n', 'nj', 'np', 'nl', 'b', 'm', 'ml', 'l'];
  const JONG = ['', 'r', 'R', 'rt', 's', 'sw', 'sg', 'e', 'f', 'fr', 'fa', 'fq', 'ft', 'fx', 'fv', 'fg', 'a', 'q', 'qt', 't', 'T', 'd', 'w', 'c', 'z', 'x', 'v', 'g'];
  // Compatibility jamo U+3131 (ㄱ) … U+3163 (ㅣ), in code order
  const JAMO = ['r', 'R', 'rt', 's', 'sw', 'sg', 'e', 'E', 'f', 'fr', 'fa', 'fq', 'ft', 'fx', 'fv', 'fg', 'a', 'q', 'Q', 'qt', 't', 'T', 'd', 'w', 'W', 'c', 'z', 'x', 'v', 'g',
    'k', 'o', 'i', 'O', 'j', 'p', 'u', 'P', 'h', 'hk', 'ho', 'hl', 'y', 'n', 'nj', 'np', 'nl', 'b', 'm', 'ml', 'l'];
  const HANGUL = /[ᄀ-ᇿㄱ-ㅣ가-힣]/;

  function toKeys(text) {
    const value = String(text == null ? '' : text);
    if (!HANGUL.test(value)) return value;
    let out = '';
    for (const ch of value.normalize('NFC')) {
      const code = ch.charCodeAt(0);
      if (code >= 0xac00 && code <= 0xd7a3) {
        const n = code - 0xac00;
        out += CHO[Math.floor(n / 588)] + JUNG[Math.floor((n % 588) / 28)] + JONG[n % 28];
      } else if (code >= 0x3131 && code <= 0x3163) {
        out += JAMO[code - 0x3131];
      } else {
        out += ch;
      }
    }
    return out;
  }

  // A field counts once it has been seen as a password field: a "show password" button only changes its type.
  const seen = new WeakSet();
  function isSecret(el) {
    if (!el || el.tagName !== 'INPUT') return false;
    if (seen.has(el)) return true;
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (el.type === 'password' || el.hasAttribute('data-pw-keys') || auto === 'current-password' || auto === 'new-password') {
      seen.add(el);
      return true;
    }
    return false;
  }

  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  function fix(el) {
    if (!isSecret(el)) return;
    const before = el.value;
    const after = toKeys(before);
    if (after === before) return;
    let caret = null;
    try { caret = el.selectionStart; } catch (e) { /* this input type has no caret */ }
    const head = caret == null ? null : toKeys(before.slice(0, caret)).length;
    setter.call(el, after);   // the native setter, so frameworks that track the value (React) notice the change
    if (head != null) { try { el.setSelectionRange(head, head); } catch (e) { /* noop */ } }
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // While a syllable is still being composed the field is left alone (changing it mid-composition confuses the IME);
  // it is converted the moment the syllable is committed, and again before anything can read the value.
  document.addEventListener('compositionend', (event) => { const el = event.target; setTimeout(() => fix(el), 0); }, true);
  document.addEventListener('input', (event) => { if (!event.isComposing) fix(event.target); }, true);
  document.addEventListener('change', (event) => fix(event.target), true);
  document.addEventListener('focusout', (event) => fix(event.target), true);
  document.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) fix(event.target); }, true);
  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (form && form.querySelectorAll) form.querySelectorAll('input').forEach(fix);
  }, true);

  window.__pwKeys = { toKeys, fix };
})();
