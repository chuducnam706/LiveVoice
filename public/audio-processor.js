/**
 * AudioWorkletProcessor running on the Web Audio rendering thread.
 * Passes stereo tab audio straight through to output (preventing Chrome from
 * ever suspending or optimizing away the node) while tapping mono PCM frames.
 */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // ~2048 frames (~42ms at 48kHz) for snappy VAD & live audio meter
    this._bufferSize = 2048;
    this._buffer = new Float32Array(this._bufferSize);
    this._offset = 0;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];

    if (!input || input.length === 0) return true;

    // Pass all input channels straight through to output unmodified
    if (output) {
      const outChannels = output.length;
      for (let ch = 0; ch < outChannels; ch++) {
        const src = input[ch] || input[0];
        if (src && output[ch]) {
          output[ch].set(src);
        }
      }
    }

    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : null;
    if (!ch0 || ch0.length === 0) return true;

    const len = ch0.length;
    for (let i = 0; i < len; i++) {
      const sample = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      this._buffer[this._offset++] = sample;

      if (this._offset >= this._bufferSize) {
        const chunk = this._buffer;
        this.port.postMessage(
          { type: 'pcm', samples: chunk, sampleRate },
          [chunk.buffer]
        );
        this._buffer = new Float32Array(this._bufferSize);
        this._offset = 0;
      }
    }

    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
