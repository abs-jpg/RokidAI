<script def>
{}
</script>

<script setup>
import { createDemoSite } from '../../site.js';
import { fetchMap, MAP_REFRESH_METERS } from '../../mapData.js';
import { headingBetween, planRoute, pointAlongRoute, poseFromQuaternion, snapToPath, toLocal } from '../../route.js';
import { HEIGHT, WIDTH, renderLocation, renderScene, sweepView } from '../../scene.js';
import { findDestinations, interpretDestination } from '../../destinations.js';
import { matchSigns, readSigns } from '../../signs.js';
import { canRecordVoiceCommand, finalTranscript, recordVoiceCommand } from '../../voiceCapture.js';

const LOCATION_MAX_AGE = 12000;
const LOCATION_TIMEOUT = 12000;
const MAX_ACCURACY = 15;
const INTRO_DURATION = 1880;
const TURN = Math.PI / 12;
const NO_SPEECH_HINT = '没听清，请说「乐奇」后再试';
const TUTORIAL_ROWS = [
  { command: '去东单路口北', purpose: '按名称选择附近地点' },
  { command: '向左转／向右转', purpose: '转动地图视角' },
  { command: '前进', purpose: '沿绿线模拟走一步' },
  { command: '校准朝向', purpose: '正视已选地点，再校准朝向' },
  { command: '拍招牌', purpose: '拍照核对建筑招牌' },
  { command: '重新定位', purpose: '重新获取当前位置' },
  { command: '进入演示', purpose: '查看北京东单的地图' },
  { command: '打开教程／关闭教程', purpose: '查看指令或返回地图' }
];
const DEMO_ACTIONS = new Map([
  ['左转', 'turnLeft'], ['向左转', 'turnLeft'], ['往左转', 'turnLeft'],
  ['右转', 'turnRight'], ['向右转', 'turnRight'], ['往右转', 'turnRight'],
  ['前进', 'advance'], ['向前走', 'advance'], ['往前走', 'advance'],
  ['校准', 'calibrateView'], ['校准朝向', 'calibrateView'],
  ['拍招牌', 'scanSign'], ['拍照核对招牌', 'scanSign']
]);
const OPEN_TUTORIAL = ['教程', '打开教程', '查看教程', '看教程', '使用教程'];
const CLOSE_TUTORIAL = ['关闭教程', '退出教程', '返回', '返回地图', '返回演示'];

function voiceErrorHint(error) {
  const cause = error?.error ?? error;
  const code = String(cause?.name ?? cause ?? '').toLowerCase();
  if (['not-allowed', 'notallowederror', 'securityerror'].includes(code)) return '请开启麦克风权限';
  if (code === 'no-speech') return NO_SPEECH_HINT;
  if (code === 'network' || code === 'networkerror') return '语音服务连接失败，请检查网络';
  if (code === 'timeout') return '语音识别超时，请再次唤醒';
  return '语音暂不可用，请再次唤醒';
}

function locationCommand(spoken) {
  const retry = spoken === '定位' || /重新定位|重试定位|再次定位|再定位|定位一下/.test(spoken);
  const demo = spoken === '演示' || /进入演示|打开演示|开始演示|看(?:一看|一下|看)?演示/.test(spoken);
  if (!retry && !demo) return null;
  if ((retry && demo) || /不要|不想|不用|别|取消/.test(spoken)) return 'unclear';
  return retry ? 'retry' : 'demo';
}

export default {
  data: {
    width: WIDTH,
    height: HEIGHT,
    phase: 'locating',
    positionLabel: '定位中',
    title: '正在重新定位',
    detail: '正在获取当前 GPS 位置',
    notice: '',
    poseLabel: '',
    tutorialOpen: false,
    tutorialRows: TUTORIAL_ROWS,
    voiceState: '',
    voiceHint: ''
  },

  onLoad() {
    this.photoRun = 0;
    this.voiceRun = 0;
  },

  onReady() {
    this.ctx = wx.createCanvasContext('siteCanvas');
    if (!this.visible) this.onShow();
    this.draw();
  },

  onShow() {
    this.visible = true;
    this.beginLocation();
  },

  onOpen() {
    if (this.visible && !['locating', 'mapLoading'].includes(this.data.phase)) this.beginLocation();
  },

  onKeyUp(event) {
    if (!this.visible) return;
    const key = event.code || event.key;
    if (this.data.tutorialOpen && (key === 'Enter' || key === 'Backspace')) {
      event.preventDefault();
      this.closeTutorial();
    } else if (key === 'Enter' && this.data.phase === 'ready') {
      event.preventDefault();
      this.openTutorial();
    }
  },

  onHide() {
    this.suspend();
  },

  onUnload() {
    this.suspend();
    this.ctx = null;
  },

  suspend() {
    this.visible = false;
    this.stopLocation();
    this.stopAnimation();
    this.clearOrientation();
    this.cancelVoice();
    this.photoRun++;
  },

  resetScene() {
    this.site = null;
    this.position = null;
    this.heading = 0;
    this.pitch = 0;
    this.roll = 0;
    this.destination = null;
    this.route = null;
    this.setData({ tutorialOpen: false, notice: '', voiceState: '', voiceHint: '', poseLabel: '' });
  },

  beginLocation() {
    if (!this.visible) return;
    this.stopLocation();
    this.stopAnimation();
    this.clearOrientation();
    this.cancelVoice();
    this.photoRun++;
    this.resetScene();
    this.setData({
      phase: 'locating',
      positionLabel: '定位中',
      title: '正在重新定位',
      detail: '正在获取当前 GPS 位置'
    });
    this.animationStarted = Date.now();
    this.startAnimation();
    const geolocation = globalThis.navigator?.geolocation;
    if (!geolocation?.watchPosition) {
      this.locationFailed('当前环境无法读取定位');
      return;
    }
    const watch = { geolocation, started: Date.now(), failure: '定位超时，可重新定位' };
    this.locationWatch = watch;
    watch.deadline = setTimeout(() => {
      if (this.locationWatch === watch) this.locationFailed(watch.failure);
    }, LOCATION_TIMEOUT);
    try {
      watch.id = geolocation.watchPosition(position => this.receivePosition(watch, position), error => {
        if (this.locationWatch !== watch) return;
        if (error.code === 1 && this.data.phase === 'locating') {
          this.locationFailed('请在设备上允许位置访问');
        } else if (this.data.phase === 'ready' && this.location) {
          this.location = null;
          this.refreshRoute();
        }
      }, { enableHighAccuracy: true, maximumAge: 0, timeout: 9000 });
      if (this.locationWatch !== watch) geolocation.clearWatch(watch.id);
    } catch {
      this.locationFailed('无法开始定位，请重试');
    }
  },

  receivePosition(watch, update) {
    if (this.locationWatch !== watch) return;
    const { latitude, longitude, accuracy } = update.coords;
    const time = update.timestamp;
    if (![latitude, longitude, accuracy, time].every(Number.isFinite) || accuracy < 0
      || Math.abs(latitude) > 90 || Math.abs(longitude) > 180
      || time < watch.started || Date.now() - time > LOCATION_MAX_AGE) return;
    if (this.location && this.location.time > time) return;
    this.location = { latitude, longitude, accuracy, time };
    if (this.data.phase === 'ready') {
      this.refreshRoute();
      this.refreshMapArea();
      return;
    }
    if (this.data.phase !== 'locating') return;
    if (accuracy >= MAX_ACCURACY) {
      watch.failure = 'GPS 精度不足，定位误差需小于 15 米';
      this.setData({ detail: '当前误差约 ' + Math.ceil(accuracy) + ' 米，正在等待更精确的位置' });
      return;
    }
    if (watch.deadline != null) clearTimeout(watch.deadline);
    watch.deadline = null;
    this.locationTimer = setInterval(() => {
      if (this.location && Date.now() - this.location.time > LOCATION_MAX_AGE) {
        this.location = null;
        this.refreshRoute();
      }
    }, 1000);
    this.setData({
      phase: 'mapLoading',
      positionLabel: 'GPS ' + Math.ceil(accuracy) + ' m',
      title: '正在加载附近地图',
      detail: '正在读取建筑轮廓、公交站和地铁站'
    });
    void this.loadLiveMap(this.location, true);
  },

  validFix() {
    const fix = this.location;
    return fix && fix.accuracy < MAX_ACCURACY && Date.now() - fix.time <= LOCATION_MAX_AGE ? fix : null;
  },

  async loadLiveMap(fix, initial) {
    const controller = new AbortController();
    this.mapRequest = controller;
    this.mapAttempt = Date.now();
    try {
      const site = await fetchMap(fix, controller);
      if (this.mapRequest !== controller || !this.visible) return;
      const selected = this.destination?.id;
      this.site = site;
      this.position = toLocal(this.validFix() || fix, site.origin);
      this.destination = site.places.find(place => place.id === selected) || null;
      this.setData({ notice: selected && !this.destination ? '已离开原目的地的地图范围' : '' });
      if (initial) {
        this.beginIntro('附近地图已加载', '转动头部查看建筑和站点');
        this.startOrientation();
      } else {
        this.refreshRoute();
      }
    } catch {
      if (this.mapRequest !== controller || !this.visible) return;
      if (initial) this.locationFailed('附近地图加载失败，请检查网络后重新定位', '地图未加载');
      else this.setData({ notice: '附近地图更新失败' });
    } finally {
      if (this.mapRequest === controller) this.mapRequest = null;
    }
  },

  refreshMapArea() {
    const fix = this.validFix();
    if (!fix || this.mapRequest || Date.now() - this.mapAttempt < 25000) return;
    const { x, z } = toLocal(fix, this.site.origin);
    if (Math.hypot(x, z) >= MAP_REFRESH_METERS) void this.loadLiveMap(fix, false);
  },

  locationFailed(reason, title = '现场定位未完成') {
    this.stopLocation();
    this.stopAnimation();
    this.setData({ phase: 'locationError', positionLabel: '等待重试', title, detail: reason, notice: '' });
    this.draw();
  },

  stopLocation() {
    const request = this.mapRequest;
    this.mapRequest = null;
    request?.abort();
    const watch = this.locationWatch;
    this.locationWatch = null;
    if (watch?.deadline != null) clearTimeout(watch.deadline);
    if (watch?.id != null) watch.geolocation.clearWatch(watch.id);
    if (this.locationTimer != null) clearInterval(this.locationTimer);
    this.locationTimer = null;
    this.location = null;
  },

  enterDemo() {
    this.stopLocation();
    this.stopAnimation();
    this.clearOrientation();
    this.cancelVoice();
    this.photoRun++;
    this.resetScene();
    this.site = createDemoSite();
    this.position = snapToPath(this.site, this.site.start)?.point || this.site.start;
    this.heading = 115 * Math.PI / 180;
    this.beginIntro('北京东单 · 地图演示', '转动头部查看建筑和站点');
    this.startOrientation();
  },

  beginIntro(title, detail) {
    this.animationStarted = Date.now();
    this.setData({ phase: 'intro', positionLabel: this.site.demo ? '北京东单 · 演示' : 'GPS 已定位', title, detail });
    this.startAnimation();
  },

  startAnimation() {
    if (this.animationTimer == null) {
      this.animationTimer = setInterval(() => {
        if (this.data.phase === 'intro' && Date.now() - this.animationStarted >= INTRO_DURATION) {
          this.stopAnimation();
          this.setData({ phase: 'ready' });
          this.refreshRoute();
        } else {
          this.draw();
        }
      }, 48);
    }
    this.draw();
  },

  stopAnimation() {
    if (this.animationTimer != null) clearInterval(this.animationTimer);
    this.animationTimer = null;
  },

  startOrientation() {
    this.setData({ poseLabel: '等待头部姿态' });
    if (typeof AbsoluteOrientationSensor !== 'function') {
      this.setData({ poseLabel: '姿态不可用' });
      return;
    }
    try {
      const sensor = new AbsoluteOrientationSensor({ frequency: 30 });
      this.orientation = sensor;
      sensor.addEventListener('reading', event => {
        if (this.orientation !== sensor) return;
        const pose = poseFromQuaternion(sensor.quaternion || event.quaternion, this.forwardAxis);
        if (!pose) return;
        if (!this.sensorPose) {
          this.headingOffset = this.site.demo ? this.heading - pose.heading : 0;
          this.setData({ poseLabel: '头部跟随' });
        }
        this.forwardAxis = pose.axis;
        this.sensorPose = pose;
        this.heading = pose.heading + this.headingOffset;
        this.pitch = pose.pitch;
        this.roll = pose.roll;
        const now = Date.now();
        if (this.data.phase === 'ready' && now - (this.lastPoseDraw ?? 0) >= 32) {
          this.lastPoseDraw = now;
          this.draw();
        }
      });
      sensor.addEventListener('error', () => {
        if (this.orientation !== sensor) return;
        this.clearOrientation();
        this.setData({ poseLabel: '姿态不可用' });
      });
      sensor.start();
    } catch {
      this.clearOrientation();
      this.setData({ poseLabel: '姿态不可用' });
    }
  },

  clearOrientation() {
    const sensor = this.orientation;
    this.orientation = null;
    this.sensorPose = null;
    this.forwardAxis = null;
    this.headingOffset = 0;
    this.lastPoseDraw = null;
    if (sensor) sensor.stop();
  },


  onVoiceWakeup(event) {
    if (!this.visible) return;
    event.preventDefault();
    this.startVoice();
  },

  openTutorial() {
    if (this.data.phase !== 'ready') return;
    this.cancelVoice();
    this.setData({ tutorialOpen: true, voiceState: '', voiceHint: '' });
  },

  closeTutorial() {
    if (!this.data.tutorialOpen) return;
    this.cancelVoice();
    this.setData({ tutorialOpen: false, voiceState: '', voiceHint: '' }, () => this.draw());
  },

  startVoice() {
    if (!this.visible || this.data.voiceState || this.scanActive) return;
    this.cancelVoice();
    const run = this.voiceRun;
    const current = () => this.visible && this.voiceRun === run;
    const onListening = () => {
      if (!current()) return;
      const hint = this.data.tutorialOpen ? '请说「关闭教程」或操作'
        : this.data.phase === 'ready' ? '请说目的地或操作' : '请说「重新定位」或「进入演示」';
      this.setData({ voiceHint: '正在识别… · ' + hint });
    };
    const onResult = text => {
      if (!current()) return;
      this.releaseSpeech();
      const transcript = text.trim().replace(/^(?:乐奇|hi\s*rokid)(?:[\s，。！？、：,.!?:]+|$)/i, '').trim();
      if (transcript) void this.resolveVoice(transcript, run);
      else this.finishVoice(NO_SPEECH_HINT);
    };
    const onError = error => {
      if (current()) this.finishVoice(voiceErrorHint(error));
    };

    this.setData({ voiceState: 'listening', voiceHint: '正在开启麦克风…' });
    if (canRecordVoiceCommand()) {
      this.voiceCapture = recordVoiceCommand({
        onListening,
        onRecognizing: () => { if (current()) this.setData({ voiceHint: '正在识别…' }); },
        onResult,
        onError
      });
      return;
    }
    if (typeof SpeechRecognition !== 'function') {
      this.finishVoice('此环境无法使用语音');
      return;
    }
    try {
      const recognition = new SpeechRecognition();
      this.recognition = recognition;
      recognition.lang = 'zh-CN';
      recognition.interimResults = false;
      recognition.onaudiostart = onListening;
      recognition.onresult = event => {
        if (this.recognition !== recognition) return;
        const transcript = finalTranscript(event.results);
        if (transcript) onResult(transcript);
      };
      recognition.onerror = event => {
        if (this.recognition === recognition) onError(event);
      };
      recognition.onend = recognition.onnomatch = () => {
        if (this.recognition === recognition) this.finishVoice(NO_SPEECH_HINT);
      };
      this.voiceTimer = setTimeout(() => {
        if (this.recognition === recognition) this.finishVoice(NO_SPEECH_HINT);
      }, 8500);
      recognition.start();
    } catch (error) {
      onError(error);
    }
  },

  releaseSpeech() {
    if (this.voiceTimer != null) clearTimeout(this.voiceTimer);
    this.voiceTimer = null;
    this.voiceCapture?.cancel();
    this.voiceCapture = null;
    const recognition = this.recognition;
    this.recognition = null;
    try {
      recognition?.abort?.();
    } catch (error) {
      console.warn('Unable to end speech recognition', error);
    }
  },

  cancelVoice() {
    this.voiceRun++;
    this.releaseSpeech();
    if (this.voiceHintTimer != null) clearTimeout(this.voiceHintTimer);
    this.voiceHintTimer = null;
  },

  finishVoice(hint) {
    this.cancelVoice();
    this.setData({ voiceState: '', voiceHint: hint });
    this.voiceHintTimer = setTimeout(() => {
      this.voiceHintTimer = null;
      this.setData({ voiceHint: '' });
    }, 4500);
  },

  async resolveVoice(transcript, run) {
    if (this.voiceRun !== run || !this.visible) return;
    const spoken = transcript.normalize('NFKC').replace(/[\s，。！？、,.!?]/g, '')
      .replace(/^(?:请|帮我|我想|我要|给我)+/, '').replace(/(?:一下|吧)$/, '');
    const command = locationCommand(spoken);
    if (command === 'retry') {
      this.beginLocation();
      return;
    }
    if (command === 'demo') {
      this.enterDemo();
      return;
    }
    if (this.data.phase === 'ready') {
      if (OPEN_TUTORIAL.includes(spoken)) {
        this.openTutorial();
        return;
      }
      if (CLOSE_TUTORIAL.includes(spoken) && this.data.tutorialOpen) {
        this.closeTutorial();
        return;
      }
      const action = DEMO_ACTIONS.get(spoken);
      if (action && (action !== 'advance' || this.site.demo)) {
        const restoreView = this.data.tutorialOpen;
        this.cancelVoice();
        this.setData({ tutorialOpen: false, voiceState: '', voiceHint: '', notice: '' }, () => {
          if (restoreView) this.draw();
        });
        this[action]();
        return;
      }
    }
    if (command === 'unclear' || this.data.phase !== 'ready') {
      this.finishVoice('请说一项操作：「重新定位」或「进入演示」');
      return;
    }
    this.setData({ voiceState: 'matching', voiceHint: '正在匹配目的地…' });
    const places = [...this.site.places].sort((a, b) =>
      Math.hypot(a.center.x - this.position.x, a.center.z - this.position.z)
      - Math.hypot(b.center.x - this.position.x, b.center.z - this.position.z));
    const matches = findDestinations(transcript, places);
    const sameStop = matches.length > 1 && matches[0].kind !== 'building'
      && matches.every(place => place.name === matches[0].name && place.kind === matches[0].kind);
    const destination = matches.length === 1 || sameStop ? matches[0]
      : matches.length === 0 ? await interpretDestination(transcript, places.slice(0, 60)) : null;
    if (this.voiceRun !== run || !this.visible) return;
    if (destination) this.chooseDestination(destination);
    else if (matches.length > 1) this.finishVoice('找到多个地点，请说更完整的名称');
    else this.finishVoice('未找到该地点，可以说「打开教程」');
  },

  chooseDestination(destination) {
    if (this.data.phase !== 'ready') return;
    this.cancelVoice();
    this.destination = destination;
    this.setData({ tutorialOpen: false, notice: '', voiceState: '', voiceHint: '' });
    this.refreshRoute();
  },

  refreshRoute() {
    if (this.data.phase !== 'ready' || !this.site) return;
    const demo = this.site.demo;
    const fix = this.validFix();
    if (!demo && fix) this.position = toLocal(fix, this.site.origin);
    const snap = demo || fix ? snapToPath(this.site, this.position) : null;
    const start = snap && snap.offset <= 16 ? snap : null;
    const destination = this.destination;
    const entrances = destination?.entrances ?? (destination?.entrance ? [destination.entrance] : []);
    const routes = entrances.map(entrance => ({
      route: planRoute(this.site, start, entrance),
      offset: entrance.offset
    })).filter(option => option.route).sort((a, b) => a.route.meters - b.route.meters);
    const arrival = routes[0];
    this.route = arrival?.route ?? null;
    let title = demo ? '北京东单 · 地图演示' : '附近的地点';
    let detail = demo ? '试说「去东单路口北」' : '转头查看地图，报出地点名导航';
    if (destination) {
      title = destination.name;
      if (!demo && !fix) detail = '等待有效定位，路线已暂停';
      else if (!this.route) detail = '地图暂无可用步行路线';
      else if (this.route.meters < 1.5) detail = '已到地图步道终点，请核对现场标识';
      else {
        detail = '步行约 ' + Math.ceil(this.route.meters) + ' 米';
        if (arrival.offset > 2) detail += ' · 到附近步道';
        if (destination.address) detail += ' · ' + destination.address;
      }
    }
    const positionLabel = demo ? '北京东单 · 演示' : fix ? 'GPS ' + Math.ceil(fix.accuracy) + ' m' : '定位待更新';
    this.setData({ title, detail, positionLabel });
    this.draw();
  },

  advance() {
    if (!this.site.demo) return;
    if (!this.route) {
      this.setData({ notice: '请先选目的地，再说「前进」' });
      return;
    }
    if (this.route.meters < 0.6) return;
    const next = pointAlongRoute(this.route, 1.4);
    const ahead = pointAlongRoute(this.route, 3.4);
    if (!this.sensorPose && Math.hypot(ahead.x - next.x, ahead.z - next.z) > 0.05) {
      this.heading = headingBetween(next, ahead);
    }
    this.position = next;
    this.refreshRoute();
  },

  turnLeft() { this.rotate(-TURN); },
  turnRight() { this.rotate(TURN); },

  rotate(amount) {
    this.headingOffset += amount;
    this.heading += amount;
    this.draw();
  },

  calibrateView() {
    if (!this.sensorPose) {
      this.setData({ notice: '暂未读取到头部朝向，可用左转或右转' });
      return;
    }
    if (!this.destination) {
      this.setData({ notice: '请先选择地点，面向它后再校准' });
      return;
    }
    this.heading = headingBetween(this.position, this.destination.center);
    this.headingOffset = this.heading - this.sensorPose.heading;
    this.setData({ notice: '已用所选地点校准地图朝向' });
    this.draw();
  },

  async scanSign() {
    if (this.scanActive || this.data.voiceState) return;
    this.scanActive = true;
    const run = ++this.photoRun;
    this.setData({ notice: '正在读取照片中的招牌' });
    try {
      const signs = await readSigns();
      if (this.photoRun !== run) return;
      const matches = matchSigns(signs, this.site.places);
      const target = matches.find(place => place.id === this.destination?.id);
      const notice = target ? '照片中读到目标招牌「' + target.name + '」'
        : matches.length ? '照片中读到「' + matches[0].name + '」'
        : '未读到对应招牌，调整视角后重拍';
      this.setData({ notice });
    } catch (error) {
      if (this.photoRun === run) this.setData({ notice: error.message || '识别失败，请重拍' });
    } finally {
      this.scanActive = false;
    }
  },

  draw() {
    if (!this.ctx || this.data.tutorialOpen) return;
    const phase = this.data.phase;
    const elapsed = Date.now() - this.animationStarted;
    if (!this.site) {
      renderLocation(this.ctx, elapsed, phase !== 'locationError');
      return;
    }
    if (phase === 'intro') {
      const view = sweepView(this.position, this.heading, Math.min(1, elapsed / INTRO_DURATION));
      renderScene(this.ctx, this.site, view.position, { heading: view.heading, pitch: this.pitch, roll: this.roll }, null, null);
      return;
    }
    renderScene(this.ctx, this.site, this.position, { heading: this.heading, pitch: this.pitch, roll: this.roll },
      this.route, this.destination);
  }
};
</script>

<page>
  <view class="guide">
    <view class="{{tutorialOpen ? 'scene-hidden' : ''}}">
      <view class="header">
        <text class="brand">最后几米</text>
        <view class="location"><view class="dot"></view><text class="location-text">{{positionLabel}}</text></view>
      </view>
      <canvas id="siteCanvas" width="{{width}}" height="{{height}}" class="map"></canvas>
      <view ink:if="{{phase === 'ready' || phase === 'intro'}}" class="map-meta">
        <text class="source">© OpenStreetMap contributors</text>
        <text class="source">{{poseLabel}}</text>
      </view>
      <view class="summary">
        <text class="headline">{{title}}</text>
        <text class="detail">{{notice || detail}}</text>
      </view>
      <view ink:if="{{phase === 'ready'}}" class="scene-footer">
        <text class="voice-hint">{{voiceHint || '说「乐奇」开始语音操作'}}</text>
        <button class="outline-button" bindtap="openTutorial">教程</button>
      </view>
      <view ink:elif="{{voiceHint || phase === 'locationError' || phase === 'locating' || phase === 'mapLoading'}}" class="voice-footer">
        <text class="voice-hint">{{voiceHint || '说「乐奇」，再说「重新定位」或「进入演示」'}}</text>
      </view>
    </view>
    <view ink:if="{{tutorialOpen}}" class="tutorial">
      <text class="tutorial-title">使用教程</text>
      <view class="tutorial-usage">
        <text class="usage-text">说「乐奇」，等底部显示「正在识别」后再说指令。</text>
        <text class="usage-text">转头查看附近地点。演示中可说「前进」沿绿线试走。</text>
      </view>
      <view class="tutorial-table">
        <view ink:for="{{tutorialRows}}" ink:key="command" class="tutorial-row">
          <text class="tutorial-command">{{item.command}}</text>
          <text class="tutorial-purpose">{{item.purpose}}</text>
        </view>
      </view>
      <view class="tutorial-footer">
        <text class="voice-hint">{{voiceHint || '说「乐奇」，再说「关闭教程」'}}</text>
        <button class="outline-button" bindtap="closeTutorial">返回</button>
      </view>
    </view>
  </view>
</page>

<style>
.guide { width: 440px; padding: 0 4px; margin: 0 auto; }
.header { height: 34px; display: flex; flex-direction: row; align-items: center; justify-content: space-between; }
.brand { color: #d4ffe2; font-size: 21px; font-weight: 600; }
.location { display: flex; flex-direction: row; align-items: center; padding: 3px 8px; border: 1px solid #336346; border-radius: 3px; }
.dot { width: 5px; height: 5px; background-color: #73f395; margin-right: 6px; border-radius: 3px; }
.location-text { color: #a4d8b3; font-size: 14px; }
.map { width: 440px; height: 244px; }
.map-meta { height: 17px; display: flex; flex-direction: row; align-items: center; justify-content: space-between; }
.source { color: #8bc8a0; font-size: 12px; }
.summary { height: 48px; display: flex; flex-direction: column; justify-content: center; }
.headline { color: #d6ffe2; font-size: 19px; font-weight: 600; line-height: 24px; }
.detail { color: #a4d8b3; font-size: 14px; line-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.voice-footer { height: 30px; display: flex; justify-content: center; border-top: 1px solid #264e35; }
.voice-hint { color: #a4d8b3; font-size: 14px; }
.scene-hidden { display: none; }
.scene-footer, .tutorial-footer { height: 42px; width: 440px; display: flex; flex-direction: row; align-items: center; justify-content: space-between; }
.scene-footer { border-top: 1px solid #376947; }
.outline-button { width: 76px; height: 32px; flex-shrink: 0; color: #d4ffe2; background-color: transparent; border: 1px solid #8ceca8; border-radius: 4px; font-size: 16px; }
.tutorial { width: 440px; padding-top: 7px; }
.tutorial-title { color: #d4ffe2; font-size: 24px; font-weight: 600; line-height: 31px; }
.tutorial-usage { padding: 5px 0 8px; display: flex; flex-direction: column; }
.usage-text { color: #bde8cb; font-size: 15px; line-height: 21px; }
.tutorial-table { width: 440px; border: 1px solid #438259; }
.tutorial-row { height: 26px; display: flex; flex-direction: row; align-items: center; border-bottom: 1px solid #234e34; }
.tutorial-row:last-child { border-bottom-width: 0; }
.tutorial-command { width: 172px; height: 25px; padding-left: 9px; border-right: 1px solid #305c3e; color: #c8ffd9; font-size: 16px; line-height: 25px; }
.tutorial-purpose { padding-left: 10px; color: #a6d9b6; font-size: 15px; }
button:focus { border: 1px solid #c4ffd4; }
</style>

