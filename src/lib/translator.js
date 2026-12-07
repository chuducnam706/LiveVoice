const GOOGLE_TIMEOUT_MS = 1800;
const CHROME_TIMEOUT_MS = 750;
const MYMEMORY_TIMEOUT_MS = 1500;
const DISREGARD_IDIOM = /(^|[.!?]\s+|\band\s+)let\s+((?:[\p{L}\p{M}\p{N}'’-]+\s+){0,6}(?:security|safety|consequences|risks?|costs?|rules|objections|reputation))\s+be\s+damned\b/giu;

function clarifyEnglishIdioms(text) {
  return text.replace(DISREGARD_IDIOM, (_match, lead, topic, offset) => {
    const attached = /^and\s+$/i.test(lead);
    const transition = attached && offset > 0 ? 'regardless' : 'Regardless';
    return `${attached ? '' : lead}${transition} of ${topic}`;
  });
}

/**
 * Parse JSON returned by clients5.google.com/translate_a/t?client=dict-chrome-ex
 * Handles both ["translated"] and [["translated", "en"]] formats.
 */
export function parseGoogleDictResponse(data) {
  if (!data) return '';
  if (typeof data === 'string') return data.trim();
  if (Array.isArray(data)) {
    if (data.length === 0) return '';
    if (typeof data[0] === 'string') {
      return data.filter((s) => typeof s === 'string').join(' ').trim();
    }
    if (Array.isArray(data[0]) && typeof data[0][0] === 'string') {
      return data
        .map((item) => (Array.isArray(item) && typeof item[0] === 'string' ? item[0] : ''))
        .filter(Boolean)
        .join(' ')
        .trim();
    }
  }
  return '';
}

export class LiveTranslator {
  constructor(fetchImpl = globalThis.fetch?.bind(globalThis)) {
    this.fetch = fetchImpl;
    this.chromeTranslators = new Map();
    this.lastEngine = 'Google Translate';
  }

  /**
   * Pre-warm Chrome's built-in on-device Translator API as an offline backup.
   */
  async warmChromeTranslator(sourceLang, targetLang) {
    if (
      !sourceLang ||
      !targetLang ||
      sourceLang === targetLang ||
      typeof globalThis.Translator === 'undefined'
    ) {
      return false;
    }

    try {
      const availability = await globalThis.Translator.availability({
        sourceLanguage: sourceLang,
        targetLanguage: targetLang,
      });
      if (availability === 'available' || availability === 'downloadable') {
        await globalThis.Translator.create({
          sourceLanguage: sourceLang,
          targetLanguage: targetLang,
        });
        return true;
      }
    } catch {
      // Built-in translator unavailable; Google Translate handles it
    }
    return false;
  }

  async _translateWithGoogleDict(text, sourceLang, targetLang) {
    const url =
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex` +
      `&sl=${encodeURIComponent(sourceLang)}` +
      `&tl=${encodeURIComponent(targetLang)}` +
      `&q=${encodeURIComponent(text)}`;

    const res = await this.fetch(url, {
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Google translate HTTP ${res.status}`);

    const data = await res.json();
    const parsed = parseGoogleDictResponse(data);
    if (!parsed) throw new Error('Empty Google translate response');

    this.lastEngine = 'Google Translate';
    return parsed;
  }

  async _translateWithChromeBuiltin(text, sourceLang, targetLang, signal) {
    if (typeof globalThis.Translator === 'undefined') return null;

    const key = `${sourceLang}->${targetLang}`;
    let instance = this.chromeTranslators.get(key);

    if (!instance) {
      try {
        const availability = await globalThis.Translator.availability({
          sourceLanguage: sourceLang,
          targetLanguage: targetLang,
        });
        if (availability !== 'available') return null;

        instance = await globalThis.Translator.create({
          sourceLanguage: sourceLang,
          targetLanguage: targetLang,
        });
        this.chromeTranslators.set(key, instance);
      } catch {
        return null;
      }
    }

    try {
      signal.throwIfAborted();
      const translated = await instance.translate(text, { signal });
      if (translated && translated.trim()) {
        this.lastEngine = 'Chrome Offline AI';
        return translated.trim();
      }
    } catch {
      if (!signal.aborted) this.chromeTranslators.delete(key);
    }
    return null;
  }

  async _translateWithMyMemory(text, sourceLang, targetLang) {
    const url =
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}` +
      `&langpair=${encodeURIComponent(`${sourceLang}|${targetLang}`)}`;

    const res = await this.fetch(url, {
      signal: AbortSignal.timeout(MYMEMORY_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`MyMemory HTTP ${res.status}`);

    const data = await res.json();
    const translated = data?.responseData?.translatedText?.trim();
    if (!translated || data?.responseStatus >= 400) {
      throw new Error('Invalid MyMemory response');
    }

    this.lastEngine = 'MyMemory Free';
    return translated;
  }

  async translate(text, sourceLang = 'en', targetLang = 'vi') {
    const clean = (text || '').trim();
    if (!clean) return { translated: '', engine: this.lastEngine };
    if (sourceLang === targetLang) {
      return { translated: clean, engine: 'Direct' };
    }
    const input = sourceLang === 'en' && targetLang === 'vi' ? clarifyEnglishIdioms(clean) : clean;

    // Tier 1: Google Translate
    try {
      const google = await this._translateWithGoogleDict(input, sourceLang, targetLang);
      return { translated: google, engine: 'Google Translate' };
    } catch (err) {
      console.warn('[LiveVoice] Google translate failed, trying offline fallback:', err?.message);
    }

    // Tier 2: Chrome built-in on-device Translator API (offline fallback)
    const signal = AbortSignal.timeout(CHROME_TIMEOUT_MS);
    const builtin = await Promise.race([
      this._translateWithChromeBuiltin(input, sourceLang, targetLang, signal),
      new Promise((resolve) => signal.addEventListener('abort', () => resolve(null), { once: true })),
    ]);
    if (builtin) {
      return { translated: builtin, engine: 'Chrome Offline AI' };
    }

    // Tier 3: MyMemory free endpoint
    try {
      const mem = await this._translateWithMyMemory(input, sourceLang, targetLang);
      return { translated: mem, engine: 'MyMemory Free' };
    } catch (err) {
      console.warn('[LiveVoice] MyMemory fallback failed:', err?.message);
    }

    return { translated: clean, engine: 'Original (offline)' };
  }
}
