<script def>
{
  "usingComponents": {}
}
</script>

<script setup>
import wx from 'wx'
import { getSongById } from '../../utils/songData.js'
import { submitScore } from '../../utils/leaderboard.js'
import { getSongFromLibrary } from '../../utils/songLibrary.js'
import { MISTAKE_BOOK_URL } from '../../utils/mistakeBook.js'
import { calculateSoloScore, LAST_RECORDING_KEY } from '../../utils/soloScore.js'
import { readStorage } from '../../utils/asyncStorage.js'
import { withDeadline } from '../../utils/deadline.js'
import { navigatePage } from '../../utils/pageNavigation.js'
import { PhraseBackInput } from '../../utils/phraseNavigation.js'
import { clearDownloadInputPage, isDownloadReturnEcho, rememberDownloadReturn, setDownloadInputPage, takeDownloadInput } from '../../utils/downloadReturn.js'

const UPLOAD_ACTION = '上传成绩'
const RESULT_HINT = '滑动选择 · 单击确认 · 双击返回'
const DIRECTIONS = { ArrowUp: -1, ArrowLeft: -1, PageUp: -1, ArrowDown: 1, ArrowRight: 1, PageDown: 1 }
const CONFIRM = new Set(['Enter', 'NumpadEnter', 'Space', ' '])

export default {
  data: {
    phase: 'loading',
    songName: '演唱成绩',
    totalScore: 0,
    feedback: [],
    grade: '',
    gradeLabel: '',
    submitStatus: 'idle',
    submitMsg: '',
    errorMsg: '',
    selectedIdx: 0,
    actionLabels: [UPLOAD_ACTION, '重唱', '返回首页', '错题本'],
    hintText: RESULT_HINT
  },

  onLoad(query = {}) {
    this.attachInput()
    const entry = getApp().globalData.karaokeSoloResult
    if (entry && entry.recording.attemptId === query.attemptId && entry.song.id === query.songId) {
      this.showScore(entry)
      return
    }
    this.loadStoredScore(query)
  },

  onShow() { this.attachInput() },

  attachInput() {
    this.hidden = false
    this.backInput ??= new PhraseBackInput(() => this.goBack(1), () => this.activateAction(this.data.selectedIdx))
    setDownloadInputPage(this)
  },

  onHide() {
    this.hidden = true
    this.backInput?.cancel()
    this.lastSwipe = null
    clearDownloadInputPage(this)
  },

  onUnload() {
    this.unloaded = true
    if (this.backInput) rememberDownloadReturn()
    this.onHide()
  },

  async loadStoredScore({ songId, attemptId }) {
    try {
      if (!songId || !attemptId) throw new Error('缺少演唱记录')
      this.setData({ errorMsg: '正在读取成绩' })
      const recording = await readStorage(wx, LAST_RECORDING_KEY)
      if (recording?.songId !== songId || recording.attemptId !== attemptId || !Array.isArray(recording.pitchTrack)) {
        throw new Error('未找到本次演唱')
      }
      const song = getSongById(songId) ||
        await withDeadline(getSongFromLibrary(songId), 5000, '读取谱面超时')
      if (!song) throw new Error('歌曲不可用')
      if (!this.unloaded) this.showScore({ song, recording })
    } catch (error) {
      console.error('读取演唱成绩失败', error)
      if (!this.unloaded) this.setData({ phase: 'error', errorMsg: '未能读取成绩 · 可返回重唱' })
    }
  },

  showScore(entry) {
    this.entry = entry
    try {
      this.summary = entry.summary || calculateSoloScore(entry.song, entry.recording)
      this.setData({ ...this.summary.view, phase: 'display' })
    } catch (error) {
      console.error('生成演唱成绩失败', error)
      this.setData({ songName: entry.song.name, phase: 'error', errorMsg: '未能生成成绩 · 可返回重唱' })
    }
  },

  onKeyDown(event) { this.handleInput(event, true) },
  onKeyUp(event) { this.handleInput(event, false) },

  handleInput(event, pressed) {
    if (this.hidden || this.unloaded || this.leaving) return
    if (this.backInput?.handle(event, pressed) || pressed) return
    const step = DIRECTIONS[event.code] || DIRECTIONS[event.key]
    const confirm = CONFIRM.has(event.code) || CONFIRM.has(event.key)
    if ((!step && !confirm) || !takeDownloadInput(event) || event.repeat ||
        isDownloadReturnEcho(event) || this.backInput?.timer != null) return
    if (confirm) {
      if (this.backInput?.confirmTimer == null) this.activateAction(this.data.selectedIdx)
      return
    }
    this.backInput?.resetTap()
    const at = performance.now()
    if (this.lastSwipe?.step === step && at - this.lastSwipe.at < 250) return
    this.lastSwipe = { step, at }
    const count = this.data.actionLabels.length
    this.setData({ selectedIdx: (this.data.selectedIdx + step + count) % count })
  },

  onTapAction(event) {
    this.backInput?.resetTap()
    this.activateAction(Number(event.currentTarget.dataset.idx))
  },

  activateAction(index) {
    if (this.hidden || this.unloaded || this.leaving) return
    if (index === 0) this.doSubmit()
    else if (index === 1) this.goBack(1)
    else if (index === 2) this.goBack(2)
    else if (index === 3) this.openMistakeBook()
  },

  goBack(delta) {
    if (this.leaving || this.hidden || this.unloaded) return
    this.leaving = true
    this.backInput?.cancel()
    navigatePage(options => wx.navigateBack(options), {
      delta,
      fail: () => {
        if (!this.hidden && !this.unloaded) this.setData({ hintText: '返回失败 · 请重试' })
      },
      complete: () => { this.leaving = false }
    })
  },

  openMistakeBook() {
    if (this.openingMistakeBook) return
    this.openingMistakeBook = true
    const attemptId = this.entry?.mistakeAttempt?.id
    const url = MISTAKE_BOOK_URL + (attemptId ? '?attemptId=' + encodeURIComponent(attemptId) : '')
    navigatePage(options => wx.navigateTo(options), {
      url,
      fail: () => {
        if (!this.hidden && !this.unloaded) this.setData({ hintText: '无法打开错题本 · 请重试' })
      },
      complete: () => { this.openingMistakeBook = false }
    })
  },

  async doSubmit() {
    if (!this.summary) {
      this.setData({ hintText: '暂无可上传成绩' })
      return
    }
    if (this.data.submitStatus === 'submitting' || this.data.submitStatus === 'done') return
    this.setData({ submitStatus: 'submitting', submitMsg: '正在上传排行榜' })
    try {
      const { upload, samples } = this.summary
      const result = await submitScore(upload, samples)
      if (this.unloaded) return
      this.setData({
        submitStatus: result.uploaded ? 'done' : 'error',
        submitMsg: result.message,
        actionLabels: [result.uploaded ? '已上传' : result.retryable ? '重试上传' : UPLOAD_ACTION, '重唱', '返回首页', '错题本']
      })
    } catch (error) {
      console.error('上传成绩失败', error)
      if (!this.unloaded) this.setData({ submitStatus: 'error', submitMsg: '上传未完成 · 确认重试' })
    }
  }
}
</script>

<page>
  <view class="page-root">
    <view class="topbar">
      <text class="song-name">{{songName}}</text>
    </view>

    <view class="body-area" ink:if="{{phase !== 'display'}}">
      <text class="error-text">{{errorMsg}}</text>
    </view>

    <view class="body-area" ink:if="{{phase === 'display'}}">
      <view class="score-hero">
        <view class="grade-row">
          <text class="grade-letter">{{grade}}</text>
          <text class="grade-label">{{gradeLabel}}</text>
        </view>
        <text class="score-num">{{totalScore}}</text>
        <text class="score-unit">演唱得分</text>
      </view>

      <view class="summary-box">
        <text class="summary-title">用户点评</text>
        <text class="summary-text" ink:for="{{feedback}}" ink:key="*this">{{item}}</text>
      </view>

      <view class="submit-line" ink:if="{{submitStatus !== 'idle'}}">
        <text class="submit-msg">{{submitMsg}}</text>
      </view>
    </view>

    <view class="action-row">
      <view class="action-btn {{selectedIdx === 0 ? 'action-btn-active' : ''}}" bindtap="onTapAction" data-idx="0">
        <text class="action-label">{{actionLabels[0]}}</text>
      </view>
      <view class="action-btn {{selectedIdx === 1 ? 'action-btn-active' : ''}}" bindtap="onTapAction" data-idx="1">
        <text class="action-label">重唱</text>
      </view>
      <view class="action-btn {{selectedIdx === 2 ? 'action-btn-active' : ''}}" bindtap="onTapAction" data-idx="2">
        <text class="action-label">返回首页</text>
      </view>
      <view class="action-btn {{selectedIdx === 3 ? 'action-btn-active' : ''}}" bindtap="onTapAction" data-idx="3">
        <text class="action-label">错题本</text>
      </view>
    </view>

    <view class="hintbar">
      <text class="hint-text">{{hintText}}</text>
    </view>
  </view>
</page>

<style>
:root {
  --green-100: #4cc773;
  --green-72: rgba(76,199,115,0.72);
  --green-48: rgba(76,199,115,0.48);
  --green-24: rgba(76,199,115,0.24);
  --green-12: rgba(76,199,115,0.12);
}

.page-root {
  display: flex;
  flex-direction: column;
  width: 448px;
  height: 328px;
  margin: 12px 16px;
}

.topbar {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  height: 28px;
  flex-shrink: 0;
}

.song-name {
  font-size: 14px;
  font-weight: bold;
  color: var(--green-100);
}

.body-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: 1 1 auto;
  min-height: 0;
  padding: 0 16px;
}

.error-text {
  font-size: 16px;
  color: var(--green-72);
}

.score-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 88px;
  flex-shrink: 0;
}

.grade-row {
  display: flex;
  flex-direction: row;
  align-items: center;
}

.grade-letter {
  font-size: 24px;
  line-height: 26px;
  font-weight: bold;
  color: var(--green-100);
}

.grade-label {
  font-size: 12px;
  color: var(--green-48);
  margin-left: 6px;
}

.score-num {
  font-size: 42px;
  line-height: 44px;
  font-weight: bold;
  color: var(--green-100);
  margin-top: 2px;
}

.score-unit {
  font-size: 11px;
  line-height: 14px;
  color: var(--green-48);
}

.summary-box {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  flex-shrink: 0;
  margin-top: 6px;
  padding: 5px 10px;
  border: 1px solid var(--green-24);
}

.summary-title {
  flex-shrink: 0;
  font-size: 13px;
  line-height: 16px;
  font-weight: bold;
  color: var(--green-100);
}

.summary-text {
  flex-shrink: 0;
  width: 100%;
  font-size: 13px;
  color: var(--green-72);
  line-height: 16px;
  margin-top: 2px;
}

.submit-line {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  height: 16px;
}

.submit-msg {
  font-size: 10px;
  color: var(--green-48);
}

.action-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-around;
  width: 416px;
  align-self: center;
  height: 32px;
  flex-shrink: 0;
  margin-top: 6px;
}

.action-btn {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  flex-shrink: 0;
  width: 96px;
  height: 28px;
  border: 1px solid rgba(76,199,115,0.24);
}

.action-btn-active {
  border-color: #4cc773;
  background-color: rgba(76,199,115,0.12);
}

.action-label {
  font-size: 13px;
  color: rgba(76,199,115,0.84);
}

.hintbar {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  height: 18px;
  flex-shrink: 0;
}

.hint-text {
  font-size: 10px;
  color: var(--green-24);
}
</style>
