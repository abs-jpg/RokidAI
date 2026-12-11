<script def>
{
  "navigationBarTitleText": "方向训练",
  "description": "听声辨向限时小幅左右转头控制赛车训练，共 5 轮递进，支持镜腿操控兜底。"
}
</script>

<script setup>
import wx from 'wx';
import { createAudioController, PROMPT_AUDIO } from '../../modules/audio-controller.js';
import {
  createDirectionRounds,
  DIRECTION_GUIDE_ITEMS,
  DIRECTION_SENSOR_CONFIG,
} from '../../modules/data/direction-rounds.js';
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
import {
  createDirectionJudge,
  createOrientationSession,
} from '../../modules/orientation-controller.js';
import { createTrainingSession } from '../../modules/session-state.js';

const FEEDBACK_HOLD_MS = 1300;
const COUNTDOWN_TICK_MS = 50;
const CAR_MAX_OFFSET_PX = 96;
const CAR_MAX_ROTATE_DEG = 22;

export default {
  data: {
    phase: 'intro', // 'intro' | 'guide' | 'calibrate' | 'playing' | 'result'
    introFocusIndex: 0, // 0: 开始训练, 1: 玩法说明, 2: 返回首页
    guideFocusIndex: 0, // 0: 开始训练, 1: 返回入口
    guideItems: DIRECTION_GUIDE_ITEMS,
    guideAudioHint: '',

    roundNumber: 1,
    totalCount: 5,
    correctCount: 0,
    accuracyPercent: 0,

    calibratePercent: 0,
    calibrateText: '请保持坐姿平视前方',
    calibrateFocusIndex: 0, // 0: 跳过校准(镜腿控车), 1: 退出训练
    sensorStatusBadge: '',
    templeOnlyMode: false,
    pausedByHide: false,
    pauseFocusIndex: 0, // 0: 重新校准继续, 1: 退出训练

    stage: 'prompt', // 'prompt' | 'active' | 'feedback' | 'recenter'
    targetDirection: 'left',
    commandLabel: '向左转',
    commandArrow: '◀',
    remainingSecText: '4.5s',
    progressPercent: 100,

    // 镜腿随时可用兜底焦点：0=向左转, 1=向右转, 2=退出训练
    controlFocusIndex: 0,

    yawReadout: '正中 0°',
    carOffsetX: 0,
    carRotateDeg: 0,
    feedbackCorrect: false,
    feedbackText: '',
    footerHint: '小幅转头或滑镜腿选方向 · 单击确认',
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
    this.session = createTrainingSession({
      gameId: 'direction',
      totalCount: 5,
      initialPhase: 'intro',
    });
    this.judge = createDirectionJudge(DIRECTION_SENSOR_CONFIG);
    this.rounds = createDirectionRounds();
    this.orientationSession = null;
    this.lastUiPaintMs = 0;
  },

  onShow() {
    this.visible = true;
    this.navigating = false;
    this.navGuard?.reset();
    if ((this.data.phase === 'playing' || this.data.phase === 'calibrate') && this.data.pausedByHide) {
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
    const wasActive = this.data.phase === 'playing' || this.data.phase === 'calibrate';
    this.cancelRuntimeWork();
    if (wasActive) {
      this.setData({
        phase: 'playing',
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

  stopSensor() {
    if (this.orientationSession) {
      this.orientationSession.stop();
      this.orientationSession = null;
    }
    this.judge?.reset();
  },

  cancelRuntimeWork() {
    this.runGeneration += 1;
    this.clearAllTimers();
    this.stopSensor();
    this.audio?.stopAll();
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
    const { phase, pausedByHide } = this.data;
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
    if (phase === 'calibrate') {
      const next = (this.data.calibrateFocusIndex + delta + 2) % 2;
      this.setData({ calibrateFocusIndex: next });
      return;
    }
    if (phase === 'playing' && pausedByHide) {
      const next = (this.data.pauseFocusIndex + delta + 2) % 2;
      this.setData({ pauseFocusIndex: next });
      return;
    }
    if (phase === 'playing') {
      // 0=向左转, 1=向右转, 2=退出训练
      const next = (this.data.controlFocusIndex + delta + 3) % 3;
      this.setData({ controlFocusIndex: next });
    }
  },

  handleConfirmAction() {
    const {
      phase,
      introFocusIndex,
      guideFocusIndex,
      calibrateFocusIndex,
      pauseFocusIndex,
      controlFocusIndex,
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
    if (phase === 'calibrate') {
      if (calibrateFocusIndex === 0) this.enterTempleOnlyMode();
      else this.returnToIntro();
      return;
    }
    if (phase === 'playing') {
      if (pausedByHide) {
        if (pauseFocusIndex === 0) {
          this.setData({ pausedByHide: false });
          this.beginCalibration();
        } else {
          this.returnToIntro();
        }
        return;
      }
      if (controlFocusIndex === 2) {
        this.returnToIntro();
        return;
      }
      if (stage === 'active') {
        const chosenDirection = controlFocusIndex === 0 ? 'left' : 'right';
        this.submitTempleDirection(chosenDirection);
      }
    }
  },

  submitTempleDirection(chosenDirection) {
    if (this.data.stage !== 'active') return;
    const syntheticYaw = chosenDirection === 'left' ? 24 : -24;
    this.applyCarVisual(syntheticYaw);
    const isCorrect = chosenDirection === this.data.targetDirection;
    this.finishCurrentRound(isCorrect, isCorrect ? '✓ 转向正确' : '× 方向反了');
  },

  handleBackAction() {
    const { phase } = this.data;
    if (phase === 'guide') {
      this.closeGuide();
      return;
    }
    if (phase === 'playing' || phase === 'calibrate') {
      this.returnToIntro();
      return;
    }
    this.exitToHome();
  },

  returnToIntro() {
    this.cancelRuntimeWork();
    this.session.reset(this.rounds.length, 'intro');
    this.setData({
      phase: 'intro',
      introFocusIndex: 0,
      pausedByHide: false,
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

  onTapSkipCalibrate() {
    if (!this.confirmGuard.canAccept()) return;
    this.enterTempleOnlyMode();
  },

  onTapMidExit() {
    if (!this.confirmGuard.canAccept()) return;
    this.returnToIntro();
  },

  onTapPauseResume() {
    if (!this.confirmGuard.canAccept()) return;
    this.setData({ pausedByHide: false });
    this.beginCalibration();
  },

  onTapControl(event) {
    if (this.data.phase !== 'playing' || this.data.pausedByHide) return;
    const idx = Number(event?.currentTarget?.dataset?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx > 2) return;
    if (!this.confirmGuard.canAccept()) return;
    this.setData({ controlFocusIndex: idx });
    if (idx === 2) {
      this.returnToIntro();
      return;
    }
    if (this.data.stage === 'active') {
      this.submitTempleDirection(idx === 0 ? 'left' : 'right');
    }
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
      ?.playClip(PROMPT_AUDIO.directionGuide, {
        timeoutMs: 12000,
        durationMs: 7000,
        fallbackText: '方向训练。保持坐姿平视前方校准，听到向左转或向右转后小幅转头，也可以滑动镜腿选择方向并单击确认。',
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

  startGame() {
    this.cancelRuntimeWork();
    this.rounds = createDirectionRounds();
    const snap = this.session.reset(this.rounds.length, 'calibrate');
    this.setData({
      phase: 'calibrate',
      roundNumber: 1,
      totalCount: snap.totalCount,
      correctCount: snap.correctCount,
      accuracyPercent: snap.accuracyPercent,
      templeOnlyMode: false,
      sensorStatusBadge: '',
      pausedByHide: false,
      guideAudioHint: '',
      calibrateFocusIndex: 0,
    });
    this.beginCalibration();
  },

  enterTempleOnlyMode() {
    this.cancelRuntimeWork();
    const gen = this.runGeneration;
    this.setData({
      phase: 'playing',
      templeOnlyMode: true,
      sensorStatusBadge: '镜腿控车模式',
      pausedByHide: false,
    });
    void this.startCurrentRound(gen);
  },

  beginCalibration() {
    this.cancelRuntimeWork();
    const gen = this.runGeneration;
    this.setData({
      phase: 'calibrate',
      calibratePercent: 10,
      calibrateText: '请保持坐姿平视前方',
      calibrateFocusIndex: 0,
      sensorStatusBadge: '',
      templeOnlyMode: false,
      carOffsetX: 0,
      carRotateDeg: 0,
      yawReadout: '正中 0°',
      footerHint: '正前方校准中 · 滑镜腿可跳过或退出',
    });

    this.audio?.playClip(PROMPT_AUDIO.directionCalibrate, {
      timeoutMs: 4000,
      durationMs: 2000,
      fallbackText: '请保持坐姿，平视前方。',
    });

    this.orientationSession = createOrientationSession({
      config: DIRECTION_SENSOR_CONFIG,
      onCalibrationProgress: (pct) => {
        if (gen !== this.runGeneration || this.unloaded) return;
        this.setData({ calibratePercent: pct });
      },
      onCalibrated: ({ mode }) => {
        if (gen !== this.runGeneration || this.unloaded) return;
        const badge = mode === 'gyroscope' ? '陀螺仪模式' : '';
        this.setData({
          phase: 'playing',
          calibratePercent: 100,
          sensorStatusBadge: badge,
          templeOnlyMode: false,
        });
        void this.startCurrentRound(gen);
      },
      onFallbackGyro: () => {
        if (gen !== this.runGeneration || this.unloaded) return;
        this.setData({
          sensorStatusBadge: '切换陀螺仪模式',
        });
      },
      onUnavailable: () => {
        if (gen !== this.runGeneration || this.unloaded) return;
        this.setData({
          phase: 'playing',
          templeOnlyMode: true,
          sensorStatusBadge: '镜腿控车模式',
        });
        void this.startCurrentRound(gen);
      },
      onReading: (reading) => {
        if (gen !== this.runGeneration || this.unloaded || this.data.pausedByHide) return;
        this.handleOrientationReading(reading, gen);
      },
    });

    this.orientationSession.start();
  },

  applyCarVisual(deltaYawDeg) {
    const maxYaw = DIRECTION_SENSOR_CONFIG.maxVisualYawDeg;
    const clamped = Math.max(-maxYaw, Math.min(maxYaw, deltaYawDeg));
    const ratio = clamped / maxYaw;
    const offsetX = Math.round(-ratio * CAR_MAX_OFFSET_PX);
    const rotateDeg = Math.round(-ratio * CAR_MAX_ROTATE_DEG);
    const degInt = Math.round(deltaYawDeg);
    const label = degInt > 0 ? `左 ${degInt}°` : degInt < 0 ? `右 ${Math.abs(degInt)}°` : '正中 0°';
    this.setData({
      carOffsetX: offsetX,
      carRotateDeg: rotateDeg,
      yawReadout: label,
    });
  },

  async startCurrentRound(gen) {
    if (gen !== this.runGeneration || this.unloaded) return;
    const snap = this.session.getSnapshot();
    const round = this.rounds[snap.roundIndex];
    if (!round) {
      this.finishSession();
      return;
    }

    if (this.countdownInterval != null) {
      clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }
    this.judge.reset();
    this.orientationSession?.resetGyroAngle();

    this.setData({
      roundNumber: round.roundNumber,
      totalCount: this.rounds.length,
      stage: 'prompt',
      targetDirection: round.direction,
      commandLabel: round.label,
      commandArrow: round.arrow,
      remainingSecText: `${(round.timeoutMs / 1000).toFixed(1)}s`,
      progressPercent: 100,
      controlFocusIndex: 0,
      carOffsetX: 0,
      carRotateDeg: 0,
      yawReadout: '正中 0°',
      feedbackText: '',
      footerHint: '听语音看箭头 · 播完后开始计时',
    });

    const audioSrc =
      round.direction === 'left' ? PROMPT_AUDIO.directionLeft : PROMPT_AUDIO.directionRight;
    await this.audio?.playClip(audioSrc, {
      timeoutMs: 3500,
      durationMs: 1100,
      fallbackText: `${round.label}。`,
    });
    if (gen !== this.runGeneration || this.unloaded || this.data.pausedByHide) return;

    this.enterActiveWindow(round, gen);
  },

  enterActiveWindow(round, gen) {
    if (gen !== this.runGeneration || this.unloaded) return;
    this.orientationSession?.resetGyroAngle();
    this.judge.startRound(round.direction);

    this.setData({
      stage: 'active',
      progressPercent: 100,
      remainingSecText: `${(round.timeoutMs / 1000).toFixed(1)}s`,
      footerHint: this.data.templeOnlyMode
        ? '前后滑镜腿选左右/退出 · 单击镜腿确认'
        : '小幅转头，或滑镜腿选左右/退出后单击',
    });

    const startedAt = Date.now();
    this.countdownInterval = setInterval(() => {
      if (gen !== this.runGeneration || this.unloaded || this.data.stage !== 'active') {
        clearInterval(this.countdownInterval);
        this.countdownInterval = null;
        return;
      }
      const elapsed = Date.now() - startedAt;
      const remainMs = Math.max(0, round.timeoutMs - elapsed);
      const pct = Math.max(0, Math.min(100, Math.round((remainMs / round.timeoutMs) * 100)));
      this.setData({
        progressPercent: pct,
        remainingSecText: `${(remainMs / 1000).toFixed(1)}s`,
      });
      if (remainMs <= 0) {
        clearInterval(this.countdownInterval);
        this.countdownInterval = null;
        this.finishCurrentRound(false, '× 已超时');
      }
    }, COUNTDOWN_TICK_MS);
  },

  handleOrientationReading(reading, gen) {
    const now = Date.now();
    const { stage } = this.data;

    if (stage === 'active') {
      const res = this.judge.update(reading.deltaYawDeg, reading.timestampMs);
      if (now - this.lastUiPaintMs >= 55 || res.status !== 'pending') {
        this.lastUiPaintMs = now;
        this.applyCarVisual(res.effectiveYawDeg);
      }
      if (res.status === 'correct') {
        this.finishCurrentRound(true, '✓ 转向正确');
      } else if (res.status === 'wrong') {
        this.finishCurrentRound(false, '× 方向反了');
      }
      return;
    }

    if (stage === 'recenter') {
      const res = this.judge.update(reading.deltaYawDeg, reading.timestampMs);
      if (now - this.lastUiPaintMs >= 65 || res.recentered) {
        this.lastUiPaintMs = now;
        this.applyCarVisual(res.deltaYawDeg);
      }
      if (res.recentered) {
        this.proceedAfterRecenter(gen);
      }
    }
  },

  finishCurrentRound(isCorrect, feedbackText) {
    if (this.data.stage !== 'active') return;
    if (this.countdownInterval != null) {
      clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }
    this.judge.reset();

    const snap = this.session.recordAnswer(isCorrect);
    this.setData({
      stage: 'feedback',
      correctCount: snap.correctCount,
      accuracyPercent: snap.accuracyPercent,
      feedbackCorrect: isCorrect,
      feedbackText,
      footerHint: '本轮已完成 · 准备下一轮',
    });

    this.audio?.playSfx(isCorrect ? 'correct' : 'wrong');

    const gen = this.runGeneration;
    this.scheduleTimer(() => {
      if (gen !== this.runGeneration || this.unloaded) return;
      const step = this.session.advanceRound();
      if (step.done) {
        this.finishSession();
        return;
      }
      this.enterRecenterStage(gen);
    }, FEEDBACK_HOLD_MS);
  },

  enterRecenterStage(gen) {
    if (gen !== this.runGeneration || this.unloaded) return;

    if (this.data.templeOnlyMode || this.orientationSession?.getMode() === 'gyroscope') {
      this.setData({
        stage: 'recenter',
        carOffsetX: 0,
        carRotateDeg: 0,
        yawReadout: '正中 0°',
        footerHint: '请回正车头 · 即将进入下一轮',
      });
      this.scheduleTimer(() => {
        if (gen !== this.runGeneration || this.unloaded) return;
        this.proceedAfterRecenter(gen);
      }, 900);
      return;
    }

    this.judge.startRecenter();
    this.setData({
      stage: 'recenter',
      footerHint: '请缓慢转回正前方 · 回正后继续',
    });
    this.audio?.playClip(PROMPT_AUDIO.directionRecenter, {
      timeoutMs: 3000,
      durationMs: 1800,
      fallbackText: '请缓慢转回正前方。',
    });
  },

  proceedAfterRecenter(gen) {
    if (gen !== this.runGeneration || this.unloaded) return;
    if (this.data.stage !== 'recenter') return;
    this.judge.reset();
    void this.startCurrentRound(gen);
  },

  finishSession() {
    this.cancelRuntimeWork();
    const snap = this.session.setPhase('result');
    this.setData({
      phase: 'result',
      correctCount: snap.correctCount,
      totalCount: snap.totalCount,
      accuracyPercent: snap.accuracyPercent,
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
        <text class="top-title">方向训练</text>
        <text class="top-meta">共 5 轮</text>
      </view>
      <view class="intro-body">
        <text class="intro-subtitle">听指令小幅左右转头控制赛车</text>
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
        <text class="top-title">方向 · 玩法说明</text>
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

    <!-- 阶段 3：校准页 -->
    <view class="shell" ink:if="{{phase === 'calibrate'}}">
      <view class="top-bar">
        <text class="top-title">方向 · 头部校准</text>
        <text class="top-meta">{{calibratePercent}}%</text>
      </view>
      <view class="calibrate-stage">
        <view class="reticle-box">
          <text class="reticle-mark">+</text>
        </view>
        <text class="calibrate-title">{{calibrateText}}</text>
        <view class="calibrate-bar-track">
          <view class="calibrate-bar-fill" style="width: {{calibratePercent}}%;"></view>
        </view>
        <view class="row-actions">
          <view class="row-btn row-btn-sm {{calibrateFocusIndex === 0 ? 'btn-focus' : ''}}" bindtap="onTapSkipCalibrate">
            <text class="btn-pointer" ink:if="{{calibrateFocusIndex === 0}}">▶</text>
            <text class="btn-label-sm {{calibrateFocusIndex === 0 ? 'btn-label-focus' : ''}}">用镜腿控车</text>
          </view>
          <view class="row-btn row-btn-sm {{calibrateFocusIndex === 1 ? 'btn-focus' : ''}}" bindtap="onTapMidExit">
            <text class="btn-pointer" ink:if="{{calibrateFocusIndex === 1}}">▶</text>
            <text class="btn-label-sm {{calibrateFocusIndex === 1 ? 'btn-label-focus' : ''}}">退出训练</text>
          </view>
        </view>
      </view>
      <view class="footer-bar">
        <text class="footer-text">{{footerHint}}</text>
      </view>
    </view>

    <!-- 阶段 4：训练过程 -->
    <view class="shell" ink:if="{{phase === 'playing'}}">
      <view class="top-bar">
        <text class="top-title">方向 · 第 {{roundNumber}}/{{totalCount}} 轮</text>
        <view class="top-right">
          <text class="top-badge" ink:if="{{sensorStatusBadge}}">{{sensorStatusBadge}}</text>
          <text class="top-meta">{{stage === 'recenter' ? '等待回正' : remainingSecText}}</text>
        </view>
      </view>

      <view class="progress-track" ink:if="{{!pausedByHide}}">
        <view class="progress-fill" style="width: {{stage === 'active' ? progressPercent : 100}}%;"></view>
      </view>

      <view class="pause-panel" ink:if="{{pausedByHide}}">
        <text class="pause-title">训练已暂停</text>
        <view class="row-actions">
          <view class="row-btn {{pauseFocusIndex === 0 ? 'btn-focus' : ''}}" bindtap="onTapPauseResume">
            <text class="btn-pointer" ink:if="{{pauseFocusIndex === 0}}">▶</text>
            <text class="btn-label {{pauseFocusIndex === 0 ? 'btn-label-focus' : ''}}">重新校准继续</text>
          </view>
          <view class="row-btn {{pauseFocusIndex === 1 ? 'btn-focus' : ''}}" bindtap="onTapMidExit">
            <text class="btn-pointer" ink:if="{{pauseFocusIndex === 1}}">▶</text>
            <text class="btn-label {{pauseFocusIndex === 1 ? 'btn-label-focus' : ''}}">退出训练</text>
          </view>
        </view>
      </view>

      <view class="drive-stage" ink:if="{{!pausedByHide}}">
        <view class="command-row" ink:if="{{stage === 'prompt' || stage === 'active'}}">
          <text class="command-arrow" ink:if="{{targetDirection === 'left'}}">{{commandArrow}}</text>
          <text class="command-text">{{commandLabel}}</text>
          <text class="command-arrow" ink:if="{{targetDirection === 'right'}}">{{commandArrow}}</text>
        </view>

        <view class="feedback-banner {{feedbackCorrect ? '' : 'feedback-banner-wrong'}}" ink:if="{{stage === 'feedback'}}">
          <text class="feedback-text">{{feedbackText}}</text>
        </view>

        <view class="recenter-banner" ink:if="{{stage === 'recenter'}}">
          <text class="recenter-text">请缓慢转回正前方</text>
        </view>

        <view class="road-viewport">
          <view class="road-edge road-edge-left"></view>
          <view class="road-center-line"></view>
          <view class="road-edge road-edge-right"></view>

          <view class="lane-markers">
            <text class="lane-tag {{targetDirection === 'left' && (stage === 'prompt' || stage === 'active') ? 'lane-tag-active' : ''}}">左道</text>
            <text class="lane-tag">{{yawReadout}}</text>
            <text class="lane-tag {{targetDirection === 'right' && (stage === 'prompt' || stage === 'active') ? 'lane-tag-active' : ''}}">右道</text>
          </view>

          <view
            class="car-sprite"
            style="transform: translateX({{carOffsetX}}px) rotate({{carRotateDeg}}deg);"
          >
            <view class="car-hood"></view>
            <view class="car-cabin">
              <text class="car-chevron">▲</text>
            </view>
            <view class="car-rear"></view>
          </view>
        </view>

        <!-- 始终可用的镜腿控制与中途退出栏 -->
        <view class="temple-control-row">
          <view
            class="ctrl-btn {{controlFocusIndex === 0 ? 'ctrl-btn-focus' : ''}}"
            data-index="0"
            bindtap="onTapControl"
          >
            <text class="ctrl-text {{controlFocusIndex === 0 ? 'ctrl-text-focus' : ''}}">{{controlFocusIndex === 0 ? '▶ ◀ 左转' : '◀ 左转'}}</text>
          </view>
          <view
            class="ctrl-btn {{controlFocusIndex === 1 ? 'ctrl-btn-focus' : ''}}"
            data-index="1"
            bindtap="onTapControl"
          >
            <text class="ctrl-text {{controlFocusIndex === 1 ? 'ctrl-text-focus' : ''}}">{{controlFocusIndex === 1 ? '▶ 右转 ▶' : '右转 ▶'}}</text>
          </view>
          <view
            class="ctrl-btn ctrl-btn-exit {{controlFocusIndex === 2 ? 'ctrl-btn-focus' : ''}}"
            data-index="2"
            bindtap="onTapControl"
          >
            <text class="ctrl-text {{controlFocusIndex === 2 ? 'ctrl-text-focus' : ''}}">{{controlFocusIndex === 2 ? '▶ 退出训练' : '退出训练'}}</text>
          </view>
        </view>
      </view>

      <view class="footer-bar">
        <text class="footer-text">{{footerHint}}</text>
      </view>
    </view>

    <!-- 阶段 5：结算页 -->
    <view class="shell" ink:if="{{phase === 'result'}}">
      <view class="top-bar">
        <text class="top-title">方向训练完成</text>
      </view>
      <view class="result-body">
        <text class="result-caption">本次正确率</text>
        <text class="result-percent">{{accuracyPercent}}%</text>
        <text class="result-detail">答对 {{correctCount}} / {{totalCount}} 轮</text>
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
  font-size: 19px;
  font-weight: bold;
  color: #40ff5e;
}

.top-right {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
}

.top-meta {
  font-size: 14px;
  font-family: monospace;
  color: rgba(64, 255, 94, 0.86);
}

.top-badge {
  font-size: 12px;
  color: #40ff5e;
  border: 1px solid #40ff5e;
  border-radius: 4px;
  padding: 1px 6px;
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
  color: rgba(64, 255, 94, 0.72);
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
  font-size: 17px;
  color: rgba(64, 255, 94, 0.9);
  flex: 1 1 auto;
}

.calibrate-stage {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}

.reticle-box {
  width: 52px;
  height: 52px;
  border: 2px solid #40ff5e;
  border-radius: 6px;
  background-color: rgba(64, 255, 94, 0.1);
  display: flex;
  align-items: center;
  justify-content: center;
}

.reticle-mark {
  font-size: 28px;
  font-family: monospace;
  color: #40ff5e;
}

.calibrate-title {
  font-size: 20px;
  font-weight: bold;
  color: #40ff5e;
}

.calibrate-bar-track {
  width: 260px;
  height: 6px;
  border: 1px solid rgba(64, 255, 94, 0.5);
  border-radius: 4px;
  overflow: hidden;
}

.calibrate-bar-fill {
  height: 6px;
  background-color: #40ff5e;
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

.drive-stage {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  padding: 6px 0;
  box-sizing: border-box;
}

.command-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  gap: 10px;
  height: 36px;
}

.command-arrow {
  font-size: 26px;
  color: #40ff5e;
}

.command-text {
  font-size: 26px;
  font-weight: bold;
  color: #40ff5e;
}

.feedback-banner {
  height: 36px;
  padding: 0 18px;
  border: 2px solid #40ff5e;
  border-radius: 4px;
  background-color: rgba(64, 255, 94, 0.16);
  display: flex;
  align-items: center;
  justify-content: center;
}

.feedback-banner-wrong {
  border-style: dashed;
  background-color: rgba(64, 255, 94, 0.06);
}

.feedback-text {
  font-size: 19px;
  font-weight: bold;
  color: #40ff5e;
}

.recenter-banner {
  height: 36px;
  padding: 0 16px;
  border: 1px dashed #40ff5e;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.recenter-text {
  font-size: 18px;
  font-weight: bold;
  color: #40ff5e;
}

.road-viewport {
  width: 100%;
  height: 132px;
  position: relative;
  border: 1px solid rgba(64, 255, 94, 0.36);
  border-radius: 6px;
  background-color: rgba(64, 255, 94, 0.05);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  padding-bottom: 12px;
  box-sizing: border-box;
  overflow: hidden;
}

.road-edge {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background-color: rgba(64, 255, 94, 0.45);
}

.road-edge-left {
  left: 72px;
}

.road-edge-right {
  right: 72px;
}

.road-center-line {
  position: absolute;
  top: 26px;
  bottom: 8px;
  left: 50%;
  width: 1px;
  border-left: 1px dashed rgba(64, 255, 94, 0.28);
}

.lane-markers {
  position: absolute;
  top: 6px;
  left: 14px;
  right: 14px;
  display: flex;
  flex-direction: row;
  justify-content: space-between;
}

.lane-tag {
  font-size: 13px;
  font-family: monospace;
  color: rgba(64, 255, 94, 0.62);
}

.lane-tag-active {
  color: #40ff5e;
  font-weight: bold;
}

.car-sprite {
  width: 48px;
  height: 70px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  border: 2px solid #40ff5e;
  border-radius: 6px;
  background-color: rgba(64, 255, 94, 0.16);
  padding: 4px 0;
  box-sizing: border-box;
  transition: transform 70ms linear;
}

.car-hood {
  width: 28px;
  height: 8px;
  border-bottom: 1px solid rgba(64, 255, 94, 0.52);
}

.car-cabin {
  display: flex;
  align-items: center;
  justify-content: center;
}

.car-chevron {
  font-size: 18px;
  color: #40ff5e;
  line-height: 1;
}

.car-rear {
  width: 32px;
  height: 8px;
  border-top: 1px solid rgba(64, 255, 94, 0.52);
}

.temple-control-row {
  width: 100%;
  display: flex;
  flex-direction: row;
  justify-content: space-between;
  gap: 8px;
}

.ctrl-btn {
  flex: 1 1 0;
  height: 36px;
  border: 1px solid rgba(64, 255, 94, 0.4);
  border-radius: 5px;
  background-color: #000000;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
}

.ctrl-btn-exit {
  border-style: dashed;
}

.ctrl-btn-focus {
  border: 2px solid #40ff5e;
  border-style: solid;
  background-color: #40ff5e;
}

.ctrl-text {
  font-size: 15px;
  font-weight: 500;
  color: rgba(64, 255, 94, 0.8);
}

.ctrl-text-focus {
  color: #000000;
  font-weight: bold;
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
