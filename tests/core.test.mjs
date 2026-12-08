import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveSttModel } from '../src/lib/constants.js';
import {
  cleanTranscript,
  deduplicateOverlap,
  matchTranscriptOverlap,
  normalizeCaseForTranslation,
  SentenceAccumulator,
  splitTextForTts,
} from '../src/lib/text-utils.js';
import {
  computeRms,
  downsampleTo16k,
  normalizeAudioForStt,
  VadChunker,
} from '../src/lib/vad-utils.js';
import {
  LiveTranslator,
  parseGoogleDictResponse,
} from '../src/lib/translator.js';
import { pickBestSystemVoice, TtsPlayer } from '../src/lib/tts-player.js';

test('resolveSttModel uses Moonshine for English and Whisper for other languages', () => {
  assert.equal(resolveSttModel('fast', 'en').id, 'onnx-community/moonshine-tiny-ONNX');
  assert.equal(resolveSttModel('fast', 'en').arch, 'moonshine');
  assert.equal(resolveSttModel('balanced', 'en').id, 'onnx-community/moonshine-base-ONNX');
  assert.equal(resolveSttModel('fast', 'ja').id, 'onnx-community/whisper-tiny');
  assert.equal(resolveSttModel('fast', 'ja').arch, 'whisper');
  assert.equal(resolveSttModel('base', 'en').presetKey, 'balanced');
  assert.equal(resolveSttModel('tiny', 'ko').presetKey, 'fast');
  assert.equal(resolveSttModel('small', 'en').presetKey, 'accurate');
});

test('normalizeCaseForTranslation fixes ASR Title Case while keeping acronyms like NVIDIA and AI', () => {
  const input =
    'Thank you, Senator, NVIDIA Designs Accelerated Computing Platforms, Semiconductors, and AI Infrastructure.';
  const normalized = normalizeCaseForTranslation(input);
  assert.equal(
    normalized,
    'Thank you, senator, NVIDIA designs accelerated computing platforms, semiconductors, and AI infrastructure.'
  );
  // Normal sentence case stays untouched
  const normal = 'Hello Senator, NVIDIA is building great chips in America.';
  assert.equal(normalizeCaseForTranslation(normal), normal);
});

test('cleanTranscript filters Whisper hallucinations and preserves speech', () => {
  assert.equal(cleanTranscript(''), '');
  assert.equal(cleanTranscript('  [Music]  '), '');
  assert.equal(cleanTranscript('(applause)'), '');
  assert.equal(cleanTranscript('the the the the the the the'), '');
  assert.equal(cleanTranscript('Hello [Music] everyone, welcome back!'), 'Hello everyone, welcome back!');
});

test('cleanTranscript preserves short replies and removes standalone sound cues', () => {
  assert.equal(cleanTranscript('Thank you.'), 'Thank you.');
  assert.equal(cleanTranscript('はい。'), 'はい。');
  assert.equal(cleanTranscript('是'), '是');
  assert.equal(cleanTranscript('We are [clears throat] in a race.'), 'We are in a race.');
});

test('deduplicateOverlap removes multi-word and single content-word boundary repeats', () => {
  assert.equal(
    deduplicateOverlap('Today we are going to learn', 'going to learn about machine learning'),
    'about machine learning'
  );
  assert.equal(
    deduplicateOverlap('We build semiconductors', 'semiconductors for data centers'),
    'for data centers'
  );
  assert.equal(
    deduplicateOverlap('Welcome back to the channel', 'Welcome back to the channel'),
    ''
  );
  assert.equal(deduplicateOverlap('This is a pineapple', 'Apple'), 'Apple');
});

test('SentenceAccumulator buffers short incomplete fragments and flushes full sentences', () => {
  const acc = new SentenceAccumulator({ maxBufferedChunks: 2 });
  // Short incomplete clause -> buffered
  assert.equal(acc.push('The reason artificial intelligence is'), '');
  assert.equal(acc.hasPending(), true);
  // Next clause completes the thought -> flushes merged sentence
  assert.equal(
    acc.push('transforming every industry right now.'),
    'The reason artificial intelligence is transforming every industry right now.'
  );
  assert.equal(acc.hasPending(), false);
  // Complete short sentence ending with punctuation -> flushes immediately
  assert.equal(acc.push('Thank you, Senator.'), 'Thank you, Senator.');
});

test('SentenceAccumulator keeps the tail of a chunk until the following clause arrives', () => {
  const acc = new SentenceAccumulator({ language: 'en' });
  assert.equal(
    acc.push('The hearing will come to order. When profit is placed ahead of national security,'),
    'The hearing will come to order.'
  );
  assert.ok(acc.hasPending());
  assert.equal(
    acc.push('it concerns senators on both sides of the aisle.'),
    'When profit is placed ahead of national security, it concerns senators on both sides of the aisle.'
  );
});

test('SentenceAccumulator keeps English titles and initials with their context', () => {
  const acc = new SentenceAccumulator();
  assert.equal(acc.push('The vote is tomorrow. Ask Sen. Scott about the U.S.'), 'The vote is tomorrow.');
  assert.equal(
    acc.push('Department of Commerce rules.'),
    'Ask Sen. Scott about the U.S. Department of Commerce rules.'
  );
});

test('overlap repairs a hard cut inside a phrase while preserving an audible sentence boundary', () => {
  const acc = new SentenceAccumulator();
  const first = 'The hearing is underway. The concern is national.';
  assert.equal(acc.push(first, { holdLastSentence: true }), 'The hearing is underway.');

  const continuation = matchTranscriptOverlap(first, 'National security and trade policy.');
  assert.deepEqual(continuation, { text: 'security and trade policy.', joinsPrevious: true });
  assert.equal(acc.push(continuation.text, continuation), 'The concern is national security and trade policy.');

  const boundary = matchTranscriptOverlap('We should act now.', 'Act now. The vote is tomorrow.');
  assert.deepEqual(boundary, { text: 'The vote is tomorrow.', joinsPrevious: false });
});

test('overlap removes a second copy of a content word at a join', () => {
  assert.deepEqual(
    matchTranscriptOverlap('At a data center project.', 'Project project in Shanghai.'),
    { text: 'in Shanghai.', joinsPrevious: true }
  );
  assert.deepEqual(
    matchTranscriptOverlap('They shut down the project.', 'Project. Project funding was frozen.'),
    { text: 'Project funding was frozen.', joinsPrevious: false }
  );
});

test('splitTextForTts chunks long Vietnamese text within maxLen without breaking words', () => {
  const longText =
    'Xin chào tất cả mọi người đã quay trở lại với kênh của mình hôm nay. ' +
    'Trong video này chúng ta sẽ cùng nhau tìm hiểu cách hoạt động của mô hình nhận diện giọng nói trực tiếp ngay trên trình duyệt mà không cần bất kỳ máy chủ hay khóa API nào cả, hoàn toàn miễn phí và bảo mật.';
  const chunks = splitTextForTts(longText, 120);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 120, `Chunk too long: ${chunk.length}`);
    assert.ok(chunk.length > 0);
  }
  assert.equal(chunks.join(' '), longText);
});

test('splitTextForTts preserves every character of an oversized token', () => {
  const token = 'https://example.test/' + 'âm-thanh-'.repeat(21) + '🙂';
  const chunks = splitTextForTts(token, 41);

  assert.ok(chunks.every((chunk) => chunk.length <= 41));
  assert.equal(chunks.join(''), token);
});

test('downsampleTo16k decimates 48kHz to 16kHz accurately', () => {
  const input = new Float32Array(4800);
  input.fill(0.5);
  const out = downsampleTo16k(input, 48000, 16000);
  assert.equal(out.length, 1600);
  assert.ok(Math.abs(out[0] - 0.5) < 1e-5);
  assert.ok(Math.abs(computeRms(out) - 0.5) < 1e-5);
});

test('normalizeAudioForStt boosts quiet tab audio cleanly without clipping', () => {
  const quiet = new Float32Array(1600).fill(0.005);
  const normalized = normalizeAudioForStt(quiet, 0.11, 18);
  const outRms = computeRms(normalized);
  assert.ok(outRms >= 0.08 && outRms <= 0.12, `Expected ~0.09 RMS, got ${outRms}`);
  assert.ok(normalized[0] < 0.99);
});

test('VadChunker captures quiet YouTube speech (RMS 0.004) and emits normalized chunks quickly', () => {
  const vad = new VadChunker();
  const silence = new Float32Array(800); // 50ms silence
  const quietVoice = new Float32Array(800).fill(0.004); // 50ms quiet YouTube voice

  for (let i = 0; i < 10; i++) {
    assert.equal(vad.push(silence).length, 0);
  }

  // A natural pause after quiet speech emits a normalized chunk.
  const emitted = [];
  for (let i = 0; i < 14; i++) emitted.push(...vad.push(quietVoice));
  for (let i = 0; i < 10; i++) emitted.push(...vad.push(silence));
  assert.equal(emitted.length, 1);
  assert.ok(computeRms(emitted[0]) > 0.05, `Chunk was not AGC boosted: ${computeRms(emitted[0])}`);
});

test('VadChunker cuts at vocal energy dip over background music after softMaxSpeechSec', () => {
  const vad = new VadChunker();
  const loudSpeech = new Float32Array(800).fill(0.05); // 50ms
  const musicDip = new Float32Array(800).fill(0.015); // 50ms dip

  const emitted = [];
  // A brief dip after 2.4s of speech can be used as a cut.
  for (let i = 0; i < 48; i++) emitted.push(...vad.push(loudSpeech));
  assert.equal(emitted.length, 0);

  // 150ms dip -> triggers soft cut!
  for (let i = 0; i < 3; i++) emitted.push(...vad.push(musicDip));
  assert.equal(emitted.length, 1);
});

test('VadChunker distinguishes forced overlap from independent speech and keeps short replies', () => {
  const vad = new VadChunker();
  const voice = new Float32Array(800).fill(0.05);
  const silence = new Float32Array(800);
  const chunks = [];
  const feed = (frame, count) => {
    for (let i = 0; i < count; i++) chunks.push(...vad.pushWithStats(frame).chunks);
  };

  feed(voice, 80);
  feed(voice, 5);
  feed(silence, 10);
  feed(voice, 5);
  feed(silence, 10);

  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks.map(({ overlapsPrevious }) => overlapsPrevious), [false, true, false]);
  assert.deepEqual(chunks.map(({ hasTrailingOverlap }) => hasTrailingOverlap), [true, false, false]);
  assert.ok(chunks.every(({ audio }) => audio instanceof Float32Array));
});

test('parseGoogleDictResponse handles both string-array and nested-array formats', () => {
  assert.equal(parseGoogleDictResponse(['Xin chào thế giới']), 'Xin chào thế giới');
  assert.equal(parseGoogleDictResponse([['Xin chào', 'en'], ['bạn nhé', 'en']]), 'Xin chào bạn nhé');
  assert.equal(parseGoogleDictResponse(null), '');
});

test('LiveTranslator disambiguates figurative disregard without changing literal uses', async () => {
  const inputs = [];
  const translator = new LiveTranslator(async (url) => {
    inputs.push(new URL(url).searchParams.get('q'));
    return { ok: true, json: async () => ['Bản dịch'] };
  });

  await translator.translate("And let America's security be damned.", 'en', 'vi');
  await translator.translate('They chased profits and let the consequences be damned.', 'en', 'vi');
  await translator.translate('The preacher said: let the sinner be damned.', 'en', 'vi');
  await translator.translate('Let the consequences be damned.', 'en', 'en');

  assert.deepEqual(inputs, [
    "Regardless of America's security.",
    'They chased profits regardless of the consequences.',
    'The preacher said: let the sinner be damned.',
  ]);
});

test('LiveTranslator prioritizes Google Translate and falls back cleanly on failure', async () => {
  let calls = 0;
  const mockFetch = async (url) => {
    calls++;
    if (url.includes('clients5.google.com')) {
      return { ok: false, status: 429 };
    }
    if (url.includes('mymemory.translated.net')) {
      return {
        ok: true,
        json: async () => ({
          responseStatus: 200,
          responseData: { translatedText: 'Xin chào từ MyMemory' },
        }),
      };
    }
    throw new Error('Unexpected URL');
  };

  const translator = new LiveTranslator(mockFetch);
  const res = await translator.translate('Hello from test', 'en', 'vi');
  assert.equal(calls, 2);
  assert.equal(res.translated, 'Xin chào từ MyMemory');
  assert.equal(res.engine, 'MyMemory Free');
});

test('pickBestSystemVoice prefers Linh for both SpeechSynthesis and chrome.tts voices', () => {
  const webVoices = [
    { name: 'Samantha', lang: 'en-US' },
    { name: 'Vietnamese Generic', lang: 'vi-VN' },
    { name: 'Linh', lang: 'vi-VN' },
  ];
  assert.equal(pickBestSystemVoice(webVoices, 'vi')?.name, 'Linh');

  const chromeTtsVoices = [
    { voiceName: 'Alex', lang: 'en-US' },
    { voiceName: 'Linh', lang: 'vi-VN' },
  ];
  assert.equal(pickBestSystemVoice(chromeTtsVoices, 'vi')?.voiceName, 'Linh');
});

test('TtsPlayer keeps translations in order when the voice falls behind', async (t) => {
  const spoken = [];
  let finishFirst;
  const first = new Promise((resolve) => { finishFirst = resolve; });
  const phrases = Array.from({ length: 10 }, (_, i) => `Bản dịch ${i + 1}.`);
  const player = new TtsPlayer({
    provider: 'system',
    speakSystemExternal: async (text) => {
      spoken.push(text);
      if (text === phrases[0]) await first;
      return true;
    },
  });
  t.after(() => player.stop());

  for (const phrase of phrases) player.enqueue(phrase);
  finishFirst();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(spoken, phrases);
});

test('TtsPlayer skips overdue queued phrases when recent speech is ready', async (t) => {
  const spoken = [];
  let now = 10_000;
  let finishPlaying;
  const playing = new Promise((resolve) => { finishPlaying = resolve; });
  const player = new TtsPlayer({
    provider: 'system',
    now: () => now,
    speakSystemExternal: async (text) => {
      spoken.push(text);
      if (text === 'Đang đọc.') await playing;
      return true;
    },
  });
  t.after(() => player.stop());

  player.enqueue('Đang đọc.', 8000);
  player.enqueue('Đã quá cũ.', 9000);
  now = 16_500;
  player.enqueue('Vẫn còn kịp.', 12_000);
  player.enqueue('Câu mới nhất.', 16_000);
  finishPlaying();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(spoken, ['Đang đọc.', 'Vẫn còn kịp.', 'Câu mới nhất.']);
});

test('TtsPlayer ignores audio still loading from before stop', async (t) => {
  let finishFetch;
  const synth = new Promise((resolve) => { finishFetch = resolve; });
  const spoken = [];
  const player = new TtsPlayer({ speakSystemExternal: (text) => { spoken.push(text); return true; } });
  t.after(() => player.stop());
  t.mock.method(player, '_fetchGoogleTtsBlob', () => synth);

  player.enqueue('Câu từ phiên cũ.');
  player.stop();
  player.updateOptions({ provider: 'system' });
  player.enqueue('Câu từ phiên mới.');
  finishFetch(null);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(spoken, ['Câu từ phiên mới.']);
});

test('TtsPlayer uses browser speech when Google and the Chrome voice fail', async (t) => {
  const played = [];
  const player = new TtsPlayer({
    speakSystemExternal: async () => false,
    onPlaybackResult: (backend) => played.push(backend),
  });
  t.after(() => player.stop());
  t.mock.method(player, '_fetchGoogleTtsBlob', async () => null);
  const fallback = t.mock.method(player, '_speakWithWebSpeech', async () => true);

  player.enqueue('Một câu tiếng Việt.');
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(fallback.mock.callCount(), 1);
  assert.equal(fallback.mock.calls[0].arguments[1], 'vi');
  assert.deepEqual(played, ['Giọng trình duyệt']);
});

test('TtsPlayer times out a stalled Google clip and reads the next phrase', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const played = [];
  const clip = { play: async () => {}, pause() {}, src: '' };
  Object.defineProperty(globalThis, 'Audio', {
    configurable: true,
    value: class { constructor() { return clip; } },
  });
  t.after(() => { delete globalThis.Audio; });
  const player = new TtsPlayer({
    speakSystemExternal: async (text) => { played.push(text); return true; },
  });
  t.after(() => player.stop());
  t.mock.method(player, '_fetchGoogleTtsBlob', async (text) =>
    text === 'Câu thứ nhất.' ? new Blob([new Uint8Array(200)]) : null);

  player.enqueue('Câu thứ nhất.');
  player.enqueue('Câu thứ hai.');
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(3000);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(played, ['Câu thứ nhất.', 'Câu thứ hai.']);
});

test('TtsPlayer prefetches upcoming audio and lowers original audio only when playback starts', async (t) => {
  const fetches = [];
  const clips = [];
  const notifications = [];
  const originalAudio = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
  Object.defineProperty(globalThis, 'Audio', {
    configurable: true,
    value: class {
      constructor() { clips.push(this); }
      async play() {}
      pause() {}
    },
  });
  t.after(() => {
    if (originalAudio) Object.defineProperty(globalThis, 'Audio', originalAudio);
    else delete globalThis.Audio;
  });
  t.mock.method(globalThis, 'fetch', (url) => new Promise((resolve) => {
    const text = new URL(url).searchParams.get('q');
    const blob = new Blob([new Uint8Array(200)], { type: 'audio/mpeg' });
    const ready = () => resolve({
      ok: true,
      headers: new Headers({ 'content-type': 'audio/mpeg' }),
      blob: async () => blob,
    });
    fetches.push({ text, ready });
  }));
  const player = new TtsPlayer({
    onSpeakStart: () => notifications.push('start'),
    onSpeakEnd: () => notifications.push('end'),
  });
  t.after(() => player.stop());

  for (const text of ['Một.', 'Hai.', 'Ba.', 'Bốn.']) player.enqueue(text);
  assert.deepEqual(fetches.map(({ text }) => text), ['Một.', 'Hai.', 'Ba.']);
  assert.deepEqual(notifications, []);
  fetches[0].ready();
  fetches[1].ready();
  await new Promise((resolve) => setImmediate(resolve));

  clips[0].onplaying();
  clips[0].onended();
  await new Promise((resolve) => setImmediate(resolve));
  clips[1].onplaying();
  assert.deepEqual(fetches.map(({ text }) => text), ['Một.', 'Hai.', 'Ba.', 'Bốn.']);
  assert.deepEqual(notifications, ['start']);

  player.stop();
  fetches[2].ready();
  fetches[3].ready();
  assert.deepEqual(notifications, ['start', 'end']);
});

test('overlapping Chinese, Japanese and long English transcripts retain only the new speech', () => {
  assert.equal(deduplicateOverlap('我们讨论这个问题。', '这个问题，明天再说。'), '明天再说。');
  assert.equal(deduplicateOverlap('今日は晴れです。', '晴れです。でも寒い。'), 'でも寒い。');
  assert.equal(deduplicateOverlap('答案是不', '不要这样。'), '不要这样。');
  const clause = 'we still have to go back to the old house';
  assert.equal(deduplicateOverlap('I think ' + clause, clause + ' tomorrow.'), 'tomorrow.');
});
