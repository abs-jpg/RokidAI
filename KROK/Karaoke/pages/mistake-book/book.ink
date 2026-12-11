<script setup>
import wx from 'wx'
import { clearDownloadInputPage, isDownloadReturnEcho, isReturnKey, rememberDownloadReturn, setDownloadInputPage, takeDownloadInput } from '../../utils/downloadReturn.js'
import { MISTAKE_BOOK_URL, listMistakeAttempts, readMistakeAttempt } from '../../utils/mistakeBook.js'
import { leavePhrasePage, PhraseBackInput } from '../../utils/phraseNavigation.js'
import { navigatePage } from '../../utils/pageNavigation.js'
import { clockLabel } from '../../utils/phrasePractice.js'

const SWIPE_REPEAT_MS = 250
const PAGE_SIZE = 3
const PREVIOUS = PAGE_SIZE
const RETURN = PAGE_SIZE + 1
const NEXT = PAGE_SIZE + 2
const HISTORY_HINT = '滑动选择 · 单击确认 · 双击返回'
const DETAIL_HINT = '滑动选句 · 单击重练 · 双击返回'
const modeLabel = mode => mode === 'guide' ? '带歌词版' : '伴奏版'
const percent = value => value == null ? '—' : value + '%'

function pitchDetail(line) {
  if (line.pitchState === 'no-reference') return '本句无参考音高'
  if (line.pitchState === 'no-voice') return '未检测到发声'
  if (line.pitchState === 'no-pitch') return '检测到发声，未测到音高'
  if (line.pitchState === 'unpaired') return '测到音高，未对上参考音符'
  if (!line.pitchDeviation) return line.pitchState === 'insufficient' ? '未留存可比较的音高' : ''
  const { low, high } = line.pitchDeviation
  const parts = []
  if (Number.isFinite(low) && low > 0) parts.push('平均偏低 ' + Number(low.toFixed(1)) + ' 半音')
  if (Number.isFinite(high) && high > 0) parts.push('平均偏高 ' + Number(high.toFixed(1)) + ' 半音')
  const detail = parts.join(' · ') || '音高接近参考旋律'
  if (line.pitchState === 'estimated') return '按相邻音符估算 · ' + detail
  if (line.pitchState === 'insufficient') return '样本较少 · ' + detail
  return detail
}

export default {
  data: {
    title: '错题本', subtitle: '', details: false, rows: [], selectedIdx: 0, scrollRow: 0,
    pageLabel: '', detailNavigation: [], emptyText: '', hintText: HISTORY_HINT
  },

  onLoad(query) {
    const id = query?.attemptId
    if (!id) {
      this.showHistory()
      return
    }
    this.detailFromHistory = query.from === 'history'
    let emptyText = '未找到本次逐句成绩'
    try {
      const entry = getApp().globalData.karaokeSoloResult
      this.attempt = (entry?.mistakeAttempt?.id === id ? entry.mistakeAttempt : null) ||
        readMistakeAttempt(wx, id)
      if (this.attempt) emptyText = '这首歌暂无逐句歌词'
    } catch (error) {
      console.error('读取错题本失败', error)
      emptyText = '读取错题本失败 · 请返回重试'
    }
    this.showAttempt(emptyText)
    const attempt = this.attempt
    attempt?.scoring?.then(() => {
      if (!this.unloaded && this.attempt === attempt && this.data.details) this.showAttempt(emptyText, true)
    })
  },

  showAttempt(emptyText, preserveSelection = false) {
    this.detailRows = (this.attempt?.lines || []).map(line => ({
      id: line.index, label: line.text, time: Number.isFinite(line.startMs) ? clockLabel(line.startMs) : '—',
      lyrics: percent(line.lyricMatch), pitch: percent(line.pitchMatch), pitchDetail: pitchDetail(line)
    }))
    this.setData({
      details: true, title: this.attempt?.songName || '错题本',
      subtitle: this.attempt
        ? (this.attempt.number ? '第 ' + this.attempt.number + ' 次' : '本次演唱') + ' · ' + modeLabel(this.attempt.mode)
        : '',
      emptyText
    })
    this.showDetailPage(preserveSelection ? this.detailPage : 0, preserveSelection)
  },

  showHistory() {
    this.attempt = null
    let rows = []
    let emptyText = '唱过的句子会保存到这里'
    try {
      rows = listMistakeAttempts(wx).map(attempt => ({
        id: attempt.id,
        label: attempt.songName + ' · ' + (attempt.number ? '第 ' + attempt.number + ' 次' : '本次演唱'),
        mode: modeLabel(attempt.mode)
      }))
    } catch (error) {
      console.error('读取错题本失败', error)
      emptyText = '读取错题本失败 · 请返回重试'
    }
    this.setData({ title: '错题本', subtitle: '', details: false, rows, selectedIdx: 0, scrollRow: 0,
      detailNavigation: [], pageLabel: '', emptyText, hintText: HISTORY_HINT })
  },

  showDetailPage(page, preserveSelection = false) {
    this.detailPage = page
    const rows = this.detailRows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
    const total = Math.ceil(this.detailRows.length / PAGE_SIZE)
    const detailNavigation = [
      { index: PREVIOUS, label: '‹ 上一页', enabled: page > 0 },
      { index: RETURN, label: '返回', enabled: true },
      { index: NEXT, label: '下一页 ›', enabled: page + 1 < total }
    ]
    const current = this.data.selectedIdx
    const keep = preserveSelection && (current < rows.length || detailNavigation.some(item => item.index === current && item.enabled))
    const selectedIdx = keep ? current : rows.length ? 0 : RETURN
    this.setData({ rows, detailNavigation, selectedIdx, scrollRow: selectedIdx < rows.length ? selectedIdx : 0,
      pageLabel: total ? `${page + 1} / ${total} 页` : '', hintText: DETAIL_HINT })
  },

  back() {
    if (!this.visible || this.leaving) return
    if (!this.data.details || this.detailFromHistory) {
      leavePhrasePage(this)
      return
    }
    this.backInput?.cancel()
    this.cancelOpen?.()
    this.opening = false
    this.lastSwipe = null
    rememberDownloadReturn()
    this.showHistory()
  },

  onShow() {
    this.visible = true
    this.leaving = false
    this.lastSwipe = null
    this.backInput = new PhraseBackInput(() => this.back(), () => this.activate(this.data.selectedIdx))
    setDownloadInputPage(this)
  },

  onHide() {
    this.visible = false
    this.backInput?.cancel()
    this.backRequest?.cancel?.()
    this.backRequest = null
    this.cancelOpen?.()
    this.opening = false
    clearDownloadInputPage(this)
  },

  onUnload() {
    this.unloaded = true
    rememberDownloadReturn()
    this.onHide()
  },

  onKeyDown(event) { this.handleInput(event, true) },
  onKeyUp(event) { this.handleInput(event, false) },

  handleInput(event, pressed) {
    if (!this.visible || this.leaving) return
    if (this.data.details && !this.detailFromHistory && isReturnKey(event)) {
      if (takeDownloadInput(event) && !pressed && !event.repeat && !isDownloadReturnEcho(event)) this.back()
      return
    }
    if (this.backInput?.handle(event, pressed) || pressed) return
    const directions = { ArrowUp: -1, ArrowLeft: -1, PageUp: -1, ArrowDown: 1, ArrowRight: 1, PageDown: 1 }
    const step = directions[event.code] || directions[event.key]
    const confirm = [event.code, event.key].some(key => ['Enter', 'NumpadEnter', 'Space', ' '].includes(key))
    if ((!step && !confirm) || !takeDownloadInput(event) || this.leaving ||
        this.backInput?.timer != null || isDownloadReturnEcho(event) || event.repeat) return
    if (confirm) {
      if (this.backInput?.confirmTimer == null) this.activate(this.data.selectedIdx)
      return
    }
    this.backInput?.resetTap()
    const at = performance.now()
    if (this.lastSwipe?.step === step && at - this.lastSwipe.at < SWIPE_REPEAT_MS) return
    this.lastSwipe = { at, step }
    const { rows, detailNavigation, selectedIdx, scrollRow } = this.data
    const controls = rows.map((_, index) => index)
    controls.push(...detailNavigation.filter(item => item.enabled).map(item => item.index))
    if (!controls.length) return
    const position = Math.max(0, Math.min(controls.length - 1, controls.indexOf(selectedIdx) + step))
    const next = controls[position]
    this.setData({ selectedIdx: next, scrollRow: next < rows.length ? next : scrollRow })
  },

  onTapControl(event) {
    this.backInput?.resetTap()
    this.activate(Number(event.currentTarget.dataset.index))
  },

  activate(index) {
    if (this.data.details && index >= PAGE_SIZE) {
      if (!this.data.detailNavigation.some(item => item.index === index && item.enabled)) return
      if (index === RETURN) this.back()
      else if (!this.opening) this.showDetailPage(this.detailPage + (index === NEXT ? 1 : -1))
      return
    }
    this.open(index)
  },

  open(index) {
    const row = this.data.rows[index]
    if (!row || !this.visible || this.leaving || this.opening || this.backInput?.timer != null) return
    this.opening = true
    this.setData({ selectedIdx: index, scrollRow: index })
    const { attempt } = this
    const url = attempt
      ? '/pages/phrase/phrase?songId=' + encodeURIComponent(attempt.songId) +
        '&mistakeAttemptId=' + encodeURIComponent(attempt.id) + '&lineIndex=' + row.id
      : MISTAKE_BOOK_URL + '?attemptId=' + encodeURIComponent(row.id) + '&from=history'
    this.cancelOpen = navigatePage(options => wx.navigateTo(options), {
      url,
      fail: () => this.setData({ hintText: '打开失败 · 请重试' }),
      complete: () => { this.opening = false }
    })
  }
}
</script>

<page>
  <view class="book-screen">
    <view class="book-header {{details ? 'book-header-detail' : ''}}">
      <text class="book-title">{{title}}</text>
      <text class="book-subtitle" ink:if="{{subtitle}}">{{subtitle}}</text>
      <text class="book-page-label" ink:if="{{pageLabel}}">{{pageLabel}}</text>
    </view>
    <scroll-view class="book-list {{details ? 'book-list-detail' : ''}}" ink:if="{{rows.length}}"
      scroll-y="{{true}}" scroll-into-view="book-row-{{scrollRow}}">
      <view class="book-row {{details ? 'book-card' : ''}} {{selectedIdx === index ? 'book-row-active' : ''}}"
        ink:for="{{rows}}" ink:key="id" id="book-row-{{index}}" bindtap="onTapControl" data-index="{{index}}">
        <view class="book-card-content" ink:if="{{details}}">
          <view class="book-card-lyric-row">
            <text class="book-time">{{item.time}}</text>
            <text class="book-card-lyric">{{item.label}}</text>
          </view>
          <view class="book-card-scores">
            <text class="book-card-score">唱词完整度 {{item.lyrics}}</text>
            <text class="book-card-score">音准准确度 {{item.pitch}}</text>
          </view>
          <text class="book-pitch-detail" ink:if="{{item.pitchDetail}}">{{item.pitchDetail}}</text>
        </view>
        <text class="book-line" ink:else>{{item.label}}</text>
        <text class="book-mode" ink:if="{{!details}}">{{item.mode}}</text>
      </view>
    </scroll-view>
    <view class="book-empty" ink:else>
      <text>{{emptyText}}</text>
    </view>
    <view class="book-pagination" ink:if="{{details}}">
      <view class="book-page-button {{selectedIdx === item.index ? 'book-row-active' : ''}} {{item.enabled ? '' : 'book-button-disabled'}}"
        ink:for="{{detailNavigation}}" ink:key="index" bindtap="onTapControl" data-index="{{item.index}}">
        <text>{{item.label}}</text>
      </view>
    </view>
    <view class="book-footer"><text>{{hintText}}</text></view>
  </view>
</page>

<style>
.book-screen {
  display: flex;
  flex-direction: column;
  width: 448px;
  height: 328px;
  margin: 12px 16px;
  color: #4cc773;
}

.book-header {
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  min-height: 48px;
  padding: 0 12px;
  flex-shrink: 0;
}

.book-title { font-size: 18px; font-weight: bold; text-align: center; }
.book-subtitle, .book-page-label, .book-footer, .book-mode, .book-time, .book-pitch-detail { color: rgba(76,199,115,0.72); }
.book-subtitle { font-size: 11px; margin-top: 3px; }
.book-header-detail .book-title { line-height: 22px; }
.book-header-detail .book-subtitle { line-height: 14px; margin-top: 1px; }
.book-page-label { font-size: 11px; line-height: 13px; margin: 1px 0 3px; }

.book-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  box-sizing: border-box;
  padding: 0 10px;
}

.book-line { flex: 1; min-width: 0; }
.book-mode { width: 68px; flex-shrink: 0; text-align: right; margin-left: 10px; font-size: 11px; }

.book-list { width: 424px; align-self: center; flex: 1 1 auto; min-height: 0; }
.book-list-detail { width: 436px; }

.book-row {
  min-height: 42px;
  padding-top: 7px;
  padding-bottom: 7px;
  border: 1px solid rgba(76,199,115,0.24);
  margin-bottom: 4px;
}

.book-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  padding-top: 4px;
  padding-bottom: 4px;
  margin-bottom: 3px;
  border-color: rgba(76,199,115,0.55);
  border-radius: 5px;
}

.book-card-content { display: flex; flex-direction: column; }
.book-card-lyric-row, .book-card-scores { display: flex; flex-direction: row; align-items: flex-start; }
.book-time { width: 43px; flex-shrink: 0; font-size: 12px; line-height: 19px; }
.book-card-lyric { flex: 1; min-width: 0; font-size: 15px; line-height: 19px; white-space: normal; overflow-wrap: anywhere; }
.book-card-scores { padding-left: 43px; margin-top: 2px; }
.book-card-score { margin-right: 18px; font-size: 12px; font-weight: bold; line-height: 16px; }
.book-pitch-detail { margin-left: 43px; font-size: 11px; line-height: 15px; }

.book-pagination {
  display: flex;
  flex-direction: row;
  justify-content: space-between;
  width: 436px;
  align-self: center;
  height: 36px;
  margin-top: 4px;
  flex-shrink: 0;
}

.book-page-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 136px;
  box-sizing: border-box;
  border: 1px solid rgba(76,199,115,0.55);
  border-radius: 5px;
  font-size: 14px;
  font-weight: bold;
}

.book-button-disabled { color: rgba(76,199,115,0.42); border-color: rgba(76,199,115,0.24); }
.book-row-active { border-color: #4cc773; background-color: rgba(76,199,115,0.12); }
.book-line { font-size: 14px; line-height: 20px; white-space: normal; }
.book-empty { flex: 1; display: flex; justify-content: center; align-items: center; color: rgba(76,199,115,0.72); }
.book-footer { display: flex; justify-content: center; align-items: center; height: 24px; flex-shrink: 0; font-size: 11px; }
</style>
