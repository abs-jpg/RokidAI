<script def>
{
  "navigationBarTitleText": "乐奇认知训练",
  "description": "老年认知训练极简四入口首页，包含专注、记忆、方向、听辨四个训练板块。"
}
</script>

<script setup>
import wx from 'wx';
import {
  consumeEvent,
  createConfirmGuard,
  createNavGuard,
  getNavDirection,
  isConfirmKey,
  isReturnKey,
  isSuppressedEcho,
  safeNavigateTo,
} from '../../modules/input-guard.js';

const GAME_ENTRIES = [
  {
    id: 'attention',
    order: 1,
    title: '专注',
    subtitle: '扑克牌追踪',
    url: '/pages/attention/index',
  },
  {
    id: 'memory',
    order: 2,
    title: '记忆',
    subtitle: '购物清单顺序',
    url: '/pages/memory/index',
  },
  {
    id: 'direction',
    order: 3,
    title: '方向',
    subtitle: '转头控制赛车',
    url: '/pages/direction/index',
  },
  {
    id: 'song',
    order: 4,
    title: '听辨',
    subtitle: '歌词关键词判断',
    url: '/pages/song/index',
  },
];

export default {
  data: {
    entries: GAME_ENTRIES,
    focusedIndex: 0,
    navError: '',
  },

  onLoad() {
    this.navigating = false;
    this.navGuard = createNavGuard(180);
    this.confirmGuard = createConfirmGuard(280);
  },

  onShow() {
    this.navigating = false;
    this.navGuard?.reset();
    this.setData({ navError: '' });
  },

  onHide() {},

  onUnload() {
    this.navigating = false;
  },

  onKeyDown(event) {
    if (isReturnKey(event) && isSuppressedEcho(event)) {
      consumeEvent(event);
    }
  },

  onKeyUp(event) {
    if (event?.repeat || isSuppressedEcho(event)) {
      consumeEvent(event);
      return;
    }

    const dir = getNavDirection(event);
    if (dir !== 0) {
      consumeEvent(event);
      if (!this.navGuard.canAccept()) return;
      this.moveFocus(dir);
      return;
    }

    if (isConfirmKey(event)) {
      consumeEvent(event);
      if (!this.confirmGuard.canAccept()) return;
      this.openEntry(this.data.focusedIndex);
      return;
    }

    // Backspace 在首页不拦截（非回声窗口内），交由系统退出智能体。
  },

  moveFocus(delta) {
    const count = this.data.entries.length;
    const next = (this.data.focusedIndex + delta + count) % count;
    this.setData({
      focusedIndex: next,
      navError: '',
    });
  },

  onTapEntry(event) {
    const idx = Number(event?.currentTarget?.dataset?.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.data.entries.length) return;
    if (!this.confirmGuard.canAccept()) return;
    this.setData({ focusedIndex: idx, navError: '' });
    this.openEntry(idx);
  },

  openEntry(index) {
    const entry = this.data.entries[index];
    if (!entry) return;
    safeNavigateTo(this, wx, entry.url, {
      onFail: () => {
        this.setData({ navError: '页面打开失败，请单击镜腿重试' });
      },
    });
  },
};
</script>

<page>
  <view class="page-root">
    <view class="top-bar">
      <text class="top-title">乐奇认知训练</text>
      <text class="top-meta">第 {{focusedIndex + 1}} / 4 项</text>
    </view>

    <view class="home-grid">
      <view
        class="entry-card {{focusedIndex === index ? 'entry-card-focus' : ''}}"
        ink:for="{{entries}}"
        ink:key="id"
        data-index="{{index}}"
        bindtap="onTapEntry"
      >
        <view class="entry-head">
          <view class="entry-title-row">
            <text class="entry-pointer" ink:if="{{focusedIndex === index}}">▶</text>
            <text class="entry-order">[{{item.order}}]</text>
            <text class="entry-title {{focusedIndex === index ? 'entry-title-focus' : ''}}">{{item.title}}</text>
          </view>
          <text class="focus-pill" ink:if="{{focusedIndex === index}}">当前</text>
        </view>
        <text class="entry-sub {{focusedIndex === index ? 'entry-sub-focus' : ''}}">{{item.subtitle}}</text>
      </view>
    </view>

    <view class="footer-bar">
      <text class="footer-text">{{navError || '前后滑镜腿切项目 · 单击镜腿进入'}}</text>
    </view>
  </view>
</page>

<style>
:root {
  --ink-max: #40ff5e;
  --ink-primary: rgba(64, 255, 94, 0.82);
  --ink-secondary: rgba(64, 255, 94, 0.56);
  --line-default: rgba(64, 255, 94, 0.38);
  --line-muted: rgba(64, 255, 94, 0.24);
  --surface-active: rgba(64, 255, 94, 0.18);
}

.page-root {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  width: 448px;
  height: 328px;
  margin: 12px 16px;
  padding: 0;
  background-color: #000000;
  color: var(--ink-primary);
  box-sizing: border-box;
  overflow: hidden;
  font-family: sans-serif;
}

.top-bar {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  border-bottom: 1px solid rgba(64, 255, 94, 0.34);
  padding: 0 4px 4px 4px;
  box-sizing: border-box;
  flex-shrink: 0;
}

.top-title {
  font-size: 20px;
  font-weight: bold;
  color: #40ff5e;
}

.top-meta {
  font-size: 14px;
  font-family: monospace;
  color: rgba(64, 255, 94, 0.82);
}

.home-grid {
  flex: 1 1 auto;
  display: grid;
  grid-template-columns: 1fr 1fr;
  grid-template-rows: 1fr 1fr;
  gap: 12px;
  padding: 12px 0;
  box-sizing: border-box;
}

.entry-card {
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 12px 12px;
  border: 1px solid rgba(64, 255, 94, 0.35);
  border-radius: 6px;
  background-color: #000000;
  box-sizing: border-box;
}

.entry-card-focus {
  border: 2px solid #40ff5e;
  border-left: 6px solid #40ff5e;
  background-color: rgba(64, 255, 94, 0.18);
}

.entry-head {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.entry-title-row {
  display: flex;
  flex-direction: row;
  align-items: center;
}

.entry-pointer {
  font-size: 18px;
  color: #40ff5e;
  margin-right: 6px;
}

.entry-order {
  font-size: 15px;
  font-family: monospace;
  color: rgba(64, 255, 94, 0.62);
  margin-right: 6px;
}

.entry-title {
  font-size: 22px;
  font-weight: 500;
  color: rgba(64, 255, 94, 0.72);
}

.entry-title-focus {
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

.entry-sub {
  font-size: 15px;
  color: rgba(64, 255, 94, 0.56);
}

.entry-sub-focus {
  color: rgba(64, 255, 94, 0.92);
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
