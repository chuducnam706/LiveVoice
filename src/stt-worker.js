import { env, pipeline } from '/ort/transformers.min.js';
import { resolveSttModel, WHISPER_LANG_MAP } from './lib/constants.js';
import { cleanTranscript, matchTranscriptOverlap } from './lib/text-utils.js';

// Load ONNX Runtime strictly from the local extension bundle (MV3 CSP compliant).
const runtimeUrl = new URL('/ort/', self.location.origin);
const wasmSettings = env.backends.onnx.wasm;
env.allowLocalModels = false;
env.useBrowserCache = true;
wasmSettings.wasmPaths = runtimeUrl.href;
wasmSettings.proxy = false;
wasmSettings.numThreads = 1;

const MAX_STT_QUEUE = 4;
const MAX_STT_WAIT_MS = 2400;

let transcriber = null;
let loadedSpec = null;
let activeBackend = '';
let isLoading = false;
let isBusy = false;
let audioQueue = [];
let lastTranscript = '';
let lastTranscriptSequence = 0;
let lastTranscriptHasTrailingOverlap = false;
let transcriptSession = 0;
let pendingLoadRequest = null;
let consecutiveErrors = 0;
let runtimeInitialized = false;

async function loadWasmBinary() {
  const response = await fetch(new URL('ort-wasm-simd-threaded.jsep.wasm.gz', runtimeUrl));
  if (!response.ok || !response.body) {
    throw new Error(`Không thể đọc bộ chạy ONNX (${response.status})`);
  }
  const decompressed = response.body.pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(decompressed).arrayBuffer());
}

async function detectWebGpuSupport() {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return false;
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

function buildInferenceOptions(spec, audioLength, sourceLang) {
  const audioSec = Math.max(0.5, audioLength / 16000);
  if (spec.arch === 'moonshine') {
    return {
      max_new_tokens: Math.max(16, Math.min(64, Math.ceil(audioSec * 8))),
      no_repeat_ngram_size: 3,
    };
  }
  return {
    language: WHISPER_LANG_MAP[sourceLang] || 'english',
    task: 'transcribe',
    return_timestamps: false,
    max_new_tokens: Math.max(24, Math.min(80, Math.ceil(audioSec * 10))),
    no_repeat_ngram_size: 3,
  };
}

/**
 * Run a real test inference pass so shader compilation happens upfront AND
 * any WebGPU dtype/kernel incompatibility throws immediately (triggering clean WASM fallback).
 */
async function verifyAndWarmup(pipe, spec, sourceLang) {
  const dummy = new Float32Array(16000); // 1.0s audio buffer
  const opts = buildInferenceOptions(spec, dummy.length, sourceLang);
  opts.max_new_tokens = 4;
  await pipe(dummy, opts);
}

async function loadModel(presetKey, sourceLang) {
  const spec = resolveSttModel(presetKey, sourceLang);

  if (isLoading || isBusy) {
    pendingLoadRequest = { presetKey, sourceLang };
    return;
  }

  if (transcriber && loadedSpec && loadedSpec.id === spec.id) {
    self.postMessage({
      type: 'model-ready',
      modelId: spec.id,
      modelName: spec.shortName,
      backend: `${spec.shortName} · ${activeBackend}`,
    });
    return;
  }

  isLoading = true;
  audioQueue = [];
  lastTranscript = '';
  lastTranscriptSequence = 0;
  consecutiveErrors = 0;

  const fileProgress = new Map();
  const progressCallback = (info) => {
    if (info.status === 'progress' && info.file) {
      fileProgress.set(info.file, {
        loaded: info.loaded || 0,
        total: info.total || 0,
      });
      let loadedSum = 0;
      let totalSum = 0;
      for (const item of fileProgress.values()) {
        loadedSum += item.loaded;
        totalSum += item.total;
      }
      const percent =
        totalSum > 0 ? Math.min(99, Math.round((loadedSum / totalSum) * 100)) : 0;
      self.postMessage({
        type: 'model-progress',
        modelId: spec.id,
        modelName: spec.shortName,
        percent,
        file: info.file,
      });
    } else if (info.status === 'initiate') {
      self.postMessage({
        type: 'model-status',
        modelId: spec.id,
        message: `Đang tải ${spec.shortName}...`,
      });
    }
  };

  try {
    if (transcriber) {
      try {
        await transcriber.dispose?.();
      } catch {
        // ignore
      }
      transcriber = null;
      loadedSpec = null;
    }

    if (!runtimeInitialized) {
      wasmSettings.wasmBinary = await loadWasmBinary();
    }

    const hasWebGpu = await detectWebGpuSupport();
    if (hasWebGpu) {
      try {
        self.postMessage({
          type: 'model-status',
          modelId: spec.id,
          message: `Đang tải ${spec.shortName} (WebGPU)...`,
        });
        // IMPORTANT: encoder_model MUST stay fp32 when paired with q4 decoder_model_merged
        // (fp16 encoder emits float16 tensors which fail against float32-IO q4 decoders!)
        const gpuPipe = await pipeline('automatic-speech-recognition', spec.id, {
          device: 'webgpu',
          dtype: {
            encoder_model: 'fp32',
            decoder_model_merged: 'q4',
          },
          progress_callback: progressCallback,
        });

        self.postMessage({
          type: 'model-status',
          modelId: spec.id,
          message: `Đang kiểm tra WebGPU cho ${spec.shortName}...`,
        });
        await verifyAndWarmup(gpuPipe, spec, sourceLang);

        transcriber = gpuPipe;
        activeBackend = 'WebGPU';
      } catch (gpuErr) {
        console.warn('[LiveVoice] WebGPU failed verification, falling back to WASM:', gpuErr);
        transcriber = null;
      }
    }

    if (!transcriber) {
      self.postMessage({
        type: 'model-status',
        modelId: spec.id,
        message: `Đang tải ${spec.shortName} (CPU WASM)...`,
      });
      const wasmPipe = await pipeline('automatic-speech-recognition', spec.id, {
        device: 'wasm',
        dtype: {
          encoder_model: 'q8',
          decoder_model_merged: 'q8',
        },
        progress_callback: progressCallback,
      });

      self.postMessage({
        type: 'model-status',
        modelId: spec.id,
        message: `Đang kiểm tra WASM cho ${spec.shortName}...`,
      });
      await verifyAndWarmup(wasmPipe, spec, sourceLang);

      transcriber = wasmPipe;
      activeBackend = 'WASM';
    }

    runtimeInitialized = true;
    loadedSpec = spec;
    self.postMessage({
      type: 'model-ready',
      modelId: spec.id,
      modelName: spec.shortName,
      backend: `${spec.shortName} · ${activeBackend}`,
    });
  } catch (err) {
    self.postMessage({
      type: 'error',
      modelId: spec.id,
      error: `Không thể khởi chạy mô hình AI (${spec.shortName}): ${err?.message || String(err)}`,
    });
  } finally {
    delete wasmSettings.wasmBinary;
    isLoading = false;
    resumeProcessing();
  }
}

function resumeProcessing() {
  if (pendingLoadRequest) {
    const next = pendingLoadRequest;
    pendingLoadRequest = null;
    loadModel(next.presetKey, next.sourceLang);
  } else {
    processNext();
  }
}

async function processNext() {
  if (isBusy || isLoading || !transcriber || !loadedSpec || audioQueue.length === 0) return;

  isBusy = true;
  const startedAt = performance.now();
  while (audioQueue.length > 1 && startedAt - audioQueue[0].queuedAt > MAX_STT_WAIT_MS) {
    audioQueue.shift();
  }
  const item = audioQueue.shift();
  const { captureEnd, hasTrailingOverlap, sequence, session } = item;
  let text = '';
  let joinsPrevious = false;

  try {
    const opts = buildInferenceOptions(loadedSpec, item.audio.length, item.sourceLang);
    const result = await transcriber(item.audio, opts);
    if (session !== transcriptSession) return;
    consecutiveErrors = 0;

    const cleaned = cleanTranscript(result?.text);
    const canDeduplicate = item.overlapsPrevious && sequence === lastTranscriptSequence + 1;
    if (canDeduplicate) {
      const overlap = matchTranscriptOverlap(lastTranscript, cleaned);
      text = overlap.text;
      joinsPrevious = lastTranscriptHasTrailingOverlap && overlap.joinsPrevious;
    } else {
      text = cleaned;
    }
    lastTranscript = cleaned;
    lastTranscriptSequence = sequence;
    lastTranscriptHasTrailingOverlap = hasTrailingOverlap;
  } catch (err) {
    if (session !== transcriptSession) return;
    consecutiveErrors++;
    const errMsg = err?.message || String(err);
    console.error('[LiveVoice] STT inference error:', err);
    if (consecutiveErrors >= 2) {
      self.postMessage({
        type: 'error',
        modelId: loadedSpec.id,
        session,
        error: `Lỗi nhận diện giọng nói (${loadedSpec.shortName}): ${errMsg}`,
      });
      audioQueue = [];
    }
  } finally {
    if (session === transcriptSession) {
      self.postMessage({
        type: 'transcript',
        text,
        captureEnd,
        hasTrailingOverlap,
        joinsPrevious,
        sequence,
        session,
        latencyMs: Math.round(performance.now() - startedAt),
      });
    }
    isBusy = false;
    resumeProcessing();
  }
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || !msg.type) return;

  if (msg.type === 'load') {
    await loadModel(msg.modelKey, msg.sourceLang || 'en');
  } else if (msg.type === 'reset') {
    transcriptSession = msg.session;
    audioQueue = [];
    lastTranscript = '';
    lastTranscriptSequence = 0;
    consecutiveErrors = 0;
  } else if (msg.type === 'transcribe') {
    if (!transcriber || !loadedSpec || msg.session !== transcriptSession) return;
    audioQueue.push({ ...msg, queuedAt: performance.now() });
    while (audioQueue.length > MAX_STT_QUEUE) {
      audioQueue.shift();
    }
    processNext();
  }
};
