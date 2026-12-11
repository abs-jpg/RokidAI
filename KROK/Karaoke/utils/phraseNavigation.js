import wx from 'wx'
import { clearDownloadConfirmEcho, isDownloadReturnEcho, isRecentReturn, isReturnKey, rememberDownloadConfirm, rememberDownloadReturn, takeDownloadInput } from './downloadReturn.js'
import { navigatePage } from './pageNavigation.js'

export const PHRASE_PICKER_URL = '/pages/phrase-picker/picker'
const HOME_URL = '/pages/home/home'
const DOUBLE_TAP_MS = 350
const BOUNCE_MS = 60
const HOST_RETURN_MS = 450

export class PhraseBackInput {
  constructor(back, confirm) {
    this.back = back
    this.confirm = confirm
  }

  handle(event, pressed) {
    if (isReturnKey(event)) {
      if (isDownloadReturnEcho(event) || event.repeat) takeDownloadInput(event)
      else {
        if (this.confirmTimer != null) {
          rememberDownloadConfirm()
          this.resetTap()
        }
        if (!pressed) this.waitForHost(true)
      }
      return true
    }
    if (event.code !== 'GlobalHook' && event.key !== 'GlobalHook') return false
    if (!takeDownloadInput(event) || event.repeat || isRecentReturn()) return true
    const now = performance.now()
    const pairedRelease = !pressed && now - (this.downAt ?? -Infinity) <= DOUBLE_TAP_MS
    this.downAt = pressed ? now : null
    if (pairedRelease || this.timer != null) return true
    const gap = now - (this.tapAt ?? -Infinity)
    if (gap >= BOUNCE_MS) {
      this.tapAt = now
      if (gap <= DOUBLE_TAP_MS) this.waitForHost(false)
      else if (this.confirm) {
        if (this.confirmTimer != null) clearTimeout(this.confirmTimer)
        clearDownloadConfirmEcho()
        this.confirmTimer = setTimeout(() => {
          this.confirmTimer = null
          rememberDownloadConfirm()
          this.confirm()
        }, DOUBLE_TAP_MS)
      }
    }
    return true
  }

  waitForHost(logicalKey) {
    // A real Backspace may make the host pop the page after key dispatch.
    // A host pop calls onHide, which cancels this fallback before it can pop again.
    if (this.timer != null && (!logicalKey || this.logicalKey)) return
    this.cancel()
    this.logicalKey = logicalKey
    this.timer = setTimeout(() => {
      this.timer = null
      this.back()
    }, HOST_RETURN_MS)
  }

  cancel() {
    this.resetTap()
    if (this.timer == null) return
    clearTimeout(this.timer)
    this.timer = null
  }

  resetTap() {
    if (this.confirmTimer != null) clearTimeout(this.confirmTimer)
    this.confirmTimer = null
    this.tapAt = null
  }
}

export function leavePhrasePage(page) {
  if (!page.visible || page.leaving) return
  page.leaving = true
  page.backInput?.cancel()
  rememberDownloadReturn()
  const request = {}
  page.backRequest = request
  const restore = () => {
    if (!page.visible || page.unloaded || page.backRequest !== request) return
    page.backRequest = null
    page.leaving = false
    const message = '返回失败 · 请重试'
    page.setData({ statusText: message, hintText: message })
  }
  const cancel = navigatePage(options => wx.navigateBack(options), {
    delta: 1, success: rememberDownloadReturn,
    fail: error => {
      if (!page.visible || page.unloaded || page.backRequest !== request) return
      if (error?.timedOut) restore()
      else request.cancel = navigatePage(options => wx.redirectTo(options), {
        url: HOME_URL, success: rememberDownloadReturn, fail: restore
      })
    }
  })
  if (!request.cancel) request.cancel = cancel
}
