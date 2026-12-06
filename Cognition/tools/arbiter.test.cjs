'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function main() {
  const { normalizeYesNo, createAnswerArbiter } = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'answer-arbiter.js')).href
  );
  const { createSpeechRecognizer, resetCapabilitiesCache } = await import(
    pathToFileURL(path.join(__dirname, '..', 'modules', 'speech-recognizer.js')).href
  );

  // 1. Negation-first normalization ("没有" must NEVER evaluate as true)
  const mustBeFalse = ['没有', '没有啊', '没有。', '木有', '不有', '不是', '没', '无', '这里面没有关键词'];
  for (const sample of mustBeFalse) {
    assert.equal(normalizeYesNo(sample), false, `Expected false for "${sample}"`);
  }

  const mustBeTrue = ['有', '有的', '有啊', '是的', '对', '有！', '嗯，有的。'];
  for (const sample of mustBeTrue) {
    assert.equal(normalizeYesNo(sample), true, `Expected true for "${sample}"`);
  }

  const mustBeNull = ['', '   ', '今天天气很好', '哈哈', '嗯嗯', '听不清'];
  for (const sample of mustBeNull) {
    assert.equal(normalizeYesNo(sample), null, `Expected null for "${sample}"`);
  }

  // Conservative homophone toggle
  assert.equal(normalizeYesNo('又'), null);
  assert.equal(normalizeYesNo('又', { allowHomophones: true }), true);
  assert.equal(normalizeYesNo('油', { allowHomophones: true }), true);
  assert.equal(normalizeYesNo('又是', { allowHomophones: true }), null);

  // 2. Answer arbiter single-winner mutex (voice beats gesture)
  {
    const accepted = [];
    const arbiter = createAnswerArbiter({
      onAccepted: (winner) => accepted.push(winner),
    });

    const first = arbiter.submit({ answer: false, source: 'voice', raw: '没有' }, 1000);
    const second = arbiter.submit({ answer: true, source: 'nod', raw: 'nod' }, 1005);
    const timed = arbiter.lockTimeout(2000);

    assert.equal(first.accepted, true);
    assert.equal(second.accepted, false);
    assert.equal(timed, false);
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].source, 'voice');
    assert.equal(accepted[0].answer, false);
  }

  // 3. Answer arbiter mutex (gesture beats voice, reset reopens)
  {
    const accepted = [];
    const arbiter = createAnswerArbiter({
      onAccepted: (winner) => accepted.push(winner),
    });

    assert.equal(arbiter.submit({ answer: true, source: 'nod', raw: 'nod' }, 100).accepted, true);
    assert.equal(arbiter.submit({ answer: false, source: 'voice', raw: '没有' }, 120).accepted, false);
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0].source, 'nod');

    arbiter.reset();
    assert.equal(arbiter.isLocked(), false);
    assert.equal(arbiter.lockTimeout(500), true);
    assert.equal(arbiter.submit({ answer: true, source: 'voice', raw: '有' }, 510).accepted, false);
  }

  // 4. Speech recognizer streaming fallback (OverconstrainedError -> basic constraints + clean abort)
  {
    resetCapabilitiesCache();
    let getUserMediaCalls = 0;
    let trackStopped = false;
    let writerAborted = false;
    const writtenChunks = [];

    class FakeSession {
      static async getCapabilities() {
        return {
          audioFormats: [{ mimeType: 'audio/ogg;codecs=opus' }],
          interimResults: true,
          phrases: true,
          segmentationModes: ['vad'],
          vadSilenceDuration: { minMs: 300, maxMs: 2000 },
        };
      }
      constructor(opts) {
        this.opts = opts;
        this.audio = {
          getWriter: () => ({
            write: async (chunk) => {
              writtenChunks.push(chunk);
            },
            close: async () => {},
            abort: async () => {
              writerAborted = true;
            },
          }),
        };
      }
    }

    let recorderInstance = null;
    class FakeRecorder {
      static isTypeSupported(mime) {
        return mime === 'audio/ogg;codecs=opus';
      }
      constructor(stream, opts) {
        this.stream = stream;
        this.opts = opts;
        this.state = 'inactive';
        recorderInstance = this;
      }
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }

    const fakeEnv = {
      SpeechRecognitionSession: FakeSession,
      MediaRecorder: FakeRecorder,
      navigator: {
        mediaDevices: {
          getUserMedia: async (constraints) => {
            getUserMediaCalls += 1;
            if (constraints?.audio?.microphoneMode === 'wearer') {
              const err = new Error('mode unsupported');
              err.name = 'OverconstrainedError';
              throw err;
            }
            return {
              getTracks: () => [
                {
                  stop: () => {
                    trackStopped = true;
                  },
                },
              ],
            };
          },
        },
      },
    };

    const recognizer = createSpeechRecognizer(fakeEnv);
    let listeningMode = '';
    const handle = recognizer.startListening({
      onListening: (mode) => {
        listeningMode = mode;
      },
    });

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(getUserMediaCalls, 2);
    assert.equal(listeningMode, 'streaming');

    recorderInstance.ondataavailable?.({ data: { size: 64 } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(writtenChunks.length, 1);

    handle.abort();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(trackStopped, true);
    assert.equal(writerAborted, true);
  }

  // 5. Speech recognizer permission denied triggers graceful degradation callback
  {
    resetCapabilitiesCache();
    let denied = false;
    const fakeEnv = {
      SpeechRecognitionSession: class {
        static async getCapabilities() {
          return { audioFormats: [{ mimeType: 'audio/wav' }] };
        }
      },
      MediaRecorder: class {
        static isTypeSupported() {
          return true;
        }
      },
      navigator: {
        mediaDevices: {
          getUserMedia: async () => {
            const err = new Error('denied');
            err.name = 'NotAllowedError';
            throw err;
          },
        },
      },
    };

    const recognizer = createSpeechRecognizer(fakeEnv);
    recognizer.startListening({
      onPermissionDenied: () => {
        denied = true;
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(denied, true);
  }

  console.log('[PASS] arbiter.test.cjs — all negation-first, mutex lock, and ASR fallback tests passed');
}

main().catch((err) => {
  console.error('[FAIL] arbiter.test.cjs:', err);
  process.exit(1);
});
