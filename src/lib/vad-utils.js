export const TARGET_SAMPLE_RATE = 16000;

/**
 * Downsample mono PCM Float32Array from `inputRate` to `targetRate` (16kHz)
 * using box-averaging decimation to reduce aliasing.
 */
export function downsampleTo16k(input, inputRate, targetRate = TARGET_SAMPLE_RATE) {
  if (!input || input.length === 0) return new Float32Array(0);
  if (inputRate === targetRate) return new Float32Array(input);

  const ratio = inputRate / targetRate;
  const outputLength = Math.floor(input.length / ratio);
  if (outputLength <= 0) return new Float32Array(0);

  const output = new Float32Array(outputLength);
  let offsetResult = 0;
  let offsetBuffer = 0;

  while (offsetResult < outputLength) {
    const nextOffsetBuffer = Math.min(Math.round((offsetResult + 1) * ratio), input.length);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += input[i];
      count++;
    }
    output[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }

  return output;
}

/**
 * Compute Root Mean Square (RMS) energy of an audio frame.
 */
export function computeRms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / samples.length);
}

/**
 * Automatic Gain Control (AGC) normalization before feeding audio into Moonshine/Whisper.
 * Boosts quiet tab audio (e.g., YouTube slider at 30%) to clear studio level (~0.11 RMS)
 * while capping gain and soft-limiting peaks to prevent clipping distortion.
 */
export function normalizeAudioForStt(samples, targetRms = 0.11, maxGain = 18) {
  if (!samples || samples.length === 0) return new Float32Array(0);
  const rms = computeRms(samples);
  if (rms < 1e-5) return new Float32Array(samples);

  const gain = Math.min(maxGain, Math.max(0.5, targetRms / rms));
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] * gain;
    // Soft clip above 0.95 to avoid harsh clipping artifacts
    if (v > 0.95) {
      out[i] = 0.95 + 0.04 * Math.tanh((v - 0.95) * 5);
    } else if (v < -0.95) {
      out[i] = -0.95 + 0.04 * Math.tanh((v + 0.95) * 5);
    } else {
      out[i] = v;
    }
  }
  return out;
}

/**
 * Adaptive voice activity detection at 16 kHz. Prefer pauses or energy dips,
 * and overlap audio across forced cuts so recognition can recover boundary words.
 */
export class VadChunker {
  constructor(options = {}) {
    this.sampleRate = options.sampleRate ?? TARGET_SAMPLE_RATE;
    this.baseSpeechThreshold = options.speechThreshold ?? 0.002;
    this.minSpeechSec = options.minSpeechSec ?? 0.9;
    this.minEmitSpeechSec = options.minEmitSpeechSec ?? 0.22;
    this.silencePauseSec = options.silencePauseSec ?? 0.32;
    this.softMaxSpeechSec = options.softMaxSpeechSec ?? 2.4;
    this.dipCutSec = options.dipCutSec ?? 0.11;
    this.maxSpeechSec = options.maxSpeechSec ?? 4;
    this.preRollSec = options.preRollSec ?? 0.25;
    this.overlapSec = options.overlapSec ?? 0.55;

    this.noiseFloor = 0.001;
    this.recentSpeechRms = 0.02;
    this.reset();
  }

  reset() {
    this.inSpeech = false;
    this.overlapsPrevious = false;
    this.speechSamples = 0;
    this.silenceSamples = 0;
    this.dipSamples = 0;
    this.preRollBuffers = [];
    this.preRollLength = 0;
    this.speechBuffers = [];
    this.speechTotalLength = 0;
  }

  /**
   * Feed a 16 kHz mono Float32Array frame.
   * @returns {{chunks: {audio: Float32Array, overlapsPrevious: boolean, hasTrailingOverlap: boolean}[], rms: number, isVoice: boolean}}
   */
  pushWithStats(frame) {
    if (!frame || frame.length === 0) {
      return { chunks: [], rms: 0, isVoice: false };
    }

    const emitted = [];
    const rms = computeRms(frame);

    // Slowly track background noise floor (descends quickly, rises very slowly)
    if (rms < this.noiseFloor) {
      this.noiseFloor = this.noiseFloor * 0.85 + rms * 0.15;
    } else if (!this.inSpeech) {
      this.noiseFloor = Math.min(0.015, this.noiseFloor * 0.992 + rms * 0.008);
    }

    const dynamicThreshold = Math.max(
      this.baseSpeechThreshold,
      Math.min(0.012, this.noiseFloor * 1.75)
    );
    const isVoice = rms >= dynamicThreshold;

    const preRollMax = Math.round(this.preRollSec * this.sampleRate);
    const minSpeechSamples = Math.round(this.minSpeechSec * this.sampleRate);
    const minEmitSamples = Math.round(this.minEmitSpeechSec * this.sampleRate);
    const silencePauseSamples = Math.round(this.silencePauseSec * this.sampleRate);
    const softMaxSamples = Math.round(this.softMaxSpeechSec * this.sampleRate);
    const dipCutSamples = Math.round(this.dipCutSec * this.sampleRate);
    const maxSpeechSamples = Math.round(this.maxSpeechSec * this.sampleRate);

    if (!this.inSpeech) {
      if (isVoice) {
        this.inSpeech = true;
        this.speechSamples = frame.length;
        this.silenceSamples = 0;
        this.dipSamples = 0;
        this.recentSpeechRms = Math.max(rms, dynamicThreshold);
        this.speechBuffers = [...this.preRollBuffers, frame];
        this.speechTotalLength = this.preRollLength + frame.length;
        this.preRollBuffers = [];
        this.preRollLength = 0;
      } else {
        this.preRollBuffers.push(frame);
        this.preRollLength += frame.length;
        while (this.preRollLength > preRollMax && this.preRollBuffers.length > 1) {
          const removed = this.preRollBuffers.shift();
          this.preRollLength -= removed.length;
        }
      }
      return { chunks: emitted, rms, isVoice };
    }

    // Currently inside a speech segment
    this.speechBuffers.push(frame);
    this.speechTotalLength += frame.length;

    if (isVoice) {
      this.speechSamples += frame.length;
      this.silenceSamples = 0;
      this.recentSpeechRms = this.recentSpeechRms * 0.9 + rms * 0.1;

      // Track brief energy dips (natural word/clause boundary even over background music)
      if (rms < this.recentSpeechRms * 0.52) {
        this.dipSamples += frame.length;
      } else {
        this.dipSamples = 0;
      }
    } else {
      this.silenceSamples += frame.length;
      this.dipSamples += frame.length;
    }

    // Case 1: Natural silence pause
    if (this.silenceSamples >= silencePauseSamples) {
      if (this.speechSamples >= minEmitSamples) {
        emitted.push(this._emitChunk(false));
      } else {
        this.reset();
      }
      return { chunks: emitted, rms, isVoice };
    }

    // Case 2: Past softMaxSpeechSec and hit a brief vocal dip — clean phrase boundary!
    if (
      this.speechTotalLength >= softMaxSamples &&
      this.speechSamples >= minSpeechSamples &&
      this.dipSamples >= dipCutSamples
    ) {
      emitted.push(this._emitChunk(true));
      return { chunks: emitted, rms, isVoice };
    }

    // Case 3: Hard max window cap so latency never balloons during continuous rapid speech
    if (this.speechTotalLength >= maxSpeechSamples && this.speechSamples >= minEmitSamples) {
      emitted.push(this._emitChunk(true));
      return { chunks: emitted, rms, isVoice };
    }

    return { chunks: emitted, rms, isVoice };
  }

  /**
   * Backward-compatible helper returning only emitted chunks.
   */
  push(frame) {
    return this.pushWithStats(frame).chunks.map(({ audio }) => audio);
  }

  flush() {
    const minEmitSamples = Math.round(this.minEmitSpeechSec * this.sampleRate);
    if (this.inSpeech && this.speechSamples >= minEmitSamples) {
      return this._emitChunk(false).audio;
    }
    this.reset();
    return null;
  }

  _emitChunk(keepOverlap) {
    const overlapsPrevious = this.overlapsPrevious;
    const merged = new Float32Array(this.speechTotalLength);
    let offset = 0;
    for (const buf of this.speechBuffers) {
      merged.set(buf, offset);
      offset += buf.length;
    }

    if (keepOverlap) {
      const overlapSamples = Math.min(
        Math.round(this.overlapSec * this.sampleRate),
        merged.length
      );
      const tail = merged.slice(merged.length - overlapSamples);
      this.overlapsPrevious = overlapSamples > 0;
      this.inSpeech = true;
      this.speechBuffers = [tail];
      this.speechTotalLength = tail.length;
      this.speechSamples = 0;
      this.silenceSamples = 0;
      this.dipSamples = 0;
    } else {
      this.reset();
    }

    return { audio: normalizeAudioForStt(merged), overlapsPrevious, hasTrailingOverlap: keepOverlap };
  }
}
