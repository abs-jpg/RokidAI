const AUDIO_FORMATS = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/wav'];
const MICROPHONE_TIMEOUT = 6000;
const RECORD_LIMIT = 6000;
const RESULT_TIMEOUT = 4000;
const MICROPHONE_RETRY = 350;

export function canRecordVoiceCommand() {
  return typeof SpeechRecognitionSession === 'function' && typeof MediaRecorder === 'function'
    && typeof globalThis.navigator?.mediaDevices?.getUserMedia === 'function';
}

export function finalTranscript(results) {
  return Array.from(results ?? [])
    .filter(result => result && (result.isFinal ?? result[0]?.isFinal) !== false)
    .map(result => result[0]?.transcript?.trim())
    .filter(Boolean).join(' ');
}

export function recordVoiceCommand({ onListening, onRecognizing, onResult, onError }) {
  let active = true;
  let processing = false;
  let timer;
  let stream;
  let recorder;
  let session;
  let writer;
  let heardSpeech = false;
  const chunks = [];

  function stopMicrophone() {
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
  }

  function clearTimer() {
    if (timer != null) clearTimeout(timer);
    timer = null;
  }

  function cancel() {
    active = false;
    clearTimer();
    if (recorder) {
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch { /* The runtime may have already stopped recording. */ }
      recorder = null;
    }
    stopMicrophone();
    if (session) session.onresult = session.onerror = session.onend = null;
    if (writer) {
      const pendingWriter = writer;
      writer = null;
      Promise.resolve().then(() => pendingWriter.abort()).catch(() => {});
    }
  }

  function fail(error) {
    if (!active) return;
    cancel();
    onError(error);
  }

  async function recognize(mimeType) {
    stopMicrophone();
    if (!chunks.length) {
      cancel();
      onResult('');
      return;
    }
    let transcript = '';
    try {
      session = new SpeechRecognitionSession({ lang: 'zh-CN', audio: { mimeType } });
      session.onresult = event => { transcript = finalTranscript(event.results) || transcript; };
      session.onerror = fail;
      session.onend = () => {
        if (!active) return;
        writer = null;
        cancel();
        onResult(transcript);
      };
      writer = session.audio.getWriter();
      for (const chunk of chunks) {
        if (!active) return;
        await writer.write(chunk);
      }
      if (active) await writer.close();
    } catch (error) {
      fail(error);
    }
  }

  function stopRecording() {
    if (!active || processing || recorder.state !== 'recording') return;
    processing = true;
    clearTimer();
    timer = setTimeout(() => fail('timeout'), RESULT_TIMEOUT);
    onRecognizing();
    try {
      recorder.stop();
    } catch (error) {
      fail(error);
    }
  }

  async function openMicrophone() {
    const request = () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
    try {
      return await request();
    } catch (error) {
      if (!active || !['NotReadableError', 'AbortError', 'InvalidStateError'].includes(error?.name)) throw error;
      // The system wake-up handler may still hold the microphone briefly.
      await new Promise(resolve => setTimeout(resolve, MICROPHONE_RETRY));
      if (active) return request();
    }
  }

  async function start() {
    timer = setTimeout(() => fail('timeout'), MICROPHONE_TIMEOUT);
    try {
      const capabilities = await SpeechRecognitionSession.getCapabilities();
      if (!active) return;
      const mimeType = AUDIO_FORMATS.find(candidate => MediaRecorder.isTypeSupported(candidate)
        && capabilities.audioFormats.some(format => format.mimeType.toLowerCase() === candidate));
      if (!mimeType) {
        fail('unsupported-format');
        return;
      }
      stream = await openMicrophone();
      if (!active) {
        stopMicrophone();
        return;
      }
      recorder = new MediaRecorder(stream, { mimeType, vad: { enabled: true, silenceDurationMs: 650 } });
      recorder.ondataavailable = ({ data, voiceActive }) => {
        if (data?.size) chunks.push(data);
        if (voiceActive === true) heardSpeech = true;
        else if (voiceActive === false && heardSpeech) stopRecording();
      };
      recorder.onstop = () => {
        if (processing) void recognize(mimeType);
        else fail('audio-capture');
      };
      recorder.onerror = fail;
      clearTimer();
      timer = setTimeout(stopRecording, RECORD_LIMIT);
      recorder.start(180);
      if (active) onListening();
    } catch (error) {
      fail(error);
    }
  }

  void start();
  return { cancel };
}
