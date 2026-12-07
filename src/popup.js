import {
  DEFAULT_SETTINGS,
  MODEL_PRESETS,
  resolveSttModel,
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
} from './lib/constants.js';
import { LiveTranslator } from './lib/translator.js';

const el = {
  statusDot: document.getElementById('statusDot'),
  backendBadge: document.getElementById('backendBadge'),
  toggleBtn: document.getElementById('toggleBtn'),
  toggleIcon: document.getElementById('toggleIcon'),
  toggleLabel: document.getElementById('toggleLabel'),
  statusMessage: document.getElementById('statusMessage'),
  progressWrap: document.getElementById('progressWrap'),
  progressFill: document.getElementById('progressFill'),
  progressText: document.getElementById('progressText'),
  errorBox: document.getElementById('errorBox'),
  livePreview: document.getElementById('livePreview'),
  meterLabel: document.getElementById('meterLabel'),
  meterFill: document.getElementById('meterFill'),
  meterChunks: document.getElementById('meterChunks'),
  previewTranslated: document.getElementById('previewTranslated'),
  previewOriginal: document.getElementById('previewOriginal'),
  sourceLang: document.getElementById('sourceLang'),
  targetLang: document.getElementById('targetLang'),
  whisperModel: document.getElementById('whisperModel'),
  ttsEnabled: document.getElementById('ttsEnabled'),
  ttsControls: document.getElementById('ttsControls'),
  ttsProvider: document.getElementById('ttsProvider'),
  ttsPlaybackStatus: document.getElementById('ttsPlaybackStatus'),
  ttsRate: document.getElementById('ttsRate'),
  ttsRateVal: document.getElementById('ttsRateVal'),
  duckOriginalVolume: document.getElementById('duckOriginalVolume'),
  duckVolVal: document.getElementById('duckVolVal'),
  showOverlay: document.getElementById('showOverlay'),
};

const translatorWarmup = new LiveTranslator();
let currentState = { running: false, phase: 'idle' };
let currentSettings = { ...DEFAULT_SETTINGS };
let popupTabId = null;

function isCapturingThisTab(state = currentState) {
  return state.running && state.tabId === popupTabId;
}

function renderVoiceStatus() {
  const status = currentState.ttsError ||
    (currentState.ttsBackend ? `Đã phát bằng ${currentState.ttsBackend}` : '');
  el.ttsPlaybackStatus.textContent = status;
  el.ttsPlaybackStatus.classList.toggle('hidden', !status || !currentSettings.ttsEnabled || !isCapturingThisTab());
}

function populateSelects() {
  el.sourceLang.innerHTML = SOURCE_LANGUAGES.map(
    (item) => `<option value="${item.code}">${item.label}</option>`
  ).join('');

  el.targetLang.innerHTML = TARGET_LANGUAGES.map(
    (item) => `<option value="${item.code}">${item.label}</option>`
  ).join('');

  el.whisperModel.innerHTML = Object.entries(MODEL_PRESETS)
    .map(([key, info]) => `<option value="${key}">${info.label}</option>`)
    .join('');
}

function renderSettings(settings) {
  currentSettings = { ...DEFAULT_SETTINGS, ...settings };
  currentSettings.whisperModel = resolveSttModel(
    currentSettings.whisperModel,
    currentSettings.sourceLang
  ).presetKey;

  el.sourceLang.value = currentSettings.sourceLang;
  el.targetLang.value = currentSettings.targetLang;
  el.whisperModel.value = currentSettings.whisperModel;
  el.ttsEnabled.checked = Boolean(currentSettings.ttsEnabled);
  el.ttsControls.classList.toggle('disabled', !currentSettings.ttsEnabled);
  el.ttsProvider.value = currentSettings.ttsProvider;
  el.ttsRate.value = String(currentSettings.ttsRate);
  el.ttsRateVal.textContent = `${Number(currentSettings.ttsRate).toFixed(2).replace(/\.00$/, '.0')}x`;
  const duckPct = Math.round(currentSettings.duckOriginalVolume * 100);
  el.duckOriginalVolume.value = String(duckPct);
  el.duckVolVal.textContent = `${duckPct}%`;
  el.showOverlay.checked = Boolean(currentSettings.showOverlay);
  renderVoiceStatus();
}

function renderState(state) {
  currentState = state;
  const capturingHere = isCapturingThisTab(state);
  const capturingElsewhere = state.running && !capturingHere;
  const phase = capturingElsewhere ? 'idle' : state.phase || 'idle';

  el.statusDot.className = `logo-dot ${phase}`;
  el.backendBadge.className = `badge ${phase}`;

  if (phase === 'listening') {
    el.backendBadge.textContent = state.sttBackend || 'Đang chạy';
  } else if (phase === 'loading') {
    el.backendBadge.textContent = 'Đang tải AI';
  } else if (phase === 'error') {
    el.backendBadge.textContent = 'Lỗi';
  } else {
    el.backendBadge.textContent = 'Sẵn sàng';
  }

  el.toggleBtn.classList.toggle('running', capturingHere);
  el.toggleIcon.textContent = capturingHere ? '⏹' : '▶';
  el.toggleLabel.textContent = capturingHere ? 'Dừng dịch'
    : capturingElsewhere ? 'Chuyển dịch sang tab này' : 'Bắt đầu dịch tab này';

  el.statusMessage.textContent = capturingElsewhere ? 'LiveVoice đang dịch một tab khác.'
    : state.statusMessage || 'Mở video/audio bất kỳ rồi bấm Bắt đầu (không cần phụ đề)';
  renderVoiceStatus();

  const showProgress =
    phase === 'loading' &&
    typeof state.downloadPercent === 'number' &&
    state.downloadPercent > 0 &&
    state.downloadPercent < 100;
  el.progressWrap.classList.toggle('hidden', !showProgress);
  if (showProgress) {
    el.progressFill.style.width = `${state.downloadPercent}%`;
    el.progressText.textContent = `${state.downloadPercent}%`;
  }

  const hasError = Boolean(state.lastError);
  el.errorBox.classList.toggle('hidden', !hasError);
  el.errorBox.textContent = state.lastError || '';

  const showPreview = capturingHere;
  el.livePreview.classList.toggle('hidden', !showPreview);
  if (showPreview) {
    el.previewTranslated.textContent =
      state.lastTranslated || 'Đang lắng nghe âm thanh từ tab...';
    el.previewOriginal.textContent = state.lastOriginal || '';
  } else {
    el.meterFill.style.width = '0%';
    el.meterFill.classList.remove('voice');
    el.meterLabel.textContent = 'Tín hiệu âm thanh';
    el.meterLabel.classList.remove('voice');
    el.meterChunks.textContent = '#0';
  }
}

async function savePartialSettings(partial) {
  const res = await chrome.runtime.sendMessage({
    type: 'SAVE_SETTINGS',
    tabId: popupTabId,
    settings: partial,
  });
  if (res?.ok === false) showLocalError(res.error);
  if (res?.settings) {
    renderSettings(res.settings);
  }
}

function showLocalError(message) {
  el.errorBox.textContent = message;
  el.errorBox.classList.remove('hidden');
}

async function handleToggle() {
  el.toggleBtn.disabled = true;
  el.errorBox.classList.add('hidden');

  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.id) {
      showLocalError('Không tìm thấy tab đang mở.');
      return;
    }
    popupTabId = activeTab.id;
    if (isCapturingThisTab()) {
      const response = await chrome.runtime.sendMessage({ type: 'STOP_SESSION' });
      if (response?.ok === false) showLocalError(response.error);
      return;
    }

    const tabUrl = activeTab.url || '';
    if (
      tabUrl.startsWith('chrome://') ||
      tabUrl.startsWith('chrome-extension://') ||
      tabUrl.startsWith('edge://') ||
      tabUrl.startsWith('about:')
    ) {
      showLocalError(
        'Không thể thu âm thanh ở trang hệ thống Chrome. Hãy chuyển sang tab YouTube hoặc trang web có video rồi thử lại.'
      );
      return;
    }

    translatorWarmup
      .warmChromeTranslator(currentSettings.sourceLang, currentSettings.targetLang)
      .catch(() => {});

    const streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: activeTab.id,
    });

    const res = await chrome.runtime.sendMessage({
      type: 'START_SESSION',
      streamId,
      tabId: activeTab.id,
      tabUrl,
      tabTitle: activeTab.title || '',
    });

    if (res && !res.ok && res.error) {
      showLocalError(res.error);
    }
  } catch (err) {
    showLocalError(`Không thể bắt đầu dịch tab này: ${err?.message || String(err)}`);
  } finally {
    el.toggleBtn.disabled = false;
  }
}

function bindEvents() {
  el.toggleBtn.addEventListener('click', handleToggle);

  el.sourceLang.addEventListener('change', () => {
    savePartialSettings({ sourceLang: el.sourceLang.value });
  });

  el.targetLang.addEventListener('change', () => {
    savePartialSettings({ targetLang: el.targetLang.value });
  });

  el.whisperModel.addEventListener('change', () => {
    savePartialSettings({ whisperModel: el.whisperModel.value });
  });

  el.ttsEnabled.addEventListener('change', () => {
    el.ttsControls.classList.toggle('disabled', !el.ttsEnabled.checked);
    savePartialSettings({ ttsEnabled: el.ttsEnabled.checked });
  });

  el.ttsProvider.addEventListener('change', () => {
    savePartialSettings({ ttsProvider: el.ttsProvider.value });
  });

  el.ttsRate.addEventListener('input', () => {
    const val = Number(el.ttsRate.value);
    el.ttsRateVal.textContent = `${val.toFixed(2).replace(/\.00$/, '.0')}x`;
  });
  el.ttsRate.addEventListener('change', () => {
    savePartialSettings({ ttsRate: Number(el.ttsRate.value) });
  });

  el.duckOriginalVolume.addEventListener('input', () => {
    el.duckVolVal.textContent = `${el.duckOriginalVolume.value}%`;
  });
  el.duckOriginalVolume.addEventListener('change', () => {
    savePartialSettings({
      duckOriginalVolume: Number(el.duckOriginalVolume.value) / 100,
    });
  });

  el.showOverlay.addEventListener('change', () => {
    savePartialSettings({ showOverlay: el.showOverlay.checked });
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'STATE_CHANGED' && message.state) {
      renderState(message.state);
    } else if (message?.type === 'AUDIO_METER' && isCapturingThisTab() && message.tabId === popupTabId) {
      const level = Math.max(0, Math.min(100, message.level || 0));
      el.meterFill.style.width = `${level}%`;
      el.meterFill.classList.toggle('voice', Boolean(message.isVoice));
      el.meterLabel.textContent = message.isVoice ? 'Đang bắt tiếng' : 'Chờ giọng nói...';
      el.meterLabel.classList.toggle('voice', Boolean(message.isVoice));
      el.meterChunks.textContent = `#${message.chunksSent || 0}`;
    }
  });
}

async function init() {
  populateSelects();
  bindEvents();

  const [[activeTab], res] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    chrome.runtime.sendMessage({ type: 'GET_STATE' }),
  ]);
  popupTabId = activeTab?.id ?? null;
  if (res?.settings) {
    const settings = res.state && isCapturingThisTab(res.state)
      ? res.state.captureSettings ?? res.settings : res.settings;
    renderSettings(settings);
  }
  if (res?.state) renderState(res.state);
}

init();
