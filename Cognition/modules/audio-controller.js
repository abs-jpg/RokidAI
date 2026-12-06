const SFX_PATHS = {
  correct: '/assets/audio/sfx/correct.wav',
  wrong: '/assets/audio/sfx/wrong.wav',
  tick: '/assets/audio/sfx/tick.wav',
  focus: '/assets/audio/sfx/focus.wav',
};

export const PROMPT_AUDIO = {
  attentionGuide: '/assets/audio/prompts/attention_guide.wav',
  attentionRemember: '/assets/audio/prompts/attention_remember.wav',
  attentionChoose: '/assets/audio/prompts/attention_choose.wav',
  memoryGuide: '/assets/audio/prompts/memory_guide.wav',
  memoryStart: '/assets/audio/prompts/memory_start.wav',
  memoryRecall: '/assets/audio/prompts/memory_recall.wav',
  directionGuide: '/assets/audio/prompts/direction_guide.wav',
  directionCalibrate: '/assets/audio/prompts/direction_calibrate.wav',
  directionLeft: '/assets/audio/prompts/direction_left.wav',
  directionRight: '/assets/audio/prompts/direction_right.wav',
  directionRecenter: '/assets/audio/prompts/direction_recenter.wav',
  songGuide: '/assets/audio/prompts/song_guide.wav',
  songKeywordsIntro: '/assets/audio/prompts/song_keywords_intro.wav',
  songAnswerPrompt: '/assets/audio/prompts/song_answer_prompt.wav',
};

function safeDestroyPlayer(player, isNative) {
  if (!player) return;
  try {
    player.pause?.();
  } catch {}
  try {
    player.stop?.();
  } catch {}
  try {
    if (isNative) {
      player.destroy?.();
    } else if (typeof player.removeAttribute === 'function') {
      player.removeAttribute('src');
      player.load?.();
    }
  } catch {}
}

export function createAudioController(env = globalThis) {
  const soundCache = new Map();
  let destroyed = false;
  let playToken = 0;
  let activeCleanup = null;
  let activeGuardTimer = null;
  let activeGuardResolve = null;
  let preferSoundForWav = false;

  function stopAllSounds() {
    for (const sound of soundCache.values()) {
      try {
        sound.stop?.();
      } catch {}
    }
  }

  function clearActiveGuard() {
    if (activeGuardTimer != null) {
      clearTimeout(activeGuardTimer);
      activeGuardTimer = null;
    }
    if (activeGuardResolve) {
      const resolve = activeGuardResolve;
      activeGuardResolve = null;
      resolve(false);
    }
  }

  function stopAll() {
    playToken += 1;
    clearActiveGuard();
    if (activeCleanup) {
      const cleanup = activeCleanup;
      activeCleanup = null;
      cleanup(true);
    }
    stopAllSounds();
  }

  function getOrCreateSound(kind) {
    if (destroyed) return null;
    const src = SFX_PATHS[kind];
    if (!src) return null;
    if (soundCache.has(kind)) return soundCache.get(kind);
    const SoundCtor = env?.Sound;
    if (typeof SoundCtor !== 'function') return null;
    try {
      const instance = new SoundCtor(src);
      instance.volume = 1;
      soundCache.set(kind, instance);
      return instance;
    } catch {
      return null;
    }
  }

  function playSfx(kind) {
    if (destroyed) return false;
    stopAll();
    const sound = getOrCreateSound(kind);
    if (!sound) return false;
    try {
      sound.play();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 备选通道 1：使用 AIUI 原生 Sound 播放本地 WAV（AIUI 文档显式验证支持本地 .wav），
   * 配合预先测定的精确时长 durationMs 通知状态机播完。
   */
  function playViaSound(src, durationMs, myToken) {
    const SoundCtor = env?.Sound;
    if (typeof SoundCtor !== 'function' || destroyed || myToken !== playToken) {
      return Promise.resolve({ ended: false, aborted: myToken !== playToken, error: 'sound-unavailable' });
    }

    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      let tempSound = null;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer != null) {
          clearTimeout(timer);
          timer = null;
        }
        if (activeCleanup === cleanup) {
          activeCleanup = null;
        }
        if (tempSound) {
          try {
            tempSound.stop?.();
          } catch {}
          try {
            tempSound.destroy?.();
          } catch {}
          tempSound = null;
        }
        resolve(result);
      };

      const cleanup = (aborted) => {
        finish({ ended: false, aborted: Boolean(aborted) });
      };

      activeCleanup = cleanup;

      try {
        tempSound = new SoundCtor(src);
        tempSound.volume = 1;
        tempSound.play();
        const waitMs = Math.max(800, Math.min(12000, Number(durationMs) || 3200)) + 160;
        timer = setTimeout(() => {
          if (myToken !== playToken) return;
          finish({ ended: true, aborted: false, via: 'sound' });
        }, waitMs);
      } catch (err) {
        finish({
          ended: false,
          aborted: false,
          error: String(err?.message || err || 'sound-play-error'),
        });
      }
    });
  }

  /**
   * 备选通道 2：可控 TTS（speechSynthesis.synthesize + SpeechAudioPlayer）
   * 严禁调用 speechSynthesis.speak() 参与状态机控制！
   */
  function playControlledTtsInternal(text, { timeoutMs = 8000 } = {}, myToken) {
    const content = String(text || '').trim();
    if (destroyed || !content || myToken !== playToken) {
      return Promise.resolve({ ended: false, aborted: true });
    }
    const synth = env?.speechSynthesis;
    const UtteranceCtor = env?.SpeechSynthesisUtterance;
    const SpeechPlayerCtor = env?.SpeechAudioPlayer;

    if (
      !synth ||
      typeof synth.synthesize !== 'function' ||
      typeof UtteranceCtor !== 'function' ||
      typeof SpeechPlayerCtor !== 'function'
    ) {
      return Promise.resolve({ ended: false, aborted: false, error: 'tts-unavailable' });
    }

    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      let task = null;
      let speechPlayer = null;
      const controller = typeof env?.AbortController === 'function' ? new env.AbortController() : null;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer != null) {
          clearTimeout(timer);
          timer = null;
        }
        if (activeCleanup === cleanup) {
          activeCleanup = null;
        }
        try {
          controller?.abort();
        } catch {}
        try {
          if (task && task.state === 'running') task.abort?.();
        } catch {}
        try {
          speechPlayer?.stop?.();
          speechPlayer?.destroy?.();
        } catch {}
        task = null;
        speechPlayer = null;
        resolve(result);
      };

      const cleanup = (aborted) => {
        finish({ ended: false, aborted: Boolean(aborted) });
      };

      activeCleanup = cleanup;
      timer = setTimeout(() => {
        if (myToken !== playToken) return;
        finish({ ended: false, aborted: false, error: 'tts-timeout' });
      }, timeoutMs);

      try {
        const utterance = new UtteranceCtor(content);
        const options = { subtitles: 'none' };
        if (controller) options.signal = controller.signal;

        Promise.resolve(synth.synthesize(utterance, options))
          .then((createdTask) => {
            if (settled || myToken !== playToken) {
              try {
                if (createdTask?.state === 'running') createdTask.abort?.();
              } catch {}
              return;
            }
            task = createdTask;
            speechPlayer = new SpeechPlayerCtor(createdTask);

            const innerPlayer = speechPlayer.audioPlayer;
            if (innerPlayer && typeof innerPlayer.onEnded === 'function') {
              innerPlayer.onEnded(() => finish({ ended: true, aborted: false, via: 'tts' }));
            } else if (innerPlayer && typeof innerPlayer.addEventListener === 'function') {
              innerPlayer.addEventListener('ended', () =>
                finish({ ended: true, aborted: false, via: 'tts' })
              );
            }

            if (innerPlayer && typeof innerPlayer.onError === 'function') {
              innerPlayer.onError((err) =>
                finish({ ended: false, aborted: false, error: String(err?.message || 'tts-play-error') })
              );
            }

            if (createdTask.finished && typeof createdTask.finished.then === 'function') {
              createdTask.finished.catch((err) => {
                if (!settled) {
                  finish({ ended: false, aborted: false, error: String(err?.message || 'tts-task-error') });
                }
              });
            }

            speechPlayer.play?.();
          })
          .catch((err) => {
            finish({ ended: false, aborted: false, error: String(err?.message || err || 'tts-error') });
          });
      } catch (err) {
        finish({ ended: false, aborted: false, error: String(err?.message || err || 'tts-init-error') });
      }
    });
  }

  function speakControlled(text, options = {}) {
    if (destroyed || !String(text || '').trim()) {
      return Promise.resolve({ ended: false, aborted: true });
    }
    stopAll();
    const myToken = playToken;
    return playControlledTtsInternal(text, options, myToken);
  }

  /**
   * 播放本地音频文件（三级可靠播放管线）：
   * 1) 首选 AudioPlayer：先注册 onCanplay / onPlay / onEnded / onError，再设置 src，
   *    收到 onCanplay 后调用 play()（严格遵循 Rokid AIUI 真机时序，修复同步 play() 静音问题）。
   * 2) 若 AudioPlayer 报错或加载看门狗超时，自动降级到本地 Sound(src)（按精确时长播放）。
   * 3) 若均不可用且提供了 fallbackText，降级到可控 SpeechAudioPlayer 朗读文本，确保不静音卡死。
   */
  async function playClip(
    src,
    {
      timeoutMs = 14000,
      canplayTimeoutMs = 1200,
      volume = 1,
      durationMs = 0,
      fallbackText = '',
    } = {}
  ) {
    if (destroyed || !src) {
      return { ended: false, aborted: true };
    }
    stopAll();
    const myToken = playToken;

    const AudioPlayerCtor = env?.AudioPlayer;
    const HtmlAudioCtor = env?.Audio;
    const isNative = typeof AudioPlayerCtor === 'function';
    const isWav = /\.wav(?:[?#]|$)/i.test(src);

    if (preferSoundForWav && isWav && typeof env?.Sound === 'function') {
      const fastSound = await playViaSound(src, durationMs, myToken);
      if (fastSound.ended || fastSound.aborted || destroyed || myToken !== playToken) {
        return fastSound;
      }
    }

    const tryPrimaryPlayer = () => {
      if (!isNative && typeof HtmlAudioCtor !== 'function') {
        return Promise.resolve({ ended: false, aborted: false, error: 'audio-player-unavailable' });
      }

      return new Promise((resolve) => {
        let settled = false;
        let playRequested = false;
        let started = false;
        let timer = null;
        let canplayTimer = null;
        let player = null;

        const finish = (result) => {
          if (settled) return;
          settled = true;
          if (timer != null) {
            clearTimeout(timer);
            timer = null;
          }
          if (canplayTimer != null) {
            clearTimeout(canplayTimer);
            canplayTimer = null;
          }
          if (activeCleanup === cleanup) {
            activeCleanup = null;
          }
          safeDestroyPlayer(player, isNative);
          player = null;
          resolve(result);
        };

        const cleanup = (aborted) => {
          finish({ ended: false, aborted: Boolean(aborted) });
        };

        activeCleanup = cleanup;

        const triggerPlay = () => {
          if (settled || playRequested || myToken !== playToken || !player) return;
          playRequested = true;
          if (canplayTimer != null) {
            clearTimeout(canplayTimer);
            canplayTimer = null;
          }
          try {
            const ret = player.play?.();
            if (ret && typeof ret.catch === 'function') {
              ret.catch((err) => {
                if (myToken !== playToken) return;
                finish({
                  ended: false,
                  aborted: false,
                  error: String(err?.message || err || 'play-rejected'),
                });
              });
            }
          } catch (err) {
            finish({
              ended: false,
              aborted: false,
              error: String(err?.message || err || 'play-throw'),
            });
          }
        };

        const handlePlay = () => {
          if (myToken !== playToken) return;
          started = true;
          if (canplayTimer != null) {
            clearTimeout(canplayTimer);
            canplayTimer = null;
          }
        };

        const handleEnded = () => {
          if (myToken !== playToken) return;
          finish({ ended: true, aborted: false, via: 'player' });
        };

        const handleError = (err) => {
          if (myToken !== playToken) return;
          finish({
            ended: false,
            aborted: false,
            error: String(err?.message || err?.errMsg || 'playback-error'),
          });
        };

        try {
          player = isNative ? new AudioPlayerCtor() : new HtmlAudioCtor();
          player.autoplay = false;
          player.loop = false;
          player.volume = volume;

          if (isNative) {
            const hasCanplay = typeof player.onCanplay === 'function';
            if (hasCanplay) player.onCanplay(triggerPlay);
            else if (typeof player.addEventListener === 'function') {
              player.addEventListener('canplay', triggerPlay);
            }

            if (typeof player.onPlay === 'function') player.onPlay(handlePlay);
            else if (typeof player.addEventListener === 'function') {
              player.addEventListener('play', handlePlay);
            }

            if (typeof player.onEnded === 'function') player.onEnded(handleEnded);
            else if (typeof player.addEventListener === 'function') {
              player.addEventListener('ended', handleEnded);
            }

            if (typeof player.onError === 'function') player.onError(handleError);
            else if (typeof player.addEventListener === 'function') {
              player.addEventListener('error', handleError);
            }

            // 严格在全部监听挂载后再赋值 src，确保不漏掉同步/快速 onCanplay
            player.src = src;

            // 若运行时未提供 onCanplay（如轻量 Mock），直接触发播放
            if (!hasCanplay && typeof player.addEventListener !== 'function') {
              triggerPlay();
            } else {
              canplayTimer = setTimeout(() => {
                if (settled || myToken !== playToken) return;
                if (!playRequested) {
                  finish({ ended: false, aborted: false, error: 'canplay-timeout' });
                } else if (!started) {
                  finish({ ended: false, aborted: false, error: 'play-start-timeout' });
                }
              }, canplayTimeoutMs);
            }
          } else {
            player.preload = 'auto';
            player.addEventListener?.('canplay', triggerPlay, { once: true });
            player.addEventListener?.('canplaythrough', triggerPlay, { once: true });
            player.addEventListener?.('playing', handlePlay);
            player.addEventListener?.('ended', handleEnded);
            player.addEventListener?.('error', handleError);
            player.src = src;
            player.load?.();
            canplayTimer = setTimeout(() => {
              if (!settled && myToken === playToken && !playRequested) {
                triggerPlay();
              }
            }, 350);
          }

          const totalWaitMs = Math.max(timeoutMs, (Number(durationMs) || 0) + 4500);
          timer = setTimeout(() => {
            if (myToken !== playToken) return;
            finish({ ended: false, aborted: false, error: 'playback-timeout' });
          }, totalWaitMs);
        } catch (err) {
          finish({
            ended: false,
            aborted: false,
            error: String(err?.message || err || 'playback-init-error'),
          });
        }
      });
    };

    const primaryResult = await tryPrimaryPlayer();
    if (primaryResult.ended || primaryResult.aborted || destroyed || myToken !== playToken) {
      return primaryResult;
    }

    // 备选通道 1：Sound 本地播放（明确支持本地 .wav）
    if (typeof env?.Sound === 'function') {
      const soundRes = await playViaSound(src, durationMs, myToken);
      if (soundRes.ended) {
        if (isWav) preferSoundForWav = true;
        return soundRes;
      }
      if (soundRes.aborted || destroyed || myToken !== playToken) {
        return soundRes;
      }
    }

    // 备选通道 2：可控 TTS 兜底朗读（保证用户不陷入无声等待）
    if (fallbackText) {
      const ttsRes = await playControlledTtsInternal(fallbackText, { timeoutMs }, myToken);
      if (ttsRes.ended || ttsRes.aborted || destroyed || myToken !== playToken) {
        return ttsRes;
      }
    }

    return primaryResult;
  }

  function stopForMic(guardMs = 150) {
    stopAll();
    if (destroyed) return Promise.resolve(false);
    const myToken = playToken;
    return new Promise((resolve) => {
      activeGuardResolve = resolve;
      activeGuardTimer = setTimeout(() => {
        activeGuardTimer = null;
        activeGuardResolve = null;
        resolve(!destroyed && myToken === playToken);
      }, Math.max(0, guardMs));
    });
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopAll();
    for (const sound of soundCache.values()) {
      try {
        sound.destroy?.();
      } catch {}
    }
    soundCache.clear();
  }

  return {
    playSfx,
    playClip,
    speakControlled,
    stopForMic,
    stopAll,
    destroy,
  };
}
