import { DEFAULT_SETTINGS, resolveTranslationConfig } from './constants.js';
import {
  AI_TEST_TIMEOUT_MS,
  AI_TRANSLATE_TIMEOUT_MS,
  AiTranslationError,
  scrubSecret,
  translateWithAi,
  validateBaseUrl,
  validateModelId,
} from './ai-translator.js';

const GOOGLE_TIMEOUT_MS = 1800;
const CHROME_TIMEOUT_MS = 750;
const MYMEMORY_TIMEOUT_MS = 1500;
const MAX_CONTEXT_TURNS = 5;
const PERMANENT_ERROR_COOLDOWN_MS = 30_000;
const RATE_LIMIT_COOLDOWN_MS = 8_000;
const TIMEOUT_COOLDOWN_MS = 30_000;
const MAX_CONCURRENT_AI_REQUESTS = 2;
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
  constructor(fetchImpl = null, options = {}) {
    this.fetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.now = options.now ?? (() => Date.now());
    this.chromeTranslators = new Map();
    this.lastEngine = 'Google Translate';
    this.aiConfig = resolveTranslationConfig(DEFAULT_SETTINGS);
    this.contextTitle = '';
    this.contextHistory = [];
    this.inFlightOriginals = new Map();
    this.contextGeneration = 0;
    this.nextRequestId = 0;
    this.aiCooldownUntil = 0;
    this.lastAiError = '';
  }

  configure(settings) {
    this.aiConfig = resolveTranslationConfig(settings);
    this.aiCooldownUntil = 0;
    this.lastAiError = '';
  }

  setContextTitle(title = '') {
    this.contextTitle = typeof title === 'string' ? title.trim() : '';
  }

  resetContext(title = '') {
    this.contextGeneration++;
    this.contextHistory = [];
    this.inFlightOriginals.clear();
    this.setContextTitle(title);
  }

  _buildContextSnapshot() {
    const combined = [...this.contextHistory];
    for (const original of this.inFlightOriginals.values()) {
      combined.push({ original, translated: '' });
    }
    return {
      title: this.contextTitle,
      history: combined.slice(-MAX_CONTEXT_TURNS),
    };
  }

  _recordContextTurn(generation, original, translated) {
    if (generation !== this.contextGeneration || !original || !translated) return;
    this.contextHistory = [
      ...this.contextHistory.slice(-(MAX_CONTEXT_TURNS - 1)),
      { original, translated },
    ];
  }

  async testConnection(settings) {
    const config = resolveTranslationConfig(settings);
    if (config.provider === 'google') {
      return { ok: true, engine: 'Google Translate', translated: 'Sẵn sàng dùng Google Translate.', latencyMs: 0 };
    }
    if (config.spec.requiresKey && !config.apiKey) {
      return { ok: false, error: `Vui lòng nhập API key cho ${config.engineName}.` };
    }

    try {
      validateBaseUrl(config.baseUrl);
      validateModelId(config.model);
    } catch (err) {
      return { ok: false, error: err?.message || 'Cấu hình AI không hợp lệ.' };
    }

    const startedAt = this.now();
    try {
      const translated = await translateWithAi({
        text: 'Hello, nice to meet you.',
        sourceLang: 'en',
        targetLang: settings?.targetLang || 'vi',
        config,
        context: { title: 'Connection test', history: [] },
        fetchImpl: this.fetch,
        timeoutMs: AI_TEST_TIMEOUT_MS,
      });
      return {
        ok: true,
        engine: config.engineName,
        translated,
        latencyMs: Math.max(0, Math.round(this.now() - startedAt)),
      };
    } catch (err) {
      return {
        ok: false,
        error: scrubSecret(err?.message || 'Không thể kết nối tới AI provider.', config.apiKey),
      };
    }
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

    const generation = this.contextGeneration;
    let fallbackReason = '';

    // Tier 0: Context-aware AI provider (when user enabled & configured a key/local endpoint)
    if (this.aiConfig.isAiEnabled) {
      const now = this.now();
      if (now >= this.aiCooldownUntil && this.inFlightOriginals.size < MAX_CONCURRENT_AI_REQUESTS) {
        const snapshot = this._buildContextSnapshot();
        const requestId = ++this.nextRequestId;
        this.inFlightOriginals.set(requestId, clean);
        try {
          const aiTranslated = await translateWithAi({
            text: clean,
            sourceLang,
            targetLang,
            config: this.aiConfig,
            context: snapshot,
            fetchImpl: this.fetch,
            timeoutMs: AI_TRANSLATE_TIMEOUT_MS,
          });
          this.inFlightOriginals.delete(requestId);
          this.lastEngine = this.aiConfig.engineName;
          if (this.now() >= this.aiCooldownUntil) this.lastAiError = '';
          this._recordContextTurn(generation, clean, aiTranslated);
          return { translated: aiTranslated, engine: this.aiConfig.engineName };
        } catch (err) {
          this.inFlightOriginals.delete(requestId);
          const safeMsg = scrubSecret(err?.message || 'Lỗi dịch AI', this.aiConfig.apiKey);
          fallbackReason = safeMsg;
          this.lastAiError = safeMsg;
          if (err instanceof AiTranslationError && err.permanent) {
            this.aiCooldownUntil = now + PERMANENT_ERROR_COOLDOWN_MS;
          } else if (err instanceof AiTranslationError && err.rateLimited) {
            this.aiCooldownUntil = now + RATE_LIMIT_COOLDOWN_MS;
          } else if (err instanceof AiTranslationError && err.timedOut) {
            this.aiCooldownUntil = this.now() + TIMEOUT_COOLDOWN_MS;
          }
          console.warn(`[LiveVoice] AI translation failed (${this.aiConfig.provider}), falling back:`, safeMsg);
        }
      } else {
        fallbackReason = this.lastAiError || 'AI đang bận, tạm dùng Google Translate.';
      }
    }

    const input = sourceLang === 'en' && targetLang === 'vi' ? clarifyEnglishIdioms(clean) : clean;
    const withFallback = (translated, engine) => {
      this._recordContextTurn(generation, clean, translated);
      return fallbackReason ? { translated, engine, fallbackReason } : { translated, engine };
    };

    // Tier 1: Google Translate
    try {
      const google = await this._translateWithGoogleDict(input, sourceLang, targetLang);
      return withFallback(google, 'Google Translate');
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
      return withFallback(builtin, 'Chrome Offline AI');
    }

    // Tier 3: MyMemory free endpoint
    try {
      const mem = await this._translateWithMyMemory(input, sourceLang, targetLang);
      return withFallback(mem, 'MyMemory Free');
    } catch (err) {
      console.warn('[LiveVoice] MyMemory fallback failed:', err?.message);
    }

    return fallbackReason
      ? { translated: clean, engine: 'Original (offline)', fallbackReason }
      : { translated: clean, engine: 'Original (offline)' };
  }
}
