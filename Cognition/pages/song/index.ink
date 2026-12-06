<script def>
{
  "navigationBarTitleText": "听辨训练",
  "description": "逐句听歌判断是否包含目标关键词，支持语音“有/没有”、点头/摇头及镜腿滑动选择三通道互斥作答。"
}
</script>

<script setup>
import wx from 'wx';
import { createAnswerArbiter, normalizeYesNo } from '../../modules/answer-arbiter.js';
import { createAudioController, PROMPT_AUDIO } from '../../modules/audio-controller.js';
import { selectSongByRotation, SONG_GUIDE_ITEMS } from '../../modules/data/song-library.js';
import { createHeadGestureSession } from '../../modules/gesture-recognizer.js';
import {
  consumeEvent,
  createConfirmGuard,
  createDoubleTapBackGuard,
  createNavGuard,
  getNavDirection,
  isConfirmKey,
  isGlobalHookKey,
  isReturnKey,
  isSuppressedEcho,
  safeNavigateBack,
} from '../../modules/input-guard.js';
import { createTrainingSession } from '../../modules/session-state.js';
import { createSpeechRecognizer } from '../../modules/speech-recognizer.js';

const KEYWORDS_SHOW_MS = 3800;
const MIC_GAP_MS = 150;
const ANSWER_WINDOW_MS = 7500;
const ASR_FLUSH_MS = 6700;
const FEEDBACK_HOLD_MS = 2200;
const COUNTDOWN_TICK_MS = 100;

export default {
  data: {
    phase: 'intro', // 'intro' | 'guide' | 'playing' | 'result'
    introFocusIndex: 0, // 0: 开始训练, 1: 玩法说明, 2: 返回首页
    guideFocusIndex: 0, // 0: 开始训练, 1: 返回入口
    guideItems: SONG_GUIDE_ITEMS,
    guideAudioHint: '',

    songTitle: '',
    keywordsList: [],
    keywordsText: '',
    lineNumber: 1,
    totalCount: 4,
    correctCount: 0,
    accuracyPercent: 0,

    stage: 'show_keywords', // 'show_keywords' | 'listen' | 'gap' | 'answer_window' | 'feedback'
    remainingSecText: '7.5s',
    progressPercent: 100,

    // 各子阶段始终可用的镜腿焦点
    keywordFocusIndex: 0, // 0: 立即开听, 1: 退出训练
    answerFocusIndex: 0, // 0: 有, 1: 没有, 2: 退出训练
    pauseFocusIndex: 0, // 0: 重听本句, 1: 退出训练

    voiceAvailable: true,
    gestureAvailable: true,
    channelStatusText: '',
    channelWarn: false,

    // 仅在 feedback 阶段填充歌词原文，播放期间严禁下发明文歌词
    feedbackLyricText: '',
    feedbackHighlightStart: 0,
    feedbackHighlightLength: 0,
    feedbackHasKeyword: false,
    feedbackCorrect: false,
    feedbackText: '',
    feedbackSourceText: '',

    pausedByHide: false,
    footerHint: '记住目标关键词 · 单击镜腿立即开听',
  },

  onLoad() {
    this.navigating = false;
    this.unloaded = false;
    this.visible = false;
    this.runGeneration = 0;
    this.timers = new Set();
    this.countdownInterval = null;
    this.navGuard = createNavGuard(180);
    this.confirmGuard = createConfirmGuard(280);
    this.doubleTapBack = createDoubleTapBackGuard();
    this.audio = createAudioController();
    this.speech = createSpeechRecognizer();
    this.gestureSession = null;
    this.arbiter = createAnswerArbiter({
      onAccepted: (winner) => {
        this.onAnswerLocked(winner);
      },
    });
    this.currentSong = null;
    this.session = createTrainingSession({
      gameId: 'song',
      totalCount: 4,
      initialPhase: 'intro',
    });
    this.activeAnswerGen = -1;
  },

  onShow() {
    this.visible = true;
    this.navigating = false;
    this.navGuard?.reset();
    if (this.data.phase === 'playing' && this.data.pausedByHide) {
      this.setData({
        pauseFocusIndex: 0,
        footerHint: '前后滑镜腿切按钮 · 单击镜腿确认',
      });
    }
  },

  onReady() {
    this.readyPresented = true;
  },

  onHide() {
    this.visible = false;
    const wasPlaying = this.data.phase === 'playing';
    this.cancelRuntimeWork();
    if (wasPlaying) {
      this.setData({
        pausedByHide: true,
        pauseFocusIndex: 0,
        footerHint: '前后滑镜腿切按钮 · 单击镜腿确认',
      });
    } else if (this.data.phase === 'guide') {
      this.setData({ guideAudioHint: '' });
    }
  },

  onUnload() {
    this.unloaded = true;
    this.visible = false;
    this.cancelRuntimeWork();
    this.audio?.destroy();
    this.audio = null;
    this.speech = null;
  },

  scheduleTimer(fn, delayMs) {
    const id = setTimeout(() => {
      this.timers.delete(id);
      if (this.unloaded) return;
      fn();
    }, delayMs);
    this.timers.add(id);
    return id;
  },

  clearAllTimers() {
    for (const id of this.timers) {
      clearTimeout(id);
    }
    this.timers.clear();
    if (this.countdownInterval != null) {
      clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }
  },

  stopAnswerChannels() {
    if (this.countdownInterval != null) {
      clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }
    try {
      this.speech?.abort();
    } catch {}
    if (this.gestureSession) {
      try {
        this.gestureSession.stop();
      } catch {}
      this.gestureSession = null;
    }
  },

  cancelRuntimeWork() {
    this.runGeneration += 1;
    this.clearAllTimers();
    this.stopAnswerChannels();
    this.audio?.stopAll();
    this.arbiter?.reset();
  },

  onKeyDown(event) {
    if (isReturnKey(event) && isSuppressedEcho(event)) {
      consumeEvent(event);
      return;
    }
    if (isGlobalHookKey(event) && !isSuppressedEcho(event)) {
      if (this.doubleTapBack.recordTap()) {
        consumeEvent(event);
        this.handleBackAction();
      }
    }
  },

  onKeyUp(event) {
    if (event?.repeat || isSuppressedEcho(event)) {
      consumeEvent(event);
      return;
    }

    if (isReturnKey(event)) {
      consumeEvent(event);
      this.handleBackAction();
      return;
    }

    const dir = getNavDirection(event);
    if (dir !== 0) {
      consumeEvent(event);
      if (!this.navGuard.canAccept()) return;
      this.handleDirectionSwipe(dir);
      return;
    }

    if (isConfirmKey(event)) {
      consumeEvent(event);
      if (!this.confirmGuard.canAccept()) return;
      this.handleConfirmAction();
    }
  },

  handleDirectionSwipe(delta) {
    const { phase, stage, pausedByHide } = this.data;
    if (phase === 'intro') {
      const next = (this.data.introFocusIndex + delta + 3) % 3;
      this.setData({ introFocusIndex: next });
      return;
    }
    if (phase === 'guide') {
      const next = (this.data.guideFocusIndex + delta + 2) % 2;
      this.setData({ guideFocusIndex: next });
      return;
    }
    if (phase === 'playing' && pausedByHide) {
      const next = (this.data.pauseFocusIndex + delta + 2) % 2;
      this.setData({ pauseFocusIndex: next });
      return;
    }
    if (phase === 'playing' && stage === 'show_keywords') {
      const next = (this.data.keywordFocusIndex + delta + 2) % 2;
      this.setData({ keywordFocusIndex: next });
      return;
    }
    if (phase === 'playing' && stage === 'answer_window') {
      // 始终可用镜腿操控兜底：0=有, 1=没有, 2=退出训练
      const next = (this.data.answerFocusIndex + delta + 3) % 3;
      this.setData({ answerFocusIndex: next });
    }
  },

  handleConfirmAction() {
    const {
      phase,
      introFocusIndex,
      guideFocusIndex,
      keywordFocusIndex,
      answerFocusIndex,
      pauseFocusIndex,
      stage,
      pausedByHide,
    } = this.data;

    if (phase === 'intro') {
      if (introFocusIndex === 0) this.startGame();
      else if (introFocusIndex === 1) this.openGuide();
      else this.exitToHome();
      return;
    }
    if (phase === 'guide') {
      if (guideFocusIndex === 0) this.startGame();
      else this.closeGuide();
      return;
    }
    if (phase === 'result') {
      this.exitToHome();
      return;
    }
    if (phase === 'playing') {
      if (pausedByHide) {
        if (pauseFocusIndex === 0) {
          this.setData({ pausedByHide: false });
          void this.playCurrentLine(this.runGeneration);
        } else {
          this.returnToIntro();
        }
        return;
      }
      if (stage === 'show_keywords') {
        if (keywordFocusIndex === 0) this.beginLinesAfterKeywords();
        else this.returnToIntro();
        return;
      }
      if (stage === 'answer_window') {
        if (answerFocusIndex === 2) {
          this.returnToIntro();
          return;
        }
        const answer = answerFocusIndex === 0;
        this.arbiter.submit({
          answer,
          source: 'temple',
          raw: answer ? '镜腿选择(有)' : '镜腿选择(没有)',
        });
        return;
      }
      if (stage === 'listen' || stage === 'gap') {
        // 听歌阶段单击镜腿可直接退出回入口
        this.returnToIntro();
      }
    }
  },

  handleBackAction() {
    const { phase } = this.data;
    if (phase === 'guide') {
      this.closeGuide();
      return;
    }
    if (phase === 'playing') {
      this.returnToIntro();
      return;
    }
    this.exitToHome();
  },

  returnToIntro() {
    this.cancelRuntimeWork();
    this.session.reset(this.currentSong ? this.currentSong.lines.length : 4, 'intro');
    this.setData({
      phase: 'intro',
      introFocusIndex: 0,
      pausedByHide: false,
      feedbackLyricText: '',
      guideAudioHint: '',
    });
  },

  onTapIntroStart() {
    if (!this.confirmGuard.canAccept()) return;
    this.startGame();
  },

  onTapIntroGuide() {
    if (!this.confirmGuard.canAccept()) return;
    this.openGuide();
  },

  onTapIntroExit() {
    if (!this.confirmGuard.canAccept()) return;
    this.exitToHome();
  },

  onTapGuideBack() {
    if (!this.confirmGuard.canAccept()) return;
    this.closeGuide();
  },

  onTapMidExit() {
    if (!this.confirmGuard.canAccept()) return;
    this.returnToIntro();
  },

  onTapPauseResume() {
    if (!this.confirmGuard.canAccept()) return;
    this.setData({ pausedByHide: false });
    void this.playCurrentLine(this.runGeneration);
  },

  onTapStartListen() {
    if (!this.confirmGuard.canAccept()) return;
    this.beginLinesAfterKeywords();
  },

  onTapAnswerChoice(event) {
    if (this.data.phase !== 'playing' || this.data.stage !== 'answer_window') return;
    const idx = Number(event?.currentTarget?.dataset?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx > 2) return;
    if (!this.confirmGuard.canAccept()) return;
    this.setData({ answerFocusIndex: idx });
    if (idx === 2) {
      this.returnToIntro();
      return;
    }
    const answer = idx === 0;
    this.arbiter.submit({
      answer,
      source: 'temple',
      raw: answer ? '镜腿选择(有)' : '镜腿选择(没有)',
    });
  },

  openGuide() {
    this.cancelRuntimeWork();
    const gen = this.runGeneration;
    this.setData({
      phase: 'guide',
      guideFocusIndex: 0,
      guideAudioHint: '语音播报中',
    });
    this.audio
      ?.playClip(PROMPT_AUDIO.songGuide, {
        timeoutMs: 12000,
        durationMs: 8500,
        fallbackText: '听辨训练。先记住顶部关键词，听完一句歌后判断有没有关键词。可以说有或没有，也可以点头摇头，或者滑动镜腿选择后单击确认。',
      })
      .then(() => {
        if (this.unloaded || gen !== this.runGeneration || this.data.phase !== 'guide') return;
        this.setData({ guideAudioHint: '' });
      });
  },

  closeGuide() {
    this.cancelRuntimeWork();
    this.setData({
      phase: 'intro',
      introFocusIndex: 1,
      guideAudioHint: '',
    });
  },

  pickNextSong() {
    let rotation = 0;
    try {
      const app = typeof getApp === 'function' ? getApp() : null;
      rotation = Number(app?.globalData?.songRotationIndex || 0);
      const { song, nextRotationIndex } = selectSongByRotation(rotation);
      if (app?.globalData) {
        app.globalData.songRotationIndex = nextRotationIndex;
      }
      return song;
    } catch {
      return selectSongByRotation(0).song;
    }
  },

  startGame() {
    this.cancelRuntimeWork();
    const gen = this.runGeneration;
    const song = this.pickNextSong();
    this.currentSong = song;

    const snap = this.session.reset(song.lines.length, 'playing');
    const keywordsList = song.keywords.map((word, idx) => ({
      id: `kw-${idx}`,
      word,
    }));

    this.setData({
      phase: 'playing',
      songTitle: song.title,
      keywordsList,
      keywordsText: song.keywordsText,
      lineNumber: 1,
      totalCount: snap.totalCount,
      correctCount: snap.correctCount,
      accuracyPercent: snap.accuracyPercent,
      stage: 'show_keywords',
      keywordFocusIndex: 0,
      answerFocusIndex: 0,
      voiceAvailable: true,
      gestureAvailable: true,
      channelStatusText: '',
      channelWarn: false,
      feedbackLyricText: '',
      feedbackHighlightStart: 0,
      feedbackHighlightLength: 0,
      pausedByHide: false,
      guideAudioHint: '',
      footerHint: '记住本曲关键词 · 单击镜腿立即开听',
    });

    this.speech
      ?.probeAvailability()
      .then((probe) => {
        if (this.unloaded || gen !== this.runGeneration) return;
        if (!probe?.available) {
          this.markVoiceUnavailable();
        }
      })
      .catch(() => {
        if (this.unloaded || gen !== this.runGeneration) return;
        this.markVoiceUnavailable();
      });

    void this.runShowKeywords(song, gen);
  },

  async runShowKeywords(song, gen) {
    const shownAt = Date.now();
    await this.audio?.playClip(PROMPT_AUDIO.songKeywordsIntro, {
      timeoutMs: 4000,
      durationMs: 2200,
      fallbackText: `请记住本曲的目标关键词：${song.keywords.join('、')}`,
    });
    if (gen !== this.runGeneration || this.unloaded || this.data.stage !== 'show_keywords') return;

    await this.audio?.speakControlled(`目标关键词：${song.keywords.join('、')}`, {
      timeoutMs: 3200,
    });
    if (gen !== this.runGeneration || this.unloaded || this.data.stage !== 'show_keywords') return;

    const elapsed = Date.now() - shownAt;
    const remainMs = Math.max(1200, KEYWORDS_SHOW_MS - elapsed);
    this.scheduleTimer(() => {
      if (gen !== this.runGeneration || this.unloaded || this.data.stage !== 'show_keywords') return;
      this.beginLinesAfterKeywords();
    }, remainMs);
  },

  beginLinesAfterKeywords() {
    if (this.data.phase !== 'playing' || this.data.stage !== 'show_keywords') return;
    this.cancelRuntimeWork();
    void this.playCurrentLine(this.runGeneration);
  },

  refreshChannelBanner() {
    const { voiceAvailable, gestureAvailable } = this.data;
    if (voiceAvailable && gestureAvailable) {
      this.setData({
        channelStatusText: '语音 + 点头/摇头 + 镜腿均可用',
        channelWarn: false,
        footerHint: '说有/没有、点头/摇头，或滑镜腿选后单击',
      });
      return;
    }
    if (!voiceAvailable && gestureAvailable) {
      this.setData({
        channelStatusText: '语音不可用 · 可点头/摇头或滑镜腿选择',
        channelWarn: true,
        footerHint: '点头/摇头，或前后滑镜腿选有/没有单击',
      });
      return;
    }
    if (voiceAvailable && !gestureAvailable) {
      this.setData({
        channelStatusText: '动作不可用 · 可语音说有/没有或滑镜腿',
        channelWarn: true,
        footerHint: '说“有/没有”，或前后滑镜腿选后单击',
      });
      return;
    }
    this.setData({
      channelStatusText: '已切换镜腿选择模式',
      channelWarn: true,
      footerHint: '前后滑镜腿选“有/没有/退出” · 单击确认',
    });
  },

  markVoiceUnavailable() {
    if (!this.data.voiceAvailable) return;
    this.setData({ voiceAvailable: false });
    if (this.data.stage === 'answer_window') {
      this.refreshChannelBanner();
    }
  },

  markGestureUnavailable() {
    if (!this.data.gestureAvailable) return;
    this.setData({ gestureAvailable: false });
    if (this.data.stage === 'answer_window') {
      this.refreshChannelBanner();
    }
  },

  async playCurrentLine(gen) {
    if (gen !== this.runGeneration || this.unloaded || !this.currentSong) return;
    const snap = this.session.getSnapshot();
    const line = this.currentSong.lines[snap.roundIndex];
    if (!line) {
      this.finishSession();
      return;
    }

    this.stopAnswerChannels();
    this.arbiter.reset();

    // 播放阶段严格隐藏歌词原文，仅顶部常驻目标关键词
    this.setData({
      lineNumber: line.lineNumber,
      totalCount: this.currentSong.lines.length,
      stage: 'listen',
      progressPercent: 100,
      feedbackLyricText: '',
      feedbackHighlightStart: 0,
      feedbackHighlightLength: 0,
      feedbackText: '',
      feedbackSourceText: '',
      pausedByHide: false,
      footerHint: '认真听这句歌 · 单击镜腿可随时退出',
    });

    // 三级播放兜底（AudioPlayer onCanplay -> Sound 按实测时长 -> SpeechAudioPlayer）确保可听见
    await this.audio?.playClip(line.audioSrc, {
      timeoutMs: 12000,
      durationMs: line.durationMs,
      fallbackText: line.text,
    });
    if (gen !== this.runGeneration || this.unloaded || this.data.pausedByHide) return;

    this.setData({
      stage: 'gap',
      footerHint: '准备进入作答…',
    });
    const gapOk = await this.audio?.stopForMic(MIC_GAP_MS);
    if (!gapOk || gen !== this.runGeneration || this.unloaded || this.data.pausedByHide) return;

    this.openAnswerWindow(line, gen);
  },

  openAnswerWindow(line, gen) {
    if (gen !== this.runGeneration || this.unloaded) return;
    this.activeAnswerGen = gen;
    this.arbiter.reset();

    this.setData({
      stage: 'answer_window',
      answerFocusIndex: 0,
      progressPercent: 100,
      remainingSecText: `${(ANSWER_WINDOW_MS / 1000).toFixed(1)}s`,
    });
    this.refreshChannelBanner();

    if (this.data.voiceAvailable && this.speech) {
      this.speech.startListening({
        onTranscript: (text, isFinal) => {
          if (gen !== this.runGeneration || this.arbiter.isLocked()) return;
          if (!isFinal) return;
          const parsed = normalizeYesNo(text);
          if (parsed === null) return;
          this.arbiter.submit({
            answer: parsed,
            source: 'voice',
            raw: text,
          });
        },
        onPermissionDenied: () => {
          if (gen !== this.runGeneration || this.unloaded) return;
          this.markVoiceUnavailable();
        },
        onUnavailable: () => {
          if (gen !== this.runGeneration || this.unloaded) return;
          this.markVoiceUnavailable();
        },
        onError: () => {
          if (gen !== this.runGeneration || this.unloaded) return;
          this.markVoiceUnavailable();
        },
      });
    }

    if (this.data.gestureAvailable) {
      this.gestureSession = createHeadGestureSession({
        onGesture: ({ gesture, answer }) => {
          if (gen !== this.runGeneration || this.arbiter.isLocked()) return;
          this.arbiter.submit({
            answer,
            source: gesture,
            raw: gesture,
          });
        },
        onUnavailable: () => {
          if (gen !== this.runGeneration || this.unloaded) return;
          this.markGestureUnavailable();
        },
      });
      this.gestureSession.start();
    }

    this.scheduleTimer(() => {
      if (gen !== this.runGeneration || this.arbiter.isLocked()) return;
      try {
        this.speech?.stop();
      } catch {}
    }, ASR_FLUSH_MS);

    const startedAt = Date.now();
    this.countdownInterval = setInterval(() => {
      if (gen !== this.runGeneration || this.unloaded || this.arbiter.isLocked()) {
        clearInterval(this.countdownInterval);
        this.countdownInterval = null;
        return;
      }
      const elapsed = Date.now() - startedAt;
      const remainMs = Math.max(0, ANSWER_WINDOW_MS - elapsed);
      const pct = Math.max(0, Math.min(100, Math.round((remainMs / ANSWER_WINDOW_MS) * 100)));
      this.setData({
        progressPercent: pct,
        remainingSecText: `${(remainMs / 1000).toFixed(1)}s`,
      });
      if (remainMs <= 0) {
        clearInterval(this.countdownInterval);
        this.countdownInterval = null;
        if (this.arbiter.lockTimeout()) {
          this.stopAnswerChannels();
          this.showLineFeedback(line, null, 'timeout', gen);
        }
      }
    }, COUNTDOWN_TICK_MS);
  },

  onAnswerLocked(winner) {
    this.stopAnswerChannels();
    if (this.unloaded || this.activeAnswerGen !== this.runGeneration || !this.currentSong) return;
    const snap = this.session.getSnapshot();
    const line = this.currentSong.lines[snap.roundIndex];
    if (!line) return;
    this.showLineFeedback(line, winner.answer, winner.source, this.activeAnswerGen);
  },

  formatAnswerSource(source, answer) {
    if (source === 'timeout') return '未在限时内作答';
    const choiceText = answer ? '有' : '没有';
    if (source === 'voice') return `语音回答：${choiceText}`;
    if (source === 'nod') return '点头确认：有';
    if (source === 'shake') return '摇头否认：没有';
    if (source === 'temple') return `镜腿选择：${choiceText}`;
    return `已回答：${choiceText}`;
  },

  showLineFeedback(line, userAnswer, source, gen) {
    if (gen !== this.runGeneration || this.unloaded) return;

    const isTimeout = userAnswer === null;
    const isCorrect = !isTimeout && userAnswer === line.hasKeyword;
    const snap = this.session.recordAnswer(isCorrect);

    const feedbackText = isTimeout
      ? '× 已超时'
      : isCorrect
        ? '✓ 回答正确'
        : '× 回答错误';

    this.setData({
      stage: 'feedback',
      correctCount: snap.correctCount,
      accuracyPercent: snap.accuracyPercent,
      feedbackLyricText: line.text,
      feedbackHighlightStart: line.hasKeyword ? line.highlightStart : 0,
      feedbackHighlightLength: line.hasKeyword ? line.highlightLength : 0,
      feedbackHasKeyword: line.hasKeyword,
      feedbackCorrect: isCorrect,
      feedbackText,
      feedbackSourceText: this.formatAnswerSource(source, userAnswer),
      footerHint: line.hasKeyword
        ? `本句含关键词：${line.matchedKeyword} · 即将下一句`
        : '本句不含关键词 · 即将下一句',
    });

    this.audio?.playSfx(isCorrect ? 'correct' : 'wrong');

    this.scheduleTimer(() => {
      if (gen !== this.runGeneration || this.unloaded) return;
      const step = this.session.advanceRound();
      if (step.done) {
        this.finishSession();
      } else {
        void this.playCurrentLine(gen);
      }
    }, FEEDBACK_HOLD_MS);
  },

  finishSession() {
    this.cancelRuntimeWork();
    const snap = this.session.setPhase('result');
    this.setData({
      phase: 'result',
      correctCount: snap.correctCount,
      totalCount: snap.totalCount,
      accuracyPercent: snap.accuracyPercent,
      feedbackLyricText: '',
    });
  },

  exitToHome() {
    this.cancelRuntimeWork();
    safeNavigateBack(this, wx, { delta: 1, suppressConfirm: true });
  },
};
</script>

<page>
  <view class="page-root">
    <!-- 阶段 1：入口页 -->
    <view class="shell" ink:if="{{phase === 'intro'}}">
      <view class="top-bar">
        <text class="top-title">听辨训练</text>
        <text class="top-meta">逐句听歌</text>
      </view>
      <view class="intro-body">
        <text class="intro-subtitle">听歌词判断是否含目标关键词</text>
        <view class="menu-stack">
          <view class="menu-btn {{introFocusIndex === 0 ? 'btn-focus' : ''}}" bindtap="onTapIntroStart">
            <view class="btn-left">
              <text class="btn-pointer" ink:if="{{introFocusIndex === 0}}">▶</text>
              <text class="btn-label {{introFocusIndex === 0 ? 'btn-label-focus' : ''}}">开始训练</text>
            </view>
            <text class="focus-pill" ink:if="{{introFocusIndex === 0}}">当前</text>
          </view>
          <view class="menu-btn {{introFocusIndex === 1 ? 'btn-focus' : ''}}" bindtap="onTapIntroGuide">
            <view class="btn-left">
              <text class="btn-pointer" ink:if="{{introFocusIndex === 1}}">▶</text>
              <text class="btn-label {{introFocusIndex === 1 ? 'btn-label-focus' : ''}}">玩法说明</text>
            </view>
            <text class="focus-pill" ink:if="{{introFocusIndex === 1}}">当前</text>
          </view>
          <view class="menu-btn {{introFocusIndex === 2 ? 'btn-focus' : ''}}" bindtap="onTapIntroExit">
            <view class="btn-left">
              <text class="btn-pointer" ink:if="{{introFocusIndex === 2}}">▶</text>
              <text class="btn-label {{introFocusIndex === 2 ? 'btn-label-focus' : ''}}">返回首页</text>
            </view>
            <text class="focus-pill" ink:if="{{introFocusIndex === 2}}">当前</text>
          </view>
        </view>
      </view>
      <view class="footer-bar">
        <text class="footer-text">前后滑镜腿切按钮 · 单击镜腿确认</text>
      </view>
    </view>

    <!-- 阶段 2：玩法说明 -->
    <view class="shell" ink:if="{{phase === 'guide'}}">
      <view class="top-bar">
        <text class="top-title">听辨 · 玩法说明</text>
        <text class="top-badge" ink:if="{{guideAudioHint}}">{{guideAudioHint}}</text>
      </view>
      <view class="guide-body">
        <view class="guide-list">
          <view class="guide-row" ink:for="{{guideItems}}" ink:key="id">
            <text class="guide-num">{{index + 1}}.</text>
            <text class="guide-text">{{item.text}}</text>
          </view>
        </view>
        <view class="row-actions">
          <view class="row-btn {{guideFocusIndex === 0 ? 'btn-focus' : ''}}" bindtap="onTapIntroStart">
            <text class="btn-pointer" ink:if="{{guideFocusIndex === 0}}">▶</text>
            <text class="btn-label {{guideFocusIndex === 0 ? 'btn-label-focus' : ''}}">开始训练</text>
          </view>
          <view class="row-btn {{guideFocusIndex === 1 ? 'btn-focus' : ''}}" bindtap="onTapGuideBack">
            <text class="btn-pointer" ink:if="{{guideFocusIndex === 1}}">▶</text>
            <text class="btn-label {{guideFocusIndex === 1 ? 'btn-label-focus' : ''}}">返回入口</text>
          </view>
        </view>
      </view>
      <view class="footer-bar">
        <text class="footer-text">前后滑镜腿切按钮 · 单击镜腿确认</text>
      </view>
    </view>

    <!-- 阶段 3：训练过程 -->
    <view class="shell" ink:if="{{phase === 'playing'}}">
      <view class="top-bar">
        <text class="top-title">听辨 · 第 {{lineNumber}}/{{totalCount}} 句</text>
        <view class="top-right">
          <text class="top-kw-pin">关键词：{{keywordsText}}</text>
          <view
            class="mini-exit {{stage === 'answer_window' && answerFocusIndex === 2 ? 'mini-exit-focus' : ''}}"
            data-index="2"
            bindtap="onTapMidExit"
          >
            <text class="mini-exit-text {{stage === 'answer_window' && answerFocusIndex === 2 ? 'mini-exit-text-focus' : ''}}">{{stage === 'answer_window' && answerFocusIndex === 2 ? '▶ 退出' : '退出'}}</text>
          </view>
        </view>
      </view>

      <view class="progress-track" ink:if="{{!pausedByHide && stage === 'answer_window'}}">
        <view class="progress-fill" style="width: {{progressPercent}}%;"></view>
      </view>

      <view class="pause-panel" ink:if="{{pausedByHide}}">
        <text class="pause-title">训练已暂停</text>
        <view class="row-actions">
          <view class="row-btn {{pauseFocusIndex === 0 ? 'btn-focus' : ''}}" bindtap="onTapPauseResume">
            <text class="btn-pointer" ink:if="{{pauseFocusIndex === 0}}">▶</text>
            <text class="btn-label {{pauseFocusIndex === 0 ? 'btn-label-focus' : ''}}">重听本句</text>
          </view>
          <view class="row-btn {{pauseFocusIndex === 1 ? 'btn-focus' : ''}}" bindtap="onTapMidExit">
            <text class="btn-pointer" ink:if="{{pauseFocusIndex === 1}}">▶</text>
            <text class="btn-label {{pauseFocusIndex === 1 ? 'btn-label-focus' : ''}}">退出训练</text>
          </view>
        </view>
      </view>

      <!-- 子阶段 3a：展示本曲关键词 -->
      <view class="song-stage" ink:if="{{!pausedByHide && stage === 'show_keywords'}}">
        <text class="song-name">《{{songTitle}}》 · 目标关键词</text>
        <view class="kw-chip-row">
          <view class="kw-chip" ink:for="{{keywordsList}}" ink:key="id">
            <text class="kw-chip-text">{{item.word}}</text>
          </view>
        </view>
        <view class="row-actions">
          <view class="row-btn row-btn-sm {{keywordFocusIndex === 0 ? 'btn-focus' : ''}}" bindtap="onTapStartListen">
            <text class="btn-pointer" ink:if="{{keywordFocusIndex === 0}}">▶</text>
            <text class="btn-label-sm {{keywordFocusIndex === 0 ? 'btn-label-focus' : ''}}">立即开听</text>
          </view>
          <view class="row-btn row-btn-sm {{keywordFocusIndex === 1 ? 'btn-focus' : ''}}" bindtap="onTapMidExit">
            <text class="btn-pointer" ink:if="{{keywordFocusIndex === 1}}">▶</text>
            <text class="btn-label-sm {{keywordFocusIndex === 1 ? 'btn-label-focus' : ''}}">退出训练</text>
          </view>
        </view>
      </view>

      <!-- 子阶段 3b：播放歌词音频（严禁展示明文歌词） -->
      <view class="song-stage" ink:if="{{!pausedByHide && (stage === 'listen' || stage === 'gap')}}">
        <text class="song-name">《{{songTitle}}》</text>
        <view class="listen-panel">
          <view class="wave-bar wave-bar-1"></view>
          <view class="wave-bar wave-bar-2"></view>
          <view class="wave-bar wave-bar-3"></view>
          <view class="wave-bar wave-bar-2"></view>
          <view class="wave-bar wave-bar-1"></view>
        </view>
        <text class="listen-status">{{stage === 'listen' ? '正在播放第 ' + lineNumber + ' 句歌声…' : '准备作答…'}}</text>
      </view>

      <!-- 子阶段 3c：三通道答题窗（语音 + 点头/摇头 + 镜腿选择） -->
      <view class="song-stage answer-stage" ink:if="{{!pausedByHide && stage === 'answer_window'}}">
        <view class="answer-header">
          <text class="answer-question">这句里有没有目标关键词？</text>
          <text class="answer-timer">{{remainingSecText}}</text>
        </view>

        <view class="choice-pair">
          <view
            class="choice-card {{answerFocusIndex === 0 ? 'choice-card-focus' : ''}}"
            data-index="0"
            bindtap="onTapAnswerChoice"
          >
            <view class="choice-top">
              <text class="btn-pointer" ink:if="{{answerFocusIndex === 0}}">▶</text>
              <text class="choice-title {{answerFocusIndex === 0 ? 'choice-title-focus' : ''}}">有</text>
              <text class="focus-pill" ink:if="{{answerFocusIndex === 0}}">当前</text>
            </view>
            <text class="choice-way">说“有” · 点头 · 单击</text>
          </view>

          <view
            class="choice-card choice-card-no {{answerFocusIndex === 1 ? 'choice-card-focus' : ''}}"
            data-index="1"
            bindtap="onTapAnswerChoice"
          >
            <view class="choice-top">
              <text class="btn-pointer" ink:if="{{answerFocusIndex === 1}}">▶</text>
              <text class="choice-title {{answerFocusIndex === 1 ? 'choice-title-focus' : ''}}">没有</text>
              <text class="focus-pill" ink:if="{{answerFocusIndex === 1}}">当前</text>
            </view>
            <text class="choice-way">说“没有” · 摇头 · 单击</text>
          </view>
        </view>

        <text class="channel-chip {{channelWarn ? 'channel-chip-warn' : ''}}">{{channelStatusText}}</text>
      </view>

      <!-- 子阶段 3d：反馈阶段（展示歌词并用 <timed-text> 高亮命中关键词） -->
      <view class="song-stage feedback-stage" ink:if="{{!pausedByHide && stage === 'feedback'}}">
        <view class="feedback-banner {{feedbackCorrect ? '' : 'feedback-banner-wrong'}}">
          <text class="feedback-text">{{feedbackText}}</text>
        </view>

        <view class="lyric-reveal-box">
          <timed-text
            class="lyric-timed {{feedbackHasKeyword ? '' : 'lyric-timed-plain'}}"
            text="{{feedbackLyricText}}"
            active-start="{{feedbackHighlightStart}}"
            active-length="{{feedbackHighlightLength}}"
          ></timed-text>
        </view>

        <text class="source-note">{{feedbackSourceText}}</text>
      </view>

      <view class="footer-bar">
        <text class="footer-text">{{footerHint}}</text>
      </view>
    </view>

    <!-- 阶段 4：结算页 -->
    <view class="shell" ink:if="{{phase === 'result'}}">
      <view class="top-bar">
        <text class="top-title">听辨训练完成</text>
      </view>
      <view class="result-body">
        <text class="result-caption">本次正确率</text>
        <text class="result-percent">{{accuracyPercent}}%</text>
        <text class="result-detail">答对 {{correctCount}} / {{totalCount}} 句</text>
        <view class="menu-btn btn-focus result-exit" bindtap="onTapIntroExit">
          <view class="btn-left">
            <text class="btn-pointer">▶</text>
            <text class="btn-label btn-label-focus">退出玩法</text>
          </view>
          <text class="focus-pill">当前</text>
        </view>
      </view>
      <view class="footer-bar">
        <text class="footer-text">单击镜腿退出玩法，回到首页</text>
      </view>
    </view>
  </view>
</page>

<style>
:root {
  --ink-max: #40ff5e;
  --ink-primary: rgba(64, 255, 94, 0.84);
}

.page-root {
  display: flex;
  flex-direction: column;
  width: 448px;
  height: 328px;
  margin: 12px 16px;
  padding: 0;
  background-color: #000000;
  color: rgba(64, 255, 94, 0.84);
  overflow: hidden;
  box-sizing: border-box;
  font-family: sans-serif;
}

.shell {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.top-bar {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  border-bottom: 1px solid rgba(64, 255, 94, 0.34);
  padding: 0 2px 4px 2px;
  box-sizing: border-box;
  flex-shrink: 0;
}

.top-title {
  font-size: 18px;
  font-weight: bold;
  color: #40ff5e;
}

.top-right {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 6px;
}

.top-meta {
  font-size: 14px;
  color: rgba(64, 255, 94, 0.82);
}

.top-badge {
  font-size: 12px;
  color: #40ff5e;
  border: 1px solid #40ff5e;
  border-radius: 4px;
  padding: 1px 6px;
}

.top-kw-pin {
  font-size: 14px;
  font-weight: bold;
  color: #40ff5e;
  border: 1px solid #40ff5e;
  border-radius: 4px;
  padding: 1px 6px;
  background-color: rgba(64, 255, 94, 0.14);
}

.mini-exit {
  padding: 2px 7px;
  border: 1px solid rgba(64, 255, 94, 0.45);
  border-radius: 4px;
  background-color: #000000;
}

.mini-exit-focus {
  border: 2px solid #40ff5e;
  background-color: #40ff5e;
}

.mini-exit-text {
  font-size: 13px;
  color: rgba(64, 255, 94, 0.82);
}

.mini-exit-text-focus {
  color: #000000;
  font-weight: bold;
}

.progress-track {
  width: 100%;
  height: 3px;
  background-color: rgba(64, 255, 94, 0.22);
  flex-shrink: 0;
}

.progress-fill {
  height: 3px;
  background-color: #40ff5e;
}

.intro-body {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 6px 0;
}

.intro-subtitle {
  font-size: 18px;
  color: rgba(64, 255, 94, 0.86);
  text-align: center;
  margin-bottom: 14px;
}

.menu-stack {
  width: 316px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.menu-btn {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  height: 46px;
  padding: 0 14px;
  border: 1px solid rgba(64, 255, 94, 0.38);
  border-radius: 6px;
  background-color: #000000;
  box-sizing: border-box;
}

.row-actions {
  display: flex;
  flex-direction: row;
  justify-content: center;
  gap: 14px;
}

.row-btn {
  width: 184px;
  height: 46px;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid rgba(64, 255, 94, 0.38);
  border-radius: 6px;
  background-color: #000000;
  box-sizing: border-box;
}

.row-btn-sm {
  width: 176px;
  height: 40px;
}

.btn-focus {
  border: 2px solid #40ff5e;
  border-left: 6px solid #40ff5e;
  background-color: rgba(64, 255, 94, 0.18);
}

.btn-left {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
}

.btn-pointer {
  font-size: 17px;
  color: #40ff5e;
}

.btn-label {
  font-size: 19px;
  font-weight: 500;
  color: rgba(64, 255, 94, 0.7);
}

.btn-label-sm {
  font-size: 16px;
  font-weight: 500;
  color: rgba(64, 255, 94, 0.74);
}

.btn-label-focus {
  color: #40ff5e;
  font-weight: bold;
}

.focus-pill {
  font-size: 12px;
  font-weight: bold;
  color: #000000;
  background-color: #40ff5e;
  padding: 1px 6px;
  border-radius: 3px;
}

.guide-body {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 10px 0 8px 0;
  box-sizing: border-box;
}

.guide-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.guide-row {
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  padding: 7px 10px;
  border: 1px solid rgba(64, 255, 94, 0.28);
  border-left: 3px solid #40ff5e;
  border-radius: 4px;
  background-color: rgba(64, 255, 94, 0.06);
}

.guide-num {
  font-size: 18px;
  font-family: monospace;
  font-weight: bold;
  color: #40ff5e;
  width: 24px;
  flex-shrink: 0;
}

.guide-text {
  font-size: 16px;
  color: rgba(64, 255, 94, 0.9);
  flex: 1 1 auto;
}

.pause-panel {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20px;
}

.pause-title {
  font-size: 24px;
  font-weight: bold;
  color: #40ff5e;
}

.song-stage {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 6px 0;
  box-sizing: border-box;
  overflow: hidden;
}

.song-name {
  font-size: 19px;
  font-weight: bold;
  color: rgba(64, 255, 94, 0.88);
}

.kw-chip-row {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
}

.kw-chip {
  padding: 8px 18px;
  border: 2px solid #40ff5e;
  border-radius: 6px;
  background-color: rgba(64, 255, 94, 0.16);
}

.kw-chip-text {
  font-size: 24px;
  font-weight: bold;
  color: #40ff5e;
}

.listen-panel {
  height: 44px;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

.wave-bar {
  width: 6px;
  background-color: #40ff5e;
  border-radius: 2px;
  animation: wave-pulse 1100ms ease-in-out infinite;
}

.wave-bar-1 {
  height: 16px;
}

.wave-bar-2 {
  height: 28px;
  animation-delay: 180ms;
}

.wave-bar-3 {
  height: 40px;
  animation-delay: 360ms;
}

@keyframes wave-pulse {
  0% {
    opacity: 0.45;
    transform: scaleY(0.6);
  }
  50% {
    opacity: 1;
    transform: scaleY(1);
  }
  100% {
    opacity: 0.45;
    transform: scaleY(0.6);
  }
}

.listen-status {
  font-size: 20px;
  font-weight: bold;
  color: #40ff5e;
}

.answer-stage {
  justify-content: space-around;
  gap: 8px;
}

.answer-header {
  width: 100%;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px;
  box-sizing: border-box;
}

.answer-question {
  font-size: 19px;
  font-weight: bold;
  color: #40ff5e;
}

.answer-timer {
  font-size: 20px;
  font-family: monospace;
  font-weight: bold;
  color: #40ff5e;
}

.choice-pair {
  width: 100%;
  display: flex;
  flex-direction: row;
  justify-content: center;
  gap: 14px;
}

.choice-card {
  width: 212px;
  height: 92px;
  border: 1px solid rgba(64, 255, 94, 0.42);
  border-radius: 6px;
  background-color: #000000;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  box-sizing: border-box;
}

.choice-card-no {
  border-style: dashed;
}

.choice-card-focus {
  border: 2px solid #40ff5e;
  border-style: solid;
  border-left: 6px solid #40ff5e;
  background-color: rgba(64, 255, 94, 0.2);
}

.choice-top {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
}

.choice-title {
  font-size: 24px;
  font-weight: 500;
  color: rgba(64, 255, 94, 0.74);
}

.choice-title-focus {
  color: #40ff5e;
  font-weight: bold;
}

.choice-way {
  font-size: 14px;
  color: rgba(64, 255, 94, 0.8);
}

.channel-chip {
  padding: 2px 10px;
  border: 1px solid rgba(64, 255, 94, 0.42);
  border-radius: 4px;
  font-size: 13px;
  color: rgba(64, 255, 94, 0.84);
}

.channel-chip-warn {
  border-style: dashed;
  border-color: #40ff5e;
  color: #40ff5e;
}

.feedback-stage {
  gap: 14px;
}

.feedback-banner {
  padding: 6px 18px;
  border: 2px solid #40ff5e;
  border-radius: 4px;
  background-color: rgba(64, 255, 94, 0.16);
}

.feedback-banner-wrong {
  border-style: dashed;
  background-color: rgba(64, 255, 94, 0.06);
}

.feedback-text {
  font-size: 20px;
  font-weight: bold;
  color: #40ff5e;
}

.lyric-reveal-box {
  width: 100%;
  padding: 12px 14px;
  border: 1px solid rgba(64, 255, 94, 0.45);
  border-radius: 6px;
  background-color: rgba(64, 255, 94, 0.08);
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
}

.lyric-timed {
  font-size: 22px;
  font-weight: bold;
  color: #40ff5e;
  --timed-text-color: rgba(64, 255, 94, 0.48);
  --timed-text-active-color: #40ff5e;
  line-height: 1.35;
}

.lyric-timed-plain {
  --timed-text-color: rgba(64, 255, 94, 0.88);
}

.source-note {
  font-size: 15px;
  color: rgba(64, 255, 94, 0.72);
}

.result-body {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.result-caption {
  font-size: 16px;
  color: rgba(64, 255, 94, 0.65);
  margin-bottom: 4px;
}

.result-percent {
  font-size: 38px;
  font-family: monospace;
  font-weight: bold;
  color: #40ff5e;
  margin-bottom: 6px;
}

.result-detail {
  font-size: 18px;
  color: rgba(64, 255, 94, 0.88);
  margin-bottom: 20px;
}

.result-exit {
  width: 260px;
}

.footer-bar {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  height: 28px;
  border-top: 1px solid rgba(64, 255, 94, 0.3);
  padding-top: 4px;
  box-sizing: border-box;
  flex-shrink: 0;
}

.footer-text {
  font-size: 14px;
  color: rgba(64, 255, 94, 0.86);
}
</style>
