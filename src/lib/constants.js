const OPENAI_DEFAULT_MODEL = 'gpt-6-luna';
const RETIRED_OPENAI_MODELS = new Set(['gpt-4.1-nano', 'gpt-4.1-nano-2025-04-14']);
const GROQ_DEFAULT_MODEL = 'openai/gpt-oss-120b';
const RETIRED_GROQ_MODELS = new Map([
  ['llama-3.3-70b-versatile', GROQ_DEFAULT_MODEL],
  ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'],
]);

export const TRANSLATION_PROVIDERS = {
  google: {
    id: 'google',
    label: 'Google Translate (Miễn phí · không cần key)',
    engineName: 'Google Translate',
    requiresKey: false,
    defaultModel: '',
    defaultBaseUrl: '',
    keyPlaceholder: '',
    modelPlaceholder: '',
    helpText: 'Dùng Google Translate không cần API key. Dịch vụ có thể giới hạn lượt gọi.',
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini AI (Có quota miễn phí · có trả phí)',
    engineName: 'Gemini AI',
    requiresKey: true,
    defaultModel: 'gemini-3.5-flash-lite',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyPlaceholder: 'AIza...',
    modelPlaceholder: 'gemini-3.5-flash-lite',
    helpText: 'Lấy key tại aistudio.google.com/apikey. Quota và chi phí tùy model, dự án và gói API.',
  },
  groq: {
    id: 'groq',
    label: 'Groq AI (Có quota miễn phí · có trả phí)',
    engineName: 'Groq AI',
    requiresKey: true,
    defaultModel: GROQ_DEFAULT_MODEL,
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    keyPlaceholder: 'gsk_...',
    modelPlaceholder: GROQ_DEFAULT_MODEL,
    helpText: 'Lấy key tại console.groq.com/keys. Free tier có giới hạn token và lượt gọi. Xem gói hiện tại trong Groq Console.',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (GPT-6 Luna · trả phí)',
    engineName: 'OpenAI',
    requiresKey: true,
    defaultModel: OPENAI_DEFAULT_MODEL,
    defaultBaseUrl: 'https://api.openai.com/v1',
    keyPlaceholder: 'sk-...',
    modelPlaceholder: OPENAI_DEFAULT_MODEL,
    helpText: 'Lấy key tại platform.openai.com/api-keys. GPT-6 Luna cần gói API trả phí và quyền dùng model.',
  },
  claude: {
    id: 'claude',
    label: 'Claude (Anthropic · trả phí)',
    engineName: 'Claude',
    requiresKey: true,
    defaultModel: 'claude-haiku-5-5',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    keyPlaceholder: 'sk-ant-...',
    modelPlaceholder: 'claude-haiku-5-5',
    helpText: 'Lấy API key tại platform.claude.com. Cần credit API.',
  },
  custom: {
    id: 'custom',
    label: 'Custom OpenAI-Compatible (OpenRouter, DeepSeek, Ollama...)',
    engineName: 'Custom AI',
    requiresKey: false,
    defaultModel: 'qwen2.5:7b',
    defaultBaseUrl: 'http://localhost:11434/v1',
    keyPlaceholder: 'sk-... (để trống nếu dùng Ollama local)',
    modelPlaceholder: 'qwen2.5:7b hoặc deepseek-chat',
    helpText: 'Chi phí theo nhà cung cấp. DeepSeek tính phí API theo mức dùng. Ollama/LM Studio chạy cục bộ dùng tài nguyên máy.',
  },
};

export const AI_TONES = [
  { id: 'natural', label: 'Tự nhiên · lồng tiếng (khuyên dùng)' },
  { id: 'accurate', label: 'Sát nghĩa · kỹ thuật / học thuật' },
];

export const DEFAULT_SETTINGS = {
  sourceLang: 'en', // 'en' | 'ja' | 'zh' | 'ko' | 'fr' | 'de' | 'es' | 'ru' | 'th' | 'id'
  targetLang: 'vi',
  whisperModel: 'balanced', // 'fast' (Moonshine Tiny / Whisper Tiny) | 'balanced' (Moonshine Base / Whisper Base) | 'accurate' (Whisper Small)
  translationProvider: 'google', // 'google' | 'gemini' | 'groq' | 'openai' | 'claude' | 'custom'
  aiApiKeys: {
    gemini: '',
    groq: '',
    openai: '',
    claude: '',
    custom: '',
  },
  aiModels: {
    gemini: TRANSLATION_PROVIDERS.gemini.defaultModel,
    groq: TRANSLATION_PROVIDERS.groq.defaultModel,
    openai: TRANSLATION_PROVIDERS.openai.defaultModel,
    claude: TRANSLATION_PROVIDERS.claude.defaultModel,
    custom: TRANSLATION_PROVIDERS.custom.defaultModel,
  },
  aiBaseUrl: TRANSLATION_PROVIDERS.custom.defaultBaseUrl,
  aiTone: 'natural', // 'natural' | 'accurate'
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

export const LANGUAGE_NAMES = {
  vi: 'Tiếng Việt',
  en: 'English',
  ja: 'Japanese',
  zh: 'Chinese',
  ko: 'Korean',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
  ru: 'Russian',
  th: 'Thai',
  id: 'Indonesian',
};

/**
 * Immutably merge user settings with defaults, preserving per-provider AI keys and models.
 */
export function mergeSettings(base = DEFAULT_SETTINGS, partial = {}) {
  const merged = {
    ...DEFAULT_SETTINGS,
    ...(base || {}),
    ...(partial || {}),
    aiApiKeys: {
      ...DEFAULT_SETTINGS.aiApiKeys,
      ...(base?.aiApiKeys || {}),
      ...(partial?.aiApiKeys || {}),
    },
    aiModels: {
      ...DEFAULT_SETTINGS.aiModels,
      ...(base?.aiModels || {}),
      ...(partial?.aiModels || {}),
    },
  };

  if (RETIRED_OPENAI_MODELS.has(merged.aiModels.openai?.trim?.())) {
    merged.aiModels.openai = OPENAI_DEFAULT_MODEL;
  }
  const groqReplacement = RETIRED_GROQ_MODELS.get(merged.aiModels.groq?.trim?.());
  if (groqReplacement) {
    merged.aiModels.groq = groqReplacement;
  }
  merged.whisperModel = resolveSttModel(merged.whisperModel, merged.sourceLang).presetKey;
  if (!TRANSLATION_PROVIDERS[merged.translationProvider]) {
    merged.translationProvider = DEFAULT_SETTINGS.translationProvider;
  }
  if (!AI_TONES.some((tone) => tone.id === merged.aiTone)) {
    merged.aiTone = DEFAULT_SETTINGS.aiTone;
  }
  return merged;
}

/**
 * Resolve the active translation provider configuration from user settings.
 */
export function resolveTranslationConfig(settings = DEFAULT_SETTINGS) {
  const normalized = mergeSettings(settings);
  const provider = normalized.translationProvider;
  const spec = TRANSLATION_PROVIDERS[provider] || TRANSLATION_PROVIDERS.google;
  const apiKey = typeof normalized.aiApiKeys[provider] === 'string'
    ? normalized.aiApiKeys[provider].trim()
    : '';
  const customModel = typeof normalized.aiModels[provider] === 'string'
    ? normalized.aiModels[provider].trim()
    : '';
  const model = customModel || spec.defaultModel;
  const baseUrl = provider === 'custom'
    ? (normalized.aiBaseUrl || spec.defaultBaseUrl).trim()
    : spec.defaultBaseUrl;
  const isAiEnabled = provider !== 'google' &&
    Boolean(model) &&
    Boolean(baseUrl) &&
    (!spec.requiresKey || Boolean(apiKey));

  return {
    provider,
    spec,
    engineName: spec.engineName,
    apiKey,
    model,
    baseUrl,
    tone: normalized.aiTone,
    isAiEnabled,
  };
}
