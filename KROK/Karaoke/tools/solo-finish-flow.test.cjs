const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { setImmediate: drain } = require('node:timers/promises')
const vm = require('node:vm')

const read = file => readFileSync(join(__dirname, '..', file), 'utf8')
const script = source => source.replace(/^import .*$/gm, '').replace(/^export /gm, '')
const utility = file => script(read('utils/' + file + '.js'))
const pageScript = path => script(read(path.slice(1) + '.ink').match(/<script setup>([\s\S]*?)<\/script>/)[1]
  .replace('export default', 'page ='))

function createFlow(song, modules) {
  let now = 0
  let nextTimer = 0
  const timers = new Map()
  const memory = new Map()
  const app = { globalData: {} }
  const uploads = []
  const phraseStarts = []
  const faults = { haltBack: false, haltRoute: '', haltArchive: false, heldWrites: [] }
  const home = { path: '/pages/home/home' }
  const stack = [home]
  const current = () => stack.at(-1)
  const wx = {
    getStorageSync(key) {
      assert.notEqual(key, 'karaoke_last_recording', '成绩首次打开直接接收已计算结果')
      return structuredClone(memory.get(key))
    },
    setStorageSync(key, data) {
      assert.notEqual(key, 'karaoke_last_recording', '进入成绩页无需同步写入整首歌采样')
      memory.set(key, structuredClone(data))
    },
    getStorage({ key, success }) { clock.setTimeout(() => success({ data: this.getStorageSync(key) }), 0) },
    setStorage({ key, data, success }) {
      const write = () => { this.setStorageSync(key, data); success() }
      if (faults.haltArchive && key.startsWith('karaoke_mistake_book_v1:')) faults.heldWrites.push(write)
      else clock.setTimeout(write, 0)
    },
    createCanvasContext: () => ({ clearRect() {}, flush() {} }),
    navigateTo({ url, success, complete }) {
      const route = new URL(url, 'https://test.invalid')
      if (route.pathname === faults.haltRoute) return
      current().onHide?.()
      const page = vm.runInNewContext(pageScript(route.pathname), { ...runtime })
      page.path = route.pathname
      page.setData = (patch, callback) => {
        assert.ok(!page.unloaded, '后台结果不能更新已卸载界面')
        Object.assign(page.data, patch)
        callback?.()
      }
      stack.push(page)
      page.onLoad(Object.fromEntries(route.searchParams))
      page.onShow()
      if (route.pathname !== '/pages/result/result') page.onReady?.()
      success?.()
      complete?.()
    },
    navigateBack({ delta = 1, success, complete } = {}) {
      if (faults.haltBack) return
      for (let i = 0; i < delta && stack.length > 1; i++) {
        const page = stack.pop()
        page.onHide()
        page.onUnload()
      }
      current().onShow?.()
      success?.()
      complete?.()
    }
  }
  const clock = {
    performance: { now: () => now },
    Date: class extends Date { static now() { return now } },
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { at: now + delay, callback }); return id },
    clearTimeout(id) { timers.delete(id) }
  }
  const runtime = {
    ...clock, ...modules, wx, getApp: () => app,
    console: { error() {}, warn() {}, log() {} },
    AbortController, cancelAnimationFrame() {}, clearInterval() {}, requestAnimationFrame: () => 1,
    LEADERBOARD_API_URL: 'https://test.invalid',
    createOpenAPI: async () => ({ account: { getProfile: async () => ({}) } }),
    async fetch(url, options) {
      if (url.endsWith('/api/players')) return { ok: true, status: 201, json: async () => ({ token: 'a'.repeat(64) }) }
      assert.ok(url.endsWith('/api/scores'))
      uploads.push(JSON.parse(options.body))
      return { ok: true, status: 201, json: async () => ({ ok: true }) }
    },
    getSongById: id => id === song.id ? song : undefined,
    async getSongFromLibrary() { assert.fail('测试歌单已提供完整谱面') },
    getSongAudio: (_, mode) => ({ variant: mode, src: mode + '.ogg', format: 'ogg' }),
    readDownloadedAudio: async () => null,
    createPhrasePlayer(source, fromMs) {
      phraseStarts.push({ source, fromMs })
      return { ready: Promise.resolve(), destroy() {} }
    },
    openPhraseCapture: () => ({ ready: Promise.resolve(), close() {} }),
    phraseAimSession: {},
    SongChoice: class {
      constructor(page) { this.page = page }
      start() { this.page.showChoiceControls(true) }
      unbindPage() {}
      stop() {}
    },
    AudioPlayer: class {
      onCanplay(callback) { this.ready = callback }
      onPlay(callback) { this.started = callback }
      onEnded(callback) { this.ended = callback }
      onError() {}
      set src(_) { this.currentTime = 0; clock.setTimeout(this.ready, 0) }
      destroy() {}
    }
  }
  const helpers = ['downloadReturn', 'pageNavigation', 'deadline', 'phraseNavigation', 'asyncStorage', 'leaderboard']
    .map(utility).join('\n')
  Object.assign(runtime, vm.runInNewContext(helpers + '\n;({ withDeadline, navigatePage, PhraseBackInput, leavePhrasePage, ' +
    'rememberDownloadReturn, setDownloadInputPage, clearDownloadInputPage, takeDownloadInput, isReturnKey, isDownloadReturnEcho, ' +
    'forwardDownloadInput, submitScore, flushPendingScores })', runtime))
  async function advance(ms = 0) {
    const target = now + ms
    for (;;) {
      await drain()
      const next = [...timers.entries()].filter(([, task]) => task.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      const [id, { at, callback }] = next
      timers.delete(id)
      now = at
      callback()
    }
    now = target
  }

  function key(code, appOnly = false) {
    const event = { code, preventDefault() { this.prevented = true }, stopPropagation() { this.stopped = true } }
    if (!appOnly) current().onKeyUp?.(event)
    if (!event.stopped && !runtime.forwardDownloadInput(event, false) &&
        !event.prevented && code === 'Backspace') wx.navigateBack()
  }

  async function doubleTapBack() {
    key('GlobalHook', true)
    await advance(150)
    key('GlobalHook', true)
    await advance(450)
    await advance(450)
  }

  async function singleTap() {
    key('GlobalHook', true)
    await advance(350)
  }

  async function start(mode) {
    wx.navigateTo({ url: '/pages/record/record?songId=' + song.id + '&mode=' + mode })
    await advance()
    const recording = current()
    assert.equal(recording.data.phase, 'ready')
    recording.data.phase = 'starting'
    recording.player.started()
    return recording
  }

  function singUntil(recording, elapsedMs, frames, transcript) {
    recording.player.currentTime = elapsedMs / 1000
    recording.pitchTrack = frames.filter(frame => frame.timeMs < elapsedMs)
    recording.asrPendingDisplayText = transcript
    recording.updateRecording(elapsedMs)
  }

  async function finish(mode, frames, transcript, { completed = true, hungAsr = false, firstLineSaved } = {}) {
    const recording = await start(mode)
    if (completed) {
      singUntil(recording, song.lyrics[0].endMs, frames, song.lyrics[0].text)
      await advance()
      firstLineSaved?.(recording)
    }
    recording.pitchTrack = frames
    if (completed) {
      if (hungAsr) {
        recording.asrPendingDisplayText = transcript
        recording.player.destroy = () => { throw new Error('播放器已释放') }
      }
      recording.recognitionFeed = {
        queue: Promise.resolve(),
        recorder: {
          state: 'recording',
          stop() { this.state = 'inactive'; this.onstop() }
        },
        writer: {
          async close() {
            if (hungAsr) return new Promise(() => {})
            recording.asrPendingDisplayText = transcript
          },
          async abort() {}
        }
      }
      recording.player.currentTime = song.durationMs / 1000
      recording.player.ended()
      assert.equal(recording.data.phase, 'finalizing', '原版在独立成绩页之前确认最终识别文本')
      if (hungAsr) await advance(1800)
      else await drain()
    } else {
      recording.finishRecording(false)
    }
    const result = current()
    assert.equal(result.path, '/pages/result/result')
    assert.equal(recording.data.phase, 'settling')
    assert.equal(result.data.phase, 'display', '评分页只派发 onLoad 和 onShow 也能立即出分')
    if (completed) assert.equal(result.data.totalScore, 100)
    assert.equal(result.data.feedback.length, 2)
    assert.equal(result.data.actionLabels.length, 4)
    return { result, recording }
  }

  function tapScoreAction(index) {
    current().onTapAction({ currentTarget: { dataset: { idx: String(index) } } })
  }

  return { wx, faults, home, current, key, advance, singleTap, doubleTapBack, start, singUntil, finish, uploads, phraseStarts, tapScoreAction }
}

async function main() {
  const modules = Object.assign({}, ...await Promise.all(['pitchEngine', 'scoreEngine', 'soloScore', 'songData', 'phrasePractice', 'mistakeBook']
    .map(file => import('../utils/' + file + '.js'))))
  const catalog = JSON.parse(read('../karaoke-server/catalog-extra.json'))
  const { notes: refNotes } = JSON.parse(read('../karaoke-server/melodies/night-dancer.json'))
  const song = { ...(catalog.songs || catalog).find(song => song.id === 'night-dancer'), refNotes }
  const frames = []
  for (let timeMs = modules.PITCH_STEP_MS / 2; timeMs < song.durationMs; timeMs += modules.PITCH_STEP_MS) {
    const note = modules.getRefNoteAt(refNotes, timeMs)
    frames.push({ timeMs, midi: note?.midi ?? null, voiceActive: Boolean(note) })
  }
  const transcript = song.lyrics.map(line => line.text).join(' ')
  const flow = createFlow(song, modules)
  const { wx, faults, current, key, advance } = flow

  const { result: guide, recording: guidePage } = await flow.finish('guide', frames, transcript, {
    firstLineSaved(recording) {
      assert.equal(recording.data.phase, 'recording')
      const id = recording.mistakeJournal.attempt.id
      const saved = wx.getStorageSync('karaoke_mistake_book_v1:' + id)
      assert.equal(saved.lines.length, 1, '第一句唱完后就已写入本机')
      assert.equal(saved.lines[0].lyricMatch, 100)
    }
  })
  const guideId = guide.entry.recording.attemptId
  assert.equal(guide.entry.mistakeAttempt.id, guideId, '评分页沿用演唱时创建的记录')
  assert.equal(flow.uploads.length, 0)
  flow.tapScoreAction(0)
  key('ArrowUp')
  assert.equal(guide.data.selectedIdx, 3)
  key('Enter')
  await advance()
  assert.equal(guide.data.submitStatus, 'done')
  assert.equal(flow.uploads[0].attemptId, guideId)
  const first = modules.readMistakeAttempt(wx, guideId)
  assert.equal(first.mode, 'guide')
  assert.equal(first.lines.length, song.lyrics.length)
  assert.equal(modules.listMistakeAttempts(wx).length, 1, '逐句更新同一次演唱')
  const book = current()
  assert.equal(book.data.rows.length, 3)
  assert.equal(book.detailRows.length, song.lyrics.length)
  assert.equal(book.data.rows[0].time, modules.clockLabel(song.lyrics[0].startMs))
  assert.equal(book.data.rows[0].label, song.lyrics[0].text)
  const tapBookButton = (page, label) => {
    const item = page.data.detailNavigation.find(item => item.label.includes(label))
    page.onTapControl({ currentTarget: { dataset: { index: item.index } } })
  }
  tapBookButton(book, '下一页')
  assert.equal(book.data.rows[0].id, 3)
  assert.equal(book.data.pageLabel, `2 / ${Math.ceil(song.lyrics.length / 3)} 页`)
  tapBookButton(book, '上一页')
  assert.equal(book.data.rows[0].id, 0)
  faults.haltRoute = '/pages/phrase/phrase'
  key('ArrowDown')
  await flow.singleTap()
  await advance(2500)
  assert.match(book.data.hintText, /重试/)
  faults.haltRoute = ''
  await flow.singleTap()
  const practice = current()
  assert.equal(practice.path, '/pages/phrase/phrase')
  assert.equal(practice.model.index, 1)
  assert.equal(practice.data.lineText, song.lyrics[1].text)
  key('ArrowDown')
  await flow.singleTap()
  assert.equal(practice.model.phase, 'countdown', '通过镜腿确认开始重练')
  assert.equal(flow.phraseStarts[0].source.variant, 'guide')
  assert.equal(flow.phraseStarts[0].fromMs, song.lyrics[1].startMs)
  faults.haltBack = true
  await flow.doubleTapBack()
  await advance(2500)
  assert.equal(practice.leaving, false)
  assert.equal(practice.data.errorText, '', '返回超时不会隐藏练唱界面')
  faults.haltBack = false
  await flow.doubleTapBack()
  assert.equal(current(), book)
  tapBookButton(book, '返回')
  assert.equal(current(), book, '从成绩页直达详情时，返回打开错题本记录列表')
  assert.equal(book.data.title, '错题本')
  assert.equal(book.data.details, false)
  assert.equal(book.data.rows[0].id, guideId)
  await advance(450)
  await flow.singleTap()
  const fromHistory = current()
  assert.notEqual(fromHistory, book)
  tapBookButton(fromHistory, '返回')
  assert.equal(current(), book, '从历史记录打开详情时，返回只退一层')
  await advance(450)
  await flow.doubleTapBack()
  assert.equal(current(), guide)
  assert.equal(guide.data.actionLabels[3], '错题本', '上传后入口仍存在')
  flow.tapScoreAction(1)
  assert.equal(current(), guidePage, '重唱从原版评分页返回演唱页')
  await advance(450)
  key('Backspace')
  assert.equal(current(), flow.home)

  faults.haltArchive = true
  const { result: instrumental } = await flow.finish('instrumental', frames, transcript, { hungAsr: true })
  const instrumentalId = instrumental.entry.recording.attemptId
  flow.tapScoreAction(3)
  assert.equal(current().attempt.id, instrumentalId, '不等待写入，只用现有采样打开本次错题本')
  assert.equal(current().data.rows[0].lyrics, '100%')
  assert.equal(wx.getStorageSync('karaoke_mistake_book_v1:' + instrumentalId), undefined)
  await flow.doubleTapBack()
  await flow.doubleTapBack()
  assert.equal(current(), instrumental)
  flow.tapScoreAction(0)
  await advance()
  assert.equal(instrumental.data.submitStatus, 'done', '错题本保存无回调时仍可上传')
  key('ArrowUp')
  await advance(250)
  key('ArrowUp')
  assert.equal(instrumental.data.selectedIdx, 2, '保存等待期间可以滑动并确认返回')
  key('Enter')
  assert.equal(current(), flow.home)
  faults.haltArchive = false
  faults.heldWrites.splice(0).forEach(write => write())
  await advance()
  const second = modules.readMistakeAttempt(wx, instrumentalId)
  assert.equal(second.mode, 'instrumental')
  assert.equal(second.number, 2)
  assert.equal(second.lines.length, song.lyrics.length)
  assert.equal(flow.uploads[1].attemptId, instrumentalId)

  await advance(450)
  const { result: incomplete, recording: replayPage } = await flow.finish('guide', [], '', { completed: false })
  flow.tapScoreAction(3)
  await advance()
  assert.equal(current().data.details, false, '提前退出的演唱打开错题本历史')
  assert.equal(current().data.rows[0].id, instrumentalId)
  assert.equal(modules.readMistakeAttempt(wx, incomplete.entry.recording.attemptId), null)
  await flow.doubleTapBack()
  await advance(450)
  assert.ok(current() === incomplete, '从错题本返回成绩页')
  await flow.doubleTapBack()
  assert.ok(current() === replayPage, '成绩页的镜腿双击能返回演唱页')
  await advance()
  assert.equal(replayPage.data.phase, 'ready')
  await advance(450)
  key('Backspace')
  assert.equal(current(), flow.home)

  const interrupted = await flow.start('instrumental')
  const interruptedId = interrupted.mistakeJournal.attempt.id
  flow.singUntil(interrupted, song.lyrics[0].endMs, frames, song.lyrics[0].text)
  await advance()
  const midway = song.lyrics[1].startMs + 600
  flow.singUntil(interrupted, midway, frames, song.lyrics.slice(0, 2).map(line => line.text).join(' '))
  key('Backspace')
  assert.equal(current(), flow.home, '演唱途中返回，不经过评分页')
  wx.navigateTo({ url: modules.MISTAKE_BOOK_URL })
  assert.equal(current().data.rows[0].id, interruptedId, '未完成的演唱从错题本历史里立即可见')
  current().onTapControl({ currentTarget: { dataset: { index: '0' } } })
  assert.equal(current().attempt.id, interruptedId)
  assert.equal(current().data.rows.length, 2, '保留已唱完和退出时正在唱的句子')
  await advance()
  const partial = wx.getStorageSync('karaoke_mistake_book_v1:' + interruptedId)
  assert.equal(partial.lines.length, 2)
  assert.equal(partial.number, 3)
  assert.equal(flow.uploads.length, 2, '中途退出不上传排行榜')
  console.log('PASS  不依赖 onReady，两个版本完整显示分数和总结，四项操作均可执行')
  console.log('PASS  演唱中已逐句写入，途中退出也可立即打开留存记录，保存等待期间仍可返回')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
