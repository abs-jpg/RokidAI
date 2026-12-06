<script def>
{
  "navigationBarTitleText": "记忆训练",
  "description": "购物清单顺序记忆与无干扰项回忆训练，共 5 轮递进。"
}
</script>

<script setup>
import wx from 'wx';
import { createAudioController, PROMPT_AUDIO } from '../../modules/audio-controller.js';
import {
  createMemoryRounds,
  isMemorySequenceCorrect,
  MEMORY_GUIDE_ITEMS,
} from '../../modules/data/memory-lists.js';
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

const FEEDBACK_HOLD_MS = 2200;
const COUNTDOWN_TICK_MS = 100;

export default {
  data: {
    phase: 'intro', // 'intro' | 'guide' | 'playing' | 'result'
    introFocusIndex: 0, // 0: 开始训练, 1: 玩法说明, 2: 返回首页
    guideFocusIndex: 0, // 0: 开始训练, 1: 返回入口
    guideItems: MEMORY_GUIDE_ITEMS,
    guideAudioHint: '',

    roundNumber: 1,
    totalCount: 5,
    correctCount: 0,
    accuracyPercent: 0,

    stage: 'memorize', // 'memorize' | 'recall' | 'feedback'
    memorizeItems: [],
    isCompactList: false,
    remainingSecText: '8s',
    progressPercent: 100,

    pickedSlots: [],
    remainingOptions: [],
    // recall 焦点：0..remainingOptions.length-1 为商品，remainingOptions.length 为“退出训练”
    focusedOptionIndex: 0,
    nextSlotNumber: 1,
    pauseFocusIndex: 0,

    feedbackCorrect: false,
    feedbackText: '',
    expectedOrderText: '',
    pausedByHide: false,
    footerHint: '按序号记住清单 · 单击镜腿可随时退出',
  },

  onLoad() {
    this.navigating = false;
    this.unloaded = false;
    this.visible = false;
    this.runGeneration = 0;
    this.timers = new Set();
    this.countdownInterval = null;
    this.navGuard = createNavGuard(180);
    this.confirmGuard = createConfirmGuard(300);
    this.doubleTapBack = createDoubleTapBackGuard();
    this.audio = createAudioController();
    this.session = createTrainingSession({
      gameId: 'memory',
      totalCount: 5,
      initialPhase: 'intro',
    });
    this.rounds = createMemoryRounds();
    this.pickedWords = [];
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

  cancelRuntimeWork() {
    this.runGeneration += 1;
    this.clearAllTimers();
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
    const { phase, stage, pausedByHide, remainingOptions } = this.data;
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
    if (phase === 'playing' && stage === 'recall') {
      const count = remainingOptions.length + 1; // 末项为“退出训练”
      const next = (this.data.focusedOptionIndex + delta + count) % count;
      this.setData({ focusedOptionIndex: next });
    }
  },

  handleConfirmAction() {
    const {
      phase,
      introFocusIndex,
      guideFocusIndex,
      pauseFocusIndex,
      stage,
      pausedByHide,
      remainingOptions,
      focusedOptionIndex,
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
          this.startCurrentRound();
        } else {
          this.returnToIntro();
        }
        return;
      }
      if (stage === 'recall') {
        if (focusedOptionIndex >= remainingOptions.length) {
          this.returnToIntro();
        } else {
          this.pickOption(focusedOptionIndex);
        }
      } else {
        // 记忆或反馈阶段单击镜腿可随时中途退出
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
      ?.playClip(PROMPT_AUDIO.memoryGuide, {
        timeoutMs: 12000,
        durationMs: 6500,
        fallbackText: '记忆训练。先按序号记住购物清单，清单消失后前后滑动镜腿按原顺序依次选出商品。',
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
    this.rounds = createMemoryRounds();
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

    this.pickedWords = [];
    const memorizeItems = round.items.map((name, idx) => ({
      id: `m-${round.roundNumber}-${idx}`,
      order: idx + 1,
      name,
    }));

    this.setData({
      roundNumber: round.roundNumber,
      totalCount: this.rounds.length,
      stage: 'memorize',
      memorizeItems,
      isCompactList: round.itemCount >= 4,
      remainingSecText: `${Math.ceil(round.memorizeMs / 1000)}s`,
      progressPercent: 100,
      feedbackText: '',
      expectedOrderText: '',
      pausedByHide: false,
      footerHint: '按序号记住购物清单 · 单击镜腿可退出',
    });

    this.audio?.playClip(PROMPT_AUDIO.memoryStart, {
      timeoutMs: 4000,
      durationMs: 2100,
      fallbackText: '请按顺序记住购物清单。',
    });

    const startedAt = Date.now();
    this.countdownInterval = setInterval(() => {
      if (gen !== this.runGeneration || this.unloaded) {
        clearInterval(this.countdownInterval);
        this.countdownInterval = null;
        return;
      }
      const elapsed = Date.now() - startedAt;
      const remainMs = Math.max(0, round.memorizeMs - elapsed);
      const pct = Math.max(0, Math.min(100, Math.round((remainMs / round.memorizeMs) * 100)));
      const secText = `${Math.max(1, Math.ceil(remainMs / 1000))}s`;
      this.setData({
        progressPercent: pct,
        remainingSecText: remainMs > 0 ? secText : '0s',
      });
      if (remainMs <= 0) {
        clearInterval(this.countdownInterval);
        this.countdownInterval = null;
        this.enterRecallStage(round, gen);
      }
    }, COUNTDOWN_TICK_MS);
  },

  buildPickedSlots(totalItems, pickedWords) {
    const slots = [];
    for (let i = 0; i < totalItems; i += 1) {
      const value = pickedWords[i] || '';
      const isCurrent = i === pickedWords.length;
      slots.push({
        id: `slot-${i}`,
        order: i + 1,
        value: value || (isCurrent ? '?' : '—'),
        filled: Boolean(value),
        isCurrent,
      });
    }
    return slots;
  },

  enterRecallStage(round, gen) {
    if (gen !== this.runGeneration || this.unloaded) return;
    const options = round.options.map((name, idx) => ({
      id: `opt-${round.roundNumber}-${idx}-${name}`,
      name,
    }));

    this.setData({
      stage: 'recall',
      pickedSlots: this.buildPickedSlots(round.itemCount, this.pickedWords),
      remainingOptions: options,
      focusedOptionIndex: 0,
      nextSlotNumber: 1,
      footerHint: '前后滑镜腿切商品/退出 · 单击按序选入',
    });
    this.audio?.playClip(PROMPT_AUDIO.memoryRecall, {
      timeoutMs: 4000,
      durationMs: 2400,
      fallbackText: '请前后滑动镜腿按顺序选出刚才的商品。',
    });
  },

  onTapOption(event) {
    if (this.data.phase !== 'playing' || this.data.pausedByHide) return;
    if (this.data.stage !== 'recall') return;
    const idx = Number(event?.currentTarget?.dataset?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.data.remainingOptions.length) return;
    if (!this.confirmGuard.canAccept()) return;
    this.pickOption(idx);
  },

  pickOption(optionIndex) {
    const options = this.data.remainingOptions;
    if (optionIndex < 0 || optionIndex >= options.length) return;
    const snap = this.session.getSnapshot();
    const round = this.rounds[snap.roundIndex];
    if (!round) return;

    const chosen = options[optionIndex];
    this.pickedWords.push(chosen.name);

    const nextRemaining = options.filter((_, idx) => idx !== optionIndex);
    const nextFocus =
      nextRemaining.length === 0 ? 0 : Math.min(optionIndex, nextRemaining.length - 1);

    const updatedSlots = this.buildPickedSlots(round.itemCount, this.pickedWords);

    if (nextRemaining.length === 0) {
      this.evaluateRound(round, updatedSlots);
      return;
    }

    this.setData({
      pickedSlots: updatedSlots,
      remainingOptions: nextRemaining,
      focusedOptionIndex: nextFocus,
      nextSlotNumber: this.pickedWords.length + 1,
    });
  },

  evaluateRound(round, updatedSlots) {
    const isCorrect = isMemorySequenceCorrect(round.items, this.pickedWords);
    const snap = this.session.recordAnswer(isCorrect);

    this.setData({
      stage: 'feedback',
      pickedSlots: updatedSlots,
      remainingOptions: [],
      correctCount: snap.correctCount,
      accuracyPercent: snap.accuracyPercent,
      feedbackCorrect: isCorrect,
      feedbackText: isCorrect ? '✓ 顺序完全正确' : '× 顺序有误',
      expectedOrderText: `正确顺序：${round.items.join(' → ')}`,
      footerHint: '已核对顺序 · 即将进入下一轮',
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
        <text class="top-title">记忆训练</text>
        <text class="top-meta">共 5 轮</text>
      </view>
      <view class="intro-body">
        <text class="intro-subtitle">记住购物清单，按原顺序选出商品</text>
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
        <text class="top-title">记忆 · 玩法说明</text>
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
        <text class="top-title">记忆 · 第 {{roundNumber}}/{{totalCount}} 轮</text>
        <view class="top-right">
          <text class="top-meta" ink:if="{{stage === 'memorize'}}">倒计时 {{remainingSecText}}</text>
          <text class="top-meta" ink:if="{{stage === 'recall'}}">选第 {{nextSlotNumber}} 项</text>
          <text class="top-meta" ink:if="{{stage === 'feedback'}}">本轮结果</text>
          <view
            class="mini-exit {{stage === 'recall' && focusedOptionIndex === remainingOptions.length ? 'mini-exit-focus' : ''}}"
            bindtap="onTapMidExit"
          >
            <text class="mini-exit-text {{stage === 'recall' && focusedOptionIndex === remainingOptions.length ? 'mini-exit-text-focus' : ''}}">{{stage === 'recall' && focusedOptionIndex === remainingOptions.length ? '▶ 退出训练' : '退出训练'}}</text>
          </view>
        </view>
      </view>

      <view class="progress-track" ink:if="{{!pausedByHide && stage === 'memorize'}}">
        <view class="progress-fill" style="width: {{progressPercent}}%;"></view>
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

      <view class="stage-box" ink:if="{{!pausedByHide && stage === 'memorize'}}">
        <text class="stage-prompt">请按序号记住购物清单</text>
        <view class="list-grid {{isCompactList ? 'list-grid-two' : 'list-grid-one'}}">
          <view class="memorize-row" ink:for="{{memorizeItems}}" ink:key="id">
            <text class="memorize-order">{{item.order}}.</text>
            <text class="memorize-name">{{item.name}}</text>
          </view>
        </view>
      </view>

      <view class="stage-box recall-box" ink:if="{{!pausedByHide && stage === 'recall'}}">
        <view class="slots-panel">
          <view
            class="order-slot {{item.isCurrent ? 'order-slot-current' : ''}} {{item.filled ? 'order-slot-filled' : ''}}"
            ink:for="{{pickedSlots}}"
            ink:key="id"
          >
            <text class="slot-num">{{item.order}}.</text>
            <text class="slot-val {{item.isCurrent ? 'slot-val-current' : ''}}">{{item.value}}</text>
          </view>
        </view>

        <view class="options-grid">
          <view
            class="option-btn {{focusedOptionIndex === index ? 'option-btn-focus' : ''}}"
            ink:for="{{remainingOptions}}"
            ink:key="id"
            data-index="{{index}}"
            bindtap="onTapOption"
          >
            <text class="option-pointer" ink:if="{{focusedOptionIndex === index}}">▶</text>
            <text class="option-num">[{{index + 1}}]</text>
            <text class="option-name {{focusedOptionIndex === index ? 'option-name-focus' : ''}}">{{item.name}}</text>
          </view>
        </view>
      </view>

      <view class="stage-box feedback-box" ink:if="{{!pausedByHide && stage === 'feedback'}}">
        <view class="feedback-banner {{feedbackCorrect ? '' : 'feedback-banner-wrong'}}">
          <text class="feedback-text">{{feedbackText}}</text>
        </view>
        <text class="expected-order">{{expectedOrderText}}</text>
      </view>

      <view class="footer-bar">
        <text class="footer-text">{{footerHint}}</text>
      </view>
    </view>

    <!-- 阶段 4：结算页 -->
    <view class="shell" ink:if="{{phase === 'result'}}">
      <view class="top-bar">
        <text class="top-title">记忆训练完成</text>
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
  font-family: monospace;
  color: rgba(64, 255, 94, 0.86);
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

.stage-box {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 6px 0;
  overflow: hidden;
  box-sizing: border-box;
}

.stage-prompt {
  font-size: 16px;
  color: rgba(64, 255, 94, 0.72);
  margin-bottom: 10px;
}

.list-grid {
  width: 100%;
  display: grid;
  gap: 10px;
}

.list-grid-one {
  grid-template-columns: 1fr;
  width: 280px;
}

.list-grid-two {
  grid-template-columns: 1fr 1fr;
}

.memorize-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  height: 46px;
  padding: 0 14px;
  border: 1px solid rgba(64, 255, 94, 0.48);
  border-left: 3px solid #40ff5e;
  border-radius: 6px;
  background-color: rgba(64, 255, 94, 0.08);
  box-sizing: border-box;
}

.memorize-order {
  font-size: 20px;
  font-family: monospace;
  font-weight: bold;
  color: #40ff5e;
  width: 30px;
}

.memorize-name {
  font-size: 22px;
  font-weight: bold;
  color: #40ff5e;
}

.recall-box {
  justify-content: space-between;
  padding: 6px 0;
}

.slots-panel {
  width: 100%;
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid rgba(64, 255, 94, 0.28);
}

.order-slot {
  display: flex;
  flex-direction: row;
  align-items: center;
  height: 34px;
  padding: 0 10px;
  border: 1px solid rgba(64, 255, 94, 0.28);
  border-radius: 4px;
  background-color: #000000;
  box-sizing: border-box;
}

.order-slot-filled {
  border-color: rgba(64, 255, 94, 0.55);
  background-color: rgba(64, 255, 94, 0.08);
}

.order-slot-current {
  border: 2px solid #40ff5e;
  background-color: rgba(64, 255, 94, 0.18);
}

.slot-num {
  font-size: 14px;
  font-family: monospace;
  color: rgba(64, 255, 94, 0.68);
  margin-right: 4px;
}

.slot-val {
  font-size: 16px;
  color: rgba(64, 255, 94, 0.84);
}

.slot-val-current {
  color: #40ff5e;
  font-weight: bold;
}

.options-grid {
  width: 100%;
  flex: 1 1 auto;
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  align-content: center;
  justify-content: center;
  gap: 10px;
  padding-top: 6px;
}

.option-btn {
  width: 140px;
  height: 46px;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: flex-start;
  padding: 0 10px;
  border: 1px solid rgba(64, 255, 94, 0.38);
  border-radius: 6px;
  background-color: #000000;
  box-sizing: border-box;
}

.option-btn-focus {
  border: 2px solid #40ff5e;
  border-left: 6px solid #40ff5e;
  background-color: rgba(64, 255, 94, 0.2);
}

.option-pointer {
  font-size: 16px;
  color: #40ff5e;
  margin-right: 4px;
}

.option-num {
  font-size: 14px;
  font-family: monospace;
  color: rgba(64, 255, 94, 0.62);
  margin-right: 5px;
}

.option-name {
  font-size: 19px;
  font-weight: 500;
  color: rgba(64, 255, 94, 0.72);
}

.option-name-focus {
  color: #40ff5e;
  font-weight: bold;
}

.feedback-box {
  gap: 16px;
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

.expected-order {
  font-size: 18px;
  color: rgba(64, 255, 94, 0.9);
  text-align: center;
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
