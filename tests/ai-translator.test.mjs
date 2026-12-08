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

test('slow AI requests are limited and timeout triggers a temporary fallback', async () => {
  let now = 1000;
  let aiCalls = 0;
  const pending = [];
  const translator = new LiveTranslator(async (url) => {
    if (url.includes('clients5.google.com')) return { ok: true, json: async () => ['Dịch dự phòng'] };
    aiCalls++;
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  }, { now: () => now });
  translator.configure({ translationProvider: 'custom', aiBaseUrl: 'https://example.com/v1', aiApiKeys: { custom: 'test-key' }, aiModels: { custom: 'test-model' } });

  const first = translator.translate('First', 'en', 'vi');
  const second = translator.translate('Second', 'en', 'vi');
  const busy = await translator.translate('Third', 'en', 'vi');
  assert.equal(aiCalls, 2);
  assert.equal(busy.engine, 'Google Translate');
  pending[0].reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
  assert.equal((await first).engine, 'Google Translate');
  await translator.translate('Fourth', 'en', 'vi');
  assert.equal(aiCalls, 2, 'timeout should temporarily stop new paid AI calls');
  pending[1].resolve({ ok: true, json: async () => ({ choices: [{ message: { content: 'Hai' } }] }) });
  await second;
  now += 30_001;
  const retry = translator.translate('Fifth', 'en', 'vi');
  assert.equal(aiCalls, 3);
  pending[2].resolve({ ok: true, json: async () => ({ choices: [{ message: { content: 'Năm' } }] }) });
  assert.equal((await retry).engine, 'Custom AI');
});

test('Groq migrates retired Llama models and sends supported GPT-OSS parameters', async () => {
  for (const [oldModel, newModel] of [
    ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'],
    ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'],
  ]) {
    const original = { translationProvider: 'groq', aiApiKeys: { groq: 'fake-groq-key' }, aiModels: { groq: oldModel } };
    const config = resolveTranslationConfig(original);
    assert.equal(config.model, newModel);
    assert.equal(original.aiModels.groq, oldModel);
    let request;
    const translator = new LiveTranslator(async (url, init) => {
      request = { url, body: JSON.parse(init.body), headers: init.headers };
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Xin chào.' } }] }) };
    });
    const result = await translator.testConnection(original);
    assert.equal(result.ok, true);
    assert.equal(request.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(request.body.model, newModel);
    assert.equal(request.body.reasoning_effort, 'low');
    assert.equal(request.body.include_reasoning, false);
    assert.equal(request.body.max_completion_tokens, 1024);
    assert.equal(request.body.max_tokens, undefined);
    assert.equal(request.body.reasoning_format, undefined);
    assert.equal(request.headers.Authorization, 'Bearer fake-groq-key');
  }
  const custom = resolveTranslationConfig({ translationProvider: 'custom', aiModels: { custom: 'llama-3.3-70b-versatile' } });
  assert.equal(custom.model, 'llama-3.3-70b-versatile');
});

test('Claude saves isolated settings and connection check uses the Messages API', async () => {
  let captured;
  const translator = new LiveTranslator(async (url, init) => {
    captured = { url, init, body: JSON.parse(init.body) };
    return {
      ok: true,
      json: async () => ({
        content: [
          { type: 'thinking', thinking: 'Internal text to exclude' },
          { type: 'text', text: 'Xin chào,' },
          { type: 'text', text: 'rất vui được gặp bạn.' },
        ],
        stop_reason: 'end_turn',
      }),
    };
  });
  const oldSettings = { aiApiKeys: { openai: 'old-openai-key' }, aiModels: { openai: 'gpt-6-luna' } };
  const settings = mergeSettings(oldSettings, {
    translationProvider: 'claude',
    aiApiKeys: { claude: 'fake-claude-key' },
  });
  const result = await translator.testConnection(settings);
  assert.equal(result.engine, 'Claude');
  assert.equal(result.translated, 'Xin chào, rất vui được gặp bạn.');
  assert.equal(captured.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(captured.init.headers['x-api-key'], 'fake-claude-key');
  assert.equal(captured.init.headers['anthropic-version'], '2026-10-21');
  assert.equal(captured.init.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(captured.body.model, 'claude-haiku-5-5');
  assert.ok(captured.body.system.includes('Tiếng Việt'));
  assert.equal(captured.body.messages[0].role, 'user');
  assert.equal(captured.body.output_config.effort, 'low');
  assert.deepEqual(captured.body.thinking, { type: 'disabled' });
  assert.equal(captured.body.temperature, undefined);
  assert.equal(captured.init.signal.aborted, false);
  assert.equal(settings.aiApiKeys.openai, 'old-openai-key');
  assert.equal(oldSettings.aiApiKeys.claude, undefined);
  const missingKey = await translator.testConnection({ translationProvider: 'claude' });
  assert.equal(missingKey.ok, false);
  assert.match(missingKey.error, /API key/);
});

test('Claude connection check sends a compatible request for Haiku 4.5', async () => {
  const translator = new LiveTranslator(async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'claude-haiku-4-5');
    if ('output_config' in body) {
      return { ok: false, status: 400, json: async () => ({ error: { message: 'Model does not support effort' } }) };
    }
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Xin chào.' }] }) };
  });
  const result = await translator.testConnection({
    translationProvider: 'claude',
    aiApiKeys: { claude: 'fake-claude-key' },
    aiModels: { claude: 'claude-haiku-4-5' },
  });
  assert.equal(result.ok, true, result.error);
});

test('Claude connection check distinguishes billing and browser restrictions', async () => {
  for (const [status, error, expected] of [
    [402, { type: 'billing_error' }, /kiểm tra credit/i],
    [400, { message: 'Your credit balance is too low to access the Anthropic API' }, /kiểm tra credit/i],
    [401, { message: 'CORS requests are not allowed for this Organization' }, /chặn yêu cầu API từ trình duyệt/i],
    [401, { message: 'Invalid API key' }, /API key không hợp lệ/i],
  ]) {
    const translator = new LiveTranslator(async () => ({ ok: false, status, json: async () => ({ error }) }));
    const result = await translator.testConnection({ translationProvider: 'claude', aiApiKeys: { claude: 'fake-claude-key' } });
    assert.equal(result.ok, false);
    assert.match(result.error, expected);
  }
});

test('Claude failures use Google fallback and never expose credentials', async () => {
  const settings = { translationProvider: 'claude', aiApiKeys: { claude: 'fake-claude-key' } };
  let claudeCalls = 0;
  const translator = new LiveTranslator(async (url) => {
    if (url.includes('api.anthropic.com')) {
      claudeCalls++;
      return { ok: false, status: 401, json: async () => ({ error: { message: 'bad fake-claude-key' } }) };
    }
    return { ok: true, json: async () => ['Xin chào.'] };
  });
  translator.configure(settings);
  const result = await translator.translate('Hello.', 'en', 'vi');
  assert.equal(result.engine, 'Google Translate');
  assert.equal(result.translated, 'Xin chào.');
  assert.match(result.fallbackReason, /401/);
  assert.ok(!result.fallbackReason.includes('fake-claude-key'));
  await translator.translate('Hello again.', 'en', 'vi');
  assert.equal(claudeCalls, 1);
});

test('Claude passes video context, rejects incomplete output and sanitizes provider errors', async () => {
  const config = resolveTranslationConfig({
    translationProvider: 'claude',
    aiApiKeys: { claude: 'fake-claude-key' },
    aiModels: { claude: 'claude-sonnet-5-5' },
  });
  let request;
  const translated = await translateWithAi({
    text: 'That sounds good.',
    config,
    context: { title: 'A cooking video', history: [{ original: 'Add salt.', translated: 'Thêm muối.' }] },
    fetchImpl: async (_url, init) => {
      request = JSON.parse(init.body);
      return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Nghe ổn đấy.' }] }) };
    },
  });
  assert.equal(translated, 'Nghe ổn đấy.');
  assert.equal(request.model, 'claude-sonnet-5-5');
  assert.match(request.messages[0].content, /A cooking video/);
  assert.match(request.messages[0].content, /Thêm muối/);

  for (const response of [
    { content: [], stop_reason: 'end_turn' },
    { content: [{ type: 'text', text: 'An incomplete translation' }], stop_reason: 'max_tokens' },
    { content: [{ type: 'text', text: 'Refusal text' }], stop_reason: 'refusal' },
  ]) {
    await assert.rejects(() => translateWithAi({
      text: 'Hello.', config,
      fetchImpl: async () => ({ ok: true, json: async () => response }),
    }), /Claude/);
  }
  for (const status of [400, 401, 404, 429, 529]) {
    await assert.rejects(() => translateWithAi({
      text: 'Hello.', config,
      fetchImpl: async () => ({ ok: false, status, json: async () => ({ error: { message: 'Error fake-claude-key' } }) }),
    }), (error) => error.status === status && !error.message.includes('fake-claude-key'));
  }
});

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
  let request;
  const mockFetch = async (url, init) => {
    request = { url, body: JSON.parse(init.body) };
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'Xin chào, rất vui được gặp bạn.' } }],
      }),
    };
  };

  const translator = new LiveTranslator(mockFetch);
  const okResult = await translator.testConnection({
    ...DEFAULT_SETTINGS,
    translationProvider: 'openai',
    aiApiKeys: { openai: 'sk-test-123' },
    aiModels: { openai: 'gpt-4.1-nano' },
  });
  assert.equal(okResult.ok, true);
  assert.equal(okResult.translated, 'Xin chào, rất vui được gặp bạn.');
  assert.equal(okResult.engine, 'OpenAI');
  assert.equal(typeof okResult.latencyMs, 'number');
  assert.equal(request.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(request.body.model, 'gpt-6-luna');
  assert.equal(request.body.reasoning_effort, 'none');
  assert.equal(request.body.max_completion_tokens, 256);
  assert.equal('max_tokens' in request.body, false);

  const missingKey = await translator.testConnection({
    ...DEFAULT_SETTINGS,
    translationProvider: 'openai',
    aiApiKeys: { openai: '' },
  });
  assert.equal(missingKey.ok, false);
  assert.match(missingKey.error, /API key/i);
});

test('connection check distinguishes OpenAI credits and spending limits from request limits', async () => {
  const settings = {
    translationProvider: 'openai',
    aiApiKeys: { openai: 'fake-test-key' },
  };
  const cases = [
    [{ code: 'credit_balance_exhausted', type: 'insufficient_quota' }, /hết credit/i],
    [{ code: 'project_spend_limit_exceeded', type: 'insufficient_quota' }, /chi tiêu của dự án/i],
    [{ code: 'api_key_spend_limit_exceeded', type: 'insufficient_quota' }, /chi tiêu của API key/i],
    [{ type: 'insufficient_quota' }, /Billing.*Limits/],
    [{ code: 'rate_limit_exceeded' }, /tốc độ gọi/i],
    [{}, /chưa rõ loại giới hạn/i],
  ];

  for (const [error, expectedMessage] of cases) {
    const translator = new LiveTranslator(async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: { ...error, message: 'Provider detail with fake-test-key' } }),
    }));
    const result = await translator.testConnection(settings);
    assert.equal(result.ok, false);
    assert.match(result.error, expectedMessage);
    assert.ok(!result.error.includes('fake-test-key'));
  }
});
