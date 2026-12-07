import test from 'node:test';
import assert from 'node:assert/strict';

test('live capture publishes translations in spoken order and discards results after stop', async (t) => {
  const events = [];
  const chunks = [];
  const requests = new Map();
  let onMessage;
  let worker;
  let worklet;
  let captureTrack;
  let holdNextAudioClose = false;
  let finishOldAudioClose;
  let terminatedWorkers = 0;

  const connection = { connect() {}, disconnect() {} };
  const globals = {
    chrome: {
      runtime: {
        onMessage: { addListener: (listener) => { onMessage = listener; } },
        sendMessage: async (message) => { events.push(message); return { ok: true }; },
        getURL: (path) => path,
      },
    },
    navigator: {
      mediaDevices: {
        async getUserMedia() {
          const track = { stop() {} };
          captureTrack = track;
          return { getAudioTracks: () => [track], getTracks: () => [track] };
        },
      },
    },
    AudioContext: class {
      audioWorklet = { addModule: async () => {} };
      createMediaStreamSource() { return connection; }
      createGain() {
        return { ...connection, gain: { value: 1 } };
      }
      async close() {
        if (holdNextAudioClose) {
          holdNextAudioClose = false;
          await new Promise((resolve) => { finishOldAudioClose = resolve; });
        }
      }
    },
    AudioWorkletNode: class {
      port = {};
      connect() {}
      disconnect() {}
      constructor() { worklet = this; }
    },
    Worker: class {
      constructor() { worker = this; }
      terminate() { terminatedWorkers++; }
      postMessage(message) {
        if (message.type === 'transcribe') chunks.push(message);
      }
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  t.mock.method(globalThis, 'fetch', (url) => new Promise((resolve) => {
    const original = new URL(url).searchParams.get('q');
    requests.set(original, (translated) => resolve({ ok: true, json: async () => [translated] }));
  }));
  await import('../src/offscreen.js');

  const send = (type, fields = {}) => new Promise((resolve) => {
    onMessage({ target: 'offscreen', type, ...fields }, {}, resolve);
  });
  const start = async (tabId = 42, captureId = 'capture-42') => {
    assert.equal((await send('START_CAPTURE', { tabId, captureId, userSettings: { ttsProvider: 'system' } })).ok, true);
    worker.onmessage({ data: { type: 'model-ready', modelId: 'onnx-community/moonshine-base-ONNX' } });
  };
  const recognize = (text, metadata = {}) => {
    for (let i = 0; i < 16; i++) {
      const samples = new Float32Array(800).fill(i < 6 ? 0.05 : 0);
      worklet.port.onmessage({ data: { type: 'pcm', sampleRate: 16000, samples } });
    }
    const { sequence, session, captureEnd } = chunks.at(-1);
    worker.onmessage({ data: { type: 'transcript', sequence, session, captureEnd, text, ...metadata } });
  };
  const spoken = () => events.filter(({ type }) => type === 'SPEAK_SYSTEM_TTS').map(({ text }) => text);
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  await start();
  recognize('First complete sentence.');
  recognize('Second complete sentence.');
  requests.get('Second complete sentence.')('Câu thứ hai.');
  await tick();
  assert.deepEqual(spoken(), []);

  requests.get('First complete sentence.')('Câu thứ nhất.');
  await tick();
  assert.deepEqual(spoken(), ['Câu thứ nhất.', 'Câu thứ hai.']);

  recognize('He said we need not worry about the military.', { hasTrailingOverlap: true });
  assert.ok(!requests.has('He said we need not worry about the military.'));
  recognize('getting our chips.', { joinsPrevious: true });
  assert.ok(!requests.has('getting our chips.'));
  const translated = 'Ông nói chúng ta không cần lo quân đội đó nhận được chip của mình.';
  requests.get('He said we need not worry about the military getting our chips.')(translated);
  await tick();
  assert.deepEqual(spoken().slice(-1), [translated]);
  assert.ok(events.filter(({ event }) => event === 'translation').at(-1).captionDelayMs >= 0);

  const spokenBeforeRestart = spoken();
  recognize('Sentence from the previous session.');
  await send('STOP_CAPTURE');
  await start();
  recognize('Sentence from the new session.');
  requests.get('Sentence from the new session.')('Câu từ phiên mới.');
  requests.get('Sentence from the previous session.')('Câu từ phiên cũ.');
  await tick();
  assert.deepEqual(spoken(), [...spokenBeforeRestart, 'Câu từ phiên mới.']);

  recognize('Before changing the video.');
  await send('RESET_CAPTURE_CONTEXT', { captureId: 'capture-42', videoRevision: 1 });
  recognize('After changing the video.');
  requests.get('Before changing the video.')('Video cũ.');
  requests.get('After changing the video.')('Video mới.');
  await tick();
  assert.deepEqual(spoken().slice(-2), ['Câu từ phiên mới.', 'Video mới.']);
  assert.equal(events.filter(({ event }) => event === 'voice-playback').at(-1).videoRevision, 1);

  recognize('Before changing tabs.');
  await start(43, 'capture-43');
  recognize('After changing tabs.');
  requests.get('Before changing tabs.')('Tab cũ.');
  requests.get('After changing tabs.')('Tab mới.');
  await tick();
  assert.deepEqual(spoken().slice(-2), ['Video mới.', 'Tab mới.']);
  assert.equal(events.filter(({ event }) => event === 'voice-playback').at(-1).captureId, 'capture-43');

  recognize('Sentence awaiting translation before language change.');
  const update = await send('UPDATE_SETTINGS', {
    captureId: 'capture-43', videoRevision: 1, settings: { sourceLang: 'zh' },
  });
  assert.deepEqual(update, { ok: true, transcriptReset: true });
  worker.onmessage({ data: {
    type: 'error', modelId: 'onnx-community/moonshine-base-ONNX', error: 'Stale English model error',
  } });
  assert.ok(!events.some(({ error }) => error === 'Stale English model error'));

  worker.onmessage({ data: { type: 'model-ready', modelId: 'onnx-community/whisper-base' } });
  recognize('这是新视频。');
  requests.get('Sentence awaiting translation before language change.')('Câu tiếng Anh cũ.');
  requests.get('这是新视频。')('Đây là video mới.');
  await tick();
  assert.deepEqual(spoken().slice(-2), ['Tab mới.', 'Đây là video mới.']);
  assert.equal(events.filter(({ event }) => event === 'voice-playback').at(-1).videoRevision, 1);

  const failed = worker;
  failed.onerror({ message: 'Worker stopped unexpectedly' });
  assert.equal(terminatedWorkers, 1);
  assert.equal(events.at(-1).event, 'error');
  await start(43, 'capture-after-error');
  assert.notEqual(worker, failed);

  holdNextAudioClose = true;
  captureTrack.onended();
  await start(44, 'capture-during-cleanup');
  finishOldAudioClose();
  await tick();
  recognize('A new capture can outlive old cleanup.');
  requests.get('A new capture can outlive old cleanup.')('Phiên thu mới vẫn hoạt động.');
  await tick();
  const latest = events.filter(({ event }) => event === 'translation').at(-1);
  assert.equal(latest.tabId, 44);
  assert.equal(latest.captureId, 'capture-during-cleanup');
  await send('STOP_CAPTURE');
});
