import { DEFAULT_SETTINGS, mergeSettings, resolveSttModel } from './lib/constants.js';
import { downsampleTo16k, VadChunker } from './lib/vad-utils.js';
import { SentenceAccumulator } from './lib/text-utils.js';
import { LiveTranslator } from './lib/translator.js';
import { TtsPlayer } from './lib/tts-player.js';

const SENTENCE_PAUSE_MS = 1100;
const SENTENCE_MAX_WAIT_MS = 4000;
const SENTENCE_RECHECK_MS = 250;

let settings = { ...DEFAULT_SETTINGS };
let isRunning = false;
let activeTabId = null;
let activeCaptureId = null;
let activeVideoRevision = 0;

let mediaStream = null;
let audioContext = null;
let sourceNode = null;
let playbackGainNode = null;
let workletNode = null;

const vad = new VadChunker();
const sentenceBuffer = new SentenceAccumulator();
const translator = new LiveTranslator();
let sttWorker = null;
let modelReady = false;
let currentBackend = '';
let chunksSentCount = 0;
let lastMeterSentAt = 0;
let peakMeterRms = 0;
let peakMeterVoice = false;
let sentenceFlushTimer = null;
let pendingCaptureEnd = null;
let lastSttLatencyMs = 0;
let lastVoiceAt = -Infinity;
let lastCompletedChunk = 0;
let transcriptSession = 0;
let translationTail = Promise.resolve();

const ttsPlayer = new TtsPlayer({
  enabled: settings.ttsEnabled,
  provider: settings.ttsProvider,
  lang: settings.targetLang,
  rate: settings.ttsRate,
  volume: settings.ttsVolume,
  onSpeakStart: () => rampOriginalVolume(settings.duckOriginalVolume, 0.12),
  onSpeakEnd: () => rampOriginalVolume(settings.baseOriginalVolume, 0.28),
  onPlaybackResult: (backend) => sendStatus({ event: 'voice-playback', backend }),
  speakSystemExternal: async (text, lang, rate, volume) => {
    const response = await chrome.runtime.sendMessage({ type: 'SPEAK_SYSTEM_TTS', text, lang, rate, volume });
    return response?.ok === true;
  },
  stopSystemExternal: () => {
    chrome.runtime.sendMessage({ type: 'STOP_SYSTEM_TTS' }).catch(() => {});
  },
});

function rampOriginalVolume(targetGain, durationSec = 0.2) {
  if (!playbackGainNode || !audioContext) return;
  const clamped = Math.min(1.0, Math.max(0.0, targetGain));
  const now = audioContext.currentTime;
  try {
    playbackGainNode.gain.cancelScheduledValues(now);
    playbackGainNode.gain.setValueAtTime(playbackGainNode.gain.value, now);
    playbackGainNode.gain.linearRampToValueAtTime(clamped, now + durationSec);
  } catch {
    playbackGainNode.gain.value = clamped;
  }
}

function sendStatus(payload) {
  chrome.runtime.sendMessage({
    type: 'OFFSCREEN_EVENT', captureId: activeCaptureId, videoRevision: activeVideoRevision, ...payload,
  }).catch(() => {});
}

function clearSentenceFlushTimer() {
  if (sentenceFlushTimer) {
    clearTimeout(sentenceFlushTimer);
    sentenceFlushTimer = null;
  }
}

function queueTranslation(phrase, sttLatencyMs, captureEnd) {
  if (!isRunning || !phrase) return;
  const session = transcriptSession;
  const translateStart = performance.now();
  const result = translator.translate(phrase, settings.sourceLang, settings.targetLang)
    .then((translation) => ({
      ...translation,
      latencyMs: Math.round(performance.now() - translateStart),
    }))
    .catch((error) => {
      console.warn('[LiveVoice] Translation failed:', error?.message);
      return null;
    });

  // Start requests immediately, but release each result in source order.
  translationTail = translationTail.then(async () => {
    const translation = await result;
    if (!isRunning || session !== transcriptSession || !translation?.translated) return;
    const { translated, engine, latencyMs, fallbackReason } = translation;

    if (settings.ttsEnabled && engine !== 'Original (offline)') {
      ttsPlayer.enqueue(translated, captureEnd);
    }

    sendStatus({
      event: 'translation',
      tabId: activeTabId,
      original: phrase,
      translated,
      translateEngine: engine,
      translateFallbackReason: fallbackReason || '',
      sttBackend: currentBackend,
      sttLatencyMs,
      translateLatencyMs: latencyMs,
      captionDelayMs: Math.round(performance.now() - captureEnd),
    });
  }).catch((error) => {
    console.error('[LiveVoice] Could not deliver translation:', error?.message);
  });
}

function flushPendingSentence() {
  clearSentenceFlushTimer();
  queueTranslation(sentenceBuffer.flush(), lastSttLatencyMs, pendingCaptureEnd);
  pendingCaptureEnd = null;
}

function handleTranscript(msg) {
  if (!isRunning || msg.session !== transcriptSession) return;
  if (msg.sequence !== lastCompletedChunk + 1) {
    flushPendingSentence();
  }
  lastCompletedChunk = msg.sequence;
  if (!msg.text) return;

  clearSentenceFlushTimer();
  const captureEnd = msg.captureEnd ?? performance.now();
  lastSttLatencyMs = msg.latencyMs || 0;
  const readyPhrase = sentenceBuffer.push(msg.text, {
    holdLastSentence: msg.hasTrailingOverlap && settings.sourceLang === 'en',
    joinsPrevious: msg.joinsPrevious && settings.sourceLang === 'en',
  });
  queueTranslation(readyPhrase, lastSttLatencyMs, captureEnd);
  if (!sentenceBuffer.hasPending()) {
    pendingCaptureEnd = null;
    return;
  }
  if (readyPhrase || pendingCaptureEnd === null) pendingCaptureEnd = captureEnd;

  const deadline = pendingCaptureEnd + SENTENCE_MAX_WAIT_MS;
  const flushAfterPause = () => {
    const now = performance.now();
    const waitingForSpeech = now - lastVoiceAt < SENTENCE_PAUSE_MS || lastCompletedChunk < chunksSentCount;
    if (waitingForSpeech && now < deadline) {
      sentenceFlushTimer = setTimeout(flushAfterPause, Math.min(SENTENCE_RECHECK_MS, deadline - now));
      return;
    }
    flushPendingSentence();
  };
  flushAfterPause();
}

function resetTranscriptSession(contextTitle) {
  transcriptSession++;
  translationTail = Promise.resolve();
  lastCompletedChunk = chunksSentCount;
  lastVoiceAt = -Infinity;
  lastSttLatencyMs = 0;
  pendingCaptureEnd = null;
  clearSentenceFlushTimer();
  sentenceBuffer.reset(settings.sourceLang);
  vad.reset();
  if (typeof contextTitle === 'string') {
    translator.resetContext(contextTitle);
  } else {
    translator.resetContext(translator.contextTitle);
  }
  sttWorker?.postMessage({ type: 'reset', session: transcriptSession });
}

function ensureWorker() {
  if (sttWorker) return sttWorker;
  sttWorker = new Worker(new URL('./stt-worker.js', import.meta.url), {
    type: 'module',
  });
  const worker = sttWorker;

  worker.onmessage = (event) => {
    const msg = event.data;
    if (sttWorker !== worker || !msg?.type) return;
    if (msg.session !== undefined && msg.session !== transcriptSession) return;
    const { modelId } = msg;
    if (modelId && modelId !== resolveSttModel(settings.whisperModel, settings.sourceLang).id) return;

    if (msg.type === 'model-status') {
      sendStatus({ event: 'status', modelId, phase: 'loading', message: msg.message });
    } else if (msg.type === 'model-progress') {
      sendStatus({
        event: 'progress',
        modelId,
        percent: msg.percent,
        file: msg.file,
        modelName: msg.modelName,
      });
    } else if (msg.type === 'model-ready') {
      modelReady = true;
      currentBackend = msg.backend;
      sendStatus({
        event: 'ready',
        modelId,
        backend: msg.backend,
        modelName: msg.modelName,
      });
    } else if (msg.type === 'transcript') {
      handleTranscript(msg);
    } else if (msg.type === 'error') {
      sendStatus({ event: 'error', modelId, error: msg.error });
    }
  };

  worker.onerror = (err) => {
    if (sttWorker !== worker) return;
    worker.terminate();
    sttWorker = null;
    modelReady = false;
    sendStatus({
      event: 'error',
      error: `Worker AI gặp lỗi: ${err?.message || 'lỗi không xác định'}`,
    });
  };

  return sttWorker;
}

async function startCapture({ streamId, tabId, captureId, tabTitle, userSettings }) {
  await stopCapture(false);

  settings = mergeSettings(DEFAULT_SETTINGS, userSettings || {});
  translator.configure(settings);
  activeTabId = tabId;
  activeCaptureId = captureId;
  activeVideoRevision = 0;
  chunksSentCount = 0;
  peakMeterRms = 0;
  peakMeterVoice = false;

  ttsPlayer.updateOptions({
    enabled: settings.ttsEnabled,
    provider: settings.ttsProvider,
    lang: settings.targetLang,
    rate: settings.ttsRate,
    volume: settings.ttsVolume,
  });

  // Start loading Moonshine / Whisper immediately in parallel with audio setup
  const worker = ensureWorker();
  modelReady = false;
  resetTranscriptSession(tabTitle || '');
  worker.postMessage({
    type: 'load',
    modelKey: settings.whisperModel,
    sourceLang: settings.sourceLang,
  });

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
      video: false,
    });

    for (const track of mediaStream.getAudioTracks()) {
      track.onended = () => {
        if (isRunning && activeCaptureId === captureId) {
          stopCapture(true);
        }
      };
    }

    audioContext = new AudioContext();
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    await audioContext.audioWorklet.addModule(chrome.runtime.getURL('audio-processor.js'));

    sourceNode = audioContext.createMediaStreamSource(mediaStream);

    // Pass-through graph: source -> workletNode -> playbackGainNode -> destination
    // Guarantees Chrome NEVER suspends or optimizes away the AudioWorklet node!
    workletNode = new AudioWorkletNode(audioContext, 'pcm-capture-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    playbackGainNode = audioContext.createGain();
    playbackGainNode.gain.value = settings.baseOriginalVolume;

    sourceNode.connect(workletNode);
    workletNode.connect(playbackGainNode);
    playbackGainNode.connect(audioContext.destination);

    isRunning = true;

    workletNode.port.onmessage = (e) => {
      if (!isRunning || !e.data || e.data.type !== 'pcm') return;
      const mono16k = downsampleTo16k(e.data.samples, e.data.sampleRate);
      const { chunks, rms, isVoice } = vad.pushWithStats(mono16k);
      const now = performance.now();

      if (rms > peakMeterRms) peakMeterRms = rms;
      if (isVoice) {
        lastVoiceAt = now;
        peakMeterVoice = true;
      }

      if (chunks.length > 0 && modelReady && sttWorker) {
        for (const { audio, overlapsPrevious, hasTrailingOverlap } of chunks) {
          chunksSentCount++;
          sttWorker.postMessage(
            {
              type: 'transcribe',
              audio,
              overlapsPrevious,
              hasTrailingOverlap,
              captureEnd: now,
              sequence: chunksSentCount,
              session: transcriptSession,
              sourceLang: settings.sourceLang,
            },
            [audio.buffer]
          );
        }
      }

      // Send throttled live audio level meter to popup (~6 fps)
      if (now - lastMeterSentAt >= 150) {
        lastMeterSentAt = now;
        // Map RMS (0..0.15) to intuitive 0..100 visual meter with gentle log curve
        const level = Math.min(100, Math.round(Math.pow(peakMeterRms / 0.12, 0.55) * 100));
        chrome.runtime
          .sendMessage({
            type: 'AUDIO_METER',
            tabId: activeTabId,
            level,
            isVoice: peakMeterVoice,
            chunksSent: chunksSentCount,
          })
          .catch(() => {});
        peakMeterRms = 0;
        peakMeterVoice = false;
      }
    };

    sendStatus({
      event: 'capture-started',
      tabId: activeTabId,
      modelReady,
    });
    return { ok: true };
  } catch (err) {
    await stopCapture(false);
    return { ok: false, error: `Không thể thu âm thanh tab: ${err?.message || String(err)}` };
  }
}

async function stopCapture(notify = true) {
  const captureId = activeCaptureId;
  isRunning = false;
  resetTranscriptSession();
  ttsPlayer.stop();

  try {
    if (workletNode) {
      workletNode.port.onmessage = null;
      workletNode.disconnect();
    }
    sourceNode?.disconnect();
    playbackGainNode?.disconnect();
  } catch {
    // ignore disconnect errors
  }

  workletNode = null;
  sourceNode = null;
  playbackGainNode = null;

  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    mediaStream = null;
  }

  // Release references before awaiting close so an older shutdown cannot clear a newer capture.
  const closingContext = audioContext;
  audioContext = null;
  activeTabId = null;
  activeCaptureId = null;

  if (closingContext) {
    try {
      await closingContext.close();
    } catch {
      // ignore
    }
  }

  if (notify) {
    sendStatus({ event: 'stopped', captureId });
  }
}

function applySettingsUpdate(newSettings, videoRevision) {
  const previousSettings = settings;
  const prevSpec = resolveSttModel(previousSettings.whisperModel, previousSettings.sourceLang);
  settings = mergeSettings(settings, newSettings);
  translator.configure(settings);
  const nextSpec = resolveSttModel(settings.whisperModel, settings.sourceLang);

  const modelChanged = prevSpec.id !== nextSpec.id;
  const transcriptReset = isRunning && (modelChanged || previousSettings.sourceLang !== settings.sourceLang ||
    previousSettings.targetLang !== settings.targetLang);
  if (transcriptReset) {
    activeVideoRevision = videoRevision;
    resetTranscriptSession();
    ttsPlayer.stop();
  }

  ttsPlayer.updateOptions({
    enabled: settings.ttsEnabled,
    provider: settings.ttsProvider,
    lang: settings.targetLang,
    rate: settings.ttsRate,
    volume: settings.ttsVolume,
  });

  if (isRunning && !ttsPlayer.isSpeakingState) {
    rampOriginalVolume(settings.baseOriginalVolume, 0.15);
  } else if (isRunning && ttsPlayer.isSpeakingState) {
    rampOriginalVolume(settings.duckOriginalVolume, 0.15);
  }

  if (isRunning && modelChanged && sttWorker) {
    modelReady = false;
    sttWorker.postMessage({
      type: 'load',
      modelKey: settings.whisperModel,
      sourceLang: settings.sourceLang,
    });
  }
  return transcriptReset;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== 'offscreen') return false;

  if (message.type === 'START_CAPTURE') {
    startCapture(message).then(sendResponse, (error) => sendResponse({ ok: false, error: error?.message }));
    return true;
  }
  if (message.type === 'STOP_CAPTURE') {
    stopCapture(false).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === 'RESET_CAPTURE_CONTEXT') {
    if (isRunning && message.captureId === activeCaptureId) {
      activeVideoRevision = message.videoRevision;
      resetTranscriptSession(typeof message.tabTitle === 'string' ? message.tabTitle : '');
      ttsPlayer.stop();
    }
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'UPDATE_TAB_CONTEXT') {
    if (isRunning && message.captureId === activeCaptureId && typeof message.tabTitle === 'string') {
      translator.setContextTitle(message.tabTitle);
    }
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'UPDATE_SETTINGS') {
    if (!isRunning || message.captureId !== activeCaptureId) {
      sendResponse({ ok: false });
    } else {
      const transcriptReset = applySettingsUpdate(message.settings || {}, message.videoRevision);
      sendResponse({ ok: true, transcriptReset });
    }
    return false;
  }
  return false;
});
