<script def>
{
  "navigationBarTitleText": "专注训练",
  "description": "扑克牌翻背平移换位目标追踪训练，共 5 轮递进。"
}
</script>

<script setup>
import wx from 'wx';
import { createAudioController, PROMPT_AUDIO } from '../../modules/audio-controller.js';
import {
  ATTENTION_GUIDE_ITEMS,
  applySwap,
  createAttentionRounds,
  getSwapAnimationClass,
} from '../../modules/data/attention-rounds.js';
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

const SHOW_TARGET_MS = 2800;
const FLIP_COVER_MS = 440;
const REVEAL_HOLD_MS = 1800;

export default {
  data: {
    phase: 'intro', // 'intro' | 'guide' | 'playing' | 'result'
    introFocusIndex: 0, // 0: 开始训练, 1: 玩法说明, 2: 返回首页
    guideFocusIndex: 0, // 0: 开始训练, 1: 返回入口
    guideItems: ATTENTION_GUIDE_ITEMS,
    guideAudioHint: '',

    roundNumber: 1,
    totalCount: 5,
    correctCount: 0,
    accuracyPercent: 0,

    stage: 'show_target', // 'show_target' | 'flip_cover' | 'shuffle' | 'choose' | 'reveal'
    stageLabel: '请记住目标牌',
    slots: [],
    targetCardId: '',
    // choose 阶段焦点：0=左牌, 1=中牌, 2=右牌, 3=退出训练
    focusedSlot: 1,
    pauseFocusIndex: 0, // 0=继续本轮, 1=退出训练
    swapDurationMs: 1100,
    feedbackCorrect: false,
    feedbackText: '',
    pausedByHide: false,
    footerHint: '记住带 ★ 的目标牌 · 马上扣盖换位',
  },

  onLoad() {
    this.navigating = false;
    this.unloaded = false;
    this.visible = false;
    this.runGeneration = 0;
    this.timers = new Set();
    this.navGuard = createNavGuard(180);
    this.confirmGuard = createConfirmGuard(280);
    this.doubleTapBack = createDoubleTapBackGuard();
    this.audio = createAudioController();
    this.session = createTrainingSession({
      gameId: 'attention',
      totalCount: 5,
      initialPhase: 'intro',
    });
    this.rounds = createAttentionRounds();
    this.pendingSwapResolve = null;
    this.pendingFlipResolve = null;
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
        stageLabel: '训练已暂停',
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
  },

  cancelRuntimeWork() {
    this.runGeneration += 1;
    this.clearAllTimers();
    this.pendingSwapResolve = null;
    this.pendingFlipResolve = null;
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
    if (phase === 'playing' && stage === 'choose') {
      // 0=左牌, 1=中牌, 2=右牌, 3=退出训练
      const nextSlot = (this.data.focusedSlot + delta + 4) % 4;
      this.setData({ focusedSlot: nextSlot });
    }
  },

  handleConfirmAction() {
    const { phase, introFocusIndex, guideFocusIndex, pauseFocusIndex, stage, pausedByHide } =
      this.data;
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
          this.startCurrentRound();
        } else {
          this.returnToIntro();
        }
        return;
      }
      if (stage === 'choose') {
        if (this.data.focusedSlot === 3) {
          this.returnToIntro();
        } else {
          this.submitChoice(this.data.focusedSlot);
        }
      } else {
        // 换位或展示阶段单击镜腿也可随时安全退出回入口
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

  onTapMidExit() {
    if (!this.confirmGuard.canAccept()) return;
    this.returnToIntro();
  },

  onTapPauseResume() {
    if (!this.confirmGuard.canAccept()) return;
    this.setData({ pausedByHide: false });
    this.startCurrentRound();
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
      ?.playClip(PROMPT_AUDIO.attentionGuide, {
        timeoutMs: 12000,
        durationMs: 7200,
        fallbackText: '专注训练。先记住带星号的目标扑克牌，牌扣盖换位时紧盯它移动，停稳后前后滑动镜腿选牌并单击确认。',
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
    this.rounds = createAttentionRounds();
    const snap = this.session.reset(this.rounds.length, 'playing');
    this.setData({
      phase: 'playing',
      roundNumber: 1,
      totalCount: snap.totalCount,
      correctCount: snap.correctCount,
      accuracyPercent: snap.accuracyPercent,
      pausedByHide: false,
      guideAudioHint: '',
    });
    this.startCurrentRound();
  },

  startCurrentRound() {
    this.cancelRuntimeWork();
    const gen = this.runGeneration;
    const snap = this.session.getSnapshot();
    const round = this.rounds[snap.roundIndex];
    if (!round) {
      this.finishSession();
      return;
    }

    const initialSlots = round.cards.map((card, idx) => ({
      ...card,
      slotIndex: idx,
      isTarget: card.id === round.targetCardId,
      faceDown: false,
      animClass: '',
    }));

    this.setData({
      roundNumber: round.roundNumber,
      totalCount: this.rounds.length,
      stage: 'show_target',
      stageLabel: '请记住带★的牌',
      slots: initialSlots,
      targetCardId: round.targetCardId,
      focusedSlot: 1,
      swapDurationMs: round.swapDurationMs,
      feedbackText: '',
      pausedByHide: false,
      footerHint: '记住带 ★ 的牌，马上扣盖 · 单击镜腿可退出',
    });

    this.audio?.playClip(PROMPT_AUDIO.attentionRemember, {
      timeoutMs: 4000,
      durationMs: 1800,
      fallbackText: '请记住这张目标牌。',
    });

    this.scheduleTimer(() => {
      if (gen !== this.runGeneration) return;
      void this.runFlipAndShuffle(round, gen);
    }, SHOW_TARGET_MS);
  },

  async runFlipAndShuffle(round, gen) {
    if (gen !== this.runGeneration || this.unloaded) return;

    const flippingSlots = this.data.slots.map((slot) => ({
      ...slot,
      animClass: 'card-flip-cover',
    }));
    this.setData({
      stage: 'flip_cover',
      stageLabel: '牌面扣盖中',
      slots: flippingSlots,
      footerHint: '紧盯目标牌 · 单击镜腿可随时退出',
    });

    this.scheduleTimer(() => {
      if (gen !== this.runGeneration) return;
      const coveredSlots = this.data.slots.map((slot) => ({
        ...slot,
        faceDown: true,
      }));
      this.setData({ slots: coveredSlots });
    }, Math.round(FLIP_COVER_MS / 2));

    await this.waitAnimationOrTimeout('flip', FLIP_COVER_MS + 140, gen);
    if (gen !== this.runGeneration || this.unloaded) return;

    const cleanCovered = this.data.slots.map((slot) => ({
      ...slot,
      faceDown: true,
      animClass: '',
    }));
    this.setData({
      stage: 'shuffle',
      stageLabel: '换位中，请紧盯',
      slots: cleanCovered,
      footerHint: '眼睛紧盯目标牌 · 单击镜腿可退出',
    });

    await this.waitMs(220, gen);
    for (let stepIdx = 0; stepIdx < round.swaps.length; stepIdx += 1) {
      if (gen !== this.runGeneration || this.unloaded) return;
      const pair = round.swaps[stepIdx];
      const movingSlots = this.data.slots.map((slot, idx) => ({
        ...slot,
        animClass: getSwapAnimationClass(idx, pair),
      }));
      this.setData({
        stageLabel: `换位 ${stepIdx + 1}/${round.swaps.length}`,
        slots: movingSlots,
      });

      await this.waitAnimationOrTimeout('swap', round.swapDurationMs + 160, gen);
      if (gen !== this.runGeneration || this.unloaded) return;

      const swapped = applySwap(this.data.slots, pair).map((slot, idx) => ({
        ...slot,
        slotIndex: idx,
        animClass: '',
      }));
      this.setData({ slots: swapped });

      if (stepIdx < round.swaps.length - 1) {
        await this.waitMs(round.pauseBetweenSwapsMs, gen);
      }
    }

    if (gen !== this.runGeneration || this.unloaded) return;

    this.setData({
      stage: 'choose',
      stageLabel: '请找出刚才的牌',
      focusedSlot: 1,
      footerHint: '前后滑镜腿选牌/退出 · 单击镜腿确认',
    });
    this.audio?.playClip(PROMPT_AUDIO.attentionChoose, {
      timeoutMs: 4000,
      durationMs: 2200,
      fallbackText: '请前后滑动镜腿找出刚才的牌。',
    });
  },

  waitMs(ms, gen) {
    return new Promise((resolve) => {
      if (gen !== this.runGeneration || this.unloaded) {
        resolve();
        return;
      }
      this.scheduleTimer(resolve, ms);
    });
  },

  waitAnimationOrTimeout(kind, fallbackMs, gen) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (kind === 'flip' && this.pendingFlipResolve === finish) {
          this.pendingFlipResolve = null;
        }
        if (kind === 'swap' && this.pendingSwapResolve === finish) {
          this.pendingSwapResolve = null;
        }
        resolve();
      };
      if (kind === 'flip') this.pendingFlipResolve = finish;
      if (kind === 'swap') this.pendingSwapResolve = finish;
      this.scheduleTimer(() => {
        if (gen !== this.runGeneration) {
          finish();
          return;
        }
        finish();
      }, fallbackMs);
    });
  },

  onCardAnimationDone(event) {
    const name = String(event?.animationName || event?.detail?.animationName || '');
    if (name === 'card-flip-cover' && this.pendingFlipResolve) {
      this.pendingFlipResolve();
      return;
    }
    if (name.startsWith('swap-') && this.pendingSwapResolve) {
      this.pendingSwapResolve();
    }
  },

  onTapSlot(event) {
    if (this.data.phase !== 'playing' || this.data.pausedByHide) return;
    if (this.data.stage !== 'choose') return;
    const idx = Number(event?.currentTarget?.dataset?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx > 2) return;
    if (!this.confirmGuard.canAccept()) return;
    this.setData({ focusedSlot: idx });
    this.submitChoice(idx);
  },

  submitChoice(slotIndex) {
    if (this.data.stage !== 'choose') return;
    const chosen = this.data.slots[slotIndex];
    if (!chosen) return;

    const isCorrect = chosen.id === this.data.targetCardId;
    const snap = this.session.recordAnswer(isCorrect);
    const revealedSlots = this.data.slots.map((slot, idx) => ({
      ...slot,
      faceDown: !(idx === slotIndex || slot.isTarget),
      animClass: '',
    }));

    this.setData({
      stage: 'reveal',
      slots: revealedSlots,
      correctCount: snap.correctCount,
      accuracyPercent: snap.accuracyPercent,
      feedbackCorrect: isCorrect,
      feedbackText: isCorrect ? '✓ 回答正确' : '× 回答错误',
      stageLabel: isCorrect ? '找对了目标牌' : '目标牌在★位置',
      footerHint: '已揭晓结果 · 即将进入下一轮',
    });

    this.audio?.playSfx(isCorrect ? 'correct' : 'wrong');

    const gen = this.runGeneration;
    this.scheduleTimer(() => {
      if (gen !== this.runGeneration || this.unloaded) return;
      const step = this.session.advanceRound();
      if (step.done) {
        this.finishSession();
      } else {
        this.startCurrentRound();
      }
    }, REVEAL_HOLD_MS);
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
        <text class="top-title">专注训练</text>
        <text class="top-meta">共 5 轮</text>
      </view>
      <view class="intro-body">
        <text class="intro-subtitle">紧盯目标扑克牌，找出换位后的位置</text>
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
        <text class="top-title">专注 · 玩法说明</text>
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
        <text class="top-title">专注 · 第 {{roundNumber}}/{{totalCount}} 轮</text>
        <view class="top-right">
          <text class="top-meta">{{stageLabel}}</text>
          <view
            class="mini-exit {{stage === 'choose' && focusedSlot === 3 ? 'mini-exit-focus' : ''}}"
            bindtap="onTapMidExit"
          >
            <text class="mini-exit-text {{stage === 'choose' && focusedSlot === 3 ? 'mini-exit-text-focus' : ''}}">{{stage === 'choose' && focusedSlot === 3 ? '▶ 退出训练' : '退出训练'}}</text>
          </view>
        </view>
      </view>

      <view class="pause-panel" ink:if="{{pausedByHide}}">
        <text class="pause-title">训练已暂停</text>
        <view class="row-actions">
          <view class="row-btn {{pauseFocusIndex === 0 ? 'btn-focus' : ''}}" bindtap="onTapPauseResume">
            <text class="btn-pointer" ink:if="{{pauseFocusIndex === 0}}">▶</text>
            <text class="btn-label {{pauseFocusIndex === 0 ? 'btn-label-focus' : ''}}">继续本轮</text>
          </view>
          <view class="row-btn {{pauseFocusIndex === 1 ? 'btn-focus' : ''}}" bindtap="onTapMidExit">
            <text class="btn-pointer" ink:if="{{pauseFocusIndex === 1}}">▶</text>
            <text class="btn-label {{pauseFocusIndex === 1 ? 'btn-label-focus' : ''}}">退出训练</text>
          </view>
        </view>
      </view>

      <view class="arena" ink:if="{{!pausedByHide}}">
        <view class="cards-row">
          <view
            class="card-slot"
            ink:for="{{slots}}"
            ink:key="id"
            data-index="{{index}}"
            bindtap="onTapSlot"
          >
            <view
              class="poker-card {{item.faceDown ? 'poker-back' : 'poker-face'}} {{item.isTarget && !item.faceDown ? 'poker-target' : ''}} {{stage === 'choose' && focusedSlot === index ? 'poker-focus' : ''}} {{item.animClass}}"
              style="animation-duration: {{stage === 'flip_cover' ? 440 : swapDurationMs}}ms;"
              bindanimationend="onCardAnimationDone"
              bindanimationcancel="onCardAnimationDone"
            >
              <view class="card-inner" ink:if="{{!item.faceDown}}">
                <text class="card-badge" ink:if="{{item.isTarget}}">★ 目标</text>
                <text class="card-badge-empty" ink:if="{{!item.isTarget}}">普通</text>
                <text class="card-suit">{{item.suit}}</text>
                <text class="card-rank">{{item.rank}}</text>
              </view>
              <view class="card-back-inner" ink:if="{{item.faceDown}}">
                <text class="back-pattern">◇ ◇</text>
                <text class="back-label">{{stage === 'choose' && focusedSlot === index ? '选这张' : '牌背'}}</text>
                <text class="back-pattern">◇ ◇</text>
              </view>
            </view>

            <view class="slot-caption">
              <text class="slot-focus-tag" ink:if="{{stage === 'choose' && focusedSlot === index}}">▶ 当前选中</text>
              <text class="slot-pos" ink:if="{{stage !== 'choose' || focusedSlot !== index}}">{{index === 0 ? '左侧' : (index === 1 ? '中间' : '右侧')}}</text>
            </view>
          </view>
        </view>

        <view
          class="feedback-banner {{feedbackCorrect ? '' : 'feedback-banner-wrong'}}"
          ink:if="{{stage === 'reveal' && feedbackText}}"
        >
          <text class="feedback-text">{{feedbackText}}</text>
        </view>
      </view>

      <view class="footer-bar">
        <text class="footer-text">{{footerHint}}</text>
      </view>
    </view>

    <!-- 阶段 4：结算页 -->
    <view class="shell" ink:if="{{phase === 'result'}}">
      <view class="top-bar">
        <text class="top-title">专注训练完成</text>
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
  --ink-secondary: rgba(64, 255, 94, 0.56);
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
  color: rgba(64, 255, 94, 0.84);
}

.top-badge {
  font-size: 13px;
  color: #40ff5e;
  border: 1px solid #40ff5e;
  border-radius: 4px;
  padding: 1px 6px;
}

.mini-exit {
  padding: 2px 8px;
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
  gap: 16px;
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
  font-size: 18px;
  color: #40ff5e;
}

.btn-label {
  font-size: 19px;
  font-weight: 500;
  color: rgba(64, 255, 94, 0.7);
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

.arena {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.cards-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  gap: 20px;
}

.card-slot {
  width: 124px;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.poker-card {
  width: 124px;
  height: 152px;
  border: 1px solid rgba(64, 255, 94, 0.45);
  border-radius: 6px;
  background-color: #000000;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  animation-timing-function: ease-in-out;
  animation-fill-mode: forwards;
}

.poker-back {
  border: 1px solid rgba(64, 255, 94, 0.42);
  background-color: rgba(64, 255, 94, 0.06);
}

.poker-target {
  border: 2px solid #40ff5e;
  background-color: rgba(64, 255, 94, 0.16);
}

.poker-focus {
  border: 3px solid #40ff5e;
  background-color: rgba(64, 255, 94, 0.2);
}

.card-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  height: 128px;
}

.card-badge {
  font-size: 14px;
  font-weight: bold;
  color: #000000;
  background-color: #40ff5e;
  border-radius: 3px;
  padding: 1px 8px;
}

.card-badge-empty {
  font-size: 12px;
  color: rgba(64, 255, 94, 0.35);
}

.card-suit {
  font-size: 32px;
  color: #40ff5e;
  line-height: 1.1;
}

.card-rank {
  font-size: 30px;
  font-family: monospace;
  font-weight: bold;
  color: #40ff5e;
  line-height: 1.1;
}

.card-back-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  height: 104px;
}

.back-pattern {
  font-size: 18px;
  color: rgba(64, 255, 94, 0.56);
}

.back-label {
  font-size: 17px;
  font-weight: bold;
  color: #40ff5e;
}

.slot-caption {
  height: 28px;
  margin-top: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.slot-focus-tag {
  font-size: 14px;
  font-weight: bold;
  color: #000000;
  background-color: #40ff5e;
  padding: 1px 8px;
  border-radius: 3px;
}

.slot-pos {
  font-size: 14px;
  color: rgba(64, 255, 94, 0.58);
}

.feedback-banner {
  margin-top: 6px;
  padding: 5px 16px;
  border: 2px solid #40ff5e;
  border-radius: 4px;
  background-color: rgba(64, 255, 94, 0.16);
}

.feedback-banner-wrong {
  border-style: dashed;
  background-color: rgba(64, 255, 94, 0.06);
}

.feedback-text {
  font-size: 18px;
  font-weight: bold;
  color: #40ff5e;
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

.card-flip-cover {
  animation-name: card-flip-cover;
}
.swap-0-to-1-up {
  animation-name: swap-0-to-1-up;
}
.swap-1-to-0-down {
  animation-name: swap-1-to-0-down;
}
.swap-1-to-2-up {
  animation-name: swap-1-to-2-up;
}
.swap-2-to-1-down {
  animation-name: swap-2-to-1-down;
}
.swap-0-to-2-up {
  animation-name: swap-0-to-2-up;
}
.swap-2-to-0-down {
  animation-name: swap-2-to-0-down;
}

@keyframes card-flip-cover {
  0% { transform: scaleX(1); }
  50% { transform: scaleX(0.05); }
  100% { transform: scaleX(1); }
}
@keyframes swap-0-to-1-up {
  0% { transform: translate(0px, 0px); }
  50% { transform: translate(72px, -22px); }
  100% { transform: translate(144px, 0px); }
}
@keyframes swap-1-to-0-down {
  0% { transform: translate(0px, 0px); }
  50% { transform: translate(-72px, 22px); }
  100% { transform: translate(-144px, 0px); }
}
@keyframes swap-1-to-2-up {
  0% { transform: translate(0px, 0px); }
  50% { transform: translate(72px, -22px); }
  100% { transform: translate(144px, 0px); }
}
@keyframes swap-2-to-1-down {
  0% { transform: translate(0px, 0px); }
  50% { transform: translate(-72px, 22px); }
  100% { transform: translate(-144px, 0px); }
}
@keyframes swap-0-to-2-up {
  0% { transform: translate(0px, 0px); }
  50% { transform: translate(144px, -26px); }
  100% { transform: translate(288px, 0px); }
}
@keyframes swap-2-to-0-down {
  0% { transform: translate(0px, 0px); }
  50% { transform: translate(-144px, 26px); }
  100% { transform: translate(-288px, 0px); }
}
</style>
