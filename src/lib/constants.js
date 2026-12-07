export const DEFAULT_SETTINGS = {
  sourceLang: 'en', // 'en' | 'ja' | 'zh' | 'ko' | 'fr' | 'de' | 'es' | 'ru' | 'th' | 'id'
  targetLang: 'vi',
  whisperModel: 'balanced', // 'fast' (Moonshine Tiny / Whisper Tiny) | 'balanced' (Moonshine Base / Whisper Base) | 'accurate' (Whisper Small)
  ttsEnabled: true,
  ttsProvider: 'auto', // 'auto' (Google TTS -> System Voice) | 'system' (System Voice only)
  ttsRate: 1.3, // 0.8 - 1.8
  ttsVolume: 1.0, // 0.2 - 1.0
  duckOriginalVolume: 0.2, // Original tab volume while Vietnamese voice is speaking (0 - 1)
  baseOriginalVolume: 0.9, // Original tab volume when Vietnamese voice is silent (0 - 1)
  showOverlay: false, // Minimal floating text bar on the tab (OFF by default per user preference)
};

export const MODEL_PRESETS = {
  fast: {
    label: 'Siêu nhanh (~50–60 MB)',
    en: {
      id: 'onnx-community/moonshine-tiny-ONNX',
      arch: 'moonshine',
      shortName: 'Moonshine Tiny',
    },
    multi: {
      id: 'onnx-community/whisper-tiny',
      arch: 'whisper',
      shortName: 'Whisper Tiny',
    },
  },
  balanced: {
    label: 'Cân bằng · khuyên dùng (~100–120 MB)',
    en: {
      id: 'onnx-community/moonshine-base-ONNX',
      arch: 'moonshine',
      shortName: 'Moonshine Base',
    },
    multi: {
      id: 'onnx-community/whisper-base',
      arch: 'whisper',
      shortName: 'Whisper Base',
    },
  },
  accurate: {
    label: 'Chính xác cao (Whisper Small ~550 MB)',
    en: {
      id: 'onnx-community/whisper-small',
      arch: 'whisper',
      shortName: 'Whisper Small',
    },
    multi: {
      id: 'onnx-community/whisper-small',
      arch: 'whisper',
      shortName: 'Whisper Small',
    },
  },
};

/**
 * Resolve the optimal ONNX STT model for a given preset and source language.
 * Uses Moonshine (variable-length encoder, 5x faster than Whisper) for English fast/balanced modes.
 */
export function resolveSttModel(presetKey, sourceLang = 'en') {
  // Backward compatibility with v1.0.0 stored preset names ('tiny', 'base', 'small')
  const legacyMap = { tiny: 'fast', base: 'balanced', small: 'accurate' };
  const normalizedKey = legacyMap[presetKey] || (MODEL_PRESETS[presetKey] ? presetKey : 'fast');
  const preset = MODEL_PRESETS[normalizedKey];
  const spec = sourceLang === 'en' ? preset.en : preset.multi;
  return { presetKey: normalizedKey, ...spec };
}

// Map ISO-639-1 codes to Whisper full language names expected by Transformers.js
export const WHISPER_LANG_MAP = {
  en: 'english',
  ja: 'japanese',
  zh: 'chinese',
  ko: 'korean',
  fr: 'french',
  de: 'german',
  es: 'spanish',
  ru: 'russian',
  th: 'thai',
  id: 'indonesian',
};

export const SOURCE_LANGUAGES = [
  { code: 'en', label: 'Tiếng Anh (English)' },
  { code: 'ja', label: 'Tiếng Nhật (日本語)' },
  { code: 'zh', label: 'Tiếng Trung (中文)' },
  { code: 'ko', label: 'Tiếng Hàn (한국어)' },
  { code: 'fr', label: 'Tiếng Pháp (Français)' },
  { code: 'de', label: 'Tiếng Đức (Deutsch)' },
  { code: 'es', label: 'Tiếng Tây Ban Nha' },
  { code: 'ru', label: 'Tiếng Nga (Русский)' },
  { code: 'th', label: 'Tiếng Thái (ไทย)' },
  { code: 'id', label: 'Tiếng Indonesia' },
];

export const TARGET_LANGUAGES = [
  { code: 'vi', label: 'Tiếng Việt' },
  { code: 'en', label: 'Tiếng Anh' },
];
