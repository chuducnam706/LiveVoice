import test from 'node:test';
import assert from 'node:assert/strict';

test('background keeps capture, video changes and settings in sync', async (t) => {
  let listener;
  let onTabUpdated;
  let savedSettings;
  let runtimeState;
  let liveSettings;
  const offscreenMessages = [];

  const mockChrome = {
    tabs: {
      onRemoved: { addListener() {} },
      onUpdated: { addListener(callback) { onTabUpdated = callback; } },
      async sendMessage() {},
    },
    action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
    offscreen: { async closeDocument() {} },
    tts: { stop() {} },
    storage: {
      local: {
        async get() { return { settings: savedSettings }; },
        async set({ settings }) { savedSettings = settings; },
      },
      session: {
        async get() { return { runtimeState }; },
        async set(next) { runtimeState = next.runtimeState; },
      },
    },
    runtime: {
      onMessage: { addListener(callback) { listener = callback; } },
      getURL: (path) => path,
      getContexts: async () => [{}],
      async sendMessage(message) {
        if (message.target !== 'offscreen') return;
        offscreenMessages.push(message);
        if (message.type === 'START_CAPTURE') liveSettings = message.userSettings;
        if (message.type === 'UPDATE_SETTINGS') {
          const transcriptReset = liveSettings.sourceLang !== message.settings.sourceLang;
          liveSettings = message.settings;
          return { ok: true, transcriptReset };
        }
        return { ok: true };
      },
    },
  };
  const previousChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  Object.defineProperty(globalThis, 'chrome', { value: mockChrome, configurable: true });
  t.after(() => {
    if (previousChrome) Object.defineProperty(globalThis, 'chrome', previousChrome);
    else delete globalThis.chrome;
  });
  await import('../src/background.js');

  const send = (message) => new Promise((resolve) => listener(message, {}, resolve));
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const start = () => send({
    type: 'START_SESSION', streamId: 'test-stream', tabId: 42, tabUrl: 'https://www.youtube.com/watch?v=first',
  });
  const publish = (event, data = {}) => listener({
    type: 'OFFSCREEN_EVENT', captureId: runtimeState.captureId, videoRevision: runtimeState.videoRevision,
    tabId: 42, event, ...data,
  }, {}, () => {});

  await t.test('an AI failure releases the tab before permitting restart', async () => {
    assert.equal((await start()).ok, true);
    publish('error', { error: 'Lỗi tải mô hình.' });
    await flush();

    assert.equal(offscreenMessages.at(-1).type, 'STOP_CAPTURE');
    assert.equal(runtimeState.running, false);
    assert.equal(runtimeState.lastError, 'Lỗi tải mô hình.');
    assert.equal((await start()).ok, true);
  });

  await t.test('opening YouTube home clears output from the previous video', async () => {
    assert.equal((await start()).ok, true);
    publish('translation', { original: 'From the first video.', translated: 'Video cũ.' });
    await flush();
    assert.equal(runtimeState.lastTranslated, 'Video cũ.');

    onTabUpdated(42, { url: 'https://www.youtube.com/' });
    await flush();
    assert.equal(offscreenMessages.at(-1).type, 'RESET_CAPTURE_CONTEXT');
    assert.equal(runtimeState.lastTranslated, '');
  });

  await t.test('simultaneous settings changes are saved and old captions are rejected after a language change', async () => {
    assert.equal((await start()).ok, true);
    publish('translation', { translated: 'Câu tiếng Anh cũ.' });
    publish('voice-playback', { backend: 'Google TTS' });
    await flush();
    const previousRevision = runtimeState.videoRevision;

    const save = (settings, tabId = 42) => send({ type: 'SAVE_SETTINGS', tabId, settings });
    await Promise.all([save({ sourceLang: 'zh' }), save({ ttsRate: 1.5 })]);
    assert.equal(savedSettings.sourceLang, 'zh');
    assert.equal(savedSettings.ttsRate, 1.5);
    assert.equal(liveSettings.sourceLang, 'zh');
    assert.equal(runtimeState.lastTranslated, '');
    assert.equal(runtimeState.ttsBackend, '');

    publish('translation', { translated: 'Câu bị trễ.', videoRevision: previousRevision });
    await flush();
    assert.equal(runtimeState.lastTranslated, '');
    publish('translation', { translated: 'Câu tiếng Trung mới.' });
    await flush();
    assert.equal(runtimeState.lastTranslated, 'Câu tiếng Trung mới.');

    await save({ sourceLang: 'ja' }, 43);
    const overview = await send({ type: 'GET_STATE' });
    assert.equal(overview.settings.sourceLang, 'ja');
    assert.equal(overview.state.captureSettings.sourceLang, 'zh');
  });

  await t.test('AI keys are preserved per provider and tab title updates are forwarded to offscreen', async () => {
    assert.equal((await start()).ok, true);
    await send({
      type: 'SAVE_SETTINGS',
      tabId: 42,
      settings: { translationProvider: 'gemini', aiApiKeys: { gemini: 'AIza-key-1' } },
    });
    await send({
      type: 'SAVE_SETTINGS',
      tabId: 42,
      settings: { translationProvider: 'groq', aiApiKeys: { groq: 'gsk-key-2' } },
    });
    assert.equal(savedSettings.aiApiKeys.gemini, 'AIza-key-1');
    assert.equal(savedSettings.aiApiKeys.groq, 'gsk-key-2');

    onTabUpdated(42, { title: 'Deep Dive into WebGPU' });
    await flush();
    assert.equal(offscreenMessages.at(-1).type, 'UPDATE_TAB_CONTEXT');
    assert.equal(offscreenMessages.at(-1).tabTitle, 'Deep Dive into WebGPU');
  });
});
