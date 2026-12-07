import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  TRANSLATION_PROVIDERS,
  mergeSettings,
  resolveTranslationConfig,
} from '../src/lib/constants.js';
import {
  buildTranslationMessages,
  cleanAiOutput,
  translateWithAi,
  validateBaseUrl,
  validateModelId,
} from '../src/lib/ai-translator.js';
import { LiveTranslator } from '../src/lib/translator.js';

test('mergeSettings preserves keys across providers without mutating inputs', () => {
  const base = {
    ...DEFAULT_SETTINGS,
    translationProvider: 'gemini',
    aiApiKeys: { ...DEFAULT_SETTINGS.aiApiKeys, gemini: 'AIza-secret-1' },
  };
  const partial = {
    translationProvider: 'groq',
    aiApiKeys: { groq: 'gsk-secret-2' },
    aiModels: { groq: 'llama-3.3-70b-versatile' },
  };

  const merged = mergeSettings(base, partial);
  assert.notEqual(merged, base);
  assert.notEqual(merged.aiApiKeys, base.aiApiKeys);
  assert.equal(merged.translationProvider, 'groq');
  assert.equal(merged.aiApiKeys.gemini, 'AIza-secret-1');
  assert.equal(merged.aiApiKeys.groq, 'gsk-secret-2');
  assert.equal(base.aiApiKeys.groq, '');
});

test('resolveTranslationConfig resolves defaults, credentials, and keyless local custom endpoint', () => {
  const googleCfg = resolveTranslationConfig(DEFAULT_SETTINGS);
  assert.equal(googleCfg.provider, 'google');
  assert.equal(googleCfg.isAiEnabled, false);

  const geminiNoKey = resolveTranslationConfig({ ...DEFAULT_SETTINGS, translationProvider: 'gemini' });
  assert.equal(geminiNoKey.isAiEnabled, false);
  assert.equal(geminiNoKey.model, TRANSLATION_PROVIDERS.gemini.defaultModel);

  const geminiWithKey = resolveTranslationConfig({
    ...DEFAULT_SETTINGS,
    translationProvider: 'gemini',
    aiApiKeys: { gemini: '  AIza-key-123  ' },
  });
  assert.equal(geminiWithKey.isAiEnabled, true);
  assert.equal(geminiWithKey.apiKey, 'AIza-key-123');

  const localOllama = resolveTranslationConfig({
    ...DEFAULT_SETTINGS,
    translationProvider: 'custom',
    aiBaseUrl: 'http://localhost:11434/v1',
    aiModels: { custom: 'qwen2.5:7b' },
  });
  assert.equal(localOllama.isAiEnabled, true);
  assert.equal(localOllama.apiKey, '');
  assert.equal(localOllama.baseUrl, 'http://localhost:11434/v1');
});

test('validateBaseUrl and validateModelId reject unsafe inputs', () => {
  assert.equal(validateBaseUrl('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1');
  assert.equal(validateBaseUrl('http://localhost:11434/v1'), 'http://localhost:11434/v1');
  assert.equal(validateBaseUrl('http://127.0.0.1:1234/v1/'), 'http://127.0.0.1:1234/v1');

  assert.throws(() => validateBaseUrl('http://evil.example.com/v1'), /HTTPS/i);
  assert.throws(() => validateBaseUrl('javascript:alert(1)'), /URL/i);
  assert.throws(() => validateBaseUrl('not-a-url'), /URL/i);

  assert.equal(validateModelId('gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
  assert.equal(validateModelId('qwen/qwen3-32b:free'), 'qwen/qwen3-32b:free');
  assert.throws(() => validateModelId('../models/other'), /Model/i);
  assert.throws(() => validateModelId('model?key=hack'), /Model/i);
});

test('cleanAiOutput removes think blocks, wrapper quotes, and stray tags', () => {
  assert.equal(
    cleanAiOutput('<think>analyzing context...</think>\n"Chào mừng các bạn quay lại kênh của mình."'),
    'Chào mừng các bạn quay lại kênh của mình.'
  );
  assert.equal(
    cleanAiOutput('<translate>Đây là bản dịch chuẩn.</translate>'),
    'Đây là bản dịch chuẩn.'
  );
  assert.equal(cleanAiOutput('   '), '');
});

test('buildTranslationMessages includes video title and recent context turns', () => {
  const { systemPrompt, userPrompt } = buildTranslationMessages({
    text: 'Now let us benchmark the new chip.',
    sourceLang: 'en',
    targetLang: 'vi',
    tone: 'natural',
    title: 'NVIDIA Keynote 2026',
    history: [
      { original: 'Welcome everyone.', translated: 'Chào mừng mọi người.' },
    ],
  });

  assert.match(systemPrompt, /Tiếng Việt/i);
  assert.match(userPrompt, /NVIDIA Keynote 2026/);
  assert.match(userPrompt, /Welcome everyone\./);
  assert.match(userPrompt, /Chào mừng mọi người\./);
  assert.match(userPrompt, /<translate>\s*Now let us benchmark the new chip\.\s*<\/translate>/);
});

test('translateWithAi calls Gemini with header auth (never in URL) and parses candidate text', async () => {
  let capturedUrl = '';
  let capturedInit = null;
  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedInit = init;
    return {
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ text: 'Chào các bạn, hôm nay chúng ta cùng test con chip mới này nhé.' }],
            },
          },
        ],
      }),
    };
  };

  const config = resolveTranslationConfig({
    ...DEFAULT_SETTINGS,
    translationProvider: 'gemini',
    aiApiKeys: { gemini: 'AIza-TOP-SECRET-KEY' },
  });

  const translated = await translateWithAi({
    text: 'Hey guys, today we test this new chip.',
    sourceLang: 'en',
    targetLang: 'vi',
    config,
    context: { title: 'Tech Review', history: [] },
    fetchImpl: mockFetch,
  });

  assert.equal(translated, 'Chào các bạn, hôm nay chúng ta cùng test con chip mới này nhé.');
  assert.ok(capturedUrl.startsWith('https://generativelanguage.googleapis.com/v1beta/models/'));
  assert.ok(!capturedUrl.includes('AIza-TOP-SECRET-KEY'), 'API key must never appear in URL');
  assert.equal(capturedInit.headers['x-goog-api-key'], 'AIza-TOP-SECRET-KEY');
});

test('translateWithAi supports OpenAI-compatible providers and scrubs keys from error messages', async () => {
  let capturedUrl = '';
  let capturedHeaders = null;
  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedHeaders = init.headers;
    return {
      ok: false,
      status: 401,
      json: async () => ({ error: { message: 'Incorrect API key provided: gsk_SENSITIVE_999' } }),
    };
  };

  const config = resolveTranslationConfig({
    ...DEFAULT_SETTINGS,
    translationProvider: 'groq',
    aiApiKeys: { groq: 'gsk_SENSITIVE_999' },
  });

  await assert.rejects(
    () => translateWithAi({
      text: 'Hello world.',
      sourceLang: 'en',
      targetLang: 'vi',
      config,
      context: { title: '', history: [] },
      fetchImpl: mockFetch,
    }),
    (err) => {
      assert.equal(err.status, 401);
      assert.equal(err.permanent, true);
      assert.ok(!err.message.includes('gsk_SENSITIVE_999'), 'API key must be scrubbed from errors');
      return true;
    }
  );
  assert.equal(capturedUrl, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(capturedHeaders.Authorization, 'Bearer gsk_SENSITIVE_999');
});

test('LiveTranslator uses AI with rolling context, resets context per video, and falls back with cooldown on auth failure', async () => {
  const aiPrompts = [];
  let googleCalls = 0;
  let failAuth = false;

  const mockFetch = async (url, init) => {
    if (url.includes('api.groq.com')) {
      if (failAuth) {
        return { ok: false, status: 401, json: async () => ({ error: { message: 'Unauthorized' } }) };
      }
      const body = JSON.parse(init.body);
      const userMsg = body.messages.find((m) => m.role === 'user')?.content || '';
      aiPrompts.push(userMsg);
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: `AI dịch #${aiPrompts.length}` } }],
        }),
      };
    }
    if (url.includes('clients5.google.com')) {
      googleCalls++;
      return { ok: true, json: async () => ['Google dự phòng'] };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const translator = new LiveTranslator(mockFetch);
  translator.configure({
    ...DEFAULT_SETTINGS,
    translationProvider: 'groq',
    aiApiKeys: { groq: 'gsk_valid_key' },
  });
  translator.resetContext('AI Engineering Podcast');

  const first = await translator.translate('First sentence about agents.', 'en', 'vi');
  assert.equal(first.translated, 'AI dịch #1');
  assert.equal(first.engine, 'Groq AI');

  const second = await translator.translate('It scales very well.', 'en', 'vi');
  assert.equal(second.translated, 'AI dịch #2');
  assert.match(aiPrompts[1], /AI Engineering Podcast/);
  assert.match(aiPrompts[1], /First sentence about agents\./);
  assert.match(aiPrompts[1], /AI dịch #1/);

  translator.resetContext('Cooking Show');
  await translator.translate('Slice the onions finely.', 'en', 'vi');
  assert.match(aiPrompts[2], /Cooking Show/);
  assert.ok(!aiPrompts[2].includes('First sentence about agents.'), 'Previous video context must be cleared');

  // Auth failure triggers fallback to Google Translate AND temporary cooldown
  failAuth = true;
  const fallback1 = await translator.translate('Bad key sentence 1.', 'en', 'vi');
  assert.equal(fallback1.translated, 'Google dự phòng');
  assert.equal(fallback1.engine, 'Google Translate');
  assert.ok(fallback1.fallbackReason);
  assert.equal(googleCalls, 1);

  const aiCountAfterFail = aiPrompts.length;
  const fallback2 = await translator.translate('Bad key sentence 2.', 'en', 'vi');
  assert.equal(fallback2.translated, 'Google dự phòng');
  assert.equal(aiPrompts.length, aiCountAfterFail, 'Cooldown should avoid retrying broken key immediately');
  assert.equal(googleCalls, 2);

  // Updating settings clears cooldown immediately
  failAuth = false;
  translator.configure({
    ...DEFAULT_SETTINGS,
    translationProvider: 'groq',
    aiApiKeys: { groq: 'gsk_new_valid_key' },
  });
  const recovered = await translator.translate('Recovered sentence.', 'en', 'vi');
  assert.equal(recovered.engine, 'Groq AI');
});

test('LiveTranslator testConnection verifies provider credentials and returns latency', async () => {
  const mockFetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{ message: { content: 'Xin chào, rất vui được gặp bạn.' } }],
    }),
  });

  const translator = new LiveTranslator(mockFetch);
  const okResult = await translator.testConnection({
    ...DEFAULT_SETTINGS,
    translationProvider: 'openai',
    aiApiKeys: { openai: 'sk-test-123' },
  });
  assert.equal(okResult.ok, true);
  assert.equal(okResult.translated, 'Xin chào, rất vui được gặp bạn.');
  assert.equal(okResult.engine, 'OpenAI');
  assert.equal(typeof okResult.latencyMs, 'number');

  const missingKey = await translator.testConnection({
    ...DEFAULT_SETTINGS,
    translationProvider: 'openai',
    aiApiKeys: { openai: '' },
  });
  assert.equal(missingKey.ok, false);
  assert.match(missingKey.error, /API key/i);
});
