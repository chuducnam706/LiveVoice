import { splitTextForTts } from './text-utils.js';

const TTS_PREFETCH_COUNT = 2;
const TTS_FETCH_TIMEOUT_MS = 2500;
const PLAYBACK_START_TIMEOUT_MS = 2000;
const PLAYBACK_STALL_TIMEOUT_MS = 3500;
const MAX_QUEUED_LAG_MS = 6000;

/**
 * Pick the highest-quality SpeechSynthesis / chrome.tts voice available for targetLang (e.g. 'vi').
 */
export function pickBestSystemVoice(voices, targetLang = 'vi') {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const prefix = targetLang.toLowerCase().split('-')[0];
  const matching = voices.filter((v) => (v.lang || '').toLowerCase().startsWith(prefix));
  if (matching.length === 0) return null;

  const preferredNames = ['linh', 'google tiếng việt', 'hoaimy', 'namminh', 'an'];
  for (const pref of preferredNames) {
    const hit = matching.find((v) => (v.name || v.voiceName || '').toLowerCase().includes(pref));
    if (hit) return hit;
  }
  return matching[0];
}

export class TtsPlayer {
  constructor(options = {}) {
    this.enabled = options.enabled ?? true;
    this.provider = options.provider ?? 'auto'; // 'auto' | 'system'
    this.lang = options.lang ?? 'vi';
    this.rate = options.rate ?? 1.3;
    this.volume = options.volume ?? 1.0;
    this.now = options.now ?? (() => performance.now());
    this.onSpeakStart = options.onSpeakStart ?? (() => {});
    this.onSpeakEnd = options.onSpeakEnd ?? (() => {});
    this.onPlaybackResult = options.onPlaybackResult ?? (() => {});
    this.speakSystemExternal = options.speakSystemExternal ?? null;
    this.stopSystemExternal = options.stopSystemExternal ?? null;

    this.queue = [];
    this.isPlaying = false;
    this.isSpeakingState = false;
    this.currentAudio = null;
    this.finishCurrentAudio = null;
    this.finishWebSpeech = null;
    this.startedPhrase = null;
    this.playbackGeneration = 0;
    this.endGraceTimer = null;
  }

  updateOptions(options = {}) {
    if (typeof options.enabled === 'boolean') this.enabled = options.enabled;
    if (options.provider) this.provider = options.provider;
    if (options.lang) this.lang = options.lang;
    if (typeof options.rate === 'number') this.rate = Math.min(2.0, Math.max(0.7, options.rate));
    if (typeof options.volume === 'number') this.volume = Math.min(1.0, Math.max(0.0, options.volume));

    if (this.currentAudio) {
      this.currentAudio.playbackRate = this._effectiveRate(this.startedPhrase);
      this.currentAudio.volume = this.volume;
    }

    if (!this.enabled) {
      this.stop();
    }
  }

  enqueue(text, captureEnd = this.now()) {
    if (!this.enabled || !text) return;
    const segments = splitTextForTts(text, 165);
    if (segments.length === 0) return;

    const phrase = { captureEnd };
    this.queue.push(...segments.map((text) => ({ text, lang: this.lang, phrase, audioPromise: null })));
    this._discardOverduePhrases();
    if (this.currentAudio) this.currentAudio.playbackRate = this._effectiveRate(this.startedPhrase);
    this._prefetchQueue();

    if (!this.isPlaying) {
      this._drainQueue();
    }
  }

  _isOverdue(phrase) {
    const latest = this.queue.at(-1)?.phrase;
    return latest && phrase !== this.startedPhrase && latest.captureEnd > phrase.captureEnd &&
      this.now() - phrase.captureEnd > MAX_QUEUED_LAG_MS;
  }

  _discardOverduePhrases() {
    while (this.queue.length && this._isOverdue(this.queue[0].phrase)) {
      this.queue.shift();
    }
  }

  _effectiveRate(phrase) {
    const lag = phrase ? this.now() - phrase.captureEnd : 0;
    let boost = 0;
    if (this.queue.length >= 3 || lag >= 4500) boost = 0.32;
    else if (this.queue.length >= 1 || lag >= 2500) boost = 0.16;
    return Math.max(this.rate, Math.min(1.85, this.rate + boost));
  }

  _prefetchQueue() {
    if (this.provider === 'system') return;
    for (const item of this.queue.slice(0, TTS_PREFETCH_COUNT)) {
      item.audioPromise ??= this._fetchGoogleTtsBlob(item.text, item.lang);
    }
  }

  stop() {
    this.playbackGeneration++;
    this.queue = [];
    this.isPlaying = false;
    this.startedPhrase = null;

    if (this.endGraceTimer) {
      clearTimeout(this.endGraceTimer);
      this.endGraceTimer = null;
    }

    this.finishCurrentAudio?.(false);
    this.finishWebSpeech?.(false);

    try {
      this.stopSystemExternal?.();
    } catch {
      // ignore
    }

    try {
      globalThis.speechSynthesis?.cancel();
    } catch {
      // ignore
    }

    if (this.isSpeakingState) {
      this.isSpeakingState = false;
      this.onSpeakEnd();
    }
  }

  async _fetchGoogleTtsBlob(text, lang) {
    try {
      const url =
        `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=tw-ob` +
        `&tl=${encodeURIComponent(lang)}` +
        `&q=${encodeURIComponent(text)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(TTS_FETCH_TIMEOUT_MS) });
      if (!res.ok) return null;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('audio')) return null;
      const blob = await res.blob();
      return blob.size > 100 ? blob : null;
    } catch {
      return null;
    }
  }

  _notifySpeakStart() {
    if (this.endGraceTimer) {
      clearTimeout(this.endGraceTimer);
      this.endGraceTimer = null;
    }
    if (!this.isSpeakingState) {
      this.isSpeakingState = true;
      this.onSpeakStart();
    }
  }

  _scheduleSpeakEnd() {
    if (this.endGraceTimer) clearTimeout(this.endGraceTimer);
    this.endGraceTimer = setTimeout(() => {
      this.endGraceTimer = null;
      if (this.isSpeakingState) {
        this.isSpeakingState = false;
        this.onSpeakEnd();
      }
    }, 320);
  }

  async _drainQueue() {
    if (this.isPlaying) return;
    this.isPlaying = true;
    const generation = this.playbackGeneration;

    try {
      while (this.queue.length > 0 && this.enabled && generation === this.playbackGeneration) {
        this._discardOverduePhrases();
        const item = this.queue.shift();
        this._prefetchQueue();

        let backend = '';
        if (this.provider !== 'system') {
          const blob = await (item.audioPromise || this._fetchGoogleTtsBlob(item.text, item.lang));
          if (generation !== this.playbackGeneration) return;
          if (this._isOverdue(item.phrase)) continue;
          if (blob && this.provider !== 'system') {
            this.startedPhrase = item.phrase;
            const played = await this._playAudioBlob(blob, this._effectiveRate(item.phrase)).catch((error) => {
              console.warn('[LiveVoice] Google audio playback failed:', error?.message);
              return false;
            });
            if (played) backend = 'Google TTS';
          }
        }

        if (generation !== this.playbackGeneration) return;
        if (!backend) {
          this.startedPhrase = item.phrase;
          backend = await this._speakSystem(item, this._effectiveRate(item.phrase), generation);
        }
        if (generation === this.playbackGeneration) {
          this.onPlaybackResult(backend);
          this._scheduleSpeakEnd();
        }
      }
    } finally {
      if (generation === this.playbackGeneration) this.isPlaying = false;
    }
  }

  async _speakSystem({ text, lang }, rate, generation) {
    if (this.speakSystemExternal) {
      this._notifySpeakStart();
      try {
        if (await this.speakSystemExternal(text, lang, rate, this.volume)) return 'Giọng hệ thống';
      } catch (error) {
        console.warn('[LiveVoice] System voice failed:', error?.message);
      }
    }
    if (generation !== this.playbackGeneration) return '';
    return await this._speakWithWebSpeech(text, lang, rate) ? 'Giọng trình duyệt' : '';
  }

  _playAudioBlob(blob, rate) {
    return new Promise((resolve) => {
      const audio = new Audio();
      const objectUrl = URL.createObjectURL(blob);
      audio.src = objectUrl;
      audio.preservesPitch = true;
      audio.playbackRate = rate;
      audio.volume = this.volume;

      this.currentAudio = audio;

      let settled = false;
      let started = false;
      let watchdog;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        audio.onplaying = null;
        audio.ontimeupdate = null;
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.src = '';
        this.currentAudio = null;
        this.finishCurrentAudio = null;
        URL.revokeObjectURL(objectUrl);
        resolve(ok);
      };

      this.finishCurrentAudio = finish;
      watchdog = setTimeout(() => finish(false), PLAYBACK_START_TIMEOUT_MS);
      const watchForStall = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => finish(started), PLAYBACK_STALL_TIMEOUT_MS);
      };
      audio.onplaying = () => {
        started = true;
        watchForStall();
        this._notifySpeakStart();
      };
      audio.ontimeupdate = () => { if (started) watchForStall(); };
      audio.onended = () => finish(true);
      audio.onerror = () => finish(started);
      Promise.resolve().then(() => { if (!settled) return audio.play(); }).catch(() => finish(false));
    });
  }

  _speakWithWebSpeech(text, lang, rate) {
    return new Promise((resolve) => {
      if (typeof globalThis.speechSynthesis === 'undefined') {
        resolve(false);
        return;
      }

      try {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = lang === 'vi' ? 'vi-VN' : lang;
        utterance.rate = Math.min(2.0, Math.max(0.6, rate));
        utterance.volume = this.volume;

        const voices = globalThis.speechSynthesis.getVoices();
        const bestVoice = pickBestSystemVoice(voices, lang);
        if (bestVoice) utterance.voice = bestVoice;

        let settled = false;
        let started = false;
        let watchdog;
        const done = (ok) => {
          if (settled) return;
          settled = true;
          clearTimeout(watchdog);
          this.finishWebSpeech = null;
          resolve(ok);
        };

        const estimatedMs = Math.max(4000, Math.round((text.length / 8) * 1000) + 4000);
        const expire = () => {
          done(started);
          globalThis.speechSynthesis.cancel();
        };
        this.finishWebSpeech = done;
        watchdog = setTimeout(expire, PLAYBACK_START_TIMEOUT_MS);
        utterance.onstart = () => {
          if (settled) return;
          started = true;
          clearTimeout(watchdog);
          watchdog = setTimeout(expire, estimatedMs);
          this._notifySpeakStart();
        };
        utterance.onend = () => done(true);
        utterance.onerror = () => done(started);
        try {
          globalThis.speechSynthesis.speak(utterance);
        } catch {
          done(false);
        }
      } catch {
        resolve(false);
      }
    });
  }
}
