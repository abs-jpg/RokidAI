const RETURN_KEYS = new Set(['Backspace', 'Escape', 'BrowserBack', 'GoBack', 'Back']);
const CONFIRM_KEYS = new Set(['Enter', 'NumpadEnter']);
const NAV_PREV_KEYS = new Set(['ArrowUp', 'ArrowLeft']);
const NAV_NEXT_KEYS = new Set(['ArrowDown', 'ArrowRight']);
const GLOBAL_HOOK_KEYS = new Set(['GlobalHook']);

const handledEvents = new WeakSet();

let backEchoUntil = 0;
let confirmEchoUntil = 0;

function readKey(event) {
  return {
    code: event?.code || '',
    key: event?.key || '',
  };
}

export function isReturnKey(event) {
  const { code, key } = readKey(event);
  return RETURN_KEYS.has(code) || RETURN_KEYS.has(key);
}

export function isConfirmKey(event) {
  const { code, key } = readKey(event);
  return CONFIRM_KEYS.has(code) || CONFIRM_KEYS.has(key);
}

export function isNavUpKey(event) {
  const { code, key } = readKey(event);
  return NAV_PREV_KEYS.has(code) || NAV_PREV_KEYS.has(key);
}

export function isNavDownKey(event) {
  const { code, key } = readKey(event);
  return NAV_NEXT_KEYS.has(code) || NAV_NEXT_KEYS.has(key);
}

export function getNavDirection(event) {
  if (isNavUpKey(event)) return -1;
  if (isNavDownKey(event)) return 1;
  return 0;
}

export function isGlobalHookKey(event) {
  const { code, key } = readKey(event);
  return GLOBAL_HOOK_KEYS.has(code) || GLOBAL_HOOK_KEYS.has(key);
}

export function markReturnEcho({ backMs = 320, confirmMs = 380, now = Date.now() } = {}) {
  backEchoUntil = Math.max(backEchoUntil, now + backMs);
  if (confirmMs > 0) {
    confirmEchoUntil = Math.max(confirmEchoUntil, now + confirmMs);
  }
}

export function isSuppressedEcho(event, now = Date.now()) {
  if (!event) return false;
  if (now < backEchoUntil && isReturnKey(event)) return true;
  if (now < confirmEchoUntil && isConfirmKey(event)) return true;
  return false;
}

export function resetEchoState() {
  backEchoUntil = 0;
  confirmEchoUntil = 0;
}

export function hasConsumedEvent(event) {
  return Boolean(event && typeof event === 'object' && handledEvents.has(event));
}

export function consumeEvent(event, { preventDefault = true } = {}) {
  if (!event || typeof event !== 'object') return false;
  if (handledEvents.has(event)) return false;
  handledEvents.add(event);
  if (preventDefault) {
    event.preventDefault?.();
    event.stopPropagation?.();
  }
  return true;
}

export function createConfirmGuard(cooldownMs = 280) {
  let lastAcceptedAt = -Infinity;
  return {
    canAccept(now = Date.now()) {
      if (now - lastAcceptedAt < cooldownMs) return false;
      lastAcceptedAt = now;
      return true;
    },
    reset() {
      lastAcceptedAt = -Infinity;
    },
  };
}

/**
 * 镜腿滑动方向去抖：防止单次滑动触发两条相邻方向事件，
 * 尤其在 2 选项界面避免 (0 + 1 + 1) % 2 === 0 看似“划不动”。
 */
export function createNavGuard(cooldownMs = 180) {
  let lastAcceptedAt = -Infinity;
  return {
    canAccept(now = Date.now()) {
      if (now - lastAcceptedAt < cooldownMs) return false;
      lastAcceptedAt = now;
      return true;
    },
    reset() {
      lastAcceptedAt = -Infinity;
    },
  };
}

/**
 * GlobalHook 双击镜腿返回检测器（过滤 60ms 触控抖动，380ms 内二次轻触判定为双击）
 */
export function createDoubleTapBackGuard({ windowMs = 380, bounceMs = 60 } = {}) {
  let lastTapAt = -Infinity;
  return {
    recordTap(now = Date.now()) {
      const gap = now - lastTapAt;
      if (gap < bounceMs) return false;
      if (gap <= windowMs) {
        lastTapAt = -Infinity;
        return true;
      }
      lastTapAt = now;
      return false;
    },
    reset() {
      lastTapAt = -Infinity;
    },
  };
}

export function safeNavigateTo(page, wxApi, url, { onSuccess, onFail } = {}) {
  if (!page || !wxApi || typeof wxApi.navigateTo !== 'function' || !url) return false;
  if (page.navigating) return false;
  page.navigating = true;
  try {
    wxApi.navigateTo({
      url,
      success: (res) => {
        onSuccess?.(res);
      },
      fail: (err) => {
        onFail?.(err);
      },
      complete: () => {
        page.navigating = false;
      },
    });
    return true;
  } catch (error) {
    page.navigating = false;
    onFail?.(error);
    return false;
  }
}

export function safeNavigateBack(
  page,
  wxApi,
  { delta = 1, suppressConfirm = true, onSuccess, onFail } = {}
) {
  if (!page || !wxApi || typeof wxApi.navigateBack !== 'function') return false;
  if (page.navigating) return false;
  page.navigating = true;
  markReturnEcho({ backMs: 320, confirmMs: suppressConfirm ? 380 : 0 });
  try {
    wxApi.navigateBack({
      delta,
      success: (res) => {
        onSuccess?.(res);
      },
      fail: (err) => {
        onFail?.(err);
      },
      complete: () => {
        page.navigating = false;
      },
    });
    return true;
  } catch (error) {
    page.navigating = false;
    onFail?.(error);
    return false;
  }
}
