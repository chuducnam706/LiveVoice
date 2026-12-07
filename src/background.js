import { DEFAULT_SETTINGS, mergeSettings, resolveSttModel } from './lib/constants.js';
import { pickBestSystemVoice } from './lib/tts-player.js';

const OFFSCREEN_URL = 'src/offscreen.html';
const SYSTEM_VOICE_START_TIMEOUT_MS = 2500;
let cancelChromeSpeech = null;
let sessionAction = Promise.resolve();

const EMPTY_OUTPUT = {
  translateEngine: '',
  translateFallbackReason: '',
  ttsBackend: '',
  ttsError: '',
  sttLatencyMs: 0,
  translateLatencyMs: 0,
  lastOriginal: '',
  lastTranslated: '',
};
const INITIAL_STATE = {
  ...EMPTY_OUTPUT,
  running: false,
  phase: 'idle', // 'idle' | 'loading' | 'listening' | 'error'
  tabId: null,
  tabUrl: '',
  tabTitle: '',
  captureId: null,
  captureSettings: null,
  videoRevision: 0,
  statusMessage: 'Sẵn sàng dịch âm thanh trực tiếp',
  downloadPercent: 0,
  sttBackend: '',
  lastError: '',
};

function runSessionAction(action) {
  const result = sessionAction.then(() => action());
  sessionAction = result.catch(() => {});
  return result;
}

async function getSettings() {
  const stored = await chrome.storage.local.get('settings');
  return mergeSettings(DEFAULT_SETTINGS, stored.settings || {});
}

async function saveSettings(partial, tabId) {
  const defaults = await getSettings();
  const next = mergeSettings(defaults, partial);
  await chrome.storage.local.set({ settings: next });

  const state = await getRuntimeState();
  if (!state.running || (tabId && state.tabId !== tabId)) return next;

  const previous = state.captureSettings ?? defaults;
  const settings = mergeSettings(previous, partial);
  const videoRevision = state.videoRevision + 1;
  const response = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'UPDATE_SETTINGS',
    captureId: state.captureId,
    videoRevision,
    settings,
  });
  if (!response?.ok) throw new Error('Không thể cập nhật phiên dịch đang chạy');

  const patch = { captureSettings: settings };
  if (response.transcriptReset) {
    Object.assign(patch, EMPTY_OUTPUT, { videoRevision, statusMessage: 'Đang áp dụng cài đặt dịch mới…' });
  } else if (previous.ttsEnabled !== settings.ttsEnabled || previous.ttsProvider !== settings.ttsProvider) {
    Object.assign(patch, { ttsBackend: '', ttsError: '' });
  }
  if (response.transcriptReset || !settings.showOverlay) {
    await sendToOverlay(state.tabId, { type: 'OVERLAY_HIDE' });
  }
  await setRuntimeState(patch);
  return settings;
}

async function getRuntimeState() {
  const stored = await chrome.storage.session.get('runtimeState');
  return { ...INITIAL_STATE, ...(stored.runtimeState || {}) };
}

async function setRuntimeState(partial) {
  const current = await getRuntimeState();
  const next = { ...current, ...partial };
  await chrome.storage.session.set({ runtimeState: next });
  chrome.runtime.sendMessage({ type: 'STATE_CHANGED', state: next }).catch(() => {});
  return next;
}

async function updateBadge(phase) {
  try {
    if (phase === 'listening') {
      await chrome.action.setBadgeText({ text: 'ON' });
      await chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
    } else if (phase === 'loading') {
      await chrome.action.setBadgeText({ text: '...' });
      await chrome.action.setBadgeBackgroundColor({ color: '#3b82f6' });
    } else if (phase === 'error') {
      await chrome.action.setBadgeText({ text: '!' });
      await chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // ignore badge errors
  }
}

async function ensureOffscreenDocument() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (existing.length > 0) return;

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
    justification:
      'Thu âm thanh tab trực tiếp, chạy AI nhận diện giọng nói cục bộ và phát giọng đọc dịch tiếng Việt',
  });
}

function stopChromeTts() {
  cancelChromeSpeech?.();
  try {
    chrome.tts?.stop();
  } catch (error) {
    console.warn('[LiveVoice] Could not stop system voice:', error?.message);
  }
}

function speakWithChromeTts({ text, lang, rate, volume }) {
  return new Promise((resolve) => {
    if (!chrome.tts || typeof text !== 'string' || !text.trim()) {
      resolve(false);
      return;
    }

    let settled = false;
    let started = false;
    let watchdog;
    const cancel = () => done(false);
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      if (cancelChromeSpeech === cancel) cancelChromeSpeech = null;
      resolve(ok);
    };
    const expire = () => {
      done(started);
      stopChromeTts();
    };
    cancelChromeSpeech?.();
    cancelChromeSpeech = cancel;
    watchdog = setTimeout(expire, SYSTEM_VOICE_START_TIMEOUT_MS);

    const speak = (voices) => {
      if (settled) return;
      const chosen = pickBestSystemVoice(voices, lang || 'vi');
      const options = {
        lang: lang === 'vi' ? 'vi-VN' : lang,
        rate: Math.min(2.0, Math.max(0.6, rate || 1.2)),
        volume: Math.min(1.0, Math.max(0.0, volume ?? 1.0)),
        onEvent: ({ type, errorMessage }) => {
          if (settled) return;
          if (!started && (type === 'start' || type === 'word')) {
            started = true;
            clearTimeout(watchdog);
            watchdog = setTimeout(expire, Math.max(4000, Math.round((text.length / 7) * 1000) + 4000));
          } else if (type === 'end') {
            done(true);
          } else if (type === 'interrupted' || type === 'cancelled' || type === 'error') {
            if (errorMessage) console.warn('[LiveVoice] Chrome TTS:', errorMessage);
            done(started);
          }
        },
      };
      if (chosen?.voiceName) options.voiceName = chosen.voiceName;

      return chrome.tts.speak(text, options);
    };

    Promise.resolve().then(() => chrome.tts.getVoices()).then(speak).catch((error) => {
      console.warn('[LiveVoice] Chrome TTS failed:', error?.message);
      done(started);
    });
  });
}

async function sendToOverlay(tabId, payload) {
  if (!tabId) return;
  try {
    await chrome.tabs.sendMessage(tabId, payload);
  } catch {
    if (payload.type === 'OVERLAY_TEXT') {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['content.js'],
        });
        await chrome.tabs.sendMessage(tabId, payload);
      } catch {
        // Tab might be protected or closed
      }
    }
  }
}

async function startSession({ streamId, tabId, tabUrl, tabTitle }) {
  const previous = await getRuntimeState();
  const settings = await getSettings();
  await ensureOffscreenDocument();
  if (previous.tabId && previous.tabId !== tabId) {
    await sendToOverlay(previous.tabId, { type: 'OVERLAY_HIDE' });
  }
  const captureId = crypto.randomUUID();

  await setRuntimeState({
    ...INITIAL_STATE,
    running: true,
    phase: 'loading',
    tabId,
    tabUrl: tabUrl || '',
    tabTitle: tabTitle || '',
    captureId,
    captureSettings: settings,
    statusMessage: 'Đang khởi động âm thanh & mô hình AI...',
  });
  await updateBadge('loading');

  const response = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'START_CAPTURE',
    streamId,
    tabId,
    captureId,
    tabTitle: tabTitle || '',
    userSettings: settings,
  });
  if (!response?.ok) throw new Error(response?.error || 'Không thể khởi động thu âm thanh tab');
}

async function stopSession({ error, statusMessage } = {}) {
  const state = await getRuntimeState();
  if (state.tabId) {
    await sendToOverlay(state.tabId, { type: 'OVERLAY_HIDE' });
  }

  stopChromeTts();

  const response = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'STOP_CAPTURE',
  }).catch(() => null);
  if (!response?.ok) {
    // Closing the document also releases a live stream if it can no longer answer.
    await chrome.offscreen.closeDocument().catch(() => {});
  }

  const stateAfterStop = error
    ? { ...INITIAL_STATE, phase: 'error', statusMessage: statusMessage || 'Đã xảy ra lỗi', lastError: error }
    : INITIAL_STATE;
  await setRuntimeState(stateAfterStop);
  await updateBadge(stateAfterStop.phase);
}

chrome.tabs.onRemoved.addListener(async (removedTabId) => {
  await runSessionAction(async () => {
    const state = await getRuntimeState();
    if (state.running && state.tabId === removedTabId) await stopSession();
  });
});

function youtubeVideoId(url) {
  if (!url) return null;
  try {
    const page = new URL(url);
    if (page.hostname !== 'youtube.com' && !page.hostname.endsWith('.youtube.com')) return null;
    if (page.pathname === '/watch') return page.searchParams.get('v');
    return /^\/(?:shorts|live)\/([^/]+)/.exec(page.pathname)?.[1] || null;
  } catch {
    return null;
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo?.url;
  const title = changeInfo?.title;

  if (url) {
    const nextVideo = youtubeVideoId(url);
    runSessionAction(async () => {
      const state = await getRuntimeState();
      if (!state.running || state.tabId !== tabId || nextVideo === youtubeVideoId(state.tabUrl)) return;
      const nextTitle = tab?.title || title || '';
      await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'RESET_CAPTURE_CONTEXT',
        captureId: state.captureId,
        videoRevision: state.videoRevision + 1,
        tabTitle: nextTitle,
      });
      await sendToOverlay(tabId, { type: 'OVERLAY_HIDE' });
      await setRuntimeState({
        ...EMPTY_OUTPUT,
        tabUrl: url,
        tabTitle: nextTitle,
        videoRevision: state.videoRevision + 1,
        statusMessage: nextVideo ? 'Đang nghe video mới trong tab này…' : 'Đang chờ âm thanh ở trang mới…',
      });
    }).catch((error) => console.warn('[LiveVoice] Could not reset video context:', error?.message));
    return;
  }

  if (title) {
    runSessionAction(async () => {
      const state = await getRuntimeState();
      if (!state.running || state.tabId !== tabId || state.tabTitle === title) return;
      await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'UPDATE_TAB_CONTEXT',
        captureId: state.captureId,
        tabTitle: title,
      });
      await setRuntimeState({ tabTitle: title });
    }).catch((error) => console.warn('[LiveVoice] Could not update tab title context:', error?.message));
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'GET_STATE') {
    Promise.all([getRuntimeState(), getSettings()]).then(([state, settings]) => {
      sendResponse({ state, settings });
    });
    return true;
  }

  if (message.type === 'START_SESSION') {
    runSessionAction(async () => {
      try {
        await startSession(message);
        return { ok: true };
      } catch (err) {
        const errMsg = err?.message || String(err);
        await stopSession({ error: errMsg, statusMessage: 'Không thể bắt đầu' });
        return { ok: false, error: errMsg };
      }
    }).then(sendResponse, () => sendResponse({ ok: false, error: 'Không thể khởi động LiveVoice' }));
    return true;
  }

  if (message.type === 'STOP_SESSION') {
    runSessionAction(stopSession).then(
      () => sendResponse({ ok: true }),
      (error) => sendResponse({ ok: false, error: error?.message || 'Không thể dừng phiên dịch' }),
    );
    return true;
  }

  if (message.type === 'SPEAK_SYSTEM_TTS') {
    speakWithChromeTts(message).then((ok) => sendResponse({ ok }));
    return true;
  }

  if (message.type === 'STOP_SYSTEM_TTS') {
    stopChromeTts();
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'SAVE_SETTINGS') {
    runSessionAction(() => saveSettings(message.settings || {}, message.tabId)).then(
      (settings) => sendResponse({ ok: true, settings }),
      (error) => sendResponse({ ok: false, error: error?.message || 'Không thể lưu cài đặt' }),
    );
    return true;
  }

  if (message.type === 'OFFSCREEN_EVENT') {
    runSessionAction(async () => {
      const current = await getRuntimeState();
      if (!message.captureId || message.captureId !== current.captureId || !current.running) return;
      const settings = current.captureSettings ?? await getSettings();
      if (message.modelId && message.modelId !== resolveSttModel(settings.whisperModel, settings.sourceLang).id) return;
      if ((message.event === 'translation' || message.event === 'voice-playback') &&
        message.videoRevision !== current.videoRevision) return;

      if (message.event === 'status') {
        await setRuntimeState({
          phase: 'loading',
          statusMessage: message.message || 'Đang tải mô hình AI...',
        });
        await updateBadge('loading');
      } else if (message.event === 'progress') {
        await setRuntimeState({
          phase: 'loading',
          downloadPercent: message.percent || 0,
          statusMessage: `Đang tải ${message.modelName || 'mô hình AI'} (${message.percent || 0}%)...`,
        });
      } else if (message.event === 'ready') {
        await setRuntimeState({
          phase: current.running ? 'listening' : 'idle',
          downloadPercent: 100,
          sttBackend: message.backend || '',
          statusMessage: current.running
            ? `Đang nghe trực tiếp (${message.backend})`
            : 'Sẵn sàng',
        });
        await updateBadge(current.running ? 'listening' : 'idle');
      } else if (message.event === 'capture-started') {
        const ready = Boolean(message.modelReady);
        await setRuntimeState({
          running: true,
          phase: ready ? 'listening' : 'loading',
          statusMessage: ready
            ? 'Đang nghe & dịch trực tiếp...'
            : 'Đã kết nối âm thanh tab, đang chuẩn bị AI...',
        });
        await updateBadge(ready ? 'listening' : 'loading');
      } else if (message.event === 'translation') {
        const captionDelayMs = message.captionDelayMs ??
          (message.sttLatencyMs || 0) + (message.translateLatencyMs || 0);
        const delaySeconds = (Math.max(0, captionDelayMs) / 1000).toLocaleString('vi-VN', {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        });
        const fallbackNote = message.translateFallbackReason
          ? ` (${message.translateFallbackReason})`
          : '';
        await setRuntimeState({
          phase: 'listening',
          lastOriginal: message.original || '',
          lastTranslated: message.translated || '',
          translateEngine: message.translateEngine || '',
          translateFallbackReason: message.translateFallbackReason || '',
          sttBackend: message.sttBackend || current.sttBackend,
          sttLatencyMs: message.sttLatencyMs || 0,
          translateLatencyMs: message.translateLatencyMs || 0,
          statusMessage: message.translateEngine === 'Original (offline)'
            ? 'Chưa có bản dịch · đang hiển thị lời gốc'
            : `Bản chữ trễ ${delaySeconds} giây · ${message.translateEngine || 'Dịch trực tiếp'}${fallbackNote}`,
        });

        if (settings.showOverlay && message.tabId && message.translated) {
          await sendToOverlay(message.tabId, {
            type: 'OVERLAY_TEXT',
            translated: message.translated,
            original: message.original,
          });
        }
      } else if (message.event === 'voice-playback') {
        const ttsBackend = message.backend || '';
        const ttsError = ttsBackend ? '' : 'Không phát được giọng đọc.';
        if (ttsBackend !== current.ttsBackend || ttsError !== current.ttsError) {
          await setRuntimeState({ ttsBackend, ttsError });
        }
      } else if (message.event === 'stopped') {
        if (current.tabId) {
          await sendToOverlay(current.tabId, { type: 'OVERLAY_HIDE' });
        }
        await setRuntimeState({ ...INITIAL_STATE });
        await updateBadge('idle');
      } else if (message.event === 'error') {
        await stopSession({ error: message.error || 'Lỗi không xác định' });
      }
    }).catch((error) => console.warn('[LiveVoice] Capture status failed:', error?.message));
    return false;
  }

  return false;
});
