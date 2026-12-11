import { consumeEvent, isReturnKey, isSuppressedEcho } from './modules/input-guard.js';

export default {
  globalData: {
    songRotationIndex: 0,
    themeMode: 'monochrome',
    lastError: null,
  },

  onLaunch() {
    this.globalData.songRotationIndex = 0;
    this.globalData.lastError = null;
  },

  onShow() {
    // 页面恢复可见时保持轻量，不自动触发硬件采集。
  },

  onKeyDown(event) {
    if (isReturnKey(event) && isSuppressedEcho(event)) {
      consumeEvent(event);
    }
  },

  onKeyUp(event) {
    if (isSuppressedEcho(event)) {
      consumeEvent(event);
    }
  },

  onError(message) {
    this.globalData.lastError = String(message || 'Unknown error');
    console.error('[Cognition] Unhandled sync error:', this.globalData.lastError);
  },
};
