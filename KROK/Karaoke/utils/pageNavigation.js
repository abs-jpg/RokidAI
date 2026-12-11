const PAGE_NAVIGATION_TIMEOUT_MS = 2500

export function navigatePage(send, options) {
  let pending = true
  const cancel = () => {
    if (!pending) return false
    pending = false
    clearTimeout(timer)
    return true
  }
  const finish = (callback, result) => {
    if (!cancel()) return
    try { callback?.(result) } finally { options.complete?.(result) }
  }
  const timer = setTimeout(() => finish(options.fail, { errMsg: '页面跳转超时', timedOut: true }), PAGE_NAVIGATION_TIMEOUT_MS)
  try {
    send({
      ...options,
      success: result => finish(options.success, result),
      fail: error => finish(options.fail, error),
      complete: result => finish(null, result)
    })
  } catch (error) { finish(options.fail, error) }
  return cancel
}
