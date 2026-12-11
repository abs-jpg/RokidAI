// 听辨板块语音识别模块：
// 首选 SpeechRecognitionSession + MediaRecorder + getUserMedia(wearer) 流式管线，
// 不可用时平滑降级 SpeechRecognition，拒权或硬件异常时通知页面无缝降级头部动作。

const PREFERRED_FORMATS = [
  'audio/ogg;codecs=opus',
  'audio/wav',
  'audio/webm;codecs=opus',
  'audio/webm',
];

const HOTWORDS = [
  { phrase: '有', boost: 5 },
  { phrase: '没有', boost: 5 },
];

const TARGET_VAD_SILENCE_MS = 650;
const MIC_RETRY_DELAY_MS = 300;
const RECORDER_TIMESLICE_MS = 180;
const MAX_PENDING_WRITES = 16;

let cachedCapabilitiesPromise = null;

function isPermissionDeniedError(error) {
  const code = String(error?.name || error?.error || error || '').toLowerCase();
  return (
    code.includes('notallowed') ||
    code.includes('not-allowed') ||
    code.includes('permission') ||
    code.includes('securityerror')
  );
}

function isRetryableMicBusyError(error) {
  const name = String(error?.name || '');
  return (
    name === 'NotReadableError' ||
    name === 'AbortError' ||
    name === 'InvalidStateError'
  );
}

function isOverconstrainedError(error) {
  const name = String(error?.name || '');
  return name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError';
}

function extractTranscripts(event) {
  const results = event?.results;
  if (!results) return { finalTexts: [], interimTexts: [] };

  const finalTexts = [];
  const interimTexts = [];
  const startIdx = typeof event?.resultIndex === 'number' ? event.resultIndex : 0;

  for (let i = startIdx; i < results.length; i += 1) {
    const item = results[i];
    if (!item) continue;
    const isFinal = (item.isFinal ?? item[0]?.isFinal) !== false;
    const transcript = String(item[0]?.transcript || '').trim();
    if (!transcript) continue;
    if (isFinal) finalTexts.push(transcript);
    else interimTexts.push(transcript);
  }

  return { finalTexts, interimTexts };
}

export function resetCapabilitiesCache() {
  cachedCapabilitiesPromise = null;
}

export async function getCachedAsrCapabilities(env = globalThis) {
  const SessionCtor = env?.SpeechRecognitionSession;
  if (typeof SessionCtor !== 'function' || typeof SessionCtor.getCapabilities !== 'function') {
    return null;
  }
  if (!cachedCapabilitiesPromise) {
    cachedCapabilitiesPromise = Promise.resolve()
      .then(() => SessionCtor.getCapabilities())
      .catch((error) => {
        cachedCapabilitiesPromise = null;
        throw error;
      });
  }
  return cachedCapabilitiesPromise;
}

export function selectSupportedMimeType(capabilities, env = globalThis) {
  const RecorderCtor = env?.MediaRecorder;
  if (typeof RecorderCtor !== 'function' || typeof RecorderCtor.isTypeSupported !== 'function') {
    return null;
  }
  const formats = Array.isArray(capabilities?.audioFormats) ? capabilities.audioFormats : [];
  const capabilitySet = new Set(
    formats
      .map((entry) => String(entry?.mimeType || entry || '').toLowerCase())
      .filter(Boolean)
  );
  if (capabilitySet.size === 0) return null;

  for (const candidate of PREFERRED_FORMATS) {
    if (capabilitySet.has(candidate) && RecorderCtor.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  for (const format of capabilitySet) {
    if (RecorderCtor.isTypeSupported(format)) {
      return format;
    }
  }
  return null;
}

function buildSessionOptions(capabilities, mimeType) {
  const options = {
    lang: 'zh-CN',
    interimResults: Boolean(capabilities?.interimResults),
    maxAlternatives: 1,
    audio: { mimeType },
  };

  if (capabilities?.phrases) {
    options.phrases = HOTWORDS;
  }

  const modes = Array.isArray(capabilities?.segmentationModes)
    ? capabilities.segmentationModes
    : [];
  if (modes.includes('vad')) {
    const vadCap = capabilities?.vadSilenceDuration;
    if (vadCap && typeof vadCap.minMs === 'number' && typeof vadCap.maxMs === 'number') {
      const clampedMs = Math.max(
        vadCap.minMs,
        Math.min(vadCap.maxMs, Math.round(TARGET_VAD_SILENCE_MS))
      );
      options.segmentation = { mode: 'vad', silenceDurationMs: clampedMs };
    } else {
      options.segmentation = 'vad';
    }
  }

  return options;
}

export function createSpeechRecognizer(env = globalThis) {
  let activeHandle = null;

  async function requestWearerMicrophone(isStillActive) {
    const mediaDevices = env?.navigator?.mediaDevices;
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      const err = new Error('getUserMedia unavailable');
      err.name = 'NotSupportedError';
      throw err;
    }

    const requestWithFallback = async () => {
      try {
        return await mediaDevices.getUserMedia({
          audio: {
            captureSource: 'microphone',
            microphoneMode: 'wearer',
            echoCancellation: true,
          },
        });
      } catch (error) {
        if (!isOverconstrainedError(error)) throw error;
        // 某些设备不支持 captureSource / microphoneMode 约束时回退到基础回声消除约束
        return await mediaDevices.getUserMedia({
          audio: { echoCancellation: true },
        });
      }
    };

    try {
      return await requestWithFallback();
    } catch (error) {
      if (!isStillActive() || !isRetryableMicBusyError(error)) {
        throw error;
      }
      // 音频播完刚切开麦可能遇到硬件短暂占用，退避 300ms 重试一次
      await new Promise((resolve) => setTimeout(resolve, MIC_RETRY_DELAY_MS));
      if (!isStillActive()) return null;
      return await requestWithFallback();
    }
  }

  async function probeAvailability() {
    const hasStreamingApis =
      typeof env?.SpeechRecognitionSession === 'function' &&
      typeof env?.MediaRecorder === 'function' &&
      typeof env?.navigator?.mediaDevices?.getUserMedia === 'function';

    if (hasStreamingApis) {
      try {
        const capabilities = await getCachedAsrCapabilities(env);
        const mimeType = selectSupportedMimeType(capabilities, env);
        if (mimeType) {
          return { available: true, mode: 'streaming', mimeType };
        }
      } catch (error) {
        if (isPermissionDeniedError(error)) {
          return { available: false, permissionDenied: true, mode: 'none' };
        }
      }
    }

    if (typeof env?.SpeechRecognition === 'function') {
      return { available: true, mode: 'legacy' };
    }

    return { available: false, permissionDenied: false, mode: 'none' };
  }

  function abort() {
    if (activeHandle) {
      const handle = activeHandle;
      activeHandle = null;
      handle.abort();
    }
  }

  function stop() {
    if (activeHandle) {
      const handle = activeHandle;
      activeHandle = null;
      handle.stop();
    }
  }

  function startLegacyRecognition({ onListening, onTranscript, onPermissionDenied, onError }) {
    const RecCtor = env?.SpeechRecognition;
    if (typeof RecCtor !== 'function') {
      onError?.('speech-unavailable');
      return { stop: () => {}, abort: () => {} };
    }

    let closed = false;
    let recognition = null;

    const cleanup = (isAbort) => {
      if (closed) return;
      closed = true;
      if (recognition) {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        recognition.onaudiostart = null;
        try {
          if (isAbort) recognition.abort?.();
          else recognition.stop?.();
        } catch {}
        recognition = null;
      }
    };

    try {
      recognition = new RecCtor();
      recognition.lang = 'zh-CN';
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onaudiostart = () => {
        if (!closed) onListening?.('legacy');
      };

      recognition.onresult = (event) => {
        if (closed) return;
        const { finalTexts, interimTexts } = extractTranscripts(event);
        for (const text of finalTexts) {
          onTranscript?.(text, true);
        }
        for (const text of interimTexts) {
          onTranscript?.(text, false);
        }
      };

      recognition.onerror = (event) => {
        if (closed) return;
        cleanup(true);
        if (isPermissionDeniedError(event)) {
          onPermissionDenied?.(event);
        } else {
          onError?.(event?.error || event?.message || 'legacy-asr-error');
        }
      };

      recognition.onend = () => {
        cleanup(false);
      };

      recognition.start();
    } catch (error) {
      cleanup(true);
      if (isPermissionDeniedError(error)) {
        onPermissionDenied?.(error);
      } else {
        onError?.(error?.message || 'legacy-asr-start-error');
      }
    }

    return {
      stop: () => cleanup(false),
      abort: () => cleanup(true),
    };
  }

  function startListening({
    onListening,
    onTranscript,
    onPermissionDenied,
    onUnavailable,
    onError,
  } = {}) {
    abort();

    let closed = false;
    let stopping = false;
    let stream = null;
    let recorder = null;
    let session = null;
    let writer = null;
    let legacyHandle = null;
    let writeQueue = Promise.resolve();
    let pendingWrites = 0;

    const releaseTracks = () => {
      if (!stream) return;
      try {
        stream.getTracks?.().forEach((track) => {
          try {
            track.stop?.();
          } catch {}
        });
      } catch {}
      stream = null;
    };

    const teardown = (isAbort) => {
      if (closed) return;
      closed = true;

      if (legacyHandle) {
        const lh = legacyHandle;
        legacyHandle = null;
        if (isAbort) lh.abort();
        else lh.stop();
      }

      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onerror = null;
        recorder.onstop = null;
        try {
          if (recorder.state !== 'inactive') recorder.stop();
        } catch {}
        recorder = null;
      }

      releaseTracks();

      if (session) {
        session.onresult = null;
        session.onerror = null;
        session.onend = null;
        session = null;
      }

      if (writer) {
        const w = writer;
        writer = null;
        if (isAbort) {
          Promise.resolve()
            .then(() => w.abort?.())
            .catch(() => {});
        } else {
          writeQueue
            .then(() => w.close?.())
            .catch(() => {});
        }
      }
    };

    const gracefulStop = () => {
      if (closed || stopping) return;
      stopping = true;
      if (legacyHandle) {
        teardown(false);
        return;
      }
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          teardown(true);
        }
      } else {
        teardown(false);
      }
    };

    const handle = {
      stop: gracefulStop,
      abort: () => teardown(true),
    };
    activeHandle = handle;

    const fallbackToLegacyOrFail = (reason) => {
      if (closed) return;
      if (typeof env?.SpeechRecognition === 'function') {
        legacyHandle = startLegacyRecognition({
          onListening,
          onTranscript,
          onPermissionDenied: (err) => {
            teardown(true);
            onPermissionDenied?.(err);
          },
          onError: (err) => {
            teardown(true);
            onUnavailable?.(err);
          },
        });
        return;
      }
      teardown(true);
      onUnavailable?.(reason);
    };

    const startStreaming = async () => {
      const canStream =
        typeof env?.SpeechRecognitionSession === 'function' &&
        typeof env?.MediaRecorder === 'function' &&
        typeof env?.navigator?.mediaDevices?.getUserMedia === 'function';

      if (!canStream) {
        fallbackToLegacyOrFail('streaming-apis-missing');
        return;
      }

      let capabilities = null;
      let mimeType = null;
      try {
        capabilities = await getCachedAsrCapabilities(env);
        if (closed) return;
        mimeType = selectSupportedMimeType(capabilities, env);
      } catch (error) {
        if (closed) return;
        if (isPermissionDeniedError(error)) {
          teardown(true);
          onPermissionDenied?.(error);
          return;
        }
        fallbackToLegacyOrFail('capabilities-failed');
        return;
      }

      if (!mimeType) {
        fallbackToLegacyOrFail('no-supported-audio-format');
        return;
      }

      try {
        stream = await requestWearerMicrophone(() => !closed);
        if (closed || !stream) {
          releaseTracks();
          return;
        }
      } catch (error) {
        if (closed) return;
        teardown(true);
        if (isPermissionDeniedError(error)) {
          onPermissionDenied?.(error);
        } else {
          onUnavailable?.(String(error?.name || error?.message || 'mic-open-failed'));
        }
        return;
      }

      try {
        const sessionOptions = buildSessionOptions(capabilities, mimeType);
        session = new env.SpeechRecognitionSession(sessionOptions);
        session.onresult = (event) => {
          if (closed) return;
          const { finalTexts, interimTexts } = extractTranscripts(event);
          for (const text of finalTexts) {
            onTranscript?.(text, true);
          }
          for (const text of interimTexts) {
            onTranscript?.(text, false);
          }
        };
        session.onerror = (event) => {
          if (closed) return;
          teardown(true);
          onError?.(event?.error || event?.message || 'asr-session-error');
        };
        session.onend = () => {
          if (!closed) {
            teardown(false);
          }
        };

        writer = session.audio.getWriter();
        recorder = new env.MediaRecorder(stream, { mimeType });

        recorder.ondataavailable = ({ data }) => {
          if (closed || !data || !data.size || !writer) return;
          if (pendingWrites >= MAX_PENDING_WRITES) {
            teardown(true);
            onError?.('asr-backpressure');
            return;
          }
          pendingWrites += 1;
          const currentWriter = writer;
          writeQueue = writeQueue
            .then(() => {
              if (closed || !currentWriter) return undefined;
              return currentWriter.write(data);
            })
            .catch((err) => {
              if (!closed) {
                teardown(true);
                onError?.(String(err?.message || 'asr-write-failed'));
              }
            })
            .finally(() => {
              pendingWrites -= 1;
            });
        };

        recorder.onstop = () => {
          releaseTracks();
          if (closed) return;
          if (stopping && writer) {
            const currentWriter = writer;
            writer = null;
            writeQueue
              .then(() => currentWriter.close?.())
              .catch(() => {});
          }
        };

        recorder.onerror = (event) => {
          if (closed) return;
          teardown(true);
          onError?.(event?.error || 'recorder-error');
        };

        recorder.start(RECORDER_TIMESLICE_MS);
        onListening?.('streaming');
      } catch (error) {
        if (closed) return;
        teardown(true);
        if (isPermissionDeniedError(error)) {
          onPermissionDenied?.(error);
        } else {
          onError?.(String(error?.message || error || 'streaming-start-failed'));
        }
      }
    };

    void startStreaming();
    return handle;
  }

  return {
    probeAvailability,
    startListening,
    stop,
    abort,
  };
}
