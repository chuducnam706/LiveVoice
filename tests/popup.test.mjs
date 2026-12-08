import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSettings } from '../src/lib/constants.js';

test('popup switches capture to the visible tab and can stop capture on that tab', async (t) => {
  const elements = new Map();
  const responses = [];
  const captureRequests = [];
  const activeTab = { id: 12, url: 'https://www.youtube.com/watch?v=new', title: 'New video' };
  let onMessage;
  let savedSettings = mergeSettings();
  let beforeSave;
  const globals = {
    document: {
      getElementById(id) {
        const handlers = {};
        const classList = { toggle() {}, add() {}, remove() {} };
        const element = { handlers, classList, style: {}, addEventListener(type, handler) { handlers[type] = handler; } };
        elements.set(id, element);
        return element;
      },
    },
    chrome: {
      tabs: { query: async () => [activeTab] },
      tabCapture: {
        async getMediaStreamId(options) {
          captureRequests.push(options);
          return 'stream-12';
        },
      },
      runtime: {
        onMessage: { addListener: (listener) => { onMessage = listener; } },
        async sendMessage(message) {
          responses.push(message);
          if (message.type === 'GET_STATE') return { state: { running: true, phase: 'listening', tabId: 11 } };
          if (message.type === 'SAVE_SETTINGS') {
            const result = await beforeSave?.(message.settings);
            if (result) return result;
            savedSettings = mergeSettings(savedSettings, message.settings);
            return { ok: true, settings: savedSettings };
          }
          return { ok: true };
        },
      },
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }

  await import('../src/popup.js');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(elements.get('toggleLabel').textContent, 'Chuyển dịch sang tab này');
  await elements.get('toggleBtn').handlers.click();
  assert.deepEqual(captureRequests, [{ targetTabId: 12 }]);
  assert.deepEqual(responses.at(-1), {
    type: 'START_SESSION', streamId: 'stream-12', tabId: 12, tabTitle: 'New video', tabUrl: activeTab.url,
  });

  onMessage({ type: 'STATE_CHANGED', state: { running: true, phase: 'listening', tabId: 12 } });
  assert.equal(elements.get('toggleLabel').textContent, 'Dừng dịch');
  await elements.get('toggleBtn').handlers.click();
  assert.deepEqual(responses.at(-1), { type: 'STOP_SESSION' });

  // Configure Gemini AI key and verify Save + Test Connection in popup
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.ok(url.includes('generativelanguage.googleapis.com'));
    assert.equal(init.headers['x-goog-api-key'], 'AIza-popup-test-key');
    return {
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: 'Xin chào, rất vui được gặp bạn.' }] } }],
      }),
    };
  });

  elements.get('translationProvider').value = 'gemini';
  await elements.get('translationProvider').handlers.change();
  elements.get('aiApiKey').value = 'AIza-popup-test-key';
  elements.get('aiModel').value = 'gemini-3.5-flash-lite';
  elements.get('aiTone').value = 'natural';

  elements.get('toggleKeyVisibility').handlers.click();
  assert.equal(elements.get('aiApiKey').type, 'text');
  elements.get('toggleKeyVisibility').handlers.click();
  assert.equal(elements.get('aiApiKey').type, 'password');

  await elements.get('saveAiBtn').handlers.click();
  assert.deepEqual(responses.at(-1), {
    type: 'SAVE_SETTINGS',
    tabId: 12,
    settings: {
      translationProvider: 'gemini',
      aiApiKeys: { gemini: 'AIza-popup-test-key' },
      aiModels: { gemini: 'gemini-3.5-flash-lite' },
      aiTone: 'natural',
    },
  });

  await elements.get('testAiBtn').handlers.click();
  assert.match(elements.get('aiTestStatus').textContent, /Kết nối thành công/);
  assert.match(elements.get('aiTestStatus').textContent, /Xin chào, rất vui được gặp bạn\./);

  assert.match(elements.get('translationProvider').innerHTML, /value="claude"/);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(init.headers['x-api-key'], 'fake-popup-claude-key');
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Xin chào từ Claude.' }] }) };
  });
  elements.get('translationProvider').value = 'claude';
  let finishProviderSave;
  const providerResponse = new Promise((resolve) => { finishProviderSave = resolve; });
  beforeSave = () => providerResponse;
  const selectingClaude = elements.get('translationProvider').handlers.change();
  assert.equal(elements.get('aiApiKey').value, '');
  assert.equal(elements.get('aiModel').value, 'claude-haiku-5-5');
  elements.get('aiApiKey').value = 'fake-popup-claude-key';
  finishProviderSave();
  await selectingClaude;
  assert.equal(elements.get('aiApiKey').value, 'fake-popup-claude-key');

  beforeSave = () => ({ ok: false, error: 'Không thể lưu cài đặt' });
  await elements.get('testAiBtn').handlers.click();
  assert.match(elements.get('aiTestStatus').textContent, /Không thể lưu cài đặt/);
  beforeSave = undefined;
  await elements.get('testAiBtn').handlers.click();
  assert.match(elements.get('aiTestStatus').textContent, /Kết nối thành công/);
  assert.deepEqual(responses.at(-1).settings.aiApiKeys, { claude: 'fake-popup-claude-key' });
  elements.get('translationProvider').value = 'gemini';
  await elements.get('translationProvider').handlers.change();
  assert.equal(elements.get('aiApiKey').value, 'AIza-popup-test-key');
});
