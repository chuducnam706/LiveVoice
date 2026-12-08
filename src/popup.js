import {
  AI_TONES,
  DEFAULT_SETTINGS,
  MODEL_PRESETS,
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
  TRANSLATION_PROVIDERS,
  mergeSettings,
} from './lib/constants.js';
import { validateBaseUrl, validateModelId } from './lib/ai-translator.js';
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
  translationProvider: document.getElementById('translationProvider'),
  aiProviderHint: document.getElementById('aiProviderHint'),
  aiConfigPanel: document.getElementById('aiConfigPanel'),
  aiApiKey: document.getElementById('aiApiKey'),
  toggleKeyVisibility: document.getElementById('toggleKeyVisibility'),
  aiModel: document.getElementById('aiModel'),
  aiTone: document.getElementById('aiTone'),
  aiBaseUrlField: document.getElementById('aiBaseUrlField'),
  aiBaseUrl: document.getElementById('aiBaseUrl'),
  saveAiBtn: document.getElementById('saveAiBtn'),
  testAiBtn: document.getElementById('testAiBtn'),
  aiTestStatus: document.getElementById('aiTestStatus'),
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
let currentSettings = mergeSettings(DEFAULT_SETTINGS);
let popupTabId = null;
let keyVisible = false;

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

  el.translationProvider.innerHTML = Object.values(TRANSLATION_PROVIDERS)
    .map((item) => `<option value="${item.id}">${item.label}</option>`)
    .join('');

  el.aiTone.innerHTML = AI_TONES
    .map((tone) => `<option value="${tone.id}">${tone.label}</option>`)
    .join('');
}

function setAiStatus(message = '', kind = 'info') {
  el.aiTestStatus.textContent = message;
  el.aiTestStatus.className = message ? `ai-status ${kind}` : 'ai-status hidden';
}

function resetKeyVisibility() {
  keyVisible = false;
  el.aiApiKey.type = 'password';
  el.toggleKeyVisibility.textContent = 'Hiện';
}

function renderAiPanelForProvider(providerId) {
  const spec = TRANSLATION_PROVIDERS[providerId] || TRANSLATION_PROVIDERS.google;
  const isAi = spec.id !== 'google';

  el.aiProviderHint.textContent = spec.helpText;
  el.aiConfigPanel.classList.toggle('hidden', !isAi);
  el.aiBaseUrlField.classList.toggle('hidden', spec.id !== 'custom');
  resetKeyVisibility();

  if (!isAi) {
    setAiStatus('');
    return;
  }

  el.aiApiKey.value = currentSettings.aiApiKeys?.[spec.id] || '';
  el.aiApiKey.placeholder = spec.keyPlaceholder || 'Dán API key của bạn...';
  el.aiModel.value = currentSettings.aiModels?.[spec.id] || spec.defaultModel;
  el.aiModel.placeholder = spec.modelPlaceholder || spec.defaultModel;
  el.aiTone.value = currentSettings.aiTone || 'natural';
  el.aiBaseUrl.value = currentSettings.aiBaseUrl || TRANSLATION_PROVIDERS.custom.defaultBaseUrl;
}

function renderSettings(settings, { preserveAiInputs = false } = {}) {
  currentSettings = mergeSettings(DEFAULT_SETTINGS, settings);

  el.sourceLang.value = currentSettings.sourceLang;
  el.targetLang.value = currentSettings.targetLang;
  el.whisperModel.value = currentSettings.whisperModel;
  if (!preserveAiInputs) {
    el.translationProvider.value = currentSettings.translationProvider;
    renderAiPanelForProvider(currentSettings.translationProvider);
  }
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

async function savePartialSettings(partial, options) {
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'SAVE_SETTINGS',
      tabId: popupTabId,
      settings: partial,
    });
    if (!res?.ok) throw new Error(res?.error || 'Không thể lưu cài đặt');
    if (res.settings) renderSettings(res.settings, options);
    return '';
  } catch (err) {
    const message = err?.message || 'Không thể lưu cài đặt';
    showLocalError(message);
    return message;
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

    if (el.translationProvider.value && el.translationProvider.value !== 'google') {
      const built = buildAiPartialFromInputs();
      if (built.ok) {
        const provider = built.spec?.id;
        const hasPendingChange =
          currentSettings.translationProvider !== provider ||
          (currentSettings.aiApiKeys?.[provider] || '') !== (built.apiKey || '') ||
          (currentSettings.aiModels?.[provider] || '') !== (built.partial.aiModels?.[provider] || '') ||
          currentSettings.aiTone !== built.partial.aiTone ||
          (provider === 'custom' && currentSettings.aiBaseUrl !== built.baseUrl);
        if (hasPendingChange) {
          await savePartialSettings(built.partial);
        }
      }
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

async function requestCustomHostPermissionIfNeeded(provider, baseUrl) {
  if (provider !== 'custom' || !chrome.permissions?.request) return;
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:') return;
    const originPattern = `${parsed.origin}/*`;
    const alreadyGranted = await chrome.permissions.contains?.({ origins: [originPattern] });
    if (!alreadyGranted) {
      await chrome.permissions.request({ origins: [originPattern] });
    }
  } catch {
    // Ignore optional permission errors; request may still work with CORS
  }
}

function buildAiPartialFromInputs() {
  const provider = el.translationProvider.value;
  const spec = TRANSLATION_PROVIDERS[provider] || TRANSLATION_PROVIDERS.google;
  if (spec.id === 'google') {
    return { ok: true, partial: { translationProvider: 'google' } };
  }

  const apiKey = (el.aiApiKey.value || '').trim();
  const modelInput = (el.aiModel.value || '').trim() || spec.defaultModel;
  const tone = el.aiTone.value || 'natural';

  let validatedModel;
  try {
    validatedModel = validateModelId(modelInput);
  } catch (err) {
    return { ok: false, error: err?.message || 'Tên Model không hợp lệ.' };
  }

  let validatedBaseUrl = spec.defaultBaseUrl;
  if (spec.id === 'custom') {
    try {
      validatedBaseUrl = validateBaseUrl(el.aiBaseUrl.value || spec.defaultBaseUrl);
    } catch (err) {
      return { ok: false, error: err?.message || 'Base URL không hợp lệ.' };
    }
  }

  const partial = {
    translationProvider: spec.id,
    aiApiKeys: { [spec.id]: apiKey },
    aiModels: { [spec.id]: validatedModel },
    aiTone: tone,
  };
  if (spec.id === 'custom') {
    partial.aiBaseUrl = validatedBaseUrl;
  }

  return { ok: true, partial, spec, apiKey, baseUrl: validatedBaseUrl };
}

async function handleSaveAiConfig() {
  const built = buildAiPartialFromInputs();
  if (!built.ok) {
    setAiStatus(built.error, 'err');
    return false;
  }

  if (built.spec?.id === 'custom') {
    await requestCustomHostPermissionIfNeeded('custom', built.baseUrl);
  }

  const saveError = await savePartialSettings(built.partial);
  if (saveError) {
    setAiStatus(saveError, 'err');
    return false;
  }

  if (built.spec?.requiresKey && !built.apiKey) {
    setAiStatus(`Đã lưu, nhưng bạn cần nhập API key để bật ${built.spec.engineName}.`, 'info');
  } else {
    setAiStatus(`Đã lưu cấu hình ${built.spec?.engineName || 'AI'}!`, 'ok');
  }
  return true;
}

async function handleTestAiConnection() {
  const built = buildAiPartialFromInputs();
  if (!built.ok) {
    setAiStatus(built.error, 'err');
    return;
  }

  if (built.spec?.requiresKey && !built.apiKey) {
    setAiStatus(`Vui lòng nhập API key cho ${built.spec.engineName} trước khi kiểm tra.`, 'err');
    return;
  }

  if (built.spec?.id === 'custom') {
    await requestCustomHostPermissionIfNeeded('custom', built.baseUrl);
  }

  el.testAiBtn.disabled = true;
  el.saveAiBtn.disabled = true;
  el.translationProvider.disabled = true;
  setAiStatus(`Đang kiểm tra kết nối ${built.spec?.engineName || 'AI'}...`, 'info');

  try {
    const candidateSettings = mergeSettings(currentSettings, built.partial);
    const result = await translatorWarmup.testConnection(candidateSettings);
    if (result.ok) {
      const saveError = await savePartialSettings(built.partial);
      if (saveError) {
        setAiStatus(`Kết nối thành công, lưu cấu hình thất bại. ${saveError}`, 'err');
        return;
      }
      setAiStatus(
        `Kết nối thành công (${result.latencyMs}ms): "${result.translated}"`,
        'ok'
      );
    } else {
      setAiStatus(result.error || 'Không thể kết nối tới AI.', 'err');
    }
  } catch (err) {
    setAiStatus(err?.message || 'Lỗi kiểm tra kết nối AI.', 'err');
  } finally {
    el.testAiBtn.disabled = false;
    el.saveAiBtn.disabled = false;
    el.translationProvider.disabled = false;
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

  el.translationProvider.addEventListener('change', async () => {
    const nextProvider = el.translationProvider.value;
    const spec = TRANSLATION_PROVIDERS[nextProvider] || TRANSLATION_PROVIDERS.google;
    setAiStatus('');
    renderAiPanelForProvider(spec.id);
    // Changing the provider saves only the selection. Keep any credentials typed while the save was pending.
    const saveError = await savePartialSettings({ translationProvider: spec.id }, { preserveAiInputs: true });
    if (el.translationProvider.value !== spec.id) return;
    if (saveError) {
      setAiStatus(saveError, 'err');
      return;
    }

    const hasKey = Boolean((currentSettings.aiApiKeys?.[spec.id] || '').trim());
    if (spec.id !== 'google' && spec.requiresKey && !hasKey) {
      setAiStatus(`Dán API key cho ${spec.engineName} rồi bấm Lưu hoặc Kiểm tra.`, 'info');
    }
  });

  el.toggleKeyVisibility.addEventListener('click', () => {
    keyVisible = !keyVisible;
    el.aiApiKey.type = keyVisible ? 'text' : 'password';
    el.toggleKeyVisibility.textContent = keyVisible ? 'Ẩn' : 'Hiện';
  });

  el.aiTone.addEventListener('change', () => {
    handleSaveAiConfig();
  });

  el.saveAiBtn.addEventListener('click', handleSaveAiConfig);
  el.testAiBtn.addEventListener('click', handleTestAiConnection);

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
